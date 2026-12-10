import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";

async function fixture(t, participantOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "council-periods-"));
  const app = await startServer({ root, port: 0, participantOptions });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const c = app.channels, id = c.create({ title: "Return", projectPath: root }).channel.id;
  const member = (name) => c.join(id, { invite: c.channel(id).invite, name, engine: "codex", sessionName: name });
  const alice = member("Alice"), bob = member("Bob");
  async function call(path, body, token = app.control) {
    const response = await fetch(app.url + "/api/channels/" + id + path, {
      method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json() };
  }
  return { root, app, c, id, alice, bob, call, periodId: alice.channel.currentPeriodId };
}

test("stop cuts off grants, concurrent Continue reuses one operation, and original membership reconnects once", async (t) => {
  const { c, root, id, alice, bob, call, periodId } = await fixture(t);
  const grant = alice.self.grant;
  assert.equal(grant.periodId, periodId);
  const initial = await call("/messages", { text: "Legacy" }, alice.token);
  assert.equal(initial.status, 200);
  const task = c.tasks.create(id, null, { title: "Finish", assigneeId: alice.self.id });
  await call("/tasks/" + task.id, { action: "accept", version: task.version, ...grant }, alice.token);
  assert.equal((await call("/periods/stop", { periodId })).status, 200);
  assert.equal((await call("/tasks", { title: "New task", ...grant }, alice.token)).status, 409);
  assert.equal((await call("/tasks/" + task.id, { action: "complete", version: task.version + 1, evidence: "checked", delivery: "committed", ...grant }, alice.token)).status, 200);
  const note = { ...grant, submissionId: "saved", finished: "Finished tests", nextStep: "Review" };
  assert.equal((await call("/periods/wrap-up", note, alice.token)).status, 200);
  assert.equal((await call("/periods/stop-now", { periodId })).status, 200);
  assert.ok(c.channel(id).stoppedAt);
  assert.equal((await call("/join", { invite: c.channel(id).invite, engine: "codex" })).status, 409);
  const preview = (await call("/periods/return")).data;
  assert.ok(preview.gaps.some((gap) => gap.seatId === bob.self.seatId));
  const intent = { stoppedPeriodId: periodId, seatIds: [alice.self.seatId], focus: "Review" };
  const results = await Promise.all(["one", "two"].map((requestId) => call("/periods/continue", { requestId, ...intent })));
  assert.deepEqual(results.map((r) => r.status), [200,200]);
  assert.equal(c.periods.list(id).length, 2);
  const self = (await call("", undefined, alice.token)).data.self;
  const reply = { ...self.reconnect, actualCwd: root, nativeSessionId: "Alice" };
  assert.equal((await call("/periods/reconnect", reply, bob.token)).status, 409);
  assert.equal((await call("/periods/reconnect", { ...reply, actualCwd: tmpdir() }, alice.token)).status, 409);
  const connected = await call("/periods/reconnect", reply, alice.token);
  assert.equal(connected.status, 200);
  assert.equal((await call("/periods/reconnect", reply, alice.token)).status, 409);
  const old = await call("/messages", { ...grant, text: "Late", identity: { model: "stale" } }, alice.token);
  assert.equal(old.data.code, "grant_stale");
  assert.notEqual(c.agent(id, alice.self.id).model, "stale");
  assert.equal((await call("/messages", { text: "Legacy again" }, alice.token)).data.code, "grant_required");
  assert.equal((await call("/messages", { ...connected.data.grant, text: "Back" }, alice.token)).status, 200);
  assert.equal((await call("/messages", { text: "Unselected" }, bob.token)).status, 409);
});

test("expired reconnect needs a fresh attempt; events during downtime appear only in their intended context", async (t) => {
  const { c, call, alice, bob, root, id, periodId } = await fixture(t);
  let now = Date.now();
  c.now = () => now;
  await call("/periods/stop", { periodId });
  now += 180001;
  c.periods.tick();
  assert.ok(c.channel(id).stoppedAt);
  await call("/brief", { purpose: "Second visit" });
  const privateEvent = c.message(id, null, { to: bob.self.id, text: "Only Bob" });
  const returned = (await call("/periods/return")).data;
  assert.equal(returned.changes[0].kind, "brief");
  assert.equal(c.periods.currentId(id), null);
  await call("/periods/continue", { stoppedPeriodId:periodId, requestId:"continue",seatIds:[alice.self.seatId] });
  const first = c.periods.ownAttempt(id, alice.self.id);
  now += 600001;
  const evidence = { actualCwd:root,nativeSessionId:"Alice" };
  assert.equal((await call("/periods/reconnect", { ...first,...evidence },alice.token)).status,409);
  const retry = await call("/periods/retry-seat", { periodId:first.periodId, seatId:first.seatId,priorAttemptId:first.attemptId,requestId:"retry" });
  assert.equal(retry.status,200);
  const fresh = c.periods.ownAttempt(id,alice.self.id);
  assert.notEqual(fresh.attemptId,first.attemptId);
  const connected = (await call("/periods/reconnect",{ ...fresh,...evidence },alice.token)).data;
  assert.equal(connected.catchUp.brief,"Second visit");
  assert.ok(!connected.catchUp.history.events.some((e) => e.id === privateEvent.id));
});

test("after the session-access await an in-flight request must still hold its original grant", async (t) => {
  const { c, call, alice, id, periodId, root } = await fixture(t);
  let release, arrived;
  const entered = new Promise((r) => { arrived = r; });
  const gate = new Promise((r) => { release = r; });
  const original = c.access.remember.bind(c.access);
  c.access.remember = async (...args) => { arrived(); await gate; return original(...args); };
  const queued = call("/messages", { text:"obsolete", ...alice.self.grant }, alice.token);
  await entered;
  c.periods.stop(id,{periodId});
  c.periods.closeStop(id,{periodId});
  c.periods.continue(id,{stoppedPeriodId:periodId, requestId:"next", seatIds:[alice.self.seatId]});
  c.periods.reconnect(id,alice.self,{...c.periods.ownAttempt(id,alice.self.id),actualCwd:root,nativeSessionId:"Alice"});
  release();
  assert.equal((await queued).data.code,"grant_stale");
  assert.ok(!c.history(id,null).events.some((e) => e.payload.text === "obsolete"));
});
