import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Channels } from "../src/channels.js";
import { isSupportedChannelPath } from "../src/channel-access.js";
import { registerChannelTools } from "../src/channel-bound-mcp.js";
import { wakesOrchestrator } from "../src/channel-event-types.js";
import { describeEvent, readUnread } from "../src/channel-read-link.js";
import { TerminalWake } from "../src/channel-terminal-wake.js";

test("rotation notices wake only their recipient, including an idle worker with an outstanding alert", (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-rotation-alerts-"));
  const c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  t.after(() => { c.close(); rmSync(root, { recursive: true, force: true }); });
  const { id } = c.create({ title: "Long project" }).channel;
  const channel = c.channel(id), wake = new TerminalWake(c, {});
  const [lead, worker] = ["Alice", "Ben"].map((name) => c.join(id, {
    name, invite: channel.invite, engine: "codex", sessionName: randomUUID(),
  }).self);
  const read = (member) => readUnread(c, c.agent(id, member.id), "http://127.0.0.1");
  const { connectionId } = c.notifications.register(c.agent(id, worker.id), { engine: "codex", sessionId: worker.sessionName });
  const poll = () => c.notifications.read(c.agent(id, worker.id), connectionId);
  assert.equal(c.teamLeadId(id), lead.id);
  read(lead);
  read(worker);
  const request = { rotationId: randomUUID(), seatId: worker.seatId };
  for (const [type, instruction] of [
    ["rotation.requested", /action:"handoff",rotationId,safe:true,summary,next/],
    ["rotation.takeover", /action:"accept",rotationId,assignmentKey,ready:true/],
    ["rotation.cancelled", /Stay on duty/],
  ]) {
    c.message(id, null, { text: "Ordinary direction", to: worker.id });
    c.notifications.report(worker, { connectionId, delivered: true, cursor: poll().cursor });
    assert.equal(poll().ringing, true);
    const event = c.event(id, type, request, null, worker.id);
    assert.equal(wake.latestFor(channel, c.agent(id, worker.id)), event.id);
    assert.equal(wake.latestFor(channel, c.agent(id, lead.id)), 0);
    assert.equal(c.notifications.wakesLongPoll(worker, event), true);
    assert.equal(c.notifications.wakesLongPoll(lead, event), false);
    assert.equal(wakesOrchestrator(event, lead.id), false);
    assert.deepEqual(poll().alerts.at(-1), { id: event.id });
    assert.equal(describeEvent(event, lead, () => ""), null);
    const notice = read(worker);
    assert.match(notice, instruction);
    assert.match(notice, /GET \/work-brief/);
    assert.ok(!notice.includes(request.rotationId));
    assert.doesNotMatch(read(lead), instruction);
    assert.equal(wake.latestFor(channel, c.agent(id, worker.id)), 0);
    assert.deepEqual(poll().alerts, []);
  }
});

test("rotation MCP carries the explicit grant and action fields through the scoped helper path", async (t) => {
  assert.ok(isSupportedChannelPath("/rotation"));
  assert.ok(!isSupportedChannelPath("/rotation/start"));
  const received = [];
  const endpoint = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    received.push([req.method, req.url, JSON.parse(text)]);
    res.end('{"ok":true}');
  });
  await new Promise((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
  const channelUrl = `http://127.0.0.1:${endpoint.address().port}/api/channels/${randomUUID()}`;
  const server = new McpServer({ name: "rotation-test", version: "1" });
  const client = new Client({ name: "worker", version: "1" });
  t.after(async () => { await client.close(); await server.close(); endpoint.close(); });
  registerChannelTools(server, async () => ({ channelUrl, token: "fixture" }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const name = "channel_rotation";
  const schema = (await client.listTools()).tools.find((tool) => tool.name === name).inputSchema;
  assert.deepEqual(schema.required.sort(), ["action", "grantVersion", "periodId"]);
  const grant = { periodId: randomUUID(), grantVersion: 3 }, rotationId = randomUUID();
  for (const fields of [
    { action: "report", compactions: 2 },
    { action: "handoff", rotationId, safe: true, summary: "Updated parser", next: "Exercise CLI", evidence: "Parser tests pass", risks: "Old files" },
    { action: "accept", rotationId, assignmentKey: "current", ready: true },
  ]) {
    const body = { ...grant, ...fields };
    const result = await client.callTool({ name, arguments: body });
    assert.equal(result.isError, undefined, result.content[0].text);
    assert.deepEqual(received.at(-1), ["POST", new URL(channelUrl).pathname + "/rotation", body]);
  }
  assert.equal(received.length, 3);
});
