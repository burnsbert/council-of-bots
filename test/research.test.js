import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.js";
import { Discussion } from "../src/discussion.js";
import { startServer } from "../src/server.js";

const until = async (fn) => {
  const deadline = Date.now() + 5000;
  while (!fn()) {
    assert.ok(Date.now() < deadline, "Timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
};

test("managed prep and research timeouts stop inference, fence late output, and restart for bidding", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-timeout-"));
  const sessions = [];
  let finishPrep, finishResearch;
  const timeouts = [];
  const app = await startServer({
    root,
    port: 0,
    personasDir: join(root, "personas"),
    participantOptions: {
      catalog: {
        resolve: async () => ({
          engine: { executable: {} },
          model: { resolvedModel: "test" },
        }),
      },
      sessionFactory: () => {
        const session = {
          start: async () => {},
          stop: async () => {
            session.stopped = true;
          },
          turn: async (text, options) => {
            if (
              text.startsWith("ROUND ZERO") ||
              text.startsWith("RESEARCH ROUND")
            )
              timeouts.push(options?.timeoutMs);
            if (text.startsWith("ROUND ZERO"))
              return new Promise((r) => {
                finishPrep = r;
              });
            if (text.startsWith("BID REQUEST")) return "5";
            if (text.startsWith("RESEARCH ROUND"))
              return new Promise((r) => {
                finishResearch = r;
              });
            return "[research: timeout handling]";
          },
        };
        sessions.push(session);
        return session;
      },
    },
  });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const roomId = app.store.create({
    title: "Timeouts",
    roundBudget: 1,
    maxPrepMinutes: 30,
  }).room.id;
  const p = await app.participants.add(roomId, {
    name: "Lucy",
    engine: "codex",
    model: "test",
  });
  await until(() => finishPrep);
  const member = app.participants.live.get(p.id).member;
  app.participants.discussion.prepared(member, "timed out");
  finishPrep("Late private notes must not be posted");
  await until(() => sessions.length === 2 && p.status === "idle");
  assert.ok(sessions[0].stopped);
  app.store.human(roomId, "Research now");
  await until(() => finishResearch);
  assert.equal(timeouts.length, 2);
  assert.ok(timeouts.every((ms) => ms > 29 * 60000 && ms <= 30 * 60000 + 1000));
  app.participants.discussion.cancelWork(
    p.id,
    "Research time limit reached",
    true,
  );
  finishResearch("Late findings must not be published");
  await until(() => sessions.length === 3 && p.status === "idle");
  assert.ok(sessions[1].stopped);
  const attachments = app.store.snapshot(roomId).attachments;
  assert.equal(attachments.length, 1);
  assert.match(
    Buffer.from(
      app.store.readArtifact(roomId, attachments[0].path).content,
    ).toString(),
    /No completed research results/,
  );
  assert.ok(
    !JSON.stringify(app.store.history(roomId)).includes("Late findings"),
  );
  assert.equal(app.participants.roundState(roomId).completed, 1);
});
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-research-"));
  const store = new Store(root);
  const d = new Discussion(store);
  t.after(() => {
    d.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const roomId = store.create({
    title: "Research",
    attachments: [
      {
        name: "Design Notes.md",
        mime: "text/markdown",
        content: Buffer.from("A human-supplied constraint").toString("base64"),
      },
      {
        name: "Data.bin",
        content: Buffer.from([0, 255, 42]).toString("base64"),
      },
    ],
  }).room.id;
  const member = (name) =>
    store.auth(
      store.join(roomId, { name, engine: "Test", model: "test" }).token,
    );
  const bid = (m) =>
    d.bid(m, { roundId: d.snapshot(roomId).bidRoundId, value: 5 });
  return { store, d, root, roomId, member, bid };
}

test("creation stores multiple attachments durably, validates limits, and defaults prep to three minutes", (t) => {
  const { store, roomId, root } = fixture(t);
  assert.equal(store.room(roomId).maxPrepMinutes, 3);
  const files = store.snapshot(roomId).attachments;
  assert.equal(files.length, 2);
  assert.equal(files[0].name, "Design Notes.md");
  assert.equal(
    readFileSync(new URL(files[0].fileUrl), "utf8"),
    "A human-supplied constraint",
  );
  assert.deepEqual(
    Buffer.from(store.readArtifact(roomId, files[1].path).content),
    Buffer.from([0, 255, 42]),
  );
  for (const bad of [0, 31, true, "3", 1.5])
    assert.throws(
      () => store.create({ title: "Bad", maxPrepMinutes: bad }),
      /maxPrepMinutes/,
    );
  assert.throws(
    () =>
      store.create({
        title: "Bad",
        attachments: [{ name: "x", content: "bad!" }],
      }),
    /base64/,
  );
  assert.throws(
    () => store.create({ title: "Bad", attachments: Array(21).fill({}) }),
    /20 files/,
  );
  const before = store.all("SELECT id FROM rooms").length;
  assert.throws(
    () =>
      store.create({
        title: "Too big",
        attachments: [
          {
            name: "big",
            content: Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64"),
          },
        ],
      }),
    /10 MiB/,
  );
  assert.equal(store.all("SELECT id FROM rooms").length, before);
  const other = new Store(root);
  try {
    assert.deepEqual(other.snapshot(roomId).attachments, files);
  } finally {
    other.close();
  }
});

test("attachments with equal timestamps retain input order across snapshots and restart", (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-attachment-order-"));
  let store = new Store(root, { now: () => 1000 });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const names = Array.from({ length: 20 }, (_, i) => `File ${i}.txt`);
  const roomId = store.create({ title: "Equal timestamps", attachments: names.map((name) => ({
    name, content: Buffer.from(name).toString("base64"),
  })) }).room.id;
  const rows = store.all("SELECT updatedAt FROM artifacts WHERE roomId=?", roomId);
  assert.equal(new Set(rows.map((row) => row.updatedAt)).size, 1);
  assert.deepEqual(store.snapshot(roomId).attachments.map((file) => file.name), names);
  store.close(); store = new Store(root, { now: () => 1000 });
  assert.deepEqual(store.snapshot(roomId).attachments.map((file) => file.name), names);
});

test("round zero is a barrier without consuming rounds; research uses a turn and shares results before the next round", (t) => {
  const { store, d, roomId, member, bid } = fixture(t);
  const lucy = member("Lucy"),
    frank = member("Frank");
  d.queue(roomId, 2);
  assert.equal(d.snapshot(roomId).phase, "preparing");
  assert.equal(d.snapshot(roomId).completed, 0);
  assert.equal(d.snapshot(roomId).remaining, 2);
  d.prepared(lucy);
  bid(lucy);
  assert.equal(d.snapshot(roomId).currentMemberId, null);
  d.prepared(frank);
  bid(frank);
  const roundId = d.snapshot(roomId).roundId;
  assert.throws(
    () => d.startResearch(frank, { roundId, topic: "Too soon" }),
    /bid-ranked/,
  );
  const task = d.startResearch(lucy, {
    roundId,
    topic: "Attachment tradeoffs",
  });
  assert.equal(d.snapshot(roomId).currentMemberId, frank.id);
  assert.deepEqual(
    d.startResearch(lucy, { roundId, topic: "Attachment tradeoffs" }),
    task,
  );
  assert.throws(() => bid(lucy), /not open/);
  d.pass(frank, roundId);
  bid(frank);
  assert.equal(d.snapshot(roomId).phase, "researching");
  const doc = d.finishResearch(lucy, {
    researchId: task.id,
    content:
      "Evidence from the uploaded design notes.\n\nLimitations: no external sources checked.",
  });
  assert.deepEqual(
    d.finishResearch(lucy, { researchId: task.id, content: "Retry" }),
    doc,
  );
  assert.equal(store.snapshot(roomId).attachments.length, 3);
  assert.match(
    Buffer.from(store.readArtifact(roomId, doc.path).content).toString(),
    /Evidence from/,
  );
  bid(lucy);
  assert.equal(d.snapshot(roomId).phase, "speaking");
  assert.equal(d.snapshot(roomId).completed, 1);
  assert.equal(
    store.history(roomId).events.filter((e) => e.type === "research.finished")
      .length,
    1,
  );
});

test("prep and research deadlines release the barrier; pause fences late documents and resumes preparation", (t) => {
  const { store, d, roomId, member, bid } = fixture(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lucy = member("Lucy");
  d.queue(roomId);
  t.mock.timers.tick(180000);
  assert.equal(d.snapshot(roomId).preparation[0].status, "timed out");
  bid(lucy);
  const task = d.startResearch(lucy, {
    roundId: d.snapshot(roomId).roundId,
    topic: "Slow research",
  });
  t.mock.timers.tick(180000);
  assert.equal(d.research.get(lucy.id).status, "timed out");
  assert.throws(
    () => d.finishResearch(lucy, { researchId: task.id, content: "Late" }),
    /no longer active/,
  );
  const frank = member("Frank");
  d.pause(roomId);
  assert.equal(d.preparations.get(frank.id).status, "Room paused");
  d.resume(roomId);
  assert.equal(d.preparations.get(frank.id).status, "pending");
  bid(lucy);
  bid(frank);
  const task2 = d.startResearch(lucy, {
    roundId: d.snapshot(roomId).roundId,
    topic: "Cancelled research",
  });
  d.pause(roomId);
  assert.throws(
    () =>
      d.finishResearch(lucy, { researchId: task2.id, content: "Late again" }),
    /no longer active/,
  );
  assert.equal(store.snapshot(roomId).attachments.length, 4);
});

test("managed agents prepare concurrently and research documents reach other agents through HTTP", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-managed-research-"));
  const prompts = [],
    prep = new Map();
  let finishResearch;
  const app = await startServer({
    root,
    port: 0,
    personasDir: join(root, "personas"),
    participantOptions: {
      catalog: {
        resolve: async () => ({
          engine: { executable: {} },
          model: { resolvedModel: "test" },
        }),
      },
      sessionFactory: (c) => {
        const name = c.instructions.match(/You are (\w+)/)[1];
        return {
          start: async () => {},
          stop: async () => {},
          turn: async (text) => {
            prompts.push({ name, text });
            if (text.startsWith("ROUND ZERO"))
              return new Promise((r) => prep.set(name, r));
            if (text.startsWith("BID REQUEST")) return "5";
            if (text.startsWith("RESEARCH ROUND"))
              return new Promise((r) => {
                finishResearch = r;
              });
            return name === "Lucy"
              ? "[research: usability evidence]"
              : "+1 Lucy";
          },
        };
      },
    },
  });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const post = async (path, body, token = app.browserToken) => {
    const response = await fetch(`${app.url}/api${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    assert.ok(response.ok, await response.clone().text());
    return response.json();
  };
  const room = await post("/rooms", {
    title: "Preparation test",
    roundBudget: 1,
    maxPrepMinutes: 2,
    attachments: [
      { name: "Brief.txt", content: Buffer.from("Read me").toString("base64") },
    ],
  });
  const roomId = room.room.id;
  for (const name of ["Lucy", "Frank"])
    await post(`/rooms/${roomId}/participants`, {
      engine: "codex",
      model: "test",
      name,
    });
  await until(() => prep.size === 2);
  assert.ok(
    prompts.every(
      (p) => p.text.includes("Brief.txt") && p.text.includes("read_artifact"),
    ),
  );
  await post(`/rooms/${roomId}/human`, { text: "Discuss the brief" });
  prep.get("Lucy")("Prepared");
  await until(() => app.participants.roundState(roomId).bids.length === 1);
  assert.ok(!prompts.some((p) => p.text.startsWith("SPEAKING TURN")));
  prep.get("Frank")("Prepared");
  await until(
    () =>
      finishResearch &&
      app.participants.roundState(roomId).phase === "researching",
  );
  assert.ok(
    prompts.some(
      (p) =>
        p.name === "Frank" &&
        p.text.includes(
          "Lucy is spending this round researching usability evidence",
        ),
    ),
  );
  finishResearch(
    "## Findings\nThe brief is available to everyone.\n\nSource: Brief.txt.",
  );
  await until(
    () =>
      app.store.snapshot(roomId).attachments.length === 2 &&
      app.participants.roundState(roomId).phase === "ready",
  );
  const doc = app.store
    .snapshot(roomId)
    .attachments.find((a) => a.kind === "research");
  const peer = [...app.participants.live.values()].find(
    (p) => p.data.name === "Frank",
  );
  const read = await post(
    `/rooms/${roomId}/artifact/read`,
    { path: doc.path },
    peer.joined.token,
  );
  assert.match(read.content, /Findings/);
  assert.match(app.participants.context(peer).text, /Lucy's research results/);
  assert.match(app.participants.context(peer).text, /usability evidence/);
  assert.equal(app.participants.roundState(roomId).completed, 1);
});

test("startResearch validates roundId, whitespace purpose falls back cleanly, and managed research retries empty output", async (t) => {
  const { store, d, roomId, member, bid } = fixture(t);
  const blankPurpose = store.create({ title: "Blank", purpose: "   \n  " });
  assert.match(blankPurpose.room.purpose, /Share ideas/);
  const lucy = member("Lucy");
  d.prepared(lucy);
  bid(lucy);
  d.queue(roomId, 1);
  assert.throws(
    () => d.startResearch(lucy, { topic: "Missing roundId" }),
    (err) => err.status === 400 && /roundId is required/.test(err.message),
  );
  assert.throws(
    () => d.startResearch(lucy, { roundId: "", topic: "Empty roundId" }),
    (err) => err.status === 400 && /roundId is required/.test(err.message),
  );
  assert.throws(
    () => d.pass(lucy, ""),
    (err) => err.status === 400 && /roundId is required/.test(err.message),
  );

  // Managed agent: backtick-wrapped research directive + empty first research turn retries once cleanly.
  const root = mkdtempSync(join(tmpdir(), "council-research-retry-"));
  let researchCalls = 0;
  const app = await startServer({
    root,
    port: 0,
    personasDir: join(root, "personas"),
    participantOptions: {
      catalog: {
        resolve: async () => ({
          engine: { executable: {} },
          model: { resolvedModel: "test" },
        }),
      },
      sessionFactory: () => ({
        start: async () => {},
        stop: async () => {},
        turn: async (text) => {
          if (text.startsWith("ROUND ZERO")) return "Prepared";
          if (text.startsWith("BID REQUEST")) return "5";
          if (text.startsWith("RESEARCH ROUND")) {
            researchCalls++;
            return "   ";
          }
          if (text.startsWith("Your research document was empty")) {
            researchCalls++;
            return "Verified retry findings.";
          }
          return "`[research: edge cases]`";
        },
      }),
    },
  });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const managedRoom = app.store.create({ title: "Retry", roundBudget: 1 }).room
    .id;
  const agent = await app.participants.add(managedRoom, {
    name: "Iris",
    engine: "codex",
    model: "test",
  });
  await until(() => agent.status === "idle");
  app.store.human(managedRoom, "Investigate edge cases");
  await until(
    () =>
      app.store.snapshot(managedRoom).attachments.length === 1 &&
      agent.status === "idle",
  );
  assert.equal(researchCalls, 2);
  const doc = app.store.snapshot(managedRoom).attachments[0];
  assert.match(
    Buffer.from(
      app.store.readArtifact(managedRoom, doc.path).content,
    ).toString(),
    /Verified retry findings/,
  );
});
