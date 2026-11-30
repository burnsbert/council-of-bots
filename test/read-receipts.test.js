import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";

async function fixture(t, participantOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "council-receipts-"));
  const options = {
    root,
    port: 0,
    personasDir: join(root, "personas"),
    participantOptions,
  };
  let app = await startServer(options);
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    get app() {
      return app;
    },
    async restart() {
      await app.close();
      app = await startServer(options);
    },
    async read(path, token = app.control) {
      const response = await fetch(app.url + path, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(response.status, 200);
      return response.json();
    },
  };
}
const message = (history, id) => history.events.find((e) => e.id === id);

test("channel receipts count only delivered human messages, isolate DMs, deduplicate and persist", async (t) => {
  const f = await fixture(t),
    c = f.app.channels;
  const id = c.create({ title: "Receipt verification" }).channel.id;
  const joinAgent = (name) =>
    c.join(id, { name, engine: "Test", invite: c.channel(id).invite });
  const alice = joinAgent("Alice"),
    bob = joinAgent("Bob");
  const broadcast = c.message(id, null, { text: "Everyone please read" });
  const dm = c.message(id, null, { text: "Only Alice", to: alice.self.id });
  const agentMessage = c.message(id, alice.self, { text: "Agent reply" });
  const path = `/api/channels/${id}/history`;
  assert.deepEqual(message(await f.read(path), broadcast.id).seenBy, []);
  await f.read(`/api/channels/${id}`, alice.token); // Roster is not a read.
  assert.equal(c.get("SELECT COUNT(*) AS n FROM message_receipts").n, 0);
  const bobHistory = await f.read(path, bob.token);
  assert.equal(message(bobHistory, broadcast.id).seenBy.length, 1);
  assert.ok(!message(bobHistory, dm.id));
  await f.read(path, alice.token);
  await f.read(path, alice.token);
  const all = await f.read(path);
  assert.deepEqual(
    message(all, broadcast.id)
      .seenBy.map((r) => r.name)
      .sort(),
    ["Alice", "Bob"],
  );
  assert.deepEqual(
    message(all, dm.id).seenBy.map((r) => r.name),
    ["Alice"],
  );
  assert.equal(message(all, agentMessage.id).seenBy, undefined);
  assert.equal(all.events.filter((e) => e.type === "message.seen").length, 3);
  assert.ok(
    !(await f.read(path, bob.token)).events.some(
      (e) => e.type === "message.seen" && e.payload.messageId === dm.id,
    ),
  );
  // Do not count messages outside the page actually delivered.
  const later = c.message(id, null, { text: "Later" });
  c.markSeen(id, bob.self.id, c.history(id, bob.self, 0, 1).events);
  assert.deepEqual(message(c.history(id, null), later.id).seenBy, []);
  // Long polling also records the newly returned message.
  const cursor = c.history(id, null).cursor;
  const pending = f.read(`${path}?after=${cursor}&wait=2`, bob.token);
  const next = c.message(id, null, { text: "Wake Bob" });
  assert.equal(message(await pending, next.id).seenBy[0].name, "Bob");
  await f.restart();
  assert.equal(message(await f.read(path), broadcast.id).seenBy.length, 2);
});

test("chat history and wait record reads, but browser reads and background notifications do not", async (t) => {
  const f = await fixture(t),
    s = f.app.store;
  const id = s.create({ title: "Chat receipts" }).room.id;
  const alice = s.join(id, { name: "Alice", engine: "Test", model: "fixture" });
  const bob = s.join(id, { name: "Bob", engine: "Test", model: "fixture" });
  const first = s.human(id, "Read this");
  const path = `/api/rooms/${id}`;
  await f.read(`${path}/history`);
  await f.read(`${path}/wait?after=0&observe=1`, alice.token);
  assert.equal(s.get("SELECT COUNT(*) AS n FROM message_receipts").n, 0);
  await f.read(`${path}/history`, alice.token);
  await f.read(`${path}/history`, alice.token);
  await f.read(`${path}/wait?after=0`, bob.token);
  assert.equal(message(s.history(id), first.id).seenBy.length, 2);
  assert.equal(
    s.history(id).events.filter((e) => e.type === "message.seen").length,
    2,
  );
  const cursor = s.history(id).cursor;
  const pending = f.read(
    `${path}/wait?after=${cursor}&timeout=2000`,
    alice.token,
  );
  const next = s.human(id, "Next message");
  assert.equal(message(await pending, next.id).seenBy[0].name, "Alice");
  await f.restart();
  assert.equal(message(f.app.store.history(id), first.id).seenBy.length, 2);
  // Receipts follow message/member deletion rather than blocking room cleanup.
  f.app.store.deleteRoom(id);
  assert.equal(
    f.app.store.get("SELECT COUNT(*) AS n FROM message_receipts").n,
    0,
  );
});

test("managed prompt receipts exclude omitted messages and are recorded on acceptance", async (t) => {
  let accept, finish;
  const f = await fixture(t, {
    catalog: {
      resolve: async () => ({
        engine: { label: "Test", executable: {} },
        model: { id: "fixture", resolvedModel: "fixture" },
      }),
    },
    sessionFactory: () => ({
      start: async () => {},
      turn: (prompt, options) =>
        new Promise((resolve) => {
          accept = options.onAccepted;
          finish = () => resolve("[quiet]");
        }),
      stop: async () => {
        finish?.();
      },
    }),
  });
  const s = f.app.store,
    room = s.create({ title: "Truncated prompt" }).room.id;
  const joined = s.join(room, {
    name: "Reader",
    engine: "Test",
    model: "fixture",
  });
  const old = s.human(room, "a".repeat(60000));
  const partial = s.human(room, "b".repeat(60000));
  const recent = s.human(room, "c".repeat(60000));
  const context = f.app.participants.context({
    member: joined.member,
    data: { roomId: room, cursor: 0 },
  });
  assert.ok(
    !context.events.some((e) => e.id === old.id || e.id === partial.id),
  );
  s.markSeen(joined.member, context.events);
  assert.deepEqual(message(s.history(room), old.id).seenBy, []);
  assert.equal(message(s.history(room), recent.id).seenBy.length, 1);
  const c = f.app.channels,
    channel = c.create({ title: "Managed channel" }).channel.id;
  const human = c.message(channel, null, { text: "Coordinate this" });
  await f.app.channelSessions.launch(channel, {
    engine: "codex",
    model: "fixture",
    name: "Coordinator",
  });
  for (let i = 0; !accept && i < 100; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.ok(accept);
  assert.deepEqual(message(c.history(channel, null), human.id).seenBy, []);
  accept();
  assert.equal(
    message(c.history(channel, null), human.id).seenBy[0].name,
    "Coordinator",
  );
  accept();
  finish();
  assert.equal(c.get("SELECT COUNT(*) AS n FROM message_receipts").n, 1);
});
