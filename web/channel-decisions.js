const when = (ms) => new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const sentence = (parts) => parts.length ? parts[0][0].toUpperCase() + parts.join(" · ").slice(1) : "";

// When a decision was proposed, came into force, and ended.
export function decisionTimes(d, fmt = when) {
  const last = (d.history || []).at(-1), parts = [];
  if (d.status === "retired") {
    if (last?.acceptedAt) parts.push(`decided ${fmt(last.acceptedAt)}`);
    const ended = last?.endedAt ?? d.updatedAt;
    if (ended) parts.push(`${d.overruledBy ? "overruled" : "retired"} ${fmt(ended)}`);
  } else if (d.current?.acceptedAt) {
    parts.push(`decided ${fmt(d.current.acceptedAt)}`);
    if (d.proposal?.proposedAt) parts.push(`change proposed ${fmt(d.proposal.proposedAt)}`);
  } else if (d.proposal?.proposedAt) parts.push(`proposed ${fmt(d.proposal.proposedAt)}`);
  return sentence(parts);
}

// What a pending proposal is waiting for, from the progress the server reports.
// The server decides whether it has taken effect; this only describes it.
export function proposalStatus(progress) {
  if (!progress) return "";
  const { byOrchestrator, needed, supporters, leadApproved } = progress;
  if (byOrchestrator) return `${supporters ? `${supporters} ${supporters === 1 ? "agent supports" : "agents support"} this · waiting` : "Waiting"} for the orchestrator to decide`;
  if (!needed) return "Waiting for the team lead to approve";
  return `${supporters} of ${needed} supporting agents agreed · ${leadApproved ? "approved by the team lead" : "waiting for the team lead to approve"}`;
}

// Who decided the wording in force. A proposal is not in force yet, so it is
// only ever "proposed", with whoever supports it. Older wording was agreed by
// two agents.
export function decidedLabel(revision, name, pending = false) {
  const supporters = revision.agreedBy.length ? ` · supported by ${revision.agreedBy.map(name).join(", ")}` : "";
  if (pending) return `Proposed by ${name(revision.proposedBy)}${supporters}`;
  if (!revision.decidedBy) return revision.agreedBy.length ? `Agreed by ${revision.agreedBy.map(name).join(", ")}` : `Proposed by ${name(revision.proposedBy)}`;
  const who = name(revision.decidedBy), as = { orchestrator: "the orchestrator", "team lead": "the team lead" }[revision.decidedAs];
  // "Decided by the orchestrator (Orchestrator)" says the same thing twice.
  const by = revision.decidedAs === "human" ? "the human" : as ? (who.toLowerCase() === revision.decidedAs ? as : `${as} (${who})`) : who;
  return `Decided by ${by}${supporters}`;
}

// The orchestrator's review when it adopted another agent's proposal, so the
// human can see the proposal was vetted.
export const reviewLine = (revision, name) => revision.review ? `Reviewed by ${name(revision.review.by)} before agreeing: ${revision.review.text}` : null;

// How a flagged decision's review controls look. With an orchestrator, a
// decision it approved shows Endorse already selected: the human delegated to
// it. Endorsing anyway is harmless and only adds the human's own note.
export function reviewView(decision, orchestratorMode) {
  const review = decision.review;
  if (!review) return null;
  const approvedByOrchestrator = orchestratorMode && decision.status === "active" && decision.current?.decidedAs === "orchestrator";
  const lastAnswer = Math.max(0, ...review.explanations.map((e) => e.at));
  return {
    approvedByOrchestrator,
    endorsePressed: !!review.endorsedAt || approvedByOrchestrator,
    endorsed: !!review.endorsedAt,
    explainPending: review.explainRequestedAt != null && lastAnswer < review.explainRequestedAt,
  };
}
// Which decisions go in the review section at the top. With no orchestrator
// they leave it once the human endorses them; with one, they stay, as the
// record of what the orchestrator decided that mattered.
export const inReviewSection = (decision, orchestratorMode) =>
  !!decision.review && decision.status !== "retired" && (orchestratorMode || !decision.review.endorsedAt);

export const flagCriteria = [
  "picks between real alternatives: architecture, data model, interfaces or APIs, libraries, tools",
  "adds or drops scope, or changes the milestones",
  "goes against the requirements or the design",
  "changes something users would notice: behavior, UX, performance, security or privacy",
  "is hard to undo: data formats, migrations, public interfaces, anything outside the repo",
];

export function createDecisionUI({ api, node, getState, refresh, showView, readOnly, orchestratorMode = () => false }) {
  const $ = (id) => document.getElementById(id), host = $("channel-decision-board");
  let renderKey = "", selected = null, action = "create", petitionId = null, channelId = null, sourceId = null;
  host.innerHTML = `<div class="channel-task-toolbar"><div><h2>Shared decisions</h2><p>Agent agreements can be revised. Only you can change human decrees.</p></div><button type="button" id="channel-decision-new" class="primary">New decision</button></div><label class="channel-task-filter">Show <select id="channel-decision-filter"><option value="current">Current and proposed</option><option value="decree">Human decrees</option><option value="agreement">Agent agreements</option><option value="retired">Retired</option><option value="all">All decisions</option></select></label><p id="channel-decision-summary" class="channel-help"></p><section id="channel-decision-review" class="channel-decision-review" aria-labelledby="channel-decision-review-title" hidden><div class="channel-decision-review-heading"><h3 id="channel-decision-review-title"></h3></div><details class="channel-decision-criteria"><summary>What gets flagged?</summary><p id="channel-decision-criteria-intro"></p><ul>${flagCriteria.map((c) => `<li>${c}</li>`).join("")}</ul><p><strong>Not flagged:</strong> naming, internal structure that is easy to change, test layout, the order work gets done in, and choices the requirements or design already made.</p><p><strong>When unsure:</strong> the team flags it, and groups related choices into one decision.</p></details><div id="channel-decision-review-list"></div></section><div id="channel-decision-list" aria-live="polite"></div>`;
  const dialog = document.createElement("dialog");
  dialog.id = "channel-decision-dialog"; dialog.className = "channel-dialog channel-task-dialog";
  dialog.setAttribute("aria-labelledby", "channel-decision-heading");
  dialog.innerHTML = `<form id="channel-decision-form"><h2 id="channel-decision-heading"></h2><p id="channel-decision-context" class="channel-help"></p><pre id="channel-decision-preview" class="channel-decision-wording" hidden></pre><div id="channel-decision-kind-group"><label for="channel-decision-kind">Decision type</label><select id="channel-decision-kind"><option value="decree">Human decree</option><option value="agreement">Agent agreement proposal</option></select></div><div id="channel-decision-wording-fields"><label for="channel-decision-title">Title</label><input id="channel-decision-title" maxlength="200"><label for="channel-decision-text">Decision</label><textarea id="channel-decision-text" rows="5" maxlength="8000"></textarea></div><label for="channel-decision-reason">Reason</label><textarea id="channel-decision-reason" rows="3" maxlength="8000" required></textarea><p id="channel-decision-form-error" role="alert" hidden></p><div class="channel-dialog-actions"><button type="button" id="channel-decision-dismiss">Cancel</button><button type="submit" id="channel-decision-save" class="primary">Save</button></div></form>`;
  document.body.append(dialog);
  const name = (id) => id === "human" ? "Human" : getState()?.agents.find((a) => a.id === id)?.name || "Former member";
  const labels = { create: "New decision", revise: "Revise decree", propose: "Propose revision", propose_retirement: "Propose retirement", retire: "Retire decision", withdraw_proposal: "Withdraw proposal", accept_petition: "Accept petition and revise decree", decline_petition: "Decline petition" };
  function open(decision = null, next = "create", petition = null, source = null) {
    const state = getState(); if (!state || readOnly(state.channel)) return;
    selected = decision; action = next; petitionId = petition?.id || null; channelId = state.channel.id; sourceId = source?.id || null;
    $("channel-decision-form").reset(); $("channel-decision-form-error").hidden = true;
    $("channel-decision-heading").textContent = labels[action];
    $("channel-decision-save").textContent = labels[action];
    const editing = ["create", "revise", "propose"].includes(action);
    $("channel-decision-kind-group").hidden = action !== "create";
    $("channel-decision-wording-fields").hidden = !editing;
    $("channel-decision-title").required = editing; $("channel-decision-text").required = editing;
    $("channel-decision-title").value = decision?.current?.title || source?.payload.text.slice(0, 200) || "";
    $("channel-decision-text").value = decision?.current?.text || source?.payload.text || "";
    $("channel-decision-preview").hidden = !petition;
    $("channel-decision-preview").textContent = petition ? `Requested by ${name(petition.authorId)}\n\n${petition.title}\n${petition.text}\n\nReason: ${petition.reason}` : "";
    const context = () => { $("channel-decision-context").textContent = petition
      ? action === "accept_petition" ? "Accepting replaces the decree with the exact wording below. Its previous wording remains in history." : "Declining records your reason and leaves the decree unchanged."
      : action === "create" ? $("channel-decision-kind").value === "decree" ? "Your decree takes effect immediately. Agents may petition you for changes. Visible to every channel member." : "This is a proposal until the team lead decides it: at once if the orchestrator approves it, otherwise with the agreement of at least half of the other agents. Creating it does not supply their consent. Visible to every channel member."
      : action === "propose" || action === "propose_retirement" ? "The current agreement stays in force until the team lead decides this proposal; the proposal shows what it is waiting for."
      : action === "retire" ? "This decision will stop applying. Its wording and history remain available."
      : action === "withdraw_proposal" ? "Withdraw only the pending proposal. Any current decision stays in force."
      : "Your revised decree takes effect immediately. Open petitions for the old wording become outdated."; };
    $("channel-decision-kind").onchange = context; context(); dialog.showModal();
  }
  $("channel-decision-dismiss").onclick = () => dialog.close();
  $("channel-decision-new").onclick = () => open();
  $("channel-decision-filter").onchange = () => { renderKey = ""; render(); };
  $("channel-decision-form").onsubmit = async (event) => {
    event.preventDefault();
    const id = channelId, body = { reason: $("channel-decision-reason").value };
    if (selected) Object.assign(body, { action, version: selected.version });
    else body.kind = $("channel-decision-kind").value;
    if (["create", "revise", "propose"].includes(action)) Object.assign(body, { title: $("channel-decision-title").value, text: $("channel-decision-text").value });
    if (petitionId) body.petitionId = petitionId;
    if (sourceId) body.sourceMessageId = sourceId;
    $("channel-decision-save").disabled = true;
    try {
      await api(`/channels/${id}/decisions${selected ? "/" + selected.id : ""}`, body);
      dialog.close(); renderKey = ""; await refresh(); if (getState()?.channel.id === id) showView("decisions");
    } catch (error) { $("channel-decision-form-error").textContent = error.message; $("channel-decision-form-error").hidden = false; }
    finally { $("channel-decision-save").disabled = false; }
  };
  function button(parent, label, callback, actionName) {
    const b = node("button", label); b.type = "button"; if (actionName) b.dataset.decisionAction = actionName;
    b.onclick = callback; parent.append(b);
  }
  function wording(parent, revision, pending = false) {
    parent.append(node("h3", revision.title), node("p", revision.text, "channel-task-text"), node("p", `Reason: ${revision.reason}`, "channel-help channel-task-text"));
    parent.append(node("small", `Revision ${revision.number} · ${decidedLabel(revision, name, pending)}`));
    const vetted = reviewLine(revision, name);
    if (vetted) parent.append(node("p", vetted, "channel-task-text channel-decision-vetted"));
    if (revision.sourceMessageId) button(parent, "View source message", () => { showView("activity"); document.querySelector(`[data-event-id="${revision.sourceMessageId}"]`)?.scrollIntoView({ block: "center" }); });
  }
  const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  async function act(decision, body, control) {
    const id = getState()?.channel.id; if (!id) return;
    if (control) control.disabled = true;
    try { await api(`/channels/${id}/decisions/${decision.id}`, { version: decision.version, ...body }); renderKey = ""; await refresh(); }
    catch (error) { if (control) control.disabled = false; alertIn(control?.closest("article"), error.message); }
  }
  function alertIn(card, message) {
    if (!card) return;
    let p = card.querySelector(".channel-decision-error");
    if (!p) { p = node("p", "", "channel-help channel-decision-error"); p.setAttribute("role", "alert"); card.append(p); }
    p.textContent = message;
  }
  // Overrule, Endorse and Explain more, with what each has recorded.
  function reviewControls(card, d, state, orchestrator) {
    const view = reviewView(d, orchestrator);
    if (view.approvedByOrchestrator) card.append(node("p", "The Orchestrator has approved this decision.", "channel-decision-approved"));
    for (const e of d.review.explanations) card.append(node("p", `${name(e.by)} explains · ${time(e.at)}\n${e.text}`, "channel-decision-explanation"));
    if (readOnly(state.channel)) return;
    const row = node("div", undefined, "channel-decision-review-actions");
    const overrule = node("button", "Overrule"); overrule.type = "button"; overrule.setAttribute("aria-expanded", "false"); overrule.dataset.decisionAction = "overrule";
    const endorse = node("button", "Endorse"); endorse.type = "button"; endorse.setAttribute("aria-pressed", String(view.endorsePressed)); endorse.dataset.decisionAction = "endorse";
    endorse.title = "Record that you agree. The agents aren't told.";
    const explain = node("button", "Explain more"); explain.type = "button"; explain.setAttribute("aria-pressed", String(view.explainPending)); explain.dataset.decisionAction = "request_explanation";
    explain.title = "Ask for more detail. Work goes on meanwhile.";
    row.append(overrule, endorse, explain); card.append(row);
    if (view.endorsed) card.append(node("p", `You endorsed this decision · ${time(d.review.endorsedAt)} · The agents aren't told.`, "channel-decision-notice"));
    if (view.explainPending) card.append(node("p", `You asked ${name(d.review.explainRequestedOf)} to explain more · ${time(d.review.explainRequestedAt)} · Their answer will show here.`, "channel-decision-notice"));
    const form = document.createElement("form"); form.className = "channel-decision-overrule"; form.hidden = true;
    const fieldId = `channel-overrule-${d.id}`;
    const label = node("label", "Tell the team what to do instead"); label.htmlFor = fieldId;
    const text = document.createElement("textarea"); text.id = fieldId; text.rows = 3; text.maxLength = 8000; text.required = true;
    const submit = node("button", "Overrule", "primary"); submit.type = "submit";
    const cancel = node("button", "Cancel"); cancel.type = "button";
    const buttons = node("div", undefined, "channel-decision-overrule-row");
    buttons.append(submit, cancel, node("span", "The decision ends and your note goes to the whole team as a decree.", "channel-help"));
    form.append(label, text, buttons); card.append(form);
    const toggle = (open) => { form.hidden = !open; overrule.setAttribute("aria-expanded", String(open)); if (open) text.focus(); else overrule.focus(); };
    overrule.onclick = () => toggle(form.hidden);
    cancel.onclick = () => toggle(false);
    form.onkeydown = (e) => { if (e.key === "Escape") { e.preventDefault(); toggle(false); } };
    form.onsubmit = (e) => { e.preventDefault(); if (text.value.trim()) act(d, { action: "overrule", text: text.value.trim() }, submit); };
    endorse.onclick = () => act(d, { action: "endorse" }, endorse);
    explain.onclick = () => { if (!view.explainPending) act(d, { action: "request_explanation" }, explain); };
  }
  function card(d, state, { review = false, orchestrator = false } = {}) {
    const card = node("article", undefined, `channel-task-card channel-decision-card${review && !orchestrator ? " is-flagged" : ""}`); card.dataset.decisionId = d.id;
    const header = node("div", undefined, "channel-task-title-row");
    header.append(node("strong", d.kind === "decree" ? "Human decree" : "Agent agreement"), node("span", d.status === "active" ? "In force" : d.status === "retired" ? (d.overruledBy ? "Overruled" : "Retired") : "Proposed · not in force", "channel-task-state")); card.append(header);
    const times = decisionTimes(d);
    if (times) card.append(node("p", times, "channel-help channel-decision-times"));
    if (d.current) {
      wording(card, d.current);
      if (d.kind === "decree") card.append(node("p", d.overrules ? "Set by Human to overrule an agent agreement · only the human can change this decree." : "Set by Human · only the human can change this decree.", "channel-decision-authority"));
    } else if (!d.proposal) card.append(node("h3", d.title));
    if (d.status === "retired") card.append(node("p", `${d.overruledBy ? "Overruled" : "Retired"}: ${d.retiredReason}`, "channel-help"));
    if (d.review) {
      const flag = node("p", undefined, "channel-decision-flag");
      flag.append(node("strong", `Flagged by ${name(d.review.flaggedBy)}:`), ` ${d.review.reason}`);
      card.append(flag);
    }
    if (d.proposal) {
      const proposal = node("section", undefined, "channel-decision-proposal");
      proposal.append(node("strong", d.proposal.action === "retire" ? "Proposed retirement · current agreement still applies" : d.current ? "Proposed replacement · current agreement still applies" : "Proposed agreement · not in force yet"));
      wording(proposal, d.proposal, true);
      proposal.append(node("p", proposalStatus(d.proposal.progress), "channel-help"));
      if (!review && !readOnly(state.channel)) button(proposal, "Withdraw proposal", () => open(d, "withdraw_proposal"), "withdraw_proposal");
      card.append(proposal);
    }
    if (d.petitions.length) {
      const petitions = node("details"); petitions.open = d.petitions.some((p) => p.status === "open");
      petitions.append(node("summary", `Petitions (${d.petitions.length})`));
      for (const p of d.petitions) {
        const entry = node("section", undefined, "channel-decision-petition"); entry.dataset.petitionId = p.id;
        entry.append(node("strong", `${name(p.authorId)} · ${p.status} · about revision ${p.targetRevision}`), node("h3", p.title), node("p", p.text, "channel-task-text"), node("p", `Reason: ${p.reason}`, "channel-task-text"));
        if (p.resolution) entry.append(node("p", `Response by ${name(p.resolvedBy)}: ${p.resolution}`, "channel-help"));
        if (p.status === "outdated") entry.append(node("p", "The decree changed. A new petition is needed for the current wording.", "channel-help"));
        if (p.status === "open" && !readOnly(state.channel)) {
          button(entry, "Accept petition", () => open(d, "accept_petition", p), "accept_petition");
          button(entry, "Decline petition", () => open(d, "decline_petition", p), "decline_petition");
        }
        petitions.append(entry);
      }
      card.append(petitions);
    }
    if (d.history.length) {
      const history = node("details"); history.append(node("summary", `Previous wording (${d.history.length})`));
      for (const revision of d.history) { const entry = node("section", undefined, "channel-decision-history"); entry.append(node("strong", revision.disposition)); wording(entry, revision); history.append(entry); }
      card.append(history);
    }
    if (review) reviewControls(card, d, state, orchestrator);
    else if (d.review?.endorsedAt && d.status !== "retired") card.append(node("p", `You endorsed this decision · ${time(d.review.endorsedAt)}`, "channel-decision-notice"));
    // A card under review offers only Overrule, Endorse and Explain more.
    if (!review && !readOnly(state.channel) && d.status !== "retired") {
      if (d.kind === "decree") button(card, "Revise decree", () => open(d, "revise"), "revise");
      else if (!d.proposal) button(card, "Propose revision", () => open(d, "propose"), "propose");
      button(card, "Retire decision", () => open(d, "retire"), "retire");
    }
    return card;
  }
  function render() {
    const state = getState(); if (!state) return;
    const decisions = state.decisions || [], current = decisions.filter((d) => d.status !== "retired"), filter = $("channel-decision-filter").value;
    const orchestrator = orchestratorMode(state);
    $("channel-decisions-tab").textContent = `Decisions (${current.length})`;
    $("channel-decision-new").disabled = readOnly(state.channel);
    for (const b of document.querySelectorAll("[data-decision-from-message]")) b.disabled = readOnly(state.channel);
    const key = JSON.stringify([decisions, state.agents.map((a) => [a.id, a.name]), readOnly(state.channel), filter, orchestrator]);
    if (key === renderKey) return; renderKey = key;
    const pending = current.reduce((n, d) => n + d.petitions.filter((p) => p.status === "open").length, 0);
    $("channel-decision-summary").textContent = `${pending} petition${pending === 1 ? "" : "s"} awaiting your response. Agent agreement means agreement by the named agents, not everyone in the channel.`;
    const reviewing = decisions.filter((d) => inReviewSection(d, orchestrator));
    $("channel-decision-review").hidden = !reviewing.length;
    $("channel-decision-review-title").replaceChildren(orchestrator ? "Important decisions " : "For your review ", node("span", orchestrator ? "· flagged as important. You can still overrule one or ask for more detail." : "· important decisions the team flagged. Nothing is stopped while you review."));
    $("channel-decision-criteria-intro").textContent = orchestrator ? "The orchestrator flags a decision when it:" : "The team flags a decision when it:";
    $("channel-decision-review-list").replaceChildren(...reviewing.map((d) => card(d, state, { review: true, orchestrator })));
    const shown = new Set(reviewing.map((d) => d.id));
    const visible = decisions.filter((d) => !shown.has(d.id) && (filter === "all" || (filter === "retired" ? d.status === "retired" : d.status !== "retired" && (filter === "current" || d.kind === filter))));
    const list = $("channel-decision-list"); list.replaceChildren();
    if (!visible.length) list.append(node("p", reviewing.length ? "No other decisions in this view." : "No decisions in this view. Record a human decree or propose an agent agreement.", "channel-help"));
    for (const d of visible) list.append(card(d, state));
  }
  return { render, reset() { renderKey = ""; if (dialog.open) dialog.close(); }, messageFooter(event, footer) {
    if (event.recipientId) return;
    const b = node("button", "Record decision"); b.type = "button"; b.dataset.decisionFromMessage = event.id;
    b.disabled = readOnly(getState()?.channel); b.onclick = () => open(null, "create", null, event); footer.append(b);
  } };
}
