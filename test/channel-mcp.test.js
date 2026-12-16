import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { startServer } from "../src/server.js";
import { readChannelAccess } from "../src/channel-access.js";
import { saveSettings } from "../src/settings.js";
import { registerChannelTools } from "../src/channel-bound-mcp.js";

test("council-of-bots mcp exposes typed work-channel tools via accessFile alongside room tools without leaking tokens or static guidance", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-channel-mcp-"));
  const personasDir = join(root, "personas");
  const app = await startServer({ root, port: 0, personasDir });
  const transports = [];
  t.after(async () => {
    for (const transport of transports) await transport.close();
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });

  const channel = app.channels.create({ title: "MCP Work Channel", purpose: "Ship COB-7 cleanly" }).channel;
  const joinMember = async (name) => {
    const r = await fetch(`${app.url}/api/channels/${channel.id}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        invite: app.channels.channel(channel.id).invite,
        engine: "codex",
        name,
        sessionName: randomUUID(),
      }),
    });
    assert.equal(r.status, 201);
    return r.json();
  };
  const alice = await joinMember("Alice");
  const bob = await joinMember("Bob");
  const accessFile = alice.sessionAccess.accessFile;

  const client = new Client({ name: "work-channel-mcp-test", version: "1.0" });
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
  transports.push(transport);
  await client.connect(transport);

  const tools = (await client.listTools()).tools.map((tool) => tool.name);
  for (const name of [
    "rooms",
    "create_room",
    "channel_connect",
    "channel",
    "channel_history",
    "channel_message",
    "channel_identity",
    "channel_status",
    "channel_roles",
    "channel_tasks",
    "channel_task_create",
    "channel_task_update",
    "channel_acknowledge",
    "channel_decisions",
    "channel_decision_create",
    "channel_decision_update",
    "channel_milestones",
    "channel_milestone_create",
    "channel_milestone_update",
  ]) {
    assert.ok(tools.includes(name), `missing tool ${name}`);
  }

  const callRaw = (name, args = {}) => client.callTool({ name, arguments: args });
  const invoke = async (name, args = {}) => {
    const res = await callRaw(name, args);
    const rawText = res.content[0].text;
    assert.ok(!rawText.includes(alice.token), `${name} leaked session token`);
    assert.ok(!res.isError, `${name} failed: ${rawText}`);
    return JSON.parse(rawText);
  };

  // Calling a channel tool before channel_connect without accessFile returns an actionable error.
  const unbound = await callRaw("channel", {});
  assert.equal(unbound.isError, true);
  assert.match(unbound.content[0].text, /accessFile|channel_connect/);

  // Stateless per-call accessFile works without channel_connect and returns lean responses.
  const snapStateless = await invoke("channel", { accessFile });
  assert.equal(snapStateless.self.id, alice.self.id);
  assert.equal(snapStateless.textEncoding, undefined);
  assert.equal(snapStateless.workGuidance, undefined);
  assert.equal(snapStateless.questionGuidance, undefined);

  // channel_connect binds accessFile without returning token/credential.
  const connected = await invoke("channel_connect", { accessFile });
  assert.equal(connected.connected, true);
  assert.equal(connected.channelId, channel.id);
  assert.equal(connected.agentId, alice.self.id);
  assert.equal(connected.token, undefined);
  assert.equal(connected.credential, undefined);

  // Messaging, status, identity, roles, and ack work without repeating accessFile or 2.4 KB guidance.
  const posted = await invoke("channel_message", { text: "Hello via local MCP" });
  assert.equal(posted.payload.text, "Hello via local MCP");
  assert.equal(posted.textEncoding, undefined);
  assert.equal(posted.workGuidance, undefined);
  assert.equal(posted.questionGuidance, undefined);

  const status = await invoke("channel_status", { work: "Testing MCP", phase: "working" });
  assert.equal(status.work, "Testing MCP");
  assert.equal(status.workGuidance, undefined);

  const identity = await invoke("channel_identity", { model: "gpt-test", effort: "high" });
  assert.equal(identity.model, "gpt-test");

  const roles = await invoke("channel_roles", { roles: ["API Work"], agentId: bob.self.id });
  assert.ok(roles.roles.includes("API Work"));

  const bobMsg = app.channels.message(channel.id, app.channels.agent(channel.id, bob.self.id), { text: "Ack me" });
  const ack = await invoke("channel_acknowledge", { messageId: bobMsg.id, note: "Got it" });
  assert.equal(ack.eventId, bobMsg.id);

  // Tasks: COB-1 and custom ticket ID create -> list -> accept -> complete.
  const createdTask = await invoke("channel_task_create", { title: "Wire local MCP", assigneeId: alice.self.id });
  assert.match(createdTask.id, /^COB-\d+$/);
  assert.equal(createdTask.workGuidance, undefined);
  const taskList = await invoke("channel_tasks");
  assert.equal(taskList.tasks.length, 1);
  const accepted = await invoke("channel_task_update", { taskId: createdTask.id, version: createdTask.version, action: "accept" });
  assert.equal(accepted.status, "in_progress");
  assert.equal(accepted.reviewGuidance, undefined);
  const completed = await invoke("channel_task_update", {
    taskId: createdTask.id,
    version: accepted.version,
    action: "complete",
    evidence: "Verified via stdio MCP test",
    delivery: "implemented",
  });
  assert.equal(completed.status, "completed");

  const customTask = await invoke("channel_task_create", { id: "STAI-7", title: "Custom ID via MCP", assigneeId: alice.self.id });
  assert.equal(customTask.id, "STAI-7");
  const customAccepted = await invoke("channel_task_update", { taskId: "STAI-7", version: customTask.version, action: "accept" });
  assert.equal(customAccepted.status, "in_progress");

  const dottedTask = await invoke("channel_task_create", { id: "Release..2", title: "Dotted custom ID via MCP", assigneeId: alice.self.id });
  assert.equal(dottedTask.id, "Release..2");
  const dottedAccepted = await invoke("channel_task_update", { taskId: "Release..2", version: dottedTask.version, action: "accept" });
  assert.equal(dottedAccepted.status, "in_progress");

  // Decisions via MCP.
  const createdDecision = await invoke("channel_decision_create", {
    title: "Prefer local MCP",
    text: "Use typed work-channel MCP tools when available.",
    reason: "Lean payloads",
  });
  const decisions = await invoke("channel_decisions");
  assert.ok(decisions.decisions.some((d) => d.id === createdDecision.id));
  const revised = await invoke("channel_decision_update", {
    decisionId: createdDecision.id,
    version: createdDecision.version,
    action: "withdraw_proposal",
    reason: "Test cleanup",
  });
  assert.equal(revised.status, "retired");

  // Milestones, task kinds and decision flags via MCP. Alice joined first, so
  // with no orchestrator she leads and her milestone changes are tentative.
  const milestone = await invoke("channel_milestone_create", { title: "Wire MCP", outcome: "Every tool answers" });
  assert.equal(milestone.id, "M-1"); assert.equal(milestone.tentative.action, "create");
  assert.equal((await invoke("channel_milestones")).milestones.length, 1);
  const startedMilestone = await invoke("channel_milestone_update", { milestoneId: "M-1", version: milestone.version, action: "start" });
  assert.equal(startedMilestone.status, "active");
  const review = await invoke("channel_task_create", { title: "Review the wiring", kind: "review", covers: ["STAI-7"], milestoneId: "M-1" });
  assert.deepEqual([review.kind, review.covers, review.milestoneId], ["review", ["STAI-7"], "M-1"]);
  // Review guidance goes to the agent taking the check, never into the task log.
  assert.equal(review.reviewGuidance, undefined);
  const checking = await invoke("channel_task_update", { taskId: review.id, version: review.version, action: "accept" });
  assert.match(checking.reviewGuidance, /original request/);
  assert.match(checking.reviewGuidance, /rendered interface/);
  assert.match(checking.reviewGuidance, /default settings/);
  assert.match(checking.reviewGuidance, /answers for the user.*still unverified/);
  assert.match(checking.reviewGuidance, /anything you bypassed/);
  const verify = await invoke("channel_task_create", { title: "Verify the result", kind: "verify", assigneeId: bob.self.id });
  const owner = app.channels.agent(channel.id, bob.self.id);
  const started = app.channels.tasks.update(channel.id, verify.id, owner, { action: "accept", version: verify.version });
  const offered = app.channels.tasks.update(channel.id, verify.id, owner, {
    action: "handoff", version: started.version, to: alice.self.id, note: "Check the integrated build",
  });
  const takeover = await invoke("channel_task_update", { taskId: verify.id, version: offered.version, action: "accept_handoff" });
  assert.equal(takeover.reviewGuidance, checking.reviewGuidance);
  saveSettings(root, { projectGuidance: "Review against our shared design system." });
  const customReview = await invoke("channel_task_create", { title: "Review styling", kind: "review" });
  const customCheck = await invoke("channel_task_update", { taskId: customReview.id, version: customReview.version, action: "accept" });
  assert.equal(customCheck.reviewGuidance, "Review against our shared design system.");
  assert.ok(!(await invoke("channel_tasks")).tasks.some((task) => task.reviewGuidance));
  const flagged = await invoke("channel_decision_create", { title: "Use stdio", text: "Run MCP over stdio.", reason: "Simplest" });
  const flag = await invoke("channel_decision_update", { decisionId: flagged.id, version: flagged.version, action: "flag", reason: "Picks the transport" });
  assert.equal(flag.review.flaggedBy, alice.self.id);
  const human = await invoke("channel_question_create", { title: "Deploy?", prompt: "Ship it?", requiresHuman: true });
  assert.equal(human.requiresHuman, true);

  // History read advances readThrough, records read receipts, and omits repeated guidance.
  const humanMsg = app.channels.message(channel.id, null, { text: "Human check-in" });
  const history = await invoke("channel_history", { after: 0 });
  assert.ok(history.events.some((e) => e.id === bobMsg.id));
  assert.ok(history.events.some((e) => e.id === humanMsg.id));
  assert.equal(history.textEncoding, undefined);
  assert.equal(history.workGuidance, undefined);
  assert.equal(history.questionGuidance, undefined);
  assert.ok(!history.events.some((event) => event.payload?.task?.reviewGuidance));
  assert.equal(app.channels.history(channel.id).events.find((e) => e.id === humanMsg.id).seenBy[0].id, alice.self.id);
  assert.ok(app.channels.agent(channel.id, alice.self.id).readThrough >= humanMsg.id);

  // Path traversal in taskId is rejected cleanly.
  const traversal = await callRaw("channel_task_update", { taskId: "../delete", version: 1, action: "accept" });
  assert.equal(traversal.isError, true);
  assert.match(traversal.content[0].text, /supported path/);

  // Existing /api/rooms tools still work on the same MCP server.
  const roomList = await invoke("rooms");
  assert.ok(Array.isArray(roomList.rooms));
  const createdRoom = await invoke("create_room", { title: "Room alongside channel" });
  assert.equal(createdRoom.room.title, "Room alongside channel");

  // Access rotation updates accessFile transparently without reconnecting.
  const rotateRes = await fetch(`${app.url}/api/channels/${channel.id}/restore-access`, {
    method: "POST",
    headers: { Authorization: `Bearer ${app.control}`, "Content-Type": "application/json" },
    body: JSON.stringify({ agentId: alice.self.id }),
  });
  assert.equal(rotateRes.status, 200);
  const afterRotate = await invoke("channel");
  assert.equal(afterRotate.self.id, alice.self.id);

  // Leaving revokes access immediately.
  app.channels.leave(channel.id, alice.self.id);
  const revoked = await callRaw("channel", {});
  assert.equal(revoked.isError, true);
  assert.ok(!revoked.content[0].text.includes(alice.token));
});

test("registerChannelTools supports extraTools extensibility and standalone channel-bound-mcp.js keeps working", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-channel-mcp-ext-"));
  const app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const channel = app.channels.create({ title: "Bound + Ext" }).channel;
  const joinRes = await fetch(`${app.url}/api/channels/${channel.id}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      invite: app.channels.channel(channel.id).invite,
      engine: "codex",
      name: "Alice",
      sessionName: randomUUID(),
    }),
  });
  const alice = await joinRes.json();
  const accessFile = alice.sessionAccess.accessFile;

  // 1. Verify registerChannelTools extraTools hook over in-memory MCP transport.
  const server = new McpServer({ name: "ext-test", version: "1.0.0" });
  registerChannelTools(
    server,
    async ({ accessFile: file }) => {
      const access = await readChannelAccess({ accessFile: file });
      return { channelUrl: access.channelUrl, token: access.token };
    },
    {
      includeAccessFile: true,
      extraTools: [
        {
          name: "channel_custom_tasks_alias",
          description: "Test extensible channel tool wiring.",
          schema: { filter: z.string().optional() },
          action: "/tasks",
          method: "GET",
        },
      ],
    },
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const extClient = new Client({ name: "ext-client", version: "1.0.0" });
  await extClient.connect(clientTransport);
  t.after(async () => {
    await extClient.close();
    await server.close();
  });
  const extResult = await extClient.callTool({
    name: "channel_custom_tasks_alias",
    arguments: { accessFile },
  });
  assert.equal(extResult.isError, undefined);
  assert.deepEqual(JSON.parse(extResult.content[0].text), { tasks: [] });

  // 2. Verify standalone src/channel-bound-mcp.js with COUNCIL_BINDING works over stdio.
  const bindingFile = join(root, "binding.json");
  writeFileSync(
    bindingFile,
    JSON.stringify({ url: app.url, channelId: channel.id, token: alice.token }),
    "utf8",
  );
  const boundClient = new Client({ name: "bound-client", version: "1.0.0" });
  const boundTransport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../src/channel-bound-mcp.js", import.meta.url))],
    env: { ...process.env, COUNCIL_BINDING: bindingFile },
    stderr: "pipe",
  });
  t.after(async () => {
    await boundTransport.close();
  });
  await boundClient.connect(boundTransport);
  const boundSnap = await boundClient.callTool({ name: "channel", arguments: {} });
  assert.equal(boundSnap.isError, undefined);
  assert.equal(JSON.parse(boundSnap.content[0].text).self.id, alice.self.id);
});
