import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  prepareNotificationTarget,
  deliverNotification,
  loopbackUrl,
  checkNotificationTarget,
} from "./notification-adapters.js";
import { findEngine } from "./engines.js";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const self = fileURLToPath(import.meta.url);
// Council sends the alert's text: one line with the agent's read link.
export function notificationMessage(channelUrl, page) {
  return page.notice || `Council: new activity in work channel ${channelUrl}. Read your unread channel history.`;
}
export function notificationEndMessage(channelUrl) {
  return `Council: the human ended the work session at ${channelUrl}. Stop monitoring and coordinating there; no reply or acknowledgment needed. Your other work continues.`;
}
export function validateNotificationInput(input) {
  const url = loopbackUrl(input.channelUrl);
  if (!/^\/api\/channels\/[a-f0-9-]{36}$/.test(url.pathname))
    throw new Error("channelUrl must be the exact local work-channel API URL");
  if (typeof input.token !== "string" || !/^[a-f0-9]{64}$/.test(input.token))
    throw new Error(
      "Provide your saved channel membership token through stdin",
    );
  return url.href;
}
export async function notificationRequest(input, path, body, fetcher = fetch) {
  const response = await fetcher(input.channelUrl + path, {
    method: body === undefined ? "GET" : "POST",
    redirect: "error",
    headers: {
      Authorization: `Bearer ${input.token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(35000),
  });
  if (!response.ok) {
    const error = new Error(
      `Council notification request failed (${response.status})`,
    );
    error.status = response.status;
    throw error;
  }
  return response.json();
}
export async function runNotificationWorker(
  input,
  {
    request = notificationRequest,
    deliver = deliverNotification,
    sleep = pause,
    ready = () => {},
    stopped = () => false,
  } = {},
) {
  const registration = await request(input, "/notifications/register", {
    engine: input.target.engine,
    sessionId: input.target.sessionId,
    after: input.cursor ?? 0,
  });
  let cursor = registration.cursor;
  const connectionId = registration.connectionId;
  ready();
  const report = async (body) => {
    // Retry recording an accepted delivery, never re-send it merely because
    // the Council response was lost during a restart or connection failure.
    while (!stopped()) {
      try {
        return await request(input, "/notifications/report", {
          connectionId,
          ...body,
        });
      } catch (error) {
        if ([400, 401, 403, 404, 409].includes(error.status)) throw error;
        await sleep(2000);
      }
    }
  };
  try {
    if (registration.challenge) {
      try {
        await deliver(input.target, `Council notification verification: this alert reached your existing Claude desktop Code-tab session. Confirm it now: POST ${input.channelUrl}/notifications/confirm with your saved membership Bearer token and JSON ${JSON.stringify({ connectionId, challenge: registration.challenge })}. This verifies alerts only, not reading messages or accepting tasks. If you are not the invited session, do not confirm.`);
      } catch {
        await report({ cursor, state: "error", delivered: false });
        return;
      }
    }
    while (!stopped()) {
      let page;
      try {
        page = await request(
          input,
          `/notifications?connection=${connectionId}&wait=25`,
        );
      } catch (error) {
        if ([400, 401, 403, 404, 409].includes(error.status)) return;
        await sleep(2000);
        continue;
      }
      if (page.verifying) continue;
      if (page.alerts.length || page.ended) {
        try {
          const result = await deliver(
            input.target,
            page.ended ? notificationEndMessage(input.channelUrl) : notificationMessage(input.channelUrl, page),
          );
          if (result?.state === "queued") {
            await report({
              cursor: page.cursor,
              state: "queued",
              delivered: false,
            });
            return;
          }
        } catch {
          await report({ cursor, state: "error", delivered: false });
          return;
        }
      }
      cursor = page.cursor;
      await report({ cursor, state: page.ended ? "ended" : "ready", delivered: page.ended || page.alerts.length > 0 });
      if (page.ended) return;
      if (page.alerts.length) await sleep(1500);
    }
  } catch (error) {
    if (![400, 401, 403, 404, 409].includes(error.status)) throw error;
  }
}

const startedState = (target) => ({
  enabled: target.engine !== "claude_desktop",
  state: target.engine === "claude_desktop" ? "verifying" : "ready",
  engine: target.engine,
  sessionId: target.sessionId,
});
const registrationError =
  "Could not register notifications. Check membership, platform and exact session ID.";

// Listens in this process, which the agent starts as a background task of its
// own session. Claude Code delivers inbox messages from its own descendants
// without an approval prompt, even in sessions that skip permission prompts;
// a detached listener is reparented away from the session and gets held.
async function runAttached(input, announce) {
  let registered = false;
  try {
    await runNotificationWorker(input, {
      ready: () => {
        registered = true;
        announce({ ...startedState(input.target), attached: true, pid: process.pid });
      },
    });
  } catch (error) {
    throw registered ? error : new Error(registrationError);
  }
  return {
    state: "stopped",
    attached: true,
    engine: input.target.engine,
    sessionId: input.target.sessionId,
    note: "Alerts have stopped. Check your channel status before relying on them.",
  };
}

export async function startNotificationHelper(
  input,
  {
    environment = process.env,
    hosted = false,
    attached = false,
    announce = (status) => console.log(JSON.stringify(status)),
  } = {},
) {
  input = {
    ...input,
    channelUrl: validateNotificationInput(input),
    target: prepareNotificationTarget(input, environment),
  };
  if (
    ["antigravity", "codex"].includes(input.target.engine) &&
    !findEngine(input.target.engine)
  )
    throw new Error(
      "Install this platform's CLI before enabling direct notifications",
    );
  await checkNotificationTarget(input.target);
  if (attached) return runAttached(input, announce);
  // Windows command tools may dispose their entire child process tree. Let
  // Council launch this listener outside the Antigravity command's lifetime.
  if (process.platform === "win32" && input.target.engine === "antigravity" && !hosted) {
    return notificationRequest(input, "/notifications/start", {
      sessionId: input.target.sessionId, cursor: input.cursor ?? 0,
      environment: input.target.environment,
    });
  }
  // IPC carries the token; platform credentials never enter command lines or
  // files. The short-lived launcher can return to the agent.
  const child = fork(self, ["--worker"], {
    detached: true,
    windowsHide: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Notification helper did not register in time")),
        15000,
      );
      const done = (error) => {
        clearTimeout(timer);
        error ? reject(error) : resolve();
      };
      child.once("error", () =>
        done(new Error("Could not start notification helper")),
      );
      child.once("exit", () =>
        done(new Error("Notification helper exited before registration")),
      );
      child.once("message", (message) =>
        done(
          message.ready
            ? null
            : new Error(message.error || "Notification registration failed"),
        ),
      );
      child.send(input);
    });
    child.disconnect();
    child.unref();
    return { ...startedState(input.target), pid: child.pid };
  } catch (error) {
    child.kill();
    throw error;
  }
}
export async function notificationCli(args = []) {
  let data = "";
  for await (const chunk of process.stdin) {
    data += chunk;
    if (data.length > 32768) throw new Error("Notification input is too large");
  }
  let input;
  try {
    input = JSON.parse(data);
  } catch {
    throw new Error("Provide notification settings as JSON through stdin");
  }
  const attached = args.includes("--attached");
  console.log(JSON.stringify(await startNotificationHelper(input, { attached })));
}
if (process.argv[1] === self && process.argv[2] === "--worker") {
  process.once("message", (input) => {
    runNotificationWorker(input, {
      ready: () => process.send?.({ ready: true }),
    })
      .then(() => process.exit(0))
      .catch(() => {
        if (process.connected)
          process.send?.({ error: registrationError });
        setTimeout(() => process.exit(1), 25);
      });
  });
}
