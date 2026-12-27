import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { kickoff } from "../src/channel-kickoff.js";
import { TerminalWake, QUIET_MS } from "../src/channel-terminal-wake.js";
import { setTimeout as delay } from "node:timers/promises";
import { Terminal } from "@xterm/xterm/lib/xterm.mjs";
import { Unicode11Addon } from "@xterm/addon-unicode11/lib/addon-unicode11.mjs";
import { startServer } from "../src/server.js";
import { claimSeat } from "../src/channel-access.js";
import { cleanUpFixtureTerminals } from "../fixtures/terminal-cleanup.js";
import {
  TerminalScreen,
  CHECKPOINT_BYTES,
  RECENT_BYTES,
} from "../src/channel-terminal-screen.js";

cleanUpFixtureTerminals();

async function until(fn, attempts = 150) {
  for (let i = 0; i < attempts; i++) {
    const result = await fn();
    if (result) return result;
    await delay(30);
  }
  assert.fail("Fixture did not reach its expected state");
}
const write = (term, data) =>
  new Promise((resolve) => term.write(data, resolve));
const lines = (term) => {
  const b = term.buffer.active;
  return Array.from({ length: b.length }, (_, i) =>
    b.getLine(i).translateToString(true),
  );
};

test("terminal checkpoint restores both buffers, Unicode cells, margins, cursor, modes and bounded scrollback", async () => {
  const screen = new TerminalScreen(() => {}, 24, 8);
  const copy = new Terminal({
    cols: 24,
    rows: 8,
    scrollback: 200,
    allowProposedApi: true,
  });
  try {
    copy.loadAddon(new Unicode11Addon());
    copy.unicode.activeVersion = "11";
    await screen.write(
      "normal\r\n".repeat(240) + "main\x1b[?1049h\x1b[H東京 e\u0301😀🫠x",
    );
    assert.equal(screen.term.buffer.active.cursorX, 10);
    await screen.write("\x1b[2;6r\x1b[?6h\x1b[2;4H\x1b[?25l\x1b[?2004h");
    assert.equal(screen.checkpoint(), true);
    const [frame] = screen.frames();
    assert.equal(frame.truncated, true);
    assert(Buffer.byteLength(frame.data) <= CHECKPOINT_BYTES);
    await write(copy, frame.data);
    assert.deepEqual(lines(copy), lines(screen.term));
    assert.equal(copy.buffer.active.cursorY, screen.term.buffer.active.cursorY);
    assert.equal(copy.buffer.active.cursorX, screen.term.buffer.active.cursorX);
    assert.equal(copy.buffer.active.getLine(0).getCell(0).getWidth(), 2);
    assert.equal(
      copy.buffer.active.getLine(0).getCell(5).getChars(),
      "e\u0301",
    );
    assert.equal(copy.buffer.active.getLine(0).getCell(6).getWidth(), 2);
    // Unicode 11 predates 🫠, so the terminal allocates only one cell.
    assert.equal(copy.buffer.active.getLine(0).getCell(8).getWidth(), 1);
    assert.equal(copy.buffer.active.getLine(0).getCell(9).getChars(), "x");
    assert.equal(copy.modes.bracketedPasteMode, true);
    assert.equal(copy.modes.originMode, true);
    assert.equal(copy._core.coreService.isCursorHidden, true);
    assert.equal(copy._core._bufferService.buffer.scrollBottom, 5);
    for (const term of [screen.term, copy])
      await write(term, "\x1b[?6l\x1b[?1049l");
    assert.deepEqual(lines(copy), lines(screen.term));
    assert(copy.buffer.active.length <= 208);
    await screen.write("\x1b[");
    assert.equal(screen.checkpoint(), false);
    await screen.write("32m");
    assert.equal(screen.checkpoint(), true);
    for (let i = 0; i < 80; i++) await screen.write("x".repeat(4096));
    assert(screen.bytes <= RECENT_BYTES);
    assert(screen.saved.seq > 0);
  } finally {
    screen.dispose();
    copy.dispose();
  }
});

const fixtureChild = `
const fs=require('node:fs'),cp=require('node:child_process');
const outfile=process.argv[1];
if(process.argv[2]==='tree'){const child=cp.spawn(process.execPath,['-e','setInterval(()=>{},5000)'],{stdio:'ignore'});fs.writeFileSync(outfile+'.pid',String(child.pid));}
fs.writeFileSync(outfile,JSON.stringify({cwd:process.cwd(),args:process.argv.slice(3),tty:process.stdin.isTTY&&process.stdout.isTTY}));
process.stdin.setRawMode(true);process.stdin.resume();process.stdout.write('Ready 東京');
process.stdout.on('resize',()=>process.stdout.write('Grid '+process.stdout.columns+'x'+process.stdout.rows));
process.stdin.on('data',b=>{if(b.toString()==='q')process.exit(0);process.stdout.write('seen '+b);});
`;

async function fixture(t, tree = false, assembled = false) {
  const root = mkdtempSync(join(tmpdir(), "council-terminal-"));
  const cwd = join(root, "projet café partagé");
  mkdirSync(cwd);
  const app = await startServer({ root, port: 0 });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const c = app.channels,
    channelId = c.create({ title: "Terminals" }).channel.id;
  const member = c.join(channelId, {
    invite: c.channel(channelId).invite,
    engine: "general",
    name: "Test",
  });
  const seat = c.seats.create(channelId, {
    name: "Console",
    engine: "fixture",
    requestedCwd: cwd,
  });
  const launchId = randomUUID(),
    seatId = seat.id;
  if (assembled) {
    c.lead.set(channelId, seatId, { leadKind: "orchestrator", version: seat.version });
    await c.launch.reserve(channelId, seatId, { requestId: "lead", startId: launchId, mode: "terminal", suggestTeam: true });
  } else c.run(
    "INSERT INTO channel_seat_runs(id,seatId,periodId,agentId,state) VALUES(?,?,?,?,'starting')",
    launchId,
    seatId,
    c.periods.currentId(channelId),
    member.self.id,
  );
  app.terminalHost.inputAllowed = () => true;
  const report = join(root, "report");
  const args = {
    channelId,
    seatId,
    launchId,
    executable: process.execPath,
    argv: [
      "-e",
      fixtureChild,
      "--",
      report,
      tree ? "tree" : "single",
      "two words",
      "déjà ☃",
    ],
    cwd,
    env: {
      PATH: process.env.PATH,
      TERM: "xterm-256color",
      // Windows Node 24 needs SystemRoot for crypto initialization in the PTY.
      ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}),
    },
  };
  const started = await app.terminalHost.start(args);
  await until(() => existsSync(report) && readFileSync(report, "utf8"));
  const browser = (await (await fetch(app.url + "/api/bootstrap")).json())
    .token;
  const base = "/api/channels/" + channelId + "/seats/" + seatId + "/terminal";
  const request = (url, body, token = browser, extra = {}) =>
    fetch(app.url + url, {
      method: body ? "POST" : "GET",
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        "Content-Type": "application/json",
        ...extra,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  async function attach() {
    const res = await request(base);
    assert.equal(res.status, 200);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    async function frame() {
      while (!buf.includes("\n")) {
        const { value, done } = await reader.read();
        if (done) throw Error("Stream ended");
        buf += value;
      }
      const nl = buf.indexOf("\n"),
        f = JSON.parse(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      return f;
    }
    const first = await frame();
    assert.equal(first.type, "attached");
    return { id: first.attachmentId, frame, reader };
  }
  return {
    app,
    c,
    root,
    cwd,
    channelId,
    seatId,
    launchId,
    started,
    member,
    report,
    args,
    base,
    request,
    attach,
  };
}

test(
  "browser terminal stream, credential boundary, exclusive ordered input and reconnect",
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t);
    const { app, base, request, attach } = f;
    assert.equal((await app.terminalHost.start(f.args)).pid, f.started.pid);
    assert.deepEqual(JSON.parse(readFileSync(f.report, "utf8")), {
      cwd: realpathSync(f.cwd),
      args: ["two words", "déjà ☃"],
      tty: true,
    });
    for (const token of [app.control, f.member.token, ""])
      for (const [path, body] of [
        [base, null],
        [base + "/input", {}],
        [base + "/resize", {}],
        [base + "/close", {}],
      ])
        assert.equal((await request(path, body, token)).status, 403);
    const foreign = base.replace(f.seatId, randomUUID());
    assert.equal((await request(foreign)).status, 404);
    const a = await attach(),
      b = await attach();
    const post = (op, body) => request(base + "/" + op, body);
    const claim = async (id, takeover = false) =>
      (await post("claim", { attachmentId: id, takeover })).json();
    const first = await claim(a.id);
    assert.equal((await claim(b.id)).code, "lease_held");
    const second = await claim(b.id, true),
      body = { attachmentId: b.id, leaseId: second.leaseId };
    assert.equal(
      (
        await post("input", {
          attachmentId: a.id,
          leaseId: first.leaseId,
          order: 1,
          data: "X",
        })
      ).status,
      409,
    );
    assert.equal(
      (await post("input", { ...body, order: 2, data: "X" })).status,
      409,
    );
    assert.equal(
      (await post("resize", { ...body, order: 1, cols: 56, rows: 14 })).status,
      200,
    );
    assert.equal(
      (await post("input", { ...body, order: 2, data: "hi" })).status,
      200,
    );
    await until(() =>
      app.terminalHost.screens
        .get(f.seatId)
        .screen.term.buffer.active.getLine(0)
        .translateToString(true)
        .includes("seen hi"),
    );
    await b.reader.cancel();
    await until(() => !app.terminalHost.screens.get(f.seatId).lease);
    const replay = await attach();
    assert.equal((await replay.frame()).type, "checkpoint");
    const control = await claim(a.id);
    f.c.periods.stop(f.channelId, {
      periodId: f.c.periods.currentId(f.channelId),
    });
    assert.equal(
      (
        await post("input", {
          attachmentId: a.id,
          leaseId: control.leaseId,
          order: 1,
          data: "x",
        })
      ).status,
      409,
    );
    assert.equal((await post("close", { launchId: randomUUID() })).status, 409);
    assert.equal(
      (await (await post("close", { launchId: f.launchId })).json()).status,
      "exited",
    );
    const retained = await attach();
    assert.equal((await retained.frame()).type, "checkpoint");
    await Promise.all([
      a.reader.cancel(),
      replay.reader.cancel(),
      retained.reader.cancel(),
    ]);
  },
);

test(
  "delete waits for terminal tree exit and preserves an unknown owner's directory",
  { timeout: 20000 },
  async (t) => {
    const f = await fixture(t, true);
    const grandchild = Number(readFileSync(f.report + ".pid", "utf8"));
    assert.throws(() => f.c.remove(f.channelId), /terminal exit/);
    const closed = await f.app.terminalHost.close(
      f.channelId,
      f.seatId,
      f.launchId,
    );
    assert.equal(closed.status, "exited");
    assert.throws(() => process.kill(grandchild, 0), { code: "ESRCH" });
    f.c.run(
      "UPDATE channel_seat_runs SET pid=?,processIdentity=NULL,processStatus='unknown' WHERE id=?",
      process.pid,
      f.launchId,
    );
    f.app.terminalHost.forget(f.seatId);
    await assert.rejects(
      f.app.channelSessions.delete(f.channelId),
      /terminal exit/,
    );
    assert(existsSync(f.cwd));
    assert.equal(
      f.app.terminalHost.get(f.channelId, f.seatId).status,
      "unknown",
    );
  },
);

test("Stop with retro closes the assembled lead and its child after wrap-up and keeps invited sessions", { timeout: 20000 }, async (t) => {
  const f = await fixture(t, true, true);
  const { c, channelId: id, seatId, launchId } = f;
  const lead = await claimSeat({ joinFile: c.launch.joinFile(launchId), engine: "fixture", sessionName: "lead", actualCwd: f.cwd });
  assert.equal(c.channel(id).orchestratorId, lead.self.id);
  const child = Number(readFileSync(f.report + ".pid", "utf8"));
  const periodId = c.periods.currentId(id);
  const status = () => c.periods.operation(id).seats.find((s) => s.seatId === seatId).quietState;
  c.periods.stop(id, { periodId, retro: true });
  assert.equal(status(), "still_stopping");
  for (const agentId of [lead.self.id, f.member.self.id]) {
    assert.equal(c.terminalHost.get(id, seatId).status, "running");
    c.periods.wrapUp(id, c.agent(id, agentId), {
      ...c.periods.grant(id, agentId), submissionId: randomUUID(), wentWell: "Saved the handoff",
    });
  }
  assert.ok(c.channel(id).stoppedAt);
  assert.throws(() => c.periods.continue(id, { requestId: "early", stoppedPeriodId: periodId, seatIds: [seatId] }), /still closing/);
  await until(() => status() === "closed");
  assert.throws(() => process.kill(child, 0), { code: "ESRCH" });
  assert.equal(c.terminalHost.owners(id).length, 0);
  assert.ok(c.agent(id, lead.self.id).leftAt);
  assert.equal(c.agent(id, f.member.self.id).leftAt, null);
  assert.equal(c.periods.operation(id).seats.find((s) => s.agentId === f.member.self.id).quietState, "externally_controlled");
  assert.equal(c.periods.plan(c.seats.get(id, seatId)).plan, "fresh_context");
  assert.equal(c.channel(id).leadSeatId, seatId);
  assert.ok(existsSync(f.cwd));
});

for (const action of ["end", "archive", "remove", "shutdown", "delete"]) {
  test(
    action + " closes the Council PTY and descendant",
    { timeout: 20000 },
    async (t) => {
      const f = await fixture(t, true),
        id = f.channelId,
        seatId = f.seatId;
      const grandchild = Number(readFileSync(f.report + ".pid", "utf8"));
      const api = "/api/channels/" + id + "/";
      const before = await (await f.request("/api/server-status")).json();
      assert.equal(before.ownedTerminals, 1);
      assert.equal(before.restartAllowed, false);
      if (action === "shutdown") {
        await f.app.close();
      } else {
        let path = action;
        if (action === "archive") {
          const periodId = f.c.periods.currentId(id);
          f.c.periods.stop(id, { periodId });
          f.c.periods.closeStop(id, { periodId });
        } else if (action === "remove") {
          f.c.run(
            "UPDATE channel_period_bindings SET seatId=? WHERE agentId=? AND revokedAt IS NULL",
            seatId,
            f.member.self.id,
          );
          path = "agents/" + f.member.self.id + "/remove";
        }
        const response = await f.request(
          api + path,
          action === "archive" ? { archived: true } : {},
        );
        assert.equal(response.status, 200, await response.text());
        if (action !== "delete")
          assert.equal(f.app.terminalHost.get(id, seatId).status, "exited");
      }
      assert.throws(() => process.kill(grandchild, 0), { code: "ESRCH" });
      assert(
        existsSync(f.cwd),
        "user-selected working directories survive cleanup",
      );
    },
  );
}

test("restart reconciles recorded process identity without starting a terminal", async (t) => {
  const f = await fixture(t);
  const result = await f.app.terminalHost.close(
    f.channelId,
    f.seatId,
    f.launchId,
  );
  assert.equal(result.status, "exited");
  // A recorded owner at server startup has no live handle in the new process.
  await f.app.close();
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(join(f.root, "channels.sqlite"));
  db.prepare(
    "UPDATE channel_seat_runs SET processStatus='running',processTty=NULL WHERE id=?",
  ).run(f.launchId);
  db.close();
  const restored = await startServer({ root: f.root, port: 0 });
  try {
    assert.equal(
      restored.terminalHost.get(f.channelId, f.seatId).status,
      "unknown",
    );
    assert.equal(
      restored.terminalHost.browserSummary(f.channelId, f.seatId).available,
      false,
    );
    if (process.platform !== "win32")
      assert.equal(
        restored.terminalHost.reconcile(f.channelId, f.seatId).status,
        "exited",
      );
    assert.match(
      restored.terminalHost.available("win32", "10.0.17134", "x64").reason,
      /1809.*17763/,
    );
    assert.equal(
      restored.terminalHost.available("win32", "10.0.17763", "x64").available,
      true,
    );
    assert.equal(
      restored.terminalHost.available("darwin", "27", "ia32").available,
      false,
    );
  } finally {
    await restored.close();
  }
});

test("quick start carries all three launch prompts through real terminals and the protected helper", { timeout: 90000 }, async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "council-pty-")));
  const root = join(base, "Data"), projectPath = join(base, "Café project");
  mkdirSync(projectPath);
  const app = await startServer({ root, port: 0, participantOptions: { catalog: { list: assert.fail }, sessionFactory: assert.fail } });
  t.after(async () => {
    await app.close();
    rmSync(base, { recursive: true, force: true });
  });
  const c = app.channels;
  const fake = fileURLToPath(new URL("../fixtures/terminal-join.mjs", import.meta.url));
  c.launch.tools = async (engine) => ({
    executable: { path: process.execPath, command: process.execPath, args: [fake, engine] },
    models: [{ id: "fixture", isDefault: true, efforts: ["high"] }],
    version: "fixture", help: async () => "--dangerously-bypass-approvals-and-sandbox -C -m -c --model --dangerously-skip-permissions --effort --session-id -i",
  });
  const engines = ["codex", "claude", "antigravity"];
  const result = await kickoff(c, {
    requestId: randomUUID(), purpose: "Café — clipboard", projectPath, start: true,
    lead: { engine: "codex", model: "fixture", effort: "high" },
    workers: [{ engine: "claude", role: "Builder" }, { engine: "antigravity", role: "Reviewer" }],
  });
  const id = result.snapshot.channel.id;
  assert.deepEqual(result.results.map((r) => r.mode || r.code), ["terminal", "terminal", "terminal"]);
  const reports = engines.map((engine) => join(projectPath, `${engine}.json`));
  await until(() => reports.every((path) => existsSync(path) && readFileSync(path, "utf8")), 1500);
  for (const file of reports) {
    const record = JSON.parse(readFileSync(file, "utf8"));
    assert.ok(record.joined, `Terminal failed while ${record.failed}`);
    if (record.engine === "codex") assert.equal(c.channel(id).orchestratorId, record.id);
  }
  const messages = c.history(id, null).events.filter((e) => e.type === "message" && e.recipientId === "human");
  assert.deepEqual(messages.map((e) => e.payload.text).sort(), engines.map((e) => `${e} joined from a terminal`).sort());
  assert.equal(c.terminalHost.owners(id).length, 3);
  // Advance the quiet interval without sleeping through it in every test.
  // Only the fixture children show these prompts. No real CLI is launched.
  const runs = [...c.terminalHost.screens.values()];
  await until(() => runs.every((r) => r.screen.lines().some((line) => line.trim() === ">")));
  let now = Date.now();
  const wake = new TerminalWake(c, c.terminalHost, { now: () => now });
  c.message(id, null, { text: "Follow-up in the terminal", to: "everyone" });
  wake.tick();
  now += QUIET_MS + 1;
  wake.tick();
  await until(() => engines.every((engine) => existsSync(join(projectPath, engine + ".awake"))));
  const periodId = c.periods.currentId(id);
  c.periods.stop(id, { periodId });
  c.periods.closeStop(id, { periodId });
  await until(() => c.terminalHost.owners(id).length === 0, 500);
  assert.ok(c.channel(id).stoppedAt);
  assert.ok(existsSync(projectPath));
});

test("Show terminals opens the last terminal shown, else the lead's, else the first", async () => {
  const { defaultTerminalSeat } = await import("../web/channel-terminal.js");
  const seats = [
    { id: "a", terminal: { status: "running" } },
    { id: "lead", terminal: { status: "running" } },
    { id: "gone", terminal: { status: "running" }, retiredAt: 5 },
    { id: "none" },
  ];
  assert.equal(defaultTerminalSeat(seats, { last: "a", leadSeatId: "lead" }), "a");
  assert.equal(defaultTerminalSeat(seats, { last: "gone", leadSeatId: "lead" }), "lead", "a member taken off the team");
  assert.equal(defaultTerminalSeat(seats, { last: "none", leadSeatId: "none" }), "a", "no terminal: the first that has one");
  assert.equal(defaultTerminalSeat([{ id: "none" }], {}), null, "nothing to show");
});

test("a CLI that died before joining is confirmed gone, on Windows too", async () => {
  const { spawnSync } = await import("node:child_process");
  const { treeAbsent } = await import("../src/channel-terminal-process.js");
  const record = { pid: spawnSync(process.execPath, ["-e", ""]).pid };
  assert.equal(treeAbsent(record, { unjoined: true }), true);
  // A joined member did work, and Windows can't prove it left nothing behind.
  assert.equal(treeAbsent(record), process.platform !== "win32");
  assert.equal(treeAbsent({ pid: process.pid }, { unjoined: true }), false);
});
