import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Channels } from "../src/channels.js";
import { ChannelQuestions } from "../src/channel-questions.js";
import { answerLabel, questionActivity } from "../web/channel-questions.js";

function setup(t) {
  let now = 1000;
  const dir = mkdtempSync(join(tmpdir(), "council-questions-"));
  const c = new Channels(dir, { now: () => now, identityResolver: { resolve: () => ({}) } });
  t.after(() => { c.close(); rmSync(dir, { recursive: true, force: true }); });
  const { id } = c.create({ title: "Work" }).channel;
  const joinMember = (name) => c.join(id, { invite: c.channel(id).invite, engine: "codex", name, sessionName: name }).self;
  const asker = joinMember("Alice"), other = joinMember("Bob");
  const questions = new ChannelQuestions(c);
  const inputs = { title: "Budget", prompt: "Which limit applies?", options: [{ key: "a", text: "10 per run" }] };
  const ask = (fields = {}) => questions.create(id, asker, { ...inputs, ...fields });
  const update = (q, agent, action, fields = {}) => questions.update(id, q.id, agent, { version: q.version, action, ...fields });
  return { c, id, asker, other, ask, update, questions, advance: (ms) => { now += ms; } };
}

test("questions accept written answers, simple choices, and Other with an explanation", (t) => {
  const { ask, update } = setup(t);
  const open = ask({ prompt: "What should the budget cover?", options: undefined });
  assert.deepEqual(open.options, []);
  assert.throws(() => update(open, null, "answer", {}), /Enter your answer/);
  const written = update(open, null, "answer", { text: "Travel and lodging" });
  assert.equal(written.answer.optionKey, null);
  assert.equal(written.answer.text, "Travel and lodging");
  const options = [{ key: "a", text: "Travel" }, { key: "b", text: "Other" }];
  assert.equal(update(ask({ options }), null, "answer", { optionKey: "a" }).answer.optionText, "Travel");
  const custom = ask({ options });
  assert.throws(() => update(custom, null, "answer", { optionKey: "b" }), /Enter your answer/);
  const answered = update(custom, null, "answer", { optionKey: "b", text: "Meals" });
  assert.equal(answered.answer.optionKey, "b");
  assert.equal(answered.answer.text, "Meals");
});

test("only the current orchestrator may give a working answer at ten minutes; human has final authority", (t) => {
  const { c, id, asker, other, ask, update, advance } = setup(t);
  const q = ask();
  c.orchestrator(id, asker.id);
  advance(599999);
  assert.throws(() => update(q, asker, "orchestrator_answer", { text: "Wait" }), { status: 409, message: /1 second/ });
  c.orchestrator(id, other.id);
  advance(1);
  assert.throws(() => update(q, asker, "orchestrator_answer", { text: "Wait" }), { status: 403 });
  assert.throws(() => update(q, other, "answer", { text: "Wait" }), { status: 403 });
  const working = update(q, other, "orchestrator_answer", { optionKey: "a" });
  assert.equal(working.status, "orchestrator_answered");
  assert.equal(working.answer.questionVersion, 1);
  assert.equal(working.answer.optionText, "10 per run");
  assert.throws(() => update(q, null, "answer", { text: "Concurrent" }), { status: 409 });
  const final = update(working, null, "countermand", { text: "20 per run" });
  assert.equal(final.status, "human_answered");
  assert.deepEqual(final.history[0].answer, working.answer);
  assert.equal(c.history(id, null).events.at(-1).type, "question.countermanded");
  assert.throws(() => update(final, other, "orchestrator_answer", { text: "Override" }), { status: 409 });
  assert.equal(update(final, null, "answer", { text: "Clarified" }).history[1].answer.text, "20 per run");
});

test("the human can endorse a working answer: it becomes final, and no agent is woken or alerted", (t) => {
  const { c, id, asker, other, ask, update, advance } = setup(t);
  const regs = [asker, other].map((a) => [a, c.notifications.register(a, { engine: "codex", sessionId: a.sessionName })]);
  const q = ask();
  assert.throws(() => update(q, null, "endorse"), { status: 409, message: /No working answer to endorse/ });
  c.orchestrator(id, other.id);
  advance(600000);
  const working = update(q, other, "orchestrator_answer", { optionKey: "a", text: "Cheapest" });
  for (const [a, reg] of regs) c.notifications.read(a, reg.connectionId);
  assert.throws(() => update(working, asker, "endorse"), { status: 403 });
  assert.throws(() => update(working, other, "endorse"), { status: 403 });
  const events = []; c.on("event", (e) => events.push(e));
  const endorsed = update(working, null, "endorse");
  assert.equal(endorsed.status, "human_answered");
  assert.equal(endorsed.version, working.version + 1);
  assert.deepEqual({ ...endorsed.answer, endorsedAt: undefined }, { ...working.answer, endorsedAt: undefined });
  assert.equal(endorsed.answer.endorsedAt, 1000 + 600000);
  assert.deepEqual(endorsed.history, working.history, "the working answer stays the answer");
  assert.deepEqual(events.map((e) => [e.type, e.recipientId]), [["question.endorsed", "human"]]);
  for (const [a, reg] of regs) {
    assert.equal(c.notifications.read(a, reg.connectionId).alerts.some((x) => x.id === events[0].id), false, `${a.name} is not alerted`);
    assert.equal(c.history(id, a).events.some((e) => e.type === "question.endorsed"), false);
  }
  assert.ok(c.history(id, null).events.some((e) => e.type === "question.endorsed"), "the human sees it");
  assert.throws(() => update(endorsed, null, "endorse"), { status: 409 });
  // The human can still change it afterwards.
  assert.equal(update(endorsed, null, "answer", { text: "Actually 5" }).history.at(-1).answer.endorsedAt, 1000 + 600000);
});

test("revised wording gets a new version and waiting period; outdated options cannot be answered", (t) => {
  const { c, id, asker, other, ask, update, advance } = setup(t);
  const q = ask();
  advance(600000);
  assert.throws(() => update(q, other, "edit", { prompt: "Changed" }), { status: 403 });
  const revised = update(q, asker, "edit", { options: [{ key: "b", text: "5 total" }] });
  assert.deepEqual(revised.history[0].options, q.options);
  c.orchestrator(id, other.id);
  assert.throws(() => update(revised, other, "orchestrator_answer", { optionKey: "b" }), { status: 409 });
  assert.throws(() => update(q, null, "answer", { optionKey: "a" }), { status: 409 });
  assert.throws(() => update(revised, null, "answer", { optionKey: "a" }), { status: 400 });
  const answer = update(revised, null, "answer", { optionKey: "b", text: "Use staging" }).answer;
  assert.equal(answer.optionText, "5 total");
  assert.equal(answer.text, "Use staging");
});

test("questions are scoped, linked to real tasks, and immutable after withdrawal or channel end", (t) => {
  const { c, id, asker, other, questions, ask, update } = setup(t);
  assert.throws(() => ask({ blocksTaskIds: ["missing"] }), { status: 404 });
  assert.throws(() => ask({ options: [{ key: "a", text: "Yes" }, { key: "a", text: "No" }] }), { status: 400 });
  const task = c.tasks.create(id, asker, { title: "Run test" });
  const q = ask({ blocksTaskIds: [task.id] });
  assert.equal(q.id, "Q-1");
  assert.deepEqual(q.blocksTaskIds, [task.id]);
  const another = c.create({ title: "Other channel" }).channel.id;
  assert.throws(() => questions.get(another, q.id), { status: 404 });
  assert.throws(() => questions.create(another, other, { prompt: "Cross-channel?" }), { status: 404 });
  assert.equal(questions.create(another, null, { title: "Check", prompt: "Ready?" }).id, "Q-1");
  const withdrawn = update(q, asker, "withdraw");
  assert.throws(() => update(withdrawn, null, "answer", { text: "No" }), { status: 409 });
  assert.equal(ask().id, "Q-2");
  c.end(id);
  assert.throws(() => ask(), { status: 409 });
  assert.equal(questions.list(id).length, 2);
});

test("the deadline wakes only the active orchestrator once per version, including across restart", (t) => {
  const { c, id, asker, other, ask, update, advance, questions } = setup(t);
  const reminders = [];
  c.on("event", (event) => { if (event.type === "question.working_answer_due") reminders.push(event); });
  const q = ask();
  c.orchestrator(id, other.id);
  advance(599999);
  questions.tick();
  assert.equal(reminders.length, 0);
  advance(1);
  questions.tick();
  const restarted = new ChannelQuestions(c);
  restarted.tick();
  assert.equal(reminders.length, 1);
  assert.equal(reminders[0].recipientId, other.id);
  assert.equal(reminders[0].payload.question.version, q.version);
  assert.ok(!c.history(id, asker).events.some((e) => e.id === reminders[0].id));
  const edited = update(q, asker, "edit", { prompt: "New options?" });
  c.orchestrator(id, null);
  advance(600000);
  restarted.tick();
  assert.equal(reminders.length, 1);
  c.orchestrator(id, asker.id);
  c.pause(id, true);
  restarted.tick();
  assert.equal(reminders.length, 1);
  c.pause(id, false);
  restarted.tick();
  assert.equal(reminders.length, 2);
  assert.equal(reminders[1].recipientId, asker.id);
  assert.equal(reminders[1].payload.question.version, edited.version);
});

test("answered, withdrawn and ended questions never trigger deadline notifications", (t) => {
  const { c, id, asker, ask, update, advance, questions } = setup(t);
  c.orchestrator(id, asker.id);
  update(ask(), null, "answer", { text: "Approved" });
  update(ask(), asker, "withdraw");
  advance(600000);
  questions.tick();
  ask();
  c.end(id);
  advance(600000);
  questions.tick();
  assert.equal(c.get("SELECT COUNT(*) n FROM channel_events WHERE type='question.working_answer_due'").n, 0);
  questions.start();
  assert.equal(questions.timer.hasRef(), false);
  questions.close();
  assert.equal(questions.timer, null);
});

test("Activity says plainly what happened to a question, with the answer", () => {
  const base = { id: "Q-1", title: "Budget", requiresHuman: false, answer: null };
  const human = { ...base, answer: { role: "human", optionKey: "a", optionText: "10 per run", text: "for now" } };
  const working = { ...base, answer: { role: "orchestrator", optionKey: null, optionText: null, text: "20 per run" } };
  assert.equal(questionActivity("question.created", { ...base, requiresHuman: true }, "Alice"), 'Alice asked Q-1 "Budget" (needs your answer)');
  assert.equal(questionActivity("question.answered", human, "Human"), 'Human answered Q-1 "Budget": a) 10 per run — for now');
  assert.equal(questionActivity("question.answered", working, "Orchestrator"), 'Orchestrator gave a working answer to Q-1 "Budget": 20 per run');
  assert.equal(questionActivity("question.countermanded", human, "Human"), 'Human replaced the orchestrator\'s working answer to Q-1 "Budget": a) 10 per run — for now');
  assert.equal(questionActivity("question.endorsed", working, "Human"), 'Human endorsed the orchestrator\'s working answer to Q-1 "Budget": 20 per run');
  assert.equal(questionActivity("question.working_answer_due", base, "Agent"), 'Q-1 "Budget" has waited 10 minutes; the orchestrator may now give a working answer');
  assert.equal(questionActivity("question.withdrawn", base, "Bob"), 'Bob withdrew Q-1 "Budget"');
  const long = questionActivity("question.answered", { ...base, answer: { role: "human", text: "x".repeat(500) } }, "Human");
  assert.ok(long.endsWith("…") && long.length < 360, "a long answer is shortened");
  assert.equal(answerLabel(human.answer), "Your answer");
  assert.equal(answerLabel(working.answer), "Orchestrator's working answer");
  assert.equal(answerLabel({ ...working.answer, endorsedAt: 5 }), "Orchestrator's answer · endorsed by you");
});

test("a question only the Human can answer, still unanswered, is pinned above the message box", async () => {
  const { pinnedQuestions } = await import("../web/channel-questions.js");
  const q = (id, status, requiresHuman) => ({ id, status, requiresHuman });
  const questions = [q("Q-1", "unanswered", true), q("Q-2", "unanswered", false), q("Q-3", "human_answered", true), q("Q-4", "withdrawn", true)];
  assert.deepEqual(pinnedQuestions(questions, false).map((x) => x.id), ["Q-1"]);
  assert.deepEqual(pinnedQuestions(questions, true), [], "an ended or archived channel takes no answers");
  assert.deepEqual(pinnedQuestions(undefined, false), []);
});

test("a question shows when it was asked, reworded and answered", async () => {
  const { questionTimes } = await import("../web/channel-questions.js");
  const fmt = (ms) => `t${ms}`;
  assert.equal(questionTimes({ askedAt: 1, history: [] }, fmt), "Asked t1");
  assert.equal(questionTimes({ askedAt: 5, history: [{ askedAt: 1, revisedAt: 5 }], answer: { answeredAt: 9 } }, fmt), "Asked t1 · reworded t5 · answered t9");
});

test("a pinned card is rebuilt only when its own question changes, so drafts in the others survive", async () => {
  const { pinnedChanges } = await import("../web/channel-questions.js");
  const shown = new Map([["Q-1", 1], ["Q-2", 1], ["Q-3", 2]]);
  const items = [{ id: "Q-1", version: 1 }, { id: "Q-3", version: 3 }, { id: "Q-4", version: 1 }];
  assert.deepEqual(pinnedChanges(shown, items), { keep: ["Q-1"], build: ["Q-3", "Q-4"], remove: ["Q-2", "Q-3"] });
  assert.deepEqual(pinnedChanges(new Map(), items).keep, []);
});
