import { fail } from "./store.js";

// Launch profiles: how Council starts each agent CLI in a seat's folder, built
// on the server from the saved seat only (team-setup-contract.md section 4).
// The browser never supplies a program, argv or environment.
//
// A profile is switched on per installed version only after a live test on that
// version (decision ae79ebfe). Until then a seat for that tool is paste-a-command.
// `verifiedVersions` lists version prefixes; it starts empty because no live CLI
// launch has run yet (that test needs the Human's go-ahead for model quota).
export const verifiedVersions = {
  claude: { launch: [], resume: [] },
  codex: { launch: [], resume: [] },
  antigravity: { launch: [], resume: [] },
};

const value = (flag) => (v) => (v ? [flag, v] : []);

// Each profile returns the CLI's own arguments; the executable comes from findEngine.
export const launchProfiles = {
  claude: {
    // claude 2.1.345 help: --model, --effort, --session-id <uuid>, --resume <id>.
    model: value("--model"),
    effort: value("--effort"),
    choosesSessionId: true,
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
    args({ cwd, model, effort, prompt, resumeId }) {
      return [...(resumeId ? ["resume", resumeId] : []), "-C", cwd, ...this.model(model), ...this.effort(effort), prompt];
    },
  },
  antigravity: {
    // agy 1.5.28 help: -i, --model, --conversation ID. Never --continue.
    model: value("--model"),
    effort: () => [],
    choosesSessionId: false,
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
export function launchPlan({ seat, prompt, cliVersion, executable, model, resume = null, newSessionId, verified = verifiedVersions }) {
  if (!executable) fail(409, `${seat.engine} is not installed on this computer`);
  if (seat.model && !model) fail(409, `Model ${seat.model} is not offered by ${seat.engine} here; pick another model`);
  const profile = launchProfiles[seat.engine];
  if (!profile) return manual(`Council can't start ${seat.engine} yet: start it yourself and paste the prompt`);
  const checks = verified[seat.engine] ?? { launch: [], resume: [] };
  if (!matches(cliVersion, checks.launch))
    return manual(`${seat.engine} ${cliVersion || "(unknown version)"} hasn't been tested for starting in Council yet: start it yourself and paste the prompt`);
  // Windows: Council never runs a shell, so a .cmd/.bat shim it can't resolve is manual.
  if (/\.(cmd|bat)$/i.test(executable.path || executable.command))
    return manual(`${seat.engine} is installed as a command shim that Council won't run through a shell: start it yourself and paste the prompt`);
  if (typeof prompt !== "string" || !prompt || prompt.startsWith("-")) fail(500, "Invalid first prompt");
  const resumeId = resume?.nativeSessionId && matches(cliVersion, checks.resume) ? resume.nativeSessionId : null;
  const sessionId = !resumeId && profile.choosesSessionId ? newSessionId : null;
  const args = profile.args({
    cwd: seat.cwd, model: seat.model ? model.resolvedModel || seat.model : "", effort: seat.effort || "", prompt, sessionId, resumeId,
  });
  return {
    mode: "terminal",
    executable: executable.command,
    argv: [...executable.args, ...args],
    cwd: seat.cwd,
    launchMode: resumeId ? "resume" : "fresh",
    requestedNativeId: resumeId || sessionId || null,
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
