import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "../src/server.js";
import { AgentSession } from "../src/adapters.js";
import { parseBidReply } from "../src/participants.js";
import {
  EngineCatalog,
  findEngine,
  parseAntigravityModels,
  parseCliModelLines,
} from "../src/engines.js";
import { JsonProcess } from "../src/process.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// All fake OpenCode subprocesses must write only inside this test home.
const providerHome = mkdtempSync(join(tmpdir(), "council-provider-test-"));
process.env.COUNCIL_HOME = providerHome;
test.after(() => rmSync(providerHome, { recursive: true, force: true }));

const eventually = async (predicate) => {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, "Timed out waiting for session state");
    await new Promise((r) => setTimeout(r, 10));
  }
};
const catalog = {
  resolve: async (engine, model, effort) => {
    if (
      engine !== "codex" ||
      model !== "test-model" ||
      (effort && effort !== "low")
    )
      throw new Error("Unsupported engine, model, or effort");
    return {
      engine: { executable: { command: process.execPath, args: [] } },
      model: { id: model, resolvedModel: model, defaultEffort: "low" },
    };
  },
};
async function fixture(t, factory) {
  const root = mkdtempSync(join(tmpdir(), "converso-managed-"));
  const sessions = [];
  const app = await startServer({
    root,
    port: 0,
    personasDir: join(root, "personas"),
    participantOptions: {
      catalog,
      sessionFactory: (c) => {
        const s = factory?.(c) || {
          start: async () => {},
          turn: async (text) => {
            s.prompts.push(text);
            return `${c.instructions.match(/You are (\w+)/)[1]} reply`;
          },
          stop: async () => {
            s.stopped = true;
          },
          prompts: [],
        };
        const contribution = s.turn;
        s.turn = (text) =>
          text.startsWith("ROUND ZERO")
            ? Promise.resolve("Prepared")
            : text.startsWith("BID REQUEST")
              ? Promise.resolve("5")
              : text.startsWith("WRAP-UP SUMMARY")
                ? Promise.resolve(
                    "Discussion summary: the agents reviewed the tradeoffs; remaining questions are open.",
                  )
                : contribution.call(s, text);
        sessions.push(s);
        return s;
      },
    },
  });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const roomId = app.store.create({
    title: "Managed test",
    roundBudget: 1,
  }).room.id;
  return {
    app,
    root,
    roomId,
    sessions,
    add: (name, extra = {}) =>
      app.participants.add(roomId, {
        name,
        engine: "codex",
        model: "test-model",
        effort: "low",
        ...extra,
      }),
  };
}
test("round allowances survive messages and extensions while teammates are starting", async (t) => {
  let ready;
  const { app, roomId, add } = await fixture(t, () => ({
    start: () =>
      new Promise((resolve) => {
        ready = resolve;
      }),
    turn: async () => "A useful contribution",
    stop: async () => {
      ready?.();
    },
  }));
  const a = await add("Lucy");
  app.participants.queue(roomId, 3);
  app.store.human(roomId, "Consider this too");
  app.participants.queue(roomId, 2);
  assert.equal(app.participants.roundState(roomId).total, 5);
  ready();
  await eventually(
    () => a.status === "idle" && !app.participants.roundState(roomId).active,
  );
  assert.equal(a.turns, 5);
  assert.equal(app.participants.roundState(roomId).completed, 5);
});

test("failed or stopped queued startups settle their round state", async (t) => {
  for (const action of ["fail", "stop"]) {
    let rejectStart;
    const { app, roomId, add } = await fixture(t, () => ({
      start: () =>
        new Promise((_, reject) => {
          rejectStart = reject;
        }),
      turn: async () => "Should not run",
      stop: async () => {
        rejectStart(new Error("Startup cancelled"));
      },
    }));
    const a = await add("Lucy");
    app.participants.queue(roomId, 3);
    if (action === "fail") rejectStart(new Error("Startup failed"));
    else await app.participants.control(roomId, a.id, "stop");
    await eventually(() => ["error", "stopped"].includes(a.status));
    assert.equal(app.participants.roundState(roomId).active, false, action);
    assert.equal(app.participants.roundState(roomId).remaining, 0, action);
  }
});

test("resuming one teammate starts a fresh round after a completed run", async (t) => {
  const { app, roomId, add } = await fixture(t);
  const a = await add("Lucy");
  await eventually(() => a.status === "idle");
  app.participants.queue(roomId, 3);
  await eventually(
    () => a.turns === 3 && !app.participants.roundState(roomId).active,
  );
  await app.participants.control(roomId, a.id, "pause");
  await app.participants.control(roomId, a.id, "resume");
  await eventually(
    () => a.turns === 4 && !app.participants.roundState(roomId).active,
  );
  assert.equal(app.participants.roundState(roomId).total, 1);
  assert.equal(app.participants.roundState(roomId).completed, 1);
});

test("a synchronous session construction failure becomes a recoverable participant error", async (t) => {
  const { app, roomId, add } = await fixture(t, () => {
    throw new Error("Cannot construct session");
  });
  const a = await add("Lucy");
  assert.equal(a.status, "error");
  assert.match(a.error, /Cannot construct session/);
  assert.equal(app.participants.live.size, 0);
  assert.ok(app.store.snapshot(roomId).members[0].leftAt);
});

test("ACP startup cannot silently ignore the requested model or effort", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-acp-selection-"));
  const sessions = [];
  t.after(async () => {
    await Promise.all(sessions.map((s) => s.stop()));
    rmSync(root, { recursive: true, force: true });
  });
  const script = join(root, "selection.cjs");
  writeFileSync(
    script,
    `
const mode = process.argv[2];
const send = (id, result) => process.stdout.write(JSON.stringify({jsonrpc: "2.0", id, result}) + "\\n");
require("node:readline").createInterface({input: process.stdin}).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") send(m.id, {protocolVersion: 1});
  else if (m.method === "session/new") send(m.id, {
    sessionId: "selection-test",
    ...(mode === "unsupported" ? {} : {models: {currentModelId: "default", availableModels: [{modelId: "chosen"}]}}),
  });
  else if (m.method === "session/set_model" && mode === "rejected")
    process.stdout.write(JSON.stringify({jsonrpc: "2.0", id: m.id, error: {code: -32602, message: "Model access denied"}}) + "\\n");
  else send(m.id, {});
});
`,
  );
  for (const [mode, effort, error] of [
    ["rejected", "", /Model access denied/],
    ["unsupported", "", /model selection/i],
    ["legacy", "high", /thinking level/i],
    ["legacy", "", null],
  ]) {
    const session = new AgentSession({
      engine: "grok",
      model: "chosen",
      effort,
      workspace: root,
      bindingPath: join(root, "binding.json"),
      instructions: "Test",
      executable: { command: process.execPath, args: [script, mode] },
    });
    sessions.push(session);
    if (error) await assert.rejects(session.start(), error);
    else await session.start();
    await session.stop();
  }
});

test("managed session receives the selected temperament with persona instructions", async (t) => {
  const configs = [];
  const { add, app, roomId } = await fixture(t, (config) => {
    configs.push(config);
    return {
      start: async () => {},
      turn: async () => "[quiet]",
      stop: async () => {},
    };
  });
  const a = await add("Ignored", {
    personaId: "hugo.md",
    temperament: "analytical",
  });
  const b = await add("Ignored", { personaId: "verity.md" });
  assert.equal(a.temperament.id, "analytical");
  assert.equal(b.temperament.id, "challenging");
  await eventually(() => configs.length === 2);
  assert.match(configs[0].personaInstructions, /# Hugo/);
  assert.match(
    configs[0].personaInstructions,
    /Adopt an analytical temperament/,
  );
  assert.match(configs[1].instructions, /Adopt a challenging temperament/);
  assert.equal(
    app.store.snapshot(roomId).members.find((m) => m.id === a.id).temperament
      .id,
    "analytical",
  );
  await assert.rejects(
    add("Invalid", { temperament: "reckless" }),
    /Unknown temperament/,
  );
});

test("same engine launches independent personas and bounded rounds see previous teammates", async (t) => {
  const { app, roomId, sessions, add } = await fixture(t);
  const a = await add("Ignored", { personaId: "archie.md" }),
    b = await add("Ignored", { soulId: "ward.md" });
  assert.equal(b.name, "Ward");
  assert.equal(a.name, "Archie");
  assert.notEqual(a.id, b.id);
  await eventually(() =>
    app.participants.list(roomId).every((p) => p.status === "idle"),
  );
  app.store.human(roomId, "Compare the tradeoffs");
  await eventually(() =>
    app.participants
      .list(roomId)
      .every((p) => p.turns === 1 && p.status === "idle"),
  );
  assert.match(sessions[1].prompts[0], /Archie reply/);
  assert.equal(
    app.store.history(roomId).events.filter((e) => e.type === "message").length,
    4,
  );
  assert.equal(
    app.store.history(roomId).events.filter((e) => e.payload.kind === "summary")
      .length,
    1,
  );
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(
    sessions[0].prompts.length,
    1,
    "Agent replies cannot start another round",
  );
  app.participants.queue(roomId);
  await eventually(() =>
    app.participants
      .list(roomId)
      .every((p) => p.turns === 2 && p.status === "idle"),
  );
  assert.equal(sessions[0].prompts.length, 2);
  const aEntry = app.participants.live.get(a.id);
  const aBinding = aEntry.config.bindingPath;
  assert.ok(!aBinding.startsWith(aEntry.config.workspace));
  await app.participants.control(roomId, a.id, "stop");
  assert.ok(sessions[0].stopped);
  assert.ok(
    app.store.snapshot(roomId).members.find((m) => m.id === a.id).leftAt,
  );
  assert.ok(!existsSync(aBinding));
  assert.ok(!app.participants.live.has(a.id));
});
test("stop during inference fences a late result; pause/resume preserves identity", async (t) => {
  let complete;
  const { app, roomId, add } = await fixture(t, () => ({
    start: async () => {},
    turn: () =>
      new Promise((r) => {
        complete = r;
      }),
    stop: async () => {
      complete?.("late reply");
    },
  }));
  const a = await add("Lucy");
  await eventually(() => a.status === "idle");
  app.store.human(roomId, "Think about this");
  await eventually(() => a.status === "thinking");
  await app.participants.control(roomId, a.id, "pause");
  assert.equal(a.status, "paused");
  assert.equal(
    app.store.history(roomId).events.filter((e) => e.type === "message").length,
    1,
  );
  await app.participants.control(roomId, a.id, "resume");
  await eventually(() => a.status === "thinking");
  await app.participants.control(roomId, a.id, "stop");
  assert.equal(a.status, "stopped");
  assert.equal(
    app.store.history(roomId).events.filter((e) => e.type === "message").length,
    1,
  );
});
test("invalid launch choices and duplicate persona names fail before spawning", async (t) => {
  const { app, roomId, add, sessions } = await fixture(t);
  await assert.rejects(add("Alex", { effort: "ultra" }), /Unsupported/);
  assert.equal(sessions.length, 0);
  await add("Ignored", { personaId: "yui.md" });
  await assert.rejects(add("Else", { personaId: "yui.md" }), /already active/);
  assert.equal(sessions.length, 1);
  const response = await fetch(`${app.url}/api/rooms/${roomId}/participants`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(response.status, 401);
});
test("bound MCP can publish as its existing member without joining or exposing credentials", async (t) => {
  const { app, roomId, add } = await fixture(t);
  const a = await add("Elias");
  await eventually(() => a.status === "idle");
  const p = app.participants.live.get(a.id);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../src/bound-mcp.js", import.meta.url))],
    env: { ...process.env, COUNCIL_BINDING: p.config.bindingPath },
    stderr: "pipe",
  });
  const client = new Client({ name: "bound-test", version: "1" });
  t.after(() => client.close());
  await client.connect(transport);
  const names = (await client.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes("room"));
  assert.ok(!names.includes("join") && !names.includes("speak"));
  const roomResult = await client.callTool({ name: "room", arguments: {} });
  assert.ok(!roomResult.isError);
  assert.equal(JSON.parse(roomResult.content[0].text).room.id, roomId);
  const cursor = app.store.snapshot(roomId).cursor;
  const historyResult = await client.callTool({
    name: "history",
    arguments: { after: cursor },
  });
  assert.ok(!historyResult.isError);
  assert.deepEqual(JSON.parse(historyResult.content[0].text).events, []);
  const claim = await client.callTool({
    name: "claim_artifact",
    arguments: { path: "findings.md" },
  });
  const lease = JSON.parse(claim.content[0].text);
  const result = await client.callTool({
    name: "publish_artifact",
    arguments: {
      path: "findings.md",
      token: lease.token,
      version: lease.version,
      content: "Verified bound identity",
    },
  });
  assert.ok(!result.isError, result.content[0].text);
  assert.equal(app.store.readArtifact(roomId, "findings.md").updatedBy, a.id);
  assert.ok(
    !JSON.stringify(app.participants.list(roomId)).includes(p.joined.token),
  );
  // Version conflict through bound MCP preserves status and details.version.
  const lease2 = JSON.parse(
    (
      await client.callTool({
        name: "claim_artifact",
        arguments: { path: "findings.md" },
      })
    ).content[0].text,
  );
  const conflict = await client.callTool({
    name: "publish_artifact",
    arguments: {
      path: "findings.md",
      token: lease2.token,
      version: 0,
      content: "stale",
    },
  });
  assert.ok(conflict.isError);
  const conflictBody = JSON.parse(conflict.content[0].text);
  assert.equal(conflictBody.status, 409);
  assert.equal(conflictBody.details.version, 1);
  // Pausing releases any artifact lease held by the managed session.
  await app.participants.control(roomId, a.id, "pause");
  assert.equal(app.store.snapshot(roomId).leases.length, 0);
  const blocked = await client.callTool({
    name: "claim_artifact",
    arguments: { path: "blocked.md" },
  });
  assert.ok(blocked.isError);
});
test("native adapters parse fragmented streams and retain independent conversations across turns", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "converso-adapter-"));
  const sessions = [];
  t.after(async () => {
    await Promise.all(sessions.map((s) => s.stop()));
    rmSync(root, { recursive: true, force: true });
  });
  const bindingPath = join(root, "binding.json");
  writeFileSync(bindingPath, "{}");
  for (const engine of [
    "codex",
    "claude",
    "antigravity",
    "cursor",
    "grok",
    "opencode",
    "opencode2",
    "copilot",
    "vibe",
  ]) {
    const s = new AgentSession({
      engine,
      model: "test",
      effort: "low",
      workspace: root,
      bindingPath,
      instructions: "Test only",
      executable: {
        command: process.execPath,
        args: [
          fileURLToPath(
            new URL("../fixtures/agent-protocol.cjs", import.meta.url),
          ),
          engine,
        ],
      },
    });
    sessions.push(s);
    await s.start();
    let accepted = 0;
    assert.equal(await s.turn("first", { onAccepted: () => accepted++ }), `Native ${engine} final reply`);
    assert.equal(accepted, 1, `${engine} confirms prompt acceptance exactly once`);
    const id = s.sessionId;
    assert.equal(await s.turn("second"), `Native ${engine} final reply`);
    assert.equal(s.sessionId, id);
    await s.stop();
    assert.ok(s.p.closed);
  }
});
test("catalog validates per-model efforts and preserves Antigravity's exact model variants", async () => {
  const models = parseAntigravityModels(
    "Loading models...\nmodel-one-low\tModel One (Low)\nmodel-one-high\tModel One (High)\nother\tOther model\n",
  );
  assert.deepEqual(
    models.map((m) => m.efforts),
    [["low"], ["high"], []],
  );
  const c = new EngineCatalog();
  c.cache = {
    at: Date.now(),
    engines: [{ id: "antigravity", installed: true, models }],
  };
  await assert.rejects(
    c.resolve("antigravity", "model-one-low", "high"),
    /does not support/,
  );
  assert.equal(
    (await c.resolve("antigravity", "model-one-high", "high")).model.id,
    "model-one-high",
  );
});

test("messages arriving during a turn coalesce without starving already queued teammates", async (t) => {
  let finishFirst;
  const order = [];
  const { app, roomId, add } = await fixture(t, (c) => {
    const name = c.instructions.match(/You are (\w+)/)[1];
    let turns = 0;
    return {
      start: async () => {},
      stop: async () => {},
      turn: async () => {
        order.push(name);
        if (name === "Alex" && ++turns === 1)
          return new Promise((r) => {
            finishFirst = r;
          });
        return `${name} response`;
      },
    };
  });
  await add("Alex");
  await add("Jamie");
  await eventually(() =>
    app.participants.list(roomId).every((p) => p.status === "idle"),
  );
  app.store.human(roomId, "First question");
  await eventually(() => !!finishFirst);
  app.store.human(roomId, "Additional context");
  app.store.human(roomId, "One more constraint");
  finishFirst("Alex response");
  await eventually(() =>
    app.participants.list(roomId).every((p) => p.status === "idle"),
  );
  assert.deepEqual(order, ["Alex", "Jamie", "Alex", "Jamie"]);
});

test("startup and inference failures end presence and expose a recoverable session error", async (t) => {
  for (const stage of ["start", "turn"]) {
    let bindingPath;
    const { app, roomId, add } = await fixture(t, (c) => {
      bindingPath = c.bindingPath;
      return {
        start: async () => {
          if (stage === "start") throw new Error("Authentication expired");
        },
        turn: async () => {
          throw new Error("Model quota exhausted");
        },
        stop: async () => {},
      };
    });
    const p = await add("Theo");
    if (stage === "turn") {
      await eventually(() => p.status === "idle");
      app.store.human(roomId, "Hello");
    }
    await eventually(() => p.status === "error");
    assert.match(p.error, /Authentication expired|Model quota exhausted/);
    assert.ok(app.store.snapshot(roomId).members[0].leftAt);
    assert.ok(bindingPath && !existsSync(bindingPath));
    assert.ok(!app.participants.live.has(p.id));
  }
});

test("archive stops managed sessions and restart retains metadata without launching work", async (t) => {
  const { app, root, roomId, sessions, add } = await fixture(t);
  const p = await add("Morgan");
  await eventually(() => p.status === "idle");
  const response = await fetch(`${app.url}/api/rooms/${roomId}/archive`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${app.browserToken}`,
    },
    body: JSON.stringify({ archived: true }),
  });
  assert.equal(response.status, 200);
  assert.ok(sessions[0].stopped);
  assert.equal(p.status, "stopped");
  await app.close();
  const next = await startServer({
    root,
    port: 0,
    participantOptions: {
      sessionFactory: () => {
        throw new Error("Must not restart inference");
      },
    },
  });
  try {
    assert.equal(next.participants.list(roomId)[0].name, "Morgan");
    assert.equal(next.participants.list(roomId)[0].status, "stopped");
    assert.equal(next.participants.live.size, 0);
  } finally {
    await next.close();
  }
});

test("archive rejects active external members without stopping managed teammates", async (t) => {
  const { app, roomId, sessions, add } = await fixture(t);
  const p = await add("Archie");
  await eventually(() => p.status === "idle");
  const external = app.store.join(roomId, {
    name: "Charlie",
    engine: "Codex",
    model: "external",
  });
  const blocked = await fetch(`${app.url}/api/rooms/${roomId}/archive`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${app.browserToken}`,
    },
    body: JSON.stringify({ archived: true }),
  });
  assert.equal(blocked.status, 409);
  assert.equal(p.status, "idle");
  assert.ok(!sessions[0].stopped);
  app.store.leave(external.member.id, "left");
  const ok = await fetch(`${app.url}/api/rooms/${roomId}/archive`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${app.browserToken}`,
    },
    body: JSON.stringify({ archived: true }),
  });
  assert.equal(ok.status, 200);
  assert.ok(sessions[0].stopped);
  assert.equal(p.status, "stopped");
});

test("FIFO drain order holds with unqueued other-room participants and [quiet] suppresses posting", async (t) => {
  let finishFirst;
  const order = [];
  const { app, roomId, add } = await fixture(t, (c) => {
    const name = c.instructions.match(/You are (\w+)/)[1];
    let turns = 0;
    return {
      start: async () => {},
      stop: async () => {},
      turn: async () => {
        order.push(name);
        if (name === "Alex" && ++turns === 1)
          return new Promise((r) => {
            finishFirst = r;
          });
        if (name === "Jamie") return "`[QUIET]`";
        return `${name} response`;
      },
    };
  });
  const otherRoom = app.store.create({ title: "Idle room" }).room.id;
  await app.participants.add(otherRoom, {
    name: "Zoe",
    engine: "codex",
    model: "test-model",
    effort: "low",
  });
  await add("Alex");
  await add("Jamie");
  await eventually(
    () =>
      app.participants.list(roomId).every((p) => p.status === "idle") &&
      app.participants.list(otherRoom).every((p) => p.status === "idle"),
  );
  app.store.human(roomId, "First");
  await eventually(() => !!finishFirst);
  app.store.human(roomId, "Follow-up");
  finishFirst("Alex response");
  await eventually(() =>
    app.participants.list(roomId).every((p) => p.status === "idle"),
  );
  assert.deepEqual(order, ["Alex", "Jamie", "Alex", "Jamie"]);
  const messages = app.store
    .history(roomId)
    .events.filter((e) => e.type === "message");
  assert.ok(!messages.some((m) => m.payload.author.name === "Jamie"));
});

test("adapters handle permissions approval schema, JSON null lines, Antigravity turn-1 instructions, large Claude personas, and dead-process turns", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "converso-proto-"));
  const sessions = [];
  t.after(async () => {
    await Promise.all(sessions.map((s) => s.stop()));
    rmSync(root, { recursive: true, force: true });
  });
  const bindingPath = join(root, "binding.json");
  writeFileSync(bindingPath, "{}");
  const script = join(root, "mock-cli.cjs");
  writeFileSync(
    script,
    `
const readline = require("node:readline");
const mode = process.argv[2];
const send = (v) => process.stdout.write(JSON.stringify(v) + "\\n");
const rl = readline.createInterface({ input: process.stdin });
let permResponse = null;
let cmdResponse = null;
const prompts = [];
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (mode === "codex") {
    if (m.method === "initialize") {
      process.stdout.write("null\\n42\\n");
      send({ id: m.id, result: {} });
    } else if (m.method === "thread/start") {
      send({ id: m.id, result: { thread: { id: "t1" } } });
    } else if (m.method === "turn/start") {
      send({ id: m.id, result: { turn: { id: "u1" } } });
      send({ id: 901, method: "item/permissions/requestApproval", params: {} });
      send({ id: 902, method: "item/commandExecution/requestApproval", params: {} });
    } else if (m.id === 901) {
      permResponse = m.result;
    } else if (m.id === 902) {
      cmdResponse = m.result;
      send({
        method: "item/completed",
        params: {
          threadId: "t1",
          item: {
            type: "agentMessage",
            phase: "final_answer",
            text: JSON.stringify({ permResponse, cmdResponse }),
          },
        },
      });
      send({ method: "turn/completed", params: { threadId: "t1", turn: { id: "u1", status: "completed" } } });
    }
  } else if (mode === "claude") {
    if (m.type === "control_request") {
      send({ type: "control_response", response: { request_id: m.request_id, subtype: "success", response: { models: [] } } });
    } else if (m.type === "user") {
      prompts.push(m.message.content);
      send({ type: "result", session_id: "c1", result: "len:" + m.message.content.length, is_error: false });
    }
  } else if (mode === "antigravity" && m.event === "user") {
    prompts.push(m.message.content);
    send({ event: "result", result: { conversation_id: "a1", status: "SUCCESS", response: "turn:" + prompts.length + ":" + m.message.content } });
  }
});
`,
  );
  // Codex permissions approval schema + JSON null line survival.
  const codex = new AgentSession({
    engine: "codex",
    model: "m",
    effort: "low",
    workspace: root,
    bindingPath,
    instructions: "SYS",
    executable: { command: process.execPath, args: [script, "codex"] },
  });
  sessions.push(codex);
  await codex.start();
  const codexReply = JSON.parse(await codex.turn("hi"));
  assert.deepEqual(codexReply.permResponse, { permissions: {} });
  assert.deepEqual(codexReply.cmdResponse, { decision: "decline" });
  await codex.stop();

  // Antigravity sends instructions only on turn 1, not turn 2.
  const agy = new AgentSession({
    engine: "antigravity",
    model: "m",
    effort: "",
    workspace: root,
    bindingPath,
    instructions: "UNIQUE_PERSONA_MARKER",
    executable: { command: process.execPath, args: [script, "antigravity"] },
  });
  sessions.push(agy);
  await agy.start();
  const t1 = await agy.turn("first");
  const t2 = await agy.turn("second");
  assert.ok(t1.includes("UNIQUE_PERSONA_MARKER"));
  assert.ok(!t2.includes("UNIQUE_PERSONA_MARKER"));
  assert.ok(t2.includes("second"));
  // Dead process turn rejects cleanly without unhandled promise rejection.
  await agy.p.stop();
  await assert.rejects(agy.turn("after-crash"));

  // Claude with a 40 KiB persona does not hit Windows ENAMETOOLONG.
  const bigPersona = "Persona detail ".repeat(2800);
  const claude = new AgentSession({
    engine: "claude",
    model: "m",
    effort: "",
    workspace: root,
    bindingPath,
    baseInstructions: "BASE_RULES",
    personaInstructions: bigPersona,
    instructions: `BASE_RULES\n${bigPersona}`,
    executable: { command: process.execPath, args: [script, "claude"] },
  });
  sessions.push(claude);
  await claude.start();
  const claudeReply1 = await claude.turn("hello");
  const len1 = Number(claudeReply1.replace("len:", ""));
  if (process.platform === "win32") assert.ok(len1 > 40000);
  else assert.equal(len1, 5);
  const claudeReply2 = await claude.turn("second");
  assert.equal(claudeReply2, "len:6");
  await claude.stop();

  // JsonProcess handles JSON null lines cleanly.
  const jp = new JsonProcess(process.execPath, [
    "-e",
    'console.log("null"); console.log(JSON.stringify({ ok: true }));',
  ]);
  const msg = await jp.waitFor((m) => m.ok === true, 5000);
  assert.equal(msg.ok, true);
  await jp.exit;
});

test("findEngine validates executable overrides and ignores empty PATH segments", (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-engine-"));
  const origCouncilOverride = process.env.COUNCIL_CODEX_PATH;
  const origOverride = process.env.CONVERSO_CODEX_PATH;
  const origPath = process.env.PATH;
  const origCwd = process.cwd();
  t.after(() => {
    process.chdir(origCwd);
    if (origCouncilOverride === undefined)
      delete process.env.COUNCIL_CODEX_PATH;
    else process.env.COUNCIL_CODEX_PATH = origCouncilOverride;
    if (origOverride === undefined) delete process.env.CONVERSO_CODEX_PATH;
    else process.env.CONVERSO_CODEX_PATH = origOverride;
    if (origPath === undefined) delete process.env.PATH;
    else process.env.PATH = origPath;
    rmSync(root, { recursive: true, force: true });
  });
  delete process.env.CONVERSO_CODEX_PATH;
  const jsFile = join(root, "fake-codex.js");
  const shFile = join(root, "fake-codex.sh");
  const cmdFile = join(root, "fake-codex.cmd");
  const cwdDecoy = join(
    root,
    process.platform === "win32" ? "codex.exe" : "codex",
  );
  writeFileSync(jsFile, "console.log('ok');");
  writeFileSync(shFile, "#!/bin/sh\necho ok\n");
  writeFileSync(cmdFile, "@echo ok\r\n");
  writeFileSync(cwdDecoy, "not-a-real-binary");

  process.env.COUNCIL_CODEX_PATH = "relative/path.js";
  assert.throws(() => findEngine("codex"), /absolute/);
  process.env.COUNCIL_CODEX_PATH = root;
  assert.throws(() => findEngine("codex"), /absolute/);
  process.env.COUNCIL_CODEX_PATH = shFile;
  assert.throws(() => findEngine("codex"), /absolute/);
  process.env.COUNCIL_CODEX_PATH = cmdFile;
  assert.throws(() => findEngine("codex"), /absolute/);
  process.env.COUNCIL_CODEX_PATH = jsFile;
  const resolved = findEngine("codex");
  assert.equal(resolved.command, process.execPath);
  assert.equal(resolved.source, "Configured executable");
  assert.equal(findEngine("unknown-engine"), null);

  // Legacy CONVERSO_CODEX_PATH fallback also works.
  delete process.env.COUNCIL_CODEX_PATH;
  process.env.CONVERSO_CODEX_PATH = jsFile;
  assert.equal(findEngine("codex").source, "Configured executable");

  // Empty PATH segment must never resolve an executable from process.cwd().
  delete process.env.CONVERSO_CODEX_PATH;
  process.chdir(root);
  process.env.PATH = process.platform === "win32" ? ";;" : "::";
  const fromPath = findEngine("codex");
  assert.notEqual(fromPath?.path, cwdDecoy);

  // Cursor discovery on Windows resolves cursor-agent/versions/<latest>/index.js
  // and never misidentifies Grok's ~/.grok/bin/agent.exe as Cursor CLI.
  if (process.platform === "win32") {
    const origLocalAppData = process.env.LOCALAPPDATA;
    const origCursorOverride = process.env.COUNCIL_CURSOR_PATH;
    const origLegacyCursor = process.env.CONVERSO_CURSOR_PATH;
    t.after(() => {
      if (origLocalAppData === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = origLocalAppData;
      if (origCursorOverride === undefined)
        delete process.env.COUNCIL_CURSOR_PATH;
      else process.env.COUNCIL_CURSOR_PATH = origCursorOverride;
      if (origLegacyCursor === undefined)
        delete process.env.CONVERSO_CURSOR_PATH;
      else process.env.CONVERSO_CURSOR_PATH = origLegacyCursor;
    });
    delete process.env.COUNCIL_CURSOR_PATH;
    delete process.env.CONVERSO_CURSOR_PATH;
    const grokBin = join(root, ".grok", "bin");
    mkdirSync(grokBin, { recursive: true });
    writeFileSync(join(grokBin, "agent.exe"), "grok-agent-binary");
    const fakeLocal = join(root, "localappdata");
    const vOld = join(fakeLocal, "cursor-agent", "versions", "2026.05.01-aaa");
    const vNew = join(
      fakeLocal,
      "cursor-agent",
      "versions",
      "2026.11.20-12-00-00-bbb",
    );
    mkdirSync(vOld, { recursive: true });
    mkdirSync(vNew, { recursive: true });
    writeFileSync(join(vOld, "index.js"), "console.log('old');");
    writeFileSync(join(vNew, "index.js"), "console.log('new');");
    process.env.PATH = grokBin;
    process.env.LOCALAPPDATA = fakeLocal;
    const cursorFound = findEngine("cursor");
    assert.ok(cursorFound);
    assert.ok(cursorFound.path.endsWith("2026.11.20-12-00-00-bbb\\index.js"));
    assert.equal(cursorFound.command, process.execPath);
  }
});

test("room-level pause, resume, and shutdown suspend and end the chat cleanly", async (t) => {
  let finishTurn;
  const { app, roomId, sessions, add } = await fixture(t, () => ({
    start: async () => {},
    turn: () =>
      new Promise((r) => {
        finishTurn = r;
      }),
    stop: async () => {
      finishTurn?.("late reply");
    },
  }));
  const a = await add("Archie");
  const b = await add("Nina");
  await eventually(() =>
    app.participants.list(roomId).every((p) => p.status === "idle"),
  );
  app.store.human(roomId, "Start thinking");
  await eventually(() => a.status === "thinking");
  const post = (action, body = {}) =>
    fetch(`${app.url}/api/rooms/${roomId}/${action}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${app.browserToken}`,
      },
      body: JSON.stringify(body),
    });

  // Room-level pause suspends all active teammates without posting late replies.
  const paused = await post("pause");
  assert.equal(paused.status, 200);
  assert.equal((await paused.json()).paused, 2);
  assert.ok(app.participants.list(roomId).every((p) => p.status === "paused"));
  assert.equal(
    app.store.history(roomId).events.filter((e) => e.type === "message").length,
    1,
  );

  // Room-level resume restarts paused teammates.
  const resumed = await post("resume");
  assert.equal(resumed.status, 200);
  assert.equal((await resumed.json()).resumed, 2);
  await eventually(() =>
    app.participants.list(roomId).some((p) => p.status === "thinking"),
  );

  // Room-level shutdown with an external member stops managed teammates and reports remaining external count.
  const ext = app.store.join(roomId, {
    name: "Charlie",
    engine: "Codex",
    model: "ext",
  });
  const partial = await post("shutdown");
  assert.equal(partial.status, 200);
  assert.deepEqual(await partial.json(), {
    ok: true,
    stopped: 2,
    archived: false,
    remainingExternal: 1,
  });
  assert.ok(app.participants.list(roomId).every((p) => p.status === "stopped"));
  assert.equal(app.store.room(roomId).archived, 0);

  // Once external member leaves, shutdown archives/ends the chat cleanly.
  app.store.leave(ext.member.id, "left");
  const ended = await post("shutdown");
  assert.equal(ended.status, 200);
  assert.deepEqual(await ended.json(), {
    ok: true,
    stopped: 0,
    archived: true,
    remainingExternal: 0,
  });
  assert.equal(app.store.room(roomId).archived, 1);
  assert.ok(sessions.length >= 2);
});

test("multi-round continue runs N rounds, tracks exhausted state, adds rounds mid-run, and settles early on [quiet]", async (t) => {
  let quietAfter = 99;
  let count = 0;
  const { app, roomId, add } = await fixture(t, (c) => {
    const name = c.instructions.match(/You are (\w+)/)[1];
    return {
      start: async () => {},
      stop: async () => {},
      turn: async () => {
        count++;
        return count > quietAfter ? "[quiet]" : `${name} turn ${count}`;
      },
    };
  });
  await add("Alex");
  await add("Jamie");
  await eventually(() =>
    app.participants.list(roomId).every((p) => p.status === "idle"),
  );
  const post = (body) =>
    fetch(`${app.url}/api/rooms/${roomId}/continue`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${app.browserToken}`,
      },
      body: JSON.stringify(body),
    });

  // Reject invalid round counts.
  assert.equal((await post({ rounds: 0 })).status, 400);
  assert.equal((await post({ rounds: 51 })).status, 400);
  assert.equal((await post({ rounds: 1.5 })).status, 400);

  // Run 3 rounds consecutively.
  const res = await post({ rounds: 3 });
  assert.equal(res.status, 200);
  await eventually(() => {
    const r = app.participants.roundState(roomId);
    return !r.active && r.exhausted && r.completed === 3;
  });
  assert.equal(app.participants.roundState(roomId).total, 3);
  assert.equal(
    app.participants.list(roomId).every((p) => p.turns === 3),
    true,
  );

  // Multi-round settles early without burning remaining rounds when every teammate stays [quiet].
  quietAfter = count + 2; // round 1 speaks (2 turns), round 2 all [quiet] -> stops at 2 of 10
  const res2 = await post({ rounds: 10 });
  assert.equal(res2.status, 200);
  await eventually(() => {
    const r = app.participants.roundState(roomId);
    return !r.active && r.exhausted;
  });
  const settled = app.participants.roundState(roomId);
  assert.equal(settled.completed, 2);
  assert.equal(settled.total, 10);
  assert.equal(settled.stoppedEarly, "quiet");
  assert.equal(settled.remaining, 0);
});

test("Cursor CLI, Grok Build, and OpenCode v1/v2 discover per-model thinking levels via ACP and scope permissions to council_session", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-acp-"));
  const origCursor = process.env.COUNCIL_CURSOR_PATH;
  const origGrok = process.env.COUNCIL_GROK_PATH;
  const origOpencode = process.env.COUNCIL_OPENCODE_PATH;
  const origOpencode2 = process.env.COUNCIL_OPENCODE2_PATH;
  const sessions = [];
  t.after(async () => {
    await Promise.all(sessions.map((s) => s.stop()));
    if (origCursor === undefined) delete process.env.COUNCIL_CURSOR_PATH;
    else process.env.COUNCIL_CURSOR_PATH = origCursor;
    if (origGrok === undefined) delete process.env.COUNCIL_GROK_PATH;
    else process.env.COUNCIL_GROK_PATH = origGrok;
    if (origOpencode === undefined) delete process.env.COUNCIL_OPENCODE_PATH;
    else process.env.COUNCIL_OPENCODE_PATH = origOpencode;
    if (origOpencode2 === undefined) delete process.env.COUNCIL_OPENCODE2_PATH;
    else process.env.COUNCIL_OPENCODE2_PATH = origOpencode2;
    rmSync(root, { recursive: true, force: true });
  });
  const cliScript = join(root, "mock-acp.cjs");
  writeFileSync(
    cliScript,
    `
const readline = require("node:readline");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("mock-cli 1.2.3");
  process.exit(0);
}
if (args.includes("status")) {
  console.log("Logged in as test@example.com");
  process.exit(0);
}
const send = (v) => process.stdout.write(JSON.stringify(v) + "\\n");
const rl = readline.createInterface({ input: process.stdin });
let selectedModel = "grok-4.7";
let selectedEffort = "high";
let scopedDecision = null;
let grokToolDecision = null;
let channelToolDecisions = [];
let shellDecision = null;
let spoofedDecision = null;
let unknownCouncilDecision = null;
let promptCount = 0;
const makeOptions = (model) => {
  const base = [
    {
      id: "model",
      category: "model",
      type: "select",
      currentValue: model,
      options: [
        { value: "grok-4.7", name: "Grok 4.7" },
        { value: "grok-restricted", name: "Grok Restricted" },
        { value: "grok-fast", name: "Grok Fast" },
      ],
    },
  ];
  if (model === "grok-4.7") {
    base.push({
      id: "thought_level",
      category: "thought_level",
      type: "select",
      currentValue: selectedEffort,
      options: [
        { value: "low", name: "Low" },
        { value: "medium", name: "Medium" },
        { value: "high", name: "High" },
        { value: "xhigh", name: "Extra High" },
      ],
    });
  }
  return base;
};
rl.on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") {
    send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: 1 } });
  } else if (m.method === "session/new") {
    send({
      jsonrpc: "2.0",
      id: m.id,
      result: { sessionId: "acp-1", configOptions: makeOptions(selectedModel) },
    });
  } else if (m.method === "session/set_config_option") {
    if (m.params.configId === "model" && m.params.value === "grok-restricted") {
      send({
        jsonrpc: "2.0",
        id: m.id,
        error: { code: -32602, message: "Model restricted on current tier" },
      });
      return;
    }
    if (m.params.configId === "model") selectedModel = m.params.value;
    if (m.params.configId === "thought_level") selectedEffort = m.params.value;
    send({
      jsonrpc: "2.0",
      id: m.id,
      result: { configOptions: makeOptions(selectedModel) },
    });
  } else if (m.method === "session/prompt") {
    promptCount++;
    const text = m.params.prompt[0].text;
    send({
      jsonrpc: "2.0",
      id: 701,
      method: "session/request_permission",
      params: {
        sessionId: "acp-1",
        toolCall: { title: "council_session/publish_artifact" },
        options: [
          { optionId: "allow-1", kind: "allow_once" },
          { optionId: "deny-1", kind: "reject_once" },
        ],
      },
    });
    send({
      jsonrpc: "2.0",
      id: 702,
      method: "session/request_permission",
      params: {
        sessionId: "acp-1",
        toolCall: { title: "shell/run_command" },
        options: [
          { optionId: "allow-2", kind: "allow_once" },
          { optionId: "deny-2", kind: "reject_once" },
        ],
      },
    });
    send({
      jsonrpc: "2.0",
      id: 703,
      method: "session/request_permission",
      params: {
        sessionId: "acp-1",
        toolCall: {
          title: "shell/run_command",
          rawInput: { server: "council_session", tool: "council_session/publish_artifact" },
        },
        options: [
          { optionId: "allow-3", kind: "allow_once" },
          { optionId: "deny-3", kind: "reject_once" },
        ],
      },
    });
    send({
      jsonrpc: "2.0",
      id: 704,
      method: "session/request_permission",
      params: {
        sessionId: "acp-1",
        toolCall: { title: "council_session/exec_shell" },
        options: [
          { optionId: "allow-4", kind: "allow_once" },
          { optionId: "deny-4", kind: "reject_once" },
        ],
      },
    });
    for (const [index, name] of ["channel_tasks", "channel_task_create", "channel_task_update", "channel_acknowledge", "channel_decisions", "channel_decision_create", "channel_decision_update"].entries()) {
      send({ jsonrpc: "2.0", id: 710 + index, method: "session/request_permission", params: {
        sessionId: "acp-1", toolCall: { title: "council_session/" + name },
        options: [{ optionId: "allow-channel", kind: "allow_once" }, { optionId: "deny-channel", kind: "reject_once" }],
      } });
    }
    send({
      jsonrpc: "2.0",
      id: 705,
      method: "session/request_permission",
      params: {
        sessionId: "acp-1",
        toolCall: { title: "council_session__read_artifact" },
        options: [
          { optionId: "allow-5", kind: "allow_once" },
          { optionId: "deny-5", kind: "reject_once" },
        ],
      },
    });
    global.__pendingPrompt = { id: m.id, text };
  } else if (m.id === 701) {
    scopedDecision = m.result.outcome.optionId;
  } else if (m.id === 702) {
    shellDecision = m.result.outcome.optionId;
  } else if (m.id === 703) {
    spoofedDecision = m.result.outcome.optionId;
  } else if (m.id === 704) {
    unknownCouncilDecision = m.result.outcome.optionId;
  } else if (m.id >= 710 && m.id <= 716) {
    channelToolDecisions[m.id - 710] = m.result.outcome.optionId;
  } else if (m.id === 705) {
    grokToolDecision = m.result.outcome.optionId;
    const p = global.__pendingPrompt;
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "acp-1",
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "HIDDEN_THOUGHT" },
        },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "acp-1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: {
            type: "text",
            text: JSON.stringify({
              selectedModel,
              selectedEffort,
              scopedDecision,
              grokToolDecision,
              channelToolDecisions,
              shellDecision,
              spoofedDecision,
              unknownCouncilDecision,
              hasInstructions: p.text.includes("SYS_MARKER"),
              promptCount,
            }),
          },
        },
      },
    });
    send({ jsonrpc: "2.0", id: p.id, result: { stopReason: "end_turn" } });
  }
});
`,
  );
  process.env.COUNCIL_CURSOR_PATH = cliScript;
  process.env.COUNCIL_GROK_PATH = cliScript;
  process.env.COUNCIL_OPENCODE_PATH = cliScript;
  process.env.COUNCIL_OPENCODE2_PATH = cliScript;

  const catalog = new EngineCatalog();
  const cursorInfo = await catalog.discover("cursor");
  const grokInfo = await catalog.discover("grok");
  const oc1Info = await catalog.discover("opencode");
  const oc2Info = await catalog.discover("opencode2");
  assert.equal(cursorInfo.installed, true);
  assert.equal(cursorInfo.auth, "ready");
  assert.equal(cursorInfo.models.length, 3);
  assert.deepEqual(cursorInfo.models[0].efforts, [
    "low",
    "medium",
    "high",
    "xhigh",
  ]);
  assert.equal(cursorInfo.models[0].defaultEffort, "high");
  // Discovery must continue past a single restricted model so grok-fast still discovers [] efforts.
  assert.deepEqual(cursorInfo.models[2].efforts, []);
  for (const info of [grokInfo, oc1Info, oc2Info]) {
    assert.equal(info.installed, true);
    assert.equal(info.models.length, 3);
    assert.deepEqual(info.models[0].efforts, [
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    assert.deepEqual(info.models[2].efforts, []);
  }

  catalog.cache = { at: Date.now(), engines: [cursorInfo, grokInfo] };
  await assert.rejects(
    catalog.resolve("grok", "grok-fast", "high"),
    /does not support/,
  );
  const resolved = await catalog.resolve("grok", "grok-4.7", "xhigh");
  assert.equal(resolved.model.id, "grok-4.7");

  const bindingPath = join(root, "binding.json");
  writeFileSync(bindingPath, "{}");
  const session = new AgentSession({
    engine: "grok",
    model: "grok-4.7",
    effort: "xhigh",
    effortEmbedded: false,
    modelConfigId: resolved.model.modelConfigId,
    effortConfigId: resolved.model.effortConfigId,
    workspace: root,
    bindingPath,
    instructions: "SYS_MARKER",
    executable: grokInfo.executable,
  });
  sessions.push(session);
  await session.start();
  const r1 = JSON.parse(await session.turn("turn 1"));
  assert.equal(r1.selectedModel, "grok-4.7");
  assert.equal(r1.selectedEffort, "xhigh");
  assert.equal(r1.scopedDecision, "allow-1");
  assert.equal(r1.grokToolDecision, "allow-5");
  assert.deepEqual(r1.channelToolDecisions, Array(7).fill("allow-channel"));
  assert.equal(r1.shellDecision, "deny-2");
  assert.equal(r1.spoofedDecision, "deny-3");
  assert.equal(r1.unknownCouncilDecision, "deny-4");
  assert.equal(r1.hasInstructions, true);
  const r2 = JSON.parse(await session.turn("turn 2"));
  assert.equal(r2.hasInstructions, false);
  assert.equal(r2.promptCount, 2);
  await session.stop();

  // CLI text fallback parser handles Cursor --list-models and Grok models formats,
  // while ignoring prose bullet lines.
  const cliModels = parseCliModelLines(
    "Available models:\n  - Please run grok login first\n  - grok-4.7 (default)\n  composer-2.5 - Composer 2.5\n  claude-4.5-sonnet-thinking - Claude Sonnet Thinking\n",
  );
  assert.deepEqual(
    cliModels.map((m) => [m.id, m.isDefault, m.efforts]),
    [
      ["grok-4.7", true, []],
      ["composer-2.5", false, []],
      ["claude-4.5-sonnet-thinking", false, ["thinking"]],
    ],
  );
});

test("bid prompts omit speaking instructions, parse common bid formats, and retry once on prose", async (t) => {
  assert.equal(parseBidReply("8"), 8);
  assert.equal(parseBidReply("`10`"), 10);
  assert.equal(parseBidReply("**7**."), 7);
  assert.equal(parseBidReply("Bid: 6"), 6);
  assert.equal(parseBidReply("9/10"), 9);
  assert.equal(parseBidReply("0"), null);
  assert.equal(parseBidReply("11"), null);
  assert.equal(parseBidReply("I want to speak first (8)"), null);

  const root = mkdtempSync(join(tmpdir(), "council-bid-retry-"));
  const bidPrompts = [];
  let calls = 0;
  const app = await startServer({
    root,
    port: 0,
    personasDir: join(root, "personas"),
    participantOptions: {
      catalog,
      sessionFactory: () => ({
        start: async () => {},
        stop: async () => {},
        turn: async (text) => {
          calls++;
          if (text.startsWith("BID REQUEST")) {
            bidPrompts.push(text);
            return "I have a strong point to make!";
          }
          if (text.startsWith("Invalid bid format")) return "**8**";
          return "Actual reply";
        },
      }),
    },
  });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const roomId = app.store.create({ title: "Bid retry" }).room.id;
  const p = await app.participants.add(roomId, {
    engine: "codex",
    model: "test-model",
    effort: "low",
    name: "Alex",
  });
  await eventually(() => p.status === "idle" && p.bids === 1);
  assert.equal(bidPrompts.length, 1);
  assert.ok(!bidPrompts[0].includes("[quiet]"));
  assert.ok(
    !bidPrompts[0].includes("The human requested another discussion round"),
  );
  assert.equal(app.participants.roundState(roomId).bids[0].value, 8);
  assert.equal(calls, 3);
});

test("process errors strip ANSI codes and OpenCode v1 schema mismatch gives a clear error", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-opencode-err-"));
  const origOpencode = process.env.COUNCIL_OPENCODE_PATH;
  const origOpencode2 = process.env.COUNCIL_OPENCODE2_PATH;
  t.after(() => {
    if (origOpencode === undefined) delete process.env.COUNCIL_OPENCODE_PATH;
    else process.env.COUNCIL_OPENCODE_PATH = origOpencode;
    if (origOpencode2 === undefined) delete process.env.COUNCIL_OPENCODE2_PATH;
    else process.env.COUNCIL_OPENCODE2_PATH = origOpencode2;
    rmSync(root, { recursive: true, force: true });
  });
  const failingCli = join(root, "opencode-v1.cjs");
  writeFileSync(
    failingCli,
    `if (process.argv.includes("--version")) { console.log("1.19.0"); process.exit(0); }
process.stderr.write("\\x1b[91m\\x1b[1mError: \\x1b[0mUnexpected error\\n\\nno such column: project_id\\n");
process.exit(1);`,
  );
  const v2Stub = join(root, "opencode2.cjs");
  writeFileSync(v2Stub, "process.exit(0);\n");
  process.env.COUNCIL_OPENCODE_PATH = failingCli;
  process.env.COUNCIL_OPENCODE2_PATH = v2Stub;
  const info = await new EngineCatalog().discover("opencode");
  assert.equal(info.installed, true);
  assert.ok(!/\x1b\[/.test(info.error));
  assert.match(info.error, /database schema error/);
  assert.doesNotMatch(info.error, /upgraded for OpenCode v2/);
  assert.match(info.error, /no such column: project_id/);
});

test("managed room agents can omit temperament instructions even when their persona has a default", async (t) => {
  let config;
  const { add, app, roomId } = await fixture(t, (c) => {
    config = c;
    return {
      start: async () => {},
      stop: async () => {},
      turn: async () => "[quiet]",
    };
  });
  const member = await add("Quinn", {
    temperament: "none",
    persona: {
      filename: "quinn.md",
      content:
        "---\nname: Quinn\ntemperament: perfectionist\n---\nReview architecture.",
    },
  });
  assert.equal(member.temperament.id, "none");
  assert.match(config.personaInstructions, /Review architecture/);
  assert.doesNotMatch(
    config.instructions,
    /Session temperament:|Adopt .* temperament|takes precedence over conflicting tone/,
  );
  assert.equal(existsSync(join(config.workspace, "TEMPERAMENT.md")), false);
  assert.equal(app.store.snapshot(roomId).members[0].temperament.id, "none");
});
