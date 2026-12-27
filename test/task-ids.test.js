import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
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
const ids = (c, id) => c.tasks.list(id).map((task) => task.id);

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
  assert.equal(c.tasks.create(id, null, { title: "One" }).id, "COB-1");
  assert.equal(c.tasks.create(id, alice, { title: "Two" }).id, "COB-2");
  assert.equal(c.tasks.create(id, null, { title: "Three", id: "" }).id, "COB-3", "a blank ID asks for the next number");
  assert.equal(c.tasks.create(id, null, { title: "Four", id: null }).id, "COB-4");
  const other = c.create({ title: "Elsewhere" }).channel.id;
  assert.equal(c.tasks.create(other, null, { title: "Fresh start" }).id, "COB-1", "another channel counts for itself");
  assert.deepEqual(ids(c, id), ["COB-1", "COB-2", "COB-3", "COB-4"]);
});

test("changing the prefix applies to new tasks only, and numbering restarts for a prefix with no tasks", (t) => {
  const { c, root, id } = fixture(t);
  c.tasks.create(id, null, { title: "Old one" });
  c.tasks.create(id, null, { title: "Old two" });
  saveSettings(root, { taskPrefix: "ops" });
  assert.equal(c.tasks.create(id, null, { title: "New one" }).id, "OPS-1");
  assert.equal(c.tasks.create(id, null, { title: "New two" }).id, "OPS-2");
  saveSettings(root, { taskPrefix: "cob" });
  assert.equal(c.tasks.create(id, null, { title: "Back" }).id, "COB-3", "it carries on from the highest COB number");
  assert.deepEqual(ids(c, id), ["COB-1", "COB-2", "OPS-1", "OPS-2", "COB-3"]);
});

test("an agent may choose its own ID, for a reason such as an existing ticket; it must be unique in the channel", (t) => {
  const { c, id, add } = fixture(t);
  const alice = add("Alice");
  assert.equal(c.tasks.create(id, alice, { title: "From a ticket", id: "STAI-123" }).id, "STAI-123");
  assert.equal(c.tasks.create(id, alice, { title: "Dotted", id: "v1.2_beta-3" }).id, "v1.2_beta-3");
  assert.throws(() => c.tasks.create(id, alice, { title: "Again", id: "STAI-123" }), status(409));
  assert.throws(() => c.tasks.create(id, alice, { title: "Again", id: "stai-123" }), (e) => e.status === 409 && /already a task in this channel/.test(e.message), "case does not make it different");
  for (const bad of ["has space", "-leading", ".dot", "a/b", "x".repeat(41), 5, {}, "emoji😀"])
    assert.throws(() => c.tasks.create(id, alice, { title: "Bad", id: bad }), (e) => e.status === 400 && /Task ID/.test(e.message), String(bad));
  assert.equal(ids(c, id).length, 2, "refused tasks are not created");
  // Another channel may use the same ID.
  const other = c.create({ title: "Elsewhere" }).channel.id;
  assert.equal(c.tasks.create(other, null, { title: "Same ID", id: "STAI-123" }).id, "STAI-123");
});

test("a chosen number in the prefix's own style moves the next automatic number past it", (t) => {
  const { c, id } = fixture(t);
  c.tasks.create(id, null, { title: "Jump ahead", id: "COB-9" });
  assert.equal(c.tasks.create(id, null, { title: "Next" }).id, "COB-10");
  c.tasks.create(id, null, { title: "Other style", id: "COB-x" });
  c.tasks.create(id, null, { title: "Lowercase", id: "cob-40" });
  assert.equal(c.tasks.create(id, null, { title: "After" }).id, "COB-41", "case is ignored when counting");
  // A manual ID that is taken stops the count from colliding with it.
  c.tasks.create(id, null, { title: "Taken", id: "COB-42" });
  assert.equal(c.tasks.create(id, null, { title: "Free" }).id, "COB-43");
});

test("a task has one ID, found in any letter case, and only in its own channel", (t) => {
  const { c, id } = fixture(t);
  const task = c.tasks.create(id, null, { title: "Findable" });
  assert.equal(task.id, "COB-1");
  assert.equal(Object.hasOwn(task, "key"), false, "no second ID beside it");
  assert.equal(c.tasks.get(id, "COB-1").title, "Findable");
  assert.equal(c.tasks.get(id, "cob-1").id, "COB-1");
  assert.throws(() => c.tasks.get(id, "COB-2"), status(404));
  const other = c.create({ title: "Elsewhere" }).channel.id;
  assert.throws(() => c.tasks.get(other, "COB-1"), status(404));
  const updated = c.tasks.update(id, "cob-1", null, { version: 1, action: "edit", description: "More detail" });
  assert.equal(updated.description, "More detail");
  assert.equal(updated.id, "COB-1");
});

test("the creator, owner, team lead or human can change a task's ID, with the same rules as choosing one", (t) => {
  const { c, id, add } = fixture(t);
  const alice = add("Alice"), bob = add("Bob");
  let task = c.tasks.create(id, alice, { title: "Renumber me" });
  const other = c.tasks.create(id, alice, { title: "Other" });
  task = c.tasks.update(id, "COB-1", alice, { version: task.version, action: "edit", id: "STAI-7" });
  assert.equal(task.id, "STAI-7");
  assert.equal(task.version, 2);
  assert.equal(c.tasks.get(id, "STAI-7").title, "Renumber me");
  assert.throws(() => c.tasks.get(id, "COB-1"), status(404), "the old ID no longer points anywhere");
  assert.deepEqual(ids(c, id), ["STAI-7", "COB-2"], "it keeps its place in the list");
  assert.equal(c.tasks.create(id, null, { title: "Reuse" }).id, "COB-3", "numbering carries on past the highest number still in use");
  assert.throws(() => c.tasks.update(id, "STAI-7", alice, { version: 2, action: "edit", id: "COB-2" }), status(409), "taken by another task");
  assert.throws(() => c.tasks.update(id, "STAI-7", alice, { version: 2, action: "edit", id: "" }), (e) => e.status === 400 && /needs an ID/.test(e.message));
  assert.throws(() => c.tasks.update(id, "STAI-7", alice, { version: 2, action: "edit", id: "no good" }), status(400));
  assert.throws(() => c.tasks.update(id, "STAI-7", bob, { version: 2, action: "edit", id: "STAI-8" }), status(403), "a bystander cannot");
  // Keeping its own ID while editing something else is fine.
  const same = c.tasks.update(id, "STAI-7", alice, { version: 2, action: "edit", id: "stai-7", title: "Renamed" });
  assert.equal(same.id, "stai-7");
  assert.equal(other.id, "COB-2");
  const renamed = c.history(id, null).events.filter((e) => e.type === "task.edit").map((e) => e.payload.task.id);
  assert.deepEqual(renamed, ["STAI-7", "stai-7"], "the activity shows the task under its new ID");
});

test("tasks stored with a long internal id convert to one ID per task, once, history included", (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-task-upgrade-"));
  let c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  t.after(() => {
    try { c.close(); } catch {}
    rmSync(root, { recursive: true, force: true });
  });
  const a = c.create({ title: "A" }).channel.id, b = c.create({ title: "B" }).channel.id;
  const made = [[a, "a1", "COB-1"], [b, "b1", null], [a, "a2", null], [a, "a3", "STAI-9"]].map(([channelId, title, key]) => {
    const task = c.tasks.create(channelId, null, { title });
    return { channelId, title, key, version: task.version };
  });
  c.tasks.update(a, "COB-2", null, { version: 1, action: "edit", description: "Edited once" });
  made[2].version = 2;
  c.close();
  // What an earlier version stored: a long internal id per task, and an ID beside it ("key") once IDs existed.
  const db = new DatabaseSync(join(root, "channels.sqlite"));
  db.exec(`DROP TABLE channel_tasks;
    CREATE TABLE channel_tasks(id TEXT PRIMARY KEY, channelId TEXT NOT NULL REFERENCES channels(id), version INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE INDEX channel_tasks_channel ON channel_tasks(channelId);`);
  const uuid = new Map();
  for (const task of made) {
    const long = randomUUID();
    uuid.set(task.title, long);
    const data = { id: long, channelId: task.channelId, version: task.version, title: task.title, status: "open", ...(task.key ? { key: task.key } : {}) };
    db.prepare("INSERT INTO channel_tasks VALUES(?,?,?,?)").run(long, task.channelId, task.version, JSON.stringify(data));
  }
  for (const row of db.prepare("SELECT id,payload FROM channel_events WHERE type LIKE 'task.%'").all()) {
    const payload = JSON.parse(row.payload), task = made.find((m) => m.title === payload.task.title);
    payload.task = { ...payload.task, id: uuid.get(task.title) };
    delete payload.task.key;
    if (task.key) payload.task.key = task.key;
    db.prepare("UPDATE channel_events SET payload=? WHERE id=?").run(JSON.stringify(payload), row.id);
  }
  db.close();
  c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  assert.deepEqual(ids(c, a), ["COB-1", "COB-2", "STAI-9"], "an existing ID is kept; a task without one is numbered");
  assert.deepEqual(ids(c, b), ["COB-1"], "the same ID in another channel is a different task");
  for (const task of [...c.tasks.list(a), ...c.tasks.list(b)]) assert.equal(Object.hasOwn(task, "key"), false);
  assert.deepEqual(c.tasks.list(a).map((task) => task.version), [1, 2, 1], "converting does not count as an edit");
  assert.equal(c.tasks.get(a, "COB-2").title, "a2");
  assert.equal(c.tasks.get(a, "STAI-9").description, `(formerly known as task ${uuid.get("a3")})`, "a task with an ID beside its long id notes the long id too");
  const shown = c.history(a, null).events.filter((e) => e.type.startsWith("task.")).map((e) => [e.payload.task.id, Object.hasOwn(e.payload.task, "key")]);
  assert.deepEqual(shown, [["COB-1", false], ["COB-2", false], ["STAI-9", false], ["COB-2", false]], "history names each task by its one ID");
  assert.equal(c.tasks.create(a, null, { title: "a4" }).id, "COB-3");
  assert.equal(c.tasks.create(b, null, { title: "b2", id: "COB-3" }).id, "COB-3", "IDs are unique per channel, not across channels");
  c.close();
  c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  assert.deepEqual(ids(c, a), ["COB-1", "COB-2", "STAI-9", "COB-3"], "a later start changes nothing");
  assert.equal(c.tasks.get(a, "STAI-9").description, `(formerly known as task ${uuid.get("a3")})`, "the note is added once");
});

test("upgrading from v0.5.3, whose tasks had only a long internal id, numbers each channel's tasks in the order they were made", (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-task-v053-"));
  let c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  t.after(() => {
    try { c.close(); } catch {}
    rmSync(root, { recursive: true, force: true });
  });
  const a = c.create({ title: "A" }).channel.id, b = c.create({ title: "B" }).channel.id;
  const made = [[a, "a1", "Scope: the sandbox"], [b, "b1", ""], [a, "a2", ""]].map(([channelId, title, description]) => ({ channelId, title, description, long: randomUUID() }));
  c.close();
  // v0.5.3's task table and the events it wrote.
  const db = new DatabaseSync(join(root, "channels.sqlite"));
  db.exec(`DROP TABLE channel_tasks;
    CREATE TABLE channel_tasks(id TEXT PRIMARY KEY, channelId TEXT NOT NULL REFERENCES channels(id), version INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE INDEX channel_tasks_channel ON channel_tasks(channelId);`);
  for (const { channelId, title, description, long } of made) {
    const task = { id: long, channelId, version: 1, title, description, assigneeId: null, status: "open", createdBy: "human", createdAt: 1, updatedAt: 1 };
    db.prepare("INSERT INTO channel_tasks VALUES(?,?,?,?)").run(long, channelId, 1, JSON.stringify(task));
    db.prepare("INSERT INTO channel_events(channelId,type,authorId,recipientId,payload,createdAt) VALUES(?,?,?,?,?,?)").run(channelId, "task.created", "human", null, JSON.stringify({ task, note: "", actorId: "human" }), 1);
  }
  db.close();
  saveSettings(root, { taskPrefix: "ops" });
  c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  assert.deepEqual(ids(c, a), ["OPS-1", "OPS-2"], "numbered with the prefix from Settings");
  assert.deepEqual(ids(c, b), ["OPS-1"]);
  assert.deepEqual(c.tasks.list(a).map((task) => task.description), [
    `Scope: the sandbox\n\n(formerly known as task ${made[0].long})`,
    `(formerly known as task ${made[2].long})`,
  ], "the long id is noted at the end of the description");
  assert.deepEqual(c.history(a, null).events.filter((e) => e.type === "task.created").map((e) => e.payload.task.id), ["OPS-1", "OPS-2"]);
  const task = c.tasks.update(a, "ops-2", null, { version: 1, action: "edit", id: "STAI-4" });
  assert.equal(task.id, "STAI-4", "an upgraded task works like any other");
  const fresh = c.tasks.create(a, null, { title: "a3" });
  assert.equal(fresh.id, "OPS-2", "the next number is past the highest still in use");
  assert.equal(fresh.description, "", "new tasks get no such note");
});

test("the task events carry the ID, and agents see it in the channel snapshot", (t) => {
  const { c, id, add } = fixture(t);
  const alice = add("Alice");
  const task = c.tasks.create(id, alice, { title: "Shown" });
  const event = c.history(id, null).events.find((e) => e.type === "task.created");
  assert.equal(event.payload.task.id, "COB-1");
  assert.equal(c.snapshot(id, alice).tasks[0].id, task.id);
});

test("agents are told a task has one ID, from Settings or the project's own naming, and never one in its title", () => {
  const text = taskInstructions("http://x/api/channels/c", "OPS");
  assert.match(text, /exactly one ID/i);
  assert.match(text, /"id"/);
  assert.match(text, /OPS-7/);
  assert.match(text, /next number/i);
  assert.match(text, /naming convention/i);
  assert.match(text, /never put an ID, step number or plan code in a title/i);
  assert.match(text, /change a task's ID/i);
  assert.match(text, /\/tasks\/TASK_ID\b/);
  assert.doesNotMatch(text, /long id|"key"|TASK_ID_OR_KEY/i);
  assert.match(taskInstructions("http://x/api/channels/c"), /COB-7/, "COB by default");
  const join = channelInstructions({ id: "c", title: "T", purpose: "", projectPath: "", invite: "i" }, "http://x", "general", undefined, "OPS");
  assert.match(join, /OPS-7/);
  assert.match(channelWorkGuidance, /exactly one ID/i);
  assert.match(channelWorkGuidance, /naming convention/i);
  assert.match(channelWorkGuidance, /never put an ID, step number or plan code in a title/i);
  assert.doesNotMatch(channelWorkGuidance, /\btask key\b|\bkey\s*:/i);
});

test("the web shows a task as its ID then its title", () => {
  assert.equal(taskHeading({ id: "COB-7", title: "Ship it" }), "COB-7 · Ship it");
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

test("the settings API saves and reports the minimum stint before rotation, 180 minutes by default", async (t) => {
  const { call, root } = await api(t);
  assert.equal((await call("/settings")).data.minStintMinutes, 180);
  const saved = await call("/settings", { minStintMinutes: 240 }, "PUT");
  assert.equal(saved.status, 200);
  assert.equal(saved.data.minStintMinutes, 240);
  assert.equal(readSettings(root).minStintMinutes, 240);
  for (const bad of [5, 2000, 90.5, "90"]) {
    const refused = await call("/settings", { minStintMinutes: bad }, "PUT");
    assert.equal(refused.status, 400);
    assert.match(refused.data.error, /minimum stint/i);
  }
  assert.equal((await call("/settings")).data.minStintMinutes, 240, "unchanged");
});

test("the settings API saves the maximum stint, 360 minutes by default, and never below the minimum", async (t) => {
  const { call, root } = await api(t);
  assert.equal((await call("/settings")).data.maxStintMinutes, 360);
  const saved = await call("/settings", { minStintMinutes: 120, maxStintMinutes: 300 }, "PUT");
  assert.equal(saved.status, 200);
  assert.equal(saved.data.maxStintMinutes, 300);
  assert.equal(readSettings(root).maxStintMinutes, 300);
  const below = await call("/settings", { maxStintMinutes: 90 }, "PUT");
  assert.equal(below.status, 400);
  assert.match(below.data.error, /maximum stint.*minimum/i);
  const raised = await call("/settings", { minStintMinutes: 400 }, "PUT");
  assert.equal(raised.status, 400, "raising the minimum past the maximum is refused too");
  for (const bad of [5, 3000, 90.5]) assert.equal((await call("/settings", { maxStintMinutes: bad }, "PUT")).status, 400);
  assert.equal((await call("/settings")).data.maxStintMinutes, 300, "unchanged");
});

test("over HTTP an agent creates a task with or without an ID, and reads and updates it by that ID", async (t) => {
  const { app, call } = await api(t);
  const channel = app.channels.create({ title: "HTTP IDs" }).channel;
  const alice = app.channels.join(channel.id, { invite: app.channels.channel(channel.id).invite, name: "Alice", engine: "cursor_ide" });
  const as = (path, body) => call(`/channels/${channel.id}${path}`, body, body ? "POST" : "GET", alice.token);
  const first = (await as("/tasks", { title: "Numbered for me" })).data;
  assert.equal(first.id, "COB-1");
  const second = (await as("/tasks", { title: "Ticket work", id: "STAI-9" })).data;
  assert.equal(second.id, "STAI-9");
  const clash = await as("/tasks", { title: "Clash", id: "stai-9" });
  assert.equal(clash.status, 409);
  const byKey = await as("/tasks/COB-1");
  assert.equal(byKey.status, 200);
  assert.equal(byKey.data.id, first.id);
  assert.equal((await as("/tasks/stai-9")).data.id, second.id);
  assert.equal((await as("/tasks/COB-99")).status, 404);
  const accepted = await as("/tasks/COB-1", { version: 1, action: "accept" });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.data.status, "in_progress");
  assert.equal(accepted.data.id, "COB-1");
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
