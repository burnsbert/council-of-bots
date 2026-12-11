import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startServer } from "../src/server.js";
import { claimSeat } from "../src/channel-access.js";
import { ChannelTerminalHost } from "../src/channel-terminal-host.js";
import { ARG_LIMIT, backgroundPlan } from "../src/channel-launch-profiles.js";
import {
  ChannelClaudeBackground, claudeArgs, listStatus, parseAgents, startOutcome, workInFolder,
} from "../src/channel-claude-background.js";

// Claude's background host (claude-background-contract.md). No real claude runs:
// a fake in this file answers --bg, agents --json and stop, and a harmless node
// script plays `claude attach`. Shapes follow what `claude agents --json` printed
// on a Mac (2.1.345), scrubbed of names, paths and IDs.
const SID = "00000000-0000-4000-8000-00000000000a";
const bgEntry = (over = {}) => ({ id: "a1b2c3d4", sessionId: SID, kind: "background", name: "x", cwd: "/w", startedAt: 2000, state: "blocked", ...over });
const interactive = (over = {}) => ({ sessionId: SID, kind: "interactive", name: "a1b2c3d4 notes", cwd: "/w", pid: 1, startedAt: 1000, status: "idle", ...over });

test("only the agreed claude commands pass the guard", () => {
  for (const ok of [["--bg", "--session-id", SID, "hi"], ["agents", "--json"], ["agents", "--json", "--all"], ["attach", "a1b2c3d4"], ["stop", "a1b2c3d4"]])
    assert.deepEqual(claudeArgs(ok), ok);
  for (const bad of [["rm", "a1b2c3d4"], ["respawn", "--all"], ["logs", "a1b2c3d4"], ["agents"], ["agents", "--json", "--cwd", "/w"],
    ["kill", "a1b2c3d4"], ["attach", "part of a name"], ["attach"], ["stop", "a1b2c3d4", "x"], ["--resume", SID], []])
    assert.throws(() => claudeArgs(bad), /doesn't run claude|Invalid/, JSON.stringify(bad));
});

test("a list read is an array of objects, or nothing", () => {
  assert.deepEqual(parseAgents(JSON.stringify([bgEntry()])), [bgEntry()]);
  for (const bad of ["", "not json", "{}", "[1]", "[[]]", "null"]) assert.equal(parseAgents(bad), null, bad);
});

test("a --bg start is matched by Council's session ID, cross-checked with the printed ID, and never by an interactive entry", () => {
  const since = 1500;
  assert.equal(startOutcome({ ok: true, output: "Started a1b2c3d4" }, [bgEntry()], SID, since).status, "running");
  assert.equal(startOutcome({ ok: true, output: "Started." }, [bgEntry()], SID, since).status, "running", "nothing printed: the list decides");
  const mismatch = startOutcome({ ok: true, output: "Started ffff0000" }, [bgEntry(), bgEntry({ id: "ffff0000", sessionId: randomUUID() })], SID, since);
  assert.equal(mismatch.status, "unknown");
  assert.match(mismatch.reason, /printed ffff0000, but lists this session as a1b2c3d4/);
  // Missing ID: an interactive entry with the same session ID is not a background session.
  const missing = startOutcome({ ok: true, output: "Started." }, [interactive()], SID, since);
  assert.equal(missing.status, "unknown");
  assert.match(missing.reason, /can't find; check claude agents/);
  // Fallback (decision f249107a): --bg kept its own session ID, but printed a listed ID that started after --bg.
  const own = bgEntry({ sessionId: randomUUID() });
  const fallback = startOutcome({ ok: true, output: "Started a1b2c3d4" }, [own], SID, since);
  assert.deepEqual([fallback.status, fallback.entry, fallback.keptSessionId], ["running", own, false]);
  assert.equal(startOutcome({ ok: true, output: "Started a1b2c3d4" }, [bgEntry({ sessionId: randomUUID(), startedAt: 1000 })], SID, since).status,
    "unknown", "an older session with that ID isn't this start");
  const failed = startOutcome({ ok: false, output: "", error: "\nError: not logged in\nmore" }, [], SID, since);
  assert.deepEqual([failed.status, failed.reason], ["failed", "Error: not logged in"]);
  assert.equal(startOutcome({ ok: true, output: "" }, null, SID, since).status, "unknown", "a failed read after a start proves nothing");
});

test("status comes from Claude's lists by exact ID: unknown state words stay running, a failed read changes nothing", () => {
  assert.deepEqual(listStatus([bgEntry({ state: "pondering" })], null, "a1b2c3d4"), { status: "running", state: "pondering", cwd: "/w" });
  assert.deepEqual(listStatus(null, null, "a1b2c3d4"), { status: null });
  assert.deepEqual(listStatus([], null, "a1b2c3d4"), { status: null }, "the --all read failed");
  assert.deepEqual(listStatus([interactive()], [bgEntry({ state: "done" })], "a1b2c3d4"), { status: "exited" });
  assert.equal(listStatus([interactive()], [interactive()], "a1b2c3d4").status, "unknown", "a name containing the ID is not the session");
  assert.equal(listStatus([bgEntry({ id: "a1b2c3d4x" })], [bgEntry({ id: "a1b2c3d" })], "a1b2c3d4").status, "unknown", "no prefix matches");
});

test("the background plan is off on any OS without a baseline, and falls back for shims, missing flags and long arguments", () => {
  const helpText = "  --bg, --background\n  --model <m>\n  --effort <e>\n  --session-id <uuid>\n  agents [options]\n  attach <id|name>\n  stop|kill <id>";
  const seat = { engine: "claude", cwd: "/w", model: "opus", effort: "high" };
  const base = { seat, prompt: "Join first", cliVersion: "2.1.345", helpText, executable: { command: "/x/claude", args: [] }, model: { resolvedModel: "opus" }, newSessionId: SID, platform: "darwin" };
  const on = { darwin: { baseline: "2.1.345", resume: [] }, linux: { baseline: null, resume: [] }, win32: { baseline: null, resume: [] } };
  assert.equal(backgroundPlan({ ...base, verified: on }).mode, "claude_bg");
  assert.equal(backgroundPlan(base), null, "the shipped switch is off");
  assert.equal(backgroundPlan({ ...base, verified: on, platform: "linux" }), null, "tested on macOS only");
  assert.equal(backgroundPlan({ ...base, verified: on, seat: { ...seat, engine: "codex" } }), null);
  assert.equal(backgroundPlan({ ...base, verified: on, executable: { command: "C:\\x\\claude.cmd", args: [] } }), null);
  assert.equal(backgroundPlan({ ...base, verified: on, helpText: helpText.replace("--bg, ", "") }), null);
  assert.equal(backgroundPlan({ ...base, verified: on, prompt: "x".repeat(ARG_LIMIT + 1) }), null);
  assert.equal(backgroundPlan({ ...base, verified: on, resume: { nativeSessionId: SID } }).launchMode, "fresh", "no resume until a version is on the resume list");
});

// --- Owner tests through the real routes, with a fake claude ---

function fakeClaude() {
  const fake = { sessions: new Map(), calls: [], keepSessionId: true, print: true, listed: true, fail: false, listFails: false, ignoreStop: false, n: 0 };
  fake.cli = async (argv, options = {}) => {
    claudeArgs(argv);
    fake.calls.push(argv);
    const [command] = argv;
    if (command === "--bg") {
      if (fake.fail) return { code: 1, stdout: "", stderr: "Error: not logged in" };
      const id = `bg${String(++fake.n).padStart(6, "0")}`;
      const sessionId = fake.keepSessionId ? argv[argv.indexOf("--session-id") + 1] : randomUUID();
      if (fake.listed) fake.sessions.set(id, { id, sessionId, kind: "background", name: "member", cwd: options.cwd, startedAt: Date.now(), state: "blocked" });
      return { code: 0, stdout: fake.print ? `Started background session ${fake.printOther ?? id}\n` : "Started.\n", stderr: "" };
    }
    if (command === "agents") {
      if (fake.listFails) return { code: 1, stdout: "", stderr: "no" };
      const all = argv.includes("--all");
      const entries = [...fake.sessions.values()].filter((e) => !e.gone && (all || !e.stopped)).map(({ stopped, gone, ...e }) => e);
      return { code: 0, stdout: JSON.stringify([interactive({ sessionId: randomUUID() }), ...entries]), stderr: "" };
    }
    if (command === "stop") {
      const entry = fake.sessions.get(argv[1]);
      if (entry && !fake.ignoreStop) entry.stopped = true;
      return { code: entry ? 0 : 1, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "" };
  };
  return fake;
}
const noRealTools = {
  catalog: { list: async () => { throw new Error("real catalog reached"); }, resolve: async () => { throw new Error("real catalog reached"); }, public: (e) => e },
  sessionFactory: () => { throw new Error("real session factory reached"); },
};
const help = `  --bg, --background   Start the session in the background
  --model <m>
  --effort <e>
  --session-id <uuid>
  --resume [id]
  agents [options]     Manage background agents
  attach <id|name>     Open a background session
  stop|kill <id>       Stop a background session`;

async function fixture(t, { on = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "council-bg-"));
  const app = await startServer({ root, port: 0, participantOptions: noRealTools });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const c = app.channels;
  c.launch.tools = async (engine) => engine === "claude"
    ? { executable: { command: "/fake/claude", args: [], path: "/fake/claude" }, version: "2.1.345", models: [{ id: "opus" }], help: async () => help }
    : { executable: null };
  c.launch.verified = { claude: { baseline: null, resume: [] } };
  c.launch.backgroundVerified = { [process.platform]: { baseline: on ? "2.1.345" : null, resume: [] } };
  const bg = c.terminalHost.background, fake = fakeClaude();
  bg.cli = fake.cli;
  bg.stopWait = 300;
  bg.pollEvery = 20;
  bg.attachSettle = 800;
  // `claude attach <id>` is a harmless node script: "fail" exits at once, "ok" stays attached.
  const attachScript = join(root, "fake-attach.cjs");
  writeFileSync(attachScript, `const [mode, , id] = process.argv.slice(2);
if (mode === "fail") { console.log("No background session matches " + id); process.exit(1); }
process.stdout.write("attached to " + id + "\\r\\n"); setInterval(() => {}, 1000);\n`);
  bg.attachMode = "ok";
  bg.claude = async () => ({ command: process.execPath, args: [attachScript, bg.attachMode] });
  const id = c.create({ title: "Background" }).channel.id;
  const browser = (await (await fetch(app.url + "/api/bootstrap")).json()).token;
  async function call(path, body, token = app.control) {
    const response = await fetch(app.url + "/api/channels/" + id + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: response.headers.get("content-type")?.startsWith("application/json") ? await response.json() : response };
  }
  const ada = (await call("/seats", { name: "Ada", engine: "claude", model: "opus", effort: "high" })).data;
  const run = (startId) => c.get("SELECT * FROM channel_seat_runs WHERE id=?", startId);
  return { app, c, id, call, ada, bg, fake, browser, run, root };
}

test("switched off, a claude seat never plans the background host; switched on, it plans claude --bg with Council's session ID", async (t) => {
  const off = await fixture(t, { on: false });
  assert.notEqual((await off.c.launch.planSeat(off.id, off.ada.id)).mode, "claude_bg");
  const preview = (await off.call(`/seats/start-preview?seatIds=${off.ada.id}`)).data.seats[0];
  assert.equal(preview.mode, "manual", "the preview never mentions the background host while it's off");
  const on = await fixture(t);
  const planned = await on.c.launch.planSeat(on.id, on.ada.id);
  assert.equal(planned.mode, "claude_bg");
  assert.deepEqual(planned.plan.argv.slice(0, 6), ["--bg", "--model", "opus", "--effort", "high", "--session-id"]);
  assert.equal(planned.plan.argv[6], planned.plan.requestedNativeId);
  on.c.launch.tools = async () => ({ executable: { command: "/fake/claude", args: [], path: "/fake/claude" }, version: "2.1.345", models: [{ id: "opus" }],
    help: async () => help.replace(/^ {2}attach.*$/m, "") });
  on.c.launch.helpCache.clear();
  assert.notEqual((await on.c.launch.planSeat(on.id, on.ada.id)).mode, "claude_bg", "a missing command means a Council terminal instead");
});

test("a background start records the exact ID and session separately from the folder, and a restart leaves it alone", async (t) => {
  const { c, id, call, ada, bg, fake, run } = await fixture(t);
  const result = (await call("/seats/start", { requestId: "s1", seatIds: [ada.id] })).data.results[0];
  assert.equal(result.mode, "claude_bg", JSON.stringify(result));
  const row = run(result.startId);
  assert.deepEqual([row.mode, row.processStatus, row.backgroundId, row.backgroundSessionId, row.requestedNativeId === row.backgroundSessionId, row.backgroundState],
    ["claude_bg", "running", "bg000001", row.requestedNativeId, true, "blocked"]);
  assert.equal(c.seats.get(id, ada.id).hostKind, "claude_bg");
  assert.equal(c.terminalHost.get(id, ada.id).backgroundId, "bg000001");
  assert.equal(c.terminalHost.owners(id).length, 1, "Delete and Archive wait for it");
  assert.equal(c.terminalHost.restartOwners().length, 0, "a Council restart doesn't end it");
  // A restart: both owners start up again on the same data; the background run stays running.
  for (const Host of [ChannelTerminalHost, ChannelClaudeBackground]) {
    const again = new Host(c);
    c.off("event", again.onChannelEvent);
  }
  assert.equal(run(result.startId).processStatus, "running");
  await bg.shutdown();
  assert.equal(fake.calls.filter(([command]) => command === "stop").length, 0, "shutdown stops no session");
  assert(fake.calls.every(([command]) => ["--bg", "agents"].includes(command)), JSON.stringify(fake.calls));
  // The member joins with the session ID Council chose.
  await claimSeat({ joinFile: c.launch.joinFile(result.startId), engine: "claude", sessionName: row.requestedNativeId, actualCwd: ada.cwd });
  assert.equal(run(result.startId).state, "joined");
});

test("missing ID: --bg succeeds but Claude lists no session with Council's ID, so the seat needs attention and nothing replaces it", async (t) => {
  const { call, ada, fake, run } = await fixture(t);
  fake.listed = false;
  const result = (await call("/seats/start", { requestId: "m1", seatIds: [ada.id] })).data.results[0];
  assert.equal(result.code, "start_unknown");
  assert.match(result.error, /can't find; check claude agents/);
  assert.deepEqual([run(result.startId).state, run(result.startId).processStatus], ["unknown", "unknown"]);
  const again = (await call("/seats/start", { requestId: "m2", seatIds: [ada.id] })).data.results[0];
  assert.equal(again.code, "already_running", "no second session while the first may be running");
});

test("the printed-ID fallback, an ID mismatch and a failed --bg", async (t) => {
  const { call, ada, fake, run } = await fixture(t);
  fake.keepSessionId = false;
  const fallback = (await call("/seats/start", { requestId: "f1", seatIds: [ada.id] })).data.results[0];
  const row = run(fallback.startId);
  assert.equal(row.processStatus, "running");
  assert.notEqual(row.backgroundSessionId, row.requestedNativeId);
  assert.match(row.reason, /didn't keep the session ID/);

  const second = await fixture(t);
  second.fake.printOther = "ffff0000";
  second.fake.sessions.set("ffff0000", { id: "ffff0000", sessionId: randomUUID(), kind: "background", name: "other", cwd: "/w", startedAt: 1 });
  const mismatch = (await second.call("/seats/start", { requestId: "x1", seatIds: [second.ada.id] })).data.results[0];
  assert.equal(mismatch.code, "start_unknown");
  assert.match(mismatch.error, /printed ffff0000/);

  const third = await fixture(t);
  third.fake.fail = true;
  const failed = (await third.call("/seats/start", { requestId: "e1", seatIds: [third.ada.id] })).data.results[0];
  assert.equal(failed.code, "start_failed");
  assert.match(failed.error, /couldn't start it: Error: not logged in/);
  assert.equal(third.run(failed.startId).state, "failed");
  third.fake.fail = false;
  assert.equal((await third.call("/seats/start", { requestId: "e2", seatIds: [third.ada.id] })).data.results[0].mode, "claude_bg", "Start again works");
});

test("refresh follows Claude's lists: unknown state words, failed reads, stopped sessions and sessions in neither list", async (t) => {
  const { c, id, call, ada, bg, fake, run } = await fixture(t);
  const { startId } = (await call("/seats/start", { requestId: "r1", seatIds: [ada.id] })).data.results[0];
  await claimSeat({ joinFile: c.launch.joinFile(startId), engine: "claude", sessionName: run(startId).requestedNativeId, actualCwd: ada.cwd });
  fake.sessions.get("bg000001").state = "pondering";
  await bg.refresh(id, ada.id);
  const summary = c.terminalHost.browserSummary(id, ada.id);
  assert.deepEqual([summary.status, summary.state, summary.stateKnown, summary.host], ["running", "pondering", false, "claude_bg"]);
  fake.listFails = true;
  fake.sessions.get("bg000001").gone = true;
  await bg.refresh(id, ada.id);
  assert.equal(run(startId).processStatus, "running", "a failed read is not an exit");
  fake.listFails = false;
  await bg.refresh(id, ada.id);
  assert.deepEqual([run(startId).processStatus, run(startId).state, run(startId).reason], ["unknown", "unknown", "Claude no longer lists this session"]);
});

test("the Human settles an unknown run only while Claude doesn't list it; a stopped session found in --all is exited and frees the seat", async (t) => {
  const { c, id, call, ada, bg, fake, run, browser } = await fixture(t);
  const { startId } = (await call("/seats/start", { requestId: "g1", seatIds: [ada.id] })).data.results[0];
  await claimSeat({ joinFile: c.launch.joinFile(startId), engine: "claude", sessionName: run(startId).requestedNativeId, actualCwd: ada.cwd });
  const settle = () => call(`/seats/${ada.id}/terminal/confirm_gone`, { launchId: startId }, browser);
  assert.equal((await settle()).data.code, "not_unknown");
  fake.sessions.get("bg000001").gone = true;
  await bg.refresh(id, ada.id);
  fake.sessions.get("bg000001").gone = false;
  assert.equal((await settle()).data.code, "still_listed");
  fake.sessions.get("bg000001").gone = true;
  const settled = await settle();
  assert.equal(settled.status, 200, JSON.stringify(settled.data));
  assert.deepEqual([run(startId).processStatus, run(startId).state], ["exited", "closed"]);

  const other = await fixture(t);
  const second = (await other.call("/seats/start", { requestId: "g2", seatIds: [other.ada.id] })).data.results[0];
  await claimSeat({ joinFile: other.c.launch.joinFile(second.startId), engine: "claude", sessionName: other.run(second.startId).requestedNativeId, actualCwd: other.ada.cwd });
  other.fake.sessions.get("bg000001").stopped = true;
  await other.bg.refresh(other.id, other.ada.id);
  assert.deepEqual([other.run(second.startId).processStatus, other.run(second.startId).state], ["exited", "closed"]);
  assert.equal(other.c.all("SELECT id FROM agents WHERE channelId=? AND leftAt IS NULL", other.id).length, 0, "the member left with its session");
});

test("attach: a fast-exiting client is attach_failed and changes nothing; a working one streams, and Close stops the session and confirms it", async (t) => {
  const { id, call, ada, bg, fake, run, browser } = await fixture(t);
  const { startId } = (await call("/seats/start", { requestId: "a1", seatIds: [ada.id] })).data.results[0];
  bg.attachMode = "fail";
  const failed = await call(`/seats/${ada.id}/terminal`, null, browser);
  assert.equal(failed.status, 409);
  assert.equal(failed.data.code, "attach_failed");
  assert.match(failed.data.error, /ended at once: No background session matches bg000001/);
  assert.equal(run(startId).processStatus, "running", "attach failure leaves the run as it was");
  assert.equal((await call(`/seats/${ada.id}/terminal`)).data.code, "browser_required", "the control credential gets no terminal");

  bg.attachMode = "ok";
  const stream = await call(`/seats/${ada.id}/terminal`, null, browser);
  assert.equal(stream.status, 200);
  const reader = stream.data.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  for (let i = 0; i < 40 && !text.includes("attached to bg000001"); i++) text += (await reader.read()).value ?? "";
  assert.match(text, /attached to bg000001/);
  const viewer = bg.screens.get(ada.id);
  assert(viewer?.pid, "one attach client for the seat");

  fake.ignoreStop = true;
  const unconfirmed = await call(`/seats/${ada.id}/terminal/close`, { launchId: startId }, browser);
  assert.equal(unconfirmed.data.status, "unknown");
  assert.equal(run(startId).reason, "Couldn't confirm it stopped");
  assert.deepEqual(fake.calls.filter(([command]) => command === "stop"), [["stop", "bg000001"]]);
  assert(viewer.childEnded || (await delay(200), viewer.childEnded), "the attach client ended");
  fake.ignoreStop = false;
  const closed = await call(`/seats/${ada.id}/terminal/close`, { launchId: startId }, browser);
  assert.equal(closed.data.status, "exited", JSON.stringify(closed.data));
  assert(fake.sessions.get("bg000001").stopped);
  assert(fake.calls.every(([command]) => ["--bg", "agents", "stop"].includes(command)), "only agreed commands ran");
  assert.equal(id.length, 36);
});

// --- The folder guard (decision b68181ee's condition) ---

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args],
  { cwd, env: gitEnv, stdio: ["ignore", "pipe", "pipe"] }).toString();
const isolatedGit = (args) => execFileSync("git", args, { encoding: "utf8", env: gitEnv, stdio: ["ignore", "pipe", "pipe"] });

test("work in a folder: uncommitted changes, another worktree, unpushed commits and an uncheckable repository keep it", (t) => {
  const base = mkdtempSync(join(tmpdir(), "council-work-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const plain = join(base, "plain");
  mkdirSync(plain);
  writeFileSync(join(plain, "notes.txt"), "x");
  assert.equal(workInFolder(plain, isolatedGit), null, "no git: nothing to lose that Council can see");

  const remote = join(base, "remote.git");
  git(base, "init", "-q", "--bare", remote);
  const folder = join(base, "seat"), repo = join(folder, "project");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a");
  assert.equal(workInFolder(folder, isolatedGit), "it has uncommitted changes", "a nested repository is found");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "a");
  assert.equal(workInFolder(folder, isolatedGit), "it holds commits that no remote has");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-q", "origin", "main");
  assert.equal(workInFolder(folder, isolatedGit), null, "clean, pushed and single: safe to delete");
  git(repo, "worktree", "add", "-q", "-b", "side", join(base, "side"));
  assert.match(workInFolder(folder, isolatedGit), /another worktree/);
  git(repo, "worktree", "remove", join(base, "side"));
  assert.equal(workInFolder(folder, isolatedGit), null);

  // A seat folder inside a bigger repository: only changes under the folder count.
  const sub = join(repo, "sub");
  mkdirSync(sub);
  writeFileSync(join(repo, "elsewhere.txt"), "x");
  assert.equal(workInFolder(sub, isolatedGit), null);
  writeFileSync(join(sub, "mine.txt"), "x");
  assert.equal(workInFolder(sub, isolatedGit), "it has uncommitted changes");

  const broken = () => { throw new Error("git missing"); };
  assert.equal(workInFolder(folder, broken), "it holds a git repository Council couldn't check");
  assert.equal(workInFolder(plain, broken), null);
});

test("Delete keeps a background member's folder that holds unsaved work, says where, and deletes a clean one", async (t) => {
  const { c, id, call, ada, run } = await fixture(t);
  const cy = (await call("/seats", { name: "Cy", engine: "claude", model: "opus" })).data;
  const started = (await call("/seats/start", { requestId: "d1", seatIds: [ada.id, cy.id] })).data.results;
  assert(started.every((r) => r.mode === "claude_bg"), JSON.stringify(started));
  const adaFolder = c.seats.directory(id, ada.id), cyFolder = c.seats.directory(id, cy.id);
  git(adaFolder, "init", "-q");
  writeFileSync(join(adaFolder, "draft.md"), "unsaved");
  const deleted = await call("/delete", {});
  assert.equal(deleted.status, 200, JSON.stringify(deleted.data));
  assert.deepEqual(deleted.data.keptFolders, [{ path: adaFolder, reason: "it has uncommitted changes" }]);
  assert(existsSync(join(adaFolder, "draft.md")), "the work is still there");
  assert(!existsSync(cyFolder), "a clean background folder is deleted");
  assert(started.every((r) => run(r.startId) == null), "the channel's records are gone");
});
