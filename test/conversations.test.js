import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  existsSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  renameSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startServer } from "../src/server.js";

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-conversations-"));
  const app = await startServer({
    root,
    port: 0,
    personasDir: join(root, "personas"),
    open: async () => {},
  });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const call = (path, method = "GET", token = app.control) =>
    fetch(app.url + path, {
      method,
      headers: { Authorization: `Bearer ${token}` },
    });
  return { root, app, call };
}

test("quicksearch matches titles, purposes and message text including archived conversations", async (t) => {
  const { app, call } = await fixture(t);
  const a = app.store.create({
    title: "Launch review",
    purpose: "Release readiness",
  }).room;
  const b = app.store.create({ title: "Old notes", purpose: "Budget" }).room;
  app.store.human(b.id, "The uncommonquartz approach reduces cost by 20%.");
  app.store.archive(b.id, true);
  for (const [q, id] of [
    ["LAUNCH", a.id],
    ["readiness", a.id],
    ["uncommonquartz", b.id],
    ["20%", b.id],
  ]) {
    const response = await call(`/api/rooms?q=${encodeURIComponent(q)}`);
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(
      result.rooms.map((r) => r.id),
      [id],
    );
    assert.equal(result.total, 2);
  }
  assert.deepEqual(
    (await (await call("/api/rooms?q=not-present")).json()).rooms,
    [],
  );
  assert.equal(
    (await (await call("/api/rooms?q=%20%20")).json()).rooms.length,
    2,
  );
  assert.equal((await call(`/api/rooms?q=${"x".repeat(201)}`)).status, 400);
});

test("deletion requires human authorization and no connected agents, removes scoped data and notifies viewers", async (t) => {
  const { app, root, call } = await fixture(t);
  const room = app.store.create({
    title: "Disposable",
    attachments: [
      {
        name: "brief.txt",
        content: Buffer.from("Brief").toString("base64"),
        encoding: "base64",
      },
    ],
  }).room;
  const keep = app.store.create({ title: "Keep this" }).room;
  const joined = app.store.join(room.id, {
    name: "Alice",
    engine: "test",
    model: "fixture",
    persona: { filename: "alice.md", content: "# Alice\nA careful reviewer." },
  });
  const member = app.store.auth(joined.token, room.id);
  const path = `/api/rooms/${room.id}`;
  assert.equal((await call(path, "DELETE", "invalid")).status, 401);
  assert.equal((await call(path, "DELETE", joined.token)).status, 401);
  assert.equal((await call(path, "DELETE")).status, 409);
  assert.ok(existsSync(app.store.roomDir(room.id)));
  app.store.run(
    "INSERT INTO requests VALUES(?,?,?)",
    member.id,
    "test-key",
    "{}",
  );
  app.store.run(
    "INSERT INTO participants VALUES(?,?,?)",
    member.id,
    room.id,
    JSON.stringify({ id: member.id, roomId: room.id, status: "stopped" }),
  );
  app.store.leave(member.id, "done");
  // A managed process can still be stopping after its membership is revoked.
  app.participants.live.set("stopping-fixture", { data: { roomId: room.id } });
  try {
    assert.equal((await call(path, "DELETE")).status, 409);
  } finally {
    app.participants.live.delete("stopping-fixture");
  }
  app.store.archive(room.id, true);
  const folder = app.store.roomDir(room.id);
  const keepFolder = app.store.roomDir(keep.id);
  const ac = new AbortController();
  t.after(() => ac.abort());
  const response = await fetch(app.url + path + "/events", {
    signal: ac.signal,
  });
  const reader = response.body.getReader();
  const deleted = await call(path, "DELETE");
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { ok: true, cleanupPending: false });
  let events = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    events += new TextDecoder().decode(value);
  }
  assert.match(events, /event: room-deleted/);
  assert.equal(existsSync(folder), false);
  assert.equal(existsSync(keepFolder), true);
  assert.equal((await call(path)).status, 404);
  assert.equal((await call(path, "DELETE")).status, 404);
  assert.equal(app.participants.discussion.rooms.has(room.id), false);
  for (const table of [
    "rooms",
    "members",
    "events",
    "artifacts",
    "attachments",
    "participants",
    "souls",
    "member_temperaments",
    "requests",
  ])
    assert.equal(
      app.store.get(`SELECT COUNT(*) AS n FROM ${table}`).n,
      table === "rooms" || table === "events" ? 1 : 0,
      table,
    );
  assert.equal(app.store.list().length, 1);
  assert.equal(app.store.room(keep.id).title, "Keep this");
});

test("SQL rollback restores the conversation folder and deletion never follows room symlinks", async (t) => {
  const { app, root, call } = await fixture(t);
  const room = app.store.create({ title: "Protected" }).room;
  const folder = app.store.roomDir(room.id);
  writeFileSync(join(folder, "note.txt"), "preserve me");
  app.store.db.exec(
    "CREATE TRIGGER reject_room_delete BEFORE DELETE ON rooms BEGIN SELECT RAISE(ABORT,'test rollback'); END;",
  );
  assert.throws(() => app.store.deleteRoom(room.id), /test rollback/);
  assert.equal(readFileSync(join(folder, "note.txt"), "utf8"), "preserve me");
  assert.equal(app.store.room(room.id).title, "Protected");
  app.store.db.exec("DROP TRIGGER reject_room_delete");
  const saved = join(root, "saved-room"),
    outside = join(root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "keep.txt"), "outside");
  renameSync(folder, saved);
  symlinkSync(
    outside,
    folder,
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.equal((await call(`/api/rooms/${room.id}`, "DELETE")).status, 400);
  assert.equal(readFileSync(join(outside, "keep.txt"), "utf8"), "outside");
  unlinkSync(folder);
  renameSync(saved, folder);
  symlinkSync(
    outside,
    join(folder, "external-link"),
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.equal((await call(`/api/rooms/${room.id}`, "DELETE")).status, 200);
  assert.equal(readFileSync(join(outside, "keep.txt"), "utf8"), "outside");
});
