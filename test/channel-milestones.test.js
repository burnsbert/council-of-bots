import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Channels } from "../src/channels.js";
import { startServer } from "../src/server.js";
import { isSupportedChannelPath } from "../src/channel-access.js";
import { describeEvent } from "../src/channel-read-link.js";
import { groupTasks, headerLine, tentativeText } from "../web/channel-milestones.js";
import { needsYou } from "../web/channel-attention.js";

// Alice joins first, so with no orchestrator she leads; Bob, Charlie and Dave are the others.
function team(t, names = ["Alice", "Bob", "Charlie", "Dave"]) {
  const root = mkdtempSync(join(tmpdir(), "council-milestones-"));
  const c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  t.after(() => { c.close(); rmSync(root, { recursive: true, force: true }); });
  const id = c.create({ title: "Plan" }).channel.id;
  const agents = names.map((name) => c.agent(id, c.join(id, { invite: c.channel(id).invite, name, engine: "codex", sessionName: name }).self.id));
  const m = (input) => c.milestones.create(id, null, { title: "Stage", outcome: "It works", ...input });
  const act = (who, milestone, action, extra = {}) => c.milestones.update(id, milestone.id, who, { version: c.milestones.get(id, milestone.id).version, action, ...extra });
  return { c, id, agents, m, act };
}
const status = (code) => (error) => error.status === code;
const order = (c, id) => c.milestones.list(id).map((x) => `${x.id}@${x.position}`);

test("only the team lead and the human plan milestones; IDs are never reused and reordering renames nothing", (t) => {
  const { c, id, agents: [alice, bob], m, act } = team(t);
  assert.throws(() => c.milestones.create(id, bob, { title: "Mine", outcome: "x" }), status(403));
  assert.throws(() => c.milestones.create(id, null, { title: "No outcome" }), status(400));
  const m1 = m({ title: "Discover" }), m2 = m({ title: "Build" }), m3 = m({ title: "Ship", before: "M-2" });
  assert.deepEqual([m1.id, m2.id, m3.id], ["M-1", "M-2", "M-3"]);
  assert.deepEqual(order(c, id), ["M-1@0", "M-3@1", "M-2@2"]);
  act(null, m3, "move", { position: 2 });
  assert.deepEqual(order(c, id), ["M-1@0", "M-2@1", "M-3@2"]);
  act(null, m3, "move", { before: "m-1" });
  assert.deepEqual(order(c, id), ["M-3@0", "M-1@1", "M-2@2"]);
  assert.throws(() => act(null, m3, "move", { position: 0 }), status(409), "already there");
  assert.throws(() => act(null, m3, "move", {}), status(400));
  assert.throws(() => act(bob, m1, "edit", { title: "Nope" }), status(403));
  assert.throws(() => c.milestones.update(id, m1.id, null, { version: 99, action: "edit", title: "Stale" }), status(409));
  const edited = act(alice, m1, "edit", { title: "Discovery" });
  assert.equal(edited.title, "Discovery"); assert.equal(edited.outcome, "It works");
  assert.throws(() => act(null, m1, "fly"), status(400));
  assert.equal(c.snapshot(id).milestones.length, 3);
});

test("one milestone is active at a time, and completing it needs a passing verify unless the human completes it", (t) => {
  const { c, id, agents: [alice, bob], m, act } = team(t);
  c.orchestrator(id, alice.id);
  const m1 = m(), m2 = m();
  act(alice, m1, "start");
  assert.throws(() => act(alice, m2, "start"), { status: 409, message: /M-1 is still active/ });
  assert.throws(() => act(alice, m1, "start"), status(409));
  assert.throws(() => act(alice, m1, "complete", { evidence: "Done" }), { status: 409, message: /Add a verify task/ });
  const verify = c.tasks.create(id, alice, { title: "Verify", kind: "verify", assigneeId: bob.id, milestoneId: "M-1" });
  let v = c.tasks.update(id, verify.id, bob, { version: verify.version, action: "accept" });
  v = c.tasks.update(id, v.id, bob, { version: v.version, action: "complete", outcome: "fail", evidence: "Broken" });
  assert.deepEqual(c.milestones.view(id, "M-1").lastVerify, { taskId: v.id, outcome: "fail" });
  assert.throws(() => act(alice, m1, "complete", { evidence: "Done" }), { status: 409, message: /failed/ });
  v = c.tasks.update(id, v.id, null, { version: v.version, action: "reopen", note: "Fix and recheck" });
  v = c.tasks.update(id, v.id, bob, { version: v.version, action: "accept" });
  c.tasks.update(id, v.id, bob, { version: v.version, action: "complete", outcome: "pass", evidence: "All green" });
  assert.throws(() => act(alice, m1, "complete", {}), status(400), "evidence is required");
  const done = act(alice, m1, "complete", { evidence: "Verified" });
  assert.equal(done.status, "done"); assert.equal(done.completedWithoutVerify, false);
  assert.equal(done.tentative, null, "the orchestrator's changes are simply in effect");
  act(alice, m2, "start");
  const forced = act(null, m2, "complete", { evidence: "Good enough" });
  assert.equal(forced.status, "done"); assert.equal(forced.completedWithoutVerify, true);
  assert.throws(() => act(alice, m2, "reopen", {}), status(400), "reopen needs a note");
  assert.equal(act(alice, m2, "reopen", { note: "Missed a case" }).status, "planned");
});

test("dropping a milestone unschedules its unfinished tasks and names them; tasks go only in planned or active milestones", (t) => {
  const { c, id, agents: [alice, bob], m, act } = team(t);
  c.orchestrator(id, alice.id);
  const m1 = m();
  const open = c.tasks.create(id, alice, { title: "Open", assigneeId: bob.id, milestoneId: "M-1" });
  let doneTask = c.tasks.create(id, alice, { title: "Done", assigneeId: bob.id, milestoneId: "M-1" });
  doneTask = c.tasks.update(id, doneTask.id, bob, { version: doneTask.version, action: "accept" });
  doneTask = c.tasks.update(id, doneTask.id, bob, { version: doneTask.version, action: "complete", evidence: "ok", delivery: "committed" });
  assert.deepEqual(c.milestones.view(id, "M-1").tasks, { total: 2, finished: 1 });
  const events = []; c.on("event", (e) => events.push(e));
  assert.throws(() => act(alice, m1, "drop", {}), status(400));
  const dropped = act(alice, m1, "drop", { note: "Out of scope" });
  assert.equal(dropped.status, "dropped");
  assert.equal(c.tasks.get(id, open.id).milestoneId, null);
  assert.equal(c.tasks.get(id, doneTask.id).milestoneId, "M-1", "finished work keeps its milestone");
  assert.deepEqual(events.at(-1).payload.unscheduled, [{ id: open.id, assigneeId: bob.id }]);
  assert.equal(events.at(-1).type, "milestone.dropped");
  assert.throws(() => c.tasks.create(id, alice, { title: "Late", milestoneId: "M-1" }), status(409));
  assert.throws(() => c.tasks.create(id, alice, { title: "Lost", milestoneId: "M-9" }), status(404));
  const later = c.tasks.update(id, open.id, alice, { version: c.tasks.get(id, open.id).version, action: "edit", milestoneId: null });
  assert.equal(later.milestoneId, null);
});

test("with no orchestrator the lead's changes take effect but stay tentative until the human confirms or undoes them", (t) => {
  const { c, id, agents: [alice, bob], m, act } = team(t);
  const m1 = m(), m2 = m();
  // The human's own changes are never tentative.
  assert.equal(m1.tentative, null);
  let started = act(alice, m1, "start");
  assert.equal(started.status, "active", "in effect at once");
  assert.equal(started.tentative.action, "start"); assert.equal(started.tentative.by, alice.id);
  assert.equal(started.tentative.previous.status, "planned");
  assert.equal(tentativeText(started, () => "Alice"), "Tentative: Alice started this");
  assert.throws(() => act(alice, m1, "confirm"), status(403), "only the human confirms");
  assert.throws(() => act(bob, m1, "undo", { note: "No" }), status(403));
  const confirmed = act(null, m1, "confirm");
  assert.equal(confirmed.tentative, null); assert.equal(confirmed.status, "active");
  assert.throws(() => act(null, m1, "confirm"), status(409));

  // Undo puts back status and position.
  const moved = act(alice, m2, "move", { position: 0 });
  assert.deepEqual(order(c, id), ["M-2@0", "M-1@1"]);
  assert.equal(moved.tentative.previous.position, 1);
  const undone = act(null, m2, "undo", { note: "Keep the order" });
  assert.deepEqual(order(c, id), ["M-1@0", "M-2@1"]);
  assert.equal(undone.tentative, null);

  // A further change keeps the first restore point; undo goes back to what was settled.
  act(alice, m2, "edit", { title: "Renamed" });
  act(alice, m2, "edit", { outcome: "Different" });
  const back = act(null, m2, "undo");
  assert.equal(back.title, "Stage"); assert.equal(back.outcome, "It works");

  // A new milestone the lead added is dropped by undo, and the lead can withdraw its own change.
  const added = c.milestones.create(id, alice, { title: "Extra", outcome: "x" });
  assert.equal(added.tentative.action, "create");
  assert.equal(act(alice, added, "undo", { note: "Changed my mind" }).status, "dropped");

  // Undoing a drop restores the milestone, but not a second active one.
  const dropped = act(alice, m1, "drop", { note: "Pause it" });
  assert.equal(dropped.tentative.previous.status, "active");
  act(null, m2, "start");
  assert.throws(() => act(null, m1, "undo"), { status: 409, message: /M-2 is active now/ });
  act(null, m2, "drop", { note: "Not now" });
  assert.equal(act(null, m1, "undo").status, "active");
  // The human's change to a tentatively changed milestone settles it.
  act(alice, m1, "edit", { title: "Tentative title" });
  assert.equal(act(null, m1, "edit", { outcome: "Settled" }).tentative, null);
});

test("more than half of the other active agents objecting makes a change contested; agents who left don't count", (t) => {
  const { c, id, agents: [alice, bob, charlie, dave], m, act } = team(t);
  const m1 = m();
  const events = []; c.on("event", (e) => events.push(e));
  act(alice, m1, "start");
  assert.throws(() => act(alice, m1, "object", { reason: "Mine" }), status(403));
  assert.throws(() => act(null, m1, "object", { reason: "Human" }), status(403));
  assert.throws(() => act(bob, m1, "object", {}), status(400));
  let x = act(bob, m1, "object", { reason: "Too early" });
  assert.equal(x.tentative.contested, false, "1 of 3 is not more than half");
  assert.throws(() => act(bob, m1, "object", { reason: "Again" }), status(409));
  x = act(charlie, m1, "object", { reason: "Design isn't settled" });
  assert.equal(x.tentative.contested, true, "2 of 3 is more than half");
  assert.equal(events.at(-1).payload.contested, true);
  assert.match(describeEvent(events.at(-1), { id: dave.id }, () => "Charlie"), /now contested/);
  assert.equal(needsYou(c.snapshot(id)).items.find((i) => i.key === "milestones").label, "1 tentative milestone, 1 contested");
  x = act(charlie, m1, "withdraw_objection");
  assert.equal(x.tentative.contested, false); assert.equal(events.at(-1).payload.contested, false);
  assert.throws(() => act(charlie, m1, "withdraw_objection"), status(409));
  act(charlie, m1, "object", { reason: "Still unsure" });
  assert.equal(c.milestones.view(id, "M-1").tentative.contested, true);
  c.leave(id, charlie.id);
  assert.equal(c.milestones.view(id, "M-1").tentative.contested, false, "1 of 2 once Charlie has left");
  // A new change by the lead starts the objections afresh.
  const edited = act(alice, m1, "edit", { title: "Revised" });
  assert.deepEqual(edited.tentative.objections, []);
});

test("who wakes: the lead on every milestone event, workers when their work is affected, everyone when a change is contested", (t) => {
  const { c, id, agents: [alice, bob, charlie, dave], m, act } = team(t);
  const regs = Object.fromEntries([alice, bob, charlie, dave].map((a) => [a.name, [a, c.notifications.register(a, { engine: "codex", sessionId: a.sessionName })]]));
  const events = []; c.on("event", (e) => events.push(e));
  const alerted = (name, event) => { const [a, reg] = regs[name]; return c.notifications.read(a, reg.connectionId).alerts.some((x) => x.id === event.id); };
  const m1 = m(), m2 = m();
  c.tasks.create(id, null, { title: "Bob's work", assigneeId: bob.id, milestoneId: "M-1" });
  act(null, m1, "edit", { title: "Human edit" });
  assert.equal(alerted("Alice", events.at(-1)), true, "the lead wakes on every milestone event");
  assert.equal(alerted("Bob", events.at(-1)), false);
  act(null, m1, "start");
  const start = events.at(-1);
  assert.equal(alerted("Bob", start), true, "Bob has work in it");
  assert.equal(alerted("Charlie", start), false);
  act(alice, m2, "move", { position: 0 });
  const objection = act(bob, m2, "object", { reason: "No" }) && events.at(-1);
  assert.equal(alerted("Alice", objection), true, "an objection wakes the lead");
  assert.equal(alerted("Dave", objection), false);
  act(charlie, m2, "object", { reason: "Agree with Bob" });
  const contested = events.at(-1);
  assert.equal(alerted("Dave", contested), true, "becoming contested wakes everyone");
  act(null, m1, "drop", { note: "Stop" });
  const drop = events.at(-1);
  assert.equal(alerted("Bob", drop), true, "Bob's task was unscheduled");
  assert.equal(alerted("Dave", drop), false);
});

test("milestones are served over HTTP and through the session path allowlist, and stay readable after the channel ends", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-milestones-http-"));
  const app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const id = app.channels.create({ title: "HTTP plan" }).channel.id;
  const member = app.channels.join(id, { invite: app.channels.channel(id).invite, name: "Alice", engine: "cursor_ide" });
  const call = async (suffix, body, token = member.token) => {
    const response = await fetch(`${app.url}/api/channels/${id}${suffix}`, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, data: await response.json() };
  };
  const created = await call("/milestones", { title: "Build", outcome: "Ships" });
  assert.equal(created.status, 200, JSON.stringify(created.data)); assert.equal(created.data.tentative.action, "create");
  assert.equal((await call("/milestones")).data.milestones[0].id, "M-1");
  const one = await call("/milestones/m-1");
  assert.equal(one.data.title, "Build");
  assert.equal((await call("/milestones/M-1", { version: one.data.version, action: "confirm" })).status, 403, "the lead can't confirm its own change");
  const confirmed = await call("/milestones/M-1", { version: one.data.version, action: "confirm" }, app.control);
  assert.equal(confirmed.data.tentative, null);
  assert.equal(isSupportedChannelPath("/milestones"), true);
  assert.equal(isSupportedChannelPath("/milestones/M-12"), true);
  assert.equal(isSupportedChannelPath("/milestones/M-1/../x"), false);
  await call("/end", {}, app.control);
  assert.equal((await call("/milestones")).status, 200, "readable after the channel ends");
  assert.equal((await call("/milestones/M-1")).status, 200);
});

test("deleting a channel removes its milestones", (t) => {
  const { c, id, m } = team(t, ["Alice"]);
  m();
  c.end(id);
  c.remove(id);
  assert.equal(c.get("SELECT COUNT(*) AS n FROM channel_milestones WHERE channelId=?", id).n, 0);
});

test("the header line, task grouping and Needs you count come from the snapshot", () => {
  const milestones = [
    { id: "M-1", title: "Discover", status: "done", position: 0, tasks: { total: 2, finished: 2 } },
    { id: "M-2", title: "Build", status: "active", position: 1, tasks: { total: 7, finished: 3 } },
    { id: "M-3", title: "Ship", status: "planned", position: 2, tasks: { total: 0, finished: 0 }, tentative: { action: "create", objections: [], contested: false } },
  ];
  assert.equal(headerLine({ milestones }), "M-2 · Build · 3/7");
  assert.equal(headerLine({ milestones: milestones.filter((x) => x.status !== "active") }), "");
  const tasks = [{ id: "A", milestoneId: "m-3" }, { id: "B" }, { id: "C", milestoneId: "M-2" }, { id: "D", milestoneId: "M-9" }];
  assert.deepEqual(groupTasks(tasks, milestones).map((g) => [g.milestone?.id ?? null, g.tasks.map((x) => x.id)]), [["M-2", ["C"]], [null, ["B", "D"]], ["M-3", ["A"]]]);
  assert.deepEqual(groupTasks(tasks, []).map((g) => g.tasks.length), [4]);
});
