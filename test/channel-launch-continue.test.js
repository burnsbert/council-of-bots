import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";

// No real agent CLI: any catalog lookup or session start fails the test instead.
const realToolReached = (what) => { throw new Error(`Test reached the real ${what}; use a fake`); };
const noRealTools = {
  catalog: { list: async () => realToolReached("tool catalog"), resolve: async () => realToolReached("tool catalog"), public: (engines) => engines },
  sessionFactory: () => realToolReached("agent session factory"),
};
import { claimSeat } from "../src/channel-access.js";

// Continue for Council-started seats (team-setup-contract.md section 8). Tools and
// the terminal host are fakes: no agent CLI runs here.
const help = "  --model <m>\n  --effort <e>\n  --session-id <uuid>\n  --resume [id]\n  --dangerously-skip-permissions";
async function fixture(t, { terminal = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "council-continue-launch-"));
  const app = await startServer({ root, port: 0, participantOptions: noRealTools });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const c = app.channels, started = [];
  c.launch.tools = async (engine) => engine === "claude"
    ? { executable: { command: "/fake/claude", args: [], path: "/fake/claude" }, version: "2.1.345", models: [], help: async () => help }
    : { executable: null };
  c.launch.verified = { claude: { resume: ["2.1."] } };
  if (!terminal) c.terminalHost.available = () => ({ available: false, reason: "Council terminals are off in this test" });
  if (terminal) {
    // Stands in for the real host: records the start and marks the process running.
    c.terminalHost.available = () => ({ available: true });
    c.terminalHost.start = (spec) => {
      started.push(spec);
      c.run("UPDATE channel_seat_runs SET processStatus='running',processStartedAt=? WHERE id=?", c.now(), spec.launchId);
      return { ...spec, status: "running" };
    };
  }
  const id = c.create({ title: "Continue starts" }).channel.id;
  async function call(path, body, token = app.control) {
    const response = await fetch(app.url + "/api/channels/" + id + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json() };
  }
  const seat = (await call("/seats", { name: "Ada", engine: "claude" })).data;
  const stop = async () => {
    const periodId = c.periods.currentId(id);
    await call("/periods/stop", { periodId });
    await call("/periods/stop-now", { periodId });
    return periodId;
  };
  const resume = async (stoppedPeriodId, seatIds = [seat.id]) =>
    (await call("/periods/continue", { requestId: "c-" + stoppedPeriodId, stoppedPeriodId, seatIds, focus: "Next" })).data;
  const attempt = () => c.get("SELECT * FROM channel_reconnects WHERE seatId=? AND superseded=0 ORDER BY rowid DESC LIMIT 1", seat.id);
  const launched = async (skip = null) => {
    for (let i = 0; i < 100; i++) {
      const run = c.get("SELECT * FROM channel_seat_runs WHERE seatId=? AND attemptId IS NOT NULL ORDER BY rowid DESC LIMIT 1", seat.id);
      // Done once the join file is written and, for a terminal seat, the host has the process.
      if (run && run.id !== skip && existsSync(c.launch.joinFile(run.id)) && (run.mode !== "terminal" || run.processStatus)) return run;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("Continue never started the seat");
  };
  const claim = (run, sessionName = "s-" + run.id.slice(0, 8)) =>
    claimSeat({ joinFile: c.launch.joinFile(run.id), engine: "claude", sessionName, actualCwd: seat.cwd });
  return { app, c, id, call, seat, stop, resume, attempt, launched, claim, started };
}

test("a planned seat that never started gets its first start from Continue, and the claim confirms the attempt with the catch-up", async (t) => {
  const { c, id, seat, stop, resume, attempt, launched, claim, call } = await fixture(t);
  await resume(await stop());
  assert.equal(attempt().plan, "fresh_context");
  const run = await launched();
  assert.equal(run.attemptId, attempt().id);
  assert.equal(run.mode, "manual", "paste-a-command when Council terminals are off");
  assert.equal(attempt().outcome, "checking", "the managed-session starter leaves it alone");
  assert.equal((await call(`/seats/${seat.id}/start-command`)).data.startId, run.id);
  const joined = await claim(run);
  assert.match(joined.projectGuidance, /existing project/);
  assert.equal(attempt().outcome, "confirmed");
  assert.equal(attempt().confirmedMode, "fresh_context");
  assert.ok(c.get("SELECT 1 FROM channel_events WHERE channelId=? AND type='period.seat-outcome' AND json_extract(payload,'$.outcome')='confirmed' AND json_extract(payload,'$.attemptId')=?", id, attempt().id), "the confirmation is announced");
  assert.ok(joined.catchUp, "a returning member gets the catch-up");
  assert.equal(c.periods.continueOperation(c.periods.currentId(id)).phase, "working");
});

test("a terminal seat whose process exited is started again on Continue, resuming its confirmed session on a verified version", async (t) => {
  const { c, seat, stop, resume, attempt, launched, claim, started, call } = await fixture(t, { terminal: true });
  const first = (await call("/seats/start", { requestId: "s1", seatIds: [seat.id] })).data.results[0];
  assert.equal(first.mode, "terminal");
  const sessionId = started[0].argv[started[0].argv.indexOf("--session-id") + 1];
  const run = c.get("SELECT * FROM channel_seat_runs WHERE id=?", first.startId);
  await claim(run, sessionId);
  c.terminalHost.emit("exit", { channelId: c.get("SELECT channelId FROM channel_seats WHERE id=?", seat.id).channelId, seatId: seat.id, launchId: first.startId, code: 0, at: c.now(), status: "exited" });
  c.run("UPDATE channel_seat_runs SET processStatus='exited' WHERE id=?", first.startId);
  await resume(await stop());
  assert.equal(attempt().plan, "fresh_context");
  const again = await launched();
  assert.equal(started.length, 2);
  assert.equal(started[1].launchId, again.id);
  assert.deepEqual(started[1].argv.slice(-3, -1), ["--resume", sessionId]);
  await claim(again, sessionId);
  assert.equal(attempt().confirmedMode, "resume");
});

test("a seat whose process may still be running is unavailable until its exit is confirmed", async (t) => {
  const { c, seat, stop, resume, attempt, call } = await fixture(t, { terminal: true });
  const first = (await call("/seats/start", { requestId: "s1", seatIds: [seat.id] })).data.results[0];
  c.run("UPDATE channel_seat_runs SET processStatus='unknown',state='unknown' WHERE id=?", first.startId);
  await resume(await stop());
  assert.equal(attempt().plan, "unavailable");
  assert.match(attempt().reason, /exit/i);
});

test("pressing Start on a seat with an open Continue attempt answers that attempt instead of stranding it", async (t) => {
  const { c, id, seat, stop, resume, attempt, claim, call } = await fixture(t);
  const member = c.join(id, { invite: c.channel(id).invite, name: "Zed", engine: "claude", sessionName: "zed" });
  void member;
  const first = (await call("/seats/start", { requestId: "s1", seatIds: [seat.id] })).data.results[0];
  await claim(c.get("SELECT * FROM channel_seat_runs WHERE id=?", first.startId), "ada-1");
  await resume(await stop());
  assert.equal(attempt().plan, "manual_reconnect", "the old member is still present, so Continue asks it first");
  const pressed = (await call("/seats/start", { requestId: "s2", seatIds: [seat.id] })).data.results[0];
  assert.equal(pressed.mode, "manual", JSON.stringify(pressed));
  const run = c.get("SELECT * FROM channel_seat_runs WHERE id=?", pressed.startId);
  assert.equal(run.attemptId, attempt().id);
  await claim(run, "ada-2");
  assert.equal(attempt().outcome, "confirmed");
});

test("Retry replaces a Continue start that lapsed with no process, but not one still in progress", async (t) => {
  const { c, id, seat, stop, resume, attempt, launched, call } = await fixture(t);
  const stopped = await stop();
  await resume(stopped);
  const run = await launched();
  const periodId = c.periods.currentId(id);
  const retry = () => call("/periods/retry-seat", { periodId, seatId: seat.id, priorAttemptId: attempt().id, requestId: "r-" + Math.random() });
  assert.equal((await retry()).status, 409, "its join link is still live");
  c.now = ((now) => () => now + 11 * 60000)(c.now());
  assert.equal((await retry()).status, 200);
  assert.equal(c.get("SELECT state FROM channel_seat_runs WHERE id=?", run.id).state, "failed");
  const replacement = await launched(run.id);
  assert.equal(replacement.attemptId, attempt().id, "the retry's attempt starts a new run");
});
