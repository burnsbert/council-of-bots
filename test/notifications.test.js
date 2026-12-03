import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createSocketServer } from "node:net";
import { randomUUID } from "node:crypto";
import { Channels, channelInstructions } from "../src/channels.js";
import { startServer } from "../src/server.js";
import {
  prepareNotificationTarget,
  deliverNotification,
  checkNotificationTarget,
} from "../src/notification-adapters.js";
import { createServer as createHttpServer } from "node:http";
import {
  runNotificationWorker,
  startNotificationHelper,
  notificationMessage,
} from "../src/notification-client.js";
import { alertNotice, readUnread } from "../src/channel-read-link.js";
import { channelNotificationLabel } from "../web/channels.js";

const sessionId = "12345678-1234-1234-1234-123456789abc";

for (const outcome of ["ended", "queued", "error"]) test(`worker sends one terminal notice and exits with ${outcome} status`, async () => {
  let deliveries = 0, reports = 0, polls = 0;
  await runNotificationWorker({
    target: { engine: "antigravity" }, channelUrl: "http://127.0.0.1:1234/api/channels/test",
  }, {
    sleep: async () => {},
    deliver: async (_target, message) => {
      deliveries++;
      assert.match(message, /human ended the work session/);
      assert.match(message, /no reply or acknowledgment needed/);
      assert.doesNotMatch(message, /new activity/);
      if (outcome === "error") throw new Error("unavailable");
      if (outcome === "queued") return { state: "queued" };
    },
    request: async (_input, path, body) => {
      if (path.endsWith("register")) return { connectionId: "test", cursor: 1 };
      if (path.endsWith("report")) {
        assert.equal(body.state, outcome);
        assert.equal(body.delivered, outcome === "ended");
        if (++reports === 1) throw new Error("lost response");
        return { ok: true };
      }
      polls++;
      return { ended: true, cursor: 10, alerts: [], hasMore: false };
    },
  });
  assert.equal(deliveries, 1);
  assert.equal(polls, 1);
  assert.equal(reports, 2);
});
function store(t) {
  const root = mkdtempSync(join(tmpdir(), "council-notifications-"));
  const channels = new Channels(root, {
    identityResolver: { resolve: () => ({}) },
  });
  t.after(() => {
    channels.close();
    rmSync(root, { recursive: true, force: true });
  });
  const c = channels.create({ title: "Alerts" }).channel;
  let joins = 0;
  const add = (name) =>
    channels.join(c.id, {
      invite: channels.channel(c.id).invite,
      engine: "Antigravity CLI",
      name,
      sessionName: joins++ ? randomUUID() : sessionId,
    });
  return { channels, id: c.id, add };
}

test("renames alert both the renamed member and teammates, while polling members receive the same broadcast", (t) => {
  const { channels, id, add } = store(t);
  const alice = add("Alice"), bob = add("Bob"), polling = add("Charlie");
  const registrations = [alice, bob].map((member) => {
    const agent = channels.agent(id, member.self.id);
    return { agent, registration: channels.notifications.register(agent, { engine: "antigravity", sessionId: agent.sessionName }) };
  });
  const humanMessage = channels.message(id, null, { text: "A pending direction" });
  const renamed = channels.rename(id, alice.self.id, "Avery");
  assert.equal(renamed.id, alice.self.id);
  for (const { agent, registration } of registrations) {
    const page = channels.notifications.read(agent, registration.connectionId);
    const event = page.alerts.find((e) => e.type === "agent.renamed");
    assert.equal(event.agentId, alice.self.id);
    assert.equal(event.oldName, "Alice"); assert.equal(event.name, "Avery");
  }
  const history = channels.history(id, channels.agent(id, polling.self.id));
  const event = history.events.find((e) => e.type === "agent.renamed");
  assert.equal(event.recipientId, null); assert.match(event.payload.instruction, /Every agent/);
  assert.equal(channels.auth(id, alice.token).name, "Avery");
  channels.rename(id, alice.self.id, "Avery");
  assert.equal(channels.history(id).events.filter((e) => e.type === "agent.renamed").length, 1);
  assert.equal(channels.history(id).events.find((e) => e.id === humanMessage.id).seenBy.length, 0);
  // Reading through the link is a real read, unlike the helper's polling.
  for (const { agent } of registrations)
    assert.match(readUnread(channels, channels.agent(id, agent.id), "http://127.0.0.1:1"),
      agent.id === alice.self.id ? /Alice is now Avery \(that's you: use your new name\)/ : /Alice is now Avery\n/);
  assert.equal(channels.history(id).events.find((e) => e.id === humanMessage.id).seenBy.length, 2);
  assert.throws(() => channels.rename(id, alice.self.id, "Bob"), (e) => e.status === 409);
  const other = channels.create({ title: "Other channel" }).channel.id;
  assert.equal(channels.history(other).events.some((e) => e.type === "agent.renamed"), false);
});

test("the read link shows each rename in order", (t) => {
  const { channels, id, add } = store(t);
  const alice = add("Alice"), bob = add("Bob");
  channels.rename(id, alice.self.id, "Avery");
  channels.rename(id, alice.self.id, "Alexis");
  assert.match(readUnread(channels, channels.agent(id, bob.self.id), "http://127.0.0.1:1"), /Alice is now Avery\n#\d+ Avery is now Alexis\n/);
});
test("alerts target only incoming broadcasts and own DMs without read receipts", (t) => {
  const { channels, id, add } = store(t);
  const alice = add("Alice"),
    bob = add("Bob");
  const agent = channels.agent(id, alice.self.id);
  const reg = channels.notifications.register(agent, {
    engine: "antigravity",
    sessionId,
  });
  const broadcast = channels.message(id, null, { text: "Review this" });
  channels.message(id, channels.agent(id, bob.self.id), {
    text: "Visible to Alice",
    to: "Alice",
  });
  channels.message(id, null, { text: "Not for Alice", to: "Bob" });
  channels.message(id, agent, { text: "My own update" });
  const page = channels.notifications.read(agent, reg.connectionId);
  assert.equal(page.alerts.length, 2);
  assert.equal(page.alerts[0].id, broadcast.id);
  assert.deepEqual(Object.keys(page.alerts[0]), ["id"]);
  assert.equal(
    channels.history(id, null).events.filter((e) => e.type === "message.seen")
      .length,
    0,
  );
  channels.notifications.report(agent, {
    ...reg,
    cursor: page.cursor,
    delivered: true,
  });
  assert.equal(
    channels.notifications.read(agent, reg.connectionId).alerts.length,
    0,
  );
  assert.equal(channels.notifications.status(agent).state, "ready");
  assert.ok(channels.notifications.status(agent).deliveredAt);
  assert.equal(
    channelNotificationLabel(channels.publicAgent(agent)),
    "Direct alerts connected",
  );
});
test("helper replacement, session changes, archive and invalid cursors stop delivery", (t) => {
  const { channels, id, add } = store(t);
  const alice = add("Alice"),
    agent = channels.agent(id, alice.self.id);
  const one = channels.notifications.register(agent, {
    engine: "antigravity",
    sessionId,
  });
  const two = channels.notifications.register(agent, {
    engine: "antigravity",
    sessionId,
  });
  assert.throws(
    () => channels.notifications.read(agent, one.connectionId),
    /replaced/,
  );
  assert.throws(
    () => channels.notifications.report(agent, { ...two, cursor: 1e12 }),
    /cursor/,
  );
  assert.throws(
    () =>
      channels.notifications.register(agent, { engine: "codex", sessionId }),
    /platform/,
  );
  assert.throws(
    () =>
      channels.notifications.register(agent, {
        engine: "antigravity",
        sessionId: "wrong",
      }),
    /differs/,
  );
  channels.updateIdentity(id, agent.id, { sessionName: "another-session" });
  assert.throws(
    () =>
      channels.notifications.read(
        channels.agent(id, agent.id),
        two.connectionId,
      ),
    /changed/,
  );
  channels.updateIdentity(id, agent.id, { sessionName: sessionId });
  channels.run("UPDATE channels SET archived=1 WHERE id=?", id);
  assert.throws(
    () => channels.notifications.read(agent, two.connectionId),
    /archived/,
  );
});
test("messages arriving between history read and helper registration are retained", (t) => {
  const { channels, id, add } = store(t);
  const alice = add("Alice"),
    agent = channels.agent(id, alice.self.id);
  const cursor = channels.history(id, agent).cursor;
  const incoming = channels.message(id, null, { text: "Arrived during setup" });
  const reg = channels.notifications.register(agent, {
    engine: "antigravity",
    sessionId,
    after: cursor,
  });
  assert.deepEqual(
    channels.notifications.read(agent, reg.connectionId).alerts,
    [{ id: incoming.id }],
  );
});
test("Antigravity uses the exact session environment and shell-free argument delivery", async () => {
  const environment = {
    ANTIGRAVITY_CONVERSATION_ID: sessionId,
    ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:9988",
    ANTIGRAVITY_CSRF_TOKEN: "test-only-secret",
    UNRELATED_SECRET: "must not copy",
  };
  const target = prepareNotificationTarget(
    { engine: "antigravity" },
    environment,
  );
  assert.equal(target.sessionId, sessionId);
  assert.equal(target.environment.UNRELATED_SECRET, undefined);
  assert.throws(
    () =>
      prepareNotificationTarget(
        { engine: "antigravity", sessionId: "other" },
        environment,
      ),
    /does not match/,
  );
  assert.throws(
    () =>
      prepareNotificationTarget(
        { engine: "antigravity" },
        { ...environment, ANTIGRAVITY_LS_ADDRESS: "example.com:80" },
      ),
    /local HTTP/,
  );
  const calls = [];
  const message = 'Unicode \u2014 $() `literal` "quoted"';
  await deliverNotification(target, message, {
    locate: () => ({ command: "native-executable", args: [] }),
    execute: async (...args) => calls.push(args),
  });
  assert.deepEqual(calls[0][1], [
    "agentapi",
    "send-message",
    "--title=Council work channel",
    sessionId,
    message,
  ]);
  assert.equal(calls[0][2].env.ANTIGRAVITY_CSRF_TOKEN, "test-only-secret");
});
test("Codex queues on the exact thread and reports wake failure without a second send", async () => {
  const target = prepareNotificationTarget(
    { engine: "Codex" },
    { CODEX_THREAD_ID: sessionId },
  );
  assert.equal(target.sessionId, sessionId);
  assert.throws(
    () =>
      prepareNotificationTarget(
        { engine: "codex", sessionId: "different" },
        { CODEX_THREAD_ID: sessionId },
      ),
    /does not match/,
  );
  let sends = 0;
  const result = await deliverNotification(target, "Check the channel", {
    locate: () => ({ command: "codex", args: [] }),
    execute: async (_command, args) => {
      sends++;
      assert.deepEqual(args, [
        "queue",
        "--thread",
        sessionId,
        "--message",
        "Check the channel",
        "--resume",
      ]);
      return { stderr: "Warning: failed to resume thread" };
    },
  });
  assert.equal(sends, 1);
  assert.equal(result.state, "queued");
});
test("Claude adapter authenticates its own inbox and frames Unicode messages as NDJSON", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-claude-socket-"));
  const socket =
    process.platform === "win32"
      ? `\\\\.\\pipe\\council-test-${randomUUID()}`
      : join(root, "inbox.sock");
  let resolveFrames;
  const frames = new Promise((resolve) => {
    resolveFrames = resolve;
  });
  const server = createSocketServer((client) => {
    let text = "";
    client.setEncoding("utf8");
    client.on("data", (value) => {
      text += value;
    });
    client.on("end", () =>
      resolveFrames(text.trim().split("\n").map(JSON.parse)),
    );
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });
  const target = prepareNotificationTarget(
    { engine: "Claude Code", sessionId },
    {
      CLAUDE_CODE_MESSAGING_SOCKET: socket,
      CLAUDE_CODE_MESSAGING_TOKEN: "fixture-token",
    },
  );
  await deliverNotification(target, "Check the channel\n\u00e9");
  assert.deepEqual(await frames, [
    { type: "auth", token: "fixture-token" },
    {
      type: "user",
      message: { role: "user", content: "Check the channel\n\u00e9" },
    },
  ]);
  assert.throws(
    () => prepareNotificationTarget({ engine: "claude", sessionId }, {}),
    /inbox socket/,
  );
});
for (const engine of ["opencode", "opencode2"])
  test(`${engine} uses the supplied owning server and preserves session model settings`, async (t) => {
    const requests = [];
    const nativeId = "ses_exact_existing_session";
    const server = createHttpServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      requests.push({
        url: req.url,
        method: req.method,
        authorization: req.headers.authorization,
        body: body && JSON.parse(body),
      });
      res.setHeader("Content-Type", "application/json");
      if (req.method === "GET")
        res.end(
          JSON.stringify(
            engine === "opencode2"
              ? { data: { id: nativeId } }
              : { id: nativeId },
          ),
        );
      else if (engine === "opencode") {
        res.statusCode = 204;
        res.end();
      } else
        res.end(
          JSON.stringify({ data: { sessionID: nativeId, type: "synthetic" } }),
        );
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const input = {
      engine,
      sessionId: nativeId,
      serverUrl: `http://127.0.0.1:${server.address().port}`,
      directory: process.cwd(),
    };
    const target = prepareNotificationTarget(input, {
      OPENCODE_SERVER_PASSWORD: "fixture-password",
    });
    await checkNotificationTarget(target);
    await deliverNotification(target, "Read new work-channel messages");
    assert.equal(requests.length, 2);
    assert.equal(
      requests[1].authorization,
      `Basic ${Buffer.from("opencode:fixture-password").toString("base64")}`,
    );
    assert.match(
      requests[1].url,
      engine === "opencode"
        ? /^\/session\/ses_exact_existing_session\/prompt_async\?directory=/
        : /^\/api\/session\/ses_exact_existing_session\/synthetic$/,
    );
    assert.deepEqual(
      requests[1].body,
      engine === "opencode"
        ? { parts: [{ type: "text", text: "Read new work-channel messages" }] }
        : {
            text: "Read new work-channel messages",
            description: "Council work-channel alert",
            delivery: "queue",
            resume: true,
          },
    );
    assert.throws(
      () =>
        prepareNotificationTarget(
          { ...input, serverUrl: "http://example.com:1234" },
          {},
        ),
      /local HTTP/,
    );
    await assert.rejects(
      checkNotificationTarget({ ...target, sessionId: "ses_wrong_session" }),
      /did not identify/,
    );
  });
test("worker retries delivery reports after network failure without delivering twice", async () => {
  let delivered = 0,
    reports = 0,
    stopped = false;
  await runNotificationWorker(
    {
      channelUrl: "http://127.0.0.1:1234/api/channels/test",
      target: { engine: "antigravity" },
    },
    {
      stopped: () => stopped,
      sleep: async () => {},
      ready: () => {},
      deliver: async () => {
        delivered++;
      },
      request: async (_input, path, body) => {
        if (path.endsWith("register"))
          return { cursor: 0, connectionId: "connection" };
        if (path.endsWith("report")) {
          assert.equal(body.cursor, 5);
          if (++reports === 1) throw new Error("connection dropped");
          stopped = true;
          return { ok: true };
        }
        return { cursor: 5, alerts: [{ id: 5 }], hasMore: false };
      },
    },
  );
  assert.equal(delivered, 1);
  assert.equal(reports, 2);
});
test("native delivery failure preserves the unread notification cursor", async () => {
  const reports = [];
  await runNotificationWorker(
    { target: {} },
    {
      sleep: async () => {},
      deliver: async () => {
        throw new Error("native failure with private details");
      },
      request: async (_input, path, body) => {
        if (path.endsWith("register"))
          return { cursor: 4, connectionId: "connection" };
        if (path.endsWith("report")) {
          reports.push(body);
          return { ok: true };
        }
        return { cursor: 9, alerts: [{ id: 9 }] };
      },
    },
  );
  assert.deepEqual(reports, [
    { connectionId: "connection", cursor: 4, state: "error", delivered: false },
  ]);
});
test("work-channel invitation describes direct-alert rollout and fallback expectations", (t) => {
  const { channels, id } = store(t);
  const instructions = channelInstructions(
    channels.channel(id),
    "http://127.0.0.1:1234",
  );
  assert.match(
    instructions,
    /Available adapters: Codex, Claude Code, Claude desktop \(Code tab\), Antigravity CLI, OpenCode v1 and OpenCode v2/,
  );
  assert.match(instructions, /Other platforms/);
  assert.match(
    instructions,
    /idle session without a working alert helper will not wake/,
  );
  assert.match(instructions, /notifications/);
  assert.match(instructions, /not as command-line arguments or a project file/);
});
test("HTTP helper polls are authenticated, passive, and survive a Council restart", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-alert-http-"));
  let app = await startServer({
    root,
    port: 0,
    personasDir: join(root, "personas"),
  });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const c = app.channels.create({ title: "Notifications" }).channel;
  const member = app.channels.join(c.id, {
    invite: app.channels.channel(c.id).invite,
    name: "Alice",
    engine: "Antigravity",
    sessionName: sessionId,
  });
  const call = async (suffix, body, token = member.token) => {
    const response = await fetch(app.url + `/api/channels/${c.id}` + suffix, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json() };
  };
  assert.equal(
    (
      await call(
        "/notifications/register",
        { engine: "antigravity", sessionId },
        app.control,
      )
    ).status,
    403,
  );
  const reg = await call("/notifications/register", {
    engine: "antigravity",
    sessionId,
  });
  assert.equal(reg.status, 200);
  const alertPath = `/notifications?connection=${reg.data.connectionId}&wait=1`;
  const pending = call(alertPath);
  await new Promise((r) => setTimeout(r, 30));
  app.channels.message(c.id, null, { text: "Wake up" });
  const page = await pending;
  assert.equal(page.data.alerts.length, 1);
  assert.equal(
    app.channels
      .history(c.id, null)
      .events.filter((e) => e.type === "message.seen").length,
    0,
  );
  await call("/notifications/report", {
    connectionId: reg.data.connectionId,
    cursor: page.data.cursor,
    delivered: true,
  });
  await app.close();
  app = await startServer({
    root,
    port: 0,
    personasDir: join(root, "personas"),
  });
  assert.equal((await call(alertPath.replace("wait=1", "wait=0"))).status, 200);
  const invite = await call("/invite", undefined, app.control);
  assert.match(
    invite.data.prompt,
    /Choose the platform running this session/,
  );
  app.channels.leave(c.id, member.self.id);
  assert.equal((await call(alertPath)).status, 401);
});
for (const ending of [false, true]) test(`background helper registers over IPC and exits on ${ending ? "session end with a final notice" : "removal"}`, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-helper-e2e-"));
  const app = await startServer({
    root,
    port: 0,
    personasDir: join(root, "personas"),
  });
  const received = [];
  const nativeId = "ses_fixture_live_session";
  const native = createHttpServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    res.setHeader("Content-Type", "application/json");
    if (req.method === "GET")
      res.end(JSON.stringify({ data: { id: nativeId } }));
    else {
      received.push(JSON.parse(body));
      res.end(JSON.stringify({ data: { sessionID: nativeId } }));
    }
  });
  await new Promise((resolve) => native.listen(0, "127.0.0.1", resolve));
  let pid;
  t.after(async () => {
    if (pid) {
      try {
        process.kill(pid);
      } catch {}
    }
    await app.close();
    await new Promise((resolve) => native.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });
  const c = app.channels.create({ title: "Worker test" }).channel;
  const member = app.channels.join(c.id, {
    invite: app.channels.channel(c.id).invite,
    engine: "OpenCode v2",
    sessionName: nativeId,
  });
  const result = await startNotificationHelper({
    channelUrl: `${app.url}/api/channels/${c.id}`,
    token: member.token,
    engine: "opencode2",
    sessionId: nativeId,
    serverUrl: `http://127.0.0.1:${native.address().port}`,
  });
  pid = result.pid;
  assert.equal(result.enabled, true);
  app.channels.message(c.id, null, { text: "A human direction", key: "one" });
  app.channels.message(c.id, null, { text: "A human direction", key: "one" });
  const until = async (check) => {
    for (let i = 0; i < 100; i++) {
      if (check()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.fail("Timed out waiting for helper");
  };
  await until(() => received.length > 0);
  assert.equal(received.length, 1);
  assert.match(received[0].text, /^Council: new activity in "Worker test" \(#\d+\)\. Read it: curl(\.exe)? -sS http:\/\/127\.0\.0\.1:\d+\/r\/[\w-]{16}$/);
  assert.ok(!JSON.stringify(received).includes(member.token));
  assert.equal(
    app.channels
      .history(c.id, null)
      .events.filter((e) => e.type === "message.seen").length,
    0,
  );
  if (ending) await app.channelSessions.end(c.id);
  else app.channels.leave(c.id, member.self.id);
  await until(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  });
  assert.equal(received.length, ending ? 2 : 1);
  if (ending) {
    assert.match(received[1].text, /human ended the work session/);
    assert.equal(app.channels.publicAgent(app.channels.agent(c.id, member.self.id)).notification.state, "ended");
  }
  pid = null;
});


test("an alert is one line with the agent's read link and nothing else to parse", () => {
  const url = "http://127.0.0.1:4317/r/abcdefghijklmnop";
  assert.equal(alertNotice("Ship v2", 554, url, "darwin"), 'Council: new activity in "Ship v2" (#554). Read it: curl -sS http://127.0.0.1:4317/r/abcdefghijklmnop');
  assert.equal(alertNotice("Ship v2", 554, url, "win32"), 'Council: new activity in "Ship v2" (#554). Read it: curl.exe -sS http://127.0.0.1:4317/r/abcdefghijklmnop');
  const long = alertNotice("x".repeat(200), 554, url, "linux");
  assert.match(long, /"x{77}\.\.\."/);
  assert.ok(long.length < 180);
  assert.equal(notificationMessage("http://127.0.0.1:4317/api/channels/example", { notice: "Council: the alert" }), "Council: the alert");
  assert.match(notificationMessage("http://127.0.0.1:4317/api/channels/example", {}), /new activity in work channel http:\/\/127\.0\.0\.1:4317\/api\/channels\/example/);
});
