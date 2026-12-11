import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Channels } from "../src/channels.js";
import { startServer } from "../src/server.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-decisions-"));
  const c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  t.after(() => { c.close(); rmSync(root, { recursive: true, force: true }); });
  const id = c.create({ title: "Decisions" }).channel.id;
  const add = (name) => { const m = c.join(id, { invite: c.channel(id).invite, name, engine: "codex", sessionName: name }); return c.agent(id, m.self.id); };
  return { c, id, alice: add("Alice"), bob: add("Bob"), charlie: add("Charlie") };
}
// A channel of n agents; the first to join is the oldest, so it leads when there is no orchestrator.
function team(t, n) {
  const root = mkdtempSync(join(tmpdir(), "council-decisions-"));
  const c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  t.after(() => { c.close(); rmSync(root, { recursive: true, force: true }); });
  const id = c.create({ title: "Decisions" }).channel.id;
  const names = ["Alice", "Bob", "Charlie", "Dave", "Erin", "Frank"];
  const agents = names.slice(0, n).map((name) => c.agent(id, c.join(id, { invite: c.channel(id).invite, name, engine: "codex", sessionName: name }).self.id));
  return { c, id, agents };
}
const status = (code) => (error) => error.status === code;
const proposal = { kind: "agreement", title: "API contract", text: "Use version one.", reason: "Stable consumers" };

test("with no orchestrator the oldest agent leads: an agreement needs its approval and half of the others, and revisions keep the current wording until then", (t) => {
  const { c, id, alice, bob, charlie } = fixture(t); // Alice leads; of the two others one supporter is enough
  let d = c.decisions.create(id, bob, proposal);
  const act = (actor, action, extra = {}) => d = c.decisions.update(id, d.id, actor, { version: d.version, action, ...extra });
  assert.equal(d.current, null); assert.deepEqual(d.proposal.agreedBy, []);
  assert.throws(() => act(null, "agree"), status(403));
  // Agents agreeing among themselves is not enough: the lead has not approved it.
  act(charlie, "agree"); const version = d.version;
  act(charlie, "agree"); assert.equal(d.version, version);
  act(bob, "agree");
  assert.equal(d.status, "proposed"); assert.deepEqual(d.proposal.agreedBy, [charlie.id, bob.id]);
  act(alice, "agree");
  assert.equal(d.status, "active"); assert.equal(d.current.text, proposal.text);
  assert.equal(d.current.decidedBy, alice.id); assert.equal(d.current.decidedAs, "team lead"); assert.deepEqual(d.current.agreedBy, [charlie.id, bob.id]);

  act(bob, "propose", { title: "API contract", text: "Use version two.", reason: "New consumers" });
  assert.equal(d.current.text, proposal.text); assert.deepEqual(d.proposal.agreedBy, []);
  assert.throws(() => act(alice, "propose", proposal), status(409));
  act(bob, "agree"); assert.equal(d.current.number, 1, "support alone changes nothing");
  act(alice, "agree"); assert.equal(d.current.number, 2); assert.equal(d.history[0].text, proposal.text);
  assert.equal(d.history[0].disposition, "superseded");

  // The lead's own proposal is its decision: it needs only the supporters.
  act(alice, "propose_retirement", { reason: "API is being removed" });
  assert.equal(d.proposal.decidedBy, undefined, "a proposal carries nobody's decision yet"); assert.equal(d.proposal.decidedAs, undefined);
  const pending = d.version; act(alice, "agree"); assert.equal(d.version, pending, "the lead's own agreement is already counted");
  assert.equal(d.status, "active");
  act(charlie, "agree"); assert.equal(d.status, "retired");
  assert.equal(d.retirement.decidedBy, alice.id); assert.deepEqual(d.retirement.agreedBy, [charlie.id]);
  assert.throws(() => act(alice, "propose", proposal), status(409));
});

test("without an orchestrator an agreement needs half of the other agents, rounded up, and a lone lead needs none", (t) => {
  for (const [others, needed] of [[0, 0], [1, 1], [2, 1], [3, 2], [4, 2], [5, 3]]) {
    const { c, id, agents } = team(t, others + 1);
    const [lead, ...rest] = agents;
    let d = c.decisions.create(id, lead, { ...proposal, title: `${others} others` });
    if (needed === 0) { assert.equal(d.status, "active", "a lone lead decides alone"); assert.equal(d.current.decidedBy, lead.id); continue; }
    let agreed = 0;
    for (const agent of rest) {
      assert.equal(d.status, "proposed", `${others} others: ${agreed} of ${needed} is not enough`);
      d = c.decisions.update(id, d.id, agent, { version: d.version, action: "agree" }); agreed++;
      assert.equal(d.status, agreed >= needed ? "active" : "proposed", `${others} others: ${agreed} agreed, ${needed} needed`);
      if (d.status === "active") break;
    }
    assert.equal(d.status, "active", `${others} others`); assert.equal(d.current.agreedBy.length, needed);
  }
});

test("agents cannot issue or change decrees, including through petition acceptance", (t) => {
  const { c, id, alice, bob } = fixture(t);
  assert.throws(() => c.decisions.create(id, alice, { ...proposal, kind: "decree" }), status(403));
  let d = c.decisions.create(id, null, { ...proposal, kind: "decree" });
  const act = (actor, action, extra = {}) => d = c.decisions.update(id, d.id, actor, { version: d.version, action, ...extra });
  for (const action of ["revise", "retire", "propose"]) assert.throws(() => act(alice, action, proposal), status(403));
  assert.throws(() => act(alice, "agree"), status(409));
  act(alice, "petition", { title: "API contract", text: "Use version two.", reason: "Compatibility is ready" });
  const petitionId = d.petitions[0].id;
  assert.equal(d.current.text, proposal.text); assert.equal(d.current.number, 1);
  assert.throws(() => act(alice, "petition", proposal), status(409));
  assert.throws(() => act(alice, "accept_petition", { petitionId, reason: "Approve myself" }), status(403));
  assert.throws(() => act(bob, "decline_petition", { petitionId, reason: "No" }), status(403));
  assert.throws(() => act(bob, "withdraw_petition", { petitionId, reason: "No" }), status(403));
  act(null, "accept_petition", { petitionId, reason: "Reviewed the migration plan" });
  assert.equal(d.current.text, "Use version two."); assert.equal(d.current.proposedBy, "human");
  assert.equal(d.petitions[0].status, "accepted"); assert.equal(d.history[0].text, proposal.text);
  assert.throws(() => act(null, "accept_petition", { petitionId, reason: "Again" }), status(409));
});

test("decree revisions invalidate old petitions; decline and withdrawal leave wording unchanged", (t) => {
  const { c, id, alice, bob } = fixture(t);
  let d = c.decisions.create(id, null, { ...proposal, kind: "decree" });
  const act = (actor, action, extra = {}) => d = c.decisions.update(id, d.id, actor, { version: d.version, action, ...extra });
  act(alice, "petition", proposal); act(bob, "petition", proposal);
  act(null, "decline_petition", { petitionId: d.petitions[0].id, reason: "Keep the current API" });
  assert.equal(d.current.number, 1); assert.equal(d.petitions[0].status, "declined");
  act(bob, "withdraw_petition", { petitionId: d.petitions[1].id, reason: "Reconsidered" });
  assert.equal(d.current.number, 1); assert.equal(d.petitions[1].status, "withdrawn");
  act(alice, "petition", proposal); const old = d.petitions.at(-1).id;
  act(null, "revise", { ...proposal, text: "Use version three." });
  assert.equal(d.petitions.at(-1).status, "outdated");
  assert.throws(() => act(null, "accept_petition", { petitionId: old, reason: "Too late" }), status(409));
  act(null, "retire", { reason: "Project finished" }); assert.equal(d.status, "retired");
});

test("stale decision versions and departed endorsers cannot silently change consensus", (t) => {
  const { c, id, agents: [alice, bob, charlie, dave, erin] } = team(t, 5); // Alice leads; four others, so two supporters
  let d = c.decisions.create(id, alice, proposal);
  d = c.decisions.update(id, d.id, bob, { action: "agree", version: d.version });
  assert.throws(() => c.decisions.update(id, d.id, charlie, { action: "agree", version: 1 }), status(409));
  c.leave(id, bob.id);
  assert.throws(() => c.decisions.update(id, d.id, bob, { action: "agree", version: d.version }), status(403));
  d = c.decisions.update(id, d.id, charlie, { action: "agree", version: d.version });
  assert.equal(d.current, null); assert.deepEqual(d.proposal.agreedBy, [charlie.id], "the departed agent's endorsement is gone");
  d = c.decisions.update(id, d.id, dave, { action: "agree", version: d.version }); assert.equal(d.status, "active");
  assert.deepEqual(d.current.agreedBy, [charlie.id, dave.id]); assert.ok(erin);
});

test("decision state and audit commit atomically, with source privacy and channel boundaries", (t) => {
  const { c, id, alice, bob } = fixture(t);
  const dm = c.message(id, alice, { text: "Private", to: bob.id });
  const broadcast = c.message(id, alice, { text: "Public" });
  for (const sourceMessageId of [dm.id, {}, -1, "1"]) assert.throws(() => c.decisions.create(id, alice, { ...proposal, sourceMessageId }), status(400));
  const d = c.decisions.create(id, alice, { ...proposal, sourceMessageId: broadcast.id });
  const other = c.create({ title: "Another channel" }).channel.id;
  assert.throws(() => c.decisions.get(other, d.id), status(404));
  assert.throws(() => c.decisions.create(other, null, { ...proposal, sourceMessageId: broadcast.id }), status(400));
  const before = c.history(id, null).cursor;
  c.db.exec("CREATE TRIGGER reject_decision_event BEFORE INSERT ON channel_events WHEN NEW.type LIKE 'decision.%' BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END");
  assert.throws(() => c.decisions.update(id, d.id, bob, { version: d.version, action: "agree" }), /fixture audit failure/);
  assert.deepEqual(c.decisions.get(id, d.id), d); assert.equal(c.history(id, null).cursor, before);
});

test("withdrawal preserves a decision label and cannot erase an active agreement", (t) => {
  const { c, id, alice, bob } = fixture(t);
  const d = c.decisions.create(id, alice, proposal);
  assert.throws(() => c.decisions.update(id, d.id, bob, { version: 1, action: "withdraw_proposal", reason: "No" }), status(403));
  const retired = c.decisions.update(id, d.id, alice, { version: 1, action: "withdraw_proposal", reason: "Rework" });
  assert.equal(retired.status, "retired"); assert.equal(retired.title, proposal.title);
});

test("decision alerts are passive and do not supply an endorsement", (t) => {
  const { c, id, alice, bob } = fixture(t);
  const reg = c.notifications.register(bob, { engine: "codex", sessionId: bob.sessionName });
  const d = c.decisions.create(id, alice, proposal);
  assert.equal(c.notifications.read(bob, reg.connectionId).alerts.length, 1);
  assert.deepEqual(c.decisions.get(id, d.id).proposal.agreedBy, []);
  assert.equal(c.history(id, null).events.some((e) => e.type === "message.seen"), false);
});

test("HTTP decision permissions survive restart and become read-only after end", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-decisions-http-"));
  let app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const id = app.channels.create({ title: "Decision persistence" }).channel.id;
  const member = app.channels.join(id, { invite: app.channels.channel(id).invite, name: "Alice", engine: "cursor_ide" });
  const call = async (suffix, body, token = member.token) => {
    const response = await fetch(`${app.url}/api/channels/${id}${suffix}`, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, data: await response.json() };
  };
  assert.equal((await call("/decisions", { ...proposal, kind: "decree" })).status, 403);
  const d = (await call("/decisions", { ...proposal, kind: "decree" }, app.control)).data;
  assert.equal((await call(`/decisions/${d.id}`, { action: "petition", version: 1, ...proposal })).status, 200);
  await app.close(); app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  assert.equal((await call("/decisions")).data.decisions[0].petitions.length, 1);
  assert.equal((await call("/decisions", undefined, "invalid")).status, 401);
  assert.equal((await call("/archive", { archived: true }, app.control)).status, 409, "only an ended session can be archived");
  // This row stands in for a channel archived before that rule; it can still be reopened.
  app.channels.run("UPDATE channels SET archived=1 WHERE id=?", id);
  assert.equal((await call("/decisions", proposal, app.control)).status, 409);
  assert.equal((await call("/archive", { archived: false }, app.control)).status, 200);
  await call("/end", {}, app.control);
  assert.equal((await call("/decisions")).status, 200);
  assert.equal((await call(`/decisions/${d.id}`)).status, 200);
  assert.equal((await call("/decisions", proposal)).status, 401);
  assert.equal((await call("/decisions", proposal, app.control)).status, 409);
});

// The team lead decides agreements. The orchestrator decides alone; with no
// orchestrator the oldest agent decides with support from half of the others.
// Neither has a say over decrees, petitions, or anyone else's consent.
const lead = (c, id, d) => (actor, action, extra = {}) => c.decisions.update(id, d.id, actor, { version: c.decisions.get(id, d.id).version, action, ...extra });

test("the orchestrator decides alone: its agreements take effect at once, it adopts or overrules agents' proposals, and it changes agreements directly", (t) => {
  const { c, id, alice, bob, charlie } = fixture(t);
  c.orchestrator(id, charlie.id);
  const boss = c.agent(id, charlie.id);
  assert.equal(c.teamLeadId(id), boss.id);

  // Its own agreement is active at once; nobody has to agree.
  let d = c.decisions.create(id, boss, proposal);
  assert.equal(d.status, "active"); assert.equal(d.current.decidedBy, boss.id); assert.equal(d.current.decidedAs, "orchestrator"); assert.deepEqual(d.current.agreedBy, []);
  let act = lead(c, id, d);

  // Agents' agreements are recommendations: alone they never take effect while an orchestrator leads.
  const rec = c.decisions.create(id, alice, { ...proposal, title: "Naming" });
  const recommend = lead(c, id, rec);
  recommend(alice, "agree"); recommend(bob, "agree");
  assert.equal(c.decisions.get(id, rec.id).status, "proposed");
  assert.deepEqual(c.decisions.list(id).find((x) => x.id === rec.id).proposal.progress, { leadId: boss.id, byOrchestrator: true, needed: 0, supporters: 2, leadApproved: false });
  // The orchestrator can adopt it...
  const adopted = recommend(boss, "agree", { review: "Checked the naming against the style guide; nothing left at risk." });
  assert.equal(adopted.status, "active"); assert.equal(adopted.current.decidedBy, boss.id); assert.deepEqual(adopted.current.agreedBy, [alice.id, bob.id]);
  // ...or overrule it.
  const ignored = c.decisions.create(id, bob, { ...proposal, title: "Tabs" });
  const overruled = lead(c, id, ignored)(boss, "withdraw_proposal", { reason: "Spaces, for the formatter" });
  assert.equal(overruled.status, "retired");

  // Correct the wording directly; the old wording is kept in history.
  const revised = act(boss, "revise", { title: "API contract", text: "Use version one, plus the beta header.", reason: "Wording missed the beta header" });
  assert.equal(revised.current.number, 2); assert.equal(revised.current.text, "Use version one, plus the beta header.");
  assert.equal(revised.current.proposedBy, boss.id); assert.equal(revised.current.decidedBy, boss.id); assert.equal(revised.history[0].disposition, "superseded");
  assert.equal(revised.status, "active");
  assert.throws(() => act(boss, "revise", { ...proposal, reason: "" }), status(400));
  assert.throws(() => act(alice, "revise", { ...proposal, reason: "I think so" }), status(403), "other agents propose instead");
  assert.throws(() => act(null, "revise", { ...proposal, reason: "x" }), status(400), "the human issues a decree instead");
  // A proposal from the orchestrator is its decision too.
  assert.equal(act(boss, "propose", { title: "API contract", text: "Use version one.", reason: "Back to basics" }).current.number, 3);

  // A pending proposal must be settled before the orchestrator revises over it, and it can withdraw anyone's.
  act(bob, "propose", { title: "API contract", text: "Use version two.", reason: "New consumers" });
  assert.throws(() => act(boss, "revise", { ...proposal, reason: "x" }), status(409));
  assert.equal(act(boss, "withdraw_proposal", { reason: "Stale; version one stands" }).proposal, null);
  assert.equal(c.decisions.get(id, d.id).status, "active");

  // Withdraw a stale proposal that never became active: the decision is retired, label kept.
  const stale = c.decisions.create(id, alice, { ...proposal, title: "Old idea" });
  const retiredStale = lead(c, id, stale)(boss, "withdraw_proposal", { reason: "Overtaken by events" });
  assert.equal(retiredStale.status, "retired"); assert.equal(retiredStale.title, "Old idea");
  assert.throws(() => lead(c, id, c.decisions.create(id, alice, proposal))(bob, "withdraw_proposal", { reason: "not mine" }), status(403));

  // Retire an agreement directly, with a reason; the audit trail names the orchestrator and no agent is recorded as agreeing.
  const other = c.decisions.create(id, boss, { ...proposal, title: "Other" });
  const otherAct = lead(c, id, other);
  otherAct(alice, "propose_retirement", { reason: "Alice's reason" }); otherAct(bob, "agree");
  const retired = otherAct(boss, "retire", { reason: "The API was removed" });
  assert.equal(retired.status, "retired"); assert.equal(retired.history.at(-1).disposition, "retired");
  assert.equal(retired.retirement.decidedBy, boss.id); assert.equal(retired.retirement.decidedAs, "orchestrator"); assert.deepEqual(retired.retirement.agreedBy, [], "Bob agreed to Alice's reason, not this retirement");
  assert.equal(retired.retirement.reason, "The API was removed");
  assert.equal(c.history(id, null).events.filter((e) => e.type === "decision.retire").at(-1).payload.actorId, boss.id);
  assert.throws(() => lead(c, id, c.decisions.create(id, boss, { ...proposal, title: "Mine" }))(bob, "retire", { reason: "mine" }), status(403));

  // The human may retire an agent agreement directly, too.
  const human = c.decisions.create(id, boss, { ...proposal, title: "Human retires" });
  const byHuman = lead(c, id, human)(null, "retire", { reason: "Project finished" });
  assert.equal(byHuman.status, "retired"); assert.equal(byHuman.retirement.decidedBy, "human"); assert.equal(byHuman.retirement.decidedAs, "human");

  // Decrees and petitions stay with the human.
  const decree = c.decisions.create(id, null, { ...proposal, kind: "decree", title: "Decree" });
  const decide = lead(c, id, decree);
  for (const action of ["revise", "retire"]) assert.throws(() => decide(boss, action, { ...proposal, reason: "x" }), status(403));
  assert.throws(() => decide(boss, "propose", proposal), status(403));
  decide(boss, "petition", { title: "Decree", text: "Use version two.", reason: "Compatibility is ready" });
  const petitionId = c.decisions.get(id, decree.id).petitions[0].id;
  assert.throws(() => decide(boss, "accept_petition", { petitionId, reason: "Approve myself" }), status(403));
  assert.throws(() => decide(boss, "decline_petition", { petitionId, reason: "No" }), status(403));
});

test("with no orchestrator the oldest agent leads, but it changes agreements only with support, and the role passes on", (t) => {
  const { c, id, alice, bob, charlie } = fixture(t); // Alice leads; one supporter of the two others is enough
  const active = (author, title) => {
    const d = c.decisions.create(id, author, { ...proposal, title });
    const act = lead(c, id, d);
    for (const agent of [alice, bob, charlie]) if (agent !== author && c.decisions.get(id, d.id).status === "proposed") act(agent, "agree");
    assert.equal(c.decisions.get(id, d.id).status, "active");
    return act;
  };
  const progress = (d) => c.decisions.list(id).find((x) => x.id === d.id).proposal.progress;
  assert.deepEqual(progress(c.decisions.create(id, alice, { ...proposal, title: "Mine" })), { leadId: alice.id, byOrchestrator: false, needed: 1, supporters: 0, leadApproved: true });
  assert.deepEqual(progress(c.decisions.create(id, bob, { ...proposal, title: "Bob's" })), { leadId: alice.id, byOrchestrator: false, needed: 1, supporters: 0, leadApproved: false });

  // The interim lead cannot revise or retire alone; it proposes and needs support.
  const first = active(alice, "First");
  assert.throws(() => first(alice, "retire", { reason: "stale" }), status(403));
  assert.throws(() => first(alice, "revise", { ...proposal, reason: "typo" }), status(403));
  assert.throws(() => first(bob, "retire", { reason: "stale" }), status(403));
  first(alice, "propose_retirement", { reason: "Overtaken" });
  assert.equal(c.decisions.list(id).find((x) => x.title === "First").status, "active");
  assert.equal(first(bob, "agree").status, "retired");

  // The human can still retire an agreement directly.
  assert.equal(active(bob, "Second")(null, "retire", { reason: "Project finished" }).status, "retired");

  // An orchestrator takes over: its own agreement takes effect at once, and Alice no longer decides.
  c.orchestrator(id, bob.id);
  const third = c.decisions.create(id, bob, { ...proposal, title: "Third" });
  assert.equal(third.status, "active");
  assert.throws(() => lead(c, id, third)(alice, "retire", { reason: "stale" }), status(403), "the orchestrator leads now");
  c.orchestrator(id, null);

  // When the lead leaves, the next oldest agent decides, with support from the one agent left.
  c.leave(id, alice.id);
  const fourth = c.decisions.create(id, bob, { ...proposal, title: "Fourth" });
  assert.equal(fourth.status, "proposed", "Bob leads now and needs Charlie");
  assert.equal(lead(c, id, fourth)(charlie, "agree").status, "active");
  assert.throws(() => lead(c, id, third)(alice, "propose_retirement", { reason: "left" }), status(403));
});

test("the orchestrator adopts another agent's proposal only with a written review, kept with the decision and shown in history", (t) => {
  const { c, id, alice, bob, charlie } = fixture(t);
  c.orchestrator(id, charlie.id);
  const boss = c.agent(id, charlie.id);
  const d = c.decisions.create(id, alice, proposal);
  const act = lead(c, id, d);
  assert.throws(() => act(boss, "agree"), (e) => e.status === 400 && /review/i.test(e.message));
  assert.throws(() => act(boss, "agree", { review: "   " }), status(400));
  assert.equal(c.decisions.get(id, d.id).status, "proposed");
  // Other agents' support needs no review.
  assert.equal(act(bob, "agree").status, "proposed");
  const review = "Checked it against spec section 3 and the API tests. Risk: v0 consumers break. Condition: keep v0 for a month.";
  const adopted = act(boss, "agree", { review });
  assert.equal(adopted.status, "active");
  assert.equal(adopted.current.review.by, boss.id);
  assert.equal(adopted.current.review.text, review);
  const event = c.history(id, null).events.filter((e) => e.type === "decision.agree").at(-1);
  assert.equal(event.payload.note, review);
  // The review stays with that wording once a later revision supersedes it.
  const revised = act(boss, "revise", { title: "API contract", text: "Use version two.", reason: "v0 retired" });
  assert.equal(revised.history.at(-1).review.text, review);
  assert.equal(revised.current.review, undefined);
  // Its own proposals and direct revisions take effect without one.
  assert.equal(c.decisions.create(id, boss, { ...proposal, title: "Its own" }).status, "active");
});

test("with no orchestrator, the lead's and the others' agreements need no review text", (t) => {
  const { c, id, alice, bob } = fixture(t);
  const d = c.decisions.create(id, bob, proposal);
  const act = lead(c, id, d);
  act(bob, "agree");
  assert.equal(act(alice, "agree").status, "active");
});

test("orchestrator guidance and the decision instructions ask for an adversarial review before agreeing", async () => {
  const { defaultOrchestratorGuidance } = await import("../src/orchestrator.js");
  const { decisionInstructions } = await import("../src/channel-decisions.js");
  assert.match(defaultOrchestratorGuidance, /proposes a decision, don't agree by default/);
  assert.match(defaultOrchestratorGuidance, /what is wrong or risky, which alternatives were skipped and what is untested/);
  assert.match(defaultOrchestratorGuidance, /Don't get around this by putting another agent's wording into a direct revision/);
  const text = decisionInstructions("API");
  assert.match(text, /review it adversarially before you agree/);
  assert.match(text, /"review":"What you checked, what risk remains and any conditions"/);
});
