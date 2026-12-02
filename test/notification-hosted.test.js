import test from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { startServer } from "../src/server.js";
const exec = promisify(execFile);
const until = async (fn) => { for (let n = 0; n < 100; n++) { if (fn()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error("Listener condition timed out"); };

test("Council-hosted Antigravity listener outlives the setup command and guards its session/environment", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-hosted-alert-"));
  const output = join(root, "received.jsonl"), fake = join(root, "fake-agy.mjs");
  const sessionId = randomUUID(), secret = "fixture-memory-only-native-secret";
  writeFileSync(fake, `import {appendFileSync} from 'node:fs';
    if (process.argv[2] !== 'agentapi' || process.argv[3] !== 'send-message' || process.argv[5] !== ${JSON.stringify(sessionId)} || process.env.ANTIGRAVITY_CSRF_TOKEN !== ${JSON.stringify(secret)}) process.exit(2);
    appendFileSync(${JSON.stringify(output)},JSON.stringify({message:process.argv[6]})+'\\n');`, "utf8");
  const saved = process.env.COUNCIL_ANTIGRAVITY_PATH;
  process.env.COUNCIL_ANTIGRAVITY_PATH = fake;
  const app = await startServer({ root: join(root, "home"), port: 0, personasDir: join(root, "personas") });
  let pid;
  t.after(async () => {
    if (pid) { try { process.kill(pid); } catch {} }
    await app.close();
    if (saved === undefined) delete process.env.COUNCIL_ANTIGRAVITY_PATH; else process.env.COUNCIL_ANTIGRAVITY_PATH = saved;
    rmSync(root, { recursive: true, force: true });
  });
  const id = app.channels.create({ title: "Hosted fixture" }).channel.id;
  const member = app.channels.join(id, { invite: app.channels.channel(id).invite, engine: "antigravity", sessionName: sessionId });
  const environment = { ANTIGRAVITY_CONVERSATION_ID: sessionId, ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:9988", ANTIGRAVITY_CSRF_TOKEN: secret };
  const channelUrl = `${app.url}/api/channels/${id}`;
  const start = async (body, token = member.token) => fetch(channelUrl + "/notifications/start", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const body = { sessionId, cursor: 0, environment };
  assert.equal((await start(body, app.control)).status, 403);
  assert.equal((await start(body, "invalid")).status, 401);
  assert.equal((await start({ ...body, sessionId: "wrong" })).status, 409);
  assert.equal((await start({ ...body, environment: { ...environment, NODE_OPTIONS: "--inspect" } })).status, 400);
  assert.equal((await start({ ...body, environment: { ...environment, ANTIGRAVITY_LS_ADDRESS: "example.com:80" } })).status, 400);
  const launcher = join(root, "setup.mjs");
  writeFileSync(launcher, `import {startNotificationHelper} from ${JSON.stringify(new URL("../src/notification-client.js", import.meta.url).href)};
    let data='';for await(const chunk of process.stdin)data+=chunk;
    const input=JSON.parse(data);
    const result=process.platform==='win32'?await startNotificationHelper(input):await (await fetch(input.channelUrl+'/notifications/start',{method:'POST',headers:{Authorization:'Bearer '+input.token,'Content-Type':'application/json'},body:JSON.stringify({sessionId:input.sessionId,cursor:0,environment:{ANTIGRAVITY_CONVERSATION_ID:process.env.ANTIGRAVITY_CONVERSATION_ID,ANTIGRAVITY_LS_ADDRESS:process.env.ANTIGRAVITY_LS_ADDRESS,ANTIGRAVITY_CSRF_TOKEN:process.env.ANTIGRAVITY_CSRF_TOKEN}})})).json();
    console.log(JSON.stringify(result));`, "utf8");
  const child = execFile(process.execPath, [launcher], { env: { ...process.env, ...environment, COUNCIL_HOME: join(root, "launcher-home") }, windowsHide: true });
  child.stdin.end(JSON.stringify({ channelUrl, token: member.token, engine: "antigravity", sessionId, cursor: 0 }));
  const result = await new Promise((resolve, reject) => { let stdout = ""; child.stdout.on("data", (b) => stdout += b); child.once("error", reject); child.once("exit", (code) => code === 0 ? resolve(JSON.parse(stdout)) : reject(new Error("Fixture launcher failed"))); });
  pid = result.pid; assert.equal(result.enabled, true); process.kill(pid, 0);
  if (process.platform === "win32") {
    const { stdout } = await exec("powershell.exe", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}').ParentProcessId`], { windowsHide: true });
    assert.equal(Number(stdout.trim()), process.pid, "Council owns the worker, not the exited tool command");
  }
  app.channels.message(id, null, { text: "Wake after the setup command exits" });
  await until(() => existsSync(output) && readFileSync(output, "utf8").includes("new activity in"));
  assert.equal(app.channels.history(id, null).events.some((e) => e.type === "message.seen"), false);
  assert.equal(JSON.stringify(app.channels.notifications.status(app.channels.agent(id, member.self.id))).includes(secret), false);
  await app.channelSessions.end(id);
  await until(() => readFileSync(output, "utf8").includes("ended the work session"));
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }); pid = null;
});
