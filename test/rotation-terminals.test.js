import test from "node:test";
import { DEFAULT_MIN_STINT_MINUTES } from "../src/settings.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { cleanUpFixtureTerminals } from "../fixtures/terminal-cleanup.js";
import { channelRequest } from "../src/channel-access.js";
import { kickoff } from "../src/channel-kickoff.js";
import { startServer } from "../src/server.js";

cleanUpFixtureTerminals();

// Each invocation runs in its own PTY. Files synchronize test steps only.
// The child has to claim its own seat and use the protected member helper.
async function standIn(helper) {
  const { existsSync, writeFileSync } = await import("node:fs");
  const { randomUUID } = await import("node:crypto");
  const { setTimeout: delay } = await import("node:timers/promises");
  const { channelRequest } = await import(helper);
  const engine = process.argv[2];
  let stage = "reading the prompt";
  try {
    if (!process.stdin.isTTY || !process.stdout.isTTY || process.argv.includes("--resume")) throw Error();
    const claim = JSON.parse(process.argv.at(-1).split(/\r?\n/).find((l) => l.startsWith('{"action":"claim"')));
    const sid = process.argv.indexOf("--session-id");
    stage = "claiming the seat";
    const joined = await channelRequest({ ...claim, engine, model: "fixture", effort: "high",
      sessionName: sid > 0 ? process.argv[sid + 1] : randomUUID() });
    const accessFile = joined.sessionAccess.accessFile;
    const brief = await channelRequest({ accessFile, path: "/work-brief" });
    if (!(await fetch(joined.readUrl)).ok) throw Error();
    const post = (body) => channelRequest({ accessFile, path: "/rotation", method: "POST", body: { ...brief.self.grant, ...body } });
    const waitFor = async (file) => { while (!existsSync(file)) await delay(25); };
    const action = brief.self.rotation?.action;
    if (action === "accept") {
      stage = "checking the targeted handoff";
      const { rotationId, assignmentKey, handoff, assignments } = brief.self.rotation;
      if (joined.self.rotation?.rotationId !== rotationId || handoff?.summary !== "Private builder note" ||
          assignments.length !== 1 || assignments[0].id !== "Store" || assignments[0].writeScopes[0] !== "src/db") throw Error();
      writeFileSync("received", "ok");
      await waitFor("confirm");
      stage = "confirming the handoff";
      const reply = await post({ action: "accept", rotationId, assignmentKey, ready: true });
      if (!reply.accepted || reply.transferred.join() !== "Store") throw Error();
      stage = "recovering the active task";
      const task = await channelRequest({ accessFile, path: "/tasks/Store" });
      if (task.assigneeId !== joined.self.id || task.status !== "in_progress" || !task.readiness.holdsScopes) throw Error();
      writeFileSync("confirmed", "ok");
    } else {
      writeFileSync(engine + ".ready", "ok");
      if (engine === "claude") {
        await waitFor("rotate");
        stage = "reporting compaction";
        const { rotation } = await post({ action: "report", compactions: 2 });
        if (rotation.action !== "handoff") throw Error();
        stage = "parking";
        const parked = await post({ action: "handoff", rotationId: rotation.rotationId, safe: true,
          summary: "Private builder note", next: "Exercise offline sync", evidence: "Storage test passed" });
        if (!parked.parked) throw Error();
        writeFileSync("parked", "ok");
      }
    }
    process.stdin.setRawMode(true);
    process.stdin.resume();
  } catch (error) {
    // Never include credentials, read links or prompt contents in diagnostics.
    writeFileSync("failed", engine + " while " + stage + " (" + (error.status || "fixture") + ")");
    process.exitCode = 1;
  }
}

test("one real terminal rotates while the team stays online and the successor explicitly takes over", { timeout: 90000 }, async (t) => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "council-rotation-pty-")));
  const root = join(base, "Data"), projectPath = join(base, "Fixture project");
  mkdirSync(projectPath);
  const app = await startServer({ root, port: 0, participantOptions: { catalog: { list: assert.fail }, sessionFactory: assert.fail } });
  t.after(async () => {
    await app.close();
    rmSync(base, { recursive: true, force: true });
  });
  const c = app.channels;
  const pty = c.terminalHost.available();
  if (!pty.available) return t.skip(pty.reason);
  // Only explicit ticks. Neither runtime identity nor pressure samples may use real session data.
  clearInterval(c.rotation.timer);
  c.identityResolver = { resolve: () => ({}) };
  c.rotation.counter.sample = async () => null;
  const script = join(base, "stand-in.mjs");
  const helper = new URL("../src/channel-access.js", import.meta.url).href;
  writeFileSync(script, `await (${standIn})(${JSON.stringify(helper)});\n`);
  c.launch.tools = async (engine) => ({
    executable: { path: process.execPath, command: process.execPath, args: [script, engine] },
    models: [{ id: "fixture", isDefault: true, efforts: ["high"] }], version: "fixture",
    help: async () => "--dangerously-bypass-approvals-and-sandbox -C -m -c --model --dangerously-skip-permissions --effort --session-id -i",
  });
  const result = await kickoff(c, {
    requestId: randomUUID(), purpose: "Offline sync", projectPath, start: true, rotationMode: "balanced",
    lead: { engine: "codex" }, workers: [
      { engine: "claude", model: "fixture", effort: "high", roles: ["Builder", "Storage"] },
      { engine: "antigravity", role: "Reviewer" },
    ],
  });
  const id = result.snapshot.channel.id, periodId = c.periods.currentId(id);
  assert.deepEqual(result.results.map((r) => r.mode || r.code), ["terminal", "terminal", "terminal"], result.results[0].reason);
  const signal = (name) => writeFileSync(join(projectPath, name), "ok");
  const waitFor = async (...files) => {
    const failed = join(projectPath, "failed");
    for (let i = 0; i < 1000; i++) {
      if (existsSync(failed)) assert.fail(readFileSync(failed, "utf8"));
      const r = c.rotation.current(id);
      if (r?.state === "failed") assert.fail(r.error);
      if (files.every((file) => existsSync(join(projectPath, file)))) return;
      await delay(30);
    }
    assert.fail("Timed out waiting for " + files.join(", "));
  };
  await waitFor("codex.ready", "claude.ready", "antigravity.ready");
  // Sessions older than the minimum stint, so a schedule may rotate them.
  c.run("UPDATE agents SET joinedAt=joinedAt-?", DEFAULT_MIN_STINT_MINUTES * 60000);
  const [lead, builder, reviewer] = c.seats.list(id);
  const run = (seat) => c.terminalHost.get(id, seat.id);
  const unchanged = [run(lead), run(reviewer)], oldRun = run(builder);
  const old = c.agent(id, builder.agentId);
  assert.equal(old.slot, 0);
  assert.equal(c.agent(id, reviewer.agentId).slot, 1);
  assert.equal(c.agent(id, lead.agentId).slot, null);
  const task = c.tasks.create(id, null, { id: "Store", title: "Storage", assigneeId: old.id, writeScopes: ["src/db"] });
  c.tasks.update(id, task.id, old, { action: "accept", version: task.version });
  signal("rotate");
  await waitFor("parked");
  assert.equal(c.rotation.current(id).state, "parked");
  assert.equal(run(builder).status, "running");
  await delay(1550);
  await c.rotation.tick();
  await waitFor("received");
  const fresh = c.seats.get(id, builder.id);
  assert.equal(c.rotation.current(id).state, "accepting");
  assert.notEqual(fresh.agentId, old.id);
  assert.equal(fresh.name, builder.name);
  assert.equal(c.publicAgent(c.agent(id, fresh.agentId)).name, builder.name + "-2");
  assert.equal(c.agent(id, fresh.agentId).slot, old.slot);
  assert.deepEqual(fresh.roles, builder.roles);
  assert.notEqual(run(fresh).launchId, oldRun.launchId);
  assert.notEqual(c.agent(id, fresh.agentId).sessionName, old.sessionName);
  assert.ok(c.agent(id, old.id).leftAt);
  assert.equal(c.periods.grant(id, old.id), null);
  assert.equal(c.get("SELECT processStatus FROM channel_seat_runs WHERE id=?", oldRun.launchId).processStatus, "exited");
  assert.equal(c.tasks.get(id, task.id).assigneeId, old.id);
  assert.equal(c.tasks.get(id, task.id).readiness.holdsScopes, true);
  assert.throws(() => c.rotation.command(id, null, { action: "request", periodId, agentId: lead.agentId }), { status: 409 });
  const member = (seat, path) => channelRequest({ accessFile: c.access.file(seat.agentId), path });
  const pendingTeam = (await member(lead, "/work-brief")).team;
  assert.ok(!pendingTeam.some((m) => m.id === old.id));
  assert.equal(pendingTeam.find((m) => m.id === fresh.agentId).rotating, true);
  assert.ok(!JSON.stringify(pendingTeam).includes("Private builder note"));
  await assert.rejects(member(builder, "/work-brief"), { status: 401 });
  await assert.rejects(channelRequest({ accessFile: c.access.file(fresh.agentId), path: "/periods/check",
    method: "POST", body: c.periods.grant(id, fresh.agentId) }), { status: 409 });
  for (const path of ["/work-brief", "/history?after=0", ""])
    assert.ok(!JSON.stringify(await member(reviewer, path)).includes("Private builder note"));
  const detail = "/rotation?seatId=" + fresh.id;
  await assert.rejects(member(reviewer, detail), { status: 403 });
  const log = await fetch(app.url + "/api/channels/" + id + detail, { headers: { Authorization: "Bearer " + app.control } });
  assert.equal((await log.json()).handoffs[0].handoff.summary, "Private builder note");
  signal("confirm");
  await waitFor("confirmed");
  assert.equal(c.rotation.current(id), undefined);
  assert.equal(c.rotation.latest(id).state, "accepted");
  const owner = (await member(lead, "/work-brief")).team.find((m) => m.id === fresh.agentId);
  assert.deepEqual([owner.name, owner.roles, owner.model, owner.effort, owner.openAssignments, owner.rotating],
    [builder.name + "-2", ["Builder", "Storage"], "fixture", "high", 1, undefined]);
  // A stale browser tab still targeting the departed member must not close the successor.
  const staleRemoval = await fetch(app.url + "/api/channels/" + id + "/agents/" + old.id + "/remove", {
    method: "POST", headers: { Authorization: "Bearer " + app.control, "Content-Type": "application/json" }, body: "{}",
  });
  assert.equal(staleRemoval.status, 409);
  const continued = c.tasks.get(id, task.id);
  assert.equal(continued.assigneeId, fresh.agentId);
  assert.equal(continued.status, "in_progress");
  assert.equal(continued.readiness.holdsScopes, true);
  assert.equal(c.periods.currentId(id), periodId);
  assert.equal(c.channel(id).orchestratorId, lead.agentId);
  assert.deepEqual([run(lead), run(reviewer)], unchanged);
  assert.equal(c.terminalHost.owners(id).length, 3);
});
