import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";
import { saveSettings } from "../src/settings.js";
import { channelRequest } from "../src/channel-access.js";

async function fixture(t, participantOptions = {}, useProjectFolder = true, teamSetup = true) {
  const root = mkdtempSync(join(tmpdir(), "council-periods-"));
  const app = await startServer({ root, port: 0, participantOptions });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const c = app.channels,
    id = c.create({ title: "Return", teamSetup, projectPath: useProjectFolder ? root : undefined }).channel.id;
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
  return { root, app, c, id, alice, bob, call, periodId: alice.channel.currentPeriodId };
}

test("immediate stop skips wrap-up, ends polling, preserves tasks and rejects stale external stages", async (t) => {
  const { app, c, id, call, periodId, alice, root } = await fixture(t);
  const task = c.tasks.create(id, null, { title: "Build", assigneeId: alice.self.id });
  const member = c.agent(id, alice.self.id);
  const access = await c.access.remember(member, alice.token, app.url + "/api/channels/" + id);
  const check = (grant) => channelRequest({ accessFile: access.accessFile, path: "/periods/check", method: "POST", body: grant });
  const grant = alice.self.grant;
  assert.equal((await check(grant)).active, true);
  await assert.rejects(check({}), /no longer authorized/);
  await call("/pause", { paused: true });
  await assert.rejects(check(grant), /paused/);
  await call("/pause", { paused: false });
  assert.equal((await call("/periods/stop-now", { periodId }, alice.token)).status, 403);
  const cursor = c.history(id).cursor;
  const pending = call("/history?after=" + cursor + "&wait=25", undefined, alice.token);
  const op = await call("/periods/stop-now", { periodId });
  assert.equal(op.data.phase, "stopped");
  assert.equal((await pending).data.stopQuerying, true);
  assert.equal((await call("/periods/stop-now", { periodId })).data.phase, "stopped");
  assert.deepEqual(c.history(id, null, cursor).events.map(e => e.type), ["period.stopped"]);
  assert.equal(c.periods.grant(id, alice.self.id), null);
  assert.equal(c.tasks.get(id, task.id).status, "assigned");
  await assert.rejects(check(grant), /stop querying/i);
  for (const path of ["", "/tasks", "/history?after=" + c.history(id).cursor + "&wait=1"]) {
    const result = await call(path, undefined, alice.token);
    assert.equal(result.data.stopQuerying, true);
    assert.match(result.data.sessionNotice, /session has ended.*stop querying/i);
    assert.equal((await call(path.split("?")[0])).data.stopQuerying, undefined);
  }
  const url = app.url + "/r/" + c.readKey(member);
  for (const suffix of ["", "", "/help", "/help/tasks"]) {
    const result = await (await fetch(url + suffix)).text();
    assert.match(result, /stop querying/i);
    assert.doesNotMatch(result, /To post or act|More unread/);
  }
  await call("/periods/continue", { stoppedPeriodId: periodId, requestId: "resume", seatIds: [alice.self.seatId], reconnectSeatIds: [alice.self.seatId] });
  const next = (await call("", undefined, alice.token)).data;
  assert.equal(next.stopQuerying, undefined);
  await call("/periods/reconnect", { ...next.self.reconnect, actualCwd: root, nativeSessionId: "Alice" }, alice.token);
  // A Stop dialog left open in another tab must not report success after Continue.
  for (const path of ["/periods/stop", "/periods/stop-now"]) {
    assert.equal((await call(path, { periodId })).status, 409);
  }
  await assert.rejects(check(grant), /no longer authorized/);
  assert.equal((await check(c.periods.grant(id, alice.self.id))).active, true);
});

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
  assert.equal(
    (
      await call(
        "/tasks/" + task.id,
        { action: "complete", version: task.version + 1, evidence: "checked", delivery: "committed", ...grant },
        alice.token,
      )
    ).status,
    200,
  );
  const note = { ...grant, submissionId: "saved", finished: "Finished tests", nextStep: "Review" };
  assert.equal((await call("/periods/wrap-up", note, alice.token)).status, 200);
  assert.equal((await call("/periods/stop-now", { periodId })).status, 200);
  assert.ok(c.channel(id).stoppedAt);
  assert.equal((await call("/join", { invite: c.channel(id).invite, engine: "codex" })).status, 409);
  const preview = (await call("/periods/return")).data;
  assert.ok(preview.gaps.some((gap) => gap.seatId === bob.self.seatId));
  const intent = { stoppedPeriodId: periodId, seatIds: [alice.self.seatId], reconnectSeatIds: [alice.self.seatId], focus: "Review" };
  const results = await Promise.all(
    ["one", "two"].map((requestId) => call("/periods/continue", { requestId, ...intent })),
  );
  assert.deepEqual(
    results.map((r) => r.status),
    [200, 200],
  );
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

test("an invited session without a selected folder establishes its directory on the first return", async (t) => {
  const { call, c, id, root, alice, periodId } = await fixture(t, {}, false);
  const seatId = alice.self.seatId;
  async function nextAttempt(id) {
    await call("/periods/stop", { periodId: id });
    await call("/periods/stop-now", { periodId: id });
    const continued = await call("/periods/continue", { stoppedPeriodId: id, seatIds: [seatId], reconnectSeatIds: [seatId], requestId: id });
    assert.equal(continued.status, 200);
    return (await call("", undefined, alice.token)).data.self.reconnect;
  }
  const first = await nextAttempt(periodId);
  assert.equal(first.expectedCwd, "");
  const connect = (attempt, actualCwd, nativeSessionId = "Alice") =>
    call("/periods/reconnect", { ...attempt, actualCwd, nativeSessionId }, alice.token);
  assert.equal((await connect(first, root, "another session")).status, 409);
  assert.equal((await connect(first, join(root, "absent"))).status, 409);
  assert.equal((await connect(first, root)).status, 200);
  const second = await nextAttempt(first.periodId);
  assert.equal(second.expectedCwd, root);
  assert.equal((await connect(second, tmpdir())).status, 409);
  assert.equal((await connect(second, root)).status, 200);
  const observed = c.periods.folderObservation(c.seats.get(id, seatId));
  const clear = {seatId, runId:observed.runId};
  assert.equal((await call("/periods/clear-folder", clear, alice.token)).status,403);
  assert.equal((await call("/periods/clear-folder", {...clear,runId:"old"})).status,409);
  assert.equal((await call("/periods/clear-folder", clear)).status,200);
  assert.equal(c.periods.folderObservation(c.seats.get(id, seatId)),null);
  assert.equal(c.get("SELECT actualCwd FROM channel_seat_runs WHERE id=?",clear.runId).actualCwd,root);
  const third = await nextAttempt(second.periodId);
  assert.equal(third.expectedCwd,"");
  assert.equal((await connect(third,tmpdir(),"wrong")).status,409);
  assert.equal((await connect(third,tmpdir())).status,200);
  assert.equal(c.periods.folderObservation(c.seats.get(id,seatId)).cwd,tmpdir());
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
  await call("/periods/continue", {
    stoppedPeriodId: periodId,
    requestId: "continue",
    seatIds: [alice.self.seatId], reconnectSeatIds: [alice.self.seatId],
  });
  const first = c.periods.ownAttempt(id, alice.self.id);
  now += 600001;
  const evidence = { actualCwd: root, nativeSessionId: "Alice" };
  assert.equal((await call("/periods/reconnect", { ...first, ...evidence }, alice.token)).status, 409);
  const retry = await call("/periods/retry-seat", {
    periodId: first.periodId,
    seatId: first.seatId,
    priorAttemptId: first.attemptId,
    requestId: "retry",
    reconnect: true,
  });
  assert.equal(retry.status, 200);
  const fresh = c.periods.ownAttempt(id, alice.self.id);
  assert.notEqual(fresh.attemptId, first.attemptId);
  saveSettings(root, { projectGuidance: "Keep existing patterns" });
  const connected = (await call("/periods/reconnect", { ...fresh, ...evidence }, alice.token)).data;
  assert.equal(connected.catchUp.projectGuidance, "Keep existing patterns");
  assert.equal(connected.catchUp.brief, "Second visit");
  assert.ok(!connected.catchUp.history.events.some((e) => e.id === privateEvent.id));
});

test("after the session-access await an in-flight request must still hold its original grant", async (t) => {
  const { c, call, alice, id, periodId, root } = await fixture(t);
  let release, arrived;
  const entered = new Promise((r) => {
    arrived = r;
  });
  const gate = new Promise((r) => {
    release = r;
  });
  const original = c.access.remember.bind(c.access);
  c.access.remember = async (...args) => {
    arrived();
    await gate;
    return original(...args);
  };
  const queued = call("/messages", { text: "obsolete", ...alice.self.grant }, alice.token);
  await entered;
  c.periods.stop(id, { periodId });
  c.periods.closeStop(id, { periodId });
  c.periods.continue(id, { stoppedPeriodId: periodId, requestId: "next", seatIds: [alice.self.seatId], reconnectSeatIds: [alice.self.seatId] });
  c.periods.reconnect(id, alice.self, {
    ...c.periods.ownAttempt(id, alice.self.id),
    actualCwd: root,
    nativeSessionId: "Alice",
  });
  release();
  assert.equal((await queued).data.code, "grant_stale");
  assert.ok(!c.history(id, null).events.some((e) => e.payload.text === "obsolete"));
});

test("in an invite-only channel managed replies cannot cross Stop and Continue checks the parked process", async (t) => {
  let starts = 0,
    release,
    began;
  const busy = new Promise((r) => {
    began = r;
  });
  const pending = new Promise((r) => {
    release = r;
  });
  const f = await fixture(t, {
    catalog: {
      resolve: async () => ({ engine: { label: "Fixture", executable: {} }, model: { id: "model", efforts: [] } }),
    },
    sessionFactory: ({ workspace }) => ({
      start: async () => {
        starts++;
      },
      stop: async () => {},
      turn: async (raw) => {
        const input = JSON.parse(raw);
        if (input.control === "reconnect") return JSON.stringify({ ...input.reconnect, actualCwd: workspace });
        if (input.control === "wrap-up") return JSON.stringify({ finished: "Managed notes" });
        if (!release) return "[quiet]";
        began();
        return pending;
      },
    }),
  }, true, false);
  const { app, c, id, periodId, call } = f;
  const first = await app.channelSessions.launch(id, { engine: "codex", model: "model" });
  await busy;
  await call("/periods/stop", { periodId });
  await call("/periods/stop-now", { periodId });
  release("Obsolete managed reply");
  release = null;
  await new Promise((r) => setImmediate(r));
  assert.ok(!c.history(id, null).events.some((e) => e.payload.text === "Obsolete managed reply"));
  const seatId = c.seats.seatId(first.id);
  await call("/periods/continue", { stoppedPeriodId: periodId, requestId: "open", seatIds: [seatId] });
  for (let i = 0; i < 60 && !c.periods.grant(id, first.id); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(c.periods.grant(id, first.id));
  assert.equal(starts, 1);
  assert.equal(c.channel(id).orchestratorId, first.id);
});

test("immediate stop on an invitation channel waits for the selected lead to exit before Continue", async (t) => {
  let stops = 0, wrapUps = 0;
  const { promise: exiting, resolve: finishExit } = Promise.withResolvers();
  const { app, c, id, call, periodId } = await fixture(t, {
    catalog: { resolve: async () => ({ engine: { label: "Fixture", executable: {} }, model: { id: "model", efforts: [] } }) },
    sessionFactory: ({ workspace }) => ({
      start: async () => {},
      stop: async () => { stops++; await exiting; },
      turn: async raw => {
        const input = JSON.parse(raw);
        if (input.control === "wrap-up") wrapUps++;
        if (input.control === "reconnect") return JSON.stringify({ attemptId: input.reconnect.attemptId, actualCwd: workspace });
        return "[quiet]";
      },
    }),
  }, true, false);
  const first = await app.channelSessions.launch(id, { engine: "codex", model: "model" });
  const intent = { stoppedPeriodId: periodId, requestId: "resume", seatIds: [c.seats.seatId(first.id)] };
  try {
    await call("/periods/stop-now", { periodId });
    assert.equal(wrapUps, 0);
    assert.equal(stops, 1);
    const early = await call("/periods/continue", intent);
    assert.equal(early.status, 409);
    assert.match(early.data.error, /still closing/);
    assert.equal(c.periods.currentId(id), null);
  } finally {
    finishExit();
  }
  await app.channelSessions.stop(first.id);
  assert.equal(c.periods.operation(id).seats.find(s => s.agentId === first.id).quietState, "closed");
  assert.equal((await call("/periods/continue", intent)).status, 200);
  assert.equal(c.periods.operation(id).seats[0].outcome, "confirmed");
  assert.ok(c.channel(id).orchestratorId);
  assert.notEqual(c.channel(id).orchestratorId, first.id);
});

test("Stop now closes an assembled team's managed coordinator and Continue starts it once without predecessor DMs", async (t) => {
  let starts = 0, stops = 0;
  const f = await fixture(t, {
    catalog: {
      resolve: async () => ({ engine: { label: "Fixture", executable: {} }, model: { id: "model", efforts: [] } }),
    },
    sessionFactory: ({ workspace }) => ({
      start: async () => {
        starts++;
      },
      stop: async () => { stops++; },
      turn: async (raw) => {
        const input = JSON.parse(raw);
        if (input.control === "reconnect")
          return JSON.stringify({ attemptId: input.reconnect.attemptId, actualCwd: workspace });
        return "[quiet]";
      },
    }),
  });
  const { app, c, id, call, periodId } = f;
  const first = await app.channelSessions.launch(id, { engine: "codex", model: "model" });
  const seatId = c.seats.seatId(first.id);
  const dm = c.message(id, null, { text: "Private to original member", to: first.id });
  await call("/periods/stop", { periodId });
  assert.equal(stops, 0);
  await call("/periods/stop-now", { periodId });
  assert.equal(stops, 1);
  assert.equal(c.periods.operation(id).seats.find((s) => s.seatId === seatId).quietState, "closed");
  const intent = { requestId: "fresh", stoppedPeriodId: periodId, seatIds: [seatId] };
  await Promise.all([call("/periods/continue", intent), call("/periods/continue", intent)]);
  let row;
  for (let i = 0; i < 100; i++) {
    row = c.periods.operation(id).seats[0];
    if (row.outcome === "confirmed") break;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(row.outcome, "confirmed", row.reason);
  assert.equal(row.confirmedMode, "fresh_context");
  assert.equal(starts, 2);
  const next = c.agent(id, c.channel(id).orchestratorId);
  assert.notEqual(next.id, first.id);
  assert.equal(next.sessionNumber, first.sessionNumber + 1);
  assert.equal(c.seats.seatId(next.id), seatId);
  assert.ok(!c.history(id, next).events.some((e) => e.id === dm.id));
});

test("a parked listener receives the final stop notice and only its own reconnect check", async (t) => {
  const { c, call, id, periodId, alice, bob } = await fixture(t);
  const agent = c.agent(id, alice.self.id);
  const { connectionId } = c.notifications.register(agent, {
    engine: "codex",
    sessionId: "Alice",
    after: c.history(id, null).cursor,
  });
  const read = () => c.notifications.read(c.agent(id, agent.id), connectionId, "http://localhost");
  const delivered = (page) =>
    c.notifications.report(agent, { connectionId, cursor: page.cursor, state: "ready", delivered: true });
  await call("/periods/stop", { periodId });
  const stopping = read();
  assert.equal(stopping.alerts.at(-1).type, "period.stopping");
  delivered(stopping);
  await call("/periods/stop-now", { periodId });
  const stopped = read();
  assert.equal(stopped.alerts.at(-1).type, "period.stopped");
  assert.ok(stopped.notice.includes(`"Return" (#${stopped.alerts.at(-1).id})`));
  assert.doesNotMatch(stopped.notice, /curl/);
  assert.match(stopped.notice, /stop querying/i);
  delivered(stopped);
  c.recordRead(id, agent.id, c.history(id, agent));
  await call("/messages", { text: "While stopped" });
  assert.deepEqual(read().alerts, []);
  await call("/periods/continue", {
    stoppedPeriodId: periodId,
    requestId: "only-bob",
    seatIds: [bob.self.seatId], reconnectSeatIds: [bob.self.seatId],
  });
  assert.deepEqual(read().alerts, []);
});

test("archive and unarchive preserve a stopped project; Finish permanently invalidates attempts", async (t) => {
  const { c, id, periodId, alice, call, root } = await fixture(t);
  await call("/pause", { paused: true });
  await call("/periods/stop", { periodId });
  await call("/periods/stop-now", { periodId });
  assert.equal(c.channel(id).pausedAt, null);
  assert.equal((await call("/pause", { paused: true })).status, 409);
  assert.equal((await call("/archive", { archived: true })).status, 200);
  assert.equal((await call("/archive", { archived: false })).status, 200);
  assert.equal(c.periods.currentId(id), null);
  await call("/periods/continue", {
    stoppedPeriodId: periodId,
    seatIds: [alice.self.seatId], reconnectSeatIds: [alice.self.seatId],
    requestId: "after-archive",
  });
  const attempt = c.periods.ownAttempt(id, alice.self.id);
  await call("/end", {});
  assert.equal(c.periods.currentId(id), null);
  assert.notEqual(
    (await call("/periods/reconnect", { ...attempt, actualCwd: root, nativeSessionId: "Alice" }, alice.token))
      .status,
    200,
  );
});

test("restart safely finishes an overdue cutoff without reopening the old period", async (t) => {
  const { Channels } = await import("../src/channels.js");
  const root = mkdtempSync(join(tmpdir(), "council-cutoff-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let now = 1000;
  let c = new Channels(root, { now: () => now });
  const ch = c.create({ title: "Crash recovery" }).channel;
  const member = c.join(ch.id, { invite: c.channel(ch.id).invite, engine: "codex" });
  c.periods.stop(ch.id, { periodId: ch.currentPeriodId });
  c.close();
  now += 200000;
  c = new Channels(root, { now: () => now });
  try {
    assert.equal(c.channel(ch.id).stoppedAt, now);
    assert.equal(c.periods.grant(ch.id, member.self.id), null);
    assert.equal(c.periods.list(ch.id).length, 1);
    assert.equal(c.periods.operation(ch.id).seats[0].noteStatus, "missing");
    c.periods.tick();
    assert.equal(c.all("SELECT id FROM channel_events WHERE type='period.stopped'").length, 1);
  } finally {
    c.close();
  }
});

test("a first return visit includes the last work period; a saved visit cursor shows only subsequent changes", async (t) => {
  const { c, id, periodId, call } = await fixture(t);
  const decision = c.decisions.create(id, null, {
    kind: "decree", title: "Build the prototype", text: "Prototype before rollout", reason: "Validate with the team",
  });
  const task = c.tasks.create(id, null, { title: "Review the prototype", assigneeId: "human" });
  c.tasks.update(id, task.id, null, { version: 1, action: "accept" });
  c.tasks.update(id, task.id, null, { version: 2, action: "complete", evidence: "Reviewed", delivery: "not_applicable" });
  await call("/periods/stop", { periodId });
  await call("/periods/stop-now", { periodId });
  const previousVisit = (await call("/periods/return")).data.throughEventId;
  await call("/brief", { purpose: "Follow up on the review" });
  const firstVisit = (await call("/periods/return")).data;
  assert.ok(firstVisit.changes.some((change) => change.kind === "decision" && change.id === decision.id));
  assert.ok(firstVisit.changes.some((change) => change.kind === "brief"));
  assert.ok(firstVisit.changes.some((change) => change.id === task.id && change.action === "complete"));
  const nextVisit = (await call("/periods/return?afterEventId=" + previousVisit)).data;
  assert.deepEqual(nextVisit.changes.map((change) => change.kind), ["brief"]);
});

test("human gates block actual HTTP actions, including after a negative reply, without freezing other tasks", async (t) => {
  const { c, call, id, alice, bob } = await fixture(t);
  c.orchestrator(id, alice.self.id);
  const create = (key) => c.tasks.create(id, null, { id: key, title: "Publish", assigneeId: bob.self.id });
  create("SEND"); create("FREE");
  const ask = () => c.questions.create(id, null, { title: "Release?", prompt: "Ready?", requiresHuman: true, blocksTaskIds: ["SEND"] });
  const question = ask();
  const update = (action, key = "SEND") => call("/tasks/" + key, { action, version: c.tasks.get(id, key).version,
    delivery: "implemented", evidence: "Done", ...bob.self.grant }, bob.token);
  const answer = (q, allowWork) => call("/questions/" + q.id, { version: c.questions.get(id, q.id).version, action: "answer", text: "Decision", allowWork });
  for (const action of ["edit", "withdraw"]) {
    assert.equal((await call("/questions/" + question.id, { action, requiresHuman: false, version: question.version, ...alice.self.grant }, alice.token)).status, 403);
  }
  assert.equal((await update("accept")).status, 409);
  assert.equal((await update("accept", "FREE")).status, 200);
  assert.equal((await answer(question, false)).status, 200);
  assert.deepEqual(c.tasks.get(id, "SEND").readiness.approvals, [question.id]);
  assert.equal((await update("accept")).status, 409);
  await answer(question, true);
  assert.equal((await update("accept")).status, 200);
  const late = ask();
  await answer(late);
  assert.equal((await update("complete")).status, 409);
  await answer(late, true);
  assert.equal((await update("complete")).status, 200);
});
