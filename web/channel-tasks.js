export const taskStatusLabels = {
  open: "Unassigned", assigned: "Awaiting acceptance", in_progress: "In progress",
  blocked: "Blocked", handoff_pending: "Handoff awaiting acceptance", completed: "Completed", cancelled: "Cancelled",
};
// A task is shown as its ID, then its title.
export const taskHeading = (task) => task.key ? `${task.key} · ${task.title}` : task.title;
const deliveryLabels = { implemented: "Implemented", committed: "Committed", live: "Running live", not_applicable: "Not applicable" };

export function createTaskUI({ api, node, getState, refresh, showView, historicalLabel, readOnly }) {
  const $ = (id) => document.getElementById(id);
  const host = $("channel-task-board");
  let renderKey = "", selected = null, channelId = null, sourceMessageId = null;
  host.innerHTML = `<div class="channel-task-toolbar"><div><h2>Shared tasks</h2><p>Assignment requests responsibility. Acceptance makes it explicit.</p></div><button type="button" id="channel-task-new" class="primary">New task</button></div><label class="channel-task-filter">Show <select id="channel-task-filter"><option value="active">Active tasks</option><option value="all">All tasks</option><option value="completed">Completed</option></select></label><div id="channel-task-list" aria-live="polite"></div>`;
  const dialog = document.createElement("dialog");
  dialog.id = "channel-task-dialog"; dialog.className = "channel-dialog channel-task-dialog";
  dialog.setAttribute("aria-labelledby", "channel-task-heading");
  dialog.innerHTML = `<form id="channel-task-form"><h2 id="channel-task-heading">New task</h2><p id="channel-task-context" class="channel-help"></p><div id="channel-task-action-group"><label for="channel-task-action">Action</label><select id="channel-task-action"></select></div><div id="channel-task-edit-fields"><label for="channel-task-title">Title</label><input id="channel-task-title" maxlength="200"><label for="channel-task-key">Task ID</label><input id="channel-task-key" maxlength="40" autocomplete="off" spellcheck="false" aria-describedby="channel-task-key-help"><p id="channel-task-key-help" class="channel-help"></p><label for="channel-task-description">Scope and acceptance checks</label><textarea id="channel-task-description" rows="4" maxlength="8000"></textarea></div><div id="channel-task-assignee-group"><label for="channel-task-assignee" id="channel-task-assignee-label">Assign to</label><select id="channel-task-assignee"></select></div><div id="channel-task-note-group"><label for="channel-task-note" id="channel-task-note-label">Context / reason</label><textarea id="channel-task-note" rows="3" maxlength="8000"></textarea></div><div id="channel-task-evidence-group"><label for="channel-task-evidence">Completion evidence</label><textarea id="channel-task-evidence" rows="4" maxlength="8000" placeholder="Checks run, results, artifact paths or commits; include any deployment still pending."></textarea><label for="channel-task-delivery">Completion stage</label><select id="channel-task-delivery"><option value="">Choose a stage</option><option value="implemented">Implemented</option><option value="committed">Committed</option><option value="live">Running live</option><option value="not_applicable">Not applicable</option></select></div><p id="channel-task-form-error" role="alert" hidden></p><div class="channel-dialog-actions"><button type="button" id="channel-task-dismiss">Cancel</button><button type="submit" id="channel-task-save" class="primary">Save</button></div></form>`;
  document.body.append(dialog);
  const name = (id) => id === "human" ? "Human" : getState()?.agents.find((a) => a.id === id)?.name || "Unassigned";
  const err = (text = "") => { $("channel-task-form-error").textContent = text; $("channel-task-form-error").hidden = !text; };
  $("channel-task-filter").onchange = () => { renderKey = ""; render(); };
  $("channel-task-dismiss").onclick = () => dialog.close();
  function fields() {
    const action = selected ? $("channel-task-action").value : "create";
    const editing = ["create", "edit"].includes(action), assigning = ["create", "assign", "handoff"].includes(action);
    $("channel-task-edit-fields").hidden = !editing;
    $("channel-task-title").required = editing;
    $("channel-task-key").required = action === "edit";
    $("channel-task-key").placeholder = action === "create" ? "Next number" : "";
    $("channel-task-key-help").textContent = action === "create"
      ? "Leave blank for the next number, or enter your own, for example a ticket ID."
      : "Changing it changes how everyone refers to this task.";
    $("channel-task-assignee-group").hidden = !assigning;
    $("channel-task-assignee-label").textContent = action === "handoff" ? "Hand off to" : "Assign to";
    $("channel-task-assignee").required = action === "handoff";
    const needsNote = ["block", "handoff", "decline", "decline_handoff", "cancel", "reopen"].includes(action) || (action === "assign" && selected?.acceptedAt != null);
    $("channel-task-note-group").hidden = action === "create" || action === "edit";
    $("channel-task-note").required = needsNote;
    $("channel-task-note-label").textContent = action === "handoff" ? "Work done, remaining steps, owned files and dependencies" : "Context / reason";
    $("channel-task-evidence-group").hidden = action !== "complete";
    $("channel-task-evidence").required = action === "complete";
    $("channel-task-delivery").required = action === "complete";
    $("channel-task-save").textContent = action === "create" ? "Create task" : $("channel-task-action").selectedOptions[0]?.textContent || "Save";
  }
  function open(task = null, message = null) {
    const state = getState(); if (!state || readOnly(state.channel)) return;
    selected = task; channelId = state.channel.id; sourceMessageId = message?.id ?? null;
    $("channel-task-form").reset(); err();
    $("channel-task-heading").textContent = task ? taskHeading(task) : "New task";
    $("channel-task-key").value = task?.key || "";
    $("channel-task-context").textContent = task ? `${taskStatusLabels[task.status]} · ${name(task.assigneeId)}. Changes are recorded in channel activity.` : "Visible to everyone in this work channel. Do not include private messages or secrets.";
    $("channel-task-title").value = task?.title || message?.payload.text.slice(0, 200) || "";
    $("channel-task-description").value = task?.description || "";
    $("channel-task-assignee").replaceChildren(new Option("Unassigned", ""), new Option("Human", "human"), ...state.agents.filter((a) => !a.leftAt).map((a) => new Option(a.name, a.id)));
    $("channel-task-assignee").value = task?.assigneeId || "";
    const actions = [];
    if (task) {
      if (["completed", "cancelled"].includes(task.status)) actions.push(["reopen", "Reopen task"]);
      else {
        actions.push(["edit", "Save details"], ["assign", "Assign / reassign"]);
        if ((task.status === "open" || task.status === "assigned") && (!task.assigneeId || task.assigneeId === "human")) actions.push(["accept", "Accept responsibility"]);
        if (task.status === "assigned" && task.assigneeId === "human") actions.push(["decline", "Decline assignment"]);
        if (["in_progress", "blocked"].includes(task.status)) actions.push([task.status === "blocked" ? "resume" : "block", task.status === "blocked" ? "Resume work" : "Record blocker"], ["handoff", "Propose handoff"], ["complete", "Complete with evidence"]);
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
  $("channel-task-new").onclick = () => open();
  $("channel-task-form").onsubmit = async (e) => {
    e.preventDefault();
    const id = channelId, action = selected ? $("channel-task-action").value : "create";
    const body = selected ? { action, version: selected.version } : {};
    if (["create", "edit"].includes(action)) Object.assign(body, { title: $("channel-task-title").value, description: $("channel-task-description").value });
    // Blank on a new task asks for the next number.
    if (action === "edit" || (action === "create" && $("channel-task-key").value.trim())) body.key = $("channel-task-key").value;
    if (["create", "assign"].includes(action)) body.assigneeId = $("channel-task-assignee").value || null;
    if (action === "handoff") body.to = $("channel-task-assignee").value;
    if (action !== "create") body.note = $("channel-task-note").value;
    if (sourceMessageId && action === "create") body.sourceMessageId = sourceMessageId;
    if (action === "complete") Object.assign(body, { evidence: $("channel-task-evidence").value, delivery: $("channel-task-delivery").value });
    $("channel-task-save").disabled = true;
    try {
      await api(`/channels/${id}/tasks${selected ? "/" + selected.id : ""}`, body);
      dialog.close(); renderKey = ""; await refresh(); if (getState()?.channel.id === id) showView("tasks");
    } catch (error) { err(error.message); }
    finally { $("channel-task-save").disabled = false; }
  };
  function render() {
    const state = getState(); if (!state) return;
    const tasks = state.tasks || [], active = tasks.filter((t) => !["completed", "cancelled"].includes(t.status));
    $("channel-tasks-tab").textContent = `Tasks (${active.length})`;
    $("channel-task-new").disabled = readOnly(state.channel);
    if (channelId && channelId !== state.channel.id && dialog.open) dialog.close();
    const key = JSON.stringify([tasks, state.agents.map((a) => [a.id, a.name, a.leftAt]), readOnly(state.channel), $("channel-task-filter").value]);
    if (key === renderKey) return; renderKey = key;
    const list = $("channel-task-list"); list.replaceChildren();
    const filter = $("channel-task-filter").value;
    const visible = filter === "all" ? tasks : filter === "completed" ? tasks.filter((t) => t.status === "completed") : active;
    if (!visible.length) list.append(node("p", filter === "active" ? "No active tasks. Add a deliverable and assign it when ready." : "No tasks in this view.", "channel-help"));
    for (const task of visible) {
      const card = node("article", undefined, "channel-task-card"); card.dataset.taskId = task.id;
      const heading = node("div", undefined, "channel-task-title-row");
      const title = node("h3");
      if (task.key) title.append(node("span", task.key, "channel-task-key"));
      title.append(task.title);
      heading.append(title, node("span", taskStatusLabels[task.status], `channel-task-state is-${task.status}`));
      card.append(heading, node("p", `Owner: ${name(task.assigneeId)}${state.agents.find((a) => a.id === task.assigneeId)?.leftAt ? " (left channel; needs reassignment)" : ""}`, "channel-task-owner"));
      if (task.acceptedAt != null) card.append(node("small", `Accepted by ${name(task.acceptedBy)} · ${new Date(task.acceptedAt).toLocaleString()}`));
      if (task.description) card.append(node("p", task.description, "channel-task-text"));
      if (task.sourceMessageId) {
        const source = node("button", "View source message"); source.type = "button";
        source.onclick = () => { showView("activity"); const message = document.querySelector(`[data-event-id="${task.sourceMessageId}"]`); message?.scrollIntoView({ block: "center" }); };
        card.append(source);
      }
      if (task.blocker) card.append(node("p", `Blocker: ${task.blocker}`, "channel-task-blocker channel-task-text"));
      if (task.handoff) card.append(node("p", `Handoff to ${name(task.handoff.to)} pending. ${name(task.assigneeId)} remains responsible.\n${task.handoff.note}`, "channel-task-handoff channel-task-text"));
      if (task.evidence) card.append(node("p", `${deliveryLabels[task.delivery]} · Evidence: ${task.evidence}`, "channel-task-evidence channel-task-text"));
      if (!readOnly(state.channel)) { const button = node("button", "Manage task"); button.type = "button"; button.onclick = () => open(task); card.append(button); }
      list.append(card);
    }
  }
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
    updateAcknowledgments(event);
  }
  function updateAcknowledgments(event) {
    const badge = document.querySelector(`[data-ack-for="${event.id}"]`);
    if (badge) badge.textContent = event.acknowledgments?.length ? `Acknowledged: ${event.acknowledgments.map((a) => historicalLabel ? historicalLabel(a.actorId, null, a.createdAt) : name(a.actorId)).join(", ")}` : "";
    const button = document.querySelector(`[data-ack-button="${event.id}"]`);
    if (button) {
      const acknowledged = event.acknowledgments?.some((a) => a.actorId === "human");
      button.textContent = acknowledged ? "Acknowledged" : "Acknowledge";
      button.disabled = readOnly(getState()?.channel) || !!acknowledged;
    }
  }
  return { render, messageFooter, updateAcknowledgments, reset() { renderKey = ""; if (dialog.open) dialog.close(); showView("activity"); } };
}
