import test from "node:test";
import assert from "node:assert/strict";
import { gapNames, checkpointText, engineOptions, engineHelp, teamRows, seatState, seatIdentity, nextStartLine, folderLine, previewLine, seatChanges, periodRange, periodTeam, periodTasks } from "../web/channel-team.js";

const seat = (extra = {}) => ({ id: "s1", version: 1, name: "Ada", roles: [], instructions: "", engine: "claude", model: "opus", effort: "high", requestedCwd: "", cwd: "/home/x/.council-of-bots/working-sessions/c/s1", cwdOwner: "council", hostKind: "invited", retiredAt: null, agentId: "a1", ...extra });
const agent = (extra = {}) => ({ id: "a1", name: "Ada", engine: "claude", model: "opus", effort: "high", seatId: "s1", leftAt: null, endedAt: null, managed: 0, ...extra });

test("the team lists every agent card, then saved members with no card", () => {
  const rows = teamRows([agent(), agent({ id: "a2", name: "Old", seatId: null, leftAt: 5 })], [seat(), seat({ id: "s2", name: "Planned", hostKind: "planned", agentId: null }), seat({ id: "s3", name: "Gone", agentId: null, retiredAt: 9 })]);
  assert.deepEqual(rows.members.map((r) => [r.agent.name, r.seat?.id ?? null]), [["Ada", "s1"], ["Old", null]]);
  // A retired seat with no card isn't shown; a planned one is.
  assert.deepEqual(rows.unstarted.map((s) => s.id), ["s2"]);
  // A seat whose member left still has that member's card, so it isn't listed twice.
  const left = teamRows([agent({ leftAt: 3 })], [seat({ agentId: null })]);
  assert.equal(left.members[0].seat.id, "s1");
  assert.deepEqual(left.unstarted, []);
  assert.deepEqual(teamRows(undefined, undefined), { members: [], unstarted: [] });
});

test("a seat's state says whether its session is here", () => {
  assert.equal(seatState(seat(), agent()), "");
  assert.equal(seatState(seat({ agentId: null }), agent({ leftAt: 3 })), "Offline · left the channel");
  assert.equal(seatState(seat({ agentId: null, hostKind: "managed" }), agent({ leftAt: 3, managed: 1 })), "Offline · session stopped");
  assert.equal(seatState(seat({ hostKind: "planned", agentId: null }), undefined), "Not started");
  assert.equal(seatState(seat({ agentId: null }), undefined), "Offline");
  assert.equal(seatState(seat({ retiredAt: 4, agentId: null }), agent({ leftAt: 3 })), "Removed from the team");
  // No seat at all: the card keeps today's wording.
  assert.equal(seatState(undefined, agent({ leftAt: 3 })), "");
});

test("next-start settings show only where they differ from the running session", () => {
  assert.equal(nextStartLine(seat(), agent()), "");
  assert.equal(nextStartLine(seat({ model: "sonnet" }), agent()), "Next start: claude · sonnet · Thinking: high");
  assert.equal(nextStartLine(seat({ effort: "" }), agent()), "Next start: claude · opus · Thinking: default");
  // A seat Council starts, saved without a model or thinking level, uses the platform's defaults.
  assert.equal(seatIdentity(seat({ model: "", effort: "", hostKind: "planned" })), "claude · default model · Thinking: default");
  // A member that isn't running has nothing to differ from; its card shows the seat's own settings.
  assert.equal(nextStartLine(seat({ model: "sonnet" }), agent({ leftAt: 3 })), "");
  assert.equal(nextStartLine(seat(), undefined), "");
});

test("the folder line gives the full path and who owns the folder", () => {
  assert.equal(folderLine(seat()), "Session folder not recorded yet");
  assert.equal(folderLine(seat({ folderObservation: { cwd: "/actual/session" } })), "Recorded session folder: /actual/session");
  assert.equal(folderLine(seat({ expectedCwd: "/actual/session" })), "Recorded session folder: /actual/session");
  assert.equal(folderLine(seat({ expectedCwd: "" })), "Session folder not recorded yet");
  assert.equal(folderLine(seat({ hostKind: "managed" })), "Folder: /home/x/.council-of-bots/working-sessions/c/s1 · Council folder");
  assert.equal(folderLine(seat({ cwd: "/work/repo", cwdOwner: "human", requestedCwd: "/work/repo" })), "Folder: /work/repo");
  assert.equal(folderLine(undefined), "");
});

test("the folder preview says what will happen before saving", () => {
  assert.equal(previewLine({ cwd: "/c/s1", cwdOwner: "council", exists: false, willCreate: true }), "Council will create /c/s1 for this member.");
  assert.equal(previewLine({ cwd: "/c/s1", cwdOwner: "council", exists: true, willCreate: false }), "Uses its Council folder, /c/s1.");
  assert.equal(previewLine({ cwd: "/work/repo", cwdOwner: "human", exists: true, willCreate: false }), "Starts in /work/repo.");
});

test("an edit sends only what changed, so untouched settings keep following the session", () => {
  const before = seat({ roles: ["Front End"] });
  assert.deepEqual(seatChanges(before, { name: "Ada", roles: ["Front End"], instructions: "", engine: "claude", model: "opus", effort: "high", requestedCwd: "" }), {});
  assert.deepEqual(seatChanges(before, { name: "Ada", roles: ["Front End", "API Work"], instructions: "Be brief", engine: "claude", model: "sonnet", effort: "high", requestedCwd: "/w" }), { roles: ["Front End", "API Work"], instructions: "Be brief", model: "sonnet", requestedCwd: "/w" });
  // Role order and spacing alone aren't a change.
  assert.deepEqual(seatChanges(seat({ roles: ["A", "B"] }), { ...seat({ roles: ["A", "B"] }), roles: ["A", "B"] }), {});
});

test("work history rows give the stretch, the team and what got finished", () => {
  const fmt = (ms) => `t${ms}`;
  assert.equal(periodRange({ startedAt: 1, endedAt: null }, fmt), "t1 – now");
  assert.equal(periodRange({ startedAt: 1, endedAt: 9 }, fmt), "t1 – t9");
  const seats = [seat(), seat({ id: "s2", name: "Bo" })];
  assert.equal(periodTeam({ seatIds: ["s1", "s2", "zz"] }, seats), "Ada, Bo, a former member");
  assert.equal(periodTeam({ seatIds: [] }, seats), "Nobody yet");
  const tasks = [{ status: "completed", completedAt: 5 }, { status: "completed", completedAt: 20 }, { status: "in_progress", completedAt: null }, { status: "cancelled", completedAt: null }];
  assert.deepEqual(periodTasks({ startedAt: 1, endedAt: 10 }, tasks), { finished: 1 });
  assert.deepEqual(periodTasks({ startedAt: 1, endedAt: null }, tasks), { finished: 2 });
});

test("the platform list says it's still checking until the installed-tools check finishes", () => {
  const catalog = [{ id: "codex", label: "Codex", installed: true }, { id: "vibe", label: "Mistral Vibe", installed: false }];
  // Still checking: a saved platform shows as saved, with no claim that it's missing.
  assert.deepEqual(engineOptions([], "codex", false), [{ value: "codex", label: "codex" }]);
  assert.equal(engineHelp([], "codex", false), "Checking which tools are installed…");
  // A new member has nothing to show yet, and nothing can be chosen by accident.
  assert.deepEqual(engineOptions([], "", false), [{ value: "", label: "Checking installed tools…" }]);
  // Checked: the real list, and a saved platform this computer doesn't offer is called out.
  assert.deepEqual(engineOptions(catalog, "codex", true), [{ value: "codex", label: "Codex" }, { value: "vibe", label: "Mistral Vibe (not installed)" }]);
  assert.deepEqual(engineOptions(catalog, "grok", true)[0], { value: "grok", label: "grok (not detected here)" });
  assert.equal(engineHelp(catalog, "grok", true), "Council doesn't detect this platform here. It's kept as saved.");
  assert.equal(engineHelp(catalog, "vibe", true), "Mistral Vibe isn't installed on this computer.");
  assert.equal(engineHelp(catalog, "codex", true), "");
});

test("work history names who left no notes and shows the notes with readable fields", () => {
  assert.equal(gapNames([{ seatId: "s1", name: "Alice", taskIds: ["COB-1"] }, { seatId: "s2", taskIds: [] }]), "Alice, a former member");
  assert.equal(gapNames(["Bob"]), "Bob");
  assert.equal(checkpointText("Alice\nfinished: Layout\nblockers: none"), "Alice\nFinished: Layout\nBlockers: none");
});

test("an invited member's model and thinking level read as unknown, not default", () => {
  assert.equal(seatIdentity({ engine: "codex", hostKind: "invited" }), "codex · Model unknown · Thinking: unknown");
  assert.equal(seatIdentity({ engine: "codex", hostKind: "invited", model: "gpt-5", effort: "high" }), "codex · gpt-5 · Thinking: high");
  assert.equal(seatIdentity({ engine: "codex", hostKind: "planned" }), "codex · default model · Thinking: default");
});

test("Edit team lists each member on the team with what can be done to it", async () => {
  const { editTeamRows } = await import("../web/channel-team.js");
  const running = seat({ id: "s1", hostKind: "terminal", terminal: { launchId: "L1", status: "running" } });
  const closed = seat({ id: "s2", name: "Bo", hostKind: "terminal", agentId: null, terminal: { launchId: "L2", status: "exited" } });
  const planned = seat({ id: "s3", name: "Cy", hostKind: "planned", agentId: null });
  const retired = seat({ id: "s4", name: "Di", retiredAt: 5, agentId: null });
  const agents = [agent({ phase: "working" }), agent({ id: "a2", name: "Bo", seatId: "s2", leftAt: 3 }), agent({ id: "a5", name: "Ed", seatId: null, phase: "idle" }), agent({ id: "a6", name: "Fy", seatId: null, leftAt: 4 })];
  const rows = editTeamRows(agents, [running, closed, planned, retired], { canStart: (s) => s.id === "s3" });
  assert.deepEqual(rows.map((r) => [r.name, r.state, r.actions.join()]), [
    ["Ada", "Working", "terminal,close,edit,remove"],
    ["Bo", "Offline · left the channel", "terminal,edit,remove"],
    ["Cy", "Not started", "start,edit,remove"],
    ["Ed", "Idle", "remove"],
  ]);
  assert.equal(rows[0].agent.id, "a1");
  assert.equal(rows[1].agent, null);
  // A Council start in progress says so, as the card does.
  const starting = editTeamRows([], [planned], { runText: (s) => s.id === "s3" ? "Starting in a Council terminal" : "" });
  assert.equal(starting[0].state, "Starting in a Council terminal");
});
