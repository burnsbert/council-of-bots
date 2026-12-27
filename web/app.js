import { createChannelUI } from "./channels.js";
import { createFolderPicker } from "./folder-picker.js";
import { readList } from "./markdown-lists.js";
import { bareUrl, safeHref } from "./markdown-links.js";
import { roundProgress } from "./round-progress.js";
import { createReadReceipts } from "./read-receipts.js";
import { archivedFilter, loadSearchOptions, saveSearchOption, splitArchived } from "./archived-filter.js";
import { roomEndedBanner, roomHeaderButton, roomListStatus, roomMenuItems, roomReadOnly, roomStatusText } from "./room-lifecycle.js";
const readReceipts = createReadReceipts();
const $ = (id) => document.getElementById(id);

// Covers dialogs created after startup too. A backdrop click targets the
// dialog itself, as does a click in its padding. Ignore drags from inside.
function backdropDialog(event) {
  const dialog = event.target;
  if (!(dialog instanceof HTMLDialogElement) || !dialog.open) return null;
  const { left, right, top, bottom } = dialog.getBoundingClientRect();
  return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom ? dialog : null;
}
let backdropStart = null;
document.addEventListener("pointerdown", (event) => {
  backdropStart = event.button === 0 ? backdropDialog(event) : null;
}, true);
document.addEventListener("click", (event) => {
  const dialog = backdropStart;
  backdropStart = null;
  if (!dialog || dialog !== backdropDialog(event)) return;
  // Match Escape, including cancel handlers that protect an in-flight operation.
  if (dialog.requestClose) dialog.requestClose();
  else if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
}, true);
const escapeRegExp = (text) =>
  String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const node = (tag, text, cls) => {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (cls) el.className = cls;
  return el;
};

const AGENT_TONES = [
  "tone-amber",
  "tone-blue",
  "tone-emerald",
  "tone-violet",
  "tone-coral",
  "tone-teal",
];
function agentTone(name) {
  const s = String(name || "")
    .trim()
    .toLowerCase();
  if (!s) return "";
  let hash = 0;
  for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) | 0;
  return AGENT_TONES[Math.abs(hash) % AGENT_TONES.length];
}

function appendLink(parent, raw, label = raw, fallback = raw) {
  const href = safeHref(raw);
  if (!href) return parent.append(document.createTextNode(fallback));
  const link = node("a", label);
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  if (href.startsWith("file:")) {
    link.title = href;
    link.onclick = safely(async (event) => {
      event.preventDefault();
      const channelId = new URLSearchParams(location.hash.slice(1)).get("channel");
      await api("/open-chat-file", { url: href, channelId, roomId });
    });
  }
  parent.append(link);
}

// Agents often put a URL in backticks or on its own line in a code block.
function codeWithLinks(text) {
  const code = node("code");
  let last = 0;
  for (const match of text.matchAll(/(?:https?|file):\/\/[^\s<>"\x60]+/gi)) {
    const url = bareUrl(match[0]);
    code.append(text.slice(last, match.index));
    appendLink(code, url);
    last = match.index + url.length;
  }
  code.append(text.slice(last));
  return code;
}

function appendInlineMarkdown(parent, text) {
  const tokenRe =
    /(`[^`\n]+`|\*\*[^*\n]+?\*\*|(?<![\p{L}\p{N}_])__(?!\s)[^_\n]+?(?<!\s)__(?![\p{L}\p{N}_])|~~[^~\n]+?~~|\*[^*\n]+?\*|(?<![\p{L}\p{N}_])_(?!\s)[^_\n]+?(?<!\s)_(?![\p{L}\p{N}_])|\[[^\]\n]+\]\((?:[^()\s]|\([^()\s]*\))+\)|(?:https?|file):\/\/[^\s<>"\x60]+)/giu;
  let last = 0;
  let match;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > last)
      parent.append(document.createTextNode(text.slice(last, match.index)));
    const tok = match[0];
    if (tok.startsWith("`") && tok.endsWith("`")) {
      parent.append(codeWithLinks(tok.slice(1, -1)));
    } else if (
      (tok.startsWith("**") && tok.endsWith("**")) ||
      (tok.startsWith("__") && tok.endsWith("__"))
    ) {
      const strong = node("strong");
      appendInlineMarkdown(strong, tok.slice(2, -2));
      parent.append(strong);
    } else if (tok.startsWith("~~") && tok.endsWith("~~")) {
      const del = node("del");
      appendInlineMarkdown(del, tok.slice(2, -2));
      parent.append(del);
    } else if (
      (tok.startsWith("*") && tok.endsWith("*")) ||
      (tok.startsWith("_") && tok.endsWith("_"))
    ) {
      const em = node("em");
      appendInlineMarkdown(em, tok.slice(1, -1));
      parent.append(em);
    } else if (tok.startsWith("[")) {
      const mid = tok.indexOf("](");
      const label = tok.slice(1, mid);
      appendLink(parent, tok.slice(mid + 2, -1), label, tok);
    } else {
      const url = bareUrl(tok);
      appendLink(parent, url);
      if (url.length < tok.length) parent.append(document.createTextNode(tok.slice(url.length)));
    }
    last = match.index + tok.length;
  }
  if (last < text.length)
    parent.append(document.createTextNode(text.slice(last)));
}

function appendLinesWithBreaks(parent, lines) {
  lines.forEach((line, idx) => {
    if (idx > 0) parent.append(document.createElement("br"));
    appendInlineMarkdown(parent, line);
  });
}

function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

function isTableSeparator(line) {
  const cells = splitTableRow(line);
  return cells.length >= 2 && cells.every((c) => /^:?-{3,}:?$/.test(c.trim()));
}

function renderMarkdown(source) {
  const frag = document.createDocumentFragment();
  const lines = String(source ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = line.match(/^```([^\s`]*)\s*$/);
    if (fence) {
      const lang = fence[1] || "";
      const codeLines = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const codeText = codeLines.join("\n");
      const wrap = node("div", undefined, "md-code-block");
      const head = node("div", undefined, "md-code-head");
      head.append(node("span", lang || "code"));
      const copyBtn = node("button", "Copy", "md-code-copy");
      copyBtn.type = "button";
      copyBtn.onclick = async () => {
        try {
          await navigator.clipboard.writeText(codeText);
          copyBtn.textContent = "Copied";
          setTimeout(() => (copyBtn.textContent = "Copy"), 1500);
        } catch {
          toast("Could not copy code block.");
        }
      };
      head.append(copyBtn);
      const pre = node("pre");
      pre.append(codeWithLinks(codeText));
      wrap.append(head, pre);
      frag.append(wrap);
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) {
      frag.append(document.createElement("hr"));
      i++;
      continue;
    }

    // Heading
    const heading = line.match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (heading) {
      const h = node(`h${heading[1].length}`);
      appendInlineMarkdown(h, heading[2]);
      frag.append(h);
      i++;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      const bq = node("blockquote");
      bq.append(renderMarkdown(quoteLines.join("\n")));
      frag.append(bq);
      continue;
    }

    // Markdown table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      const wrap = node("div", undefined, "md-table-wrap");
      const table = node("table");
      const thead = node("thead");
      const trh = node("tr");
      for (const h of headers) {
        const th = node("th");
        appendInlineMarkdown(th, h);
        trh.append(th);
      }
      thead.append(trh);
      table.append(thead);
      if (rows.length) {
        const tbody = node("tbody");
        for (const r of rows) {
          const tr = node("tr");
          headers.forEach((_, idx) => {
            const td = node("td");
            appendInlineMarkdown(td, r[idx] || "");
            tr.append(td);
          });
          tbody.append(tr);
        }
        table.append(tbody);
      }
      wrap.append(table);
      frag.append(wrap);
      continue;
    }

    // List: numbered or bulleted, with what is indented under each item nested in it
    const list = readList(lines, i);
    if (list) {
      const el = node(list.ordered ? "ol" : "ul");
      if (list.ordered && list.start !== 1) el.start = list.start;
      for (const item of list.items) {
        const li = node("li");
        appendInlineMarkdown(li, item.text);
        if (item.body.some((l) => l.trim())) li.append(renderMarkdown(item.body.join("\n")));
        el.append(li);
      }
      frag.append(el);
      i = list.next;
      continue;
    }

    // Paragraph
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^\s*(?:[-*_]\s*){3,}$/.test(lines[i])
    ) {
      if (
        lines[i].includes("|") &&
        i + 1 < lines.length &&
        isTableSeparator(lines[i + 1])
      )
        break;
      paraLines.push(lines[i]);
      i++;
    }
    const p = node("p");
    appendLinesWithBreaks(p, paraLines);
    frag.append(p);
  }
  return frag;
}

let token,
  roomId,
  stream,
  state,
  roomsCache = [],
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
  const needsToken =
    isMutation ||
    path.startsWith("/team-plans/") ||
    path.startsWith("/channels") ||
    path.startsWith("/name-lists") ||
    path === "/server-status" ||
    path.startsWith("/folders") ||
    path === "/settings";
  const r = await fetch("/api" + path, {
    method: httpMethod,
    headers: needsToken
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
  if (r.status === 401 && needsToken && retry) {
    token = (await api("/bootstrap")).token;
    return api(path, body, false, httpMethod);
  }
  if (r.status === 404 && httpMethod === "GET" && path === "/personas") {
    legacyPersonaApi = true;
    return api(path, body, retry, httpMethod);
  }
  // The status lets a caller tell a version conflict (409) from other failures.
  if (!r.ok) throw Object.assign(new Error(data?.error || r.statusText), { status: r.status, code: data?.code });
  if (!validJson) throw new Error("Unexpected non-JSON response");
  if (data.souls && !data.personas) data.personas = data.souls;
  return data;
}

function toast(text) {
  $("toast").textContent = text;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 5000);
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

// =========================================================
// LAYOUT PERSISTENCE (INSPECTOR, TABS)
// =========================================================
function setInspectorCollapsed(collapsed) {
  $("room-layout").classList.toggle("inspector-collapsed", collapsed);
  const btn = $("toggle-inspector");
  if (btn) {
    btn.classList.toggle("active", !collapsed);
    btn.setAttribute("aria-pressed", String(!collapsed));
  }
  try {
    localStorage.setItem("council-inspector-collapsed", collapsed ? "1" : "0");
  } catch {}
}

try {
  localStorage.removeItem("council-rail-collapsed");
  if (localStorage.getItem("council-inspector-collapsed") === "1")
    setInspectorCollapsed(true);
} catch {}

$("toggle-inspector").onclick = () =>
  setInspectorCollapsed(
    !$("room-layout").classList.contains("inspector-collapsed"),
  );

function setInspectorTab(tabName) {
  for (const tab of document.querySelectorAll(".inspector-tab")) {
    const active = tab.dataset.tab === tabName;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  }
  for (const panel of document.querySelectorAll(".inspector-panel")) {
    const active = panel.dataset.panel === tabName;
    panel.hidden = !active;
    panel.classList.toggle("active", active);
  }
}

for (const tab of document.querySelectorAll(".inspector-tab")) {
  tab.onclick = () => setInspectorTab(tab.dataset.tab);
}

$("purpose-toggle").onclick = () => {
  const banner = $("room-purpose-banner");
  if (!state?.room?.purpose) return;
  banner.hidden = !banner.hidden;
};

// =========================================================
// SIDEBAR ROOM LIST & FILTER
// =========================================================
let lobbyGeneration = 0,
  searchTimer,
  roomsTotal = 0,
  renderedQuery = "",
  pendingRoomDeletion = null,
  deletingRoom = false;
// The wheel on each conversation row opens its actions, like a work channel's.
let menuRoom = null,
  renamingRoom = null;
const roomMenu = $("room-actions-menu");
const closeRoomMenu = () => roomMenu.hidePopover();
roomMenu.addEventListener("toggle", () => {
  for (const button of document.querySelectorAll(".conversation-gear"))
    button.setAttribute(
      "aria-expanded",
      String(
        roomMenu.matches(":popover-open") &&
          button.dataset.roomId === menuRoom?.id,
      ),
    );
});
roomMenu.addEventListener("keydown", (event) => {
  const buttons = [...roomMenu.querySelectorAll("button:not(:disabled)")];
  const index = buttons.indexOf(document.activeElement);
  if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
    event.preventDefault();
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) %
            buttons.length;
    buttons[next]?.focus();
  } else if (event.key === "Escape") {
    event.preventDefault();
    closeRoomMenu();
    document
      .querySelector(`.conversation-gear[data-room-id="${menuRoom?.id}"]`)
      ?.focus();
  } else if (event.key === "Tab") closeRoomMenu();
});
function openRoomMenu(r, button) {
  if (roomMenu.matches(":popover-open") && menuRoom?.id === r.id) {
    closeRoomMenu();
    return;
  }
  closeRoomMenu();
  menuRoom = r;
  const items = roomMenuItems(r);
  $("room-menu-end").hidden = items.end.hidden;
  $("room-menu-reopen").hidden = items.reopen.hidden;
  $("room-menu-archive").hidden = items.archive.hidden;
  $("room-menu-archive").textContent = items.archive.label;
  $("room-menu-delete").disabled = r.activeCount > 0;
  $("room-menu-delete").title =
    r.activeCount > 0 ? "End this conversation before deleting it" : "";
  roomMenu.showPopover();
  const box = button.getBoundingClientRect();
  roomMenu.style.left = `${Math.max(8, Math.min(box.left, innerWidth - roomMenu.offsetWidth - 8))}px`;
  roomMenu.style.top = `${Math.max(8, Math.min(box.bottom + 4, innerHeight - roomMenu.offsetHeight - 8))}px`;
  $("room-menu-rename").focus();
}
$("room-menu-rename").onclick = () => {
  renamingRoom = menuRoom;
  closeRoomMenu();
  $("room-title-input").value = renamingRoom.title;
  $("room-title-error").hidden = true;
  $("room-title-dialog").showModal();
  $("room-title-input").select();
};
$("room-title-cancel").onclick = () => $("room-title-dialog").close();
$("room-title-form").onsubmit = async (event) => {
  event.preventDefault();
  const r = renamingRoom;
  if (!r) return;
  const button = $("room-title-form").querySelector("button[type=submit]");
  button.disabled = true;
  $("room-title-error").hidden = true;
  try {
    await api(`/rooms/${r.id}/rename`, {
      title: $("room-title-input").value,
    });
    $("room-title-dialog").close();
    if (r.id === roomId) await refresh(r.id, loadGeneration);
    await lobby();
    toast("Conversation renamed.");
  } catch (e) {
    $("room-title-error").textContent = e.message;
    $("room-title-error").hidden = false;
  } finally {
    button.disabled = false;
  }
};
$("room-menu-end").onclick = safely(async () => {
  const r = menuRoom;
  closeRoomMenu();
  if (r) await endRoom(r);
});
$("room-menu-reopen").onclick = safely(async () => {
  const r = menuRoom;
  closeRoomMenu();
  if (r) await reopenRoom(r);
});
$("room-menu-archive").onclick = safely(async () => {
  const r = menuRoom;
  closeRoomMenu();
  if (r) await archiveRoom(r);
});
$("room-menu-delete").onclick = () => {
  const r = menuRoom;
  closeRoomMenu();
  pendingRoomDeletion = r;
  $("delete-room-name").textContent = r.title;
  $("delete-room-error").hidden = true;
  $("delete-room-dialog").showModal();
};

function renderRoomList() {
  const rooms = roomsCache;
  const query = renderedQuery;
  const filtered = archivedFilter(rooms, { includeArchived: $("search-include-archived").checked });
  $("room-total").textContent = query
    ? `${filtered.length} / ${roomsTotal}`
    : filtered.length;
  $("room-search-status").textContent = query
    ? `${filtered.length} matching conversations`
    : `${filtered.length} conversations`;
  const list = $("room-list");
  list.replaceChildren();
  if (!rooms.length) {
    list.append(
      node(
        "p",
        query
          ? $("search-match-contents").checked
            ? "No conversations match. Try a title or a word from the discussion."
            : "No conversations match. Try a title or a word from the brief, or turn on Match contents."
          : "No conversations yet. Click New conversation above to start.",
        "rail-empty",
      ),
    );
    return;
  }
  if (!filtered.length) {
    list.append(node("p", query ? "No matching conversations." : "All conversations are archived. Tick Include archived to see them.", "rail-empty"));
    return;
  }
  const { open: activeRooms, archived: archivedRooms } = splitArchived(filtered);

  const appendRoom = (r) => {
    const cls = [
      "room-link",
      r.id === roomId ? "active" : "",
      r.archived ? "is-archived" : r.activeCount ? "has-active" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const link = node("a", undefined, cls);
    link.href = `#room=${r.id}`;
    link.title = r.title;
    const body = node("div", undefined, "room-link-body");
    body.append(
      node("strong", r.title),
      node("small", roomListStatus(r, r.activeCount)),
    );
    link.append(node("span", "", "room-link-dot"), body);
    const row = node("div", undefined, "conversation-row");
    const gear = node("button", "\u2699", "conversation-gear");
    gear.type = "button";
    gear.dataset.roomId = r.id;
    gear.title = `Actions for ${r.title}`;
    gear.setAttribute("aria-label", `Actions for ${r.title}`);
    gear.setAttribute("aria-haspopup", "menu");
    gear.setAttribute("aria-controls", "room-actions-menu");
    gear.setAttribute(
      "aria-expanded",
      String(roomMenu.matches(":popover-open") && menuRoom?.id === r.id),
    );
    gear.onclick = () => openRoomMenu(r, gear);
    gear.onkeydown = (event) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        openRoomMenu(r, gear);
      }
    };
    row.append(link, gear);
    list.append(row);
  };

  for (const r of activeRooms) appendRoom(r);
  if (archivedRooms.length) {
    list.append(node("div", "Archived", "room-group-label"));
    for (const r of archivedRooms) appendRoom(r);
  }
}

async function lobby() {
  const generation = ++lobbyGeneration;
  const query = $("room-search").value.trim();
  const suffix = query ? `?q=${encodeURIComponent(query)}${$("search-match-contents").checked ? "" : "&contents=0"}` : "";
  const [{ rooms, total = rooms.length }, channelResult] = await Promise.all([
    api(`/rooms${suffix}`),
    api(`/channels${suffix}`),
  ]);
  if (generation !== lobbyGeneration || query !== $("room-search").value.trim())
    return;
  roomsCache = rooms;
  roomsTotal = total;
  renderedQuery = query;
  renderRoomList();
  channelUI.renderList(channelResult.channels, query, $("search-include-archived").checked);
  void refreshServerStatus();
}
// The two options under the search box stick between visits.
const searchOptions = { "search-include-archived": "includeArchived", "search-match-contents": "matchContents" };
{
  const saved = loadSearchOptions(localStorage);
  for (const [id, name] of Object.entries(searchOptions)) $(id).checked = saved[name];
}
for (const [id, name] of Object.entries(searchOptions))
  $(id).addEventListener("change", () => {
    saveSearchOption(localStorage, name, $(id).checked);
    ++lobbyGeneration;
    clearTimeout(searchTimer);
    void safely(lobby)();
  });
$("room-search").addEventListener("input", () => {
  ++lobbyGeneration;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void safely(lobby)(), 150);
});
$("room-search").addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    $("room-search").value = "";
    clearTimeout(searchTimer);
    void safely(lobby)();
  } else if (e.key === "Enter") {
    e.preventDefault();
    if (renderedQuery === $("room-search").value.trim())
      (
        $("room-list").querySelector(".room-link") ||
        $("channel-list").querySelector(".room-link")
      )?.click();
  }
});
document.addEventListener("keydown", (e) => {
  if (
    (e.ctrlKey || e.metaKey) &&
    e.key.toLowerCase() === "k" &&
    !document.querySelector("dialog[open]")
  ) {
    e.preventDefault();

    $("room-search").focus();
    $("room-search").select();
  }
});
$("cancel-delete-room").onclick = () => $("delete-room-dialog").close();
$("delete-room-dialog").addEventListener("cancel", (e) => {
  if (deletingRoom) e.preventDefault();
});
async function forgetConversation(id) {
  drafts.delete(id);
  if (roomId === id) {
    roomId = null;
    history.replaceState(null, "", location.pathname + location.search);
    await select();
  } else await lobby();
}
$("confirm-delete-room").onclick = async () => {
  if (!pendingRoomDeletion || deletingRoom) return;
  const target = pendingRoomDeletion;
  deletingRoom = true;
  $("confirm-delete-room").disabled = $("cancel-delete-room").disabled = true;
  $("delete-room-error").hidden = true;
  try {
    const result = await api(`/rooms/${target.id}`, undefined, true, "DELETE");
    $("delete-room-dialog").close();
    await forgetConversation(target.id);
    $("room-search").focus();
    toast(
      result.cleanupPending
        ? "Conversation deleted. Some local files could not be removed; they remain in a .deleted- folder in the rooms directory."
        : "Conversation deleted.",
    );
  } catch (e) {
    $("delete-room-error").textContent = e.message;
    $("delete-room-error").hidden = false;
  } finally {
    deletingRoom = false;
    $("confirm-delete-room").disabled = $("cancel-delete-room").disabled =
      false;
  }
};

// =========================================================
// ROOM STATE RENDERING
// =========================================================
const DEFAULT_MAX_AGENTS = 6;
const DEFAULT_ROUND_BUDGET = 5;
const activeAgentCount = () =>
  (state?.members || []).filter((m) => !m.leftAt).length;
const roomMaxAgents = () => state?.maxAgents || DEFAULT_MAX_AGENTS;

function autoSizeComposer() {
  const ta = $("message");
  ta.style.height = "auto";
  const needed = Math.max(28, ta.scrollHeight);
  ta.style.height = Math.min(200, needed) + "px";
  ta.style.overflowY = needed > 200 ? "auto" : "hidden";
}
$("message").addEventListener("input", autoSizeComposer);

// Platform-aware shortcut hint labels
{
  const isMac = /Mac|iPhone|iPad/i.test(
    navigator.platform || navigator.userAgent || "",
  );
  if ($("new-room-kbd")) $("new-room-kbd").textContent = isMac ? "⌥N" : "Alt+N";
  if ($("new-channel-kbd"))
    $("new-channel-kbd").textContent = isMac ? "⌥W" : "Alt+W";
  if ($("room-search"))
    $("room-search").placeholder = isMac ? "Search… (⌘K)" : "Search… (Ctrl+K)";
}

function renderState() {
  if (!state) return;
  document.title = `${state.room.title} · Council of Bots`;
  $("room-title").textContent = state.room.title;
  const purpose = (state.room.purpose || "").trim();
  $("room-purpose").textContent = purpose;
  $("purpose-toggle").classList.toggle("is-empty", !purpose);
  $("room-purpose-full").textContent = purpose;
  if (!purpose) $("room-purpose-banner").hidden = true;

  const endBtn = $("shutdown-room"),
    header = roomHeaderButton(state.room),
    banner = roomEndedBanner(state.room);
  endBtn.textContent = header.label;
  endBtn.classList.toggle("danger", header.danger);
  endBtn.title = header.title;
  $("room-ended-banner").hidden = banner.hidden;
  $("room-ended-banner").textContent = banner.text;
  // Nothing can be sent, run or added while it is ended or archived.
  const closed = roomReadOnly(state.room);
  document.querySelector("#room .dock").hidden = closed;
  $("add-participant").hidden = $("add-participant-side").hidden = closed;

  const active = state.members.filter((m) => !m.leftAt);
  const maxAgents = roomMaxAgents();
  const roomFull = active.length >= maxAgents;
  $("member-count").textContent = `${active.length}/${maxAgents}`;
  $("inspector-badge").textContent = `${active.length}/${maxAgents}`;

  const previousOpen = $("members").querySelector(".previous-sessions")?.open;
  $("members").replaceChildren();

  const human = node("div", undefined, "person human");
  human.append(node("div", "Y", "avatar"));
  const hd = node("div", undefined, "person-info");
  const hHead = node("div", undefined, "person-head");
  hHead.append(node("strong", "You"));
  hd.append(hHead, node("small", "Human · leading the table"));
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
    const av = node(
      "div",
      m.name.slice(0, 1).toUpperCase(),
      `avatar ${agentTone(m.name)}`,
    );
    p.append(av);
    const d = node("div", undefined, "person-info");
    const managed = state.participants?.find((p) => p.id === m.id);
    const head = node("div", undefined, "person-head");
    head.append(node("strong", m.name));
    if (managed) {
      const label = managed.status === "idle" ? "Ready" : managed.status;
      const stateCls =
        managed.status === "idle"
          ? "state-ready"
          : managed.status === "paused"
            ? "state-paused"
            : managed.status === "error"
              ? "state-error"
              : "";
      head.append(node("span", label, `session-state ${stateCls}`.trim()));
    }
    d.append(head);

    const effortInModel =
      managed?.effort &&
      new RegExp(`[-_(\\s]${escapeRegExp(managed.effort)}\\)?$`, "i").test(
        m.model,
      );
    const runtimeLine = `${m.engine} · ${m.model}${
      managed?.effort && !effortInModel
        ? ` · ${formatEffortLabel(managed.effort)}`
        : ""
    }${m.leftAt ? " · left" : ""}`;
    d.append(node("small", runtimeLine));

    const persona = m.persona ?? m.soul;
    if (m.temperament || persona) {
      const tags = node("div", undefined, "person-tags");
      if (m.temperament)
        tags.append(node("span", m.temperament.name, "mini-tag"));
      if (persona) {
        const pname = persona.subtitle || persona.filename;
        if (pname) tags.append(node("span", pname, "mini-tag"));
      }
      d.append(tags);
    }

    if (managed?.error) d.append(node("small", managed.error, "session-error"));
    if (managed && !["stopped", "error"].includes(managed.status)) {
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
    !roomReadOnly(state.room) &&
    (rounds.paused || (!managed.length && !!paused.length));
  const pauseBtn = $("pause-room");
  pauseBtn.textContent = canResume ? "Resume" : "Pause";
  pauseBtn.classList.toggle("resume-action", canResume);
  pauseBtn.disabled =
    pausingRoom || !!roomReadOnly(state.room) || (!active.length && !paused.length);
  pauseBtn.title = roomReadOnly(state.room)
    ? "Reopen this conversation to pause or resume"
    : canResume
      ? "Resume the chat and paused teammates"
      : active.length
        ? "Pause all teammates and suspend the chat"
        : "Add a teammate to pause the chat";

  const isRunning = !!rounds.active;
  const progress = roundProgress(state);
  $("round-overview").dataset.tone = progress.tone;
  for (const [id, text] of Object.entries({
    "round-headline": progress.title,
    "round-phase": progress.phase,
    "round-activity": progress.detail,
    "round-completed": `${progress.completed} / ${progress.total} complete`,
  })) {
    if ($(id).textContent !== text) $(id).textContent = text;
  }
  $("round-progress").max = progress.total;
  $("round-progress").value = progress.completed;
  $("round-progress").setAttribute(
    "aria-valuetext",
    `${progress.completed} of ${progress.total} rounds complete`,
  );
  const isExhausted =
    !roomReadOnly(state.room) && !isRunning && !!active.length && !!rounds.exhausted;
  const roundBar = $("round-bar");
  roundBar.classList.toggle("round-running", !roomReadOnly(state.room) && isRunning);
  // Stopped until the person clicks Resume or Continue (or sends a message).
  const isWaiting =
    canResume || (isExhausted && rounds.summary?.status !== "pending");
  roundBar.classList.toggle("round-paused", canResume);
  roundBar.classList.toggle("round-waiting", isWaiting);
  $("resume-round").disabled = pauseBtn.disabled;

  if (roomReadOnly(state.room))
    $("round-status").textContent = roomStatusText(state.room);
  else if (canResume)
    $("round-status").textContent =
      "Paused — nothing happens until you resume.";
  else if (rounds.phase === "preparing") {
    const pending = (rounds.preparation || []).filter(
      (p) => p.status === "pending",
    );
    const prepMinutes = state.room.maxPrepMinutes || 3;
    const researchingNames = (rounds.researching || []).map((p) => p.name);
    $("round-status").textContent =
      `Preparing: ${pending.map((p) => p.name).join(", ")} (up to ${prepMinutes}m)${
        researchingNames.length
          ? ` · researching: ${researchingNames.join(", ")}`
          : ""
      }`;
  } else if (rounds.phase === "researching") {
    $("round-status").textContent =
      `Researching: ${(rounds.researching || []).map((p) => p.name).join(", ")}`;
  } else if (isRunning) {
    const progress =
      rounds.total > 1
        ? `Round ${Math.min(rounds.completed + 1, rounds.total)} of ${rounds.total} · `
        : "";
    const pendingCount = rounds.pendingBids?.length || 0;
    $("round-status").textContent =
      rounds.phase === "bidding"
        ? `${progress}Waiting for ${pendingCount} bid${pendingCount === 1 ? "" : "s"}`
        : `${progress}${state.members.find((m) => m.id === rounds.currentMemberId)?.name || "Next agent"}'s turn`;
  } else if (rounds.summary?.status === "pending") {
    $("round-status").textContent =
      `${rounds.summary.name} is writing the wrap-up summary`;
  } else if (isExhausted) {
    $("round-status").textContent =
      rounds.summary?.status === "complete"
        ? "Resolution reached — challenge it, expand on it, or continue."
        : `${
      rounds.stoppedEarly === "quiet"
        ? `Your turn — everyone passed after ${rounds.completed} of ${rounds.total} rounds.`
        : rounds.total > 1
          ? `Your turn — all ${rounds.total} rounds are done.`
          : "Your turn — the round is done."
    } Continue for more, or send a message.`;
  } else {
    const budget = state.room.roundBudget || DEFAULT_ROUND_BUDGET;
    const budgetLabel = `${budget}-round budget`;
    $("round-status").textContent =
      rounds.phase === "bidding" && active.length
        ? `${budgetLabel} · Collecting opening bids…`
        : rounds.phase === "ready" && active.length
          ? `${budgetLabel} · Opening bids ready. Send a prompt or continue.`
          : `${budgetLabel} · Add teammates or send a prompt to begin.`;
  }

  // Turn Order & Bids Inspector Section
  const details = $("round-details");
  details.replaceChildren();
  if (rounds.order?.length) {
    details.append(
      node(
        "strong",
        rounds.phase === "speaking" ? "Turn order" : "Last round order",
        "round-subheading",
      ),
    );
    const order = node("ol", undefined, "bid-order");
    rounds.order.forEach((b, idx) => {
      const isUpNow =
        rounds.phase === "speaking" && b.memberId === rounds.currentMemberId;
      const isDone = b.done && rounds.phase === "speaking";
      const li = node(
        "li",
        undefined,
        isUpNow ? "up-now" : isDone ? "done" : "",
      );
      li.title = `Eagerness ${b.value} + arrival bonus ${b.bonus} = ${b.score}`;
      li.append(
        node("span", isDone ? "✓" : String(idx + 1), "bid-rank"),
        node(
          "span",
          `${b.name || "Departed agent"}${isUpNow ? " · typing" : ""}`,
          "bid-name",
        ),
        node("span", String(b.score), "bid-score"),
      );
      order.append(li);
    });
    details.append(order);
  }

  details.append(node("strong", "Next round bids", "round-subheading"));
  if (!rounds.eligibleCount) {
    details.append(
      node(
        "p",
        rounds.paused
          ? "Paused · bidding resumes when continued."
          : "No active agents yet.",
        "aside-note",
      ),
    );
  } else {
    for (const b of rounds.bids || []) {
      const row = node("div", undefined, "bid-row");
      row.title = `Eagerness ${b.value} + arrival bonus ${b.bonus} = ${b.score}`;
      row.append(
        node("span", b.name || "Agent"),
        node("span", `${b.value}+${b.bonus} = ${b.score}`, "bid-score"),
      );
      details.append(row);
    }
    const pendingPrep = (rounds.preparation || []).filter(
      (p) => p.status === "pending",
    );
    const researching = rounds.researching || [];
    if (pendingPrep.length)
      details.append(
        node(
          "p",
          `Preparing: ${pendingPrep.map((p) => p.name).join(", ")}`,
          "aside-note",
        ),
      );
    if (researching.length)
      details.append(
        node(
          "p",
          `Researching: ${researching.map((w) => `${w.name} (${w.topic})`).join(", ")}`,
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
              `After this round: ${after.map((m) => m.name).join(", ")}`,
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
    } else if (
      !pendingPrep.length &&
      !researching.length &&
      (rounds.bids?.length || 0) >= rounds.eligibleCount
    ) {
      details.append(node("p", "All bids received.", "aside-note"));
    }
  }

  const canContinue =
    !!rounds.eligibleCount && !roomReadOnly(state.room) && !rounds.paused;
  $("continue-round").disabled = continuingRoom || !canContinue;
  $("round-count").disabled = continuingRoom || !canContinue;
  for (const btn of document.querySelectorAll(".round-preset"))
    btn.disabled = continuingRoom || !canContinue;
  updateContinueLabel(isRunning);

  const addDisabled = !!roomReadOnly(state.room) || roomFull;
  $("add-participant").disabled = $("add-participant-side").disabled =
    addDisabled;
  $("add-participant").title = $("add-participant-side").title = roomReadOnly(state.room)
    ? "Reopen this conversation to add teammates"
    : roomFull
      ? `Maximum of ${maxAgents} agents reached. Stop a teammate to add another.`
      : `Add a teammate (${active.length} of ${maxAgents} agents)`;
  $("add-participant-side").textContent = roomFull ? "Full" : "+ Add";
  updateParticipantCapacity();

  $("message").disabled = !!roomReadOnly(state.room);
  $("message").placeholder = roomReadOnly(state.room)
    ? "Reopen this conversation to send messages."
    : "Message your council…";
  $("composer").querySelector('button[type="submit"]').disabled =
    sending || !!roomReadOnly(state.room);

  // Artifacts Tab
  $("artifact-count").textContent = state.artifacts.length;
  $("artifacts").replaceChildren();
  for (const a of state.artifacts) {
    const attachment = state.attachments?.find((file) => file.path === a.path);
    const link = node("a", undefined, "artifact");
    link.href = `/api/rooms/${roomId}/artifact/view?path=${encodeURIComponent(a.path)}`;
    link.target = "_blank";
    link.rel = "noopener";
    const attachmentTag =
      attachment?.kind === "research"
        ? " · research"
        : attachment
          ? " · attachment"
          : "";
    link.append(
      node("strong", attachment?.name || a.path),
      node(
        "small",
        `v${a.version} · ${a.size < 1024 ? a.size + " B" : Math.ceil(a.size / 1024) + " KB"}${attachmentTag}${state.leases.some((l) => l.path === a.path) ? " · editing" : ""}`,
      ),
    );
    $("artifacts").append(link);
  }
  if (!state.artifacts.length)
    $("artifacts").append(
      node(
        "p",
        "No shared files yet. Attachments, research notes, and files published by agents appear here.",
        "aside-note",
      ),
    );
  for (const l of state.leases.filter(
    (l) => !state.artifacts.some((a) => a.path === l.path),
  ))
    $("artifacts").append(node("p", `${l.path} · being created`, "aside-note"));

  $("invite").textContent =
    `Join Council of Bots conversation ${roomId}. Read the context, then help with: ${state.room.purpose || state.room.title}`;

  renderEmptyRoomIfNeeded();
}

function renderStick() {
  if (!state) return;
  const s = state.stick;
  const left = s
    ? Math.max(0, Math.ceil((s.expiresAt - Date.now()) / 1000))
    : 0;
  const el = $("stick");
  if (s && left) {
    const holder =
      state.members.find((m) => m.id === s.memberId)?.name || "An agent";
    el.textContent = `· ${holder} typing (${left}s)`;
    el.classList.add("held");
  } else {
    el.textContent = "";
    el.classList.remove("held");
  }
}

function renderEmptyRoomIfNeeded() {
  const box = $("messages");
  if (!state || events.size > 0) return;
  const existing = box.querySelector(".empty-chat");
  if (existing) existing.remove();
  const active = activeAgentCount();
  const maxAgents = roomMaxAgents();
  const budget = state.room.roundBudget || DEFAULT_ROUND_BUDGET;
  const empty = node("div", undefined, "empty-chat");
  empty.append(
    node("strong", active ? "Your council is ready." : "The table is open."),
    node(
      "p",
      active
        ? `${active} teammate${active === 1 ? "" : "s"} seated · ${budget}-round budget. Send your opening prompt below to kick off the discussion.`
        : `Add up to ${maxAgents} local AI agents—or connect an existing MCP session—then send a prompt below.`,
    ),
  );
  if (!roomReadOnly(state.room)) {
    const actions = node("div", undefined, "empty-chat-actions");
    if (active < maxAgents) {
      const addBtn = node(
        "button",
        "+ Add a teammate",
        active ? "secondary" : "primary",
      );
      addBtn.type = "button";
      addBtn.onclick = safely(() => openParticipant());
      actions.append(addBtn);
    }
    const copyBtn = node("button", "Copy MCP invite", "secondary");
    copyBtn.type = "button";
    copyBtn.onclick = safely(async () => {
      await navigator.clipboard.writeText($("invite").textContent);
      toast("Invitation copied.");
    });
    actions.append(copyBtn);
    empty.append(actions);
  }
  box.append(empty);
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
  readReceipts.apply(e);
  if (events.has(e.id)) return;
  events.set(e.id, e);
  const box = $("messages");
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 100;
  let el = null;

  if (e.type === "message") {
    const human = e.payload.author.engine === "Human";
    const m = node("article", undefined, "message" + (human ? " human" : ""));
    const av = node(
      "div",
      e.payload.author.name.slice(0, 1).toUpperCase(),
      human ? "avatar" : `avatar ${agentTone(e.payload.author.name)}`,
    );
    m.append(av);
    const content = node("div", undefined, "message-content");
    const meta = node("div", undefined, "message-meta");
    meta.append(
      node("strong", e.payload.author.name),
      node(
        "span",
        human
          ? "You"
          : `${e.payload.author.engine} · ${e.payload.author.model}`,
        "author-engine",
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
    const copyBtn = node("button", "Copy", "msg-copy-btn");
    copyBtn.type = "button";
    copyBtn.title = "Copy message";
    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(e.payload.text);
        copyBtn.textContent = "Copied";
        copyBtn.classList.add("copied");
        setTimeout(() => {
          copyBtn.textContent = "Copy";
          copyBtn.classList.remove("copied");
        }, 1500);
      } catch {
        toast("Could not copy message.");
      }
    };
    meta.append(time, copyBtn);
    if (e.payload.kind === "summary") {
      m.classList.add("summary-message");
      meta.append(node("span", "✓ Resolution", "summary-label"));
    }

    const body = node("div", undefined, "message-body");
    body.append(renderMarkdown(e.payload.text));
    content.append(meta, body);
    if (human) content.append(readReceipts.badge(e.id));
    if (e.payload.kind === "summary") {
      const followup = node("div", undefined, "summary-followup");
      followup.append(
        node("strong", "What next?", "summary-followup-title"),
        node(
          "p",
          "Challenge the conclusion, expand on it, or continue the discussion. Each button starts a message for you to finish.",
        ),
      );
      const actions = node("div", undefined, "summary-followup-actions");
      for (const [label, draft, primary] of [
        ["Challenge it", "Please reconsider this conclusion: ", true],
        ["Expand on it", "Please go deeper on this: ", true],
        ["Request changes", "Please revise the proposed plan: "],
        ["Ask a question", "About this summary: "],
      ]) {
        const button = node("button", label, primary ? "followup-primary" : "");
        button.type = "button";
        button.onclick = () => {
          if ($("message").disabled)
            return toast("Reopen this conversation to send a follow-up");
          if (!$("message").value.trim()) $("message").value = draft;
          $("message").focus();
          autoSizeComposer();
        };
        actions.append(button);
      }
      // Continue runs more rounds, exactly like the button above the composer.
      const more = node("button", "Continue the discussion", "followup-continue");
      more.type = "button";
      more.onclick = () => {
        if (!$("continue-round").disabled) return $("continue-round").click();
        toast(
          roomReadOnly(state?.room)
            ? "Reopen this conversation to continue."
            : state?.rounds?.paused
              ? "Resume the conversation first."
              : "The council is already working.",
        );
      };
      actions.append(more);
      followup.append(actions);
      content.append(followup);
    }
    m.append(content);
    el = m;
  } else if (e.type === "summary.requested") {
    el = node(
      "div",
      `${e.payload.name} is writing a wrap-up summary`,
      "system-event",
    );
  } else if (e.type === "summary.failed") {
    el = node(
      "div",
      `${e.payload.name} could not finish the summary. Send a follow-up to continue the discussion.`,
      "system-event",
    );
  } else if (e.type === "member.joined") {
    el = node(
      "div",
      `${e.payload.name} joined the conversation`,
      "system-event",
    );
  } else if (e.type === "member.left") {
    el = node(
      "div",
      `${e.payload.name} left · ${e.payload.reason}`,
      "system-event",
    );
  } else if (e.type === "artifact.published" || e.type === "artifact.deleted") {
    el = node(
      "div",
      `${e.payload.path} ${e.type === "artifact.deleted" ? "deleted" : `published · v${e.payload.version}`}`,
      "system-event event-artifact",
    );
  } else if (e.type === "research.started") {
    el = node(
      "div",
      `${e.payload.name} is researching ${e.payload.topic}`,
      "system-event event-research",
    );
  } else if (e.type === "research.finished") {
    el = node(
      "div",
      `${e.payload.name}'s research results: `,
      "system-event event-research",
    );
    const link = node(
      "a",
      e.payload.topic
        ? `${e.payload.name}'s research (${e.payload.topic})`
        : `${e.payload.name}'s research document`,
    );
    link.href = `/api/rooms/${e.roomId}/artifact/view?path=${encodeURIComponent(e.payload.path)}`;
    link.target = "_blank";
    link.rel = "noopener";
    el.append(link);
    if (e.payload.status !== "complete")
      el.append(node("span", `(${e.payload.status})`));
  } else if (e.type === "prep.started") {
    el = node(
      "div",
      `${e.payload.name} is preparing (round zero)`,
      "system-event",
    );
  } else if (e.type === "prep.finished") {
    el = node(
      "div",
      `${e.payload.name} finished prep · ${e.payload.reason}`,
      "system-event",
    );
  } else if (e.type === "attachment.added") {
    el = node(
      "div",
      `Attachment added: ${e.payload.name}`,
      "system-event event-artifact",
    );
  }

  if (el) {
    box.querySelector(".empty-chat")?.remove();
    insertOrdered(box, el, e.id);
  }
  if (forceScroll) {
    box.scrollTo({ top: box.scrollHeight, behavior: "instant" });
    $("latest").hidden = true;
  } else if (atBottom) {
    box.scrollTop = box.scrollHeight;
  } else if (e.type === "message") {
    $("latest").hidden = false;
  }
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
  es.addEventListener("room-deleted", () => {
    if (generation !== loadGeneration || stream !== es) return;
    es.close();
    void safely(() => forgetConversation(id))();
  });
  stream = es;
  es.onopen = () => {
    if (generation !== loadGeneration || stream !== es) return;
    $("connection").textContent = "Live";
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
    $("connection").textContent = "Reconnecting…";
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
  readReceipts.clear();
  historyCursor = 0;
  syncPromise = null;
  resync = false;
  document.title = "Council of Bots — conversations and work channels";
  $("message").value = drafts.get(id) || "";
  autoSizeComposer();
  $("latest").hidden = true;
  $("room-purpose-banner").hidden = true;
  $("room").hidden = !id;
  const channelId = new URLSearchParams(location.hash.slice(1)).get("channel");
  $("welcome").hidden = !!id || !!channelId || location.hash !== "#conversations";
  $("work-home").hidden = !!id || !!channelId || !$("welcome").hidden;
  if (!$("work-home").hidden) void channelUI.home.detect();
  if (!$("welcome").hidden) loadEngines(false).catch(() => {});
  $("rail").classList.remove("expanded");
  await channelUI.select(channelId);
  await lobby();
  if (generation !== loadGeneration || !id) return;
  $("messages").replaceChildren();
  $("connection").textContent = "Loading…";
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
      document.title = "Council of Bots — conversations and work channels";
    }
    throw e;
  }
  renderEmptyRoomIfNeeded();
  connectStream(id, generation);
}

// =========================================================
// CREATE CONVERSATION DIALOG
// =========================================================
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
  if (!persona) $("create-agent-persona-search").value = "";
  renderPersonaOptions("create-agent-persona");
  renderTemperament("create-agent-temperament", persona, true);
  $("create-agent-name").disabled = !!persona;
  $("create-name-note").textContent = persona ? "from persona" : "optional";
  if (persona) $("create-agent-name").value = persona.name;
  $("create-clear-persona").hidden = !persona;
}

const EFFORT_ORDER = [
  "none",
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "thinking",
];
const EMBEDDED_ID_RE = /-(low|medium|high|xhigh|max|ultra|thinking)$/i;
const EMBEDDED_LABEL_RE =
  /\s*\((?:low|medium|high|xhigh|max|ultra|thinking)\)\s*$/i;

function formatEffortLabel(effort) {
  if (!effort) return "";
  if (effort.toLowerCase() === "xhigh") return "XHigh";
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}

function sortEfforts(list) {
  return [...list].sort((a, b) => {
    const ia = EFFORT_ORDER.indexOf(a.toLowerCase());
    const ib = EFFORT_ORDER.indexOf(b.toLowerCase());
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
}

function modelGroupsFor(engine) {
  const models = engine?.models || [];
  const embeddedFamilies = new Map();
  for (const m of models) {
    if (!m.effortEmbedded || !m.defaultEffort) continue;
    const baseId = m.id.replace(EMBEDDED_ID_RE, "");
    if (baseId === m.id) continue;
    if (!embeddedFamilies.has(baseId)) embeddedFamilies.set(baseId, []);
    embeddedFamilies.get(baseId).push(m);
  }
  const seen = new Set();
  const groups = [];
  for (const m of models) {
    const baseId =
      m.effortEmbedded && m.defaultEffort
        ? m.id.replace(EMBEDDED_ID_RE, "")
        : null;
    const family =
      baseId && baseId !== m.id ? embeddedFamilies.get(baseId) : null;
    if (family && family.length >= 2) {
      if (seen.has(baseId)) continue;
      seen.add(baseId);
      const variants = new Map();
      for (const v of family) variants.set(v.defaultEffort, v);
      const efforts = sortEfforts(variants.keys());
      const defaultVariant = family.find((v) => v.isDefault) || family[0];
      groups.push({
        key: `group:${baseId}`,
        label:
          defaultVariant.label.replace(EMBEDDED_LABEL_RE, "").trim() || baseId,
        grouped: true,
        variants,
        efforts,
        defaultEffort: defaultVariant.defaultEffort,
        isDefault: family.some((v) => v.isDefault),
        modelIds: family.map((v) => v.id),
      });
    } else {
      const hasSeparateEfforts =
        !m.effortEmbedded && (m.efforts?.length || 0) > 0;
      groups.push({
        key: m.id,
        label: `${m.label}${m.resolvedModel && m.resolvedModel !== m.id ? ` · ${m.resolvedModel}` : ""}`,
        grouped: false,
        model: m,
        efforts: hasSeparateEfforts ? m.efforts : [],
        defaultEffort: hasSeparateEfforts ? m.defaultEffort || "" : "",
        isDefault: !!m.isDefault,
        modelIds: [m.id],
      });
    }
  }
  return groups;
}

function findModelGroup(engine, keyOrModelId) {
  const groups = modelGroupsFor(engine);
  return (
    groups.find(
      (g) => g.key === keyOrModelId || g.modelIds.includes(keyOrModelId),
    ) || null
  );
}

function resolveModelChoice(engine, keyOrModelId, effortValue) {
  const group = findModelGroup(engine, keyOrModelId);
  if (!group) return null;
  if (group.grouped) {
    const model =
      group.variants.get(effortValue) ||
      group.variants.get(group.defaultEffort) ||
      group.variants.values().next().value;
    return model ? { model, effort: model.defaultEffort || "" } : null;
  }
  const effort = group.efforts.length
    ? effortValue || ""
    : group.model.defaultEffort || "";
  return { model: group.model, effort };
}

function populateEffortSelect(
  effortSelect,
  fieldEl,
  group,
  preferredEffort,
  disabledExtra = false,
) {
  const hasChoices = !!group?.efforts?.length;
  fieldEl.hidden = !hasChoices;
  effortSelect.replaceChildren();
  if (!hasChoices) {
    effortSelect.disabled = true;
    return;
  }
  if (!group.grouped) effortSelect.append(new Option("Model default", ""));
  for (const e of group.efforts)
    effortSelect.append(new Option(formatEffortLabel(e), e));
  effortSelect.value = [...effortSelect.options].some(
    (o) => o.value === preferredEffort,
  )
    ? preferredEffort
    : effortSelect.options[0]?.value || "";
  effortSelect.disabled = disabledExtra;
}

function engineStatusMessage(engine) {
  if (!engine) return "No supported CLI found. Install one and click Refresh.";
  if (engine.error) return engine.error;
  if (engine.auth === "required")
    return `Sign in to ${engine.label} in a terminal, then click Refresh.`;
  if (engine.source === "npm execution cache")
    return `Using a cached npm installation of ${engine.label}.`;
  return "";
}

function displayModelSummary(modelLabel, effort) {
  const cleanLabel = String(modelLabel || "");
  if (!effort) return cleanLabel;
  const stripped = cleanLabel.replace(
    new RegExp(`\\s*\\(${escapeRegExp(effort)}\\)\\s*$`, "i"),
    "",
  );
  return `${stripped || cleanLabel} · ${formatEffortLabel(effort)}`;
}

function orderedEngines(list) {
  const rank = (e) =>
    e.installed && !e.error && e.auth !== "required" ? 0 : e.installed ? 1 : 2;
  return [...list].sort((a, b) => rank(a) - rank(b));
}

function renderWelcomeEngines() {
  const installed = engines.filter((e) => e.installed);
  $("refresh-tool-status").disabled = catalogLoading;
  $("refresh-tool-status").textContent = catalogLoading
    ? "Checking…"
    : "Refresh";
  $("installed-tool-count").textContent = engines.length
    ? `(${installed.length})`
    : "";
  const list = $("installed-tools");
  list.replaceChildren();
  for (const engine of installed) {
    const item = node("div", undefined, "installed-tool");
    item.classList.toggle(
      "needs-attention",
      !!engine.error || engine.auth === "required" || !engine.models?.length,
    );
    item.append(
      node("strong", engine.label),
      node("small", toolStatus(engine)),
    );
    list.append(item);
  }
  if (!installed.length)
    list.append(
      node(
        "p",
        catalogLoading
          ? "Checking installed tools…"
          : discoveryError
            ? "Could not check installed tools. Try Refresh."
            : "No supported CLI detected. Install a supported tool, then refresh.",
        "aside-note",
      ),
    );
  $("tool-discovery-note").textContent =
    discoveryError ||
    (catalogLoading
      ? "Checking local CLIs. Some tools take a moment to respond."
      : "Uses each CLI's local installation and account.");
  if (engines.length) {
    $("supported-tools").replaceChildren();
    for (const engine of engines) {
      const item = node("li");
      item.append(
        node("strong", engine.label),
        node("span", toolStatus(engine), engine.installed ? "tool-found" : ""),
      );
      if (engine.installed && engine.error)
        item.append(node("small", engine.error));
      $("supported-tools").append(item);
    }
  }
}
function toolStatus(engine) {
  if (!engine.installed) return "Not found";
  if (engine.auth === "required") return "Sign-in needed";
  if (engine.error || !engine.models?.length) return "Needs attention";
  if (engine.auth === "unknown") return "Detected · access checked on use";
  const count = modelGroupsFor(engine).length;
  return `${count} model${count === 1 ? "" : "s"} available`;
}
$("refresh-tool-status").onclick = safely(() => loadEngines(true));
$("tool-directory").addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    $("tool-directory").open = false;
    $("tool-directory").querySelector("summary").focus();
  }
});

function renderCreateEfforts() {
  const engine = engines.find((e) => e.id === createSelectedEngine);
  const group = findModelGroup(engine, $("create-agent-model").value);
  populateEffortSelect(
    $("create-agent-effort"),
    $("create-effort-field"),
    group,
    group?.defaultEffort || "",
  );
  const atLimit = createLineup.length >= DEFAULT_MAX_AGENTS;
  $("create-add-agent").disabled =
    catalogLoading ||
    atLimit ||
    !group ||
    !!engine?.error ||
    engine?.auth === "required";
  $("create-add-agent").textContent = atLimit
    ? `Lineup full (${DEFAULT_MAX_AGENTS} / ${DEFAULT_MAX_AGENTS})`
    : "+ Add to lineup";
}

function renderCreateEngines() {
  $("create-engine-options").replaceChildren();
  for (const e of orderedEngines(engines)) {
    const cls = [
      e.id === createSelectedEngine ? "selected" : "",
      !e.installed ? "engine-unavailable" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const button = node("button", undefined, cls);
    button.type = "button";
    button.setAttribute("aria-pressed", String(e.id === createSelectedEngine));
    const count = modelGroupsFor(e).length;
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
              : `${count} model${count === 1 ? "" : "s"}`,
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
  const note = engineStatusMessage(engine);
  $("create-engine-note").textContent = note;
  $("create-engine-note").hidden = !note;
  const groups = modelGroupsFor(engine);
  $("create-agent-model").replaceChildren();
  for (const g of groups)
    $("create-agent-model").append(new Option(g.label, g.key));
  const defaultGroup = groups.find((g) => g.isDefault);
  if (defaultGroup) $("create-agent-model").value = defaultGroup.key;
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
        "Optional: add agents on the right before starting, or add them once inside the conversation.",
        "aside-note",
      ),
    );
  } else {
    createLineup.forEach((item, index) => {
      const row = node("div", undefined, "lineup-item");
      const labelName = item.displayName || "Auto name";
      row.append(
        node(
          "div",
          labelName.slice(0, 1).toUpperCase(),
          `avatar ${agentTone(labelName)}`,
        ),
      );
      const info = node("div", undefined, "lineup-info");
      const showPersonaLabel =
        item.personaLabel &&
        item.personaLabel.toLowerCase() !== labelName.toLowerCase();
      info.append(
        node("strong", labelName),
        node(
          "small",
          `${item.engineLabel} · ${displayModelSummary(item.modelLabel, item.effort)}${showPersonaLabel ? ` · ${item.personaLabel}` : ""} · ${item.temperamentLabel}`,
        ),
      );
      if (item.subtitle) info.append(node("small", item.subtitle));
      if (item.reason) {
        const details = node("details");
        details.append(
          node("summary", "Why this agent"),
          node("p", item.reason),
        );
        info.append(details);
      }
      const edit = node("button", "Edit", "text-button");
      edit.type = "button";
      edit.setAttribute("aria-label", `Edit ${labelName}`);
      edit.onclick = () => openLineupEditor(index);
      const remove = node("button", "×", "icon-btn lineup-remove");
      remove.type = "button";
      remove.title = `Remove ${labelName}`;
      remove.setAttribute("aria-label", `Remove ${labelName}`);
      remove.onclick = () => {
        createLineup.splice(index, 1);
        createAgentError();
        renderCreateLineup();
        renderCreateEfforts();
      };
      row.append(info, edit, remove);
      box.append(row);
    });
  }
  const n = createLineup.length;
  $("create-submit").textContent = n
    ? `Start with ${n} agent${n === 1 ? "" : "s"}`
    : "Create conversation";
  $("create-submit").disabled =
    teamPlanning ||
    teamCancelling ||
    createStarting ||
    ($("create-team-mode").value === "dynamic" && !n);
}

function setCreateTeamMode(mode) {
  $("create-team-mode").value = mode;
  for (const btn of document.querySelectorAll(".mode-opt"))
    btn.classList.toggle("active", btn.dataset.mode === mode);
  const dynamic = mode === "dynamic";
  $("dynamic-team-panel").hidden = !dynamic;
  $("manual-builder-fields").hidden = dynamic;
}

for (const btn of document.querySelectorAll(".mode-opt")) {
  btn.onclick = safely(async () => {
    const mode = btn.dataset.mode;
    setCreateTeamMode(mode);
    if (mode !== "dynamic") await cancelTeamPlan();
    renderRuntimeChoices("moderator");
    renderCreateLineup();
  });
}

async function createDialog(prefill = null) {
  await cancelTeamPlan();
  createAttachments = [];
  renderCreateAttachments();
  createLineup = [];
  createUploadedPersona = null;
  $("create-form").reset();
  setCreateTeamMode("manual");
  $("team-proposal").hidden = true;
  $("team-plan-status").textContent = "";
  teamProposal = null;
  $("create-rounds").value = String(DEFAULT_ROUND_BUDGET);
  $("create-agent-persona").disabled = false;
  $("create-agent-persona").value = "";
  $("create-agent-name").value = "";
  $("create-persona-file").value = "";
  if (prefill?.title) $("title").value = prefill.title;
  if (prefill?.purpose) $("purpose").value = prefill.purpose;
  createAgentError();
  updateCreateBudgetUI();
  updateCreatePersonaFields();
  renderCreateLineup();
  $("create-dialog").showModal();
  $("title").focus();
  if (prefill?.title) $("title").select();
  try {
    await loadEngines();
  } catch (e) {
    createAgentError(e.message);
  }
}

$("new-room").onclick = safely(() => createDialog());
$("welcome-create").onclick = safely(() => createDialog());
for (const chip of document.querySelectorAll(".starter-chip")) {
  chip.onclick = safely(() =>
    createDialog({
      title: chip.dataset.starterTitle,
      purpose: chip.dataset.starterPurpose,
    }),
  );
}
$("cancel-create").onclick = $("close-create").onclick = () =>
  $("create-dialog").close();
$("create-dialog").addEventListener("cancel", (ev) => {
  if (createStarting) ev.preventDefault();
});
$("create-dialog").addEventListener("close", () => {
  safely(cancelTeamPlan)();
});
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
  const choice = resolveModelChoice(
    engine,
    $("create-agent-model").value,
    $("create-agent-effort").value,
  );
  if (!engine || !choice) {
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
  createLineup.push(
    lineupItem({
      engine: engine.id,
      model: choice.model.id,
      effort: choice.effort,
      name: rawName || undefined,
      temperament: effectiveTemperament("create-agent-temperament", persona)
        ?.id,
      ...(createUploadedPersona
        ? { persona: createUploadedPersona }
        : { personaId: $("create-agent-persona").value || undefined }),
    }),
  );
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
  if (teamPlanning || createStarting) return;
  if ($("create-team-mode").value === "dynamic" && !createLineup.length) {
    createAgentError(
      "Review and use a proposed team, or switch to Pick agents before starting.",
    );
    return;
  }
  createStarting = true;
  $("create-form").inert = true;
  const lineupCopy = [...createLineup];
  const button = $("create-submit");
  const roundBudget = selectedCreateBudget();
  $("create-rounds").value = String(roundBudget);
  button.disabled = true;
  button.textContent = createLineup.length
    ? `Starting ${createLineup.length} agent${createLineup.length === 1 ? "" : "s"}…`
    : "Creating…";
  try {
    const attachments = await encodeCreateAttachments();
    const r = await api("/rooms", {
      title: $("title").value,
      purpose: $("purpose").value,
      roundBudget,
      maxPrepMinutes: Number($("create-prep").value),
      projectPath: $("project-path").value.trim(),
      attachments,
    });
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
    createStarting = false;
    $("create-form").inert = false;
    button.disabled = false;
    renderCreateLineup();
  }
});

// Attachments + Drag & Drop
let createAttachments = [];
function addAttachmentFiles(fileList) {
  const files = [...createAttachments, ...fileList];
  if (
    files.length > 20 ||
    files.reduce((sum, f) => sum + f.size, 0) > 10 * 1024 * 1024
  )
    toast("Attach up to 20 files, with a combined size of at most 10 MiB.");
  else createAttachments = files;
  renderCreateAttachments();
}

function renderCreateAttachments() {
  const list = $("create-attachment-list");
  list.replaceChildren();
  createAttachments.forEach((file, index) => {
    const sizeLabel =
      file.size < 1024
        ? `${file.size} B`
        : `${Math.ceil(file.size / 1024)} KiB`;
    const row = node("div", `${file.name} · ${sizeLabel}`, "attachment-row");
    const remove = node("button", "Remove", "ghost-btn");
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove ${file.name}`);
    remove.onclick = () => {
      createAttachments.splice(index, 1);
      renderCreateAttachments();
    };
    row.append(remove);
    list.append(row);
  });
}

$("create-attachments").onchange = () => {
  addAttachmentFiles($("create-attachments").files);
  $("create-attachments").value = "";
};

const dropzone = $("attachment-dropzone");
for (const evt of ["dragenter", "dragover"]) {
  dropzone.addEventListener(evt, (ev) => {
    ev.preventDefault();
    dropzone.classList.add("drag-over");
  });
}
for (const evt of ["dragleave", "drop"]) {
  dropzone.addEventListener(evt, (ev) => {
    ev.preventDefault();
    dropzone.classList.remove("drag-over");
  });
}
dropzone.addEventListener("drop", (ev) => {
  if (ev.dataTransfer?.files?.length) addAttachmentFiles(ev.dataTransfer.files);
});

// =========================================================
// COMPOSER & ROOM CONTROLS
// =========================================================
$("composer").onsubmit = safely(async (ev) => {
  ev.preventDefault();
  if (sending || !roomId || roomReadOnly(state?.room)) return;
  const text = $("message").value;
  if (!text.trim()) return;
  const id = roomId,
    generation = loadGeneration,
    button = $("composer").querySelector('button[type="submit"]');
  sending = true;
  button.disabled = true;
  const labelSpan = button.querySelector("span");
  if (labelSpan) labelSpan.textContent = "Sending…";
  try {
    const sent = await api(`/rooms/${id}/human`, { text });
    drafts.delete(id);
    if (roomId === id && generation === loadGeneration) {
      if ($("message").value === text) {
        $("message").value = "";
        autoSizeComposer();
      }
      addEvent(sent, true);
      void safely(async () => {
        await refresh(id, generation);
        await lobby();
      })();
    }
  } finally {
    sending = false;
    if (labelSpan) labelSpan.textContent = "Send";
    button.disabled = !!roomReadOnly(state?.room);
  }
});

$("message").onkeydown = (ev) => {
  if (ev.key === "Enter" && !ev.shiftKey && !ev.altKey && !ev.isComposing) {
    ev.preventDefault();
    $("composer").requestSubmit();
  }
};

const openRoomFolder = safely(() => api(`/rooms/${roomId}/open-folder`, {}));
$("folder").onclick = openRoomFolder;
$("open-folder-side").onclick = openRoomFolder;

$("pause-room").onclick = safely(async () => {
  if (pausingRoom || !state || !roomId || roomReadOnly(state.room)) return;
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

// The same action as the header button, placed where the person is looking.
$("resume-round").onclick = () => $("pause-room").click();

// End, reopen or archive a conversation, then refresh the open view and the
// list. The header button and the gear menu both use these.
async function changeRoom(room, change) {
  const id = room.id,
    generation = loadGeneration;
  await change(id);
  if (id === roomId) await refresh(id, generation);
  await lobby();
}
const endRoom = (room) =>
  changeRoom(room, async (id) => {
    const result = await api(`/rooms/${id}/end`, {});
    toast(
      result.ended
        ? "Conversation ended. History is saved."
        : `Managed teammates stopped. ${result.remainingExternal} external session${result.remainingExternal === 1 ? " remains" : "s remain"}. Click End conversation again after they leave.`,
    );
  });
const reopenRoom = (room) =>
  changeRoom(room, async (id) => {
    await api(`/rooms/${id}/reopen`, {});
    toast("Conversation reopened.");
  });
const archiveRoom = (room) =>
  changeRoom(room, async (id) => {
    await api(`/rooms/${id}/archive`, { archived: !room.archived });
    toast(room.archived ? "Conversation unarchived." : "Conversation archived.");
  });
const toggleRoomShutdown = (room) => (roomReadOnly(room) ? reopenRoom(room) : endRoom(room));
$("shutdown-room").onclick = safely(async () => {
  if (!state || !roomId) return;
  const button = $("shutdown-room");
  button.disabled = true;
  try {
    await toggleRoomShutdown(state.room);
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

// =========================================================
// APPEARANCE (SEGMENTED CONTROL + PERSISTENCE)
// =========================================================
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
  for (const btn of document.querySelectorAll(".theme-opt")) {
    const active = btn.dataset.themeValue === theme;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  }
}

function setTheme(next) {
  theme = next;
  try {
    localStorage.setItem("council-theme", theme);
  } catch {}
  applyTheme();
}

applyTheme();
for (const btn of document.querySelectorAll(".theme-opt")) {
  btn.onclick = () => setTheme(btn.dataset.themeValue);
}
$("theme").onclick = () => {
  setTheme(
    ["dark", "light", "system"][
      (["dark", "light", "system"].indexOf(theme) + 1) % 3
    ],
  );
};
matchMedia("(prefers-color-scheme: dark)").addEventListener(
  "change",
  applyTheme,
);

// =========================================================
// ENGINES, PERSONAS & TEMPERAMENTS
// =========================================================
let engines = [],
  personas = [],
  temperaments = [],
  missingDefaultsCount = 0,
  editingPersonaId = null,
  confirmDeletePersonaId = null,
  libraryTemperamentFilter = "all",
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

function effectiveTemperament(selectId, persona) {
  return temperaments.find(
    (t) => t.id === ($(selectId).value || persona?.temperament || "analytical"),
  );
}

function renderTemperament(selectId, persona, reset = false) {
  const select = $(selectId);
  const previous = reset ? "" : select.value;
  const fallback = temperaments.find(
    (t) => t.id === (persona?.temperament || "analytical"),
  );
  select.replaceChildren(
    new Option(
      `${persona ? "Persona default" : "Default"} · ${fallback?.name || "Analytical"}`,
      "",
    ),
  );
  for (const t of temperaments) select.append(new Option(t.name, t.id));
  if (temperaments.some((t) => t.id === previous)) select.value = previous;
  const prefix = selectId.startsWith("create-") ? "create-" : "";
  const selected = effectiveTemperament(selectId, persona);
  $(`${prefix}temperament-note`).textContent = selected?.summary || "";
  $(`${prefix}temperament-prompt`).textContent = selected?.prompt || "";
  $(`${prefix}temperament-prompt`).closest("details").hidden =
    !selected?.prompt;
  if (selectId === "agent-temperament" && $("preview-temperament-badge")) {
    $("preview-temperament-badge").textContent = selected?.name || "Analytical";
  }
}

function renderEditorTemperament(value = "analytical") {
  const select = $("persona-edit-temperament");
  select.replaceChildren(...temperaments.map((t) => new Option(t.name, t.id)));
  select.value = value;
  $("persona-edit-temperament-note").textContent =
    temperaments.find((t) => t.id === value)?.summary || "";
}

$("agent-temperament").onchange = () =>
  renderTemperament("agent-temperament", selectedPersona());
$("create-agent-temperament").onchange = () =>
  renderTemperament("create-agent-temperament", selectedCreatePersona());
$("persona-edit-temperament").onchange = () =>
  renderEditorTemperament($("persona-edit-temperament").value);

function participantError(text = "") {
  $("participant-error").textContent = text;
  $("participant-error").hidden = !text;
}

function matchingPersonas(query) {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return personas.filter((p) => {
    const text =
      `${p.name} ${p.subtitle || ""} ${p.focus || ""}`.toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  });
}

function renderPersonaOptions(selectId) {
  const select = $(selectId),
    search = $(`${selectId}-search`);
  const previous = select.value;
  search.disabled = select.disabled;
  const matches = matchingPersonas(search.value);
  const selected = personas.find((p) => p.id === previous);
  const hiddenSelection = selected && !matches.includes(selected);
  const shown = hiddenSelection ? [selected, ...matches] : matches;
  select.replaceChildren(new Option("No persona · a fresh perspective", ""));
  for (const p of shown) {
    const subtitle = p.subtitle || p.focus;
    select.append(
      new Option(
        `${p.name}${subtitle ? ` — ${subtitle}` : ""}${hiddenSelection && p === selected ? " (selected)" : ""}`,
        p.id,
      ),
    );
  }
  if (selected) select.value = previous;
  $(`${selectId}-search-status`).textContent = search.value.trim()
    ? `${matches.length ? `${matches.length} match${matches.length === 1 ? "" : "es"} · Enter selects first` : "No matching personas"}${hiddenSelection ? ". Current kept." : ""}`
    : "";
}

for (const selectId of ["agent-persona", "create-agent-persona"]) {
  const search = $(`${selectId}-search`);
  search.oninput = () => renderPersonaOptions(selectId);
  search.onkeydown = (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      const first = matchingPersonas(search.value)[0];
      if (!first) return;
      $(selectId).value = first.id;
      $(selectId).dispatchEvent(new Event("change"));
      $(selectId).focus();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      $(selectId).focus();
    }
  };
}

function applyPersonasList(list, missing = missingDefaultsCount) {
  personas = list;
  missingDefaultsCount = missing;
  $("persona-total").textContent = personas.length;
  if ($("welcome-persona-count"))
    $("welcome-persona-count").textContent = personas.length;
  for (const selectId of ["agent-persona", "create-agent-persona"])
    renderPersonaOptions(selectId);
  const restoreBtn = $("restore-personas");
  if (restoreBtn) {
    restoreBtn.hidden = !missingDefaultsCount;
    restoreBtn.textContent = `Restore defaults (${missingDefaultsCount})`;
  }
}

async function loadPersonas() {
  const data = await api("/personas");
  temperaments = data.temperaments || [];
  applyPersonasList(data.personas || [], data.missingDefaultsCount || 0);
  renderLibraryTemperamentFilters();
}

function updateParticipantCapacity() {
  const pill = $("participant-capacity");
  if (!pill) return;
  const count = activeAgentCount();
  const max = roomMaxAgents();
  pill.textContent = `${count} / ${max} agents`;
}

function updateParticipantRuntimePreview() {
  const chip = $("preview-runtime");
  if (!chip) return;
  const engine = engines.find((e) => e.id === selectedEngine);
  const choice = resolveModelChoice(
    engine,
    $("agent-model").value,
    $("agent-effort").value,
  );
  chip.textContent =
    engine && choice
      ? `${engine.label} · ${displayModelSummary(choice.model.label, choice.effort)}`
      : engine?.label || "Select platform";
}

function previewPersona(clearSearch = false) {
  const persona = selectedPersona();
  if (clearSearch && !persona) $("agent-persona-search").value = "";
  renderPersonaOptions("agent-persona");
  renderTemperament("agent-temperament", persona);
  $("agent-name").disabled = !!persona;
  $("name-note").textContent = persona ? "from persona" : "optional";
  if (persona) $("agent-name").value = persona.name;
  const name = persona?.name || $("agent-name").value || "A fresh perspective";
  $("preview-name").textContent = name;
  const av = $("preview-avatar");
  av.textContent =
    persona?.name?.slice(0, 1).toUpperCase() ||
    $("agent-name").value.slice(0, 1).toUpperCase() ||
    "?";
  av.className =
    `preview-avatar ${persona?.name || $("agent-name").value ? agentTone(name) : ""}`.trim();
  $("preview-focus").textContent =
    persona?.subtitle ||
    persona?.focus ||
    (persona ? "Your custom persona" : "A thoughtful, practical generalist.");
  $("preview-content").textContent = persona
    ? personaBody(persona)
    : "A persona gives your teammate a name, perspective, and working style—from the built-in library or your own Markdown file.";
  $("clear-persona").hidden = !persona;
  updateParticipantRuntimePreview();
}

function renderEfforts() {
  const engine = engines.find((e) => e.id === selectedEngine);
  const group = findModelGroup(engine, $("agent-model").value);
  populateEffortSelect(
    $("agent-effort"),
    $("agent-effort-field"),
    group,
    group?.defaultEffort || "",
  );
  const full = activeAgentCount() >= roomMaxAgents();
  const blocked =
    catalogLoading ||
    full ||
    !group ||
    !!engine?.error ||
    engine?.auth === "required";
  $("launch-participant").disabled = blocked;
  $("launch-another").disabled =
    blocked || activeAgentCount() + 1 >= roomMaxAgents();
  updateParticipantCapacity();
  updateParticipantRuntimePreview();
}

function renderEngines() {
  $("engine-options").replaceChildren();
  for (const e of orderedEngines(engines)) {
    const cls = [
      e.id === selectedEngine ? "selected" : "",
      !e.installed ? "engine-unavailable" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const button = node("button", undefined, cls);
    button.type = "button";
    button.setAttribute("aria-pressed", String(e.id === selectedEngine));
    const count = modelGroupsFor(e).length;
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
              : `${count} model${count === 1 ? "" : "s"}`,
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
  const note = engineStatusMessage(engine);
  $("engine-note").textContent = note;
  $("engine-note").hidden = !note;
  const groups = modelGroupsFor(engine);
  $("agent-model").replaceChildren();
  for (const g of groups) $("agent-model").append(new Option(g.label, g.key));
  const defaultGroup = groups.find((g) => g.isDefault);
  if (defaultGroup) $("agent-model").value = defaultGroup.key;
  renderEfforts();
}

let catalogRequest = null,
  discoveryError = "";
function loadEngines(refresh = false) {
  if (catalogRequest) return catalogRequest;
  catalogRequest = discoverEngines(refresh).finally(() => {
    catalogRequest = null;
  });
  return catalogRequest;
}
async function discoverEngines(refresh = false) {
  catalogLoading = true;
  discoveryError = "";
  renderWelcomeEngines();
  $("engine-note").textContent = $("create-engine-note").textContent =
    "Discovering installed engines…";
  $("engine-note").hidden = $("create-engine-note").hidden = false;
  $("launch-participant").disabled =
    $("launch-another").disabled =
    $("refresh-engines").disabled =
    $("create-add-agent").disabled =
    $("create-refresh-engines").disabled =
    $("generate-team").disabled =
      true;
  try {
    engines = (await api("/engines", refresh ? {} : undefined)).engines;
    channelUI.home.setCatalog(engines);
    const pickDefault = (current) => {
      if (engines.find((e) => e.id === current)?.installed) return current;
      return (
        engines.find((e) => e.installed && !e.error && e.auth !== "required") ||
        engines.find((e) => e.installed)
      )?.id;
    };
    selectedEngine = pickDefault(selectedEngine);
    createSelectedEngine = pickDefault(createSelectedEngine);
  } catch (e) {
    discoveryError =
      "Could not refresh tool detection. Any previous results may be out of date.";
    throw e;
  } finally {
    catalogLoading = false;
    $("refresh-engines").disabled = $("create-refresh-engines").disabled =
      false;
    renderEngines();
    renderCreateEngines();
    renderRuntimeChoices("moderator");
    renderWelcomeEngines();
  }
}

async function openParticipant(personaId = "") {
  $("agent-temperament").value = "";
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
  renderPersonaOptions("agent-persona");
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
$("agent-effort").onchange = updateParticipantRuntimePreview;
$("agent-persona").onchange = () => {
  $("agent-temperament").value = "";
  uploadedPersona = null;
  $("persona-file").value = "";
  $("agent-name").value = "";
  previewPersona(true);
};
$("agent-name").oninput = () => previewPersona(false);
$("clear-persona").onclick = () => {
  $("agent-temperament").value = "";
  uploadedPersona = null;
  $("agent-persona").value = "";
  $("agent-persona").disabled = false;
  $("agent-name").value = "";
  $("persona-file").value = "";
  previewPersona(true);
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
    $("agent-temperament").value = "";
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
  const engine = engines.find((e) => e.id === selectedEngine);
  const choice = resolveModelChoice(
    engine,
    $("agent-model").value,
    $("agent-effort").value,
  );
  if (!engine || !choice) {
    participantError("Choose an available platform and model.");
    return;
  }
  const button = keepOpen ? $("launch-another") : $("launch-participant");
  const idleLabel = button.textContent;
  $("launch-participant").disabled = $("launch-another").disabled = true;
  button.textContent = "Adding…";
  try {
    const p = await api(`/rooms/${participantRoom}/participants`, {
      engine: engine.id,
      model: choice.model.id,
      effort: choice.effort,
      name: $("agent-name").value || undefined,
      temperament: effectiveTemperament("agent-temperament", selectedPersona())
        ?.id,
      ...(uploadedPersona
        ? { persona: uploadedPersona }
        : { personaId: $("agent-persona").value || undefined }),
    });
    if (roomId === participantRoom) await refresh(roomId, loadGeneration);
    const fullNow = activeAgentCount() >= roomMaxAgents();
    if (keepOpen && !fullNow) {
      $("agent-temperament").value = "";
      uploadedPersona = null;
      $("agent-persona").value = "";
      $("agent-persona").disabled = false;
      $("agent-name").value = "";
      $("persona-file").value = "";
      previewPersona(true);
      toast(
        `${p.name} added (${activeAgentCount()} / ${roomMaxAgents()} agents). Pick another teammate.`,
      );
    } else {
      $("participant-dialog").close();
      toast(
        `${p.name} is preparing and will bid next. Send a prompt whenever you're ready.`,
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

// =========================================================
// ROUND CONTINUATION CONTROLS
// =========================================================
function selectedRounds() {
  const n = Math.floor(Number($("round-count").value));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(50, n);
}

function updateContinueLabel(isRunning = false) {
  const n = selectedRounds();
  const unit = n === 1 ? "round" : "rounds";
  $("continue-round").textContent = isRunning
    ? `+ Add ${n}`
    : `Continue ${n} ${unit}`;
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
  if (continuingRoom || !roomId || !state || roomReadOnly(state.room)) return;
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

// =========================================================
// PERSONA LIBRARY DIALOG
// =========================================================
function personaEditError(text = "") {
  $("persona-edit-error").textContent = text;
  $("persona-edit-error").hidden = !text;
}
const yamlQuote = (v) =>
  /[:#"'{}[\],&*!?|>%@`]|^\s|\s$/.test(v) ? JSON.stringify(v) : v;

function formatFrontmatterPersona({
  name,
  subtitle,
  focus,
  temperament,
  body,
}) {
  const front = [
    "---",
    `name: ${yamlQuote(name)}`,
    ...(subtitle ? [`subtitle: ${yamlQuote(subtitle)}`] : []),
    `temperament: ${temperament || "analytical"}`,
    ...(focus ? [`focus: ${yamlQuote(focus)}`] : []),
    "---",
  ].join("\n");
  return `${front}\n\n# ${name}\n\n${body}\n`;
}

function buildRawFromFields() {
  return formatFrontmatterPersona({
    name: $("persona-edit-name").value.trim(),
    subtitle: $("persona-edit-subtitle").value.trim(),
    focus: $("persona-edit-focus").value.trim(),
    temperament: $("persona-edit-temperament").value || "analytical",
    body: $("persona-edit-body").value.trim(),
  });
}

function renderLibraryTemperamentFilters() {
  const box = $("library-temperament-filters");
  if (!box) return;
  box.replaceChildren();
  const options = [{ id: "all", name: "All" }, ...temperaments];
  for (const t of options) {
    const btn = node(
      "button",
      t.name,
      "filter-pill" + (libraryTemperamentFilter === t.id ? " active" : ""),
    );
    btn.type = "button";
    btn.onclick = () => {
      libraryTemperamentFilter = t.id;
      renderLibraryTemperamentFilters();
      renderLibrary();
    };
    box.append(btn);
  }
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
    ? `Editing ${persona.id} in your Council of Bots personas folder.`
    : "Saved as a new .md file in your Council of Bots personas folder.";
  $("persona-edit-name").value = persona ? persona.name : "";
  $("persona-edit-focus").value = persona?.focus || "";
  $("persona-edit-subtitle").value = persona?.subtitle || "";
  renderEditorTemperament(persona?.temperament);
  $("persona-edit-body").value = persona ? personaBody(persona) : "";
  $("persona-edit-raw").value = persona ? persona.content : "";
  $("library-browse").hidden = true;
  $("library-editor").hidden = false;
  $("persona-edit-name").focus();
}

function renderLibrary() {
  const query = $("persona-search").value.toLowerCase();
  $("library-grid").replaceChildren();
  const matches = personas.filter((s) => {
    if (
      libraryTemperamentFilter !== "all" &&
      (s.temperament || "analytical") !== libraryTemperamentFilter
    )
      return false;
    return `${s.name} ${s.subtitle || ""} ${s.focus || ""} ${s.content}`
      .toLowerCase()
      .includes(query);
  });

  if ($("persona-search-count")) {
    $("persona-search-count").textContent =
      matches.length === personas.length
        ? `${personas.length} personas`
        : `${matches.length} of ${personas.length}`;
  }

  for (const s of matches) {
    const card = node("article", undefined, "persona-card");
    const top = node("div", undefined, "persona-card-top");
    const head = node("div", undefined, "persona-card-head");
    head.append(
      node("h3", s.name),
      node("span", s.subtitle || s.id, "persona-subtitle"),
    );
    const av = node(
      "div",
      s.name[0].toUpperCase(),
      `avatar ${agentTone(s.name)}`,
    );
    const temperament = temperaments.find((t) => t.id === s.temperament);
    top.append(av, head);
    if (temperament) {
      const pill = node("span", temperament.name, "temp-pill");
      pill.title = temperament.summary;
      top.append(pill);
    }
    card.append(top);

    if (s.focus) card.append(node("p", s.focus, "persona-focus"));

    const body = personaBody(s);
    const firstPara = body.split(/\n\s*\n/)[0] || "";
    if (firstPara) card.append(node("p", firstPara, "persona-excerpt"));

    const details = node("details");
    details.append(node("summary", "Preview instructions"), node("div", body));
    card.append(details);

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
      const editBtn = node("button", "Edit", "ghost-btn");
      editBtn.type = "button";
      editBtn.onclick = () => openPersonaEditor(s);
      const delBtn = node("button", "Delete", "ghost-btn danger");
      delBtn.type = "button";
      delBtn.onclick = () => {
        confirmDeletePersonaId = s.id;
        renderLibrary();
      };
      actions.append(editBtn, delBtn);
      if (
        roomId &&
        !roomReadOnly(state?.room) &&
        activeAgentCount() < roomMaxAgents()
      ) {
        const use = node("button", "+ Add to conversation", "persona-use");
        use.type = "button";
        use.onclick = safely(async () => {
          $("library-dialog").close();
          await openParticipant(s.id);
        });
        actions.append(use);
      }
    }
    card.append(actions);
    $("library-grid").append(card);
  }

  if (!$("library-grid").children.length)
    $("library-grid").append(
      node(
        "p",
        personas.length
          ? "No personas match that filter."
          : "Your persona library is empty. Create a new persona or restore defaults.",
        "aside-note",
      ),
    );
}

const openLibraryDialog = safely(async () => {
  $("persona-search").value = "";
  libraryTemperamentFilter = "all";
  await loadPersonas();
  showLibraryBrowse();
  $("library-dialog").showModal();
  $("persona-search").focus();
});

$("persona-library").onclick = openLibraryDialog;
if ($("welcome-library")) $("welcome-library").onclick = openLibraryDialog;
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
        $("persona-edit-subtitle").value = parsed.subtitle || "";
        renderEditorTemperament(parsed.temperament);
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
    $("persona-edit-subtitle").value = parsed.subtitle || "";
    renderEditorTemperament(parsed.temperament);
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
          subtitle: $("persona-edit-subtitle").value,
          temperament: $("persona-edit-temperament").value,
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

// =========================================================
// DYNAMIC TEAM SETUP (MODERATOR) & LINEUP EDITOR
// =========================================================
let teamPlanning = false,
  teamCancelling = false,
  teamJobId = null,
  teamPlanEpoch = 0,
  teamProposal = null,
  createStarting = false,
  lineupEditIndex = null;

function renderRuntimeChoices(prefix, selection = {}, level = "engine") {
  const engineSelect = $(`${prefix}-engine`);
  if (level === "engine") {
    const previous = selection.engine || engineSelect.value;
    const available = engines.filter(
      (e) =>
        e.installed && !e.error && e.auth !== "required" && e.models.length,
    );
    engineSelect.replaceChildren(
      ...(available.length
        ? available.map((e) => new Option(e.label, e.id))
        : [new Option("No ready platforms", "")]),
    );
    if (available.some((e) => e.id === previous)) engineSelect.value = previous;
    engineSelect.disabled =
      !available.length ||
      (prefix === "moderator" && (teamPlanning || teamCancelling));
  }
  const engine = engines.find((e) => e.id === engineSelect.value);
  const groups = modelGroupsFor(engine);
  const modelSelect = $(`${prefix}-model`);
  if (level !== "effort") {
    const previous = selection.model || modelSelect.value;
    modelSelect.replaceChildren(
      ...groups.map((g) => new Option(g.label, g.key)),
    );
    const matched = findModelGroup(engine, previous);
    modelSelect.value =
      matched?.key ||
      groups.find((g) => g.isDefault)?.key ||
      groups[0]?.key ||
      "";
    modelSelect.disabled =
      !groups.length ||
      (prefix === "moderator" && (teamPlanning || teamCancelling));
  }
  const group = findModelGroup(engine, modelSelect.value);
  const effortSelect = $(`${prefix}-effort`);
  const preferred =
    selection.effort !== undefined
      ? selection.effort
      : (prefix === "moderator" &&
          group?.efforts?.find((e) => e.toLowerCase() === "high")) ||
        group?.defaultEffort ||
        "";
  populateEffortSelect(
    effortSelect,
    $(`${prefix}-effort-field`),
    group,
    preferred,
    prefix === "moderator" && (teamPlanning || teamCancelling),
  );
  if (prefix === "moderator")
    $("generate-team").disabled =
      teamPlanning || teamCancelling || catalogLoading || !group;
}

for (const prefix of ["moderator", "lineup"]) {
  $(`${prefix}-engine`).onchange = () =>
    renderRuntimeChoices(prefix, {}, "model");
  $(`${prefix}-model`).onchange = () =>
    renderRuntimeChoices(prefix, {}, "effort");
}

function setTeamPlanning(value) {
  teamPlanning = value;
  $("cancel-team-plan").hidden = !value;
  $("cancel-team-plan").disabled = teamCancelling;
  renderRuntimeChoices("moderator", { effort: $("moderator-effort").value });
  renderCreateLineup();
}

async function cancelTeamPlan() {
  ++teamPlanEpoch;
  const id = teamJobId;
  teamJobId = null;
  const wasPlanning = teamPlanning;
  if (!id) {
    setTeamPlanning(false);
    if (wasPlanning)
      $("team-plan-status").textContent =
        "Setup cancelled. Your lineup is unchanged.";
    return;
  }
  teamCancelling = true;
  if (wasPlanning) $("team-plan-status").textContent = "Cancelling setup…";
  setTeamPlanning(false);
  try {
    await api(`/team-plans/${id}`, undefined, true, "DELETE");
  } finally {
    teamCancelling = false;
    setTeamPlanning(false);
    if (wasPlanning)
      $("team-plan-status").textContent =
        "Setup cancelled. Your lineup is unchanged.";
  }
}

$("cancel-team-plan").onclick = safely(cancelTeamPlan);
$("create-team-mode").onchange = safely(async () => {
  const mode = $("create-team-mode").value;
  setCreateTeamMode(mode);
  if (mode !== "dynamic") await cancelTeamPlan();
  renderRuntimeChoices("moderator");
  renderCreateLineup();
});

async function encodeCreateAttachments() {
  return Promise.all(
    createAttachments.map(async (file) => ({
      name: file.name,
      mime: file.type || "application/octet-stream",
      content: await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const text = typeof reader.result === "string" ? reader.result : "";
          const comma = text.indexOf(",");
          resolve(comma >= 0 ? text.slice(comma + 1) : "");
        };
        reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
        reader.readAsDataURL(file);
      }),
    })),
  );
}

$("generate-team").onclick = async () => {
  if (teamPlanning || teamCancelling || createStarting) return;
  if (!$("title").reportValidity() || !$("purpose").reportValidity()) return;
  const modEngine = engines.find((e) => e.id === $("moderator-engine").value);
  const modChoice = resolveModelChoice(
    modEngine,
    $("moderator-model").value,
    $("moderator-effort").value,
  );
  if (!modEngine || !modChoice) return;
  const epoch = ++teamPlanEpoch;
  const brief = {
    title: $("title").value,
    purpose: $("purpose").value,
    moderator: {
      engine: modEngine.id,
      model: modChoice.model.id,
      effort: modChoice.effort,
    },
  };
  teamProposal = null;
  $("team-proposal").hidden = true;
  setTeamPlanning(true);
  $("team-plan-status").textContent =
    "Moderator is designing your team… This may take a minute.";
  let id;
  try {
    const attachments = await encodeCreateAttachments();
    if (epoch !== teamPlanEpoch) return;
    let job = await api("/team-plans", { ...brief, attachments });
    id = job.id;
    if (epoch !== teamPlanEpoch) {
      await api(`/team-plans/${id}`, undefined, true, "DELETE");
      return;
    }
    teamJobId = id;
    while (job.status === "planning") {
      await new Promise((resolve) => setTimeout(resolve, 800));
      if (epoch !== teamPlanEpoch) return;
      job = await api(`/team-plans/${id}`);
    }
    if (epoch !== teamPlanEpoch) return;
    if (job.status !== "ready") throw new Error(job.error || "Setup cancelled");
    teamProposal = job.plan;
    $("team-plan-summary").textContent = job.plan.summary;
    $("team-plan-size").textContent = job.plan.teamSizeReason;
    $("team-plan-agents").replaceChildren(
      ...job.plan.agents.map((a) => {
        const card = node("div", undefined, "team-proposal-agent");
        const tempLabel =
          temperaments.find((t) => t.id === a.temperament)?.name ||
          a.temperament;
        const sourceLabel =
          a.source === "library" || a.personaId
            ? "Library persona"
            : "Custom persona";
        card.append(
          node(
            "strong",
            `${a.persona.name}${a.persona.subtitle ? ` · ${a.persona.subtitle}` : ""}`,
          ),
          node(
            "p",
            `${sourceLabel} · ${a.engineLabel} · ${displayModelSummary(a.modelLabel, a.effort)} · ${tempLabel}`,
            "field-note",
          ),
        );
        if (a.persona.focus)
          card.append(node("p", a.persona.focus, "field-note"));
        card.append(node("p", a.reason));
        const details = node("details", undefined, "subtle-details");
        details.append(
          node("summary", "Persona instructions"),
          node("p", personaBody(a.persona), "persona-draft-text"),
        );
        card.append(details);
        return card;
      }),
    );
    $("team-proposal").hidden = false;
    $("team-plan-status").textContent =
      "Proposal ready. Apply it to your lineup, then edit any agent before starting.";
  } catch (e) {
    if (epoch === teamPlanEpoch)
      $("team-plan-status").textContent =
        `Could not prepare a team: ${e.message}. Your lineup is unchanged.`;
    if (id)
      await api(`/team-plans/${id}`, undefined, true, "DELETE").catch(() => {});
  } finally {
    if (epoch === teamPlanEpoch) {
      teamJobId = null;
      setTeamPlanning(false);
    }
  }
};

function lineupItem(payload, reason = "") {
  const persona =
    payload.persona || personas.find((p) => p.id === payload.personaId);
  const engine = engines.find((e) => e.id === payload.engine);
  return {
    payload,
    effectiveName: payload.name || persona?.name || "",
    displayName: payload.name || persona?.name || "",
    engineLabel: engine?.label || payload.engine,
    modelLabel:
      engine?.models.find((m) => m.id === payload.model)?.label ||
      payload.model,
    effort: payload.effort,
    personaLabel: persona?.subtitle
      ? ""
      : persona?.filename || persona?.id || "",
    subtitle: persona?.subtitle,
    temperamentLabel:
      temperaments.find(
        (t) => t.id === (payload.temperament || persona?.temperament),
      )?.name || "Analytical",
    reason,
  };
}

$("use-team-plan").onclick = () => {
  if (!teamProposal) return;
  createLineup = teamProposal.agents.map((a) =>
    lineupItem(
      {
        engine: a.engine,
        model: a.model,
        effort: a.effort,
        name: a.persona.name,
        persona: a.persona,
        temperament: a.temperament,
      },
      a.reason,
    ),
  );
  $("team-proposal").hidden = true;
  $("team-plan-status").textContent =
    "Team added to the starting lineup. Edit any agent or switch to Pick agents to adjust.";
  renderCreateLineup();
  renderCreateEfforts();
};

function lineupEditError(text = "") {
  $("lineup-edit-error").textContent = text;
  $("lineup-edit-error").hidden = !text;
}

function updateLineupTemperamentNote() {
  const selected = temperaments.find(
    (t) => t.id === $("lineup-temperament").value,
  );
  $("lineup-temperament-note").textContent = selected?.summary || "";
}
$("lineup-temperament").onchange = updateLineupTemperamentNote;

function openLineupEditor(index) {
  lineupEditIndex = index;
  const { payload } = createLineup[index];
  const persona =
    payload.persona || personas.find((p) => p.id === payload.personaId);
  $("lineup-name").value = payload.name || persona?.name || "";
  $("lineup-subtitle").value = persona?.subtitle || "";
  $("lineup-focus").value = persona?.focus || "";
  $("lineup-instructions").value = persona ? personaBody(persona) : "";
  $("lineup-temperament").replaceChildren(
    ...temperaments.map((t) => new Option(t.name, t.id)),
  );
  $("lineup-temperament").value =
    payload.temperament || persona?.temperament || "analytical";
  updateLineupTemperamentNote();
  renderRuntimeChoices("lineup", payload);
  lineupEditError();
  $("lineup-editor").showModal();
}

$("cancel-lineup-edit").onclick = $("close-lineup-edit").onclick = () =>
  $("lineup-editor").close();

$("lineup-edit-form").onsubmit = async (ev) => {
  ev.preventDefault();
  const button =
    ev.submitter ||
    $("lineup-edit-form").querySelector('button[type="submit"]');
  if (button) button.disabled = true;
  lineupEditError();
  try {
    const existing = createLineup[lineupEditIndex];
    const name = $("lineup-name").value.trim();
    const subtitle = $("lineup-subtitle").value.trim();
    const focus = $("lineup-focus").value.trim();
    const instructions = $("lineup-instructions").value.trim();
    const hasPersonaFields = !!(subtitle || focus || instructions);
    if (hasPersonaFields && !name)
      throw new Error("Enter a first name when persona fields are set.");
    if (hasPersonaFields && !instructions)
      throw new Error(
        "Enter persona instructions, or clear subtitle and focus.",
      );
    if (name && !/^\p{L}[\p{L}\p{M}'-]*$/u.test(name))
      throw new Error(
        "First name must be one word using letters (optional apostrophe or hyphen).",
      );
    if (
      name &&
      createLineup.some(
        (a, i) =>
          i !== lineupEditIndex &&
          a.effectiveName &&
          a.effectiveName.normalize("NFKC").toLowerCase() ===
            name.normalize("NFKC").toLowerCase(),
      )
    )
      throw new Error("Choose a unique first name for this lineup.");
    const engine = engines.find((e) => e.id === $("lineup-engine").value);
    const choice = resolveModelChoice(
      engine,
      $("lineup-model").value,
      $("lineup-effort").value,
    );
    if (!engine || !choice)
      throw new Error("Choose an available platform and model.");
    const temperament = $("lineup-temperament").value;
    let persona;
    if (hasPersonaFields) {
      const content = formatFrontmatterPersona({
        name,
        subtitle,
        focus,
        temperament,
        body: instructions,
      });
      persona = await api("/personas/parse", {
        filename: "SESSION-PERSONA.md",
        content,
      });
    }
    createLineup[lineupEditIndex] = lineupItem(
      {
        name: name || undefined,
        ...(persona ? { persona } : {}),
        temperament,
        engine: engine.id,
        model: choice.model.id,
        effort: choice.effort,
      },
      existing?.reason || "",
    );
    $("lineup-editor").close();
    renderCreateLineup();
  } catch (e) {
    lineupEditError(e.message);
  } finally {
    if (button) button.disabled = false;
  }
};

// =========================================================
// KEYBOARD SHORTCUTS
// =========================================================
document.addEventListener("keydown", (ev) => {
  if (ev.isComposing) return;
  const openDialog = document.querySelector("dialog[open]");
  if (openDialog) return;
  const tag = document.activeElement?.tagName;
  const editing =
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    document.activeElement?.isContentEditable;

  if (ev.altKey && !ev.ctrlKey && !ev.metaKey) {
    const key =
      ev.code === "KeyN"
        ? "n"
        : ev.code === "KeyW"
          ? "w"
          : ev.key.toLowerCase();
    if (key === "n") {
      ev.preventDefault();
      safely(() => createDialog())();
      return;
    }
    if (key === "w") {
      ev.preventDefault();
      $("new-channel").click();
      return;
    }
    if (key === "i" && roomId) {
      ev.preventDefault();
      setInspectorCollapsed(
        !$("room-layout").classList.contains("inspector-collapsed"),
      );
      return;
    }
  }
  if (!editing && ev.key === "/" && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    ev.preventDefault();
    if (roomId && !$("message").disabled) $("message").focus();
    else {

      $("room-search").focus();
    }
  }
});

// =========================================================
// BOOTSTRAP & POLLING
// =========================================================
setInterval(renderStick, 1000);
setInterval(() => {
  lobby().catch(() => {});
  if (roomId && stream && stream.readyState !== EventSource.OPEN)
    refresh(roomId, loadGeneration).catch(() => {});
}, 10000);

$("nav-expand").onclick = () => {
  $("rail").classList.toggle("expanded");
  $("nav-expand").setAttribute("aria-expanded", String($("rail").classList.contains("expanded")));
};
const folderPicker = createFolderPicker({ api });
folderPicker.attach($("project-path"), $("project-path-browse"));
const channelUI = createChannelUI({
  api,
  // Raw file bytes, which api() would parse as JSON.
  // Also the terminal stream, which needs its abort signal and headers.
  fetchRaw: (path, init = {}) => fetch("/api" + path, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } }),
  folderPicker,
  node,
  toast,
  safely,
  renderMarkdown,
  getEngines: async () => {
    await loadEngines();
    return engines;
  },
  onListChanged: lobby,
});
safely(async () => {
  token = (await api("/bootstrap")).token;
  await loadPersonas();
  loadNameLists().catch(() => {});
  await select();
})();

let restartingServer = false;
// Why the sidebar's Restart Server can't run right now ("" when it can). The
// sidebar button stays clickable so it can explain itself; browsers often hide
// tooltips on disabled buttons.
let restartBlockedReason = "Checking server status…";
// Active conversations and channels when a restart needs confirming, or null.
let restartNeedsConfirm = null;
function setSidebarRestart(reason, hint = "") {
  restartBlockedReason = reason;
  const side = $("restart-server-side");
  side.classList.toggle("unavailable", !!reason);
  side.setAttribute("aria-disabled", reason ? "true" : "false");
  side.title = reason || hint || "Restart the local server to load an update";
}
async function refreshServerStatus() {
  if (restartingServer) return;
  const button = $("restart-server"),
    note = $("server-status");
  try {
    const status = await api("/server-status");
    if (restartingServer) return;
    const confirmFirst = !status.restartAllowed && !!status.forceAllowed;
    restartNeedsConfirm = confirmFirst
      ? { rooms: status.activeRooms, channels: status.activeChannels, terminals: status.ownedTerminals }
      : null;
    button.disabled = !status.restartAllowed && !confirmFirst;
    note.textContent = status.restartAllowed
      ? "Server is ready. Restart when you need to load an update."
      : confirmFirst
        ? `${activeWorkSummary(status.activeRooms, status.activeChannels, status.ownedTerminals)} Restarting stops their agents, so you'll be asked to confirm.`
        : "Restart unavailable while setup or another operation is in progress.";
    button.title = note.textContent;
    setSidebarRestart(
      button.disabled ? note.textContent : "",
      confirmFirst ? note.textContent : "",
    );
  } catch {
    if (restartingServer) return;
    button.disabled = true;
    note.textContent = "Server status unavailable. Restart is disabled.";
    setSidebarRestart(note.textContent);
  }
}
function activeWorkSummary(rooms, channels, terminals) {
  const parts = [
    terminals && `${terminals} Council terminal${terminals === 1 ? "" : "s"}`,
    rooms && `${rooms} active conversation${rooms === 1 ? "" : "s"}`,
    channels && `${channels} active work channel${channels === 1 ? "" : "s"}`,
  ].filter(Boolean);
  return parts.length ? `You have ${parts.join(" and ")}.` : "Agents are running.";
}
// Both Restart buttons come here: restart now, or warn first when
// conversations or work channels are active.
function requestRestart() {
  if (restartingServer) return;
  if (restartBlockedReason) return toast(restartBlockedReason);
  if (!restartNeedsConfirm) {
    toast("Restarting server. This page will reconnect automatically…");
    return void restartServer(false);
  }
  const { rooms, channels, terminals } = restartNeedsConfirm;
  $("restart-confirm-summary").textContent = activeWorkSummary(rooms, channels, terminals);
  $("restart-confirm-rooms").hidden = !rooms;
  $("restart-confirm-channels").hidden = !channels;
  $("restart-confirm-dialog").showModal();
}
$("cancel-restart").onclick = () => $("restart-confirm-dialog").close();
$("confirm-restart").onclick = () => {
  $("restart-confirm-dialog").close();
  toast("Restarting server. This page will reconnect automatically…");
  void restartServer(true);
};
async function restartServer(force = false) {
  restartingServer = true;
  $("restart-server").disabled = true;
  $("restart-server-side").disabled = true;
  $("server-status").textContent =
    "Restarting server. This page will reconnect automatically…";
  try {
    const old = await api("/restart", force ? { force: true } : {});
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      try {
        const response = await fetch("/api/health", {
          signal: AbortSignal.timeout(1500),
        });
        const health = await response.json();
        if (
          response.ok &&
          health.service === "council-of-bots" &&
          health.instance !== old.instance
        ) {
          location.reload();
          return;
        }
      } catch {}
    }
    throw new Error(
      "Could not reconnect. Start Council of Bots from your launcher, then reload this page.",
    );
  } catch (error) {
    restartingServer = false;
    $("restart-server-side").disabled = false;
    $("server-status").textContent = error.message;
    toast(error.message);
  }
}
$("restart-server").onclick = requestRestart;
$("restart-server-side").onclick = requestRestart;
// =========================================================
// Name Lists library
// =========================================================
let nameLibrary = { lists: [], platforms: [], deletedThemes: 0 };
let nameListFilter = "all", editingNameListId = null, confirmDeleteNameListId = null;
function applyNameLibrary(data) {
  nameLibrary = { lists: data.lists || [], platforms: data.platforms || [], deletedThemes: data.deletedThemes || 0 };
  $("name-list-total").textContent = nameLibrary.lists.length;
}
async function loadNameLists() {
  applyNameLibrary(await api("/name-lists"));
}
// Built-in IDs spell starred titles out, so "muppets" finds The M*ppets.
const nameListMatches = (list, query) =>
  `${list.title} ${list.builtIn ? list.id.replaceAll("-", " ") : ""} ${list.names.join(" ")}`.toLowerCase().includes(query);
const listPlatformLabel = (id) => nameLibrary.platforms.find((p) => p.id === id)?.label || id;
const nameListKind = (list) => (list.kind === "default" ? "Default" : list.builtIn ? "Theme" : "Your list");
function renderNameListFilters() {
  const count = (kind) => nameLibrary.lists.filter((list) => kind === "all" || list.kind === kind).length;
  $("name-list-filters").replaceChildren(...[["all", "All"], ["default", "Defaults"], ["theme", "Themes"]].map(([id, label]) => {
    const button = node("button", `${label} ${count(id)}`, "filter-pill" + (nameListFilter === id ? " active" : ""));
    button.type = "button";
    button.setAttribute("aria-pressed", String(nameListFilter === id));
    button.onclick = () => {
      nameListFilter = id;
      renderNameLists();
    };
    return button;
  }));
}
// Runs a library change, then shows the library the server sends back.
const nameListAction = (change, done) => safely(async () => {
  const data = await change();
  confirmDeleteNameListId = null;
  applyNameLibrary(data);
  renderNameLists();
  if (done) toast(done(data));
});
function renderNameLists() {
  renderNameListFilters();
  $("restore-name-lists").hidden = !nameLibrary.deletedThemes;
  $("restore-name-lists").textContent = `Restore deleted themes (${nameLibrary.deletedThemes})`;
  const query = $("name-list-search").value.trim().toLowerCase();
  const total = nameLibrary.lists.length;
  const matches = nameLibrary.lists.filter((list) =>
    (nameListFilter === "all" || list.kind === nameListFilter) && nameListMatches(list, query));
  $("name-list-count").textContent = matches.length === total ? `${total} lists` : `${matches.length} of ${total}`;
  const grid = $("name-list-grid");
  grid.replaceChildren();
  for (const list of matches) {
    const card = node("article", undefined, "persona-card name-list-card");
    const top = node("div", undefined, "persona-card-top");
    const head = node("div", undefined, "persona-card-head");
    const heading = node("h3"), open = node("button", list.title, "name-list-open");
    open.type = "button";
    open.title = `View or edit ${list.title}`;
    open.onclick = () => openNameListEditor(list);
    heading.append(open);
    head.append(heading, node("span", list.edited ? `${nameListKind(list)} · edited` : nameListKind(list), "persona-subtitle"));
    top.append(head);
    card.append(top);
    // On its own row: platform labels can be long.
    const secondaryFor = list.secondaryFor || [];
    if (list.usedBy.length || secondaryFor.length) {
      const used = node("div", undefined, "name-list-used");
      if (list.usedBy.length) used.append(node("span", `Used for ${list.usedBy.map(listPlatformLabel).join(", ")}`, "temp-pill"));
      if (secondaryFor.length) used.append(node("span", `Secondary for ${secondaryFor.map(listPlatformLabel).join(", ")}`, "temp-pill"));
      card.append(used);
    }
    card.append(node("p", list.names.join(", "), "persona-excerpt name-list-names"));
    const actions = node("div", undefined, "persona-card-actions");
    const button = (text, cls, onclick) => {
      const b = node("button", text, cls);
      b.type = "button";
      b.onclick = onclick;
      actions.append(b);
      return b;
    };
    if (confirmDeleteNameListId === list.id) {
      if (list.usedBy.length)
        actions.append(node("span", `${list.usedBy.map(listPlatformLabel).join(", ")} will go back to its default list.`, "aside-note"));
      if (secondaryFor.length)
        actions.append(node("span", `${secondaryFor.map(listPlatformLabel).join(", ")} will have no secondary list.`, "aside-note"));
      button("Confirm delete", "danger", nameListAction(
        () => api(`/name-lists/${encodeURIComponent(list.id)}`, undefined, true, "DELETE"),
        () => `Deleted ${list.title}.`,
      ));
      button("Keep", "text-button", () => {
        confirmDeleteNameListId = null;
        renderNameLists();
      });
    } else {
      button("View/Edit", "ghost-btn", () => openNameListEditor(list));
      button("Duplicate", "ghost-btn", () => openNameListEditor(list, { copy: true }));
      if (list.builtIn && list.edited)
        button("Reset", "ghost-btn", nameListAction(
          () => api(`/name-lists/${encodeURIComponent(list.id)}/reset`, {}),
          (data) => `${data.list.title} is back to its original names.`,
        ));
      if (list.kind !== "default")
        button("Delete", "ghost-btn danger", () => {
          confirmDeleteNameListId = list.id;
          renderNameLists();
        });
    }
    card.append(actions);
    grid.append(card);
  }
  if (!grid.children.length) grid.append(node("p", "No name lists match that search.", "aside-note"));
}
function nameListEditError(message = "") {
  $("name-list-edit-error").textContent = message;
  $("name-list-edit-error").hidden = !message;
}
function showNameListsBrowse() {
  editingNameListId = null;
  confirmDeleteNameListId = null;
  nameListEditError();
  $("name-list-editor").hidden = true;
  $("name-assign").hidden = true;
  $("name-lists-browse").hidden = false;
  $("name-list-tabs").hidden = false;
  $("name-lists-tab").setAttribute("aria-pressed", "true");
  $("name-assign-tab").setAttribute("aria-pressed", "false");
  renderNameLists();
}
function openNameListEditor(list = null, { copy = false } = {}) {
  editingNameListId = list && !copy ? list.id : null;
  $("name-list-editor-heading").textContent = editingNameListId ? `Edit ${list.title}` : copy ? `Copy of ${list.title}` : "Create a name list";
  $("save-name-list").textContent = editingNameListId ? "Save changes" : "Create list";
  $("name-list-title").value = !list ? "" : copy ? `${list.title} copy` : list.title;
  $("name-list-slots").replaceChildren(...(list?.names || Array(12).fill("")).map((name, slot) => {
    const letter = String.fromCharCode(65 + slot);
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.value = name;
    input.maxLength = 40;
    input.autocomplete = "off";
    input.setAttribute("aria-label", `Slot ${letter}`);
    label.append(node("span", letter), input);
    return label;
  }));
  nameListEditError();
  $("name-lists-browse").hidden = true;
  $("name-list-tabs").hidden = true;
  $("name-list-editor").hidden = false;
  $("name-list-title").focus();
}
$("name-list-editor").onsubmit = async (event) => {
  event.preventDefault();
  const body = {
    title: $("name-list-title").value,
    names: [...$("name-list-slots").querySelectorAll("input")].map((input) => input.value),
  };
  $("save-name-list").disabled = true;
  try {
    const data = editingNameListId
      ? await api(`/name-lists/${encodeURIComponent(editingNameListId)}`, body, true, "PUT")
      : await api("/name-lists", body);
    applyNameLibrary(data);
    toast(`${editingNameListId ? "Saved" : "Created"} ${data.list.title}.`);
    showNameListsBrowse();
  } catch (error) {
    nameListEditError(error.message);
  } finally {
    $("save-name-list").disabled = false;
  }
};
$("name-lists").onclick = safely(async () => {
  $("name-list-search").value = "";
  nameListFilter = "all";
  await loadNameLists();
  resetAssignDraft();
  showNameListsBrowse();
  $("name-lists-dialog").showModal();
  $("name-list-search").focus();
});
$("close-name-lists").onclick = () => $("name-lists-dialog").close();
$("name-list-search").oninput = renderNameLists;
$("new-name-list").onclick = () => openNameListEditor();
$("back-to-name-lists").onclick = $("cancel-name-list-edit").onclick = showNameListsBrowse;
$("restore-name-lists").onclick = nameListAction(
  () => api("/name-lists/restore", {}),
  (data) => `Restored ${data.restored} ${data.restored === 1 ? "theme" : "themes"}.`,
);

// Assign tab: each platform's primary list, and an optional secondary list that
// adds twelve more names after the primary's. Platforms can share a list.
// Changes stay in a draft until saved, so two platforms can swap lists.
let assignDraft = {}, assignSecondary = {}, assignDirty = false;
function resetAssignDraft() {
  assignDraft = Object.fromEntries(nameLibrary.platforms.map((p) => [p.id, `${p.id}-default`]));
  assignSecondary = Object.fromEntries(nameLibrary.platforms.map((p) => [p.id, ""]));
  for (const list of nameLibrary.lists) {
    for (const platform of list.usedBy) assignDraft[platform] = list.id;
    for (const platform of list.secondaryFor || []) assignSecondary[platform] = list.id;
  }
  assignDirty = false;
}
function assignError(message = "") {
  $("name-assign-error").textContent = message;
  $("name-assign-error").hidden = !message;
}
// A searchable list picker per platform. One is open at a time.
let openListPicker = null;
function closeListPicker({ focus = false } = {}) {
  if (!openListPicker) return;
  const { panel, button } = openListPicker;
  openListPicker = null;
  panel.hidden = true;
  button.setAttribute("aria-expanded", "false");
  if (focus) button.focus();
}
document.addEventListener("mousedown", (event) => {
  if (openListPicker && !openListPicker.root.contains(event.target)) closeListPicker();
});
// which is "primary" or "secondary". A secondary list can be left as None, and a
// platform's two lists can't be the same, so each picker leaves out the other's.
function listPicker(platform, label, which = "primary") {
  const secondary = which === "secondary";
  const draft = secondary ? assignSecondary : assignDraft, other = secondary ? assignDraft : assignSecondary;
  const root = node("div", undefined, "list-picker");
  const button = node("button", nameLibrary.lists.find((list) => list.id === draft[platform])?.title || (secondary ? "None" : ""), "list-picker-button");
  button.type = "button";
  button.id = secondary ? `name-assign-${platform}-secondary` : `name-assign-${platform}`;
  button.setAttribute("aria-haspopup", "listbox");
  button.setAttribute("aria-expanded", "false");
  const panel = node("div", undefined, "list-picker-panel");
  panel.hidden = true;
  const search = document.createElement("input");
  search.type = "search";
  search.placeholder = "Search by title or name…";
  search.setAttribute("aria-label", `Search ${which} name lists for ${label}`);
  const options = document.createElement("ul");
  options.id = `${button.id}-options`;
  options.setAttribute("role", "listbox");
  options.setAttribute("aria-label", `${secondary ? "Secondary" : "Primary"} name lists for ${label}`);
  search.setAttribute("aria-controls", options.id);
  panel.append(search, options);
  root.append(button, panel);
  let choices = [], active = -1;
  const choose = (list) => {
    draft[platform] = list?.id ?? "";
    assignDirty = true;
    assignError();
    closeListPicker();
    renderNameAssign();
    $(button.id).focus();
  };
  const highlight = (index) => {
    active = index;
    choices.forEach(({ item }, i) => item.classList.toggle("active", i === active));
    const current = choices[active]?.item;
    if (current) {
      search.setAttribute("aria-activedescendant", current.id);
      current.scrollIntoView({ block: "nearest" });
    } else search.removeAttribute("aria-activedescendant");
  };
  const render = () => {
    const query = search.value.trim().toLowerCase();
    options.replaceChildren();
    choices = [];
    if (secondary && (!query || "none".includes(query))) {
      const item = node("li", undefined, "list-picker-option");
      item.id = `${button.id}-none`;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(!draft[platform]));
      item.append(node("span", "None"), node("small", "Only the primary list's twelve names"));
      item.onmousedown = (event) => event.preventDefault();
      item.onclick = () => choose(null);
      choices.push({ item, list: null });
      options.append(item);
    }
    for (const [kind, heading] of [["default", "Defaults"], ["theme", "Themes"]]) {
      const group = nameLibrary.lists.filter((list) => list.kind === kind && list.id !== other[platform] && nameListMatches(list, query));
      if (!group.length) continue;
      const title = node("li", heading, "list-picker-heading");
      title.setAttribute("role", "presentation");
      options.append(title);
      for (const list of group) {
        // Platforms can share a list; say which others use it.
        const others = nameLibrary.platforms.map(({ id }) => id).filter((p) => p !== platform && (assignDraft[p] === list.id || assignSecondary[p] === list.id))
          .map((p) => assignDraft[p] === list.id ? listPlatformLabel(p) : `${listPlatformLabel(p)} (secondary)`);
        const item = node("li", undefined, "list-picker-option");
        item.id = `${button.id}-${list.id}`;
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", String(list.id === draft[platform]));
        item.append(node("span", list.title), node("small", others.length ? `Also used for ${others.join(", ")}` : list.names.slice(0, 4).join(", ") + "…"));
        item.onmousedown = (event) => event.preventDefault();
        item.onclick = () => choose(list);
        choices.push({ item, list });
        options.append(item);
      }
    }
    if (!options.children.length) options.append(node("li", "No name lists match that search.", "list-picker-empty"));
    highlight(Math.max(0, choices.findIndex(({ list }) => (list?.id ?? "") === draft[platform])));
  };
  button.onclick = () => {
    if (openListPicker?.root === root) return closeListPicker();
    closeListPicker();
    openListPicker = { root, panel, button };
    panel.hidden = false;
    button.setAttribute("aria-expanded", "true");
    search.value = "";
    render();
    search.focus();
  };
  search.oninput = render;
  search.onkeydown = (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (choices.length) highlight((active + (event.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (choices[active]) choose(choices[active].list);
    } else if (event.key === "Escape") {
      // Close the picker, not the dialog.
      event.preventDefault();
      event.stopPropagation();
      closeListPicker({ focus: true });
    }
  };
  return root;
}
function renderNameAssign() {
  closeListPicker();
  $("name-assign-rows").replaceChildren(...nameLibrary.platforms.map(({ id: platform, label }) => {
    if (!nameLibrary.lists.some((list) => list.id === assignDraft[platform])) assignDraft[platform] = `${platform}-default`;
    if (!nameLibrary.lists.some((list) => list.id === assignSecondary[platform])) assignSecondary[platform] = "";
    const row = node("div", undefined, "name-assign-row");
    const fieldLabel = node("label", label);
    fieldLabel.htmlFor = `name-assign-${platform}`;
    fieldLabel.id = `name-assign-${platform}-label`;
    const slot = (which, caption) => {
      const wrap = node("div", undefined, "name-assign-slot");
      const captionLabel = node("label", caption, "name-assign-caption");
      const picker = listPicker(platform, label, which);
      const button = picker.querySelector("button");
      captionLabel.htmlFor = button.id;
      captionLabel.id = `${button.id}-caption`;
      button.setAttribute("aria-labelledby", `${fieldLabel.id} ${captionLabel.id} ${button.id}`);
      wrap.append(captionLabel, picker);
      return wrap;
    };
    const names = (id) => nameLibrary.lists.find((list) => list.id === id)?.names || [];
    row.append(fieldLabel, slot("primary", "Primary"), slot("secondary", "Secondary"));
    const preview = [names(assignDraft[platform]).join(", ")];
    if (assignSecondary[platform]) preview.push(names(assignSecondary[platform]).join(", "));
    for (const [i, text] of preview.entries()) {
      row.append(node("p", i ? `Then ${text}` : text, "name-assign-names"));
    }
    return row;
  }));
}
function showNameAssign() {
  confirmDeleteNameListId = null;
  if (!assignDirty) resetAssignDraft();
  assignError();
  $("name-lists-browse").hidden = true;
  $("name-list-editor").hidden = true;
  $("name-assign").hidden = false;
  $("name-lists-tab").setAttribute("aria-pressed", "false");
  $("name-assign-tab").setAttribute("aria-pressed", "true");
  renderNameAssign();
}
$("name-lists-tab").onclick = showNameListsBrowse;
$("name-assign-tab").onclick = showNameAssign;
$("name-assign-defaults").onclick = () => {
  for (const platform of Object.keys(assignDraft)) {
    assignDraft[platform] = `${platform}-default`;
    assignSecondary[platform] = "";
  }
  assignDirty = true;
  assignError();
  renderNameAssign();
};
$("save-name-assign").onclick = async () => {
  $("save-name-assign").disabled = true;
  try {
    await api("/settings", { nameLists: assignDraft, secondaryNameLists: assignSecondary }, true, "PUT");
    await loadNameLists();
    resetAssignDraft();
    renderNameAssign();
    toast("Name list assignments saved.");
  } catch (error) {
    assignError(error.message);
  } finally {
    $("save-name-assign").disabled = false;
  }
};
// What the chosen File access means, under the choice.
const fileAccessNotes = {
  "project-read": "Orchestrators can read the project folder and nothing else, and can't change it.",
  "all-read": "Orchestrators can read every file on this computer, including Council's own folder with every agent's channel login, and can't change project files.",
  "project-write": "Orchestrators can read and change files in the project folder. Outside it, they can't read anything.",
  "all-write": "Orchestrators can read and change any file on this computer, including Council's own folder. Choose this only for work and agents you trust.",
};
function fileAccessNote() {
  const mode = $("file-access").value;
  const codex = mode.startsWith("project") ? " Codex agents can read every file whatever you choose: their sandbox limits only what they change." : "";
  $("file-access-note").textContent = `${fileAccessNotes[mode]} They can always write the channel's folder, kept for the next orchestrator, for handoff files and plans.${codex} Applies from an orchestrator's next start. Agents invited to a work channel from their own sessions keep their own permissions. Conversation agents don't use this setting: they can read every file except Council's own folder (Codex agents can read that too) and change only their conversation's shared folder.`;
}
$("file-access").onchange = fileAccessNote;
function guidanceEditor(id) {
  const editor = $(id);
  const reset = $(id + "-reset");
  let stock = "";
  function syncReset() {
    reset.hidden = editor.value === stock;
  }
  editor.addEventListener("input", syncReset);
  reset.onclick = () => {
    editor.value = stock;
    editor.focus();
    editor.scrollTop = 0;
    syncReset();
  };
  return {
    load(override, defaultText) {
      stock = defaultText;
      editor.value = override || stock;
      editor.scrollTop = 0;
      syncReset();
    },
    // Leave defaults unpinned so future versions can improve them.
    value: () => editor.value === stock ? "" : editor.value,
  };
}
const projectEditor = guidanceEditor("project-guidance");
const orchestratorEditor = guidanceEditor("orchestrator-guidance");
$("workspace-settings").onclick = safely(async () => {
  const settings = await api("/settings");
  $("human-name").value = settings.humanName || "Human";
  $("orchestrator-name").value = settings.orchestratorName || "Orchestrator";
  projectEditor.load(settings.projectGuidance, settings.defaultProjectGuidance);
  orchestratorEditor.load(settings.orchestratorGuidance, settings.defaultOrchestratorGuidance);
  $("randomize-names").checked = settings.randomizeNames === true;
  $("task-prefix").value = settings.taskPrefix || "COB";
  $("file-access").value = settings.fileAccess || "project-read";
  $("min-stint").value = settings.minStintMinutes ?? 180;
  $("max-stint").value = settings.maxStintMinutes ?? 360;
  fileAccessNote();
  $("workspace-settings-error").hidden = true;
  $("workspace-settings-dialog").showModal();
  $("workspace-settings-dialog").querySelector(".workspace-settings-body").scrollTop = 0;
});
$("workspace-settings-cancel").onclick = () =>
  $("workspace-settings-dialog").close();
$("workspace-settings-form").onsubmit = async (event) => {
  event.preventDefault();
  const button =
    event.submitter ||
    $("workspace-settings-form").querySelector('button[type="submit"]');
  if (button) button.disabled = true;
  try {
    await api(
      "/settings",
      {
        humanName: $("human-name").value, orchestratorName: $("orchestrator-name").value,
        projectGuidance: projectEditor.value(), orchestratorGuidance: orchestratorEditor.value(),
        randomizeNames: $("randomize-names").checked, taskPrefix: $("task-prefix").value, fileAccess: $("file-access").value,
        minStintMinutes: Number($("min-stint").value), maxStintMinutes: Number($("max-stint").value),
      },
      true,
      "PUT",
    );
    $("workspace-settings-dialog").close();
    toast("Workspace settings saved");
  } catch (error) {
    $("workspace-settings-error").textContent = error.message;
    $("workspace-settings-error").hidden = false;
  } finally {
    if (button) button.disabled = false;
  }
};
