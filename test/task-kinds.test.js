import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Channels } from "../src/channels.js";
import { describeEvent } from "../src/channel-read-link.js";
import { checkedByBuilder, kindMatches, parseTaskIds } from "../web/channel-tasks.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-kinds-"));
  const c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  t.after(() => { c.close(); rmSync(root, { recursive: true, force: true }); });
  const id = c.create({ title: "Kinds" }).channel.id;
  const add = (name) => c.agent(id, c.join(id, { invite: c.channel(id).invite, name, engine: "codex", sessionName: name }).self.id);
  const folder = c.files.folder(id); mkdirSync(folder, { recursive: true });
  const write = (name, text = "# Doc\n") => { writeFileSync(join(folder, name), text); return name; };
  return { c, id, alice: add("Alice"), bob: add("Bob"), write };
}
const status = (code) => (error) => error.status === code;
const started = (c, id, agent, input) => {
  const task = c.tasks.create(id, agent, { assigneeId: agent.id, ...input });
  return c.tasks.update(id, task.id, agent, { version: task.version, action: "accept" });
};

test("a kind is optional: tasks without one, old or new, are never given one, and an edit can set or clear it", (t) => {
  const { c, id, alice } = fixture(t);
  assert.throws(() => c.tasks.create(id, alice, { title: "X", kind: "deploy" }), status(400));
  let task = c.tasks.create(id, alice, { title: "Plain" });
  assert.equal(task.kind, null);
  // A task stored before kinds existed has no kind field at all, and keeps none.
  const old = { ...task, id: "OLD-1" }; delete old.kind; delete old.covers; delete old.outcome; delete old.fileId;
  c.run("INSERT INTO channel_tasks VALUES(?,?,?,?)", id, old.id, old.version, JSON.stringify(old));
  const edited = c.tasks.update(id, "OLD-1", alice, { version: old.version, action: "edit", title: "Renamed" });
  assert.equal(Object.hasOwn(edited, "kind"), false, "an edit that doesn't mention kind leaves an old task without one");
  task = c.tasks.update(id, task.id, alice, { version: task.version, action: "edit", kind: "build" });
  assert.equal(task.kind, "build");
  task = c.tasks.update(id, task.id, alice, { version: task.version, action: "edit", title: "Still build" });
  assert.equal(task.kind, "build", "leaving kind out keeps it");
  task = c.tasks.update(id, task.id, alice, { version: task.version, action: "edit", kind: null });
  assert.equal(task.kind, null);
  assert.throws(() => c.tasks.update(id, task.id, alice, { version: task.version, action: "edit", kind: "ship" }), status(400));
});

test("only review and verify tasks name what they check, and a renamed task keeps its place in those lists", (t) => {
  const { c, id, alice, bob } = fixture(t);
  const built = c.tasks.create(id, alice, { title: "API" });
  assert.throws(() => c.tasks.create(id, bob, { title: "Look", kind: "build", covers: [built.id] }), status(400));
  assert.throws(() => c.tasks.create(id, bob, { title: "Look", kind: "review", covers: ["NOPE-1"] }), (e) => e.status === 404 && /NOPE-1 isn't a task in this channel/.test(e.message));
  assert.throws(() => c.tasks.create(id, bob, { id: "R-1", title: "Self", kind: "review", covers: ["R-1"] }), status(400));
  const review = c.tasks.create(id, bob, { title: "Review API", kind: "review", covers: [built.id.toLowerCase(), built.id] });
  assert.deepEqual(review.covers, [built.id], "IDs are normalized and listed once");
  const renamed = c.tasks.update(id, built.id, alice, { version: built.version, action: "edit", id: "API-7" });
  const after = c.tasks.get(id, review.id);
  assert.deepEqual(after.covers, ["API-7"]);
  assert.equal(after.version, review.version + 1, "the rewrite bumps the version so stale copies are refused");
  assert.equal(renamed.id, "API-7");
  // Changing to a kind that checks nothing drops the list.
  const changed = c.tasks.update(id, review.id, bob, { version: after.version, action: "edit", kind: "build" });
  assert.deepEqual(changed.covers, []);
});

test("document tasks finish with their document, registered in Files and linked to the task", (t) => {
  const { c, id, alice, write } = fixture(t);
  const events = []; c.on("event", (e) => events.push(e));
  let task = started(c, id, alice, { title: "Write requirements", kind: "requirements" });
  const complete = (extra) => c.tasks.update(id, task.id, alice, { version: task.version, action: "complete", ...extra });
  assert.throws(() => complete({ evidence: "Done", delivery: "implemented" }), { status: 400, message: /needs its document: give file \(a path\) or fileId/ });
  assert.throws(() => complete({ file: "missing.md" }), status(404));
  assert.throws(() => complete({ file: "/etc/hosts" }), status(403));
  write("requirements.md");
  task = complete({ file: "requirements.md" });
  assert.equal(task.status, "completed"); assert.equal(task.delivery, "not_applicable");
  assert.equal(task.evidence, "Document: requirements.md");
  const file = c.files.find(id, task.fileId);
  assert.equal(file.category, "requirements"); assert.equal(file.taskId, task.id); assert.equal(file.registered, true);
  assert.deepEqual(events.slice(-2).map((e) => e.type), ["file.registered", "task.complete"]);

  // A document already in Files keeps its title; design documents are tech designs.
  write("design.md");
  const registered = c.files.register(id, alice, { path: "design.md", title: "Storage design", category: "notes" });
  let design = started(c, id, alice, { title: "Design storage", kind: "design" });
  design = c.tasks.update(id, design.id, alice, { version: design.version, action: "complete", fileId: registered.id, evidence: "Reviewed with Bob" });
  const stored = c.files.find(id, registered.id);
  assert.equal(stored.title, "Storage design"); assert.equal(stored.category, "tech-design"); assert.equal(stored.taskId, design.id);
  assert.equal(design.evidence, "Reviewed with Bob");

  // Reopening clears the link but leaves the document in Files.
  const reopened = c.tasks.update(id, task.id, null, { version: task.version, action: "reopen", note: "Missing a section" });
  assert.equal(reopened.fileId, null);
  assert.ok(c.files.find(id, task.fileId));
});

test("a failed registration leaves the task as it was", (t) => {
  const { c, id, alice, write } = fixture(t);
  write("research.md");
  const task = started(c, id, alice, { title: "Research options", kind: "research" });
  c.db.exec("CREATE TRIGGER reject_files BEFORE INSERT ON channel_files BEGIN SELECT RAISE(ABORT, 'fixture file failure'); END");
  assert.throws(() => c.tasks.update(id, task.id, alice, { version: task.version, action: "complete", file: "research.md" }), /fixture file failure/);
  assert.equal(c.tasks.get(id, task.id).status, "in_progress");
});

test("review and verify tasks finish with a pass or a fail and evidence; build and no-kind tasks finish as before", (t) => {
  const { c, id, alice } = fixture(t);
  let review = started(c, id, alice, { title: "Review", kind: "verify" });
  assert.throws(() => c.tasks.update(id, review.id, alice, { version: review.version, action: "complete", evidence: "Ran it" }), status(400));
  assert.throws(() => c.tasks.update(id, review.id, alice, { version: review.version, action: "complete", outcome: "maybe", evidence: "Ran it" }), status(400));
  assert.throws(() => c.tasks.update(id, review.id, alice, { version: review.version, action: "complete", outcome: "pass" }), status(400));
  review = c.tasks.update(id, review.id, alice, { version: review.version, action: "complete", outcome: "fail", evidence: "Checkout breaks on step 3" });
  assert.equal(review.outcome, "fail"); assert.equal(review.delivery, "not_applicable");
  const line = describeEvent({ type: "task.complete", authorId: alice.id, payload: { task: review, actorId: alice.id } }, { id: "other" }, () => "Alice");
  assert.match(line, /verify/); assert.match(line, /Outcome: fail/);
  for (const kind of ["build", undefined]) {
    const task = started(c, id, alice, { title: `Work ${kind}`, kind });
    assert.throws(() => c.tasks.update(id, task.id, alice, { version: task.version, action: "complete", evidence: "Done" }), status(400), "delivery is still required");
    const done = c.tasks.update(id, task.id, alice, { version: task.version, action: "complete", evidence: "Done", delivery: "committed" });
    assert.equal(done.delivery, "committed"); assert.equal(done.outcome, null);
  }
});

test("the task tab filters by kind and shows when a check is done by the work's own builder", () => {
  const tasks = [
    { id: "COB-1", assigneeId: "a", kind: "build" },
    { id: "COB-2", assigneeId: "b", kind: "build" },
    { id: "COB-3", assigneeId: "a", kind: "review", covers: ["cob-1"] },
    { id: "COB-4", assigneeId: "c", kind: "verify", covers: ["COB-1", "COB-2"] },
    { id: "COB-5", assigneeId: "b" },
  ];
  assert.equal(checkedByBuilder(tasks[2], tasks), true);
  assert.equal(checkedByBuilder(tasks[3], tasks), false);
  assert.equal(checkedByBuilder({ ...tasks[3], assigneeId: "b" }, tasks), true);
  assert.equal(checkedByBuilder({ ...tasks[2], kind: "build" }, tasks), false);
  assert.deepEqual(tasks.filter((t) => kindMatches(t, "none")).map((t) => t.id), ["COB-5"]);
  assert.deepEqual(tasks.filter((t) => kindMatches(t, "build")).map((t) => t.id), ["COB-1", "COB-2"]);
  assert.equal(tasks.filter((t) => kindMatches(t, "all")).length, 5);
  assert.deepEqual(parseTaskIds(" COB-1, COB-2 COB-1,,"), ["COB-1", "COB-2"]);
});
