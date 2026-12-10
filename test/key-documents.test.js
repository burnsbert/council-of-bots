import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Channels } from "../src/channels.js";
import { startServer } from "../src/server.js";
import { filesInstructions, guessCategory } from "../src/channel-files.js";
import { describeEvent } from "../src/channel-read-link.js";
import { isKey, keyGroups } from "../web/channel-files.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-keydocs-"));
  const c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  t.after(() => { c.close(); rmSync(root, { recursive: true, force: true }); });
  const id = c.create({ title: "Docs" }).channel.id;
  const add = (name) => c.agent(id, c.join(id, { invite: c.channel(id).invite, name, engine: "codex", sessionName: name }).self.id);
  const folder = c.files.folder(id); mkdirSync(folder, { recursive: true });
  const write = (name, text = "# Doc\n") => { writeFileSync(join(folder, name), text); return name; };
  return { c, id, alice: add("Alice"), bob: add("Bob"), write };
}
const status = (code) => (error) => error.status === code;

test("file names suggest the new requirements and research categories", () => {
  assert.equal(guessCategory("/x/requirements.md"), "requirements");
  assert.equal(guessCategory("/x/checkout-PRD.md"), "requirements");
  assert.equal(guessCategory("/x/research-caching.md"), "research");
  assert.equal(guessCategory("/x/design.md"), "tech-design");
});

test("only the team lead and the human choose key documents; anyone may register a file", (t) => {
  const { c, id, alice, bob, write } = fixture(t);
  write("reqs.md");
  const file = c.files.register(id, bob, { path: "reqs.md", title: "Requirements", category: "requirements" });
  assert.equal(file.key, false); assert.equal(file.status, "current");
  assert.throws(() => c.files.update(id, bob, file.id, { action: "set_key" }), status(403));
  assert.throws(() => c.files.update(id, alice, file.id, { action: "promote" }), status(400));
  const events = []; c.on("event", (e) => events.push(e));
  assert.equal(c.files.update(id, alice, file.id, { action: "set_key" }).key, true);
  assert.equal(events.at(-1).type, "file.updated");
  assert.match(describeEvent(events.at(-1), bob, () => "Alice"), /made "Requirements" a key document/);
  // Registering it again keeps it key.
  const again = c.files.register(id, bob, { path: "reqs.md", title: "Requirements v1" });
  assert.equal(again.key, true); assert.equal(again.title, "Requirements v1");
  assert.equal(c.files.update(id, null, file.id, { action: "unset_key" }).key, false);
});

test("superseding moves the key to the replacement, and the snapshot lists only key, current documents", (t) => {
  const { c, id, alice, write } = fixture(t);
  write("design-v1.md"); write("design-v2.md"); write("notes.md");
  const v1 = c.files.register(id, alice, { path: "design-v1.md", title: "Design v1", category: "tech-design", description: "x".repeat(900) });
  c.files.update(id, alice, v1.id, { action: "set_key" });
  assert.deepEqual(c.snapshot(id).keyFiles.map((f) => [f.title, f.description.length]), [["Design v1", 300]]);
  assert.throws(() => c.files.update(id, alice, v1.id, { action: "supersede" }), status(400));
  assert.throws(() => c.files.update(id, alice, v1.id, { action: "supersede", by: v1.id }), status(400));
  assert.throws(() => c.files.update(id, alice, v1.id, { action: "supersede", by: "0123456789abcdef" }), status(404));
  // The replacement was only found in the channel folder; it's registered on the way.
  const found = c.files.list(id).find((f) => f.relPath === "design-v2.md");
  assert.equal(found.registered, false);
  const old = c.files.update(id, alice, v1.id, { action: "supersede", by: found.id });
  assert.deepEqual([old.key, old.status, old.supersededBy], [false, "superseded", found.id]);
  const replacement = c.files.find(id, found.id);
  assert.deepEqual([replacement.registered, replacement.key, replacement.status], [true, true, "current"]);
  assert.deepEqual(c.snapshot(id).keyFiles.map((f) => f.relPath), ["design-v2.md"]);
  // Even a row left marked key while superseded stays out of the canonical list.
  const row = JSON.parse(c.get("SELECT data FROM channel_files WHERE id=?", v1.id).data);
  c.run("UPDATE channel_files SET data=? WHERE id=?", JSON.stringify({ ...row, key: true }), v1.id);
  assert.deepEqual(c.snapshot(id).keyFiles.map((f) => f.relPath), ["design-v2.md"]);
  c.run("UPDATE channel_files SET data=? WHERE id=?", JSON.stringify(row), v1.id);
  // A superseded document stays superseded when registered again, until the lead makes it key again.
  assert.equal(c.files.register(id, alice, { path: "design-v1.md" }).status, "superseded");
  const restored = c.files.update(id, null, v1.id, { action: "set_key" });
  assert.deepEqual([restored.key, restored.status, restored.supersededBy], [true, "current", null]);
});

test("a key document whose file is gone is listed as missing until the lead or the human removes or replaces it", (t) => {
  const { c, id, alice, bob, write } = fixture(t);
  write("reqs-v1.md"); write("reqs-v2.md"); write("design.md");
  const folder = c.files.folder(id);
  const v1 = c.files.register(id, alice, { path: "reqs-v1.md", title: "Reqs v1", category: "requirements" });
  const design = c.files.register(id, alice, { path: "design.md", title: "Design", category: "tech-design" });
  for (const f of [v1, design]) c.files.update(id, alice, f.id, { action: "set_key" });
  assert.deepEqual(c.snapshot(id).keyFiles.map((f) => [f.relPath, f.missing ?? false]), [["reqs-v1.md", false], ["design.md", false]]);
  unlinkSync(join(folder, "reqs-v1.md")); unlinkSync(join(folder, "design.md"));
  // Agents still see them, marked missing, so the lead knows to fix them.
  assert.deepEqual(c.snapshot(id).keyFiles.map((f) => [f.relPath, f.missing ?? false]), [["reqs-v1.md", true], ["design.md", true]]);
  assert.throws(() => c.files.update(id, bob, v1.id, { action: "unset_key" }), status(403));
  const v2 = c.files.list(id).find((f) => f.relPath === "reqs-v2.md");
  const old = c.files.update(id, alice, v1.id, { action: "supersede", by: v2.id });
  assert.deepEqual([old.key, old.status, old.supersededBy, old.missing], [false, "superseded", v2.id, true]);
  assert.equal(c.files.update(id, null, design.id, { action: "unset_key" }).key, false);
  assert.deepEqual(c.snapshot(id).keyFiles.map((f) => [f.relPath, f.missing ?? false]), [["reqs-v2.md", false]]);
  assert.match(filesInstructions("/api"), /A key document marked missing has been deleted or moved: the team lead replaces it with supersede or removes it with unset_key/);
  // A file that is gone can't become key, or replace another.
  assert.throws(() => c.files.update(id, null, design.id, { action: "set_key" }), (e) => e.status === 409 && /no longer exists/.test(e.message));
  assert.throws(() => c.files.update(id, null, v2.id, { action: "supersede", by: design.id }), (e) => e.status === 409 && /no longer exists/.test(e.message));
});

test("finished requirements and design tasks register key documents; research stays a working document", (t) => {
  const { c, id, alice, write } = fixture(t);
  const finish = (kind, file) => {
    let task = c.tasks.create(id, alice, { title: kind, kind, assigneeId: alice.id });
    task = c.tasks.update(id, task.id, alice, { version: task.version, action: "accept" });
    return c.files.find(id, c.tasks.update(id, task.id, alice, { version: task.version, action: "complete", file: write(file) }).fileId);
  };
  assert.equal(finish("requirements", "r.md").key, true);
  assert.equal(finish("design", "d.md").key, true);
  assert.equal(finish("research", "s.md").key, false);
  assert.deepEqual(c.snapshot(id).keyFiles.map((f) => f.category).sort(), ["requirements", "tech-design"]);
});

test("finishing a document task by path keeps the title and description the file was registered with", (t) => {
  const { c, id, alice, write } = fixture(t);
  write("reqs.md");
  c.files.register(id, alice, { path: "reqs.md", title: "Checkout requirements", description: "What the checkout must do" });
  let task = c.tasks.create(id, alice, { title: "Requirements", kind: "requirements", assigneeId: alice.id });
  task = c.tasks.update(id, task.id, alice, { version: task.version, action: "accept" });
  const done = c.tasks.update(id, task.id, alice, { version: task.version, action: "complete", file: "reqs.md" });
  const file = c.files.find(id, done.fileId);
  assert.deepEqual([file.title, file.description, file.category, file.key], ["Checkout requirements", "What the checkout must do", "requirements", true]);
  // A file nobody registered takes its name as the title.
  write("design.md");
  let design = c.tasks.create(id, alice, { title: "Design", kind: "design", assigneeId: alice.id });
  design = c.tasks.update(id, design.id, alice, { version: design.version, action: "accept" });
  assert.equal(c.files.find(id, c.tasks.update(id, design.id, alice, { version: design.version, action: "complete", file: "design.md" }).fileId).title, "design.md");
});

test("the Files tab groups key documents by category, in the category order", () => {
  const files = [
    { id: "1", title: "Design", category: "tech-design", key: true, status: "current" },
    { id: "2", title: "Old reqs", category: "requirements", key: false, status: "superseded" },
    { id: "3", title: "Reqs", category: "requirements", key: true, status: "current" },
    { id: "4", title: "Notes", category: "notes" },
  ];
  assert.deepEqual(keyGroups(files).map((g) => [g.category, g.files.map((f) => f.id)]), [["requirements", ["3"]], ["tech-design", ["1"]]]);
  assert.equal(isKey(files[1]), false);
  assert.equal(isKey({ key: true, status: "superseded" }), false);
});

test("key documents are chosen over HTTP by the lead and the human only", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-keydocs-http-"));
  const app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const id = app.channels.create({ title: "HTTP docs" }).channel.id;
  const join2 = (name) => app.channels.join(id, { invite: app.channels.channel(id).invite, name, engine: "cursor_ide" });
  const lead = join2("Alice"), other = join2("Bob");
  const folder = app.channels.files.folder(id); mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "requirements.md"), "# R");
  const call = async (suffix, body, token) => {
    const response = await fetch(`${app.url}/api/channels/${id}${suffix}`, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, data: await response.json() };
  };
  const file = (await call("/files", { path: "requirements.md" }, other.token)).data;
  assert.equal(file.category, "requirements");
  assert.equal((await call(`/files/${file.id}`, { action: "set_key" }, other.token)).status, 403);
  assert.equal((await call(`/files/${file.id}`, { action: "set_key" }, lead.token)).data.key, true);
  assert.equal((await call(`/files/${file.id}`, { action: "unset_key" }, app.control)).data.key, false);
});
