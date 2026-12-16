import test from "node:test";
import assert from "node:assert/strict";
import { inviteWelcome, keptSeats, leadLabel, orchestratorLabel, parseRoles, runLine, setupStep, startOutcome, restartable, startable, whereLine } from "../web/channel-setup.js";

// The setup view's wording and choices (team-setup-contract.md, "Setup view shapes").

test("a start result is read by its code before its mode", () => {
  // A replayed request can carry already_running beside a mode.
  assert.equal(startOutcome({ seatId: "a", code: "already_running", mode: "terminal" }, "Ada").kind, "already_running");
  const failed = startOutcome({ seatId: "a", code: "not_installed", error: "codex is not installed on this computer" }, "Ada");
  assert.deepEqual(failed, { kind: "failed", text: "Ada couldn't start: codex is not installed on this computer" });
  assert.equal(startOutcome({ seatId: "a", code: "start_failed" }, "Ada").text, "Ada couldn't start: start_failed");
  assert.deepEqual(startOutcome({ seatId: "a", startId: "s", mode: "terminal", version: "2.1.5" }, "Ada"),
    { kind: "started", text: "Ada started in a Council terminal." });
  assert.deepEqual(startOutcome({ seatId: "b", mode: "manual", reason: "codex 0.177.1's help doesn't list -C: start it yourself and paste the prompt" }, "Ben"),
    { kind: "manual", text: "Ben: codex 0.177.1's help doesn't list -C: start it yourself and paste the prompt." });
  assert.equal(startOutcome({ seatId: "b" }, "Ben").kind, "failed");
});

test("the preview says where each member will run", () => {
  assert.equal(whereLine({ mode: "terminal", version: "2" }), "Runs in a Council terminal in yolo mode: it won't ask before running commands or changing files.");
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
  const unused = seat({ hostKind: "manual", run: { state: "starting", mode: "manual" } });
  assert.equal(startable(unused), false, "Start team leaves an unused prompt alone");
  assert.equal(restartable(unused), true, "one seat's unused paste-a-command start can be replaced");
  assert.equal(restartable(seat({ hostKind: "terminal", run: { state: "starting", mode: "terminal" } })), false, "a Council terminal start can't");
  assert.equal(restartable(unused, [{ seatId: "s", leftAt: null }]), false, "nor a seat whose member joined");
  assert.equal(setupStep(unused), 1, "setup goes back to choosing the lead");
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

test("a reopened setup view starts on the lead until it has started, then on who picks, then on the team", () => {
  const lead = { id: "L", hostKind: "planned", run: null };
  assert.equal(setupStep(null), 1, "no lead yet");
  assert.equal(setupStep(lead), 1, "a lead that hasn't started");
  assert.equal(setupStep({ ...lead, run: { state: "failed" } }), 1, "a lead whose start failed");
  const running = { ...lead, hostKind: "terminal", run: { state: "starting", mode: "terminal" } };
  assert.equal(setupStep(running), 2, "the lead is starting: choose who picks the team");
  assert.equal(setupStep({ ...lead, hostKind: "terminal", agentId: "a" }, [], null, [{ id: "a", seatId: "L" }]), 2, "a joined lead");
  assert.equal(setupStep(running, [{ id: "B" }]), 3, "members already on the team");
  assert.equal(setupStep(running, [], { id: "p" }), 3, "a suggestion waiting");
});

test("the thinking level is a list of the chosen model's levels, whatever is selected now", async () => {
  const { effortOptions } = await import("../web/channel-team.js");
  const catalog = [{ id: "codex", models: [
    { id: "big", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "medium", isDefault: true },
    { id: "small", efforts: ["low", "high"] },
  ] }];
  const values = (opts) => opts.map((o) => o.value);
  assert.deepEqual(values(effortOptions(catalog, "codex", "big", "xhigh")), ["", "low", "medium", "high", "xhigh"], "a chosen level doesn't hide the others");
  assert.equal(effortOptions(catalog, "codex", "big")[0].label, "Default (medium)");
  assert.deepEqual(values(effortOptions(catalog, "codex", "", "")), ["", "low", "medium", "high", "xhigh"], "no model: the default model's levels");
  assert.deepEqual(values(effortOptions(catalog, "codex", "small", "")), ["", "low", "high"]);
  const kept = effortOptions(catalog, "codex", "small", "xhigh");
  assert.deepEqual(kept[0], { value: "xhigh", label: "xhigh (not offered by this model)" }, "a saved level stays visible");
  assert.deepEqual(values(effortOptions([], "codex", "big", "")), [""], "nothing listed: Default only");
  const claude = [{ id: "claude", models: [{ id: "default", efforts: ["low", "high"] }, { id: "opus", efforts: ["low", "high", "max"] }] }];
  assert.deepEqual(values(effortOptions(claude, "claude", "", "")), ["", "low", "high"], "a model named default is the default");
  const agy = [{ id: "agy", models: [{ id: "a-high", efforts: ["high"] }, { id: "a-low", efforts: ["low"] }] }];
  assert.deepEqual(values(effortOptions(agy, "agy", "", "")), ["", "high", "low"], "no default model: every level the platform lists");
});

test("the invite-your-agents banner shows only for a channel with no team yet", () => {
  const base = { readOnly: false, active: [], orchestratorId: null, seats: [] };
  assert.equal(inviteWelcome(base), true, "an empty channel");
  assert.equal(inviteWelcome({ ...base, seats: [{ id: "s1", retiredAt: null }] }), false, "a team is being set up");
  assert.equal(inviteWelcome({ ...base, seats: [{ id: "s1", retiredAt: 5 }] }), true, "only retired seats");
  assert.equal(inviteWelcome({ ...base, active: [{ id: "a1" }] }), false, "someone joined");
  assert.equal(inviteWelcome({ ...base, active: [{ id: "o" }], orchestratorId: "o" }), true, "only the orchestrator");
  assert.equal(inviteWelcome({ ...base, readOnly: true }), false, "an ended channel");
  assert.equal(inviteWelcome({ ...base, halted: true }), false, "a stopped or stopping channel");
});

test("Start team closes the setup window unless a member failed, and names a member whose command to show", async () => {
  const { afterStart } = await import("../web/channel-setup.js");
  const started = { kind: "started", seatId: "a", text: "Ada started." };
  const manual = { kind: "manual", seatId: "b", text: "Bo: paste it." };
  const failed = { kind: "failed", seatId: "c", text: "Cy couldn't start." };
  assert.deepEqual(afterStart([started, manual]), { close: true, message: "Ada started. Bo: paste it.", command: "b" });
  assert.deepEqual(afterStart([started]), { close: true, message: "Ada started.", command: null });
  assert.equal(afterStart([started, failed]).close, false, "a failure stays on screen");
});

test("while the lead picks the team, step 3 shows each stage and which one it's on", async () => {
  const { leadProgress } = await import("../web/channel-setup.js");
  const brief = (steps) => steps.map((s) => `${s.state}:${s.label}${s.detail ? ` (${s.detail})` : ""}`);
  const now = 1_000_000, started = now - 90_000;
  const run = { mode: "terminal", state: "starting", claimExpiresAt: started + 600_000 };
  assert.deepEqual(brief(leadProgress({ name: "Orchestrator", run, now })), [
    "done:Orchestrator started in a Council terminal",
    "active:Orchestrator loads and joins the channel (1m 30s)",
    "waiting:Orchestrator reads the brief and chooses the team",
  ]);
  assert.deepEqual(brief(leadProgress({ name: "Pip", run: { ...run, mode: "manual" }, now })).slice(0, 2), [
    "active:Waiting for you to start Pip with the command to paste (1m 30s)",
    "waiting:Pip loads and joins the channel",
  ]);
  assert.deepEqual(brief(leadProgress({ name: "Orchestrator", run: { ...run, state: "joined" }, joinedAt: now - 5_000, now })).slice(1), [
    "done:Orchestrator joined the channel",
    "active:Orchestrator reads the brief and chooses the team (0m 05s)",
  ]);
  assert.deepEqual(brief(leadProgress({ name: "Orchestrator", run: { ...run, expired: true }, now })).slice(1, 2), [
    "failed:Orchestrator didn't join within 10 minutes",
  ]);
  assert.deepEqual(brief(leadProgress({ name: "Orchestrator", run: { ...run, state: "closed" }, now })).slice(1, 2), [
    "failed:Orchestrator's session exited before it joined",
  ]);
  assert.deepEqual(leadProgress({ name: "Orchestrator", run: null, now }), [], "nothing to show before the lead is started");
  // A lead that joins and then leaves before suggesting a team: nothing is still loading.
  assert.deepEqual(brief(leadProgress({ name: "Orchestrator", run: { ...run, state: "left" }, now })), [
    "done:Orchestrator started in a Council terminal",
    "done:Orchestrator joined the channel",
    "failed:Orchestrator left before choosing the team",
  ]);
});

test("the warning about yolo mode names the option each tool is started with", async () => {
  const { YOLO_WARNING, whereLine } = await import("../web/channel-setup.js");
  const { launchProfiles } = await import("../src/channel-launch-profiles.js");
  for (const [engine, profile] of Object.entries(launchProfiles)) {
    const flag = profile.args({ cwd: "/w", model: "", effort: "", prompt: "x", sessionId: "s" }).find((a) => a.startsWith("--dangerously"));
    assert.ok(flag && YOLO_WARNING.includes(flag), `${engine} starts with ${flag}, which the warning should name`);
  }
  assert.match(whereLine({ mode: "terminal" }), /yolo mode/);
});

test("a member who left can be taken off the team in either kind of channel, and edited only with team setup", async () => {
  const { leftMemberActions } = await import("../web/channel-setup.js");
  const seat = { id: "s1", retiredAt: null };
  assert.deepEqual(leftMemberActions(seat, { teamSetup: 1 }, false), ["edit", "remove"]);
  assert.deepEqual(leftMemberActions(seat, { teamSetup: 0 }, false), ["remove"], "invite-only keeps Remove from team");
  assert.deepEqual(leftMemberActions(seat, { teamSetup: 0 }, true), [], "nothing in an ended or archived channel");
  assert.deepEqual(leftMemberActions({ ...seat, retiredAt: 5 }, { teamSetup: 1 }, false), []);
  assert.deepEqual(leftMemberActions(null, { teamSetup: 1 }, false), []);
});
