import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Channels } from "../src/channels.js";
import { ChannelSummary, DEFAULT_INTERVAL_MINUTES, summaryGet, summaryPost, summaryReadable } from "../src/channel-summary.js";

const MIN = 60_000;
const status = (code) => (error) => error.status === code;

// A channel with two agents and a clock the test controls. Alice joins first, so
// with no orchestrator she is the team lead.
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-summary-"));
  let clock = 1_000_000;
  const c = new Channels(root, { now: () => clock, identityResolver: { resolve: () => ({}) } });
  const summary = new ChannelSummary(c);
  t.after(() => { summary.close(); c.close(); rmSync(root, { recursive: true, force: true }); });
  const id = c.create({ title: "Summary" }).channel.id;
  const add = (name) => c.agent(id, c.join(id, { invite: c.channel(id).invite, name, engine: "codex", sessionName: name }).self.id);
  const alice = add("Alice"), bob = add("Bob");
  const advance = (ms) => { clock += ms; };
  const requests = () => c.all("SELECT * FROM channel_events WHERE channelId=? AND type='summary.refresh_requested' ORDER BY id", id);
  return { c, id, alice, bob, summary, advance, requests, now: () => clock };
}

test("a new channel's summary is empty, not updated yet, and refreshes every 15 minutes by default", (t) => {
  const { id, summary } = fixture(t);
  assert.equal(DEFAULT_INTERVAL_MINUTES, 15);
  const s = summary.get(id);
  assert.equal(s.goals, ""); assert.equal(s.progress, "");
  assert.equal(s.updatedAt, null); assert.equal(s.updatedBy, null);
  assert.equal(s.intervalMinutes, 15);
  assert.equal(s.pending, false);
});

test("the human and the team lead may update goals and progress; other agents may not", (t) => {
  const { c, id, alice, bob, summary, now } = fixture(t);
  assert.throws(() => summary.update(id, bob, { goals: "x", progress: "y" }), status(403));
  let s = summary.update(id, alice, { goals: "Ship v1", progress: "- [x] design\n- [ ] build" });
  assert.equal(s.goals, "Ship v1"); assert.equal(s.updatedBy, alice.id); assert.equal(s.updatedByName, "Alice");
  assert.equal(s.updatedAt, now());
  s = summary.update(id, null, { goals: "Ship v1 and docs", progress: "half done" });
  assert.equal(s.updatedBy, "human"); assert.equal(s.updatedByName, "Human");
  const e = c.get("SELECT * FROM channel_events WHERE channelId=? AND type='summary.updated' ORDER BY id DESC", id);
  assert.ok(e, "an update is recorded in the channel");
  assert.equal(JSON.parse(e.payload).summary.goals, "Ship v1 and docs");
  // An update may change one part and keep the other.
  s = summary.update(id, null, { progress: "nearly done" });
  assert.equal(s.goals, "Ship v1 and docs"); assert.equal(s.progress, "nearly done");
  assert.throws(() => summary.update(id, null, {}), status(400));
  assert.throws(() => summary.update(id, null, { goals: 5 }), status(400));
  assert.throws(() => summary.update(id, null, { goals: "x".repeat(20_001) }), status(400));
});

test("the orchestrator, when there is one, is the lead who may update the summary", (t) => {
  const { c, id, alice, bob, summary } = fixture(t);
  c.orchestrator(id, bob.id);
  const orchestrator = c.agent(id, bob.id);
  assert.throws(() => summary.update(id, alice, { goals: "x" }), status(403));
  assert.equal(summary.update(id, orchestrator, { goals: "Lead's goals" }).updatedBy, bob.id);
});

test("only the human sets how often the summary refreshes: manual only or 1 to 1440 minutes", (t) => {
  const { id, alice, summary } = fixture(t);
  assert.throws(() => summary.configure(id, alice, { intervalMinutes: 5 }), status(403));
  assert.equal(summary.configure(id, null, { intervalMinutes: 0 }).intervalMinutes, 0);
  assert.equal(summary.configure(id, null, { intervalMinutes: 60 }).intervalMinutes, 60);
  for (const bad of [-1, 1441, 2.5, "15", null]) assert.throws(() => summary.configure(id, null, { intervalMinutes: bad }), status(400));
});

test("Update now asks the lead, and only the lead, for a fresh summary", (t) => {
  const { c, id, alice, bob, summary, requests } = fixture(t);
  assert.throws(() => summary.requestRefresh(id, bob), status(403));
  const s = summary.requestRefresh(id, null);
  assert.equal(s.pending, true); assert.equal(s.refreshReason, "manual"); assert.equal(s.refreshRequestedBy, "human");
  const [e] = requests();
  assert.equal(e.recipientId, alice.id, "addressed to the lead so other agents are not woken");
  assert.equal(JSON.parse(e.payload).reason, "manual");
  // Updating the summary answers the request.
  assert.equal(summary.update(id, alice, { progress: "fresh" }).pending, false);
  // With nobody to lead there is nobody to ask.
  c.leave(id, alice.id); c.leave(id, bob.id);
  assert.throws(() => summary.requestRefresh(id, null), status(409));
});

test("the scheduler asks the lead once an interval has passed and there is new activity", (t) => {
  const { c, id, alice, summary, advance, requests } = fixture(t);
  summary.update(id, alice, { goals: "g", progress: "p" });
  advance(20 * MIN); summary.tick();
  assert.equal(requests().length, 0, "no new activity since the last update");
  c.message(id, alice, { text: "Finished the parser" });
  advance(1 * MIN); summary.tick();
  assert.equal(requests().length, 1);
  assert.equal(JSON.parse(requests()[0].payload).reason, "scheduled");
  assert.equal(requests()[0].recipientId, alice.id);
  // A request already pending is not repeated within the interval...
  advance(5 * MIN); c.message(id, alice, { text: "more" }); summary.tick();
  assert.equal(requests().length, 1);
  // ...but is asked again once a full interval passes with no answer.
  advance(15 * MIN); summary.tick();
  assert.equal(requests().length, 2);
});

test("the scheduler waits a full interval, counted from creation before the first update", (t) => {
  const { c, id, alice, summary, advance, requests } = fixture(t);
  c.message(id, alice, { text: "started" });
  advance(14 * MIN); summary.tick();
  assert.equal(requests().length, 0);
  advance(1 * MIN); summary.tick();
  assert.equal(requests().length, 1);
});

test("status chatter and housekeeping do not count as new activity", (t) => {
  const { c, id, alice, summary, advance, requests } = fixture(t);
  summary.update(id, alice, { goals: "g" });
  c.status(id, alice.id, { work: "thinking", phase: "working" });
  c.event(id, "message.seen", { messageId: 1 });
  advance(30 * MIN); summary.tick();
  assert.equal(requests().length, 0);
  c.tasks.create(id, alice, { title: "Real work" });
  summary.tick();
  assert.equal(requests().length, 1);
});

test("the scheduler skips manual-only, paused and leaderless channels", (t) => {
  const { c, id, alice, bob, summary, advance, requests } = fixture(t);
  const busy = () => { c.message(id, alice, { text: "work" }); advance(20 * MIN); summary.tick(); };
  summary.configure(id, null, { intervalMinutes: 0 }); busy();
  assert.equal(requests().length, 0, "manual only");
  summary.configure(id, null, { intervalMinutes: 15 });
  c.pause(id, true); busy();
  assert.equal(requests().length, 0, "paused");
  c.pause(id, false);
  busy();
  assert.equal(requests().length, 1, "active again");
  summary.update(id, alice, { goals: "g" });
  c.leave(id, alice.id); c.leave(id, bob.id);
  c.event(id, "message", { text: "late" }, "human");
  advance(20 * MIN); summary.tick();
  assert.equal(requests().length, 1, "nobody to lead");
});

test("an ended channel keeps its summary readable but refuses changes and refreshes", (t) => {
  const { c, id, alice, summary, advance, requests } = fixture(t);
  summary.update(id, alice, { goals: "final goals" });
  c.message(id, alice, { text: "x" });
  c.end(id);
  advance(30 * MIN); summary.tick();
  assert.equal(requests().length, 0);
  assert.equal(summary.get(id).goals, "final goals");
  assert.throws(() => summary.update(id, null, { goals: "y" }), status(409));
  assert.throws(() => summary.requestRefresh(id, null), status(409));
});

test("summaries are per channel", (t) => {
  const { c, id, summary } = fixture(t);
  const other = c.create({ title: "Other" }).channel.id;
  summary.update(id, null, { goals: "mine" });
  assert.equal(summary.get(other).goals, "");
});

test("start runs ticks on a timer that close stops, without holding the process open", (t) => {
  const { summary } = fixture(t);
  let ticks = 0; summary.tick = () => { ticks++; };
  const timer = summary.start(5);
  assert.equal(timer.hasRef(), false);
  return new Promise((resolve) => setTimeout(() => {
    summary.close(); const seen = ticks;
    assert.ok(seen >= 1);
    setTimeout(() => { assert.equal(ticks, seen, "no ticks after close"); resolve(); }, 30);
  }, 40));
});

test("the summary routes read, update, configure and request refreshes", (t) => {
  const { c, id, alice, summary } = fixture(t);
  c.summary = summary;
  assert.equal(summaryGet(c, id, "summary").intervalMinutes, 15);
  assert.equal(summaryPost(c, id, alice, "summary", { goals: "g" }).goals, "g");
  assert.equal(summaryPost(c, id, null, "summary/config", { intervalMinutes: 30 }).intervalMinutes, 30);
  const s = summaryPost(c, id, null, "summary/refresh", { reason: "ignored" });
  assert.equal(s.pending, true); assert.equal(s.refreshReason, "manual");
  assert.equal(summaryGet(c, id, "tasks"), undefined);
  assert.equal(summaryPost(c, id, null, "summary/other", {}), undefined);
  assert.equal(summaryReadable("summary"), true); assert.equal(summaryReadable("summary/config"), false);
});

test("a refresh asked of a lead who leaves is no longer pending, and the next tick asks the new lead", (t) => {
  const { c, id, alice, bob, summary, requests } = fixture(t);
  summary.configure(id, null, { intervalMinutes: 0 });
  let s = summary.requestRefresh(id, null);
  assert.equal(s.pending, true); assert.equal(s.refreshRequestedFor, alice.id);
  c.leave(id, alice.id);
  assert.equal(summary.get(id).pending, false, "Update now is usable again at once");
  summary.tick();
  assert.equal(requests().length, 2, "manual-only still retargets the human's request");
  assert.equal(requests()[1].recipientId, bob.id);
  s = summary.get(id);
  assert.equal(s.pending, true); assert.equal(s.refreshRequestedFor, bob.id); assert.equal(s.refreshReason, "manual");
  summary.tick();
  assert.equal(requests().length, 2, "asked once per lead");
  // With nobody left to lead there is nothing pending and nobody to ask.
  c.leave(id, bob.id);
  assert.equal(summary.get(id).pending, false);
  summary.tick();
  assert.equal(requests().length, 2);
});

test("a refresh asked of a lead who stops leading moves to the orchestrator", (t) => {
  const { c, id, alice, bob, summary, requests } = fixture(t);
  summary.requestRefresh(id, null);
  c.orchestrator(id, bob.id);
  assert.equal(summary.get(id).pending, false);
  summary.tick();
  assert.equal(requests().at(-1).recipientId, bob.id);
  assert.equal(summary.get(id).pending, true);
  assert.equal(summary.update(id, c.agent(id, bob.id), { progress: "done" }).pending, false);
  assert.ok(alice);
});
