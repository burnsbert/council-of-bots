import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Channels, channelPauseText, channelResumeText } from "../src/channels.js";
import { checkpoint, recordCheck } from "../src/work-control.js";
import { workBrief } from "../src/work-brief.js";
import { initialContext } from "../src/channel-access.js";
import { promptPage, promptState } from "../src/work-context.js";
import { teamLeadDuty } from "../src/channel-team-lead.js";
import { assigneeLabel } from "../web/channel-tasks.js";
import { wakesOrchestrator } from "../src/channel-event-types.js";

function fixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), "council-brief-"));
  let now = Date.UTC(2026, 3, 15, 12);
  const create = () => new Channels(root, { now: () => now, identityResolver: { resolve: () => ({}) } });
  let c = create();
  t.after(() => {
    c.close();
    rmSync(root, { recursive: true, force: true });
  });
  const id = c.create({ title: "Ship export", purpose: "The CSV opens in a spreadsheet.", projectPath: root, ...options }).channel.id;
  const member = (name) => c.join(id, { name, engine: "codex", sessionName: "private-session-" + name, invite: c.channel(id).invite });
  const update = (key, agent, action, body = {}) =>
    c.tasks.update(id, key, agent, { action, version: c.tasks.get(id, key).version, ...body });
  const add = (key, props = {}) => c.tasks.create(id, null, { id: key, title: key + " deliverable", ...props });
  return {
    root, id, c, add, member, update,
    advance(ms) { now += ms; },
    reopen() { c.close(); c = create(); return c; },
  };
}

test("leads see live model, thinking level, roles and workload even after a context reset, without restricting assignments", (t) => {
  const { c, id, member, update } = fixture(t);
  const lead = member("Pat").self, builder = member("Sam").self, other = member("Eve").self;
  c.orchestrator(id, lead.id);
  c.setOrchestrationOnly(id, true);
  c.setRoles(id, lead, builder.id, ["Builder", "Design"]);
  c.updateIdentity(id, builder.id, { model: "fixture-model", effort: "high" });
  c.tasks.create(id, lead, { id: "QA", kind: "verify", title: "Verify import", assigneeId: builder.id });
  update("QA", builder, "accept");
  const brief = workBrief(c, id, lead), entry = brief.team.find((m) => m.id === builder.id);
  assert.match(brief.text, /model, thinking level.*workload.*roles/);
  assert.match(teamLeadDuty(true), /assign work outside those roles/);
  assert.equal(brief.team.find((m) => m.id === lead.id).coordinationOnly, true);
  assert.equal(entry.model, "fixture-model");
  assert.equal(entry.effort, "high");
  assert.equal(entry.openAssignments, 1);
  assert.deepEqual(entry.roles, ["Builder", "Design"]);
  assert.equal(assigneeLabel(entry), "Sam · Builder, Design · fixture-model · high");
  assert.equal(c.tasks.get(id, "QA").status, "in_progress");
  assert.equal(brief.team.find((m) => m.id === other.id).model, null);
  assert.equal(workBrief(c, id, builder).team, undefined);
  assert.ok(!JSON.stringify(brief.team).includes("private-session"));
  const state = c.snapshot(id, lead);
  assert.deepEqual(promptState(c, id, lead, state, null, true).agents, brief.team);
  const trimmed = initialContext({ ...state, tasks: [{ title: "x".repeat(25000) }] });
  assert.equal(trimmed.agents.find((m) => m.id === builder.id).effort, "high");
  c.leave(id, other.id);
  c.setRoles(id, null, builder.id, []);
  c.updateIdentity(id, builder.id, { model: "new-model", effort: "medium" });
  const current = workBrief(c, id, lead).team;
  assert.equal(current.length, 2);
  assert.equal(assigneeLabel(current.find((m) => m.id === builder.id)), "Sam · new-model · medium");
});

test("large terminal claims and managed pages preserve credentials, ownership instructions and exact progress", () => {
  const claim = { sessionAccess: { accessFile: "session.json" }, readUrl: "read", self: { id: "lead", instructions: "Own QA", grant: { periodId: "p", grantVersion: 2 } },
    channel: { id: "c", title: "Title" }, agents: [{ name: "Ada", id: "lead" }], workGuidance: "Read", tasks: [] };
  assert.equal(initialContext(claim), claim);
  const small = initialContext({ ...claim, tasks: [{ title: "x".repeat(25000) }] });
  assert.deepEqual(small.self, claim.self);
  assert.deepEqual(small.sessionAccess, claim.sessionAccess);
  assert.equal(small.readUrl, "read");
  assert.match(small.context, /work-brief/);
  assert.equal(small.tasks, undefined);
  const first = { id: 1, text: "x".repeat(30000) };
  const page = { events: [first, { id: 3 }, { id: 5 }], cursor: 10, hasMore: false };
  assert.deepEqual(promptPage(page), { events: [first], cursor: 1, hasMore: true });
  assert.deepEqual(promptPage(page, 40000), page);
  const event = { type: "work.check-end", authorId: "alice", payload: { notifyAgentIds: ["bob"] } };
  assert.equal(wakesOrchestrator(event, "bob"), true);
  assert.equal(wakesOrchestrator(event, "alice"), false);
  assert.equal(wakesOrchestrator(event, "carol"), false);
});

test("a focused brief preserves acceptance criteria and respects a final handoff until new directions arrive", (t) => {
  const purpose = "Offline reading. ".repeat(40) + "All annotations survive reconnect.";
  const { c, id, member, add, update } = fixture(t, { purpose });
  const joined = member("Lead"), lead = joined.self;
  for (const hint of ["/tasks/TASK_ID", "implemented", "agreement", "reason", "160", "channel_period_check"])
    assert.ok(joined.workGuidance.includes(hint), hint);
  assert.ok(workBrief(c, id, lead).text.includes(purpose));
  add("BUILD", { assigneeId: lead.id });
  update("BUILD", lead, "accept");
  update("BUILD", lead, "complete", { delivery: "implemented", evidence: "14 tests" });
  checkpoint(c, id, lead, { after: 0, summary: "Integrated", next: "Stop here. No further work." });
  c.status(id, lead.id, { work: "All done", phase: "done" });
  for (const actor of [null, lead]) assert.match(workBrief(c, id, actor).next, /Stop here/);
  c.message(id, null, { text: "Also add export" });
  assert.doesNotMatch(workBrief(c, id, lead).next, /Stop here/);
});

test("continuing without the invited team frees the lead role for a new membership without reviving old grants", (t) => {
  let { c, id, member, reopen } = fixture(t);
  const lead = member("Leo").self;
  c.orchestrator(id, lead.id);
  const oldSeat = c.seats.seatId(lead.id);
  const purpose = "New request. ".repeat(29) + "Only work on the importer.";
  const periodId = c.periods.currentId(id);
  checkpoint(c, id, lead, { after: 0, summary: "Delivered", next: "Stop here." });
  c.periods.stop(id, { periodId }, true);
  c.periods.continue(id, { stoppedPeriodId: periodId, requestId: "again", seatIds: [], focus: purpose });
  assert.equal(c.list()[0].agentCount, 0);
  assert.throws(() => c.orchestrator(id, lead.id), /joined this work session/);
  const incoming = member("Wren").self;
  c = reopen();
  assert.equal(c.agent(id, lead.id).slot, null);
  c.run("UPDATE agents SET slot=3 WHERE id=?", lead.id); // older builds filled vacant slots on startup
  c.orchestrator(id, incoming.id);
  assert.equal(c.list()[0].agentCount, 1);
  assert.equal(c.agent(id, incoming.id).name, "Orchestrator");
  assert.equal(c.channel(id).orchestratorId, incoming.id);
  assert.notEqual(c.agent(id, lead.id).name, "Orchestrator");
  assert.equal(c.seats.get(id, oldSeat).name, c.agent(id, lead.id).name);
  assert.equal(c.periods.grant(id, lead.id), null);
  const brief = workBrief(c, id, incoming);
  assert.ok(brief.text.includes(purpose));
  assert.doesNotMatch(brief.next, /Stop here/);
  assert.match(brief.text, /earlier session/);
});

test("the handoff excludes direct messages and private settings and has no receipt or read effects", (t) => {
  const { c, id, member } = fixture(t);
  const alice = member("Alice"), bob = member("Bob");
  c.orchestrator(id, alice.self.id);
  c.run("UPDATE channels SET orchestratorGuidance='private-instructions' WHERE id=?", id);
  c.run("UPDATE channel_seats SET instructions='private-seat' WHERE channelId=?", id);
  const publicEvent = c.message(id, null, { text: "Keep the BOM." });
  c.message(id, null, { text: "private-human", to: alice.self.id });
  c.message(id, bob.self, { text: "private-reply", to: "human" });
  c.message(id, alice.self, { text: "private-agent", to: bob.self.id });
  c.pause(id, true);
  assert.equal(workBrief(c, id, bob.self).state, "paused");
  assert.match(workBrief(c, id).next, /unpause/);
  c.pause(id, false);
  const first = checkpoint(c, id, null, { after: 0, summary: "discarded note", next: "Old next" });
  const saved = checkpoint(c, id, alice.self, {
    after: first.id, summary: "Branch export clean", next: "Smoke test", risks: "Older readers",
  });
  const before = c.get("SELECT total_changes() AS n").n;
  for (const who of [null, alice.self, bob.self]) {
    const brief = workBrief(c, id, who);
    const raw = JSON.stringify(brief);
    assert.equal(brief.throughEventId, saved.id);
    assert.equal(brief.checkpoint.eventId, saved.id);
    assert.equal(brief.checkpoint.author, c.agent(id, alice.self.id).name);
    assert.equal(brief.checkpoint.at, saved.createdAt);
    assert.match(brief.text, /Branch export clean.*Smoke test.*Older readers/s);
    assert.match(brief.text, new RegExp("Human broadcast #" + publicEvent.id + ".*Keep the BOM"));
    assert.doesNotMatch(raw, /private-|discarded note|Old next|secretHash/);
    for (const secret of [alice.token, bob.token, c.channel(id).invite, channelPauseText, channelResumeText]) assert.ok(!raw.includes(secret));
    assert.equal("insights" in brief, !who);
  }
  assert.equal(c.get("SELECT total_changes() AS n").n, before);
  const other = c.create({ title: "Unrelated" }).channel.id;
  assert.throws(() => workBrief(c, other, alice.self), /Agent not found/);
});

test("next steps respect unaccepted ownership, blocked scopes, dependencies and an incoming handoff", (t) => {
  const { c, id, member, add, update } = fixture(t);
  const lead = member("Lead").self, bob = member("Bob").self, dawn = member("Dawn").self;
  c.orchestrator(id, lead.id);
  add("ENC", { assigneeId: bob.id, writeScopes: ["src/csv"] });
  add("OPEN", { assigneeId: dawn.id, dependsOn: ["ENC"], writeScopes: ["src/csv/test.js"] });
  assert.match(workBrief(c, id, lead).next, /acceptance of ENC by Bob/);
  assert.match(workBrief(c, id, bob).next, /ENC and accept or decline/);
  update("ENC", bob, "accept");
  assert.match(workBrief(c, id, bob).next, /Continue ENC/);
  const waiting = workBrief(c, id, dawn);
  assert.match(waiting.next, /Wait.*OPEN.*ENC/);
  assert.match(waiting.text, /ENC.*Bob.*holds src\/csv/);
  update("ENC", bob, "block", { note: "Collect a failing sample" });
  assert.match(workBrief(c, id, lead).next, /Bob unblock ENC.*failing sample/);
  update("ENC", bob, "handoff", { to: dawn.id, note: "Try the Japanese case" });
  const offered = workBrief(c, id, dawn);
  assert.match(offered.next, /ENC.*Bob remains responsible/);
  assert.match(offered.text, /ENC · Bob · offered to you.*Japanese case/);
  assert.match(workBrief(c, id, bob).next, /Keep ownership of ENC/);
  update("ENC", dawn, "accept_handoff");
  assert.match(workBrief(c, id, dawn).next, /Continue ENC/);
  update("ENC", dawn, "complete", { delivery: "committed", evidence: "c52b and two fixtures" });
  assert.match(workBrief(c, id, dawn).next, /OPEN and accept/);
  assert.match(workBrief(c, id, bob).text, /ENC · committed.*c52b/);
  c.leave(id, dawn.id);
  assert.match(workBrief(c, id).next, /reassign OPEN.*Dawn.*no active grant/);
});

test("the oldest worker waits for a staged orchestrator and a coordinating lead delegates old work", (t) => {
  const { c, id, root, member, add } = fixture(t);
  const worker = member("Worker").self;
  const seat = c.seats.create(id, { name: "Captain", engine: "codex", requestedCwd: root });
  c.lead.set(id, seat.id, { leadKind: "orchestrator", version: seat.version });
  add("OPEN");
  assert.equal(c.teamLeadId(id), worker.id);
  assert.match(workBrief(c, id, worker).next, /Wait for the orchestrator/);
  add("FIRST", { assigneeId: worker.id });
  c.orchestrator(id, worker.id);
  c.setOrchestrationOnly(id, true);
  assert.match(workBrief(c, id, worker).next, /Delegate FIRST/);
});

test("current decisions, blocking questions, delivery evidence and missing key files survive a restart", (t) => {
  const { c, id, member, add, root, reopen } = fixture(t);
  const user = member("Writer").self;
  add("DOC", { title: "Write a format guide", assigneeId: user.id });
  const decree = c.decisions.create(id, null, { kind: "decree", title: "Encoding", text: "Use Latin-1", reason: "Legacy" });
  c.decisions.update(id, decree.id, null, { action: "revise", version: decree.version, title: "Encoding", text: "Use UTF-8", reason: "Excel" });
  const q = c.questions.create(id, user, { title: "BOM?", prompt: "Choose a marker", options: [{ key: "a", text: "Yes" }], requiresHuman: true, blocksTaskIds: ["DOC"] });
  assert.match(workBrief(c, id).next, /Answer Q-1 for DOC/);
  assert.match(workBrief(c, id, user).next, /Wait for the human on Q-1 for DOC/);
  c.questions.update(id, q.id, null, { action: "answer", version: q.version, optionKey: "a", text: "Windows only" });
  const path = join(root, "guide.md");
  writeFileSync(path, "Private file content");
  const file = c.files.register(id, null, { path });
  c.files.update(id, null, file.id, { action: "set_key" });
  rmSync(path);
  const next = reopen();
  const brief = workBrief(next, id, user);
  assert.match(brief.text, /human answer · BOM\? · Yes Windows only/);
  assert.match(brief.text, /decree · Encoding · Use UTF-8/);
  assert.match(brief.text, /Missing · guide.md/);
  assert.doesNotMatch(brief.text, /Use Latin-1|Private file content/);
  assert.ok(!brief.text.includes(root));
});

test("session totals include wrap-up actions, exclude downtime and other channels, and attribute overrides to the owner", (t) => {
  const { c, id, member, add, update, advance } = fixture(t);
  const alice = member("Alice").self, bob = member("Bob").self;
  const periodId = alice.grant.periodId, other = c.create({ title: "Noise" }).channel.id;
  add("BUILD", { assigneeId: alice.id });
  update("BUILD", alice, "accept");
  c.message(id, bob, { text: "private-bob", to: alice.id });
  c.message(other, null, { text: "Other channel" });
  advance(60_000);
  c.periods.stop(id, { periodId });
  assert.equal(workBrief(c, id).state, "stopping");
  assert.equal(workBrief(c, id).insights.project.missingNotes, 0);
  update("BUILD", null, "complete", { delivery: "implemented", evidence: "Ready for QA" });
  c.periods.wrapUp(id, alice, { ...alice.grant, submissionId: "alice", nextStep: "Test the importer", suggestion: "Do not echo retro answers" });
  advance(20_000);
  c.periods.stop(id, { periodId }, true);
  const stopped = workBrief(c, id);
  assert.equal(stopped.state, "stopped");
  assert.match(stopped.text, /Test the importer/);
  assert.match(stopped.text, /Bob · No handoff notes/);
  assert.doesNotMatch(stopped.text, /echo retro answers/);
  advance(10_000_000);
  c.message(id, null, { text: "Add import", to: bob.id });
  const continued = c.periods.continue(id, { stoppedPeriodId: periodId, requestId: "next", seatIds: [], focus: "Check old spreadsheets" });
  assert.match(workBrief(c, id, alice).next, /no active work grant/);
  update("BUILD", null, "reopen", { note: "More tests" });
  advance(40_000);
  const current = workBrief(c, id);
  assert.equal(current.insights.selectedId, continued.periodId);
  assert.match(current.text, /Session focus · Check old spreadsheets/);
  assert.equal(current.insights.periods[0].reopened, 1);
  assert.equal(current.insights.periods[0].completed, 0);
  assert.equal(current.insights.periods[0].messages, 0);
  assert.equal(current.insights.project.messages, 2);
  assert.equal(current.insights.project.elapsedMs, 120_000);
  const historical = workBrief(c, id, null, { periodId });
  assert.equal(historical.text, current.text, "a historical selection must not turn back the live handoff");
  const prior = historical.insights.periods[1];
  assert.equal(prior.completed, 1);
  assert.equal(prior.elapsedMs, 80_000);
  assert.equal(prior.messages, 1);
  assert.equal(prior.missingNotes, 1);
  assert.deepEqual(historical.insights.members.map((m) => [m.name, m.completed, m.messages]), [["Alice", 1, 0], ["Bob", 0, 1]]);
  assert.ok(historical.insights.signals.some((s) => s.title === "Incomplete handoff"));
  assert.throws(() => workBrief(c, id, null, { periodId: c.periods.currentId(other) }), /not found in this channel/);
  c.end(id);
  assert.equal(workBrief(c, id).state, "finished");
});

test("evidence-based diagnostics distinguish repeated coverage, stale and failed checks, rework and linked answer delay", (t) => {
  const { c, id, member, add, update, advance } = fixture(t);
  const worker = member("Worker").self;
  add("BUILD", { kind: "build" });
  update("BUILD", worker, "accept");
  update("BUILD", worker, "block", { note: "Need the locale" });
  const q = c.questions.create(id, worker, { title: "Locale", prompt: "For which language?", blocksTaskIds: ["BUILD"] });
  advance(15 * 60_000);
  c.questions.update(id, q.id, null, { action: "answer", version: q.version, text: "Japanese" });
  update("BUILD", worker, "complete", { evidence: "Locale fixture", delivery: "implemented" });
  for (const key of ["FAIL", "QA", "QA-2"]) {
    add(key, { kind: "verify", covers: ["BUILD"] });
    update(key, worker, "accept");
    update(key, worker, "complete", { evidence: key + " assertion", outcome: key === "FAIL" ? "fail" : "pass" });
  }
  update("BUILD", null, "reopen", { note: "Fix headers" });
  const brief = workBrief(c, id);
  assert.match(brief.text, /QA-2 · OUTDATED · pass for BUILD/);
  const { signals, project } = brief.insights;
  assert.equal(project.completed, 4);
  assert.equal(project.reopened, 1);
  assert.equal(project.failedChecks, 1);
  assert.equal(project.blocked, 1);
  assert.equal(project.questions, 1);
  assert.equal(project.answered, 1);
  assert.ok(signals.some((s) => s.detail.includes("15 min elapsed")));
  assert.ok(signals.some((s) => s.detail.includes("FAIL assertion")));
  assert.ok(signals.some((s) => s.detail.includes("Fix headers")));
  assert.ok(signals.some((s) => s.detail.includes("Need the locale")));
  const repeated = signals.find((s) => s.title.startsWith("Two passes"));
  assert.deepEqual(repeated.taskIds, ["QA", "QA-2"]);
  assert.deepEqual(repeated.eventIds.map((eventId) => JSON.parse(c.get("SELECT payload FROM channel_events WHERE id=?", eventId).payload).task.id), repeated.taskIds);
});

test("check receipts and same-revision retries stay separate from task completion counts", (t) => {
  const { c, id, member } = fixture(t);
  const worker = member("Tester").self;
  const run = { action: "start", name: "iOS smoke", resource: "simulator", revision: "sha1 / iOS 18" };
  const first = recordCheck(c, id, worker, run);
  const running = workBrief(c, id);
  assert.match(running.text, /Tester · simulator · iOS smoke/);
  assert.match(running.next, new RegExp("open check #" + first.runId));
  recordCheck(c, id, worker, { action: "finish", runId: first.runId, outcome: "fail", evidence: "Missing entitlement" });
  const next = recordCheck(c, id, worker, { ...run, repeatReason: "Retry with a fresh install" });
  const { project, signals } = workBrief(c, id).insights;
  assert.equal(project.checksStarted, 2);
  assert.equal(project.checksFailed, 1);
  assert.equal(project.failedChecks, 0);
  assert.equal(project.repeats, 1);
  assert.equal(project.completed, 0);
  assert.ok(signals.some((s) => s.detail.includes("Missing entitlement")));
  assert.deepEqual(signals.find((s) => s.detail.includes("fresh install")).eventIds, [first.runId, next.runId]);
});

test("the handoff caps very large fields without slicing emoji and keeps the reader's task ahead of a long queue", (t) => {
  const line = "🪶".repeat(400);
  const { c, id, add, member } = fixture(t, { purpose: line.repeat(12) });
  const lead = member("Lead").self, writer = member("Writer").self;
  c.orchestrator(id, lead.id);
  checkpoint(c, id, lead, { after: 0, summary: line, next: line, risks: line.slice(0, 600) });
  c.message(id, null, { text: line.repeat(60) });
  add("MINE", { assigneeId: writer.id, title: line.slice(0, 200), description: line });
  for (let i = 0; i < 16; i++) {
    add("PENDING-" + i, { title: line.slice(0, 200), writeScopes: [line.slice(0, 400)] });
    c.questions.create(id, writer, { title: line.slice(0, 200), prompt: line });
    c.decisions.create(id, null, { kind: "decree", title: line.slice(0, 200), text: line, reason: line });
  }
  const brief = workBrief(c, id, writer);
  assert.ok(brief.truncated);
  assert.ok(brief.text.isWellFormed());
  assert.ok(brief.text.length < 5600, brief.text.length);
  assert.match(brief.text, /Open work \(\+11 more\)\n• MINE/);
  assert.match(brief.text, /Decisions in force/);
  assert.equal(brief.insights, undefined);
});

test("the session picker can reach older sessions and return without losing project totals, even on a tied clock", (t) => {
  const { c, id } = fixture(t);
  const first = c.periods.currentId(id);
  for (let i = 0; i < 25; i++) {
    const periodId = c.periods.currentId(id);
    c.periods.stop(id, { periodId }, true);
    c.periods.continue(id, { stoppedPeriodId: periodId, requestId: String(i), seatIds: [] });
  }
  const newest = workBrief(c, id).insights;
  assert.equal(newest.periods.length, 24);
  assert.equal(newest.newerId, null);
  assert.equal(newest.project.periods, 26);
  const older = workBrief(c, id, null, { periodId: newest.olderId }).insights;
  assert.deepEqual(older.periods.map((p) => p.number), [2, 1]);
  assert.equal(older.selectedId, older.periods[0].id);
  assert.equal(older.periods.at(-1).id, first);
  assert.equal(older.olderId, null);
  assert.equal(older.newerId, newest.periods.at(-1).id);
  assert.deepEqual(older.project, newest.project);
});

test("a passing side check cannot hide a failed outcome, unfinished work or a pending recheck", (t) => {
  const { c, id, add, member, update } = fixture(t);
  const lead = member("Alice").self, b = member("Ben").self;
  c.orchestrator(id, lead.id);
  const m = c.milestones.create(id, null, { title: "Publish", outcome: "No data loss" });
  const act = action => c.milestones.update(id, m.id, lead, { action, version: c.milestones.get(id, m.id).version, evidence: "Verified" });
  act("start");
  add("Core", { milestoneId: m.id, assigneeId: b.id });
  add("Wait", { kind: "verify", covers: ["Core"], assigneeId: b.id });
  assert.throws(() => update("Wait", b, "accept"), /unfinished/);
  for (const key of ["Loss","Font"]) {
    add(key, { kind: "verify", milestoneId: m.id, assigneeId: b.id });
    update(key, b, "accept");
    update(key, b, "complete", { outcome: key === "Loss" ? "fail" : "pass", evidence: key });
  }
  assert.throws(() => act("complete"), /unfinished.*failed/);
  update("Core", b, "accept");
  update("Core", b, "complete", { delivery: "implemented", evidence: "New implementation" });
  assert.throws(() => act("complete"), /Loss is failed/);
  assert.throws(() => update("Loss", b, "recheck", { note: "Retry" }), {status: 403});
  const retry = update("Loss", lead, "recheck", { note: "Test after repair" });
  assert.equal(retry.rechecking.evidence, "Loss");
  assert.throws(() => update("Loss", lead, "cancel", { note: "Ignore" }), { status: 403 });
  assert.throws(() => act("complete"), /unfinished/);
  update("Loss", b, "accept");
  update("Loss", b, "complete", { outcome: "pass", evidence: "Round-trip verified" });
  assert.equal(act("complete").status, "done");
});

test("reports in the same minute stay distinct and count open questions at each stop", (t) => {
  const { c, id, advance } = fixture(t);
  const first = c.periods.currentId(id);
  const q = c.questions.create(id, null, { title: "Budget", prompt: "How much?" });
  c.periods.stop(id, { periodId: first, retro: true });
  advance(5000);
  c.periods.continue(id, { stoppedPeriodId: first, requestId: "next", seatIds: [] });
  assert.equal(c.reports.metrics(id, c.periods.currentId(id)).questions.open, 1);
  c.questions.update(id, q.id, null, { version: q.version, action: "withdraw" });
  c.periods.stop(id, { periodId: c.periods.currentId(id), retro: true });
  const records = c.all("SELECT * FROM channel_session_reports ORDER BY rowid");
  assert.equal(new Set(records.map(r => r.path)).size, 2);
  assert.equal(c.reports.write(id, first), records[0].path);
  assert.deepEqual(records.map(r => JSON.parse(r.metrics).questions.open), [1,0]);
});
