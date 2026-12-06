import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startServer } from "../src/server.js";
import { WORKING_ANSWER_DELAY } from "../src/channel-questions.js";
import { channelFolder } from "../src/session-access.js";

async function startFixture(t, { sessionFactory, catalog } = {}) {
  const root = mkdtempSync(join(tmpdir(), "council-revised-int-"));
  const participantOptions = {};
  if (sessionFactory) participantOptions.sessionFactory = sessionFactory;
  if (catalog) participantOptions.catalog = catalog;
  const app = await startServer({ root, port: 0, participantOptions });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const call = async (path, body, token = app.control) => {
    const res = await fetch(`${app.url}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  };
  return { root, app, call };
}

test("all six revised-work-channel features work together over HTTP, MCP, static assets and delete", async (t) => {
  let supervisorCalls = 0, supervisorStopped = 0;
  const fakeCatalog = {
    async list() {
      return [{ id: "claude", label: "Claude", installed: true, auth: "ok", models: [{ id: "sonnet", label: "Sonnet", efforts: ["medium", "high"], defaultEffort: "medium" }] }];
    },
    async resolve(engine, model, effort) {
      return {
        engine: { id: engine, executable: "claude" },
        model: { id: model, defaultEffort: effort || "medium" },
      };
    },
  };
  const fakeFactory = () => ({
    async start() { supervisorCalls++; },
    async turn() { return "# Handoff\n\nGoals and next steps."; },
    async stop() { supervisorStopped++; },
  });

  const { root, app, call } = await startFixture(t, { sessionFactory: fakeFactory, catalog: fakeCatalog });

  // 1. All four new UI assets are served cleanly (no 404).
  for (const asset of ["/channel-questions.js", "/channel-summary.js", "/channel-files.js", "/channel-continue.js"]) {
    const r = await fetch(`${app.url}${asset}`);
    assert.equal(r.status, 200, `${asset} should serve 200`);
  }

  // Create channel and join orchestrator + worker.
  const created = await call("/api/channels", { title: "Revised E2E", purpose: "Ship six improvements" });
  assert.equal(created.status, 201);
  const id = created.data.channel.id;
  const invite = app.channels.channel(id).invite;
  const orch = await call(`/api/channels/${id}/join`, { invite, engine: "claude", model: "opus", effort: "high" });
  const worker = await call(`/api/channels/${id}/join`, { invite, engine: "codex", model: "gpt", effort: "medium" });
  assert.equal(orch.status, 201);
  assert.equal(worker.status, 201);
  assert.equal((await call(`/api/channels/${id}/orchestrator`, { agentId: orch.data.self.id })).status, 200);

  // 2. Local MCP (council-of-bots mcp) exposes all 20 work-channel tools via accessFile without 2.4KB boilerplate.
  const mcp = new Client({ name: "revised-int", version: "1.0.0" });
  await mcp.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../bin/council-of-bots.js", import.meta.url)), "mcp", "--root", root],
    stderr: "pipe",
  }));
  t.after(() => mcp.close());
  const tools = (await mcp.listTools()).tools.map((tool) => tool.name);
  for (const expected of [
    "channel_connect", "channel_questions", "channel_question_create", "channel_question_update",
    "channel_summary", "channel_summary_update", "channel_files", "channel_file_register",
  ]) assert.ok(tools.includes(expected), `missing MCP tool ${expected}`);

  const connectRes = await mcp.callTool({ name: "channel_connect", arguments: { accessFile: orch.data.sessionAccess.accessFile } });
  assert.equal(connectRes.isError, undefined);

  // 3. Q&A via MCP + 10-minute working answer + Human countermand over HTTP.
  let now = Date.now();
  app.channels.now = () => now;
  const qCreate = await mcp.callTool({
    name: "channel_question_create",
    arguments: {
      title: "Branch policy",
      prompt: "Use worktrees?",
      options: [{ key: "a", text: "Yes, isolated worktrees", recommended: true }, { key: "b", text: "No" }],
    },
  });
  assert.equal(qCreate.isError, undefined);
  const q1 = JSON.parse(qCreate.content[0].text);
  assert.equal(q1.id, "Q-1");
  assert.equal(q1.workGuidance, undefined);

  // Before 10 minutes: orchestrator working answer is rejected (409).
  const tooEarly = await mcp.callTool({
    name: "channel_question_update",
    arguments: { questionId: "Q-1", version: 1, action: "orchestrator_answer", optionKey: "a", text: "Working default" },
  });
  assert.equal(tooEarly.isError, true);

  // At 10 minutes: orchestrator working answer succeeds, then Human countermands it.
  now += WORKING_ANSWER_DELAY;
  const workingAns = await mcp.callTool({
    name: "channel_question_update",
    arguments: { questionId: "Q-1", version: 1, action: "orchestrator_answer", optionKey: "a", text: "Proceeding with worktrees" },
  });
  assert.equal(workingAns.isError, undefined);
  assert.equal(JSON.parse(workingAns.content[0].text).status, "orchestrator_answered");

  const counter = await call(`/api/channels/${id}/questions/Q-1`, { version: 2, action: "countermand", optionKey: "b", text: "Use single tree" });
  assert.equal(counter.status, 200);
  assert.equal(counter.data.status, "human_answered");
  assert.equal(counter.data.history.length, 1);
  assert.equal(counter.data.history[0].answer.role, "orchestrator");

  // 4. Summary via MCP + manual refresh + configurable interval.
  const cfg = await call(`/api/channels/${id}/summary/config`, { intervalMinutes: 30 });
  assert.equal(cfg.status, 200);
  assert.equal(cfg.data.intervalMinutes, 30);
  const refresh = await call(`/api/channels/${id}/summary/refresh`, {});
  assert.equal(refresh.status, 200);
  const sumUpd = await mcp.callTool({
    name: "channel_summary_update",
    arguments: { goals: "Deliver 6 features", progress: "Q&A verified" },
  });
  assert.equal(sumUpd.isError, undefined);
  const sumGet = await call(`/api/channels/${id}/summary`);
  assert.equal(sumGet.status, 200);
  assert.equal(sumGet.data.goals, "Deliver 6 features");
  assert.ok(sumGet.data.updatedAt > 0);

  // 5. Files tab registration via MCP + safe content preview.
  const folder = channelFolder(root, id);
  writeFileSync(join(folder, "design-note.md"), "# Tech Design\n\nLooks clean.\n");
  const fReg = await mcp.callTool({
    name: "channel_file_register",
    arguments: { path: "design-note.md", title: "Tech Design", category: "tech-design" },
  });
  assert.equal(fReg.isError, undefined);
  const fList = await call(`/api/channels/${id}/files`);
  assert.equal(fList.status, 200);
  assert.equal(fList.data.files.length, 1);
  assert.equal(fList.data.files[0].category, "tech-design");

  // 6. Continue ended channel: human-only HTTP auth + ephemeral supervisor generation + post-commit event.
  assert.equal((await call(`/api/channels/${id}/continue-preview`, undefined, worker.data.token)).status, 403);
  assert.equal((await call(`/api/channels/${id}/continue`, { engine: "claude", model: "sonnet", effort: "medium" }, worker.data.token)).status, 403);
  assert.equal((await call(`/api/channels/${id}/continue-preview`)).status, 409); // not ended yet

  await call(`/api/channels/${id}/end`, {});
  const prev = await call(`/api/channels/${id}/continue-preview`);
  assert.equal(prev.status, 200);
  assert.equal(prev.data.hasHandoff, false);

  const emitted = [];
  const onEvent = (e) => emitted.push(e);
  app.channels.on("event", onEvent);
  const cont = await call(`/api/channels/${id}/continue`, { engine: "claude", model: "sonnet", effort: "medium", key: "k1" });
  app.channels.off("event", onEvent);
  assert.equal(cont.status, 200);
  assert.equal(supervisorCalls, 1);
  assert.equal(supervisorStopped, 1);
  assert.equal(cont.data.handoffFile, "HANDOFF.md");
  assert.ok(emitted.some((e) => e.channelId === cont.data.channelId && e.type === "channel.created"));
  assert.ok(emitted.some((e) => e.channelId === cont.data.channelId && e.type === "file.registered"));

  const childFiles = await call(`/api/channels/${cont.data.channelId}/files`);
  assert.equal(childFiles.status, 200);
  assert.ok(childFiles.data.files.some((f) => f.category === "handoff"));
  assert.ok(existsSync(join(channelFolder(root, cont.data.channelId), "HANDOFF.md")));

  // 7. Deleting both channels succeeds cleanly with all new tables populated (foreign_keys=ON).
  assert.equal((await call(`/api/channels/${cont.data.channelId}/delete`, {})).status, 200);
  assert.equal((await call(`/api/channels/${id}/delete`, {})).status, 200);
});
