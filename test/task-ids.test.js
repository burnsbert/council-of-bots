import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { Channels, channelInstructions, channelWorkGuidance } from "../src/channels.js";
import { startServer } from "../src/server.js";
import { readSettings, saveSettings, taskPrefix, validateTaskPrefix } from "../src/settings.js";
import { taskInstructions } from "../src/channel-tasks.js";
import { taskHeading } from "../web/channel-tasks.js";

function fixture(t, title = "Shared work") {
  const root = mkdtempSync(join(tmpdir(), "council-task-ids-"));
  const c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  t.after(() => { c.close(); rmSync(root, { recursive: true, force: true }); });
  const id = c.create({ title }).channel.id;
  const add = (name) => { const m = c.join(id, { invite: c.channel(id).invite, name, engine: "codex", sessionName: name }); return c.agent(id, m.self.id); };
  return { c, root, id, add };
}
const status = (code) => (error) => error.status === code;
const keys = (c, id) => c.tasks.list(id).map((task) => task.key);

test("the task ID prefix is up to ten letters or digits starting with a letter, COB when blank", () => {
  assert.equal(validateTaskPrefix("cob"), "COB", "shown in capitals");
  assert.equal(validateTaskPrefix("  Stai "), "STAI");
  assert.equal(validateTaskPrefix("A1b2"), "A1B2");
  assert.equal(validateTaskPrefix(""), "COB");
  assert.equal(validateTaskPrefix("   "), "COB");
  for (const bad of ["1ABC", "AB-CD", "AB CD", "ABCDEFGHIJK", "ÄB", "AB_", null, 7, {}])
    assert.throws(() => validateTaskPrefix(bad), /task ID prefix must be 1 to 10 letters or digits/i, String(bad));
});

test("the prefix is saved in settings, defaults to COB, and a bad one is refused on read and write", (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-task-prefix-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(taskPrefix(root), "COB");
  saveSettings(root, { taskPrefix: "ops" });
  assert.equal(readSettings(root).taskPrefix, "OPS");
  assert.equal(taskPrefix(root), "OPS");
  assert.throws(() => saveSettings(root, { taskPrefix: "9x" }), /task ID prefix/i);
  assert.equal(taskPrefix(root), "OPS", "a refused save changes nothing");
});

test("a prefix written into settings.json by hand is checked, and shown in capitals", (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-task-prefix-file-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "settings.json"), JSON.stringify({ taskPrefix: "ops" }));
  assert.equal(readSettings(root).taskPrefix, "OPS");
  writeFileSync(join(root, "settings.json"), JSON.stringify({ taskPrefix: "9x" }));
  assert.throws(() => readSettings(root), /Invalid Council of Bots settings: .*task ID prefix/i);
});

test("every new task gets the next number under the prefix, counted within its channel", (t) => {
  const { c, id, add } = fixture(t);
  const alice = add("Alice");
  assert.equal(c.tasks.create(id, null, { title: "One" }).key, "COB-1");
  assert.equal(c.tasks.create(id, alice, { title: "Two" }).key, "COB-2");
  assert.equal(c.tasks.create(id, null, { title: "Three", key: "" }).key, "COB-3", "a blank key asks for the next number");
  assert.equal(c.tasks.create(id, null, { title: "Four", key: null }).key, "COB-4");
  const other = c.create({ title: "Elsewhere" }).channel.id;
  assert.equal(c.tasks.create(other, null, { title: "Fresh start" }).key, "COB-1", "another channel counts for itself");
  assert.deepEqual(keys(c, id), ["COB-1", "COB-2", "COB-3", "COB-4"]);
});

test("changing the prefix applies to new tasks only, and numbering restarts for a prefix with no tasks", (t) => {
  const { c, root, id } = fixture(t);
  c.tasks.create(id, null, { title: "Old one" });
  c.tasks.create(id, null, { title: "Old two" });
  saveSettings(root, { taskPrefix: "ops" });
  assert.equal(c.tasks.create(id, null, { title: "New one" }).key, "OPS-1");
  assert.equal(c.tasks.create(id, null, { title: "New two" }).key, "OPS-2");
  saveSettings(root, { taskPrefix: "cob" });
  assert.equal(c.tasks.create(id, null, { title: "Back" }).key, "COB-3", "it carries on from the highest COB number");
  assert.deepEqual(keys(c, id), ["COB-1", "COB-2", "OPS-1", "OPS-2", "COB-3"]);
});

test("an agent may choose its own ID, for a reason such as an existing ticket; it must be unique in the channel", (t) => {
  const { c, id, add } = fixture(t);
  const alice = add("Alice");
  assert.equal(c.tasks.create(id, alice, { title: "From a ticket", key: "STAI-123" }).key, "STAI-123");
  assert.equal(c.tasks.create(id, alice, { title: "Dotted", key: "v1.2_beta-3" }).key, "v1.2_beta-3");
  assert.throws(() => c.tasks.create(id, alice, { title: "Again", key: "STAI-123" }), status(409));
  assert.throws(() => c.tasks.create(id, alice, { title: "Again", key: "stai-123" }), (e) => e.status === 409 && /already a task in this channel/.test(e.message), "case does not make it different");
  for (const bad of ["has space", "-leading", ".dot", "a/b", "x".repeat(41), 5, {}, "emoji😀"])
    assert.throws(() => c.tasks.create(id, alice, { title: "Bad", key: bad }), (e) => e.status === 400 && /Task ID/.test(e.message), String(bad));
  assert.equal(keys(c, id).length, 2, "refused tasks are not created");
  // Another channel may use the same ID.
  const other = c.create({ title: "Elsewhere" }).channel.id;
  assert.equal(c.tasks.create(other, null, { title: "Same ID", key: "STAI-123" }).key, "STAI-123");
});

test("a chosen number in the prefix's own style moves the next automatic number past it", (t) => {
  const { c, id } = fixture(t);
  c.tasks.create(id, null, { title: "Jump ahead", key: "COB-9" });
  assert.equal(c.tasks.create(id, null, { title: "Next" }).key, "COB-10");
  c.tasks.create(id, null, { title: "Other style", key: "COB-x" });
  c.tasks.create(id, null, { title: "Lowercase", key: "cob-40" });
  assert.equal(c.tasks.create(id, null, { title: "After" }).key, "COB-41", "case is ignored when counting");
  // A manual ID that is taken stops the count from colliding with it.
  c.tasks.create(id, null, { title: "Taken", key: "COB-42" });
  assert.equal(c.tasks.create(id, null, { title: "Free" }).key, "COB-43");
});

test("a task is found by its ID or its long ID, in any letter case, and only in its own channel", (t) => {
  const { c, id } = fixture(t);
  const task = c.tasks.create(id, null, { title: "Findable" });
  assert.equal(c.tasks.get(id, task.id).key, "COB-1");
  assert.equal(c.tasks.get(id, "COB-1").id, task.id);
  assert.equal(c.tasks.get(id, "cob-1").id, task.id);
  assert.throws(() => c.tasks.get(id, "COB-2"), status(404));
  const other = c.create({ title: "Elsewhere" }).channel.id;
  assert.throws(() => c.tasks.get(other, "COB-1"), status(404));
  assert.throws(() => c.tasks.get(other, task.id), status(404));
  // Updating through the ID works like updating through the long ID.
  const updated = c.tasks.update(id, "COB-1", null, { version: 1, action: "edit", description: "More detail" });
  assert.equal(updated.description, "More detail");
  assert.equal(updated.id, task.id);
});

test("the creator, owner, team lead or human can change a task's ID, with the same rules as choosing one", (t) => {
  const { c, id, add } = fixture(t);
  const alice = add("Alice"), bob = add("Bob");
  let task = c.tasks.create(id, alice, { title: "Renumber me" });
  const other = c.tasks.create(id, alice, { title: "Other" });
  task = c.tasks.update(id, task.id, alice, { version: task.version, action: "edit", key: "STAI-7" });
  assert.equal(task.key, "STAI-7");
  assert.equal(task.version, 2);
  assert.equal(c.tasks.get(id, "STAI-7").id, task.id);
  assert.throws(() => c.tasks.get(id, "COB-1"), status(404), "the old ID no longer points anywhere");
  assert.throws(() => c.tasks.update(id, task.id, alice, { version: 2, action: "edit", key: "COB-2" }), status(409), "taken by another task");
  assert.throws(() => c.tasks.update(id, task.id, alice, { version: 2, action: "edit", key: "" }), (e) => e.status === 400 && /needs an ID/.test(e.message));
  assert.throws(() => c.tasks.update(id, task.id, alice, { version: 2, action: "edit", key: "no good" }), status(400));
  assert.throws(() => c.tasks.update(id, task.id, bob, { version: 2, action: "edit", key: "STAI-8" }), status(403), "a bystander cannot");
  // Keeping its own ID while editing something else is fine.
  const same = c.tasks.update(id, task.id, alice, { version: 2, action: "edit", key: "stai-7", title: "Renamed" });
  assert.equal(same.key, "stai-7");
  assert.equal(other.key, "COB-2");
});

test("tasks made before IDs existed get COB-1, COB-2 and so on in creation order, once", (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-task-backfill-"));
  let c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  t.after(() => {
    try { c.close(); } catch {}
    rmSync(root, { recursive: true, force: true });
  });
  const a = c.create({ title: "A" }).channel.id, b = c.create({ title: "B" }).channel.id;
  const made = [c.tasks.create(a, null, { title: "a1" }), c.tasks.create(b, null, { title: "b1" }), c.tasks.create(a, null, { title: "a2" })];
  c.close();
  // What an older version stored: no key.
  const db = new DatabaseSync(join(root, "channels.sqlite"));
  for (const { id } of made) {
    const row = db.prepare("SELECT data FROM channel_tasks WHERE id=?").get(id);
    const data = JSON.parse(row.data);
    delete data.key;
    db.prepare("UPDATE channel_tasks SET data=? WHERE id=?").run(JSON.stringify(data), id);
  }
  db.close();
  saveSettings(root, { taskPrefix: "ops" });
  c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  assert.deepEqual(keys(c, a), ["OPS-1", "OPS-2"]);
  assert.deepEqual(keys(c, b), ["OPS-1"]);
  assert.deepEqual(c.tasks.list(a).map((task) => task.version), [1, 1], "a migration does not count as an edit");
  assert.equal(c.tasks.create(a, null, { title: "a3" }).key, "OPS-3");
  c.close();
  saveSettings(root, { taskPrefix: "zzz" });
  c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  assert.deepEqual(keys(c, a), ["OPS-1", "OPS-2", "OPS-3"], "a later start leaves existing IDs alone");
});

test("the task events carry the ID, and agents see it in the channel snapshot", (t) => {
  const { c, id, add } = fixture(t);
  const alice = add("Alice");
  const task = c.tasks.create(id, alice, { title: "Shown" });
  const event = c.history(id, null).events.find((e) => e.type === "task.created");
  assert.equal(event.payload.task.key, "COB-1");
  assert.equal(c.snapshot(id, alice).tasks[0].key, task.key);
});

test("agents are told how to name a task, with the prefix from Settings", () => {
  const text = taskInstructions("http://x/api/channels/c", "OPS");
  assert.match(text, /"key"/);
  assert.match(text, /OPS-7/);
  assert.match(text, /next number/i);
  assert.match(text, /unless you have a reason/i);
  assert.match(text, /\/tasks\/OPS-7|\/tasks\/TASK_ID_OR_KEY/);
  assert.match(taskInstructions("http://x/api/channels/c"), /COB-7/, "COB by default");
  const join = channelInstructions({ id: "c", title: "T", purpose: "", projectPath: "", invite: "i" }, "http://x", "general", undefined, "OPS");
  assert.match(join, /OPS-7/);
  assert.match(channelWorkGuidance, /Every task has an ID/);
  assert.match(channelWorkGuidance, /next number/i);
});

test("the web shows a task as its ID then its title", () => {
  assert.equal(taskHeading({ key: "COB-7", title: "Ship it" }), "COB-7 · Ship it");
  assert.equal(taskHeading({ title: "Old task" }), "Old task", "without an ID, the title alone");
});

async function api(t) {
  const root = mkdtempSync(join(tmpdir(), "council-task-http-"));
  const app = await startServer({ root, port: 0, personasDir: join(root, "personas"), open: async () => {} });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const call = async (path, body, method = body ? "POST" : "GET", token = app.control) => {
    const res = await fetch(app.url + "/api" + path, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, data: await res.json() };
  };
  return { app, root, call };
}

test("the settings API saves and reports the task prefix, and refuses a bad one", async (t) => {
  const { call, root } = await api(t);
  assert.equal((await call("/settings")).data.taskPrefix, "COB");
  const saved = await call("/settings", { taskPrefix: "ops" }, "PUT");
  assert.equal(saved.status, 200);
  assert.equal(saved.data.taskPrefix, "OPS");
  assert.equal(readSettings(root).taskPrefix, "OPS");
  const bad = await call("/settings", { taskPrefix: "9 lives" }, "PUT");
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /task ID prefix must be 1 to 10 letters or digits/i);
  assert.equal((await call("/settings")).data.taskPrefix, "OPS", "unchanged");
  const blank = await call("/settings", { taskPrefix: "" }, "PUT");
  assert.equal(blank.data.taskPrefix, "COB", "blank puts the default back");
});

test("over HTTP an agent creates a task with or without a key, and reads and updates it by key", async (t) => {
  const { app, call } = await api(t);
  const channel = app.channels.create({ title: "HTTP IDs" }).channel;
  const alice = app.channels.join(channel.id, { invite: app.channels.channel(channel.id).invite, name: "Alice", engine: "cursor_ide" });
  const as = (path, body) => call(`/channels/${channel.id}${path}`, body, body ? "POST" : "GET", alice.token);
  const first = (await as("/tasks", { title: "Numbered for me" })).data;
  assert.equal(first.key, "COB-1");
  const second = (await as("/tasks", { title: "Ticket work", key: "STAI-9" })).data;
  assert.equal(second.key, "STAI-9");
  const clash = await as("/tasks", { title: "Clash", key: "stai-9" });
  assert.equal(clash.status, 409);
  const byKey = await as("/tasks/COB-1");
  assert.equal(byKey.status, 200);
  assert.equal(byKey.data.id, first.id);
  assert.equal((await as("/tasks/stai-9")).data.id, second.id);
  assert.equal((await as("/tasks/COB-99")).status, 404);
  const accepted = await as("/tasks/COB-1", { version: 1, action: "accept" });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.data.status, "in_progress");
  assert.equal(accepted.data.key, "COB-1");
  assert.equal((await as("/tasks")).data.tasks.length, 2);
  // Ended sessions are still readable by ID.
  await call(`/channels/${channel.id}/end`, {});
  assert.equal((await as("/tasks/COB-1")).status, 200);
});

test("the join instructions an agent is served use the prefix from Settings", async (t) => {
  const { app, call, root } = await api(t);
  saveSettings(root, { taskPrefix: "ops" });
  const channel = app.channels.create({ title: "Prefixed" }).channel;
  const invite = app.channels.channel(channel.id).invite;
  const served = await (await fetch(`${app.url}/join-channel/${invite}`)).text();
  assert.match(served, /such as OPS-7/, "the page an agent opens");
  assert.doesNotMatch(served, /COB-7/);
  const shown = await call(`/channels/${channel.id}/invite`);
  assert.match(shown.data.instructions, /such as OPS-7/, "the instructions the human can copy");
});
