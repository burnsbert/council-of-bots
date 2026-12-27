import { policies } from "../src/rotation-options.js";
import { effortOptions } from "./channel-team.js";
import { setupRolePicker, validateRoles } from "./work-roles.js";

export const briefPrompt = [
  "What are we building, and who is it for?",
  "What problem does it solve or what need does it meet?",
  "How will we judge success?",
].join("\n");
export const nameHint = "Leave blank for the orchestrator to name the channel from your project brief.";

// Native required handles empty fields. Also catch a pasted blank line.
export function validBrief(field) {
  if (field.value.trim()) return true;
  field.setCustomValidity("Describe what we’re building before creating the channel.");
  field.reportValidity();
  field.setCustomValidity("");
  return false;
}

// Choices belong to positions. Two members can share a role and use different models.
const roles = ["Orchestrator", "Builder", "Review & QA", "Builder", "Research & Design"];
const profiles = [
  { id: "solo", label: "Solo", roles: roles.slice(0, 1), detail: "Start with a working lead. Add specialists when the work splits." },
  { id: "pair", label: "Duo", roles: roles.slice(0, 2), detail: "One lead and one builder." },
  { id: "team", label: "Trio", roles: roles.slice(0, 3), detail: "One lead, a builder and an independent reviewer." },
  { id: "quartet", label: "Quartet", roles: roles.slice(0, 4), detail: "Two builders can own separate parts of the project." },
  { id: "quintet", label: "Quintet", roles, detail: "Add research and design to a pair of builders and a reviewer." },
  { id: "invite", label: "Invite", roles: [], detail: "Bring sessions you already have open. They keep their permissions." },
];
const platforms = { codex: "Codex", claude: "Claude Code", antigravity: "Antigravity" };
const platformIds = Object.keys(platforms);
const engineFor = (i, available = platformIds) => available.length ? available[i % available.length] : "codex";
const member = (p, i) => ({ engine: p?.engine || engineFor(i), model: p?.model || "", effort: p?.effort || "" });
const $ = (id) => document.getElementById(id);
const defaultProfile = "team"; // Trio, unless the human pinned another team.

export function quickTeam(id = defaultProfile, choices = []) {
  const profile = profiles.find((p) => p.id === id);
  return profile.roles.map((role, i) => ({ ...member(choices[i], i), ...(i ? { roles: choices[i]?.roles ?? [role] } : {}) }));
}

// A quick way back to a known project. This is an advisory match on the
// selected path only. The server validates the actual folder at kickoff.
export function matchingProjects(channels, folder) {
  const normalize = (path) => {
    const value = path?.trim() || "";
    if (/^(?:[a-z]:[\\/]|\\\\)/i.test(value))
      return value.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
    return value.replace(/\/+$/, "");
  };
  const key = normalize(folder);
  return key ? channels.filter((c) => !c.archived && !c.endedAt && normalize(c.projectPath) === key) : [];
}

// The same silhouettes appear in setup and in the channel roster.
export function bot(index = 0) {
  const icon = document.createElement("span");
  const i = index ? 1 + (index - 1) % (roles.length - 1) : 0;
  icon.className = `bot bot-${i}`;
  icon.setAttribute("aria-hidden", "true");
  const head = [
    '<path d="M7 12h18l3 4v8l-4 3H8l-4-3v-8z"/><path d="M16 12V7"/><circle cx="16" cy="5" r="2"/>',
    '<rect x="6" y="10" width="20" height="17" rx="4"/><path d="M11 10V6h10v4M3 16v5m26-5v5"/>',
    '<path d="M16 8c8 0 12 6 12 14l-5 5H9l-5-5C4 14 8 8 16 8z"/><path d="m9 10-3-5m17 5 3-5"/>',
    '<path d="M5 14l5-5h12l5 5v9l-4 4H9l-4-4zM11 9V5m10 4V5M2 17v4m28-4v4"/>',
    '<rect x="4" y="11" width="24" height="16" rx="8"/><path d="M16 11V6m-5 0h10M8 12V9m16 3V9"/>',
  ][i];
  icon.innerHTML = `<svg width="30" height="30" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${head}<path stroke-width="2.9" d="M12 17.5v2.5m8-2.5v2.5"/></svg>`;
  return icon;
}

export function createWorkHome({ api, folderPicker, node, toast, advanced, onLaunch }) {
  const root = $("work-home");
  root.innerHTML = `
    <div class="wh-wrap">
      <header class="wh-head"><div><div class="work-label">New work channel</div>
        <h1>What are we building?</h1></div>
        <div id="wh-crew" aria-hidden="true"></div>
      </header>
      <form id="wh-form">
        <div class="wh-intent">
          <label class="wh-brief-label" for="wh-goal">Project brief <span>Required</span></label>
          <textarea id="wh-goal" maxlength="12000" rows="4" required placeholder="${briefPrompt}"></textarea>
          <div class="wh-fields">
            <label class="wh-folder"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" width="18" height="18" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 10h18"/></svg>
            <input id="wh-path" aria-label="Project folder" maxlength="2000" placeholder="Project folder" autocomplete="off"></label>
            <button id="wh-browse" type="button">Browse…</button>
            <input id="wh-title" aria-label="Channel name (optional)" maxlength="160" placeholder="Channel name (or let the orchestrator pick)" title="${nameHint}">
          </div>
          <div id="wh-matches" aria-live="polite" hidden></div>
        </div>
        <div class="wh-roster">
          <div class="work-line"><h2>Team roles</h2><div id="wh-profiles" class="work-switch" role="group" aria-label="Team size"></div></div>
          <p id="wh-detail" class="work-note"></p>
          <div id="wh-columns" aria-hidden="true"><span>Role</span><span>Platform</span><span>Model</span><span>Thinking</span></div>
          <div id="wh-seats"></div>
          <div class="work-line wh-options"><label id="wh-delegation"><input id="wh-delegate" type="checkbox"> Lead delegates all tasks</label>
          <div class="wh-presets"><button id="wh-pin" type="button" class="work-link">Make default</button>
          <button id="wh-detect" type="button" class="work-link">Refresh tools</button></div></div>
          <div id="wh-shifts">
            <label for="wh-rotation">Session rotation</label>
            <select id="wh-rotation" aria-describedby="wh-rotation-note"></select>
            <small id="wh-rotation-note"></small>
          </div>
        </div>
        <div id="wh-warning">Hosted agents use your accounts and can change files outside this folder without approval. Codex also runs without its sandbox.</div>
        <div id="wh-error" role="alert" hidden></div>
        <footer class="wh-submit"><button type="button" id="wh-advanced" class="work-link">Advanced setup</button>
        <button type="submit" id="wh-stage" value="stage">Save team for later</button>
        <button type="submit" id="wh-start" value="start" class="primary">Start team →</button></footer>
      </form>
      <section class="wh-return"><div class="work-line"><h2 id="wh-recent-heading">Recent work</h2><button id="wh-classic" class="work-link">Conversations &amp; tools ↗</button></div><div id="wh-recent"></div></section>
    </div>`;
  const form = $("wh-form"), seats = $("wh-seats"), goal = $("wh-goal");
  let profile, team, catalog = [], launch = null, busy = false, detected = false, detecting = false;
  // Remember only choices the human explicitly saved. Folder, brief, title,
  // permissions, request ID and the decision to launch are never persisted.
  const presetKey = "council.work-team.v1";
  const rotation = $("wh-rotation");
  for (const [id, policy] of Object.entries(policies)) rotation.add(new Option(policy.label, id));
  let pinned = "";
  const currentTeam = () => JSON.stringify({
    profile: profile.id, members: quickTeam(profile.id, team),
    delegate: profile.roles.length > 1 && $("wh-delegate").checked,
    rotationMode: rotation.value,
  });
  function restoreTeam() {
    // Even visually identical rows have handlers bound to the previous draft.
    seats.replaceChildren();
    profile = profiles.find(p => p.id === defaultProfile);
    team = roles.map(() => ({}));
    $("wh-delegate").checked = false;
    rotation.value = "balanced";
    pinned = "";
    let saved;
    try { saved = JSON.parse(localStorage.getItem(presetKey)); } catch { return; }
    const found = profiles.find((p) => p.id === saved?.profile);
    if (found && found.roles.length && Array.isArray(saved.members) && saved.members.length === found.roles.length &&
        saved.members.every((m) => m && Object.hasOwn(platforms, m.engine) && typeof m.model === "string" && typeof m.effort === "string")) {
      profile = found;
      saved.members.forEach(({ engine, model, effort, roles }, i) => {
        team[i] = { engine, model, effort };
        if (i && Array.isArray(roles) && roles.length <= 2 && roles.every((r) => typeof r === "string") && !validateRoles(roles))
          team[i].roles = roles;
      });
      $("wh-delegate").checked = saved.delegate === true;
      if (Array.from(rotation.options).some((o) => o.value === saved.rotationMode)) rotation.value = saved.rotationMode;
      pinned = currentTeam();
    }
  }
  restoreTeam();
  function pinLabel() {
    const saved = pinned === currentTeam();
    $("wh-pin").textContent = saved ? "Clear default" : "Make default";
    $("wh-pin").title = saved ? "Forget the team saved in this browser" : "Remember these team and model choices in this browser";
  }
  $("wh-delegate").onchange = pinLabel;
  function describeRotation() {
    const p = policies[rotation.value];
    $("wh-rotation-note").textContent = profile.id === "invite" ? (rotation.value === "manual" ?
      "You choose when to invite a replacement. Your sessions stay open." :
      `Flag after ${p.compactions} reported compaction${p.compactions === 1 ? "" : "s"} or the maximum stint in Settings. You invite each replacement.`) :
      rotation.value === "manual" ? "Request a fresh session from the team overview." :
      `One at a time · ${p.compactions} compaction${p.compactions === 1 ? "" : "s"} or the maximum stint in Settings · ${p.gapMinutes} min apart`;
    pinLabel();
  }
  rotation.onchange = describeRotation;
  $("wh-pin").onclick = () => {
    try {
      const remove = pinned === currentTeam();
      if (!remove) for (const [i, p] of team.slice(0, profile.roles.length).entries()) p.engine ||= engineFor(i);
      if (remove) localStorage.removeItem(presetKey);
      else localStorage.setItem(presetKey, currentTeam());
      pinned = remove ? "" : currentTeam();
      pinLabel();
      toast(remove ? "Default team cleared." : "Team saved in this browser. Project details stay separate.");
    } catch { toast("Browser storage is unavailable."); }
  };
  const issue = (message = "") => {
    $("wh-error").textContent = message;
    $("wh-error").hidden = !message;
  };
  const ready = (e) => e?.installed && !e.error && e.auth !== "required";
  const platform = (p) => catalog.find((e) => e.id === p.engine);
  function renderChoices() {
    const invite = !profile.roles.length;
    $("wh-columns").hidden = invite;
    $("wh-warning").hidden = invite;
    $("wh-stage").hidden = invite;
    $("wh-path").required = !invite;
    $("wh-path").placeholder = invite ? "Project folder (optional)" : "Project folder";
    $("wh-start").textContent = invite ? "Create & invite →" : profile.roles.length === 1 ? "Start lead →" : "Start team →";
    const customized = profile.roles.some((role, i) => i && team[i].roles && (team[i].roles.length !== 1 || team[i].roles[0] !== role));
    $("wh-detail").textContent = profile.roles.length < 2 ? profile.detail :
      (customized ? "" : profile.detail + " ") + "Choose up to two roles per worker. Names come from your Name Lists.";
    $("wh-delegation").hidden = profile.roles.length < 2;
    $("wh-shifts").hidden = profile.roles.length === 1;
    $("wh-detect").hidden = invite;
    $("wh-pin").hidden = invite;
    describeRotation();
    $("wh-crew").replaceChildren(...profile.roles.map((_, i) => bot(i)));
    for (const b of $("wh-profiles").children) b.setAttribute("aria-pressed", String(b.value === profile.id));
    while (seats.children.length > profile.roles.length) seats.lastChild.remove();
    profile.roles.forEach((suggested, i) => {
      const p = team[i];
      const roles = p.roles ?? [suggested];
      const planned = p.engine || engineFor(i);
      const engine = platform({ engine: planned });
      // Keep the native picker open when an unrelated CLI finishes probing.
      const previous = seats.children[i];
      const key = JSON.stringify([suggested, p.roles, planned, p.model, p.effort, engine || detected]);
      if (previous?.choiceKey === key) return;
      const row = node("div", undefined, "wh-member");
      row.setAttribute("role", "group");
      const title = `Team member ${i + 1}`;
      row.setAttribute("aria-label", title);
      row.choiceKey = key;
      const status = node("small", ""), copy = node("div", undefined, "wh-person");
      copy.append(bot(i));
      if (i) {
        const picker = index => setupRolePicker(node, {
          id: `wh-role-${i}-${index}`, title: [title, platforms[planned], p.model, p.effort].filter(Boolean).join(" · "),
          roles, save(next) { p.roles = next; renderChoices(); },
        }, index);
        copy.append(picker(0));
        if (roles.length) copy.append(picker(1));
      } else copy.append(node("strong", suggested));
      const pick = (what, values, value, onChange) => {
        const input = node("select");
        input.setAttribute("aria-label", [title, ...roles, what].join(" · "));
        input.append(...values.map(([key, label]) => new Option(label, key)));
        input.value = value;
        input.onchange = () => { onChange(input.value); renderChoices(); };
        return input;
      };
      const model = engine?.models?.find((m) => m.id === p.model);
      const select = pick("platform", Object.entries(platforms), planned, (engine) => Object.assign(p, { engine, model: "", effort: "" }));
      const models = pick("model", [["", "CLI default"], ...(engine?.models || []).map((m) => [m.id, m.label || m.id])], p.model || "", (model) => Object.assign(p, { engine: planned, model, effort: "" }));
      if (p.model && !model) models.add(new Option(p.model + " (unavailable)", p.model, false, true));
      const options = effortOptions(catalog, planned, p.model, p.effort);
      const levels = pick("thinking", options.map((o) => [o.value, o.value ? o.label : "Default"]),
        p.effort || "", (effort) => Object.assign(p, { engine: planned, effort }));
      levels.title = options.find((o) => o.value === levels.value)?.label || "Thinking level";
      models.disabled = models.length < 2;
      levels.disabled = levels.length < 2 || engine?.id === "antigravity";
      status.textContent = !engine && !detected ? "Detecting tools…" : ready(engine) ? "Installed" : engine?.auth === "required" ? "Sign in first" : engine?.installed ? "Check setup" : "Not detected";
      status.className = ready(engine) ? "work-ok" : "";
      const tool = node("div", undefined, "wh-platform");
      tool.append(select, status);
      row.append(copy, tool, models, levels);
      if (previous) {
        const focus = [...previous.querySelectorAll("select")].indexOf(document.activeElement);
        previous.replaceWith(row);
        if (focus >= 0) row.querySelectorAll("select")[focus]?.focus({ preventScroll: true });
      } else seats.append(row);
    });
  }
  for (const p of profiles) {
    const b = node("button", p.label);
    b.value = p.id;
    b.type = "button";
    b.onclick = () => { profile = p; issue(); renderChoices(); };
    $("wh-profiles").append(b);
  }
  function setCatalog(engines) {
    catalog = engines;
    detected = true;
    const available = platformIds.filter((key) => ready(catalog.find((e) => e.id === key)));
    // Keep unavailable saved choices visible instead of silently switching models.
    for (const [i, p] of team.entries()) p.engine ||= engineFor(i, available);
    renderChoices();
  }
  async function detect(refresh = false) {
    if (detecting || (!refresh && detected)) return;
    detecting = $("wh-detect").disabled = true;
    if (refresh) issue();
    const results = await Promise.allSettled(platformIds.map(async (id) => {
      const found = (await api("/engines?engine=" + id, refresh ? {} : undefined)).engines.find((e) => e.id === id);
      if (!found) return;
      catalog = [...catalog.filter((e) => e.id !== id), found];
      if (!busy) renderChoices();
    }));
    detecting = $("wh-detect").disabled = false;
    if (!busy) setCatalog(catalog);
    if (results.some((r) => r.status === "rejected")) issue("Tool discovery was incomplete. Refresh tools to try again.");
  }
  $("wh-detect").onclick = () => void detect(true);
  folderPicker.attach($("wh-path"), $("wh-browse"));
  let projects = [], matchKey = "";
  function showMatches() {
    const matches = matchingProjects(projects, $("wh-path").value);
    const key = JSON.stringify(matches.map((c) => [c.id, c.title, c.stoppedAt, c.pausedAt, c.stoppingAt, c.agentCount]));
    if (key === matchKey) return;
    matchKey = key;
    const box = $("wh-matches");
    box.hidden = !matches.length;
    box.replaceChildren();
    if (!matches.length) return;
    const active = matches.some((c) => !c.stoppedAt && (c.agentCount || c.stoppingAt));
    box.append(node("strong", active ? "Another team may be editing this folder." : "Already working in this folder?"));
    if (active) box.append(node("p", "Another team uses this folder. Declared write scopes and shared checks can block overlapping work."));
    for (const c of matches) {
      const status = c.stoppedAt ? "Stopped" : c.stoppingAt ? "Stopping" : c.pausedAt ? "Paused" : c.agentCount + " joined";
      const link = node("a", `${c.title} · ${status} →`);
      link.href = "#channel=" + c.id;
      box.append(link);
    }
  }
  $("wh-path").addEventListener("input", showMatches);
  $("wh-advanced").onclick = () => {
    advanced();
    $("channel-create-details").open = true;
    $("channel-create-brief").value = goal.value;
    $("channel-create-title").value = $("wh-title").value;
    $("channel-create-path").value = $("wh-path").value;
  };
  $("wh-classic").onclick = () => location.hash = "conversations";
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (busy || !validBrief(goal)) return;
    const invite = !profile.roles.length;
    const people = quickTeam(profile.id, team);
    const body = {
      purpose: goal.value.trim(), projectPath: $("wh-path").value.trim(), title: $("wh-title").value.trim(),
      start: !invite && event.submitter?.value === "start", lead: people[0] || null, workers: people.slice(1),
      orchestrationOnly: people.length > 1 && $("wh-delegate").checked,
      rotationMode: rotation.value,
    };
    const fingerprint = JSON.stringify(body);
    if (launch?.fingerprint !== fingerprint) launch = { fingerprint, requestId: crypto.randomUUID() };
    busy = true;
    form.inert = true;
    issue();
    const label = body.start ? $("wh-start") : invite ? $("wh-start") : $("wh-stage");
    label.textContent = body.start ? "Starting…" : "Creating…";
    try {
      const result = await api("/channels/kickoff", { ...body, requestId: launch.requestId });
      launch = null;
      goal.value = $("wh-path").value = $("wh-title").value = "";
      restoreTeam();
      showMatches();
      const id = result.snapshot.channel.id;
      onLaunch(result, invite);
      if (!root.hidden) location.hash = `channel=${id}`;
      else toast(`Created ${result.snapshot.channel.title}. Open it in Work channels.`);
    } catch (error) {
      issue(error.status ? error.message : "Connection lost. Check Work channels or retry unchanged to recover the same launch.");
    } finally {
      $("wh-stage").textContent = "Save team for later";
      busy = form.inert = false;
      if (!detecting && catalog.length) setCatalog(catalog);
      else renderChoices();
    }
  };
  renderChoices();
  let last = "";
  function recent(channels, query) {
    if (!query) {
      projects = channels;
      showMatches();
    }
    const items = channels.filter((c) => !c.archived && !c.endedAt).slice(0, 5);
    const key = JSON.stringify([query, items.map((c) => [c.id, c.title, c.activityAt, c.agentCount, c.stoppedAt, c.pausedAt])]);
    if (last === key) return;
    last = key;
    $("wh-recent-heading").textContent = query ? "Matching projects" : "Recent work";
    const list = $("wh-recent");
    list.replaceChildren();
    if (!items.length) list.append(node("p", query ? "No matching work channels." : "Your channels and saved teams will appear here.", "work-note"));
    for (const c of items) {
      const link = node("a", undefined, "wh-project");
      link.href = `#channel=${c.id}`;
      const status = c.stoppedAt ? "Stopped" : c.stoppingAt ? "Stopping" : c.pausedAt ? "Paused" : `${c.agentCount} joined`;
      link.append(node("strong", c.title), node("span", status), node("small", new Date(c.activityAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })), node("span", "→"));
      list.append(link);
    }
  }
  return { recent, setCatalog, detect, focus() { root.scrollTop = 0; goal.focus(); } };
}
