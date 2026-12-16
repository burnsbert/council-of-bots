import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readLinkHelp, readUnread } from "../src/channel-read-link.js";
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
  // Alice is the oldest agent, so she grooms the list; Charlie is a plain member.
  assert.throws(() => act(charlie, "complete", { evidence: "tests", delivery: "implemented" }), status(403));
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
  // Alice leads, so Bob joining is news for her; this test is about the task.
  c.run("UPDATE agents SET readThrough=(SELECT MAX(id) FROM channel_events WHERE channelId=?) WHERE id=?", id, alice.id);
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
  assert.equal((await call("/orchestration-only", { enabled: true })).status, 403);
  assert.equal((await call("/orchestration-only", { enabled: "true" }, app.control)).status, 400);
  assert.equal((await call("/orchestration-only", { enabled: true }, app.control)).data.channel.orchestrationOnly, true);
  const task = (await call("/tasks", { title: "Check integration", assigneeId: member.self.id })).data;
  assert.equal((await call(`/tasks/${task.id}`, { version: 1, action: "accept" })).status, 200);
  await app.close(); app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  assert.equal(app.channels.channel(channel.id).orchestrationOnly, true);
  assert.equal((await call("/tasks")).data.tasks[0].status, "in_progress");
  assert.equal((await call(`/tasks/${task.id}`)).data.version, 2);
  assert.equal((await call("/tasks", undefined, "invalid")).status, 401);
  await call("/end", {}, app.control);
  assert.equal((await call("/tasks")).status, 200);
  assert.equal((await call(`/tasks/${task.id}`)).status, 200);
  assert.equal((await call(`/tasks/${task.id}`, { version: 2, action: "complete", evidence: "Passed", delivery: "implemented" })).status, 401);
});

// The team lead controls the task list. It is the orchestrator, or the oldest
// agent when the channel has none. Consent stays personal: nobody accepts or
// declines for someone else, and only the human reopens finished work.
const actAs = (c, id) => (task, agent, action, extra = {}) =>
  c.tasks.update(id, task.id, agent, { version: c.tasks.get(id, task.id).version, action, ...extra });

test("orchestration only follows the role and preserves delegation without allowing task ownership", (t) => {
  const { c, id, alice, bob } = fixture(t);
  const act = actAs(c, id);
  assert.equal(c.orchestrator(id, alice.id).channel.orchestrationOnly, false);
  const brief = c.channel(id).orchestratorGuidance;
  const old = c.tasks.create(id, alice, { title: "Existing work" });
  act(old, alice, "accept");
  const pending = c.tasks.create(id, bob, { title: "Pending" });
  act(pending, bob, "accept");
  act(pending, bob, "handoff", { to: alice.id, note: "Take over" });
  c.setOrchestrationOnly(id, true);
  assert.match(c.snapshot(id, alice).channel.orchestratorGuidance, /Delegate all work/);
  assert.match(readUnread(c, alice, "http://localhost"), /Delegate all work/);
  assert.match(readLinkHelp(c, alice, "http://localhost"), /Delegate all work/);
  assert.doesNotMatch(readLinkHelp(c, bob, "http://localhost"), /Delegate all work/);
  assert.throws(() => act(pending, alice, "accept_handoff"), status(403));
  act(pending, alice, "decline_handoff", { note: "Delegating" });
  assert.throws(() => act(pending, bob, "handoff", { to: alice.id, note: "Retry" }), status(403));
  assert.throws(() => act(old, alice, "complete", { evidence: "Built", delivery: "implemented" }), status(403));
  act(old, alice, "assign", { assigneeId: bob.id, note: "Delegate" });
  act(old, bob, "accept");
  assert.throws(() => act(old, alice, "complete", { evidence: "Built", delivery: "implemented" }), status(403));
  act(old, bob, "complete", { evidence: "Built", delivery: "implemented" });
  for (const kind of [null, "research", "requirements", "design", "build", "review", "verify"]) {
    const task = c.tasks.create(id, alice, { title: "Delegate", kind });
    assert.throws(() => act(task, alice, "accept"), status(403));
    assert.throws(() => act(task, alice, "assign", { assigneeId: alice.id }), status(403));
    assert.throws(() => c.tasks.create(id, null, { title: "Assign", kind, assigneeId: alice.id }), status(403));
    assert.equal(act(task, alice, "assign", { assigneeId: bob.id }).version, 2);
  }
  c.setOrchestrationOnly(id, false);
  assert.equal(c.channel(id).orchestratorGuidance, brief);
  act(c.tasks.create(id, alice, { title: "Allowed again" }), alice, "accept");
  c.setOrchestrationOnly(id, true);
  c.orchestrator(id, bob.id);
  const next = c.tasks.create(id, bob, { title: "New lead" });
  assert.throws(() => act(next, bob, "accept"), status(403));
  act(next, alice, "accept");
});

test("the orchestrator, as team lead, controls every task but cannot accept or decline for an agent, or reopen finished work", (t) => {
  const { c, id, alice, bob, charlie } = fixture(t);
  c.orchestrator(id, charlie.id);
  const lead = c.agent(id, charlie.id), act = actAs(c, id);
  assert.equal(c.teamLeadId(id), lead.id);

  // Edit and reword someone else's task.
  let docs = c.tasks.create(id, bob, { title: "Write docs", assigneeId: bob.id });
  act(docs, bob, "accept");
  assert.equal(act(docs, lead, "edit", { title: "Write the user docs" }).title, "Write the user docs");

  // Keep status honest: block and resume.
  assert.equal(act(docs, lead, "block", { note: "Waiting on the API shape" }).status, "blocked");
  assert.equal(act(docs, lead, "resume").status, "in_progress");

  // Reassign accepted work only with a note, and the new owner must accept.
  assert.throws(() => act(docs, lead, "assign", { assigneeId: alice.id }), status(400));
  // A missing or misspelled assignee must not quietly unassign accepted work.
  for (const input of [{ note: "typo" }, { assignee: alice.id, note: "typo" }, { assigneeID: alice.id, note: "typo" }]) assert.throws(() => act(docs, lead, "assign", input), status(400), JSON.stringify(input));
  assert.equal(c.tasks.get(id, docs.id).assigneeId, bob.id); assert.notEqual(c.tasks.get(id, docs.id).acceptedAt, null);
  docs = act(docs, lead, "assign", { assigneeId: alice.id, note: "Bob moved to the release" });
  assert.equal(docs.assigneeId, alice.id); assert.equal(docs.status, "assigned"); assert.equal(docs.acceptedAt, null);
  assert.throws(() => act(docs, bob, "cancel", { note: "still mine" }), status(403), "the former owner has no say once it is reassigned");

  // Unassigning on purpose says so, with null or an empty ID.
  for (const none of [null, ""]) {
    const loose = c.tasks.create(id, alice, { title: `Loose ${none}`, assigneeId: bob.id });
    const freed = act(loose, lead, "assign", { assigneeId: none });
    assert.equal(freed.status, "open"); assert.equal(freed.assigneeId, null);
  }

  // Cancel a duplicate, with a reason.
  const duplicate = c.tasks.create(id, alice, { title: "Write the user docs" });
  assert.throws(() => act(duplicate, lead, "cancel"), status(400));
  assert.equal(act(duplicate, lead, "cancel", { note: "Duplicate of the docs task" }).status, "cancelled");

  // Complete work that is done but never marked, with evidence.
  const api = c.tasks.create(id, alice, { title: "Ship the API", assigneeId: alice.id });
  act(api, alice, "accept");
  assert.throws(() => act(api, lead, "complete", { delivery: "committed" }), status(400));
  const done = act(api, lead, "complete", { evidence: "Alice's commit abc123 landed; confirmed in the channel", delivery: "committed" });
  assert.equal(done.status, "completed"); assert.equal(done.delivery, "committed");

  // Clear a handoff that is stuck.
  const review = c.tasks.create(id, bob, { title: "Review", assigneeId: bob.id });
  act(review, bob, "accept");
  act(review, bob, "handoff", { to: alice.id, note: "Over to Alice" });
  assert.equal(act(review, lead, "cancel_handoff").status, "in_progress");

  // Consent and reopening stay with the people they belong to.
  const pending = c.tasks.create(id, bob, { title: "Pending", assigneeId: bob.id });
  assert.throws(() => act(pending, lead, "accept"), status(403));
  assert.throws(() => act(pending, lead, "decline", { note: "no" }), status(403));
  act(pending, bob, "accept");
  act(pending, bob, "handoff", { to: alice.id, note: "Over to Alice" });
  assert.throws(() => act(pending, lead, "accept_handoff"), status(403));
  assert.throws(() => act(pending, lead, "decline_handoff", { note: "no" }), status(403));
  assert.throws(() => act(done, lead, "reopen", { note: "More to do" }), status(403));

  // Everyone else is still limited to their own tasks, even the oldest agent.
  const bobsTask = c.tasks.create(id, bob, { title: "Bob's own", assigneeId: bob.id });
  act(bobsTask, bob, "accept");
  assert.throws(() => act(bobsTask, alice, "cancel", { note: "mine now" }), status(403));
  assert.throws(() => act(bobsTask, alice, "complete", { evidence: "x", delivery: "implemented" }), status(403));
  assert.throws(() => act(bobsTask, alice, "assign", { assigneeId: alice.id, note: "mine now" }), status(403));
  assert.throws(() => act(bobsTask, alice, "edit", { title: "Alice's rewrite" }), status(403));
  const alicesTask = c.tasks.create(id, alice, { title: "Alice's own", assigneeId: alice.id });
  act(alicesTask, alice, "accept");
  assert.throws(() => act(alicesTask, bob, "cancel", { note: "mine now" }), status(403));
  const events = c.history(id, null).events.filter((e) => e.type === "task.cancel");
  assert.equal(events.at(-1).payload.actorId, lead.id, "the audit trail names the orchestrator");
});

test("with no orchestrator, the oldest active agent is the team lead and controls the task list, and the role passes on", (t) => {
  const { c, id, alice, bob, charlie } = fixture(t);
  const act = actAs(c, id);
  const work = c.tasks.create(id, charlie, { title: "Charlie's work", assigneeId: charlie.id });
  act(work, charlie, "accept");
  assert.equal(c.teamLeadId(id), alice.id, "Alice joined first");
  assert.equal(c.snapshot(id).teamLeadId, alice.id, "everyone can see who the team lead is");

  assert.throws(() => act(work, bob, "cancel", { note: "stale" }), status(403));
  assert.equal(act(work, alice, "edit", { title: "Charlie's tidy work" }).title, "Charlie's tidy work");
  const awaiting = c.tasks.create(id, bob, { title: "Awaiting Charlie", assigneeId: charlie.id });
  assert.throws(() => act(awaiting, alice, "accept"), status(403));

  // A new orchestrator takes the role from the oldest agent.
  c.orchestrator(id, bob.id);
  assert.equal(c.teamLeadId(id), bob.id);
  assert.equal(c.snapshot(id).teamLeadId, bob.id);
  assert.equal(c.snapshot(id).channel.orchestratorId, bob.id, "the orchestrator is the team lead, never a second one");
  assert.throws(() => act(work, alice, "cancel", { note: "stale" }), status(403));
  assert.equal(act(work, bob, "block", { note: "Waiting" }).status, "blocked");

  // With the orchestrator gone, it returns to the oldest active agent.
  c.orchestrator(id, null);
  assert.equal(c.teamLeadId(id), alice.id);

  // When the oldest agent leaves, the next oldest takes over.
  c.leave(id, alice.id);
  assert.equal(c.teamLeadId(id), bob.id);
  assert.throws(() => act(work, alice, "cancel", { note: "left" }), status(403));
  assert.equal(act(work, bob, "cancel", { note: "No longer needed" }).status, "cancelled");
  c.leave(id, bob.id);
  assert.equal(c.teamLeadId(id), charlie.id);
  c.leave(id, charlie.id);
  assert.equal(c.teamLeadId(id), null);
});

test("seat ownership survives leave and cannot be inherited through a repeated name", (t) => {
  const { c, id, alice, bob } = fixture(t);
  let task = c.tasks.create(id, null, { title: "Carry forward", assigneeId: alice.id });
  const seatId = c.snapshot(id).agents.find((a) => a.id === alice.id).seatId;
  assert.ok(seatId);
  assert.equal(task.assigneeSeatId, seatId);
  task = c.tasks.update(id, task.id, alice, { action: "accept", version: task.version });
  task = c.tasks.update(id, task.id, alice, { action: "handoff", version: task.version, to: bob.id, note: "Continue the work" });
  assert.equal(task.handoff.toSeatId, c.snapshot(id).agents.find((a) => a.id === bob.id).seatId);
  c.leave(id, alice.id);
  const replacement = c.join(id, { invite: c.channel(id).invite, name: alice.name, engine: "codex" }).self;
  assert.notEqual(replacement.seatId, seatId);
  assert.equal(c.snapshot(id).seats.find((s) => s.id === seatId).agentId, null);
  assert.equal(c.tasks.get(id, task.id).assigneeSeatId, seatId);
  task = c.tasks.update(id, task.id, bob, { action: "accept_handoff", version: task.version });
  assert.equal(task.assigneeSeatId, c.snapshot(id).agents.find((a) => a.id === bob.id).seatId);
});
