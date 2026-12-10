import test from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, copyFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startServer } from "../src/server.js";
import { channelRequest, ChannelAccess, isSupportedChannelPath, windowsPowerShellEnv } from "../src/channel-access.js";

test("Windows PowerShell gets the environment without PowerShell 7's module path", () => {
  // Windows PowerShell 5.1 started from PowerShell 7 inherits 7's module
  // path and can fail or stall loading its own modules.
  const env = windowsPowerShellEnv({ Path: "C:\\Windows", PSModulePath: "C:\\pwsh7", psmodulepath: "x", HOME: "h" });
  assert.deepEqual(env, { Path: "C:\\Windows", HOME: "h" });
});

test("deleting access waits for in-flight writes and prevents recreating a deleted member's file", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-access-delete-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const access = new ChannelAccess(root), agent = { id: randomUUID(), engine: "codex", sessionName: randomUUID() };
  const url = `http://127.0.0.1:1/api/channels/${randomUUID()}`;
  const writes = Promise.all([access.remember(agent, "a".repeat(64), url), access.remember(agent, "b".repeat(64), url)]);
  const [cleanupPending] = await Promise.all([access.forget([agent.id]), writes]);
  assert.equal(cleanupPending, false);
  assert.equal(existsSync(access.file(agent.id)), false);
  await assert.rejects(access.remember(agent, "c".repeat(64), url), /deleted/);
});

test("protected channel access survives process resets, preserves identity, and remains scoped/revocable", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-access-"));
  let app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const id = app.channels.create({ title: "Credential recovery" }).channel.id;
  const call = async (path, body, token = app.control) => {
    const r = await fetch(`${app.url}/api/channels/${id}${path}`, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, data: await r.json() };
  };
  const joinBody = { invite: app.channels.channel(id).invite, engine: "codex", sessionName: randomUUID() };
  const member = (await call("/join", joinBody)).data, accessFile = member.sessionAccess.accessFile;
  const encoded = readFileSync(accessFile, "utf8");
  if (process.platform === "win32") { assert.ok(!encoded.includes(member.token)); assert.equal(JSON.parse(encoded).protection, "dpapi-current-user"); }
  else assert.equal(statSync(accessFile).mode & 0o777, 0o600);
  assert.equal((await call("/join", joinBody)).status, 409);
  assert.equal(app.channels.snapshot(id).agents.length, 1);
  const message = app.channels.message(id, null, { text: "Read after a fresh process starts" });
  assert.equal(app.channels.history(id).events.find((e) => e.id === message.id).seenBy.length, 0);
  const child = execFile(process.execPath, [fileURLToPath(new URL("../bin/council-of-bots.js", import.meta.url)), "channel-request"], { windowsHide: true, env: { ...process.env, COUNCIL_HOME: root } });
  child.stdin.end(JSON.stringify({ accessFile, path: "/history?after=0" }));
  const output = await new Promise((resolve, reject) => { let text = ""; child.stdout.on("data", (b) => text += b); child.once("error", reject); child.once("exit", (code) => code === 0 ? resolve(text) : reject(new Error("Fresh-process channel read failed"))); });
  assert.ok(!output.includes(member.token)); assert.ok(JSON.parse(output).events.some((e) => e.id === message.id));
  assert.equal(app.channels.history(id).events.find((e) => e.id === message.id).seenBy[0].id, member.self.id);
  const task = await channelRequest({ accessFile, path: "/tasks", method: "POST", body: { title: "Same identity after reset", assigneeId: member.self.id } });
  assert.equal(task.createdBy, member.self.id);
  assert.match(task.id, /^COB-\d+$/);
  const fetchedTask = await channelRequest({ accessFile, path: `/tasks/${task.id}` });
  assert.equal(fetchedTask.id, task.id);
  const acceptedTask = await channelRequest({ accessFile, path: `/tasks/${task.id}`, method: "POST", body: { version: task.version, action: "accept" } });
  assert.equal(acceptedTask.status, "in_progress");
  const customTask = await channelRequest({ accessFile, path: "/tasks", method: "POST", body: { id: "STAI-42", title: "Custom ID task", assigneeId: member.self.id } });
  assert.equal(customTask.id, "STAI-42");
  const completedCustom = await channelRequest({ accessFile, path: "/tasks/STAI-42", method: "POST", body: { version: customTask.version, action: "accept" } });
  assert.equal(completedCustom.status, "in_progress");
  // Legal custom IDs with internal dots (e.g. Release..2) work identically across HTTP and channelRequest.
  const dottedTask = await channelRequest({ accessFile, path: "/tasks", method: "POST", body: { id: "Release..2", title: "Dotted ID task", assigneeId: member.self.id } });
  assert.equal(dottedTask.id, "Release..2");
  assert.equal((await call("/tasks/Release..2", undefined, member.token)).data.id, "Release..2");
  assert.equal((await channelRequest({ accessFile, path: "/tasks/Release..2" })).id, "Release..2");
  assert.equal((await channelRequest({ accessFile, path: "/tasks/Release..2", method: "POST", body: { version: dottedTask.version, action: "accept" } })).status, "in_progress");
  const roled = await channelRequest({ accessFile, path: "/roles", method: "POST", body: { roles: ["API Work"] } });
  assert.ok(roled.roles.includes("API Work"));
  for (const okPath of [
    "", "/history?after=0", "/roles", "/tasks", "/tasks/COB-7", "/tasks/STAI-42", "/tasks/v1.2_fix", "/tasks/Release..2",
    "/questions", "/questions/Q-1",
    "/files", "/files/abc123def", "/files/abc123def/content",
  ]) assert.equal(isSupportedChannelPath(okPath), true, `expected allowed: ${okPath}`);
  for (const badPath of [
    "//example.com", "/../join", "/join", "/invite", "/restore-access", "/delete", "/end", "/orchestrator",
    "/history#x", "/tasks/.", "/tasks/..", "/tasks/..hidden", "/tasks/../delete", "/tasks/COB-7/extra",
    "/questions/..", "/files/../content", "/files/./content", "/files/abc/raw",
    "/summary", "/summary/config", "/summary/refresh",
  ]) {
    assert.equal(isSupportedChannelPath(badPath), false, `expected rejected: ${badPath}`);
    await assert.rejects(channelRequest({ accessFile, path: badPath }), /supported path/);
  }
  const oldFile = join(root, "old-access.json"); copyFileSync(accessFile, oldFile);
  assert.equal((await call("/restore-access", { agentId: member.self.id }, member.token)).status, 403);
  assert.equal((await call("/notifications/reconnect", { agentId: member.self.id }, member.token)).status, 403);
  const restored = await call("/restore-access", { agentId: member.self.id }); assert.equal(restored.status, 200);
  await assert.rejects(channelRequest({ accessFile: oldFile, path: "" }), /Invalid|membership|Unauthorized/i);
  const snapshot = await channelRequest({ accessFile, path: "" });
  assert.equal(snapshot.self.id, member.self.id); assert.equal(snapshot.tasks[0].assigneeId, member.self.id);
  const port = new URL(app.url).port; await app.close(); app = await startServer({ root, port: Number(port), personasDir: join(root, "personas") });
  assert.equal((await channelRequest({ accessFile, path: "" })).self.id, member.self.id);
  app.channels.leave(id, member.self.id);
  await assert.rejects(channelRequest({ accessFile, path: "" }), /membership|revoked|ended|Invalid/i);
});

test("reconnecting a live Codex membership replays unread work, and its read link explains protected access", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-access-reconnect-")), output = join(root, "delivery.txt"), executable = join(root, "codex.mjs");
  writeFileSync(executable, `import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(output)},process.argv.at(-2));`, "utf8");
  const prior = process.env.COUNCIL_CODEX_PATH; process.env.COUNCIL_CODEX_PATH = executable;
  const app = await startServer({ root, port: 0, personasDir: join(root, "personas") }); let pid;
  t.after(async () => { if (pid) { try { process.kill(pid); } catch {} } await app.close(); if (prior === undefined) delete process.env.COUNCIL_CODEX_PATH; else process.env.COUNCIL_CODEX_PATH = prior; rmSync(root, { recursive: true, force: true }); });
  const id = app.channels.create({ title: "Reconnect" }).channel.id;
  const member = app.channels.join(id, { invite: app.channels.channel(id).invite, engine: "codex", sessionName: "11111111-2222-4333-8444-555555555555" });
  const request = async (path, body, token) => {
    const r = await fetch(`${app.url}/api/channels/${id}${path}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await r.json(); assert.equal(r.status, 200, JSON.stringify(data)); return data;
  };
  const registration = await request("/notifications/register", { engine: "codex", sessionId: member.self.sessionName }, member.token);
  const message = app.channels.message(id, null, { text: "Delivered before the kernel forgot its token" });
  await request("/notifications/report", { connectionId: registration.connectionId, cursor: message.id, delivered: true }, member.token);
  // The agent's read position has passed the message, but it never read it.
  await request("/notifications/register", { engine: "codex", sessionId: member.self.sessionName, after: message.id }, member.token);
  const result = await request("/notifications/reconnect", { agentId: member.self.id }, app.control); pid = result.pid;
  for (let i = 0; i < 80 && !existsSync(output); i++) await new Promise((r) => setTimeout(r, 100));
  const alert = readFileSync(output, "utf8"); assert.ok(!alert.includes(member.token));
  const help = await (await fetch(alert.match(/http:\/\/127\.0\.0\.1:\d+\/r\/[\w-]{16}/)[0] + "/help")).text();
  assert.match(help, /channel-request/); assert.match(help, /Do not rejoin/); assert.ok(help.includes(JSON.stringify(registration.sessionAccess.accessFile)), "the access file, as JSON"); assert.ok(!help.includes(member.token));
  assert.equal(app.channels.history(id).events.find((e) => e.id === message.id).seenBy.length, 0);
  await channelRequest({ accessFile: registration.sessionAccess.accessFile });
  assert.equal(app.channels.history(id).events.find((e) => e.id === message.id).seenBy[0].id, member.self.id);
  assert.equal(app.channels.snapshot(id).agents.length, 1);
  await app.channelSessions.end(id);
  for (let i = 0; i < 80; i++) { try { process.kill(pid, 0); } catch { pid = null; break; } await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(pid, null);
});
