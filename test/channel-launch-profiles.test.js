import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { launchPlan, joinPrompt, seatInstructions, launchProfiles, ARG_LIMIT } from "../src/channel-launch-profiles.js";

const seat = (over = {}) => ({
  id: "6f1d1b8e-0000-4000-8000-000000000001", name: "Ada", roles: ["Front End"], instructions: "Build the panel.",
  engine: "claude", model: "opus", effort: "high", cwd: "/tmp/projet café partagé", ...over,
});
const verified = { claude: { resume: ["2.1."] }, codex: { resume: [] } };
const claudeHelp = "  --model <model>\n  --effort <level>\n  --session-id <uuid>\n  -r, --resume [value]\n  --dangerously-skip-permissions  Bypass all permission checks.";
const codexHelp = "  -C, --cd <DIR>\n  -m, --model <MODEL>\n  -c, --config <key=value>\n      --dangerously-bypass-approvals-and-sandbox";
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
  // Members start in yolo mode: a permission prompt would leave them waiting unseen.
  assert.deepEqual(p.argv, ["--dangerously-skip-permissions", "--model", "claude-opus-5-5", "--effort", "high", "--session-id", "11111111-2222-4333-8444-555555555555", "You are Ada."]);
  assert.equal(p.requestedNativeId, "11111111-2222-4333-8444-555555555555");
  assert.equal(p.launchMode, "fresh");
});

test("a seat left on the tool's default model passes no model flag; that is the Human's choice, not a substitute", () => {
  const p = plan({ seat: { model: "", effort: "" }, model: null });
  assert.deepEqual(p.argv, ["--dangerously-skip-permissions", "--session-id", "11111111-2222-4333-8444-555555555555", "You are Ada."]);
});

test("Codex gets -C, -m and the reasoning effort, with argv kept as an array", () => {
  const p = plan({ seat: { engine: "codex", model: "gpt-5.5", effort: "high" }, cliVersion: "0.176.0", helpText: codexHelp, executable: exe("/opt/codex"), model: { resolvedModel: "gpt-5.5" } });
  assert.equal(p.mode, "terminal");
  // Yolo: no approvals and no sandbox, so it never waits on a prompt and can reach Council on 127.0.0.1.
  assert.deepEqual(p.argv, ["--dangerously-bypass-approvals-and-sandbox", "-C", "/tmp/projet café partagé", "-m", "gpt-5.5", "-c", "model_reasoning_effort=high", "You are Ada."]);
  const plain = plan({ seat: { engine: "codex", model: "", effort: "" }, cliVersion: "0.177.1", helpText: codexHelp, executable: exe("/opt/codex"), model: null });
  assert.deepEqual(plain.argv.slice(0, 1), ["--dangerously-bypass-approvals-and-sandbox"], "even with no thinking level set");
  assert.equal(plan({ seat: { engine: "codex", model: "", effort: "" }, cliVersion: "0.177.1", helpText: codexHelp.replace("--dangerously-bypass-approvals-and-sandbox", ""), model: null }).mode, "manual", "a Codex without the yolo flag would stop at prompts");
  const agy = plan({ seat: { engine: "antigravity", model: "", effort: "" }, cliVersion: "1.5.29", helpText: "  -i, --interactive\n  --dangerously-skip-permissions  Auto-approve", model: null });
  assert.deepEqual(agy.argv, ["--dangerously-skip-permissions", "-i", "You are Ada."]);
  // -i takes the next argument as its value: with a model chosen, the model goes first.
  const modeled = plan({ seat: { engine: "antigravity", model: "gemini-4-neon-xhigh", effort: "" }, cliVersion: "1.6.4", helpText: "  -i, --interactive\n  --model\n  --dangerously-skip-permissions  Auto-approve", model: { resolvedModel: "gemini-4-neon-xhigh" } });
  assert.deepEqual(modeled.argv, ["--dangerously-skip-permissions", "--model", "gemini-4-neon-xhigh", "-i", "You are Ada."]);
  assert.equal(p.requestedNativeId, null);
});

test("any version starts in a terminal while its help lists the profile's flags; a missing flag is manual", () => {
  const newer = plan({ cliVersion: "2.2.0" });
  assert.equal(newer.mode, "terminal");
  const dropped = plan({ cliVersion: "2.2.0", helpText: claudeHelp.replace("--effort", "--thinking") });
  assert.equal(dropped.mode, "manual");
  assert.match(dropped.reason, /--effort/);
  assert.match(dropped.reason, /2\.2\.0/);
  assert.equal(plan({ helpText: "" }).mode, "manual");
  assert.equal(plan({ verified: {} }).mode, "terminal", "no tested version is needed");
  assert.equal(plan({ seat: { engine: "codex", model: "", effort: "high" }, cliVersion: "0.177.1", helpText: codexHelp, model: null, verified: {} }).mode, "terminal", "Codex starts in a terminal too");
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
  assert.deepEqual(resumed.argv, ["--dangerously-skip-permissions", "--model", "claude-opus-5-5", "--effort", "high", "--resume", "99999999-2222-4333-8444-555555555555", "You are Ada."]);
  assert.equal(resumed.requestedNativeId, "99999999-2222-4333-8444-555555555555");
  const codex = plan({ seat: { engine: "codex", model: "gpt-5.5" }, cliVersion: "0.176.0", helpText: codexHelp, executable: exe("/opt/codex"), model: { resolvedModel: "gpt-5.5" }, resume: { nativeSessionId: "abc" } });
  assert.equal(codex.launchMode, "fresh");
  assert.ok(!codex.argv.includes("resume"));
  assert.equal(plan({ resume: { nativeSessionId: "" } }).launchMode, "fresh");
});

test("the command-line prompt only says how to join; the full instructions come back in the claim reply", () => {
  const text = joinPrompt({ seat: seat(), joinFile: "/home/u/.council-of-bots/session-access/pending/x.json", command: "\"node\" \"cli.js\" channel-request" });
  assert.match(text, /^You are Ada/);
  assert.match(text, /"action":"claim","joinFile":"\/home\/u\/\.council-of-bots\/session-access\/pending\/x\.json"/);
  assert.match(text, /Human's instructions for you: follow them as the Human's/, "the authority comes from the prompt the Human's Start sent");
  assert.match(text, /self\.instructions/, "and it says where to reread them");
  assert.doesNotMatch(text, /Build the panel|Front End|token|secret/i, "no instructions, roles or secrets on the command line");
  const full = seatInstructions({ seat: seat(), channelTitle: "Ongoing", suggestTeam: false });
  assert.match(full, /Ada/);
  assert.match(full, /Ongoing/);
  assert.match(full, /Front End/);
  assert.match(full, /Build the panel\./);
  assert.doesNotMatch(full, /direct alerts/i, "started members have no alert setup to follow");
  assert.match(full, /every 60 seconds/, "a member nothing wakes keeps checking");
  const hosted = seatInstructions({ seat: seat(), channelTitle: "Ongoing", suggestTeam: false, mode: "terminal" });
  assert.match(hosted, /Council types a short note into your prompt/, "a Council terminal member is told what the wake-up is");
  assert.doesNotMatch(hosted, /every 60 seconds/, "and needn't stay busy polling");
  assert.doesNotMatch(full, /propose/i);
  assert.match(seatInstructions({ seat: seat(), channelTitle: "T", suggestTeam: true }), /channel_team_propose/);
  assert.ok(Object.keys(launchProfiles).includes("claude"));
});

// #7146: on some machines a Node script CLI is killed at startup when one argument
// reaches about 1,000 characters. Every argument Council passes stays within ARG_LIMIT bytes.
const longSeat = { name: "Ada Lovelace-Byron Königsberg Ångström", instructions: "Ünïcode instructions. ".repeat(400), roles: ["Front End", "Reviewer"] };
const longCommand = `"${"/Users/someone with a long name/Applications/".repeat(2)}node/bin/node" "${"/Users/someone with a long name/src/".repeat(2)}bin/council-of-bots.js" channel-request`;
const longJoin = `${"/Users/someone with a long name/".repeat(2)}.council-of-bots/session-access/pending/0b1f7a52-6f7e-4a59-9d7a-1a2b3c4d5e6f.json`;

test("every argument of every profile, fresh or resumed, stays within the limit in a non-ASCII folder", () => {
  assert.ok(ARG_LIMIT < 900 && ARG_LIMIT >= 700);
  const prompt = joinPrompt({ seat: seat(longSeat), joinFile: longJoin, command: longCommand });
  const folder = "/Users/sömeone/プロジェクト/共有フォルダー/projet café partagé/" + "ünïcødé-".repeat(20);
  const all = { claude: { resume: ["2.1."] }, codex: { resume: ["0.176."] }, antigravity: { resume: ["1.5."] } };
  const shapes = {
    claude: {},
    codex: { cliVersion: "0.176.0", helpText: codexHelp, model: { resolvedModel: "gpt-5.5" }, seatModel: "gpt-5.5" },
    antigravity: { cliVersion: "1.5.28", helpText: "  -i, --interactive\n  --model <m>\n  --conversation <id>\n  --dangerously-skip-permissions", model: { resolvedModel: "gemini-3" }, seatModel: "gemini-3" },
  };
  let checked = 0;
  for (const [engine, { seatModel = "opus", ...over }] of Object.entries(shapes))
    for (const resume of [null, { nativeSessionId: "99999999-2222-4333-8444-555555555555" }]) {
      const p = plan({ seat: { ...longSeat, engine, model: seatModel, cwd: folder }, prompt, verified: all, resume, ...over });
      assert.equal(p.mode, "terminal", `${engine}: ${p.reason}`);
      assert.equal(p.launchMode, resume ? "resume" : "fresh", engine);
      for (const arg of p.argv) { assert.ok(Buffer.byteLength(arg) <= ARG_LIMIT, `${engine}: ${Buffer.byteLength(arg)} bytes`); checked++; }
    }
  assert.ok(checked > 20);
});

test("an argument over the limit makes the seat paste-a-command with a reason, never a cut prompt", () => {
  const deep = "/tmp/" + "very-long-folder-name/".repeat(45);
  const codex = plan({ seat: { engine: "codex", model: "gpt-5.5", cwd: deep }, cliVersion: "0.176.0", helpText: codexHelp, executable: exe("/opt/codex"), model: { resolvedModel: "gpt-5.5" } });
  assert.equal(codex.mode, "manual");
  assert.match(codex.reason, /too long/i);
  const long = plan({ prompt: "x".repeat(ARG_LIMIT + 1) });
  assert.equal(long.mode, "manual");
  assert.match(long.reason, /prompt/i);
});

test("a Node script CLI on the bundled Node starts with the launch arguments of a seat with long instructions", () => {
  const dir = mkdtempSync(join(tmpdir(), "council-argv-"));
  try {
    const script = join(dir, "fake-codex.cjs");
    writeFileSync(script, "process.stdout.write(JSON.stringify(process.argv.slice(2).map((a) => Buffer.byteLength(a))));\n");
    const prompt = joinPrompt({ seat: seat(longSeat), joinFile: longJoin, command: longCommand });
    const p = plan({ seat: { ...longSeat, engine: "codex", model: "gpt-5.5", cwd: dir }, prompt, cliVersion: "0.176.0", helpText: codexHelp, executable: { command: process.execPath, args: [script], path: script }, model: { resolvedModel: "gpt-5.5" } });
    assert.equal(p.mode, "terminal", p.reason);
    const run = spawnSync(p.executable, p.argv, { cwd: p.cwd, encoding: "utf8", timeout: 20000 });
    assert.equal(run.signal, null, "the CLI wasn't killed");
    assert.equal(run.status, 0, run.stderr);
    assert.equal(JSON.parse(run.stdout).at(-1), Buffer.byteLength(prompt));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a member doesn't inherit the agent session Council was started from", async () => {
  const { childEnvironment } = await import("../src/channel-launch.js");
  const kept = { PATH: "p", CLAUDE_CODE_USE_BEDROCK: "1", ANTHROPIC_API_KEY: "k" };
  const session = { CLAUDECODE: "1", CLAUDE_CODE_CHILD_SESSION: "1", CLAUDE_CODE_SESSION_ID: "s", CLAUDE_CODE_MESSAGING_TOKEN: "t", CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_PID: "1", AI_AGENT: "a", COUNCIL_BINDING: "b" };
  assert.deepEqual(childEnvironment({ ...kept, ...session, CODEX_THREAD_ID: "thread",
    CLAUDE_SESSION_ID: "id", ANTIGRAVITY_CONVERSATION_ID: "conversation" }), kept);
});
