import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/store.js";
import { Discussion } from "../src/discussion.js";
import { startServer } from "../src/server.js";

function fixture(t, random, storeOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "council-bids-"));
  const store = new Store(root, storeOptions),
    d = new Discussion(store, { random });
  t.after(() => {
    d.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const roomId = store.create({ title: "Bids" }).room.id;
  const member = (name) => {
    const j = store.join(roomId, { name, engine: "Test", model: "test" });
    return store.auth(j.token, roomId);
  };
  const bid = (m, value) =>
    d.bid(m, { roundId: d.snapshot(roomId).bidRoundId, value });
  const pass = (m) => d.pass(m, d.snapshot(roomId).roundId);
  const speak = (m, text) => {
    const stick = store.claim(m);
    return store.speak(m, {
      token: stick.token,
      text,
      requestId: crypto.randomUUID(),
    });
  };
  return { store, d, roomId, member, bid, pass, speak };
}

test("eagerness plus arrival determines order, enforces stick turns, and collects fresh end-of-round bids", (t) => {
  const { store, d, roomId, member, bid, pass, speak } = fixture(t);
  const a = member("Alex"),
    b = member("Blake"),
    c = member("Charlie");
  d.queue(roomId, 2);
  assert.throws(() => store.claim(a), /bid-ranked/);
  assert.deepEqual(
    [bid(a, 1).score, bid(b, 10).score, bid(c, 4).score],
    [11, 19, 12],
  );
  assert.deepEqual(
    d.snapshot(roomId).order.map((x) => x.memberId),
    [b.id, c.id, a.id],
  );
  assert.throws(() => store.claim(a), /bid-ranked/);
  const firstId = d.snapshot(roomId).roundId;
  speak(b, "A proposal");
  speak(c, "+1 Blake");
  pass(a);
  assert.equal(d.snapshot(roomId).completed, 1);
  assert.equal(d.snapshot(roomId).phase, "bidding");
  assert.throws(
    () => d.bid(a, { roundId: crypto.randomUUID(), value: 8 }),
    /Stale/,
  );
  assert.equal(
    d.bid(a, { roundId: firstId, value: 1 }).score,
    11,
    "a retry after the round starts must return the original bid without entering a new round",
  );
  assert.throws(() => bid(a, 11), /1 to 10/);
  const again = bid(c, 8);
  assert.deepEqual(bid(c, 8), again);
  assert.throws(() => bid(c, 9), /already/);
  assert.equal(bid(a, 10).arrival, 2);
  bid(b, 1);
  assert.deepEqual(
    d.snapshot(roomId).order.map((x) => x.memberId),
    [a.id, c.id, b.id],
  );
  for (const m of [a, c, b]) pass(m);
  assert.equal(d.snapshot(roomId).active, false);
  assert.equal(d.snapshot(roomId).stoppedEarly, "quiet");
  assert.equal(d.snapshot(roomId).pendingBids.length, 3);
});

test("arrival bonus floors at zero and tied scores shuffle once", (t) => {
  const { d, roomId, member, bid } = fixture(t, () => 0, { maxAgents: 12 });
  const names = [
    "Avery",
    "Blake",
    "Charlie",
    "Drew",
    "Elias",
    "Frank",
    "Grace",
    "Hugo",
    "Iris",
    "Jamie",
    "Lucy",
    "Morgan",
  ];
  const members = names.map(member);
  const scores = members.map((m, i) => bid(m, i === 0 ? 1 : i === 1 ? 2 : 1));
  assert.deepEqual(
    scores.map((s) => s.bonus),
    [10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 0],
  );
  d.queue(roomId);
  const order = d.snapshot(roomId).order;
  assert.equal(order[0].memberId, members[1].id);
  assert.equal(order[1].memberId, members[0].id);
  assert.deepEqual(d.snapshot(roomId).order, order);
});

test("mid-round arrivals bid on entry for next round; departures and passes cannot strand the order", (t) => {
  const { store, d, roomId, member, bid, pass, speak } = fixture(t);
  const a = member("Alex"),
    b = member("Blake");
  bid(a, 5);
  bid(b, 5);
  d.queue(roomId, 2);
  const c = member("Charlie");
  const early = bid(c, 9);
  assert.equal(early.arrival, 1);
  assert.equal(d.snapshot(roomId).order.length, 2);
  assert.throws(() => store.claim(c), /bid-ranked/);
  speak(a, "A new point");
  store.leave(b.id);
  assert.equal(d.snapshot(roomId).phase, "bidding");
  bid(a, 1);
  assert.equal(d.snapshot(roomId).currentMemberId, c.id);
  pass(c);
  pass(a);
  assert.equal(d.snapshot(roomId).active, false);
});

test("pause rejects all members, invalidates unfinished bids, and resumes with fresh bidding", (t) => {
  const { store, d, roomId, member, bid } = fixture(t);
  const a = member("Alex");
  bid(a, 5);
  d.queue(roomId);
  const stick = store.claim(a),
    old = d.snapshot(roomId).bidRoundId;
  d.pause(roomId);
  assert.throws(
    () =>
      store.speak(a, { token: stick.token, text: "late", requestId: "late" }),
    /bid-ranked/,
  );
  assert.throws(() => bid(a, 5), /not open/);
  d.resume(roomId);
  assert.throws(() => d.bid(a, { roundId: old, value: 5 }), /Stale/);
  bid(a, 5);
  assert.equal(d.snapshot(roomId).currentMemberId, a.id);
});

test("round events remain in durable ID order when speaking emits nested state changes", (t) => {
  const { store, d, roomId, member, bid, speak } = fixture(t);
  const a = member("Alex"),
    b = member("Blake");
  bid(a, 5);
  bid(b, 5);
  d.queue(roomId);
  const observed = [];
  store.on("event", (e) => observed.push(e.id));
  speak(a, "first");
  speak(b, "second");
  assert.deepEqual(
    observed,
    [...observed].sort((a, b) => a - b),
  );
  const durable = store
    .history(roomId, observed[0] - 1)
    .events.map((e) => e.id);
  assert.deepEqual(observed, durable);
});

test("temporarily suspended bidders can resume, and an empty room resets arrival bonuses", (t) => {
  const { store, d, roomId, member, bid } = fixture(t);
  const a = member("Alex"),
    b = member("Blake");
  bid(a, 5);
  bid(b, 5);
  d.suspend(a, true);
  d.suspend(a, false);
  assert.equal(
    d.needsBid(a),
    false,
    "a still-valid submitted bid survives temporary suspension",
  );
  d.queue(roomId);
  assert.equal(d.snapshot(roomId).phase, "speaking");
  store.leave(a.id);
  store.leave(b.id);
  const c = member("Charlie");
  assert.equal(bid(c, 4).bonus, 10);
});

test("managed and external members share HTTP bid ordering, passes and end-of-round bidding", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-mixed-bids-"));
  let resolveBid, resolveSpeech;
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
        turn: (text) =>
          new Promise((resolve) => {
            if (text.startsWith("ROUND ZERO")) resolve("Prepared");
            else if (text.startsWith("BID REQUEST")) resolveBid = resolve;
            else resolveSpeech = resolve;
          }),
        stop: async () => {
          resolveBid?.("5");
          resolveSpeech?.("[quiet]");
        },
      }),
    },
  });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const until = async (fn) => {
    const end = Date.now() + 4000;
    while (!fn()) {
      assert.ok(Date.now() < end, "timed out");
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const roomId = app.store.create({ title: "Mixed bidding" }).room.id;
  const post = async (action, body, token = app.control) => {
    const response = await fetch(`${app.url}/api/rooms/${roomId}/${action}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  const managed = await app.participants.add(roomId, {
    engine: "codex",
    model: "test",
    name: "Alex",
  });
  await until(() => resolveBid);
  const external = (
    await post("join", {
      engine: "External",
      model: "test",
      name: "Blake",
      bid: 1,
    })
  ).data;
  await post("continue", { rounds: 2 });
  assert.equal((await post("claim", {}, external.token)).status, 409);
  resolveBid("10");
  await until(() => resolveSpeech);
  let state = app.participants.roundState(roomId);
  assert.deepEqual(
    state.order.map((b) => [b.memberId, b.score]),
    [
      [managed.id, 19],
      [external.member.id, 11],
    ],
  );
  assert.equal((await post("claim", {}, external.token)).status, 409);
  resolveBid = null;
  resolveSpeech("A managed proposal");
  await until(
    () =>
      app.participants.roundState(roomId).currentMemberId ===
      external.member.id,
  );
  const stick = (await post("claim", {}, external.token)).data;
  assert.equal(
    (
      await post(
        "speak",
        { token: stick.token, text: "+1 Alex", requestId: "mixed-one" },
        external.token,
      )
    ).status,
    200,
  );
  await until(() => resolveBid);
  state = app.participants.roundState(roomId);
  assert.equal(state.phase, "bidding");
  const secondBid = await post(
    "bid",
    { roundId: state.bidRoundId, value: 10 },
    external.token,
  );
  assert.equal(secondBid.data.score, 20);
  resolveSpeech = null;
  resolveBid("1");
  await until(() => app.participants.roundState(roomId).phase === "speaking");
  assert.equal(
    app.participants.roundState(roomId).currentMemberId,
    external.member.id,
  );
  assert.equal(
    resolveSpeech,
    null,
    "managed agent must wait for external agent's ranked turn",
  );
  state = app.participants.roundState(roomId);
  assert.equal(
    (await post("pass", { roundId: state.roundId }, external.token)).status,
    200,
  );
  assert.equal(
    (await post("pass", { roundId: state.roundId }, external.token)).status,
    200,
  );
  await until(() => resolveSpeech);
  resolveSpeech("[quiet]");
  await until(() => !app.participants.roundState(roomId).active);
  assert.equal(app.participants.roundState(roomId).completed, 2);
  assert.equal(
    app.store.history(roomId).events.filter((e) => e.type === "message").length,
    2,
  );
});

test("passing with a held stick preserves event order, snapshot retains speaker names, and resumeRoom does not double-queue", async (t) => {
  const { store, d, roomId, member, bid, pass, speak } = fixture(t);
  const a = member("Alex"),
    b = member("Blake");
  assert.throws(() => d.bid(a, { value: 5 }), /roundId is required/);
  bid(a, 10);
  bid(b, 1);
  d.queue(roomId);
  const stick = store.claim(a);
  assert.ok(stick.token);
  const before = store.snapshot(roomId).cursor;
  pass(a);
  const passEvents = store.history(roomId, before).events;
  const releasedIdx = passEvents.findIndex((e) => e.type === "stick.released");
  const passedIdx = passEvents.findIndex((e) => e.type === "round.passed");
  const roundsIdx = passEvents.findIndex((e) => e.type === "room.rounds");
  assert.ok(
    releasedIdx >= 0 && passedIdx > releasedIdx && roundsIdx > passedIdx,
  );
  assert.equal(passEvents[releasedIdx].payload.reason, "passed");
  assert.equal(passEvents[releasedIdx].payload.memberId, a.id);

  // Paused or departed speakers retain their real names in order.
  d.suspend(a, true);
  assert.equal(d.snapshot(roomId).order[0].name, "Alex");
  d.suspend(a, false);
  speak(b, "Done");
  store.leave(a.id, "left");
  assert.equal(d.snapshot(roomId).order[0].name, "Alex");

  // Pausing clears stale roundId and stoppedEarly.
  d.pause(roomId);
  assert.equal(d.snapshot(roomId).roundId, null);
  assert.equal(d.snapshot(roomId).stoppedEarly, null);

  // Individually pausing all managed teammates then calling resumeRoom must queue 1 round, not 2.
  const root = mkdtempSync(join(tmpdir(), "council-resume-once-"));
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
        turn: async (text) => (text.startsWith("BID REQUEST") ? "5" : "Reply"),
        stop: async () => {},
      }),
    },
  });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const rid = app.store.create({ title: "Resume once" }).room.id;
  const p1 = await app.participants.add(rid, {
    engine: "codex",
    model: "test",
    name: "Alex",
  });
  const p2 = await app.participants.add(rid, {
    engine: "codex",
    model: "test",
    name: "Blake",
  });
  const wait = async (fn) => {
    const end = Date.now() + 4000;
    while (!fn()) {
      assert.ok(Date.now() < end, "timed out");
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  await wait(() =>
    app.participants.list(rid).every((p) => p.status === "idle"),
  );
  // Boolean rounds value on /continue must be rejected (not coerced to 1).
  const badContinue = await fetch(`${app.url}/api/rooms/${rid}/continue`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${app.browserToken}`,
    },
    body: JSON.stringify({ rounds: true }),
  });
  assert.equal(badContinue.status, 400);

  await app.participants.control(rid, p1.id, "pause");
  await app.participants.control(rid, p2.id, "pause");
  await app.participants.resumeRoom(rid);
  await wait(
    () =>
      !app.participants.roundState(rid).active &&
      app.participants.list(rid).every((p) => p.status === "idle"),
  );
  assert.equal(app.participants.roundState(rid).completed, 1);
  assert.equal(app.participants.roundState(rid).total, 1);
});

test("rooms default to 5-round budget, allow lower/higher budgets, migrate v3 DBs, and enforce a 6-agent cap", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-budget-cap-"));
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
        turn: async (text) => (text.startsWith("BID REQUEST") ? "5" : "Reply"),
        stop: async () => {},
      }),
    },
  });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const wait = async (fn) => {
    const end = Date.now() + 5000;
    while (!fn()) {
      assert.ok(Date.now() < end, "timed out");
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const postRoom = async (body) => {
    const res = await fetch(`${app.url}/api/rooms`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${app.browserToken}`,
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };

  // Invalid budgets are rejected.
  for (const bad of [0, 51, 1.5, "5", null])
    assert.equal(
      (await postRoom({ title: "Bad", roundBudget: bad })).status,
      400,
    );

  // Default budget is 5 rounds.
  const def = await postRoom({ title: "Default budget" });
  assert.equal(def.status, 201);
  assert.equal(def.data.room.roundBudget, 5);
  assert.equal(def.data.maxAgents, 6);
  const a1 = await app.participants.add(def.data.room.id, {
    engine: "codex",
    model: "test",
    name: "Alex",
  });
  await wait(() => a1.status === "idle");
  app.store.human(def.data.room.id, "Begin default budget");
  await wait(
    () =>
      !app.participants.roundState(def.data.room.id).active &&
      a1.status === "idle",
  );
  assert.equal(app.participants.roundState(def.data.room.id).completed, 5);
  assert.equal(app.participants.roundState(def.data.room.id).total, 5);

  // Lower (2) and higher (7) budgets both work.
  for (const budget of [2, 7]) {
    const created = await postRoom({
      title: `Budget ${budget}`,
      roundBudget: budget,
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.room.roundBudget, budget);
    const p = await app.participants.add(created.data.room.id, {
      engine: "codex",
      model: "test",
      name: "Alex",
    });
    await wait(() => p.status === "idle");
    app.store.human(created.data.room.id, `Run ${budget}`);
    await wait(
      () =>
        !app.participants.roundState(created.data.room.id).active &&
        p.status === "idle",
    );
    assert.equal(
      app.participants.roundState(created.data.room.id).completed,
      budget,
    );
    assert.equal(
      app.participants.roundState(created.data.room.id).total,
      budget,
    );
  }

  // Maximum 6 active agents per conversation (human excluded); 7th is rejected until one leaves.
  const capRoom = (await postRoom({ title: "Cap room", roundBudget: 1 })).data
    .room.id;
  const joined = [];
  for (const name of ["Alex", "Blake", "Charlie", "Drew", "Elias", "Frank"])
    joined.push(
      app.store.join(capRoom, { name, engine: "External", model: "test" }),
    );
  assert.throws(
    () =>
      app.store.join(capRoom, {
        name: "Grace",
        engine: "External",
        model: "test",
      }),
    /maximum of 6 active agents/,
  );
  await assert.rejects(
    app.participants.add(capRoom, {
      engine: "codex",
      model: "test",
      name: "Grace",
    }),
    /maximum of 6 active agents/,
  );
  // Human messages still succeed when 6 agents are active.
  assert.ok(app.store.human(capRoom, "Human does not count as an agent").id);
  // Stopping / leaving frees a slot for a replacement.
  app.store.leave(joined[0].member.id, "left");
  const replacement = app.store.join(capRoom, {
    name: "Grace",
    engine: "External",
    model: "test",
  });
  assert.equal(replacement.member.name, "Grace");

  // Schema v3 database without roundBudget migrates cleanly to v4 with default 5.
  const migRoot = mkdtempSync(join(tmpdir(), "council-v3-mig-"));
  t.after(() => rmSync(migRoot, { recursive: true, force: true }));
  const rawDb = new DatabaseSync(join(migRoot, "council.sqlite"));
  rawDb.exec(`
    CREATE TABLE rooms(id TEXT PRIMARY KEY,title TEXT NOT NULL,purpose TEXT NOT NULL,createdAt INTEGER NOT NULL,archived INTEGER NOT NULL DEFAULT 0);
    INSERT INTO rooms VALUES('11111111-1111-1111-1111-111111111111','Legacy room','Test',1000,0);
    PRAGMA user_version=3;
  `);
  rawDb.close();
  const migrated = new Store(migRoot);
  try {
    assert.equal(
      migrated.room("11111111-1111-1111-1111-111111111111").roundBudget,
      5,
    );
    assert.equal(migrated.get("PRAGMA user_version").user_version, 6);
  } finally {
    migrated.close();
  }
});
