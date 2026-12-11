import test from "node:test";
import assert from "node:assert/strict";
import { launchPlan, firstPrompt, launchProfiles } from "../src/channel-launch-profiles.js";

const seat = (over = {}) => ({
  id: "6f1d1b8e-0000-4000-8000-000000000001", name: "Ada", roles: ["Front End"], instructions: "Build the panel.",
  engine: "claude", model: "opus", effort: "high", cwd: "/tmp/projet café partagé", ...over,
});
const verified = { claude: { baseline: "2.1.345", resume: ["2.1."] }, codex: { baseline: "0.176.0", resume: [] } };
const claudeHelp = "  --model <model>\n  --effort <level>\n  --session-id <uuid>\n  -r, --resume [value]";
const codexHelp = "  -C, --cd <DIR>\n  -m, --model <MODEL>\n  -c, --config <key=value>";
const exe = (path = "/usr/local/bin/claude") => ({ command: path, args: [], path });
const plan = ({ seat: seatOver, ...over } = {}) => launchPlan({
  seat: seat(seatOver), prompt: "You are Ada.", cliVersion: "2.1.345", helpText: claudeHelp, executable: exe(), verified,
  model: { resolvedModel: "claude-opus-5-5", id: "opus" }, newSessionId: "11111111-2222-4333-8444-555555555555", ...over,
});

test("Claude Code starts in the seat folder with its model, effort and a Council-chosen session ID", () => {
  const p = plan();
  assert.equal(p.mode, "terminal");
  assert.equal(p.cwd, "/tmp/projet café partagé");
  assert.equal(p.executable, "/usr/local/bin/claude");
  assert.deepEqual(p.argv, ["--model", "claude-opus-5-5", "--effort", "high", "--session-id", "11111111-2222-4333-8444-555555555555", "You are Ada."]);
  assert.equal(p.requestedNativeId, "11111111-2222-4333-8444-555555555555");
  assert.equal(p.launchMode, "fresh");
});

test("a seat left on the tool's default model passes no model flag; that is the Human's choice, not a substitute", () => {
  const p = plan({ seat: { model: "", effort: "" }, model: null });
  assert.deepEqual(p.argv, ["--session-id", "11111111-2222-4333-8444-555555555555", "You are Ada."]);
});

test("Codex gets -C, -m and the reasoning effort, with argv kept as an array", () => {
  const p = plan({ seat: { engine: "codex", model: "gpt-5.5", effort: "high" }, cliVersion: "0.176.0", helpText: codexHelp, executable: exe("/opt/codex"), model: { resolvedModel: "gpt-5.5" } });
  assert.equal(p.mode, "terminal");
  assert.deepEqual(p.argv, ["-C", "/tmp/projet café partagé", "-m", "gpt-5.5", "-c", "model_reasoning_effort=high", "You are Ada."]);
  assert.equal(p.requestedNativeId, null);
});

test("a newer version starts in a terminal while its help still lists the profile's flags; a missing flag or no baseline is manual", () => {
  const newer = plan({ cliVersion: "2.2.0" });
  assert.equal(newer.mode, "terminal");
  assert.equal(newer.testedOn, "2.1.345");
  const dropped = plan({ cliVersion: "2.2.0", helpText: claudeHelp.replace("--effort", "--thinking") });
  assert.equal(dropped.mode, "manual");
  assert.match(dropped.reason, /--effort/);
  assert.match(dropped.reason, /2\.2\.0/);
  assert.equal(plan({ helpText: "" }).mode, "manual");
  assert.equal(plan({ verified: { claude: { baseline: null, resume: [] } } }).mode, "manual", "no live start tested yet");
  assert.equal(plan({ seat: { effort: "" }, helpText: claudeHelp.replace("--effort", "--thinking") }).mode, "terminal", "only flags this seat uses are required");
  const agy = plan({ seat: { engine: "antigravity", model: "", effort: "" }, cliVersion: "1.5.28", model: null });
  assert.equal(agy.mode, "manual");
  assert.equal(plan({ seat: { engine: "cursor" } }).mode, "manual");
});

test("a JavaScript entry runs under Node; a Windows .cmd or .bat shim falls back to manual and never runs a shell", () => {
  const js = plan({ executable: { command: process.execPath, args: ["/x/cli.js"], path: "/x/cli.js" } });
  assert.equal(js.executable, process.execPath);
  assert.equal(js.argv[0], "/x/cli.js");
  for (const shim of ["C:\\npm\\claude.cmd", "C:\\npm\\claude.BAT"]) {
    const p = plan({ executable: exe(shim) });
    assert.equal(p.mode, "manual");
    assert.match(p.reason, /shim/i);
  }
});

test("a missing tool or an unknown model blocks only this seat, and nothing is substituted", () => {
  assert.throws(() => plan({ executable: null }), (e) => e.status === 409 && /not installed/i.test(e.message));
  assert.throws(() => plan({ model: null }), (e) => e.status === 409 && /opus/.test(e.message));
});

test("exact resume only for a version verified for resume and a confirmed native ID", () => {
  const resumed = plan({ resume: { nativeSessionId: "99999999-2222-4333-8444-555555555555" } });
  assert.equal(resumed.launchMode, "resume");
  assert.deepEqual(resumed.argv, ["--model", "claude-opus-5-5", "--effort", "high", "--resume", "99999999-2222-4333-8444-555555555555", "You are Ada."]);
  assert.equal(resumed.requestedNativeId, "99999999-2222-4333-8444-555555555555");
  const codex = plan({ seat: { engine: "codex", model: "gpt-5.5" }, cliVersion: "0.176.0", helpText: codexHelp, executable: exe("/opt/codex"), model: { resolvedModel: "gpt-5.5" }, resume: { nativeSessionId: "abc" } });
  assert.equal(codex.launchMode, "fresh");
  assert.ok(!codex.argv.includes("resume"));
  assert.equal(plan({ resume: { nativeSessionId: "" } }).launchMode, "fresh");
});

test("the first prompt names the join file and holds no secret; it never starts like a flag", () => {
  const text = firstPrompt({ seat: seat(), channelTitle: "Ongoing", joinFile: "/home/u/.council-of-bots/session-access/pending/x.json", command: "\"node\" \"cli.js\" channel-request", suggestTeam: false });
  assert.match(text, /^You are Ada/);
  assert.match(text, /pending\/x\.json/);
  assert.match(text, /Front End/);
  assert.match(text, /Build the panel\./);
  assert.match(text, /"action":"claim","joinFile":"\/home\/u\/\.council-of-bots\/session-access\/pending\/x\.json"/);
  assert.doesNotMatch(text, /token|secret/i);
  assert.match(firstPrompt({ seat: seat(), channelTitle: "T", joinFile: "/j", command: "c", suggestTeam: true }), /propose/i);
  assert.ok(Object.keys(launchProfiles).includes("claude"));
});
