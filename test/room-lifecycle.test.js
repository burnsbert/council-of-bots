import test from "node:test";
import assert from "node:assert/strict";
import { roomEndedBanner, roomHeaderButton, roomListStatus, roomMenuItems, roomReadOnly, roomStatusText } from "../web/room-lifecycle.js";
import { roundProgress } from "../web/round-progress.js";

const active = {}, ended = { endedAt: 1000 }, archived = { endedAt: 1000, archived: 1 }, legacy = { archived: 1 };

test("ended and archived conversations are read-only; active ones are not", () => {
  assert.equal(roomReadOnly(active), false);
  assert.equal(roomReadOnly({ endedAt: null, archived: 0 }), false);
  assert.equal(roomReadOnly(ended), true);
  assert.equal(roomReadOnly(archived), true);
  assert.equal(roomReadOnly(legacy), true, "archived by an earlier version but never ended");
});

test("the gear menu offers End while active, Reopen once ended, and Archive only for ended ones", () => {
  assert.deepEqual(roomMenuItems(active), { end: { hidden: false }, reopen: { hidden: true }, archive: { hidden: true, label: "Archive" } });
  assert.deepEqual(roomMenuItems(ended), { end: { hidden: true }, reopen: { hidden: false }, archive: { hidden: false, label: "Archive" } });
  assert.deepEqual(roomMenuItems(archived), { end: { hidden: true }, reopen: { hidden: false }, archive: { hidden: false, label: "Unarchive" } });
  assert.deepEqual(roomMenuItems(legacy), { end: { hidden: true }, reopen: { hidden: false }, archive: { hidden: false, label: "Unarchive" } });
});

test("the header button ends an active conversation and reopens a closed one", () => {
  const end = roomHeaderButton(active);
  assert.equal(end.label, "End conversation");
  assert.equal(end.danger, true);
  for (const room of [ended, archived, legacy]) {
    const reopen = roomHeaderButton(room);
    assert.equal(reopen.label, "Reopen");
    assert.equal(reopen.danger, false);
  }
});

test("the sidebar names a conversation's state in the work channel's words", () => {
  assert.equal(roomListStatus(active, 0), "Idle · history saved");
  assert.equal(roomListStatus(active, 1), "1 agent active");
  assert.equal(roomListStatus(active, 3), "3 agents active");
  assert.equal(roomListStatus(ended, 0), "Conversation ended");
  assert.equal(roomListStatus(archived, 0), "Conversation ended · Archived");
  assert.equal(roomListStatus(legacy, 0), "Archived");
});

test("a banner tells the reader the conversation has ended or is archived", () => {
  const date = (ms) => `D${ms}`;
  assert.deepEqual(roomEndedBanner(active, date), { hidden: true, text: "" });
  assert.deepEqual(roomEndedBanner(ended, date), { hidden: false, text: "Conversation ended D1000 · history is read-only · reopen it to continue" });
  assert.equal(roomEndedBanner(archived, date).text, "Conversation ended D1000 · archived · history is read-only · reopen it to continue");
  assert.equal(roomEndedBanner(legacy, date).text, "Archived · read-only · reopen it to continue");
});

test("the round bar says ended or archived instead of a round count", () => {
  assert.equal(roomStatusText(ended), "Conversation ended · history saved");
  assert.equal(roomStatusText(archived), "Conversation archived · history saved");
  const state = (room) => ({ room: { roundBudget: 5, ...room }, rounds: {}, participants: [], members: [] });
  assert.equal(roundProgress(state(ended)).phase, "Ended");
  assert.equal(roundProgress(state(ended)).title, "Conversation ended");
  assert.equal(roundProgress(state(archived)).phase, "Archived");
  assert.equal(roundProgress(state(archived)).title, "Conversation archived");
  assert.equal(roundProgress(state(active)).title, "Not started");
});
