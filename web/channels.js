import { createWorkDesk } from "./work-desk.js";
import { seatRotation, parked } from "./work-rotation.js";
import { briefPrompt, createWorkHome, nameHint, validBrief } from "./work-home.js";
import { parseRoleList, validateRoles } from "./work-roles.js";
export { parseRoleList, validateRoles };
import { createTaskUI, taskHeading } from "./channel-tasks.js";
import { createDecisionUI } from "./channel-decisions.js";
import { createQuestionUI, questionActivity } from "./channel-questions.js";
import { createFilesUI } from "./channel-files.js";
import { createMilestoneUI, groupTasks, headerLine } from "./channel-milestones.js";
import { createContinueUI } from "./channel-continue.js";
import { createReadReceipts } from "./read-receipts.js";
import { archivedFilter, splitArchived } from "./archived-filter.js";
import { channelTitle, hasOrchestrator, needsYou } from "./channel-attention.js";
import { createEditTeamUI } from "./channel-edit-team.js";
import { createTeamUI, teamRows, seatState, seatIdentity, nextStartLine, folderLine } from "./channel-team.js";
import { createPeriodUI, periodPhase, periodActivity } from "./channel-period.js";
import { createTerminalUI } from "./channel-terminal.js";
import { createSetupUI, inviteWelcome, leftMemberActions, teamSetupShown, leadLabel, orchestratorLabel, restartable, runLine, startable } from "./channel-setup.js";

export function channelIdentityDetails(agent = {}) {
  return [
    agent.engine || "Platform unknown",
    agent.model || "Model unknown",
    `Thinking: ${agent.effort || "unknown"}`,
    ...(agent.sessionName ? [`Session: ${agent.sessionName}`] : []),
  ].join(" · ");
}

// One entry per team seat: its current session, or its last one. Earlier sessions
// (rotations, every Continue) and members removed from the team stay in history only.
export function rosterAgents(agents = [], seats = []) {
  const replaced = new Set(agents.map((a) => a.revivedFrom).filter(Boolean));
  const retired = new Set(seats.filter((s) => s.retiredAt).map((s) => s.id));
  const rank = (a) => [a.leftAt ? 0 : 1, a.sessionNumber || 1, a.joinedAt || 0];
  const newer = (a, b) => { const x = rank(a), y = rank(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
  const best = new Map();
  for (const a of agents) if (a.seatId && (!best.has(a.seatId) || newer(a, best.get(a.seatId)))) best.set(a.seatId, a);
  return agents.filter((a) => !replaced.has(a.id) && (!a.seatId || (best.get(a.seatId) === a && !(a.leftAt && retired.has(a.seatId)))));
}
// The Send to list: Everyone, then the orchestrator if there is one, then the
// other current agents, each shown by its name alone.
export function recipientOptions(agents = [], orchestratorId = null) {
  const current = agents.filter((a) => !a.leftAt);
  const ordered = [...current.filter((a) => a.id === orchestratorId), ...current.filter((a) => a.id !== orchestratorId)];
  return [{ value: "everyone", label: "Everyone" }, ...ordered.map((a) => ({ value: a.id, label: a.name }))];
}
// Where the Human's messages go: their own pick for this work session (period),
// else the orchestrator when there is one, else everyone.
export function composerRecipient(options, { orchestratorId = null, chosen = null, periodId = null, current = null } = {}) {
  const offered = (value) => value && options.some((o) => o.value === value);
  // This tab's recipient, for an open draft: another tab's pick never changes it.
  if (offered(current)) return current;
  if (chosen && chosen.periodId === periodId && offered(chosen.to)) return chosen.to;
  return offered(orchestratorId) ? orchestratorId : "everyone";
}
// Keep a tab's manual choice separate from the displayed default. A saved
// pick from another tab only applies when entering a channel or work session.
export function recipientSelection(options, channel, previous, readSaved, draftTo = null) {
  const periodId = channel.currentPeriodId ?? null;
  const scope = JSON.stringify([channel.id, periodId]);
  const chosen = previous?.scope === scope ? previous.chosen : readSaved();
  const valid = chosen?.periodId === periodId && options.some((o) => o.value === chosen.to);
  return {
    scope,
    chosen: valid ? chosen : null,
    // Never reroute a draft. A departed recipient requires an explicit new pick.
    value: draftTo != null && !options.some(o => o.value === draftTo) ? ""
      : composerRecipient(options, { orchestratorId: channel.orchestratorId, periodId, chosen, current: draftTo }),
  };
}
// The Archive menu item is offered for finished projects and ones stopped for
// now. A channel an earlier version archived while open can still be reopened.
export function archiveMenuItem(channel = {}) {
  const settled = channel.endedAt != null || channel.stoppedAt != null;
  return {
    hidden: !settled && !channel.archived,
    label: channel.archived ? (settled ? "Unarchive" : "Reopen") : "Archive",
  };
}
// End project is offered until the project has ended.
export const endMenuItem = (channel = {}) => ({ hidden: channel.endedAt != null });
// Archived and ended channels take no new messages, invitations or launches.
export const channelReadOnly = (channel = {}) => !!channel.archived || channel.endedAt != null;
// The banner an ended or archived channel shows, so it is plain that the
// channel is finished and read-only.
export function endedBanner(channel = {}, formatDate = (ms) => new Date(ms).toLocaleString()) {
  const ended = channel.endedAt != null;
  if (!ended && !channel.archived) return { hidden: true, text: "" };
  if (!ended) return { hidden: false, text: "Archived · read-only. Reopen it from the channel menu to work in it again." };
  return { hidden: false, text: `Project ended ${formatDate(channel.endedAt)}${channel.archived ? " · archived" : ""} · history is read-only` };
}
// The Pause button: pauses every agent, or tells them all to start again.
// A project that is stopping or stopped has nothing to pause.
export function pauseControl(channel = {}) {
  const paused = channel.pausedAt != null;
  const readOnly = channelReadOnly(channel);
  return {
    paused,
    hidden: channel.stoppingAt != null || channel.stoppedAt != null,
    label: paused ? "Unpause" : "Pause",
    disabled: readOnly,
    title: readOnly
      ? "This channel is read-only"
      : paused
        ? "Tell every agent to start work again"
        : "Tell every agent to get to a stopping point and pause",
  };
}
export function channelNotificationLabel(agent) {
  if (agent.endedAt != null) {
    if (agent.managed) return "Council-managed session stopped";
    return ({ ending: "End notice pending", ended: "End notice sent - receipt unconfirmed", queued: "End notice queued - wakeup unconfirmed", error: "End notice delivery failed", disconnected: "End notice pending - helper disconnected" })[agent.notification?.state] || "No direct end notice - visible on next channel check";
  }
  if (agent.leftAt) return "";
  const state = agent.notification?.state;
  return ({ verifying: "Waiting for agent to confirm alert probe", ready: "Direct alerts connected", managed: "Alerts handled by Council", queued: "Alert queued - wakeup unconfirmed", error: "Alert delivery failed - check channel manually", disconnected: "Alert helper disconnected", changed: "Session changed - reconnect alerts" })[state] || "Direct alerts off - manual channel checks";
}

// Resolve labels by membership ID; saved names describe the time of the event.
export function channelMemberLabel(agents, id, savedName) {
  if (id === "human") return "Human";
  const currentName = agents?.find((agent) => agent.id === id)?.name;
  if (!currentName) return savedName || "Agent";
  return savedName && savedName !== currentName
    ? `${currentName} (formerly ${savedName})`
    : currentName;
}

export function channelMessageIdentity(saved, current) {
  if (!saved) return current;
  if (!current || saved.engine?.toLowerCase() !== current.engine?.toLowerCase() ||
    (saved.sessionName && current.sessionName && saved.sessionName !== current.sessionName) ||
    (saved.model && current.model && saved.model !== current.model)) return saved;
  return { ...saved, model: saved.model || current.model, effort: saved.effort || current.effort, sessionName: saved.sessionName || current.sessionName };
}

export function createChannelUI({
  api,
  folderPicker,
  node,
  toast,
  safely,
  renderMarkdown,
  fetchRaw,
  getEngines,
  onListChanged,
}) {
  const $ = (id) => document.getElementById(id);
  let current = null,
    state = null,
    cursor = 0,
    generation = 0,
    loading = false,
    renameId = null,
    renameRoles = "",
    invite = null,
    inviteRequest = 0,
    catalog = [],
    sending = false,
    pausing = false,
    rosterKey = "",
    selection = null;
  const drafts = new Map();
  const messageEvents = new Map(), messageHeaders = new WeakMap();
  const systemLabels = new Map();
  const renames = new Map();
  const historicalLabel = (id, savedName, at) => {
    const nextRename = [...renames.values()].find((event) => event.payload.agentId === id && event.createdAt > at);
    return channelMemberLabel(state?.agents, id, savedName || nextRename?.payload.oldName);
  };
  const readReceipts = createReadReceipts((reader) => historicalLabel(reader.id, reader.name));
  $("collaboration").innerHTML = `
    <header class="channel-header"><div><div class="eyebrow">WORK CHANNEL</div><h1 id="channel-title"></h1><details id="channel-brief-box"><summary><span>Brief</span><span id="channel-brief-peek"></span></summary><p id="channel-brief"></p></details><button type="button" id="channel-milestone-line" class="channel-milestone-line" hidden></button></div><div class="channel-header-actions"><button type="button" id="channel-invite" class="primary">Invite existing agents</button><button type="button" id="channel-stop">Stop for now</button><button type="button" id="channel-period-continue" class="primary" hidden>Continue…</button><button type="button" id="channel-continue" class="primary" hidden>Continue in new channel</button></div></header>
    <section id="channel-needs-you" class="channel-needs-you" aria-label="Needs you" hidden><strong class="channel-needs-you-label"><span id="channel-needs-you-total" class="channel-needs-you-total"></span>Needs you</strong><span id="channel-needs-you-items" class="channel-needs-you-items"></span><span id="channel-needs-you-mode" class="channel-needs-you-mode"></span></section>
    <section id="channel-period" class="channel-period" aria-label="Stop and continue" aria-live="polite" hidden></section>
    <p id="channel-ended-banner" class="channel-ended-banner" role="status" hidden></p>
    <p id="channel-pause-banner" class="channel-pause-banner" role="status" hidden>Paused. Agents were asked to reach a stopping point and wait. Unpause to tell them to continue.</p>
    <section id="channel-invite-welcome" class="channel-invite-welcome" hidden aria-labelledby="channel-invite-welcome-heading"><div><div class="eyebrow">BUILD YOUR PROJECT TEAM</div><h2 id="channel-invite-welcome-heading">Bring your agents into this channel</h2><p>Open or create the agent sessions you want to work with in their own apps or CLIs, then paste the invitation prompt into each one.</p><p class="channel-help">Use agents you already have open, or start new sessions in your preferred frameworks. Each agent joins from its own session and keeps its existing tools.</p></div><button type="button" id="channel-invite-welcome-button" class="primary">Invite existing agents</button></section>
    <nav class="channel-work-tabs" aria-label="Work channel views"><button type="button" id="channel-activity-tab" aria-pressed="true">Activity</button><button type="button" id="channel-milestones-tab" aria-pressed="false">Milestones (0)</button><button type="button" id="channel-tasks-tab" aria-pressed="false">Active tasks (0)</button><button type="button" id="channel-completed-tab" aria-pressed="false">Completed tasks (0)</button><button type="button" id="channel-decisions-tab" aria-pressed="false">Decisions (0)</button><button type="button" id="channel-questions-tab" aria-pressed="false">Q&A (0)</button><button type="button" id="channel-files-tab" aria-pressed="false">Files (0)</button><div class="channel-bar-actions"><div class="channel-more"><button type="button" id="channel-more-button" aria-haspopup="menu" aria-expanded="false" aria-label="More actions" title="More actions">⋯</button><div id="channel-more-menu" role="menu" hidden><button type="button" id="channel-show-terminal" role="menuitem" hidden>Show terminals</button><div class="channel-more-label">Conductor views</div><button type="button" role="menuitem" data-desk="now">Overview</button><button type="button" role="menuitem" data-desk="plan">Plan</button><button type="button" role="menuitem" data-desk="checks">Checks</button><button type="button" role="menuitem" data-desk="handoff">Handoff</button><button type="button" role="menuitem" data-desk="insights">Insights</button></div></div></div></nav><div class="channel-layout"><div class="channel-feed"><section id="channel-milestone-board" hidden aria-label="Milestones"></section><section id="channel-decision-board" hidden aria-label="Shared decisions"></section><section id="channel-question-board" hidden aria-label="Human Q&A"></section><section id="channel-files-board" hidden aria-label="Files"></section><section id="channel-task-board" hidden aria-label="Shared tasks"></section><div class="channel-feed-note">Asynchronous project work · no rounds. You can see every message, including DMs.</div><p id="channel-error" role="alert" hidden></p><div id="channel-messages" role="log" aria-label="Channel activity" aria-live="polite"></div><section id="channel-human-questions" class="channel-human-questions" aria-label="Questions waiting for your answer" hidden></section><form id="channel-composer"><div class="channel-recipient"><label for="channel-to">Send to</label><select id="channel-to"><option value="everyone">Everyone</option></select><span id="channel-dm-note">Broadcast to all agents</span></div><textarea id="channel-message" rows="2" maxlength="64000" placeholder="Give direction, share a decision, or ask for an update…" aria-label="Channel message" required></textarea><div class="channel-send-row"><small>Enter to send · Shift+Enter for a new line</small><div class="channel-send-actions"><button type="button" id="channel-pause">Pause</button><button type="submit" id="channel-send" class="primary">Send</button></div></div></form></div><aside class="channel-team" aria-label="Project team"><div class="channel-team-heading"><h2>Who’s working on what</h2><span id="channel-agent-count"></span></div><p id="channel-project-path"></p><div id="channel-orchestrator"></div>
      <label class="channel-delegation"><input type="checkbox" id="channel-orchestration-only"><span>Orchestration only<small>The orchestrator must delegate all tasks, including research, implementation and testing.</small></span></label>
      <div class="channel-team-tools"><button type="button" id="channel-setup">Set up team</button><button type="button" id="channel-launch">Launch orchestrator</button><button type="button" id="channel-edit-team">Edit team</button><button type="button" id="channel-work-history">Work history</button></div><div id="channel-agents"></div></aside></div>`;
  const dialogs = document.createElement("div");
  dialogs.innerHTML = `
    <div id="channel-actions-menu" class="channel-gear-menu" popover="auto" role="menu" aria-label="Work channel actions"><button type="button" role="menuitem" id="channel-menu-rename">Rename</button><button type="button" role="menuitem" id="channel-menu-end">End project</button><button type="button" role="menuitem" id="channel-menu-archive">Archive</button><button type="button" role="menuitem" id="channel-menu-delete" class="danger">Delete</button></div>
    <dialog id="agent-name-dialog" class="channel-dialog" aria-labelledby="agent-name-heading"><form id="agent-name-form"><h2 id="agent-name-heading">Rename agent</h2><label for="agent-name-input">First name</label><input id="agent-name-input" maxlength="40" required><p class="channel-help">The change is shared with every agent in this channel. Connected sessions receive an alert; others see it on their next channel check. Memberships and history stay intact.</p><p id="agent-name-error" role="alert" hidden></p><div class="channel-dialog-actions"><button type="button" data-close="agent-name-dialog">Cancel</button><button type="submit" class="primary">Rename agent</button></div></form></dialog>
    <dialog id="channel-title-dialog" class="channel-dialog" aria-labelledby="channel-title-heading"><form id="channel-title-form"><h2 id="channel-title-heading">Rename work channel</h2><label for="channel-title-input">Channel name</label><input id="channel-title-input" maxlength="160" required><p id="channel-title-error" role="alert" hidden></p><div class="channel-dialog-actions"><button type="button" data-close="channel-title-dialog">Cancel</button><button type="submit" class="primary">Save name</button></div></form></dialog>
    <dialog id="channel-create-dialog" class="channel-dialog" aria-labelledby="channel-create-heading">
      <form id="channel-create-form">
        <h2 id="channel-create-heading">New work channel</h2>
        <div class="channel-create-fields">
          <label for="channel-create-brief">Project brief (required)</label>
          <textarea id="channel-create-brief" maxlength="12000" rows="4" required autofocus placeholder="${briefPrompt}"></textarea>
          <label for="channel-create-title">Channel name (optional)</label>
          <input id="channel-create-title" maxlength="160" placeholder="Let the orchestrator choose" title="${nameHint}">
          <fieldset class="setup-choices">
            <legend>How do you want to start?</legend>
            <label>
              <input type="radio" name="channel-create-path-choice" value="assemble" required>
              <span><strong>Assemble a team:</strong> use the UI to build your team</span>
            </label>
            <label>
              <input type="radio" name="channel-create-path-choice" value="empty">
              <span><strong>Create the channel:</strong> create an empty channel and invite your sessions</span>
            </label>
          </fieldset>
          <details id="channel-create-details">
            <summary>Project folder (optional)</summary>
            <label for="channel-create-path">Project folder</label>
            <div class="folder-field">
              <input id="channel-create-path" maxlength="2000" placeholder="Enter a full folder path" aria-describedby="channel-create-access">
              <button type="button" id="channel-create-path-browse">Browse&hellip;</button>
            </div>
            <p class="channel-help" id="channel-create-access">Invited sessions keep their instructions and permissions. File access in Settings controls whether a new orchestrator can read or edit this folder.</p>
          </details>
        </div>
        <p id="channel-create-error" role="alert" hidden></p>
        <div class="channel-dialog-actions">
          <button type="button" data-close="channel-create-dialog">Cancel</button>
          <button type="submit" class="primary" id="channel-create-submit">Create channel</button>
        </div>
      </form>
    </dialog>
    <dialog id="channel-access-dialog" class="channel-dialog" aria-labelledby="channel-access-heading"><h2 id="channel-access-heading">Restore existing session access</h2><p class="channel-help">Paste this into the same agent session. Its membership and task ownership stay intact. This prompt contains a local protected-file path, not a membership token.</p><textarea id="channel-access-prompt" rows="8" readonly aria-label="Session recovery prompt"></textarea><div class="channel-dialog-actions"><button type="button" data-close="channel-access-dialog">Close</button><button type="button" id="channel-access-copy" class="primary">Copy recovery prompt</button></div></dialog>
    <dialog id="channel-invite-dialog" class="channel-dialog" aria-labelledby="channel-invite-heading"><button type="button" class="channel-dialog-x" data-close="channel-invite-dialog" aria-label="Close" title="Close">\u00d7</button><h2 id="channel-invite-heading">Invite existing agents</h2>
      <div id="channel-invite-replace" class="work-signal" hidden>
        <p class="work-note">This prompt adds a new teammate. To keep a member’s role and assignments, use a handoff.</p>
        <button type="button" class="work-link" id="channel-invite-switch">Open session rotation →</button>
      </div>
      <ol class="invite-steps"><li>Open the agent session you want to add, in its own app or CLI. An existing session works.</li><li>Copy the prompt below and paste it into that session.</li></ol><p id="channel-invite-error" role="alert" hidden></p><label for="channel-invite-prompt">Ready-to-paste prompt</label><textarea id="channel-invite-prompt" rows="5" readonly></textarea><p class="channel-help">The instructions link in this prompt grants channel membership. It works on this computer; remote sessions need a separately configured trusted connection. Human sees all DMs.</p><details><summary>General fallback instructions</summary><pre id="channel-invite-instructions"></pre></details><div class="channel-dialog-actions"><button type="button" data-close="channel-invite-dialog">Close</button><button id="channel-copy-prompt" class="primary" type="button">Copy prompt</button></div></dialog>
    <dialog id="channel-rename-dialog" class="channel-dialog" aria-labelledby="channel-rename-heading"><form id="channel-rename-form"><h2 id="channel-rename-heading">Edit agent identity</h2><p class="channel-help">The agent receives a rename event and its current name with its next inbox check. Its identity and existing DMs stay intact.</p><label for="channel-new-name">First name</label><input id="channel-new-name" maxlength="40" required><label for="channel-identity-engine">Platform</label><input id="channel-identity-engine" maxlength="100" required><label for="channel-identity-model">Model</label><input id="channel-identity-model" maxlength="200" placeholder="Unknown"><label for="channel-identity-effort">Thinking level</label><input id="channel-identity-effort" maxlength="100" placeholder="Unknown"><label for="channel-identity-session">Platform session name or ID <small>(optional)</small></label><input id="channel-identity-session" maxlength="200"><label for="channel-identity-roles">Roles <small>(up to two, separated by commas)</small></label><input id="channel-identity-roles" maxlength="100" placeholder="Front End, UX Design" autocomplete="off"><p id="channel-identity-roles-help" class="channel-help">Optional. Primary roles guide assignments alongside model, thinking level and workload. You and the orchestrator can assign other work.</p><p id="channel-rename-error" role="alert" hidden></p><div class="channel-dialog-actions"><button type="button" data-close="channel-rename-dialog">Cancel</button><button type="submit" class="primary">Save identity</button></div></form></dialog>
    <dialog id="channel-launch-dialog" class="channel-dialog" aria-labelledby="channel-launch-heading"><form id="channel-launch-form"><h2 id="channel-launch-heading">Launch an orchestrator</h2><p class="channel-help">Creates one coordinator using an installed CLI and its account. It coordinates through the channel when you send direction or it receives a DM. No persona, temperament, rounds, or continuous inference. Its name and coordination guidance can be customized in workspace Settings.</p><label for="channel-launch-engine">Tool</label><select id="channel-launch-engine" required></select><label for="channel-launch-model">Model</label><select id="channel-launch-model" required></select><label for="channel-launch-effort">Thinking level</label><select id="channel-launch-effort"></select><p id="channel-launch-error" role="alert" hidden></p><div class="channel-dialog-actions"><button type="button" data-close="channel-launch-dialog">Cancel</button><button type="submit" id="channel-launch-submit" class="primary">Launch orchestrator</button></div></form></dialog>
    <dialog id="channel-confirm-dialog" class="channel-dialog" aria-labelledby="channel-confirm-heading"><h2 id="channel-confirm-heading"></h2><p id="channel-confirm-description"></p><div class="channel-dialog-actions"><button type="button" data-close="channel-confirm-dialog">Cancel</button><button id="channel-confirm-action" type="button" class="danger">Confirm</button></div></dialog>
    <dialog id="channel-kept-dialog" class="channel-dialog" aria-labelledby="channel-kept-heading"><h2 id="channel-kept-heading">Some member folders were kept</h2><p class="channel-help">They may hold unsaved work, so Council didn't delete them. Copy what you need, then delete them yourself.</p><ul id="channel-kept-list" class="channel-kept-list"></ul><div class="channel-dialog-actions"><button type="button" class="primary" data-close="channel-kept-dialog">OK</button></div></dialog>`;
  document.body.append(dialogs);
  let menuChannel = null, channelTitleId = null, quickRename = null;
  const actionMenu = $("channel-actions-menu");
  const closeMenu = () => actionMenu.hidePopover();
  actionMenu.addEventListener("toggle", () => {
    for (const button of document.querySelectorAll(".channel-gear"))
      button.setAttribute("aria-expanded", String(actionMenu.matches(":popover-open") && button.dataset.channelId === menuChannel?.id));
  });
  actionMenu.addEventListener("keydown", (event) => {
    const buttons = [...actionMenu.querySelectorAll("button:not(:disabled):not([hidden])")];
    const index = buttons.indexOf(document.activeElement);
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault(); closeMenu();
      document.querySelector(`.channel-gear[data-channel-id="${menuChannel?.id}"]`)?.focus();
    } else if (event.key === "Tab") closeMenu();
  });
  function updateMenu(channel) {
    menuChannel = channel;
    $("channel-menu-end").hidden = endMenuItem(channel).hidden;
    const item = archiveMenuItem(channel);
    $("channel-menu-archive").hidden = item.hidden;
    $("channel-menu-archive").textContent = item.label;
  }
  function openMenu(channel, button) {
    if (actionMenu.matches(":popover-open") && menuChannel?.id === channel.id) { closeMenu(); return; }
    closeMenu(); updateMenu(channel); actionMenu.showPopover();
    const box = button.getBoundingClientRect();
    actionMenu.style.left = `${Math.max(8, Math.min(box.left, innerWidth - actionMenu.offsetWidth - 8))}px`;
    actionMenu.style.top = `${Math.max(8, Math.min(box.bottom + 4, innerHeight - actionMenu.offsetHeight - 8))}px`;
    $("channel-menu-rename").focus();
  }
  $("channel-menu-rename").onclick = () => {
    channelTitleId = menuChannel.id;
    $("channel-title-input").value = menuChannel.title;
    error("channel-title-error"); closeMenu();
    $("channel-title-dialog").showModal(); $("channel-title-input").select();
  };
  $("channel-title-form").onsubmit = async (event) => {
    event.preventDefault();
    const id = channelTitleId, button = $("channel-title-form").querySelector("button[type=submit]");
    button.disabled = true; error("channel-title-error");
    try {
      await api(`/channels/${id}/rename`, { title: $("channel-title-input").value });
      $("channel-title-dialog").close();
      if (current === id) await refresh();
      await onListChanged(); toast("Channel renamed.");
    } catch (error_) { error("channel-title-error", error_.message); }
    finally { button.disabled = false; }
  };
  $("channel-menu-end").onclick = () => { const channel = menuChannel; closeMenu(); confirmEnd(channel); };
  $("channel-menu-archive").onclick = () => {
    const channel = menuChannel; closeMenu();
    const ended = channel.endedAt != null, stopped = channel.stoppedAt != null;
    confirmAction(`${archiveMenuItem(channel).label} channel?`,
      channel.archived
        ? (ended ? `${channel.title} will be listed again. The project stays ended.` : stopped ? `${channel.title} will be listed again, still stopped. Continue it when you're ready.` : `Agents can work in ${channel.title} again.`)
        : `Archive ${channel.title}? It leaves the list; search still finds it and its history stays available.${stopped ? " It stays stopped, and unarchiving brings it back stopped." : ""}`,
      async () => {
        await api(`/channels/${channel.id}/archive`, { archived: !channel.archived });
        if (current === channel.id) await refresh();
        await onListChanged();
      });
  };
  $("channel-menu-delete").onclick = async () => {
    const channel = menuChannel; closeMenu();
    // Folders Council made for members are deleted too, unless git shows unsaved work
    // there (COB-35). Name where they are, from a member's folder: they share a parent.
    let folders = "Folders Council made for members are deleted too, except any with unsaved work (uncommitted changes, another git worktree, or commits no remote has): those are kept where they are and listed when it's done. ";
    try {
      const made = ((await api(`/channels/${channel.id}`)).seats || []).find((seat) => seat.cwdOwner === "council" && seat.cwd);
      folders = !made ? "" : folders.replace("kept where they are", `kept where they are, in ${made.cwd.replace(/[\\/][^\\/]*$/, "")},`);
    } catch { /* the general wording stands */ }
    confirmAction("Delete work channel?",
      `Permanently delete ${channel.title}, its messages, tasks, decisions, Q&A, channel files and memberships. Council-managed coordination will stop. Your project files and independent agent sessions remain. ${folders}This cannot be undone.`,
      async () => {
        const result = await api(`/channels/${channel.id}/delete`, {});
        drafts.delete(channel.id);
        if (current === channel.id) location.hash = "";
        await onListChanged();
        const kept = result.keptFolders || [];
        toast(kept.length ? `Channel deleted. Council kept ${kept.length === 1 ? "a member folder" : `${kept.length} member folders`} that may hold unsaved work.`
          : result.cleanupPending ? "Channel deleted. Some revoked local session files could not be removed." : "Channel deleted.");
        // After the confirmation closes, so focus lands in this dialog.
        if (kept.length) setTimeout(() => showKept(kept), 0);
      });
  };
  function showKept(kept) {
    $("channel-kept-list").replaceChildren(...kept.map(({ path, reason }) => {
      const item = node("li");
      item.append(node("code", path), node("span", ` — ${reason}.`));
      return item;
    }));
    $("channel-kept-dialog").showModal();
    $("channel-kept-dialog").querySelector("button").focus();
  }
  for (const button of dialogs.querySelectorAll("[data-close]"))
    button.onclick = () => $(button.dataset.close).close();
  // Shared by the header button and the gear menu; the menu can end a channel that isn't open.
  function confirmEnd(channel) {
    confirmAction(
      "End this project?",
      `Close every membership and stop Council-managed coordination in ${channel.title} for good. Connected alert helpers send an end notice where possible; other sessions see it on their next check. External sessions stay open, and history is kept. An ended project can't be continued here, though Continue in new channel still works. To come back to it later, use Stop for now instead.`,
      async () => {
        await api(`/channels/${channel.id}/end`, {});
        if (current === channel.id) await refresh();
        await onListChanged();
        toast("Project ended. History retained.");
      },
      { label: "End project" },
    );
  }
  async function confirmAction(title, description, action, { label = "Confirm", danger = true } = {}) {
    $("channel-confirm-heading").textContent = title;
    $("channel-confirm-description").textContent = description;
    $("channel-confirm-action").textContent = label;
    $("channel-confirm-action").className = danger ? "danger" : "primary";
    $("channel-confirm-action").onclick = safely(async () => {
      $("channel-confirm-action").disabled = true;
      try {
        await action();
        $("channel-confirm-dialog").close();
      } finally {
        $("channel-confirm-action").disabled = false;
      }
    });
    $("channel-confirm-dialog").showModal();
  }
  $("agent-name-form").onsubmit = async (event) => {
    event.preventDefault();
    const { channelId, agentId } = quickRename;
    const button = $("agent-name-form").querySelector("button[type=submit]");
    button.disabled = true; error("agent-name-error");
    try {
      await api(`/channels/${channelId}/agents/${agentId}/rename`, { name: $("agent-name-input").value });
      $("agent-name-dialog").close();
      if (current === channelId) await refresh();
      toast("Agent renamed. Name change shared with the channel.");
    } catch (error_) { error("agent-name-error", error_.message); }
    finally { button.disabled = false; }
  };
  function error(id, text = "") {
    $(id).textContent = text;
    $(id).hidden = !text;
  }
  function updateCreateAction() {
    $("channel-create-submit").textContent =
      $("channel-create-form").elements["channel-create-path-choice"].value === "assemble"
        ? "Create & set up team"
        : "Create channel";
  }
  $("channel-create-form").addEventListener("change", updateCreateAction);
  function create() {
    $("channel-create-form").reset();
    $("channel-create-details").open = false;
    updateCreateAction();
    error("channel-create-error");
    $("channel-create-dialog").showModal();
  }
  const launches = new Map();
  const home = createWorkHome({
    api, node, toast, folderPicker, advanced: create,
    onLaunch: (result, invite) => launches.set(result.snapshot.channel.id, { results: result.results, invite }),
  });
  $("new-channel").onclick = () => {
    if (location.hash) location.hash = "";
    else home.focus();
  };
  for (const button of document.querySelectorAll("[data-new-channel]"))
    button.onclick = create;
  folderPicker?.attach($("channel-create-path"), $("channel-create-path-browse"));
  $("channel-create-form").onsubmit = async (e) => {
    e.preventDefault();
    if (!validBrief($("channel-create-brief"))) return;
    const button =
      e.submitter ||
      $("channel-create-form").querySelector("button[type=submit]");
    const assemble = e.currentTarget.elements["channel-create-path-choice"].value === "assemble";
    button.disabled = true;
    error("channel-create-error");
    try {
      const result = await api("/channels", {
        title: $("channel-create-title").value.trim(),
        purpose: $("channel-create-brief").value.trim(),
        // An empty channel for invited sessions has no team setup.
        teamSetup: assemble,
        ...($("channel-create-path").value.trim()
          ? { projectPath: $("channel-create-path").value.trim() }
          : {}),
      });
      $("channel-create-dialog").close();
      location.hash = `channel=${result.channel.id}`;
      // The setup view opens once the new channel is the one on screen.
      if (assemble) pendingSetup = result.channel.id;
    } catch (e) {
      error("channel-create-error", e.message);
    } finally {
      button.disabled = false;
    }
  };
  let earlier = false;
  async function seeAll() {
    const id = current, epoch = generation;
    while (loading) await new Promise((r) => setTimeout(r, 30));
    if (!earlier || epoch !== generation) return;
    earlier = false;
    cursor = 0;
    messageEvents.clear();
    systemLabels.clear();
    renames.clear();
    readReceipts.clear();
    $("channel-messages").replaceChildren();
    await refresh(id, epoch);
  }
  async function refresh(id = current, epoch = generation) {
    if (!id || loading) return;
    loading = true;
    try {
      const result = await api(`/channels/${id}`);
      if (id !== current || epoch !== generation) return;
      state = result;
      renderState();
      desk.render();
      let page;
      do {
        page = await api(`/channels/${id}/history?after=${cursor}${!cursor && desk.active() ? "&tail=1" : ""}`);
        if (id !== current || epoch !== generation) return;
        const feed = $("channel-messages"),
          bottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
        for (const event of page.events) if (event.type === "agent.renamed") renames.set(event.id, event);
        for (const event of page.events) appendEvent(event);
        if (page.hasEarlier != null) earlier = page.hasEarlier;
        desk.changed(page.events);
        desk.messages(earlier);
        if (page.events.some((e) => e.type === "agent.renamed" || e.type === "human.address-changed" || e.type === "agent.identity")) refreshHistoryLabels();
        cursor = page.cursor;
        if (bottom) feed.scrollTop = feed.scrollHeight;
      } while (page.hasMore);
      error("channel-error");
    } catch (e) {
      if (id === current && epoch === generation)
        error("channel-error", e.message);
    } finally {
      loading = false;
    }
  }
  let workView = "activity";
  // Nobody can post to an ended or archived channel, so its message box goes.
  const syncComposer = () => { $("channel-composer").hidden = workView !== "activity" || channelReadOnly(state?.channel); };
  function showWorkView(view) {
    if (view !== "activity" && desk.active()) { desk.openTool(view); return; }
    workView = view;
    // Active and completed tasks are two tabs over one task board.
    $("channel-task-board").hidden = view !== "tasks" && view !== "completed";
    $("channel-decision-board").hidden = view !== "decisions";
    $("channel-milestone-board").hidden = view !== "milestones";
    $("channel-question-board").hidden = view !== "questions";
    $("channel-files-board").hidden = view !== "files";
    $("channel-messages").hidden = view !== "activity";
    // The Q&A tab shows the same question with its answer form, so the pinned copy steps aside there.
    $("channel-human-questions").classList.toggle("is-on-qa", view === "questions");
    syncComposer();
    document.querySelector(".channel-feed-note").hidden = view !== "activity";
    for (const name of workViews) $(`channel-${name}-tab`).setAttribute("aria-pressed", String(view === name));
    if (view === "tasks" || view === "completed") tasksUI.render();
    if (view === "questions") questionsUI.render();
    if (view === "milestones") milestonesUI.render();
    if (view === "files") filesUI.render(true);
  }
  const workViews = ["activity", "milestones", "tasks", "completed", "decisions", "questions", "files"];
  for (const name of workViews) $(`channel-${name}-tab`).onclick = () => showWorkView(name);
  const tasksUI = createTaskUI({ api, node, getState: () => state, getView: () => workView, refresh, showView: showWorkView, keepView: () => desk.active(), historicalLabel, readOnly: channelReadOnly, groupTasks });
  const milestonesUI = createMilestoneUI({ api, node, getState: () => state, refresh, showView: showWorkView, readOnly: channelReadOnly });
  $("channel-milestone-line").onclick = () => showWorkView("milestones");
  const decisionsUI = createDecisionUI({ api, node, getState: () => state, refresh, showView: showWorkView, readOnly: channelReadOnly, orchestratorMode: hasOrchestrator });
  const questionsUI = createQuestionUI({ api, node, getState: () => state, refresh, readOnly: channelReadOnly, orchestratorMode: hasOrchestrator });
  const filesUI = createFilesUI({ api, node, getState: () => state, renderMarkdown, fetchRaw, toast, readOnly: channelReadOnly });
  const continueUI = createContinueUI({
    api,
    getState: () => state,
    getEngines,
    onCreated: async (newId) => {
      await onListChanged();
      location.hash = `channel=${newId}`;
    },
  });
  const teamUI = createTeamUI({
    api,
    node,
    folderPicker,
    getState: () => state,
    getChannelId: () => current,
    getEngines,
    refresh,
    confirmAction,
    validateRoles,
    openIdentity,
  });
  const periodUI = createPeriodUI({
    api,
    node,
    getState: () => state,
    getChannelId: () => current,
    refresh,
    confirmAction,
    toast,
    showWorkView: (view) => showWorkView(view),
    openFile: (fileId) => filesUI.open(fileId),
  });
  // Choosing the lead and members, and starting them.
  let pendingSetup = null;
  const setupUI = createSetupUI({
    api, node, toast, getEngines, folderPicker,
    getState: () => state,
    getChannelId: () => current,
    isHalted: () => !!state && ["stopping", "stopped"].includes(periodPhase(state.channel, state.operation)),
    refresh: () => refresh(),
    confirmAction,
    teamUI: { open: (seat) => teamUI.open(seat), retire: (seat) => teamUI.retire(seat) },
    terminalUI: { open: (seatId, options) => terminalUI.open(seatId, options) },
  });
  $("channel-setup").onclick = () => setupUI.open();
  $("channel-show-terminal").onclick = () => terminalUI.showDefault();
  // A Council-started member's own CLI screen, beside the channel.
  const terminalUI = createTerminalUI({
    api,
    fetchRaw,
    node,
    getState: () => state,
    getChannelId: () => current,
    confirmAction,
    toast,
    layout: document.querySelector(".channel-layout"),
  });
  // Every member, its terminal, closing its session and taking it off the team, in one window.
  const editTeamUI = createEditTeamUI({
    node, getState: () => state, removeMember,
    canStart: (seat) => !!state && !["stopping", "stopped"].includes(periodPhase(state.channel, state.operation)) && restartable(seat, state.agents),
    teamUI: { open: (seat) => teamUI.open(seat), retire: (seat) => teamUI.retire(seat) },
    terminalUI: { open: (seatId) => terminalUI.open(seatId), closeSession: (seatId) => terminalUI.closeSession(seatId) },
    setupUI: { startOne: (seat) => setupUI.startOne(seat) },
  });
  $("channel-edit-team").onclick = () => editTeamUI.open();
  $("channel-work-history").onclick = () => void teamUI.openHistory();
  const desk = createWorkDesk({
    api, node, toast, setupUI, tasksUI, refresh: () => refresh(), getState: () => state,
    seeAll, showView: showWorkView, showTerminal: (seatId) => terminalUI.open(seatId),
    direct: (id, suggestion = "") => {
      const box = $("channel-message"), to = $("channel-to");
      if (![...to.options].some((o) => o.value === id)) {
        toast("This session is no longer available.");
        return;
      }
      if (box.value && (to.value !== id || suggestion)) {
        toast("Finish your draft first. Your text and recipient are unchanged.");
      } else {
        to.value = id;
        chooseRecipient(id);
        updateRecipient();
        if (suggestion) {
          box.value = suggestion;
          box.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
      box.focus();
    },
  });
  // With no orchestrator the human co-leads: one strip counts what waits on them.
  let needsYouKey = "";
  function renderNeedsYou() {
    const strip = needsYou(state);
    const lead = state.agents.find((a) => a.id === state.teamLeadId);
    const key = JSON.stringify([strip, lead?.name]);
    if (key === needsYouKey) return; needsYouKey = key;
    $("channel-needs-you").hidden = !strip.show || !strip.total;
    $("channel-needs-you-total").textContent = String(strip.total);
    $("channel-needs-you-items").replaceChildren(...strip.items.flatMap((item) => {
      if (item.action === "stop") {
        // A refresh that continued a stopped project is done: offer to stop again, or keep going.
        const label = node("span", item.label), stop = node("button", "Stop for now", "channel-needs-you-link"), keep = node("button", "Keep running", "channel-needs-you-link");
        stop.type = keep.type = "button";
        stop.onclick = () => $("channel-stop").click();
        keep.onclick = async () => { keep.disabled = true; try { await api(`/channels/${state.channel.id}/research/refresh/${item.refreshId}`, { action: "dismiss" }); } catch (e) { keep.disabled = false; toast(e.message); } };
        return [label, stop, keep];
      }
      const b = node("button", item.label, "channel-needs-you-link"); b.type = "button";
      b.onclick = () => showWorkView(item.view);
      return [b];
    }));
    $("channel-needs-you-mode").textContent = lead ? `No orchestrator: you lead this project with ${lead.name}` : "No orchestrator: you lead this project";
  }
  let messageControlsKey;
  function renderState() {
    tasksUI.render();
    milestonesUI.render();
    decisionsUI.render();
    questionsUI.render();
    filesUI.render(workView === "files");
    const messageKey = JSON.stringify([state.channel.id, state.channel.currentPeriodId, channelReadOnly(state.channel)]);
    if (messageControlsKey !== messageKey) {
      messageControlsKey = messageKey;
      refreshHistoryLabels();
      for (const b of document.querySelectorAll("[data-task-from-message]")) b.disabled = channelReadOnly(state.channel);
    }
    const { channel, agents } = state,
      active = agents.filter((a) => !a.leftAt);
    $("channel-title").textContent = channel.title;
    // The brief stays folded to one line so the Activity stream keeps the height.
    $("channel-brief").textContent = channel.purpose;
    $("channel-brief-peek").textContent = (channel.purpose || "").trim().split("\n")[0];
    $("channel-brief-box").hidden = !(channel.purpose || "").trim();
    const line = headerLine(state);
    $("channel-milestone-line").textContent = line; $("channel-milestone-line").hidden = !line;
    $("channel-milestone-line").title = "Current milestone and its finished tasks. Open the Milestones tab.";
    document.title = channelTitle(state);
    renderNeedsYou();
    periodUI.render();
    terminalUI.render();
    setupUI.render();
    editTeamUI.render();
    if (pendingSetup && pendingSetup === state.channel.id) { pendingSetup = null; setupUI.open({ returnFocus: $("channel-setup") }); }
    $("channel-project-path").textContent = channel.projectPath
      ? `Project: ${channel.projectPath}`
      : "";
    // The orchestrator holds no slot, so it doesn't count toward the limit.
    const maxAgents = channel.maxAgents || 12,
      slotted = active.filter((a) => a.id !== channel.orchestratorId).length,
      full = slotted >= maxAgents;
    $("channel-agent-count").textContent = `${slotted}/${maxAgents}`;
    $("channel-agent-count").title = `Up to ${maxAgents} agents plus the orchestrator`;
    $("channel-invite").textContent = full ? `Channel full (${maxAgents}/${maxAgents})` : "Invite existing agents";
    $("channel-invite").title = full ? "Remove an agent to free a slot before inviting another." : "Invite sessions you have already opened in their own platforms";
    $("channel-continue").hidden = channel.endedAt == null;
    const readOnly = channelReadOnly(channel);
    const banner = endedBanner(channel);
    $("channel-ended-banner").hidden = banner.hidden;
    $("channel-ended-banner").textContent = banner.text;
    syncComposer();
    const pause = pauseControl(channel);
    $("channel-pause").textContent = pause.label;
    $("channel-pause").title = pause.title;
    // The label already says which state it is, so no aria-pressed. It stays
    // enabled while busy: a disabled button drops the keyboard's place.
    $("channel-pause").disabled = pause.disabled;
    $("channel-pause").toggleAttribute("aria-busy", pausing);
    $("channel-pause").classList.toggle("is-paused", pause.paused);
    $("channel-pause").hidden = pause.hidden;
    $("channel-pause-banner").hidden = !pause.paused || pause.disabled || pause.hidden;
    // While stopping or stopped nobody new joins, and messages wait for Continue.
    const halted = ["stopping", "stopped"].includes(periodPhase(channel, state.operation));
    $("channel-message").placeholder = halted ? "Agents read this when the project continues" : "Give direction, share a decision, or ask for an update…";
    $("channel-message").disabled = readOnly;
    $("channel-send").disabled = readOnly || sending;
    // Nothing to invite into an ended or archived channel, so the button goes.
    $("channel-invite").hidden = readOnly || halted;
    if (readOnly || halted) $("channel-invite-dialog").close();
    $("channel-edit-team").hidden = readOnly || !teamSetupShown(channel);
    $("channel-invite").disabled = readOnly || full || halted;
    if (halted) $("channel-invite").title = "Nobody can join while the project is stopping or stopped. Continue it first.";
    $("channel-invite-welcome").hidden = !inviteWelcome({ readOnly, halted, active, orchestratorId: channel.orchestratorId, seats: state.seats || [] });
    $("channel-orchestration-only").checked = !!channel.orchestrationOnly;
    $("channel-orchestration-only").disabled = readOnly;
    $("channel-launch").disabled =
      readOnly || halted ||
      active.some(
        (a) => a.managed && ["starting", "idle", "working"].includes(a.runtime),
      );
    const orchestrator = agents.find((a) => a.id === channel.orchestratorId);
    const leadSeat = (state.seats || []).find((s) => s.id === channel.leadSeatId && !s.retiredAt);
    // A team that has an orchestrator, running or coming back, doesn't need another one.
    $("channel-launch").hidden = readOnly || (!!orchestrator && !orchestrator.leftAt) || leadSeat?.leadKind === "orchestrator";
    $("channel-orchestrator").textContent = channel.endedAt != null ? "Project ended. History is available for reference." : orchestrator
      ? `${orchestrator.name} is orchestrating this project${state.orchestratorKind ? ` · ${orchestratorLabel(state.orchestratorKind, state.fileAccess)}` : ""}.`
      : leadSeat?.leadKind === "directed" ? `No orchestrator assigned. ${leadSeat.name} is the team lead, and you direct.`
      : leadSeat?.leadKind === "orchestrator" ? `No orchestrator running yet. ${leadSeat.name} orchestrates once started.`
      : "No orchestrator assigned. You are the orchestrator!";
    $("channel-setup").hidden = readOnly || !teamSetupShown(channel);
    $("channel-setup").disabled = halted;
    $("channel-setup").title = halted ? "The project is stopped. Continue it first." : "";
    const nextRosterKey = JSON.stringify({
      endedAt: channel.endedAt,
      archived: channel.archived,
      role: channel.orchestratorId,
      rotation: [state.rotation?.current?.seatId, state.rotation?.current?.state, state.rotation?.deferred?.map(r => r.seatId)],
      kind: state.orchestratorKind,
      lead: channel.leadSeatId,
      period: channel.currentPeriodId,
      halted,
      seats: state.seats || [],
      agents: agents.map(({ lastSeen, ...a }) => ({
        ...a,
        stale: !a.managed && Date.now() - lastSeen > 300000,
      })),
    });
    if (nextRosterKey === rosterKey) return;
    rosterKey = nextRosterKey;
    refreshHistoryLabels();
    renderRecipients();
    const list = $("channel-agents");
    list.replaceChildren();
    const team = teamRows(rosterAgents(agents, state.seats), state.seats);
    if (!active.length && !halted && !readOnly)
      list.append(
        node(
          "p",
          team.unstarted.length ? "No agent has joined yet." : "Invite a session to get started.",
          "channel-help",
        ),
      );
    for (const { agent: a, seat } of team.members) {
      const card = node(
        "article",
        undefined,
        "channel-agent" + (a.leftAt ? " is-left" : ""),
      );
      const title = node("div", undefined, "channel-agent-title");
      const name = node("span", undefined, "channel-agent-name");
      name.append(node("strong", a.name));
      title.append(name);
      // The orchestrator's name is set in Settings.
      if (!a.leftAt && !channelReadOnly(channel) && a.id !== channel.orchestratorId) {
        const rename = node("button", undefined, "channel-quick-rename");
        rename.type = "button";
        rename.setAttribute("aria-label", `Rename ${a.name}`);
        rename.title = `Rename ${a.name}`;
        rename.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m16 3 5 5-12 12-6 1 1-6Z"/><path d="m14 5 5 5"/></svg>';
        rename.onclick = () => {
          quickRename = { channelId: current, agentId: a.id };
          $("agent-name-input").value = a.baseName || a.name;
          error("agent-name-error");
          $("agent-name-dialog").showModal(); $("agent-name-input").select();
        };
        name.append(rename);
      }
      if (a.slotLetter && !a.leftAt) title.append(node("span", `Slot ${a.slotLetter}`, "channel-role"));
      // Roles get a line of their own under the name.
      const chips = node("div", undefined, "channel-agent-roles");
      // A member leading without being the chosen lead (none chosen, or the chosen
      // one isn't here) leads only for now: say so.
      const interim = !(channel.leadSeatId && a.seatId === channel.leadSeatId) && channel.orchestratorId !== a.id;
      if (!a.leftAt) for (const role of a.roles || []) {
        const chip = node("span", interim && role === "team lead" ? "interim lead" : role, "channel-role");
        if (interim && role === "team lead") chip.title = channel.leadSeatId
          ? "The chosen lead isn't here, so the longest-present member leads until it joins."
          : "No lead is chosen, so the longest-present member leads until you choose one in Set up team.";
        chips.append(chip);
      }
      card.append(
        title,
        ...(chips.children.length ? [chips] : []),
        node(
          "small",
          `${channelIdentityDetails(a)}${a.managed ? " · managed" : ""}${a.leftAt ? " · left" : a.runtime ? ` · ${a.runtime}` : ""}`,
        ),
        ...seatLines(seat, a),
      );
      const alerts = channelNotificationLabel(a);
      if (alerts) card.append(node("small", alerts, "channel-agent-alerts"));
      const phase = seatState(seat, a) || (a.endedAt != null ? "Session ended" : a.leftAt
        ? "Left"
        : a.phase[0].toUpperCase() + a.phase.slice(1));
      card.append(
        node("p", a.work || "No work status posted yet.", "channel-work"),
        node(
          "small",
          `${phase} · updated ${new Date(a.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}${Date.now() - a.lastSeen > 300000 && !a.leftAt && !a.managed ? " · last check-in over 5 minutes ago" : ""}`,
        ),
      );
      if (!a.leftAt && !channelReadOnly(channel)) {
        const actions = node("div", undefined, "channel-agent-actions");
        const dm = node("button", "DM");
        dm.type = "button";
        dm.setAttribute("aria-label", `DM ${a.name}`);
        dm.disabled = !halted && !state.seats.some((s) => s.agentId === a.id);
        dm.onclick = () => {
          $("channel-to").value = a.id;
          chooseRecipient(a.id);
          updateRecipient();
          $("channel-message").focus();
        };
        // A member on the team edits its whole setup; one without a seat
        // (from before seats existed) keeps the identity editor.
        const rename = node("button", seat ? "Edit" : "Edit identity");
        rename.type = "button";
        rename.setAttribute("aria-label", `${seat ? "Edit" : "Edit identity for"} ${a.name}`);
        rename.onclick = () => (seat ? teamUI.open(seat) : openIdentity(a));
        const role = node(
          "button",
          a.id === channel.orchestratorId ? "Unassign" : "Make orchestrator",
        );
        role.type = "button";
        role.disabled = halted || dm.disabled;
        role.onclick = safely(async () => {
          await api(`/channels/${current}/orchestrator`, {
            agentId: a.id === channel.orchestratorId ? null : a.id,
          });
          await refresh();
        });
        const remove = node(
          "button",
          a.managed && ["starting", "idle", "working"].includes(a.runtime)
            ? "Stop"
            : "Remove",
        );
        remove.type = "button";
        remove.onclick = () => removeMember(a, seat);
        actions.append(dm, rename, role, remove);
        if (seat?.terminal) actions.append(terminalUI.button(seat));
        if (!a.managed) {
          const restore = node("button", "Restore access"); restore.type = "button";
          restore.onclick = () => confirmAction(`Restore access for ${a.name}?`, "Replace this membership's credential and disconnect its old alert helper. Paste the recovery prompt into the same session to resume channel access and alerts without rejoining.", async () => {
            const result = await api(`/channels/${current}/restore-access`, { agentId: a.id });
            $("channel-access-prompt").value = `Continue as ${a.name} in your existing session; do not rejoin. ${result.instructions} After reading history, reconnect alerts by running the same command with JSON ${JSON.stringify({ accessFile: result.sessionAccess.accessFile, action: "notifications", cursor: 0 })} from your native session command tool. Use your last consumed cursor instead of 0 if available.`;
            await refresh(); $("channel-access-dialog").showModal();
          });
          actions.append(restore);
        }
        card.append(actions);
      }
      // A stopped orchestrator that Council launched can come back as a new
      // session with the same setup. Revived ones aren't listed, so this is
      // the latest in a line of revivals, which can read the DMs of all of them.
      if (a.managed && a.leftAt && !channelReadOnly(channel)) {
        const actions = node("div", undefined, "channel-agent-actions");
        const revive = node("button", "Revive");
        revive.type = "button";
        revive.setAttribute("aria-label", `Revive ${a.name}`);
        const running = agents.some((b) => !b.leftAt && b.managed && ["starting", "idle", "working"].includes(b.runtime));
        revive.disabled = running;
        revive.title = running ? "Stop the running orchestrator before reviving this one" : "Start a new session with the same tool, model and thinking level";
        const replacing = orchestrator && orchestrator.id !== a.id ? `, replacing ${orchestrator.name}` : "";
        revive.onclick = () =>
          confirmAction(
            `Revive ${a.name}?`,
            `Start a new ${a.engine} session with ${a.model || "the same model"}${a.effort ? ` and ${a.effort} thinking` : ""}, and make it the orchestrator${replacing}. It can read the whole channel history, including ${a.name}'s DMs, and uses that tool's normal model usage.`,
            async () => {
              await api(`/channels/${current}/agents/${a.id}/revive`, {});
              await refresh();
            },
            { label: "Revive", danger: false },
          );
        actions.append(revive);
        card.append(actions);
      }
      // A member that left is still on the team, holding its tasks, until
      // the Human edits its setup or takes it off the team.
      const leftActions = a.leftAt ? leftMemberActions(seat, channel, channelReadOnly(channel)) : [];
      if (leftActions.length) {
        const actions = card.querySelector(".channel-agent-actions") || card.appendChild(node("div", undefined, "channel-agent-actions"));
        actions.append(...seatActions(seat, a.name, leftActions));
      }
      // A member that left can still have its last screen to show.
      if ((a.leftAt || channelReadOnly(channel)) && seat?.terminal) {
        const actions = card.querySelector(".channel-agent-actions") || card.appendChild(node("div", undefined, "channel-agent-actions"));
        actions.append(terminalUI.button(seat));
      }
      if (seat) addRun(card, seat, halted);
      list.append(card);
    }
    // Members the Human added, whom no agent session has joined as yet.
    for (const seat of team.unstarted) {
      const card = node("article", undefined, "channel-agent is-unstarted");
      const title = node("div", undefined, "channel-agent-title");
      title.append(node("span", undefined, "channel-agent-name"));
      title.firstChild.append(node("strong", seat.name));
      const chips = node("div", undefined, "channel-agent-roles");
      for (const role of seat.roles || []) chips.append(node("span", role, "channel-role"));
      card.append(title, ...(chips.children.length ? [chips] : []), node("small", seatIdentity(seat)), ...seatLines(seat));
      if (seat.instructions) card.append(node("p", seat.instructions, "channel-work channel-seat-instructions"));
      card.append(node("small", seatState(seat)));
      if (!channelReadOnly(channel)) {
        const actions = node("div", undefined, "channel-agent-actions");
        actions.append(...seatActions(seat, seat.name));
        card.append(actions);
      }
      // Started by Council but not joined yet: its terminal shows login or trust prompts.
      if (seat.terminal) {
        const actions = card.querySelector(".channel-agent-actions") || card.appendChild(node("div", undefined, "channel-agent-actions"));
        actions.append(terminalUI.button(seat));
      }
      addRun(card, seat, halted);
      list.append(card);
    }
  }
  // A member whose tool is out of quota, and when Council will bring it back.
  function usageLimitText({ resetsAt, estimated }) {
    const when = new Date(resetsAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
    return estimated ? `Out of quota. No reset time given, so Council will try again ${when}.` : `Out of quota until ${when}. Council will bring it back then.`;
  }
  // The lead's role, a Council start's progress, and the one thing to do about it.
  function addRun(card, seat, halted) {
    const lines = [];
    // A joined lead already carries the Orchestrator or Team lead chip.
    if (seat.leadKind && !(state.agents || []).some((a) => a.seatId === seat.id && !a.leftAt)) lines.push(node("small", `Lead: ${leadLabel(seat.leadKind)}`, "channel-seat-lead"));
    if (seat.usageLimit) lines.push(node("small", usageLimitText(seat.usageLimit), "channel-seat-run is-attention"));
    const line = runLine(seat.run);
    if (line) lines.push(node("small", line.text, "channel-seat-run" + (["renew", "start"].includes(line.action) || seat.run.state === "unknown" ? " is-attention" : "")));
    if (lines.length) (card.querySelector(".channel-agent-actions") ? card.querySelector(".channel-agent-actions").before(...lines) : card.append(...lines));
    if (channelReadOnly(state.channel)) return;
    const buttons = [];
    const button = (text, label, onclick) => { const b = node("button", text); b.type = "button"; b.setAttribute("aria-label", label); b.onclick = onclick; buttons.push(b); return b; };
    if (line?.action === "renew") button("Renew", `Renew ${seat.name}'s join link`, async () => {
      try {
        await setupUI.renew(seat.id, seat.run.startId);
        toast(seat.run.mode === "manual" ? `Join link renewed. Run ${seat.name}'s same prompt again.` : `Join link renewed. ${seat.name} can run its join command again.`);
      } catch (e) { toast(e.message); }
    });
    if (seat.run?.mode === "manual" && seat.run.state === "starting") button("Show command", `Show the command to start ${seat.name}`, () => void setupUI.openCommand(seat.id));
    if (!halted && restartable(seat, state.agents)) button(seat.run ? "Start again" : "Start", `Start ${seat.name}`, () => void setupUI.startOne(seat));
    if (!buttons.length) return;
    const actions = card.querySelector(".channel-agent-actions") || card.appendChild(node("div", undefined, "channel-agent-actions"));
    actions.prepend(...buttons);
  }
  // The seat's folder, and its next-start settings where they differ from the session.
  function seatLines(seat, agent) {
    const lines = [];
    const folder = folderLine(seat);
    if (folder) lines.push(node("small", folder, "channel-seat-folder"));
    if (seat?.folderObservation && !seat.retiredAt && !state.channel.endedAt && !state.channel.archived) {
      const clear = node("button", "Clear recorded folder");
      clear.type = "button";
      clear.setAttribute("aria-label", `Clear recorded folder for ${seat.name}`);
      clear.onclick = async () => {
        clear.disabled = true;
        try {
          await api(`/channels/${current}/periods/clear-folder`, {seatId:seat.id, runId:seat.folderObservation.runId});
          await refresh();
        } catch (error) { toast(error.message); clear.disabled = false; }
      };
      lines.push(clear);
    }
    const next = nextStartLine(seat, agent);
    if (next) lines.push(node("small", next, "channel-seat-next"));
    return lines;
  }
  // Remove (or Stop, for a running managed orchestrator) on a member's card and in Edit team.
  function removeMember(a, seat) {
    const stop = a.managed && ["starting", "idle", "working"].includes(a.runtime);
    const terminal = seat?.terminal && seat.terminal.status !== "exited";
    confirmAction(
      stop ? `Stop ${a.name}?` : `Remove ${a.name}${seat ? " from the team" : ""}?`,
      a.managed
        ? "This ends channel membership and stops its managed session. It stays on the team, offline, so you can revive it."
        : `This ends channel membership${seat ? " and removes it from the team" : ""}. Its past messages and work stay attributed to it. ${terminal ? "Its Council terminal session is closed, and anything it hasn't saved is lost." : "Its agent process stays under its own host’s control."}`,
      async () => {
        await api(`/channels/${current}/agents/${a.id}/remove`, {});
        await refresh();
      },
      { label: stop ? "Stop" : "Remove" },
    );
  }
  function seatActions(seat, name, which = ["edit", "remove"]) {
    const edit = node("button", "Edit"); edit.type = "button";
    edit.setAttribute("aria-label", `Edit ${name}`);
    edit.onclick = () => teamUI.open(seat);
    const retire = node("button", "Remove from team"); retire.type = "button";
    retire.setAttribute("aria-label", `Remove ${name} from the team`);
    retire.onclick = () => teamUI.retire(seat);
    return [...(which.includes("edit") ? [edit] : []), ...(which.includes("remove") ? [retire] : [])];
  }
  function openIdentity(a) {
    const orchestrating = a.id === state?.channel.orchestratorId;
    renameId = a.id;
    $("channel-new-name").value = a.baseName || a.name;
    $("channel-identity-roles").value = (a.assignedRoles || []).join(", ");
    $("channel-identity-roles").readOnly = orchestrating;
    $("channel-identity-roles").title = orchestrating ? "The orchestrator's roles are orchestrator and team lead" : "";
    renameRoles = $("channel-identity-roles").value;
    $("channel-new-name").readOnly = orchestrating;
    $("channel-new-name").title = orchestrating ? "The orchestrator's name is set in Settings" : "";
    for (const [field, id] of [
      ["engine", "engine"],
      ["model", "model"],
      ["effort", "effort"],
      ["sessionName", "session"],
    ])
      $("channel-identity-" + id).value = a[field] || "";
    error("channel-rename-error");
    $("channel-rename-dialog").showModal();
  }
  function renderRecipients() {
    if (!state) return;
    const { channel, agents } = state;
    const leadRotation = seatRotation(state.rotation, channel.leadSeatId);
    const recipients = channel.stoppedAt || channel.stoppingAt ? agents :
      agents.filter((a) => state.seats.some((s) => s.agentId === a.id && !parked(seatRotation(state.rotation, s.id))));
    const options = recipientOptions(recipients, channel.orchestratorId);
    selection = recipientSelection(options, channel, selection, chosenRecipient, drafts.get(current)?.to);
    // Do not turn a lead DM into a broadcast while the member is parked.
    const rotatingLead = leadRotation && (parked(leadRotation) || !channel.orchestratorId);
    if (rotatingLead && !selection.chosen && !drafts.has(current)) selection.value = "";
    const to = $("channel-to");
    to.replaceChildren(...options.map((o) => new Option(o.label, o.value)));
    if (!selection.value) to.prepend(new Option("Choose recipient", ""));
    to.value = selection.value;
    to.required = true;
    updateRecipient();
  }
  $("channel-message").oninput = (event) => {
    const text = event.target.value;
    if (text) drafts.set(current, { text, to: drafts.get(current)?.to ?? $("channel-to").value });
    else { drafts.delete(current); renderRecipients(); }
  };
  function updateRecipient() {
    const to = $("channel-to");
    if (!to.value) {
      const draft = drafts.get(current);
      const old = draft && state.agents.find((a) => a.id === draft.to);
      const next = old?.seatId && state.agents.find((a) => a.seatId === old.seatId && !a.leftAt && a.sessionNumber > old.sessionNumber);
      $("channel-dm-note").textContent = next ? `${next.name} replaced ${old.name}. Choose a recipient for this draft.` :
        old && !old.leftAt && seatRotation(state.rotation, old.seatId) ? `${old.name} is parked. Wait or choose a recipient.` :
        draft?.to === "" ? "Choose who should receive this draft." :
        draft ? "Recipient left. Choose who should receive this draft." : "Lead is rotating. Wait or choose a recipient.";
      return;
    }
    $("channel-dm-note").textContent =
      to.value === "everyone"
        ? "Broadcast to all agents"
        : `DM to ${to.selectedOptions[0]?.textContent || "agent"} · visible to you`;
  }
  $("channel-to").onchange = () => { chooseRecipient($("channel-to").value); updateRecipient(); };
  // The Human's pick of recipient, kept for this channel's current work session.
  const recipientKey = () => `council.recipient.${current}`;
  function chosenRecipient() {
    try { return JSON.parse(localStorage.getItem(recipientKey())); } catch { return null; }
  }
  function chooseRecipient(to) {
    if (!to) return;
    const draft = drafts.get(current);
    if (draft) draft.to = to;
    const chosen = { to, periodId: state?.channel?.currentPeriodId ?? null };
    selection = { ...selection, chosen, value: to };
    try { localStorage.setItem(recipientKey(), JSON.stringify(chosen)); } catch { /* This tab still remembers the pick. */ }
  }
  function refreshHistoryLabels() {
    for (const event of messageEvents.values()) {
      const header = messageHeaders.get(event);
      if (header) renderMessageHeader(header, event);
      tasksUI.updateAcknowledgments(event);
    }
    for (const [element, describe] of systemLabels) element.textContent = describe();
    readReceipts.refresh();
  }
  function appendSystemLabel(describe) {
    const element = node("p", describe(), "channel-system-event");
    systemLabels.set(element, describe);
    $("channel-messages").append(element);
  }
  function renderMessageHeader(header, event) {
    const p = event.payload;
    const identity = channelMessageIdentity(p.authorIdentity, state?.agents.find((a) => a.id === event.authorId));
    const recipient = channelMessageIdentity(p.recipientIdentity, state?.agents.find((a) => a.id === event.recipientId));
    const author = node("div", undefined, "channel-message-author");
    author.append(node("strong", historicalLabel(event.authorId, p.author)));
    if (event.authorId !== "human")
      author.append(
        node(
          "small",
          channelIdentityDetails(identity),
          "channel-message-identity",
        ),
      );
    const label = event.recipientId ? `DM → ${historicalLabel(event.recipientId, p.recipient)}` : "to everyone";
    const target = node("span", label, "channel-message-target");
    if (recipient) target.append(node("span", ` · ${channelIdentityDetails(recipient)}`, "channel-message-identity"));
    target.title = target.textContent;
    if (event.id < state?.currentPeriod?.firstEventId) {
      author.append(node("small", "Earlier session", "wd-previous"));
    }
    header.replaceChildren(author, target);
  }
  function appendEvent(e) {
    readReceipts.apply(e);
    filesUI.event(e);
    const feed = $("channel-messages"),
      p = e.payload;
    if (e.type === "message") {
      const article = node(
        "article",
        undefined,
        "channel-message" + (e.recipientId ? " is-dm" : ""),
      );
      article.dataset.eventId = e.id;
      if (e.recipientId && e.authorId !== "human" && e.recipientId !== "human") article.classList.add("wd-private");
      const header = node("div", undefined, "channel-message-meta");
      messageEvents.set(e.id, e);
      messageHeaders.set(e, header);
      renderMessageHeader(header, e);
      const footer = node("div", undefined, "channel-message-footer");
      if (e.authorId === "human") footer.append(readReceipts.badge(e.id));
      const time = node("time", new Date(e.createdAt).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      }));
      time.dateTime = new Date(e.createdAt).toISOString();
      time.title = new Date(e.createdAt).toLocaleString();
      footer.append(time);
      tasksUI.messageFooter(e, footer);
      decisionsUI.messageFooter(e, footer);
      article.append(header, renderMarkdown(p.text), footer);
      feed.append(article);
      tasksUI.updateAcknowledgments(e);
    } else {
      if (e.type === "message.acknowledged") {
        const original = messageEvents.get(p.eventId);
        if (original) {
          original.acknowledgments ||= [];
          if (!original.acknowledgments.some((a) => a.actorId === p.actorId)) original.acknowledgments.push(p);
          tasksUI.updateAcknowledgments(original);
        }
      }
      if (e.type.startsWith("task.")) {
        const actor = () => historicalLabel(e.authorId, null, e.createdAt);
        appendSystemLabel(() => `${actor()}: ${e.type.slice(5).replaceAll("_", " ")} - ${taskHeading(p.task)}${p.note ? " - " + p.note : ""}`);
      }
      if (e.type.startsWith("decision.")) {
        const actor = () => historicalLabel(e.authorId, null, e.createdAt);
        const title = p.decision.title, note = p.note ? " - " + p.note : "";
        const line = {
          flag: () => `${actor()} flagged the decision "${title}" for your review${note}`,
          unflag: () => `${actor()} removed the review flag from "${title}"${note}`,
          endorse: () => `${actor()} endorsed the decision "${title}"`,
          overrule: () => `${actor()} overruled the decision "${title}"${note}`,
          request_explanation: () => `${actor()} asked for more detail on the decision "${title}"${note}`,
          explain: () => `${actor()} explained the decision "${title}"${note}`,
        }[e.type.slice(9)];
        appendSystemLabel(line || (() => `${actor()}: decision ${e.type.slice(9).replaceAll("_", " ")} - ${title}${note}`));
      }
      if (e.type.startsWith("milestone.")) {
        const actor = () => historicalLabel(e.authorId, null, e.createdAt);
        const verb = { created: "added", edited: "edited", moved: "moved", started: "started", completed: "completed", dropped: "dropped", reopened: "reopened", confirmed: "confirmed", undone: "undid the change to", objected: "objected to the change to", objection_withdrawn: "withdrew an objection to" }[e.type.slice(10)] || e.type.slice(10);
        const tentative = p.milestone.tentative && e.authorId !== "human" && !["objected", "objection_withdrawn"].includes(e.type.slice(10)) ? " (tentative)" : "";
        const contested = p.contested === true ? " · now contested" : p.contested === false ? " · no longer contested" : "";
        appendSystemLabel(() => `${actor()} ${verb} milestone ${p.milestone.id} ${p.milestone.title}${tentative}${contested}${p.note ? " - " + p.note : ""}`);
      }
      if (e.type.startsWith("question.")) {
        const actor = () => historicalLabel(e.authorId, null, e.createdAt);
        appendSystemLabel(() => questionActivity(e.type, p.question, actor()));
      }
      if (e.type === "file.registered") appendSystemLabel(() => `${e.authorId ? historicalLabel(e.authorId, null, e.createdAt) : "Council of Bots"} added a file - ${p.file.title}`);
      if (e.type === "file.updated") {
        const [file, replacement] = p.files;
        const what = { set_key: `made ${file.title} a key document`, unset_key: `removed ${file.title} from the key documents`, supersede: `replaced ${file.title} with ${replacement?.title} as a key document`, refresh: `marked ${file.title} superseded by its refresh, ${replacement?.title}` }[p.action];
        appendSystemLabel(() => `${e.authorId ? historicalLabel(e.authorId, null, e.createdAt) : "Council of Bots"} ${what}`);
      }
      const memberLabel = () => historicalLabel(p.agentId || p.id, p.name);
      const descriptions = {
        "human.address-changed": () => `Agents should now address you as ${p.humanName}.`,
        "channel.created": () => "Channel created.",
        "channel.renamed": () => e.authorId === "human" ? `You renamed this channel “${p.title}”.` : `The orchestrator named this channel “${p.title}”.`,
        "channel.brief": () => "The human updated the project brief.",
        "work.ready": () => `Shared reservation cleared for ${p.taskIds.join(", ")}${p.more ? " and " + p.more + " more" : ""}. Check the plan for current availability.`,
        "rotation.configured": () => `Session rotation changed to ${p.mode}.`,
        "rotation.requested": () => `Requested a handoff from ${historicalLabel(e.recipientId)}.`,
        "rotation.parked": () => `${historicalLabel(e.authorId)} saved a handoff and parked.`,
        "rotation.closing": () => "Closing the previous session.",
        "rotation.launching": () => "Starting a fresh session.",
        "rotation.joining": () => "Waiting for the fresh session to join.",
        "rotation.takeover": () => `${historicalLabel(e.recipientId)} joined to review the handoff.`,
        "rotation.cancelled": () => "Session rotation cancelled.",
        "rotation.retry": () => "Retrying session rotation.",
        "rotation.failed": () => "Rotation needs attention. Check the team overview.",
        "work.checkpoint": () => `${historicalLabel(e.authorId, null, e.createdAt)} saved handoff #${e.id} · ${p.summary}`,
        "work.method": () => `${historicalLabel(e.authorId, null, e.createdAt)} updated the working plan · #${e.id}`,
        "work.check-start": () => `${historicalLabel(e.authorId, null, e.createdAt)} reserved ${p.resource} for #${e.id} · ${p.name}`,
        "work.check-end": () => `Check #${p.runId} · ${p.outcome} · ${p.evidence}`,
        "member.stalled": () => `${historicalLabel(p.id)} stopped responding. ${p.action}`,
        "member.limited": () => `${p.name} is out of quota${p.estimated ? "" : ` until ${new Date(p.resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`}.`,
        "member.resumed": () => `${p.name} is back from its usage limit. ${p.how}`,
        "agent.joined": () => `${memberLabel()} joined · ${channelIdentityDetails(p)}`,
        "agent.identity": () =>
          `${memberLabel()} updated session details · ${channelIdentityDetails(p)}`,
        "agent.delivery-skipped": () => `${memberLabel()}: ${p.message}`,
        "agent.renamed": () =>
          `${p.oldName} is now ${p.name}. Name change shared with every agent.`,
        "agent.roles": () =>
          p.roles.length ? `${memberLabel()} roles: ${p.roles.join(", ")}` : `${memberLabel()} has no roles`,
        "agent.left": () => `${memberLabel()} left the channel.`,
        "channel.orchestration-only": () => p.enabled ? "Orchestration only enabled. The orchestrator must delegate all tasks." : "Orchestration only disabled.",
        "channel.orchestrator": () =>
          p.rotatingTo ? `Holding the lead role for ${p.rotatingTo}.` : p.name
            ? `${memberLabel()} is now the orchestrator.`
            : "Orchestrator role is unassigned.",
        "channel.ended": () => "Project ended by the human. Memberships closed; history retained.",
        "channel.archived": () =>
          p.archived ? "Channel archived." : "Channel unarchived.",
        "agent.error": () => `Orchestrator error: ${p.message}`,
        "research.refreshed": () => p.outcome === "complete"
          ? `Research refreshed: ${p.title}. The new report is in Files; the earlier one stays there as superseded.`
          : `Research refresh incomplete: ${p.title}. The last good report stays current. ${p.reason}`,
      };
      if (descriptions[e.type])
        appendSystemLabel(descriptions[e.type]);
      if (e.type === "rotation.accepted") {
        const marker = node("button", `${p.previous} → ${p.name} · View handoff`, "work-link wr-divider");
        marker.type = "button";
        marker.setAttribute("aria-haspopup", "dialog");
        marker.onclick = () => desk.handoff(e.channelId, p);
        feed.append(marker);
      }
      // Seat changes the Human made. A join's own seat is covered by its
      // "joined" line, so automatic ones aren't repeated.
      if (e.type.startsWith("seat.") && e.authorId === "human") {
        const line = { created: "added {} to the team", updated: "updated {}'s setup", retired: "took {} off the team" }[e.type.slice(5)];
        if (line) appendSystemLabel(() => `${historicalLabel(e.authorId, null, e.createdAt)} ${line.replace("{}", p.seat.name)}.`);
      }
      if (e.type.startsWith("period.") || e.type === "seat.folder-cleared") {
        const describe = () => periodActivity(e, {
          actor: () => historicalLabel(e.authorId, null, e.createdAt),
          seatName: (id) => state?.seats?.find((s) => s.id === id)?.name || "A former member",
          time: (ms) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
        });
        if (describe()) appendSystemLabel(describe);
      }
    }
  }
  $("channel-composer").onsubmit = async (e) => {
    e.preventDefault();
    if (sending || !current || !state || !$("channel-to").value) return;
    const text = $("channel-message").value.trim();
    if (!text) return;
    const id = current,
      to = $("channel-to").value;
    sending = true;
    $("channel-send").disabled = true;
    try {
      await api(`/channels/${id}/messages`, {
        text,
        to,
        key: crypto.randomUUID(),
      });
      if (drafts.get(id)?.text.trim() === text) drafts.delete(id);
      if (current === id) {
        if (!drafts.has(id)) {
          $("channel-message").value = "";
          renderRecipients();
        }
        await refresh();
        $("channel-messages").scrollTop = $("channel-messages").scrollHeight;
      }
      void onListChanged();
    } catch (e) {
      error("channel-error", e.message);
    } finally {
      sending = false;
      if (current === id)
        $("channel-send").disabled = channelReadOnly(state?.channel);
    }
  };
  $("channel-pause").onclick = async () => {
    if (pausing || !current || !state) return;
    const id = current, { paused } = pauseControl(state.channel);
    pausing = true;
    $("channel-pause").setAttribute("aria-busy", "true");
    try {
      await api(`/channels/${id}/pause`, { paused: !paused });
      toast(paused ? "Unpaused. Agents were told to resume." : "Paused. Agents were told to get to a stopping point.");
      if (current === id) await refresh();
      void onListChanged();
    } catch (e) {
      error("channel-error", e.message);
    } finally {
      pausing = false;
      $("channel-pause").removeAttribute("aria-busy");
      if (current === id && state) $("channel-pause").disabled = pauseControl(state.channel).disabled;
    }
  };
  $("channel-message").onkeydown = (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $("channel-composer").requestSubmit();
    }
  };
  $("channel-rename-form").onsubmit = async (e) => {
    e.preventDefault();
    const button =
      e.submitter ||
      $("channel-rename-form").querySelector("button[type=submit]");
    button.disabled = true;
    try {
      const rolesChanged = $("channel-identity-roles").value !== renameRoles;
      const rolesProblem = rolesChanged ? validateRoles(parseRoleList($("channel-identity-roles").value)) : "";
      if (rolesProblem) throw new Error(rolesProblem);
      await api(`/channels/${current}/agents/${renameId}/identity`, {
        name: $("channel-new-name").value,
        engine: $("channel-identity-engine").value,
        model: $("channel-identity-model").value,
        effort: $("channel-identity-effort").value,
        sessionName: $("channel-identity-session").value,
      });
      if (rolesChanged)
        await api(`/channels/${current}/roles`, { agentId: renameId, roles: parseRoleList($("channel-identity-roles").value) });
      $("channel-rename-dialog").close();
      await refresh();
    } catch (e) {
      // Show the screen as the server has it, so a half-saved form is not mistaken for nothing saved.
      await refresh().catch(() => {});
      error("channel-rename-error", e.message);
    } finally {
      button.disabled = false;
    }
  };
  async function loadInvitation() {
    const request = ++inviteRequest, id = current;
    invite = null;
    $("channel-copy-prompt").disabled = true;
    $("channel-invite-prompt").value = "Loading instructions...";
    $("channel-invite-instructions").textContent = "";
    error("channel-invite-error");
    try {
      const result = await api(`/channels/${id}/invite`);
      if (request !== inviteRequest || id !== current) return;
      invite = result;
      $("channel-invite-prompt").value = result.prompt;
      $("channel-invite-instructions").textContent = result.instructions;
      $("channel-copy-prompt").disabled = false;
    } catch (e) {
      if (request !== inviteRequest || id !== current) return;
      $("channel-invite-prompt").value = "";
      error("channel-invite-error", e.message);
    }
  }
  $("channel-invite-switch").onclick = () => {
    $("channel-invite-dialog").close();
    desk.rotation();
  };
  $("channel-invite").onclick = () => {
    const r = state?.rotation;
    $("channel-invite-replace").hidden = !r?.members.some((m) => m.invited) && !r?.current?.invited;
    $("channel-invite-switch").textContent = r?.current?.invited ? "Continue " + r.current.name + "’s handoff →" : "Open session rotation →";
    $("channel-invite-dialog").showModal();
    void loadInvitation();
  };
  $("channel-invite-welcome-button").onclick = () => $("channel-invite").click();
  // One bar: tabs on the left, the rarely used actions in the ⋯ menu on the far right.
  const moreMenu = $("channel-more-menu"), moreButton = $("channel-more-button");
  const closeMore = () => { moreMenu.hidden = true; moreButton.setAttribute("aria-expanded", "false"); };
  moreButton.onclick = (e) => { e.stopPropagation(); moreMenu.hidden = !moreMenu.hidden; moreButton.setAttribute("aria-expanded", String(!moreMenu.hidden)); };
  moreMenu.addEventListener("click", (e) => { if (e.target.closest("button")) closeMore(); });
  for (const b of moreMenu.querySelectorAll("[data-desk]")) b.onclick = () => desk.show(b.dataset.desk);
  document.addEventListener("click", (e) => { if (!moreMenu.hidden && !e.target.closest(".channel-more")) closeMore(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !moreMenu.hidden) { closeMore(); moreButton.focus(); } });
  $("channel-access-copy").onclick = safely(async () => { await navigator.clipboard.writeText($("channel-access-prompt").value); toast("Recovery prompt copied."); });
  $("channel-copy-prompt").onclick = safely(async () => {
    if (!invite) return;
    await navigator.clipboard.writeText(invite.prompt);
    toast("Agent prompt copied.");
  });
  $("channel-continue").onclick = () => { void continueUI.open(); };
  function renderEfforts() {
    const m = catalog
      .find((e) => e.id === $("channel-launch-engine").value)
      ?.models.find((m) => m.id === $("channel-launch-model").value);
    $("channel-launch-effort").replaceChildren(
      new Option("Default", ""),
      ...(m?.efforts || []).map((e) => new Option(e, e)),
    );
  }
  function renderModels() {
    const engine = catalog.find(
      (e) => e.id === $("channel-launch-engine").value,
    );
    $("channel-launch-model").replaceChildren(
      ...(engine?.models || []).map((m) => new Option(m.label || m.id, m.id)),
    );
    renderEfforts();
    $("channel-launch-submit").disabled = !engine?.models?.length;
  }
  $("channel-launch-engine").onchange = renderModels;
  $("channel-launch-model").onchange = renderEfforts;
  $("channel-orchestration-only").onchange = safely(async (event) => {
    const toggle = event.target, id = current;
    toggle.disabled = true;
    try {
      await api(`/channels/${id}/orchestration-only`, { enabled: toggle.checked });
      if (current === id) await refresh();
    } finally {
      if (current === id) {
        toggle.checked = !!state.channel.orchestrationOnly;
        toggle.disabled = channelReadOnly(state.channel);
      }
    }
  });
  $("channel-launch").onclick = safely(async () => {
    $("channel-launch-form").reset();
    error("channel-launch-error");
    $("channel-launch-dialog").showModal();
    $("channel-launch-submit").disabled = true;
    try {
      catalog = (await getEngines()).filter(
        (e) =>
          e.installed && !e.error && e.auth !== "required" && e.models?.length,
      );
      $("channel-launch-engine").replaceChildren(
        ...catalog.map((e) => new Option(e.label, e.id)),
      );
      renderModels();
      if (!catalog.length)
        error(
          "channel-launch-error",
          "No usable tool found. Install or sign in to a supported CLI, then refresh tool detection on the home page.",
        );
    } catch (e) {
      error("channel-launch-error", e.message);
    }
  });
  $("channel-launch-form").onsubmit = async (e) => {
    e.preventDefault();
    $("channel-launch-submit").disabled = true;
    error("channel-launch-error");
    try {
      const launched = await setupUI.withReplace((replace) => api(`/channels/${current}/launch`, {
        engine: $("channel-launch-engine").value,
        model: $("channel-launch-model").value,
        effort: $("channel-launch-effort").value,
        ...(replace ? { replace: true } : {}),
      }));
      if (launched === null) return; // Kept the orchestrator seat.
      $("channel-launch-dialog").close();
      await refresh();
    } catch (e) {
      error("channel-launch-error", e.message);
    } finally {
      $("channel-launch-submit").disabled = false;
    }
  };
  setInterval(() => void refresh(), 2500);
  return {
    home,
    async select(id) {
      current = id;
      generation++;
      const epoch = generation;
      cursor = 0;
      earlier = false;
      desk.reset(launches.get(id));
      launches.delete(id);
      messageEvents.clear();
      systemLabels.clear();
      renames.clear();
      readReceipts.clear();
      tasksUI.reset();
      decisionsUI.reset();
      milestonesUI.reset();
      questionsUI.reset();
      filesUI.reset();
      state = null;
      rosterKey = "";
      $("collaboration").hidden = !id;
      if (!id) return;
      $("channel-title").textContent = "Loading channel…";
      $("channel-brief").textContent = "";
      $("channel-brief-peek").textContent = "";
      $("channel-brief-box").open = false;
      $("channel-milestone-line").hidden = true;
      $("channel-agents").replaceChildren();
      $("channel-messages").replaceChildren();
      $("channel-message").value = drafts.get(id)?.text || "";
      // A previous request may still be finishing; its generation guard discards it.
      while (loading) await new Promise((r) => setTimeout(r, 30));
      if (epoch === generation) await refresh(id, epoch);
    },
    renderList(channels, query, includeArchived = false) {
      home.recent(channels, query);
      const visible = archivedFilter(channels, { includeArchived });
      $("channel-total").textContent = visible.length;
      const list = $("channel-list");
      list.replaceChildren();
      if (actionMenu.matches(":popover-open")) {
        const updated = channels.find((c) => c.id === menuChannel?.id);
        if (updated) updateMenu(updated); else closeMenu();
      }
      if (!visible.length)
        list.append(
          node(
            "p",
            query ? "No matching channels." : channels.length ? "All channels are archived. Tick Include archived to see them." : "Bring existing agents together.",
            "rail-empty",
          ),
        );
      const appendChannel = (c) => {
        const link = node(
          "a",
          undefined,
          "room-link channel-link" + (c.id === current ? " active" : ""),
        );
        link.href = `#channel=${c.id}`;
        link.append(
          node("span", "#", "channel-hash"),
          node("div", undefined, "room-link-body"),
        );
        link.lastChild.append(
          node("strong", c.title),
          node(
            "small",
            c.endedAt != null ? (c.archived ? "Ended · Archived" : "Ended") : c.archived
              ? "Archived"
              : c.stoppedAt ? "Stopped · Continue…" : c.stoppingAt ? "Stopping…" : c.pausedAt ? "Paused" : `${c.agentCount} joined`,
          ),
        );
        const row = node("div", undefined, "channel-list-row");
        const gear = node("button", "\u2699", "icon-btn channel-gear");
        gear.type = "button";
        gear.dataset.channelId = c.id;
        gear.title = `Actions for ${c.title}`;
        gear.setAttribute("aria-label", `Actions for ${c.title}`);
        gear.setAttribute("aria-haspopup", "menu");
        gear.setAttribute("aria-controls", "channel-actions-menu");
        gear.setAttribute("aria-expanded", String(actionMenu.matches(":popover-open") && menuChannel?.id === c.id));
        gear.onclick = () => openMenu(c, gear);
        gear.onkeydown = (event) => { if (event.key === "ArrowDown") { event.preventDefault(); openMenu(c, gear); } };
        row.append(link, gear);
        list.append(row);
      };
      const { open, archived } = splitArchived(visible);
      for (const c of open) appendChannel(c);
      if (archived.length) {
        list.append(node("div", "Archived", "room-group-label"));
        for (const c of archived) appendChannel(c);
      }
    },
  };
}
