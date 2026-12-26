import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startServer } from "../src/server.js";

const unused = () => assert.fail("Work controls should not launch or discover providers");
const reservation = { action: "start", resource: "Simulator", name: "Smoke test", revision: "abc + iOS 18" };
const note = { after: 0, summary: "The app opens offline", next: "Check account switching" };

async function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "council-control-")));
  const projectPath = join(base, "project");
  mkdirSync(projectPath);
  let app;
  async function open() {
    app = await startServer({
      root: join(base, "data"), port: 0,
      participantOptions: { catalog: { list: unused, public: unused, resolve: unused }, sessionFactory: unused },
    });
    app.channels.identityResolver = { resolve: () => ({}) };
  }
  t.after(async () => {
    await app?.close();
    rmSync(base, { recursive: true, force: true });
  });
  await open();
  const c = app.channels, id = c.create({ title: "Offline reading", projectPath, teamSetup: true }).channel.id;
  function client(token, grant) {
    return async (path, body, expected = 200) => {
      const secret = token === undefined ? app.control : token;
      const response = await fetch(app.url + "/api/channels/" + id + path, {
        headers: { "Content-Type": "application/json", ...(secret && { Authorization: "Bearer " + secret }) },
        ...(body && { method: "POST", body: JSON.stringify({ ...grant, ...body }) }),
      });
      const data = await response.json();
      if (expected === null) return { status: response.status, data };
      assert.equal(response.status, expected, path + " " + (data.error || "unexpected success"));
      return data;
    };
  }
  function member(name) {
    const { self, token } = c.join(id, { name, sessionName: name, engine: "codex", invite: c.channel(id).invite });
    return { ...self, call: client(token, self.grant) };
  }
  const lead = member("Aya"), worker = member("Ben");
  c.orchestrator(id, lead.id);
  return {
    c, id, projectPath, lead, worker, human: client(), anonymous: client(null),
    async restart() { await app.close(); await open(); },
  };
}

test("the human desk opens at the newest page, agent history remains explicit and cited events are addressable", async (t) => {
  const { c, id, lead, worker, human } = await fixture(t);
  const dm = c.message(id, null, { text: "Private detail", to: lead.id });
  for (let i = 0; i < 115; ++i) c.message(id, worker, { text: "Earlier work " + i });
  const latest = c.message(id, null, { text: "Current direction" });
  const tail = await human("/history?tail=1");
  assert.equal(tail.hasEarlier, true);
  assert.equal(tail.events.length, 100);
  assert.equal(tail.events.at(-1).id, latest.id);
  assert.ok(tail.events.every((e) => e.id > dm.id));
  const first = await worker.call("/history?tail=1");
  assert.equal(first.hasEarlier, undefined);
  assert.ok(first.hasMore);
  assert.equal(first.events[0].type, "channel.created");
  assert.ok(first.events.every((e) => e.id !== dm.id));
  const one = await human(`/history?after=${dm.id - 1}&throughEventId=${dm.id}`);
  assert.equal(one.cursor, dm.id);
  assert.deepEqual(one.events.map((e) => e.id), [dm.id]);
  const brief = await lead.call("/work-brief");
  assert.deepEqual(brief.self.grant, { ...lead.grant });
  assert.doesNotMatch(JSON.stringify(brief), /Private detail/);
  assert.equal(c.get("SELECT 1 FROM message_receipts WHERE messageId=?", dm.id), undefined);
});

test("a historical insight keeps the original result even when the task is reopened and edited", async (t) => {
  const { worker, human } = await fixture(t);
  const task = await human("/tasks", { title: "Old title", assigneeId: worker.id });
  const update = "/tasks/" + task.id;
  const accepted = await worker.call(update, { action: "accept", version: task.version });
  const completed = await worker.call(update, { action: "complete", version: accepted.version, evidence: "Initial check", delivery: "implemented" });
  const before = await human("/work-brief");
  assert.match(before.next, /evidence.*handoff/);
  const reopened = await human(update, { action: "reopen", version: completed.version, note: "Run under low memory" });
  await human(update, { action: "edit", version: reopened.version, title: "Revised scope" });
  const { deliveries } = (await human("/work-brief")).insights;
  assert.equal(deliveries.length, 1);
  assert.match(deliveries[0].title, /Old title/);
  assert.equal(deliveries[0].detail, "Initial check");
  const n = deliveries[0].eventId;
  const { events } = await human(`/history?after=${n-1}&throughEventId=${n}`);
  assert.equal(events[0].payload.task.evidence, deliveries[0].detail);
});

test("a plan publishes complete dependency chains or no tasks, history or notifications", async (t) => {
  const { c, id, lead, worker, human } = await fixture(t);
  const seen = [];
  c.on("event", (e) => {
    if (e.channelId === id && e.type === "task.created") seen.push(c.tasks.list(id).map((task) => task.id));
  });
  const before = (await human("/history")).cursor;
  const build = { ref: "$build", title: "Cache books", assigneeId: worker.id, writeScopes: ["src/cache"] };
  const docs = { ref: "$docs", title: "Update usage", dependsOn: ["$build"], assigneeId: worker.id };
  const qa = { title: "Open a cached book", kind: "verify", covers: ["$build", "$docs"], assigneeId: lead.id };
  for (const bad of [qa, { ...docs, ref: "$build" }, { ...docs, writeScopes: ["../other"] }])
    await lead.call("/plan", { tasks: [build, bad] }, 400);
  assert.deepEqual((await human("/tasks")).tasks, []);
  assert.deepEqual((await human("/history?after=" + before)).events, []);
  assert.deepEqual(seen, []);

  const { tasks } = await lead.call("/plan", { tasks: [build, docs, qa] });
  const [code, usage, verify] = tasks, ids = tasks.map((task) => task.id);
  assert.deepEqual(seen, [ids, ids, ids]);
  assert.deepEqual(tasks.map((task) => task.readiness.state), ["ready", "waiting", "waiting"]);
  assert.deepEqual(usage.dependsOn, [code.id]);
  assert.deepEqual(verify.covers, [code.id, usage.id]);
  assert.deepEqual(verify.dependsOn, verify.covers);
  const wrongRoute = await worker.call("/tasks", { action: "accept", id: code.id, version: code.version }, 400);
  assert.match(wrongRoute.error, /POST \/tasks\/TASK_ID/);
  const accept = { action: "accept", version: verify.version };
  await lead.call("/tasks/" + verify.id, accept, 409);
  for (const task of [code, usage]) {
    const path = "/tasks/" + task.id;
    const active = await worker.call(path, { action: "accept", version: task.version });
    const complete = { action: "complete", evidence: "Fixture opens offline", delivery: "implemented" };
    await worker.call(path, { ...complete, version: task.version }, 409);
    await worker.call(path, { ...complete, version: active.version });
  }
  const ready = await lead.call("/tasks/" + verify.id);
  assert.equal(ready.readiness.state, "ready");
  assert.equal((await lead.call("/tasks/" + verify.id, accept)).status, "in_progress");
});

test("the oldest member waits for a designated orchestrator before publishing plans or handoffs", async (t) => {
  const { human, lead, projectPath } = await fixture(t);
  const seat = await human("/seats", { name: "Dee", engine: "codex", requestedCwd: projectPath }, 201);
  const path = "/seats/" + seat.id;
  const staged = await human(path, { action: "set_lead", version: seat.version, leadKind: "orchestrator", replace: true });
  assert.match((await lead.call("/work-brief")).next, /wait .*orchestrator/i);
  const plan = { tasks: [{ title: "Collect fixtures" }] };
  await lead.call("/plan", plan, 403);
  await lead.call("/checkpoint", note, 403);
  const posted = await human("/checkpoint", note);
  assert.equal((await human("/plan", plan)).tasks.length, 1);
  // With the vacancy removed the usual interim lead can coordinate.
  await human(path, { action: "clear_lead", version: staged.seat.version });
  await lead.call("/checkpoint", { ...note, after: posted.id });
  await lead.call("/plan", { tasks: [{ title: "Check the fixtures" }] });
});

test("permissions and checkpoint versions protect the shared handoff across restart", async (t) => {
  const { lead, worker, anonymous, human, restart } = await fixture(t);
  const plan = { tasks: [{ title: "Prepare fixtures" }] };
  for (const [path, body] of [["/plan", plan], ["/checkpoint", note], ["/checks", reservation]]) {
    await anonymous(path, body, 401);
    const stale = await lead.call(path, { ...body, grantVersion: lead.grant.grantVersion + 1 }, 409);
    assert.equal(stale.code, "grant_stale");
  }
  await anonymous("/checks", undefined, 401);
  await anonymous("/work-brief", undefined, 401);
  await worker.call("/plan", plan, 403);
  await worker.call("/checkpoint", note, 403);
  await human("/orchestration-only", { enabled: true });
  await lead.call("/checks", reservation, 403);
  assert.equal((await human("/checks")).total, 0);
  assert.deepEqual((await human("/tasks")).tasks, []);
  assert.equal((await human("/work-brief")).checkpoint, null);
  const posted = await lead.call("/checkpoint", note);
  assert.equal((await human("")).checkpoint.author, "Orchestrator");
  assert.equal((await worker.call("")).checkpoint, undefined, "keep added context out of automatic agent snapshots");
  await human("/checkpoint", { ...note, summary: "Lost edit" }, 409);
  const updated = await human("/checkpoint", { ...note, after: posted.id, risks: "No multi-account fixture" });
  await restart();
  const brief = await worker.call("/work-brief");
  assert.equal(brief.checkpoint.author, "Human");
  assert.equal(brief.checkpoint.eventId, updated.id);
  assert.equal(brief.checkpoint.risks, "No multi-account fixture");
  assert.deepEqual((await human("")).checkpoint, brief.checkpoint);
  assert.ok(!("insights" in brief));
  assert.ok((await human("/work-brief")).insights);
  await lead.call("/checkpoint", { ...note, after: posted.id }, 409);
});

test("a task and a check cannot take the same resource from each other, including during handoff", async (t) => {
  const { lead, worker, human } = await fixture(t);
  const task = await human("/tasks", { title: "Inspect offline launch", assigneeId: worker.id, writeScopes: ["@SIMULATOR"] });
  const path = "/tasks/" + task.id;
  const { runId } = await lead.call("/checks", reservation);
  assert.deepEqual((await worker.call(path)).readiness.conflicts, [{ runId, scope: "@SIMULATOR" }]);
  const accept = { action: "accept", version: task.version };
  await worker.call(path, accept, 409);
  await worker.call("/checks", { ...reservation, resource: "@simulator", name: "Another suite" }, 409);
  await worker.call("/checks", { ...reservation, resource: "spare-device" }, 409);
  const finish = { action: "finish", runId, outcome: "pass", evidence: "Opened cached book offline" };
  await worker.call("/checks", finish, 403);
  await lead.call("/checks", { ...finish, evidence: "" }, 400);
  const released = await lead.call("/checks", finish);
  assert.deepEqual(released.payload.notifyAgentIds, [worker.id]);
  await lead.call("/checks", finish, 409);
  const active = await worker.call(path, accept);
  const other = { ...reservation, name: "Profile page" };
  await lead.call("/checks", other, 409);
  const held = await worker.call("/checks", other);
  const offer = await worker.call(path, { action: "handoff", version: active.version, to: lead.id, note: "Profile loaded" });
  const take = { action: "accept_handoff", version: offer.version };
  await lead.call(path, take, 409);
  const end = await worker.call("/checks", { ...finish, runId: held.runId });
  assert.deepEqual(end.payload.notifyAgentIds, [lead.id]);
  assert.equal((await lead.call(path, take)).assigneeId, lead.id);
});

test("racing reservations and outcomes leave one owner and one result in the log", async (t) => {
  const { lead, worker, human } = await fixture(t);
  const attempts = await Promise.all([
    lead.call("/checks", reservation, null),
    worker.call("/checks", { ...reservation, name: "Other check", resource: "@SIMULATOR" }, null),
  ]);
  assert.deepEqual(attempts.map((reply) => reply.status).sort(), [200, 409]);
  const winner = attempts.findIndex((reply) => reply.status === 200);
  const owner = [lead, worker][winner];
  const { runId } = attempts[winner].data;
  const log = await human("/checks");
  assert.equal(log.total, 1);
  assert.equal(log.running[0].by, owner.id);
  assert.equal(log.running[0].id, runId);
  const finish = { action: "finish", runId };
  const results = await Promise.all([
    owner.call("/checks", { ...finish, outcome: "pass", evidence: "All passed" }, null),
    human("/checks", { ...finish, outcome: "cancelled", evidence: "Retire reservation" }, null),
  ]);
  assert.deepEqual(results.map((reply) => reply.status).sort(), [200, 409]);
  const final = await human("/checks");
  assert.equal(final.running.length, 0);
  assert.equal(final.recent.length, 1);
  assert.equal(final.recent[0].evidence, results.find((reply) => reply.status === 200).data.payload.evidence);
  const entries = (await human("/history")).events.filter((e) => e.type.startsWith("work.check-"));
  assert.deepEqual(entries.map((e) => e.type), ["work.check-start", "work.check-end"]);
});

test("a passing run supplies evidence for the same revision, with explicit reasons for repeats", async (t) => {
  const { human, restart } = await fixture(t);
  const { runId } = await human("/checks", reservation);
  await restart();
  assert.equal((await human("/checks")).running[0].id, runId);
  const finish = { action: "finish", runId, outcome: "pass", evidence: "8 passing tests on an offline phone" };
  await human("/checks", finish);
  const same = { ...reservation, name: "  smoke    TEST ", resource: "loaner" };
  const rejected = await human("/checks", same, 409);
  assert.equal(rejected.details.prior.evidence, finish.evidence);
  const cancelled = await human("/checks", { ...same, repeatReason: "Investigate intermittent crash" });
  assert.equal(cancelled.previous, runId);
  await human("/checks", { ...finish, runId: cancelled.runId, outcome: "cancelled", evidence: "Device unavailable" });
  const stillPassed = await human("/checks", same, 409);
  assert.equal(stillPassed.details.prior.id, runId, "cancelling a repeat must not displace passing evidence");
  const repeat = await human("/checks", { ...same, repeatReason: "Reproduce an intermittent crash" });
  assert.equal(repeat.previous, cancelled.runId);
  await human("/checks", { ...finish, runId: repeat.runId, outcome: "fail", evidence: "Cold launch crashed" });
  const retry = await human("/checks", reservation);
  assert.equal(retry.previous, repeat.runId);
  const fresh = await human("/checks", { ...same, revision: "ABC + iOS 18" });
  assert.equal(fresh.previous, null);
  const log = await human("/checks");
  assert.equal(log.total, 5);
  assert.equal(log.repeats, 3);
  assert.equal(log.recent[0].outcome, "fail");
  assert.equal(log.recent[0].repeatReason, "Reproduce an intermittent crash");
});

test("older check evidence remains reachable and authoritative beyond the first page", async (t) => {
  const { human } = await fixture(t);
  const ids = [];
  for (let i = 0; i < 25; i++) {
    const { runId } = await human("/checks", { ...reservation, revision: "r" + i });
    ids.push(runId);
    await human("/checks", { action: "finish", runId, outcome: "pass", evidence: "Passed on r" + i });
  }
  const latest = await human("/checks");
  assert.equal(latest.before, ids[1]);
  const older = await human("/checks?before=" + latest.before);
  assert.equal(older.before, null);
  assert.deepEqual([...latest.recent, ...older.recent].map((r) => r.id), ids.reverse());
  assert.equal(older.recent[0].evidence, "Passed on r0");
  const repeat = await human("/checks", { ...reservation, revision: "r0" }, 409);
  assert.equal(repeat.details.prior.id, older.recent[0].id);
  await human("/checks?before=-1", undefined, 400);
});

test("pause, wrap-up and Continue guard each new stage and leave unfinished reservations visible", async (t) => {
  const { human, lead, projectPath } = await fixture(t);
  const { periodId } = lead.grant;
  const plan = { tasks: [{ title: "Start a new job" }] };
  const task = await human("/tasks", { title: "Current job", assigneeId: lead.id });
  const { runId } = await lead.call("/checks", reservation);
  const other = { ...reservation, name: "Index", resource: "build-host" };
  await human("/pause", { paused: true });
  await lead.call("/periods/check", {}, 409);
  await lead.call("/plan", plan, 409);
  await human("/plan", plan, 409);
  await lead.call("/checks", other, 409);
  await lead.call("/tasks/" + task.id, { action: "accept", version: task.version }, 409);
  await human("/pause", { paused: false });
  assert.equal((await lead.call("/periods/check", {})).active, true);
  const second = await lead.call("/checks", other);
  await human("/periods/stop", { periodId });
  await lead.call("/plan", plan, 409);
  await lead.call("/checkpoint", note, 409);
  const finish = { action: "finish", outcome: "pass", evidence: "Index loads" };
  await lead.call("/checks", { ...finish, runId: second.runId });
  await human("/periods/stop-now", { periodId });
  await human("/checks", { ...finish, runId }, 409);
  assert.deepEqual((await human("/checks")).running.map((r) => r.id), [runId]);
  await human("/checks", { action: "finish", runId, outcome: "cancelled", evidence: "Confirmed process exit" });
  await human("/periods/continue", { requestId: "next", stoppedPeriodId: periodId, seatIds: [lead.seatId] });
  const { self } = await lead.call("");
  const { grant } = await lead.call("/periods/reconnect", { ...self.reconnect, actualCwd: projectPath, nativeSessionId: "Aya" });
  for (const [path, body] of [["/plan", plan], ["/checkpoint", note], ["/checks", reservation]]) {
    const result = await lead.call(path, body, 409);
    assert.equal(result.code, "grant_stale");
  }
  assert.equal((await lead.call("/periods/check", grant)).active, true);
  assert.equal((await lead.call("/checks", { ...reservation, ...grant })).periodId, grant.periodId);
});
