import { createHash } from "node:crypto";
import { constants, createReadStream, existsSync, fstatSync, lstatSync, openSync, readSync, closeSync, readdirSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep, basename } from "node:path";
import { fail, string } from "./store.js";
import { channelFolder } from "./session-access.js";
import { memberName } from "./channel-names.js";

export const PREVIEW_LIMIT = 512 * 1024;
export const CATEGORIES = ["requirements", "research", "notes", "tech-design", "reference", "image", "design", "project-plan", "report", "handoff", "review", "other"];
const MAX_DEPTH = 4, MAX_FILES = 500;
const TYPES = {
  ".md": "text/markdown; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".csv": "text/csv; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".pdf": "application/pdf",
  // Served as text so no page an agent wrote can run in the Council origin.
  ".html": "text/plain; charset=utf-8",
};
// Support explicitly registered images without discovering every project asset.
const RAW_TYPES = {
  ...TYPES, ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".bmp": "image/bmp",
};
// Open the checked real path without following a link swapped in since.
const openChecked = (path) => openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
const TEXT = new Set([".md", ".txt", ".csv", ".json", ".html"]);

// Keep the complete inventory available for lookup and task links.
const featuredCategories = new Set(["requirements", "research", "tech-design", "project-plan", "report", "handoff"]);
export function featuredFile(file) {
  if (file.missing || file.status === "superseded") return false;
  if (file.key) return true;
  if (!file.registered) return /^handoff\.md$/i.test(file.relPath);
  if (file.registeredBy == null && /^session-report-.*\.md$/i.test(file.relPath)) return false;
  if (["reference", "image", "design"].includes(file.category)) return true;
  // A filename like design.js can be auto-categorized as a tech design.
  return featuredCategories.has(file.category) && /\.(mdx?|txt|pdf|html?|docx?|odt|rtf|pptx?|xlsx?|csv|rst|adoc)$/i.test(file.relPath);
}

export function fileHighlights(files) {
  return files.filter(featuredFile).sort((a, b) => Number(!!b.key) - Number(!!a.key));
}

// A guess at what a discovered file is, from its name.
export function guessCategory(path) {
  const name = basename(path).toLowerCase();
  if (/\.(png|jpe?g|gif|webp|avif|bmp|tiff?|svg)$/.test(name)) return "image";
  if (/\.(fig|sketch|psd|xd)$/.test(name)) return "design";
  if (/handoff|start-here/.test(name)) return "handoff";
  if (/requirements|prd/.test(name)) return "requirements";
  if (/research/.test(name)) return "research";
  if (/review/.test(name)) return "review";
  if (/design|architecture|tech-?spec/.test(name)) return "tech-design";
  if (/plan|roadmap|brief|proposal/.test(name)) return "project-plan";
  if (/report|findings|summary|audit/.test(name)) return "report";
  if (/note/.test(name)) return "notes";
  return "other";
}
const idFor = (realPath) => createHash("sha256").update(realPath).digest("hex").slice(0, 16);
const inside = (root, path) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);

// Files agents made at least partly for the human: notes, designs, plans,
// reports, handoffs. Registered files carry a title and category; anything
// human-facing in the channel folder is listed without registering. Every read
// resolves the real path again and refuses anything outside the channel folder
// or the channel's project folder.
export class ChannelFiles {
  constructor(channels) {
    this.channels = channels;
    channels.db.exec(`CREATE TABLE IF NOT EXISTS channel_files(
      channelId TEXT NOT NULL REFERENCES channels(id), id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(channelId,id));`);
  }
  folder(channelId) { return channelFolder(this.channels.root, channelId); }
  // The real roots a file may live under, by name. The channel folder must be
  // where Council of Bots put it: a folder swapped for a link elsewhere would
  // otherwise make its destination trusted, so it fails closed.
  roots(channelId) {
    const channel = this.channels.channel(channelId), roots = [];
    const real = (p) => { try { return realpathSync(p); } catch { return null; } };
    const folder = real(this.folder(channelId));
    if (folder && folder !== channelFolder(realpathSync(this.channels.root), channelId))
      fail(403, "The channel folder has been redirected; its files are unavailable until it is restored");
    if (folder) roots.push({ name: "channel", path: folder });
    if (channel.projectPath && isAbsolute(channel.projectPath)) {
      const project = real(channel.projectPath);
      if (project) roots.push({ name: "project", path: project });
    }
    return roots;
  }
  // Resolve a path to a real file under one of the roots, or fail.
  locate(channelId, path) {
    const absolute = isAbsolute(path) ? path : resolve(this.folder(channelId), path);
    if (!existsSync(absolute)) {
      // Name what failed without saying whether a file exists outside the roots.
      // Check against the roots as named as well as resolved: the path was built
      // from the unresolved folder, which may sit behind a link (/var → /private/var).
      const project = this.channels.channel(channelId).projectPath;
      const named = [this.folder(channelId), ...(project && isAbsolute(project) ? [project] : []), ...this.roots(channelId).map((r) => r.path)];
      if (!named.some((r) => inside(resolve(r), resolve(absolute))))
        fail(403, "Files must be inside the channel folder or the project folder");
      fail(404, "File not found");
    }
    const real = realpathSync(absolute);
    const root = this.roots(channelId).find((r) => inside(r.path, real));
    if (!root) fail(403, "Files must be inside the channel folder or the project folder");
    const stat = statSync(real);
    if (!stat.isFile()) fail(400, "Only regular files can be listed");
    return { realPath: real, root: root.name, relPath: relative(root.path, real).split(sep).join("/"), size: stat.size, modifiedAt: Math.round(stat.mtimeMs) };
  }
  registered(channelId) {
    return this.channels.all("SELECT data FROM channel_files WHERE channelId=? ORDER BY rowid", channelId).map((r) => JSON.parse(r.data));
  }
  register(channelId, agent, input = {}) {
    const actorId = this.channels.tasks.actor(channelId, agent);
    const path = string(input.path, "path", 4000);
    const category = input.category == null || input.category === "" ? null : input.category;
    if (category != null && !CATEGORIES.includes(category)) fail(400, `category must be one of ${CATEGORIES.join(", ")}`);
    const taskId = input.taskId == null || input.taskId === "" ? null : this.channels.tasks.get(channelId, string(input.taskId, "taskId", 40)).id;
    const title = input.title == null || input.title === "" ? null : string(input.title, "title", 200);
    const description = input.description == null || input.description === "" ? "" : string(input.description, "description", 2000);
    const name = actorId === "human" ? "Human" : memberName(this.channels.agent(channelId, actorId));
    return this.store(channelId, path, { title, category, description, taskId, by: actorId, byName: name }).file;
  }
  // Server-side registration of a handoff the server itself wrote, for
  // continuing an ended channel. It skips the writable check on purpose; agents
  // and the human use register, which refuses ended channels. It opens no
  // transaction of its own, so it can run inside the caller's. With
  // publish false the caller emits the returned event after it commits.
  registerHandoff(channelId, absolutePath, { title, description = "", publish = true } = {}) {
    this.channels.channel(channelId);
    if (typeof absolutePath !== "string" || !isAbsolute(absolutePath)) fail(400, "A handoff path must be absolute");
    return this.store(channelId, absolutePath, { title: title || null, category: "handoff", description, taskId: null, by: null, byName: "Council of Bots", publish });
  }
  // The registration of the file at a path, or null if it isn't registered.
  registration(channelId, path) {
    const row = this.channels.get("SELECT data FROM channel_files WHERE channelId=? AND id=?", channelId, idFor(this.locate(channelId, path).realPath));
    return row ? JSON.parse(row.data) : null;
  }
  // key: true makes a newly registered file a key document. Registering a file
  // again keeps whether it is key, current or superseded.
  store(channelId, path, { title, category, description, taskId, by, byName, publish = true, key = false }) {
    const found = this.locate(channelId, path);
    const id = idFor(found.realPath);
    const prior = this.channels.get("SELECT data FROM channel_files WHERE channelId=? AND id=?", channelId, id);
    const before = prior ? JSON.parse(prior.data) : {};
    const file = {
      id, channelId, path: found.realPath, root: found.root, relPath: found.relPath,
      title: title || basename(found.realPath), category: category || guessCategory(found.realPath),
      description, taskId, registeredBy: by, registeredByName: byName, registeredAt: this.channels.now(),
      key: before.status === "superseded" ? false : !!(before.key || key), status: before.status || "current", supersededBy: before.supersededBy || null,
    };
    this.channels.run(
      "INSERT INTO channel_files(channelId,id,data) VALUES(?,?,?) ON CONFLICT(channelId,id) DO UPDATE SET data=excluded.data",
      channelId, id, JSON.stringify(file));
    const event = this.channels.event(channelId, "file.registered",
      { file: { id, title: file.title, category: file.category, relPath: file.relPath, taskId } }, by, null, publish);
    return { file: this.describe(file), event };
  }
  // The canonical documents: key and current. The team lead and the human
  // choose them; anyone may register a file.
  // One whose file is gone stays listed, marked missing, until the lead replaces or removes it.
  keyFiles(channelId) {
    return this.registered(channelId).filter((f) => f.key && f.status !== "superseded")
      .map((f) => ({ id: f.id, title: f.title, category: f.category, relPath: f.relPath, description: (f.description || "").slice(0, 300), ...(this.describe(f).missing ? { missing: true } : {}) }));
  }
  update(channelId, agent, fileId, input = {}) {
    const c = this.channels, actorId = c.tasks.actor(channelId, agent);
    if (actorId !== "human" && actorId !== c.teamLeadId(channelId)) fail(403, "Only the team lead or the human can choose key documents; ask the team lead");
    if (!["set_key", "unset_key", "supersede"].includes(input.action)) fail(400, "action must be set_key, unset_key or supersede");
    const name = actorId === "human" ? "Human" : memberName(c.agent(channelId, actorId));
    const events = [];
    let result;
    c.db.exec("SAVEPOINT channel_files_change");
    try {
      // A file only found in the channel folder is registered on the way. A
      // file that is gone can still be removed or replaced, but not made key.
      const record = (id, gone = false) => {
        const listed = this.find(channelId, id);
        if (listed.missing && !gone) fail(409, `${listed.title} no longer exists`);
        if (!listed.registered) events.push(this.store(channelId, listed.path, { title: null, category: listed.category, description: "", taskId: null, by: actorId, byName: name, publish: false }).event);
        return JSON.parse(c.get("SELECT data FROM channel_files WHERE channelId=? AND id=?", channelId, listed.id).data);
      };
      const save = (file) => c.run("UPDATE channel_files SET data=? WHERE channelId=? AND id=?", JSON.stringify(file), channelId, file.id);
      const file = record(string(fileId, "fileId", 40), input.action !== "set_key");
      const changed = [file];
      if (input.action === "set_key") Object.assign(file, { key: true, status: "current", supersededBy: null });
      else if (input.action === "unset_key") file.key = false;
      else {
        const replacement = record(string(input.by, "by (the replacement's file ID)", 40));
        if (replacement.id === file.id) fail(400, "A document can't supersede itself");
        Object.assign(file, { key: false, status: "superseded", supersededBy: replacement.id });
        Object.assign(replacement, { key: true, status: "current", supersededBy: null });
        changed.push(replacement);
      }
      for (const f of changed) save(f);
      events.push(c.event(channelId, "file.updated", { action: input.action, actorId, files: changed.map(({ id, title, category, relPath, key, status, supersededBy }) => ({ id, title, category, relPath, key, status, supersededBy })) }, actorId === "human" ? "human" : actorId, null, false));
      result = this.describe(file);
      c.db.exec("RELEASE channel_files_change");
    } catch (error) { c.db.exec("ROLLBACK TO channel_files_change; RELEASE channel_files_change"); throw error; }
    for (const event of events) c.emit("event", event);
    return result;
  }
  // What the list shows for a file, with its current size and time.
  describe(file) {
    try {
      const real = realpathSync(file.path), stat = statSync(real);
      if (real !== file.path || !stat.isFile()) return { ...file, missing: true };
      return { ...file, registered: file.registered ?? true, size: stat.size, modifiedAt: Math.round(stat.mtimeMs), missing: false };
    } catch { return { ...file, registered: file.registered ?? true, missing: true }; }
  }
  // Human-facing files in the channel folder, walked to a bounded depth and count.
  discover(channelId) {
    const root = this.roots(channelId).find((r) => r.name === "channel");
    if (!root) return [];
    const found = [];
    const walk = (dir, depth) => {
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (found.length >= MAX_FILES) return;
        if (entry.name.startsWith(".")) continue;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) { if (depth < MAX_DEPTH) walk(full, depth + 1); continue; }
        if (!TYPES[extname(entry.name).toLowerCase()]) continue;
        let real;
        try { real = realpathSync(full); if (!inside(root.path, real) || !statSync(real).isFile()) continue; } catch { continue; }
        const stat = lstatSync(real);
        found.push({
          id: idFor(real), channelId, path: real, root: "channel", relPath: relative(root.path, real).split(sep).join("/"),
          title: basename(real), category: guessCategory(real), description: "", taskId: null,
          registeredBy: null, registeredByName: null, registeredAt: null, registered: false,
          size: stat.size, modifiedAt: Math.round(stat.mtimeMs), missing: false,
        });
      }
    };
    walk(root.path, 0);
    return found;
  }
  list(channelId) {
    this.channels.channel(channelId);
    const registered = this.registered(channelId).map((f) => this.describe(f));
    const seen = new Set(registered.map((f) => f.id));
    return [...registered, ...this.discover(channelId).filter((f) => !seen.has(f.id))]
      .sort((a, b) => (b.modifiedAt || 0) - (a.modifiedAt || 0));
  }
  find(channelId, id) {
    const file = this.list(channelId).find((f) => f.id === id);
    if (!file) fail(404, "File not found in this channel");
    return file;
  }
  // The file as it is now: located again, so a swapped link is caught.
  current(channelId, id) {
    const file = this.find(channelId, id);
    if (!existsSync(file.path)) fail(404, "File no longer exists");
    const found = this.locate(channelId, file.path);
    if (found.realPath !== file.path) fail(403, "File has moved outside where it was listed");
    return { file, found };
  }
  content(channelId, id) {
    const { file, found } = this.current(channelId, id);
    const ext = extname(found.realPath).toLowerCase();
    if (!TEXT.has(ext)) return { file, text: null, truncated: false, contentType: RAW_TYPES[ext] };
    const length = Math.min(found.size, PREVIEW_LIMIT), buffer = Buffer.alloc(length);
    const fd = openChecked(found.realPath);
    try { readSync(fd, buffer, 0, length, 0); } finally { closeSync(fd); }
    return { file, text: buffer.toString("utf8"), truncated: found.size > PREVIEW_LIMIT, contentType: TYPES[ext] };
  }
  raw(channelId, id) {
    const { found } = this.current(channelId, id);
    return { path: found.realPath, size: found.size, contentType: RAW_TYPES[extname(found.realPath).toLowerCase()] || "application/octet-stream" };
  }
  // Handoff documents, for continuing the work in a new channel.
  findHandoffFiles(channelId) {
    return this.list(channelId).filter((f) => !f.missing && (f.category === "handoff" || /^handoff.*\.md$/i.test(basename(f.path))));
  }
}

const FILE_ROUTE = /^files\/([a-f0-9]{16})(?:\/(content|raw))?$/;
// Routes under /api/channels/:id/ for src/channel-http.js. filesGet returns
// the response body, true when it has already answered (raw bytes), or
// undefined when the path is not a files route.
export function filesGet(channels, id, action, res, highlights = false) {
  if (action === "files") {
    const files = channels.files.list(id);
    return { files: highlights ? fileHighlights(files) : files.map((file) => ({ ...file, featured: featuredFile(file) })) };
  }
  const match = FILE_ROUTE.exec(action);
  if (!match) return undefined;
  const [, fileId, view] = match;
  if (!view) return channels.files.find(id, fileId);
  if (view === "content") return channels.files.content(id, fileId);
  sendRaw(res, channels.files.raw(id, fileId));
  return true;
}
export function filesPost(channels, id, agent, action, body = {}) {
  if (action === "files") return channels.files.register(id, agent, body);
  const match = FILE_ROUTE.exec(action);
  if (match && !match[2]) return channels.files.update(id, agent, match[1], body);
}
// File reads stay open to members of an ended channel.
export const filesReadable = (action) => action === "files" || FILE_ROUTE.test(action);
// The file's bytes, under headers that keep the browser from running them.
export function sendRaw(res, { path, contentType }) {
  const fd = openChecked(path);
  res.writeHead(200, {
    "Content-Type": contentType, "Content-Length": fstatSync(fd).size,
    "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'",
    "Content-Disposition": "inline", "Cache-Control": "no-store",
  });
  const stream = createReadStream(null, { fd });
  stream.on("error", () => res.destroy());
  stream.pipe(res);
}

// What a joining agent is told about the Files tab.
export function filesInstructions(api) {
  return `## Files for the human
Start with keyFiles in the channel snapshot. Use GET ${api}/files?view=highlights for selected documents, references, images and designs. Use the full inventory only to find a specific file.
- To give a file a title, category or task, or to list a file from the project folder, POST ${api}/files with {"path":"absolute path, or a path relative to the channel folder","title":"short title","category":"${CATEGORIES.join("|")}","description":"one line","taskId":"optional task ID"}. Registering the same file again updates it.
- GET ${api}/files includes working files found automatically in the channel folder. Only files inside the channel folder or the project folder can be listed or read.
- Key documents are the canonical references, such as the current requirements and design; the channel snapshot lists them as keyFiles. Read them before planning or building. Only the team lead and the human choose them: POST ${api}/files/FILE_ID with {"action":"set_key"}, {"action":"unset_key"} or {"action":"supersede","by":"REPLACEMENT_FILE_ID"} (the replacement becomes key). A key document marked missing has been deleted or moved: the team lead replaces it with supersede or removes it with unset_key. Others ask the team lead. Keep working notes out of the key documents.
- Put documents in the channel folder unless the brief says to keep them in the project folder; both are listed.
- When the work is ending, write HANDOFF.md in the channel folder so the human can continue in a new channel.
`;
}
