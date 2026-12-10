export const INTERVAL_CHOICES = [[5, "Every 5 min"], [15, "Every 15 min"], [30, "Every 30 min"], [60, "Every 60 min"], [0, "Manual only"]];

// "Last updated: <time> (by <who>)", or "Not updated yet".
export function updatedLabel(summary, formatDate = (ms) => new Date(ms).toLocaleString()) {
  if (!summary?.updatedAt) return "Not updated yet";
  return `Last updated: ${formatDate(summary.updatedAt)} (by ${summary.updatedByName || "a former member"})`;
}

// What the Update now button says while a request waits for the lead.
export function pendingLabel(summary, formatDate = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })) {
  if (!summary?.pending) return "";
  return `${summary.refreshReason === "scheduled" ? "Scheduled update" : "Update"} requested at ${formatDate(summary.refreshRequestedAt)} · waiting for the team lead`;
}

// The Summary tab: the project's goals and progress, kept by the human or the
// team lead, and how often the lead is reminded to refresh them.
// milestoneLine: the current milestone as "M-2 · Title · 3/7", or "". onMilestone opens the Milestones tab.
export function createSummaryUI({ api, node, getState, renderMarkdown, readOnly, milestoneLine = () => "", onMilestone = () => {} }) {
  const $ = (id) => document.getElementById(id), host = $("channel-summary-board");
  let summary = null, channelId = null, renderKey = "", loading = null, stale = true;
  host.innerHTML = `<div class="channel-task-toolbar"><div><h2>Project summary</h2><p id="channel-summary-updated" class="channel-help"></p></div><div class="channel-summary-actions"><label for="channel-summary-interval">Refresh</label><select id="channel-summary-interval"></select><button type="button" id="channel-summary-refresh" class="primary">Update now</button></div></div><p id="channel-summary-pending" class="channel-help" aria-live="polite" hidden></p><p id="channel-summary-error" role="alert" hidden></p><p id="channel-summary-milestone" class="channel-summary-milestone" hidden>Current milestone: <button type="button" id="channel-summary-milestone-link" class="channel-needs-you-link"></button></p><section class="channel-summary-section" aria-labelledby="channel-summary-goals-heading"><h3 id="channel-summary-goals-heading">Goals</h3><div id="channel-summary-goals"></div></section><section class="channel-summary-section" aria-labelledby="channel-summary-progress-heading"><h3 id="channel-summary-progress-heading">Progress</h3><div id="channel-summary-progress"></div></section>`;
  const error = (message) => { $("channel-summary-error").textContent = message || ""; $("channel-summary-error").hidden = !message; };
  function options(current) {
    const select = $("channel-summary-interval"), choices = [...INTERVAL_CHOICES];
    // A value set through the API that the menu does not offer is still shown.
    if (!choices.some(([m]) => m === current)) choices.splice(-1, 0, [current, `Every ${current} min`]);
    select.replaceChildren(...choices.map(([m, label]) => { const o = node("option", label); o.value = String(m); return o; }));
    select.value = String(current);
  }
  async function load(id) {
    if (loading?.id === id) return loading.promise;
    const promise = api(`/channels/${id}/summary`).then((result) => {
      if (getState()?.channel.id !== id) return;
      summary = result; channelId = id; stale = false; error(); draw();
    }).catch((e) => { if (getState()?.channel.id === id) error(e.message); })
      .finally(() => { if (loading?.id === id) loading = null; });
    loading = { id, promise };
    return promise;
  }
  function body(target, text, empty) {
    const el = $(target);
    if (text) el.replaceChildren(renderMarkdown(text));
    else el.replaceChildren(node("p", empty, "channel-help"));
  }
  $("channel-summary-milestone-link").onclick = () => onMilestone();
  function draw() {
    const state = getState(); if (!state || !summary || summary.channelId !== state.channel.id) return;
    const locked = readOnly(state.channel), line = milestoneLine(state);
    $("channel-summary-milestone").hidden = !line;
    $("channel-summary-milestone-link").textContent = line;
    const key = JSON.stringify([summary, locked]);
    if (key === renderKey) return; renderKey = key;
    $("channel-summary-updated").textContent = updatedLabel(summary);
    options(summary.intervalMinutes);
    $("channel-summary-interval").disabled = locked;
    const button = $("channel-summary-refresh");
    button.disabled = locked || summary.pending;
    button.textContent = summary.pending ? "Update requested" : "Update now";
    $("channel-summary-pending").textContent = pendingLabel(summary);
    $("channel-summary-pending").hidden = !summary.pending;
    body("channel-summary-goals", summary.goals, "No goals recorded yet. Update now asks the team lead to write them.");
    body("channel-summary-progress", summary.progress, "No progress recorded yet.");
  }
  $("channel-summary-interval").onchange = async (event) => {
    const id = channelId, intervalMinutes = Number(event.target.value); if (!id) return;
    event.target.disabled = true;
    try { summary = await api(`/channels/${id}/summary/config`, { intervalMinutes }); error(); }
    catch (e) { error(e.message); }
    finally { event.target.disabled = false; renderKey = ""; draw(); }
  };
  $("channel-summary-refresh").onclick = async () => {
    const id = channelId, button = $("channel-summary-refresh"); if (!id) return;
    button.disabled = true; button.textContent = "Requesting…";
    try { summary = await api(`/channels/${id}/summary/refresh`, {}); error(); }
    catch (e) { error(e.message); }
    finally { renderKey = ""; draw(); }
  };
  return {
    // Called on every channel refresh: fetch only when something changed.
    render(visible) {
      const id = getState()?.channel.id; if (!id) return;
      if (id !== channelId) { summary = null; renderKey = ""; stale = true; }
      if (visible && stale) load(id); else draw();
    },
    // A summary.* event arrived, or the lead may have changed (a pending request
    // to a lead who left no longer holds up Update now): fetch now if the tab is
    // open, else when it opens.
    event(e) {
      if (!e.type.startsWith("summary.") && !["agent.left", "channel.orchestrator"].includes(e.type)) return;
      stale = true;
      if (!host.hidden && getState()?.channel.id) load(getState().channel.id);
    },
    reset() { summary = null; channelId = null; renderKey = ""; stale = true; error(); },
  };
}
