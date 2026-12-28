import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Channels } from "../src/channels.js";
import { ChannelTerminalHost } from "../src/channel-terminal-host.js";
import { initialContext } from "../src/channel-access.js";
import { workBrief } from "../src/work-brief.js";
import { recordCheck } from "../src/work-control.js";
import { readUnread } from "../src/channel-read-link.js";
import { mentionsName } from "../src/channel-notifications.js";
import { recipientOptions, recipientSelection, rosterAgents } from "../web/channels.js";
import { saveSettings, DEFAULT_MIN_STINT_MINUTES } from "../src/settings.js";

// Sessions this old may rotate on a schedule. Most tests start with them aged.
const settle = (c) => c.run("UPDATE agents SET joinedAt=joinedAt-?", DEFAULT_MIN_STINT_MINUTES * 60000);

async function fixture(t, count = 3, { aged = true } = {}) {
  let now = Date.now();
  const root = mkdtempSync(join(tmpdir(), "council-rotate-"));
  const c = new Channels(root, { now: () => now, identityResolver: { resolve: () => ({}) } });
  const host = c.terminalHost = new ChannelTerminalHost(c);
  const claims = new Map(), starts = [], closes = [];
  c.launch.tools = async () => ({ executable: { command: "/fake/codex", args: [] },
    version: "fixture", help: async () => "--dangerously-bypass-approvals-and-sandbox -C -m -c",
    models: [{ id: "test", efforts: ["high"] }] });
  c.launch.writeJoinFile = async (_, run, claim) => { claims.set(run.id, claim); };
  host.available = () => ({ available: true });
  host.start = ({ launchId }) => {
    starts.push(launchId);
    c.run("UPDATE channel_seat_runs SET processStatus='running' WHERE id=?", launchId);
  };
  host.close = async (channelId, seatId, launchId) => {
    if (host.get(channelId, seatId)?.status === "exited") return host.get(channelId, seatId);
    closes.push(launchId);
    c.run("UPDATE channel_seat_runs SET processStatus='exited' WHERE id=?", launchId);
    c.launch.exited({ channelId, seatId, launchId, status: "exited" });
    return { launchId, status: "exited" };
  };
  c.rotation.counter = { sample: async () => null };
  t.after(async () => {
    await c.rotation.close();
    await host.shutdown();
    c.close();
    rmSync(root, { recursive: true, force: true });
  });
  const id = c.create({ title: "Rolling shift" }).channel.id;
  const periodId = c.periods.currentId(id), members = [], seats = [];
  const claim = (seat, sessionName = randomUUID()) => {
    const startId = c.launch.runView(seat.id).startId;
    const join = c.launch.claim(id, seat.id, { startId, claim: claims.get(startId), engine: seat.engine, sessionName, actualCwd: seat.cwd });
    c.launch.delivered(startId);
    return join.self;
  };
  for (let i = 0; i < count; i++) {
    const seat = c.seats.create(id, { name: ["Orchestrator", "Ben", "Zoe", "Marie", "Philip"][i], engine: "codex", model: "test", effort: "high",
      roles: i ? ["Builder"] : [], orchestratorLead: !i });
    if (!i) c.lead.set(id, seat.id, { leadKind: "orchestrator", version: seat.version });
    await c.launch.startSeat(id, seat.id, randomUUID());
    seats.push(seat);
    members.push(claim(seat));
  }
  // Aged sessions are past the minimum stint and, unless a test sets it, far from the maximum.
  if (aged) { settle(c); saveSettings(root, { maxStintMinutes: 1440 }); }
  const current = () => c.rotation.current(id);
  const view = () => c.rotation.view(id);
  const self = (agent) => workBrief(c, id, agent).self.rotation;
  const human = (action, extra = {}) => c.rotation.command(id, null, { periodId, rotationId: current()?.id, action, ...extra });
  const post = (agent, action, extra = {}) => c.rotation.command(id, agent, { ...agent.grant, action, rotationId: current()?.id, ...extra });
  const report = (agent, compactions) => post(agent, "report", { compactions });
  const park = (agent) => post(agent, "handoff", { safe: true, summary: "private rotation note", next: "Inspect the import", evidence: "unit tests passed", risks: "Empty file" });
  const accept = (agent) => post(agent, "accept", { ready: true, assignmentKey: self(agent).assignmentKey });
  const advance = async (ms = 2000, present = []) => {
    now += ms;
    for (const m of present) c.status(id, m.id, { phase: "idle", work: "Standing by" });
    await c.rotation.tick();
  };
  return { c, id, host, periodId, members, seats, starts, closes, claim, current, view, self, human, post, report, park, accept, advance };
}

test("a mixed team needs a recent invited peer before rotating its hosted lead", async (t) => {
  const { c, id, members: [lead], report, advance, current, park, starts, closes, human } = await fixture(t, 1);
  const invited = c.join(id, { name: "Plato", engine: "claude", invite: c.channel(id).invite, sessionName: randomUUID() }).self;
  c.run("UPDATE channel_seat_runs SET nativeSessionId=? WHERE agentId=?", invited.sessionName, invited.id);
  c.rotation.counter = { sample: async ({ sessionName }) => {
    assert.notEqual(sessionName, invited.sessionName);
    return null;
  } };
  report(invited, 6);
  await advance();
  assert.equal(current(), undefined);
  await advance(301000);
  report(lead, 2);
  assert.equal(current(), undefined);
  assert.throws(() => human("request", { agentId: lead.id }), /continuity/);
  c.run("UPDATE agents SET lastSeen=? WHERE id=?", c.now(), invited.id);
  await advance();
  assert.equal(current().fromAgentId, lead.id);
  park(lead);
  await advance(301000);
  assert.equal(current().state, "failed");
  assert.deepEqual(closes, []);
  assert.equal(starts.length, 1);
});

test("a quintet at the threshold stays staggered for several passes, including the lead", async (t) => {
  const { c, id, members, seats, starts, current, view, human, report, park, claim, accept, advance } = await fixture(t, 5);
  human("configure", { mode: "manual" });
  for (const member of members) report(member, 3);
  human("configure", { mode: "balanced" });
  await advance();
  for (let i = 0; i < 10; i++) {
    const index = (i + 1) % 5;
    assert.equal(current().fromAgentId, members[index].id);
    const active = members[index], seat = seats[index];
    assert.throws(() => c.rename(id, active.id, "Zelda"), /rotation/);
    assert.throws(() => c.orchestrator(id, index ? active.id : members[1].id), /rotation/);
    park(active);
    await advance();
    assert.equal(view().members.length, 4);
    const successor = claim(seat);
    assert.equal(successor.name, seat.name + "-" + (2 + Math.floor(i / 5)));
    assert.equal(successor.rotation.compactions, 0);
    accept(successor);
    settle(c);
    members[index] = successor;
    assert.equal(c.teamLeadId(id), members[0].id);
    assert.equal(starts.length, 6 + i);
    assert.equal(view().members.length, 5);
    if (i === 4) for (const member of members) report(member, 3);
    await advance(15 * 60000 - 1, members);
    assert.equal(current(), undefined);
    await advance(1);
  }
  assert.equal(current(), undefined);
  assert.equal(view().completed, 10);
});

test("a rotation never overlaps another, preserves the lead and waits for explicit takeover before spacing the next", async (t) => {
  const { c, id, members: [lead, builder, other], seats, starts, closes, claim, current, view, self, post, report, park, accept, advance } = await fixture(t);
  assert.equal(view().mode, "balanced");
  report(builder, 1);
  assert.equal(current(), undefined);
  report(builder, 2);
  report(lead, 3);
  report(other, 2);
  assert.equal(current().fromAgentId, builder.id);
  assert.equal(self(builder).action, "handoff");
  assert.equal(self(other).action, null);
  assert.throws(() => park(other), { status: 409 });
  assert.throws(() => post(builder, "handoff", { safe: false }), { status: 409 });
  assert.throws(() => post(builder, "handoff", { grantVersion: 1000 }), { status: 409 });
  const task = c.tasks.create(id, null, { title: "Fix import", assigneeId: builder.id, writeScopes: ["src/import.js"] });
  c.tasks.update(id, task.id, builder, { action: "accept", version: task.version });
  park(builder);
  assert.throws(() => c.periods.requireGrant(id, builder.id, builder.grant, "tasks"), { status: 409 });
  await advance(100);
  assert.deepEqual(closes, []);
  await Promise.all([advance(), advance()]);
  assert.equal(current().state, "joining", current().error);
  assert.deepEqual(closes, [starts[1]]);
  assert.equal(starts.length, 4);
  assert.equal(c.launch.runView(seats[1].id).launchMode, "fresh");
  assert.equal(c.periods.grant(id, builder.id), null);
  assert.equal(c.teamLeadId(id), lead.id);
  assert.equal(c.tasks.get(id, task.id).assigneeId, builder.id);
  assert.match(workBrief(c, id, lead).next, /reserved/);
  const invite = c.channel(id).invite;
  assert.throws(() => c.join(id, { invite, engine: "claude", name: builder.name }), /reserved/);
  assert.equal(c.availableSlot(id, "claude").slot, 2, "the pending replacement keeps slot A");
  assert.throws(() => claim(seats[1], builder.sessionName), { status: 409 });
  const fresh = claim(seats[1]);
  assert.equal(fresh.slotLetter, builder.slotLetter);
  assert.equal(fresh.name, builder.name + "-2");
  assert.equal(fresh.baseName, builder.name);
  assert.match(fresh.instructions, /^You are Ben-2,/);
  assert.deepEqual(fresh.roles, builder.roles);
  assert.equal(fresh.grant.grantVersion, builder.grant.grantVersion + 1);
  assert.equal(fresh.rotation.handoff.summary, "private rotation note");
  assert.throws(() => c.tasks.create(id, null, { title: "Too soon", assigneeId: fresh.id }), /rotation/);
  const snapshot = c.snapshot(id, fresh);
  assert.equal(initialContext({ ...snapshot, pad: " ".repeat(26000) }).self.rotation.action, "accept");
  assert.equal(JSON.stringify(c.snapshot(id, other)).includes("private rotation note"), false);
  assert.equal(JSON.stringify(c.history(id, other)).includes("private rotation note"), false);
  assert.equal(workBrief(c, id, fresh).text.includes("private rotation note"), false);
  assert.throws(() => post(fresh, "accept", { assignmentKey: "stale", ready: true }), { status: 409 });
  c.launch.ready(fresh.id);
  await advance(3600000);
  assert.equal(current().state, "accepting");
  assert.equal(starts.length, 4);
  assert.deepEqual(accept(fresh).transferred, [task.id]);
  assert.equal(c.tasks.get(id, task.id).assigneeId, fresh.id);
  assert.equal(c.tasks.get(id, task.id).readiness.holdsScopes, true);
  assert.equal(view().completed, 1);
  await advance(14 * 60000, [fresh]);
  assert.equal(current(), undefined);
  await advance(60000);
  assert.equal(current().fromAgentId, lead.id);
  park(lead);
  await advance();
  assert.equal(c.teamLeadId(id), null);
  const successor = claim(seats[0]);
  assert.equal(successor.name, "Orchestrator-2");
  assert.equal(c.channel(id).orchestratorId, successor.id);
  accept(successor);
  assert.equal(c.teamLeadId(id), successor.id);
  assert.deepEqual(c.periods.grant(id, other.id), other.grant);
  assert.equal(view().completed, 2);
  const history = workBrief(c, id).insights.rotations;
  assert.deepEqual(workBrief(c, id).insights.members.filter((m) => m.name.startsWith(builder.name)).map((m) => m.name), ["Ben", "Ben-2"]);
  assert.deepEqual(history.map((r) => [r.name, r.state, r.transferred]), [[lead.name, "accepted", 0], [builder.name, "accepted", 1]]);
  assert.ok(!JSON.stringify(history).includes("private rotation note"));
});

test("numbered worker and orchestrator sessions keep their own history, exact DMs and stable seat names", async (t) => {
  const { c, id, members, seats, human, view, park, claim, advance, accept } = await fixture(t, 2);
  c.rename(id, members[1].id, "Plato");
  const rotate = async (outgoing, seat, oldName, nextName) => {
    human("request", { agentId: outgoing.id });
    assert.equal(view().current.name, oldName);
    assert.equal(view().current.nextName, nextName);
    park(outgoing);
    await advance();
    const successor = claim(seat);
    assert.equal(successor.name, nextName);
    assert.equal(c.resolveRecipient(id, nextName), successor.id);
    assert.equal(c.resolveRecipient(id, successor.baseName), successor.id);
    assert.equal(c.seats.get(id, seat.id).name, successor.baseName);
    assert.equal(c.snapshot(id, successor).self.name, nextName);
    assert.ok(workBrief(c, id, successor).text.includes(nextName));
    assert.throws(() => c.resolveRecipient(id, outgoing.id), { status: 400 });
    accept(successor);
    return successor;
  };
  for (const [i, name] of [[1, "Plato"], [0, "Orchestrator"]]) {
    const original = members[i], seat = seats[i];
    const firstMessage = c.message(id, original, { text: "Original work" });
    const second = await rotate(original, seat, name, name + "-2");
    const reply = c.message(id, second, { text: "Continued" });
    const third = await rotate(second, seat, name + "-2", name + "-3");
    assert.equal(firstMessage.payload.author, name);
    assert.equal(reply.payload.author, name + "-2");
    assert.throws(() => c.resolveRecipient(id, name + "-2"), { status: 400 });
    const dm = c.message(id, null, { to: name + "-3", text: "Next step" });
    assert.equal(dm.recipientId, third.id);
    assert.equal(dm.payload.recipient, name + "-3");
    if (i === 0) {
      assert.equal(c.resolveRecipient(id, "orchestrator"), third.id);
      assert.equal(c.teamLeadId(id), third.id);
    }
    const history = c.rotation.history(id, seat.id);
    assert.deepEqual(history.handoffs.map((r) => [r.name, r.nextName]),
      [[name + "-2", name + "-3"], [name, name + "-2"]]);
    assert.deepEqual(c.rotation.history(id, seat.id, null, history.handoffs[1].id).handoffs, [history.handoffs[1]]);
    assert.throws(() => c.rotation.history(id, seats[1 - i].id, null, history.handoffs[0].id), { status: 404 });
    assert.throws(() => c.rotation.history(id, seat.id, "-1"), { status: 400 });
    assert.equal(history.before, null);
    const { agents, channel } = c.snapshot(id);
    assert.deepEqual(agents.filter((a) => a.seatId === seat.id).map((a) => a.name).sort(),
      [name, name + "-2", name + "-3"]);
    assert.deepEqual(rosterAgents(agents).filter((a) => a.seatId === seat.id).map((a) => a.name), [name + "-3"]);
    const options = recipientOptions(agents, channel.orchestratorId);
    assert.equal(recipientSelection(options, channel, null, () => null, second.id).value, "");
    assert.equal(mentionsName("@" + name + "-2", name), false);
    assert.equal(mentionsName("@" + name + "-3", third.name), true);
    assert.match(readUnread(c, c.agent(id, third.id), "http://127.0.0.1"), new RegExp(name + "-3"));
  }
});

test("a replacement lost before acceptance cannot be mistaken for the next retry", async (t) => {
  const { c, id, host, members: [, worker], seats, starts, claim, current, human, report, park, advance, accept } = await fixture(t, 2);
  report(worker, 2);
  park(worker);
  await advance();
  const lost = claim(seats[1]);
  assert.equal(lost.name, "Ben-2");
  await host.close(id, seats[1].id, starts.at(-1));
  await advance();
  assert.equal(current().state, "failed");
  human("retry");
  assert.equal(current().nextName, "Ben-3");
  await advance();
  assert.throws(() => claim(seats[1], lost.sessionName), { status: 409 });
  const third = claim(seats[1]);
  assert.equal(third.name, "Ben-3");
  assert.equal(third.rotation.handoff.summary, "private rotation note");
  assert.throws(() => accept(lost));
  accept(third);
  assert.equal(c.rotation.latest(id).nextName, "Ben-3");
});

test("a long project keeps active members in Insights and pages older notes without repeating or skipping one", async (t) => {
  const { c, id, members, seats, claim, current, human, park, advance, accept } = await fixture(t, 2);
  const seat = seats[1], requested = [];
  let worker = members[1];
  human("configure", { mode: "manual" });
  for (let i = 0; i < 51; i++) {
    human("request", { agentId: worker.id });
    requested.unshift(current().id);
    park(worker);
    await advance();
    worker = claim(seat);
    accept(worker);
  }
  assert.equal(worker.name, "Ben-52");
  const { insights } = workBrief(c, id);
  assert.equal(insights.members.length, 50);
  assert.ok(insights.members.some((m) => m.name === "Orchestrator"));
  assert.ok(insights.members.some((m) => m.name === "Ben-52"));
  assert.equal(insights.rotations[0].completed, 51);
  assert.equal(insights.rotations[0].total, 51);
  assert.deepEqual(insights.rotations.map((r) => r.id), requested.slice(0, 12));
  assert.ok(!JSON.stringify(insights).includes("private rotation note"));
  const received = [];
  let before;
  do {
    const page = c.rotation.history(id, seat.id, before);
    assert.ok(page.handoffs.length <= 12 && page.handoffs.length > 0);
    received.push(...page.handoffs.map((r) => r.id));
    assert.ok(received.length <= requested.length);
    before = page.before;
  } while (before);
  assert.deepEqual(received, requested);
});

test("manual, light and frequent policies, stale requests, an unavailable engine and recovery", async (t) => {
  const { c, id, members: [lead, worker], seats, closes, claim, current, view, human, post, report, park, accept, advance } = await fixture(t, 2);
  assert.throws(() => human("configure", { mode: "nope" }), { status: 400 });
  assert.throws(() => post(worker, "configure", { mode: "frequent" }), { status: 403 });
  human("configure", { mode: "light" });
  report(worker, 3);
  report(worker, 1);
  await advance();
  assert.equal(current(), undefined);
  assert.equal(view().members[1].compactions, 3);
  human("configure", { mode: "frequent" });
  await advance();
  const old = current().id;
  human("configure", { mode: "manual" });
  report(worker, 6);
  await advance(3600000, [lead]);
  assert.equal(current(), undefined);
  human("request", { agentId: worker.id });
  assert.throws(() => human("cancel", { rotationId: old }), { status: 409 });
  assert.throws(() => human("request", { agentId: worker.id }), { status: 409 });
  const check = recordCheck(c, id, worker, { action: "start", resource: "sim", revision: "abc", name: "Cold start" });
  assert.throws(() => park(worker), /check/i);
  recordCheck(c, id, worker, { action: "finish", runId: check.runId, outcome: "pass", evidence: "Passed" });
  park(worker);
  const tools = c.launch.tools;
  c.launch.tools = async () => ({ executable: null });
  await advance();
  assert.equal(current().state, "failed");
  assert.deepEqual(closes, []);
  c.launch.tools = tools;
  human("retry");
  await advance();
  assert.equal(current().state, "joining", current().error);
  accept(claim(seats[1]));
  assert.equal(view().mode, "manual");
});

test("work actions never rotate anyone, and a solo agent never rotates", async (t) => {
  const solo = await fixture(t, 1);
  solo.report(solo.members[0], 10);
  await solo.advance(86400000);
  assert.equal(solo.current(), undefined);
  const { c, id, members: [lead, worker], view, current, advance, human } = await fixture(t, 2);
  human("configure", { mode: "frequent" });
  for (let i = 0; i < 200; i++) c.message(id, worker, { text: "Progress " + i });
  await advance(60 * 60000, [lead, worker]);
  assert.equal(current(), undefined);
  assert.equal(view().members[1].reason, null);
});

test("a session up the maximum stint finishes its current task, then hands off, and is never dropped for taking time", async (t) => {
  const { c, id, members, current, view, self, human, advance, park } = await fixture(t, 3, { aged: false });
  const [, worker] = members;
  saveSettings(c.root, { minStintMinutes: 10, maxStintMinutes: 60 });
  human("configure", { mode: "light" });
  await advance(60 * 60000 - 1, members);
  assert.equal(current(), undefined);
  await advance(1, members);
  assert.equal(current().fromAgentId, worker.id, "all joined together, so the lead waits for a later turn");
  assert.equal(current().reason, "Up 1 h · maximum stint");
  const instruction = self(worker).instruction;
  assert.match(instruction, /Finish the task you're working on/);
  assert.match(instruction, /Don't start another/);
  await advance(45 * 60000, members);
  assert.equal(current().state, "requested", "taking time to finish a task doesn't cancel the swap");
  assert.equal(current().error, null);
  park(worker);
  assert.equal(current().state, "parked");
  assert.equal(view().members.find((m) => m.agentId === members[0].id).reason, "Up 1 h 45 min · maximum stint", "the lead is due too and waits its turn");
});

test("no session rotates on a schedule before the minimum stint, 3 hours unless set", async (t) => {
  const due = async (minutes, set) => {
    const { c, id, members, current, view, human, report, advance } = await fixture(t, 3, { aged: false });
    if (set) saveSettings(c.root, { minStintMinutes: set });
    const [, worker] = members;
    human("configure", { mode: "frequent" });
    report(worker, 5);
    for (let i = 0; i < 30; i++) c.message(id, worker, { text: "Progress " + i });
    await advance(minutes * 60000 - 1, members);
    assert.equal(current(), undefined);
    assert.equal(view().members.find((m) => m.agentId === worker.id).reason, null);
    await advance(1, members);
    assert.equal(current().fromAgentId, worker.id);
    assert.equal(current().reason, "5 reported compactions");
  };
  await due(180);
  await due(45, 45);
});

test("the original run selects compaction telemetry, a busy member waits and a changed launch profile is excluded", async (t) => {
  const { c, id, seats, members: [lead, builder, reviewer], advance, view, current, human } = await fixture(t);
  const edited = c.seats.get(id, seats[2].id);
  c.seats.update(id, edited.id, { action: "edit", version: edited.version, engine: "claude" });
  assert.equal(view().members.some((m) => m.agentId === reviewer.id), false);
  assert.throws(() => human("request", { agentId: reviewer.id }), { status: 409 });
  c.rotation.counter = { sample: async ({ sessionName }) => {
    assert.notEqual(sessionName, reviewer.sessionName);
    return sessionName === builder.sessionName ? 5 : 2;
  } };
  recordCheck(c, id, builder, { action: "start", name: "Device check", resource: "phone", revision: "abc" });
  await advance();
  assert.equal(current().fromAgentId, lead.id);
  assert.equal(current().reason, "2 detected compactions");
  assert.match(view().members[1].blocker, /check/i);
  assert.throws(() => c.seats.update(id, seats[0].id, { action: "edit", version: current().seatVersion, model: "" }), /rotation/);
});

test("no unconfirmed exit, stale launch or failed replacement can advance the queue", async (t) => {
  const { c, id, host, members: [lead, worker], seats, starts, current, report, park, human, advance } = await fixture(t);
  report(worker, 2);
  park(worker);
  const close = host.close.bind(host);
  host.close = async (_, seatId, launchId) => {
    c.run("UPDATE channel_seat_runs SET processStatus='unknown' WHERE id=?", launchId);
    c.launch.exited({ channelId: id, seatId, launchId, status: "unknown" });
    return { status: "unknown", launchId };
  };
  await advance();
  assert.equal(current().state, "failed");
  assert.match(current().error, /confirm/i);
  report(lead, 6);
  await advance(86400000, [lead]);
  assert.equal(starts.length, 3);
  assert.equal(current().fromAgentId, worker.id);
  await assert.rejects(c.launch.reserve(id, seats[1].id, { requestId: randomUUID() }), /rotating/);
  host.close = close;
  await close(id, seats[1].id, starts[1]);
  host.start = () => { throw Error("fixture start failed"); };
  human("retry");
  await advance();
  assert.equal(current().state, "failed");
  assert.match(current().error, /fixture start failed/);
  assert.match(current().handoff, /private rotation note/);
});

test("no private direction is stranded while parked, even when a broadcast falls outside the history budget", async (t) => {
  const { c, id, seats, members: [, worker, other], report, current, claim, park, advance } = await fixture(t);
  report(worker, 2);
  const dm = c.message(id, null, { to: worker.id, text: "Private instruction" });
  assert.throws(() => park(worker), /unread/);
  c.markSeen(id, worker.id, [dm]);
  const before = c.message(id, null, { text: "Change of direction before parking" });
  assert.throws(() => park(worker), /unread/);
  c.markSeen(id, worker.id, [before]);
  park(worker);
  assert.throws(() => c.message(id, null, { to: worker.id, text: "Late direction" }), /parked/);
  const broadcast = c.message(id, null, { text: "A fresh direction" });
  for (let i = 0; i < 35; i++) c.message(id, other, { text: "Activity " + i });
  await advance();
  assert.equal(current().state, "joining");
  const next = claim(seats[1]);
  const history = c.deliveryPage(next, 0, 100).events;
  assert.ok(history.some((e) => e.id === broadcast.id));
  assert.ok(!history.some((e) => e.id === dm.id));
});

test("pause interrupts preflight and stopping the period discards pending rotation", async (t) => {
  const { c, id, members: [, worker], report, park, advance, closes, current } = await fixture(t);
  report(worker, 4);
  park(worker);
  const tools = c.launch.tools;
  c.launch.tools = async () => { c.pause(id, true); return tools(); };
  await advance();
  assert.equal(current().state, "failed");
  assert.deepEqual(closes, []);
  c.pause(id, false);
  c.periods.stop(id, { periodId: c.periods.currentId(id) }, true);
  assert.equal(current(), undefined);
  assert.equal(c.rotation.latest(id).state, "cancelled");
});

test("a process alone does not count as continuity and a silent request defers without closing anyone", async t => {
  const { c, id, members:[lead, worker, third], report, current, advance, closes } = await fixture(t);
  await advance(7 * 3600000);
  report(worker, 3);
  assert.equal(current(), undefined);
  await advance(1000, [lead]);
  assert.equal(current().fromAgentId, worker.id);
  report(third, 2);
  await advance(300000);
  await advance(10000);
  assert.equal(c.get("SELECT count(*) AS n FROM channel_events WHERE channelId=? AND type='rotation.requested'", id).n, 2);
  await advance(16 * 60000);
  assert.equal(current(), undefined);
  assert.match(c.rotation.latest(id).error, /No handoff/);
  await advance(15 * 60000, [lead, third]);
  assert.equal(current().fromAgentId, third.id);
  assert.deepEqual(closes, []);
});

for (const joined of [false, true]) test("fence a stalled " + (joined ? "takeover" : "launch") + " before retrying", async t => {
  const { c, id, periodId, members:[lead,b], seats, park, report, current, view, advance, claim, accept, human, closes } = await fixture(t, 2);
  report(b, 2);
  park(b);
  await advance();
  const fresh = joined && claim(seats[1]);
  const opts = { periodId, rotationId: current().id, runId: current().toRunId };
  await assert.rejects(c.rotation.retireSuccessor(id, opts), { status: 409 });
  await advance(86400000, [lead]);
  assert.match(current().error, joined ? /Takeover/ : /expired/);
  assert.equal(view().current.recoveryRunId, opts.runId);
  assert.throws(() => human("cancel"), {status: 409});
  assert.equal(closes.length, 1);
  await c.rotation.retireSuccessor(id, opts);
  assert.equal(current().state, "failed");
  assert.equal(closes.length, 2);
  if (fresh) assert.equal(c.periods.grant(id, fresh.id), null);
  human("retry");
  await advance();
  await assert.rejects(c.rotation.retireSuccessor(id, opts), { status: 409 });
  const successor = claim(seats[1]);
  assert.equal(successor.rotation.handoff.summary, "private rotation note");
  accept(successor);
  assert.equal(current(), undefined);
});

test("a successor must see the new human rule before accepting an otherwise unchanged handoff", async t => {
  const { c, id, members: [, builder], seats, report, park, advance, claim, self, post, accept } = await fixture(t);
  report(builder, 2);
  park(builder);
  await advance();
  const successor = claim(seats[1]);
  const { assignmentKey } = self(successor);
  c.decisions.create(id, null, { kind: "decree", title: "Privacy", text: "Keep documents local", reason: "Private draft" });
  assert.throws(() => post(successor, "accept", { assignmentKey, ready: true }), { status: 409 });
  assert.notEqual(self(successor).assignmentKey, assignmentKey);
  accept(successor);
});

test("the roster shows one entry per seat and drops members removed from the team", () => {
  const seats = [{ id: "s1" }, { id: "s2" }, { id: "s3", retiredAt: 5 }];
  const agents = [
    { id: "h3", name: "Hegel", seatId: "s1", sessionNumber: 1, joinedAt: 30 },
    { id: "h1", name: "Hegel", seatId: "s1", sessionNumber: 1, joinedAt: 10, leftAt: 11 },
    { id: "h2", name: "Hegel", seatId: "s1", sessionNumber: 1, joinedAt: 20, leftAt: 21 },
    { id: "g1", name: "George", seatId: "s2", sessionNumber: 1, joinedAt: 10, leftAt: 11 },
    { id: "g2", name: "George", seatId: "s2", sessionNumber: 1, joinedAt: 20, leftAt: 21 },
    { id: "m1", name: "Marcel", seatId: "s3", sessionNumber: 1, joinedAt: 5, leftAt: 6 },
    { id: "x1", name: "Loose", sessionNumber: 1, joinedAt: 1 },
  ];
  // Hegel's live session, George's last session while the project is stopped, no Marcel.
  assert.deepEqual(rosterAgents(agents, seats).map((a) => a.id), ["h3", "g2", "x1"]);
});

test("a member that stopped responding is replaced without its handoff, keeping its tasks, once per seat", async (t) => {
  const { c, id, members: [, builder], seats, claim, current, accept, advance, closes } = await fixture(t);
  const task = c.tasks.create(id, null, { title: "Opening lines", assigneeId: builder.id });
  c.rotation.repair(id, builder.id);
  assert.equal(current().state, "parked");
  await advance();
  assert.equal(current().state, "joining", current().error);
  assert.equal(closes.length, 1);
  const fresh = claim(seats[1]);
  assert.match(fresh.rotation.handoff.summary, /stopped responding/);
  assert.deepEqual(accept(fresh).transferred, [task.id]);
  assert.equal(c.tasks.get(id, task.id).assigneeId, fresh.id);
  assert.throws(() => c.rotation.repair(id, fresh.id), /already replaced/);
  assert.equal(current(), undefined, "the refused repair leaves nothing open");
});
