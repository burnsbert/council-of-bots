import { fail } from "./store.js";

// Launch profiles: how Council starts each agent CLI in a seat's folder, built
// on the server from the saved seat only (team-setup-contract.md section 4).
// The browser never supplies a program, argv or environment.
//
// Decision ae79ebfe v5: a tool starts in a terminal once a live start has passed
// on some version (its `baseline`) and the installed version's --help still lists
// every flag the profile would use. Exact-ID resume stays gated on exact version
// prefixes; a stale list only costs a fresh start. Baselines start empty because
// no live CLI start has run yet (that test needs the Human's go-ahead for quota).
export const verifiedVersions = {
  claude: { baseline: null, resume: [] },
  codex: { baseline: null, resume: [] },
  antigravity: { baseline: null, resume: [] },
};
const hasFlag = (help, flag) => new RegExp(`(^|[\\s,])${flag.replace(/[-]/g, "\\-")}(?=[\\s,=<\\[]|$)`, "m").test(help || "");

const value = (flag) => (v) => (v ? [flag, v] : []);

// Each profile returns the CLI's own arguments; the executable comes from findEngine.
export const launchProfiles = {
  claude: {
    // claude 2.1.345 help: --model, --effort, --session-id <uuid>, --resume <id>.
    model: value("--model"),
    effort: value("--effort"),
    choosesSessionId: true,
    flags: ({ model, effort, resumeId }) => [...(model ? ["--model"] : []), ...(effort ? ["--effort"] : []), resumeId ? "--resume" : "--session-id"],
    args({ cwd, model, effort, prompt, sessionId, resumeId }) {
      void cwd; // Claude Code has no folder flag: the PTY's cwd is the folder.
      return [...this.model(model), ...this.effort(effort), ...(resumeId ? ["--resume", resumeId] : ["--session-id", sessionId]), prompt];
    },
  },
  codex: {
    // codex-cli 0.176.0 help: -C/--cd, -m/--model, -c key=value, `resume ID`.
    model: value("-m"),
    effort: (e) => (e ? ["-c", `model_reasoning_effort=${e}`] : []),
    choosesSessionId: false,
    // `resume` is a subcommand, not a flag; resume is gated on exact versions instead.
    flags: ({ model, effort }) => ["-C", ...(model ? ["-m"] : []), ...(effort ? ["-c"] : [])],
    args({ cwd, model, effort, prompt, resumeId }) {
      return [...(resumeId ? ["resume", resumeId] : []), "-C", cwd, ...this.model(model), ...this.effort(effort), prompt];
    },
  },
  antigravity: {
    // agy 1.5.28 help: -i, --model, --conversation ID. Never --continue.
    model: value("--model"),
    effort: () => [],
    choosesSessionId: false,
    flags: ({ model, resumeId }) => ["-i", ...(model ? ["--model"] : []), ...(resumeId ? ["--conversation"] : [])],
    args({ model, prompt, resumeId }) {
      return [...(resumeId ? ["--conversation", resumeId] : []), "-i", ...this.model(model), prompt];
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
  const checks = verified[seat.engine] ?? { baseline: null, resume: [] };
  const running = `${seat.engine} ${cliVersion || "(unknown version)"}`;
  if (!checks.baseline)
    return manual(`Council hasn't tested starting ${seat.engine} yet: start it yourself and paste the prompt`);
  // Windows: Council never runs a shell, so a .cmd/.bat shim it can't resolve is manual.
  if (/\.(cmd|bat)$/i.test(executable.path || executable.command))
    return manual(`${seat.engine} is installed as a command shim that Council won't run through a shell: start it yourself and paste the prompt`);
  if (typeof prompt !== "string" || !prompt || prompt.startsWith("-")) fail(500, "Invalid first prompt");
  const resumeId = resume?.nativeSessionId && matches(cliVersion, checks.resume) ? resume.nativeSessionId : null;
  const sessionId = !resumeId && profile.choosesSessionId ? newSessionId : null;
  const chosen = { cwd: seat.cwd, model: seat.model ? model.resolvedModel || seat.model : "", effort: seat.effort || "", prompt, sessionId, resumeId };
  const missing = profile.flags(chosen).filter((flag) => !hasFlag(helpText, flag));
  if (missing.length)
    return manual(`${running}'s help no longer lists ${missing.join(", ")} (tested on ${checks.baseline}): start it yourself and paste the prompt`);
  const args = profile.args(chosen);
  return {
    mode: "terminal",
    executable: executable.command,
    argv: [...executable.args, ...args],
    cwd: seat.cwd,
    launchMode: resumeId ? "resume" : "fresh",
    requestedNativeId: resumeId || sessionId || null,
    testedOn: checks.baseline,
  };
}

// The first prompt carries no secret: only where the one-time join file is.
export function firstPrompt({ seat, channelTitle, joinFile, command, suggestTeam }) {
  const roles = seat.roles?.length ? ` Your role: ${seat.roles.join(", ")}.` : "";
  const instructions = seat.instructions ? `\n\nInstructions from the Human:\n${seat.instructions}` : "";
  const suggest = suggestTeam
    ? "\n\nAfter joining, read the brief and propose the rest of the team with the channel_team_propose tool (or POST team/proposals): one entry per member with name, roles, instructions, engine, model, effort and folder. The Human reviews it; nothing starts until they press Start."
    : "";
  return `You are ${seat.name}, a member of the Council of Bots work channel "${channelTitle}".${roles}${instructions}

Join the channel now. Run this command from your working folder:
${command}
with this JSON on its standard input, filling in your own platform, model, reasoning effort and session ID:
{"action":"claim","joinFile":${JSON.stringify(joinFile)},"engine":"...","model":"...","effort":"...","sessionName":"..."}
It joins you to your seat and prints your channel instructions and session access. Follow them: read the channel, set up direct alerts, and keep your work status current.${suggest}`;
}
