// Stop for now, the return view and Continue on the channel page.
import { seatIdentity, folderLine, checkpointText } from "./channel-team.js";

// Where the project stands. "continuing" means Continue was pressed and some
// chosen member isn't back yet.
export function periodPhase(channel = {}, operation = null) {
  if (channel.endedAt != null) return "finished";
  if (channel.stoppingAt != null) return "stopping";
  if (channel.stoppedAt != null) return "stopped";
  if (operation?.kind === "continue" && operation.seats?.some((s) => s.outcome !== "confirmed")) return "continuing";
  return "working";
}

export function timeLeft(deadlineAt, now = Date.now()) {
  const seconds = Math.ceil((deadlineAt - now) / 1000);
  if (!Number.isFinite(seconds)) return "";
  if (seconds <= 0) return "Deadline passed. Closing…";
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} left`;
}

const NOTE_STATUS = { saved: "Notes saved", retro_waiting: "Notes saved, waiting for retro", waiting: "Waiting for notes", missing: "No notes" };
export const stopRows = (operation, nameOf) =>
  (operation?.seats || []).map((s) => ({ seatId: s.seatId, name: nameOf(s.seatId), status: NOTE_STATUS[s.noteStatus] || "", tone: s.noteStatus, quiet: quietLabel(s.quietState) }));
const count = (value) => Array.isArray(value) ? value.length : Number(value) || 0;
export function taskCheckpointLine(checkpoint) {
  if (!checkpoint) return "";
  const done = count(checkpoint.completed), open = count(checkpoint.open);
  return `At the stop: ${done} task${done === 1 ? "" : "s"} finished, ${open} open`;
}

const QUIET = { session_open: "Stopped, session open", closed: "Session closed", still_stopping: "Still stopping", unknown: "Couldn't confirm it stopped", externally_controlled: "In your own session" };
export const quietLabel = (quietState) => QUIET[quietState] || "";

const PLANS = {
  check_open: "Check open session",
  fresh_context: "Start new session with project context",
  manual_reconnect: "Reconnect in its own session",
  unavailable: "Can't run",
};
export const planLabel = (plan) => PLANS[plan] || "";

// The Continue dialog's one status line: where the team's sessions stand. Before
// Continue it counts sessions from each member's plan; after, from each outcome.
export function teamStatus({ plans = null, outcomes = null } = {}) {
  const list = outcomes ?? plans ?? [];
  const n = list.length, count = (v) => list.filter((x) => x === v).length;
  const members = `${n} member${n === 1 ? "" : "s"}`;
  if (!n) return "Team: no members chosen";
  if (!outcomes) {
    const open = count("check_open");
    if (!open) return `Team: ${members} · ${n === 1 ? "session" : "all sessions"} closed`;
    return `Team: ${members} · ${open === n ? (n === 1 ? "session" : "all sessions") + " still open" : `${open} session${open === 1 ? "" : "s"} still open, ${n - open} closed`}`;
  }
  const back = count("confirmed");
  if (back === n) return `Team: ${n === 1 ? "back" : `all ${n} back`}`;
  return [`Team: ${back} of ${n} back`,
    count("checking") && `${count("checking")} starting`,
    count("needs_attention") && `${count("needs_attention")} need${count("needs_attention") === 1 ? "s" : ""} you`,
    count("failed") && `${count("failed")} couldn't start`,
    count("offline") && `${count("offline")} offline`].filter(Boolean).join(" · ");
}

export function folderCheckLine(seat) {
  if (!["check_open","manual_reconnect"].includes(seat.plan)) return "";
  return seat.expectedCwd === "" || seat.willRecordFolder
    ? "Council will record the folder without comparison on this return." : "";
}

export function outcomeLabel(seat = {}) {
  switch (seat.outcome) {
    case "checking": return seat.plan === "fresh_context" ? "Starting new session with project context…" : "Checking open session…";
    case "confirmed": return seat.folderRecorded ? "Back: folder recorded without comparison" : seat.confirmedMode === "fresh_context" ? "Back: new session with project context" : "Back: reusing open session";
    case "needs_attention": return "Needs you: reconnect";
    case "offline": return "Offline";
    case "failed": return "Couldn't start";
    default: return "";
  }
}

// What pressing Continue does, counted over the chosen members' plans.
export function continueLabel(plans = []) {
  const count = (plan) => plans.filter((p) => p === plan).length;
  const parts = [
    count("check_open") && `reuse ${count("check_open")}`,
    count("fresh_context") && `start ${count("fresh_context")} new`,
    count("manual_reconnect") && `reconnect ${count("manual_reconnect")}`,
  ].filter(Boolean);
  return parts.length ? `Continue: ${parts.join(", ")}` : "Continue without the saved team";
}

const HOSTS = { managed: "Runs in Council", invited: "Runs in your own session", planned: "Not started yet" };
export const hostLabel = (hostKind) => HOSTS[hostKind] || "";

// The line the human pastes into a member's own session. It names the attempt
// and holds no credential: only the original membership can answer it.
export const reconnectLine = ({ title, attemptId, helpUrl }) =>
  `In your existing Council session for the work channel "${title}", reconnect attempt ${attemptId} using your saved channel access. Report your current directory and native session ID, then read the catch-up. Steps: ${helpUrl}`;

const KINDS = { task: ["Tasks", "tasks"], decision: ["Decisions", "decisions"], question: ["Q&A", "questions"], file: ["Files", "files"], research: ["Research updates", "files"], milestone: ["Milestones", "milestones"], brief: ["Brief", null] };
// One line per record, showing its latest change and how many there were.
export function changeGroups(changes = []) {
  const groups = new Map();
  for (const change of changes) {
    if (!groups.has(change.kind)) groups.set(change.kind, new Map());
    const items = groups.get(change.kind), prior = items.get(change.id);
    items.delete(change.id);
    items.set(change.id, { ...change, count: (prior?.count || 0) + 1 });
  }
  return [...groups].map(([kind, items]) => ({ kind, label: KINDS[kind]?.[0] || kind, view: KINDS[kind]?.[1] ?? null, items: [...items.values()] }));
}

export const gapsLine = (gaps = []) => gaps.length ? `${gaps.length} agent${gaps.length === 1 ? "" : "s"} didn't leave notes` : "";

export { checkpointText };

// The Activity feed's line for a period event, or null to leave it out.
export function periodActivity(e, { actor, seatName, time }) {
  const p = e.payload || {};
  const names = (ids = []) => ids.map(seatName).join(ids.length === 2 ? " and " : ", ").replace(/, ([^,]*)$/, ", and $1");
  switch (e.type) {
    case "seat.folder-cleared": return `${actor()} cleared the recorded session folder for ${seatName(p.seatId)}.`;
    case "period.stopping": return `${actor()} stopped the project for now. Wrap-up notes are due by ${time(p.deadlineAt)}.`;
    case "period.stopped": return "The project is stopped for now.";
    case "period.continued":
      return `${actor()} continued the project ${p.seatIds?.length ? `with ${names(p.seatIds)}` : "without the saved team"}${p.focus ? `. Focus: ${p.focus}` : "."}`;
    case "period.seat-outcome": {
      const name = seatName(p.seatId), reason = p.reason ? `: ${p.reason}` : ".";
      if (p.folderRecorded) return `${name} reconnected. Folder recorded without comparison.`;
      if (p.outcome === "confirmed") return `${name} is back in ${p.confirmedMode === "fresh_context" ? "a new session with project context" : "the same session"}.`;
      if (p.outcome === "needs_attention") return `${name} needs you to reconnect it${reason}`;
      if (p.outcome === "failed") return `${name} couldn't start${reason}`;
      if (p.outcome === "offline") return `${name} is offline${reason}`;
      return p.outcome === "checking" ? `Checking ${name}'s session.` : null;
    }
    default: return null;
  }
}

export const visitKey = (channelId) => `council.channel-return.${channelId}`;
const newId = () => crypto.randomUUID();

const dialogHtml = `
  <dialog id="period-stop-dialog" class="channel-dialog" aria-labelledby="period-stop-heading">
    <form method="dialog" id="period-stop-form">
      <h2 id="period-stop-heading">Stop for now</h2>
      <p id="period-stop-intro" class="channel-help"></p>
      <div class="period-stop-choices">
        <button type="button" id="period-stop-now" class="period-stop-choice"><strong>Stop now</strong><span>Skip wrap-up. Keep the current tasks and history.</span></button>
        <button type="button" id="period-stop-quick" class="period-stop-choice"><strong>Quick wrap-up</strong><span>Give agents up to 3 minutes to save progress and next steps.</span></button>
        <button type="button" id="period-stop-retro" class="period-stop-choice"><strong>Wrap-up with retro</strong><span>Allow up to 6 minutes for notes and feedback. Save a session report in Files.</span></button>
      </div>
      <p id="period-stop-error" role="alert" hidden></p>
      <div class="channel-dialog-actions"><button type="button" data-close="period-stop-dialog">Cancel</button></div>
    </form>
  </dialog>
  <dialog id="period-continue-dialog" class="channel-dialog period-continue-dialog" aria-labelledby="period-continue-heading">
    <form id="period-continue-form">
      <h2 id="period-continue-heading">Continue the project</h2>
      <div class="period-columns">
      <div class="period-brief">
      <section id="period-preflight" class="channel-help"></section>
      <label for="period-focus">What should the team do this time?</label>
      <textarea id="period-focus" rows="3" maxlength="4000" placeholder="What the team should do next"></textarea>
      <button type="button" id="period-use-handoff" class="work-link" hidden>Use the handoff’s next step</button>
      </div>
      <div class="period-seats-scroll"><fieldset class="period-seats"><legend>Team</legend><p id="period-seats-help" class="channel-help">Untick members to continue with part of the team. Unticked members stay offline.</p><div id="period-seat-list"></div></fieldset></div>
      </div>
      <p id="period-continue-note" class="channel-help">Members that come back use model quota on their platforms. Each reads the project record before working.</p>
      <p id="period-continue-error" role="alert" hidden></p>
      <div class="channel-dialog-actions"><button type="button" id="period-continue-cancel" data-close="period-continue-dialog">Cancel</button><button type="submit" id="period-continue-submit" class="primary">Continue</button></div>
    </form>
  </dialog>`;

// What Continue asks the team to do unless the Human writes something else.
export const DEFAULT_FOCUS = "Finish this project";

export function createPeriodUI({ api, node, getState, getChannelId, refresh, confirmAction, toast, showWorkView, nameOf, openFile }) {
  const $ = (id) => document.getElementById(id);
  const holder = document.createElement("div");
  holder.innerHTML = dialogHtml;
  // These dialogs arrive after the page wires its Cancel buttons, so they wire their own.
  for (const button of holder.querySelectorAll("[data-close]")) button.onclick = () => document.getElementById(button.dataset.close).close();
  document.body.append(...holder.children);
  const panel = $("channel-period");
  const error = (id, text = "") => { $(id).textContent = text; $(id).hidden = !text; };
  const seatName = (seatId) => getState()?.seats?.find((s) => s.id === seatId)?.name || "A former member";
  const helpUrl = (id) => `${location.origin}/api/channels/${id}/help/reconnect`;

  let returnData = null, returnFor = null, visitAfter, returnTimer = null, countdown = null, panelKey = "";
  let continueRequest = null, continuing = false;

  // "Since your last visit": the visit keeps the mark it opened with, and
  // records where it got to for the next one.
  async function loadReturn(id) {
    if (returnFor !== id) {
      returnFor = id; returnData = null;
      visitAfter = localStorage.getItem(visitKey(id)) ?? undefined;
    }
    try {
      const data = await api(`/channels/${id}/periods/return${visitAfter ? `?afterEventId=${visitAfter}` : ""}`);
      if (getChannelId() !== id) return;
      returnData = data;
      localStorage.setItem(visitKey(id), String(data.throughEventId));
    } catch (e) {
      if (getChannelId() === id) returnData = { error: e.message };
    }
    panelKey = ""; render();
    if ($("period-continue-dialog").open && !continueRequest?.sent) renderSeats();
  }

  function section(title, ...children) {
    const s = node("section", undefined, "period-section");
    s.append(node("h3", title), ...children.filter(Boolean));
    return s;
  }
  function linkButton(text, onclick) {
    const b = node("button", text, "link-button"); b.type = "button"; b.onclick = onclick; return b;
  }
  const when = (ms) => new Date(ms).toLocaleString();

  function renderStopping(state) {
    const op = state.operation;
    const rows = stopRows(op, seatName);
    const list = node("ul", undefined, "period-seat-rows");
    for (const r of rows) {
      const li = node("li"); li.append(node("span", r.name, "period-seat-name"), node("span", r.status, `period-status is-${r.tone}`));
      if (r.quiet) li.append(node("small", r.quiet));
      list.append(li);
    }
    const time = node("span", timeLeft(op?.deadlineAt), "period-time");
    time.id = "period-time-left";
    const stopNow = node("button", "Stop now"); stopNow.type = "button";
    stopNow.onclick = () => confirmAction("Stop now?", "Members that haven't saved notes yet are marked \"No notes\". Their tasks keep what's known.", async () => {
      await api(`/channels/${getChannelId()}/periods/stop-now`, { periodId: op.periodId }); await refresh();
    }, { label: "Stop now", danger: false });
    const head = node("div", undefined, "period-head");
    head.append(node("strong", op?.retro ? "Stopping with retro" : "Stopping"), time, stopNow);
    panel.append(head, node("p", `Each member is saving wrap-up notes: what it finished, what's in progress, its next step, files and blockers${op?.retro ? ", plus its retrospective. Council writes the session report once" : ". Council stops the project when"} everyone has answered or at the deadline.`, "channel-help"), list);
  }

  function renderReturn(state) {
    const head = node("div", undefined, "period-head");
    head.append(node("strong", "Stopped for now"), node("span", state.channel.stoppedAt ? `since ${when(state.channel.stoppedAt)}` : "", "period-time"));
    panel.append(head, node("p", "Council has stopped coordinating work. Invited sessions and external jobs may still be running. You can edit the brief and answer Q&A before continuing.", "channel-help"));
    if (!returnData) { panel.append(node("p", "Loading where the team left off…", "channel-help")); return; }
    if (returnData.error) { panel.append(node("p", `Couldn't load the return view: ${returnData.error}`, "channel-help is-error")); return; }
    const r = returnData;
    if (r.report) {
      const open = linkButton(r.report.title, () => openFile(r.report.fileId));
      panel.append(section("Session report", open, node("p", "What went well and poorly in this session, with its numbers.", "channel-help")));
    }
    const left = node("div");
    const tasksLine = taskCheckpointLine(r.taskCheckpoint);
    if (tasksLine) left.append(node("p", tasksLine));
    if (r.checkpoint) left.append(node("pre", checkpointText(r.checkpoint), "period-checkpoint"));
    else left.append(node("p", "No member left notes.", "channel-help"));
    if (r.gaps?.length) {
      const gaps = node("p", `${gapsLine(r.gaps)}: `, "period-gaps");
      r.gaps.forEach((g, i) => {
        gaps.append(`${i ? "; " : ""}${g.name || seatName(g.seatId)}`);
        if (g.taskIds?.length) gaps.append(" (", ...g.taskIds.flatMap((t, j) => [j ? ", " : "", linkButton(t, () => showWorkView("tasks"))]), ")");
      });
      left.append(gaps);
    }
    panel.append(section("Where we left off", left));
    const groups = changeGroups(r.changes);
    const changes = node("div");
    if (!groups.length) changes.append(node("p", "Nothing since your last visit.", "channel-help"));
    for (const g of groups) {
      const p = node("p", undefined, "period-change");
      p.append(g.view ? linkButton(g.label, () => showWorkView(g.view)) : node("strong", g.label), `: ${g.items.map((i) => `${i.kind === "brief" ? "brief edited" : i.title} (${i.action.replace(/[-_]/g, " ")}${i.count > 1 ? `, ${i.count} changes` : ""})`).join("; ")}`);
      changes.append(p);
    }
    if (r.hasMore) changes.append(node("p", "More changes than shown here; the Activity feed has them all.", "channel-help"));
    panel.append(section("What changed since your last visit", changes));
    const team = node("ul", undefined, "period-seat-rows");
    const quiet = new Map((state.operation?.kind === "stop" ? state.operation.seats : []).map((s) => [s.seatId, quietLabel(s.quietState)]));
    for (const s of r.seats || []) {
      const li = node("li"); li.append(node("span", s.name, "period-seat-name"));
      if (quiet.get(s.seatId)) li.append(node("small", quiet.get(s.seatId)));
      li.append(node("span", `Next: ${planLabel(s.plan)}`, `period-status is-${s.plan}`));
      if (s.plan !== "check_open" && s.reason) li.append(node("small", s.reason));
      team.append(li);
    }
    panel.append(section("Team", r.seats?.length ? team : node("p", "No saved team members.", "channel-help")));
    const docs = node("ul", undefined, "period-docs");
    for (const f of r.keyFiles || []) {
      const li = node("li"); li.append(linkButton(f.title, () => showWorkView("files")), node("small", f.missing ? `missing: ${f.relPath || f.path || "file no longer exists"}` : f.modifiedAt ? `updated ${when(f.modifiedAt)}` : "", f.missing ? "is-error" : ""));
      docs.append(li);
    }
    panel.append(section("Key documents", r.keyFiles?.length ? docs : node("p", "No key documents.", "channel-help")));
  }

  function outcomeRow(seat, state, { canRetry = true } = {}) {
    const li = node("li");
    li.append(node("span", seatName(seat.seatId), "period-seat-name"), node("span", outcomeLabel(seat), `period-status is-${seat.outcome}`));
    if (seat.reason && seat.outcome !== "confirmed") li.append(node("small", seat.reason));
    if (seat.outcome !== "confirmed" && folderCheckLine(seat)) li.append(node("small", folderCheckLine(seat)));
    if (seat.outcome === "needs_attention" && seat.plan === "manual_reconnect" && seat.attemptId) {
      const line = reconnectLine({ title: state.channel.title, attemptId: seat.attemptId, helpUrl: helpUrl(getChannelId()) });
      const box = node("div", undefined, "period-reconnect");
      const text = node("code", line);
      const copy = node("button", "Copy"); copy.type = "button";
      copy.onclick = async () => { await navigator.clipboard.writeText(line); toast("Reconnect line copied. Paste it into that member's own session."); };
      box.append(text, copy);
      li.append(box);
    }
    if (canRetry && seat.canRetry && seat.outcome !== "checking") {
      const retry = node("button", "Retry"); retry.type = "button";
      retry.title = "Checks this member again. If Council starts a new session for it, that uses model quota.";
      retry.onclick = async () => {
        retry.disabled = true;
        try { await api(`/channels/${getChannelId()}/periods/retry-seat`, { periodId: state.operation.periodId, seatId: seat.seatId, priorAttemptId: seat.attemptId, requestId: newId() }); await refresh(); }
        catch (e) { toast(e.message); retry.disabled = false; }
      };
      li.append(retry);
    }
    return li;
  }

  function renderContinuing(state) {
    const head = node("div", undefined, "period-head");
    head.append(node("strong", "Continuing"), node("span", teamStatus({ outcomes: state.operation.seats.map((s) => s.outcome) })));
    const list = node("ul", undefined, "period-seat-rows");
    for (const seat of state.operation.seats) list.append(outcomeRow(seat, state));
    panel.append(head, node("p", "Members still on their way back. Those that can't come back keep their tasks, marked offline, until you reassign them.", "channel-help"), list);
  }

  function render() {
    const state = getState();
    if (!state || !panel) return;
    const id = getChannelId(), phase = periodPhase(state.channel, state.operation);
    // Buttons in the header.
    const archived = !!state.channel.archived;
    $("channel-stop").hidden = archived || !["working", "continuing"].includes(phase) || !state.channel.currentPeriodId;
    $("channel-period-continue").hidden = archived || phase !== "stopped";
    if (phase === "stopped" && returnFor !== id) void loadReturn(id);
    clearInterval(returnTimer); returnTimer = null;
    if (phase === "stopped") returnTimer = setInterval(() => { if (!document.hidden && getChannelId() === id) void loadReturn(id); }, 10000);
    else { returnFor = null; }
    clearInterval(countdown); countdown = null;
    if (phase === "stopping") countdown = setInterval(() => { const t = $("period-time-left"); if (t) t.textContent = timeLeft(getState()?.operation?.deadlineAt); }, 1000);
    const key = JSON.stringify([id, phase, phase === "stopped" ? returnData : null, state.operation, state.seats?.map((s) => s.name), state.channel.title]);
    if (key !== panelKey) {
      panelKey = key;
      panel.replaceChildren();
      panel.hidden = !["stopping", "stopped", "continuing"].includes(phase);
      panel.className = `channel-period is-${phase}`;
      if (phase === "stopping") renderStopping(state);
      else if (phase === "stopped") renderReturn(state);
      else if (phase === "continuing") renderContinuing(state);
    }
    if ($("period-continue-dialog").open) renderDialogProgress();
  }

  function confirmStop() {
    const state = getState();
    const shutdown = state.channel.teamSetup
      ? "Council closes the sessions it started and saves the team for Continue."
      : "Council pauses coordination until you press Continue.";
    $("period-stop-intro").textContent = `${shutdown} You control sessions you invited. External jobs may keep running.`;
    $("period-stop-dialog").dataset.periodId = state.channel.currentPeriodId;
    error("period-stop-error");
    $("period-stop-dialog").showModal();
  }
  async function stop(mode) {
    const buttons = $("period-stop-form").querySelectorAll("button.period-stop-choice");
    const retro = mode === "retro", action = mode === "now" ? "stop-now" : "stop";
    for (const b of buttons) b.disabled = true;
    try {
      const op = await api(`/channels/${getChannelId()}/periods/${action}`, { periodId: $("period-stop-dialog").dataset.periodId, ...(retro ? { retro: true } : {}) });
      $("period-stop-dialog").close();
      await refresh();
      toast(op.phase === "stopped" ? "Stopped for now." : retro ? "Saving wrap-up notes and feedback." : "Saving wrap-up notes.");
    } catch (e) {
      error("period-stop-error", e.message);
    } finally {
      for (const b of buttons) b.disabled = false;
    }
  }
  for (const mode of ["now", "quick", "retro"])
    $("period-stop-" + mode).onclick = () => void stop(mode);

  // The dialog: each saved member, ticked by default, with its plan. After
  // the press the same rows show each member's real outcome.
  function selectedPlans() {
    return [...document.querySelectorAll("#period-seat-list input:checked")].map((box) => box.dataset.plan);
  }
  function syncButton() {
    if (continueRequest?.sent) return;
    $("period-continue-submit").textContent = continueLabel(selectedPlans());
  }
  function renderSeats() {
    const list = $("period-seat-list");
    const picks = new Map([...list.querySelectorAll("input")].map((box) => [box.value, box.checked]));
    const choices = new Map([...list.querySelectorAll("select[data-seat]")].map((choice) => [choice.dataset.seat, choice.value]));
    list.replaceChildren();
    const seats = returnData?.seats || [];
    const state = getState();
    const summary = $("period-preflight");
    // Team status only: tasks belong to the work channel, not this dialog.
    summary.replaceChildren(node("strong", state.memory?.method?.target || state.channel.title));
    const status = node("p", seats.length ? teamStatus({ plans: seats.map((s) => s.plan) }) : "");
    status.id = "period-team-status";
    summary.append(status);
    // Saved notes can run to pages, so they get a small box that scrolls and leaves room for the team.
    const notes = [["Saved next step", state.checkpoint?.next], ["Remember", state.memory?.method?.lessons]].filter(([, text]) => text);
    if (notes.length) {
      const box = node("div", undefined, "period-notes");
      box.tabIndex = 0;
      box.setAttribute("role", "region");
      box.setAttribute("aria-label", "Notes from last time");
      for (const [label, text] of notes) box.append(node("strong", label), node("p", text));
      summary.append(box);
    }
    $("period-continue-submit").disabled = continuing || !returnData?.stoppedPeriodId;
    if (!seats.length) list.append(node("p", returnData?.error ? `Couldn't load the team: ${returnData.error}` : returnData ? "No saved team members." : "Loading the team…", "channel-help"));
    for (const s of seats) {
      const row = node("label", undefined, "period-seat-option");
      const box = document.createElement("input"); box.type = "checkbox";
      box.disabled = s.plan === "unavailable";
      box.checked = !box.disabled && (picks.get(s.seatId) ?? true);
      box.value = s.seatId;
      box.dataset.plan = s.plan;
      box.onchange = syncButton;
      const text = node("span");
      text.append(node("strong", s.name), node("small", seatIdentity(s)), node("small", `${folderLine(s)} · ${hostLabel(s.hostKind)}`));
      // An invited member whose own session might still be open: start a new one, or reconnect it.
      const reason = s.reason && s.plan !== "check_open" ? node("small", s.reason) : null;
      if (s.reconnectable) {
        const choice = document.createElement("select");
        choice.dataset.seat = s.seatId;
        choice.className = "period-seat-plan";
        choice.setAttribute("aria-label", `How ${s.name} comes back`);
        for (const [plan, label] of [["fresh_context", "Start a new session"], ["manual_reconnect", "Reconnect its own session"]]) {
          const option = document.createElement("option");
          option.value = plan; option.textContent = label;
          choice.append(option);
        }
        choice.value = choices.get(s.seatId) ?? s.plan;
        const explain = () => {
          box.dataset.plan = choice.value;
          if (reason) reason.textContent = choice.value === "manual_reconnect" ? "You paste a reconnect line into its own session." : s.reason;
        };
        choice.onchange = () => { explain(); syncButton(); };
        explain();
        text.append(choice);
      } else text.append(node("span", planLabel(s.plan), `period-status is-${s.plan}`));
      if (folderCheckLine({ ...s, plan: box.dataset.plan })) text.append(node("small", folderCheckLine({ ...s, plan: box.dataset.plan })));
      if (reason) text.append(reason);
      row.append(box, text); list.append(row);
    }
    syncButton();
  }
  function renderDialogProgress() {
    const state = getState();
    if (!continueRequest?.sent || state.operation?.kind !== "continue") return;
    const status = $("period-team-status");
    if (status) status.textContent = teamStatus({ outcomes: state.operation.seats.map((s) => s.outcome) });
    const list = $("period-seat-list"); list.replaceChildren();
    const rows = node("ul", undefined, "period-seat-rows");
    for (const seat of state.operation.seats) rows.append(outcomeRow(seat, state));
    if (!state.operation.seats.length) rows.append(node("li", "No saved members were chosen. Invite or add members to bring the team back.", "channel-help"));
    list.append(rows);
  }
  async function openContinue() {
    const id = getChannelId();
    continueRequest = { requestId: newId(), sent: false };
    error("period-continue-error");
    $("period-focus").value = DEFAULT_FOCUS; $("period-focus").readOnly = false;
    $("period-seat-list").replaceChildren();
    const suggestion = $("period-use-handoff");
    suggestion.hidden = true;
    const request = continueRequest;
    void api(`/channels/${id}/work-brief`).then(({ checkpoint }) => {
      if (request !== continueRequest || request.sent || !checkpoint?.next || getChannelId() !== id) return;
      suggestion.hidden = false;
      suggestion.title = checkpoint.next;
      suggestion.onclick = () => {
        const box = $("period-focus");
        if (box.value.trim() && box.value.trim() !== DEFAULT_FOCUS) box.value = (box.value.trim() + "\n" + checkpoint.next).slice(0, box.maxLength);
        else box.value = checkpoint.next;
        suggestion.hidden = true;
        box.focus();
      };
    }).catch(() => {}); // The saved team can still be used without a checkpoint.
    $("period-continue-cancel").hidden = false;
    $("period-seats-help").hidden = false;
    $("period-continue-note").textContent = "Members that come back use model quota on their platforms. Each reads the project record before working.";
    if (returnFor !== id) returnData = null;
    renderSeats();
    $("period-continue-dialog").showModal();
    $("period-focus").focus();
    await loadReturn(id);
  }
  $("period-continue-form").onsubmit = async (event) => {
    event.preventDefault();
    if (continueRequest?.sent) { $("period-continue-dialog").close(); return; }
    if (continuing) return;
    continuing = true; $("period-continue-submit").disabled = true; error("period-continue-error");
    const checked = [...document.querySelectorAll("#period-seat-list input:checked")];
    const seatIds = checked.map((box) => box.value);
    const reconnectSeatIds = checked.filter((box) => box.dataset.plan === "manual_reconnect").map((box) => box.value);
    try {
      await api(`/channels/${getChannelId()}/periods/continue`, { requestId: continueRequest.requestId, stoppedPeriodId: returnData?.stoppedPeriodId, focus: $("period-focus").value.trim(), seatIds, reconnectSeatIds });
      markSent();
    } catch (e) {
      // Pressed in another tab first: show that one's progress instead.
      if (e.code === "already_continued") { markSent(); toast("Continue was already started. Showing its progress."); }
      else error("period-continue-error", e.message);
    } finally {
      continuing = false; $("period-continue-submit").disabled = false;
    }
    await refresh();
    renderDialogProgress();
  };
  function markSent() {
    continueRequest.sent = true;
    $("period-focus").readOnly = true;
    $("period-use-handoff").hidden = true;
    // No second step in the dialog: the channel page shows each member coming back.
    $("period-continue-dialog").close();
  }

  $("channel-stop").onclick = confirmStop;
  $("channel-period-continue").onclick = () => void openContinue();
  return { render };
}
