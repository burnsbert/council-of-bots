import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Channels } from "../src/channels.js";
import { TaskPlan, writeScopes } from "../src/task-readiness.js";
import { recordCheck } from "../src/work-control.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-plan-"));
  // A frozen clock exercises ties between verification and subsequent edits.
  const open = () => new Channels(root, { now: () => 100000, identityResolver: { resolve: () => ({}) } });
  let c = open();
  t.after(() => { c.close(); rmSync(root, { recursive: true, force: true }); });
  const id = c.create({ title: "Timezones" }).channel.id;
  const add = (name) => c.agent(id, c.join(id, { invite: c.channel(id).invite, name, engine: "codex", sessionName: name }).self.id);
  const [lead, builder, checker, writer] = ["Alice", "Bob", "Charlie", "Dave"].map(add);
  const make = (name, extra = {}) => c.tasks.create(id, lead, { id: name, title: name, ...extra });
  const get = (name) => c.tasks.get(id, name);
  const act = (name, who, action, extra = {}) => c.tasks.update(id, name, who, { version: get(name).version, action, ...extra });
  const accept = (name, who = builder) => act(name, who, "accept");
  const complete = (name, who = builder, extra = {}) => act(name, who, "complete", { evidence: "Ran the focused check", delivery: "implemented", ...extra });
  const reopen = (name) => act(name, null, "reopen", { note: "The daylight saving test is missing" });
  const event = () => c.history(id, null).events.at(-1);
  return { c, id, lead, builder, checker, writer, make, get, act, accept, complete, reopen, event, restart() { c.close(); c = open(); } };
}

test("scope spelling is portable and unambiguous", () => {
  assert.deepEqual(writeScopes(["./src//Nav/", "SRC\\nav", "web/./index.html", ".", "@IOS-device", "@ios-DEVICE"]),
    ["src/Nav", "web/index.html", ".", "@IOS-device"]);
  assert.deepEqual(writeScopes(["assets/cafe\u0301", "assets/Caf\u00e9"]), ["assets/caf\u00e9"]);
  for (const item of ["", "../out", "src/../out", "/tmp/x", "C:\\work", "\\\\server\\x", "src/**", "x\0y", "@", "@device/one", "path./x", 3])
    assert.throws(() => writeScopes([item]), { status: 400 }, String(item));
  assert.throws(() => writeScopes(["src"].concat(Array(50).fill("a"))), { status: 400 });
  assert.throws(() => writeScopes("src"), { status: 400 });
});

test("first acceptance takes the declared tree, not sibling names or reads, and release wakes only the waiting owner", (t) => {
  const { c, id, builder, checker, writer, make, get, act, accept, complete, event } = fixture(t);
  make("API", { writeScopes: ["src/API"] });
  const next = make("Routes", { writeScopes: ["src/api/routes.js"], assigneeId: checker.id });
  make("Sibling", { writeScopes: ["src/api-docs"] });
  make("Parent", { writeScopes: ["src"] });
  make("Read");
  assert.equal(next.readiness.state, "ready");
  assert.equal(accept("API").readiness.holdsScopes, true);
  assert.deepEqual(event().payload.notifyAgentIds, [checker.id]);
  assert.equal(get("Parent").readiness.state, "waiting");
  assert.deepEqual(get("Routes").readiness.conflicts, [{ taskId: "API", scope: "src/API" }]);
  assert.throws(() => act("Routes", checker, "accept", { version: next.version }), { status: 409, message: /API holds src\/API/ });
  assert.equal(get("Routes").version, next.version);
  assert.equal(accept("Sibling", writer).readiness.state, "active");
  assert.equal(accept("Read", checker).readiness.holdsScopes, false);
  assert.throws(() => act("Sibling", writer, "edit", { writeScopes: ["src"] }), { status: 409 });
  assert.deepEqual(get("Sibling").writeScopes, ["src/api-docs"]);
  assert.equal(act("API", builder, "block", { note: "Need sample" }).readiness.state, "blocked");
  act("API", builder, "handoff", { to: writer.id, note: "Finish routing." });
  assert.equal(get("Routes").readiness.state, "waiting");
  assert.equal(act("API", writer, "accept_handoff").readiness.holdsScopes, true);
  assert.throws(() => accept("Routes", checker), { status: 409 });
  complete("API", writer);
  const released = event();
  assert.deepEqual(released.payload.notifyAgentIds, [checker.id]);
  assert.equal(c.notifications.wakesLongPoll(checker, released), true);
  assert.equal(c.notifications.wakesLongPoll(builder, released), false);
  assert.equal(c.snapshot(id, checker).tasks.find((x) => x.id === "Routes").readiness.state, "ready");
  assert.equal(accept("Routes", checker).readiness.holdsScopes, true);
  assert.equal(c.tasks.rows(id).some((x) => Object.hasOwn(x, "readiness")), false);
  assert.equal(c.history(id, null).events.some((e) => e.payload.task?.readiness), false);
});

test("a resource is independent of the project root and other channels, protected through restart, released by explicit overrides", (t) => {
  const { c, lead, builder, checker, make, get, act, accept, restart } = fixture(t);
  make("Run", { writeScopes: ["@ios-sim"] });
  make("Second", { writeScopes: ["@IOS-SIM"] });
  make("All", { writeScopes: ["."] });
  make("Nested", { writeScopes: ["z/x"] });
  accept("Run");
  assert.equal(accept("All", checker).readiness.state, "active");
  const other = c.create({ title: "Elsewhere" }).channel.id;
  assert.equal(c.tasks.create(other, null, { title: "Read", writeScopes: ["@ios-sim", "z"] }).readiness.state, "ready");
  restart();
  assert.equal(get("Nested").readiness.state, "waiting");
  assert.equal(get("Second").readiness.state, "waiting");
  act("All", checker, "edit", { writeScopes: [] });
  assert.equal(get("Nested").readiness.state, "ready");
  act("Run", lead, "assign", { assigneeId: checker.id, note: "Builder stopped the device" });
  accept("Second", builder);
  assert.throws(() => accept("Run", checker), { status: 409 });
  act("Second", builder, "cancel", { note: "No run needed" });
  assert.equal(get("Run").readiness.state, "ready");
});

test("an active check and a task reserve the same resource in both directions", (t) => {
  const { c, id, builder, checker, make, get, act, accept } = fixture(t);
  const start = (who) => recordCheck(c, id, who, { action: "start", name: "Launch", resource: "iOS-device", revision: "rev-1" });
  const run = start(builder);
  make("Verify", { writeScopes: ["@ios-device"], assigneeId: checker.id });
  assert.deepEqual(get("Verify").readiness.conflicts, [{ runId: run.runId, scope: "@ios-device" }]);
  assert.throws(() => accept("Verify", checker), { status: 409, message: /Check #/ });
  make("Setup", { writeScopes: ["@IOS-device"], assigneeId: builder.id });
  assert.equal(accept("Setup").readiness.holdsScopes, true);
  act("Setup", builder, "handoff", { to: checker.id, note: "Finish the test." });
  assert.throws(() => act("Setup", checker, "accept_handoff"), { status: 409, message: /Check #/ });
  recordCheck(c, id, builder, { action: "finish", runId: run.runId, outcome: "cancelled", evidence: "Released the device." });
  assert.equal(act("Setup", checker, "accept_handoff").readiness.state, "active");
  assert.throws(() => start(builder), { status: 409, message: /held by task Setup/ });
  assert.ok(start(checker).runId);
});

test("validate dependency IDs, prevent cycles even on rename and rewrite references without accepting stale edits", (t) => {
  const { c, id, lead, make, get, act, accept, complete, event } = fixture(t);
  make("API");
  const check = make("QA", { kind: "review", covers: ["api"], dependsOn: ["api", " API "] });
  assert.deepEqual(check.dependsOn, ["API"]);
  make("Release", { dependsOn: ["QA"] });
  const question = c.questions.create(id, lead, { title: "Owner", prompt: "Who approves?", blocksTaskIds: ["api"] });
  c.run("UPDATE channel_questions SET notifiedVersion=version WHERE channelId=?", id);
  const cursor = event().id;
  assert.throws(() => make("Missing", { dependsOn: ["NoSuch"] }), { status: 404 });
  assert.throws(() => make("Self", { dependsOn: ["self"] }), { status: 400 });
  assert.throws(() => make("Bad", { dependsOn: "API" }), { status: 400 });
  assert.throws(() => act("API", lead, "edit", { id: "Routes", dependsOn: ["api"] }), { status: 400 });
  assert.throws(() => act("API", lead, "edit", { id: "Routes", dependsOn: ["Release"] }), { status: 409, message: /cycle/ });
  assert.equal(get("QA").version, check.version);
  assert.throws(() => accept("QA"), { status: 409 });
  assert.equal(event().id, cursor, "rejected dependencies, renames and accepts emit no events");
  act("API", lead, "edit", { id: "Routes" });
  assert.equal(get("QA").version, check.version + 1);
  assert.deepEqual(get("QA").dependsOn, ["Routes"]);
  assert.deepEqual(get("QA").covers, ["Routes"]);
  const updated = c.questions.get(id, question.id);
  assert.equal(updated.version, question.version + 1);
  assert.deepEqual(updated.blocksTaskIds, ["Routes"]);
  assert.equal(c.get("SELECT notifiedVersion FROM channel_questions WHERE channelId=?", id).notifiedVersion, updated.version);
  assert.throws(() => c.questions.update(id, question.id, null, { version: question.version, action: "answer", text: "Lead" }), { status: 409 });
  assert.throws(() => act("QA", lead, "edit", { version: check.version, dependsOn: [] }), { status: 409 });
  assert.equal(c.tasks.list(id).length, 3);
  accept("Routes"); complete("Routes");
  assert.equal(get("QA").readiness.state, "ready");
});

test("a replacement cannot silently invalidate work in progress, even at the same timestamp", (t) => {
  const { builder, checker, make, get, act, accept, complete, reopen, event } = fixture(t);
  make("Data"); accept("Data"); complete("Data");
  make("App", { dependsOn: ["Data"], writeScopes: ["ui"], assigneeId: checker.id });
  accept("App", checker);
  reopen("Data");
  assert.deepEqual(event().payload.notifyAgentIds, [checker.id]);
  assert.equal(get("App").readiness.holdsScopes, true);
  assert.throws(() => complete("App", checker), { status: 409, message: /unfinished/ });
  assert.throws(() => act("App", checker, "resume"), { status: 409 });
  act("App", checker, "edit", { writeScopes: [] });
  accept("Data", builder); complete("Data");
  assert.deepEqual(event().payload.notifyAgentIds, [checker.id]);
  assert.deepEqual(get("App").readiness.waitingOn, ["Data"]);
  assert.throws(() => complete("App", checker), { status: 409, message: /Recheck the input/ });
  assert.equal(act("App", checker, "resume").readiness.state, "active");
  assert.equal(complete("App", checker).readiness.state, "completed");
});

test("failed and stale checks block dependents and milestones until the original concern is rechecked", (t) => {
  const { c, id, lead, checker, writer, make, get, act, accept, complete, reopen } = fixture(t);
  c.orchestrator(id, lead.id);
  const m = c.milestones.create(id, null, { title: "Publish", outcome: "Install works" });
  const active = c.milestones.update(id, m.id, lead, { version: m.version, action: "start" });
  const finish = () => c.milestones.update(id, m.id, lead, { action: "complete", version: active.version, evidence: "Tested" });
  make("Build"); accept("Build"); complete("Build");
  make("Verify", { kind: "verify", milestoneId: m.id, covers: ["Build"], dependsOn: ["Build"] });
  make("Ship", { dependsOn: ["Verify"] });
  accept("Verify", checker);
  assert.equal(complete("Verify", checker, { outcome: "fail" }).readiness.state, "failed");
  assert.throws(() => accept("Ship", writer), { status: 409, message: /failed/ });
  reopen("Verify"); accept("Verify", checker); complete("Verify", checker, { outcome: "pass" });
  accept("Ship", writer); complete("Ship", writer);
  reopen("Build");
  assert.equal(get("Verify").outcome, "pass");
  assert.equal(get("Verify").readiness.state, "stale");
  assert.equal(get("Ship").readiness.state, "stale");
  accept("Build"); complete("Build");
  assert.equal(get("Verify").readiness.state, "stale");
  assert.throws(finish, { status: 409, message: /stale/ });
  make("NewVerify", { kind: "verify", milestoneId: m.id, covers: ["Build"] });
  accept("NewVerify", checker); complete("NewVerify", checker, { outcome: "pass" });
  assert.throws(finish, { status: 409, message: /Verify is stale/ });
  act("Verify", lead, "recheck", { note: "Recheck daylight saving after the build changed" });
  accept("Verify", checker); complete("Verify", checker, { outcome: "pass" });
  assert.equal(finish().status, "done");
  assert.equal(get("Ship").readiness.state, "stale", "new evidence does not rewrite an earlier delivery");
  make("Correction", { dependsOn: ["Ship"] });
  assert.throws(() => accept("Correction"), { status: 409, message: /fresh evidence/ });
  act("Correction", lead, "edit", { dependsOn: ["NewVerify"] });
  assert.equal(get("Correction").readiness.state, "ready");
});

test("a later pass on the same build cannot overrule a human hold on a different check", (t) => {
  const { c, id, lead, checker, make, get, act, accept, complete } = fixture(t);
  c.orchestrator(id, lead.id);
  const m = c.milestones.create(id, lead, { title: "Ship", outcome: "Drafts survive a restart" });
  const active = c.milestones.update(id, m.id, lead, { action: "start", version: m.version });
  const finish = () => c.milestones.update(id, m.id, lead, { action: "complete", evidence: "Tested", version: active.version });
  make("Editor", { kind: "build", milestoneId: m.id });
  accept("Editor"); complete("Editor");
  const check = key => {
    make(key, { kind: "verify", covers: ["Editor"], milestoneId: m.id });
    accept(key, checker); complete(key, checker, { outcome: "pass", evidence: key });
  };
  check("Restore");
  const q = c.questions.create(id, lead, { title: "Recovery", prompt: "Is this restore test sufficient?",
    requiresHuman: true, blocksTaskIds: ["Restore"] });
  check("Font");
  assert.throws(finish, { status: 409, message: /Restore.*Q-1/ });
  const hold = c.questions.update(id, q.id, null, { version: q.version, action: "answer", text: "Do not rely on it", allowWork: false });
  assert.deepEqual(get("Restore").readiness.approvals, [q.id]);
  assert.doesNotMatch(get("Restore").readiness.reasons.join(" "), /Recheck Q-/);
  assert.throws(() => act("Restore", lead, "recheck", { note: "Run it again" }), { status: 409, message: /Q-1/ });
  assert.throws(finish, { status: 409, message: /Restore.*Q-1/ });
  c.questions.update(id, q.id, null, { version: hold.version, action: "answer", text: "I checked the evidence", allowWork: true });
  assert.equal(finish().completedWithoutVerify, false);
});

test("failed event publication rolls back a reservation change and rename together", (t) => {
  const { c, id, builder, make, get, act, accept } = fixture(t);
  make("Owner", { writeScopes: ["src"] });
  make("Following", { dependsOn: ["Owner"] });
  make("Other", { writeScopes: ["src/api"] });
  accept("Owner");
  const snapshot = c.tasks.list(id);
  c.db.exec("CREATE TRIGGER reject_task BEFORE INSERT ON channel_events WHEN NEW.type='task.edit' BEGIN SELECT RAISE(ABORT, 'no audit'); END");
  assert.throws(() => act("Owner", builder, "edit", { id: "Changed", writeScopes: [] }), /no audit/);
  assert.deepEqual(c.tasks.list(id), snapshot);
  assert.equal(get("Other").readiness.state, "waiting");
});

test("the ready queue and stale propagation handle deep plans without recursion", () => {
  const tasks = Array.from({ length: 12000 }, (_, i) => ({
    id: "T" + i, resultOrder: i + 1, status: i ? "completed" : "open",
    dependsOn: i ? ["T" + (i - 1)] : [],
  }));
  const plan = new TaskPlan(tasks);
  assert.equal(plan.view(tasks.at(-1)).readiness.state, "stale");
  assert.throws(() => plan.assertAcyclic({ id: "T0", dependsOn: ["T11999"] }, "T0"), { status: 409 });
});
