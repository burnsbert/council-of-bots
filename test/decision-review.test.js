import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Channels } from "../src/channels.js";
import { ChannelQuestions } from "../src/channel-questions.js";
import { wakesOrchestrator } from "../src/channel-event-types.js";
import { describeEvent } from "../src/channel-read-link.js";
import { inReviewSection, reviewView } from "../web/channel-decisions.js";
import { channelTitle, hasOrchestrator, needsYou } from "../web/channel-attention.js";

// Alice joins first, so with no orchestrator she leads.
function team(t, now = () => Date.now()) {
  const root = mkdtempSync(join(tmpdir(), "council-review-"));
  const c = new Channels(root, { now, identityResolver: { resolve: () => ({}) } });
  t.after(() => { c.close(); rmSync(root, { recursive: true, force: true }); });
  const id = c.create({ title: "Review" }).channel.id;
  const add = (name) => c.agent(id, c.join(id, { invite: c.channel(id).invite, name, engine: "codex", sessionName: name }).self.id);
  return { c, id, alice: add("Alice"), bob: add("Bob"), charlie: add("Charlie") };
}
const status = (code) => (error) => error.status === code;
const agreement = { kind: "agreement", title: "Storage", text: "Use SQLite.", reason: "One file, no server" };

test("any agent flags an agreement for the human's review; only the lead or the flagger removes the flag", (t) => {
  const { c, id, alice, bob, charlie } = team(t);
  let d = c.decisions.create(id, bob, agreement);
  const act = (actor, action, extra = {}) => d = c.decisions.update(id, d.id, actor, { version: d.version, action, ...extra });
  assert.throws(() => act(bob, "flag", {}), status(400), "a flag needs a reason");
  assert.throws(() => act(null, "flag", { reason: "Mine" }), status(400), "the human doesn't flag");
  act(charlie, "flag", { reason: "Picks the database" });
  assert.equal(d.review.flaggedBy, charlie.id); assert.equal(d.review.reason, "Picks the database"); assert.equal(d.review.endorsedAt, null);
  assert.equal(d.status, "proposed", "flagging stops nothing and decides nothing");
  assert.throws(() => act(bob, "flag", { reason: "Again" }), status(409));
  assert.throws(() => act(bob, "unflag", { reason: "Not important" }), status(403));
  act(charlie, "unflag", { reason: "Flagged by mistake" }); assert.equal(d.review, null);
  act(bob, "flag", { reason: "Picks the database" });
  act(alice, "unflag", { reason: "Already in the design" }); assert.equal(d.review, null);
  assert.throws(() => act(alice, "unflag", { reason: "Again" }), status(409));
  const decree = c.decisions.create(id, null, { kind: "decree", title: "Ship", text: "Friday", reason: "Demo" });
  assert.throws(() => c.decisions.update(id, decree.id, bob, { version: 1, action: "flag", reason: "Hmm" }), status(400));
});

test("endorsing is the human's own record: no agent reads, is alerted by, or wakes on it", (t) => {
  const { c, id, alice, bob, charlie } = team(t);
  const regs = [alice, bob, charlie].map((a) => [a, c.notifications.register(a, { engine: "codex", sessionId: a.sessionName })]);
  let d = c.decisions.create(id, bob, agreement);
  assert.throws(() => c.decisions.update(id, d.id, null, { version: d.version, action: "endorse" }), status(409), "only flagged decisions are endorsed");
  d = c.decisions.update(id, d.id, charlie, { version: d.version, action: "flag", reason: "Picks the database" });
  for (const [a, reg] of regs) c.notifications.read(a, reg.connectionId);
  assert.throws(() => c.decisions.update(id, d.id, bob, { version: d.version, action: "endorse" }), status(403));
  const events = []; c.on("event", (e) => events.push(e));
  d = c.decisions.update(id, d.id, null, { version: d.version, action: "endorse" });
  assert.ok(d.review.endorsedAt);
  assert.equal(events.length, 1); assert.equal(events[0].type, "decision.endorse"); assert.equal(events[0].recipientId, "human");
  for (const [a, reg] of regs) {
    assert.equal(c.history(id, a).events.some((e) => e.type === "decision.endorse"), false, `${a.name} must not see it`);
    assert.equal(c.notifications.read(a, reg.connectionId).alerts.some((x) => x.id === events[0].id), false, `${a.name} must not be alerted`);
  }
  assert.ok(c.history(id, null).events.some((e) => e.type === "decision.endorse"), "the human sees it");
  assert.equal(wakesOrchestrator(events[0], alice.id), false);
  const again = c.decisions.update(id, d.id, null, { version: d.version, action: "endorse" });
  assert.equal(again.version, d.version, "endorsing twice changes nothing");
});

test("overruling retires the agreement and puts the human's words in force as a decree that names it", (t) => {
  const { c, id, alice, bob, charlie } = team(t);
  const regs = [alice, bob, charlie].map((a) => [a, c.notifications.register(a, { engine: "codex", sessionId: a.sessionName })]);
  let d = c.decisions.create(id, bob, agreement);
  d = c.decisions.update(id, d.id, alice, { version: d.version, action: "agree" });
  d = c.decisions.update(id, d.id, charlie, { version: d.version, action: "agree" });
  assert.equal(d.status, "active");
  d = c.decisions.update(id, d.id, charlie, { version: d.version, action: "flag", reason: "Picks the database" });
  for (const [a, reg] of regs) c.notifications.read(a, reg.connectionId);
  assert.throws(() => c.decisions.update(id, d.id, alice, { version: d.version, action: "overrule", text: "No" }), status(403));
  assert.throws(() => c.decisions.update(id, d.id, null, { version: d.version, action: "overrule", text: " " }), status(400));
  const events = []; c.on("event", (e) => events.push(e));
  d = c.decisions.update(id, d.id, null, { version: d.version, action: "overrule", text: "Use Postgres; we need concurrent writers." });
  assert.equal(d.status, "retired"); assert.equal(d.history.at(-1).disposition, "overruled");
  assert.equal(d.retiredReason, "Use Postgres; we need concurrent writers."); assert.ok(d.review.overruledAt);
  const decree = c.decisions.get(id, d.overruledBy);
  assert.equal(decree.kind, "decree"); assert.equal(decree.status, "active"); assert.equal(decree.overrules, d.id);
  assert.equal(decree.current.text, "Use Postgres; we need concurrent writers."); assert.match(decree.current.title, /Storage/);
  assert.deepEqual(events.map((e) => e.type), ["decision.created", "decision.overrule"]);
  // The decree has a title of its own, in the record and in what agents read.
  assert.equal(decree.title, decree.current.title);
  assert.equal(events[0].payload.decision.title, decree.current.title);
  assert.match(describeEvent(events[0], alice, () => "the human"), /decision created by the human: "Overrules: /);
  assert.ok(events.every((e) => e.recipientId === null));
  for (const [a] of regs) assert.ok(c.history(id, a).events.some((e) => e.type === "decision.overrule"), `${a.name} reads the overrule`);
  assert.throws(() => c.decisions.update(id, d.id, null, { version: d.version, action: "overrule", text: "Again" }), status(409));
  assert.throws(() => c.decisions.update(id, decree.id, null, { version: decree.version, action: "overrule", text: "Self" }), status(400));
});

test("overruling alerts every agent, so the whole team learns the new decree", (t) => {
  const { c, id, alice, bob, charlie } = team(t);
  let d = c.decisions.create(id, bob, agreement);
  d = c.decisions.update(id, d.id, alice, { version: d.version, action: "agree" });
  d = c.decisions.update(id, d.id, charlie, { version: d.version, action: "agree" });
  const regs = [alice, bob, charlie].map((a) => [a, c.notifications.register(a, { engine: "codex", sessionId: a.sessionName })]);
  const events = []; c.on("event", (e) => events.push(e));
  c.decisions.update(id, d.id, null, { version: d.version, action: "overrule", text: "Use Postgres." });
  const overrule = events.find((e) => e.type === "decision.overrule");
  for (const [a, reg] of regs) assert.ok(c.notifications.read(a, reg.connectionId).alerts.some((x) => x.id === overrule.id), `${a.name} is alerted`);
});

test("Explain more goes to the orchestrator when there is one, otherwise to the proposer, and only they are asked", (t) => {
  const { c, id, alice, bob, charlie } = team(t);
  const bobAlerts = c.notifications.register(bob, { engine: "codex", sessionId: bob.sessionName });
  const aliceAlerts = c.notifications.register(alice, { engine: "codex", sessionId: alice.sessionName });
  let d = c.decisions.create(id, bob, agreement);
  d = c.decisions.update(id, d.id, charlie, { version: d.version, action: "flag", reason: "Picks the database" });
  const events = []; c.on("event", (e) => events.push(e));
  assert.throws(() => c.decisions.update(id, d.id, alice, { version: d.version, action: "request_explanation" }), status(403));
  d = c.decisions.update(id, d.id, null, { version: d.version, action: "request_explanation", reason: "Why not Postgres?" });
  assert.equal(d.review.explainRequestedOf, bob.id);
  const ask = events.at(-1);
  assert.equal(ask.type, "decision.request_explanation"); assert.equal(ask.recipientId, bob.id);
  assert.ok(c.history(id, bob).events.some((e) => e.id === ask.id));
  assert.equal(c.history(id, alice).events.some((e) => e.id === ask.id), false, "the others are not asked");
  assert.ok(c.notifications.read(bob, bobAlerts.connectionId).alerts.some((x) => x.id === ask.id), "the proposer is alerted");
  assert.equal(c.notifications.read(alice, aliceAlerts.connectionId).alerts.some((x) => x.id === ask.id), false);
  const text = describeEvent(ask, bob, (x) => x);
  assert.match(text, /asks you to explain/); assert.match(text, /"action":"explain"/); assert.match(text, /Why not Postgres/);
  const pending = c.decisions.update(id, d.id, null, { version: d.version, action: "request_explanation" });
  assert.equal(pending.version, d.version, "asking again while an answer is pending changes nothing");
  assert.equal(reviewView(d, false).explainPending, true);
  assert.throws(() => c.decisions.update(id, d.id, null, { version: d.version, action: "explain", text: "Me" }), status(400));
  d = c.decisions.update(id, d.id, bob, { version: d.version, action: "explain", text: "One file, and we have one writer." });
  assert.equal(d.review.explanations.length, 1); assert.equal(d.review.explanations[0].by, bob.id);
  assert.equal(reviewView(d, false).explainPending, false);

  c.orchestrator(id, alice.id);
  d = c.decisions.update(id, d.id, null, { version: d.version, action: "request_explanation" });
  assert.equal(d.review.explainRequestedOf, alice.id, "the orchestrator answers for the team");
  assert.equal(wakesOrchestrator(events.at(-1), alice.id), true);
  assert.equal(wakesOrchestrator({ ...events.at(-1), recipientId: bob.id }, alice.id), false, "a request to someone else doesn't wake the orchestrator");
});

test("the orchestrator still wakes on coordination work, notices, its own messages and the human's broadcasts", () => {
  const o = "orch";
  const ev = (type, extra = {}) => ({ type, authorId: "a", recipientId: null, ...extra });
  assert.equal(wakesOrchestrator(ev("task.created"), o), true);
  assert.equal(wakesOrchestrator(ev("decision.agree"), o), true);
  assert.equal(wakesOrchestrator(ev("question.created"), o), true);
  assert.equal(wakesOrchestrator(ev("milestone.created"), o), true);
  assert.equal(wakesOrchestrator(ev("agent.renamed"), o), true);
  assert.equal(wakesOrchestrator(ev("question.working_answer_due", { authorId: null, recipientId: o }), o), true);
  assert.equal(wakesOrchestrator(ev("task.created", { authorId: o }), o), false, "its own work");
  assert.equal(wakesOrchestrator(ev("message"), o), false, "an agent's broadcast");
  assert.equal(wakesOrchestrator(ev("message", { authorId: "human" }), o), true);
  assert.equal(wakesOrchestrator(ev("message", { recipientId: o }), o), true);
  assert.equal(wakesOrchestrator(ev("message", { recipientId: "b" }), o), false);
  assert.equal(wakesOrchestrator(ev("agent.status"), o), false);
  assert.equal(wakesOrchestrator(ev("agent.joined", { authorId: null, payload: { id: "b" } }), o), true, "a member joined: time to hand out work");
  assert.equal(wakesOrchestrator(ev("agent.joined", { authorId: null, payload: { id: o } }), o), false, "its own join");
  assert.equal(wakesOrchestrator(ev("decision.endorse", { authorId: "human", recipientId: "human" }), o), false);
});

test("a question marked requiresHuman takes no working answer and no reminder", (t) => {
  let now = 1000;
  const { c, id, alice, bob } = team(t, () => now);
  const questions = new ChannelQuestions(c);
  const reminders = []; c.on("event", (e) => { if (e.type === "question.working_answer_due") reminders.push(e); });
  assert.throws(() => questions.create(id, bob, { title: "Deploy", prompt: "Deploy?", requiresHuman: "yes" }), status(400));
  const q = questions.create(id, bob, { title: "Deploy", prompt: "Ship to production?", options: [{ key: "a", text: "Yes", recommended: true }], requiresHuman: true });
  const plain = questions.create(id, bob, { title: "Colors", prompt: "Blue or green?" });
  assert.equal(q.requiresHuman, true); assert.equal(plain.requiresHuman, false);
  c.orchestrator(id, alice.id);
  now += 600000;
  questions.tick();
  assert.deepEqual(reminders.map((e) => e.payload.question.id), [plain.id]);
  assert.throws(() => questions.update(id, q.id, alice, { version: q.version, action: "orchestrator_answer", optionKey: "a" }), { status: 409, message: /human's answer/ });
  const answered = questions.update(id, q.id, null, { version: q.version, action: "answer", optionKey: "a" });
  assert.equal(answered.status, "human_answered");
});

test("the Needs you strip counts what waits on the human, only when no orchestrator leads", () => {
  const base = {
    channel: { id: "c", title: "Shop", orchestratorId: null },
    teamLeadId: "a",
    agents: [{ id: "a", name: "Alice" }],
    questions: [{ status: "unanswered" }, { status: "unanswered" }, { status: "answered" }],
    decisions: [
      { status: "active", review: { endorsedAt: null }, petitions: [{ status: "open" }] },
      { status: "active", review: { endorsedAt: 5 }, petitions: [] },
      { status: "retired", review: { endorsedAt: null }, petitions: [{ status: "open" }] },
    ],
    milestones: [{ tentative: { contested: true } }, { tentative: { contested: false } }, {}],
    tasks: [{ status: "open", assigneeId: "human" }, { status: "completed", assigneeId: "human" }, { status: "open", handoff: { to: "human" } }],
  };
  const strip = needsYou(base);
  assert.equal(strip.show, true);
  assert.deepEqual(strip.items.map((i) => [i.key, i.count, i.view]), [["questions", 2, "questions"], ["decisions", 1, "decisions"], ["milestones", 2, "milestones"], ["tasks", 2, "tasks"], ["petitions", 1, "decisions"]]);
  assert.equal(strip.items.find((i) => i.key === "milestones").label, "2 tentative milestones, 1 contested");
  assert.equal(strip.items[0].label, "2 questions to answer");
  assert.equal(strip.total, 8);
  assert.equal(channelTitle(base), "(8) Shop · Work channel");
  const orchestrated = { ...base, channel: { ...base.channel, orchestratorId: "o" }, teamLeadId: "o" };
  assert.equal(hasOrchestrator(orchestrated), true);
  assert.equal(needsYou(orchestrated).show, false);
  assert.equal(channelTitle(orchestrated), "Shop · Work channel");
  // An orchestrator that has left no longer leads.
  assert.equal(hasOrchestrator({ ...orchestrated, teamLeadId: "a" }), false);
  assert.equal(needsYou({ ...base, channel: { ...base.channel, endedAt: 1 } }).show, false);
  const quiet = needsYou({ ...base, questions: [], decisions: [], milestones: [], tasks: [] });
  assert.deepEqual([quiet.show, quiet.total, quiet.items.length], [true, 0, 0]);
});

test("flagged decisions: Endorse is pre-selected only for what the orchestrator approved, and they stay listed in orchestrator mode", () => {
  const flagged = (extra = {}, review = {}) => ({ status: "active", current: { decidedAs: "orchestrator" }, review: { endorsedAt: null, explainRequestedAt: null, explanations: [], ...review }, ...extra });
  assert.equal(reviewView({ status: "active" }, true), null);
  assert.deepEqual(reviewView(flagged(), true), { approvedByOrchestrator: true, endorsePressed: true, endorsed: false, explainPending: false });
  assert.deepEqual(reviewView(flagged(), false), { approvedByOrchestrator: false, endorsePressed: false, endorsed: false, explainPending: false });
  assert.equal(reviewView(flagged({ status: "proposed" }), true).endorsePressed, false, "not approved yet");
  assert.equal(reviewView(flagged({ current: { decidedAs: "team lead" } }), true).approvedByOrchestrator, false);
  assert.equal(reviewView(flagged({}, { endorsedAt: 9 }), false).endorsePressed, true);
  assert.equal(inReviewSection(flagged(), false), true);
  assert.equal(inReviewSection(flagged({}, { endorsedAt: 9 }), false), false, "with no orchestrator, endorsed decisions leave the review list");
  assert.equal(inReviewSection(flagged({}, { endorsedAt: 9 }), true), true, "with one, they stay as the record");
  assert.equal(inReviewSection(flagged({ status: "retired" }), true), false);
  assert.equal(inReviewSection({ status: "active", review: null }, true), false);
});

test("an unanswered question says who may answer it: no countdown without an orchestrator or on a hard stop", async () => {
  const { waitingNote } = await import("../web/channel-questions.js");
  const q = { askedAt: 0, requiresHuman: false };
  assert.equal(waitingNote(q, true, 60000), "Working answer eligible in 9 min");
  assert.equal(waitingNote(q, true, 600000), "Ten-minute waiting period elapsed");
  assert.equal(waitingNote(q, false, 60000), "", "with no orchestrator nobody gives a working answer");
  assert.match(waitingNote({ ...q, requiresHuman: true }, true, 60000), /Only you can answer this/);
});

test("when new wording takes effect, an endorsed decision goes back to the human for review", (t) => {
  const { c, id, alice, bob, charlie } = team(t);
  let d = c.decisions.create(id, bob, agreement);
  const act = (actor, action, extra = {}) => d = c.decisions.update(id, d.id, actor, { version: d.version, action, ...extra });
  act(alice, "agree"); act(charlie, "agree");
  act(charlie, "flag", { reason: "Picks the database" });
  act(null, "endorse");
  act(bob, "propose", { title: "Storage", text: "Use SQLite in WAL mode.", reason: "Readers during writes" });
  assert.ok(d.review.endorsedAt, "a proposal alone changes nothing in force");
  act(alice, "agree"); act(charlie, "agree");
  assert.equal(d.current.text, "Use SQLite in WAL mode.");
  assert.equal(d.review.endorsedAt, null);
  assert.equal(inReviewSection(d, false), true);
});

test("the team lead is told how to shape the project, with the human as co-lead only when there is no orchestrator", async () => {
  const { teamLeadDuty, teamLeadReminder, teamLeadInstructions } = await import("../src/channel-team-lead.js");
  for (const orchestrator of [true, false]) {
    const duty = teamLeadDuty(orchestrator);
    assert.match(duty, /record that as a decision named "Project shape"/);
    assert.match(duty, /Run one milestone at a time/);
    assert.match(duty, /a verify task must check its "done when" and pass/);
    assert.match(duty, /fix.*recheck/i);
    assert.match(duty, /Flag important decisions|flag them for the human's review/);
    assert.match(duty, /Keep key documents to the canonical references/);
    assert.match(teamLeadReminder(orchestrator), /flag important decisions/i);
  }
  assert.match(teamLeadDuty(true), /answer with the decision's explain action/);
  assert.match(teamLeadDuty(true), /Your milestone changes take effect at once/);
  assert.match(teamLeadDuty(false), /the human is your co-lead/);
  assert.match(teamLeadDuty(false), /Your milestone changes are tentative/);
  assert.match(teamLeadDuty(false), /Nobody gives working answers here/);
  assert.doesNotMatch(teamLeadDuty(true), /tentative/);
  assert.match(teamLeadInstructions, /shapes the project/);
});

test("a flagged decision doesn't land on the human while the team's orchestrator is coming back", () => {
  const decisions = [{ id: "d1", status: "active", review: { flaggedAt: 1 } }];
  const seats = [{ id: "lead", leadKind: "orchestrator" }, { id: "s2" }];
  const base = { channel: { id: "c", orchestratorId: null }, teamLeadId: null, seats, decisions, questions: [], milestones: [], tasks: [] };
  const back = (outcome) => needsYou({ ...base, operation: { kind: "continue", seats: [{ seatId: "lead", outcome }, { seatId: "s2", outcome: "checking" }] } });
  assert.equal(back("checking").total, 0);
  assert.equal(back("needs_attention").total, 0);
  assert.equal(needsYou({ ...base, channel: { ...base.channel, stoppedAt: 5 } }).total, 0);
  // If the orchestrator can't come back, the human leads and sees the review.
  assert.equal(back("failed").total, 1);
  // A team with no orchestrator seat: the human leads as before.
  assert.equal(needsYou({ ...base, seats: [{ id: "s2" }] }).total, 1);
});
