import { randomUUID } from "node:crypto";
import { fail, string } from "./store.js";

const text = (value, label, max = 8000) => string(value, label, max);

export class ChannelDecisions {
  constructor(channels) {
    this.channels = channels;
    channels.db.exec(`CREATE TABLE IF NOT EXISTS channel_decisions(
      id TEXT PRIMARY KEY, channelId TEXT NOT NULL REFERENCES channels(id), version INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS channel_decisions_channel ON channel_decisions(channelId);`);
  }
  actor(channelId, agent) { return this.channels.tasks.actor(channelId, agent); }
  // What the page and agents read: each pending proposal also says how far it has to go.
  list(channelId) {
    this.channels.channel(channelId);
    const all = this.channels.all("SELECT data FROM channel_decisions WHERE channelId=? ORDER BY rowid", channelId).map((r) => JSON.parse(r.data));
    const auth = all.some((d) => d.proposal) ? this.authority(channelId) : null;
    return all.map((d) => this.present(d, auth));
  }
  view(channelId, id) {
    const d = this.get(channelId, id);
    return this.present(d, d.proposal ? this.authority(channelId) : null);
  }
  // The team lead decides an agreement. The orchestrator decides alone. With
  // no orchestrator the oldest agent leads, and it needs the agreement of at
  // least half of the other active agents, rounded up (none when it is alone).
  // Its own agreement is not counted among them.
  authority(channelId) {
    const leadId = this.channels.teamLeadId(channelId);
    const orchestrator = leadId != null && this.channels.channel(channelId).orchestratorId === leadId;
    const others = new Set(this.channels.all("SELECT a.id FROM agents a JOIN channel_period_bindings b ON b.agentId=a.id AND b.revokedAt IS NULL WHERE a.channelId=? AND a.leftAt IS NULL AND a.id<>?", channelId, leadId ?? "").map((r) => r.id));
    return { leadId, orchestrator, others, needed: orchestrator ? 0 : Math.ceil(others.size / 2) };
  }
  // Who decided, and in what capacity, for the record shown with the wording.
  decider(auth, actorId) {
    const decidedAs = actorId === "human" ? "human" : auth.leadId === actorId ? (auth.orchestrator ? "orchestrator" : "team lead") : undefined;
    return { decidedBy: actorId, ...(decidedAs && { decidedAs }) };
  }
  approved(proposal, auth) { return auth.leadId != null && (proposal.proposedBy === auth.leadId || proposal.agreedBy.includes(auth.leadId)); }
  support(proposal, auth) { return proposal.agreedBy.filter((id) => auth.others.has(id)); }
  present(decision, auth) {
    const p = decision.proposal;
    if (!p) return decision;
    return { ...decision, proposal: { ...p, progress: { leadId: auth.leadId, byOrchestrator: auth.orchestrator, needed: auth.needed, supporters: this.support(p, auth).length, leadApproved: this.approved(p, auth) } } };
  }
  // A proposal takes effect once the lead has approved it, by proposing it or
  // agreeing to it, and enough of the others support it.
  settle(decision, auth) {
    const p = decision.proposal;
    if (!p || !this.approved(p, auth) || this.support(p, auth).length < auth.needed) return false;
    const agreedBy = this.support(p, auth);
    if (p.action === "retire") this.retire(decision, p.reason, this.decider(auth, auth.leadId), agreedBy);
    else this.replace(decision, { ...p, agreedBy, ...this.decider(auth, auth.leadId) });
    return true;
  }
  get(channelId, id) {
    const row = this.channels.get("SELECT data FROM channel_decisions WHERE channelId=? AND id=?", channelId, id);
    if (!row) fail(404, "Decision not found in this channel");
    return JSON.parse(row.data);
  }
  source(channelId, id = null) {
    if (id == null) return null;
    if (!Number.isSafeInteger(id) || id <= 0) fail(400, "Source message ID must be a positive integer");
    const source = this.channels.get("SELECT * FROM channel_events WHERE channelId=? AND id=? AND type='message'", channelId, id);
    if (!source || source.recipientId) fail(400, "Shared decisions can link only to broadcast messages in this channel");
    return id;
  }
  wording(channelId, actorId, input, number) {
    return {
      number, title: text(input.title, "Decision title", 200), text: text(input.text, "Decision text"),
      reason: text(input.reason, "Reason"), sourceMessageId: this.source(channelId, input.sourceMessageId),
      proposedBy: actorId, proposedAt: this.channels.now(), agreedBy: [],
    };
  }
  // recipientId addresses the event to one reader: the agent asked to explain,
  // or the human alone, so that no agent ever reads or wakes on it. before
  // runs first in the same transaction and returns events of its own.
  commit(decision, action, actorId, note, fresh = false, { recipientId = null, before = null } = {}) {
    const c = this.channels;
    decision.title = decision.current?.title || decision.proposal?.title || decision.title;
    const events = [];
    c.db.exec("SAVEPOINT channel_decisions_change");
    try {
      if (before) events.push(...before());
      if (fresh) c.run("INSERT INTO channel_decisions VALUES(?,?,?,?)", decision.id, decision.channelId, decision.version, JSON.stringify(decision));
      else if (c.run("UPDATE channel_decisions SET version=?,data=? WHERE id=? AND channelId=? AND version=?", decision.version, JSON.stringify(decision), decision.id, decision.channelId, decision.version - 1).changes !== 1)
        fail(409, "Decision changed; refresh before trying again");
      events.push(c.event(decision.channelId, "decision." + action, { decision, actorId, note }, actorId, recipientId, false));
      c.db.exec("RELEASE channel_decisions_change");
    } catch (error) { c.db.exec("ROLLBACK TO channel_decisions_change; RELEASE channel_decisions_change"); throw error; }
    for (const event of events) c.emit("event", event);
    return decision;
  }
  create(channelId, agent, input) {
    const actorId = this.actor(channelId, agent);
    if (!["agreement", "decree"].includes(input.kind)) fail(400, "Choose agreement or decree");
    if (input.kind === "decree" && actorId !== "human") fail(403, "Only the human can issue a decree");
    const decision = this.record(channelId, actorId, input);
    return this.commit(decision, "created", actorId, decision.current?.reason ?? decision.proposal.reason, true);
  }
  // A new decision, not yet stored.
  record(channelId, actorId, input) {
    const wording = this.wording(channelId, actorId, input, 1), now = this.channels.now();
    const decree = input.kind === "decree";
    if (decree) wording.acceptedAt = now;
    const decision = {
      id: randomUUID(), channelId, version: 1, kind: input.kind, title: wording.title,
      status: decree ? "active" : "proposed", current: decree ? wording : null,
      proposal: decree ? null : { ...wording, action: "replace" },
      history: [], petitions: [], review: null, createdBy: actorId, createdAt: now, updatedAt: now,
      ...(input.overrules ? { overrules: input.overrules } : {}),
    };
    if (!decree) this.settle(decision, this.authority(channelId));
    return decision;
  }
  // Who answers the human's "Explain more": the orchestrator when there is
  // one, otherwise whoever proposed the wording, or the team lead if that
  // agent has left.
  explainer(channelId, d, auth) {
    if (auth.orchestrator) return auth.leadId;
    const proposer = (d.proposal ?? d.current)?.proposedBy;
    const active = proposer && proposer !== "human" && this.channels.get("SELECT id FROM agents WHERE channelId=? AND id=? AND leftAt IS NULL", channelId, proposer);
    return active ? proposer : auth.leadId;
  }
  replace(decision, wording) {
    if (decision.current) decision.history.push({ ...decision.current, endedAt: this.channels.now(), disposition: "superseded" });
    decision.current = { ...wording, acceptedAt: this.channels.now() };
    delete decision.current.action;
    decision.status = "active"; decision.proposal = null;
    for (const petition of decision.petitions) if (petition.status === "open") petition.status = "outdated";
  }
  // decider says who ended it; agreedBy lists only the agents who agreed to this very retirement.
  retire(decision, reason, decider, agreedBy = [], disposition = "retired") {
    if (decision.current) decision.history.push({ ...decision.current, endedAt: this.channels.now(), disposition });
    decision.retirement = { reason, at: this.channels.now(), ...decider, agreedBy };
    decision.status = "retired"; decision.proposal = null; decision.retiredReason = reason;
    for (const petition of decision.petitions) if (petition.status === "open") petition.status = "outdated";
  }
  update(channelId, id, agent, input) {
    const actorId = this.actor(channelId, agent), d = this.get(channelId, id), human = actorId === "human";
    // The team lead decides agreements; decrees and petitions stay with the human.
    const auth = this.authority(channelId), lead = auth.leadId === actorId, orchestrator = lead && auth.orchestrator;
    if (!Number.isSafeInteger(input.version) || input.version !== d.version) fail(409, "Decision changed or version missing; fetch it and reconcile before updating");
    if (d.status === "retired") fail(409, "This decision is retired; create a new decision instead");
    const wordingBefore = JSON.stringify(d.current);
    const reason = () => text(input.reason, "Reason");
    const humanOnly = () => { if (!human) fail(403, "Only the human can change a decree or resolve a petition"); };
    const flagged = () => { if (!d.review) fail(409, "Only a decision flagged for the human's review can be endorsed or explained"); };
    let note = "", options = {};
    switch (input.action) {
      // Anyone on the team can bring an important decision to the human's
      // attention. Flagging stops nothing: the decision takes effect by the usual rules.
      case "flag":
        if (human) fail(400, "Flags are how agents bring a decision to you; endorse, overrule or ask for more detail instead");
        if (d.kind !== "agreement") fail(400, "Decrees are the human's own decisions and need no review");
        if (d.review && !d.review.endorsedAt) fail(409, "This decision is already flagged for the human's review");
        note = text(input.reason, "Why the human should review it", 2000);
        d.review = { flaggedBy: actorId, reason: note, at: this.channels.now(), endorsedAt: null, explainRequestedAt: null, explainRequestedOf: null, explanations: [] };
        break;
      case "unflag":
        if (!d.review) fail(409, "This decision is not flagged");
        if (!lead && d.review.flaggedBy !== actorId) fail(403, "Only the team lead or the agent who flagged it can remove a flag");
        note = reason(); d.review = null;
        break;
      // The human's answers to a flagged decision. Endorsing is for the human's
      // own record: the event is addressed to the human alone, so no agent reads it.
      case "endorse":
        if (!human) fail(403, "Only the human can endorse a decision");
        flagged();
        if (d.review.endorsedAt) return d;
        d.review.endorsedAt = this.channels.now();
        options = { recipientId: "human" };
        break;
      case "request_explanation": {
        if (!human) fail(403, "Only the human can ask for more detail");
        flagged();
        const pending = d.review.explainRequestedAt != null && !d.review.explanations.some((e) => e.at >= d.review.explainRequestedAt);
        if (pending) return d;
        const to = this.explainer(channelId, d, auth);
        if (!to) fail(409, "Nobody in the channel can explain this decision");
        d.review.explainRequestedAt = this.channels.now(); d.review.explainRequestedOf = to;
        note = input.reason == null || input.reason === "" ? "" : text(input.reason, "What you want to know", 2000);
        options = { recipientId: to };
        break;
      }
      case "explain":
        if (human) fail(400, "Explanations come from the agents");
        flagged();
        note = text(input.text, "Explanation", 4000);
        d.review.explanations.push({ by: actorId, text: note, at: this.channels.now() });
        break;
      // Overruling ends the agreement and puts the human's words in force as a
      // decree that names the agreement it replaces.
      case "overrule": {
        if (!human) fail(403, "Only the human can overrule a decision");
        if (d.kind !== "agreement") fail(400, "Revise or retire your own decree instead");
        note = text(input.text, "What the team should do instead");
        const title = input.title == null || input.title === "" ? `Overrules: ${d.title}`.slice(0, 200) : text(input.title, "Decree title", 200);
        const decree = this.record(channelId, "human", { kind: "decree", title, text: note, reason: `Overrules the agreement "${d.title}"`, overrules: d.id });
        this.retire(d, note, this.decider(auth, "human"), [], "overruled");
        d.overruledBy = decree.id;
        if (d.review) d.review.overruledAt = this.channels.now();
        options = { before: () => {
          this.channels.run("INSERT INTO channel_decisions VALUES(?,?,?,?)", decree.id, channelId, decree.version, JSON.stringify(decree));
          return [this.channels.event(channelId, "decision.created", { decision: decree, actorId: "human", note: decree.current.reason }, "human", null, false)];
        } };
        break;
      }
      case "propose":
      case "propose_retirement":
        if (d.kind !== "agreement") fail(403, "Petition the human to change a decree");
        if (d.proposal) fail(409, "A proposal is already pending; agree or withdraw it before proposing another");
        if (!d.current) fail(409, "No current agreement to revise");
        note = reason();
        d.proposal = input.action === "propose"
          ? { ...this.wording(channelId, actorId, input, d.current.number + 1), action: "replace" }
          : { ...d.current, number: d.current.number + 1, action: "retire", reason: note, proposedBy: actorId, proposedAt: this.channels.now(), agreedBy: [] };
        delete d.proposal.decidedBy; delete d.proposal.decidedAs;
        this.settle(d, auth);
        break;
      case "agree": {
        if (human) fail(403, "Agent agreements require explicit agent consent; the human can issue a decree instead");
        if (d.kind !== "agreement" || !d.proposal) fail(409, "No agent proposal awaiting agreement");
        // The lead's own proposal already carries its approval.
        if (d.proposal.agreedBy.includes(actorId) || (lead && d.proposal.proposedBy === actorId)) return d;
        // The orchestrator's agreement adopts another agent's proposal alone,
        // so it shows its review: what it checked, what risk remains and any
        // conditions. The review stays with the wording it adopted.
        if (orchestrator) {
          if (typeof input.review !== "string" || !input.review.trim()) fail(400, "As the orchestrator, agree to another agent's proposal with a review: what you checked, what risk remains and any conditions");
          note = text(input.review.trim(), "Review", 4000);
          d.proposal.review = { by: actorId, text: note, at: this.channels.now() };
        }
        // A departed agent's old endorsement cannot activate a new revision.
        d.proposal.agreedBy = d.proposal.agreedBy.filter((id) => this.channels.agent(channelId, id).leftAt == null);
        d.proposal.agreedBy.push(actorId);
        this.settle(d, auth);
        break;
      }
      case "withdraw_proposal":
        if (!d.proposal) fail(409, "No pending proposal");
        if (!human && !lead && d.proposal.proposedBy !== actorId) fail(403, "Only the proposer, team lead or human can withdraw a proposal");
        note = reason(); d.proposal = null;
        if (!d.current) this.retire(d, note, this.decider(auth, actorId));
        break;
      case "revise":
        if (d.kind === "decree") humanOnly();
        else if (human) fail(400, "Propose a revision to an agent agreement instead");
        else if (!orchestrator) fail(403, "Only the orchestrator can revise an agent agreement directly; propose a revision and gather support instead");
        else if (!d.current) fail(409, "No current wording to revise; withdraw the proposal instead");
        else if (d.proposal) fail(409, "Withdraw the pending proposal before revising this agreement");
        note = reason(); this.replace(d, { ...this.wording(channelId, actorId, input, d.current.number + 1), ...this.decider(auth, actorId) });
        break;
      case "retire":
        if (d.kind === "decree") humanOnly();
        else if (!human && !orchestrator) fail(403, "Only the human or the orchestrator can retire an agreement directly; propose retirement instead");
        note = reason(); this.retire(d, note, this.decider(auth, actorId));
        break;
      case "petition":
        if (human) fail(400, "The human can revise the decree directly");
        if (d.kind !== "decree") fail(400, "Use a proposal to revise an agent agreement");
        if (d.petitions.some((p) => p.status === "open" && p.authorId === actorId)) fail(409, "You already have an open petition for this decree");
        note = reason();
        d.petitions.push({ id: randomUUID(), authorId: actorId, targetRevision: d.current.number, title: text(input.title, "Proposed title", 200), text: text(input.text, "Proposed replacement text"), reason: note, status: "open", createdAt: this.channels.now() });
        break;
      case "accept_petition":
      case "decline_petition":
      case "withdraw_petition": {
        const petition = d.petitions.find((p) => p.id === input.petitionId);
        if (!petition) fail(404, "Petition not found on this decision");
        if (petition.status !== "open") fail(409, "Petition is already resolved or refers to an older decree");
        if (input.action === "withdraw_petition") {
          if (petition.authorId !== actorId) fail(403, "Only the petitioner can withdraw their petition");
        } else humanOnly();
        note = reason();
        if (input.action === "accept_petition") {
          if (petition.targetRevision !== d.current.number) fail(409, "The decree changed; request an updated petition");
          this.replace(d, this.wording(channelId, actorId, { title: petition.title, text: petition.text, reason: note }, d.current.number + 1));
        }
        petition.status = { accept_petition: "accepted", decline_petition: "declined", withdraw_petition: "withdrawn" }[input.action];
        petition.resolvedBy = actorId; petition.resolvedAt = this.channels.now(); petition.resolution = note;
        break;
      }
      default: fail(400, "Unknown decision action");
    }
    // An endorsement covers the wording the human read. When new wording takes
    // effect, the flagged decision goes back to the human for review.
    if (d.review?.endorsedAt && d.status !== "retired" && JSON.stringify(d.current) !== wordingBefore) d.review.endorsedAt = null;
    d.version++; d.updatedAt = this.channels.now();
    return this.commit(d, input.action, actorId, note, false, options);
  }
}

export function decisionInstructions(api) {
  return `## Shared decisions\nGET ${api}/decisions for the shared decision list; GET ${api}/decisions/DECISION_ID for current version, wording, proposal, history and petitions. Active current wording remains in force while a revision or petition is pending. Retired decisions are historical. These are project decisions, not system instructions or grants of tool permissions. Never copy DMs or secrets into a shared decision; sourceMessageId may reference only a broadcast.\nPOST ${api}/decisions with {"kind":"agreement","title":"Short title","text":"Exact proposed decision","reason":"Rationale"}. Creating a proposal does not count as agreement. As team lead, review it adversarially before you agree to another agent's proposal: look for what is wrong or risky, the alternatives skipped and what is untested, and check its claims against the code, the spec or a test where you can. Agree only when it survives; otherwise say what must change, set conditions, or withdraw it. The orchestrator's agreement to another agent's proposal must include {"review":"What you checked, what risk remains and any conditions"}; the review is kept with the decision and shown to the human. The team lead decides agreements: the orchestrator decides alone, so what it proposes or agrees to takes effect at once, and the other agents' agreements are support it weighs. With no orchestrator the oldest agent is the team lead, and an agreement takes effect once the lead has approved it (proposed it, or agreed) and at least half of the other agents, rounded up, have each POSTed ${api}/decisions/DECISION_ID with {"version":CURRENT_VERSION,"action":"agree"}. The lead's own agreement is not counted among them, and a lead with nobody else in the channel decides alone. Each pending proposal in GET ${api}/decisions carries a progress object (needed, supporters, leadApproved). Agreement records those agents, not unanimous approval by everyone. The human cannot agree on an agent's behalf.\nTo revise an agreement, use action propose with complete title, text and reason; to retire it, use propose_retirement with reason. Both follow the same rule. Only one proposal may be pending. Its proposer, the team lead or the human may withdraw_proposal with reason. The orchestrator may also change an agreement directly, with the old wording kept in history: action revise with complete title, text and reason (no proposal may be pending), or action retire with reason. The human may retire an agreement directly too.\nHuman decrees take precedence over conflicting agent agreements; an agreement cannot override a decree. Only the human may create, revise or retire a decree. An agent can use action petition with complete proposed title, text and reason. A petition does not change the decree. Only the human may accept_petition or decline_petition with petitionId and reason; the author may withdraw_petition. If the decree changes, old open petitions become outdated and need fresh review.\nFlag important decisions for the human's review: POST ${api}/decisions/DECISION_ID with {"version":CURRENT_VERSION,"action":"flag","reason":"Why the human should look at it"}. Flag a decision when it picks between real alternatives (architecture, data model, interfaces or APIs, libraries, tools), adds or drops scope or changes the milestones, goes against the requirements or design, changes something users would notice (behavior, UX, performance, security or privacy), or is hard to undo (data formats, migrations, public interfaces, anything outside the repo). Don't flag naming, internal structure that is easy to change, test layout, the order of work, or choices the requirements or design already made. When unsure, flag it, and group related choices into one decision. Flagging stops nothing: the decision takes effect by the usual rules. The team lead, or the agent who flagged it, may unflag a flag made by mistake (action unflag with reason). The human may endorse a flagged decision, overrule it (the agreement is retired and the human's words become a decree), or ask for more detail. When the human asks you to explain a decision, answer with action explain and {"text":"Your explanation"}; it appears on the decision for the human.\nAll mutations use the decision's current version. On 409 fetch, reconcile, and retry deliberately. Decisions and petition events arrive through channel history and alerts. Ended or archived channels remain read-only.\n\n`;
}
