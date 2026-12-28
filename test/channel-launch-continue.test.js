import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";

// No real agent CLI: any catalog lookup or session start fails the test instead.
const realToolReached = (what) => { throw new Error(`Test reached the real ${what}; use a fake`); };
const noRealTools = {
  catalog: { list: async () => realToolReached("tool catalog"), resolve: async () => realToolReached("tool catalog"), public: (engines) => engines },
  sessionFactory: () => realToolReached("agent session factory"),
};
import { claimSeat, claimSession } from "../src/channel-access.js";

// These tests may run inside an agent session, whose own ID a blank claim would pick up.
for (const name of ["CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID", "CLAUDE_SESSION_ID", "ANTIGRAVITY_CONVERSATION_ID"]) delete process.env[name];

test("the join helper selects only the calling engine's exact session, with explicit identity first", () => {
  const env = { CODEX_THREAD_ID: "00000000-0000-0000-0000-000000000001",
    CLAUDE_CODE_SESSION_ID: "00000000-0000-0000-0000-000000000002",
    ANTIGRAVITY_CONVERSATION_ID: "00000000-0000-0000-0000-000000000003" };
  assert.equal(claimSession({ engine: "Codex CLI" }, env), env.CODEX_THREAD_ID);
  assert.equal(claimSession({ engine: "Claude Code", sessionName: " " }, env), env.CLAUDE_CODE_SESSION_ID);
  assert.equal(claimSession({ engine: "agy" }, env), env.ANTIGRAVITY_CONVERSATION_ID);
  assert.equal(claimSession({ engine: "codex", sessionId: "explicit" }, env), "explicit");
  assert.equal(claimSession({ engine: "codex" }, { CODEX_THREAD_ID: "latest" }), undefined);
  assert.equal(claimSession({ engine: "other" }, env), undefined);
});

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
  const initial = await claim(run, "");
  assert.equal(initial.self.sessionName, sessionId, "a blank claim preserves Claude's launch ID");
  assert.equal(c.get("SELECT nativeSessionId FROM channel_seat_runs WHERE id=?", run.id).nativeSessionId, sessionId);
  assert.equal(initial.self.name, "Ada");
  c.terminalHost.emit("exit", { channelId: c.get("SELECT channelId FROM channel_seats WHERE id=?", seat.id).channelId, seatId: seat.id, launchId: first.startId, code: 0, at: c.now(), status: "exited" });
  c.run("UPDATE channel_seat_runs SET processStatus='exited' WHERE id=?", first.startId);
  await resume(await stop());
  assert.equal(attempt().plan, "fresh_context");
  const again = await launched();
  assert.equal(started.length, 2);
  assert.equal(started[1].launchId, again.id);
  assert.deepEqual(started[1].argv.slice(-3, -1), ["--resume", sessionId]);
  assert.equal((await claim(again, sessionId)).self.name, "Ada", "an exact resume keeps its number");
  assert.equal(attempt().confirmedMode, "resume");
});

test("a resume request alone cannot prove the same context returned on Continue", async (t) => {
  const { c, id, seat, stop, resume, attempt, launched, claim, call } = await fixture(t, { terminal: true });
  const first = (await call("/seats/start", { requestId: "s1", seatIds: [seat.id] })).data.results[0];
  const run = c.get("SELECT * FROM channel_seat_runs WHERE id=?", first.startId);
  await claim(run, "");
  c.terminalHost.emit("exit", { channelId: id, seatId: seat.id, launchId: run.id, code: 0, at: c.now(), status: "exited" });
  c.run("UPDATE channel_seat_runs SET processStatus='exited' WHERE id=?", run.id);
  await resume(await stop());
  const again = await launched();
  assert.equal(again.launchMode, "resume");
  const fresh = await claim(again, "");
  assert.equal(fresh.self.sessionName, "");
  assert.equal(attempt().confirmedMode, "fresh_context");
  assert.equal(fresh.self.name, "Ada-2");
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
  assert.equal((await claim(run, "ada-2")).self.name, "Ada-2");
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

test("an invited member whose own session is gone is replaced on Continue by a Council-started session that can search the old transcript", async (t) => {
  const { c, id, stop, call, started } = await fixture(t, { terminal: true });
  // The old session's saved conversation, in a stand-in Claude home.
  const home = mkdtempSync(join(tmpdir(), "council-transcripts-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const oldSession = "4cc40f92-c40b-432d-bc30-81f6491354f5";
  mkdirSync(join(home, ".claude", "projects", "-work-app"), { recursive: true });
  const transcript = join(home, ".claude", "projects", "-work-app", oldSession + ".jsonl");
  writeFileSync(transcript, JSON.stringify({ type: "user", message: { content: "Remember the iPad focus bug" } }) + "\n");
  c.transcriptOptions = { userHome: home, env: {} };
  const old = c.join(id, { invite: c.channel(id).invite, name: "Zed", engine: "claude", sessionName: oldSession });
  const seatId = old.self.seatId;
  assert.equal(c.seats.get(id, seatId).hostKind, "invited");
  const periodId = await stop();
  // The Continue dialog offers a new session by default and reconnecting as the other choice.
  const offered = (await call("/periods/return")).data.seats.find((s) => s.seatId === seatId);
  assert.equal(offered.plan, "fresh_context");
  assert.equal(offered.reconnectable, true);
  await call("/periods/continue", { requestId: "c1", stoppedPeriodId: periodId, seatIds: [seatId], focus: "Next" });
  const attempt = c.get("SELECT * FROM channel_reconnects WHERE seatId=? AND superseded=0", seatId);
  assert.equal(attempt.plan, "fresh_context");
  assert.equal(attempt.agentId, null, "the old membership can't answer this attempt");
  assert.ok(!c.get("SELECT 1 FROM channel_events WHERE channelId=? AND type='period.reconnect-requested'", id), "the gone session isn't asked to reconnect");
  assert.equal(c.seats.get(id, seatId).hostKind !== "invited", true, "Council now hosts the seat");
  let run;
  for (let i = 0; i < 100 && !(run = c.get("SELECT * FROM channel_seat_runs WHERE seatId=? AND attemptId=? AND processStatus IS NOT NULL", seatId, attempt.id)); i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.ok(run, "Council started the seat");
  assert.equal(run.mode, "terminal");
  assert.equal(started.at(-1).launchId, run.id);
  assert.equal(c.seats.get(id, seatId).hostKind, "terminal");
  assert.notEqual(c.agent(id, old.self.id).leftAt, null, "the old membership left so the new session takes its name");
  const fresh = "9b1d6a3c-0f8e-4f0a-9d55-6f1e2b3c4d5e";
  const joined = await claimSeat({ joinFile: c.launch.joinFile(run.id), engine: "claude", sessionName: fresh, actualCwd: c.seats.get(id, seatId).cwd });
  assert.equal(joined.self.name, "Zed-2");
  assert.equal(joined.self.baseName, "Zed");
  assert.equal(c.get("SELECT outcome FROM channel_reconnects WHERE id=?", attempt.id).outcome, "confirmed");
  const [previous] = joined.catchUp.previousSessions;
  assert.equal(previous.sessionId, oldSession);
  assert.equal(previous.transcript.path, transcript);
  assert.ok(previous.transcript.commands.some((command) => command.includes(transcript)));
  assert.match(joined.catchUp.previousSessionsGuide, /grep/);
});

test("Continue reconnects an invited member in its own session when the Human chooses that", async (t) => {
  const { c, id, stop, call } = await fixture(t);
  const old = c.join(id, { invite: c.channel(id).invite, name: "Zed", engine: "claude", sessionName: "zed" });
  const seatId = old.self.seatId;
  const periodId = await stop();
  await call("/periods/continue", { requestId: "c1", stoppedPeriodId: periodId, seatIds: [seatId], reconnectSeatIds: [seatId], focus: "Next" });
  const attempt = c.get("SELECT * FROM channel_reconnects WHERE seatId=? AND superseded=0", seatId);
  assert.equal(attempt.plan, "manual_reconnect");
  assert.equal(attempt.agentId, old.self.id);
  assert.equal(c.seats.get(id, seatId).hostKind, "invited", "the seat stays the Human's own session");
  assert.equal(c.periods.ownAttempt(id, old.self.id).attemptId, attempt.id);
  assert.equal((await call("/periods/continue", { requestId: "c2", stoppedPeriodId: periodId, seatIds: [seatId], reconnectSeatIds: ["other"] })).status, 400);
});

test("Retry on an invited member stuck waiting for a reconnect starts a new session instead", async (t) => {
  const { c, id, stop, call } = await fixture(t);
  const old = c.join(id, { invite: c.channel(id).invite, name: "Zed", engine: "claude", sessionName: "zed" });
  const seatId = old.self.seatId;
  const stoppedPeriodId = await stop();
  await call("/periods/continue", { requestId: "c1", stoppedPeriodId, seatIds: [seatId], reconnectSeatIds: [seatId] });
  const stuck = c.get("SELECT * FROM channel_reconnects WHERE seatId=? AND superseded=0", seatId);
  assert.equal(stuck.outcome, "needs_attention");
  const periodId = c.periods.currentId(id);
  assert.equal((await call("/periods/retry-seat", { periodId, seatId, priorAttemptId: stuck.id, requestId: "r1" })).status, 200);
  const retried = c.get("SELECT * FROM channel_reconnects WHERE seatId=? AND superseded=0", seatId);
  assert.equal(retried.plan, "fresh_context");
  let run;
  for (let i = 0; i < 100 && !(run = c.get("SELECT * FROM channel_seat_runs WHERE seatId=? AND attemptId=?", seatId, retried.id)); i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.ok(run, "Council started the seat");
  assert.equal(run.mode, "manual", "paste-a-command when Council terminals are off");
  assert.equal(c.seats.get(id, seatId).hostKind, "manual");
});
