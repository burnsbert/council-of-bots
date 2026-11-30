import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Channels } from "../src/channels.js";
import { startServer } from "../src/server.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-tasks-"));
  const c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  t.after(() => { c.close(); rmSync(root, { recursive: true, force: true }); });
  const channel = c.create({ title: "Shared work" }).channel, id = channel.id;
  const add = (name) => { const m = c.join(id, { invite: c.channel(id).invite, name, engine: "codex", sessionName: name }); return c.agent(id, m.self.id); };
  return { c, root, id, alice: add("Alice"), bob: add("Bob"), charlie: add("Charlie") };
}
const status = (code) => (error) => error.status === code;

test("assignment and message reads do not accept work; only the assignee can accept", (t) => {
  const { c, id, alice, bob } = fixture(t);
  assert.throws(() => c.tasks.create(id, null, { title: "Invalid", assigneeId: {} }), status(400));
  for (const sourceMessageId of [{}, "1", -1, 1.5]) assert.throws(() => c.tasks.create(id, null, { title: "Invalid", sourceMessageId }), status(400));
  let task = c.tasks.create(id, null, { title: "Implement feature", assigneeId: alice.id });
  assert.equal(task.status, "assigned");
  const message = c.message(id, null, { text: "Please take this task" });
  c.markSeen(id, alice.id, c.history(id, alice).events);
  c.tasks.acknowledge(id, alice, message.id, { note: "Understood; checking capacity" });
  assert.equal(c.tasks.get(id, task.id).acceptedAt, null);
  assert.throws(() => c.tasks.update(id, task.id, bob, { version: 1, action: "accept" }), status(403));
  assert.throws(() => c.tasks.update(id, task.id, null, { version: 1, action: "accept" }), status(403));
  task = c.tasks.update(id, task.id, alice, { version: 1, action: "accept" });
  assert.equal(task.acceptedBy, alice.id); assert.equal(task.status, "in_progress");
  assert.throws(() => c.tasks.update(id, task.id, alice, { version: 1, action: "block", note: "outdated" }), status(409));
});

test("handoff retains responsibility until recipient acceptance and records useful evidence", (t) => {
  const { c, id, alice, bob, charlie } = fixture(t);
  let task = c.tasks.create(id, alice, { title: "Release API", assigneeId: alice.id });
  const act = (agent, action, extra = {}) => task = c.tasks.update(id, task.id, agent, { version: task.version, action, ...extra });
  act(alice, "accept"); act(alice, "block", { note: "Need schema review" });
  act(alice, "handoff", { to: bob.id, note: "API implemented; review src/api.js then deploy. Tests pass." });
  assert.equal(task.assigneeId, alice.id); assert.equal(task.status, "handoff_pending");
  assert.throws(() => act(charlie, "accept_handoff"), status(403));
  assert.throws(() => act(null, "accept_handoff"), status(403));
  assert.throws(() => act(alice, "complete", { evidence: "tests", delivery: "implemented" }), status(409));
  act(bob, "decline_handoff", { note: "Cannot deploy today" });
  assert.equal(task.assigneeId, alice.id); assert.equal(task.status, "blocked");
  act(alice, "handoff", { to: bob.id, note: "Review only; deployment remains human-owned." });
  act(bob, "accept_handoff"); assert.equal(task.assigneeId, bob.id); assert.equal(task.blocker, "");
  assert.throws(() => act(alice, "complete", { evidence: "tests", delivery: "implemented" }), status(403));
  assert.throws(() => act(bob, "complete", { delivery: "live" }), status(400));
  act(bob, "complete", { evidence: "Unit tests pass; commit abc123. Deployment still pending.", delivery: "committed" });
  assert.equal(task.delivery, "committed"); assert.equal(task.status, "completed");
  const events = c.history(id, null).events.filter((e) => e.type.startsWith("task."));
  assert.ok(events.find((e) => e.type === "task.handoff").payload.task.handoff.note.includes("src/api.js"));
  assert.throws(() => act(bob, "reopen", { note: "More work" }), status(403));
  act(null, "reopen", { note: "Deploy the release" });
  assert.equal(task.status, "open"); assert.equal(task.acceptedAt, null);
  act(alice, "accept"); act(alice, "block", { note: "Old blocker" });
  act(alice, "cancel", { note: "No longer needed" });
  act(null, "reopen", { note: "New scope" });
  assert.equal(task.blocker, "");
});

test("task events and state commit atomically and stale concurrent ownership changes fail", (t) => {
  const { c, id, alice, bob } = fixture(t);
  const task = c.tasks.create(id, null, { title: "Claim me" });
  c.tasks.update(id, task.id, alice, { version: 1, action: "accept" });
  assert.throws(() => c.tasks.update(id, task.id, bob, { version: 1, action: "accept" }), status(409));
  const before = c.tasks.get(id, task.id), history = c.history(id, null).cursor;
  c.db.exec("CREATE TRIGGER reject_task_event BEFORE INSERT ON channel_events WHEN NEW.type LIKE 'task.%' BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END");
  assert.throws(() => c.tasks.update(id, task.id, alice, { version: before.version, action: "block", note: "Should roll back" }), /fixture audit failure/);
  assert.deepEqual(c.tasks.get(id, task.id), before); assert.equal(c.history(id, null).cursor, history);
});

test("acknowledgments are explicit, idempotent and preserve DM visibility", (t) => {
  const { c, id, alice, bob, charlie } = fixture(t);
  const dm = c.message(id, alice, { text: "Private handoff context", to: bob.id });
  assert.throws(() => c.tasks.acknowledge(id, charlie, dm.id), status(404));
  const ack = c.tasks.acknowledge(id, bob, dm.id, { note: "Will consider" });
  assert.deepEqual({ ...c.tasks.acknowledge(id, bob, dm.id) }, ack);
  assert.equal(c.history(id, bob).events.filter((e) => e.type === "message.acknowledged").length, 1);
  assert.equal(c.history(id, alice).events.find((e) => e.id === dm.id).acknowledgments[0].actorId, bob.id);
  assert.equal(c.history(id, charlie).events.some((e) => e.type === "message.acknowledged"), false);
  assert.throws(() => c.tasks.create(id, bob, { title: "Leak DM", sourceMessageId: dm.id }), status(400));
  const broadcast = c.message(id, alice, { text: "Shared deliverable" });
  assert.equal(c.tasks.create(id, bob, { title: "Track it", sourceMessageId: broadcast.id }).sourceMessageId, broadcast.id);
  assert.throws(() => c.tasks.acknowledge(id, alice, broadcast.id), status(400));
});

test("left members, other channels and ended sessions cannot mutate tasks", (t) => {
  const { c, id, alice, bob } = fixture(t);
  const task = c.tasks.create(id, null, { title: "Owned work", assigneeId: alice.id });
  const other = c.create({ title: "Other channel" }).channel.id;
  assert.throws(() => c.tasks.get(other, task.id), status(404));
  assert.throws(() => c.tasks.create(other, null, { title: "Wrong owner", assigneeId: alice.id }), status(404));
  c.leave(id, alice.id);
  assert.throws(() => c.tasks.update(id, task.id, alice, { version: 1, action: "accept" }), status(403));
  assert.throws(() => c.tasks.update(id, task.id, null, { version: 1, action: "assign", assigneeId: alice.id }), status(400));
  const reassigned = c.tasks.update(id, task.id, null, { version: 1, action: "assign", assigneeId: bob.id });
  assert.equal(reassigned.status, "assigned");
  c.end(id);
  assert.equal(c.tasks.list(id).length, 1);
  assert.throws(() => c.tasks.update(id, task.id, bob, { version: 2, action: "accept" }), status(409));
});

test("task changes notify existing agents without reading or accepting their tasks", (t) => {
  const { c, id, alice, bob } = fixture(t);
  const reg = c.notifications.register(alice, { engine: "codex", sessionId: alice.sessionName });
  const created = c.tasks.create(id, bob, { title: "Review code", assigneeId: alice.id });
  const page = c.notifications.read(c.agent(id, alice.id), reg.connectionId);
  assert.equal(page.alerts.length, 1); assert.equal(c.tasks.get(id, created.id).status, "assigned");
  assert.equal(c.history(id, null).events.some((e) => e.type === "message.seen"), false);
});

test("HTTP task lifecycle survives restart and retains read-only access after session end", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-tasks-http-"));
  let app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const channel = app.channels.create({ title: "Persistent tasks" }).channel;
  const member = app.channels.join(channel.id, { invite: app.channels.channel(channel.id).invite, name: "Alice", engine: "cursor_ide" });
  const call = async (suffix, body, token = member.token) => {
    const res = await fetch(app.url + `/api/channels/${channel.id}` + suffix, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, data: await res.json() };
  };
  const task = (await call("/tasks", { title: "Check integration", assigneeId: member.self.id })).data;
  assert.equal((await call(`/tasks/${task.id}`, { version: 1, action: "accept" })).status, 200);
  await app.close(); app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  assert.equal((await call("/tasks")).data.tasks[0].status, "in_progress");
  assert.equal((await call(`/tasks/${task.id}`)).data.version, 2);
  assert.equal((await call("/tasks", undefined, "invalid")).status, 401);
  await call("/end", {}, app.control);
  assert.equal((await call("/tasks")).status, 200);
  assert.equal((await call(`/tasks/${task.id}`)).status, 200);
  assert.equal((await call(`/tasks/${task.id}`, { version: 2, action: "complete", evidence: "Passed", delivery: "implemented" })).status, 401);
});
