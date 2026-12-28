import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile, rename, rm } from "node:fs/promises";
import { join, resolve, isAbsolute } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loopbackUrl } from "./notification-adapters.js";
import { channelNamePlatform } from "./channel-names.js";

const cli = fileURLToPath(new URL("../bin/council-of-bots.js", import.meta.url));
export const channelRequestCommand = () => `${JSON.stringify(process.execPath)} ${JSON.stringify(cli)} channel-request`;
const uuid = /^[a-f0-9-]{36}$/i;
// Windows PowerShell 5.1 started from PowerShell 7 inherits 7's module path
// and can fail or stall loading its own modules, so leave that path out.
export function windowsPowerShellEnv(env = process.env) {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => key.toLowerCase() !== "psmodulepath"),
  );
}
function protect(value, decrypt = false) {
  if (process.platform !== "win32") return Promise.resolve(value);
  const code = `Add-Type -AssemblyName System.Security; $v=[Console]::In.ReadToEnd(); ` + (decrypt
    ? `[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($v),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))`
    : `[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($v),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))`);
  // A cold Windows PowerShell start, especially with antivirus scanning it,
  // can take well over 10 seconds on slower machines.
  return new Promise((resolve, reject) => {
    const child = execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", code], { windowsHide: true, env: windowsPowerShellEnv(), timeout: 30000, maxBuffer: 32768 }, (error, stdout) => {
      if (error) reject(new Error("Could not access the OS-protected session credential")); else resolve(stdout.trim());
    });
    child.stdin.on("error", () => {}); child.stdin.end(value);
  });
}
// Join files and session-access files share one protection (decision af7cacf0).
export const protectSecret = (value) => protect(value);

// This helper runs inside the member's CLI. Never infer a thread from the
// Council server's environment, a shared folder, or the latest transcript.
export function claimSession(input, env = process.env) {
  for (const value of [input.sessionName, input.sessionId]) {
    if (value == null) continue;
    if (typeof value !== "string") throw new Error("Session ID must be text");
    if (value.trim()) return value;
  }
  const platform = channelNamePlatform(input.engine);
  const id = platform === "codex" ? env.CODEX_THREAD_ID :
    platform === "claude" ? env.CLAUDE_CODE_SESSION_ID || env.CLAUDE_SESSION_ID :
    platform === "antigravity" ? env.ANTIGRAVITY_CONVERSATION_ID : null;
  return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id || "") ? id : undefined;
}
// The one-time seat claim (team-setup-contract.md section 5). The helper only
// reads the join file: a sandboxed agent can't write to COUNCIL_HOME, so the
// server writes the member's session-access file and deletes the join file.
export async function claimSeat(input) {
  if (typeof input.joinFile !== "string" || !isAbsolute(input.joinFile)) throw new Error("Supply the absolute joinFile path from your first prompt");
  const data = JSON.parse(await readFile(resolve(input.joinFile), "utf8"));
  const base = loopbackUrl(data.channelUrl);
  if (!/^\/api\/channels\/[a-f0-9-]{36}$/.test(base.pathname) || !uuid.test(data.seatId) || !uuid.test(data.startId)) throw new Error("Invalid join file");
  const claim = data.protection === "dpapi-current-user" ? await protect(data.claim, true) : process.platform !== "win32" && data.protection === "owner-only-file" ? data.claim : null;
  if (typeof claim !== "string" || !/^[a-f0-9]{64}$/.test(claim)) throw new Error("Invalid protected join claim");
  const body = { startId: data.startId, claim, actualCwd: input.actualCwd ?? process.cwd() };
  for (const field of ["engine", "model", "effort"]) if (input[field] != null) body[field] = input[field];
  body.sessionName = claimSession(input);
  const response = await fetch(`${data.channelUrl}/seats/${data.seatId}/claim`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(30000),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || `Seat claim failed (${response.status})`), { status: response.status, code: result.code });
  return result;
}
export class ChannelAccess {
  constructor(root) { this.root = join(root, "session-access"); this.saved = new Map(); this.pending = new Map(); this.removed = new Set(); }
  file(agentId) {
    if (!uuid.test(agentId)) throw new Error("Invalid membership ID");
    return join(this.root, agentId + ".json");
  }
  info(agentId) { return { accessFile: this.file(agentId), command: channelRequestCommand() }; }
  async remember(agent, token, channelUrl) {
    if (this.removed.has(agent.id)) throw new Error("This membership has been deleted");
    const signature = createHash("sha256").update(JSON.stringify([token, channelUrl, agent.engine, agent.sessionName])).digest("hex");
    const prior = this.saved.get(agent.id);
    if (prior?.signature === signature) return prior.promise;
    const promise = (async () => {
      // A token rotation or identity correction may overlap another save.
      // Serialize replacements of this member's file, especially on Windows.
      await prior?.promise.catch(() => {});
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const data = { channelUrl, agentId: agent.id, engine: agent.engine, sessionId: agent.sessionName, protection: process.platform === "win32" ? "dpapi-current-user" : "owner-only-file", credential: await protect(token) };
      const file = this.file(agent.id), temporary = file + "." + randomUUID() + ".tmp";
      try {
        await writeFile(temporary, JSON.stringify(data), { encoding: "utf8", mode: 0o600, flag: "wx" });
        await rename(temporary, file);
      } finally { await rm(temporary, { force: true }); }
      return this.info(agent.id);
    })();
    this.saved.set(agent.id, { signature, promise });
    const pending = this.pending.get(agent.id) || new Set();
    pending.add(promise); this.pending.set(agent.id, pending);
    try { return await promise; } catch (error) { if (this.saved.get(agent.id)?.promise === promise) this.saved.delete(agent.id); throw error; }
    finally { pending.delete(promise); if (!pending.size) this.pending.delete(agent.id); }
  }
  async forget(agentIds) {
    for (const id of agentIds) this.removed.add(id);
    await Promise.allSettled(agentIds.flatMap((id) => [...(this.pending.get(id) || [])]));
    const results = await Promise.allSettled(agentIds.map(async (id) => {
      this.saved.delete(id);
      await rm(this.file(id), { force: true });
    }));
    return results.some((result) => result.status === "rejected");
  }
}
export function accessInstructions(info) {
  return `Session access survives scratch-kernel resets. Use ${info.command} with JSON on stdin ${JSON.stringify({ accessFile: info.accessFile, path: "/work-brief" })} for current state and self.grant. Check your unread link or GET /history?after=CURSOR with your last consumed cursor, paginating while hasMore. It authenticates locally without printing your token. For other channel operations use the same accessFile plus path, method GET or POST, and body for POST. Do not rejoin after losing scratch variables. The file is specific to this membership, outside the project; never post its contents. If access is revoked or the file is missing, ask the human to restore session access.`;
}
export async function readChannelAccess(input) {
  if (typeof input.accessFile !== "string" || !isAbsolute(input.accessFile)) throw new Error("Supply the absolute session accessFile from your invitation or alert");
  const data = JSON.parse(await readFile(resolve(input.accessFile), "utf8"));
  const base = loopbackUrl(data.channelUrl);
  if (!/^\/api\/channels\/[a-f0-9-]{36}$/.test(base.pathname) || !uuid.test(data.agentId)) throw new Error("Invalid session access record");
  const token = data.protection === "dpapi-current-user" ? await protect(data.credential, true) : process.platform !== "win32" && data.protection === "owner-only-file" ? data.credential : null;
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) throw new Error("Invalid protected session credential");
  return { ...data, token };
}
const CHANNEL_PATH_RE =
  /^(?:\/(?:work-brief|title|checks|plan|checkpoint|method|rotation|history|identity|status|leave|roles|messages(?:\/[1-9][0-9]*\/ack)?|tasks(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,63})?|decisions(?:\/[a-f0-9-]{36})?|milestones(?:\/M-[0-9]{1,6})?|questions(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,63})?|files(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}(?:\/content)?)?|notifications(?:\/(?:register|report|confirm))?|periods\/(?:check|wrap-up|reconnect)|help\/reconnect|team\/proposals))?(?:\?[^#\s]*)?$/;
export function isSupportedChannelPath(path) {
  if (typeof path !== "string" || !CHANNEL_PATH_RE.test(path)) return false;
  return !path.split("?", 1)[0].split("/").some((segment) => segment === "." || segment === "..");
}
export async function channelRequest(input) {
  if (input.action === "claim") return claimSeat(input);
  const data = await readChannelAccess(input), token = data.token;
  if (input.action === "notifications") {
    const { startNotificationHelper } = await import("./notification-client.js");
    return startNotificationHelper({ channelUrl: data.channelUrl, token, engine: data.engine, sessionId: data.sessionId, cursor: input.cursor ?? 0 });
  }
  // The body goes out exactly as the agent wrote it: its periodId and
  // grantVersion name the work period it decided in, never a newer one.
  const path = input.path ?? "/history?after=0", method = input.method ?? "GET";
  if (!isSupportedChannelPath(path) || !["GET", "POST"].includes(method)) throw new Error("Use a supported path within this work channel");
  const response = await fetch(data.channelUrl + path, {
    method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(method === "POST" ? { body: JSON.stringify(input.body ?? {}) } : {}), redirect: "error", signal: AbortSignal.timeout(30000),
  });
  const result = await response.json();
  if (!response.ok) {
    const message = result.error || `Channel request failed (${response.status})`;
    throw Object.assign(new Error(result.code ? `${message} [${result.code}]` : message), { status: response.status, code: result.code });
  }
  return result;
}
export async function channelRequestCli() {
  let text = "";
  for await (const chunk of process.stdin) { text += chunk; if (text.length > 100000) throw new Error("Channel request too large"); }
  const input = JSON.parse(text);
  const result = await channelRequest(input);
  console.log(JSON.stringify(input.action === "claim" ? initialContext(result) : result));
}

// Keep the protected access path, human instructions and current grant visible
// even in clients that truncate long tool output. The full snapshot is still
// available at path "" through channel-request.
export function initialContext(reply) {
  if (JSON.stringify(reply).length <= 24000) return reply;
  const { sessionAccess, readUrl, self, channel, teamLeadId, agents, catchUp,
    identityRequest, accessInstructions, textEncoding, workGuidance, projectGuidance, questionGuidance } = reply;
  const { id, title, projectPath, orchestrationOnly, orchestratorId, currentPeriodId, pausedAt } = channel;
  return {
    sessionAccess, readUrl, self, memory: reply.memory,
    context: 'Large project. GET /work-brief for a shared handoff, then open readUrl for unread messages. Use path "" for the full project brief and roster before acting. Retrieve current task versions with GET /tasks/TASK_ID.',
    channel: { id, title, projectPath, orchestrationOnly, orchestratorId, currentPeriodId, pausedAt },
    teamLeadId, identityRequest, textEncoding, accessInstructions, workGuidance, projectGuidance, questionGuidance,
    ...(catchUp ? { catchUp: { focus: catchUp.focus, afterEventId: catchUp.afterEventId, throughEventId: catchUp.throughEventId,
      sharedHandoff: catchUp.sharedHandoff, nextStep: catchUp.nextStep?.slice(0, 500),
      returningTasks: catchUp.tasks?.filter(t => !["completed","cancelled"].includes(t.status)).slice(0, 12).map(t => t.id),
      ...(catchUp.previousSessions ? { previousSessions: catchUp.previousSessions, previousSessionsGuide: catchUp.previousSessionsGuide } : {}) } } : {}),
    agents: agents.filter((a) => !a.leftAt).map(({ id, name, roles, phase, engine, model, effort }) =>
      ({ id, name, roles, phase, engine, model, effort })),
  };
}
