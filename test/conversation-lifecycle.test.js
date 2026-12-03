import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { startServer } from "../src/server.js";
import { Store } from "../src/store.js";

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-lifecycle-"));
  const app = await startServer({ root, port: 0, personasDir: join(root, "personas"), open: async () => {} });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const post = (id, action, body = {}) =>
    fetch(`${app.url}/api/rooms/${id}/${action}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${app.control}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const room = () => app.store.create({ title: "Retro", purpose: "Talk it through" }).room;
  const updates = (id) => app.store.history(id).events.filter((e) => e.type === "room.updated").map((e) => e.payload);
  return { app, root, post, room, updates };
}

test("a conversation goes active, ended, archived, and back again", async (t) => {
  const { app, post, room, updates } = await fixture(t);
  const { id } = room();
  assert.equal(app.store.room(id).endedAt, null, "a new conversation is active");

  // Archiving needs an ended conversation, and refusing it changes nothing.
  const early = await post(id, "archive", { archived: true });
  assert.equal(early.status, 409);
  assert.match((await early.json()).error, /End the conversation before archiving it/);
  assert.equal(app.store.room(id).archived, 0);
  assert.deepEqual(updates(id), []);

  // Ending keeps the conversation listed; it is not archived.
  const ended = await post(id, "end");
  assert.equal(ended.status, 200);
  assert.deepEqual(await ended.json(), { ok: true, stopped: 0, ended: true, remainingExternal: 0 });
  const endedRow = app.store.room(id);
  assert.ok(endedRow.endedAt != null);
  assert.equal(endedRow.archived, 0, "ending does not archive");
  assert.equal(app.store.list().find((r) => r.id === id).endedAt, endedRow.endedAt, "the list carries the end time");
  assert.deepEqual(updates(id), [{ ended: true, endedAt: endedRow.endedAt }]);

  // Ending again changes nothing and says nothing new.
  assert.equal((await post(id, "end")).status, 200);
  assert.equal(app.store.room(id).endedAt, endedRow.endedAt);
  assert.equal(updates(id).length, 1);

  // Archive, archive again (no-op), unarchive back to ended.
  assert.equal((await post(id, "archive", { archived: true })).status, 200);
  assert.equal(app.store.room(id).archived, 1);
  assert.equal(updates(id).length, 2);
  assert.equal((await post(id, "archive", { archived: true })).status, 200);
  assert.equal(updates(id).length, 2, "archiving an archived conversation says nothing new");
  assert.equal((await post(id, "archive", { archived: false })).status, 200);
  assert.equal(app.store.room(id).archived, 0);
  assert.equal(app.store.room(id).endedAt, endedRow.endedAt, "unarchiving leaves it ended");
  assert.equal((await post(id, "archive", { archived: false })).status, 200);
  assert.equal(updates(id).length, 3);

  // Reopen makes it active again.
  assert.equal((await post(id, "reopen")).status, 200);
  assert.equal(app.store.room(id).endedAt, null);
  assert.equal(updates(id).at(-1).ended, false);
  assert.equal((await post(id, "reopen")).status, 200);
  assert.equal(updates(id).length, 4, "reopening an active conversation says nothing new");
});

test("reopening an archived conversation unarchives it too", async (t) => {
  const { app, post, room } = await fixture(t);
  const { id } = room();
  await post(id, "end");
  await post(id, "archive", { archived: true });
  const reopened = await post(id, "reopen");
  assert.equal(reopened.status, 200);
  const row = app.store.room(id);
  assert.equal(row.endedAt, null);
  assert.equal(row.archived, 0);
});

test("an ended or archived conversation takes no messages, teammates or rounds until reopened", async (t) => {
  const { app, post, room } = await fixture(t);
  const { id } = room();
  await post(id, "end");
  const refused = async () => [
    (await post(id, "human", { text: "Hello?" })).status,
    (await post(id, "continue", { rounds: 1 })).status,
    (await post(id, "pause")).status,
    (await post(id, "resume")).status,
  ];
  assert.deepEqual(await refused(), [409, 409, 409, 409], "ended");
  assert.throws(() => app.store.join(id, { name: "Late", engine: "Codex", model: "x" }), /ended/i);
  await post(id, "archive", { archived: true });
  assert.deepEqual(await refused(), [409, 409, 409, 409], "ended and archived");
  await post(id, "reopen");
  assert.equal((await post(id, "human", { text: "Back again" })).status, 200);
  assert.ok(app.store.join(id, { name: "Early", engine: "Codex", model: "x" }).member);
});

test("ending waits for external sessions to leave; the old shutdown route still works", async (t) => {
  const { app, post, room } = await fixture(t);
  const { id } = room();
  const external = app.store.join(id, { name: "Charlie", engine: "Codex", model: "external" });
  const partial = await post(id, "end");
  assert.equal(partial.status, 200);
  assert.deepEqual(await partial.json(), { ok: true, stopped: 0, ended: false, remainingExternal: 1 });
  assert.equal(app.store.room(id).endedAt, null, "not ended while an external session remains");
  assert.throws(() => app.store.end(id), /participants to leave/);
  app.store.leave(external.member.id, "left");
  const legacy = await post(id, "shutdown");
  assert.deepEqual(await legacy.json(), { ok: true, stopped: 0, ended: true, remainingExternal: 0 });
  assert.ok(app.store.room(id).endedAt != null);
});

test("only the human can end, reopen or archive a conversation", async (t) => {
  const { app, room } = await fixture(t);
  const { id } = room();
  const agent = app.store.join(id, { name: "Charlie", engine: "Codex", model: "external" });
  for (const [action, body] of [["end", {}], ["reopen", {}], ["archive", { archived: true }]]) {
    const response = await fetch(`${app.url}/api/rooms/${id}/${action}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${agent.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.ok([401, 403].includes(response.status), `${action} refused for an agent (${response.status})`);
  }
  assert.equal(app.store.room(id).endedAt, null);
});

test("conversations archived by an earlier version become ended and archived", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-lifecycle-migrate-"));
  const first = new Store(root);
  const old = first.create({ title: "Old", purpose: "Archived before ending existed" }).room;
  const live = first.create({ title: "Live", purpose: "Never archived" }).room;
  first.human(old.id, "A last message");
  first.close();
  const db = new DatabaseSync(join(root, "council.sqlite"));
  db.exec("ALTER TABLE rooms DROP COLUMN endedAt");
  db.prepare("UPDATE rooms SET archived=1 WHERE id=?").run(old.id);
  db.close();
  const next = new Store(root);
  // Close the database before removing its folder: Windows can't delete an open file.
  t.after(() => {
    next.close();
    rmSync(root, { recursive: true, force: true });
  });
  const migrated = next.room(old.id);
  assert.equal(migrated.archived, 1);
  assert.ok(migrated.endedAt != null, "an archived conversation was ended");
  assert.equal(next.room(live.id).endedAt, null, "an unarchived one is still active");
  assert.equal(next.room(live.id).archived, 0);
});

test("a conversation archived without ever being ended stays read-only and can be reopened", async (t) => {
  const { app, post, room } = await fixture(t);
  const { id } = room();
  // What an older version leaves behind if it archives after an upgrade.
  app.store.run("UPDATE rooms SET archived=1 WHERE id=?", id);
  assert.equal((await post(id, "human", { text: "Hello?" })).status, 409);
  assert.equal((await post(id, "reopen")).status, 200);
  assert.equal(app.store.room(id).archived, 0);
  assert.equal((await post(id, "human", { text: "Back again" })).status, 200);
});

test("reopening resumes a conversation that was paused when it ended, and leaves a paused active one alone", async (t) => {
  const { app, post, room } = await fixture(t);
  const { id } = room();
  const paused = () => app.participants.roundState(id).paused;
  app.participants.discussion.pause(id);
  assert.equal(paused(), true);
  assert.equal((await post(id, "reopen")).status, 200);
  assert.equal(paused(), true, "reopening an active conversation changes nothing");
  await post(id, "end");
  assert.equal((await post(id, "reopen")).status, 200);
  assert.equal(paused(), false, "a reopened conversation starts unpaused");
});
