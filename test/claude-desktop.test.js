import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { Channels } from "../src/channels.js";
import { startServer } from "../src/server.js";
import { prepareNotificationTarget } from "../src/notification-adapters.js";
import { startNotificationHelper } from "../src/notification-client.js";

const sessionId = "12345678-1234-1234-1234-123456789abc";
const status = (n) => (e) => e.status === n;
const until = async (fn) => { for (let i = 0; i < 160; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail("Timed out waiting for notification worker"); };

test("desktop capability detection requires its exact inbox, auth token and session", () => {
  const socket = process.platform === "win32" ? "\\\\.\\pipe\\council-fixture" : "/tmp/council-fixture.sock";
  const env = { CLAUDE_CODE_SESSION_ID: sessionId, CLAUDE_CODE_MESSAGING_SOCKET: socket, CLAUDE_CODE_MESSAGING_TOKEN: "fixture" };
  const target = prepareNotificationTarget({ engine: "claude_desktop" }, env);
  assert.equal(target.engine, "claude_desktop"); assert.equal(target.sessionId, sessionId);
  assert.throws(() => prepareNotificationTarget({ engine: "claude_desktop", sessionId: randomUUID() }, env), /does not match/);
  assert.throws(() => prepareNotificationTarget({ engine: "claude_desktop" }, { ...env, CLAUDE_CODE_MESSAGING_TOKEN: "" }), /authentication token/);
  assert.throws(() => prepareNotificationTarget({ engine: "claude_desktop" }, { ...env, CLAUDE_CODE_MESSAGING_SOCKET: "" }), /messaging inbox socket/);
});

test("desktop verification cannot be skipped, reused after replacement or confirmed after expiry", (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-claude-gate-")); let now = 1000;
  const c = new Channels(root, { now: () => now, identityResolver: { resolve: () => ({}) } });
  t.after(() => { c.close(); rmSync(root, { recursive: true, force: true }); });
  const id = c.create({ title: "Probe" }).channel.id;
  const member = c.join(id, { invite: c.channel(id).invite, engine: "claude_desktop", sessionName: sessionId });
  const a = c.agent(id, member.self.id), reg = c.notifications.register(a, { engine: "claude_desktop", sessionId });
  c.message(id, null, { text: "Waiting for verified delivery" });
  assert.equal(c.notifications.status(a).state, "verifying");
  assert.equal(c.notifications.read(a, reg.connectionId).alerts.length, 0);
  assert.throws(() => c.notifications.report(a, { ...reg, state: "ready" }), status(409));
  assert.throws(() => c.notifications.confirm(a, { ...reg, challenge: "wrong" }), status(400));
  const replacement = c.notifications.register(a, { engine: "claude_desktop", sessionId });
  assert.throws(() => c.notifications.confirm(a, reg), status(409));
  c.notifications.confirm(a, replacement);
  c.notifications.confirm(a, replacement);
  assert.equal(c.history(id, null).events.filter((e) => e.type === "notification.verified").length, 1);
  assert.equal(c.notifications.status(a).state, "ready");
  assert.equal(c.notifications.read(a, replacement.connectionId).alerts.length, 1);
  assert.equal(c.history(id, null).events.some((e) => e.type === "message.seen"), false);
  const expired = c.notifications.register(a, { engine: "claude_desktop", sessionId }); now += 120001;
  assert.equal(c.notifications.status(a).state, "error");
  assert.throws(() => c.notifications.confirm(a, expired), status(409));
});

test("desktop helper authenticates, waits for acknowledgment, delivers tasks and exits on end", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-claude-e2e-"));
  const app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  const socketPath = process.platform === "win32" ? `\\\\.\\pipe\\council-desktop-${randomUUID()}` : join(root, "inbox.sock");
  const connections = [], received = [];
  const socketServer = createServer((socket) => {
    let text = ""; socket.setEncoding("utf8"); socket.on("data", (chunk) => { text += chunk; });
    socket.on("end", () => { const lines = text.trim().split("\n").filter(Boolean).map(JSON.parse); connections.push(lines); for (const line of lines) if (line.type === "user") received.push(line.message.content); });
  });
  await new Promise((resolve) => socketServer.listen(socketPath, resolve));
  let pid;
  t.after(async () => { if (pid) { try { process.kill(pid); } catch {} } await app.close(); await new Promise((resolve) => socketServer.close(resolve)); rmSync(root, { recursive: true, force: true }); });
  const id = app.channels.create({ title: "Desktop test" }).channel.id;
  const member = app.channels.join(id, { invite: app.channels.channel(id).invite, engine: "claude_desktop", sessionName: sessionId });
  const channelUrl = `${app.url}/api/channels/${id}`;
  const saved = {};
  const vars = { CLAUDE_CODE_SESSION_ID: sessionId, CLAUDE_CODE_MESSAGING_SOCKET: socketPath, CLAUDE_CODE_MESSAGING_TOKEN: "fixture-native-token" };
  let result;
  try {
    for (const [key, value] of Object.entries(vars)) { saved[key] = process.env[key]; process.env[key] = value; }
    result = await startNotificationHelper({ channelUrl, token: member.token, engine: "claude_desktop" }); pid = result.pid;
  } finally { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } }
  assert.equal(result.enabled, false); assert.equal(result.state, "verifying");
  await until(() => received.length === 1);
  assert.match(received[0], /notification verification/);
  const task = app.channels.tasks.create(id, null, { title: "Review patch", assigneeId: member.self.id });
  const verification = JSON.parse(received[0].match(/JSON (\{[^}]+\})/)[1]);
  const confirm = await fetch(channelUrl + "/notifications/confirm", { method: "POST", headers: { Authorization: `Bearer ${member.token}`, "Content-Type": "application/json" }, body: JSON.stringify(verification) });
  assert.equal(confirm.status, 200);
  await until(() => received.length >= 2);
  assert.match(received[1], /^Council: new activity in "Desktop test" \(#\d+\)\. Read it: curl(\.exe)? -sS http:\/\/127\.0\.0\.1:\d+\/r\/[\w-]{16}$/);
  assert.equal(app.channels.tasks.get(id, task.id).status, "assigned");
  assert.equal(app.channels.history(id, null).events.some((e) => e.type === "message.seen"), false);
  assert.equal(app.channels.publicAgent(app.channels.agent(id, member.self.id)).notification.state, "ready");
  assert.ok(connections.every((lines) => lines[0]?.type === "auth" && lines[0]?.token === vars.CLAUDE_CODE_MESSAGING_TOKEN));
  assert.ok(!received.join("\n").includes(member.token));
  await app.channelSessions.end(id);
  await until(() => received.some((m) => m.includes("human ended the work session")));
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
  assert.equal(app.channels.publicAgent(app.channels.agent(id, member.self.id)).notification.state, "ended"); pid = null;
});
