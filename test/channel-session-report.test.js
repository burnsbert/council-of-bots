import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";
import { claimSeat } from "../src/channel-access.js";

// Stop / With Retro: members add a retrospective to their wrap-up notes, and
// Council writes a session effectiveness report into the channel folder.
async function fixture(t, participantOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "council-retro-"));
  const app = await startServer({ root, port: 0, participantOptions });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const c = app.channels, id = c.create({ title: "Retro run" }).channel.id;
  const member = (name) => c.join(id, { invite: c.channel(id).invite, name, engine: "codex", sessionName: name });
  const alice = member("Alice"), bob = member("Bob");
  const call = async (path, body, token = app.control) => {
    const r = await fetch(`${app.url}/api/channels/${id}${path}`, { method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, data: await r.json() };
  };
  return { root, app, c, id, alice, bob, call, periodId: alice.channel.currentPeriodId };
}

test("Stop / With Retro asks for a retrospective, gives more time, and writes a session report", async (t) => {
  const { root, c, id, alice, bob, call, periodId } = await fixture(t);
  const grant = alice.self.grant;
  c.message(id, null, { text: "Please build the thing" });
  const task = c.tasks.create(id, null, { title: "Build", assigneeId: alice.self.id });
  await call("/tasks/" + task.id, { action: "accept", version: task.version, ...grant }, alice.token);
  await call("/tasks/" + task.id, { action: "complete", version: task.version + 1, evidence: "ran it", delivery: "committed", ...grant }, alice.token);
  const before = c.now();
  assert.equal((await call("/periods/stop", { periodId, retro: true })).status, 200);
  const stopping = c.all("SELECT payload FROM channel_events WHERE channelId=? AND type='period.stopping'", id).map((e) => JSON.parse(e.payload)).at(-1);
  assert.equal(stopping.retro, true);
  assert.match(stopping.text, /wentWell.*wentPoorly.*councilIssues.*suggestion/s, "the stop tells members what to add");
  assert.ok(stopping.deadlineAt - before >= 5 * 60000, "a retro gets more time than a quick wrap-up");
  assert.equal((await call("")).data.operation?.retro, true, "the stopping view knows it's a retro");

  const retro = { wentWell: "Task done in one pass (#7)", wentPoorly: "Waited on the brief", councilIssues: "Join took two tries", suggestion: "Put the brief in the join reply" };
  assert.equal((await call("/periods/wrap-up", { ...grant, submissionId: "a", finished: "Built it", ...retro }, alice.token)).status, 200);
  assert.equal((await call("/periods/wrap-up", { ...bob.self.grant, submissionId: "b", wentWell: "Clear task list" }, bob.token)).status, 200, "retro fields alone count as notes");
  assert.ok(c.channel(id).stoppedAt, "everyone saved: the stop closes");

  const report = c.get("SELECT * FROM channel_session_reports WHERE periodId=?", periodId);
  assert.ok(report, "a report is recorded");
  const metrics = JSON.parse(report.metrics);
  assert.equal(metrics.tasks.completed, 1);
  assert.equal(metrics.messages.human, 1);
  assert.equal(metrics.wrapUps.saved, 2);
  assert.ok(report.path.startsWith(join(realpathSync(root), "channel-files", id)), report.path);
  const text = readFileSync(report.path, "utf8");
  assert.match(text, /^# Session report: Retro run/);
  for (const line of Object.values(retro)) assert.ok(text.includes(line), line);
  assert.ok(text.includes("Built it"), "the wrap-up notes are in the report too: a retro is a superset");
  assert.match(text, /Bob[\s\S]*Clear task list/);
  assert.equal(c.files.list(id).find((f) => f.path === report.path)?.category, "report", "the report is in the channel's files, as a report");
  const back = (await call("/periods/return")).data;
  assert.match(back.report?.title || "", /^Session report/, "the return view links the report");
  assert.ok(back.report.fileId);
});

test("Stop / Quick Wrap-up keeps today's stop: no retro request and no report", async (t) => {
  const { c, id, alice, bob, call, periodId } = await fixture(t);
  const before = c.now();
  assert.equal((await call("/periods/stop", { periodId })).status, 200);
  const stopping = JSON.parse(c.get("SELECT payload FROM channel_events WHERE channelId=? AND type='period.stopping'", id).payload);
  assert.ok(!stopping.retro);
  assert.doesNotMatch(stopping.text, /wentWell/);
  assert.ok(stopping.deadlineAt - before <= 3 * 60000 + 1000);
  await call("/periods/wrap-up", { ...alice.self.grant, submissionId: "a", finished: "x" }, alice.token);
  await call("/periods/wrap-up", { ...bob.self.grant, submissionId: "b", finished: "y" }, bob.token);
  assert.ok(c.channel(id).stoppedAt);
  assert.equal(c.get("SELECT 1 FROM channel_session_reports WHERE periodId=?", periodId), undefined);
});

test("a report that can't be written never keeps the channel from stopping", async (t) => {
  const { c, id, alice, call, periodId } = await fixture(t);
  c.reports.write = () => { throw new Error("disk full"); };
  const logged = [], error = console.error;
  console.error = (line) => logged.push(line);
  t.after(() => { console.error = error; });
  await call("/periods/stop", { periodId, retro: true });
  await call("/periods/wrap-up", { ...alice.self.grant, submissionId: "a", finished: "x", wentWell: "y" }, alice.token);
  assert.equal((await call("/periods/stop-now", { periodId })).status, 200);
  assert.ok(c.channel(id).stoppedAt);
  assert.match(logged.join("\n"), /disk full/);
});

for (const answersRetro of [true, false])
test(`a hidden orchestrator is asked for the retrospective too${answersRetro ? ", and its answers reach the report" : "; its one reply counts as final even without one"}`, async (t) => {
  let asked = null;
  const f = await fixture(t, {
    catalog: { resolve: async () => ({ engine: { label: "Fixture", executable: {} }, model: { id: "model", efforts: [] } }) },
    sessionFactory: () => ({
      start: async () => {}, stop: async () => {},
      turn: async (raw) => {
        const input = JSON.parse(raw);
        if (input.control !== "wrap-up") return "[quiet]";
        asked = input.task;
        return JSON.stringify({ finished: "Coordinated", ...(answersRetro ? { wentWell: "Orchestrator saw it go well" } : {}) });
      },
    }),
  });
  const { app, c, id, alice, bob, call, periodId } = f;
  await app.channelSessions.launch(id, { engine: "codex", model: "model" });
  await call("/periods/stop", { periodId, retro: true });
  for (const m of [alice, bob]) await call("/periods/wrap-up", { ...m.self.grant, submissionId: m.self.id, finished: "x", wentWell: "ok" }, m.token);
  for (let i = 0; i < 200 && !c.channel(id).stoppedAt; i++) await new Promise((r) => setTimeout(r, 10));
  assert.match(asked || "", /wentWell, wentPoorly, councilIssues and suggestion/);
  assert.ok(c.channel(id).stoppedAt);
  const path = c.get("SELECT path FROM channel_session_reports WHERE periodId=?", periodId).path;
  assert.match(readFileSync(path, "utf8"), answersRetro ? /Orchestrator saw it go well/ : /Coordinated/);
});

test("in a retro stop, notes without the retro don't finish a member: it's asked again, and its notes are kept", async (t) => {
  const { c, id, alice, bob, call, periodId } = await fixture(t);
  await call("/periods/stop", { periodId, retro: true });
  const first = await call("/periods/wrap-up", { ...alice.self.grant, submissionId: "a1", finished: "Built it", nextStep: "Ship" }, alice.token);
  assert.equal(first.status, 200);
  assert.match(first.data.next || "", /wentWell.*wentPoorly.*councilIssues.*suggestion/s, "the reply asks for the retro");
  await call("/periods/wrap-up", { ...bob.self.grant, submissionId: "b1", finished: "y", wentWell: "fine" }, bob.token);
  assert.ok(!c.channel(id).stoppedAt, "Alice still owes her retro");
  const seats = (await call("")).data.operation.seats;
  assert.equal(seats.find((s) => s.agentId === alice.self.id).noteStatus, "retro_waiting");
  assert.equal(seats.find((s) => s.agentId === bob.self.id).noteStatus, "saved");
  const second = await call("/periods/wrap-up", { ...alice.self.grant, submissionId: "a2", wentPoorly: "Slow start" }, alice.token);
  assert.equal(second.data.next, undefined);
  assert.ok(c.channel(id).stoppedAt, "everyone answered: the stop closes");
  const text = readFileSync(c.get("SELECT path FROM channel_session_reports WHERE periodId=?", periodId).path, "utf8");
  assert.match(text, /Built it/, "the second save added to the first");
  assert.match(text, /Ship/);
  assert.match(text, /Slow start/);
});

test("a quick wrap-up saved twice keeps the earlier notes it didn't repeat", async (t) => {
  const { c, id, alice, bob, call, periodId } = await fixture(t);
  await call("/periods/stop", { periodId });
  await call("/periods/wrap-up", { ...alice.self.grant, submissionId: "a1", finished: "Built it" }, alice.token);
  assert.equal((await call("/periods/wrap-up", { ...alice.self.grant, submissionId: "a2", nextStep: "Ship" }, alice.token)).data.next, undefined);
  const note = JSON.parse(c.get("SELECT note FROM channel_stop_notes WHERE periodId=? AND agentId=?", periodId, alice.self.id).note);
  assert.equal(note.finished, "Built it");
  assert.equal(note.nextStep, "Ship");
  await call("/periods/wrap-up", { ...bob.self.grant, submissionId: "b1", finished: "y" }, bob.token);
  assert.ok(c.channel(id).stoppedAt);
});

test("the report counts agent starts: a replaced unused start isn't a failure", async (t) => {
  const { c, id, alice, bob, call, periodId } = await fixture(t);
  c.launch.tools = async () => ({ executable: { command: "/fake/claude", args: [], path: "/fake/claude" }, version: "2.1.345", models: [], help: async () => "" });
  c.terminalHost.available = () => ({ available: false, reason: "Council terminals are off in this test" });
  const ada = (await call("/seats", { name: "Ada", engine: "claude" })).data, ben = (await call("/seats", { name: "Ben", engine: "claude" })).data;
  await call("/seats/start", { requestId: "r1", seatIds: [ada.id, ben.id] });
  const again = (await call("/seats/start", { requestId: "r2", seatIds: [ada.id] })).data.results[0];
  const joined = await claimSeat({ joinFile: c.launch.joinFile(again.startId), engine: "claude", sessionName: "ada", actualCwd: ada.cwd });
  await call("/periods/stop", { periodId, retro: true });
  for (const [m, token] of [[alice.self, alice.token], [bob.self, bob.token], [joined.self, joined.token]])
    await call("/periods/wrap-up", { ...m.grant, submissionId: m.id, wentWell: "ok" }, token);
  await call("/periods/stop-now", { periodId });
  assert.deepEqual(JSON.parse(c.get("SELECT metrics FROM channel_session_reports WHERE periodId=?", periodId).metrics).starts,
    { requested: 2, joined: 1, failed: 0 });
});
