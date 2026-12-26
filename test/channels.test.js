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
import { archiveMenuItem, channelIdentityDetails, composerRecipient, endMenuItem, endedBanner, parseRoleList, pauseControl, recipientOptions, recipientSelection, validateRoles } from "../web/channels.js";
import { engineNames } from "../src/engines.js";
import { describeEvent } from "../src/channel-read-link.js";
import { Channels } from "../src/channels.js";

test("advanced setup requires a brief and protects the human's name, even if it matches the temporary label", async (t) => {
  const f = await fixture(t);
  const create = body => f.call("/api/channels", body, f.app.browserToken);
  for (const purpose of [undefined, "  \n", 42]) assert.equal((await create({ title: "Portal", purpose })).status, 400);
  assert.equal(f.app.channels.list().length, 0);
  const purpose = "Customer portal";
  const { channel } = (await create({ purpose, title: purpose })).data;
  assert.equal(channel.titleRequestId, null);
  const member = await f.joinAgent(channel.id, "Alice");
  const path = "/api/channels/" + channel.id;
  await f.call(path + "/orchestrator", { agentId: member.self.id });
  assert.equal((await f.call(path, undefined, member.token)).data.self.naming, undefined);
  assert.equal((await f.call(path + "/title", { title: "Different", titleRequestId: 1 }, member.token)).status, 409);
});

test("invited orchestrators can only name an active channel from the latest brief until a human intervenes", async (t) => {
  const f = await fixture(t);
  const { channel } = (await f.call("/api/channels", {
    purpose: "# Better onboarding\nHelp new users get started.", teamSetup: false,
  }, f.app.browserToken)).data;
  const path = "/api/channels/" + channel.id;
  assert.equal(channel.title, "Better onboarding");
  assert.ok(channel.titleRequestId);
  await f.restart();
  const member = await f.joinAgent(channel.id, "Alice");
  const brief = async () => (await f.call(path + "/work-brief", undefined, member.token)).data;
  const propose = (requestId, title = "New User Setup", grant = member.self.grant) =>
    f.call(path + "/title", { title, titleRequestId: requestId, ...grant }, member.token);
  assert.equal((await brief()).self.naming, undefined);
  assert.equal((await propose(channel.titleRequestId)).status, 403, "team lead is not orchestrator");
  assert.equal((await f.call(path + "/orchestrator", { agentId: member.self.id })).status, 200);
  const first = (await brief()).self.naming.titleRequestId;
  assert.equal(first, channel.titleRequestId);
  assert.match(await (await fetch(member.readUrl)).text(), /POST \/title/);
  assert.equal((await propose(first, "Line\nBreak")).status, 400);
  assert.equal((await propose(first, "x".repeat(81))).status, 400);
  assert.equal((await propose(first, "Wrong grant", { ...member.self.grant, grantVersion: 999 })).status, 409);
  await f.call(path + "/pause", { paused: true });
  assert.equal((await brief()).self.naming, undefined);
  assert.equal((await propose(first)).status, 409);
  await f.call(path + "/pause", { paused: false });
  assert.equal((await f.call(path + "/brief", { purpose: " " })).status, 400);
  const purpose = "Improve first-run import";
  const edited = await f.call(path + "/brief", { purpose });
  assert.equal(edited.data.channel.title, purpose);
  const second = (await brief()).self.naming.titleRequestId;
  assert.notEqual(second, first);
  assert.equal((await f.call(path + "/brief", { purpose })).data.channel.titleRequestId, second);
  assert.equal((await propose(first)).status, 409);
  assert.equal((await f.call(path + "/rename", { title: purpose })).status, 200);
  assert.equal((await propose(second)).status, 409);
  assert.equal((await brief()).self.naming, undefined);
  await f.call(path + "/brief", { purpose: "One more revision" });
  assert.equal(f.app.channels.channel(channel.id).title, purpose);
});

test("human channel menus can rename archived and ended channels without changing identity", async (t) => {
  const f = await fixture(t), id = await f.create(), path = `/api/channels/${id}`;
  const member = await f.joinAgent(id, "Alice");
  assert.equal((await f.call(path + "/rename", { title: "Forbidden" }, member.token)).status, 403);
  assert.equal((await f.call(path + "/rename", { title: " " })).status, 400);
  assert.equal((await f.call(path + "/rename", { title: "x".repeat(161) })).status, 400);
  const invite = f.app.channels.channel(id).invite;
  await f.call(path + "/end", {});
  assert.equal((await f.call(path + "/archive", { archived: true })).status, 200);
  const renamed = await f.call(path + "/rename", { title: "Renamed project" });
  assert.equal(renamed.status, 200); assert.equal(renamed.data.channel.title, "Renamed project");
  assert.equal(f.app.channels.channel(id).invite, invite);
  assert.equal(renamed.data.agents[0].id, member.self.id);
  await f.call(path + "/archive", { archived: false });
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

test("the brief invitation links to private, topic-specific help without marking messages read", async (t) => {
  const f = await fixture(t), id = await f.create();
  const { data } = await f.call(`/api/channels/${id}/invite?platform=codex`);
  assert.ok(data.instructions.length < 9000);
  assert.doesNotMatch(data.instructions, /## Shared tasks|## Milestones|## Shared decisions/);
  const agent = await f.joinAgent(id, "Alice");
  await f.call(`/api/channels/${id}/messages`, { text: "Unread" });
  for (const topic of ["tasks", "roles", "decisions", "milestones", "files", "questions", "periods", "monitoring"]) {
    const response = await fetch(agent.readUrl + "/help/" + topic);
    assert.equal(response.status, 200, topic);
    const help = await response.text();
    assert.ok(help.length > 200 && !help.includes(agent.token));
  }
  assert.match(await (await fetch(agent.readUrl)).text(), /Unread/);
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
    assert.doesNotMatch(prompt, /## Working agreement|one primary work branch|channel_question_create/);
    assert.match(instructions, /one primary work branch/);
    assert.match(instructions, /channel_question_create/);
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
  // Alice leads, so the others joining is news for her; this test waits on the end notice.
  f.app.channels.run("UPDATE agents SET readThrough=(SELECT MAX(id) FROM channel_events WHERE channelId=?) WHERE id=?", id, alice.self.id);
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
  assert.equal((await f.call(path + "/archive", { archived: true })).status, 200, "an ended session can be archived");
  assert.equal((await f.call(path + "/archive", { archived: false })).status, 200, "and unarchived, without reopening the session");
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
  // A seat may have hostKind "invited"; neither the secret nor an invite field is public.
  assert.doesNotMatch(JSON.stringify(restored.data), /"invite"\s*:/);
  assert.ok(!JSON.stringify(restored.data).includes(f.app.channels.channel(id).invite));
});

test("channel transport preserves Unicode and literal question marks, and rejects damaged UTF-8", async (t) => {
  const f = await fixture(t), id = await f.create();
  const agent = await f.joinAgent(id, "Alice");
  // The PowerShell pipe warning only matters where the server, and so its agents, run Windows.
  if (process.platform === "win32") assert.match(agent.textEncoding, /do not pipe scripts containing Unicode/i);
  else assert.equal(agent.textEncoding, undefined);
  assert.match(agent.workGuidance, /Read the shared task list/);
  assert.match(agent.questionGuidance, /Q&A tab/);
  assert.match(agent.questionGuidance, /open-ended questions.*omit options/);
  assert.match(agent.questionGuidance, /lettered options.*clear alternatives/);
  assert.match(agent.questionGuidance, /'Other' only when a custom answer would help/);
  assert.match(agent.questionGuidance, /recommended only when/);
  const original = "Applied Bailey’s notes — café 👀. Ready?";
  const sent = await f.call(`/api/channels/${id}/messages`, { text: original }, agent.token);
  assert.equal(sent.data.payload.text, original);
  assert.equal(sent.data.textEncoding, undefined);
  assert.equal(sent.data.workGuidance, undefined);
  assert.equal(sent.data.questionGuidance, undefined);
  const status = await f.call(`/api/channels/${id}/status`, { work: "Testing", phase: "working" }, agent.token);
  assert.equal(status.data.textEncoding, undefined);
  assert.equal(status.data.workGuidance, undefined);
  assert.equal(status.data.questionGuidance, undefined);
  const snap = await f.call(`/api/channels/${id}`, undefined, agent.token);
  assert.equal(snap.data.textEncoding, undefined);
  assert.equal(snap.data.workGuidance, undefined);
  assert.equal(snap.data.questionGuidance, undefined);
  const history = await f.call(`/api/channels/${id}/history`, undefined, agent.token);
  assert.equal(history.data.events.find(e => e.id === sent.data.id).payload.text, original);
  assert.equal(history.data.textEncoding, undefined);
  assert.equal(history.data.workGuidance, undefined);
  assert.equal(history.data.questionGuidance, undefined);
  const help = await (await fetch(`${agent.readUrl}/help`)).text();
  assert.match(help, /channel-request/);
  assert.match(help, /\/tasks and \/decisions/);
  const inviteDoc = await (await fetch(`${f.app.url}/join-channel/${f.app.channels.channel(id).invite}`)).text();
  assert.match(inviteDoc, /Read the shared task list/);
  if (process.platform === "win32") assert.match(inviteDoc, /do not pipe scripts containing Unicode/);
  else assert.doesNotMatch(inviteDoc, /do not pipe scripts containing Unicode/);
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
  // Archived by an earlier version: it was never ended, but is read-only.
  f.app.channels.run("UPDATE channels SET archived=1 WHERE id=?", id);
  assert.equal(
    (await f.call(path + "/messages", { text: "late" }, alice.token)).status,
    409,
  );
  assert.equal((await f.call(path + "/archive", { archived: false })).status, 200, "an earlier archive can still be reopened");
  await f.call(path + "/agents/" + alice.self.id + "/remove", {});
  assert.equal((await f.call(path, undefined, alice.token)).status, 401);
});

test("a channel goes active, ended, archived: a refused archive changes nothing, and an ended channel's invite is refused", async (t) => {
  const f = await fixture(t, {
    catalog: { resolve: async () => ({ engine: { label: "Fixture", executable: {} }, model: { id: "model" } }) },
    sessionFactory: () => ({ start: async () => {}, turn: async () => "[quiet]", stop: async () => {} }),
  });
  const id = await f.create();
  const launched = await f.call(`/api/channels/${id}/launch`, { engine: "codex", model: "model", name: "Lucy" });
  const archive = (archived) => f.call(`/api/channels/${id}/archive`, { archived });
  const archivedEvents = (after) => f.app.channels.history(id, null, after).events.filter((e) => e.type === "channel.archived");
  const invite = async () => (await fetch(`${f.app.url}/join-channel/${f.app.channels.channel(id).invite}`)).status;
  assert.equal(await invite(), 200, "an active channel's invite works");

  // Active to archived is refused, and refusing it must not stop the running session.
  assert.equal((await archive(true)).status, 409);
  assert.equal((await archive("yes")).status, 400);
  assert.ok(f.app.channelSessions.live.has(launched.data.id), "a refused archive stops nothing");
  assert.equal(f.app.channels.agent(id, launched.data.id).leftAt, null);
  // Un-archiving a channel that is not archived changes nothing, so it announces nothing.
  const start = f.app.channels.history(id, null).cursor;
  assert.equal((await archive(false)).status, 200);
  assert.equal(archivedEvents(start).length, 0);

  // Ended: the invite is refused, and the channel can be archived, once.
  await f.call(`/api/channels/${id}/end`, {});
  assert.equal(await invite(), 409, "an ended channel's invite is refused");
  assert.equal((await archive(true)).status, 200);
  assert.equal((await archive(true)).status, 200);
  assert.deepEqual(archivedEvents(start).map((e) => e.payload.archived), [true], "archiving twice announces once");
  assert.equal((await archive(false)).status, 200);
  assert.equal(f.app.channels.channel(id).endedAt != null, true, "unarchiving does not reopen the work session");

  // Unarchiving is announced as that, not as the work session reopening.
  const describe = (archived) => describeEvent({ type: "channel.archived", payload: { archived } }, { id: "someone" }, () => "x");
  assert.equal(describe(true), "channel archived");
  assert.equal(describe(false), "channel unarchived");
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
  // A member joining wakes the orchestrator, so it can hand out work.
  await settle(() => turns.length === 2 && f.app.channels.agent(id, launched.data.id).runtime === "idle");
  assert.ok(turns[1].prompt.history.events.some((e) => e.type === "agent.joined" && e.payload.name === "Bob"));
  await f.call(path + "/messages", { text: "Routine agent update" }, bob.token);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(turns.length, 2);
  // Renaming the orchestrator in Settings wakes it with its new name.
  assert.equal((await f.call("/api/settings", { orchestratorName: "Conductor" }, undefined, "PUT")).status, 200);
  await settle(() => turns.length === 3 && f.app.channels.agent(id, launched.data.id).runtime === "idle");
  assert.equal(turns[2].prompt.self.name, "Conductor");
  assert.ok(turns[2].prompt.history.events.some((e) => e.type === "agent.renamed" && e.payload.name === "Conductor"));
  await f.call(path + `/agents/${bob.self.id}/rename`, { name: "Brenda" });
  await settle(() => turns.length === 4 && f.app.channels.agent(id, launched.data.id).runtime === "idle");
  assert.ok(turns[3].prompt.history.events.some((e) => e.type === "agent.renamed" && e.payload.name === "Brenda"));
  await f.call(
    path + "/messages",
    { text: "Please coordinate this", to: "orchestrator" },
    bob.token,
  );
  await settle(
    () =>
      turns.length === 5 &&
      f.app.channels.agent(id, launched.data.id).runtime === "idle",
  );
  assert.equal(turns[2].prompt.self.name, "Conductor");
  assert.equal(turns[4].prompt.replyTo, bob.self.id);
  await f.call(path + "/messages", { text: "slow-work" });
  await settle(() => turns.length === 6);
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
  const prompts = [];
  const f = await fixture(t, {
    catalog: {
      resolve: async () => ({
        engine: { label: "Fixture", executable: {} },
        model: { id: "model" },
      }),
    },
    sessionFactory: () => ({
      start: async () => {},
      turn: async (raw) => { prompts.push(JSON.parse(raw)); return "[quiet]"; },
      stop: async () => {},
    }),
  });
  const id = (await f.call("/api/channels", { purpose: "Build an offline reading list." })).data.channel.id;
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
    "channel_check",
    "channel_checkpoint",
    "channel_checks",
    "channel_decision_create",
    "channel_decision_update",
    "channel_decisions",
    "channel_file_register",
    "channel_file_update",
    "channel_files",
    "channel_history",
    "channel_identity",
    "channel_message",
    "channel_method",
    "channel_milestone_create",
    "channel_milestone_update",
    "channel_milestones",
    "channel_period_check",
    "channel_period_reconnect",
    "channel_period_wrap_up",
    "channel_plan",
    "channel_question_create",
    "channel_question_update",
    "channel_questions",
    "channel_roles",
    "channel_rotation",
    "channel_set_title",
    "channel_status",
    "channel_task_create",
    "channel_task_update",
    "channel_tasks",
    "channel_team_propose",
    "channel_work_brief",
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
  const brief = await call("channel_work_brief");
  assert.equal(brief.self.id, launched.data.id);
  assert.match(prompts[0].task, /^First, name this channel/);
  assert.deepEqual(prompts[0].self.naming, brief.self.naming);
  assert.equal(brief.next, brief.self.naming.instruction);
  const title = "Offline Reading List";
  assert.equal((await call("channel_set_title", { ...brief.self.grant, titleRequestId: brief.self.naming.titleRequestId, title })).title, title);
  assert.equal((await call("channel_work_brief")).self.naming, undefined);
  assert.equal((await call("channel_period_check", brief.self.grant)).active, true);
  assert.equal((await call("channel_checks")).total, 0);
  await call("channel_method", { ...brief.self.grant, after: brief.memory.method.eventId, mode: "research", target: "Verify sources" });
  assert.equal((await call("channel_work_brief")).memory.method.target, "Verify sources");
  const { runId } = await call("channel_check", { ...brief.self.grant, action: "start", name: "Integration", revision: "test", resource: "vm" });
  await call("channel_check", { ...brief.self.grant, action: "finish", runId, outcome: "pass", evidence: "Two assertions" });
  assert.equal((await call("channel_checks")).recent[0].evidence, "Two assertions");
  assert.equal((await call("channel_checks", { before: runId })).recent.length, 0);
  const handoff = await call("channel_checkpoint", { ...brief.self.grant, after: 0, summary: "Fixture tested", next: "Check scoped tasks" });
  assert.equal((await call("channel_work_brief")).checkpoint.eventId, handoff.id);
  const created = await call("channel_task_create", { title: "Scoped task", assigneeId: launched.data.id });
  const task = created;
  assert.equal(task.status, "assigned");
  const accepted = await call("channel_task_update", { taskId: task.id, version: task.version, action: "accept" });
  assert.equal(accepted.acceptedBy, launched.data.id);
  assert.equal((await call("channel_tasks")).tasks[0].id, task.id);
  assert.equal(task.id, "COB-1", "a task made through the MCP tool is numbered for it");
  const ticket = await call("channel_task_create", { title: "Ticket work", id: "STAI-5" });
  assert.equal(ticket.id, "STAI-5", "or named by the agent");
  const renamed = await call("channel_task_update", { taskId: "stai-5", version: ticket.version, action: "edit", id: "STAI-6" });
  assert.equal(renamed.id, "STAI-6", "found by its ID, and its ID changed");
  const decision = await call("channel_decision_create", { title: "Scoped agreement", text: "Use a stable contract", reason: "Consumers depend on it" });
  assert.equal(decision.kind, "agreement");
  assert.equal(decision.status, "active", "the only agent leads, so it decides alone");
  assert.equal(decision.current.decidedBy, launched.data.id);
  assert.equal((await call("channel_decisions")).decisions[0].id, decision.id);
  // As orchestrator it also changes agreements directly, through the same tool.
  f.app.channels.orchestrator(id, launched.data.id);
  const revised = await call("channel_decision_update", { decisionId: decision.id, version: decision.version, action: "revise", title: "Scoped agreement", text: "Use a stable contract, with a beta header", reason: "The wording missed the header" });
  assert.equal(revised.current.number, 2);
  const retired = await call("channel_decision_update", { decisionId: decision.id, version: revised.version, action: "retire", reason: "The contract was dropped" });
  assert.equal(retired.status, "retired");
  const batch = await call("channel_plan", { ...brief.self.grant, tasks: [
    { title: "Check endpoint", ref: "$api", writeScopes: ["src/api"] },
    { title: "Review implementation", kind: "review", covers: ["$api"] },
  ] });
  assert.deepEqual(batch.tasks[1].readiness.waitingOn, [batch.tasks[0].id]);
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

test("channel quicksearch can leave message text out and match only names and initial briefs", async (t) => {
  const f = await fixture(t);
  const id = await f.create();
  await f.call(`/api/channels/${id}/messages`, { text: "The uncommonquartz plan is ready." });
  const ids = async (query) => (await f.call(`/api/channels?${query}`)).data.channels.map((c) => c.id);
  assert.deepEqual(await ids("q=uncommonquartz"), [id], "message text matches by default");
  assert.deepEqual(await ids("q=uncommonquartz&contents=0"), [], "off: message text is not searched");
  assert.deepEqual(await ids("q=project&contents=0"), [id], "off: the name still matches");
  assert.deepEqual(await ids("q=together&contents=0"), [id], "off: the initial brief still matches");
});

test("only an ended work session can be archived; ending does not archive it", async (t) => {
  const f = await fixture(t), id = await f.create(), path = `/api/channels/${id}`;
  const refused = await f.call(path + "/archive", { archived: true });
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /End the work session/);
  assert.equal(f.app.channels.channel(id).archived, 0, "still listed");
  await f.call(path + "/end", {});
  const ended = f.app.channels.channel(id);
  assert.ok(ended.endedAt != null);
  assert.equal(ended.archived, 0, "an ended session stays listed until it is archived");
  assert.equal((await f.call(path + "/archive", { archived: true })).data.channel.archived, 1);
  assert.equal((await f.call(path + "/archive", { archived: false })).data.channel.archived, 0);
  assert.equal((await f.call(path + "/archive", { archived: "yes" })).status, 400);
});

test("the Archive menu item is offered only for ended work sessions", () => {
  assert.deepEqual(archiveMenuItem({}), { hidden: true, label: "Archive" }, "an active session cannot be archived");
  assert.deepEqual(archiveMenuItem({ endedAt: 1 }), { hidden: false, label: "Archive" });
  assert.deepEqual(archiveMenuItem({ endedAt: 1, archived: 1 }), { hidden: false, label: "Unarchive" });
  assert.deepEqual(archiveMenuItem({ archived: 1 }), { hidden: false, label: "Reopen" }, "archived by an earlier version");
});

test("the End session menu item is offered only while the work session is still running", () => {
  assert.deepEqual(endMenuItem({}), { hidden: false });
  assert.deepEqual(endMenuItem({ endedAt: null, archived: 0 }), { hidden: false });
  assert.deepEqual(endMenuItem({ archived: 1 }), { hidden: false }, "archived by an earlier version but never ended");
  assert.deepEqual(endMenuItem({ endedAt: 1 }), { hidden: true });
  assert.deepEqual(endMenuItem({ endedAt: 1, archived: 1 }), { hidden: true });
});

test("pausing tells every agent to reach a stopping point; unpausing tells them to resume", async (t) => {
  const f = await fixture(t), id = await f.create(), path = `/api/channels/${id}`;
  const alice = await f.joinAgent(id, "Alice"), bob = await f.joinAgent(id, "Bob");
  const broadcasts = async (token) =>
    (await f.call(path + "/history?after=0", undefined, token)).data.events
      .filter((e) => e.type === "message" && e.authorId === "human" && e.recipientId == null)
      .map((e) => e.payload.text);
  assert.equal((await f.call(path + "/pause", { paused: true }, alice.token)).status, 403, "only the human can pause");
  assert.equal((await f.call(path + "/pause", { paused: "yes" })).status, 400);
  assert.equal(f.app.channels.channel(id).pausedAt, null);

  const paused = await f.call(path + "/pause", { paused: true });
  assert.equal(paused.status, 200);
  assert.ok(paused.data.channel.pausedAt > 0);
  for (const token of [alice.token, bob.token]) {
    const [text] = await broadcasts(token);
    assert.match(text, /PAUSE/);
    assert.match(text, /stopping point/);
    assert.match(text, /until the human unpauses/);
  }
  await f.call(path + "/pause", { paused: true });
  assert.equal((await broadcasts(alice.token)).length, 1, "pausing again adds no second message");

  await f.restart();
  assert.ok((await f.call(path)).data.channel.pausedAt > 0, "the pause survives a restart");

  const resumed = await f.call(path + "/pause", { paused: false });
  assert.equal(resumed.data.channel.pausedAt, null);
  const texts = await broadcasts(alice.token);
  assert.equal(texts.length, 2);
  assert.match(texts[1], /unpaused/i);
  assert.match(texts[1], /Resume work/);
  await f.call(path + "/pause", { paused: false });
  assert.equal((await broadcasts(alice.token)).length, 2, "unpausing again adds no second message");

  await f.call(path + "/end", {});
  assert.equal((await f.call(path + "/pause", { paused: true })).status, 409, "an ended session cannot be paused");
});

test("the Pause button says what it will do and is off for read-only channels", () => {
  assert.deepEqual(
    (({ paused, label, disabled }) => ({ paused, label, disabled }))(pauseControl({})),
    { paused: false, label: "Pause", disabled: false },
  );
  assert.match(pauseControl({}).title, /stopping point/);
  const paused = pauseControl({ pausedAt: 5 });
  assert.deepEqual((({ paused, label, disabled }) => ({ paused, label, disabled }))(paused), { paused: true, label: "Unpause", disabled: false });
  assert.match(paused.title, /start work again/);
  assert.equal(pauseControl({ endedAt: 1 }).disabled, true);
  assert.equal(pauseControl({ archived: 1 }).disabled, true);
});

test("the Send to list has Everyone first, the orchestrator second, and only names", () => {
  const agents = [
    { id: "a1", name: "Bob", engine: "Codex", model: "gpt-5", effort: "high" },
    { id: "a2", name: "Atlas", engine: "Claude Code", model: "opus", effort: "high", managed: true },
    { id: "a3", name: "Carol", engine: "Claude Code", model: "opus", leftAt: 1 },
    { id: "a4", name: "Dave", engine: "Gemini" },
  ];
  assert.deepEqual(
    recipientOptions(agents, "a2"),
    [
      { value: "everyone", label: "Everyone" },
      { value: "a2", label: "Atlas" },
      { value: "a1", label: "Bob" },
      { value: "a4", label: "Dave" },
    ],
    "orchestrator second, agents who left are not offered, labels are just names",
  );
  assert.deepEqual(
    recipientOptions(agents, null).map((o) => o.label),
    ["Everyone", "Bob", "Atlas", "Dave"],
    "with no orchestrator the roster keeps its order after Everyone",
  );
  assert.deepEqual(recipientOptions([], null), [{ value: "everyone", label: "Everyone" }]);
});

test("the roles field is a comma-separated list: trimmed, blanks dropped", () => {
  assert.deepEqual(parseRoleList("backend, Tests ,"), ["backend", "Tests"]);
  assert.deepEqual(parseRoleList(" release notes "), ["release notes"]);
  assert.deepEqual(parseRoleList(""), []);
  assert.deepEqual(parseRoleList(" , ,"), []);
  assert.deepEqual(parseRoleList(undefined), []);
});

test("the roles field is checked before anything is saved, with the rules the server enforces", () => {
  assert.equal(validateRoles([]), "");
  assert.equal(validateRoles(["backend", "unit tests"]), "");
  assert.equal(validateRoles(["x".repeat(40)]), "");
  assert.match(validateRoles(["a", "b", "c"]), /up to 2 roles/);
  assert.match(validateRoles(["x".repeat(41)]), /at most 40 characters/);
  for (const reserved of ["orchestrator", "Orchestrator", "TEAM  lead", "team lead"]) assert.match(validateRoles([reserved]), /assigns by itself/, reserved);
  assert.equal(validateRoles(["tests", "TESTS", "docs"]), "", "repeats collapse before counting, as on the server");
});

test("an ended or archived channel says so in a banner", () => {
  const when = (ms) => `at ${ms}`;
  assert.deepEqual(endedBanner({}, when), { hidden: true, text: "" });
  assert.deepEqual(endedBanner({ endedAt: 5 }, when), { hidden: false, text: "Project ended at 5 · history is read-only" });
  assert.deepEqual(endedBanner({ endedAt: 5, archived: 1 }, when), { hidden: false, text: "Project ended at 5 · archived · history is read-only" });
  assert.deepEqual(endedBanner({ archived: 1 }, when), { hidden: false, text: "Archived · read-only. Reopen it from the channel menu to work in it again." });
});

test("every channel agent is told to share one work branch and keep at most one temporary branch", async () => {
  const { channelWorkGuidance, channelInstructions } = await import("../src/channels.js");
  assert.match(channelWorkGuidance, /one primary work branch/);
  assert.match(channelWorkGuidance, /the orchestrator picks one, records it in the decision list and tells the human/);
  assert.match(channelWorkGuidance, /With no orchestrator, ask the human in Q&A and record the answer/);
  // Only hard stops wait for the human.
  assert.match(channelWorkGuidance, /Don't wait on the human except for hard stops/);
  for (const stop of [/deploying, publishing, deleting data, pushing anywhere except the work branch/, /money, credentials or access/, /changing the project's goal/]) assert.match(channelWorkGuidance, stop);
  assert.match(channelWorkGuidance, /at most one temporary branch and worktree per agent/);
  assert.match(channelWorkGuidance, /Merge finished work into the work branch, then remove your temporary branch and worktree/);
  const join = channelInstructions({ id: "c1", title: "T", invite: "i", purpose: "" }, "http://127.0.0.1:1", "claude", "");
  assert.match(join, /workGuidance.*in the join response/);
  assert.ok(!join.includes(channelWorkGuidance), "the working agreement is sent once");
});

test("a channel deletes cleanly with or without the old project summary table", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "council-no-summary-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const c = new Channels(dir);
  const fresh = c.create({ title: "Fresh" }).channel.id;
  assert.equal(c.get("SELECT 1 AS n FROM sqlite_master WHERE name='channel_summaries'"), undefined, "new databases have no summary table");
  c.remove(fresh);
  // A database from before summaries were removed still has the table, and its rows block the delete.
  const old = c.create({ title: "Old" }).channel.id;
  c.db.exec("CREATE TABLE channel_summaries(channelId TEXT PRIMARY KEY REFERENCES channels(id), data TEXT NOT NULL)");
  c.run("INSERT INTO channel_summaries(channelId,data) VALUES(?,?)", old, "{}");
  c.remove(old);
  assert.equal(c.get("SELECT COUNT(*) AS n FROM channel_summaries").n, 0);
  assert.throws(() => c.channel(old), (e) => e.status === 404);
  c.close();
});

test("project record upgrade twice preserves existing identities, private events, handoffs and finished history", (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-project-upgrade-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const before = new DatabaseSync(join(root, "channels.sqlite"));
  before.exec(`
    CREATE TABLE channels(id TEXT PRIMARY KEY,title TEXT,purpose TEXT,projectPath TEXT,invite TEXT UNIQUE,createdAt INTEGER,archived INTEGER,orchestratorId TEXT,endedAt INTEGER);
    CREATE TABLE agents(id TEXT PRIMARY KEY,channelId TEXT,name TEXT,engine TEXT,secretHash TEXT UNIQUE,work TEXT,phase TEXT,updatedAt INTEGER,lastSeen INTEGER,joinedAt INTEGER,leftAt INTEGER,managed INTEGER,runtime TEXT);
    CREATE TABLE channel_tasks(channelId TEXT,id TEXT COLLATE NOCASE,version INTEGER,data TEXT,PRIMARY KEY(channelId,id));
    CREATE TABLE channel_events(id INTEGER PRIMARY KEY AUTOINCREMENT,channelId TEXT,type TEXT,authorId TEXT,recipientId TEXT,payload TEXT,createdAt INTEGER);
    INSERT INTO channels VALUES ('active','Active','','','original-invite',1,0,'lead',NULL),('finished','Done','','','done-invite',1,0,NULL,22);
    INSERT INTO agents VALUES ('owner','active','Ada','codex','owner-hash','','idle',3,3,2,NULL,0,''),
      ('lead','active','Lead','claude','lead-hash','','idle',3,3,2,NULL,1,''),
      ('next','active','Ben','codex','next-hash','','idle',4,4,3,NULL,0,''),
      ('left','active','Gone','codex','gone-hash','','idle',4,4,2,4,0,'');
    INSERT INTO channel_events VALUES (12,'active','message','owner','next','{"text":"For the recipient"}',8);
  `);
  const oldTask = { id: "COB-6", channelId: "active", version: 4, title: "Carry on", status: "handoff_pending",
    assigneeId: "owner", acceptedBy: "owner", acceptedAt: 5, handoff: { to: "next", from: "owner", note: "Finish it" } };
  before.prepare("INSERT INTO channel_tasks VALUES(?,?,?,?)").run("active", oldTask.id, oldTask.version, JSON.stringify(oldTask));
  before.close();
  let currentPeriod, seat, link;
  for (let attempt = 0; attempt < 2; attempt++) {
    const c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
    try {
      const active = c.snapshot("active"), finished = c.snapshot("finished");
      assert.equal(active.channel.title, "Active");
      assert.equal(active.channel.titleRequestId, null, "never ask to rename an existing project");
      assert.equal(finished.channel.titleRequestId, null);
      assert.equal(active.seats.length, 3);
      assert.equal(active.agents.find((a) => a.id === "left").seatId, null);
      assert.equal(active.seats.find((s) => s.hostKind === "managed").agentId, null);
      assert.equal(active.currentPeriod.id, currentPeriod ??= active.currentPeriod.id);
      assert.equal(c.channel("active").invite, "original-invite");
      const owner = c.agent("active", "owner");
      assert.equal(c.reader(link ??= c.readKey(owner)).id, "owner");
      const task = c.tasks.get("active", oldTask.id);
      assert.equal(task.version, 4);
      assert.equal(task.acceptedBy, "owner");
      assert.equal(task.assigneeSeatId, seat ??= active.agents.find((a) => a.id === "owner").seatId);
      assert.equal(task.handoff.toSeatId, active.agents.find((a) => a.id === "next").seatId);
      assert.equal(c.history("active", owner).events.find((e) => e.id === 12).authorId, "owner");
      assert.equal(finished.currentPeriod, null);
      assert.deepEqual(finished.seats, []);
      assert.deepEqual(c.periods.list("finished"), []);
      assert.deepEqual(c.all("PRAGMA foreign_key_check"), []);
    } finally { c.close(); }
  }
});

test("saved seat folders and profiles survive restart and leave; Remove retires invited seats", async (t) => {
  const f = await fixture(t), id = await f.create(), path = "/api/channels/" + id;
  const member = await f.joinAgent(id, "Alice");
  const seatPath = path + "/seats/" + member.self.seatId;
  const { root } = f.app.channels, chosen = join(root, "my-project");
  mkdirSync(chosen);
  const selected = await f.call(seatPath, {
    action: "edit", version: member.seats[0].version, name: "June", roles: ["Editor"], model: "next-model", requestedCwd: chosen,
  });
  assert.equal(selected.status, 200);
  const managedDir = (await f.call(path + "/seats", { name: "Builder", engine: "codex" })).data;
  writeFileSync(join(managedDir.cwd, "work.txt"), "draft");
  assert.equal((await f.call(path + "/seats/preview?requestedCwd=missing")).status, 400);
  await f.call(path + "/identity", { model: "live-model", effort: "high" }, member.token);
  await f.restart();
  const snapshot = (await f.call(path)).data;
  const profile = snapshot.seats.find((s) => s.id === member.self.seatId);
  assert.equal(profile.cwd, chosen);
  assert.equal(profile.model, "next-model");
  assert.equal(profile.effort, "high");
  assert.equal(snapshot.agents[0].name, "June");
  assert.deepEqual(snapshot.agents[0].assignedRoles, ["Editor"]);
  assert.ok(existsSync(join(managedDir.cwd, "work.txt")));
  await f.call(path + "/agents/" + member.self.id + "/remove", {});
  const retired = (await f.call(path)).data.seats.find((s) => s.id === profile.id);
  assert.equal(retired.agentId, null);
  assert.ok(retired.retiredAt);
  await f.call(path + "/delete", {});
  assert.ok(existsSync(chosen));
  assert.equal(existsSync(managedDir.cwd), false);
});

test("only the orchestrator gets the orchestrator guidance in its snapshot", async (t) => {
  const f = await fixture(t), id = await f.create();
  const alice = await f.joinAgent(id, "Alice"), bob = await f.joinAgent(id, "Bob");
  const c = f.app.channels;
  c.assignOrchestrator(id, alice.self.id);
  assert.ok(c.channel(id).orchestratorGuidance, "the channel has guidance");
  assert.ok(c.snapshot(id, c.agent(id, alice.self.id)).channel.orchestratorGuidance);
  assert.equal(c.snapshot(id, c.agent(id, bob.self.id)).channel.orchestratorGuidance, undefined);
  assert.ok(c.snapshot(id).channel.orchestratorGuidance, "the Human's view keeps it");
});

test("Send to follows the orchestrator as the roster changes unless the Human made a choice", () => {
  const channel = { id: "c", currentPeriodId: "p1" };
  const agents = [{ id: "a", name: "Alice" }];
  let selection = null, saved = null;
  function refresh(orchestratorId, draftTo) {
    channel.orchestratorId = orchestratorId;
    selection = recipientSelection(recipientOptions(agents, orchestratorId), channel, selection, () => saved, draftTo);
    return selection.value;
  }
  assert.equal(refresh(null), "everyone");
  assert.equal(refresh("a"), "a", "existing agent appointed");
  assert.equal(refresh("b"), "everyone", "waiting for the new agent to join");
  agents.push({ id: "b", name: "Orchestrator" });
  assert.equal(refresh("b"), "b", "orchestrator joined");
  assert.equal(refresh("a", "b"), "b", "a DM draft stays with its original recipient");
  assert.equal(refresh("a"), "a", "previous orchestrator is still present");
  saved = { periodId: "p1", to: "everyone" };
  assert.equal(refresh("a"), "a", "another tab cannot redirect this draft");
  selection.chosen = saved;
  assert.equal(refresh("b"), "everyone", "explicit broadcast stays selected");
  channel.currentPeriodId = "p2";
  assert.equal(refresh("b"), "b", "new work session restores the default");
  agents[1].leftAt = 1;
  assert.equal(refresh("a", "b"), "", "a departed recipient never turns a draft into a broadcast or a DM to a replacement");
  assert.equal(refresh("b"), "everyone");
});

test("the Human's messages go to the orchestrator by default; a recipient the Human picks stays for that work session", () => {
  const options = recipientOptions([{ id: "o", name: "Orchestrator" }, { id: "b", name: "Bob" }], "o");
  assert.equal(composerRecipient(options, { orchestratorId: "o" }), "o", "the orchestrator by default");
  assert.equal(composerRecipient(options, { orchestratorId: null }), "everyone", "no orchestrator: everyone");
  assert.equal(composerRecipient(options, { orchestratorId: "gone" }), "everyone", "an orchestrator not in the channel");
  const pick = (to, periodId) => ({ to, periodId });
  assert.equal(composerRecipient(options, { orchestratorId: "o", chosen: pick("everyone", "p1"), periodId: "p1" }), "everyone", "the Human's choice stays");
  assert.equal(composerRecipient(options, { orchestratorId: "o", chosen: pick("b", "p1"), periodId: "p1" }), "b");
  assert.equal(composerRecipient(options, { orchestratorId: "o", chosen: pick("everyone", "p1"), periodId: "p2" }), "o", "a new work session starts at the default again");
  assert.equal(composerRecipient(options, { orchestratorId: "o", chosen: pick("left", "p1"), periodId: "p1" }), "o", "a chosen member who left");
  // Another tab's pick is saved for every tab, but a refresh keeps this tab's draft recipient.
  assert.equal(composerRecipient(options, { orchestratorId: "o", chosen: pick("everyone", "p1"), periodId: "p1", current: "b" }), "b");
  assert.equal(composerRecipient(options, { orchestratorId: "o", chosen: pick("everyone", "p1"), periodId: "p1", current: "left" }), "everyone", "this tab's recipient left");
});
