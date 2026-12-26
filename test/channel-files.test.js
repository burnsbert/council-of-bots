import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Channels } from "../src/channels.js";
import { ChannelFiles, PREVIEW_LIMIT, filesGet, filesPost, filesReadable } from "../src/channel-files.js";
import { PassThrough } from "node:stream";
import { once } from "node:events";
import { channelFolder } from "../src/session-access.js";

const status = (code) => (error) => error.status === code;
const directoryLink = (target, path) => symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir");
function fileLink(t, target, path) {
  try {
    symlinkSync(target, path, "file");
    return true;
  } catch (error) {
    if (process.platform !== "win32" || error.syscall !== "symlink" || error.code !== "EPERM") throw error;
    t.skip("Windows denied file symlink creation. Directory junction checks run separately.");
    return false;
  }
}

function fixture(t, { project = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "council-files-"));
  const outside = mkdtempSync(join(tmpdir(), "council-files-outside-"));
  const projectPath = project ? mkdtempSync(join(tmpdir(), "council-files-project-")) : undefined;
  const c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  const files = new ChannelFiles(c);
  t.after(() => { c.close(); for (const d of [root, outside, projectPath]) if (d) rmSync(d, { recursive: true, force: true }); });
  const id = c.create({ title: "Files", ...(projectPath && { projectPath }) }).channel.id;
  const folder = channelFolder(root, id);
  mkdirSync(folder, { recursive: true });
  const put = (base, rel, text = "# hi\n") => { const p = join(base, rel); mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, text); return p; };
  const alice = c.agent(id, c.join(id, { invite: c.channel(id).invite, name: "Alice", engine: "codex", sessionName: "a" }).self.id);
  return { c, id, files, folder, outside, projectPath, put, alice, root };
}

test("human-facing files in the channel folder are listed without registering them", (t) => {
  const { id, files, folder, put } = fixture(t);
  put(folder, "HANDOFF.md"); put(folder, "design/DESIGN-api.md"); put(folder, "notes.txt");
  put(folder, "report.pdf", "%PDF"); put(folder, "data.csv", "a,b"); put(folder, "page.html", "<p>x</p>");
  put(folder, "run.log", "skip"); put(folder, "script.js", "skip"); put(folder, ".secret.md", "skip");
  put(folder, ".hidden/inside.md", "skip");
  const list = files.list(id);
  const paths = list.map((f) => f.relPath).sort();
  assert.deepEqual(paths, ["HANDOFF.md", "data.csv", "design/DESIGN-api.md", "notes.txt", "page.html", "report.pdf"]);
  const byPath = Object.fromEntries(list.map((f) => [f.relPath, f]));
  assert.equal(byPath["HANDOFF.md"].category, "handoff");
  assert.equal(byPath["design/DESIGN-api.md"].category, "tech-design");
  assert.equal(byPath["notes.txt"].category, "notes");
  assert.equal(byPath["HANDOFF.md"].registered, false);
  assert.equal(byPath["HANDOFF.md"].root, "channel");
  assert.ok(byPath["HANDOFF.md"].modifiedAt > 0);
  assert.ok(byPath["HANDOFF.md"].size > 0);
});

test("a channel with no folder yet lists nothing rather than failing", (t) => {
  const { c, files } = fixture(t);
  const other = c.create({ title: "Empty" }).channel.id;
  assert.deepEqual(files.list(other), []);
});

test("registering a file adds a title, category, author and task, and re-registering updates it", (t) => {
  const { c, id, files, folder, put, alice } = fixture(t);
  put(folder, "plan.md");
  const task = c.tasks.create(id, alice, { title: "Plan" });
  let f = files.register(id, alice, { path: "plan.md", title: "Project plan", category: "project-plan", description: "Phases", taskId: task.id });
  assert.equal(f.title, "Project plan"); assert.equal(f.category, "project-plan"); assert.equal(f.taskId, task.id);
  assert.equal(f.registeredBy, alice.id); assert.equal(f.registeredByName, "Alice");
  f = files.register(id, null, { path: join(folder, "plan.md"), title: "Plan v2", category: "project-plan" });
  const list = files.list(id);
  assert.equal(list.length, 1, "the same file is listed once, registered and discovered");
  assert.equal(list[0].title, "Plan v2"); assert.equal(list[0].registered, true);
  assert.ok(c.get("SELECT 1 FROM channel_events WHERE channelId=? AND type='file.registered'", id));
});

test("registration rejects unknown categories, missing files, folders and unknown tasks", (t) => {
  const { id, files, folder, put, alice } = fixture(t);
  put(folder, "a.md"); mkdirSync(join(folder, "dir.md"));
  assert.throws(() => files.register(id, alice, { path: "a.md", category: "secret" }), status(400));
  assert.throws(() => files.register(id, alice, { path: "nope.md" }), status(404));
  assert.throws(() => files.register(id, alice, { path: "dir.md" }), status(400));
  assert.throws(() => files.register(id, alice, { path: "a.md", taskId: "COB-99" }), status(404));
  assert.throws(() => files.register(id, alice, {}), status(400));
});

test("files outside the channel folder and project folder cannot be registered or read", (t) => {
  const { id, files, folder, outside, put, alice } = fixture(t);
  const secret = put(outside, "secret.md", "secret");
  assert.throws(() => files.register(id, alice, { path: secret }), status(403));
  assert.throws(() => files.register(id, alice, { path: "../../../etc/hosts" }), status(403));
  directoryLink(outside, join(folder, "links"));
  assert.throws(() => files.register(id, alice, { path: "links/secret.md" }), status(403));
  assert.equal(files.list(id).some((f) => f.path === realpathSync(secret) || f.relPath.startsWith("..")), false);
});

test("an escaping file symlink cannot be registered or discovered", (t) => {
  const { id, files, folder, outside, put, alice } = fixture(t);
  const secret = put(outside, "secret.md", "secret");
  if (!fileLink(t, secret, join(folder, "link.md"))) return;
  assert.throws(() => files.register(id, alice, { path: "link.md" }), status(403));
  const listed = files.list(id);
  assert.equal(listed.some((f) => f.path === realpathSync(secret) || f.relPath.startsWith("..")), false, "an escaping link is not discovered");
});

test("files in the project folder may be registered and read when the channel has one", (t) => {
  const { id, files, projectPath, put, alice } = fixture(t, { project: true });
  const doc = put(projectPath, "docs/TECH-DESIGN.md", "# Design");
  const f = files.register(id, alice, { path: doc, category: "tech-design" });
  assert.equal(f.root, "project"); assert.equal(f.relPath, "docs/TECH-DESIGN.md");
  assert.equal(files.content(id, f.id).text, "# Design");
});

test("content re-checks a registered file when a parent directory is swapped for a link", (t) => {
  const { id, files, folder, outside, put, alice } = fixture(t);
  const dir = join(folder, "current");
  put(dir, "notes.md", "first");
  const f = files.register(id, alice, { path: "current/notes.md" });
  assert.equal(files.content(id, f.id).text, "first");
  rmSync(dir, { recursive: true });
  put(outside, "notes.md", "stolen");
  directoryLink(outside, dir);
  assert.throws(() => files.content(id, f.id), status(403));
  rmSync(dir);
  put(folder, "other/notes.md", "other");
  directoryLink(join(folder, "other"), dir);
  assert.throws(() => files.content(id, f.id), status(403));
  rmSync(dir);
  assert.throws(() => files.content(id, f.id), status(404));
  assert.equal(files.list(id).find((x) => x.id === f.id).missing, true);
});

test("content re-checks the file on every read and refuses one swapped for an escaping link", (t) => {
  const { id, files, folder, outside, put, alice } = fixture(t);
  put(folder, "notes.md", "first");
  const f = files.register(id, alice, { path: "notes.md" });
  assert.equal(files.content(id, f.id).text, "first");
  rmSync(join(folder, "notes.md"));
  if (!fileLink(t, put(outside, "x.md", "stolen"), join(folder, "notes.md"))) return;
  assert.throws(() => files.content(id, f.id), status(403));
  // A link to another file inside the folder is still not the file that was listed.
  rmSync(join(folder, "notes.md"));
  symlinkSync(put(folder, "other.md", "other"), join(folder, "notes.md"));
  assert.throws(() => files.content(id, f.id), status(403));
  rmSync(join(folder, "notes.md"));
  assert.throws(() => files.content(id, f.id), status(404));
  assert.equal(files.list(id).find((x) => x.id === f.id).missing, true);
});

test("previews are capped and say when they are cut short", (t) => {
  const { id, files, folder, put } = fixture(t);
  put(folder, "big.md", "x".repeat(PREVIEW_LIMIT + 10));
  const [f] = files.list(id);
  const preview = files.content(id, f.id);
  assert.equal(preview.text.length, PREVIEW_LIMIT); assert.equal(preview.truncated, true);
  assert.equal(PREVIEW_LIMIT, 512 * 1024);
});

test("html and pdf are never previewed as markup; raw gives a safe content type", (t) => {
  const { id, files, folder, put } = fixture(t);
  put(folder, "page.html", "<script>alert(1)</script>"); put(folder, "r.pdf", "%PDF");
  const list = files.list(id), html = list.find((f) => f.relPath === "page.html"), pdf = list.find((f) => f.relPath === "r.pdf");
  assert.equal(files.content(id, html.id).text, "<script>alert(1)</script>", "returned as plain text for the UI to show as text");
  assert.equal(files.raw(id, html.id).contentType, "text/plain; charset=utf-8");
  assert.equal(files.raw(id, pdf.id).contentType, "application/pdf");
  assert.equal(files.content(id, pdf.id).text, null, "binary files have no text preview");
  assert.equal(files.raw(id, pdf.id).path, realpathSync(join(folder, "r.pdf")));
});

test("file ids belong to one channel", (t) => {
  const { c, id, files, folder, put } = fixture(t);
  put(folder, "a.md");
  const [f] = files.list(id);
  const other = c.create({ title: "Other" }).channel.id;
  assert.throws(() => files.content(other, f.id), status(404));
  assert.throws(() => files.content(id, "not-an-id"), status(404));
});

test("findHandoffFiles finds registered handoffs and HANDOFF files in the channel folder", (t) => {
  const { id, files, folder, put, alice } = fixture(t);
  assert.deepEqual(files.findHandoffFiles(id), []);
  put(folder, "HANDOFF-2026-12-06.md"); put(folder, "wrapup.md");
  files.register(id, alice, { path: "wrapup.md", category: "handoff" });
  put(folder, "notes.md");
  assert.deepEqual(files.findHandoffFiles(id).map((f) => f.relPath).sort(), ["HANDOFF-2026-12-06.md", "wrapup.md"]);
});

test("discovery is bounded in depth and count", (t) => {
  const { id, files, folder, put } = fixture(t);
  put(folder, "a/b/c/d/deep.md"); put(folder, "a/b/c/d/e/too-deep.md");
  const paths = files.list(id).map((f) => f.relPath);
  assert.ok(paths.includes("a/b/c/d/deep.md")); assert.ok(!paths.includes("a/b/c/d/e/too-deep.md"));
});

test("registerHandoff registers on an ended channel, inside the caller's transaction, while register refuses", (t) => {
  const { c, id, files, folder, outside, put, alice } = fixture(t);
  const path = put(folder, "HANDOFF.md", "# Next");
  c.end(id);
  assert.throws(() => files.register(id, alice, { path }), status(409));
  assert.throws(() => files.registerHandoff(id, "HANDOFF.md"), status(400), "relative paths are refused");
  assert.throws(() => files.registerHandoff(id, put(outside, "h.md")), status(403));
  const seen = []; c.on("event", (e) => seen.push(e.type));
  c.db.exec("BEGIN IMMEDIATE");
  files.registerHandoff(id, path, { title: "Handoff", publish: false });
  c.db.exec("ROLLBACK");
  assert.equal(files.list(id).find((f) => f.relPath === "HANDOFF.md").registered, false, "rolled back with the caller");
  c.db.exec("BEGIN IMMEDIATE");
  const { file, event } = files.registerHandoff(id, path, { title: "Handoff", publish: false });
  c.db.exec("COMMIT");
  assert.deepEqual(seen, [], "nothing published until the caller emits");
  assert.equal(event.type, "file.registered");
  assert.equal(file.category, "handoff"); assert.equal(file.registeredBy, null);
  assert.deepEqual(files.findHandoffFiles(id).map((f) => [f.title, f.registered]), [["Handoff", true]]);
});

test("the files routes list, preview and stream raw bytes under headers that stop scripts", async (t) => {
  const { c, id, folder, put, alice } = fixture(t);
  c.files = new ChannelFiles(c);
  put(folder, "page.html", "<script>x</script>");
  const { files } = filesGet(c, id, "files");
  const page = files.find((f) => f.relPath === "page.html");
  assert.equal(filesGet(c, id, `files/${page.id}`).id, page.id);
  assert.equal(filesGet(c, id, `files/${page.id}/content`).text, "<script>x</script>");
  const res = new PassThrough(); let head;
  res.writeHead = (status, headers) => { head = { status, headers }; };
  const chunks = []; res.on("data", (b) => chunks.push(b));
  assert.equal(filesGet(c, id, `files/${page.id}/raw`, res), true);
  await once(res, "end");
  assert.equal(Buffer.concat(chunks).toString(), "<script>x</script>");
  assert.equal(head.headers["Content-Type"], "text/plain; charset=utf-8");
  assert.equal(head.headers["X-Content-Type-Options"], "nosniff");
  assert.match(head.headers["Content-Security-Policy"], /sandbox/);
  assert.equal(head.headers["Content-Length"], 18);
  assert.equal(filesGet(c, id, "tasks"), undefined);
  assert.equal(filesGet(c, id, "files/../../etc"), undefined);
  put(folder, "n.md");
  assert.equal(filesPost(c, id, alice, "files", { path: "n.md", category: "notes" }).category, "notes");
  assert.equal(filesPost(c, id, alice, "messages", {}), undefined);
  assert.equal(filesReadable("files"), true); assert.equal(filesReadable(`files/${page.id}/raw`), true);
  assert.equal(filesReadable("files/x/raw"), false); assert.equal(filesReadable("tasks"), false);
});

test("a channel folder redirected elsewhere fails closed for listing, registering, previews and raw", (t) => {
  const { c, id, files, folder, outside, put, alice } = fixture(t);
  put(folder, "notes.md", "mine");
  const [before] = files.list(id);
  // An agent swaps the whole channel folder for a link to another folder.
  put(outside, "notes.md", "elsewhere"); put(outside, "HANDOFF.md");
  rmSync(folder, { recursive: true });
  directoryLink(outside, folder);
  assert.throws(() => files.list(id), status(403));
  assert.throws(() => files.findHandoffFiles(id), status(403));
  assert.throws(() => files.register(id, alice, { path: "notes.md" }), status(403));
  assert.throws(() => files.content(id, before.id), status(403));
  assert.throws(() => files.raw(id, before.id), status(403));
  // Restoring a real folder restores the tab.
  rmSync(folder); mkdirSync(folder); put(folder, "notes.md", "mine");
  assert.equal(files.content(id, files.list(id)[0].id).text, "mine");
  c.channel(id);
});

test("seat folders do not extend the project file registration roots", (t) => {
  const { c, id, files, outside, put } = fixture(t);
  const seat = c.seats.create(id, { engine: "codex", name: "Compiler", requestedCwd: outside });
  assert.equal(seat.cwd, outside);
  assert.throws(() => files.locate(id, put(seat.cwd, "private.txt")), /folder|outside/i);
});

test("failed seat event rolls back its saved profile and newly created directory", (t) => {
  const { c, id } = fixture(t);
  const draft = c.seats.preview(id);
  c.db.exec("CREATE TRIGGER reject_seat_event BEFORE INSERT ON channel_events WHEN NEW.type='seat.created' BEGIN SELECT RAISE(ABORT,'fixture write failed'); END");
  assert.throws(() => c.seats.create(id, { id: draft.id, name: "Editor", engine: "codex" }), /fixture write failed/);
  assert.equal(c.seats.preview(id, draft.id).exists, false);
  assert.throws(() => c.seats.get(id, draft.id), status(404));
});

test("cleanup preserves a generated directory selected as another seat's working directory", (t) => {
  const { c, id, put } = fixture(t);
  const owned = c.seats.create(id, { name: "Builder", engine: "codex" });
  const other = c.create({ title: "Second project" }).channel.id;
  c.seats.create(other, { name: "Reader", engine: "codex", requestedCwd: owned.cwd });
  put(owned.cwd, "work.txt");
  assert.deepEqual(c.seats.foldersToDelete(id), []);
});
