import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";

// No real agent CLI: any catalog lookup or session start fails the test instead.
const realToolReached = (what) => { throw new Error(`Test reached the real ${what}; use a fake`); };
const noRealTools = {
  catalog: { list: async () => realToolReached("tool catalog"), resolve: async () => realToolReached("tool catalog"), public: (engines) => engines },
  sessionFactory: () => realToolReached("agent session factory"),
};
import { channelFolder } from "../src/session-access.js";

// COB-13 audit probes: every agent-reachable ordinary write route, sent with an
// earlier period's grant, no grant, or a malformed grant, must change nothing.
async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-grant-audit-"));
  const app = await startServer({ root, port: 0, participantOptions: noRealTools });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const c = app.channels,
    id = c.create({ title: "Audit", projectPath: root }).channel.id;
  const member = (name) => c.join(id, { invite: c.channel(id).invite, name, engine: "codex", sessionName: name });
  const alice = member("Alice"),
    bob = member("Bob");
  async function call(path, body, token = app.control) {
    const response = await fetch(app.url + "/api/channels/" + id + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json() };
  }
  const folder = channelFolder(root, id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "notes.md"), "# Notes\n");
  const events = () => c.get("SELECT COUNT(*) AS n FROM channel_events WHERE channelId=?", id).n;
  return { root, app, c, id, alice, bob, call, folder, events, periodId: alice.channel.currentPeriodId };
}

// One body per route family. Versions are read fresh so a refusal is never a stale-version 409.
function routes(c, id, ids) {
  const task = () => c.tasks.get(id, ids.task);
  const decision = () => c.decisions.view(id, ids.decision);
  const question = () => c.questions.get(id, ids.question);
  const milestone = () => c.milestones.view(id, ids.milestone);
  return [
    ["/messages", () => ({ text: "late message" })],
    ["/messages/" + ids.message + "/ack", () => ({ note: "late ack" })],
    ["/status", () => ({ work: "late status", phase: "working" })],
    ["/identity", () => ({ model: "late-model" })],
    ["/roles", () => ({ roles: ["Late"] })],
    ["/tasks", () => ({ title: "Late task" })],
    ["/tasks/" + ids.task, () => ({ action: "edit", version: task().version, title: "Late title" })],
    ["/tasks/" + ids.task, () => ({ action: "complete", version: task().version, evidence: "late", delivery: "committed" })],
    ["/decisions", () => ({ kind: "agreement", title: "Late", text: "Late decision", reason: "late" })],
    ["/decisions/" + ids.decision, () => ({ action: "agree", version: decision().version })],
    ["/questions", () => ({ title: "Late", prompt: "Late?", options: [{ key: "a", text: "A", recommended: true }] })],
    ["/questions/" + ids.question, () => ({ action: "orchestrator_answer", version: question().version, optionKey: "a", text: "late" })],
    ["/files", () => ({ path: "notes.md", title: "Late file" })],
    ["/milestones", () => ({ title: "Late milestone", outcome: "Done when late" })],
    ["/milestones/" + ids.milestone, () => ({ action: "edit", version: milestone().version, title: "Late edit" })],
  ];
}

async function seed(c, id, alice, call) {
  const task = c.tasks.create(id, null, { title: "Build", assigneeId: alice.self.id });
  assert.equal((await call("/tasks/" + task.id, { action: "accept", version: task.version, ...alice.self.grant }, alice.token)).status, 200);
  const decision = c.decisions.create(id, null, { kind: "agreement", title: "Branch", text: "Use main", reason: "simple" });
  const question = c.questions.create(id, alice.self, { title: "Q", prompt: "Which?", options: [{ key: "a", text: "A", recommended: true }] });
  const milestone = c.milestones.create(id, null, { title: "First", outcome: "Done when first" });
  const message = await call("/messages", { text: "hello", ...alice.self.grant }, alice.token);
  assert.equal(message.status, 200);
  return { task: task.id, decision: decision.id ?? decision.decision?.id, question: question.id, milestone: milestone.id, message: message.data.id };
}

async function stopAndContinue(c, id, alice, root, periodId) {
  c.periods.stop(id, { periodId });
  c.periods.closeStop(id, { periodId });
  c.periods.continue(id, { stoppedPeriodId: periodId, requestId: "next", seatIds: [alice.self.seatId], reconnectSeatIds: [alice.self.seatId] });
  return c.periods.reconnect(id, alice.self, { ...c.periods.ownAttempt(id, alice.self.id), actualCwd: root, nativeSessionId: "Alice" }).grant;
}

test("after Continue, every ordinary write route refuses the earlier period's grant and changes nothing", async (t) => {
  const { c, id, alice, call, root, periodId, events } = await fixture(t);
  const ids = await seed(c, id, alice, call);
  const old = alice.self.grant;
  const fresh = await stopAndContinue(c, id, alice, root, periodId);
  assert.notDeepEqual(fresh, old);
  for (const [path, body] of routes(c, id, ids)) {
    const before = events();
    const result = await call(path, { ...body(), ...old }, alice.token);
    assert.equal(result.status, 409, `${path} accepted a stale grant`);
    assert.equal(result.data.code, "grant_stale", path);
    assert.equal(events(), before, `${path} wrote an event with a stale grant`);
  }
  assert.notEqual(c.agent(id, alice.self.id).model, "late-model");
});

test("after the first Stop, a grantless (legacy) write fails on every route, even for a reconnected member", async (t) => {
  const { c, id, alice, call, root, periodId, events } = await fixture(t);
  const ids = await seed(c, id, alice, call);
  await stopAndContinue(c, id, alice, root, periodId);
  for (const [path, body] of routes(c, id, ids)) {
    const before = events();
    const result = await call(path, body(), alice.token);
    assert.equal(result.status, 409, `${path} accepted a grantless write`);
    assert.equal(result.data.code, "grant_required", path);
    assert.equal(events(), before, path);
  }
});

test("partial or mistyped envelopes fail even in the first period", async (t) => {
  const { alice, call } = await fixture(t);
  const { periodId, grantVersion } = alice.self.grant;
  for (const envelope of [{ periodId }, { grantVersion }, { periodId, grantVersion: String(grantVersion) }, { periodId, grantVersion: grantVersion + 1 }, { periodId: null, grantVersion: null }]) {
    const result = await call("/messages", { text: "partial", ...envelope }, alice.token);
    assert.equal(result.status, 409, JSON.stringify(envelope));
  }
});

test("while stopping, only final updates on the member's own tasks, messages, acks and wrap-up are accepted", async (t) => {
  const { c, id, alice, bob, call, periodId } = await fixture(t);
  const ids = await seed(c, id, alice, call);
  const bobTask = c.tasks.create(id, null, { title: "Bob's", assigneeId: bob.self.id });
  const grant = alice.self.grant;
  c.periods.stop(id, { periodId });
  const refused = routes(c, id, ids).filter(([path, body]) => !path.startsWith("/messages") && body().action !== "complete");
  refused.push(["/tasks/" + bobTask.id, () => ({ action: "complete", version: c.tasks.get(id, bobTask.id).version, evidence: "not mine", delivery: "committed" })]);
  refused.push(["/messages", () => ({ text: "with identity", identity: { model: "late-model" } })]);
  for (const [path, body] of refused) {
    const result = await call(path, { ...body(), ...grant }, alice.token);
    assert.equal(result.status, 409, `${path} ${body().action ?? ""} was accepted while stopping`);
  }
  assert.equal((await call("/messages", { text: "final note", ...grant }, alice.token)).status, 200);
  assert.equal((await call("/messages/" + ids.message + "/ack", { ...bob.self.grant }, bob.token)).status, 200);
  const own = c.tasks.get(id, ids.task);
  const done = await call("/tasks/" + ids.task, { action: "complete", version: own.version, evidence: "done", delivery: "committed", ...grant }, alice.token);
  assert.equal(done.status, 200, JSON.stringify(done.data));
});
