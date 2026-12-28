import { folderLine } from "./channel-team.js";

// The terminal panel: a Council-started member's own CLI screen, shown from
// its seat's terminal stream (terminal-contract.md in the project folder).
// Terminal output is terminal data. It goes to xterm only, never into the
// page as HTML, and never into messages, records or logs.

// Proven on macOS (Chromium, desktop and 390 px emulation). Lines marked
// "PLATFORM CHECK" can only be confirmed on Windows, Linux or a real phone;
// the handoff lists them.
export const LIMITS = { minCols: 2, maxCols: 240, minRows: 2, maxRows: 100, inputBytes: 16 * 1024, silenceMs: 45000, liveScreens: 4, scrollback: 200 };

const whole = (n, fallback) => (Number.isFinite(n) ? Math.floor(n) : fallback);
export const clampGeometry = (cols, rows) => ({
  cols: Math.min(LIMITS.maxCols, Math.max(LIMITS.minCols, whole(cols, 80))),
  rows: Math.min(LIMITS.maxRows, Math.max(LIMITS.minRows, whole(rows, 24))),
});

// Input pieces of at most `limit` UTF-8 bytes, never split inside a character.
const utf8Size = (ch) => { const c = ch.codePointAt(0); return c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; };
export function splitUtf8(text, limit = LIMITS.inputBytes) {
  const pieces = [];
  let piece = "", size = 0;
  for (const ch of text) {
    const n = utf8Size(ch);
    if (size + n > limit && piece) { pieces.push(piece); piece = ""; size = 0; }
    piece += ch; size += n;
  }
  if (piece) pieces.push(piece);
  return pieces;
}

// Frames from an NDJSON byte stream. A new reader per connection drops any
// partial frame left by a disconnect.
export function createLineReader(onFrame) {
  const decoder = new TextDecoder();
  let rest = "";
  return (bytes) => {
    rest += decoder.decode(bytes, { stream: true });
    for (let i; (i = rest.indexOf("\n")) >= 0; ) {
      const line = rest.slice(0, i).trim();
      rest = rest.slice(i + 1);
      if (line) onFrame(JSON.parse(line));
    }
  };
}

// Output and resize share one sequence. A checkpoint covers everything
// through its seq, and each later change must be exactly the next one.
// Frames are drawn in order, each after the last has finished. Output that
// arrives while a draw is under way joins one write, so a long replay is a few
// writes rather than one per frame (background tabs run timers slowly).
export function createDrawQueue(draw, onError) {
  let chain = Promise.resolve(), open = null, generation = 0;
  return {
    push(frame) {
      if (frame.type === "output" && open) { open.data += frame.data; return; }
      const item = { ...frame }, gen = generation;
      open = frame.type === "output" ? item : null;
      chain = chain.then(() => {
        if (open === item) open = null;
        if (gen === generation) return draw(item);
      }).catch(onError);
    },
    // A new stream: what the old one queued isn't drawn, but a draw under way finishes first.
    restart() { generation += 1; open = null; },
  };
}

export function createSequencer() {
  let seq = null;
  return {
    accept(frame) {
      if (frame.type === "checkpoint") { seq = frame.seq; return "replace"; }
      if (frame.type !== "output" && frame.type !== "resize") return "control";
      if (seq === null || frame.seq !== seq + 1) return "gap";
      seq = frame.seq;
      return "apply";
    },
    get seq() { return seq; },
  };
}

// The writer's input and resize requests, one at a time and in order, since
// the server takes only the exact next order. Keys typed while a request is
// out join the next one. Any failure gives up the lease and drops what's
// queued, so nothing is sent twice or late.
// Plain text may share a write; a chunk with a control key (Enter, Esc, an arrow,
// Ctrl+…) is sent on its own, so a CLI never reads "text\r" as pasted text.
const CONTROL = /[\u0000-\u001f\u007f]/;
export const mergeable = (a, b) => !CONTROL.test(a) && !CONTROL.test(b);

export function createInputQueue({ post, onLost }) {
  let lease = null, ops = [], busy = false;
  async function pump() {
    if (busy) return;
    busy = true;
    try {
      while (lease && ops.length) {
        const current = lease, op = ops[0];
        let body;
        if (op.kind === "input") {
          const [piece] = splitUtf8(op.data);
          op.data = op.data.slice(piece.length);
          if (!op.data) ops.shift();
          body = { data: piece };
        } else {
          ops.shift();
          body = { cols: op.cols, rows: op.rows };
        }
        try {
          await post(op.kind, { leaseId: current.leaseId, order: current.order, ...body });
          if (lease === current) current.order += 1;
        } catch (error) {
          if (lease === current) { lease = null; ops = []; onLost(error); }
        }
      }
    } finally {
      busy = false;
    }
  }
  return {
    setLease(next) { lease = next ? { leaseId: next.leaseId, order: next.nextOrder ?? 1 } : null; ops = []; },
    get writer() { return lease !== null; },
    type(data) {
      if (!lease || !data) return false;
      // A request in flight has already left the queue, so merging into the
      // last queued one keeps the order. Only plain text is merged.
      const last = ops.at(-1);
      if (last?.kind === "input" && mergeable(last.data, data)) last.data += data;
      else ops.push({ kind: "input", data });
      void pump();
      return true;
    },
    resize(cols, rows) {
      if (!lease) return false;
      const last = ops.at(-1);
      if (last?.kind === "resize") Object.assign(last, { cols, rows });
      else ops.push({ kind: "resize", cols, rows });
      void pump();
      return true;
    },
  };
}

// What the panel says about a member's terminal, after the spec's panel states.
export function terminalView({ name, status, exitCode, phase, connection, writer, held, closedByYou }) {
  const halted = ["stopping", "stopped", "finished"].includes(phase);
  let state, note;
  if (connection === "lost") [state, note] = ["Browser disconnected", "Showing the last output, which may be out of date. Typing is off until the panel reconnects."];
  else if (status === "unknown") [state, note] = ["Needs attention", "Council lost track of this session after a restart or crash. It checks or confirms the exit before anything replaces it."];
  else if (status === "exited" && closedByYou) [state, note] = ["Closed by you", "You closed this session. The last output is below. Start again on its card starts a new one."];
  else if (status === "exited") [state, note] = ["Session exited", `${exitCode == null ? "The session ended" : `Exit code ${exitCode}`}. The last output is below. Council never restarts it by itself; Start again on its card starts a new one.`];
  else if (status === "closing") [state, note] = ["Closing", "Council is closing this session."];
  else if (halted) [state, note] = [phase === "finished" ? "Project ended" : "Stopped for now", "Typing is off, so no work starts outside a work period."];
  else if (connection !== "live") [state, note] = ["Connecting", ""];
  else if (status === "starting") [state, note] = ["Starting", "You can type, for login or trust prompts, but the member isn't ready yet."];
  else [state, note] = ["Running", "Connected. This doesn't say whether it's busy or idle."];
  const canType = connection === "live" && ["starting", "running"].includes(status) && !halted;
  const typing = !canType ? "" : writer ? `Typing here goes to ${name}'s CLI. Ctrl+] leaves the terminal.` : held ? "Another browser view is typing here." : `Type in the terminal to control ${name}'s CLI. Ctrl+] leaves it.`;
  return { state, note, canType, typing, takeOver: canType && !writer && held };
}

// A seat started again (Start again, Continue) has a new launch. A view whose
// session ended follows it; a live or reconnecting one is left to its stream.
export function followsLaunch(session, terminal) {
  return !!session?.launchId && !!terminal?.launchId && terminal.launchId !== session.launchId && ["ended", "closed"].includes(session.connection);
}

// What a keystroke does. Keys typed while this view's own claim is out wait
// for it, even after the lease frame for that claim arrives; otherwise a key
// is never kept for later.
export function keyAction({ writer, claiming, canType, othersHold }) {
  if (writer) return "send";
  if (claiming) return "buffer";
  if (!canType || othersHold) return "drop";
  return "claim";
}

// Keys for screens without them. Arrows follow the CLI's cursor-key mode.
// PLATFORM CHECK (Windows): ConPTY should pass these through unchanged, and turn
// Ctrl+C (\x03) from the on-screen keys into an interrupt for the CLI.
export function keySequence(key, applicationCursor) {
  const arrow = { up: "A", down: "B", right: "C", left: "D" }[key];
  if (arrow) return (applicationCursor ? "\x1bO" : "\x1b[") + arrow;
  return { escape: "\x1b", tab: "\t" }[key] ?? "";
}
// The arrow a plain keydown is, or null.
export function arrowKey({ key, altKey, ctrlKey, metaKey, shiftKey }) {
  if (altKey || ctrlKey || metaKey || shiftKey) return null;
  return { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" }[key] ?? null;
}
export function ctrlChar(ch) {
  if (ch === " ") return "\x00";
  if (ch === "?") return "\x7f";
  const code = ch.toUpperCase().charCodeAt(0);
  return ch.length === 1 && code >= 64 && code <= 95 ? String.fromCharCode(code - 64) : ch;
}

const problemText = (code, seatTerminal) => {
  if (code === "no_terminal") return seatTerminal?.status === "exited" ? "This session has ended, and its last screen wasn't kept after Council restarted." : seatTerminal?.status === "unknown" ? "Council lost track of this session. It checks or confirms the exit before anything replaces it." : "No terminal is available for this member.";
  if (code === "not_owned") return "This member runs in its own window, so Council can't show its terminal.";
  if (code === "browser_required") return "Terminals open only in the Council page of this browser.";
  return null;
};
const lostText = (error) => {
  if (!error?.status || error.status >= 500) return "Some typing may not have reached the CLI. Check the screen before typing again.";
  if (error.code === "not_working") return "Typing is off while the project isn't working.";
  if (error.code === "exited") return "The session has exited.";
  if (error.code === "too_large") return "That was too much to send at once.";
  return "Control was lost. Type again to take it back if no one else has it.";
};
const reasonText = { takeover: "Another browser view took control.", disconnect: "Control ended when the connection dropped.", detach: "Control ended when this view detached.", stopped: "Typing stopped because the project stopped.", closed: "The session was closed.", exited: "The session has exited." };

const THEME = { background: "#0d0f12", foreground: "#e6e6e6", cursor: "#e6e6e6", selectionBackground: "#3a4a63", black: "#1c1f24", red: "#ff6b6b", green: "#6bcb77", yellow: "#e6c07b", blue: "#6ea8fe", magenta: "#c792ea", cyan: "#5fd4d4", white: "#e6e6e6", brightBlack: "#5c6370", brightRed: "#ff8787", brightGreen: "#8ee29b", brightYellow: "#f0d58a", brightBlue: "#94c0ff", brightMagenta: "#d7aefb", brightCyan: "#89e8e8", brightWhite: "#ffffff" };
const FONT = 'Menlo, "SF Mono", Consolas, "DejaVu Sans Mono", "Liberation Mono", monospace';
// PLATFORM CHECK (Windows, Linux): falls back to Consolas, or DejaVu Sans Mono /
// Liberation Mono; confirm equal cell widths and that bold doesn't widen cells.

// xterm's own stylesheet hides its measuring and input helpers; it's same-origin, so the page's policy allows it.
function loadXtermStyles() {
  if (document.querySelector('link[href="/vendor/xterm.css"]')) return Promise.resolve();
  const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/vendor/xterm.css" });
  const loaded = new Promise((resolve) => { link.onload = link.onerror = resolve; });
  document.head.append(link);
  return loaded;
}

// Which terminal Show terminals opens: the last one shown, else the lead's, else the first.
export function defaultTerminalSeat(seats, { last, leadSeatId } = {}) {
  const shown = seats.filter((s) => s.terminal && !s.retiredAt);
  return (shown.find((s) => s.id === last) || shown.find((s) => s.id === leadSeatId) || shown[0])?.id ?? null;
}

export function createTerminalUI({ api, fetchRaw, node, getState, getChannelId, confirmAction, toast, layout, loadXterm = () => Promise.all([import("/vendor/xterm.mjs"), import("/vendor/addon-fit.mjs"), import("/vendor/addon-unicode11.mjs"), loadXtermStyles()]) }) {
  const $ = (id) => document.getElementById(id);
  const holder = document.createElement("div");
  holder.innerHTML = `
  <div id="terminal-splitter" class="terminal-splitter" role="separator" aria-orientation="vertical" aria-label="Resize the terminal panel" tabindex="0" hidden></div>
  <section id="channel-terminal" class="channel-terminal" aria-label="Member terminal" hidden>
    <header class="terminal-head">
      <button type="button" id="terminal-back" class="terminal-back" hidden>Back to channel</button>
      <div class="terminal-who"><span id="terminal-project" class="terminal-project"></span><label for="terminal-member" class="terminal-switch">Terminal</label><select id="terminal-member"></select></div>
      <div class="terminal-actions"><button type="button" id="terminal-expand">Expand</button><button type="button" id="terminal-close-session">Close session</button><button type="button" id="terminal-hide">Hide terminal</button></div>
    </header>
    <small id="terminal-folder" class="terminal-folder"></small>
    <div class="terminal-status" role="status"><strong id="terminal-state"></strong> <span id="terminal-note"></span></div>
    <div class="terminal-typing"><span id="terminal-typing"></span><button type="button" id="terminal-take" hidden>Take control</button></div>
    <p id="terminal-notice" class="terminal-notice" role="alert" hidden></p>
    <p id="terminal-earlier" class="terminal-earlier" hidden>Earlier output unavailable</p>
    <div id="terminal-screens" class="terminal-screens"></div>
    <div class="terminal-foot"><button type="button" id="terminal-latest" hidden>Latest output</button></div>
    <div id="terminal-keys" class="terminal-keys" role="group" aria-label="Terminal keys"><button type="button" data-key="escape">Esc</button><button type="button" data-key="tab">Tab</button><button type="button" data-key="left" aria-label="Left arrow">←</button><button type="button" data-key="up" aria-label="Up arrow">↑</button><button type="button" data-key="down" aria-label="Down arrow">↓</button><button type="button" data-key="right" aria-label="Right arrow">→</button><button type="button" data-key="ctrl" aria-pressed="false">Ctrl</button></div>
  </section>`;
  layout.querySelector(".channel-feed").after(...holder.children);
  const panel = $("channel-terminal"), screens = $("terminal-screens");
  const narrow = window.matchMedia("(max-width: 760px)");
  const sessions = new Map(); // seatId → one attached screen
  const seen = new Map(); // seatId → output seq last seen
  let selected = null, channelId = null, xterm = null, styleSheet = null, ctrlArmed = false;

  // xterm writes its theme and cell sizes into <style> elements, which the
  // page's style-src 'self' blocks. A constructed stylesheet isn't blocked,
  // so their text is mirrored into one.
  function mirrorStyles() {
    styleSheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, styleSheet];
    const sync = () => styleSheet.replaceSync([...screens.querySelectorAll("style")].map((s) => s.textContent).join("\n"));
    new MutationObserver(sync).observe(screens, { subtree: true, childList: true, characterData: true });
  }

  const seatOf = (seatId) => getState()?.seats?.find((s) => s.id === seatId);
  const label = (seat) => seat?.displayName || seat?.name || "this member";
  const base = (seatId) => `/channels/${channelId}/seats/${seatId}/terminal`;
  const phase = () => {
    const c = getState()?.channel || {};
    return c.endedAt != null ? "finished" : c.stoppedAt != null ? "stopped" : c.stoppingAt != null ? "stopping" : "working";
  };
  const viewOf = (s) => terminalView({ name: label(seatOf(s.seatId)), status: s.status, exitCode: s.exitCode, phase: phase(), connection: s.connection, writer: s.queue.writer, held: s.held, closedByYou: s.closedByYou });

  async function session(seatId) {
    if (sessions.has(seatId)) return sessions.get(seatId);
    if (!xterm) {
      const [{ Terminal }, { FitAddon }, { Unicode11Addon }] = await loadXterm();
      xterm = { Terminal, FitAddon, Unicode11Addon };
      mirrorStyles();
    }
    if (sessions.has(seatId)) return sessions.get(seatId);
    const el = node("div", undefined, "terminal-screen");
    el.hidden = true;
    screens.append(el);
    const term = new xterm.Terminal({ fontFamily: FONT, fontSize: 13, scrollback: LIMITS.scrollback, cols: 80, rows: 24, theme: THEME, cursorBlink: false, allowProposedApi: true });
    // Character widths must match the server's screen model (COB-27): Unicode 11
    // counts emoji as two cells, as the CLI's own terminal does. The unicode API
    // is a proposed one, hence allowProposedApi.
    term.loadAddon(new xterm.Unicode11Addon());
    term.unicode.activeVersion = "11";
    const fit = new xterm.FitAddon();
    term.loadAddon(fit);
    term.open(el);
    const s = { seatId, el, term, fit, status: seatOf(seatId)?.terminal?.status || "starting", exitCode: null, connection: "connecting", held: false, buffer: [], claiming: false, retries: 0, notice: "", truncated: false, seq: createSequencer() };
    s.draws = createDrawQueue((frame) => draw(s, frame), () => reconnect(s, 0));
    s.queue = createInputQueue({
      post: (kind, body) => api(`${base(seatId)}/${kind}`, { attachmentId: s.attachmentId, ...body }),
      onLost: (error) => {
        s.notice = lostText(error);
        if (!error?.status || error.status >= 500) reconnect(s, 0);
        update();
      },
    });
    term.onData((data) => type(s, data));
    term.onBinary((data) => type(s, data));
    term.onScroll(() => s === sessions.get(selected) && updateLatest(s));
    term.onWriteParsed(() => s === sessions.get(selected) && updateLatest(s));
    term.attachCustomKeyEventHandler((e) => {
      // PLATFORM CHECK (Windows, Linux, non-US layouts): Ctrl+] arrives as this keydown,
      // and the browser or desktop doesn't take it first.
      if (e.type === "keydown" && e.ctrlKey && (e.key === "]" || e.code === "BracketRight")) {
        e.preventDefault();
        $("terminal-member").focus();
        return false;
      }
      return true;
    });
    sessions.set(seatId, s);
    // Keep a few screens attached; the oldest unseen one lets go.
    for (const [id, old] of sessions) if (sessions.size > LIMITS.liveScreens && id !== seatId && id !== selected) dispose(old);
    void connect(s);
    return s;
  }

  async function connect(s) {
    clearTimeout(s.retryTimer); clearTimeout(s.watchdog);
    s.abort?.abort();
    const ctrl = new AbortController();
    s.abort = ctrl;
    s.attachmentId = null; s.held = false; s.queue.setLease(null); s.buffer = [];
    s.seq = createSequencer(); s.draws.restart();
    if (s.connection !== "lost") s.connection = "connecting";
    update();
    let response;
    try {
      response = await fetchRaw(base(s.seatId), { signal: ctrl.signal, headers: { Accept: "application/x-ndjson" } });
    } catch {
      if (!ctrl.signal.aborted) reconnect(s);
      return;
    }
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      s.connection = "closed";
      s.notice = problemText(body.code, seatOf(s.seatId)?.terminal) || body.error || `Couldn't open the terminal (${response.status}).`;
      update();
      return;
    }
    const push = createLineReader((frame) => frameIn(s, frame));
    const reader = response.body.getReader();
    const watch = () => { clearTimeout(s.watchdog); s.watchdog = setTimeout(() => reconnect(s, 0), LIMITS.silenceMs); };
    watch();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        watch();
        push(value);
      }
    } catch {
      // Aborted, dropped, or a frame that didn't parse: reconnect below.
    }
    clearTimeout(s.watchdog);
    if (ctrl.signal.aborted) return;
    if (s.status === "exited") { s.connection = "ended"; update(); return; }
    reconnect(s);
  }

  function reconnect(s, delay) {
    if (!sessions.has(s.seatId)) return;
    s.abort?.abort();
    clearTimeout(s.retryTimer); clearTimeout(s.watchdog);
    s.connection = "lost";
    s.queue.setLease(null);
    s.buffer = [];
    update();
    const wait = delay ?? Math.min(10000, 1000 * 2 ** s.retries++);
    s.retryTimer = setTimeout(() => void connect(s), wait);
  }

  function frameIn(s, frame) {
    if (frame.type === "ping") return;
    if (frame.type === "attached") {
      Object.assign(s, { attachmentId: frame.attachmentId, launchId: frame.launchId, status: frame.status, connection: "live", retries: 0 });
      update();
      return;
    }
    if (frame.type === "lease") {
      const was = s.queue.writer;
      // held covers any viewer; this view only cares whether another one holds it.
      s.held = !!frame.held && !frame.writer;
      if (!frame.writer && was) {
        s.queue.setLease(null);
        // The state line already says when the session exited or was closed.
        s.notice = ["exited", "closed"].includes(frame.reason) ? "" : reasonText[frame.reason] || "Control ended.";
        if (frame.reason === "closed") s.closedByYou = true;
      }
      update();
      return;
    }
    if (frame.type === "exit") {
      Object.assign(s, { status: "exited", exitCode: frame.exitCode ?? null });
      s.queue.setLease(null);
      update();
      return;
    }
    const step = s.seq.accept(frame);
    if (step === "gap") { reconnect(s, 0); return; }
    if (step === "control") return;
    s.draws.push(frame);
  }

  function draw(s, frame) {
    const { term } = s;
    if (frame.type === "resize") { term.resize(frame.cols, frame.rows); return; }
    if (frame.type === "checkpoint") {
      s.truncated = !!frame.truncated;
      term.reset();
      term.resize(frame.cols, frame.rows);
      if (s === sessions.get(selected)) update();
    }
    return new Promise((resolve) => term.write(frame.data, resolve));
  }

  function type(s, data) {
    if (ctrlArmed && data.length === 1) { data = ctrlChar(data); setCtrl(false); }
    const action = keyAction({ writer: s.queue.writer, claiming: s.claiming, canType: viewOf(s).canType, othersHold: s.held });
    if (action === "send") s.queue.type(data);
    else if (action === "buffer") s.buffer.push(data);
    else if (action === "claim") { s.buffer.push(data); void claim(s, false); }
  }

  async function claim(s, takeover) {
    if (!s.attachmentId) return;
    s.claiming = true; s.notice = "";
    update();
    try {
      const lease = await api(`${base(s.seatId)}/claim`, { attachmentId: s.attachmentId, ...(takeover ? { takeover: true } : {}) });
      s.queue.setLease(lease);
      s.held = false;
      fitWriter(s);
      // Each key as xterm gave it, in order: the queue keeps control keys apart.
      const typed = s.buffer;
      s.buffer = [];
      for (const chunk of typed) s.queue.type(chunk);
    } catch (error) {
      s.buffer = [];
      s.notice = error.code === "lease_held" ? "Another browser view is typing here. Use Take control to type instead." : lostText(error);
    } finally {
      s.claiming = false;
      update();
    }
  }

  // The writer sizes the CLI to its panel; everyone else shows the CLI's size.
  function fitWriter(s) {
    if (!s.queue.writer || s.el.hidden) return;
    const dims = s.fit.proposeDimensions();
    if (!dims || !Number.isFinite(dims.cols)) return;
    const { cols, rows } = clampGeometry(dims.cols, dims.rows);
    if (cols !== s.term.cols || rows !== s.term.rows) s.queue.resize(cols, rows);
  }
  let fitTimer;
  new ResizeObserver(() => { clearTimeout(fitTimer); fitTimer = setTimeout(() => { const s = sessions.get(selected); if (s) fitWriter(s); }, 150); }).observe(screens);
  // PLATFORM CHECK (real phones): the full view shrinks to what the on-screen
  // keyboard leaves; desktop emulation has no on-screen keyboard to prove it with.
  window.visualViewport?.addEventListener("resize", () => {
    layout.style.setProperty("--terminal-viewport", `${window.visualViewport.height}px`);
    layout.style.setProperty("--terminal-top", `${window.visualViewport.offsetTop}px`);
  });

  function updateLatest(s) {
    const b = s.term.buffer.active;
    $("terminal-latest").hidden = b.viewportY >= b.baseY;
  }

  function dispose(s) {
    sessions.delete(s.seatId);
    clearTimeout(s.retryTimer); clearTimeout(s.watchdog);
    s.abort?.abort();
    if (s.attachmentId) api(`${base(s.seatId)}/detach`, { attachmentId: s.attachmentId }).catch(() => {});
    s.term.dispose();
    s.el.remove();
  }

  function setCtrl(on) {
    ctrlArmed = on;
    panel.querySelector('[data-key="ctrl"]').setAttribute("aria-pressed", String(on));
  }

  const terminalSeats = () => (getState()?.seats || []).filter((s) => s.terminal && !s.retiredAt);
  const unseen = (seat) => seat.terminal?.outputSeq > (seen.get(seat.id) ?? seat.terminal.outputSeq);
  // An open session's own frames are newer than the last snapshot.
  const live = (seat) => sessions.get(seat.id)?.status || seat.terminal.status;
  const statusWord = { starting: "starting", running: "running", closing: "closing", exited: "exited", unknown: "needs attention" };

  function update() {
    if (panel.hidden) return;
    const s = sessions.get(selected), seat = seatOf(selected), state = getState();
    $("terminal-project").textContent = state?.channel?.title || "";
    const options = terminalSeats().map((t) => {
      const o = new Option(`${unseen(t) && t.id !== selected ? "• " : ""}${label(t)} · ${t.engine || "agent"} · ${t.model || "default model"} · ${statusWord[live(t)] || live(t)}`, t.id);
      return o;
    });
    if (seat && !options.some((o) => o.value === selected)) options.unshift(new Option(label(seat), selected));
    const select = $("terminal-member");
    // Relabel in place so a focused list keeps its place; rebuild only when the members change.
    const same = select.options.length === options.length && options.every((o, i) => select.options[i].value === o.value);
    if (same) options.forEach((o, i) => { if (select.options[i].text !== o.text) select.options[i].text = o.text; });
    else if (document.activeElement !== select) select.replaceChildren(...options);
    if (document.activeElement !== select) select.value = selected;
    $("terminal-folder").textContent = seat ? folderLine(seat) : "";
    if (!s) return;
    const view = viewOf(s);
    $("terminal-state").textContent = view.state;
    $("terminal-note").textContent = view.note;
    $("terminal-typing").textContent = view.typing;
    $("terminal-take").hidden = !view.takeOver;
    $("terminal-notice").hidden = !s.notice;
    $("terminal-notice").textContent = s.notice;
    $("terminal-earlier").hidden = !s.truncated;
    $("terminal-close-session").hidden = !["starting", "running", "closing"].includes(s.status) || phase() === "finished";
    s.el.classList.toggle("is-writer", s.queue.writer);
    s.el.classList.toggle("is-stale", s.connection === "lost");
    for (const other of sessions.values()) other.el.hidden = other !== s;
    updateLatest(s);
    if (seat?.terminal) seen.set(selected, seat.terminal.outputSeq);
  }

  // Expanded by the Human on a wide screen; a narrow screen is always the full view.
  let userExpanded = false;
  let lastShown = null; // for Show terminals
  narrow.addEventListener("change", () => { if (!panel.hidden) setExpanded(narrow.matches || userExpanded); });
  function setExpanded(on) {
    layout.classList.toggle("terminal-expanded", on);
    $("terminal-expand").hidden = on;
    $("terminal-back").hidden = !on;
    $("terminal-splitter").hidden = on || narrow.matches;
  }

  // focus: false opens it as a view change only (after Start). On a narrow
  // screen that would cover the page, so an automatic open waits for a click.
  async function open(seatId, { focus = true } = {}) {
    if (!focus && narrow.matches) return;
    if (getChannelId() !== channelId) hide({ quiet: true });
    channelId = getChannelId();
    selected = lastShown = seatId;
    panel.hidden = false;
    syncShow();
    layout.classList.add("has-terminal");
    setExpanded(narrow.matches || layout.classList.contains("terminal-expanded"));
    const saved = Number(localStorage.getItem("council.terminal-width"));
    if (saved) layout.style.setProperty("--terminal-width", `${saved}px`);
    update();
    const s = await session(seatId);
    if (selected !== seatId) return;
    update();
    s.term.refresh(0, s.term.rows - 1);
    // Keys belong to the terminal, not the member list: arrows there would switch members.
    if (focus) s.term.focus();
  }

  function hide({ quiet } = {}) {
    for (const s of [...sessions.values()]) dispose(s);
    const wasOpen = !panel.hidden;
    panel.hidden = true;
    $("terminal-splitter").hidden = true;
    layout.classList.remove("has-terminal", "terminal-expanded");
    selected = null;
    userExpanded = false;
    syncShow();
    if (wasOpen && !quiet && !localStorage.getItem("council.terminal-hide-noted")) {
      localStorage.setItem("council.terminal-hide-noted", "1");
      toast("Terminal hidden. The member keeps running and can keep using model quota.");
    }
  }

  $("terminal-member").onchange = () => void open($("terminal-member").value);
  // Arrows on the member list go to the shown terminal. Alt+Down still opens the list.
  $("terminal-member").onkeydown = (e) => {
    const key = arrowKey(e), s = sessions.get(selected);
    if (!key || !s) return;
    e.preventDefault();
    s.term.focus();
    type(s, keySequence(key, s.term.modes.applicationCursorKeysMode));
  };
  $("terminal-hide").onclick = () => hide();
  $("terminal-expand").onclick = () => { userExpanded = true; setExpanded(true); };
  $("terminal-back").onclick = () => { if (narrow.matches) hide(); else { userExpanded = false; setExpanded(false); } };
  $("terminal-take").onclick = () => { const s = sessions.get(selected); if (s) void claim(s, true); };
  $("terminal-latest").onclick = () => sessions.get(selected)?.term.scrollToBottom();
  $("terminal-close-session").onclick = () => closeSession(selected);
  // Also offered in Edit team, for a member whose terminal isn't showing.
  function closeSession(seatId) {
    const s = sessions.get(seatId), seat = seatOf(seatId);
    if (!s?.launchId && !seat?.terminal?.launchId) return;
    const launchId = s?.launchId || seat.terminal.launchId, url = `/channels/${getChannelId()}/seats/${seatId}/terminal/close`;
    confirmAction(`Close ${label(seat)}'s session?`, "This ends the member's CLI process. Its tasks stay assigned to it, and its past messages stay in the channel. Anything it hasn't saved is lost.", async () => {
      await api(url, { launchId });
      if (s) { s.closedByYou = true; update(); }
      toast(`Closing ${seat ? `${label(seat)}'s` : "the"} session.`);
    }, { label: "Close session" });
  }
  for (const button of panel.querySelectorAll("#terminal-keys button")) {
    // The terminal keeps focus, so a phone's keyboard stays up.
    button.onpointerdown = (e) => e.preventDefault();
    button.onclick = () => {
      const s = sessions.get(selected);
      if (!s) return;
      if (button.dataset.key === "ctrl") { setCtrl(!ctrlArmed); return; }
      type(s, keySequence(button.dataset.key, s.term.modes.applicationCursorKeysMode));
    };
  }
  const splitter = $("terminal-splitter");
  const setWidth = (px) => {
    const max = layout.getBoundingClientRect().width - 340 - (layout.querySelector(".channel-team")?.getBoundingClientRect().width || 0);
    const width = Math.round(Math.max(320, Math.min(px, max)));
    layout.style.setProperty("--terminal-width", `${width}px`);
    splitter.setAttribute("aria-valuenow", String(width));
    localStorage.setItem("council.terminal-width", String(width));
  };
  splitter.onpointerdown = (e) => {
    splitter.setPointerCapture(e.pointerId);
    const right = panel.getBoundingClientRect().right;
    splitter.onpointermove = (m) => setWidth(right - m.clientX);
    splitter.onpointerup = () => { splitter.onpointermove = null; };
  };
  splitter.onkeydown = (e) => {
    const step = e.key === "ArrowLeft" ? 24 : e.key === "ArrowRight" ? -24 : 0;
    if (!step) return;
    e.preventDefault();
    setWidth(panel.getBoundingClientRect().width + step);
  };

  // Open terminal, for a team card. A quiet dot marks new output.
  function button(seat) {
    const b = node("button", `Open terminal${unseen(seat) && seat.id !== selected ? " •" : ""}`);
    b.type = "button";
    b.setAttribute("aria-label", `Open ${label(seat)}'s terminal${unseen(seat) ? " (new output)" : ""}`);
    b.onclick = () => void open(seat.id);
    return b;
  }

  function follow() {
    for (const s of sessions.values()) {
      const terminal = seatOf(s.seatId)?.terminal;
      if (!followsLaunch(s, terminal)) continue;
      Object.assign(s, { status: terminal.status, exitCode: null, closedByYou: false, notice: "", truncated: false, retries: 0 });
      void connect(s);
    }
  }

  function render() {
    if (!panel.hidden && getChannelId() !== channelId) { hide({ quiet: true }); return; }
    follow();
    for (const seat of terminalSeats()) if (!seen.has(seat.id)) seen.set(seat.id, seat.terminal.outputSeq ?? 0);
    update();
    syncShow();
  }

  // Show terminals, in the channel header: there whenever a member has a terminal
  // and the panel is closed, so a hidden terminal is easy to bring back.
  function syncShow() {
    const show = document.getElementById("channel-show-terminal");
    if (show) show.hidden = !panel.hidden || !terminalSeats().length;
  }
  function showDefault() {
    const state = getState();
    const seatId = defaultTerminalSeat(state?.seats || [], { last: lastShown, leadSeatId: state?.channel?.leadSeatId });
    if (seatId) void open(seatId);
  }

  return { open, hide, render, button, showDefault, closeSession };
}
