import test from "node:test";
import assert from "node:assert/strict";
import { keptSeats, leadLabel, orchestratorLabel, parseRoles, runLine, startOutcome, startable, whereLine } from "../web/channel-setup.js";

// The setup view's wording and choices (team-setup-contract.md, "Setup view shapes").

test("a start result is read by its code before its mode", () => {
  // A replayed request can carry already_running beside a mode.
  assert.equal(startOutcome({ seatId: "a", code: "already_running", mode: "terminal" }, "Ada").kind, "already_running");
  const failed = startOutcome({ seatId: "a", code: "not_installed", error: "codex is not installed on this computer" }, "Ada");
  assert.deepEqual(failed, { kind: "failed", text: "Ada couldn't start: codex is not installed on this computer" });
  assert.equal(startOutcome({ seatId: "a", code: "start_failed" }, "Ada").text, "Ada couldn't start: start_failed");
  assert.deepEqual(startOutcome({ seatId: "a", startId: "s", mode: "terminal", testedOn: "2.1.0", version: "2.1.5" }, "Ada"),
    { kind: "started", text: "Ada started in a Council terminal (tested on 2.1.0, running 2.1.5)." });
  assert.equal(startOutcome({ seatId: "a", mode: "terminal", testedOn: "2.1.0", version: "2.1.0" }, "Ada").text, "Ada started in a Council terminal.");
  assert.deepEqual(startOutcome({ seatId: "b", mode: "manual", reason: "Council hasn't tested starting codex yet: start it yourself and paste the prompt" }, "Ben"),
    { kind: "manual", text: "Ben: Council hasn't tested starting codex yet: start it yourself and paste the prompt." });
  assert.equal(startOutcome({ seatId: "b" }, "Ben").kind, "failed");
});

test("the preview says where each member will run", () => {
  assert.match(whereLine({ mode: "terminal", testedOn: "1", version: "2" }), /^Runs in a Council terminal.*\(tested on 1, running 2\)\.$/);
  assert.equal(whereLine({ mode: "manual", reason: "Council can't start gemini yet: start it yourself and paste the prompt" }), "Council can't start gemini yet: start it yourself and paste the prompt.");
  assert.equal(whereLine({ code: "unknown_model", error: "Model x is not offered" }), "Can't start: Model x is not offered");
  assert.match(whereLine(undefined), /otherwise you get a command to paste/);
});

test("a started member's card says where its start stands and offers one action", () => {
  assert.equal(runLine(null), null);
  assert.deepEqual(runLine({ state: "starting", mode: "manual", expired: true, tool: "codex", version: "0.1" }),
    { text: "Join link expired · codex 0.1 didn't join within 10 minutes", action: "renew" });
  assert.equal(runLine({ state: "starting", mode: "terminal", expired: true, tool: "claude" }).action, "renew");
  assert.deepEqual(runLine({ state: "starting", mode: "manual" }), { text: "Waiting for you to start it, with the command to paste", action: "command" });
  assert.deepEqual(runLine({ state: "starting", mode: "terminal" }), { text: "Starting in a Council terminal · not joined yet", action: null });
  assert.equal(runLine({ state: "joined", readyAt: null }).text, "Joined · hasn't read the channel yet");
  assert.equal(runLine({ state: "joined", readyAt: 5 }), null);
  assert.deepEqual(runLine({ state: "failed", reason: "spawn ENOENT" }), { text: "Couldn't start: spawn ENOENT", action: "start" });
  assert.equal(runLine({ state: "closed" }).action, "start");
  assert.deepEqual(runLine({ state: "unknown" }), { text: "Needs attention: Council can't confirm its process ended", action: null });
});

test("only seats Council can start, with nothing running for them, are startable", () => {
  const seat = (over = {}) => ({ id: "s", hostKind: "planned", retiredAt: null, run: null, ...over });
  assert.equal(startable(seat()), true);
  assert.equal(startable(seat({ hostKind: "terminal", run: { state: "closed" } })), true);
  assert.equal(startable(seat({ hostKind: "manual", run: { state: "failed" } })), true);
  for (const state of ["starting", "joined", "unknown"]) assert.equal(startable(seat({ run: { state } })), false, state);
  assert.equal(startable(seat({ hostKind: "invited" })), false);
  assert.equal(startable(seat({ hostKind: "managed" })), false);
  assert.equal(startable(seat({ retiredAt: 1 })), false);
  assert.equal(startable(seat(), [{ seatId: "s", leftAt: null }]), false);
  assert.equal(startable(seat(), [{ seatId: "s", leftAt: 9 }]), true);
  assert.equal(startable(null), false);
});

test("the lead's role and the running orchestrator are named the way the spec does", () => {
  assert.equal(leadLabel("orchestrator"), "Orchestrator");
  assert.equal(leadLabel("directed"), "Team lead, you direct");
  assert.equal(leadLabel(null), "");
  assert.equal(orchestratorLabel("terminal"), "Orchestrator, in a terminal (its own approvals)");
  assert.equal(orchestratorLabel("hidden", "project-write"), "Orchestrator, hidden (Council's File access: Read and write, project folder)");
  assert.equal(orchestratorLabel("hidden"), "Orchestrator, hidden (Council's File access: see Settings)");
  assert.equal(orchestratorLabel(null), "");
});

test("the kept entries of a suggestion become seats as edited", () => {
  const rows = [
    { name: " Nadia ", roles: ["backend"], instructions: "API", engine: "claude", model: "sonnet", effort: "low", requestedCwd: " /p ", reason: "x", folderMissing: false, keep: true },
    { name: "Omar", roles: [], engine: "codex", keep: false },
    { name: "Pia", roles: ["review"], engine: "claude", keep: true },
  ];
  assert.deepEqual(keptSeats(rows), [
    { name: "Nadia", roles: ["backend"], instructions: "API", engine: "claude", model: "sonnet", effort: "low", requestedCwd: "/p" },
    { name: "Pia", roles: ["review"], instructions: "", engine: "claude", model: "", effort: "", requestedCwd: "" },
  ]);
  assert.deepEqual(parseRoles(" Front End, , UX "), ["Front End", "UX"]);
});
