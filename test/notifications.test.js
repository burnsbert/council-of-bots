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
import { mentionsName } from "../src/channel-notifications.js";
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

test("mentionsName matches whole-word case-insensitive mentions without substring false positives", () => {
  assert.equal(mentionsName("Hey Carol, can you check COB-7?", "Carol"), true);
  assert.equal(mentionsName("@carol please review", "Carol"), true);
  assert.equal(mentionsName("CAROL: looks good!", "Carol"), true);
  assert.equal(mentionsName("Checking with Carol.", "Carol"), true);
  assert.equal(mentionsName("Carolinian architecture", "Carol"), false);
  assert.equal(mentionsName("recarol", "Carol"), false);
  assert.equal(mentionsName("my_carol_var", "Carol"), false);
  assert.equal(mentionsName("", "Carol"), false);
  assert.equal(mentionsName("hello", ""), false);
});

test("relevance-filtered wakes keep non-lead workers quiet on unrelated peer/task chatter while keeping full history readable", (t) => {
  const { channels, id, add } = store(t);
  const leadJoin = add("Lead");
  const bobJoin = add("Bob");
  const carolJoin = add("Carol");
  const daveJoin = add("Dave");
  channels.orchestrator(id, leadJoin.self.id);
  const me = (join) => channels.agent(id, join.self.id);
  const regs = new Map();
  for (const j of [leadJoin, bobJoin, carolJoin, daveJoin]) {
    const a = me(j);
    const latest = channels.history(id).cursor;
    const reg = channels.notifications.register(a, { engine: "antigravity", sessionId: a.sessionName, after: latest });
    regs.set(j.self.id, reg);
  }
  const catchUpAll = () => {
    const latest = channels.history(id).cursor;
    for (const j of [leadJoin, bobJoin, carolJoin, daveJoin]) {
      channels.recordRead(id, j.self.id, { cursor: latest, hasMore: false });
    }
  };
  const pollAlerts = (j) =>
    channels.notifications.read(me(j), regs.get(j.self.id).connectionId).alerts;

  // 1. Unrelated peer broadcast wakes Lead (Orchestrator) only, not Carol or Dave.
  catchUpAll();
  const peerMsg = channels.message(id, me(bobJoin), { text: "Finished parsing tests." });
  assert.deepEqual(pollAlerts(leadJoin), [{ id: peerMsg.id }]);
  assert.deepEqual(pollAlerts(carolJoin), []);
  assert.deepEqual(pollAlerts(daveJoin), []);

  // Substring match ("Carolinian") does not wake Carol.
  catchUpAll();
  channels.message(id, me(bobJoin), { text: "Carolinian formatting is done." });
  assert.deepEqual(pollAlerts(carolJoin), []);
  assert.equal(pollAlerts(leadJoin).length, 1);

  // Explicit peer mention wakes Lead and mentioned worker, not Dave.
  catchUpAll();
  const mentionMsg = channels.message(id, me(bobJoin), { text: "Hey @carol, ready for review?" });
  assert.deepEqual(pollAlerts(leadJoin), [{ id: mentionMsg.id }]);
  assert.deepEqual(pollAlerts(carolJoin), [{ id: mentionMsg.id }]);
  assert.deepEqual(pollAlerts(daveJoin), []);

  // Human broadcast and Orchestrator broadcast wake all active workers.
  catchUpAll();
  const humanMsg = channels.message(id, null, { text: "Priority change" });
  assert.deepEqual(pollAlerts(leadJoin), [{ id: humanMsg.id }]);
  assert.deepEqual(pollAlerts(bobJoin), [{ id: humanMsg.id }]);
  assert.deepEqual(pollAlerts(carolJoin), [{ id: humanMsg.id }]);

  catchUpAll();
  const leadMsg = channels.message(id, me(leadJoin), { text: "Sync at noon" });
  assert.deepEqual(pollAlerts(leadJoin), []);
  assert.deepEqual(pollAlerts(bobJoin), [{ id: leadMsg.id }]);
  assert.deepEqual(pollAlerts(carolJoin), [{ id: leadMsg.id }]);

  // DM wakes recipient only.
  catchUpAll();
  const dm = channels.message(id, me(bobJoin), { text: "Check my PR", to: "Carol" });
  assert.deepEqual(pollAlerts(carolJoin), [{ id: dm.id }]);
  assert.deepEqual(pollAlerts(leadJoin), []);
  assert.deepEqual(pollAlerts(daveJoin), []);

  // 2. Tasks: assigned/handed-off/reassigned/prior-owner wake only affected workers + Lead.
  catchUpAll();
  const t1 = channels.tasks.create(id, me(leadJoin), { title: "Build parser", assigneeId: bobJoin.self.id });
  assert.equal(pollAlerts(bobJoin).length, 1);
  assert.deepEqual(pollAlerts(carolJoin), []);
  assert.deepEqual(pollAlerts(daveJoin), []);

  catchUpAll();
  const t1v2 = channels.tasks.update(id, t1.id, me(bobJoin), { version: t1.version, action: "accept" });
  const t1v3 = channels.tasks.update(id, t1.id, me(bobJoin), { version: t1v2.version, action: "edit", description: "Added edge cases" });
  channels.tasks.update(id, t1.id, me(bobJoin), { version: t1v3.version, action: "complete", evidence: "Tests pass", delivery: "committed" });
  assert.equal(pollAlerts(leadJoin).length, 3);
  assert.deepEqual(pollAlerts(carolJoin), []);
  assert.deepEqual(pollAlerts(daveJoin), []);
  // Full history remains readable by Carol despite having zero alerts!
  const carolHistory = channels.history(id, me(carolJoin), 0, 500);
  assert.ok(carolHistory.events.some((e) => e.id === peerMsg.id));
  assert.ok(carolHistory.events.some((e) => e.type === "task.complete" && e.payload.task.id === t1.id));

  // Handoff + accept_handoff wakes recipient on handoff and prior owner on accept.
  catchUpAll();
  const t2 = channels.tasks.create(id, me(leadJoin), { title: "Migrate schema", assigneeId: bobJoin.self.id });
  const t2v2 = channels.tasks.update(id, t2.id, me(bobJoin), { version: t2.version, action: "accept" });
  catchUpAll();
  const t2v3 = channels.tasks.update(id, t2.id, me(bobJoin), { version: t2v2.version, action: "handoff", to: carolJoin.self.id, note: "Over to Carol" });
  assert.equal(pollAlerts(leadJoin).length, 1);
  assert.equal(pollAlerts(carolJoin).length, 1);
  assert.deepEqual(pollAlerts(daveJoin), []);

  catchUpAll();
  channels.tasks.update(id, t2.id, me(carolJoin), { version: t2v3.version, action: "accept_handoff" });
  assert.equal(pollAlerts(leadJoin).length, 1);
  assert.equal(pollAlerts(bobJoin).length, 1, "prior owner wakes when handoff is accepted");
  assert.deepEqual(pollAlerts(daveJoin), []);

  // Reassignment wakes BOTH prior owner and new assignee, not unrelated Dave.
  catchUpAll();
  const t3 = channels.tasks.create(id, me(leadJoin), { title: "Audit logs", assigneeId: bobJoin.self.id });
  catchUpAll();
  channels.tasks.update(id, t3.id, me(leadJoin), { version: t3.version, action: "assign", assigneeId: carolJoin.self.id, note: "Rebalancing" });
  assert.equal(pollAlerts(bobJoin).length, 1, "prior owner wakes on reassignment");
  assert.equal(pollAlerts(carolJoin).length, 1, "new assignee wakes on reassignment");
  assert.deepEqual(pollAlerts(daveJoin), []);

  // Cancel handoff wakes both owner and prior handoff target.
  catchUpAll();
  const t4 = channels.tasks.create(id, me(leadJoin), { title: "Tune cache", assigneeId: bobJoin.self.id });
  const t4v2 = channels.tasks.update(id, t4.id, me(bobJoin), { version: t4.version, action: "accept" });
  const t4v3 = channels.tasks.update(id, t4.id, me(bobJoin), { version: t4v2.version, action: "handoff", to: carolJoin.self.id, note: "Can you take?" });
  catchUpAll();
  channels.tasks.update(id, t4.id, me(leadJoin), { version: t4v3.version, action: "cancel_handoff", note: "Keep with Bob" });
  assert.equal(pollAlerts(bobJoin).length, 1);
  assert.equal(pollAlerts(carolJoin).length, 1, "former handoff target wakes on cancel_handoff");
  assert.deepEqual(pollAlerts(daveJoin), []);

  // 3. Decisions with active Orchestrator: pending proposals wake Lead only; active/revised/retired wake workers.
  catchUpAll();
  const prop = channels.decisions.create(id, me(bobJoin), { kind: "agreement", title: "Formatter", text: "Use prettier.", reason: "Consistency" });
  assert.equal(pollAlerts(leadJoin).length, 1);
  assert.deepEqual(pollAlerts(carolJoin), []);
  assert.deepEqual(pollAlerts(daveJoin), []);

  catchUpAll();
  const activeDec = channels.decisions.update(id, prop.id, me(leadJoin), { version: prop.version, action: "agree" });
  assert.equal(activeDec.status, "active");
  assert.equal(pollAlerts(bobJoin).length, 1);
  assert.equal(pollAlerts(carolJoin).length, 1);
  assert.equal(pollAlerts(daveJoin).length, 1);

  // Human decree + petition + decline_petition wakes petitioner and Lead, not unrelated Carol.
  catchUpAll();
  const decree = channels.decisions.create(id, null, { kind: "decree", title: "Branch", text: "Use main.", reason: "Policy" });
  assert.equal(pollAlerts(bobJoin).length, 1);
  assert.equal(pollAlerts(carolJoin).length, 1);

  catchUpAll();
  const petitioned = channels.decisions.update(id, decree.id, me(bobJoin), { version: decree.version, action: "petition", title: "Branch", text: "Use dev.", reason: "Safer" });
  assert.equal(pollAlerts(leadJoin).length, 1);
  assert.deepEqual(pollAlerts(carolJoin), []);

  catchUpAll();
  channels.decisions.update(id, decree.id, null, { version: petitioned.version, action: "decline_petition", petitionId: petitioned.petitions[0].id, reason: "Stay on main" });
  assert.equal(pollAlerts(leadJoin).length, 1);
  assert.equal(pollAlerts(bobJoin).length, 1, "petitioner wakes when petition is declined");
  assert.deepEqual(pollAlerts(carolJoin), []);

  // 4. Questions, countermands, and summary.refresh_requested.
  catchUpAll();
  channels.event(id, "question.created", {
    question: { id: "Q-1", status: "unanswered", askedBy: bobJoin.self.id, blocksTaskIds: [t4.id] },
    actorId: bobJoin.self.id,
  }, bobJoin.self.id, null);
  assert.equal(pollAlerts(leadJoin).length, 1);
  assert.deepEqual(pollAlerts(carolJoin), [], "unrelated worker does not wake on Bob's question");

  catchUpAll();
  channels.event(id, "question.created", {
    question: { id: "Q-2", status: "unanswered", askedBy: bobJoin.self.id, blocksTaskIds: [t3.id] },
    actorId: bobJoin.self.id,
  }, bobJoin.self.id, null);
  assert.equal(pollAlerts(leadJoin).length, 1);
  assert.equal(pollAlerts(carolJoin).length, 1, "worker owning blocked task wakes");
  assert.deepEqual(pollAlerts(daveJoin), []);

  catchUpAll();
  channels.event(id, "question.answered", {
    question: { id: "Q-1", status: "human_answered", askedBy: bobJoin.self.id, blocksTaskIds: [t4.id] },
    actorId: "human",
  }, "human", null);
  assert.equal(pollAlerts(leadJoin).length, 1);
  assert.equal(pollAlerts(bobJoin).length, 1);
  assert.deepEqual(pollAlerts(carolJoin), []);

  catchUpAll();
  channels.event(id, "question.countermanded", {
    question: { id: "Q-1", status: "human_answered", askedBy: bobJoin.self.id, blocksTaskIds: [t4.id] },
    actorId: "human",
  }, "human", null);
  assert.equal(pollAlerts(leadJoin).length, 1);
  assert.equal(pollAlerts(bobJoin).length, 1);
  assert.equal(pollAlerts(carolJoin).length, 1, "countermand wakes all active workers");

  // summary.refresh_requested wakes Lead only (both targeted and broadcast).
  catchUpAll();
  channels.event(id, "summary.refresh_requested", { reason: "scheduled" }, null, leadJoin.self.id);
  assert.equal(pollAlerts(leadJoin).length, 1, "team lead wakes on summary.refresh_requested");
  assert.deepEqual(pollAlerts(bobJoin), []);
  assert.deepEqual(pollAlerts(carolJoin), []);

  catchUpAll();
  channels.event(id, "summary.refresh_requested", { reason: "broadcast-check" }, null, null);
  assert.equal(pollAlerts(leadJoin).length, 1);
  assert.deepEqual(pollAlerts(bobJoin), [], "non-lead never wakes on summary.refresh_requested even without recipientId");
  assert.deepEqual(pollAlerts(carolJoin), []);

  // 5. Starvation guard: relevant DM after >200 irrelevant peer broadcasts still wakes Carol.
  catchUpAll();
  for (let i = 0; i < 210; i++) {
    channels.message(id, me(bobJoin), { text: `Unrelated log line ${i}` });
  }
  const lateDm = channels.message(id, me(bobJoin), { text: "Carol urgent", to: "Carol" });
  const carolLate = pollAlerts(carolJoin);
  assert.deepEqual(carolLate, [{ id: lateDm.id }]);
});

test("without an orchestrator, agreement proposals wake non-lead workers needing to vote, not intermediate non-settling agrees", (t) => {
  const { channels, id, add } = store(t);
  // Alice is oldest -> interim team lead; Bob, Carol, Dave are non-lead workers (needed = ceil(3/2) = 2).
  const alice = add("Alice"), bob = add("Bob"), carol = add("Carol"), dave = add("Dave");
  const me = (j) => channels.agent(id, j.self.id);
  const regs = new Map();
  for (const j of [alice, bob, carol, dave]) {
    const a = me(j);
    const latest = channels.history(id).cursor;
    regs.set(j.self.id, channels.notifications.register(a, { engine: "antigravity", sessionId: a.sessionName, after: latest }));
  }
  const catchUpAll = () => {
    const latest = channels.history(id).cursor;
    for (const j of [alice, bob, carol, dave]) channels.recordRead(id, j.self.id, { cursor: latest, hasMore: false });
  };
  const pollAlerts = (j) => channels.notifications.read(me(j), regs.get(j.self.id).connectionId).alerts;

  // Proposal by Bob needs lead approval + 2 non-lead votes -> wakes Alice, Carol, Dave.
  catchUpAll();
  const d1 = channels.decisions.create(id, me(bob), { kind: "agreement", title: "Lint", text: "Enable lint.", reason: "Quality" });
  assert.equal(d1.status, "proposed");
  assert.equal(pollAlerts(alice).length, 1);
  assert.equal(pollAlerts(carol).length, 1);
  assert.equal(pollAlerts(dave).length, 1);

  // Bob agrees (1 supporter, still needs Alice + 1 more) -> wakes lead Alice, does not re-spam Carol or Dave.
  catchUpAll();
  const d2 = channels.decisions.update(id, d1.id, me(bob), { version: d1.version, action: "agree" });
  assert.equal(d2.status, "proposed");
  assert.equal(pollAlerts(alice).length, 1);
  assert.deepEqual(pollAlerts(carol), []);
  assert.deepEqual(pollAlerts(dave), []);

  // Alice approves (leadApproved=true, still needs 1 more non-lead supporter) -> does not spam before settling.
  catchUpAll();
  const d3 = channels.decisions.update(id, d1.id, me(alice), { version: d2.version, action: "agree" });
  assert.equal(d3.status, "proposed");
  assert.deepEqual(pollAlerts(dave), []);

  // Carol agrees -> settles into active -> wakes Alice, Bob, and Dave!
  catchUpAll();
  const d4 = channels.decisions.update(id, d1.id, me(carol), { version: d3.version, action: "agree" });
  assert.equal(d4.status, "active");
  assert.equal(pollAlerts(alice).length, 1);
  assert.equal(pollAlerts(bob).length, 1);
  assert.equal(pollAlerts(dave).length, 1);

  // Promoting an orchestrator emits channel.orchestrator and wakes workers.
  catchUpAll();
  channels.orchestrator(id, alice.self.id);
  assert.ok(pollAlerts(bob).length >= 1);
  assert.ok(pollAlerts(carol).length >= 1);
});

test("HTTP long-poll notifications stay quiet on irrelevant peer activity and wake immediately on relevant events", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-longpoll-relevance-"));
  const app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const c = app.channels.create({ title: "Quiet poll" }).channel;
  const joinMember = (name) => app.channels.join(c.id, {
    invite: app.channels.channel(c.id).invite,
    engine: "antigravity",
    name,
    sessionName: randomUUID(),
  });
  const lead = joinMember("Lead"), bob = joinMember("Bob"), carol = joinMember("Carol");
  app.channels.orchestrator(c.id, lead.self.id);
  const latest = app.channels.history(c.id).cursor;
  const reg = app.channels.notifications.register(app.channels.agent(c.id, carol.self.id), {
    engine: "antigravity",
    sessionId: carol.self.sessionName,
    after: latest,
  });
  // Start a 5-second long poll for Carol.
  let settled = false;
  const pollPromise = fetch(
    `${app.url}/api/channels/${c.id}/notifications?connection=${reg.connectionId}&wait=5`,
    { headers: { Authorization: `Bearer ${carol.token}` } },
  ).then(async (r) => {
    settled = true;
    return r.json();
  });
  // Give the long-poll handler time to register its event listener.
  await new Promise((r) => setTimeout(r, 80));
  // Post an unrelated broadcast + unrelated task by Bob: Carol's long poll must stay asleep.
  app.channels.message(c.id, app.channels.agent(c.id, bob.self.id), { text: "Working on unrelated file." });
  app.channels.tasks.create(c.id, app.channels.agent(c.id, bob.self.id), { title: "Bob's task", assigneeId: bob.self.id });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(settled, false, "irrelevant peer activity must not wake Carol's long poll");
  // Now send a DM to Carol: long poll wakes promptly with that alert.
  const dm = app.channels.message(c.id, app.channels.agent(c.id, bob.self.id), { text: "Need your input", to: "Carol" });
  const page = await pollPromise;
  assert.deepEqual(page.alerts, [{ id: dm.id }]);
});

test("notification scan watermark keeps repeated idle polls bounded without advancing readThrough, and resets on reconnect rewind or role change", (t) => {
  const { channels, id, add } = store(t);
  const lead = add("Lead"), bob = add("Bob"), carol = add("Carol");
  channels.orchestrator(id, lead.self.id);
  const me = (j) => channels.agent(id, j.self.id);
  const humanEarly = channels.message(id, null, { text: "Early human note" });
  const baseline = channels.history(id).cursor;
  const reg = channels.notifications.register(me(carol), {
    engine: "antigravity",
    sessionId: me(carol).sessionName,
    after: baseline,
  });
  assert.equal(me(carol).readThrough, baseline);

  // Create a long backlog of 220 irrelevant events for Carol.
  for (let i = 0; i < 220; i++) {
    channels.message(id, me(bob), { text: `Peer chatter ${i}` });
  }

  let relevanceChecks = 0;
  const origCheck = channels.notifications.isRelevantEvent.bind(channels.notifications);
  channels.notifications.isRelevantEvent = (...args) => {
    relevanceChecks++;
    return origCheck(...args);
  };

  // First poll scans the 220 irrelevant events, returns 0 alerts, and leaves readThrough & receipts untouched.
  const first = channels.notifications.read(me(carol), reg.connectionId);
  assert.deepEqual(first.alerts, []);
  assert.equal(relevanceChecks, 220);
  assert.equal(me(carol).readThrough, baseline, "alert scan must not advance readThrough");
  assert.equal(channels.history(id).events.find((e) => e.id === humanEarly.id).seenBy.length, 0);

  // Second poll with no new activity does bounded work: zero event scans!
  relevanceChecks = 0;
  const second = channels.notifications.read(me(carol), reg.connectionId);
  assert.deepEqual(second.alerts, []);
  assert.equal(relevanceChecks, 0, "second idle poll must not re-scan ignored backlog");
  assert.equal(me(carol).readThrough, baseline);

  // One new relevant DM causes ONLY that 1 new event to be scanned.
  const dm = channels.message(id, me(bob), { text: "Direct ping", to: "Carol" });
  relevanceChecks = 0;
  const third = channels.notifications.read(me(carol), reg.connectionId);
  assert.deepEqual(third.alerts, [{ id: dm.id }]);
  assert.equal(relevanceChecks, 1, "poll after watermark only inspects new events");
  assert.equal(me(carol).readThrough, baseline);

  // Full history still includes the entire ignored backlog plus the new DM.
  const full = channels.history(id, me(carol), baseline, 500);
  assert.equal(full.events.length, 221);
  assert.equal(full.events.at(-1).id, dm.id);

  // Rewind agents.readThrough (simulating Codex reconnect replay): watermark invalidates and replays humanEarly.
  channels.run("UPDATE agents SET readThrough=? WHERE id=?", humanEarly.id - 1, carol.self.id);
  const replayed = channels.notifications.read(me(carol), reg.connectionId);
  assert.ok(replayed.alerts.some((a) => a.id === humanEarly.id), "reconnect rewind must invalidate scan watermark");

  // Role flip (worker -> orchestrator/team lead): watermark invalidates so unread teammate activity wakes the new lead.
  const latestNow = channels.get("SELECT MAX(id) AS n FROM channel_events WHERE channelId=?", id).n;
  channels.recordRead(id, carol.self.id, { cursor: latestNow, hasMore: false });
  const peerAfter = channels.message(id, me(bob), { text: "Teammate update during build" });
  assert.deepEqual(channels.notifications.read(me(carol), reg.connectionId).alerts, []);
  channels.orchestrator(id, carol.self.id);
  const asLead = channels.notifications.read(me(carol), reg.connectionId);
  assert.ok(asLead.alerts.some((a) => a.id === peerAfter.id), "becoming lead must invalidate worker scan watermark");
});
