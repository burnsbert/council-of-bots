import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startServer } from "../src/server.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { channelIdentityDetails } from "../web/channels.js";
import { engineNames } from "../src/engines.js";

test("human channel menus can rename archived and ended channels without changing identity", async (t) => {
  const f = await fixture(t), id = await f.create(), path = `/api/channels/${id}`;
  const member = await f.joinAgent(id, "Alice");
  assert.equal((await f.call(path + "/rename", { title: "Forbidden" }, member.token)).status, 403);
  assert.equal((await f.call(path + "/rename", { title: " " })).status, 400);
  assert.equal((await f.call(path + "/rename", { title: "x".repeat(161) })).status, 400);
  const invite = f.app.channels.channel(id).invite;
  await f.call(path + "/archive", { archived: true });
  const renamed = await f.call(path + "/rename", { title: "Renamed project" });
  assert.equal(renamed.status, 200); assert.equal(renamed.data.channel.title, "Renamed project");
  assert.equal(f.app.channels.channel(id).invite, invite);
  assert.equal(renamed.data.agents[0].id, member.self.id);
  await f.call(path + "/archive", { archived: false });
  await f.call(path + "/end", {});
  assert.equal((await f.call(path + "/rename", { title: "Completed project" })).status, 200);
  await f.restart();
  assert.equal((await f.call(path)).data.channel.title, "Completed project");
});

test("channel deletion purges related records and saved access, while preserving other channels and project files", async (t) => {
  const f = await fixture(t), id = await f.create(), other = await f.create(), path = `/api/channels/${id}`;
  const member = await f.joinAgent(id, "Alice"), c = f.app.channels;
  const a = c.agent(id, member.self.id), root = c.root;
  const projectPath = join(root, "project-files"), workspace = join(root, "channel-sessions", a.id);
  mkdirSync(projectPath); mkdirSync(workspace, { recursive: true });
  writeFileSync(join(projectPath, "keep.txt"), "User project"); writeFileSync(join(workspace, "owned.txt"), "Managed workspace");
  c.run("UPDATE channels SET projectPath=? WHERE id=?", projectPath, id);
  const message = c.message(id, a, { text: "Retry-tracked message", key: "delete-test" });
  const humanMessage = c.message(id, null, { text: "Direction" });
  c.markSeen(id, a.id, c.history(id, a).events);
  c.tasks.acknowledge(id, a, humanMessage.id, { note: "Understood" });
  c.tasks.create(id, null, { title: "Shared work", assigneeId: a.id });
  c.decisions.create(id, null, { kind: "decree", title: "Direction", text: "Test", reason: "Coverage" });
  c.notifications.register(a, { engine: "codex", sessionId: "12345678-1234-1234-1234-123456789abc", cursor: 0 });
  assert.equal((await f.call(path + "/delete", {}, member.token)).status, 403);
  assert.ok(existsSync(c.access.file(a.id)));
  assert.equal((await f.call(path + "/delete", {})).status, 200);
  for (const table of ["channels", "agents", "channel_events", "channel_tasks", "channel_decisions"])
    assert.equal(c.get(`SELECT COUNT(*) AS n FROM ${table} WHERE ${table === "channels" ? "id" : "channelId"}=?`, id).n, 0);
  assert.equal(c.get("SELECT COUNT(*) AS n FROM channel_requests WHERE eventId=?", message.id).n, 0);
  assert.equal(c.get("SELECT COUNT(*) AS n FROM channel_acknowledgments WHERE eventId=?", humanMessage.id).n, 0);
  assert.equal(c.get("SELECT COUNT(*) AS n FROM message_receipts WHERE readerId=?", a.id).n, 0);
  assert.equal(c.get("SELECT COUNT(*) AS n FROM channel_notifications WHERE agentId=?", a.id).n, 0);
  assert.equal(existsSync(c.access.file(a.id)), false); assert.equal(existsSync(workspace), false);
  assert.equal(existsSync(join(projectPath, "keep.txt")), true);
  assert.equal((await f.call(path)).status, 404);
  assert.equal((await f.call(path + "/messages", { text: "stale" }, member.token)).status, 404);
  assert.equal((await f.call(`/api/channels/${other}`)).status, 200);
  assert.deepEqual(c.all("PRAGMA foreign_key_check"), []);
  await f.restart(); assert.equal((await f.call(path)).status, 404);
});

test("deleting a channel stops its managed runtime before removing its records", async (t) => {
  let stops = 0;
  const f = await fixture(t, {
    catalog: { resolve: async () => ({ engine: { label: "Fixture", executable: {} }, model: { id: "model", efforts: [] } }) },
    sessionFactory: () => ({ start: async () => {}, turn: async () => "[quiet]", stop: async () => { stops++; } }),
  });
  const id = await f.create(), path = `/api/channels/${id}`;
  assert.equal((await f.call(path + "/launch", { engine: "codex", model: "model" })).status, 200);
  assert.equal((await f.call(path + "/delete", {})).status, 200);
  assert.equal(stops, 1); assert.equal((await f.call(path)).status, 404);
});

test("deleting during managed discovery prevents a late launch from recreating the channel", async (t) => {
  let resolve, started = 0;
  const f = await fixture(t, {
    catalog: { resolve: () => new Promise((r) => { resolve = r; }) },
    sessionFactory: () => { started++; throw new Error("Must not start"); },
  });
  const id = await f.create(), path = `/api/channels/${id}`;
  const launch = f.call(path + "/launch", { engine: "codex", model: "model" });
  for (let i = 0; i < 100 && !resolve; i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(resolve);
  assert.equal((await f.call(path + "/delete", {})).status, 200);
  resolve({ engine: { label: "Fixture" }, model: { id: "model" } });
  assert.equal((await launch).status, 404);
  assert.equal(started, 0); assert.equal(f.app.channelSessions.live.size, 0);
});

test("one invitation prompt routes every supported platform ID to tailored instructions", async (t) => {
  const f = await fixture(t), id = await f.create();
  const path = `/api/channels/${id}/invite`;
  const general = await f.call(path);
  assert.equal(general.status, 200);
  assert.equal(general.data.platform, "general");
  assert.deepEqual(general.data.platforms.map((p) => p.id), ["general", ...Object.keys(engineNames).map((id) => id === "cursor" ? "cursor_cli" : id), "claude_desktop", "cursor_ide"]);
  assert.equal(new URL(general.data.url).search, "");
  assert.match(general.data.instructions, /Other platforms/);
  assert.ok(general.data.prompt.includes(`${general.data.url}?platform=PLATFORM_ID`));
  assert.match(general.data.prompt, /not the underlying model provider/);
  assert.match(general.data.prompt, /unlisted or uncertain.*use general/);
  assert.match(general.data.prompt, /Do not submit the placeholder literally/);
  const prompts = new Set();
  for (const { id: platform, urlId, label } of general.data.platforms) {
    assert.ok(general.data.prompt.includes(`- ${urlId}: ${label}`));
    const response = await f.call(path + `?platform=${platform}`);
    assert.equal(response.status, 200);
    const { instructions, prompt, url } = response.data;
    assert.ok(prompt.includes(url));
    const linked = await fetch(url);
    assert.equal(linked.status, 200);
    assert.equal(await linked.text(), instructions);
    const routed = await fetch(`${general.data.url}?platform=${urlId}`);
    assert.equal(routed.status, 200);
    assert.equal(await routed.text(), instructions);
    assert.match(instructions, /channel\.ended/);
    assert.match(instructions, /Never post it in messages or project files/);
    prompts.add(prompt);
    if (platform === "general") continue;
    assert.equal(new URL(url).searchParams.get("platform"), platform);
    assert.ok(prompt.includes(`These instructions are for ${label}`));
    assert.ok(instructions.includes(`"engine":"${platform}"`));
    assert.ok(instructions.includes(`## Platform: ${label}`));
    if (["cursor_cli", "cursor_ide", "grok", "copilot", "vibe"].includes(platform)) {
      assert.match(instructions, /does not currently provide a direct-alert helper/);
      assert.doesNotMatch(instructions, /Available adapter:|CLAUDE_CODE_MESSAGING_SOCKET|CODEX_THREAD_ID/);
    } else {
      assert.ok(instructions.includes(`Available adapter: ${label}`));
      assert.doesNotMatch(instructions, /Available adapters:/);
    }
    if (platform !== "codex") assert.doesNotMatch(instructions, /CODEX_THREAD_ID/);
    if (!["claude", "claude_desktop"].includes(platform)) assert.doesNotMatch(instructions, /CLAUDE_CODE_MESSAGING_SOCKET/);
  }
  assert.equal(prompts.size, general.data.platforms.length);
  assert.equal((await f.call(path + "?platform=unknown")).status, 400);
  assert.equal((await fetch(general.data.url + "?platform=unknown")).status, 400);
  assert.equal((await f.call(path + "?platform=gemini")).status, 400);
});

test("Cursor IDE polling joins independently from Cursor CLI and observes session end", async (t) => {
  const f = await fixture(t), id = await f.create();
  const path = `/api/channels/${id}`;
  const ide = await f.call(path + "/invite?platform=cursor_ide");
  const cli = await f.call(path + "/invite?platform=cursor_cli");
  const legacy = await f.call(path + "/invite?platform=cursor");
  assert.equal(legacy.data.platform, "cursor_cli");
  assert.equal(legacy.data.instructions, cli.data.instructions);
  assert.match(cli.data.instructions, /"engine":"cursor_cli"/);
  assert.match(ide.data.instructions, /"engine":"cursor_ide"/);
  assert.match(ide.data.instructions, /Cursor IDE Agent background terminal \(B tier\)/);
  assert.match(ide.data.instructions, /every 60 seconds/);
  assert.match(ide.data.instructions, /Do not immediately AwaitShell/);
  assert.match(ide.data.instructions, /Cancel the outstanding timer on leave, work-session end/);
  assert.doesNotMatch(ide.data.instructions, /Available adapter:|node .* notifications/);
  assert.equal(Object.hasOwn(engineNames, "cursor_ide"), false);
  const alice = await f.joinAgent(id, "Alice", "cursor_ide");
  const bob = await f.joinAgent(id, "Bob", "cursor_cli");
  const snapshot = await f.call(path, undefined, alice.token);
  assert.equal(snapshot.data.self.engine, "cursor_ide");
  assert.deepEqual(snapshot.data.self.notification, { state: "off", supported: false });
  await f.call(path + "/messages", { text: "Cursor IDE coordination" });
  const page = await f.call(path + "/history", undefined, alice.token);
  assert.ok(page.data.events.some((e) => e.payload.text === "Cursor IDE coordination"));
  assert.equal((await f.call(path, undefined, bob.token)).data.self.engine, "cursor_cli");
  await f.call(path + "/end", {});
  const ended = await f.call(path, undefined, alice.token);
  assert.ok(ended.data.channel.endedAt);
  assert.ok(ended.data.self.endedAt);
  assert.equal((await f.call(path + "/history", undefined, alice.token)).status, 200);
});

test("ending a work session closes memberships, preserves scoped history, and releases restart guard", async (t) => {
  const f = await fixture(t);
  const id = await f.create(), path = `/api/channels/${id}`;
  const alice = await f.joinAgent(id, "Alice", "Antigravity CLI");
  const bob = await f.joinAgent(id, "Bob");
  const removed = await f.joinAgent(id, "Elliot");
  await f.call(path + "/messages", { text: "For Bob only", to: "Bob" });
  await f.call(path + `/agents/${removed.self.id}/remove`, {});
  assert.equal((await f.call(path + "/end", {}, alice.token)).status, 403);
  const reg = await f.call(path + "/notifications/register", {
    engine: "antigravity", sessionId: "12345678-1234-1234-1234-123456789abc",
  }, alice.token);
  assert.equal(reg.status, 200);
  const pollPath = path + `/notifications?connection=${reg.data.connectionId}&wait=25`;
  const pending = f.call(pollPath, undefined, alice.token);
  // Let the request enter the long poll before closing the membership.
  await new Promise((r) => setTimeout(r, 30));
  const ended = await f.call(path + "/end", {});
  assert.equal(ended.status, 200);
  assert.ok(ended.data.channel.endedAt);
  assert.ok(ended.data.agents.every((a) => a.leftAt));
  assert.equal(ended.data.agents.find((a) => a.id === removed.self.id).endedAt, null);
  const notice = await pending;
  assert.equal(notice.status, 200);
  assert.equal(notice.data.ended, true);
  assert.deepEqual(notice.data.alerts, []);
  assert.equal((await f.call("/api/server-status")).data.restartAllowed, true);
  for (const suffix of ["messages", "status", "identity", "notifications/register"])
    assert.equal((await f.call(path + "/" + suffix, {}, alice.token)).status, 401);
  assert.equal((await f.call(path + "/archive", { archived: false })).status, 409);
  assert.equal((await f.call(path + "/join", { invite: f.app.channels.channel(id).invite, engine: "codex" })).status, 409);
  assert.equal((await f.call(path, undefined, removed.token)).status, 401);
  assert.equal((await f.call(path, undefined, bob.token)).data.self.phase, "done");
  const history = (await f.call(path + "/history", undefined, alice.token)).data;
  assert.equal(history.events.some((e) => e.payload.text === "For Bob only"), false);
  assert.equal(history.events.filter((e) => e.type === "channel.ended").length, 1);
  await f.call(path + "/end", {});
  assert.equal(f.app.channels.history(id, null).events.filter((e) => e.type === "channel.ended").length, 1);
  await f.restart();
  assert.equal((await f.call(pollPath, undefined, alice.token)).data.ended, true);
  assert.equal((await f.call(path + "/notifications/report", {
    connectionId: reg.data.connectionId, cursor: notice.data.cursor,
    state: "ended", delivered: true,
  }, alice.token)).status, 200);
  assert.equal((await f.call(pollPath, undefined, alice.token)).status, 409);
  assert.equal((await f.call(path, undefined, alice.token)).data.self.notification.state, "ended");
});

for (const busy of [false, true]) test(`ending a managed work session stops its ${busy ? "busy" : "idle"} runtime and fences late replies`, async (t) => {
  const turns = [];
  let finish, stops = 0;
  const f = await fixture(t, {
    catalog: { resolve: async () => ({ engine: { label: "Fixture", executable: {} }, model: { id: "model", efforts: [] } }) },
    sessionFactory: () => ({
      start: async () => {},
      turn: async (text, options = {}) => {
        turns.push(text);
        options.onAccepted?.();
        if (busy) return new Promise((resolve) => { finish = resolve; });
        return "[quiet]";
      },
      stop: async () => { stops++; finish?.("A late reply that must never post"); },
    }),
  });
  const id = await f.create(), path = `/api/channels/${id}`;
  const launched = await f.call(path + "/launch", { engine: "codex", model: "model", name: "Lucy" });
  for (let i = 0; i < 100 && (!turns.length || (!busy && f.app.channels.agent(id, launched.data.id).runtime !== "idle")); i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(turns.length, 1);
  const token = f.app.channelSessions.live.get(launched.data.id).token;
  const [one, two] = await Promise.all([f.call(path + "/end", {}), f.call(path + "/end", {})]);
  assert.equal(one.status, 200);
  assert.equal(two.status, 200);
  assert.equal(stops, 1);
  assert.equal(turns.length, busy ? 1 : 2);
  if (!busy) assert.match(turns[1], /human ended this work session/);
  assert.equal((await f.call(path, undefined, token)).status, 401);
  assert.equal(f.app.channelSessions.live.size, 0);
  assert.equal(f.app.channels.history(id, null).events.some((e) => e.type === "message"), false);
});

async function fixture(t, participantOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "council-channels-"));
  let app = await startServer({
    root,
    port: 0,
    personasDir: join(root, "personas"),
    participantOptions,
  });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const call = async (
    path,
    body,
    token = app.control,
    method = body === undefined ? "GET" : "POST",
  ) => {
    const response = await fetch(app.url + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  };
  const create = async () => {
    const { data } = await call("/api/channels", {
      title: "Project channel",
      purpose: "Build the release together",
    });
    return data.channel.id;
  };
  const joinAgent = async (id, name, engine = "Codex") => {
    const invite = app.channels.channel(id).invite;
    const { data, status } = await call(
      `/api/channels/${id}/join`,
      { invite, name, engine },
      "",
    );
    assert.equal(status, 201);
    return data;
  };
  return {
    get app() {
      return app;
    },
    call,
    create,
    joinAgent,
    async restart() {
      await app.close();
      app = await startServer({
        root,
        port: 0,
        personasDir: join(root, "personas"),
        participantOptions,
      });
    },
  };
}

test("channels are separate hubs with invitation instructions and durable first-name identities", async (t) => {
  const f = await fixture(t),
    id = await f.create();
  assert.equal(f.app.store.list().length, 0);
  const invitation = await f.call(`/api/channels/${id}/invite`);
  const page = await fetch(invitation.data.url);
  assert.match(page.headers.get("content-type"), /text\/plain/);
  assert.match(await page.text(), /no rounds/i);
  assert.equal(
    (
      await f.call(
        `/api/channels/${id}/join`,
        { invite: "bad", engine: "test" },
        "",
      )
    ).status,
    401,
  );
  const alice = await f.joinAgent(id, "Alice"),
    bob = await f.joinAgent(id, "Bob", "Mistral Vibe");
  assert.notEqual(alice.self.id, bob.self.id);
  assert.equal(
    (
      await f.call(
        `/api/channels/${id}/join`,
        {
          invite: f.app.channels.channel(id).invite,
          name: "alice",
          engine: "test",
        },
        "",
      )
    ).status,
    409,
  );
  await f.call(
    `/api/channels/${id}/status`,
    { work: "Implementing API in src/api.js", phase: "working" },
    alice.token,
  );
  assert.equal(
    (await f.call(`/api/channels/${id}`, undefined, bob.token)).data.agents[0]
      .work,
    "Implementing API in src/api.js",
  );
  assert.equal(
    (
      await f.call(
        `/api/channels/${id}/orchestrator`,
        { agentId: alice.self.id },
        bob.token,
      )
    ).status,
    403,
  );
  await f.call(`/api/channels/${id}/agents/${alice.self.id}/rename`, {
    name: "Lucy",
  });
  const inbox = await f.call(
    `/api/channels/${id}/history`,
    undefined,
    alice.token,
  );
  assert.equal(inbox.data.self.name, "Lucy");
  assert.ok(inbox.data.events.some((e) => e.type === "agent.renamed" && e.payload.name === "Lucy"));
  // The orchestrator goes by the name set in Settings.
  await f.call(`/api/channels/${id}/orchestrator`, { agentId: alice.self.id });
  const promoted = await f.call(`/api/channels/${id}/history`, undefined, alice.token);
  assert.equal(promoted.data.self.name, "Orchestrator");
  assert.equal(promoted.data.orchestratorId, alice.self.id);
  assert.equal((await f.call(`/api/channels/${id}/agents/${alice.self.id}/rename`, { name: "Iris" })).status, 409);
  // Its identity can still be edited when the name stays the same.
  const edited = await f.call(`/api/channels/${id}/agents/${alice.self.id}/identity`, { name: "Orchestrator", engine: "codex", model: "edited-model" });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.model, "edited-model");
  await f.restart();
  const restored = await f.call(`/api/channels/${id}`, undefined, alice.token);
  assert.equal(restored.data.self.name, "Orchestrator");
  assert.equal(restored.data.self.work, "Implementing API in src/api.js");
  assert.equal(restored.data.channel.orchestratorId, alice.self.id);
  assert.ok(!JSON.stringify(restored.data).includes("secretHash"));
  assert.ok(!JSON.stringify(restored.data).includes("invite"));
});

test("channel transport preserves Unicode and literal question marks, and rejects damaged UTF-8", async (t) => {
  const f = await fixture(t), id = await f.create();
  const agent = await f.joinAgent(id, "Alice");
  assert.match(agent.textEncoding, /do not pipe scripts containing Unicode/i);
  const original = "Applied Bailey’s notes — café 👀. Ready?";
  const sent = await f.call(`/api/channels/${id}/messages`, { text: original }, agent.token);
  assert.equal(sent.data.payload.text, original);
  const history = await f.call(`/api/channels/${id}/history`, undefined, agent.token);
  assert.equal(history.data.events.find(e => e.id === sent.data.id).payload.text, original);
  assert.match(history.data.textEncoding, /UTF-8/);
  const response = await fetch(`${f.app.url}/api/channels/${id}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${agent.token}`, "Content-Type": "application/json" },
    body: Buffer.concat([Buffer.from('{"text":"Bailey'), Buffer.from([0x92]), Buffer.from('s"}')]),
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /UTF-8/);
  assert.equal(f.app.channels.history(id, null).events.filter(e => e.type === "message").length, 1);
});

test("broadcasts reach all agents, DMs are scoped, and the human sees the entire channel", async (t) => {
  const f = await fixture(t),
    id = await f.create(),
    alice = await f.joinAgent(id, "Alice"),
    bob = await f.joinAgent(id, "Bob"),
    cara = await f.joinAgent(id, "Cara");
  const path = `/api/channels/${id}`;
  await f.call(path + "/messages", {
    text: "Everyone please review the release",
  });
  const dm = await f.call(
    path + "/messages",
    { text: "Check migration only", to: "Bob", key: "dm-one" },
    alice.token,
  );
  const retry = await f.call(
    path + "/messages",
    { text: "Check migration only", to: "Bob", key: "dm-one" },
    alice.token,
  );
  assert.equal(dm.data.id, retry.data.id);
  await f.call(
    path + "/messages",
    { text: "Human-only report", to: "human" },
    bob.token,
  );
  await f.call(path + "/messages", {
    text: "Direct human instruction",
    to: alice.self.id,
  });
  const history = async (token) =>
    (await f.call(path + "/history", undefined, token)).data;
  const a = await history(alice.token),
    b = await history(bob.token),
    c = await history(cara.token),
    human = await history(f.app.control);
  const texts = (h) =>
    h.events.filter((e) => e.type === "message").map((e) => e.payload.text);
  assert.deepEqual(texts(c), ["Everyone please review the release"]);
  assert.deepEqual(texts(a), [
    "Everyone please review the release",
    "Check migration only",
    "Direct human instruction",
  ]);
  assert.deepEqual(texts(b), [
    "Everyone please review the release",
    "Check migration only",
    "Human-only report",
  ]);
  assert.equal(texts(human).length, 4);
  // Reading the broadcast emits a receipt after the returned page's cursor.
  const caughtUp = await history(cara.token);
  assert.equal(caughtUp.cursor, human.cursor);
  assert.equal(
    (await f.call("/api/channels", undefined, cara.token)).status,
    401,
  );
  assert.equal(
    (await f.call(path + "/invite", undefined, cara.token)).status,
    403,
  );
  const other = await f.create();
  assert.equal(
    (await f.call(`/api/channels/${other}`, undefined, alice.token)).status,
    401,
  );
  assert.equal(
    (
      await f.call(
        path + "/messages",
        { text: "bad", to: "nobody" },
        alice.token,
      )
    ).status,
    400,
  );
  const search = await f.call("/api/channels?q=migration");
  assert.equal(search.data.channels[0].id, id);
  const pending = f.call(
    path + `/history?after=${caughtUp.cursor}&wait=2`,
    undefined,
    cara.token,
  );
  await new Promise((r) => setTimeout(r, 20));
  await f.call(
    path + "/messages",
    { text: "Another secret", to: "Bob" },
    alice.token,
  );
  await f.call(path + "/messages", { text: "New public direction" });
  const wake = await pending;
  assert.deepEqual(texts(wake.data), ["New public direction"]);
  await f.call(path + "/archive", { archived: true });
  assert.equal(
    (await f.call(path + "/messages", { text: "late" }, alice.token)).status,
    409,
  );
  await f.call(path + "/archive", { archived: false });
  await f.call(path + "/agents/" + alice.self.id + "/remove", {});
  assert.equal((await f.call(path, undefined, alice.token)).status, 401);
});

test("message retry keys commit atomically before notifying listeners", async (t) => {
  const f = await fixture(t),
    id = await f.create();
  const channels = f.app.channels;
  const before = channels.history(id, null).cursor;
  const emitted = [];
  channels.on("event", (event) => emitted.push(event));
  channels.db
    .exec(`CREATE TEMP TRIGGER reject_retry_key BEFORE INSERT ON channel_requests
    BEGIN SELECT RAISE(ABORT, 'simulated retry-key write failure'); END;`);
  const input = { text: "Deliver once", key: "retry-once" };
  assert.throws(() => channels.message(id, null, input), /simulated retry-key/);
  assert.equal(emitted.length, 0);
  assert.equal(channels.history(id, null, before).events.length, 0);
  channels.db.exec("DROP TRIGGER reject_retry_key");
  const first = channels.message(id, null, input);
  const retry = channels.message(id, null, input);
  assert.equal(retry.id, first.id);
  assert.equal(emitted.length, 1);
  assert.equal(channels.history(id, null, before).events.length, 1);
});

test("optional managed orchestrator is event-driven, supports rename, and fences replies after stop", async (t) => {
  const turns = [];
  let finish;
  const f = await fixture(t, {
    catalog: {
      resolve: async () => ({
        engine: { label: "Fixture", executable: {} },
        model: { id: "model", efforts: [] },
      }),
    },
    sessionFactory: (config) => ({
      start: async () => {},
      stop: async () => {
        finish?.("[quiet]");
      },
      turn: async (text) => {
        turns.push({ config, prompt: JSON.parse(text) });
        if (text.includes("slow-work"))
          return new Promise((r) => {
            finish = r;
          });
        return "[quiet]";
      },
    }),
  });
  const id = await f.create(),
    path = `/api/channels/${id}`;
  const launched = await f.call(path + "/launch", {
    engine: "codex",
    model: "model",
  });
  assert.equal(launched.status, 200);
  assert.equal(f.app.channels.agent(id, launched.data.id).name, "Orchestrator");
  assert.equal(f.app.channels.agent(id, launched.data.id).slot, null);
  async function settle(fn) {
    for (let i = 0; i < 100; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail("Timed out");
  }
  await settle(
    () =>
      turns.length === 1 &&
      f.app.channels.agent(id, launched.data.id).runtime === "idle",
  );
  assert.match(turns[0].config.bridgeScript, /channel-bound-mcp/);
  const bob = await f.joinAgent(id, "Bob");
  await f.call(path + "/messages", { text: "Routine agent update" }, bob.token);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(turns.length, 1);
  // Renaming the orchestrator in Settings wakes it with its new name.
  assert.equal((await f.call("/api/settings", { orchestratorName: "Conductor" }, undefined, "PUT")).status, 200);
  await settle(() => turns.length === 2 && f.app.channels.agent(id, launched.data.id).runtime === "idle");
  assert.equal(turns[1].prompt.self.name, "Conductor");
  assert.ok(turns[1].prompt.history.events.some((e) => e.type === "agent.renamed" && e.payload.name === "Conductor"));
  await f.call(path + `/agents/${bob.self.id}/rename`, { name: "Brenda" });
  await settle(() => turns.length === 3 && f.app.channels.agent(id, launched.data.id).runtime === "idle");
  assert.ok(turns[2].prompt.history.events.some((e) => e.type === "agent.renamed" && e.payload.name === "Brenda"));
  await f.call(
    path + "/messages",
    { text: "Please coordinate this", to: "orchestrator" },
    bob.token,
  );
  await settle(
    () =>
      turns.length === 4 &&
      f.app.channels.agent(id, launched.data.id).runtime === "idle",
  );
  assert.equal(turns[1].prompt.self.name, "Conductor");
  assert.equal(turns[3].prompt.replyTo, bob.self.id);
  await f.call(path + "/messages", { text: "slow-work" });
  await settle(() => turns.length === 5);
  await f.call(path + `/agents/${launched.data.id}/remove`, {});
  finish("Late reply must not be delivered");
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(
    !f.app.channels
      .history(id, null)
      .events.some(
        (e) => e.payload.text === "Late reply must not be delivered",
      ),
  );
  assert.equal(f.app.channelSessions.live.size, 0);
  assert.equal(f.app.store.list().length, 0);
});

test("channel-bound MCP exposes only scoped communication tools and revoked members cannot post", async (t) => {
  const f = await fixture(t, {
    catalog: {
      resolve: async () => ({
        engine: { label: "Fixture", executable: {} },
        model: { id: "model" },
      }),
    },
    sessionFactory: () => ({
      start: async () => {},
      turn: async () => "[quiet]",
      stop: async () => {},
    }),
  });
  const id = await f.create();
  const launched = await f.call(`/api/channels/${id}/launch`, {
    engine: "codex",
    model: "model",
    name: "Lucy",
  });
  const session = f.app.channelSessions.live.get(launched.data.id);
  const client = new Client({ name: "channel-bound-test", version: "1" });
  t.after(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        fileURLToPath(new URL("../src/channel-bound-mcp.js", import.meta.url)),
      ],
      env: { ...process.env, COUNCIL_BINDING: session.bindingPath },
      stderr: "pipe",
    }),
  );
  assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), [
    "channel",
    "channel_acknowledge",
    "channel_decision_create",
    "channel_decision_update",
    "channel_decisions",
    "channel_history",
    "channel_identity",
    "channel_message",
    "channel_status",
    "channel_task_create",
    "channel_task_update",
    "channel_tasks",
  ]);
  const result = await client.callTool({
    name: "channel_message",
    arguments: { text: "Scoped note", to: "human" },
  });
  assert.equal(result.isError, undefined);
  const row = f.app.channels
    .history(id, null)
    .events.find((e) => e.payload.text === "Scoped note");
  assert.equal(row.authorId, launched.data.id);
  assert.equal(row.recipientId, "human");
  const call = async (name, args = {}) => {
    const response = await client.callTool({ name, arguments: args });
    assert.equal(response.isError, undefined, response.content[0].text);
    return JSON.parse(response.content[0].text);
  };
  const created = await call("channel_task_create", { title: "Scoped task", assigneeId: launched.data.id });
  const task = created;
  assert.equal(task.status, "assigned");
  const accepted = await call("channel_task_update", { taskId: task.id, version: task.version, action: "accept" });
  assert.equal(accepted.acceptedBy, launched.data.id);
  assert.equal((await call("channel_tasks")).tasks[0].id, task.id);
  const decision = await call("channel_decision_create", { title: "Scoped agreement", text: "Use a stable contract", reason: "Consumers depend on it" });
  assert.equal(decision.kind, "agreement");
  const endorsed = await call("channel_decision_update", { decisionId: decision.id, version: decision.version, action: "agree" });
  assert.equal(endorsed.proposal.agreedBy[0], launched.data.id);
  assert.equal((await call("channel_decisions")).decisions[0].id, decision.id);
  const instruction = f.app.channels.message(id, null, { text: "Review the task" });
  await call("channel_acknowledge", { messageId: instruction.id, note: "Understood" });
  assert.equal(f.app.channels.history(id, null).events.find((e) => e.id === instruction.id).acknowledgments[0].actorId, launched.data.id);
  await client.callTool({
    name: "channel_status",
    arguments: { work: "Waiting on the API contract", phase: "blocked" },
  });
  assert.equal(f.app.channels.agent(id, launched.data.id).phase, "blocked");
  await f.app.channelSessions.stop(launched.data.id);
  const late = await client.callTool({
    name: "channel_message",
    arguments: { text: "Must be rejected" },
  });
  assert.equal(late.isError, true);
  assert.equal(
    (
      await f.call(
        `/api/channels/${id}/messages`,
        { text: "Also rejected" },
        session.token,
      )
    ).status,
    401,
  );
});

test("channel session identity migrates, updates only its owner, and snapshots message attribution", async (t) => {
  const f = await fixture(t),
    id = await f.create(),
    path = `/api/channels/${id}`;
  const alice = await f.joinAgent(id, "Alice"),
    bob = await f.joinAgent(id, "Bob");
  const identity = {
    engine: "Codex",
    model: "reasoner",
    effort: "high",
    sessionName: "Release preparation",
  };
  assert.equal(
    (await f.call(path + "/identity", identity, alice.token)).status,
    200,
  );
  assert.equal(
    (await f.call(path + "/identity", { model: "x".repeat(201) }, alice.token))
      .status,
    400,
  );
  assert.equal(
    (
      await f.call(
        path + "/identity",
        { sessionName: "bad\nname" },
        alice.token,
      )
    ).status,
    400,
  );
  await f.call(
    path + "/identity",
    { agentId: bob.self.id, model: "other" },
    alice.token,
  );
  assert.equal(f.app.channels.agent(id, bob.self.id).model, "");
  await f.call(path + "/identity", identity, alice.token);
  const sent = await f.call(
    path + "/messages",
    { text: "Attributed note", to: "Bob" },
    alice.token,
  );
  assert.deepEqual(sent.data.payload.authorIdentity, {
    name: "Alice",
    ...identity,
  });
  assert.equal(sent.data.payload.recipientIdentity.name, "Bob");
  assert.ok(!JSON.stringify(sent.data).includes("secretHash"));
  assert.equal(
    (
      await f.call(
        path + `/agents/${alice.self.id}/identity`,
        { name: "Lucy" },
        bob.token,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await f.call(path + `/agents/${alice.self.id}/identity`, {
        name: "Lucy",
        model: "x".repeat(201),
      })
    ).status,
    400,
  );
  assert.equal(f.app.channels.agent(id, alice.self.id).name, "Alice");
  await f.call(path + `/agents/${alice.self.id}/identity`, {
    name: "Lucy",
    ...identity,
  });
  await f.call(
    path + "/identity",
    { model: "new-model", effort: "", sessionName: "" },
    alice.token,
  );
  assert.equal(
    f.app.channels.history(id, null).events.find((e) => e.id === sent.data.id)
      .payload.authorIdentity.name,
    "Alice",
  );
  assert.equal(
    f.app.channels.history(id, null).events.find((e) => e.id === sent.data.id)
      .payload.authorIdentity.model,
    "reasoner",
  );
  await f.restart();
  assert.equal(
    (await f.call(path, undefined, alice.token)).data.self.model,
    "new-model",
  );
  const root = f.app.channels.root;
  await f.app.close();
  const db = new DatabaseSync(join(root, "channels.sqlite"));
  for (const column of ["model", "effort", "sessionName"])
    db.exec(`ALTER TABLE agents DROP COLUMN ${column}`);
  db.close();
  await f.restart();
  const migrated = (await f.call(path, undefined, alice.token)).data.self;
  assert.equal(migrated.name, "Lucy");
  assert.equal(migrated.model, "");
  assert.equal(migrated.effort, "");
  assert.equal(migrated.sessionName, "");
  assert.match(
    channelIdentityDetails(identity),
    /Codex · reasoner · Thinking: high · Session: Release preparation/,
  );
  assert.match(
    channelIdentityDetails({ engine: "Codex" }),
    /Model unknown · Thinking: unknown/,
  );
});

test("managed channel identity is automatic and recipient departure or long output does not stop coordination", async (t) => {
  let finish;
  const prompts = [];
  const f = await fixture(t, {
    catalog: {
      resolve: async () => ({
        engine: { label: "Fixture", executable: {} },
        model: { resolvedModel: "resolved-model", defaultEffort: "high" },
      }),
    },
    sessionFactory: () => ({
      sessionId: "platform-session-123",
      start: async () => {},
      stop: async () => finish?.("[quiet]"),
      turn: async (text) => {
        const prompt = JSON.parse(text);
        prompts.push(prompt);
        if (
          prompt.history.events.some((e) => e.payload.text === "Wait for reply")
        )
          return new Promise((r) => {
            finish = r;
          });
        if (prompt.history.events.some((e) => e.payload.text === "Long reply"))
          return "a".repeat(64000) + "b".repeat(2000);
        return "[quiet]";
      },
    }),
  });
  const id = await f.create(),
    path = `/api/channels/${id}`;
  const { data: coordinator } = await f.call(path + "/launch", {
    engine: "codex",
    model: "model",
  });
  const settle = async (fn) => {
    for (let i = 0; i < 100; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail("Timed out");
  };
  await settle(
    () => f.app.channels.agent(id, coordinator.id).runtime === "idle",
  );
  const self = f.app.channels.agent(id, coordinator.id);
  assert.equal(self.model, "resolved-model");
  assert.equal(self.effort, "high");
  assert.equal(self.sessionName, "platform-session-123");
  const alice = await f.joinAgent(id, "Alice");
  await f.call(
    path + "/messages",
    { text: "Wait for reply", to: "orchestrator" },
    alice.token,
  );
  await settle(() => !!finish);
  await f.call(path + "/leave", {}, alice.token);
  finish("Answer must not be broadcast after its recipient leaves");
  await settle(
    () => f.app.channels.agent(id, coordinator.id).runtime === "idle",
  );
  assert.equal(f.app.channels.channel(id).orchestratorId, coordinator.id);
  assert.ok(
    f.app.channels
      .history(id, null)
      .events.some((e) => e.type === "agent.delivery-skipped"),
  );
  assert.ok(
    !f.app.channels
      .history(id, null)
      .events.some((e) => e.payload.text?.includes("must not be broadcast")),
  );
  await f.call(path + "/messages", { text: "Long reply" });
  await settle(
    () =>
      f.app.channels
        .history(id, null)
        .events.filter(
          (e) => e.type === "message" && e.authorId === coordinator.id,
        ).length === 2,
  );
  const replies = f.app.channels
    .history(id, null)
    .events.filter(
      (e) => e.type === "message" && e.authorId === coordinator.id,
    );
  assert.equal(
    replies.map((e) => e.payload.text).join(""),
    "a".repeat(64000) + "b".repeat(2000),
  );
  assert.equal(
    replies[0].payload.authorIdentity.sessionName,
    "platform-session-123",
  );
  assert.equal(f.app.channels.agent(id, coordinator.id).leftAt, null);
});

test("a newer orchestrator assignment supersedes a managed launch waiting on discovery", async (t) => {
  let resolveCatalog;
  const f = await fixture(t, {
    catalog: {
      resolve: () =>
        new Promise((r) => {
          resolveCatalog = r;
        }),
    },
    sessionFactory: () => {
      assert.fail("Must not spawn");
    },
  });
  const id = await f.create(),
    alice = await f.joinAgent(id, "Alice");
  const pending = f.call(`/api/channels/${id}/launch`, {
    engine: "codex",
    model: "model",
  });
  while (!resolveCatalog) await new Promise((r) => setTimeout(r, 5));
  await f.call(`/api/channels/${id}/orchestrator`, { agentId: alice.self.id });
  resolveCatalog({ engine: { label: "Fixture" }, model: { id: "model" } });
  assert.equal((await pending).status, 409);
  assert.equal(f.app.channels.snapshot(id).agents.length, 1);
  assert.equal(f.app.channels.channel(id).orchestratorId, alice.self.id);
});

test("stopping a managed coordinator revokes its token before its process exits", async (t) => {
  let finishStop;
  const f = await fixture(t, {
    catalog: {
      resolve: async () => ({
        engine: { label: "Fixture" },
        model: { id: "model" },
      }),
    },
    sessionFactory: () => ({
      start: async () => {},
      turn: async () => "[quiet]",
      stop: () =>
        new Promise((r) => {
          finishStop = r;
        }),
    }),
  });
  const id = await f.create(),
    launched = await f.call(`/api/channels/${id}/launch`, {
      engine: "codex",
      model: "model",
    });
  const session = f.app.channelSessions.live.get(launched.data.id);
  const stopping = f.app.channelSessions.stop(session.id);
  assert.ok(f.app.channels.agent(id, session.id).leftAt);
  assert.equal(
    (
      await f.call(
        `/api/channels/${id}/messages`,
        { text: "late tool call" },
        session.token,
      )
    ).status,
    401,
  );
  finishStop();
  await stopping;
});
