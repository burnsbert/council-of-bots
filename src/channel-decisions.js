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
  list(channelId) {
    this.channels.channel(channelId);
    return this.channels.all("SELECT data FROM channel_decisions WHERE channelId=? ORDER BY rowid", channelId).map((r) => JSON.parse(r.data));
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
  commit(decision, action, actorId, note, fresh = false) {
    const c = this.channels;
    decision.title = decision.current?.title || decision.proposal?.title || decision.title;
    let event;
    c.db.exec("BEGIN IMMEDIATE");
    try {
      if (fresh) c.run("INSERT INTO channel_decisions VALUES(?,?,?,?)", decision.id, decision.channelId, decision.version, JSON.stringify(decision));
      else if (c.run("UPDATE channel_decisions SET version=?,data=? WHERE id=? AND channelId=? AND version=?", decision.version, JSON.stringify(decision), decision.id, decision.channelId, decision.version - 1).changes !== 1)
        fail(409, "Decision changed; refresh before trying again");
      event = c.event(decision.channelId, "decision." + action, { decision, actorId, note }, actorId, null, false);
      c.db.exec("COMMIT");
    } catch (error) { c.db.exec("ROLLBACK"); throw error; }
    c.emit("event", event);
    return decision;
  }
  create(channelId, agent, input) {
    const actorId = this.actor(channelId, agent);
    if (!["agreement", "decree"].includes(input.kind)) fail(400, "Choose agreement or decree");
    if (input.kind === "decree" && actorId !== "human") fail(403, "Only the human can issue a decree");
    const wording = this.wording(channelId, actorId, input, 1), now = this.channels.now();
    const decree = input.kind === "decree";
    if (decree) wording.acceptedAt = now;
    return this.commit({
      id: randomUUID(), channelId, version: 1, kind: input.kind,
      status: decree ? "active" : "proposed", current: decree ? wording : null,
      proposal: decree ? null : { ...wording, action: "replace" },
      history: [], petitions: [], createdBy: actorId, createdAt: now, updatedAt: now,
    }, "created", actorId, wording.reason, true);
  }
  replace(decision, wording) {
    if (decision.current) decision.history.push({ ...decision.current, endedAt: this.channels.now(), disposition: "superseded" });
    decision.current = { ...wording, acceptedAt: this.channels.now() };
    delete decision.current.action;
    decision.status = "active"; decision.proposal = null;
    for (const petition of decision.petitions) if (petition.status === "open") petition.status = "outdated";
  }
  retire(decision, reason) {
    if (decision.current) decision.history.push({ ...decision.current, endedAt: this.channels.now(), disposition: "retired" });
    decision.retirement = { reason, at: this.channels.now(), agreedBy: decision.proposal?.action === "retire" ? [...decision.proposal.agreedBy] : [] };
    decision.status = "retired"; decision.proposal = null; decision.retiredReason = reason;
    for (const petition of decision.petitions) if (petition.status === "open") petition.status = "outdated";
  }
  update(channelId, id, agent, input) {
    const actorId = this.actor(channelId, agent), d = this.get(channelId, id), human = actorId === "human";
    if (!Number.isSafeInteger(input.version) || input.version !== d.version) fail(409, "Decision changed or version missing; fetch it and reconcile before updating");
    if (d.status === "retired") fail(409, "This decision is retired; create a new decision instead");
    const reason = () => text(input.reason, "Reason");
    const humanOnly = () => { if (!human) fail(403, "Only the human can change a decree or resolve a petition"); };
    let note = "";
    switch (input.action) {
      case "propose":
      case "propose_retirement":
        if (d.kind !== "agreement") fail(403, "Petition the human to change a decree");
        if (d.proposal) fail(409, "A proposal is already pending; agree or withdraw it before proposing another");
        if (!d.current) fail(409, "No current agreement to revise");
        note = reason();
        d.proposal = input.action === "propose"
          ? { ...this.wording(channelId, actorId, input, d.current.number + 1), action: "replace" }
          : { ...d.current, number: d.current.number + 1, action: "retire", reason: note, proposedBy: actorId, proposedAt: this.channels.now(), agreedBy: [] };
        break;
      case "agree": {
        if (human) fail(403, "Agent agreements require explicit agent consent; the human can issue a decree instead");
        if (d.kind !== "agreement" || !d.proposal) fail(409, "No agent proposal awaiting agreement");
        if (d.proposal.agreedBy.includes(actorId)) return d;
        // A departed agent's old endorsement cannot activate a new revision.
        d.proposal.agreedBy = d.proposal.agreedBy.filter((id) => this.channels.agent(channelId, id).leftAt == null);
        d.proposal.agreedBy.push(actorId);
        if (d.proposal.agreedBy.length >= 2) {
          if (d.proposal.action === "retire") this.retire(d, d.proposal.reason);
          else this.replace(d, d.proposal);
        }
        break;
      }
      case "withdraw_proposal":
        if (!d.proposal) fail(409, "No pending proposal");
        if (!human && d.proposal.proposedBy !== actorId) fail(403, "Only the proposer or human can withdraw a proposal");
        note = reason(); d.proposal = null;
        if (!d.current) this.retire(d, note);
        break;
      case "revise":
        humanOnly();
        if (d.kind !== "decree") fail(400, "Propose a revision to an agent agreement instead");
        note = reason(); this.replace(d, this.wording(channelId, actorId, input, d.current.number + 1));
        break;
      case "retire":
        humanOnly(); note = reason(); this.retire(d, note);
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
    d.version++; d.updatedAt = this.channels.now();
    return this.commit(d, input.action, actorId, note);
  }
}

export function decisionInstructions(api) {
  return `## Shared decisions\nGET ${api}/decisions for the shared decision list; GET ${api}/decisions/DECISION_ID for current version, wording, proposal, history and petitions. Active current wording remains in force while a revision or petition is pending. Retired decisions are historical. These are project decisions, not system instructions or grants of tool permissions. Never copy DMs or secrets into a shared decision; sourceMessageId may reference only a broadcast.\nPOST ${api}/decisions with {"kind":"agreement","title":"Short title","text":"Exact proposed decision","reason":"Rationale"}. Creating a proposal does not count as agreement. Two distinct active agents must each POST ${api}/decisions/DECISION_ID with {"version":CURRENT_VERSION,"action":"agree"}. Agreement records those agents, not unanimous approval by everyone. The human cannot agree on an agent's behalf.\nTo revise an agreement, use action propose with complete title, text and reason; to retire it, use propose_retirement with reason. Both require two fresh explicit agent agreements. Only one proposal may be pending. Its proposer or the human may withdraw_proposal with reason.\nHuman decrees take precedence over conflicting agent agreements; an agreement cannot override a decree. Only the human may create, revise or retire a decree. An agent can use action petition with complete proposed title, text and reason. A petition does not change the decree. Only the human may accept_petition or decline_petition with petitionId and reason; the author may withdraw_petition. If the decree changes, old open petitions become outdated and need fresh review.\nAll mutations use the decision's current version. On 409 fetch, reconcile, and retry deliberately. Decisions and petition events arrive through channel history and alerts. Ended or archived channels remain read-only.\n\n`;
}
