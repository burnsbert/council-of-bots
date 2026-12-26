import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Channels } from "../src/channels.js";
import { ChannelTerminalHost } from "../src/channel-terminal-host.js";
import { recordCheck } from "../src/work-control.js";
import { acceptAssignments, rotationAssignments, rotationBlocker } from "../src/rotation-work.js";

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-rotation-work-"));
  const c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  c.terminalHost = new ChannelTerminalHost(c);
  t.after(async () => {
    await c.terminalHost.shutdown();
    c.close();
    rmSync(root, { recursive: true, force: true });
  });
  const id = c.create({ title: "Offline mode" }).channel.id;
  const other = c.join(id, { invite: c.channel(id).invite, name: "Ada", engine: "codex" }).self;
  const seat = c.seats.create(id, { name: "Ben", engine: "codex", roles: ["Builder"] });
  // Exercise real grants and seat claims, keeping the join secret in memory.
  c.launch.writeJoinFile = async (_, run, claim) => claim;
  async function claim() {
    const { startId, joinFile } = await c.launch.reserve(id, seat.id, { requestId: randomUUID() });
    const { self } = c.launch.claim(id, seat.id, {
      startId, claim: joinFile, engine: seat.engine, actualCwd: seat.cwd, sessionName: randomUUID(),
    });
    c.launch.delivered(startId);
    return self;
  }
  const old = await claim();
  const make = (key, extra = {}) => c.tasks.create(id, null, { id: key, title: key, assigneeId: old.id, ...extra });
  const get = (key) => c.tasks.get(id, key);
  const act = (key, who, action, extra = {}) =>
    c.tasks.update(id, key, who, { action, version: get(key).version, ...extra });
  const view = () => rotationAssignments(c, id, old.id);
  const handoff = () => ({
    id: randomUUID(), seatId: seat.id, fromAgentId: old.id, periodId: c.periods.currentId(id), assignments: view(),
  });
  const replace = () => { c.leave(id, old.id); return claim(); };
  const accept = (r, member) => c.atomic(() => acceptAssignments(c, id, r, member.id));
  return { c, id, old, other, make, get, act, view, handoff, replace, accept };
}

test("takeover retains held paths, blockers and changed inputs without accepting pending assignments", async (t) => {
  const { c, id, old, other, make, get, act, view, handoff, replace, accept } = await fixture(t);
  make("Schema", { assigneeId: other.id });
  const publish = () => {
    act("Schema", other, "accept");
    act("Schema", other, "complete", { evidence: "Format checked", delivery: "implemented" });
  };
  publish();
  make("Store", { writeScopes: ["src/db"], dependsOn: ["Schema"] });
  act("Store", old, "accept");
  const blocked = act("Store", old, "block", { note: "Need sample" });
  make("Conflict", { assigneeId: other.id, writeScopes: ["src/db/save.js"] });
  make("Sync");
  make("Review", { kind: "review", covers: ["Store"], dependsOn: ["Store"], assigneeId: other.id });
  const question = c.questions.create(id, old, { title: "Sample", prompt: "Which version?", blocksTaskIds: ["Store"] });
  assert.deepEqual(view(), [
    { id: "Store", title: "Store", version: 3, status: "blocked", writeScopes: ["src/db"], blocker: "Need sample" },
    { id: "Sync", title: "Sync", version: 1, status: "assigned", writeScopes: [], blocker: "" },
  ]);
  const r = handoff(), fresh = await replace();
  assert.equal(get("Store").assigneeId, old.id);
  assert.throws(() => act("Conflict", other, "accept"), { status: 409 });
  act("Schema", null, "reopen", { note: "Support legacy format" });
  publish();
  const received = [];
  c.on("event", (e) => {
    if (e.type === "task.takeover") received.push([e.payload.task.id, get("Sync").assigneeId]);
  });
  assert.deepEqual(accept(r, fresh), ["Store", "Sync"]);
  assert.deepEqual(received, [["Store", fresh.id], ["Sync", fresh.id]]);
  const store = get("Store");
  assert.equal(store.assigneeId, fresh.id);
  assert.equal(store.assigneeSeatId, r.seatId);
  assert.equal(store.acceptedBy, fresh.id);
  assert.equal(store.status, "blocked");
  assert.equal(store.blocker, "Need sample");
  assert.equal(store.startedAfter, blocked.startedAfter);
  assert.deepEqual(store.readiness.waitingOn, ["Schema"]);
  assert.equal(store.version, blocked.version + 1);
  assert.equal(get("Sync").acceptedAt, null);
  assert.equal(get("Sync").status, "assigned");
  assert.deepEqual(c.questions.get(id, question.id), question);
  assert.throws(() => act("Conflict", other, "accept"), { status: 409 });
  assert.equal(act("Store", fresh, "resume").readiness.state, "active");
  act("Store", fresh, "complete", { evidence: "Migrated sample", delivery: "implemented" });
  assert.equal(get("Review").readiness.state, "ready");
  assert.equal(get("Conflict").readiness.state, "ready");
});

test("stale task versions block the whole takeover, while human decisions and historical ownership survive", async (t) => {
  const { c, id, old, other, make, get, act, view, handoff, replace, accept } = await fixture(t);
  for (const key of ["Keep", "Edit", "Move", "Remove", "Done"]) make(key);
  act("Keep", old, "accept");
  act("Done", old, "accept");
  const done = act("Done", old, "complete", { evidence: "Complete", delivery: "implemented" });
  const r = handoff(), fresh = await replace();
  act("Edit", null, "edit", { title: "Changed scope" });
  const moved = act("Move", null, "assign", { assigneeId: other.id });
  const removed = act("Remove", null, "cancel", { note: "No longer needed" });
  assert.throws(() => accept(r, fresh), { status: 409, message: /Edit changed/ });
  assert.equal(get("Keep").assigneeId, old.id);
  assert.equal(c.history(id, null).events.some((e) => e.type === "task.takeover"), false);
  const updated = view().map(({ id, version }) => ({ id, version }));
  for (const assignments of [null, [null], [{ id: "Keep" }], [...updated, updated[0]]])
    assert.throws(() => accept({ ...r, assignments }, fresh), { status: 400 });
  assert.throws(() => accept({ ...r, assignments: updated.slice(0, 1) }, fresh), { status: 409 });
  assert.deepEqual(accept({ ...r, assignments: [...updated, ...r.assignments.slice(2)] }, fresh), ["Keep", "Edit"]);
  assert.equal(get("Keep").status, "in_progress");
  assert.equal(get("Edit").title, "Changed scope");
  assert.deepEqual(get("Move"), moved);
  assert.deepEqual(get("Remove"), removed);
  assert.deepEqual(get("Done"), done);
  assert.deepEqual(view(), []);
});

test("only a live successor in the same seat and work period can take over", async (t) => {
  const { c, id, old, other, make, get, handoff, replace, accept } = await fixture(t);
  make("API");
  const r = handoff(), fresh = await replace();
  for (const member of [old, other]) assert.throws(() => accept(r, member), { status: 409 });
  for (const change of [{ periodId: randomUUID() }, { seatId: other.seatId }, { fromAgentId: other.id }])
    assert.throws(() => accept({ ...r, ...change }, fresh), { status: 409 });
  c.pause(id, true);
  assert.throws(() => accept(r, fresh), { status: 409 });
  c.pause(id, false);
  c.leave(id, fresh.id);
  assert.throws(() => accept(r, fresh), { status: 409 });
  assert.equal(get("API").assigneeId, old.id);
});

test("an open check blocks only its owner, a pending handoff blocks both parties", async (t) => {
  const { c, id, old, other, make, act, handoff, replace, accept } = await fixture(t);
  const reason = (who) => rotationBlocker(c, id, who.id);
  make("Export");
  act("Export", old, "accept");
  act("Export", old, "handoff", { to: other.id, note: "Verify samples" });
  for (const who of [old, other]) assert.match(reason(who), /Export/);
  act("Export", other, "decline_handoff", { note: "Still testing" });
  assert.equal(reason(old), "");
  const { runId } = recordCheck(c, id, old, { action: "start", name: "QA", resource: "device", revision: "rev-1" });
  assert.match(reason(old), /check #\d+ on device/);
  assert.equal(reason(other), "");
  const r = handoff(), fresh = await replace();
  assert.throws(() => accept(r, fresh), { status: 409, message: /device/ });
  recordCheck(c, id, null, { action: "finish", runId, outcome: "cancelled", evidence: "Device is free" });
  assert.deepEqual(accept(r, fresh), ["Export"]);
});
