import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";
import { claimSeat } from "../src/channel-access.js";
import { needsYou } from "../web/channel-attention.js";

// No real agent CLI: any catalog lookup or session start fails the test instead.
const realToolReached = (what) => { throw new Error(`Test reached the real ${what}; use a fake`); };
const noRealTools = {
  catalog: { list: async () => realToolReached("tool catalog"), resolve: async () => realToolReached("tool catalog"), public: (engines) => engines },
  sessionFactory: () => realToolReached("agent session factory"),
};

// Refresh research (research-refresh-contract.md). Agents are plain channel
// members driven by the test; nothing starts a real tool.
const day = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const good = (earlier) => `# GPU workflows\n\n## What changed since the last run\n- New: a faster sampler.\n\nEarlier report: [GPU workflows](${earlier})\n\n## Claims\n| Claim | Source | Date checked | Status |\n| --- | --- | --- | --- |\n| 16 GB fits SDXL | https://example.org | 2026-12-10 | still true |\n`;

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-research-"));
  const app = await startServer({ root, port: 0, participantOptions: noRealTools });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const c = app.channels;
  c.launch.tools = async (engine) => engine === "claude"
    ? { executable: { command: "/fake/claude", args: [], path: "/fake/claude" }, version: "2.1.345", models: [], help: async () => "" }
    : { executable: null };
  c.terminalHost.available = () => ({ available: false, reason: "Council terminals are off in this test" });
  const id = c.create({ title: "GPU research" }).channel.id;
  const folder = c.files.folder(id);
  mkdirSync(join(folder, "research"), { recursive: true });
  const write = (rel, text) => { writeFileSync(join(folder, rel), text); return rel; };
  async function call(path, body, token = app.control) {
    const response = await fetch(app.url + "/api/channels/" + id + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json() };
  }
  const earlier = c.files.register(id, null, { path: write("research/gpu-workflows-2026-11-01.md", "# GPU workflows\n"), category: "research", title: "GPU workflows" });
  const member = c.join(id, { invite: c.channel(id).invite, name: "Rhea", engine: "claude", sessionName: "rhea" });
  const grant = () => c.periods.grant(id, member.self.id);
  const asMember = (path, body) => call(path, { ...grant(), ...body }, member.token);
  const task = (taskId) => c.tasks.get(id, taskId);
  const refreshes = async () => (await call("/research/refresh")).data.refreshes;
  return { app, c, id, call, write, earlier, member, asMember, task, refreshes, folder };
}

test("research refresh cannot assign the orchestration-only lead", async (t) => {
  const { c, id, call, earlier, member } = await fixture(t);
  c.orchestrator(id, member.self.id);
  c.setOrchestrationOnly(id, true);
  const response = await call("/research/refresh", { requestId: "restricted", fileId: earlier.id });
  assert.equal(response.status, 403);
  assert.deepEqual(c.tasks.list(id), []);
});

test("a refresh assigns one research task with a dated output; a repeated press does nothing twice", async (t) => {
  const { c, id, call, earlier, member, task, refreshes } = await fixture(t);
  const seatId = member.self.seatId;
  const body = { requestId: "r1", fileId: earlier.id, seatId, focus: "Check the 5070 cards" };
  const first = await call("/research/refresh", body);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  const op = first.data.refresh;
  assert.equal(op.outcome, "running");
  assert.equal(op.outputPath, `research/gpu-workflows-${day(c.now())}.md`);
  const assigned = task(op.taskId);
  assert.deepEqual([assigned.kind, assigned.assigneeId, assigned.status], ["research", member.self.id, "assigned"]);
  assert.match(assigned.description, /gpu-workflows-2026-11-01\.md/);
  assert.match(assigned.description, new RegExp(op.outputPath.replace(/[.]/g, "\\.")));
  assert.match(assigned.description, /What changed since the last run/);
  assert.match(assigned.description, /5070/);

  assert.equal((await call("/research/refresh", body)).data.refresh.id, op.id, "same request, same operation");
  assert.equal((await call("/research/refresh", { ...body, focus: "Other" })).data.code, "different_request");
  const again = await call("/research/refresh", { ...body, requestId: "r2" });
  assert.deepEqual([again.status, again.data.code], [409, "refresh_running"]);
  assert.match(again.data.error, new RegExp(op.taskId));
  assert.equal(c.tasks.list(id).length, 1);
  assert.equal((await refreshes()).length, 1);
  assert.equal((await call("/research/refresh", { ...body, requestId: "x" }, member.token)).status, 403, "only the Human presses it");
});

test("completion is refused until the report leads with what changed, links the earlier one and lists claims; then it supersedes the earlier report", async (t) => {
  const { c, id, call, earlier, member, asMember, task, write, refreshes } = await fixture(t);
  const op = (await call("/research/refresh", { requestId: "r1", fileId: earlier.id, seatId: member.self.seatId })).data.refresh;
  assert.equal((await asMember(`/tasks/${op.taskId}`, { action: "accept", version: 1 })).status, 200);
  const complete = (file) => asMember(`/tasks/${op.taskId}`, { action: "complete", version: task(op.taskId).version, file });
  write(op.outputPath, "# GPU workflows\n\n## Claims\n| Claim | Source | Date checked | Status |\n");
  assert.match((await complete(op.outputPath)).data.error, /What changed/);
  write(op.outputPath, good("other.md"));
  assert.match((await complete(op.outputPath)).data.error, /earlier report/i);
  write(op.outputPath, good("gpu-workflows-2026-11-01.md").replace(/\| Claim .*\n\| --- .*\n/, ""));
  assert.match((await complete(op.outputPath)).data.error, /Claim, Source, Date checked and Status/);
  write("research/elsewhere.md", good("gpu-workflows-2026-11-01.md"));
  assert.match((await complete("research/elsewhere.md")).data.error, new RegExp(op.outputPath.replace(/[.]/g, "\\.")));
  write(op.outputPath, good("gpu-workflows-2026-11-01.md"));
  const done = await complete(op.outputPath);
  assert.equal(done.status, 200, JSON.stringify(done.data));
  const [settled] = await refreshes();
  assert.equal(settled.outcome, "complete");
  const output = c.files.find(id, settled.outputFileId);
  assert.equal(output.relPath, op.outputPath);
  assert.equal(output.title, `GPU workflows, ${day(c.now())}`, "named after the report it refreshes, with its date");
  const prior = c.files.find(id, earlier.id);
  assert.deepEqual([prior.status, prior.supersededBy, prior.missing], ["superseded", output.id, false], "the earlier report stays readable");
  const update = c.get("SELECT authorId,payload FROM channel_events WHERE channelId=? AND type='file.updated'", id);
  assert.deepEqual([update.authorId, JSON.parse(update.payload).action], [null, "refresh"], "Council, not an agent, supersedes it");
  const event = c.all("SELECT payload FROM channel_events WHERE channelId=? AND type='research.refreshed'", id).map((e) => JSON.parse(e.payload));
  const changes = (await call("/periods/return?afterEventId=0")).data.changes.filter((ch) => ch.kind === "research");
  assert.deepEqual(changes.map((ch) => [ch.title, ch.action]), [["GPU workflows", "refreshed"]], "the return view lists it");
  assert.deepEqual(event, [{ refreshId: op.id, id: op.id, title: "GPU workflows", taskId: op.taskId, priorFileId: earlier.id, outputFileId: output.id, outcome: "complete", reason: "" }]);
});

test("two refreshes on the same day get distinct names", async (t) => {
  const { c, call, earlier, member, asMember, task, write } = await fixture(t);
  const run = async (requestId, fileId, linked) => {
    const op = (await call("/research/refresh", { requestId, fileId, seatId: member.self.seatId })).data.refresh;
    await asMember(`/tasks/${op.taskId}`, { action: "accept", version: 1 });
    write(op.outputPath, good(linked));
    const done = await asMember(`/tasks/${op.taskId}`, { action: "complete", version: task(op.taskId).version, file: op.outputPath });
    assert.equal(done.status, 200, JSON.stringify(done.data));
    return (await call("/research/refresh")).data.refreshes.find((r) => r.id === op.id);
  };
  const first = await run("r1", earlier.id, "gpu-workflows-2026-11-01.md");
  const second = await run("r2", first.outputFileId, `gpu-workflows-${day(c.now())}.md`);
  assert.equal(second.outputPath, `research/gpu-workflows-${day(c.now())}-2.md`);
  assert.notEqual(second.outputFileId, first.outputFileId);
});

test("a cancelled refresh is incomplete and leaves the last good report current", async (t) => {
  const { c, id, call, earlier, member, asMember, task, write, refreshes } = await fixture(t);
  const op = (await call("/research/refresh", { requestId: "r1", fileId: earlier.id, seatId: member.self.seatId })).data.refresh;
  await asMember(`/tasks/${op.taskId}`, { action: "accept", version: 1 });
  write(op.outputPath, "# half done\n");
  await asMember("/files", { path: op.outputPath, category: "research" });
  assert.equal((await call(`/tasks/${op.taskId}`, { action: "cancel", version: task(op.taskId).version, note: "Sources were down" })).status, 200);
  const [settled] = await refreshes();
  assert.deepEqual([settled.outcome, settled.outputFileId], ["incomplete", null]);
  assert.match(settled.reason, /cancelled/i);
  assert.equal(c.files.find(id, earlier.id).status, "current");
  const partial = c.files.list(id).find((f) => f.relPath === op.outputPath);
  assert.match(partial.description, /Incomplete refresh/);
  assert.equal((await call("/research/refresh", { requestId: "r2", fileId: earlier.id, seatId: member.self.seatId })).status, 200, "a new refresh can start");
});

test("Refresh research on a stopped project continues it with just that member, who gets the task", async (t) => {
  const { app, c, id, call, earlier, task, write } = await fixture(t);
  const seat = (await call("/seats", { name: "Ada", engine: "claude" })).data;
  const periodId = c.periods.currentId(id);
  await call("/periods/stop", { periodId });
  await call("/periods/stop-now", { periodId });
  assert.equal((await call("/research/refresh", { requestId: "r1", fileId: earlier.id, seatId: seat.id })).data.code, "stopped_period_required");
  const pressed = await call("/research/refresh", { requestId: "r1", fileId: earlier.id, seatId: seat.id, stoppedPeriodId: periodId, focus: "Check prices" });
  assert.equal(pressed.status, 200, JSON.stringify(pressed.data));
  const op = pressed.data.refresh;
  assert.equal(c.channel(id).stoppedAt, null);
  const continued = c.get("SELECT * FROM channel_periods WHERE id=?", op.periodId);
  assert.match(continued.focus, /Refresh research: GPU workflows\. Check prices/);
  assert.deepEqual(c.all("SELECT seatId FROM channel_reconnects WHERE periodId=?", op.periodId).map((r) => r.seatId), [seat.id], "only the chosen member comes back");
  assert.equal(task(op.taskId).assigneeId, null);
  assert.equal((await call("/research/refresh", { requestId: "r1", fileId: earlier.id, seatId: seat.id, stoppedPeriodId: periodId, focus: "Check prices" })).data.refresh.id, op.id);

  let run;
  for (let i = 0; i < 100 && !run; i++) {
    run = c.get("SELECT * FROM channel_seat_runs WHERE seatId=? AND attemptId IS NOT NULL", seat.id);
    if (run && !existsSync(c.launch.joinFile(run.id))) run = null;
    if (!run) await new Promise((r) => setTimeout(r, 10));
  }
  const joined = await claimSeat({ joinFile: c.launch.joinFile(run.id), engine: "claude", sessionName: "ada-2", actualCwd: seat.cwd });
  assert.equal(task(op.taskId).assigneeId, joined.self.id, "assigned to the member the seat confirmed");
  assert.equal(task(op.taskId).status, "assigned", "the member still accepts it");

  // Once it settles, Needs you says the member is still running, until the Human stops or dismisses it.
  // The claim delivers the token to the access file; the test takes a fresh one.
  const grant = c.periods.grant(id, joined.self.id), token = c.reissueToken(id, joined.self.id);
  const asAda = (path, body) => call(path, { ...grant, ...body }, token);
  assert.deepEqual((await call("")).data.refreshNotices, []);
  const accepted = await asAda(`/tasks/${op.taskId}`, { action: "accept", version: task(op.taskId).version });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  write(op.outputPath, good("gpu-workflows-2026-11-01.md"));
  assert.equal((await asAda(`/tasks/${op.taskId}`, { action: "complete", version: task(op.taskId).version, file: op.outputPath })).status, 200);
  const snap = (await call("")).data;
  assert.deepEqual(snap.refreshNotices, [{ refreshId: op.id, outcome: "complete", seatId: seat.id, seatName: "Ada" }]);
  const strip = needsYou(snap);
  assert.ok(strip.show);
  const item = strip.items.find((i) => i.key === "refresh");
  assert.equal(item.label, "Refresh done; Ada is still running");
  assert.deepEqual([item.action, item.refreshId], ["stop", op.id]);
  assert.equal(needsYou({ ...snap, teamLeadId: "o", channel: { ...snap.channel, orchestratorId: "o" } }).items.some((i) => i.key === "refresh"), true, "shown with an orchestrator too");
  assert.equal((await call(`/research/refresh/${op.id}`, { action: "dismiss" })).status, 200);
  assert.deepEqual((await call("")).data.refreshNotices, []);
  void app;
});

test("a refresh started on a running project raises no stop notice, and a stop clears one", async (t) => {
  const { c, id, call, earlier, member, asMember, task, write } = await fixture(t);
  const op = (await call("/research/refresh", { requestId: "r1", fileId: earlier.id, seatId: member.self.seatId })).data.refresh;
  await asMember(`/tasks/${op.taskId}`, { action: "accept", version: 1 });
  write(op.outputPath, good("gpu-workflows-2026-11-01.md"));
  await asMember(`/tasks/${op.taskId}`, { action: "complete", version: task(op.taskId).version, file: op.outputPath });
  assert.deepEqual((await call("")).data.refreshNotices, []);
  c.run("UPDATE channel_research_refreshes SET fromStopped=1 WHERE id=?", op.id);
  assert.equal((await call("")).data.refreshNotices.length, 1);
  await call("/periods/stop", { periodId: c.periods.currentId(id) });
  assert.deepEqual((await call("")).data.refreshNotices, [], "Stop for now clears it");
});

test("a dated name already on disk is skipped", async (t) => {
  const { c, call, earlier, member, write } = await fixture(t);
  write(`research/gpu-workflows-${day(c.now())}.md`, "# Saved by hand\n");
  const op = (await call("/research/refresh", { requestId: "r1", fileId: earlier.id, seatId: member.self.seatId })).data.refresh;
  assert.equal(op.outputPath, `research/gpu-workflows-${day(c.now())}-2.md`);
});

test("two refreshes reserved before either report is written still get distinct names; a member who isn't working is refused", async (t) => {
  const { c, id, call, earlier, member, write } = await fixture(t);
  mkdirSync(join(c.files.folder(id), "notes"), { recursive: true });
  const other = c.files.register(id, null, { path: write("notes/gpu-workflows.md", "# Other\n"), category: "research" });
  const a = (await call("/research/refresh", { requestId: "r1", fileId: earlier.id, seatId: member.self.seatId })).data.refresh;
  const b = (await call("/research/refresh", { requestId: "r2", fileId: other.id, seatId: member.self.seatId })).data.refresh;
  assert.deepEqual([a.outputPath, b.outputPath], [`research/gpu-workflows-${day(c.now())}.md`, `research/gpu-workflows-${day(c.now())}-2.md`]);
  const planned = (await call("/seats", { name: "Ada", engine: "claude" })).data;
  const third = c.files.register(id, null, { path: write("research/prices.md", "# Prices\n"), category: "report" });
  const offline = await call("/research/refresh", { requestId: "r3", fileId: third.id, seatId: planned.id });
  assert.deepEqual([offline.status, offline.data.code], [409, "seat_offline"]);
});
