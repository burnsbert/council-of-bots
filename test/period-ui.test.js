import { folderCheckLine } from "../web/channel-period.js";
import test from "node:test";
import assert from "node:assert/strict";
import {
  periodPhase, timeLeft, stopRows, planLabel, outcomeLabel, continueLabel, teamStatus,
  reconnectLine, changeGroups, gapsLine, checkpointText, hostLabel, quietLabel, taskCheckpointLine, periodActivity,
} from "../web/channel-period.js";
import { archiveMenuItem, endedBanner, pauseControl } from "../web/channels.js";

test("the page knows whether the project is working, stopping, stopped, coming back or finished", () => {
  assert.equal(periodPhase({}), "working");
  assert.equal(periodPhase({ stoppingAt: 1 }), "stopping");
  assert.equal(periodPhase({ stoppingAt: null, stoppedAt: 2 }), "stopped");
  assert.equal(periodPhase({ endedAt: 3, stoppedAt: 2 }), "finished");
  const op = (outcomes) => ({ kind: "continue", seats: outcomes.map((outcome) => ({ outcome })) });
  assert.equal(periodPhase({}, op(["confirmed", "checking"])), "continuing");
  assert.equal(periodPhase({}, op(["confirmed", "failed"])), "continuing");
  // Once every member is back, the continue record is just history.
  assert.equal(periodPhase({}, op(["confirmed", "confirmed"])), "working");
});

test("stopping shows the time left and who has saved notes", () => {
  assert.equal(timeLeft(1000 + 151_000, 1000), "2:31 left");
  assert.equal(timeLeft(1000 + 4_200, 1000), "0:05 left");
  assert.equal(timeLeft(1000, 2000), "Deadline passed. Closing…");
  const names = { s1: "Alex", s2: "Bea", s3: "Cy" };
  const rows = stopRows({ seats: [{ seatId: "s1", noteStatus: "saved", quietState: "session_open" }, { seatId: "s2", noteStatus: "waiting", quietState: "still_stopping" }, { seatId: "s3", noteStatus: "missing", quietState: "unknown" }] }, (id) => names[id]);
  assert.deepEqual(rows, [
    { seatId: "s1", name: "Alex", status: "Notes saved", tone: "saved", quiet: "Stopped, session open" },
    { seatId: "s2", name: "Bea", status: "Waiting for notes", tone: "waiting", quiet: "Still stopping" },
    { seatId: "s3", name: "Cy", status: "No notes", tone: "missing", quiet: "Couldn't confirm it stopped" },
  ]);
  assert.equal(quietLabel("closed"), "Session closed");
  assert.equal(quietLabel("externally_controlled"), "In your own session");
  assert.equal(taskCheckpointLine({ completed: ["COB-1"], open: 3 }), "At the stop: 1 task finished, 3 open");
  assert.equal(taskCheckpointLine(undefined), "");
});

test("Continue says each member's plan before the press and its real outcome after", () => {
  assert.match(folderCheckLine({plan:"manual_reconnect",expectedCwd:""}),/record the folder without comparison/);
  assert.match(folderCheckLine({plan:"check_open",willRecordFolder:1}),/without comparison/);
  assert.equal(folderCheckLine({plan:"manual_reconnect",expectedCwd:"/known"}),"");
  assert.match(outcomeLabel({outcome:"confirmed",confirmedMode:"reused",folderRecorded:1}),/recorded without comparison/);
  assert.equal(planLabel("check_open"), "Check open session");
  assert.equal(planLabel("fresh_context"), "Start new session with project context");
  assert.equal(planLabel("manual_reconnect"), "Reconnect in its own session");
  assert.equal(planLabel("unavailable"), "Can't run");
  assert.equal(outcomeLabel({ plan: "check_open", outcome: "checking" }), "Checking open session…");
  assert.equal(outcomeLabel({ plan: "fresh_context", outcome: "checking" }), "Starting new session with project context…");
  assert.equal(outcomeLabel({ outcome: "confirmed", confirmedMode: "reused" }), "Back: reusing open session");
  assert.equal(outcomeLabel({ outcome: "confirmed", confirmedMode: "fresh_context" }), "Back: new session with project context");
  assert.equal(outcomeLabel({ outcome: "needs_attention" }), "Needs you: reconnect");
  assert.equal(outcomeLabel({ outcome: "offline" }), "Offline");
  assert.equal(outcomeLabel({ outcome: "failed" }), "Couldn't start");
});

test("the Continue button says what it will do", () => {
  assert.equal(continueLabel(["check_open", "fresh_context", "fresh_context"]), "Continue: reuse 1, start 2 new");
  assert.equal(continueLabel(["manual_reconnect", "check_open"]), "Continue: reuse 1, reconnect 1");
  // A member that can't run isn't counted as something Continue does.
  assert.equal(continueLabel(["unavailable", "check_open"]), "Continue: reuse 1");
  assert.equal(continueLabel([]), "Continue without the saved team");
  assert.equal(hostLabel("managed"), "Runs in Council");
  assert.equal(hostLabel("invited"), "Runs in your own session");
  assert.equal(hostLabel("planned"), "Not started yet");
});

test("the manual reconnect line names the channel and attempt and carries no credential", () => {
  const line = reconnectLine({ title: "Website redesign", attemptId: "att-1", helpUrl: "http://127.0.0.1:4317/api/channels/c/help/reconnect" });
  assert.equal(line, 'In your existing Council session for the work channel "Website redesign", reconnect attempt att-1 using your saved channel access. Report your current directory and native session ID, then read the catch-up. Steps: http://127.0.0.1:4317/api/channels/c/help/reconnect');
  assert.doesNotMatch(line, /token|invite|accessFile/i);
});

test("the return view groups what changed by record, and counts missing notes", () => {
  const groups = changeGroups([
    { kind: "task", id: "COB-1", title: "Seat editor", action: "accept", at: 1, by: "a1", eventId: 10 },
    { kind: "decision", id: "d1", title: "Three-minute wrap-up", action: "agree", at: 2, by: "human", eventId: 11 },
    { kind: "task", id: "COB-1", title: "Seat editor", action: "complete", at: 3, by: "a1", eventId: 12 },
    { kind: "brief", id: "c", title: "brief", action: "brief", at: 4, by: "human", eventId: 13 },
  ]);
  assert.deepEqual(groups.map((g) => [g.label, g.view, g.items.map((i) => [i.id, i.action, i.count])]), [
    ["Tasks", "tasks", [["COB-1", "complete", 2]]],
    ["Decisions", "decisions", [["d1", "agree", 1]]],
    ["Brief", null, [["c", "brief", 1]]],
  ]);
  assert.equal(gapsLine([]), "");
  assert.equal(gapsLine([{ seatId: "s1", taskIds: [] }]), "1 agent didn't leave notes");
  assert.equal(gapsLine([{ seatId: "s1", taskIds: [] }, { seatId: "s2", taskIds: ["COB-2"] }]), "2 agents didn't leave notes");
  assert.equal(checkpointText("Alex\nfinished: Seat editor\ninProgress: Return view\nnextStep: Tests"), "Alex\nFinished: Seat editor\nIn progress: Return view\nNext step: Tests");
});

test("a stopped project can be archived, shows no Pause, and End project replaces End session", () => {
  assert.deepEqual(archiveMenuItem({ stoppedAt: 5 }), { hidden: false, label: "Archive" });
  assert.deepEqual(archiveMenuItem({ stoppedAt: 5, archived: true }), { hidden: false, label: "Unarchive" });
  assert.equal(archiveMenuItem({}).hidden, true);
  assert.equal(pauseControl({ stoppingAt: 1 }).hidden, true);
  assert.equal(pauseControl({ stoppedAt: 1 }).hidden, true);
  assert.equal(pauseControl({}).hidden, false);
  assert.match(endedBanner({ endedAt: 0 }, () => "today").text, /^Project ended today/);
});

test("the Activity feed says when the project stopped and continued, and how each member came back", () => {
  const ctx = { actor: () => "You", seatName: (id) => ({ s1: "Alice", s2: "Bob" })[id] || "A former member", time: () => "6:35 PM" };
  const line = (type, payload) => periodActivity({ type, payload }, ctx);
  assert.equal(line("seat.folder-cleared", { seatId: "s1" }), "You cleared the recorded session folder for Alice.");
  assert.equal(line("period.stopping", { deadlineAt: 1 }), "You stopped the project for now. Wrap-up notes are due by 6:35 PM.");
  assert.equal(line("period.stopped", {}), "The project is stopped for now.");
  assert.equal(line("period.continued", { focus: "Return view", seatIds: ["s1", "s2"] }), "You continued the project with Alice and Bob. Focus: Return view");
  assert.equal(line("period.continued", { seatIds: [] }), "You continued the project without the saved team.");
  assert.equal(line("period.seat-outcome", {seatId:"s1",outcome:"confirmed",confirmedMode:"reused",folderRecorded:true}),"Alice reconnected. Folder recorded without comparison.");
  assert.equal(line("period.seat-outcome", { seatId: "s1", outcome: "confirmed", confirmedMode: "reused" }), "Alice is back in the same session.");
  assert.equal(line("period.seat-outcome", { seatId: "s1", outcome: "confirmed", confirmedMode: "fresh_context" }), "Alice is back in a new session with project context.");
  assert.equal(line("period.seat-outcome", { seatId: "s2", outcome: "needs_attention", reason: "No answer" }), "Bob needs you to reconnect it: No answer");
  assert.equal(line("period.seat-outcome", { seatId: "s2", outcome: "failed", reason: "Folder gone" }), "Bob couldn't start: Folder gone");
  assert.equal(line("period.seat-outcome", { seatId: "s2", outcome: "offline" }), "Bob is offline.");
  // The reconnect request itself is the member's; its outcome is what the human needs.
  assert.equal(line("period.reconnect-requested", { seatId: "s1" }), null);
});

test("the Continue dialog's status line is about the team's sessions, never tasks", () => {
  assert.equal(teamStatus({ plans: ["fresh_context", "fresh_context", "manual_reconnect", "fresh_context"] }), "Team: 4 members · all sessions closed");
  assert.equal(teamStatus({ plans: ["check_open", "fresh_context"] }), "Team: 2 members · 1 session still open, 1 closed");
  assert.equal(teamStatus({ plans: ["check_open"] }), "Team: 1 member · session still open");
  assert.equal(teamStatus({ outcomes: ["confirmed", "checking", "checking", "needs_attention"] }), "Team: 1 of 4 back · 2 starting · 1 needs you");
  assert.equal(teamStatus({ outcomes: ["confirmed", "failed", "offline"] }), "Team: 1 of 3 back · 1 couldn't start · 1 offline");
  assert.equal(teamStatus({ outcomes: ["confirmed", "confirmed", "confirmed", "confirmed"] }), "Team: all 4 back");
  assert.equal(teamStatus({ outcomes: [] }), "Team: no members chosen");
});
