// The Milestones tab: the project's stages in order. The active one is open
// at the top, planned ones follow and can be reordered, and done or dropped
// ones fold away at the bottom. With no orchestrator, the team lead's changes
// are tentative until the human confirms or undoes them.

export const milestoneStatusLabels = { planned: "Planned", active: "Active", done: "Done", dropped: "Dropped" };
export const progressText = (m) => `${m.tasks?.finished ?? 0}/${m.tasks?.total ?? 0}`;
// The active milestone, for the channel header.
export const activeMilestone = (state) => (state?.milestones || []).find((m) => m.status === "active") || null;
export function headerLine(state) {
  const m = activeMilestone(state);
  return m ? `${m.id} · ${m.title} · ${progressText(m)}` : "";
}
const actionLabels = { create: "added", edit: "edited", move: "moved", start: "started", complete: "completed", drop: "dropped", reopen: "reopened" };
// What the tentative chip says the lead did.
export const tentativeText = (m, name) => m.tentative ? `Tentative: ${name(m.tentative.by)} ${actionLabels[m.tentative.action] || m.tentative.action} this` : "";

// Active tasks grouped for the task tab: the active milestone's first, then
// unscheduled work, then the planned milestones in order.
export function groupTasks(tasks, milestones) {
  if (!milestones?.length) return [{ milestone: null, tasks }];
  const byId = new Map(milestones.map((m) => [m.id.toLowerCase(), m]));
  const of = (t) => (t.milestoneId && byId.get(t.milestoneId.toLowerCase())) || null;
  const active = milestones.filter((m) => m.status === "active");
  const later = milestones.filter((m) => m.status !== "active");
  const groups = [
    ...active.map((m) => ({ milestone: m, tasks: tasks.filter((t) => of(t) === m) })),
    { milestone: null, tasks: tasks.filter((t) => !of(t)) },
    ...later.map((m) => ({ milestone: m, tasks: tasks.filter((t) => of(t) === m) })),
  ];
  return groups.filter((g) => g.tasks.length);
}

export function createMilestoneUI({ api, node, getState, refresh, showView, readOnly }) {
  const $ = (id) => document.getElementById(id);
  const host = $("channel-milestone-board");
  let renderKey = "", target = null, action = null;
  // What the human opened stays open when the list is drawn again.
  const opened = new Set();
  const remembered = (details, key) => {
    details.open = opened.has(key);
    details.ontoggle = () => (details.open ? opened.add(key) : opened.delete(key));
    return details;
  };
  host.innerHTML = `<div class="channel-task-toolbar"><div><h2>Milestones</h2><p class="channel-help">The project's stages, in order. One is active at a time, and each says when it's done.</p></div><button type="button" id="channel-milestone-new" class="primary">New milestone</button></div><div id="channel-milestone-list" aria-live="polite"></div>`;
  const dialog = document.createElement("dialog");
  dialog.id = "channel-milestone-dialog"; dialog.className = "channel-dialog";
  dialog.setAttribute("aria-labelledby", "channel-milestone-heading");
  dialog.innerHTML = `<form id="channel-milestone-form"><h2 id="channel-milestone-heading"></h2><p id="channel-milestone-context" class="channel-help"></p><div id="channel-milestone-wording"><label for="channel-milestone-title">Title</label><input id="channel-milestone-title" maxlength="200"><label for="channel-milestone-outcome">Done when</label><textarea id="channel-milestone-outcome" rows="3" maxlength="4000" placeholder="What must be true for this stage to be complete"></textarea></div><div id="channel-milestone-text-group"><label for="channel-milestone-text" id="channel-milestone-text-label"></label><textarea id="channel-milestone-text" rows="3" maxlength="8000"></textarea></div><p id="channel-milestone-error" role="alert" hidden></p><div class="channel-dialog-actions"><button type="button" id="channel-milestone-cancel">Cancel</button><button type="submit" id="channel-milestone-save" class="primary"></button></div></form>`;
  document.body.append(dialog);
  const name = (id) => id === "human" ? "Human" : getState()?.agents.find((a) => a.id === id)?.name || "Former member";
  const err = (text = "") => { $("channel-milestone-error").textContent = text; $("channel-milestone-error").hidden = !text; };
  $("channel-milestone-cancel").onclick = () => dialog.close();
  // create, edit, complete, drop, reopen and undo go through the dialog.
  const forms = {
    create: { heading: "New milestone", save: "Add milestone" },
    edit: { heading: "Edit milestone", save: "Save" },
    complete: { heading: "Complete milestone", save: "Complete", text: "Evidence it's done", required: true },
    drop: { heading: "Drop milestone", save: "Drop", text: "Why it's dropped", required: true, context: "Its unfinished tasks become unscheduled." },
    reopen: { heading: "Reopen milestone", save: "Reopen", text: "What remains to be done", required: true, context: "It goes back to planned." },
    undo: { heading: "Undo the team lead's change", save: "Undo change", text: "Why (optional; the team lead is told)", required: false },
  };
  function open(kind, m = null) {
    const state = getState(); if (!state || readOnly(state.channel)) return;
    target = m; action = kind; err(); $("channel-milestone-form").reset();
    const form = forms[kind];
    $("channel-milestone-heading").textContent = m ? `${form.heading}: ${m.id} · ${m.title}` : form.heading;
    let context = form.context || "";
    if (kind === "complete" && m.lastVerify?.outcome !== "pass")
      context = m.lastVerify ? `The latest verify task, ${m.lastVerify.taskId}, ${m.lastVerify.outcome === "stale" ? "is out of date" : "failed"}. Completing it anyway is recorded.` : "No verify task has passed in this milestone. Completing it anyway is recorded.";
    if (kind === "complete" && m.blockers?.length)
      context = "Override outstanding work? " + m.blockers.map((b) => b.id + " is " + b.reason).join(", ") + ". Your explanation will be recorded.";
    $("channel-milestone-context").textContent = context; $("channel-milestone-context").hidden = !context;
    const wording = kind === "create" || kind === "edit";
    $("channel-milestone-wording").hidden = !wording;
    $("channel-milestone-title").required = $("channel-milestone-outcome").required = wording;
    $("channel-milestone-title").value = m?.title || ""; $("channel-milestone-outcome").value = m?.outcome || "";
    $("channel-milestone-text-group").hidden = !form.text;
    $("channel-milestone-text-label").textContent = form.text || "";
    $("channel-milestone-text").required = !!form.required;
    $("channel-milestone-save").textContent = form.save;
    // A successful save leaves the button disabled behind the closed dialog.
    $("channel-milestone-save").disabled = false;
    dialog.showModal();
  }
  $("channel-milestone-new").onclick = () => open("create");
  async function send(m, body, control) {
    const id = getState()?.channel.id; if (!id) return;
    if (control) control.disabled = true;
    try {
      await api(`/channels/${id}/milestones${m ? "/" + m.id : ""}`, m ? { version: m.version, ...body } : body);
      renderKey = ""; await refresh(); return true;
    } catch (error) {
      if (control) control.disabled = false;
      if (dialog.open) err(error.message); else alertIn(control?.closest("article"), error.message);
      return false;
    }
  }
  function alertIn(card, message) {
    if (!card) return;
    let p = card.querySelector(".channel-milestone-alert");
    if (!p) { p = node("p", "", "channel-help channel-decision-error channel-milestone-alert"); p.setAttribute("role", "alert"); card.append(p); }
    p.textContent = message;
  }
  $("channel-milestone-form").onsubmit = async (e) => {
    e.preventDefault();
    const text = $("channel-milestone-text").value.trim();
    const body = action === "create" || action === "edit"
      ? { ...(action === "edit" ? { action } : {}), title: $("channel-milestone-title").value, outcome: $("channel-milestone-outcome").value }
      : { action, ...(action === "complete" ? { evidence: text } : { note: text }) };
    if (await send(action === "create" ? null : target, body, $("channel-milestone-save"))) dialog.close();
    else $("channel-milestone-save").disabled = false;
  };
  const button = (parent, label, onclick, extra = "") => {
    const b = node("button", label, extra); b.type = "button"; b.onclick = onclick; parent.append(b); return b;
  };
  // prev and next: the planned milestones on either side, which the move buttons step past.
  function card(m, state, { prev = null, next = null } = {}) {
    const article = node("article", undefined, `channel-task-card channel-milestone-card is-${m.status}${m.tentative ? " is-tentative" : ""}`);
    article.dataset.milestoneId = m.id;
    const heading = node("div", undefined, "channel-task-title-row");
    const title = node("h3"); title.append(node("span", m.id, "channel-task-id"), m.title);
    const chips = node("span", undefined, "channel-milestone-chips");
    chips.append(node("span", milestoneStatusLabels[m.status], `channel-task-state is-${m.status}`));
    if (m.tentative) chips.append(node("span", m.tentative.contested ? "Contested" : "Tentative", `channel-milestone-chip ${m.tentative.contested ? "is-contested" : "is-tentative"}`));
    heading.append(title, chips); article.append(heading);
    article.append(node("p", `Done when: ${m.outcome}`, "channel-task-text"));
    const tasks = (state.tasks || []).filter((t) => t.milestoneId?.toLowerCase() === m.id.toLowerCase() && t.status !== "cancelled");
    article.append(node("p", `${progressText(m)} tasks done${m.lastVerify ? ` · Latest verify: ${m.lastVerify.taskId} ${m.lastVerify.outcome === "pass" ? "passed" : m.lastVerify.outcome === "stale" ? "out of date" : "failed"}` : ""}`, "channel-task-owner"));
    if (m.status === "active" && m.blockers?.length)
      article.append(node("p", "Outstanding work · " + m.blockers.map((b) => b.id + " " + b.reason).join(", "), "channel-help"));
    if (m.completedWithoutVerify && m.status === "done") article.append(node("p", "Human override · completed with missing evidence or outstanding work.", "channel-help"));
    if (m.status === "done" && m.evidence) article.append(node("p", `Evidence: ${m.evidence}`, "channel-task-text channel-task-evidence"));
    for (const n of m.notes || []) article.append(node("p", `${name(n.by)} ${n.action === "undo" ? "undid a change" : n.action === "drop" ? "dropped it" : "reopened it"}: ${n.text}`, "channel-help"));
    // The task list starts collapsed.
    if (tasks.length) {
      const box = remembered(node("details", undefined, "channel-milestone-task-list"), "tasks:" + m.id);
      box.append(node("summary", `Tasks (${tasks.length})`));
      const list = node("ul", undefined, "channel-milestone-tasks");
      for (const t of tasks) list.append(node("li", `${t.id} · ${t.title} · ${t.status === "completed" ? "Done" : t.status.replaceAll("_", " ")}`));
      box.append(list);
      article.append(box);
    }
    if (m.tentative) {
      const box = node("div", undefined, "channel-milestone-tentative");
      box.append(node("p", `${tentativeText(m, name)}. It's in effect now; confirm it or undo it.`));
      for (const o of m.tentative.objections) box.append(node("p", `${name(o.by)} objects: ${o.reason}`, "channel-milestone-objection"));
      if (m.tentative.contested) box.append(node("p", "More than half of the other agents object. The team lead should discuss it before going on.", "channel-help"));
      if (!readOnly(state.channel)) {
        const row = node("div", undefined, "channel-decision-review-actions");
        button(row, "Confirm", () => send(m, { action: "confirm" }, row.firstChild), "primary");
        button(row, "Undo", () => open("undo", m));
        box.append(row);
      }
      article.append(box);
    }
    if (!readOnly(state.channel)) {
      const row = node("div", undefined, "channel-milestone-actions");
      if (m.status === "planned") {
        const active = (state.milestones || []).some((x) => x.status === "active");
        const start = button(row, "Start", (e) => send(m, { action: "start" }, e.currentTarget));
        if (active) { start.disabled = true; start.title = "Complete or drop the active milestone first"; }
        const up = button(row, "Move up", (e) => send(m, { action: "move", before: prev.id }, e.currentTarget)); up.disabled = !prev; up.setAttribute("aria-label", `Move ${m.id} up`);
        // Just after the next one: its place once this one is taken out.
        const down = button(row, "Move down", (e) => send(m, { action: "move", position: next.position }, e.currentTarget)); down.disabled = !next; down.setAttribute("aria-label", `Move ${m.id} down`);
      }
      if (m.status === "active") button(row, "Complete", () => open("complete", m));
      if (m.status === "planned" || m.status === "active") { button(row, "Edit", () => open("edit", m)); button(row, "Drop", () => open("drop", m)); }
      if (m.status === "done" || m.status === "dropped") button(row, "Reopen", () => open("reopen", m));
      article.append(row);
    }
    return article;
  }
  function render() {
    const state = getState(); if (!state) return;
    const milestones = state.milestones || [];
    const active = milestones.filter((m) => m.status === "active"), planned = milestones.filter((m) => m.status === "planned");
    $("channel-milestones-tab").textContent = `Milestones (${active.length + planned.length})`;
    $("channel-milestone-new").disabled = readOnly(state.channel);
    const key = JSON.stringify([milestones, (state.tasks || []).map((t) => [t.id, t.title, t.status, t.milestoneId]), state.agents.map((a) => [a.id, a.name]), readOnly(state.channel)]);
    if (key === renderKey) return; renderKey = key;
    const list = $("channel-milestone-list"); list.replaceChildren();
    if (!milestones.length) { list.append(node("p", "No milestones yet. The team lead plans them, or add one here.", "channel-help")); return; }
    for (const m of active) list.append(card(m, state));
    if (planned.length) list.append(node("h3", "Planned", "channel-milestone-section"));
    planned.forEach((m, i) => list.append(card(m, state, { prev: planned[i - 1] || null, next: planned[i + 1] || null })));
    for (const [status, label] of [["done", "Done"], ["dropped", "Dropped"]]) {
      const items = milestones.filter((m) => m.status === status);
      if (!items.length) continue;
      const details = remembered(node("details", undefined, "channel-milestone-closed"), "section:" + status);
      details.dataset.status = status;
      details.append(node("summary", `${label} (${items.length})`));
      for (const m of items) details.append(card(m, state));
      list.append(details);
    }
  }
  return { render, reset() { renderKey = ""; opened.clear(); if (dialog.open) dialog.close(); } };
}
