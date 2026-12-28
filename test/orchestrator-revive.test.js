import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Channels } from "../src/channels.js";
import { publishPlan } from "../src/work-control.js";
import { ChannelSessions } from "../src/channel-sessions.js";
import { startServer } from "../src/server.js";
import { rosterAgents } from "../web/channels.js";
import { teamLeadDuty } from "../src/channel-team-lead.js";

const until = async (check, what = "condition") => {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`Timed out waiting for ${what}`);
};

// A catalog with one Claude model, and sessions that record what they're given.
function fixture(t, reply = () => "[quiet]") {
  const root = mkdtempSync(join(tmpdir(), "council-revive-"));
  const channels = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  const models = [{ id: "opus", resolvedModel: "claude-opus-5-5", efforts: ["high", "low"] }];
  const catalog = {
    list: async () => [{ id: "claude", label: "Claude Code", models }],
    resolve: async (engine, model, effort) => {
      const found = models.find((m) => m.id === model);
      if (engine !== "claude" || !found) throw new Error("Choose a model from the installed CLI catalog");
      if (effort && !found.efforts.includes(effort)) throw new Error("This model does not support that thinking level");
      return { engine: { label: "Claude Code", executable: {} }, model: found };
    },
  };
  const launched = [];
  const sessionFactory = (config) => {
    const session = { config, turns: [], start: async () => {}, stop: async () => {} };
    session.turn = async (prompt) => {
      session.turns.push(JSON.parse(prompt));
      return reply(session.turns.at(-1));
    };
    launched.push(session);
    return session;
  };
  const sessions = new ChannelSessions(channels, { root, catalog, sessionFactory });
  t.after(async () => {
    await sessions.close();
    channels.close();
    rmSync(root, { recursive: true, force: true });
  });
  const id = channels.create({ title: "Revive" }).channel.id;
  const member = (name) => channels.agent(id, channels.join(id, { invite: channels.channel(id).invite, engine: "codex", name, sessionName: randomUUID() }).self.id);
  return { channels, sessions, launched, models, id, member };
}

test("managed orchestrators get the restriction at launch and wake for both mode changes", async (t) => {
  const { channels, sessions, launched, id } = fixture(t);
  channels.setOrchestrationOnly(id, true);
  await sessions.launch(id, { engine: "claude", model: "opus", effort: "high" });
  const { config, turns } = launched[0];
  assert.match(config.instructions, /Delegate all work/);
  await until(() => turns.length > 0);
  assert.match(turns[0].channel.orchestratorGuidance, /Do not claim, perform or complete/);
  channels.setOrchestrationOnly(id, false);
  await until(() => turns.at(-1).channel.orchestrationOnly === false);
  assert.equal(turns.at(-1).channel.orchestratorGuidance, undefined);
  assert.match(JSON.stringify(turns.at(-1).history), /may take tasks again/);
  channels.setOrchestrationOnly(id, true);
  await until(() => turns.at(-1).channel.orchestrationOnly === true);
  assert.match(turns.at(-1).channel.orchestratorGuidance, /Delegate all work/);
});

test("a launched orchestrator is told it is the team lead", async (t) => {
  const { sessions, launched, id } = fixture(t);
  await sessions.launch(id, { engine: "claude", model: "opus", effort: "high" });
  assert.ok(launched[0].config.instructions.includes(teamLeadDuty(true)));
  assert.ok(!launched[0].config.instructions.includes(teamLeadDuty(false)));
});

test("a revived orchestrator has the same setup, takes the role, and sees its predecessor's DMs", async (t) => {
  const { channels, sessions, launched, id, member } = fixture(t);
  const bob = member("Bob"), carol = member("Carol");
  const first = await sessions.launch(id, { engine: "claude", model: "opus", effort: "high" });
  await until(() => launched[0].turns.length > 0, "the first orchestrator's first turn");
  const orchestrator = channels.agent(id, first.id);
  assert.deepEqual(JSON.parse(orchestrator.launch), { engine: "claude", model: "opus", effort: "high" }, "launch choices are saved");
  const plan = channels.message(id, null, { text: "Private plan", to: "orchestrator" });
  const ask = channels.message(id, orchestrator, { text: "Bob, please take the tests", to: "Bob" });
  const aside = channels.message(id, bob, { text: "Just between us", to: "Carol" });
  await sessions.stop(first.id);
  assert.ok(channels.agent(id, first.id).leftAt);
  assert.equal(channels.channel(id).orchestratorId, null);

  const revived = await sessions.revive(id, first.id);
  assert.equal(channels.channel(id).orchestratorId, revived.id);
  assert.equal(revived.name, "Orchestrator-2");
  assert.equal(revived.baseName, "Orchestrator");
  assert.equal(revived.revivedFrom, first.id);
  const [before, after] = launched.map((s) => s.config);
  assert.deepEqual([after.engine, after.model, after.effort], [before.engine, before.model, before.effort]);
  assert.match(after.instructions, new RegExp(`You replace an earlier orchestrator session in this channel that stopped \\(member ID ${first.id}\\)`));
  assert.doesNotMatch(before.instructions, /You replace an earlier orchestrator/);

  const seen = channels.history(id, channels.agent(id, revived.id), 0, 500).events.map((e) => e.id);
  assert.ok(seen.includes(plan.id) && seen.includes(ask.id), "its predecessor's DMs");
  assert.ok(!seen.includes(aside.id), "not other agents' DMs");
  assert.ok(!channels.history(id, carol, 0, 500).events.some((e) => e.id === plan.id), "other agents still can't see them");

  // Earlier history comes first, as context only; new activity is handled as usual.
  await until(() => launched[1].turns.length > 0, "the revived orchestrator's first turn");
  const catchUp = launched[1].turns[0];
  if (catchUp.history.condensedThrough) {
    assert.match(catchUp.task, /Reconcile.*channel_history/);
    assert.match(catchUp.handoff.text, /Shared excerpts only/);
  } else assert.match(catchUp.task, /context only/);
  assert.ok(catchUp.history.events.some((e) => e.id === plan.id));
  assert.equal(catchUp.replyTo, "human", "a predecessor's DM must not prompt a public reply");
  const next = channels.message(id, null, { text: "New direction", to: "orchestrator" });
  await until(() => launched[1].turns.some((turn) => turn.history.events.some((e) => e.id === next.id)), "the new direction");
  const turn = launched[1].turns.find((turn) => turn.history.events.some((e) => e.id === next.id));
  assert.match(turn.task, /^Review new context/);
  assert.equal(turn.replyTo, "human");
});

test("returning to the same seat still requires an explicit offer and new acceptance", async (t) => {
  const { channels: c, sessions, id, member } = fixture(t);
  const other = member("Bob");
  const first = await sessions.launch(id, { engine: "claude", model: "opus" });
  const task = c.tasks.create(id, null, { title: "Update export", writeScopes: ["src/export"], assigneeId: first.id });
  const active = c.tasks.update(id, task.id, first, { version: task.version, action: "accept" });
  await sessions.stop(first.id);
  const successor = await sessions.revive(id, first.id);
  assert.equal(c.tasks.get(id, task.id).assigneeId, first.id);
  const assign = { version: active.version, action: "assign", assigneeId: successor.id, returningSeat: task.assigneeSeatId, note: "Review the saved work first" };
  assert.throws(() => c.tasks.update(id, task.id, null, { ...assign, assigneeId: other.id }), /returning session/);
  const offered = c.tasks.update(id, task.id, null, assign);
  assert.equal(offered.status, "assigned");
  assert.equal(offered.assigneeId, successor.id);
  assert.equal(offered.acceptedAt, null);
  const accepted = c.tasks.update(id, task.id, successor, { version: offered.version, action: "accept" });
  assert.equal(accepted.readiness.holdsScopes, true);
});

test("offering several assignments to a returning seat is atomic and grants no implicit acceptance", async t => {
  const { channels: c, sessions, id, member } = fixture(t);
  const other = member("Bob");
  const first = await sessions.launch(id, { engine: "claude", model: "opus" });
  const tasks = ["Design", "Build"].map(title => c.tasks.create(id, null, { title, assigneeId: first.id }));
  await sessions.stop(first.id);
  const fresh = await sessions.revive(id, first.id);
  const offers = tasks.map(task => ({ taskId: task.id, version: task.version, seatId: task.assigneeSeatId, memberId: fresh.id }));
  const plan = { action: "restore", periodId: c.periods.currentId(id), offers };
  assert.throws(() => publishPlan(c, id, fresh, plan), { status: 403 });
  assert.throws(() => publishPlan(c, id, null, { ...plan, periodId: "stale" }), { status: 409 });
  assert.throws(() => publishPlan(c, id, null, { ...plan, offers: [offers[0], { ...offers[1], memberId: other.id }] }), { status: 409 });
  assert.equal(c.tasks.get(id, tasks[0].id).assigneeId, first.id);
  const result = publishPlan(c, id, null, plan);
  assert.equal(result.tasks.length, 2);
  for (const task of result.tasks) {
    assert.equal(task.assigneeId, fresh.id);
    assert.equal(task.status, "assigned");
    assert.equal(task.acceptedAt, null);
  }
  assert.throws(() => publishPlan(c, id, null, plan), { status: 409 });
});

test("revivals chain, so the latest sees the DMs of every orchestrator before it", async (t) => {
  const { channels, sessions, id } = fixture(t);
  const first = await sessions.launch(id, { engine: "claude", model: "opus", effort: "low" });
  const one = channels.message(id, null, { text: "To the first", to: "orchestrator" });
  await sessions.stop(first.id);
  const second = await sessions.revive(id, first.id);
  const two = channels.message(id, null, { text: "To the second", to: "orchestrator" });
  await sessions.stop(second.id);
  const third = await sessions.revive(id, second.id);
  const seen = channels.history(id, channels.agent(id, third.id), 0, 500).events.map((e) => e.id);
  assert.ok(seen.includes(one.id) && seen.includes(two.id));
  assert.deepEqual(channels.lineage(channels.agent(id, third.id)), [third.id, second.id, first.id]);
});

test("a replacement can respond privately to missed instructions without replaying years of updates", async (t) => {
  const { channels: c, id, member, sessions, launched } = fixture(t, (p) =>
    p.history.events.some((e) => e.payload.text === "pending private") ? "private response" : "[quiet]");
  const visitor = member("Bob"), other = member("Sue");
  const old = c.message(id, null, { text: "Pre-project broadcast" });
  for (let i = 0; i < 200; i++) c.message(id, null, { text: "Old plan " + i });
  const first = await sessions.launch(id, { engine: "claude", model: "opus" });
  await until(() => c.agent(id, first.id).runtime === "idle");
  assert.equal(launched[0].turns.length, 1);
  assert.equal(c.get("SELECT 1 FROM message_receipts WHERE messageId=?", old.id), undefined);
  // Simulate a committed message whose notification never reached the old session.
  const pending = c.event(id, "message", { text: "pending private" }, "human", first.id, false);
  c.message(id, visitor, { text: "Out of bounds", to: other.id });
  for (let i = 0; i < 250; i++) c.message(id, visitor, { text: `Routine progress ${i}` });
  await sessions.stop(first.id);
  const revived = await sessions.revive(id, first.id);
  await until(() => c.agent(id, revived.id).runtime === "idle");
  assert.equal(launched[1].turns.length, 1);
  const turn = launched[1].turns[0];
  assert.equal(turn.replyTo, "human");
  assert.ok(turn.history.events.some((e) => e.id === pending.id));
  assert.ok(turn.history.events.length < 40);
  assert.doesNotMatch(JSON.stringify(turn), /Out of bounds|Pre-project broadcast/);
  assert.doesNotMatch(turn.handoff.text, /pending private/);
  assert.equal(c.get("SELECT recipientId FROM channel_events WHERE type='message' AND authorId=?", revived.id).recipientId, "human");
  assert.deepEqual(c.all("SELECT readerId FROM message_receipts WHERE messageId=?", pending.id).map((r) => r.readerId), [revived.id]);
  const early = c.history(id, c.agent(id, revived.id), 0, 100, old.id);
  assert.ok(early.events.some((e) => e.id === old.id));
  assert.equal(early.cursor, old.id);
  assert.ok(c.history(id, c.agent(id, revived.id), early.cursor).events.some((e) => e.payload.text === "Old plan 0"));
});

test("a long history can be read in full, page by page", async (t) => {
  const { channels, sessions, launched, id } = fixture(t);
  const first = await sessions.launch(id, { engine: "claude", model: "opus" });
  const dms = [];
  for (let i = 0; i < 250; i++)
    if (i % 50 === 0) dms.push(channels.message(id, null, { text: `DM ${i}`, to: "orchestrator" }).id);
    else channels.message(id, null, { text: `Note ${i}` });
  await sessions.stop(first.id);
  const revived = await sessions.revive(id, first.id);
  const all = channels.history(id, channels.agent(id, revived.id), 0, 500).events.map((e) => e.id);
  // Every unread human instruction survives automatic compaction. System
  // and status events remain available through explicit history pagination.
  await until(() => {
    const fed = new Set(launched[1].turns.flatMap((turn) => turn.history.events.map((e) => e.id)));
    return dms.every((e) => fed.has(e)) &&
      launched[1].turns.flatMap((turn) => turn.history.events).filter((e) => e.type === "message" && e.authorId === "human").length === 250;
  }, "all 250 human directions");
  assert.ok(launched[1].turns.length >= 3);
  // And the agent's own tool pages through the same history by cursor.
  const pages = [];
  for (let after = 0, page; (page = channels.history(id, channels.agent(id, revived.id), after)) && (pages.push(...page.events.map((e) => e.id)), page.hasMore); after = page.cursor);
  assert.ok(dms.every((dm) => pages.includes(dm)));
  assert.ok(all.every((e) => pages.includes(e)));
});

test("the roster leaves out a stopped orchestrator once it has been revived", async (t) => {
  const { channels, sessions, id, member } = fixture(t);
  const bob = member("Bob");
  const roster = () => rosterAgents(channels.snapshot(id).agents).map((a) => a.id).sort();
  const first = await sessions.launch(id, { engine: "claude", model: "opus" });
  await sessions.stop(first.id);
  assert.deepEqual(roster(), [bob.id, first.id].sort(), "listed, with its Revive button, until revived");
  const second = await sessions.revive(id, first.id);
  assert.deepEqual(roster(), [bob.id, second.id].sort());
  await sessions.stop(second.id);
  const third = await sessions.revive(id, second.id);
  assert.deepEqual(roster(), [bob.id, third.id].sort());
  channels.leave(id, bob.id);
  assert.ok(roster().includes(bob.id), "agents that left without being revived stay listed");
});

test("orchestrators launched before their choices were saved are matched in the catalog", async (t) => {
  const { channels, sessions, launched, models, id } = fixture(t);
  const first = await sessions.launch(id, { engine: "claude", model: "opus", effort: "high" });
  await sessions.stop(first.id);
  channels.run("UPDATE agents SET launch='' WHERE id=?", first.id);
  assert.equal(channels.agent(id, first.id).model, "claude-opus-5-5", "the resolved model name is what was saved");
  await sessions.revive(id, first.id);
  const config = launched.at(-1).config;
  assert.deepEqual([config.engine, config.model, config.effort], ["claude", "opus", "high"]);
  // A model that's no longer installed can't be revived.
  const second = channels.channel(id).orchestratorId;
  await sessions.stop(second);
  channels.run("UPDATE agents SET launch='' WHERE id=?", second);
  models[0].resolvedModel = "claude-opus-6";
  await assert.rejects(sessions.revive(id, second), (e) => e.status === 409 && /isn't available in the installed CLIs/.test(e.message));
});

test("only a stopped orchestrator that Council launched can be revived, one at a time", async (t) => {
  const { channels, sessions, id, member } = fixture(t);
  const bob = member("Bob");
  bob.leftAt = null;
  channels.leave(id, bob.id);
  await assert.rejects(sessions.revive(id, bob.id), (e) => e.status === 409 && /Only a stopped orchestrator/.test(e.message));
  const first = await sessions.launch(id, { engine: "claude", model: "opus" });
  await assert.rejects(sessions.revive(id, first.id), (e) => e.status === 409 && /Only a stopped orchestrator/.test(e.message));
  await sessions.stop(first.id);
  const second = await sessions.launch(id, { engine: "claude", model: "opus" });
  await assert.rejects(sessions.revive(id, first.id), (e) => e.status === 409 && /already running/.test(e.message));
  await sessions.stop(second.id);
  await sessions.end(id);
  await assert.rejects(sessions.revive(id, first.id), (e) => e.status === 409);
});

test("over HTTP, only the human can revive an orchestrator", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-revive-http-"));
  const catalog = {
    list: async () => [],
    resolve: async () => ({ engine: { label: "Claude Code", executable: {} }, model: { id: "opus", resolvedModel: "opus", efforts: [] } }),
  };
  const sessionFactory = () => ({ start: async () => {}, stop: async () => {}, turn: async () => "[quiet]" });
  const app = await startServer({ root, port: 0, personasDir: join(root, "personas"), participantOptions: { catalog, sessionFactory } });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const c = app.channels.create({ title: "HTTP revive" }).channel;
  const member = app.channels.join(c.id, { invite: app.channels.channel(c.id).invite, engine: "codex", name: "Bob", sessionName: randomUUID() });
  const first = await app.channelSessions.launch(c.id, { engine: "claude", model: "opus" });
  const stop = await fetch(`${app.url}/api/channels/${c.id}/agents/${first.id}/remove`, {
    method: "POST", headers: { Authorization: `Bearer ${app.control}`, "Content-Type": "application/json" }, body: "{}",
  });
  assert.equal(stop.status, 200);
  const seatId = app.channels.seats.seatId(first.id);
  assert.equal(app.channels.seats.get(c.id, seatId).retiredAt, null);
  const revive = (token) => fetch(`${app.url}/api/channels/${c.id}/agents/${first.id}/revive`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: "{}",
  });
  assert.equal((await revive(member.token)).status, 403);
  const response = await revive(app.control);
  assert.equal(response.status, 200);
  const revived = await response.json();
  assert.equal(revived.revivedFrom, first.id);
  assert.equal(app.channels.channel(c.id).orchestratorId, revived.id);
  assert.equal(app.channels.seats.seatId(revived.id), seatId);
  assert.equal(app.channels.seats.get(c.id, seatId).agentId, revived.id);
});
