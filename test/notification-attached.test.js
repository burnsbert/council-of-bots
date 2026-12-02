import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startServer } from "../src/server.js";
import { notificationInstructions } from "../src/notification-instructions.js";

const cli = fileURLToPath(new URL("../bin/council-of-bots.js", import.meta.url));
const sessionId = "12345678-1234-1234-1234-123456789abc";
const until = async (fn) => {
  for (let i = 0; i < 160; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail("Timed out waiting for the attached helper");
};

// Claude Code delivers inbox messages from its own descendants without an
// approval prompt, so the attached helper must do its work in the process the
// agent started (a background task) instead of handing off to a detached one.
test("attached helper listens in the started process, delivers alerts and exits on session end", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-attached-"));
  const app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  const socketPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\council-attached-${randomUUID()}`
      : join(root, "inbox.sock");
  const connections = [];
  const received = [];
  const inbox = createServer((socket) => {
    let text = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      text += chunk;
    });
    socket.on("end", () => {
      const lines = text.trim().split("\n").filter(Boolean).map(JSON.parse);
      connections.push(lines);
      for (const line of lines) if (line.type === "user") received.push(line.message.content);
    });
  });
  await new Promise((resolve) => inbox.listen(socketPath, resolve));
  let child;
  t.after(async () => {
    child?.kill();
    await app.close();
    await new Promise((resolve) => inbox.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });

  const id = app.channels.create({ title: "Attached test" }).channel.id;
  const member = app.channels.join(id, {
    invite: app.channels.channel(id).invite,
    engine: "claude",
    sessionName: sessionId,
  });
  child = spawn(process.execPath, [cli, "notifications", "--attached"], {
    env: {
      ...process.env,
      CLAUDE_CODE_SESSION_ID: sessionId,
      CLAUDE_CODE_MESSAGING_SOCKET: socketPath,
      CLAUDE_CODE_MESSAGING_TOKEN: "fixture-child-token",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.stdin.end(
    JSON.stringify({
      channelUrl: `${app.url}/api/channels/${id}`,
      token: member.token,
      engine: "claude",
      cursor: 0,
    }),
  );

  await until(() => stdout.includes("\n"));
  const ready = JSON.parse(stdout.split("\n")[0]);
  assert.equal(ready.state, "ready", stderr);
  assert.equal(ready.attached, true);
  // The listener is the process the agent started, not a detached worker.
  assert.equal(ready.pid, child.pid);
  assert.equal(child.exitCode, null);

  app.channels.message(id, null, { text: "A human direction", key: "one" });
  await until(() => received.length === 1);
  assert.match(received[0], /^Council: new activity in "[^"]+" \(#\d+\)\. Read it: curl(\.exe)? -sS http:\/\/127\.0\.0\.1:\d+\/r\/[\w-]{16}$/);
  assert.ok(
    connections.every(
      (lines) => lines[0]?.type === "auth" && lines[0]?.token === "fixture-child-token",
    ),
  );
  assert.ok(!received.join("\n").includes(member.token));
  assert.equal(
    app.channels.publicAgent(app.channels.agent(id, member.self.id)).notification.state,
    "ready",
  );

  await app.channelSessions.end(id);
  assert.equal(await exited, 0, stderr);
  assert.match(received.at(-1), /human ended the work session/);
  const last = JSON.parse(stdout.trim().split("\n").at(-1));
  assert.equal(last.state, "stopped");
  assert.equal(
    app.channels.publicAgent(app.channels.agent(id, member.self.id)).notification.state,
    "ended",
  );
  child = null;
});

test("Claude invitations run the attached helper as a background task; other platforms do not", () => {
  const api = "http://127.0.0.1:4317/api/channels/00000000-0000-0000-0000-000000000000";
  for (const platform of ["claude", "claude_desktop"]) {
    const text = notificationInstructions(api, platform);
    assert.match(text, / notifications --attached\n/);
    assert.match(text, /background task/);
    assert.match(text, /without an approval prompt/);
  }
  for (const platform of ["codex", "opencode2"]) {
    const text = notificationInstructions(api, platform);
    assert.doesNotMatch(text, /--attached/);
    assert.match(text, / notifications\n/);
  }
  // The general invitation lists every platform, so it explains the Claude step
  // in the Claude lines while keeping the shared command unchanged.
  const general = notificationInstructions(api, "general");
  assert.match(general, / notifications\n/);
  assert.match(general, /- Claude Code: [^\n]*--attached[^\n]*background task/);
});
