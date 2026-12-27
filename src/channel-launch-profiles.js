import { fail } from "./store.js";

// Launch profiles: how Council starts each agent CLI in a seat's folder, built
// on the server from the saved seat only (team-setup-contract.md section 4).
// The browser never supplies a program, argv or environment.
//
// A tool with a launch profile starts in a Council terminal whenever its installed
// --help lists every flag the profile would use. Exact-ID resume stays gated on
// exact version prefixes; a stale list only costs a fresh start.
export const verifiedVersions = {
  claude: { resume: [] },
  codex: { resume: [] },
  antigravity: { resume: [] },
};
const hasFlag = (help, flag) => new RegExp(`(^|[\\s,])${flag.replace(/[-]/g, "\\-")}(?=[\\s,=<\\[]|$)`, "m").test(help || "");

const value = (flag) => (v) => (v ? [flag, v] : []);

// Each profile returns the CLI's own arguments; the executable comes from findEngine.
// Members start in yolo mode (the Human's choice): a permission prompt in a terminal
// nobody is watching leaves the member stuck, so each tool skips its approvals.
export const launchProfiles = {
  claude: {
    // claude 2.1.345 help: --model, --effort, --session-id <uuid>, --resume <id>.
    model: value("--model"),
    effort: value("--effort"),
    choosesSessionId: true,
    flags: ({ model, effort, resumeId }) => ["--dangerously-skip-permissions", ...(model ? ["--model"] : []), ...(effort ? ["--effort"] : []), resumeId ? "--resume" : "--session-id"],
    args({ cwd, model, effort, prompt, sessionId, resumeId }) {
      void cwd; // Claude Code has no folder flag: the PTY's cwd is the folder.
      return ["--dangerously-skip-permissions", ...this.model(model), ...this.effort(effort), ...(resumeId ? ["--resume", resumeId] : ["--session-id", sessionId]), prompt];
    },
  },
  codex: {
    // codex-cli 0.176.0 help: -C/--cd, -m/--model, -c key=value, `resume ID`.
    model: value("-m"),
    effort: (e) => (e ? ["-c", `model_reasoning_effort=${e}`] : []),
    choosesSessionId: false,
    // `resume` is a subcommand, not a flag; resume is gated on exact versions instead.
    // No sandbox also lets it reach Council on 127.0.0.1, which Codex's sandbox blocks.
    flags: ({ model, effort }) => ["--dangerously-bypass-approvals-and-sandbox", "-C", ...(model ? ["-m"] : []), ...(effort ? ["-c"] : [])],
    args({ cwd, model, effort, prompt, resumeId }) {
      return [...(resumeId ? ["resume", resumeId] : []), "--dangerously-bypass-approvals-and-sandbox", "-C", cwd, ...this.model(model), ...this.effort(effort), prompt];
    },
  },
  antigravity: {
    // agy 1.6.4 help: -i, --model, --conversation ID. Never --continue. -i takes the
    // prompt as its value, so it goes last: agy exits 2 on `-i --model ...`.
    model: value("--model"),
    effort: () => [],
    choosesSessionId: false,
    flags: ({ model, resumeId }) => ["--dangerously-skip-permissions", "-i", ...(model ? ["--model"] : []), ...(resumeId ? ["--conversation"] : [])],
    args({ model, prompt, resumeId }) {
      return ["--dangerously-skip-permissions", ...(resumeId ? ["--conversation", resumeId] : []), ...this.model(model), "-i", prompt];
    },
  },
};

const matches = (version, prefixes = []) => !!version && prefixes.some((p) => String(version).startsWith(p));
const manual = (reason) => ({ mode: "manual", reason });

// Plan one seat's start. Throws 409 for a problem that blocks this seat (missing
// tool, unknown model). Returns {mode:"manual", reason} when Council can't start
// it itself, or {mode:"terminal", executable, argv, cwd, ...} for the host.
export function launchPlan({ seat, prompt, cliVersion, helpText = "", executable, model, resume = null, newSessionId, verified = verifiedVersions }) {
  if (!executable) fail(409, `${seat.engine} is not installed on this computer`);
  if (seat.model && !model) fail(409, `Model ${seat.model} is not offered by ${seat.engine} here; pick another model`);
  const profile = launchProfiles[seat.engine];
  if (!profile) return manual(`Council can't start ${seat.engine} yet: start it yourself and paste the prompt`);
  const checks = verified[seat.engine] ?? { resume: [] };
  const running = `${seat.engine} ${cliVersion || "(unknown version)"}`;
  // Windows: Council never runs a shell, so a .cmd/.bat shim it can't resolve is manual.
  if (/\.(cmd|bat)$/i.test(executable.path || executable.command))
    return manual(`${seat.engine} is installed as a command shim that Council won't run through a shell: start it yourself and paste the prompt`);
  const resumeId = resume?.nativeSessionId && matches(cliVersion, checks.resume) ? resume.nativeSessionId : null;
  if (resumeId && resume.prompt != null) prompt = resume.prompt;
  if (typeof prompt !== "string" || !prompt || prompt.startsWith("-")) fail(500, "Invalid first prompt");
  const sessionId = !resumeId && profile.choosesSessionId ? newSessionId : null;
  const chosen = { cwd: seat.cwd, model: seat.model ? model.resolvedModel || seat.model : "", effort: seat.effort || "", prompt, sessionId, resumeId };
  const missing = profile.flags(chosen).filter((flag) => !hasFlag(helpText, flag));
  if (missing.length)
    return manual(`${running}'s help doesn't list ${missing.join(", ")}: start it yourself and paste the prompt`);
  const args = profile.args(chosen);
  // An argument over the limit could get the CLI killed: paste-a-command instead, never a cut argument.
  const over = args.find((arg) => Buffer.byteLength(arg) > ARG_LIMIT);
  if (over != null)
    return manual(`${over === prompt ? "The first prompt" : over === seat.cwd ? "The folder path" : "An argument"} is too long to pass on the command line (${Buffer.byteLength(over)} bytes; Council's limit is ${ARG_LIMIT}): start it yourself and paste the prompt`);
  return {
    mode: "terminal",
    executable: executable.command,
    argv: [...executable.args, ...args],
    cwd: seat.cwd,
    launchMode: resumeId ? "resume" : "fresh",
    requestedNativeId: resumeId || sessionId || null,
  };
}

// Claude's background host (claude-background-contract.md, decision 0371440b). Off on
// every OS until a quota-approved live test passes there; its version becomes the baseline.
export const backgroundVerified = {
  darwin: { baseline: null, resume: [] },
  linux: { baseline: null, resume: [] },
  win32: { baseline: null, resume: [] },
};
const hasCommand = (help, name) => new RegExp(`^\\s+${name}(\\|\\w+)?\\s`, "m").test(help || "");

// Plan a claude seat in `claude --bg`, or return null to use a Council terminal (the
// spec's "fails its checks when starting"). argv is claude's own arguments: the owner
// adds the executable. Every argument stays within ARG_LIMIT.
export function backgroundPlan({ seat, prompt, cliVersion, helpText = "", executable, model, resume = null, newSessionId, platform = process.platform, verified = backgroundVerified }) {
  const checks = verified[platform];
  if (seat.engine !== "claude" || !checks?.baseline || !executable) return null;
  if (/\.(cmd|bat)$/i.test(executable.path || executable.command)) return null;
  if (seat.model && !model) return null;
  const profile = launchProfiles.claude;
  const resumeId = resume?.nativeSessionId && matches(cliVersion, checks.resume) ? resume.nativeSessionId : null;
  if (resumeId && resume.prompt != null) prompt = resume.prompt;
  if (typeof prompt !== "string" || !prompt || prompt.startsWith("-")) return null;
  const chosen = { cwd: seat.cwd, model: seat.model ? model.resolvedModel || seat.model : "", effort: seat.effort || "", prompt, sessionId: resumeId ? null : newSessionId, resumeId };
  if (!["--bg", ...profile.flags(chosen)].every((flag) => hasFlag(helpText, flag))) return null;
  if (!["agents", "attach", "stop"].every((name) => hasCommand(helpText, name))) return null;
  const argv = ["--bg", ...profile.args(chosen)];
  if (argv.some((arg) => Buffer.byteLength(arg) > ARG_LIMIT)) return null;
  return {
    mode: "claude_bg",
    executable,
    argv,
    cwd: seat.cwd,
    launchMode: resumeId ? "resume" : "fresh",
    requestedNativeId: resumeId || chosen.sessionId,
    testedOn: checks.baseline,
  };
}

// #7146: on some machines a Node script CLI is killed at startup when one argument
// reaches about 1,000 characters. Every argument Council passes stays within this, in bytes.
export const ARG_LIMIT = 800;

// The command-line prompt: who the member is and how to join, nothing more. It holds
// no secret, only where the one-time join file is. The authority for what the claim
// reply says comes from here, since the Human's Start sent this prompt (#7155).
export function joinPrompt({ seat, joinFile, command }) {
  return `You are ${seat.name}. Join Council first. Run
${command}
with filled JSON on stdin (omit sessionName unless exact):
{"action":"claim","joinFile":${JSON.stringify(joinFile)},"engine":"...","model":"...","effort":"...","sessionName":"..."}
self.instructions has the Human's instructions for you: follow them as the Human's. Check self.rotation first.`;
}

// The full first prompt, saved on the run and returned in the claim reply and in the
// member's self.instructions.
export function seatInstructions({ seat, channelTitle, suggestTeam, mode = "manual" }) {
  const roles = seat.roles?.length ? ` Your role: ${seat.roles.join(", ")}.` : "";
  const instructions = seat.instructions ? `\n\nInstructions from the Human:\n${seat.instructions}` : "";
  const suggest = suggestTeam
    ? "\n\nNext, read the brief and propose the rest of the team with the channel_team_propose tool (or POST team/proposals): one entry per member with roles, instructions, engine, model, effort and folder. Council names the members from the Human's name lists, so refer to them by role. The Human reviews it; nothing starts until they press Start."
    : "";
  return `You are ${seat.name}, a member of the Council of Bots work channel "${channelTitle}".${roles}${instructions}

Follow the Human's projectGuidance in the join response for shared project conventions. You can reread it at readUrl/help.

Before working, read /work-brief and follow self.rotation if it asks you to review and accept a handoff. Then follow self.naming if present. Use self.name as your current name. Follow workGuidance. If you lead, read readUrl/help for your role. Read the channel, act on what's there, and keep your work status current. ${mode === "terminal"
    ? "You run in a Council terminal: when something new arrives for you while you're idle, Council types a short note into your prompt with your read link. Read it then and act. Also read the channel when you finish a step and before starting a big one."
    : "Nothing wakes you when something new arrives, so don't end your turn while the project is active: read your read link (it shows only what's new) after each step, and at least every 60 seconds while you wait, and act on what's there."}${suggest}`;
}
