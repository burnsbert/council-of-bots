import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startServer } from "../src/server.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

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
  await f.call(`/api/channels/${id}/orchestrator`, { agentId: alice.self.id });
  await f.call(`/api/channels/${id}/agents/${alice.self.id}/rename`, {
    name: "Lucy",
  });
  const inbox = await f.call(
    `/api/channels/${id}/history`,
    undefined,
    alice.token,
  );
  assert.equal(inbox.data.self.name, "Lucy");
  assert.ok(inbox.data.events.some((e) => e.type === "agent.renamed"));
  assert.equal(inbox.data.orchestratorId, alice.self.id);
  await f.restart();
  const restored = await f.call(`/api/channels/${id}`, undefined, alice.token);
  assert.equal(restored.data.self.name, "Lucy");
  assert.equal(restored.data.self.work, "Implementing API in src/api.js");
  assert.equal(restored.data.channel.orchestratorId, alice.self.id);
  assert.ok(!JSON.stringify(restored.data).includes("secretHash"));
  assert.ok(!JSON.stringify(restored.data).includes("invite"));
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
  assert.equal(c.cursor, human.cursor);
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
    path + `/history?after=${c.cursor}&wait=2`,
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
    name: "Lucy",
  });
  assert.equal(launched.status, 200);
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
  await f.call(path + `/agents/${launched.data.id}/rename`, { name: "Iris" });
  await f.call(
    path + "/messages",
    { text: "Please coordinate this", to: "orchestrator" },
    bob.token,
  );
  await settle(
    () =>
      turns.length === 2 &&
      f.app.channels.agent(id, launched.data.id).runtime === "idle",
  );
  assert.equal(turns[1].prompt.self.name, "Iris");
  assert.equal(turns[1].prompt.replyTo, bob.self.id);
  await f.call(path + "/messages", { text: "slow-work" });
  await settle(() => turns.length === 3);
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
    "channel_history",
    "channel_message",
    "channel_status",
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
