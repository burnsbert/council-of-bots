const $ = (id) => document.getElementById(id);
const node = (tag, text, cls) => {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (cls) el.className = cls;
  return el;
};
let token,
  roomId,
  stream,
  state,
  events = new Map(),
  historyCursor = 0,
  syncPromise = null,
  syncGeneration = 0,
  resync = false,
  loadGeneration = 0,
  refreshTimer,
  reconnectTimer,
  toastTimer,
  sending = false,
  pausingRoom = false,
  continuingRoom = false;
const drafts = new Map();
let legacyPersonaApi = false;
async function api(path, body, retry = true, method) {
  // A daemon already running during an upgrade can still serve the new UI.
  if (legacyPersonaApi && /^\/personas(?:\/|$)/.test(path))
    path = path.replace(/^\/personas/, "/souls");
  if (body?.personaId !== undefined || body?.persona !== undefined)
    body = { ...body, soulId: body.personaId, soul: body.persona };
  const httpMethod = method || (body === undefined ? "GET" : "POST");
  const isMutation = httpMethod !== "GET";
  const r = await fetch("/api" + path, {
    method: httpMethod,
    headers: isMutation
      ? {
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          Authorization: `Bearer ${token}`,
        }
      : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let data,
    validJson = false;
  try {
    data = text ? JSON.parse(text) : {};
    validJson = true;
  } catch {
    data = { error: text.slice(0, 200) || r.statusText };
  }
  if (r.status === 401 && isMutation && retry) {
    token = (await api("/bootstrap")).token;
    return api(path, body, false, httpMethod);
  }
  if (r.status === 404 && httpMethod === "GET" && path === "/personas") {
    legacyPersonaApi = true;
    return api(path, body, retry, httpMethod);
  }
  if (!r.ok) throw new Error(data?.error || r.statusText);
  if (!validJson) throw new Error("Unexpected non-JSON response");
  if (data.souls && !data.personas) data.personas = data.souls;
  return data;
}
function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 6000);
}
function safely(fn) {
  return async (...args) => {
    try {
      await fn(...args);
    } catch (e) {
      toast(e.message);
    }
  };
}
async function lobby() {
  const { rooms } = await api("/rooms");
  $("room-total").textContent = rooms.length;
  const list = $("room-list");
  list.replaceChildren();
  if (!rooms.length)
    list.append(
      node("p", "Your first conversation starts here.", "aside-note"),
    );
  for (const r of rooms) {
    const link = node(
      "a",
      undefined,
      "room-link" + (r.id === roomId ? " active" : ""),
    );
    link.href = `#room=${r.id}`;
    link.append(
      node("strong", r.title),
      node(
        "small",
        r.archived
          ? "Archived"
          : r.activeCount
            ? `${r.activeCount} at the table`
            : "Quiet · history saved",
      ),
    );
    list.append(link);
  }
}
const DEFAULT_MAX_AGENTS = 6;
const DEFAULT_ROUND_BUDGET = 5;
const activeAgentCount = () =>
  (state?.members || []).filter((m) => !m.leftAt).length;
const roomMaxAgents = () => state?.maxAgents || DEFAULT_MAX_AGENTS;

function renderState() {
  if (!state) return;
  document.title = `${state.room.title} · Council of Bots`;
  $("room-title").textContent = state.room.title;
  $("room-purpose").textContent = state.room.purpose;
  const shutdownBtn = $("shutdown-room");
  shutdownBtn.textContent = state.room.archived ? "Reopen" : "Shut down";
  shutdownBtn.classList.toggle("danger", !state.room.archived);
  shutdownBtn.title = state.room.archived
    ? "Reopen this conversation"
    : "Stop all teammates and end this chat";
  const active = state.members.filter((m) => !m.leftAt);
  const maxAgents = roomMaxAgents();
  const roomFull = active.length >= maxAgents;
  $("member-count").textContent = `${active.length} / ${maxAgents} agents`;
  const previousOpen = $("members").querySelector(".previous-sessions")?.open;
  $("members").replaceChildren();
  const human = node("div", undefined, "person human");
  human.append(node("div", "Y", "avatar"));
  const hd = node("div", undefined, "person-info");
  hd.append(
    node("strong", "You"),
    node("small", "Human · leading the conversation"),
  );
  human.append(hd, node("span", "", "dot"));
  $("members").append(human);
  const previous = node("details", undefined, "previous-sessions");
  previous.open = !!previousOpen;
  const departed = state.members.filter(
    (m) =>
      m.leftAt &&
      (!state.participants?.some(
        (p) => p.id === m.id && p.status === "error",
      ) ||
        state.members.some(
          (other) =>
            other.name.toLowerCase() === m.name.toLowerCase() &&
            other.joinedAt > m.joinedAt,
        )),
  );
  previous.append(
    node(
      "summary",
      `${departed.length} previous session${departed.length === 1 ? "" : "s"}`,
    ),
  );
  for (const m of state.members) {
    const p = node("div", undefined, "person" + (m.leftAt ? " offline" : ""));
    p.append(node("div", m.name.slice(0, 1), "avatar"));
    const d = node("div", undefined, "person-info");
    const managed = state.participants?.find((p) => p.id === m.id);
    d.append(
      node("strong", m.name),
      node("small", `${m.engine} · ${m.model}${m.leftAt ? " · left" : ""}`),
    );
    const persona = m.persona ?? m.soul;
    if (persona) d.append(node("small", `Persona · ${persona.filename}`));
    if (managed) {
      d.append(
        node(
          "small",
          `${managed.status === "idle" ? "Ready" : managed.status}${managed.effort ? ` · ${managed.effort} thinking` : ""}`,
          "session-state",
        ),
      );
      if (managed.error)
        d.append(node("small", managed.error, "session-error"));
      if (!["stopped", "error"].includes(managed.status)) {
        const actions = node("div", undefined, "session-actions");
        for (const action of [
          managed.status === "paused" ? "resume" : "pause",
          "stop",
        ]) {
          const button = node(
            "button",
            action === "resume"
              ? "Resume"
              : action === "pause"
                ? "Pause"
                : "Stop",
            "text-button",
          );
          button.type = "button";
          button.title = `${button.textContent} ${m.name}'s session`;
          button.onclick = safely(async () => {
            button.disabled = true;
            const id = roomId,
              generation = loadGeneration;
            try {
              await api(`/rooms/${id}/participants/${m.id}/${action}`, {});
              await refresh(id, generation);
            } finally {
              button.disabled = false;
            }
          });
          actions.append(button);
        }
        d.append(actions);
      }
    }
    p.append(d, node("span", "", "dot"));
    if (departed.includes(m)) previous.append(p);
    else $("members").append(p);
  }
  if (departed.length) $("members").append(previous);
  renderStick();
  const managed = (state.participants || []).filter(
    (p) => !["stopped", "error", "paused"].includes(p.status),
  );
  const paused = (state.participants || []).filter(
    (p) => p.status === "paused",
  );
  const rounds = state.rounds || {
    active: false,
    completed: 0,
    total: 0,
    remaining: 0,
    exhausted: false,
    stoppedEarly: null,
  };
  const canResume =
    !state.room.archived &&
    (rounds.paused || (!managed.length && !!paused.length));
  const pauseBtn = $("pause-room");
  pauseBtn.textContent = canResume ? "▶ Resume" : "⏸ Pause";
  pauseBtn.classList.toggle("resume-action", canResume);
  pauseBtn.disabled =
    pausingRoom || !!state.room.archived || (!active.length && !paused.length);
  pauseBtn.title = state.room.archived
    ? "Reopen this conversation to pause or resume"
    : canResume
      ? "Resume the chat and paused teammates"
      : active.length
        ? "Pause all teammates and suspend the chat"
        : "Add a teammate to pause the chat";
  const isRunning = !!rounds.active;
  const isExhausted =
    !state.room.archived && !isRunning && !!active.length && !!rounds.exhausted;
  const roundBar = $("round-bar");
  roundBar.classList.toggle("round-exhausted", isExhausted);
  roundBar.classList.toggle("round-running", !state.room.archived && isRunning);
  if (state.room.archived)
    $("round-status").textContent = "Chat ended · history saved";
  else if (canResume)
    $("round-status").textContent = "Chat paused · click Resume to continue.";
  else if (isRunning) {
    const progress =
      rounds.total > 1
        ? `Round ${Math.min(rounds.completed + 1, rounds.total)} of ${rounds.total} · `
        : "";
    const pendingCount = rounds.pendingBids?.length || 0;
    $("round-status").textContent =
      rounds.phase === "bidding"
        ? `${progress}Waiting for ${pendingCount} eagerness bid${pendingCount === 1 ? "" : "s"}`
        : `${progress}${state.members.find((m) => m.id === rounds.currentMemberId)?.name || "Next agent"}'s turn`;
  } else if (isExhausted) {
    $("round-status").textContent =
      rounds.stoppedEarly === "quiet"
        ? `Discussion settled after ${rounds.completed} of ${rounds.total} rounds (all teammates stayed quiet).`
        : rounds.total > 1
          ? `All ${rounds.total} allowed rounds complete — waiting for you.`
          : "Round complete — waiting for you to continue or reply.";
  } else {
    const budget = state.room.roundBudget || DEFAULT_ROUND_BUDGET;
    const budgetLabel = `Budget: ${budget} round${budget === 1 ? "" : "s"}`;
    $("round-status").textContent =
      rounds.phase === "bidding" && active.length
        ? `${budgetLabel} · Collecting opening bids. Send a message or continue when ready.`
        : rounds.phase === "ready" && active.length
          ? `${budgetLabel} · All opening bids are in. Send a message or continue to start.`
          : `${budgetLabel} · Each round follows the agents' bids.`;
  }
  const details = $("round-details");
  details.replaceChildren();
  details.append(
    node(
      "p",
      "Score = eagerness (1–10) + arrival bonus (+10 down to 0). Ties are random.",
      "aside-note",
    ),
  );
  if (rounds.order?.length) {
    details.append(
      node(
        "strong",
        rounds.phase === "speaking" ? "Current order" : "Last round",
        "round-subheading",
      ),
    );
    const order = node("ol", undefined, "bid-order");
    for (const b of rounds.order) {
      const isUpNow =
        rounds.phase === "speaking" && b.memberId === rounds.currentMemberId;
      const suffix =
        rounds.phase === "speaking"
          ? b.done
            ? " · done"
            : isUpNow
              ? " · up now"
              : ""
          : "";
      order.append(
        node(
          "li",
          `${b.name || "Departed agent"} · ${b.value} + ${b.bonus} = ${b.score}${suffix}`,
          isUpNow
            ? "up-now"
            : b.done && rounds.phase === "speaking"
              ? "done"
              : "",
        ),
      );
    }
    details.append(order);
  }
  details.append(node("strong", "Bids for next round", "round-subheading"));
  if (!rounds.eligibleCount)
    details.append(
      node(
        "p",
        rounds.paused
          ? "Chat paused · bidding resumes when you continue."
          : "No active bidders yet.",
        "aside-note",
      ),
    );
  else {
    for (const b of rounds.bids || [])
      details.append(
        node(
          "p",
          `${b.name || "Agent"}: ${b.value} + ${b.bonus} = ${b.score}`,
          "aside-note",
        ),
      );
    if (rounds.pendingBids?.length) {
      if (rounds.phase === "speaking") {
        const inOrder = new Set((rounds.order || []).map((b) => b.memberId));
        const opening = rounds.pendingBids.filter((m) => !inOrder.has(m.id));
        const after = rounds.pendingBids.filter((m) => inOrder.has(m.id));
        if (opening.length)
          details.append(
            node(
              "p",
              `Opening bid pending: ${opening.map((m) => m.name).join(", ")}`,
              "aside-note",
            ),
          );
        if (after.length)
          details.append(
            node(
              "p",
              `Bid after this round: ${after.map((m) => m.name).join(", ")}`,
              "aside-note",
            ),
          );
      } else {
        details.append(
          node(
            "p",
            `Waiting for: ${rounds.pendingBids.map((m) => m.name).join(", ")}`,
            "aside-note",
          ),
        );
      }
    } else details.append(node("p", "All bids received.", "aside-note"));
  }
  const canContinue =
    !!rounds.eligibleCount && !state.room.archived && !rounds.paused;
  $("continue-round").disabled = continuingRoom || !canContinue;
  $("round-count").disabled = continuingRoom || !canContinue;
  for (const btn of document.querySelectorAll(".round-preset"))
    btn.disabled = continuingRoom || !canContinue;
  updateContinueLabel(isRunning);
  const addDisabled = !!state.room.archived || roomFull;
  $("add-participant").disabled = $("add-participant-side").disabled =
    addDisabled;
  $("add-participant").title = $("add-participant-side").title = state.room
    .archived
    ? "Reopen this conversation to add teammates"
    : roomFull
      ? `Maximum of ${maxAgents} agents reached. Stop a teammate to add another.`
      : `Add a teammate (${active.length} of ${maxAgents} agents)`;
  $("add-participant-side").textContent = roomFull
    ? `Table full (${maxAgents} / ${maxAgents} agents)`
    : "＋ Add a teammate";
  updateParticipantCapacity();
  $("message").disabled = !!state.room.archived;
  $("message").placeholder = state.room.archived
    ? "Reopen this conversation to send messages."
    : "Give your team something to think about…";
  $("composer").querySelector("button").disabled =
    sending || !!state.room.archived;
  $("artifact-count").textContent = state.artifacts.length;
  $("artifacts").replaceChildren();
  for (const a of state.artifacts) {
    const link = node("a", undefined, "artifact");
    link.href = `/api/rooms/${roomId}/artifact/view?path=${encodeURIComponent(a.path)}`;
    link.target = "_blank";
    link.rel = "noopener";
    link.append(
      node("span", "↗ " + a.path),
      node(
        "small",
        `v${a.version} · ${a.size < 1024 ? a.size + " B" : Math.ceil(a.size / 1024) + " KB"}${state.leases.some((l) => l.path === a.path) ? " · being edited" : ""}`,
      ),
    );
    $("artifacts").append(link);
  }
  if (!state.artifacts.length)
    $("artifacts").append(node("p", "No shared artifacts yet.", "aside-note"));
  for (const l of state.leases.filter(
    (l) => !state.artifacts.some((a) => a.path === l.path),
  ))
    $("artifacts").append(node("p", `${l.path} · being created`, "aside-note"));
  $("invite").textContent =
    `Join Council of Bots room ${roomId}. Read the context, then help with: ${state.room.purpose}`;
}
function renderStick() {
  if (!state) return;
  const s = state.stick;
  const left = s
    ? Math.max(0, Math.ceil((s.expiresAt - Date.now()) / 1000))
    : 0;
  $("stick").textContent =
    s && left
      ? `${state.members.find((m) => m.id === s.memberId)?.name || "An agent"} has the stick · ${left}s`
      : "Talking stick available";
}
function insertOrdered(box, el, id) {
  el.dataset.eventId = String(id);
  let ref = box.lastElementChild;
  while (ref && Number(ref.dataset.eventId) > id)
    ref = ref.previousElementSibling;
  if (ref) ref.after(el);
  else box.prepend(el);
}
function addEvent(e, forceScroll = false) {
  if (events.has(e.id)) return;
  events.set(e.id, e);
  const box = $("messages");
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 100;
  let el = null;
  if (e.type === "message") {
    const human = e.payload.author.engine === "Human",
      m = node("article", undefined, "message" + (human ? " human" : ""));
    m.append(node("div", e.payload.author.name.slice(0, 1), "avatar"));
    const content = node("div", undefined, "message-content"),
      meta = node("div", undefined, "message-meta");
    meta.append(
      node("strong", e.payload.author.name),
      node(
        "span",
        human
          ? "Human"
          : `${e.payload.author.engine} · ${e.payload.author.model}`,
      ),
    );
    const time = node(
      "time",
      new Date(e.createdAt).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      }),
    );
    time.dateTime = new Date(e.createdAt).toISOString();
    time.title = new Date(e.createdAt).toLocaleString();
    meta.append(time);
    content.append(meta, node("div", e.payload.text, "message-body"));
    m.append(content);
    el = m;
  } else if (e.type === "member.joined")
    el = node(
      "div",
      `${e.payload.name} joined the conversation`,
      "system-event",
    );
  else if (e.type === "member.left")
    el = node(
      "div",
      `${e.payload.name} left · ${e.payload.reason}`,
      "system-event",
    );
  else if (e.type === "artifact.published" || e.type === "artifact.deleted")
    el = node(
      "div",
      `${e.payload.path} ${e.type === "artifact.deleted" ? "deleted" : `published · v${e.payload.version}`}`,
      "system-event",
    );
  if (el) {
    box.querySelector(".empty-chat")?.remove();
    insertOrdered(box, el, e.id);
  }
  if (forceScroll) {
    box.scrollTo({ top: box.scrollHeight, behavior: "instant" });
    $("latest").hidden = true;
  } else if (atBottom) {
    box.scrollTop = box.scrollHeight;
  } else if (e.type === "message") $("latest").hidden = false;
}
async function syncHistory(id, generation, initial = false) {
  if (syncPromise && syncGeneration === generation) {
    resync = true;
    return syncPromise;
  }
  syncGeneration = generation;
  const run = (async () => {
    do {
      resync = false;
      let page;
      do {
        page = await api(`/rooms/${id}/history?after=${historyCursor}`);
        if (generation !== loadGeneration) return;
        for (const e of page.events) addEvent(e, initial);
        historyCursor = Math.max(historyCursor, page.cursor);
      } while (page.hasMore);
    } while (resync && generation === loadGeneration);
  })();
  syncPromise = run;
  try {
    await run;
  } finally {
    if (syncPromise === run) syncPromise = null;
  }
}
async function refresh(id, generation, sync = true) {
  const s = await api(`/rooms/${id}`);
  if (generation !== loadGeneration) return;
  state = s;
  renderState();
  if (sync && s.cursor > historyCursor)
    void syncHistory(id, generation).catch(() => {});
}
function connectStream(id, generation) {
  if (generation !== loadGeneration) return;
  clearTimeout(reconnectTimer);
  stream?.close();
  let hadError = false;
  const es = new EventSource(`/api/rooms/${id}/events?after=${historyCursor}`);
  stream = es;
  es.onopen = () => {
    if (generation !== loadGeneration || stream !== es) return;
    $("connection").textContent = "● Live conversation";
    $("connection").classList.add("live");
    if (hadError) {
      hadError = false;
      void safely(async () => {
        await syncHistory(id, generation);
        await refresh(id, generation);
        await lobby();
      })();
    }
  };
  es.onerror = () => {
    if (generation !== loadGeneration || stream !== es) return;
    hadError = true;
    $("connection").textContent = "Reconnecting… history is saved";
    $("connection").classList.remove("live");
    if (es.readyState === EventSource.CLOSED) {
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(() => {
        if (generation === loadGeneration) {
          void syncHistory(id, generation).catch(() => {});
          connectStream(id, generation);
        }
      }, 1500);
    }
  };
  es.onmessage = (ev) => {
    if (generation !== loadGeneration || stream !== es) return;
    const event = JSON.parse(ev.data);
    addEvent(event);
    historyCursor = Math.max(historyCursor, event.id);
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(
      () =>
        safely(async () => {
          await refresh(id, generation);
          await lobby();
        })(),
      80,
    );
  };
}
async function select() {
  if (roomId) drafts.set(roomId, $("message").value);
  const generation = ++loadGeneration;
  stream?.close();
  stream = null;
  clearTimeout(refreshTimer);
  clearTimeout(reconnectTimer);
  const id = new URLSearchParams(location.hash.slice(1)).get("room");
  roomId = id;
  state = null;
  events = new Map();
  historyCursor = 0;
  syncPromise = null;
  resync = false;
  document.title = "Council of Bots — your thinking room";
  $("message").value = drafts.get(id) || "";
  $("latest").hidden = true;
  $("room").hidden = !id;
  $("welcome").hidden = !!id;
  await lobby();
  if (generation !== loadGeneration || !id) return;
  $("messages").replaceChildren();
  $("connection").textContent = "Loading history…";
  $("connection").classList.remove("live");
  try {
    await refresh(id, generation, false);
    if (generation !== loadGeneration) return;
    $("round-count").value = String(
      state.room.roundBudget || DEFAULT_ROUND_BUDGET,
    );
    updateContinueLabel(!!state.rounds?.active);
    await syncHistory(id, generation, true);
    if (generation !== loadGeneration) return;
  } catch (e) {
    if (generation === loadGeneration) {
      roomId = null;
      state = null;
      $("room").hidden = true;
      $("welcome").hidden = false;
      document.title = "Council of Bots — your thinking room";
    }
    throw e;
  }
  if (!$("messages").children.length) {
    const budget = state.room.roundBudget || DEFAULT_ROUND_BUDGET;
    const maxAgents = roomMaxAgents();
    const empty = node("div", undefined, "empty-chat");
    empty.append(
      node("strong", "The table is open."),
      node(
        "p",
        `Round budget: ${budget} round${budget === 1 ? "" : "s"} · Add up to ${maxAgents} agents, then give your team something to think about.`,
      ),
    );
    $("messages").append(empty);
  }
  connectStream(id, generation);
}
let createLineup = [],
  createSelectedEngine = "codex",
  createUploadedPersona = null;
function selectedCreateBudget() {
  const n = Math.floor(Number($("create-rounds").value));
  if (!Number.isFinite(n) || n < 1) return DEFAULT_ROUND_BUDGET;
  return Math.min(50, n);
}
function updateCreateBudgetUI() {
  const n = selectedCreateBudget();
  for (const btn of document.querySelectorAll(".budget-preset"))
    btn.classList.toggle("selected", Number(btn.dataset.rounds) === n);
}
function createAgentError(text = "") {
  $("create-agent-error").textContent = text;
  $("create-agent-error").hidden = !text;
}
const selectedCreatePersona = () =>
  createUploadedPersona ||
  personas.find((s) => s.id === $("create-agent-persona").value);
function updateCreatePersonaFields() {
  const persona = selectedCreatePersona();
  $("create-agent-name").disabled = !!persona;
  $("create-name-note").textContent = persona
    ? "from this persona"
    : "optional";
  if (persona) $("create-agent-name").value = persona.name;
  $("create-clear-persona").hidden = !persona;
}
function renderCreateEfforts() {
  const engine = engines.find((e) => e.id === createSelectedEngine);
  const model = engine?.models.find(
    (m) => m.id === $("create-agent-model").value,
  );
  $("create-agent-effort").replaceChildren();
  if (!model?.effortEmbedded)
    $("create-agent-effort").append(new Option("Model default", ""));
  for (const effort of model?.efforts || [])
    $("create-agent-effort").append(
      new Option(effort.charAt(0).toUpperCase() + effort.slice(1), effort),
    );
  if (!$("create-agent-effort").options.length)
    $("create-agent-effort").append(new Option("Managed by this model", ""));
  $("create-agent-effort").value = model?.defaultEffort || "";
  $("create-agent-effort").disabled =
    !model?.efforts.length || !!model?.effortEmbedded;
  $("create-effort-note").textContent = model?.effortEmbedded
    ? `${engine?.label || "This CLI"} includes the thinking level in the model. Choose another model variant to change it.`
    : model?.efforts.length
      ? "Available levels were looked up from your installed CLI."
      : "This model manages thinking automatically or does not expose separate levels.";
  const atLimit = createLineup.length >= DEFAULT_MAX_AGENTS;
  $("create-add-agent").disabled =
    catalogLoading ||
    atLimit ||
    !model ||
    !!engine?.error ||
    engine?.auth === "required";
  $("create-add-agent").textContent = atLimit
    ? `Lineup full (${DEFAULT_MAX_AGENTS} / ${DEFAULT_MAX_AGENTS} agents)`
    : "＋ Add to lineup";
}
function renderCreateEngines() {
  $("create-engine-options").replaceChildren();
  for (const e of engines) {
    const button = node(
      "button",
      undefined,
      e.id === createSelectedEngine ? "selected" : "",
    );
    button.type = "button";
    button.setAttribute("aria-pressed", String(e.id === createSelectedEngine));
    button.append(
      node("strong", e.label),
      node(
        "small",
        !e.installed
          ? "Not installed"
          : e.auth === "required"
            ? "Sign-in needed"
            : e.error
              ? "Needs attention"
              : `${e.models.length} model${e.models.length === 1 ? "" : "s"}`,
      ),
    );
    button.disabled = !e.installed;
    button.onclick = () => {
      createSelectedEngine = e.id;
      createAgentError();
      renderCreateEngines();
    };
    $("create-engine-options").append(button);
  }
  const engine = engines.find((e) => e.id === createSelectedEngine);
  $("create-engine-note").textContent =
    engine?.error ||
    (engine?.auth === "required"
      ? `Sign in to ${engine.label} in a terminal, then click Refresh. The catalog is available, but this CLI is not signed in.`
      : engine
        ? `${engine.version || engine.label} · ${engine.source}${engine.auth === "unknown" ? " · access checked on launch" : " · signed in"}`
        : "No supported engine is available.");
  $("create-agent-model").replaceChildren();
  for (const m of engine?.models || [])
    $("create-agent-model").append(
      new Option(
        `${m.label}${m.resolvedModel !== m.id ? ` · ${m.resolvedModel}` : ""}`,
        m.id,
      ),
    );
  const defaultModel = engine?.models.find((m) => m.isDefault);
  if (defaultModel) $("create-agent-model").value = defaultModel.id;
  renderCreateEfforts();
}
function renderCreateLineup() {
  $("create-lineup-count").textContent =
    `${createLineup.length} / ${DEFAULT_MAX_AGENTS} agents`;
  const box = $("create-lineup");
  box.replaceChildren();
  if (!createLineup.length) {
    box.append(
      node(
        "p",
        "Optional: add up to 6 agents from any platform, model, and thinking level before starting, or add them later.",
        "aside-note",
      ),
    );
  } else {
    createLineup.forEach((item, index) => {
      const row = node("div", undefined, "lineup-item");
      const labelName = item.displayName || "Auto name";
      row.append(node("div", labelName.slice(0, 1).toUpperCase(), "avatar"));
      const info = node("div", undefined, "lineup-info");
      info.append(
        node("strong", labelName),
        node(
          "small",
          `${item.engineLabel} · ${item.modelLabel}${item.effort ? ` · ${item.effort}` : ""}${item.personaLabel ? ` · ${item.personaLabel}` : ""}`,
        ),
      );
      const remove = node("button", "×", "icon-button lineup-remove");
      remove.type = "button";
      remove.title = `Remove ${labelName}`;
      remove.setAttribute("aria-label", `Remove ${labelName}`);
      remove.onclick = () => {
        createLineup.splice(index, 1);
        createAgentError();
        renderCreateLineup();
        renderCreateEfforts();
      };
      row.append(info, remove);
      box.append(row);
    });
  }
  const n = createLineup.length;
  $("create-submit").textContent = n
    ? `Start with ${n} agent${n === 1 ? "" : "s"} ↗`
    : "Create conversation ↗";
}
async function createDialog() {
  createLineup = [];
  createUploadedPersona = null;
  $("create-form").reset();
  $("create-rounds").value = String(DEFAULT_ROUND_BUDGET);
  $("create-agent-persona").disabled = false;
  $("create-agent-persona").value = "";
  $("create-agent-name").value = "";
  $("create-persona-file").value = "";
  createAgentError();
  updateCreateBudgetUI();
  updateCreatePersonaFields();
  renderCreateLineup();
  $("create-dialog").showModal();
  $("title").focus();
  try {
    await loadEngines();
  } catch (e) {
    createAgentError(e.message);
  }
}
$("new-room").onclick = safely(createDialog);
$("welcome-create").onclick = safely(createDialog);
$("cancel-create").onclick = $("close-create").onclick = () =>
  $("create-dialog").close();
$("create-rounds").oninput = updateCreateBudgetUI;
$("create-rounds").onblur = () => {
  $("create-rounds").value = String(selectedCreateBudget());
  updateCreateBudgetUI();
};
for (const btn of document.querySelectorAll(".budget-preset")) {
  btn.onclick = () => {
    $("create-rounds").value = btn.dataset.rounds;
    updateCreateBudgetUI();
  };
}
$("create-refresh-engines").onclick = async () => {
  try {
    createAgentError();
    await loadEngines(true);
  } catch (e) {
    createAgentError(e.message);
  }
};
$("create-agent-model").onchange = renderCreateEfforts;
$("create-agent-persona").onchange = () => {
  createUploadedPersona = null;
  $("create-persona-file").value = "";
  $("create-agent-name").value = "";
  createAgentError();
  updateCreatePersonaFields();
};
$("create-clear-persona").onclick = () => {
  createUploadedPersona = null;
  $("create-agent-persona").value = "";
  $("create-agent-persona").disabled = false;
  $("create-agent-name").value = "";
  $("create-persona-file").value = "";
  createAgentError();
  updateCreatePersonaFields();
};
$("create-persona-file").onchange = async () => {
  const file = $("create-persona-file").files[0];
  if (!file) return;
  try {
    if (file.size > 65536)
      throw new Error("Choose a Markdown persona up to 64 KiB.");
    const persona = await api("/personas/parse", {
      filename: file.name,
      content: await file.text(),
    });
    createUploadedPersona = persona;
    $("create-agent-persona").value = "";
    $("create-agent-persona").disabled = true;
    createAgentError();
    updateCreatePersonaFields();
  } catch (e) {
    $("create-persona-file").value = "";
    createAgentError(e.message);
  }
};
$("create-agent-name").onkeydown = (ev) => {
  if (ev.key === "Enter" && !ev.isComposing) {
    ev.preventDefault();
    $("create-add-agent").click();
  }
};
$("create-add-agent").onclick = () => {
  createAgentError();
  if (createLineup.length >= DEFAULT_MAX_AGENTS) {
    createAgentError(
      `Up to ${DEFAULT_MAX_AGENTS} agents are supported at a time.`,
    );
    return;
  }
  const engine = engines.find((e) => e.id === createSelectedEngine);
  const model = engine?.models.find(
    (m) => m.id === $("create-agent-model").value,
  );
  if (!engine || !model) {
    createAgentError("Choose an available platform and model.");
    return;
  }
  const persona = selectedCreatePersona();
  const rawName = persona ? persona.name : $("create-agent-name").value.trim();
  if (rawName && !/^\p{L}[\p{L}\p{M}'-]*$/u.test(rawName)) {
    createAgentError(
      "First name must use letters (optional apostrophe or hyphen).",
    );
    return;
  }
  if (
    rawName &&
    createLineup.some(
      (item) =>
        item.effectiveName &&
        item.effectiveName.normalize("NFKC").toLowerCase() ===
          rawName.normalize("NFKC").toLowerCase(),
    )
  ) {
    createAgentError(
      `${rawName} is already in this lineup. Choose another name or persona.`,
    );
    return;
  }
  const effort = $("create-agent-effort").value;
  createLineup.push({
    payload: {
      engine: engine.id,
      model: model.id,
      effort,
      name: rawName || undefined,
      ...(createUploadedPersona
        ? { persona: createUploadedPersona }
        : { personaId: $("create-agent-persona").value || undefined }),
    },
    effectiveName: rawName || "",
    displayName: rawName || "",
    engineLabel: engine.label,
    modelLabel: model.label,
    effort,
    personaLabel: persona ? persona.filename || persona.id : "",
  });
  // Reset persona/name for easy back-to-back adding while keeping engine/model ready.
  createUploadedPersona = null;
  $("create-agent-persona").value = "";
  $("create-agent-persona").disabled = false;
  $("create-agent-name").value = "";
  $("create-persona-file").value = "";
  updateCreatePersonaFields();
  renderCreateLineup();
  renderCreateEfforts();
};
$("create-form").onsubmit = safely(async (ev) => {
  ev.preventDefault();
  const button = $("create-submit");
  const roundBudget = selectedCreateBudget();
  $("create-rounds").value = String(roundBudget);
  button.disabled = true;
  button.textContent = createLineup.length
    ? `Starting ${createLineup.length} agent${createLineup.length === 1 ? "" : "s"}…`
    : "Creating…";
  try {
    const r = await api("/rooms", {
      title: $("title").value,
      purpose: $("purpose").value,
      roundBudget,
    });
    const lineupCopy = [...createLineup];
    const failures = [];
    for (const item of lineupCopy) {
      try {
        await api(`/rooms/${r.room.id}/participants`, item.payload);
      } catch (e) {
        failures.push(`${item.displayName || item.engineLabel}: ${e.message}`);
      }
    }
    createLineup = [];
    $("create-dialog").close();
    $("create-form").reset();
    location.hash = `room=${r.room.id}`;
    if (failures.length)
      toast(
        `Conversation created, but ${failures.length} agent${failures.length === 1 ? "" : "s"} failed to join: ${failures.join("; ")}`,
      );
    else if (lineupCopy.length)
      toast(
        `${lineupCopy.length} agent${lineupCopy.length === 1 ? "" : "s"} joining (${roundBudget}-round budget). Send a message when ready.`,
      );
  } finally {
    button.disabled = false;
    renderCreateLineup();
  }
});
$("composer").onsubmit = safely(async (ev) => {
  ev.preventDefault();
  if (sending || !roomId || state?.room.archived) return;
  const text = $("message").value;
  if (!text.trim()) return;
  const id = roomId,
    generation = loadGeneration,
    button = $("composer").querySelector("button");
  sending = true;
  button.disabled = true;
  button.textContent = "Sending…";
  try {
    const sent = await api(`/rooms/${id}/human`, { text });
    drafts.delete(id);
    if (roomId === id && generation === loadGeneration) {
      if ($("message").value === text) $("message").value = "";
      addEvent(sent, true);
      void safely(async () => {
        await refresh(id, generation);
        await lobby();
      })();
    }
  } finally {
    sending = false;
    button.textContent = "Send message ↑";
    button.disabled = !!state?.room.archived;
  }
});
$("message").onkeydown = (ev) => {
  if (ev.key === "Enter" && !ev.shiftKey && !ev.altKey && !ev.isComposing) {
    ev.preventDefault();
    $("composer").requestSubmit();
  }
};
$("folder").onclick = safely(() => api(`/rooms/${roomId}/open-folder`, {}));
$("pause-room").onclick = safely(async () => {
  if (pausingRoom || !state || !roomId || state.room.archived) return;
  const button = $("pause-room");
  const isResuming = button.classList.contains("resume-action");
  pausingRoom = true;
  button.disabled = true;
  try {
    const id = roomId,
      generation = loadGeneration;
    await api(`/rooms/${id}/${isResuming ? "resume" : "pause"}`, {});
    await refresh(id, generation);
    await lobby();
    toast(isResuming ? "Chat resumed." : "Chat paused.");
  } finally {
    pausingRoom = false;
    renderState();
  }
});
$("shutdown-room").onclick = safely(async () => {
  if (!state || !roomId) return;
  const button = $("shutdown-room");
  const reopening = !!state.room.archived;
  button.disabled = true;
  try {
    const id = roomId,
      generation = loadGeneration;
    if (reopening) {
      await api(`/rooms/${id}/archive`, { archived: false });
      toast("Conversation reopened.");
    } else {
      const result = await api(`/rooms/${id}/shutdown`, {});
      toast(
        result.archived
          ? "Chat shut down. History is saved."
          : `Managed teammates stopped. ${result.remainingExternal} external session${result.remainingExternal === 1 ? " remains" : "s remain"}. Click Shut down again after they leave to end the chat.`,
      );
    }
    await refresh(id, generation);
    await lobby();
  } finally {
    button.disabled = false;
  }
});
$("copy-invite").onclick = safely(async () => {
  await navigator.clipboard.writeText($("invite").textContent);
  toast("Invitation copied.");
});
$("latest").onclick = () => {
  $("messages").scrollTop = $("messages").scrollHeight;
  $("latest").hidden = true;
};
$("messages").onscroll = () => {
  const b = $("messages");
  if (b.scrollHeight - b.scrollTop - b.clientHeight < 100)
    $("latest").hidden = true;
};
window.addEventListener("hashchange", safely(select));
// Appearance is local to this browser and applies before the first paint.
let theme = "dark";
try {
  const stored =
    localStorage.getItem("council-theme") ||
    localStorage.getItem("converso-theme");
  if (stored === "dark" || stored === "light" || stored === "system")
    theme = stored;
} catch {}
function applyTheme() {
  document.documentElement.dataset.theme =
    theme === "system"
      ? matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : theme;
  $("theme-label").textContent =
    `${theme[0].toUpperCase() + theme.slice(1)} appearance`;
  $("theme").title = `Appearance: ${theme}. Click to switch.`;
  $("theme").setAttribute("aria-label", $("theme").title);
}
applyTheme();
$("theme").onclick = () => {
  theme = ["dark", "light", "system"][
    (["dark", "light", "system"].indexOf(theme) + 1) % 3
  ];
  try {
    localStorage.setItem("council-theme", theme);
  } catch {}
  applyTheme();
};
matchMedia("(prefers-color-scheme: dark)").addEventListener(
  "change",
  applyTheme,
);

let engines = [],
  personas = [],
  missingDefaultsCount = 0,
  editingPersonaId = null,
  confirmDeletePersonaId = null,
  selectedEngine = "codex",
  uploadedPersona = null,
  participantRoom,
  catalogLoading = false;
const personaBody = (s) =>
  s.content
    .replace(/^\uFEFF/, "")
    .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "")
    .trimStart()
    .replace(/^# .+\r?\n+/, "")
    .trim();
const selectedPersona = () =>
  uploadedPersona || personas.find((s) => s.id === $("agent-persona").value);
function participantError(text = "") {
  $("participant-error").textContent = text;
  $("participant-error").hidden = !text;
}
function applyPersonasList(list, missing = missingDefaultsCount) {
  personas = list;
  missingDefaultsCount = missing;
  $("persona-total").textContent = personas.length;
  for (const selectId of ["agent-persona", "create-agent-persona"]) {
    const el = $(selectId);
    const prev = el.value;
    el.replaceChildren(new Option("No persona · a fresh perspective", ""));
    for (const s of personas)
      el.append(new Option(`${s.name}${s.focus ? ` — ${s.focus}` : ""}`, s.id));
    if (prev && personas.some((s) => s.id === prev)) el.value = prev;
  }
  const restoreBtn = $("restore-personas");
  if (restoreBtn) {
    restoreBtn.hidden = !missingDefaultsCount;
    restoreBtn.textContent = `Restore defaults (${missingDefaultsCount})`;
  }
}
async function loadPersonas() {
  const data = await api("/personas");
  applyPersonasList(data.personas || [], data.missingDefaultsCount || 0);
}
function updateParticipantCapacity() {
  const pill = $("participant-capacity");
  if (!pill) return;
  const count = activeAgentCount();
  const max = roomMaxAgents();
  pill.textContent = `${count} / ${max} agents`;
}
function previewPersona() {
  const persona = selectedPersona();
  $("agent-name").disabled = !!persona;
  $("name-note").textContent = persona ? "from this persona" : "optional";
  if (persona) $("agent-name").value = persona.name;
  const name = persona?.name || $("agent-name").value || "A fresh perspective";
  $("preview-name").textContent = name;
  $("preview-avatar").textContent =
    persona?.name?.slice(0, 1) || $("agent-name").value.slice(0, 1) || "?";
  $("preview-focus").textContent =
    persona?.focus ||
    (persona ? "Your custom persona" : "A thoughtful, practical generalist.");
  $("preview-content").textContent = persona
    ? personaBody(persona)
    : "A persona gives your teammate a name, a perspective, and a way of working. It can come from the library or your own Markdown file.";
  $("clear-persona").hidden = !persona;
}
function renderEfforts() {
  const engine = engines.find((e) => e.id === selectedEngine);
  const model = engine?.models.find((m) => m.id === $("agent-model").value);
  $("agent-effort").replaceChildren();
  if (!model?.effortEmbedded)
    $("agent-effort").append(new Option("Model default", ""));
  for (const effort of model?.efforts || [])
    $("agent-effort").append(
      new Option(effort.charAt(0).toUpperCase() + effort.slice(1), effort),
    );
  if (!$("agent-effort").options.length)
    $("agent-effort").append(new Option("Managed by this model", ""));
  $("agent-effort").value = model?.defaultEffort || "";
  $("agent-effort").disabled =
    !model?.efforts.length || !!model?.effortEmbedded;
  $("effort-note").textContent = model?.effortEmbedded
    ? `${engine?.label || "This CLI"} includes the thinking level in the model. Choose another model variant to change it.`
    : model?.efforts.length
      ? "Available levels were looked up from your installed CLI."
      : "This model manages thinking automatically or does not expose separate levels.";
  const full = activeAgentCount() >= roomMaxAgents();
  const blocked =
    catalogLoading ||
    full ||
    !model ||
    !!engine?.error ||
    engine?.auth === "required";
  $("launch-participant").disabled = blocked;
  $("launch-another").disabled =
    blocked || activeAgentCount() + 1 >= roomMaxAgents();
  updateParticipantCapacity();
}
function renderEngines() {
  $("engine-options").replaceChildren();
  for (const e of engines) {
    const button = node(
      "button",
      undefined,
      e.id === selectedEngine ? "selected" : "",
    );
    button.type = "button";
    button.setAttribute("aria-pressed", String(e.id === selectedEngine));
    button.append(
      node("strong", e.label),
      node(
        "small",
        !e.installed
          ? "Not installed"
          : e.auth === "required"
            ? "Sign-in needed"
            : e.error
              ? "Needs attention"
              : `${e.models.length} model${e.models.length === 1 ? "" : "s"}`,
      ),
    );
    button.disabled = !e.installed;
    button.onclick = () => {
      selectedEngine = e.id;
      participantError();
      renderEngines();
    };
    $("engine-options").append(button);
  }
  const engine = engines.find((e) => e.id === selectedEngine);
  $("engine-note").textContent =
    engine?.error ||
    (engine?.auth === "required"
      ? `Sign in to ${engine.label} in a terminal, then click Refresh. The catalog is available, but this CLI is not signed in.`
      : engine
        ? `${engine.version || engine.label} · ${engine.source}${engine.auth === "unknown" ? " · access checked on launch" : " · signed in"}`
        : "No supported engine is available.");
  $("agent-model").replaceChildren();
  for (const m of engine?.models || [])
    $("agent-model").append(
      new Option(
        `${m.label}${m.resolvedModel !== m.id ? ` · ${m.resolvedModel}` : ""}`,
        m.id,
      ),
    );
  const defaultModel = engine?.models.find((m) => m.isDefault);
  if (defaultModel) $("agent-model").value = defaultModel.id;
  renderEfforts();
}
async function loadEngines(refresh = false) {
  catalogLoading = true;
  $("engine-note").textContent = $("create-engine-note").textContent =
    "Discovering installed engines and available models…";
  $("launch-participant").disabled =
    $("launch-another").disabled =
    $("refresh-engines").disabled =
    $("create-add-agent").disabled =
    $("create-refresh-engines").disabled =
      true;
  try {
    engines = (await api("/engines", refresh ? {} : undefined)).engines;
    const pickDefault = (current) => {
      if (engines.find((e) => e.id === current)?.installed) return current;
      return (
        engines.find((e) => e.installed && !e.error && e.auth !== "required") ||
        engines.find((e) => e.installed)
      )?.id;
    };
    selectedEngine = pickDefault(selectedEngine);
    createSelectedEngine = pickDefault(createSelectedEngine);
  } finally {
    catalogLoading = false;
    $("refresh-engines").disabled = $("create-refresh-engines").disabled =
      false;
    renderEngines();
    renderCreateEngines();
  }
}
async function openParticipant(personaId = "") {
  if (activeAgentCount() >= roomMaxAgents()) {
    toast(
      `This conversation already has the maximum of ${roomMaxAgents()} agents.`,
    );
    return;
  }
  participantRoom = roomId;
  $("participant-form").reset();
  uploadedPersona = null;
  $("agent-persona").disabled = false;
  $("agent-persona").value = personaId;
  participantError();
  previewPersona();
  $("participant-dialog").showModal();
  try {
    await loadEngines();
  } catch (e) {
    participantError(e.message);
  }
}
$("add-participant").onclick = $("add-participant-side").onclick = safely(() =>
  openParticipant(),
);
$("close-participant").onclick = $("cancel-participant").onclick = () =>
  $("participant-dialog").close();
$("refresh-engines").onclick = async () => {
  try {
    participantError();
    await loadEngines(true);
  } catch (e) {
    participantError(e.message);
  }
};
$("agent-model").onchange = renderEfforts;
$("agent-persona").onchange = () => {
  uploadedPersona = null;
  $("persona-file").value = "";
  $("agent-name").value = "";
  previewPersona();
};
$("agent-name").oninput = previewPersona;
$("clear-persona").onclick = () => {
  uploadedPersona = null;
  $("agent-persona").value = "";
  $("agent-persona").disabled = false;
  $("agent-name").value = "";
  $("persona-file").value = "";
  previewPersona();
};
$("persona-file").onchange = async () => {
  const file = $("persona-file").files[0];
  if (!file) return;
  try {
    if (file.size > 65536)
      throw new Error("Choose a Markdown persona up to 64 KiB.");
    const persona = await api("/personas/parse", {
      filename: file.name,
      content: await file.text(),
    });
    uploadedPersona = persona;
    $("agent-persona").value = "";
    $("agent-persona").disabled = true;
    participantError();
    previewPersona();
  } catch (e) {
    $("persona-file").value = "";
    participantError(e.message);
  }
};
async function submitParticipant(keepOpen = false) {
  participantError();
  if (activeAgentCount() >= roomMaxAgents()) {
    participantError(
      `This conversation already has the maximum of ${roomMaxAgents()} agents.`,
    );
    return;
  }
  const button = keepOpen ? $("launch-another") : $("launch-participant");
  const idleLabel = button.textContent;
  $("launch-participant").disabled = $("launch-another").disabled = true;
  button.textContent = "Adding teammate…";
  try {
    const p = await api(`/rooms/${participantRoom}/participants`, {
      engine: selectedEngine,
      model: $("agent-model").value,
      effort: $("agent-effort").value,
      name: $("agent-name").value || undefined,
      ...(uploadedPersona
        ? { persona: uploadedPersona }
        : { personaId: $("agent-persona").value || undefined }),
    });
    if (roomId === participantRoom) await refresh(roomId, loadGeneration);
    const fullNow = activeAgentCount() >= roomMaxAgents();
    if (keepOpen && !fullNow) {
      uploadedPersona = null;
      $("agent-persona").value = "";
      $("agent-persona").disabled = false;
      $("agent-name").value = "";
      $("persona-file").value = "";
      previewPersona();
      toast(
        `${p.name} added (${activeAgentCount()} / ${roomMaxAgents()} agents). Pick another teammate.`,
      );
    } else {
      $("participant-dialog").close();
      toast(
        `${p.name} is choosing an opening bid. Send a message when your team is ready.`,
      );
    }
  } catch (e) {
    participantError(e.message);
  } finally {
    button.textContent = idleLabel;
    renderEfforts();
  }
}
$("participant-form").onsubmit = async (ev) => {
  ev.preventDefault();
  await submitParticipant(false);
};
$("launch-another").onclick = () => {
  void submitParticipant(true);
};
function selectedRounds() {
  const n = Math.floor(Number($("round-count").value));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(50, n);
}
function updateContinueLabel(isRunning = false) {
  const n = selectedRounds();
  const unit = n === 1 ? "round" : "rounds";
  $("continue-round").textContent = isRunning
    ? `+ Add ${n} ${unit}`
    : `Continue ${n} ${unit} ↻`;
  for (const btn of document.querySelectorAll(".round-preset"))
    btn.classList.toggle("selected", Number(btn.dataset.rounds) === n);
}
$("round-count").oninput = () => {
  updateContinueLabel($("round-bar").classList.contains("round-running"));
};
$("round-count").onblur = () => {
  $("round-count").value = String(selectedRounds());
  updateContinueLabel($("round-bar").classList.contains("round-running"));
};
for (const btn of document.querySelectorAll(".round-preset")) {
  btn.onclick = () => {
    $("round-count").value = btn.dataset.rounds;
    updateContinueLabel($("round-bar").classList.contains("round-running"));
  };
}
updateContinueLabel(false);
$("continue-round").onclick = safely(async () => {
  if (continuingRoom || !roomId || !state || state.room.archived) return;
  const id = roomId,
    generation = loadGeneration,
    rounds = selectedRounds();
  $("round-count").value = String(rounds);
  continuingRoom = true;
  $("continue-round").disabled = true;
  try {
    const wasRunning = $("round-bar").classList.contains("round-running");
    await api(`/rooms/${id}/continue`, { rounds });
    await refresh(id, generation);
    toast(
      wasRunning
        ? `Added ${rounds} more ${rounds === 1 ? "round" : "rounds"}.`
        : `Running ${rounds} ${rounds === 1 ? "round" : "rounds"}.`,
    );
  } finally {
    continuingRoom = false;
    renderState();
  }
});
function personaEditError(text = "") {
  $("persona-edit-error").textContent = text;
  $("persona-edit-error").hidden = !text;
}
function buildRawFromFields() {
  const name = $("persona-edit-name").value.trim();
  const focus = $("persona-edit-focus").value.trim();
  const body = $("persona-edit-body").value.trim();
  const yamlQuote = (v) =>
    /[:#"'{}[\],&*!?|>%@`]|^\s|\s$/.test(v) ? JSON.stringify(v) : v;
  const front = [
    "---",
    `name: ${yamlQuote(name)}`,
    ...(focus ? [`focus: ${yamlQuote(focus)}`] : []),
    "---",
  ].join("\n");
  return `${front}\n\n# ${name}\n\n${body}\n`;
}
function showLibraryBrowse() {
  editingPersonaId = null;
  confirmDeletePersonaId = null;
  personaEditError();
  $("library-editor").hidden = true;
  $("library-browse").hidden = false;
  renderLibrary();
}
function openPersonaEditor(persona = null) {
  editingPersonaId = persona ? persona.id : null;
  confirmDeletePersonaId = null;
  personaEditError();
  $("persona-edit-raw-toggle").checked = false;
  $("persona-structured-fields").hidden = false;
  $("persona-raw-field").hidden = true;
  $("persona-import-label").hidden = !!persona;
  $("persona-import-file").value = "";
  $("persona-editor-heading").textContent = persona
    ? `Edit ${persona.name}`
    : "Create a new persona";
  $("save-persona").textContent = persona ? "Save changes" : "Create persona";
  $("persona-edit-hint").textContent = persona
    ? `Editing ${persona.id} in your local personas folder (templates stay unchanged).`
    : "Saved as a new .md file in your local personas folder (ignored by git).";
  $("persona-edit-name").value = persona ? persona.name : "";
  $("persona-edit-focus").value = persona?.focus || "";
  $("persona-edit-body").value = persona ? personaBody(persona) : "";
  $("persona-edit-raw").value = persona ? persona.content : "";
  $("library-browse").hidden = true;
  $("library-editor").hidden = false;
  $("persona-edit-name").focus();
}
function renderLibrary() {
  const query = $("persona-search").value.toLowerCase();
  $("library-grid").replaceChildren();
  const matches = personas.filter((s) =>
    `${s.name} ${s.focus || ""} ${s.content}`.toLowerCase().includes(query),
  );
  for (const s of matches) {
    const card = node("article", undefined, "persona-card"),
      top = node("div", undefined, "persona-card-top"),
      name = node("div");
    name.append(node("h3", s.name), node("small", s.id));
    top.append(node("div", s.name[0], "avatar"), name);
    const body = personaBody(s),
      details = node("details");
    details.append(node("summary", "Read the persona"), node("div", body));
    card.append(top);
    if (s.focus) card.append(node("h4", s.focus));
    card.append(node("p", body.split(/\n\s*\n/)[0] || ""), details);
    const actions = node("div", undefined, "persona-card-actions");
    if (confirmDeletePersonaId === s.id) {
      const confirmBtn = node("button", "Confirm delete", "danger");
      confirmBtn.type = "button";
      confirmBtn.onclick = safely(async () => {
        confirmBtn.disabled = true;
        await api(
          `/personas/${encodeURIComponent(s.id)}`,
          undefined,
          true,
          "DELETE",
        );
        confirmDeletePersonaId = null;
        await loadPersonas();
        renderLibrary();
        previewPersona();
        updateCreatePersonaFields();
        toast(`Deleted ${s.name}.`);
      });
      const cancelBtn = node("button", "Keep", "text-button");
      cancelBtn.type = "button";
      cancelBtn.onclick = () => {
        confirmDeletePersonaId = null;
        renderLibrary();
      };
      actions.append(confirmBtn, cancelBtn);
    } else {
      const editBtn = node("button", "Edit");
      editBtn.type = "button";
      editBtn.onclick = () => openPersonaEditor(s);
      const delBtn = node("button", "Delete", "danger");
      delBtn.type = "button";
      delBtn.onclick = () => {
        confirmDeletePersonaId = s.id;
        renderLibrary();
      };
      actions.append(editBtn, delBtn);
    }
    card.append(actions);
    if (
      roomId &&
      !state?.room.archived &&
      activeAgentCount() < roomMaxAgents()
    ) {
      const use = node("button", `Add ${s.name} to this room`, "persona-use");
      use.type = "button";
      use.onclick = safely(async () => {
        $("library-dialog").close();
        await openParticipant(s.id);
      });
      card.append(use);
    }
    $("library-grid").append(card);
  }
  if (!$("library-grid").children.length)
    $("library-grid").append(
      node(
        "p",
        personas.length
          ? "No personas match that search."
          : "Your persona library is empty. Create a new persona or restore defaults.",
        "aside-note",
      ),
    );
}
$("persona-library").onclick = safely(async () => {
  $("persona-search").value = "";
  await loadPersonas();
  showLibraryBrowse();
  $("library-dialog").showModal();
});
$("close-library").onclick = () => $("library-dialog").close();
$("persona-search").oninput = renderLibrary;
$("new-persona").onclick = () => openPersonaEditor(null);
$("back-to-library").onclick = $("cancel-persona-edit").onclick =
  showLibraryBrowse;
$("restore-personas").onclick = safely(async () => {
  const btn = $("restore-personas");
  btn.disabled = true;
  try {
    const res = await api("/personas/restore", {});
    applyPersonasList(res.personas || [], res.missingDefaultsCount || 0);
    renderLibrary();
    toast(
      res.restored?.length
        ? `Restored ${res.restored.length} default persona${res.restored.length === 1 ? "" : "s"}.`
        : "All default personas are already present.",
    );
  } finally {
    btn.disabled = false;
  }
});
$("persona-edit-raw-toggle").onchange = async () => {
  personaEditError();
  const rawMode = $("persona-edit-raw-toggle").checked;
  if (rawMode) {
    if (
      $("persona-edit-name").value.trim() ||
      $("persona-edit-body").value.trim()
    )
      $("persona-edit-raw").value = buildRawFromFields();
    $("persona-structured-fields").hidden = true;
    $("persona-raw-field").hidden = false;
    $("persona-edit-raw").focus();
  } else {
    const raw = $("persona-edit-raw").value;
    if (raw.trim()) {
      try {
        const parsed = await api("/personas/parse", {
          filename: editingPersonaId || "PERSONA.md",
          content: raw,
        });
        $("persona-edit-name").value = parsed.name;
        $("persona-edit-focus").value = parsed.focus || "";
        $("persona-edit-body").value = personaBody(parsed);
      } catch (e) {
        $("persona-edit-raw-toggle").checked = true;
        personaEditError(e.message);
        return;
      }
    }
    $("persona-raw-field").hidden = true;
    $("persona-structured-fields").hidden = false;
  }
};
$("persona-import-file").onchange = async () => {
  const file = $("persona-import-file").files[0];
  if (!file) return;
  try {
    if (file.size > 65536)
      throw new Error("Choose a Markdown persona up to 64 KiB.");
    const content = await file.text();
    const parsed = await api("/personas/parse", {
      filename: file.name,
      content,
    });
    $("persona-edit-name").value = parsed.name;
    $("persona-edit-focus").value = parsed.focus || "";
    $("persona-edit-body").value = personaBody(parsed);
    $("persona-edit-raw").value = parsed.content;
    personaEditError();
  } catch (e) {
    personaEditError(e.message);
  } finally {
    $("persona-import-file").value = "";
  }
};
$("library-editor").onsubmit = async (ev) => {
  ev.preventDefault();
  personaEditError();
  const btn = $("save-persona");
  const prevLabel = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Saving…";
  try {
    const rawMode = $("persona-edit-raw-toggle").checked;
    const payload = rawMode
      ? { content: $("persona-edit-raw").value }
      : {
          name: $("persona-edit-name").value,
          focus: $("persona-edit-focus").value,
          body: $("persona-edit-body").value,
        };
    const saved = editingPersonaId
      ? await api(
          `/personas/${encodeURIComponent(editingPersonaId)}`,
          payload,
          true,
          "PUT",
        )
      : await api("/personas", payload);
    const wasEdit = !!editingPersonaId;
    await loadPersonas();
    previewPersona();
    updateCreatePersonaFields();
    showLibraryBrowse();
    toast(wasEdit ? `Saved ${saved.name}.` : `Added ${saved.name} to library.`);
  } catch (e) {
    personaEditError(e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = prevLabel;
  }
};
setInterval(renderStick, 1000);
setInterval(() => {
  lobby().catch(() => {});
  if (roomId && stream && stream.readyState !== EventSource.OPEN)
    refresh(roomId, loadGeneration).catch(() => {});
}, 10000);
safely(async () => {
  token = (await api("/bootstrap")).token;
  await loadPersonas();
  await select();
})();
