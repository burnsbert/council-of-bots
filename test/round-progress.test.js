import test from "node:test";
import assert from "node:assert/strict";
import { roundProgress } from "../web/round-progress.js";

const state = (rounds, extra = {}) => ({
  room: { roundBudget: 5 },
  members: [{ id: "alex", name: "Alex" }],
  rounds,
  ...extra,
});
test("round banner uses server progress for typing, bids, and single rounds", () => {
  const typing = roundProgress(
    state({
      active: true,
      phase: "speaking",
      completed: 2,
      total: 5,
      currentMemberId: "alex",
    }),
  );
  assert.equal(typing.title, "Round 3 of 5");
  assert.equal(typing.phase, "Typing");
  assert.equal(typing.detail, "Alex is typing");
  assert.equal(typing.completed, 2);
  assert.equal(
    roundProgress(state({ active: true, phase: "speaking", total: 1 })).title,
    "Round 1 of 1",
  );
  const bidding = roundProgress(
    state({
      active: true,
      phase: "bidding",
      completed: 1,
      total: 5,
      eligibleCount: 2,
      pendingBids: [{ name: "Alex" }],
    }),
  );
  assert.equal(bidding.title, "Round 2 of 5");
  assert.equal(bidding.detail, "Waiting for 1 bid");
});
test("round zero, late preparation, and research keep their correct round labels", () => {
  assert.equal(
    roundProgress(
      state({
        phase: "preparing",
        preparation: [{ name: "Alex", status: "pending" }],
      }),
    ).title,
    "Round 0",
  );
  assert.equal(
    roundProgress(
      state({
        phase: "preparing",
        completed: 2,
        total: 5,
        roundId: "previous",
      }),
    ).title,
    "Round 3 of 5",
  );
  const research = roundProgress(
    state({
      phase: "researching",
      completed: 2,
      total: 5,
      researching: [{ name: "Alex" }],
    }),
  );
  assert.equal(research.title, "Round 2 of 5");
  assert.equal(research.phase, "Researching");
});
test("paused, finished, quiet, archived, and empty rooms do not look like active typing", () => {
  const paused = roundProgress(state({ paused: true, completed: 2, total: 5 }));
  assert.equal(paused.title, "Round 3 of 5");
  assert.equal(paused.phase, "Paused");
  const complete = roundProgress(
    state({ exhausted: true, completed: 5, total: 5, phase: "bidding" }),
  );
  assert.equal(complete.title, "Round 5 of 5");
  assert.equal(complete.phase, "Your turn");
  const quiet = roundProgress(
    state({ exhausted: true, completed: 2, total: 5, stoppedEarly: "quiet" }),
  );
  assert.equal(quiet.title, "Settled after round 2");
  assert.equal(quiet.phase, "Your turn");
  assert.equal(
    roundProgress(state({}, { room: { archived: true, roundBudget: 5 } }))
      .phase,
    "Archived",
  );
  assert.equal(roundProgress(state({})).title, "Not started");
});

test("stopped conversations say they are waiting for you and name the button", () => {
  const paused = roundProgress(state({ paused: true, completed: 2, total: 5 }));
  assert.equal(paused.tone, "attention");
  assert.match(paused.detail, /waiting for you/i);
  assert.match(paused.detail, /Resume/);
  for (const rounds of [
    { exhausted: true, completed: 5, total: 5 },
    { exhausted: true, completed: 2, total: 5, stoppedEarly: "quiet" },
    { exhausted: true, completed: 5, total: 5, summary: { status: "failed" } },
  ]) {
    const done = roundProgress(state(rounds));
    assert.equal(done.tone, "attention");
    assert.match(done.detail, /Continue/);
    assert.match(done.detail, /message|reply|follow-up/i);
  }
  // Still working: not waiting for you.
  for (const rounds of [
    { exhausted: true, completed: 5, total: 5, summary: { status: "pending", name: "Alex" } },
    { active: true, phase: "speaking", completed: 1, total: 5, currentMemberId: "alex" },
  ])
    assert.notEqual(roundProgress(state(rounds)).tone, "attention");
});

test("a finished summary reads as a resolution and says how to challenge, expand or continue", () => {
  for (const extra of [{}, { stoppedEarly: "quiet" }]) {
    const resolved = roundProgress(
      state({ exhausted: true, completed: 3, total: 5, summary: { status: "complete" }, ...extra }),
    );
    assert.equal(resolved.title, "Resolution reached");
    assert.equal(resolved.phase, "Your turn");
    assert.equal(resolved.tone, "attention");
    assert.match(resolved.detail, /Challenge/);
    assert.match(resolved.detail, /expand/i);
    assert.match(resolved.detail, /continue/i);
  }
});

test("wrap-up progress distinguishes writing, ready, and failed summaries", () => {
  const rounds = {
    exhausted: true,
    completed: 8,
    total: 10,
    stoppedEarly: "quiet",
  };
  assert.equal(
    roundProgress(
      state({ ...rounds, summary: { status: "pending", name: "Alex" } }),
    ).phase,
    "Summarizing",
  );
  assert.match(
    roundProgress(state({ ...rounds, summary: { status: "failed" } })).detail,
    /Summary unavailable/,
  );
});
