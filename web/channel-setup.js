// Setting up the team (team-setup-contract.md): choose the lead, add members by
// hand or from the lead's suggestion, preview where each will run, then one
// Start. Also what a started member's card says, and the command to paste for
// a member Council can't start in its own terminal. Nothing here starts a
// member except a press on Start, Start lead, or a card's Start.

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

const toolName = (run) => [run.tool, run.version].filter(Boolean).join(" ") || "The tool";
const testedNote = (r) => (r.testedOn && r.version && r.testedOn !== r.version ? ` (tested on ${r.testedOn}, running ${r.version})` : "");

// What one seat's Start came to. A replay can carry already_running with no mode,
// so the code decides first.
export function startOutcome(result, name) {
  if (result.code === "already_running") return { kind: "already_running", text: `${name} is already starting or running.` };
  if (result.code) return { kind: "failed", text: `${name} couldn't start: ${result.error || result.code}` };
  if (result.mode === "terminal") return { kind: "started", text: `${name} started in a Council terminal${testedNote(result)}.` };
  if (result.mode === "manual") return { kind: "manual", text: `${name}: ${result.reason || "start it yourself with the command to paste"}.` };
  return { kind: "failed", text: `${name} couldn't start.` };
}

// Where a member will run, from the start preview, before anything starts.
export function whereLine(preview) {
  if (!preview) return "Runs in a Council terminal if its tool has been tested here; otherwise you get a command to paste.";
  if (preview.code) return `Can't start: ${preview.error || preview.code}`;
  if (preview.mode === "terminal") return `Runs in a Council terminal, with its own settings and approval prompts${testedNote(preview)}.`;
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

// The lead's suggestion, as the seats the Human keeps.
export function keptSeats(rows) {
  return rows.filter((r) => r.keep).map((r) => ({
    name: r.name.trim(), roles: r.roles, instructions: r.instructions || "", engine: r.engine,
    model: r.model || "", effort: r.effort || "", requestedCwd: (r.requestedCwd || "").trim(),
  }));
}
export const parseRoles = (text) => text.split(",").map((r) => r.trim()).filter(Boolean);

export function createSetupUI({ api, node, getState, getChannelId, isHalted, refresh, confirmAction, toast, teamUI, terminalUI }) {
  const $ = (id) => document.getElementById(id);
  const holder = document.createElement("div");
  holder.innerHTML = `
    <dialog id="setup-dialog" class="channel-dialog setup-dialog" aria-labelledby="setup-heading">
      <button type="button" class="channel-dialog-x" data-close="setup-dialog" aria-label="Close" title="Close">×</button>
      <h2 id="setup-heading">Set up the team</h2>
      <p class="channel-help">Nothing starts until you press Start. Each member runs as if you'd started its tool in its folder yourself: its own settings and approval prompts apply.</p>
      <section class="setup-step" aria-labelledby="setup-lead-heading">
        <h3 id="setup-lead-heading">1. The lead</h3>
        <p id="setup-lead-current" class="setup-current"></p>
        <div class="setup-row"><label for="setup-lead-seat">Lead</label><select id="setup-lead-seat"></select><button type="button" id="setup-add-lead">Add member…</button></div>
        <fieldset class="setup-choices"><legend>Its role</legend>
          <label><input type="radio" name="setup-lead-kind" value="orchestrator"><span><strong>Orchestrator.</strong> It leads on its own: it owns the task list, decides agreements directly and runs milestones.</span></label>
          <label><input type="radio" name="setup-lead-kind" value="directed"><span><strong>Team lead, you direct.</strong> Not an orchestrator: its decisions are proposals that need the other agents' support, its milestone changes stay tentative until you confirm them, and it defers to you on assigning work.</span></label>
        </fieldset>
        <div class="setup-row"><button type="button" id="setup-lead-save">Save lead</button><button type="button" id="setup-lead-clear">No lead</button></div>
      </section>
      <section class="setup-step" aria-labelledby="setup-team-heading">
        <h3 id="setup-team-heading">2. The rest of the team</h3>
        <fieldset class="setup-choices"><legend class="sr-only">How to choose the team</legend>
          <label><input type="radio" name="setup-path" value="manual" checked><span><strong>Choose the team yourself.</strong> Add members by hand; one Start launches everyone, the lead included. No model quota is spent before Start.</span></label>
          <label><input type="radio" name="setup-path" value="suggest"><span><strong>Let the lead suggest a team.</strong> Only the lead starts. It reads the brief and proposes members for you to edit, keep or drop.</span></label>
        </fieldset>
        <div id="setup-manual"><ul id="setup-members" class="setup-list"></ul><button type="button" id="setup-add">Add member…</button></div>
        <div id="setup-suggest" hidden>
          <p class="setup-quota">The suggestion uses model quota: the lead reads the brief and works out a team.</p>
          <div class="setup-row"><button type="button" id="setup-start-lead" class="primary">Start lead</button><button type="button" id="setup-ask-again">Ask again</button></div>
          <p id="setup-suggest-status" class="channel-help" aria-live="polite"></p>
          <div id="setup-proposal"></div>
        </div>
      </section>
      <section class="setup-step" aria-labelledby="setup-start-heading">
        <h3 id="setup-start-heading">3. Preview and Start</h3>
        <ul id="setup-preview" class="setup-list"></ul>
        <p id="setup-error" role="alert" tabindex="-1" hidden></p>
        <ul id="setup-results" class="setup-results" aria-live="polite" tabindex="-1" aria-label="Start results"></ul>
        <div class="channel-dialog-actions"><button type="button" data-close="setup-dialog">Close</button><button type="button" id="setup-start" class="primary">Start</button></div>
      </section>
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
  const uuid = () => crypto.randomUUID();
  let previews = new Map(), previewKey = "", proposalRows = null, proposalId = null, commandSeat = null;
  // Each part is rebuilt only when what it shows changes, so the 2.5 s refresh
  // never undoes a tick, an unsaved choice or an edit, or moves the focus.
  let leadKey = null, membersKey = null, rowsKey = null, shownProposal = null;
  const unticked = new Set();
  const setText = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };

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

  function showResults(outcomes) {
    $("setup-results").replaceChildren(...outcomes.map((o) => {
      const li = node("li", o.text, `setup-result is-${o.kind}`);
      if (o.kind === "manual") {
        const show = node("button", "Show command"); show.type = "button";
        show.onclick = () => void openCommand(o.seatId);
        li.append(" ", show);
      }
      return li;
    }));
  }

  async function startFromDialog(seatIds, options) {
    error("setup-error");
    $("setup-start").disabled = $("setup-start-lead").disabled = true;
    try { showResults(await start(seatIds, options)); }
    catch (e) { error("setup-error", e.message); }
    finally {
      render();
      // The pressed button is disabled now; keep the keyboard in the dialog, on what happened.
      if (!$("setup-dialog").contains(document.activeElement) || document.activeElement.disabled)
        ($("setup-results").querySelector("button") || ($("setup-results").children.length ? $("setup-results") : $("setup-error").hidden ? $("setup-lead-seat") : $("setup-error"))).focus();
    }
  }

  $("setup-start").onclick = () => {
    const ids = [...$("setup-preview").querySelectorAll("input[type=checkbox]:checked")].map((c) => c.value);
    if (!ids.length) { error("setup-error", "Tick at least one member to start."); return; }
    void startFromDialog(ids);
  };
  $("setup-start-lead").onclick = () => {
    const lead = state()?.channel.leadSeatId;
    if (!lead) { error("setup-error", "Choose and save the lead first."); return; }
    void startFromDialog([lead], { suggestTeam: true });
  };
  $("setup-ask-again").onclick = async () => {
    try {
      await api(`/channels/${channelId()}/team/suggest`, { requestId: uuid() });
      $("setup-suggest-status").dataset.asked = "1";
      setText("setup-suggest-status", "Asked the lead again. Its suggestion appears here when it arrives.");
    } catch (e) { error("setup-error", e.message); }
  };

  // The lead: set_lead or clear_lead on the seat, confirming any replacement.
  $("setup-lead-save").onclick = async () => {
    error("setup-error");
    const seat = seatById($("setup-lead-seat").value);
    const kind = document.querySelector("input[name=setup-lead-kind]:checked")?.value;
    if (!seat) { error("setup-error", "Add a member first, then choose it as the lead."); return; }
    if (!kind) { error("setup-error", "Choose Orchestrator or Team lead, you direct."); return; }
    try {
      await withReplace((replace) => api(`/channels/${channelId()}/seats/${seat.id}`, { action: "set_lead", leadKind: kind, version: seatById(seat.id).version, ...(replace ? { replace: true } : {}) }));
      await refresh();
      leadKey = null;
      render();
    } catch (e) { error("setup-error", e.message); }
  };
  $("setup-lead-clear").onclick = async () => {
    error("setup-error");
    const lead = seatById(state()?.channel.leadSeatId);
    if (!lead) return;
    try {
      await api(`/channels/${channelId()}/seats/${lead.id}`, { action: "clear_lead", version: lead.version });
      await refresh();
      leadKey = null;
      render();
    } catch (e) { error("setup-error", e.message); }
  };
  $("setup-add-lead").onclick = $("setup-add").onclick = () => void teamUI.open();
  for (const radio of document.querySelectorAll("input[name=setup-path]")) radio.onchange = () => render();

  // The lead's suggestion: edit, keep or drop entries, then add the kept ones as members.
  function renderProposal(proposal) {
    const box = $("setup-proposal");
    if (!proposal) { proposalRows = null; proposalId = null; shownProposal = null; box.replaceChildren(); return; }
    if (proposalId !== `${proposal.id}:${proposal.version}`) {
      proposalId = `${proposal.id}:${proposal.version}`;
      proposalRows = (proposal.members || []).map((m) => ({ ...m, roles: m.roles || [], keep: true }));
    }
    if (shownProposal === proposalId) return;
    shownProposal = proposalId;
    delete $("setup-suggest-status").dataset.asked;
    const list = node("ol", undefined, "setup-proposal-list");
    proposalRows.forEach((row, i) => {
      const li = node("li", undefined, "setup-proposal-entry");
      const keep = Object.assign(document.createElement("input"), { type: "checkbox", checked: row.keep, id: `setup-keep-${i}` });
      keep.onchange = () => { row.keep = keep.checked; };
      const keepLabel = node("label", `Keep ${row.name || "this member"}`); keepLabel.htmlFor = keep.id;
      const field = (label, key, attrs = {}) => {
        const id = `setup-p${i}-${key}`;
        const input = Object.assign(document.createElement(key === "instructions" ? "textarea" : "input"), { id, value: key === "roles" ? row.roles.join(", ") : row[key] || "", ...attrs });
        input.oninput = () => { row[key] = key === "roles" ? parseRoles(input.value) : input.value; };
        const l = node("label", label); l.htmlFor = id;
        return [l, input];
      };
      li.append(node("div", undefined, "setup-keep"));
      li.firstChild.append(keep, keepLabel);
      if (row.reason) li.append(node("p", `Why: ${row.reason}`, "channel-help"));
      li.append(...field("Name", "name", { maxLength: 40 }), ...field("Roles", "roles", { maxLength: 100 }), ...field("Instructions", "instructions", { rows: 3, maxLength: 8000 }));
      const grid = node("div", undefined, "seat-engine-row");
      for (const [label, key] of [["Platform", "engine"], ["Model", "model"], ["Thinking level", "effort"]]) {
        const cell = node("div"); cell.append(...field(label, key, { maxLength: 200 })); grid.append(cell);
      }
      li.append(grid, ...field("Working directory", "requestedCwd", { placeholder: "Blank: a folder Council makes for this member", spellcheck: false }));
      if (row.folderMissing) li.append(node("p", "This folder doesn't exist yet. Choose another, or create it first.", "setup-warning"));
      list.append(li);
    });
    const actions = node("div", undefined, "setup-row");
    const apply = node("button", "Add the kept members", "primary"); apply.type = "button";
    apply.onclick = () => void applyProposal(proposal, "applied");
    const discard = node("button", "Discard the suggestion"); discard.type = "button";
    discard.onclick = () => void applyProposal(proposal, "discarded");
    actions.append(apply, discard);
    box.replaceChildren(node("p", proposal.summary || "The lead suggests:", "setup-proposal-summary"), list, actions);
  }
  async function applyProposal(proposal, outcome) {
    error("setup-error");
    try {
      if (outcome === "applied") {
        const kept = keptSeats(proposalRows);
        if (!kept.length) throw new Error("Keep at least one member, or discard the suggestion.");
        for (const seat of kept) await api(`/channels/${channelId()}/seats`, seat);
      }
      await api(`/channels/${channelId()}/team/proposals/${proposal.id}`, { version: proposal.version, action: "close", outcome });
      await refresh();
      render();
    } catch (e) {
      // Some kept members may already be added; the list shows what's on the team now.
      await refresh().catch(() => {});
      error("setup-error", e.message);
    }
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
      previews = new Map(); // Not offered yet, or failed: the general line stands.
    }
    rowsKey = null;
    renderPreview();
  }

  function renderPreview() {
    const s = state(), agents = s?.agents || [];
    const ready = seats().filter((seat) => startable(seat, agents));
    const leadId = s?.channel.leadSeatId;
    // A seat's settings or the lead changing asks where it runs again.
    void loadPreviews(ready.map((seat) => seat.id), JSON.stringify(ready.map((seat) => [seat.id, seat.version])));
    const key = JSON.stringify([ready.map((seat) => [seat.id, seat.version, seat.leadKind]), leadId, seats().length]);
    const count = () => {
      const ticked = ready.filter((seat) => !unticked.has(seat.id)).length;
      $("setup-start").disabled = !ticked || isHalted();
      setText("setup-start", ticked > 1 ? `Start ${ticked} members` : "Start");
    };
    count();
    if (key === rowsKey) return;
    rowsKey = key;
    $("setup-preview").replaceChildren(...ready.map((seat) => {
      const li = node("li", undefined, "setup-preview-row");
      const box = Object.assign(document.createElement("input"), { type: "checkbox", value: seat.id, checked: !unticked.has(seat.id), id: `setup-start-${seat.id}` });
      box.onchange = () => { if (box.checked) unticked.delete(seat.id); else unticked.add(seat.id); count(); };
      const label = node("label", undefined); label.htmlFor = box.id;
      label.append(node("strong", seat.name), seat.id === leadId ? ` · ${leadLabel(seat.leadKind)}` : "");
      const facts = node("div", undefined, "setup-facts");
      facts.append(node("small", `${seat.engine || "Platform not set"} · ${seat.model || "default model"} · Thinking: ${seat.effort || "default"}`),
        node("small", `Folder: ${previews.get(seat.id)?.folder || seat.cwd || "a folder Council makes for this member"}`),
        node("small", whereLine(previews.get(seat.id))));
      li.append(box, label, facts);
      return li;
    }));
    if (!ready.length) $("setup-preview").append(node("li", seats().length ? "Everyone on the team is starting or running." : "Nobody to start yet. Add members above.", "channel-help"));
  }

  function render() {
    if (!$("setup-dialog").open) return;
    const s = state();
    if (!s) return;
    const all = seats(), leadId = s.channel.leadSeatId, lead = seatById(leadId);
    const halted = isHalted();
    // 1. Lead: the saved lead is shown again only when it, or the team, changes.
    const nextLeadKey = JSON.stringify([all.map((seat) => [seat.id, seat.name]), leadId, lead?.leadKind]);
    if (nextLeadKey !== leadKey) {
      leadKey = nextLeadKey;
      const chosen = $("setup-lead-seat").value;
      $("setup-lead-seat").replaceChildren(...(all.length ? all.map((seat) => new Option(seat.name, seat.id)) : [new Option("Add a member first", "")]));
      $("setup-lead-seat").value = leadId || (all.some((seat) => seat.id === chosen) ? chosen : all[0]?.id || "");
      for (const radio of document.querySelectorAll("input[name=setup-lead-kind]")) radio.checked = radio.value === lead?.leadKind;
    }
    setText("setup-lead-current", lead ? `Lead: ${lead.name} · ${leadLabel(lead.leadKind)}` : "No lead yet. Until there is one, the oldest member present leads, without orchestrator powers.");
    $("setup-lead-clear").hidden = !lead;
    // 2. The rest of the team
    const suggest = document.querySelector("input[name=setup-path]:checked")?.value === "suggest";
    $("setup-manual").hidden = suggest;
    $("setup-suggest").hidden = !suggest;
    const others = all.filter((seat) => seat.id !== leadId);
    const nextMembersKey = JSON.stringify([others.map((seat) => [seat.id, seat.version, seat.name, seat.engine, seat.model, seat.cwd]), !!lead]);
    if (nextMembersKey !== membersKey) {
      membersKey = nextMembersKey;
      $("setup-members").replaceChildren(...others.map((seat) => {
        const li = node("li", undefined, "setup-member");
        li.append(node("strong", seat.name), node("small", ` ${seat.engine || ""} · ${seat.model || "default model"} · ${seat.cwd || "Council folder"}`));
        const edit = node("button", "Edit"); edit.type = "button"; edit.setAttribute("aria-label", `Edit ${seat.name}`);
        edit.onclick = () => void teamUI.open(seat);
        const remove = node("button", "Remove"); remove.type = "button"; remove.setAttribute("aria-label", `Remove ${seat.name} from the team`);
        remove.onclick = () => teamUI.retire(seat);
        li.append(edit, remove);
        return li;
      }));
      if (!others.length) $("setup-members").append(node("li", lead ? "No other members yet." : "No members yet.", "channel-help"));
    }
    const leadRunning = lead && !startable(lead, s.agents);
    $("setup-start-lead").disabled = !lead || leadRunning || halted;
    $("setup-ask-again").hidden = !leadRunning;
    if (!$("setup-suggest-status").dataset.asked) setText("setup-suggest-status", !lead ? "Choose and save the lead first."
      : !leadRunning ? `Start lead starts only ${lead.name}.`
      : s.teamProposal ? "" : `Waiting for ${lead.name}'s suggestion. It appears here when it arrives; you can also add members by hand.`);
    renderProposal(s.teamProposal); // Shown only on the suggestion path; edits survive switching paths.
    // 3. Preview and Start
    if (halted) error("setup-error", "The project is stopped. Use Continue to bring the team back.");
    renderPreview();
  }

  // Closing returns focus to what opened the view (Set up team, unless told otherwise).
  let returnTo = null;
  $("setup-dialog").addEventListener("close", () => { if (returnTo?.isConnected && !returnTo.hidden) setTimeout(() => returnTo.focus()); });
  function open({ returnFocus } = {}) {
    returnTo = returnFocus || document.activeElement;
    error("setup-error");
    $("setup-results").replaceChildren();
    previewKey = ""; leadKey = membersKey = rowsKey = shownProposal = null;
    unticked.clear();
    delete $("setup-suggest-status").dataset.asked;
    const s = state();
    // A lead that's already running and a suggestion waiting mean the suggestion path.
    const suggest = !!s?.teamProposal;
    for (const radio of document.querySelectorAll("input[name=setup-path]")) radio.checked = radio.value === (suggest ? "suggest" : "manual");
    $("setup-dialog").showModal();
    render();
    $("setup-lead-seat").focus();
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
