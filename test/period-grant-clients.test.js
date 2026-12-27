import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ChannelAccess, channelRequest, isSupportedChannelPath, readChannelAccess } from "../src/channel-access.js";
import { startServer } from "../src/server.js";
import { readUnread } from "../src/channel-read-link.js";
import { registerChannelTools } from "../src/channel-bound-mcp.js";
import { runNotificationWorker, notificationEndMessage } from "../src/notification-client.js";

const FIRST = { periodId: randomUUID(), grantVersion: 1 };
const NEXT = { periodId: randomUUID(), grantVersion: 2 };

// A stand-in channel API that accepts a write only with the member's current
// grant, the way the server's write check does.
async function stubChannel(t) {
  const stub = { grant: FIRST, requests: [] };
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : undefined;
    stub.requests.push({ method: req.method, path: req.url.replace(/^\/api\/channels\/[^/?]+/, ""), body });
    const stale = req.method === "POST" && !req.url.endsWith("/periods/reconnect") &&
      (body.periodId !== stub.grant.periodId || body.grantVersion !== stub.grant.grantVersion);
    res.writeHead(stale ? 409 : 200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(stale ? { error: "This write belongs to an earlier work period", code: "grant_stale" } : { ok: true }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  stub.channelUrl = `http://127.0.0.1:${server.address().port}/api/channels/${randomUUID()}`;
  return stub;
}

async function mcpClient(t, resolveCredentials) {
  const server = new McpServer({ name: "grant-test", version: "1.0.0" });
  registerChannelTools(server, resolveCredentials);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "grant-client", version: "1.0.0" });
  await client.connect(clientTransport);
  t.after(async () => { await client.close(); await server.close(); });
  return client;
}

test("agents can reach the wrap-up, reconnect and reconnect-help routes, and only those period routes", () => {
  for (const path of ["/periods/wrap-up", "/periods/reconnect", "/help/reconnect"]) assert.equal(isSupportedChannelPath(path), true, path);
  // Stop, Continue, retry and the return view are the Human's.
  for (const path of ["/periods/stop", "/periods/stop-now", "/periods/continue", "/periods/retry-seat", "/periods/return", "/periods"])
    assert.equal(isSupportedChannelPath(path), false, path);
});

test("channel-request sends a write queued before Stop with its own grant after a reconnect, and the server's refusal reaches the agent", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-grant-request-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stub = await stubChannel(t);
  const { accessFile } = await new ChannelAccess(root).remember(
    { id: randomUUID(), engine: "codex", sessionName: "s-1" }, "a".repeat(64), stub.channelUrl);
  const queued = { accessFile, path: "/tasks/COB-1", method: "POST", body: { version: 3, action: "complete", evidence: "done", ...FIRST } };
  // Stop, Continue and a reconnect move this member to a new grant.
  stub.grant = NEXT;
  await assert.rejects(channelRequest(queued), (error) => error.code === "grant_stale" && /\[grant_stale\]/.test(error.message));
  assert.deepEqual(stub.requests.at(-1), { method: "POST", path: "/tasks/COB-1", body: queued.body });
});

test("the MCP bridge sends the grant pair from the tool call even when the grant changes while the call is in flight", async (t) => {
  const stub = await stubChannel(t);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const client = await mcpClient(t, async () => { await gate; return { channelUrl: stub.channelUrl, token: "b".repeat(64) }; });
  const call = client.callTool({ name: "channel_task_update", arguments: { taskId: "COB-1", version: 3, action: "complete", evidence: "done", ...FIRST } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  stub.grant = NEXT; // Continue and reconnect happen while the call waits.
  release();
  const result = await call;
  assert.equal(result.isError, true);
  assert.equal(JSON.parse(result.content[0].text).code, "grant_stale");
  assert.deepEqual(stub.requests.at(-1).body, { taskId: "COB-1", version: 3, action: "complete", evidence: "done", ...FIRST });
});

test("every MCP write tool takes the grant pair, reads don't, and the wrap-up and reconnect tools send what the routes expect", async (t) => {
  const stub = await stubChannel(t);
  const client = await mcpClient(t, async () => ({ channelUrl: stub.channelUrl, token: "b".repeat(64) }));
  const { tools } = await client.listTools();
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool.inputSchema]));
  for (const name of ["channel_message", "channel_status", "channel_identity", "channel_task_update", "channel_acknowledge", "channel_file_register", "channel_period_wrap_up"])
    assert.ok(byName[name].properties.periodId && byName[name].properties.grantVersion, name);
  for (const name of ["channel", "channel_history", "channel_tasks", "channel_files"])
    assert.equal(byName[name].properties?.periodId, undefined, name);
  assert.deepEqual(byName.channel_period_wrap_up.required?.sort(), ["grantVersion", "periodId"]);
  // A reconnect has no grant yet: it proves the attempt and receives one.
  assert.equal(byName.channel_period_reconnect.properties.grantVersion, undefined);

  stub.grant = FIRST;
  const notes = { finished: "Seat editor", inProgress: "", nextStep: "Return view", files: "web/channel-team.js", blockers: "" };
  assert.equal((await client.callTool({ name: "channel_period_wrap_up", arguments: { ...FIRST, ...notes } })).isError, undefined);
  const sent = stub.requests.at(-1);
  assert.equal(sent.path, "/periods/wrap-up");
  assert.match(sent.body.submissionId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(sent.body, { ...FIRST, ...notes, submissionId: sent.body.submissionId });
  await client.callTool({ name: "channel_period_wrap_up", arguments: { ...FIRST, ...notes, submissionId: "again-1" } });
  assert.equal(stub.requests.at(-1).body.submissionId, "again-1");
  // Stop / With Retro: the retrospective rides in the same wrap-up.
  const retro = { wentWell: "Clear tasks (#4)", wentPoorly: "Slow join", councilIssues: "Two invite buttons", suggestion: "One button" };
  await client.callTool({ name: "channel_period_wrap_up", arguments: { ...FIRST, ...notes, ...retro, submissionId: "retro-1" } });
  assert.deepEqual(stub.requests.at(-1).body, { ...FIRST, ...notes, ...retro, submissionId: "retro-1" });

  const answer = { periodId: NEXT.periodId, seatId: randomUUID(), attemptId: randomUUID(), actualCwd: "/work/project" };
  assert.equal((await client.callTool({ name: "channel_period_reconnect", arguments: answer })).isError, undefined);
  assert.deepEqual(stub.requests.at(-1), { method: "POST", path: "/periods/reconnect", body: answer });
});

test("the alert listener stays connected through a stop, so it can deliver the later reconnect request", async () => {
  const pages = [
    { cursor: 5, alerts: [{ id: 5 }], notice: "stop notice" },
    { cursor: 5, alerts: [] },
    { cursor: 9, alerts: [{ id: 9 }], notice: "reconnect notice" },
    { ended: true, cursor: 9, alerts: [] },
  ];
  const delivered = [];
  const input = { channelUrl: "http://127.0.0.1:1/api/channels/x", target: { engine: "codex", sessionId: "s" } };
  await runNotificationWorker(input, {
    request: async (_input, path) => path === "/notifications/register" ? { cursor: 0, connectionId: "c" }
      : path === "/notifications/report" ? {} : pages.shift(),
    deliver: async (_target, text) => { delivered.push(text); },
    sleep: async () => {},
  });
  assert.deepEqual(delivered, ["stop notice", "reconnect notice", notificationEndMessage(input.channelUrl)]);
});

// The real server from here on.
async function project(t) {
  const root = mkdtempSync(join(tmpdir(), "council-grant-e2e-"));
  const app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const c = app.channels, id = c.create({ title: "Queued writes", projectPath: root }).channel.id;
  const response = await fetch(`${app.url}/api/channels/${id}/join`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ invite: c.channel(id).invite, engine: "codex", name: "Alice", sessionName: "Alice" }),
  });
  assert.equal(response.status, 201);
  const alice = await response.json();
  return { app, c, id, root, alice, accessFile: alice.sessionAccess.accessFile, first: alice.self.grant };
}
// Stop for now, then Continue with this member.
function stopAndContinue(c, id, periodId, seatId) {
  c.periods.stop(id, { periodId });
  c.periods.closeStop(id, { periodId });
  c.periods.continue(id, { stoppedPeriodId: periodId, requestId: randomUUID(), seatIds: [seatId], reconnectSeatIds: [seatId] });
}
// The member answers through its own saved access, as an agent would.
async function reconnect(accessFile) {
  const { self } = await channelRequest({ accessFile, path: "" });
  const { periodId, seatId, attemptId, expectedCwd } = self.reconnect;
  return channelRequest({ accessFile, path: "/periods/reconnect", method: "POST", body: { periodId, seatId, attemptId, actualCwd: expectedCwd, nativeSessionId: "Alice" } });
}

test("a write decided before Stop and delivered after the member reconnects changes nothing, over channel-request and over MCP", async (t) => {
  const { c, id, alice, accessFile, first } = await project(t);
  const task = c.tasks.create(id, null, { title: "Finish", assigneeId: alice.self.id });
  // Both writes are decided in the first work period.
  const queuedRequest = { accessFile, path: `/tasks/${task.id}`, method: "POST", body: { version: task.version, action: "accept", ...first } };
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const client = await mcpClient(t, async ({ accessFile: file = accessFile } = {}) => {
    await gate;
    const access = await readChannelAccess({ accessFile: file });
    return { channelUrl: access.channelUrl, token: access.token };
  });
  const queuedMcp = client.callTool({ name: "channel_message", arguments: { text: "Done with the first period", ...first } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  // Meanwhile the human stops and continues, and the member reconnects.
  stopAndContinue(c, id, first.periodId, alice.self.seatId);
  const back = await reconnect(accessFile);
  assert.notEqual(back.grant.periodId, first.periodId);
  const snapshot = () => JSON.stringify([c.tasks.rows(id).map((row) => [row.id, row.status, row.version]), c.history(id, null).events.length]);
  const before = snapshot();
  release();
  const mcpResult = await queuedMcp;
  assert.equal(mcpResult.isError, true);
  assert.equal(JSON.parse(mcpResult.content[0].text).code, "grant_stale");
  await assert.rejects(channelRequest(queuedRequest), (error) => error.code === "grant_stale");
  assert.equal(snapshot(), before);
  assert.ok(!c.history(id, null).events.some((e) => e.payload?.text === "Done with the first period"));
  // With the grant from the reconnect the same member can work again.
  const fresh = await client.callTool({ name: "channel_message", arguments: { text: "Back", ...back.grant } });
  assert.equal(fresh.isError, undefined);
});

test("the read link ends with the reader's grant, then the stop, then its reconnect request", async (t) => {
  const { app, c, id, alice, first } = await project(t);
  const tail = () => readUnread(c, c.agent(id, alice.self.id), app.url).trim().split("\n").at(-1);
  await channelRequest({ accessFile: alice.sessionAccess.accessFile, path: "/messages", method: "POST", body: { text: "Hello", ...first } });
  const human = async (text) => fetch(`${app.url}/api/channels/${id}/messages`, { method: "POST", headers: { Authorization: `Bearer ${app.control}`, "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
  await human("Start");
  assert.equal(tail(), `Put your grant in every POST body: "periodId":"${first.periodId}","grantVersion":${first.grantVersion}`);
  c.periods.stop(id, { periodId: first.periodId });
  assert.match(tail(), /^The project is stopping: take no new work, and save your wrap-up notes with POST \/periods\/wrap-up before the deadline, with "periodId":/);
  c.periods.closeStop(id, { periodId: first.periodId });
  assert.match(readUnread(c, c.agent(id, alice.self.id), app.url), /session has ended for now.*stop querying/i);
  c.periods.continue(id, { stoppedPeriodId: first.periodId, requestId: "next", seatIds: [alice.self.seatId], reconnectSeatIds: [alice.self.seatId] });
  const attempt = c.periods.ownAttempt(id, alice.self.id);
  const read = readUnread(c, c.agent(id, alice.self.id), app.url);
  assert.ok(read.includes(`asks you to reconnect (attempt ${attempt.attemptId}`), read);
  assert.ok(read.includes(`POST /periods/reconnect with {"periodId":"${attempt.periodId}","seatId":"${attempt.seatId}","attemptId":"${attempt.attemptId}"`), read);
  assert.ok(read.includes(`/api/channels/${id}/help/reconnect`));
});
