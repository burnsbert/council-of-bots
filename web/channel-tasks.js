export const taskStatusLabels = {
  open: "Unassigned", assigned: "Awaiting acceptance", in_progress: "In progress",
  blocked: "Blocked", handoff_pending: "Handoff awaiting acceptance", completed: "Completed", cancelled: "Cancelled",
};
// A task is shown as its ID, then its title.
export const taskHeading = (task) => `${task.id} · ${task.title}`;
export function assigneeLabel(a, note = "") {
  const known = (v) => v && v !== "not exposed";
  const roles = a.roles?.includes("orchestrator") ? (/^orchestrator(-\d+)?$/i.test(a.name) ? "" : "Orchestrator") : a.roles?.join(", ");
  return [a.name + note, roles, known(a.model) ? a.model : a.engine, known(a.effort) && a.effort]
    .filter(Boolean).join(" · ");
}
const deliveryLabels = { implemented: "Implemented", committed: "Committed", live: "Running live", not_applicable: "Not applicable" };

export const KIND_LABELS = { research: "Research", requirements: "Requirements", design: "Design", build: "Build", review: "Review", verify: "Verify" };
const DOCUMENT_KINDS = new Set(["research", "requirements", "design"]), CHECK_KINDS = new Set(["review", "verify"]);
// The kind filter: "all", "none" for tasks with no kind, or one kind.
export const kindMatches = (task, filter) => filter === "all" || (filter === "none" ? !task.kind : task.kind === filter);
// A review or verify task whose owner also built some of what it checks. Shown, not enforced.
export function checkedByBuilder(task, tasks) {
  if (!CHECK_KINDS.has(task.kind) || !task.assigneeId || !task.covers?.length) return false;
  const covered = new Set(task.covers.map((id) => id.toLowerCase()));
  return tasks.some((t) => covered.has(t.id.toLowerCase()) && t.assigneeId === task.assigneeId);
}
// Comma- or space-separated task IDs, as typed.
export const parseTaskIds = (text) => [...new Set(text.split(/[\s,]+/).map((id) => id.trim()).filter(Boolean))];

// Finished tasks, completed or cancelled, are shown on their own tab.
export const taskFinished = (task) => task.status === "completed" || task.status === "cancelled";

export function createTaskUI({ api, node, getState, getView, refresh, showView, keepView = () => false, historicalLabel, readOnly, groupTasks = (tasks) => [{ milestone: null, tasks }] }) {
  const $ = (id) => document.getElementById(id);
  const host = $("channel-task-board");
  let renderKey = "", selected = null, channelId = null, sourceMessageId = null;
  host.innerHTML = `<div class="channel-task-toolbar"><div><h2>Shared tasks</h2><p>Assignment requests responsibility. Acceptance makes it explicit.</p></div><div class="channel-task-toolbar-actions"><label class="channel-task-filter">Kind <select id="channel-task-kind-filter"><option value="all">All kinds</option>${Object.entries(KIND_LABELS).map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}<option value="none">No kind</option></select></label><button type="button" id="channel-task-new" class="primary">New task</button></div></div><div id="channel-task-list" aria-live="polite"></div>`;
  const dialog = document.createElement("dialog");
  dialog.id = "channel-task-dialog"; dialog.className = "channel-dialog channel-task-dialog";
  dialog.setAttribute("aria-labelledby", "channel-task-heading");
  dialog.innerHTML = `<form id="channel-task-form"><h2 id="channel-task-heading">New task</h2><p id="channel-task-context" class="channel-help"></p><div id="channel-task-action-group"><label for="channel-task-action">Action</label><select id="channel-task-action"></select></div><div id="channel-task-edit-fields"><label for="channel-task-title">Title</label><input id="channel-task-title" maxlength="200"><label for="channel-task-id">Task ID</label><input id="channel-task-id" maxlength="40" autocomplete="off" spellcheck="false" aria-describedby="channel-task-id-help"><p id="channel-task-id-help" class="channel-help"></p><label for="channel-task-description">Scope and acceptance checks</label><textarea id="channel-task-description" rows="4" maxlength="8000"></textarea><label for="channel-task-kind">Kind</label><select id="channel-task-kind" aria-describedby="channel-task-kind-help"><option value="">No kind</option>${Object.entries(KIND_LABELS).map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select><p id="channel-task-kind-help" class="channel-help"></p><div id="channel-task-covers-group"><label for="channel-task-covers">Tasks it checks</label><input id="channel-task-covers" autocomplete="off" spellcheck="false" placeholder="COB-3, COB-4"></div><label for="channel-task-depends">Wait for task IDs</label><input id="channel-task-depends" placeholder="COB-1, COB-2" autocomplete="off"><label for="channel-task-scopes">Exclusive files or resources</label><textarea id="channel-task-scopes" rows="2" placeholder="src/payments&#10;@ios-simulator"></textarea><p class="channel-help">One relative path or @resource per line. Acceptance reserves these across Council tasks. Blocked tasks keep their reservations.</p><div id="channel-task-milestone-group"><label for="channel-task-milestone">Milestone</label><select id="channel-task-milestone"></select></div></div><div id="channel-task-assignee-group"><label for="channel-task-assignee" id="channel-task-assignee-label">Assign to</label><select id="channel-task-assignee"></select></div><div id="channel-task-note-group"><label for="channel-task-note" id="channel-task-note-label">Context / reason</label><textarea id="channel-task-note" rows="3" maxlength="8000"></textarea></div><div id="channel-task-evidence-group"><div id="channel-task-file-group"><label for="channel-task-file">Document path</label><input id="channel-task-file" autocomplete="off" spellcheck="false" aria-describedby="channel-task-file-help"><p id="channel-task-file-help" class="channel-help">In the channel folder or the project folder. It's added to the Files tab.</p></div><div id="channel-task-outcome-group"><label for="channel-task-outcome">Outcome</label><select id="channel-task-outcome"><option value="">Choose pass or fail</option><option value="pass">Pass</option><option value="fail">Fail</option></select></div><label for="channel-task-evidence">Completion evidence</label><textarea id="channel-task-evidence" rows="4" maxlength="8000" placeholder="Checks run, results, artifact paths or commits; include any deployment still pending."></textarea><div id="channel-task-delivery-group"><label for="channel-task-delivery">Completion stage</label><select id="channel-task-delivery"><option value="">Choose a stage</option><option value="implemented">Implemented</option><option value="committed">Committed</option><option value="live">Running live</option><option value="not_applicable">Not applicable</option></select></div></div><p id="channel-task-form-error" role="alert" hidden></p><div class="channel-dialog-actions"><button type="button" id="channel-task-dismiss">Cancel</button><button type="submit" id="channel-task-save" class="primary">Save</button></div></form>`;
  document.body.append(dialog);
  const name = (id) => id === "human" ? "Human" : getState()?.agents.find((a) => a.id === id)?.name || "Unassigned";
  const err = (text = "") => { $("channel-task-form-error").textContent = text; $("channel-task-form-error").hidden = !text; };
  $("channel-task-dismiss").onclick = () => dialog.close();
  function fields() {
    const action = selected ? $("channel-task-action").value : "create";
    const editing = ["create", "edit"].includes(action), assigning = ["create", "assign", "handoff"].includes(action);
    $("channel-task-edit-fields").hidden = !editing;
    $("channel-task-title").required = editing;
    $("channel-task-id").required = action === "edit";
    $("channel-task-id").placeholder = action === "create" ? "Next number" : "";
    $("channel-task-id-help").textContent = action === "create"
      ? "Leave blank for the next number, or follow this project's own naming, for example a ticket ID."
      : "Changing it changes how everyone refers to this task.";
    $("channel-task-assignee-group").hidden = !assigning;
    $("channel-task-assignee-label").textContent = action === "handoff" ? "Hand off to" : "Assign to";
    $("channel-task-assignee").required = action === "handoff";
    const needsNote = ["block", "handoff", "decline", "decline_handoff", "cancel", "reopen"].includes(action) || (action === "assign" && selected?.acceptedAt != null);
    $("channel-task-note-group").hidden = action === "create" || action === "edit";
    $("channel-task-note").required = needsNote;
    $("channel-task-note-label").textContent = action === "handoff" ? "Work done, remaining steps, owned files and dependencies" : "Context / reason";
    const kind = editing ? $("channel-task-kind").value : selected?.kind || "";
    $("channel-task-kind-help").textContent = DOCUMENT_KINDS.has(kind) ? "Finishes with a document, added to the Files tab."
      : CHECK_KINDS.has(kind) ? "Checks other tasks and finishes with a pass or a fail. Best done by someone who didn't build them."
      : kind === "build" ? "Produces part of the product." : "Leave it as No kind when none fits.";
    $("channel-task-covers-group").hidden = !CHECK_KINDS.has(kind);
    const completing = action === "complete", documentKind = completing && DOCUMENT_KINDS.has(kind), checkKind = completing && CHECK_KINDS.has(kind);
    $("channel-task-evidence-group").hidden = !completing;
    $("channel-task-file-group").hidden = !documentKind;
    $("channel-task-file").required = documentKind;
    $("channel-task-outcome-group").hidden = !checkKind;
    $("channel-task-outcome").required = checkKind;
    // Documents and checks default to Not applicable, so the stage is asked only for other work.
    $("channel-task-delivery-group").hidden = documentKind || checkKind;
    $("channel-task-evidence").required = completing && !documentKind;
    $("channel-task-delivery").required = completing && !documentKind && !checkKind;
    $("channel-task-save").textContent = action === "create" ? "Create task" : $("channel-task-action").selectedOptions[0]?.textContent || "Save";
  }
  function open(task = null, message = null) {
    const state = getState(); if (!state || readOnly(state.channel)) return;
    selected = task; channelId = state.channel.id; sourceMessageId = message?.id ?? null;
    $("channel-task-form").reset(); err();
    $("channel-task-heading").textContent = task ? taskHeading(task) : "New task";
    $("channel-task-id").value = task?.id || "";
    $("channel-task-context").textContent = task ? `${taskStatusLabels[task.status]} · ${name(task.assigneeId)}. Changes are recorded in channel activity.` : "Visible to everyone in this work channel. Do not include private messages or secrets.";
    $("channel-task-title").value = task?.title || message?.payload.text.slice(0, 200) || "";
    $("channel-task-description").value = task?.description || "";
    $("channel-task-kind").value = task?.kind || "";
    // Tasks are scheduled only in planned or active milestones; a task's own stays listed.
    const schedulable = (state.milestones || []).filter((m) => m.status === "planned" || m.status === "active" || m.id === task?.milestoneId);
    $("channel-task-milestone").replaceChildren(new Option("Unscheduled", ""), ...schedulable.map((m) => new Option(`${m.id} · ${m.title}`, m.id)));
    $("channel-task-milestone").value = task?.milestoneId || "";
    $("channel-task-milestone-group").hidden = !schedulable.length;
    $("channel-task-depends").value = (task?.dependsOn || []).join(", ");
    $("channel-task-scopes").value = (task?.writeScopes || []).join("\n");
    $("channel-task-covers").value = (task?.covers || []).join(", ");
    $("channel-task-assignee").replaceChildren(new Option("Unassigned", ""), new Option("Human", "human"), ...state.agents.filter((a) => !a.leftAt && state.seats.some((s) => s.agentId === a.id) && !(state.channel.orchestrationOnly && a.id === state.channel.orchestratorId)).map((a) => new Option(assigneeLabel(a), a.id)));
    $("channel-task-assignee").value = task?.assigneeId || "";
    const actions = [];
    if (task) {
      if (["completed", "cancelled"].includes(task.status)) actions.push(["reopen", "Reopen task"]);
      else {
        actions.push(["edit", "Save details"], ["assign", "Assign / reassign"]);
        if ((task.status === "open" || task.status === "assigned") && (!task.assigneeId || task.assigneeId === "human")) actions.push(["accept", "Accept responsibility"]);
        if (task.status === "assigned" && task.assigneeId === "human") actions.push(["decline", "Decline assignment"]);
        if (["in_progress", "blocked"].includes(task.status)) actions.push([task.status === "blocked" ? "resume" : "block", task.status === "blocked" ? "Resume work" : "Record blocker"], ["handoff", "Propose handoff"], ["complete", "Complete with evidence"]);
        if (task.status === "in_progress" && task.readiness?.waitingOn?.length) actions.push(["resume", "Resume after rechecking inputs"]);
        if (task.status === "handoff_pending") {
          if (task.handoff.to === "human") actions.push(["accept_handoff", "Accept handoff"], ["decline_handoff", "Decline handoff"]);
          actions.push(["cancel_handoff", "Cancel handoff"]);
        }
        actions.push(["cancel", "Cancel task"]);
      }
    }
    $("channel-task-action").replaceChildren(...actions.map(([v, label]) => new Option(label, v)));
    $("channel-task-action-group").hidden = !task;
    fields(); dialog.showModal();
  }
  $("channel-task-action").onchange = fields;
  $("channel-task-kind").onchange = fields;
  $("channel-task-new").onclick = () => open();
  $("channel-task-kind-filter").onchange = () => render();
  $("channel-task-form").onsubmit = async (e) => {
    e.preventDefault();
    const id = channelId, action = selected ? $("channel-task-action").value : "create";
    const body = selected ? { action, version: selected.version } : {};
    if (["create", "edit"].includes(action)) {
      Object.assign(body, { title: $("channel-task-title").value, description: $("channel-task-description").value, kind: $("channel-task-kind").value || null });
      // Sent only when changed, so editing a task in a finished milestone keeps it there.
      const milestoneId = $("channel-task-milestone").value || null;
      if (!$("channel-task-milestone-group").hidden && milestoneId !== (selected?.milestoneId || null)) body.milestoneId = milestoneId;
      body.dependsOn = parseTaskIds($("channel-task-depends").value);
      body.writeScopes = $("channel-task-scopes").value.split("\n").map((s) => s.trim()).filter(Boolean);
      if (CHECK_KINDS.has(body.kind)) body.covers = parseTaskIds($("channel-task-covers").value);
      if (body.kind === "verify" && body.covers.length && !body.dependsOn.length) body.dependsOn = body.covers;
    }
    // Blank on a new task asks for the next number.
    if (action === "edit" || (action === "create" && $("channel-task-id").value.trim())) body.id = $("channel-task-id").value;
    if (["create", "assign"].includes(action)) body.assigneeId = $("channel-task-assignee").value || null;
    if (action === "handoff") body.to = $("channel-task-assignee").value;
    if (action !== "create") body.note = $("channel-task-note").value;
    if (sourceMessageId && action === "create") body.sourceMessageId = sourceMessageId;
    if (action === "complete") {
      Object.assign(body, { evidence: $("channel-task-evidence").value });
      if (DOCUMENT_KINDS.has(selected.kind)) body.file = $("channel-task-file").value;
      else if (CHECK_KINDS.has(selected.kind)) body.outcome = $("channel-task-outcome").value;
      else body.delivery = $("channel-task-delivery").value;
    }
    $("channel-task-save").disabled = true;
    try {
      await api(`/channels/${id}/tasks${selected ? "/" + selected.id : ""}`, body);
      dialog.close(); renderKey = ""; await refresh(); if (getState()?.channel.id === id && !keepView()) showView(getView() === "completed" ? "completed" : "tasks");
    } catch (error) { err(error.message); }
    finally { $("channel-task-save").disabled = false; }
  };
  function render() {
    const state = getState(); if (!state) return;
    const tasks = state.tasks || [], active = tasks.filter((t) => !taskFinished(t)), finished = tasks.filter(taskFinished);
    $("channel-tasks-tab").textContent = `Active tasks (${active.length})`;
    $("channel-completed-tab").textContent = `Completed tasks (${finished.length})`;
    const view = getView() === "completed" ? "completed" : "active";
    $("channel-task-new").disabled = readOnly(state.channel);
    if (channelId && channelId !== state.channel.id && dialog.open) dialog.close();
    const kindFilter = $("channel-task-kind-filter").value;
    const milestones = state.milestones || [];
    const key = JSON.stringify([tasks, state.agents.map((a) => [a.id, a.name, a.leftAt]), readOnly(state.channel), view, kindFilter, milestones.map((m) => [m.id, m.title, m.status, m.position])]);
    if (key === renderKey) return; renderKey = key;
    const list = $("channel-task-list"); list.replaceChildren();
    const all = view === "completed" ? finished : active, visible = all.filter((t) => kindMatches(t, kindFilter));
    if (!visible.length) list.append(node("p", all.length ? "No tasks of this kind here." : view === "active" ? "No active tasks. Add a deliverable and assign it when ready." : "No completed or cancelled tasks yet.", "channel-help"));
    // Active work is grouped by milestone; finished work is one list.
    const groups = view === "active" ? groupTasks(visible, milestones) : [{ milestone: null, tasks: visible }];
    const grouped = groups.length > 1 || groups[0]?.milestone;
    for (const group of groups) {
      if (grouped) list.append(node("h3", group.milestone ? `${group.milestone.id} · ${group.milestone.title}${group.milestone.status === "active" ? " (active)" : ""}` : "Unscheduled", "channel-milestone-section"));
      for (const task of group.tasks) list.append(taskCard(task, state, tasks, milestones));
    }
  }
  function taskCard(task, state, tasks, milestones) {
    const card = node("article", undefined, "channel-task-card"); card.dataset.taskId = task.id;
    const heading = node("div", undefined, "channel-task-title-row");
    const title = node("h3");
    title.append(node("span", task.id, "channel-task-id"));
    if (task.kind) title.append(node("span", KIND_LABELS[task.kind] || task.kind, `channel-task-kind is-${task.kind}`));
    const milestone = task.milestoneId && milestones.find((m) => m.id.toLowerCase() === task.milestoneId.toLowerCase());
    if (milestone) { const chip = node("span", milestone.id, "channel-task-milestone"); chip.title = milestone.title; title.append(chip); }
    title.append(task.title);
    heading.append(title, node("span", taskStatusLabels[task.status], `channel-task-state is-${task.status}`));
    card.append(heading, node("p", `Owner: ${name(task.assigneeId)}${state.agents.find((a) => a.id === task.assigneeId)?.leftAt ? " (left channel; needs reassignment)" : ""}`, "channel-task-owner"));
    if (task.dependsOn?.length) card.append(node("small", "Requires " + task.dependsOn.join(", ")));
    if (task.writeScopes?.length) card.append(node("small", (task.readiness?.holdsScopes ? "Reserved " : "Scopes ") + task.writeScopes.join(", ")));
    for (const reason of task.readiness?.reasons || []) card.append(node("p", reason, "channel-help"));
    if (task.acceptedAt != null) card.append(node("small", `Accepted by ${name(task.acceptedBy)} · ${new Date(task.acceptedAt).toLocaleString()}`));
    if (task.description) card.append(node("p", task.description, "channel-task-text"));
    if (task.covers?.length) card.append(node("p", `Checks ${task.covers.join(", ")}`, "channel-task-owner"));
    if (checkedByBuilder(task, tasks)) card.append(node("p", "Checked by its builder: the owner also built work it checks.", "channel-task-blocker"));
    if (task.outcome) card.append(node("p", task.outcome === "pass" ? "Outcome: Pass" : "Outcome: Fail", `channel-task-outcome is-${task.outcome}`));
    if (task.sourceMessageId) {
      const source = node("button", "View source message"); source.type = "button";
      source.onclick = () => { showView("activity"); const message = document.querySelector(`[data-event-id="${task.sourceMessageId}"]`); message?.scrollIntoView({ block: "center" }); };
      card.append(source);
    }
    if (task.blocker) card.append(node("p", `Blocker: ${task.blocker}`, "channel-task-blocker channel-task-text"));
    if (task.handoff) card.append(node("p", `Handoff to ${name(task.handoff.to)} pending. ${name(task.assigneeId)} remains responsible.\n${task.handoff.note}`, "channel-task-handoff channel-task-text"));
    if (task.evidence) card.append(node("p", `${deliveryLabels[task.delivery]} · Evidence: ${task.evidence}`, "channel-task-evidence channel-task-text"));
    if (!readOnly(state.channel)) { const button = node("button", "Manage task"); button.type = "button"; button.onclick = () => open(task); card.append(button); }
    return card;
  }
  const controls = new WeakMap();
  function messageFooter(event, footer) {
    const badge = node("span", "", "channel-acknowledgments"); badge.dataset.ackFor = event.id; footer.append(badge);
    if (event.authorId !== "human" && (!event.recipientId || event.recipientId === "human")) {
      const button = node("button", "Acknowledge"); button.type = "button"; button.dataset.ackButton = event.id;
      button.title = "Confirms acknowledgment only; does not accept responsibility";
      button.disabled = readOnly(getState()?.channel) || event.acknowledgments?.some((a) => a.actorId === "human");
      button.onclick = async () => {
        button.disabled = true;
        try { await api(`/channels/${getState().channel.id}/messages/${event.id}/ack`, {}); await refresh(); }
        catch (error) { button.disabled = false; badge.textContent = error.message; }
      }; footer.append(button);
    }
    if (!event.recipientId) { const button = node("button", "Create task"); button.type = "button"; button.dataset.taskFromMessage = event.id; button.disabled = readOnly(getState()?.channel); button.onclick = () => open(null, event); footer.append(button); }
    controls.set(event, { badge, button: footer.querySelector("[data-ack-button]") });
    updateAcknowledgments(event);
  }
  function updateAcknowledgments(event) {
    const { badge, button } = controls.get(event) || {};
    if (badge) badge.textContent = event.acknowledgments?.length ? `Acknowledged: ${event.acknowledgments.map((a) => historicalLabel ? historicalLabel(a.actorId, null, a.createdAt) : name(a.actorId)).join(", ")}` : "";
    if (button) {
      const acknowledged = event.acknowledgments?.some((a) => a.actorId === "human");
      button.textContent = acknowledged ? "Acknowledged" : "Acknowledge";
      button.disabled = readOnly(getState()?.channel) || !!acknowledged;
    }
  }
  return { open, render, messageFooter, updateAcknowledgments, reset() { renderKey = ""; if (dialog.open) dialog.close(); showView("activity"); } };
}
