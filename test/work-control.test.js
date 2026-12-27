import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { startServer } from "../src/server.js";
import { wakesOrchestrator } from "../src/channel-event-types.js";
import { describeEvent } from "../src/channel-read-link.js";
import { recordCheck } from "../src/work-control.js";

const unused = () => assert.fail("Work controls should not launch or discover providers");
const reservation = { action: "start", resource: "Simulator", name: "Smoke test", revision: "abc + iOS 18" };
const note = { after: 0, summary: "The app opens offline", next: "Check account switching" };

async function fixture(t, participantOptions = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "council-control-")));
  const projectPath = join(base, "project");
  mkdirSync(projectPath);
  let app;
  async function open() {
    app = await startServer({
      root: join(base, "data"), port: 0,
      participantOptions: { catalog: { list: unused, public: unused, resolve: unused }, sessionFactory: unused, ...participantOptions },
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
  function member(name, engine = "codex") {
    const { self, token } = c.join(id, { name, sessionName: name, engine, invite: c.channel(id).invite });
    return { ...self, call: client(token, self.grant) };
  }
  const lead = member("Aya"), worker = member("Ben");
  c.orchestrator(id, lead.id);
  return {
    c, id, projectPath, lead, worker, member, human: client(), anonymous: client(null), sessions: app.channelSessions,
    async restart() { await app.close(); await open(); },
  };
}

function watch(c, id, member) {
  const agent = c.agent(id, member.id);
  const { connectionId } = c.notifications.register(agent, {
    engine: "codex", sessionId: agent.sessionName, after: c.history(id, agent).cursor,
  });
  return async () => (await member.call("/notifications?connection=" + connectionId)).alerts.map(a => a.id);
}

test("changing the human brief wakes an idle team once and points each member to current instructions", async t => {
  const { c, id, lead, worker, human } = await fixture(t);
  await lead.call("/checkpoint", note);
  const alerts = [watch(c, id, lead), watch(c, id, worker)];
  const purpose = "Stop publishing. Review the private drafts locally.";
  await human("/brief", { purpose });
  const event = c.history(id, null).events.at(-1);
  assert.equal(event.type, "channel.brief");
  assert.equal(wakesOrchestrator(event, lead.id), true);
  assert.match(describeEvent(event, worker, () => "Human"), /work-brief/);
  assert.ok(!JSON.stringify(event.payload).includes(purpose));
  assert.deepEqual(await Promise.all(alerts.map(read => read())), [[event.id], [event.id]]);
  const brief = await lead.call("/work-brief");
  assert.equal(brief.checkpoint.current, false);
  assert.ok(brief.text.includes(purpose));
  await Promise.all([lead.call("/history"), worker.call("/history")]);
  await human("/brief", { purpose });
  assert.deepEqual(await Promise.all(alerts.map(read => read())), [[], []]);
});

test("a managed orchestrator gets a fresh turn for a brief edit and another when a peer ends", async t => {
  const turns = [];
  const { c, id, projectPath, human, sessions } = await fixture(t, {
    catalog: { list: unused, public: unused, resolve: async () => ({
      engine: { label: "Claude Code", executable: {} }, model: { id: "test", efforts: [] },
    }) },
    sessionFactory: () => ({ start: async () => {}, stop: async () => {}, turn: async prompt => {
      turns.push(JSON.parse(prompt));
      return "[quiet]";
    } }),
  });
  const other = c.create({ title: "Other project", projectPath }).channel.id;
  c.tasks.create(other, null, { title: "Private change", id: "Private", writeScopes: ["src"] });
  c.tasks.update(other, "Private", null, { version: 1, action: "accept" });
  await human("/tasks", { title: "Update parser", id: "Parser", writeScopes: ["src/parser"] });
  const manager = await sessions.launch(id, { engine: "claude", model: "test" });
  async function settled(n) {
    for (let i = 0; i < 100 && (turns.length < n || sessions.live.get(manager.id)?.busy); i++)
      await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(turns.length, n);
    return turns.at(-1);
  }
  await settled(1);
  const purpose = "Keep all records on this machine";
  await human("/brief", { purpose });
  const updated = await settled(2);
  assert.ok(updated.history.events.some(e => e.type === "channel.brief"));
  assert.ok(JSON.stringify(updated).includes(purpose));
  c.end(other);
  const freed = await settled(3);
  assert.deepEqual(freed.history.events.find(e => e.type === "work.ready").payload.taskIds, ["Parser"]);
  assert.doesNotMatch(JSON.stringify(freed), /Private change/);
});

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
  await human("/periods/continue", { requestId: "next", stoppedPeriodId: periodId, seatIds: [lead.seatId], reconnectSeatIds: [lead.seatId] });
  const { self } = await lead.call("");
  const { grant } = await lead.call("/periods/reconnect", { ...self.reconnect, actualCwd: projectPath, nativeSessionId: "Aya" });
  for (const [path, body] of [["/plan", plan], ["/checkpoint", note], ["/checks", reservation]]) {
    const result = await lead.call(path, body, 409);
    assert.equal(result.code, "grant_stale");
  }
  assert.equal((await lead.call("/periods/check", grant)).active, true);
  assert.equal((await lead.call("/checks", { ...reservation, ...grant })).periodId, grant.periodId);
});

test("project method survives reopening, preserves lessons and is restricted to the lead", async t => {
  const { human, lead, worker, restart } = await fixture(t);
  const body = { after: 0, mode: "ios", target: "User can reopen offline", lessons: "Do not reset the cache on launch" };
  await worker.call("/method", body, 403);
  const first = await lead.call("/method", body);
  await human("/method", body, 409);
  await human("/method", { after: first.id, mode: "constructor" }, 400);
  await human("/method", { after: first.id, quick: "Offline unit test", budgetMinutes: 12 });
  await restart();
  const { memory } = await human("");
  assert.equal(memory.method.lessons, body.lessons);
  assert.equal(memory.method.quick, "Offline unit test");
  assert.equal(memory.method.budgetMinutes, 12);
  assert.match(memory.method.integrated, /simulator/);
  const workerBrief = await worker.call("/work-brief");
  assert.equal(workerBrief.memory.method.target, body.target);
  assert.equal(workerBrief.direction, undefined);
});

test("only the local lead and affected owner wake when the final external claim clears", async t => {
  const { c, id, projectPath, lead, worker, member, human } = await fixture(t);
  const bystander = member("Cora");
  const other = c.create({ title: "Secret channel", projectPath }).channel.id;
  const hold = (key, scope) => {
    c.tasks.create(other, null, { title: "Private task", id: key, writeScopes: [scope] });
    c.tasks.update(other, key, null, { action: "accept", version: 1 });
  };
  hold("PRIVATE", "app/private");
  hold("SECRET", "app/second");
  await human("/tasks", { title: "Edit app", id: "LOCAL", assigneeId: worker.id, writeScopes: ["app"] });
  await human("/tasks", { title: "Independent", assigneeId: bystander.id, writeScopes: ["docs"] });
  await lead.call("/checkpoint", { after: 0, summary: "Files reserved", next: "Wait for the app folder" });
  const alerts = [lead, worker, bystander].map(m => watch(c, id, m));
  const poll = () => Promise.all(alerts.map(read => read()));
  const finish = key => c.tasks.update(other, key, null, { action: "complete", version: 2, delivery: "implemented", evidence: "Private result" });
  finish("PRIVATE");
  assert.deepEqual(await poll(), [[], [], []]);
  assert.equal((await human("")).checkpoint.current, true);
  const emitted = [];
  c.on("event", e => { if (e.channelId === id) emitted.push(e); });
  assert.throws(() => c.atomic(() => { finish("SECRET"); throw new Error("rollback"); }), /rollback/);
  assert.deepEqual(emitted, []);
  assert.deepEqual(await poll(), [[], [], []]);
  finish("SECRET");
  assert.equal(emitted.length, 1);
  const [event] = emitted;
  assert.deepEqual(await poll(), [[event.id], [event.id], []]);
  assert.equal((await human("")).checkpoint.current, false);
  assert.equal(wakesOrchestrator(event, lead.id), true);
  assert.match(describeEvent(event, worker, () => "Human"), /LOCAL.*tasks/);
  assert.doesNotMatch(JSON.stringify(event), /private|secret|second/i);
  assert.ok(!JSON.stringify(event).includes(other));
  assert.equal((await worker.call("/tasks/LOCAL")).readiness.state, "ready");
});

test("a returning worker gets the release alert and must accept again with its current grant", async t => {
  const { c, id, human, worker, projectPath } = await fixture(t);
  const path = "/tasks/Export";
  await human("/tasks", { id: "Export", title: "Export drafts", assigneeId: worker.id, writeScopes: ["app"] });
  await worker.call(path, { action: "accept", version: 1 });
  const { periodId } = worker.grant;
  await human("/periods/stop-now", { periodId });
  const other = c.create({ title: "Other project", projectPath }).channel.id;
  c.tasks.create(other, null, { title: "Update schema", id: "Schema", writeScopes: ["app/schema"] });
  c.tasks.update(other, "Schema", null, { action: "accept", version: 1 });
  await human("/periods/continue", { requestId: "return", stoppedPeriodId: periodId, seatIds: [worker.seatId], reconnectSeatIds: [worker.seatId] });
  const { self } = await worker.call("");
  const { grant } = await worker.call("/periods/reconnect", { ...self.reconnect, actualCwd: projectPath, nativeSessionId: "Ben" });
  const waiting = await worker.call(path);
  assert.equal(waiting.assigneeId, worker.id);
  assert.equal(waiting.readiness.holdsScopes, false);
  const accept = { action: "accept", version: waiting.version };
  await worker.call(path, { ...accept, ...grant }, 409);
  const alerts = watch(c, id, worker);
  c.tasks.update(other, "Schema", null, { action: "complete", version: 2, delivery: "implemented", evidence: "Updated" });
  const event = c.history(id, null).events.at(-1);
  assert.equal(event.type, "work.ready");
  assert.deepEqual(await alerts(), [event.id]);
  assert.equal((await worker.call(path, accept, 409)).code, "grant_stale");
  assert.equal((await worker.call(path, { ...accept, ...grant })).readiness.holdsScopes, true);
});

test("check finishes, scope edits and project stops wake the waiting channel even across restart", async t => {
  const { c, id, projectPath, lead, worker, human, restart } = await fixture(t);
  const other = c.create({ title: "Elsewhere", projectPath }).channel.id;
  const periodId = c.periods.currentId(other);
  const { runId } = recordCheck(c, other, null,
    { ...reservation, resource: "iOS Simulator" });
  c.tasks.create(other, null, { title: "Write", id: "Writer", writeScopes: ["src", "tests"] });
  c.tasks.update(other, "Writer", null, { action: "accept", version: 1 });
  for (const [key, scope] of [["Verify", "@xcode-sim"], ["Fix", "src/api"], ["Cases", "tests/api"]])
    await human("/tasks", { title: key, id: key, writeScopes: [scope], assigneeId: worker.id });
  const alerts = watch(c, id, worker);
  recordCheck(c, other, null, { action: "finish", runId, outcome: "pass", evidence: "Device released" });
  c.tasks.update(other, "Writer", null, { action: "edit", version: 2, writeScopes: ["tests"] });
  c.periods.stop(other, { periodId }, true);
  const events = c.history(id, null).events.filter(e => e.type === "work.ready");
  assert.deepEqual(events.map(e => e.payload.taskIds), [["Verify"], ["Fix"], ["Cases"]]);
  assert.ok(events.every(e => wakesOrchestrator(e, lead.id)));
  await restart();
  assert.deepEqual(await alerts(), events.map(e => e.id));
  await worker.call("/history");
  assert.deepEqual(await alerts(), []);
});

test("service suggests independent owners, protects checkout scopes and batches unverified delivery", async t => {
  const { c, id, worker, lead, human, projectPath } = await fixture(t);
  const other = c.create({ title: "Sibling", projectPath }).channel.id;
  const shared = c.tasks.create(other, null, { title: "Private project", id: "PRIVATE", writeScopes: ["src/export"] });
  c.tasks.update(other, shared.id, null, { action: "accept", version: 1 });
  const { tasks } = await lead.call("/plan", { tasks: [
    { title: "Build", kind: "build", writeScopes: ["src/export/ui"], assigneeId: worker.id },
    { title: "Research", kind: "research", writeScopes: ["docs"] },
    { title: "Write", writeScopes: ["docs/api.md"] },
  ] });
  assert.equal(tasks[0].readiness.state, "waiting");
  assert.doesNotMatch(JSON.stringify(tasks[0].readiness), /PRIVATE/);
  await worker.call("/tasks/" + tasks[0].id, { action: "accept", version: 1 }, 409);
  const plan = (await human("")).direction;
  assert.equal(plan.suggestions.length, 1);
  c.tasks.update(other, shared.id, null, { action: "complete", delivery: "implemented", evidence: "Done", version: 2 });
  await worker.call("/tasks/" + tasks[0].id, { action: "accept", version: 1 });
  await worker.call("/tasks/" + tasks[0].id, { action: "complete", delivery: "implemented", evidence: "Done", version: 2 });
  const { direction } = await lead.call("/work-brief");
  assert.deepEqual(direction.verification.covers, [tasks[0].id]);
  assert.equal(direction.verification.candidate.memberId, lead.id);
  const draft = {
    expectedCoverage: [{ id: tasks[0].id, version: 3 }],
    tasks: [{ title: "Check export", kind: "verify", covers: direction.verification.covers }],
  };
  await human("/plan", { ...draft, expectedCoverage: [{ id: tasks[0].id, version: 2 }] }, 409);
  await lead.call("/plan", draft);
  await human("/plan", draft, 409);
  assert.equal((await lead.call("/work-brief")).direction.verification, null);
});

test("a mixed team resumes after restart, repairs a failed combined check and proves the milestone", async t => {
  const { c, id, human, lead, worker, member, restart, projectPath } = await fixture(t);
  const reviewer = member("Dana", "claude");
  c.setRoles(id, null, reviewer.id, ["Review & QA"]);
  const target = "Articles reopen at the same paragraph without a network.";
  await human("/decisions", { kind: "decree", title: "Privacy", text: "No analytics", reason: "Offline only" });
  await lead.call("/method", { after: 0, mode: "ios", target, lessons: "Test offline first" });
  const m = await lead.call("/milestones", { title: "Offline", outcome: target });
  const stage = "/milestones/" + m.id;
  const active = await lead.call(stage, { version: m.version, action: "start" });
  const build = key => ({ id: key, title: key, kind: "build", milestoneId: m.id, assigneeId: worker.id, writeScopes: ["ios/" + key] });
  const rows = ["Cache", "Scroll"];
  await lead.call("/plan", { tasks: rows.map(build) });
  const use = async (call, key, action, extra = {}, status = 200) => {
    const path = "/tasks/" + key;
    const { version } = await human(path);
    return call(path, { action, version, ...extra }, status);
  };
  for (const key of rows) {
    await use(worker.call, key, "accept");
    await use(worker.call, key, "complete", { delivery: "implemented", evidence: key + " unit tests" });
  }
  const batch = (await lead.call("/work-brief")).direction.verification;
  assert.deepEqual(new Set(batch.covers), new Set(rows));
  assert.equal(batch.candidate.memberId, reviewer.id);
  await lead.call("/plan", { tasks: [{ id: "QA", title: target, kind: "verify", covers: batch.covers, milestoneId: m.id, assigneeId: reviewer.id }] });
  await use(reviewer.call, "QA", "accept");
  await use(reviewer.call, "QA", "complete", { outcome: "fail", evidence: "Position lost after force quit" });
  await lead.call("/checkpoint", { after: 0, summary: "Cold restart loses position", next: "Persist the offset" });
  const { periodId } = lead.grant;
  await human("/periods/stop-now", { periodId });
  await restart();
  const team = [lead, worker, reviewer];
  await human("/periods/continue", { requestId: "return", stoppedPeriodId: periodId, seatIds: team.map(a => a.seatId), reconnectSeatIds: team.map(a => a.seatId) });
  async function reconnect(agent, nativeSessionId) {
    const { self } = await agent.call("");
    const { grant } = await agent.call("/periods/reconnect", { ...self.reconnect, actualCwd: projectPath, nativeSessionId });
    return (path, body, status) => agent.call(path, { ...body, ...grant }, status);
  }
  const manage = await reconnect(lead, "Aya"), implement = await reconnect(worker, "Ben"), verify = await reconnect(reviewer, "Dana");
  const fresh = await lead.call("/work-brief");
  assert.equal(fresh.memory.method.target, target);
  assert.equal(fresh.memory.rules[0].text, "No analytics");
  assert.equal(fresh.checkpoint.next, "Persist the offset");
  assert.ok(fresh.direction.alerts.some(a => a.type === "proof"));
  const close = { version: active.version, action: "complete", evidence: "Cold restart now restores position" };
  await manage(stage, close, 409);
  await manage("/plan", { tasks: [build("Persist")] });
  const retry = await use(manage, "QA", "recheck", { note: "Repeat cold restart after the repair", covers: ["Persist"] });
  assert.deepEqual(new Set(retry.covers), new Set([...rows, "Persist"]));
  assert.match(retry.rechecking.evidence, /force quit/);
  await use(verify, "QA", "accept", {}, 409);
  await use(implement, "Persist", "accept");
  await use(implement, "Persist", "complete", { delivery: "implemented", evidence: "Regression passes" });
  await use(verify, "QA", "accept");
  await use(verify, "QA", "complete", { outcome: "pass", evidence: "Offline reopen restores paragraph 8 twice" });
  assert.equal((await manage(stage, close)).status, "done");
  assert.equal((await human("")).direction.verification, null);
});
