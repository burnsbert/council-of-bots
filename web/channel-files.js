export const CATEGORY_LABELS = {
  notes: "Notes", "tech-design": "Tech design", "project-plan": "Project plan", report: "Report",
  handoff: "Handoff", review: "Review", other: "Other",
};
const TEXT_TYPES = /^(text\/|application\/json)/;

export function sizeLabel(bytes) {
  if (bytes == null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// Where a file is, as the list shows it. Project files say so; channel-folder
// files are the default.
export function locationLabel(file) {
  return file.root === "project" ? `Project: ${file.relPath}` : file.relPath;
}

// Who put the file in the list.
export function authorLabel(file) {
  if (!file.registered) return "Found in the channel folder";
  return `Added by ${file.registeredByName || "a former member"}`;
}

// A blob for the Raw view. Never a type the browser would run: HTML and
// anything unknown open as plain text.
export function rawBlobType(contentType = "") {
  if (/html|javascript|xml|svg/i.test(contentType)) return "text/plain; charset=utf-8";
  if (contentType === "application/pdf" || TEXT_TYPES.test(contentType)) return contentType;
  return "text/plain; charset=utf-8";
}

// The Files tab: documents agents made for the human, registered or found in
// the channel folder, with an in-app preview.
export function createFilesUI({ api, node, getState, renderMarkdown, fetchRaw, toast = () => {} }) {
  const $ = (id) => document.getElementById(id), host = $("channel-files-board");
  let files = [], channelId = null, renderKey = "", loading = null, stale = true, loadedAt = 0;
  host.innerHTML = `<div class="channel-task-toolbar"><div><h2>Files</h2><p class="channel-help">Notes, designs, plans, reports and handoffs the agents made for you. Files in the channel folder appear automatically.</p></div><label class="channel-task-filter">Show <select id="channel-files-filter"><option value="all">All files</option>${Object.entries(CATEGORY_LABELS).map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></label></div><p id="channel-files-error" role="alert" hidden></p><div id="channel-files-list" aria-live="polite"></div>`;
  const dialog = document.createElement("dialog");
  dialog.id = "channel-file-dialog"; dialog.className = "channel-dialog channel-file-dialog";
  dialog.setAttribute("aria-labelledby", "channel-file-heading");
  dialog.innerHTML = `<div class="channel-task-title-row"><h2 id="channel-file-heading"></h2><button type="button" id="channel-file-close" class="channel-dialog-x" aria-label="Close preview">×</button></div><p id="channel-file-meta" class="channel-help"></p><p id="channel-file-note" class="channel-help" hidden></p><div id="channel-file-body" class="channel-file-body"></div><div class="channel-dialog-actions"><button type="button" id="channel-file-copy">Copy path</button><button type="button" id="channel-file-raw">Open raw</button><button type="button" id="channel-file-done" class="primary">Close</button></div>`;
  document.body.append(dialog);
  let previewing = null;
  const error = (message) => { $("channel-files-error").textContent = message || ""; $("channel-files-error").hidden = !message; };
  const tab = () => { $("channel-files-tab").textContent = `Files (${files.filter((f) => !f.missing).length})`; };
  async function load(id) {
    if (loading?.id === id) return loading.promise;
    const promise = api(`/channels/${id}/files`).then((result) => {
      if (getState()?.channel.id !== id) return;
      files = result.files || []; channelId = id; stale = false; loadedAt = Date.now(); error(); tab(); draw();
    }).catch((e) => { if (getState()?.channel.id === id) error(e.message); })
      .finally(() => { if (loading?.id === id) loading = null; });
    loading = { id, promise };
    return promise;
  }
  async function copyPath(file) {
    try { await navigator.clipboard.writeText(file.path); toast("Path copied"); }
    catch { toast(file.path); }
  }
  async function openRaw(file) {
    // The raw route needs the session token, so a plain link cannot reach it.
    // Fetch it and open the bytes under a type the browser will not run.
    const view = window.open("", "_blank");
    try {
      const response = await fetchRaw(`/channels/${channelId}/files/${file.id}/raw`);
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `Could not open ${file.title}`);
      const blob = new Blob([await response.arrayBuffer()], { type: rawBlobType(response.headers.get("Content-Type") || "") });
      const url = URL.createObjectURL(blob);
      if (view) view.location = url; else window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) { view?.close(); toast(e.message); }
  }
  async function preview(file) {
    previewing = file;
    $("channel-file-heading").textContent = file.title;
    $("channel-file-meta").textContent = [CATEGORY_LABELS[file.category] || file.category, locationLabel(file), sizeLabel(file.size)].filter(Boolean).join(" · ");
    $("channel-file-note").hidden = true;
    $("channel-file-body").replaceChildren(node("p", "Loading…", "channel-help"));
    dialog.showModal();
    try {
      const result = await api(`/channels/${channelId}/files/${file.id}/content`);
      if (previewing !== file) return;
      const body = $("channel-file-body");
      if (result.text == null) body.replaceChildren(node("p", "This file has no text preview. Open raw to view it.", "channel-help"));
      // Markdown renders; everything else, HTML included, is shown as text.
      else if (/\.md$/i.test(file.path)) body.replaceChildren(renderMarkdown(result.text));
      else body.replaceChildren(node("pre", result.text, "channel-file-text"));
      if (result.truncated) { $("channel-file-note").textContent = "Preview shows the first 512 KB. Open raw for the whole file."; $("channel-file-note").hidden = false; }
    } catch (e) {
      if (previewing === file) $("channel-file-body").replaceChildren(node("p", e.message, "channel-help"));
    }
  }
  const close = () => { previewing = null; dialog.close(); };
  $("channel-file-close").onclick = close; $("channel-file-done").onclick = close;
  $("channel-file-copy").onclick = () => previewing && copyPath(previewing);
  $("channel-file-raw").onclick = () => previewing && openRaw(previewing);
  $("channel-files-filter").onchange = () => { renderKey = ""; draw(); };
  function button(parent, label, callback) { const b = node("button", label); b.type = "button"; b.onclick = callback; parent.append(b); return b; }
  function draw() {
    const state = getState(); if (!state || channelId !== state.channel.id) return;
    const filter = $("channel-files-filter").value;
    const key = JSON.stringify([files, filter]);
    if (key === renderKey) return; renderKey = key;
    const visible = files.filter((f) => filter === "all" || f.category === filter);
    const list = $("channel-files-list"); list.replaceChildren();
    if (!visible.length) list.append(node("p", files.length ? "No files in this category." : "No files yet. Agents can save notes, designs, plans, reports and handoffs in the channel folder, or register files from the project folder.", "channel-help"));
    for (const f of visible) {
      const card = node("article", undefined, "channel-task-card channel-file-card"); card.dataset.fileId = f.id;
      const header = node("div", undefined, "channel-task-title-row");
      const title = node("button", f.title, "channel-file-title"); title.type = "button"; title.disabled = f.missing; title.onclick = () => preview(f);
      header.append(title, node("span", CATEGORY_LABELS[f.category] || f.category, `channel-task-state channel-file-category channel-file-${f.category}`));
      card.append(header);
      if (f.description) card.append(node("p", f.description, "channel-task-text"));
      // The path says where the file is; it is left out when the title already says it.
      if (locationLabel(f) !== f.title) card.append(node("code", locationLabel(f), "channel-file-path"));
      const meta = [authorLabel(f), f.taskId && `Task ${f.taskId}`, f.modifiedAt && `Modified ${new Date(f.modifiedAt).toLocaleString()}`, sizeLabel(f.size)].filter(Boolean).join(" · ");
      card.append(node("small", f.missing ? `${meta} · file no longer exists` : meta));
      const actions = node("div", undefined, "channel-file-actions");
      if (!f.missing) { button(actions, "Preview", () => preview(f)); button(actions, "Open raw", () => openRaw(f)); }
      button(actions, "Copy path", () => copyPath(f));
      card.append(actions);
      list.append(card);
    }
  }
  return {
    // Called on every channel refresh. The list walks the channel folder, so
    // while the tab is closed it is fetched at most every 30 seconds, for the count.
    render(visible) {
      const id = getState()?.channel.id; if (!id) return;
      if (id !== channelId) { files = []; renderKey = ""; stale = true; tab(); }
      if (stale || (visible && Date.now() - loadedAt > 5_000) || Date.now() - loadedAt > 30_000) load(id); else draw();
    },
    event(e) {
      if (e.type !== "file.registered") return;
      stale = true;
      if (!host.hidden && getState()?.channel.id) load(getState().channel.id);
    },
    reset() { files = []; channelId = null; renderKey = ""; stale = true; loadedAt = 0; error(); if (dialog.open) close(); },
  };
}
