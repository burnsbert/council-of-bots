import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { LoggingMessageNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "../src/server.js";

test("two real stdio MCP connections of one engine converse, receive alerts, publish, and leave on EOF", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "converso-mcp-"));
  const personasDir = join(root, "personas");
  const app = await startServer({ root, port: 0, personasDir });
  const transports = [];
  t.after(async () => {
    for (const transport of transports) await transport.close();
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const make = async () => {
    const client = new Client({ name: "codex-test", version: "1.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        fileURLToPath(new URL("../bin/council-of-bots.js", import.meta.url)),
        "mcp",
      ],
      env: {
        ...process.env,
        COUNCIL_HOME: root,
        COUNCIL_PERSONAS_DIR: personasDir,
      },
      stderr: "pipe",
    });
    let stderr = "";
    transport.stderr?.on("data", (b) => (stderr += b));
    transports.push(transport);
    await client.connect(transport);
    return client;
  };
  const a = await make(),
    b = await make();
  const invoke = async (client, name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    assert.ok(!r.isError, r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  assert.ok((await a.listTools()).tools.some((t) => t.name === "wait"));
  assert.equal((await invoke(a, "personas")).temperaments.length, 7);
  assert.deepEqual(
    (await invoke(a, "personas")).personas,
    (await invoke(a, "souls")).souls,
  );
  const createdRoom = await invoke(a, "create_room", {
    title: "MCP conversation",
    roundBudget: 7,
    attachments: [
      {
        name: "brief.txt",
        content: Buffer.from("Shared brief").toString("base64"),
      },
    ],
  });
  assert.equal(createdRoom.room.roundBudget, 7);
  const roomId = createdRoom.room.id;
  const persona = join(root, "PERSONA.md");
  writeFileSync(persona, "---\nname: Lucy\n---\nA curious product engineer.");
  const joined = await invoke(a, "join", {
    roomId,
    name: "Ignored",
    engine: "Codex",
    model: "same-model",
    personaPath: persona,
    temperament: "perfectionist",
  });
  assert.equal(joined.member.name, "Lucy");
  assert.equal(joined.temperament.id, "perfectionist");
  assert.match(joined.agentInstructions, /Adopt a perfectionist temperament/);
  assert.ok(!joined.token);
  assert.equal(joined.state.attachments.length, 1);
  await invoke(a, "preparation_done", { roomId });
  await invoke(a, "bid", {
    roomId,
    roundId: joined.rounds.bidRoundId,
    value: 5,
  });
  const legacyPersona = join(root, "SOUL.md");
  writeFileSync(legacyPersona, "# Frank\nA practical engineer.");
  const frank = await invoke(b, "join", {
    roomId,
    name: "Frank",
    engine: "Codex",
    model: "same-model",
    soulPath: legacyPersona,
    bid: 5,
  });
  assert.equal(frank.persona.name, "Frank");
  assert.equal(frank.temperament.id, "analytical");
  app.participants.queue(roomId);
  const alerts = [];
  b.setNotificationHandler(LoggingMessageNotificationSchema, (n) =>
    alerts.push(n),
  );
  await b.setLoggingLevel("info");
  const cursor = (await invoke(b, "history", { roomId, after: 0 })).cursor;
  const waiting = invoke(b, "wait", { roomId, after: cursor, timeout: 5000 });
  const claim = await invoke(a, "claim_stick", { roomId });
  await invoke(a, "speak", {
    roomId,
    token: claim.token,
    text: "What do you think?",
    requestId: "one",
  });
  const first = await waiting;
  let history = await invoke(b, "history", { roomId, after: cursor });
  assert.ok(
    history.events.some((e) => e.payload.text === "What do you think?"),
  );
  assert.ok(first.events.length);
  const deadline = Date.now() + 3000;
  while (
    !alerts.some(
      (n) => n.params.data.event.payload.text === "What do you think?",
    ) &&
    Date.now() < deadline
  )
    await new Promise((r) => setTimeout(r, 30));
  assert.ok(
    alerts.some(
      (n) => n.params.data.event.payload.text === "What do you think?",
    ),
  );
  const lease = await invoke(b, "claim_artifact", {
    roomId,
    path: "proposal.md",
  });
  await invoke(b, "publish_artifact", {
    roomId,
    ...lease,
    content: "# Proposal",
  });
  assert.equal(
    (await invoke(a, "read_artifact", { roomId, path: "proposal.md" })).content,
    "# Proposal",
  );
  // Resource read returns room state and history.
  const res = await a.readResource({ uri: `council://rooms/${roomId}` });
  const resourceData = JSON.parse(res.contents[0].text);
  assert.equal(resourceData.state.room.id, roomId);
  assert.ok(resourceData.history.events.length >= 2);
  const ranked = await invoke(b, "round_state", { roomId });
  assert.equal(ranked.currentMemberId, frank.member.id);
  await invoke(b, "pass_turn", { roomId, roundId: ranked.roundId });
  const bidding = await invoke(a, "round_state", { roomId });
  const nextBid = await invoke(a, "bid", {
    roomId,
    roundId: bidding.bidRoundId,
    value: 8,
  });
  assert.equal(nextBid.score, 18);
  assert.deepEqual(
    await invoke(a, "bid", { roomId, roundId: bidding.bidRoundId, value: 8 }),
    nextBid,
  );
  await invoke(b, "bid", { roomId, roundId: bidding.bidRoundId, value: 5 });
  app.participants.queue(roomId);
  const researchRound = await invoke(a, "round_state", { roomId });
  const task = await invoke(a, "research_round", {
    roomId,
    roundId: researchRound.roundId,
    topic: "Brief implications",
  });
  await invoke(b, "pass_turn", { roomId, roundId: researchRound.roundId });
  const document = await invoke(a, "research_results", {
    roomId,
    researchId: task.id,
    content: "Findings based on brief.txt. No external sources consulted.",
  });
  assert.match(
    (await invoke(b, "read_artifact", { roomId, path: document.path })).content,
    /Findings/,
  );
  // Server-side expiry (401) must clear local bridge state so rejoining does not deadlock.
  const lucyId = app.store
    .snapshot(roomId)
    .members.find((m) => m.name === "Lucy" && !m.leftAt).id;
  app.store.leave(lucyId, "simulated timeout");
  const expiredSpeak = await a.callTool({
    name: "claim_stick",
    arguments: { roomId },
  });
  assert.ok(expiredSpeak.isError);
  const rejoined = await invoke(a, "join", {
    roomId,
    name: "Lucy",
    engine: "Codex",
    model: "same-model",
  });
  assert.notEqual(rejoined.member.id, lucyId);
  // Also verify leave after expiry clears local bridge state instead of deadlocking.
  app.store.leave(rejoined.member.id, "simulated restart");
  await invoke(a, "leave", { roomId });
  await invoke(a, "join", {
    roomId,
    name: "Lucy",
    engine: "Codex",
    model: "same-model",
  });
  const humanMessage = app.store.human(roomId, "Receipt verification");
  const alertDeadline = Date.now() + 3000;
  while (!alerts.some(n => n.params.data.event.id === humanMessage.id) && Date.now() < alertDeadline)
    await new Promise(r => setTimeout(r, 20));
  assert.ok(alerts.some(n => n.params.data.event.id === humanMessage.id));
  assert.deepEqual(app.store.history(roomId).events.find(e => e.id === humanMessage.id).seenBy, []);
  await invoke(b, "history", { roomId, after: humanMessage.id - 1 });
  await a.readResource({ uri: `council://rooms/${roomId}` });
  assert.deepEqual(app.store.history(roomId).events.find(e => e.id === humanMessage.id).seenBy.map(r => r.name).sort(), ["Frank", "Lucy"]);
  await a.close();
  const end = Date.now() + 4000;
  while (
    app.store
      .snapshot(roomId)
      .members.some((m) => m.name === "Lucy" && !m.leftAt) &&
    Date.now() < end
  )
    await new Promise((r) => setTimeout(r, 40));
  assert.ok(
    app.store
      .snapshot(roomId)
      .members.filter((m) => m.name === "Lucy")
      .every((m) => m.leftAt),
  );
  await invoke(b, "leave", { roomId });
  assert.ok(app.store.snapshot(roomId).members.every((m) => m.leftAt));
});
