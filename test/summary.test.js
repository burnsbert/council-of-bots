import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";
const wait = async (fn) => {
  for (let i = 0; i < 200; i++) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail("Timed out");
};
async function fixture(
  t,
  summary = async () =>
    "## Agreed plan\nKeep the first release focused.\n\n## Open questions\nDelivery date is unresolved.",
) {
  const root = mkdtempSync(join(tmpdir(), "council-summary-test-"));
  const prompts = [];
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
      sessionFactory: (config) => ({
        start: async () => {},
        stop: async () => {},
        turn: async (prompt) => {
          prompts.push(prompt);
          if (prompt.startsWith("ROUND ZERO")) return "Ready";
          if (prompt.startsWith("BID REQUEST")) return "5";
          if (
            prompt.startsWith("WRAP-UP SUMMARY") ||
            prompt.startsWith("A wrap-up summary is required")
          )
            return summary(prompt);
          return "[quiet]";
        },
      }),
    },
  });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const roomId = app.store.create({ title: "Release plan", roundBudget: 10 })
    .room.id;
  const add = (name) =>
    app.participants.add(roomId, { name, engine: "codex", model: "test" });
  const summaries = () =>
    app.store
      .history(roomId, 0)
      .events.filter(
        (e) => e.type === "message" && e.payload.kind === "summary",
      );
  return {
    app,
    roomId,
    add,
    prompts,
    summaries,
    d: app.participants.discussion,
  };
}
test("settled rooms receive one attributed summary without consuming rounds; human follow-ups reopen discussion", async (t) => {
  const f = await fixture(t);
  await f.add("Alex");
  await f.add("Maya");
  f.app.store.human(
    f.roomId,
    "Our original requirement: retain export support.",
  );
  await wait(() => f.d.snapshot(f.roomId).summary?.status === "complete");
  assert.equal(f.d.snapshot(f.roomId).completed, 1);
  assert.equal(f.d.snapshot(f.roomId).total, 10);
  assert.equal(f.summaries().length, 1);
  assert.equal(f.summaries()[0].payload.author.name, "Alex");
  assert.match(
    f.prompts.find((p) => p.startsWith("WRAP-UP SUMMARY")),
    /original requirement/,
  );
  assert.match(
    f.prompts.find((p) => p.startsWith("WRAP-UP SUMMARY")),
    /silence or everyone passing does not establish agreement/,
  );
  f.app.store.human(
    f.roomId,
    "Please reconsider: the export feature must work offline.",
  );
  await wait(() => f.summaries().length === 2);
  assert.equal(f.d.snapshot(f.roomId).active, false);
  assert.equal(f.d.snapshot(f.roomId).summary.status, "complete");
  assert.match(
    f.prompts.filter((p) => p.startsWith("WRAP-UP SUMMARY")).at(-1),
    /must work offline/,
  );
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(f.summaries().length, 2);
});
test("a human follow-up fences an unfinished summary so stale conclusions are not published", async (t) => {
  let finish,
    calls = 0;
  const f = await fixture(t, async () =>
    ++calls === 1
      ? new Promise((r) => (finish = r))
      : "Revised summary: offline export is required.",
  );
  await f.add("Alex");
  f.app.store.human(f.roomId, "Discuss the release.");
  await wait(() => finish);
  f.app.store.human(
    f.roomId,
    "Change the requirements to include offline export.",
  );
  assert.equal(f.d.snapshot(f.roomId).active, true);
  finish("STALE CONCLUSIONS");
  await wait(() => f.summaries().length === 1);
  assert.equal(
    f.summaries()[0].payload.text,
    "Revised summary: offline export is required.",
  );
  assert.ok(
    !f.app.store
      .history(f.roomId, 0)
      .events.some((e) => e.payload.text === "STALE CONCLUSIONS"),
  );
});
test("an empty summary is retried once, reports failure, and keeps the agent available for follow-up", async (t) => {
  let calls = 0;
  const f = await fixture(t, async () => {
    calls++;
    return "[quiet]";
  });
  const a = await f.add("Alex");
  f.app.store.human(f.roomId, "Discuss.");
  await wait(() => f.d.snapshot(f.roomId).summary?.status === "failed");
  assert.equal(calls, 2);
  assert.equal(f.summaries().length, 0);
  assert.equal(a.status, "idle");
  assert.ok(f.app.participants.live.has(a.id));
});
test("external room agents can submit only the assigned summary and cannot duplicate it or block a follow-up", async (t) => {
  const f = await fixture(t);
  const members = ["Alex", "Maya"].map((name) => {
    const j = f.app.store.join(f.roomId, {
      name,
      engine: "external",
      model: "test",
    });
    return f.app.store.auth(j.token, f.roomId);
  });
  const settle = () => {
    f.d.queue(f.roomId, 3);
    const epoch = f.d.snapshot(f.roomId).bidRoundId;
    for (const m of members) f.d.bid(m, { roundId: epoch, value: 5 });
    for (const m of members) f.d.pass(m, f.d.snapshot(f.roomId).roundId);
  };
  settle();
  const summary = f.d.snapshot(f.roomId).summary;
  assert.equal(summary.memberId, members[0].id);
  assert.throws(() => f.app.store.claim(members[1]), /bid-ranked/);
  const stick = f.app.store.claim(members[0]);
  const input = {
    token: stick.token,
    text: "No final consensus. Scope is agreed; timeline remains open.",
    requestId: summary.id,
  };
  const event = f.app.store.speak(members[0], input);
  assert.equal(event.payload.kind, "summary");
  assert.equal(f.app.store.speak(members[0], input).id, event.id);
  assert.equal(f.summaries().length, 1);
  settle();
  const held = f.app.store.claim(members[0]);
  f.app.store.human(f.roomId, "Reconsider the timeline.");
  assert.equal(f.d.snapshot(f.roomId).summary, null);
  assert.equal(f.app.store.snapshot(f.roomId).stick, null);
  assert.throws(() =>
    f.app.store.speak(members[0], {
      ...input,
      token: held.token,
      requestId: "late",
    }),
  );
});

test("budget completion produces a summary assignment and reassignment follows an agent leaving", async (t) => {
  const f = await fixture(t);
  const members = ["Alex", "Maya"].map((name) => {
    const joined = f.app.store.join(f.roomId, {
      name,
      engine: "external",
      model: "test",
    });
    return f.app.store.auth(joined.token, f.roomId);
  });
  f.d.queue(f.roomId, 1);
  const roundId = f.d.snapshot(f.roomId).bidRoundId;
  members.forEach((m) => f.d.bid(m, { roundId, value: 5 }));
  for (const m of members) {
    const stick = f.app.store.claim(m);
    f.app.store.speak(m, {
      token: stick.token,
      text: "A substantive contribution",
      requestId: m.id,
    });
  }
  const settled = f.d.snapshot(f.roomId);
  assert.equal(settled.stoppedEarly, null);
  assert.equal(settled.completed, 1);
  assert.equal(settled.summary.memberId, members[0].id);
  f.app.store.leave(members[0].id, "test disconnect");
  const reassigned = f.d.snapshot(f.roomId).summary;
  assert.equal(reassigned.memberId, members[1].id);
  assert.notEqual(reassigned.id, settled.summary.id);
  assert.throws(
    () =>
      f.d.startResearch(members[1], {
        roundId: reassigned.id,
        topic: "Not a summary",
      }),
    /active discussion round/,
  );
});

test("pausing a room fences an in-flight summary", async (t) => {
  let finish;
  const f = await fixture(t, async () => new Promise((r) => (finish = r)));
  await f.add("Alex");
  f.app.store.human(f.roomId, "Discuss.");
  await wait(() => finish);
  await f.app.participants.pauseRoom(f.roomId);
  finish("Late summary must not appear");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.summaries().length, 0);
  assert.equal(f.d.snapshot(f.roomId).paused, true);
});
