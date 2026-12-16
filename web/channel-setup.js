import { effortOptions, engineHelp, engineOptions, seatChanges } from "./channel-team.js";

// Setting up the team (team-setup-contract.md), one step at a time: choose and
// start the lead; choose whether the lead or the Human picks the rest; then
// change, add or remove members and Start them. Also what a started member's
// card says, and the command to paste for a member Council can't start in its
// own terminal. Nothing here starts a member except a press on Start lead,
// Start team, or a card's Start.

export const FILE_ACCESS = {
  "project-read": "Read only, project folder",
  "all-read": "Read only, full file system",
  "project-write": "Read and write, project folder",
  "all-write": "Read and write, full file system",
};

// The lead's role on its seat.
export function leadLabel(kind) {
  return kind === "orchestrator" ? "Orchestrator" : kind === "directed" ? "Team lead, you direct" : "";
}
// Which kind of orchestrator is running, and whose rules limit what it can do.
export function orchestratorLabel(kind, fileAccess) {
  if (kind === "terminal") return "Orchestrator, in a terminal (its own approvals)";
  if (kind === "hidden") return `Orchestrator, hidden (Council's File access: ${FILE_ACCESS[fileAccess] || "see Settings"})`;
  return "";
}

const LIVE_RUN = ["starting", "joined", "unknown"];
const liveMember = (seat, agents = []) => agents.some((a) => a.seatId === seat.id && !a.leftAt && a.endedAt == null);

// A seat Council can start now: on the team, not joined by hand, nothing running for it.
export function startable(seat, agents = []) {
  return !!seat && !seat.retiredAt && ["planned", "terminal", "manual"].includes(seat.hostKind) && !liveMember(seat, agents) && !LIVE_RUN.includes(seat.run?.state);
}
// The "Bring your agents into this channel" banner is for a channel with no team
// yet: once a seat is planned, or a member other than the orchestrator is active, it goes.
// An empty channel the Human invites existing sessions to has no team setup.
// After Start team: the window closes with the results as a toast, and opens the
// first paste-a-command prompt, unless a member failed, which stays on screen.
export function afterStart(outcomes) {
  if (outcomes.some((o) => o.kind === "failed")) return { close: false };
  return { close: true, message: outcomes.map((o) => o.text).join(" "), command: outcomes.find((o) => o.kind === "manual")?.seatId ?? null };
}

export const teamSetupShown = (channel) => channel?.teamSetup !== 0;

// A member who left keeps its seat (and tasks) until the Human takes it off the team.
// Without team setup there's nothing to edit, but it can still be removed.
export function leftMemberActions(seat, channel, readOnly) {
  if (!seat || seat.retiredAt || readOnly) return [];
  return teamSetupShown(channel) ? ["edit", "remove"] : ["remove"];
}

export const inviteWelcome = ({ readOnly, halted, active = [], orchestratorId, seats = [] }) =>
  !readOnly && !halted && !active.some((a) => a.id !== orchestratorId) && !seats.some((s) => !s.retiredAt);

// Starting this one seat again is allowed when its start is a paste-a-command prompt nobody has
// used yet: the new Start replaces that prompt. Never applied to a whole team at once.
export function restartable(seat, agents = []) {
  return startable(seat, agents) || (!!seat && !seat.retiredAt && !liveMember(seat, agents) && seat.run?.mode === "manual" && seat.run?.state === "starting");
}

const toolName = (run) => [run.tool, run.version].filter(Boolean).join(" ") || "The tool";

// What one seat's Start came to. A replay can carry already_running with no mode,
// so the code decides first.
export function startOutcome(result, name) {
  if (result.code === "already_running") return { kind: "already_running", text: `${name} is already starting or running.` };
  if (result.code) return { kind: "failed", text: `${name} couldn't start: ${result.error || result.code}` };
  if (result.mode === "terminal") return { kind: "started", text: `${name} started in a Council terminal.` };
  if (result.mode === "manual") return { kind: "manual", text: `${name}: ${result.reason || "start it yourself with the command to paste"}.` };
  return { kind: "failed", text: `${name} couldn't start.` };
}

// Shown before anything starts: members must run unattended, so Council skips their prompts.
export const YOLO_WARNING = "Council starts members in yolo mode so they can work without you watching their terminals. It skips each tool's permission prompts: Claude Code and Antigravity start with --dangerously-skip-permissions, and Codex with --dangerously-bypass-approvals-and-sandbox. They run commands and change files without asking, Codex runs without its sandbox, and a member's folder doesn't limit what it can reach.";

// Where a member will run, from the start preview, before anything starts.
export function whereLine(preview) {
  if (!preview) return "Runs in a Council terminal when Council can start its tool; otherwise you get a command to paste.";
  if (preview.code) return `Can't start: ${preview.error || preview.code}`;
  if (preview.mode === "terminal") return "Runs in a Council terminal in yolo mode: it won't ask before running commands or changing files.";
  return preview.reason ? `${preview.reason}.` : "You start it yourself: Council gives you a command and a first prompt to paste.";
}

// The line a started member's card shows, and the one action it offers.
export function runLine(run) {
  if (!run) return null;
  if (run.state === "starting") {
    if (run.expired) return { text: `Join link expired · ${toolName(run)} didn't join within 10 minutes`, action: "renew" };
    return run.mode === "manual"
      ? { text: "Waiting for you to start it, with the command to paste", action: "command" }
      : { text: "Starting in a Council terminal · not joined yet", action: null };
  }
  if (run.state === "joined") return run.readyAt ? null : { text: "Joined · hasn't read the channel yet", action: null };
  if (run.state === "failed") return { text: `Couldn't start: ${run.reason || "no reason given"}`, action: "start" };
  if (run.state === "closed") return { text: "Session exited", action: "start" };
  if (run.state === "unknown") return { text: "Needs attention: Council can't confirm its process ended", action: null };
  return null;
}

// A join link lasts this long after Start or Renew (runLine's "10 minutes").
const JOIN_WINDOW = 10 * 60_000;
const elapsed = (ms) => { const sec = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, "0")}s`; };

// Step 3 while the lead picks the team: start it, it loads and joins, it chooses.
// Each stage is done, active (with how long it has taken), waiting or failed.
export function leadProgress({ name, run, joinedAt = null, now = Date.now() }) {
  if (!run) return [];
  const left = run.state === "left";
  const joined = left || run.state === "joined" || joinedAt != null;
  const since = run.claimExpiresAt != null ? run.claimExpiresAt - JOIN_WINDOW : null;
  const manual = run.mode === "manual";
  const failed = !joined && (run.expired || ["failed", "closed", "unknown"].includes(run.state));
  const start = manual && !joined
    ? { label: `Waiting for you to start ${name} with the command to paste`, state: failed ? "failed" : "active", detail: failed || since == null ? "" : elapsed(now - since) }
    : { label: `${name} started${manual ? "" : " in a Council terminal"}`, state: "done" };
  const join = joined ? { label: `${name} joined the channel`, state: "done" }
    : failed ? { label: run.expired ? `${name} didn't join within 10 minutes` : run.state === "failed" ? `${name} couldn't start: ${run.reason || "no reason given"}` : `${name}'s session exited before it joined`, state: "failed" }
    : { label: `${name} loads and joins the channel`, state: manual ? "waiting" : "active", detail: manual || since == null ? "" : elapsed(now - since) };
  if (manual && !joined && failed) join.state = "waiting";
  const choose = left ? { label: `${name} left before choosing the team`, state: "failed" }
    : { label: `${name} reads the brief and chooses the team`, state: joined ? "active" : "waiting", detail: joined && joinedAt != null ? elapsed(now - joinedAt) : "" };
  return [start, join, choose];
}

// The lead's suggestion, as the seats the Human keeps.
export function keptSeats(rows) {
  return rows.filter((r) => r.keep).map((r) => ({
    name: r.name.trim(), roles: r.roles, instructions: r.instructions || "", engine: r.engine,
    model: r.model || "", effort: r.effort || "", requestedCwd: (r.requestedCwd || "").trim(),
  }));
}
export const parseRoles = (text) => text.split(",").map((r) => r.trim()).filter(Boolean);

// The step a reopened setup view starts on: the lead first, until it has started.
export function setupStep(lead, others = [], proposal = null, agents = []) {
  if (!lead || restartable(lead, agents)) return 1;
  return proposal || others.length ? 3 : 2;
}

export function createSetupUI({ api, node, getState, getChannelId, getEngines, folderPicker, isHalted, refresh, confirmAction, toast, teamUI, terminalUI }) {
  const $ = (id) => document.getElementById(id);
  const holder = document.createElement("div");
  holder.innerHTML = `
    <dialog id="setup-dialog" class="channel-dialog setup-dialog" aria-labelledby="setup-heading">
      <button type="button" class="channel-dialog-x" data-close="setup-dialog" aria-label="Close" title="Close">×</button>
      <h2 id="setup-heading">Set up the team</h2>
      <p id="setup-progress" class="setup-progress"></p>
      <form id="setup-step-1" class="setup-page" data-step="1" novalidate>
        <h3>The lead</h3>
        <p class="channel-help">The lead starts as soon as you press Start lead, then helps put the team together.</p>
        <fieldset class="setup-choices"><legend>Its role</legend>
          <label><input type="radio" name="setup-lead-kind" value="orchestrator" checked><span><strong>Orchestrator.</strong> It leads on its own: it owns the task list, decides agreements directly and runs milestones.</span></label>
          <label><input type="radio" name="setup-lead-kind" value="directed"><span><strong>Team lead, you direct.</strong> Not an orchestrator: its decisions are proposals that need the other agents' support, its milestone changes stay tentative until you confirm them, and it defers to you on assigning work.</span></label>
        </fieldset>
        <label for="setup-lead-name">First name</label>
        <input id="setup-lead-name" maxlength="40" autocomplete="off" required>
        <p id="setup-lead-name-help" class="channel-help"></p>
        <div class="seat-engine-row"><div><label for="setup-lead-engine">Platform</label><select id="setup-lead-engine" required></select></div><div><label for="setup-lead-model">Model</label><input id="setup-lead-model" list="setup-lead-model-options" maxlength="200" placeholder="Default" autocomplete="off"><datalist id="setup-lead-model-options"></datalist></div><div><label for="setup-lead-effort">Thinking level</label><select id="setup-lead-effort"></select></div></div>
        <p id="setup-lead-engine-help" class="channel-help"></p>
        <details id="setup-lead-more"><summary>Working directory</summary>
          <div class="folder-field"><input id="setup-lead-cwd" placeholder="Blank: a folder Council makes for the lead" spellcheck="false" autocomplete="off" aria-label="Working directory"><button type="button" id="setup-lead-cwd-browse">Browse…</button></div>
          <p class="channel-help">Where the lead's tool starts. Its own settings apply there, as if you had started it in that folder yourself, but its permission prompts are skipped.</p>
        </details>
        <p class="channel-help">${whereLine()}</p>
        <p class="setup-warning" role="note">${YOLO_WARNING}</p>
        <p id="setup-error-1" class="setup-error" role="alert" tabindex="-1" hidden></p>
        <div class="channel-dialog-actions"><button type="button" data-close="setup-dialog">Cancel</button><button type="submit" id="setup-lead-start" class="primary">Start lead</button></div>
      </form>
      <form id="setup-step-2" class="setup-page" data-step="2" hidden>
        <h3>Who picks the rest of the team?</h3>
        <p class="setup-current"><span id="setup-lead-status" aria-live="polite"></span> <button type="button" id="setup-lead-command-2" class="link-button" hidden>Show command</button> <button type="button" id="setup-lead-terminal-2" class="link-button" hidden>Open its terminal</button></p>
        <p id="setup-lead-terminal-help-2" class="channel-help" hidden>Its terminal may be asking something, such as whether to trust its folder. Open it to answer; Set up team brings you back here.</p>
        <fieldset class="setup-choices"><legend class="sr-only">Who picks the team</legend>
          <label><input type="radio" name="setup-path" value="suggest"><span><strong id="setup-suggest-title">The lead picks the team.</strong> It reads the brief and proposes members. You review, change or remove them on the next step before anyone else starts. This uses the lead's model quota.</span></label>
          <label><input type="radio" name="setup-path" value="manual"><span><strong>I'll pick the team.</strong> You add the members yourself on the next step.</span></label>
        </fieldset>
        <p id="setup-error-2" class="setup-error" role="alert" tabindex="-1" hidden></p>
        <div class="channel-dialog-actions"><button type="button" data-close="setup-dialog">Close</button><button type="submit" id="setup-next-2" class="primary">Next</button></div>
      </form>
      <form id="setup-step-3" class="setup-page" data-step="3" hidden>
        <h3>The team</h3>
        <p class="setup-current"><span id="setup-team-lead"></span> <button type="button" id="setup-lead-command-3" class="link-button" hidden>Show command</button> <button type="button" id="setup-lead-terminal-3" class="link-button" hidden>Open its terminal</button></p>
        <ol id="setup-lead-progress" class="setup-lead-progress" aria-label="Progress" hidden></ol>
        <p id="setup-lead-again-row" hidden><button type="button" id="setup-lead-again">Start again</button></p>
        <p id="setup-lead-terminal-help-3" class="channel-help" hidden>Its terminal may be asking something, such as whether to trust its folder. Open it to answer; Set up team brings you back here.</p>
        <p id="setup-suggest-status" class="channel-help" aria-live="polite"></p>
        <ul id="setup-members" class="setup-list" aria-label="Team members"></ul>
        <div class="setup-row"><button type="button" id="setup-add">Add member…</button><button type="button" id="setup-ask-again" hidden>Ask the lead again</button></div>
        <p id="setup-error-3" class="setup-error" role="alert" tabindex="-1" hidden></p>
        <p class="setup-warning" role="note">${YOLO_WARNING}</p>
        <ul id="setup-results" class="setup-results" aria-live="polite" tabindex="-1" aria-label="Start results"></ul>
        <div class="channel-dialog-actions"><button type="button" id="setup-back-3">Back</button><button type="button" data-close="setup-dialog">Close</button><button type="submit" id="setup-start" class="primary">Start team</button></div>
      </form>
    </dialog>
    <dialog id="start-command-dialog" class="channel-dialog" aria-labelledby="start-command-heading">
      <button type="button" class="channel-dialog-x" data-close="start-command-dialog" aria-label="Close" title="Close">×</button>
      <h2 id="start-command-heading">Start this member yourself</h2>
      <p id="start-command-reason" class="channel-help"></p>
      <dl class="start-command-facts"><dt>Tool</dt><dd id="start-command-tool"></dd><dt>Folder</dt><dd id="start-command-folder"></dd><dt>Model</dt><dd id="start-command-model"></dd><dt>Thinking level</dt><dd id="start-command-effort"></dd></dl>
      <p>1. Open a terminal in that folder and start <code id="start-command-command"></code> with that model and thinking level.</p>
      <p><label for="start-command-prompt">2. Paste this as its first prompt:</label></p>
      <textarea id="start-command-prompt" rows="7" readonly spellcheck="false"></textarea>
      <p class="channel-help">The prompt holds no secret. It names a join file, <code id="start-command-join"></code>, that works once, only for this member, and expires 10 minutes after Start or Renew.</p>
      <details id="start-command-more" hidden><summary>What it's told once it joins</summary><pre id="start-command-instructions" class="start-command-instructions"></pre></details>
      <p id="start-command-expired" class="setup-warning" hidden>The join link expired. Renew it, then run the same prompt again; nothing else changes.</p>
      <p id="start-command-status" class="channel-help" aria-live="polite"></p>
      <p id="start-command-error" role="alert" hidden></p>
      <div class="channel-dialog-actions"><button type="button" id="start-command-copy">Copy prompt</button><button type="button" id="start-command-renew" hidden>Renew</button><button type="button" data-close="start-command-dialog">Close</button></div>
    </dialog>`;
  document.body.append(...holder.children);
  for (const button of document.querySelectorAll("#setup-dialog [data-close], #start-command-dialog [data-close]"))
    button.onclick = () => $(button.dataset.close).close();
  const error = (id, text = "") => { $(id).textContent = text; $(id).hidden = !text; };
  const channelId = () => getChannelId();
  const state = () => getState();
  const seats = () => (state()?.seats || []).filter((s) => !s.retiredAt && s.hostKind !== "managed");
  const seatById = (id) => (state()?.seats || []).find((s) => s.id === id);
  const leadSeat = () => seatById(state()?.channel.leadSeatId);
  const others = () => seats().filter((seat) => seat.id !== state()?.channel.leadSeatId);
  const uuid = () => crypto.randomUUID();
  const setText = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };
  // path drives step 3; chosen is what the Human picked on step 2 this time (none to start).
  let step = 1, path = "suggest", chosen = null, catalog = [], checked = false, commandSeat = null, orchestratorName = "Orchestrator";
  let previews = new Map(), previewKey = "", membersKey = null;
  const applying = new Set();

  // A refusal that names both orchestrators asks the Human to confirm the
  // replacement, then sends again with replace: true. Cancelling gives null.
  async function withReplace(send) {
    try { return await send(false); } catch (e) {
      if (e.code !== "orchestrator_exists") throw e;
      return new Promise((resolve, reject) => {
        let confirmed = false;
        confirmAction("Replace the orchestrator?", e.message, async () => {
          confirmed = true;
          try { resolve(await send(true)); } catch (err) { reject(err); throw err; }
        }, { label: "Replace" });
        $("channel-confirm-dialog")?.addEventListener("close", () => { if (!confirmed) resolve(null); }, { once: true });
      });
    }
  }

  // Start: one press, one request ID, results per seat. A started terminal
  // member's screen opens in the panel, without taking focus.
  async function start(seatIds, { suggestTeam = false } = {}) {
    const result = await api(`/channels/${channelId()}/seats/start`, { requestId: uuid(), seatIds, ...(suggestTeam ? { suggestTeam: true } : {}) });
    const outcomes = (result.results || []).map((r) => ({ ...r, ...startOutcome(r, seatById(r.seatId)?.name || "This member") }));
    await refresh();
    const opened = outcomes.find((o) => o.kind === "started");
    if (opened) void terminalUI.open(opened.seatId, { focus: false });
    return outcomes;
  }

  function showStep(next, { focus = true } = {}) {
    step = next;
    for (const page of document.querySelectorAll("#setup-dialog .setup-page")) page.hidden = page.dataset.step !== String(step);
    setText("setup-progress", `Step ${step} of 3`);
    for (const n of [1, 2, 3]) error(`setup-error-${n}`);
    if (step === 2) for (const radio of document.querySelectorAll("input[name=setup-path]")) radio.checked = radio.value === chosen;
    membersKey = null;
    render();
    if (!focus) return;
    const first = step === 1 ? document.querySelector("input[name=setup-lead-kind]:checked")
      : step === 2 ? document.querySelector("input[name=setup-path]:checked") : $("setup-start").disabled ? $("setup-add") : $("setup-start");
    first?.focus();
  }

  // Step 1: the lead's platform, model and thinking level.
  function renderEngineOptions(selected) {
    $("setup-lead-engine").replaceChildren(...engineOptions(catalog, selected, checked).map((o) => new Option(o.label, o.value)));
    if (selected) $("setup-lead-engine").value = selected;
    renderModelOptions();
  }
  function renderModelOptions() {
    const engine = catalog.find((e) => e.id === $("setup-lead-engine").value);
    $("setup-lead-model-options").replaceChildren(...(engine?.models || []).map((m) => new Option(m.label || m.id, m.id)));
    renderEffortOptions();
    $("setup-lead-engine-help").textContent = engineHelp(catalog, $("setup-lead-engine").value, checked);
  }
  function renderEffortOptions(selected = $("setup-lead-effort").value) {
    $("setup-lead-effort").replaceChildren(...effortOptions(catalog, $("setup-lead-engine").value, $("setup-lead-model").value.trim(), selected).map((o) => new Option(o.label, o.value)));
    $("setup-lead-effort").value = selected;
  }
  $("setup-lead-engine").onchange = () => renderModelOptions();
  $("setup-lead-model").oninput = () => renderEffortOptions();
  folderPicker?.attach($("setup-lead-cwd"), $("setup-lead-cwd-browse"));
  const leadKind = () => document.querySelector("input[name=setup-lead-kind]:checked")?.value || "orchestrator";
  // The name field follows the role until the Human types their own name.
  const defaultName = (kind) => (kind === "orchestrator" ? orchestratorName : "Lead");
  function renderKind() {
    const name = $("setup-lead-name").value.trim();
    if (!name || ["orchestrator", "directed"].some((k) => name === defaultName(k))) $("setup-lead-name").value = defaultName(leadKind());
    $("setup-lead-name-help").textContent = leadKind() === "orchestrator"
      ? "While it orchestrates, the channel shows it by the orchestrator name from Settings."
      : "The name it goes by in the channel.";
  }
  for (const radio of document.querySelectorAll("input[name=setup-lead-kind]")) radio.onchange = renderKind;

  async function fillLeadForm() {
    const lead = leadSeat();
    for (const radio of document.querySelectorAll("input[name=setup-lead-kind]")) radio.checked = radio.value === (lead?.leadKind || "orchestrator");
    try { orchestratorName = (await api("/settings")).orchestratorName || "Orchestrator"; } catch { /* keep the built-in name */ }
    $("setup-lead-name").value = lead?.name || defaultName(lead?.leadKind || "orchestrator");
    $("setup-lead-model").value = lead?.model || "";
    $("setup-lead-cwd").value = lead?.requestedCwd || "";
    $("setup-lead-more").open = !!lead?.requestedCwd;
    renderKind();
    renderEngineOptions(lead?.engine || "");
    renderEffortOptions(lead?.effort || "");
    try {
      catalog = await getEngines();
      checked = true;
      const model = $("setup-lead-model").value, effort = $("setup-lead-effort").value;
      renderEngineOptions($("setup-lead-engine").value || lead?.engine || catalog.find((e) => e.installed)?.id || "");
      $("setup-lead-model").value = model; renderEffortOptions(effort);
    } catch (e) {
      error("setup-error-1", `Couldn't list platforms: ${e.message}`);
      if (!$("setup-lead-engine").value) $("setup-lead-engine").options[0].text = "No platforms listed";
    }
  }

  // Start lead: save the lead's seat, make it the lead, start it, then step 2.
  $("setup-step-1").onsubmit = async (event) => {
    event.preventDefault();
    error("setup-error-1");
    const form = {
      name: $("setup-lead-name").value.trim(), engine: $("setup-lead-engine").value,
      model: $("setup-lead-model").value.trim(), effort: $("setup-lead-effort").value.trim(), requestedCwd: $("setup-lead-cwd").value.trim(),
    };
    if (!form.name) { error("setup-error-1", "Give the lead a first name."); $("setup-lead-name").focus(); return; }
    if (!form.engine) { error("setup-error-1", "Choose the lead's platform."); $("setup-lead-engine").focus(); return; }
    const button = $("setup-lead-start");
    button.disabled = true;
    try {
      const existing = leadSeat(), asOrchestrator = leadKind() === "orchestrator" ? { orchestratorLead: true } : {};
      let created = false, seatId = existing && restartable(existing, state().agents) ? existing.id : null;
      if (seatId) {
        const changes = seatChanges(existing, { ...form, roles: existing.roles || [], instructions: existing.instructions || "" });
        if (Object.keys(changes).length) await api(`/channels/${channelId()}/seats/${seatId}`, { action: "edit", version: existing.version, ...changes, ...asOrchestrator });
      } else {
        seatId = (await api(`/channels/${channelId()}/seats`, { ...form, roles: [], instructions: "", ...asOrchestrator })).id;
        created = true;
      }
      await refresh();
      const seat = seatById(seatId);
      if (state().channel.leadSeatId !== seatId || seat.leadKind !== leadKind()) {
        const set = await withReplace((replace) => api(`/channels/${channelId()}/seats/${seatId}`, { action: "set_lead", leadKind: leadKind(), version: seatById(seatId).version, ...(replace ? { replace: true } : {}) }));
        if (!set) { // Kept the other orchestrator: nothing starts, and a seat made just now goes.
          if (created) await api(`/channels/${channelId()}/seats/${seatId}`, { action: "retire", version: seatById(seatId).version }).catch(() => {});
          await refresh();
          return;
        }
        await refresh();
      }
      const [outcome] = await start([seatId]);
      if (outcome?.kind === "failed") { error("setup-error-1", outcome.text); $("setup-error-1").focus(); return; }
      showStep(2);
      if (outcome?.kind === "manual") void openCommand(seatId);
    } catch (e) {
      await refresh().catch(() => {});
      error("setup-error-1", e.message);
      $("setup-error-1").focus();
    } finally {
      button.disabled = false;
    }
  };

  // Step 2: the lead picks the team (asked now), or the Human does.
  $("setup-step-2").onsubmit = async (event) => {
    event.preventDefault();
    error("setup-error-2");
    const picked = document.querySelector("input[name=setup-path]:checked")?.value;
    if (!picked) { error("setup-error-2", "Choose who picks the rest of the team."); document.querySelector("input[name=setup-path]")?.focus(); return; }
    path = chosen = picked;
    if (path === "suggest" && !state()?.teamProposal) {
      const button = $("setup-next-2");
      button.disabled = true;
      try { await api(`/channels/${channelId()}/team/suggest`, { requestId: uuid() }); }
      catch (e) { error("setup-error-2", e.code === "no_lead" ? `${leadSeat()?.name || "The lead"} isn't running, so it can't be asked. Start it from its card, or pick the team yourself.` : e.message); return; }
      finally { button.disabled = false; }
    }
    showStep(3);
  };
  $("setup-back-3").onclick = () => showStep(2);
  // A dialog over this one (Remove, Edit, Show command) can return focus to a button
  // that's gone by then: keep the keyboard in this view.
  document.addEventListener("close", (event) => {
    if (event.target === $("setup-dialog") || !$("setup-dialog").open) return;
    setTimeout(() => { if (!$("setup-dialog").contains(document.activeElement)) (step === 3 ? $("setup-add") : $(`setup-step-${step}`).querySelector("input, button"))?.focus(); });
  }, true);
  $("setup-lead-command-2").onclick = $("setup-lead-command-3").onclick = () => { const lead = leadSeat(); if (lead) void openCommand(lead.id); };
  // The setup view covers the terminal panel: close it so the Human can answer there.
  $("setup-lead-terminal-2").onclick = $("setup-lead-terminal-3").onclick = () => {
    const lead = leadSeat();
    if (!lead) return;
    $("setup-dialog").close();
    void terminalUI.open(lead.id, { focus: true });
  };
  $("setup-add").onclick = () => void teamUI.open();
  $("setup-ask-again").onclick = async () => {
    error("setup-error-3");
    try {
      await api(`/channels/${channelId()}/team/suggest`, { requestId: uuid() });
      path = "suggest";
      $("setup-suggest-status").dataset.asked = "1";
      setText("setup-suggest-status", `Asked ${leadSeat()?.name || "the lead"} again. Its suggestions are added here when they arrive.`);
    } catch (e) { error("setup-error-3", e.message); }
  };

  // The lead's suggestion becomes planned members as it arrives, for the Human to
  // change or remove here; nothing starts until Start team.
  async function applyProposal(proposal) {
    const key = `${proposal.id}:${proposal.version}`;
    if (applying.has(key)) return;
    applying.add(key);
    const failed = [];
    for (const seat of keptSeats((proposal.members || []).map((m) => ({ ...m, roles: m.roles || [], keep: true })))) {
      try { await api(`/channels/${channelId()}/seats`, seat); }
      catch (e) { failed.push(`${seat.name}: ${e.message}`); }
    }
    try {
      await api(`/channels/${channelId()}/team/proposals/${proposal.id}`, { version: proposal.version, action: "close", outcome: "applied" });
    } catch (e) { failed.push(e.message); }
    delete $("setup-suggest-status").dataset.asked;
    $("setup-suggest-status").dataset.summary = proposal.summary || "";
    await refresh().catch(() => {});
    if (failed.length) error("setup-error-3", `Some suggested members couldn't be added. ${failed.join(" ")}`);
  }

  // Where each member will run, asked of the server without reserving anything.
  async function loadPreviews(ids, key) {
    if (key === previewKey) return;
    previewKey = key;
    if (!ids.length) { previews = new Map(); return; }
    try {
      const result = await api(`/channels/${channelId()}/seats/start-preview?${new URLSearchParams({ seatIds: ids.join() })}`);
      if (previewKey !== key) return;
      previews = new Map((result.seats || []).map((p) => [p.seatId, p]));
    } catch {
      previews = new Map(); // Failed: the general line stands.
    }
    membersKey = null;
    renderMembers();
  }

  function renderMembers() {
    const s = state(), agents = s?.agents || [], team = others();
    const ready = team.filter((seat) => startable(seat, agents));
    void loadPreviews(ready.map((seat) => seat.id), JSON.stringify(ready.map((seat) => [seat.id, seat.version])));
    $("setup-start").disabled = !ready.length || isHalted();
    setText("setup-start", ready.length > 1 ? `Start team (${ready.length})` : ready.length ? "Start team (1)" : "Start team");
    const key = JSON.stringify([team.map((seat) => [seat.id, seat.version, seat.run?.state, seat.run?.expired, startable(seat, agents)]), [...previews.keys()]]);
    if (key === membersKey) return;
    membersKey = key;
    $("setup-members").replaceChildren(...team.map((seat) => {
      const li = node("li", undefined, "setup-member");
      const head = node("div", undefined, "setup-member-head");
      head.append(node("strong", seat.name), (seat.roles || []).length ? node("span", ` · ${seat.roles.join(", ")}`) : "");
      const facts = node("div", undefined, "setup-facts");
      facts.append(node("small", `${seat.engine || "Platform not set"} · ${seat.model || "default model"} · Thinking: ${seat.effort || "default"}`),
        node("small", `Folder: ${seat.requestedCwd ? previews.get(seat.id)?.folder || seat.cwd : "a folder Council makes for this member"}`),
        node("small", startable(seat, agents) ? whereLine(previews.get(seat.id)) : runLine(seat.run)?.text || "Running"));
      const actions = node("div", undefined, "setup-member-actions");
      const edit = node("button", "Edit"); edit.type = "button"; edit.setAttribute("aria-label", `Edit ${seat.name}`);
      edit.onclick = () => void teamUI.open(seat);
      actions.append(edit);
      if (startable(seat, agents)) {
        const remove = node("button", "Remove"); remove.type = "button"; remove.setAttribute("aria-label", `Remove ${seat.name} from the team`);
        remove.onclick = () => teamUI.retire(seat);
        actions.append(remove);
      }
      li.append(head, actions, facts);
      return li;
    }));
    if (!team.length) $("setup-members").append(node("li", "No members yet.", "channel-help setup-empty"));
    // A removed member's button is gone: keep the keyboard in the view, not on the page.
    const covered = ["channel-confirm-dialog", "seat-dialog", "start-command-dialog"].some((id) => $(id)?.open);
    if ($("setup-dialog").open && !covered && (document.activeElement === document.body || !document.activeElement)) $("setup-add").focus();
  }

  function render() {
    if (!$("setup-dialog").open) return;
    const s = state();
    if (!s) return;
    const lead = leadSeat(), halted = isHalted();
    if (halted) error(`setup-error-${step}`, "The project is stopped. Use Continue to bring the team back.");
    $("setup-lead-start").disabled = halted;
    // The lead by the name it goes by once joined (an orchestrator takes the Settings name).
    const name = (s.agents || []).find((a) => a.seatId === lead?.id && !a.leftAt)?.name || lead?.name || "the lead";
    const role = leadLabel(lead?.leadKind);
    const leadLine = lead ? [name, role.toLowerCase() === name.toLowerCase() ? "" : role, runLine(lead.run)?.text || (lead.run?.state === "left" ? "left the channel" : "running")].filter(Boolean).join(" · ") : "";
    const waitingForPaste = runLine(lead?.run)?.action === "command";
    const inTerminal = lead?.run?.mode === "terminal" && !lead?.agentId && lead.run.state === "starting";
    for (const n of [2, 3]) { $(`setup-lead-terminal-${n}`).hidden = !inTerminal; $(`setup-lead-terminal-help-${n}`).hidden = !inTerminal; }
    if (step === 2) {
      setText("setup-lead-status", leadLine);
      $("setup-lead-command-2").hidden = !waitingForPaste;
      setText("setup-suggest-title", `${name[0].toUpperCase()}${name.slice(1)} picks the team.`);
    }
    if (step !== 3) return;
    setText("setup-team-lead", leadLine && `Lead: ${leadLine}`);
    $("setup-lead-command-3").hidden = !waitingForPaste;
    const proposal = s.teamProposal;
    if (proposal && path === "suggest") void applyProposal(proposal);
    const leadJoined = !!lead?.agentId;
    $("setup-ask-again").hidden = !leadJoined || !!proposal;
    $("setup-ask-again").textContent = `Ask ${name} again`;
    const status = $("setup-suggest-status");
    const everyoneStarted = others().length && !others().some((seat) => startable(seat, s.agents));
    if (!status.dataset.asked) setText("setup-suggest-status", everyoneStarted ? "Everyone on the team has been started. Add more members here, or close this view."
      : path !== "suggest" ? "Add the members you want. Nothing starts until Start team."
      : proposal ? `Adding ${name}'s suggestions…`
      : status.dataset.summary != null || others().length ? `${status.dataset.summary ? status.dataset.summary + " " : ""}Change or remove anyone, or add more, then press Start team.`
      : `${name}'s suggestions are added here when they arrive. You can add members yourself meanwhile.`);
    // Until the suggestions arrive: start, load and join, choose, with the current stage spinning.
    progressOn = path === "suggest" && !proposal && !everyoneStarted && status.dataset.summary == null && !others().length;
    renderProgress();
    renderMembers();
  }
  let progressOn = false;
  function renderProgress() {
    const list = $("setup-lead-progress"), lead = leadSeat(), s = state();
    const agent = (s?.agents || []).find((a) => a.seatId === lead?.id && !a.leftAt);
    const steps = progressOn ? leadProgress({ name: agent?.name || lead?.name || "the lead", run: lead?.run, joinedAt: agent?.joinedAt ?? null }) : [];
    list.hidden = !steps.length;
    const again = steps.some((x) => x.state === "failed") && !!lead && restartable(lead, s?.agents) && !isHalted();
    $("setup-lead-again-row").hidden = !again;
    if (again) { $("setup-lead-again").textContent = `Start ${agent?.name || lead.name} again`; $("setup-lead-again").onclick = () => void startOne(lead); }
    const key = JSON.stringify(steps);
    if (key === list.dataset.key) return;
    list.dataset.key = key;
    list.replaceChildren(...steps.map((step) => {
      const li = node("li", undefined, `setup-lead-progress-step is-${step.state}`);
      const icon = node("span", step.state === "done" ? "✓" : step.state === "failed" ? "✕" : "", "setup-lead-progress-icon");
      icon.setAttribute("aria-hidden", "true");
      li.append(icon, node("span", step.label), ...(step.detail ? [node("small", step.detail, "setup-lead-progress-time")] : []));
      if (step.state === "active") li.setAttribute("aria-current", "step");
      return li;
    }));
  }
  // The running time on the current stage.
  setInterval(() => { if ($("setup-dialog").open && step === 3 && progressOn) renderProgress(); }, 1000);

  // Start team: every member not yet started. The lead is already running.
  $("setup-step-3").onsubmit = async (event) => {
    event.preventDefault();
    error("setup-error-3");
    const ids = others().filter((seat) => startable(seat, state().agents)).map((seat) => seat.id);
    if (!ids.length) { error("setup-error-3", "Add at least one member to start."); return; }
    $("setup-start").disabled = true;
    try {
      const outcomes = await start(ids);
      const done = afterStart(outcomes);
      if (done.close) {
        $("setup-dialog").close();
        toast(done.message);
        if (done.command) void openCommand(done.command);
        return;
      }
      $("setup-results").replaceChildren(...outcomes.map((o) => {
        const li = node("li", o.text, `setup-result is-${o.kind}`);
        if (o.kind === "manual") {
          const show = node("button", "Show command"); show.type = "button";
          show.onclick = () => void openCommand(o.seatId);
          li.append(" ", show);
        }
        return li;
      }));
      ($("setup-results").querySelector("button") || $("setup-results")).focus();
    } catch (e) { error("setup-error-3", e.message); $("setup-error-3").focus(); }
    finally { membersKey = null; render(); }
  };

  // Closing returns focus to what opened the view (Set up team, unless told otherwise).
  let returnTo = null;
  $("setup-dialog").addEventListener("close", () => { if (returnTo?.isConnected && !returnTo.hidden) setTimeout(() => returnTo.focus()); });
  function open({ returnFocus } = {}) {
    returnTo = returnFocus || document.activeElement;
    $("setup-results").replaceChildren();
    previewKey = ""; membersKey = null; path = "suggest"; chosen = null;
    delete $("setup-suggest-status").dataset.asked;
    delete $("setup-suggest-status").dataset.summary;
    const s = state();
    const next = setupStep(leadSeat(), others(), s?.teamProposal, s?.agents);
    $("setup-dialog").showModal();
    if (next === 1) void fillLeadForm();
    showStep(next);
  }

  // The command to paste for a member Council doesn't run itself.
  async function openCommand(seatId) {
    commandSeat = seatId;
    const seat = seatById(seatId);
    error("start-command-error");
    $("start-command-status").textContent = "";
    $("start-command-heading").textContent = `Start ${seat?.name || "this member"} yourself`;
    try {
      const c = await api(`/channels/${channelId()}/seats/${seatId}/start-command`);
      $("start-command-reason").textContent = c.reason ? c.reason.replace(/([^.!?])$/, "$1.") : "Council doesn't start this tool in its own terminal yet.";
      $("start-command-tool").textContent = c.tool;
      $("start-command-folder").textContent = c.folder || "the member's folder";
      $("start-command-model").textContent = c.model || "the tool's default";
      $("start-command-effort").textContent = c.effort || "the tool's default";
      $("start-command-command").textContent = c.command;
      $("start-command-prompt").value = c.prompt;
      $("start-command-join").textContent = c.joinFile;
      // The prompt only joins; the role and the Human's instructions come in the claim reply.
      $("start-command-instructions").textContent = c.instructions || "";
      $("start-command-more").hidden = !c.instructions;
      const expired = !!seat?.run?.expired;
      $("start-command-expired").hidden = !expired;
      $("start-command-renew").hidden = !expired;
      $("start-command-renew").dataset.startId = c.startId;
      if (!$("start-command-dialog").open) { $("start-command-dialog").showModal(); $("start-command-copy").focus(); }
    } catch (e) {
      if (e.code === "not_started") toast(`${seat?.name || "This member"} has no start waiting to join. Start it first.`);
      else toast(e.message);
    }
  }
  $("start-command-copy").onclick = async () => {
    const box = $("start-command-prompt");
    try { await navigator.clipboard.writeText(box.value); toast("Prompt copied."); }
    catch { box.select(); toast("Select the prompt and copy it."); }
  };
  $("start-command-renew").onclick = async () => {
    error("start-command-error");
    try {
      await renew(commandSeat, $("start-command-renew").dataset.startId);
      await openCommand(commandSeat);
      $("start-command-status").textContent = "Join link renewed. Run the same prompt again within 10 minutes.";
      $("start-command-copy").focus();
    } catch (e) { error("start-command-error", e.message); }
  };
  async function renew(seatId, startId) {
    await api(`/channels/${channelId()}/seats/${seatId}/renew-claim`, { startId });
    await refresh();
  }

  // A card's Start for one member, with the outcome as a toast.
  async function startOne(seat) {
    try {
      const [outcome] = await start([seat.id]);
      if (outcome) toast(outcome.text);
      if (outcome?.kind === "manual") void openCommand(seat.id);
    } catch (e) { toast(e.message); }
  }

  return { open, render, start, startOne, openCommand, renew, withReplace, isOpen: () => $("setup-dialog").open };
}
