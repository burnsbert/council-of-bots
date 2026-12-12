// The team panel: every member's saved setup (its seat), whether its session
// is running or not, plus the dialog that adds and edits members and the
// Work history list.

const sameRoles = (a = [], b = []) => a.length === b.length && a.every((r, i) => r === b[i]);
const live = (agent) => !!agent && !agent.leftAt && agent.endedAt == null;

// Agent cards come first, each with its seat if it has one. Seats nobody has
// joined yet (a member the Human added) follow. Retired seats with no card
// stay out of the panel; their history keeps its names.
// A stop's saved notes, with readable field names.
const NOTE_FIELDS = { finished: "Finished", inProgress: "In progress", nextStep: "Next step", files: "Files", blockers: "Blockers" };
export const checkpointText = (text = "") =>
  text.replace(/^(finished|inProgress|nextStep|files|blockers):/gm, (_, key) => `${NOTE_FIELDS[key]}:`);
// Who left no notes at a stop.
export const gapNames = (gaps = []) => gaps.map((g) => typeof g === "string" ? g : g.name || "a former member").join(", ");

export function teamRows(agents = [], seats = []) {
  agents ||= []; seats ||= [];
  const carded = new Set(agents.map((a) => a.seatId).filter(Boolean));
  return {
    members: agents.map((agent) => ({ agent, seat: seats.find((s) => s.id === agent.seatId) })),
    unstarted: seats.filter((s) => !s.retiredAt && !carded.has(s.id)),
  };
}

// Edit team: one row per member on the team, with what the Human can do to it.
// A member who left keeps its row until it is taken off the team.
export function editTeamRows(agents = [], seats = [], { canStart = () => false, runText = () => "" } = {}) {
  agents ||= []; seats ||= [];
  const phase = (a) => a.phase ? a.phase[0].toUpperCase() + a.phase.slice(1) : "Running";
  const rows = seats.filter((s) => !s.retiredAt).map((seat) => {
    const agent = agents.find((a) => a.seatId === seat.id && live(a)) || null;
    const actions = [];
    if (seat.terminal) actions.push("terminal");
    if (seat.terminal && seat.terminal.status !== "exited") actions.push("close");
    if (canStart(seat)) actions.push("start");
    actions.push("edit", "remove");
    const last = agents.filter((a) => a.seatId === seat.id).at(-1);
    return { seat, agent, name: agent?.name || seat.name, state: agent ? phase(agent) : runText(seat) || seatState(seat, last), actions };
  });
  for (const agent of agents) if (live(agent) && !agent.seatId) rows.push({ seat: null, agent, name: agent.name, state: phase(agent), actions: ["remove"] });
  return rows;
}

// The state line for a member that isn't simply running. Empty means the card
// keeps today's phase line.
export function seatState(seat, agent) {
  if (!seat) return "";
  if (seat.retiredAt) return "Removed from the team";
  if (live(agent)) return "";
  if (!agent) return seat.hostKind === "planned" ? "Not started" : "Offline";
  return agent.managed ? "Offline · session stopped" : "Offline · left the channel";
}

const identity = (s, blankIsUnknown = false) => `${s.engine || "Platform unknown"} · ${s.model || (blankIsUnknown ? "Model unknown" : "default model")} · Thinking: ${s.effort || (blankIsUnknown ? "unknown" : "default")}`;
// An invited member's setup is whatever its own session reported, so a blank
// there is unknown, not the tool's default. What Council would start next
// time (nextStartLine) does use the defaults.
export const seatIdentity = (s) => identity(s, s.hostKind === "invited");

// What the member starts with next time, shown only when it differs from what
// the running session reports.
export function nextStartLine(seat, agent) {
  if (!seat || !live(agent)) return "";
  const differs = ["engine", "model", "effort"].some((k) => (seat[k] || "") !== (agent[k] || ""));
  return differs ? `Next start: ${identity(seat)}` : "";
}

export function folderLine(seat) {
  if (seat?.hostKind === "invited" && seat.cwdOwner === "council") {
    // The team snapshot carries the observation. The Continue plan carries the folder it will check.
    const observed = seat.folderObservation?.cwd || seat.expectedCwd;
    return observed ? `Recorded session folder: ${observed}` : "Session folder not recorded yet";
  }
  if (!seat?.cwd) return "";
  return `Folder: ${seat.cwd}${seat.cwdOwner === "council" ? " · Council folder" : ""}`;
}

export function previewLine(preview) {
  if (preview.cwdOwner === "council")
    return preview.willCreate ? `Council will create ${preview.cwd} for this member.` : `Uses its Council folder, ${preview.cwd}.`;
  return `Starts in ${preview.cwd}.`;
}

// Only the fields the Human changed: platform, model and thinking level keep
// following what the session reports until the Human sets them.
export function seatChanges(seat, form) {
  const changes = {};
  for (const key of ["name", "instructions", "engine", "model", "effort", "requestedCwd"])
    if ((form[key] ?? "") !== (seat[key] ?? "")) changes[key] = form[key] ?? "";
  if (!sameRoles(form.roles || [], seat.roles || [])) changes.roles = form.roles || [];
  return changes;
}

export function periodRange(period, formatDate = (ms) => new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })) {
  return `${formatDate(period.startedAt)} – ${period.endedAt == null ? "now" : formatDate(period.endedAt)}`;
}

export function periodTeam(period, seats = []) {
  const ids = period.seatIds || [];
  if (!ids.length) return "Nobody yet";
  const names = ids.map((id) => seats.find((s) => s.id === id)?.name || "a former member");
  return names.join(", ");
}

export function periodTasks(period, tasks = []) {
  const end = period.endedAt ?? Infinity;
  return { finished: tasks.filter((t) => t.status === "completed" && t.completedAt >= period.startedAt && t.completedAt <= end).length };
}

// The platform choices. Until the installed-tools check has finished, a saved
// platform is shown as saved, with no claim that this computer lacks it.
export function engineOptions(catalog = [], selected = "", checked = false) {
  if (!checked) return [selected ? { value: selected, label: selected } : { value: "", label: "Checking installed tools…" }];
  const options = catalog.map((e) => ({ value: e.id, label: `${e.label}${e.installed ? "" : " (not installed)"}` }));
  // A saved platform stays visible even if this computer no longer offers it.
  if (selected && !catalog.some((e) => e.id === selected)) options.unshift({ value: selected, label: `${selected} (not detected here)` });
  return options;
}
export function engineHelp(catalog = [], selected = "", checked = false) {
  if (!checked) return "Checking which tools are installed…";
  const engine = catalog.find((e) => e.id === selected);
  if (!engine) return "Council doesn't detect this platform here. It's kept as saved.";
  return engine.installed ? "" : `${engine.label} isn't installed on this computer.`;
}

// Thinking levels for the chosen model (the default model's when none is chosen).
// A list, not suggestions filtered by what's typed; a saved level stays visible.
export function effortOptions(catalog = [], engineId = "", modelId = "", selected = "") {
  const models = catalog.find((e) => e.id === engineId)?.models || [];
  const model = models.find((m) => m.id === modelId) || (!modelId ? models.find((m) => m.isDefault) || models.find((m) => m.id === "default") : null);
  const efforts = model?.efforts || (!modelId ? [...new Set(models.flatMap((m) => m.efforts || []))] : []);
  const options = [{ value: "", label: model?.defaultEffort ? `Default (${model.defaultEffort})` : "Default" }, ...efforts.map((e) => ({ value: e, label: e }))];
  if (selected && !efforts.includes(selected)) options.unshift({ value: selected, label: model ? `${selected} (not offered by this model)` : selected });
  return options;
}

const parseRoles = (text = "") => String(text).split(",").map((r) => r.trim()).filter(Boolean);

export function createTeamUI({ api, node, folderPicker, getState, getChannelId, getEngines, refresh, confirmAction, validateRoles, openIdentity }) {
  const $ = (id) => document.getElementById(id);
  const dialogs = document.createElement("div");
  dialogs.innerHTML = `
    <dialog id="seat-dialog" class="channel-dialog" aria-labelledby="seat-heading"><form id="seat-form"><h2 id="seat-heading">Add team member</h2><p id="seat-intro" class="channel-help"></p><label for="seat-name">First name</label><input id="seat-name" maxlength="40" required autocomplete="off"><label for="seat-roles">Roles <small>(up to two, separated by commas)</small></label><input id="seat-roles" maxlength="100" placeholder="Front End, UX Design" autocomplete="off"><label for="seat-instructions">Instructions <small>(optional)</small></label><textarea id="seat-instructions" rows="4" maxlength="8000" placeholder="What this member works on and how"></textarea><div class="seat-engine-row"><div><label for="seat-engine">Platform</label><select id="seat-engine" required></select></div><div><label for="seat-model">Model</label><input id="seat-model" list="seat-model-options" maxlength="200" placeholder="Default" autocomplete="off"><datalist id="seat-model-options"></datalist></div><div><label for="seat-effort">Thinking level</label><select id="seat-effort"></select></div></div><p id="seat-engine-help" class="channel-help"></p><label for="seat-cwd">Working directory</label><div class="folder-field"><input id="seat-cwd" placeholder="Blank: a folder Council makes for this member" spellcheck="false" autocomplete="off"><button type="button" id="seat-cwd-browse">Browse…</button></div><p id="seat-cwd-preview" class="seat-cwd-preview" aria-live="polite"></p><p class="channel-help">Where the member's tool starts. Its own settings apply there, as if you had started it in that folder yourself, but Council starts it in yolo mode: its permission prompts are skipped, and the folder isn't a fence around what it can reach.</p><p id="seat-identity-link" hidden><button type="button" id="seat-edit-identity" class="link-button">Correct what the running session reports…</button></p><p id="seat-error" role="alert" hidden></p><div class="channel-dialog-actions"><button type="button" data-close="seat-dialog">Cancel</button><button type="submit" id="seat-submit" class="primary">Add member</button></div></form></dialog>
    <dialog id="work-history-dialog" class="channel-dialog work-history" aria-labelledby="work-history-heading"><button type="button" class="channel-dialog-x" data-close="work-history-dialog" aria-label="Close" title="Close">×</button><h2 id="work-history-heading">Work history</h2><p class="channel-help">Each stretch of work on this project, newest first.</p><p id="work-history-error" role="alert" hidden></p><ol id="work-history-list" class="work-history-list"></ol><div class="channel-dialog-actions"><button type="button" data-close="work-history-dialog">Close</button></div></dialog>`;
  document.body.append(...dialogs.children);
  for (const button of document.querySelectorAll("#seat-dialog [data-close], #work-history-dialog [data-close]"))
    button.onclick = () => $(button.dataset.close).close();
  const error = (id, text = "") => { $(id).textContent = text; $(id).hidden = !text; };

  let editing = null, draftId = null, catalog = [], checked = false, previewRequest = 0, previewTimer = null, previewOk = true;

  function renderEngineOptions(selected) {
    $("seat-engine").replaceChildren(...engineOptions(catalog, selected, checked).map((o) => new Option(o.label, o.value)));
    if (selected) $("seat-engine").value = selected;
    renderModelOptions();
  }
  function renderModelOptions() {
    const engine = catalog.find((e) => e.id === $("seat-engine").value);
    const models = engine?.models || [];
    $("seat-model-options").replaceChildren(...models.map((m) => new Option(m.label || m.id, m.id)));
    renderEffortOptions();
    $("seat-engine-help").textContent = engineHelp(catalog, $("seat-engine").value, checked);
  }
  function renderEffortOptions(selected = $("seat-effort").value) {
    $("seat-effort").replaceChildren(...effortOptions(catalog, $("seat-engine").value, $("seat-model").value.trim(), selected).map((o) => new Option(o.label, o.value)));
    $("seat-effort").value = selected;
  }
  $("seat-engine").onchange = renderModelOptions;
  $("seat-model").oninput = () => renderEffortOptions();

  async function preview() {
    const request = ++previewRequest, channelId = getChannelId();
    const requestedCwd = $("seat-cwd").value.trim();
    const id = editing?.id || draftId;
    try {
      const result = await api(`/channels/${channelId}/seats/preview?${new URLSearchParams({ ...(id ? { seatId: id } : {}), requestedCwd })}`);
      if (request !== previewRequest) return;
      if (!editing) draftId = result.id;
      previewOk = true;
      $("seat-cwd-preview").classList.remove("is-error");
      $("seat-cwd-preview").textContent = previewLine(result);
    } catch (e) {
      if (request !== previewRequest) return;
      previewOk = false;
      $("seat-cwd-preview").classList.add("is-error");
      $("seat-cwd-preview").textContent = e.message;
    }
  }
  $("seat-cwd").oninput = () => { clearTimeout(previewTimer); previewTimer = setTimeout(() => void preview(), 300); };
  folderPicker?.attach($("seat-cwd"), $("seat-cwd-browse"));

  async function open(seat = null) {
    editing = seat; draftId = null; previewOk = true;
    $("seat-form").reset();
    error("seat-error");
    $("seat-cwd-preview").textContent = "Working out the folder…";
    $("seat-cwd-preview").classList.remove("is-error");
    const agent = seat && getState()?.agents.find((a) => a.id === seat.agentId && !a.leftAt);
    $("seat-heading").textContent = seat ? `Edit ${seat.name}` : "Add team member";
    $("seat-submit").textContent = seat ? "Save member" : "Add member";
    $("seat-intro").textContent = seat
      ? agent
        ? "The name and roles change at once and are shared with the channel. Instructions, platform, model, thinking level and folder apply the next time this member starts; the running session isn't changed."
        : "Changes apply the next time this member starts."
      : "Saves this member's setup on the team. Nothing starts yet: start members from Set up team, or from their card.";
    $("seat-identity-link").hidden = !agent;
    // The orchestrator's name is set in Settings, and its roles are fixed.
    const orchestrating = !!agent && agent.id === getState()?.channel.orchestratorId;
    $("seat-name").readOnly = $("seat-roles").readOnly = orchestrating;
    $("seat-name").title = orchestrating ? "The orchestrator's name is set in Settings" : "";
    $("seat-roles").title = orchestrating ? "The orchestrator's roles are orchestrator and team lead" : "";
    if (seat) {
      $("seat-name").value = seat.name;
      $("seat-roles").value = (seat.roles || []).join(", ");
      $("seat-instructions").value = seat.instructions || "";
      $("seat-model").value = seat.model || "";
      $("seat-cwd").value = seat.requestedCwd || "";
    }
    renderEngineOptions(seat?.engine || "");
    renderEffortOptions(seat?.effort || "");
    $("seat-dialog").showModal();
    $("seat-name").focus();
    void preview();
    try {
      catalog = await getEngines();
      checked = true;
      if ($("seat-dialog").open && editing === seat) {
        const model = $("seat-model").value, effort = $("seat-effort").value;
        renderEngineOptions($("seat-engine").value || seat?.engine || catalog.find((e) => e.installed)?.id || "");
        $("seat-model").value = model; renderEffortOptions(effort);
      }
    } catch (e) {
      if (!$("seat-dialog").open || editing !== seat) return;
      error("seat-error", `Couldn't list platforms: ${e.message}`);
      $("seat-engine-help").textContent = "Couldn't check which tools are installed. A saved platform is kept as it is.";
      if (!$("seat-engine").value) $("seat-engine").options[0].text = "No platforms listed";
    }
  }
  $("seat-edit-identity").onclick = () => {
    const agent = getState()?.agents.find((a) => a.id === editing?.agentId);
    if (!agent) return;
    $("seat-dialog").close();
    openIdentity(agent);
  };

  $("seat-form").onsubmit = async (event) => {
    event.preventDefault();
    const button = $("seat-submit");
    button.disabled = true;
    error("seat-error");
    try {
      const roles = parseRoles($("seat-roles").value);
      const problem = validateRoles(roles);
      if (problem) throw new Error(problem);
      if (!previewOk) throw new Error("Choose a folder that exists, or leave it blank for a Council folder.");
      const form = {
        name: $("seat-name").value.trim(),
        roles,
        instructions: $("seat-instructions").value,
        engine: $("seat-engine").value,
        model: $("seat-model").value.trim(),
        effort: $("seat-effort").value.trim(),
        requestedCwd: $("seat-cwd").value.trim(),
      };
      const channelId = getChannelId();
      if (editing) {
        const changes = seatChanges(editing, form);
        if (Object.keys(changes).length)
          await api(`/channels/${channelId}/seats/${editing.id}`, { action: "edit", version: editing.version, ...changes });
      } else {
        await api(`/channels/${channelId}/seats`, { ...(draftId ? { id: draftId } : {}), ...form });
      }
      $("seat-dialog").close();
      await refresh();
    } catch (e) {
      // Show the server's view, so a half-saved change isn't mistaken for nothing saved.
      await refresh().catch(() => {});
      const latest = editing && getState()?.seats?.find((s) => s.id === editing.id);
      if (e.status === 409 && latest) {
        editing = latest;
        error("seat-error", "Someone else changed this member while you were editing. Check the fields against the panel and save again.");
      } else error("seat-error", e.message);
    } finally {
      button.disabled = false;
    }
  };

  function retire(seat) {
    confirmAction(
      `Remove ${seat.name} from the team?`,
      "Its saved setup is retired. Its past messages and work stay attributed to it, and a folder Council made for it is kept until the channel is deleted.",
      async () => {
        await api(`/channels/${getChannelId()}/seats/${seat.id}`, { action: "retire", version: seat.version });
        await refresh();
      },
      { label: "Remove from team" },
    );
  }

  async function openHistory() {
    const channelId = getChannelId();
    error("work-history-error");
    $("work-history-list").replaceChildren(node("li", "Loading…", "work-history-empty"));
    $("work-history-dialog").showModal();
    try {
      const { periods } = await api(`/channels/${channelId}/periods`);
      if (channelId !== getChannelId()) return;
      const state = getState();
      $("work-history-list").replaceChildren(...(periods.length ? periods.map((p) => {
        const item = node("li", undefined, "work-history-item" + (p.endedAt == null ? " is-current" : ""));
        const head = node("div", undefined, "work-history-head");
        head.append(node("strong", periodRange(p)));
        if (p.endedAt == null) head.append(node("span", "Current", "channel-role"));
        item.append(head);
        if (p.focus) item.append(node("p", `Focus: ${p.focus}`, "work-history-focus"));
        const finished = periodTasks(p, state?.tasks).finished;
        item.append(node("small", `Team: ${periodTeam(p, state?.seats)} · ${finished} task${finished === 1 ? "" : "s"} finished`));
        if (p.checkpoint) item.append(node("p", "Where it left off:"), node("pre", checkpointText(p.checkpoint), "period-checkpoint"));
        if (p.nextStep) item.append(node("p", `Next step: ${p.nextStep}`));
        if (p.gaps?.length) item.append(node("p", `No notes from: ${gapNames(p.gaps)}`, "work-history-gaps"));
        return item;
      }) : [node("li", "No work recorded yet. A stretch of work starts when the channel does.", "work-history-empty")]));
    } catch (e) {
      $("work-history-list").replaceChildren();
      error("work-history-error", e.message);
    }
  }

  return { open, retire, openHistory };
}
