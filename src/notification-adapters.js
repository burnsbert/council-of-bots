import { execFile } from "node:child_process";
import { createConnection } from "node:net";
import { isAbsolute } from "node:path";
import { findEngine } from "./engines.js";
import { notificationEngine } from "./channel-notifications.js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function loopbackUrl(value) {
  const url = new URL(value);
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error("Use a local HTTP endpoint without embedded credentials");
  return url;
}
export function prepareNotificationTarget(input, env = process.env) {
  const engine = notificationEngine(input.engine);
  if (engine === "codex") {
    const sessionId = env.CODEX_THREAD_ID || input.sessionId;
    if (!uuid.test(sessionId || ""))
      throw new Error("Codex notifications require the exact thread UUID");
    if (input.sessionId && input.sessionId !== sessionId)
      throw new Error("Session ID does not match the current Codex thread");
    return { engine, sessionId };
  }
  if (["claude", "claude_desktop"].includes(engine)) {
    const sessionId =
      env.CLAUDE_CODE_SESSION_ID || env.CLAUDE_SESSION_ID || input.sessionId;
    if (!uuid.test(sessionId || ""))
      throw new Error("Supply the exact Claude session UUID as sessionId");
    if (input.sessionId && input.sessionId !== sessionId)
      throw new Error("Session ID does not match the current Claude session");
    const socket = (env.CLAUDE_CODE_MESSAGING_SOCKET || "").replace(
      /^uds:/,
      "",
    );
    if (
      !socket ||
      !isAbsolute(socket) ||
      /[\r\n\0]/.test(socket) ||
      (process.platform === "win32" && !socket.startsWith("\\\\.\\pipe\\"))
    )
      throw new Error(
        "Run from a Claude command tool with an available messaging inbox socket",
      );
    if (!env.CLAUDE_CODE_MESSAGING_TOKEN)
      throw new Error(
        "Claude did not provide its messaging authentication token",
      );
    return {
      engine,
      sessionId,
      socket,
      authToken: env.CLAUDE_CODE_MESSAGING_TOKEN,
    };
  }
  if (["opencode", "opencode2"].includes(engine)) {
    const sessionId = input.sessionId;
    if (
      typeof sessionId !== "string" ||
      !/^[A-Za-z0-9_-]{6,200}$/.test(sessionId)
    )
      throw new Error("Supply the exact existing OpenCode session ID");
    const server = loopbackUrl(input.serverUrl);
    if (server.pathname !== "/" || !server.port)
      throw new Error(
        "Supply the owning OpenCode server URL, including its port",
      );
    const password = input.password ?? env.OPENCODE_SERVER_PASSWORD;
    const username =
      input.username ?? env.OPENCODE_SERVER_USERNAME ?? "opencode";
    if (
      typeof username !== "string" ||
      username.includes(":") ||
      (password !== undefined && typeof password !== "string")
    )
      throw new Error("Invalid OpenCode server credentials");
    if (
      input.directory !== undefined &&
      (typeof input.directory !== "string" || !isAbsolute(input.directory))
    )
      throw new Error("OpenCode directory must be an absolute project path");
    return {
      engine,
      sessionId,
      serverUrl: server.origin,
      directory: input.directory || process.cwd(),
      ...(password
        ? {
            authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
          }
        : {}),
    };
  }
  if (engine !== "antigravity")
    throw new Error("This notification platform is not implemented yet");
  const sessionId = env.ANTIGRAVITY_CONVERSATION_ID;
  if (!uuid.test(sessionId || ""))
    throw new Error(
      "Run notifications from the existing Antigravity session's command tool",
    );
  if (input.sessionId && input.sessionId !== sessionId)
    throw new Error(
      "Session ID does not match the current Antigravity session",
    );
  const address = env.ANTIGRAVITY_LS_ADDRESS || "";
  const url = loopbackUrl(
    address.startsWith("http:") ? address : `http://${address}`,
  );
  if (url.pathname !== "/" || !url.port || !env.ANTIGRAVITY_CSRF_TOKEN)
    throw new Error(
      "Antigravity did not provide its local server address and authentication token",
    );
  const environment = {};
  for (const key of [
    "ANTIGRAVITY_LS_ADDRESS",
    "ANTIGRAVITY_CSRF_TOKEN",
    "ANTIGRAVITY_CONVERSATION_ID",
    "ANTIGRAVITY_SOURCE_METADATA",
    "ANTIGRAVITY_PROJECT_ID",
    "ANTIGRAVITY_LS_VERSION",
  ])
    if (env[key]) environment[key] = env[key];
  return { engine, sessionId, environment };
}
export function executeNotification(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { windowsHide: true, timeout: 20000, maxBuffer: 1024 * 1024, ...options },
      (error, stdout, stderr) =>
        error
          ? reject(new Error("Native notification command failed or timed out"))
          : resolve({ stdout, stderr }),
    );
  });
}
export function claudeSocketSend(target, message) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path: target.socket });
    let written = false,
      settled = false;
    const done = (error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      error
        ? reject(
            new Error(
              "Claude inbox connection failed; check session and inbound settings",
            ),
          )
        : resolve();
    };
    socket.setTimeout(5000, () => done(new Error("timeout")));
    socket.once("error", done);
    socket.once("close", (hadError) =>
      done(hadError || !written ? new Error("closed") : null),
    );
    socket.once("connect", () => {
      const lines = [{ type: "auth", token: target.authToken }];
      if (message !== undefined)
        lines.push({
          type: "user",
          message: { role: "user", content: message },
        });
      socket.end(
        lines.map((line) => JSON.stringify(line)).join("\n") + "\n",
        () => {
          written = true;
        },
      );
    });
    socket.resume();
  });
}
async function openCodeRequest(target, suffix = "", body, fetcher = fetch) {
  const prefix = target.engine === "opencode2" ? "/api/session/" : "/session/";
  const url = new URL(
    prefix + encodeURIComponent(target.sessionId) + suffix,
    target.serverUrl,
  );
  if (target.engine === "opencode")
    url.searchParams.set("directory", target.directory);
  const response = await fetcher(url, {
    method: body === undefined ? "GET" : "POST",
    redirect: "error",
    headers: {
      ...(target.authorization ? { Authorization: target.authorization } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok)
    throw new Error(
      `OpenCode session request failed (${response.status}); verify the owning server and session`,
    );
  if (response.status === 204) return null;
  return response.json();
}
export async function checkNotificationTarget(
  target,
  { fetcher = fetch } = {},
) {
  if (["claude", "claude_desktop"].includes(target.engine)) await claudeSocketSend(target);
  if (["opencode", "opencode2"].includes(target.engine)) {
    const response = await openCodeRequest(target, "", undefined, fetcher);
    const session = target.engine === "opencode2" ? response.data : response;
    if (session?.id !== target.sessionId)
      throw new Error("OpenCode server did not identify the requested session");
    if (session?.time?.archived || session?.archived === true)
      throw new Error(
        "Cannot enable notifications for an archived OpenCode session",
      );
  }
}
export async function deliverNotification(
  target,
  message,
  { execute = executeNotification, locate = findEngine, fetcher = fetch } = {},
) {
  if (["claude", "claude_desktop"].includes(target.engine)) return claudeSocketSend(target, message);
  if (target.engine === "opencode") {
    await openCodeRequest(
      target,
      "/prompt_async",
      { parts: [{ type: "text", text: message }] },
      fetcher,
    );
    return;
  }
  if (target.engine === "opencode2") {
    await openCodeRequest(
      target,
      "/synthetic",
      {
        text: message,
        description: "Council work-channel alert",
        delivery: "queue",
        resume: true,
      },
      fetcher,
    );
    return;
  }
  const executable = locate(target.engine);
  if (!executable) throw new Error("Notification executable is unavailable");
  if (target.engine === "antigravity") {
    await execute(
      executable.command,
      [
        ...executable.args,
        "agentapi",
        "send-message",
        "--title=Council work channel",
        target.sessionId,
        message,
      ],
      { env: { ...process.env, ...target.environment } },
    );
    return;
  }
  if (target.engine === "codex") {
    const result = await execute(executable.command, [
      ...executable.args,
      "queue",
      "--thread",
      target.sessionId,
      "--message",
      message,
      "--resume",
    ]);
    // queue succeeds even if wakeup failed. Do not enqueue a duplicate to retry.
    if (/warn|fail|unable|could not|couldn't/i.test(result.stderr || ""))
      return { state: "queued" };
    return;
  }
  throw new Error("Unsupported notification target");
}
