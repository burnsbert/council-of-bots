import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { channelRequest, claimSeat } from "../src/channel-access.js";
import { kickoff } from "../src/channel-kickoff.js";
import { EngineCatalog } from "../src/engines.js";
import { startServer } from "../src/server.js";
import { saveSettings } from "../src/settings.js";
import { matchingProjects, quickTeam } from "../web/work-home.js";
import { roleChoices } from "../web/work-roles.js";

test("quick setup defaults to Trio and offers optional specialties without changing member identities", () => {
  const team = quickTeam();
  assert.deepEqual(team, quickTeam("team"));
  assert.deepEqual(team.map(m => m.roles), [undefined, ["Builder"], ["Review & QA"]]);
  const front = "UX/Front-end Developer", back = "Data/Backend Developer";
  const choices = roleChoices(["Builder"], 0);
  for (const label of ["Builder", "Review & QA", "Research & Design", front, back]) assert.ok(choices.includes(label));
  assert.ok(!choices.some(label => /orchestrator|team lead/i.test(label)));
  assert.ok(!roleChoices(["builder"], 1).some(label => label.toLowerCase() === "builder"));
  assert.deepEqual(roleChoices(["builder"], 0).filter(label => label.toLowerCase() === "builder"), ["builder"]);
  assert.ok(roleChoices([front, "Accessibility"], 1).includes("Accessibility"));
  assert.ok(!roleChoices([front, back], 0).includes(back));
  team[1] = { ...team[1], model: "sample", effort: "high", roles: [front, "Review & QA"] };
  team[2].roles = [back];
  assert.deepEqual(quickTeam("quartet", team).slice(0, 3), team);
  assert.deepEqual(quickTeam("pair", [{ roles: ["Builder"] }, { roles: [] }]).map(m => m.roles), [undefined, []]);
});

test("folder suggestions include saved and stopped work without matching adjacent projects or archived channels", () => {
  const win = { projectPath: "D:\\My Work\\Reader", agentCount: 2 };
  const stopped = { ...win, stoppedAt: 1 };
  const posix = { projectPath: "/work/Reader" };
  const channels = [win, stopped, { ...win, archived: 1 }, { ...win, endedAt: 1 }, posix, {}];
  assert.deepEqual(matchingProjects(channels, "d:/my work/reader/"), [win, stopped]);
  assert.deepEqual(matchingProjects(channels, "/work/Reader/"), [posix]);
  for (const path of ["", " ", "D:/My Work/Reader2", "/work/reader", "/work", "/work/Reader/src"])
    assert.deepEqual(matchingProjects(channels, path), []);
});

// Exercise the real HTTP and protected claim paths. No real engine discovery,
// command or PTY may run, including on restart or after an unexpected call.
const unused = () => assert.fail("Unexpected use of a real provider");
const fakeCatalog = { list: unused, resolve: unused, public: unused };
const help = "--dangerously-bypass-approvals-and-sandbox -C -m -c --model --dangerously-skip-permissions --effort --session-id -i";
const tool = (engine) => ({
  executable: { path: "/fake/" + engine, command: "/fake/" + engine, args: [] },
  models: [{ id: "fixture", isDefault: true, efforts: ["high"] }],
  version: "fixture", help: async () => help,
});

async function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "council-kickoff-")));
  const root = join(base, "Data"), projectPath = join(base, "Shared project");
  mkdirSync(projectPath);
  const starts = [];
  let app;
  async function open() {
    app = await startServer({ root, port: 0, participantOptions: { catalog: fakeCatalog, sessionFactory: unused } });
    app.channels.launch.tools = async (engine) => tool(engine);
    app.channels.terminalHost.available = () => ({ available: true });
    app.channels.terminalHost.start = (spec) => starts.push(spec);
    app.channels.terminalHost.startBackground = unused;
    return app.channels;
  }
  t.after(async () => {
    await app?.close();
    rmSync(base, { recursive: true, force: true });
  });
  async function post(body, token = app.control) {
    const r = await fetch(app.url + "/api/channels/kickoff", {
      method: "POST", headers: { authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return { status: r.status, ...(await r.json()) };
  }
  const spec = {
    requestId: randomUUID(), purpose: "Fix import errors\nKeep old projects readable.", projectPath,
    start: true, lead: { engine: "codex", model: "fixture", effort: "high" },
    workers: [{ engine: "claude", role: "Implementation" }, { engine: "antigravity", role: "Verification" }],
  };
  return { c: await open(), spec, post, starts, reopen: async () => { await app.close(); return open(); } };
}

test("empty briefs never create projects and only implicit titles request a name", async (t) => {
  const { c, spec, post, starts } = await fixture(t);
  for (const purpose of [undefined, " ", "\n\t"]) {
    assert.equal((await post({ ...spec, purpose, title: "Named" })).status, 400);
    assert.equal((await post({ requestId: spec.requestId, purpose, start: false })).status, 400);
  }
  assert.equal(c.list().length, 0);
  assert.equal(starts.length, 0);
  const title = "Fix import errors";
  const named = await post({ ...spec, title, start: false });
  assert.equal(named.snapshot.channel.titleRequestId, null);
  assert.equal((await post({ ...spec, start: false })).status, 409, "a retry cannot silently change who chooses the name");
});

test("an unnamed kickoff asks the orchestrator to choose a name on claim and remembers it on replay", async (t) => {
  const { c, spec, post, reopen } = await fixture(t);
  const { snapshot, results } = await post({ ...spec, title: "   ", workers: [] });
  const { id, titleRequestId } = snapshot.channel;
  assert.ok(titleRequestId);
  const lead = await claimSeat({
    joinFile: c.launch.joinFile(results[0].startId), engine: "codex", sessionName: randomUUID(), actualCwd: spec.projectPath,
  });
  assert.equal(lead.self.naming.titleRequestId, titleRequestId);
  const { accessFile } = lead.sessionAccess;
  const brief = await channelRequest({ accessFile, path: "/work-brief" });
  assert.equal(brief.next, lead.self.naming.instruction);
  assert.match(brief.text, /POST \/title/);
  const title = "Legacy Project Imports";
  const request = { accessFile, path: "/title", method: "POST", body: { ...brief.self.grant, titleRequestId, title } };
  assert.equal((await channelRequest(request)).title, title);
  await assert.rejects(channelRequest(request), { status: 409 });
  assert.equal((await channelRequest({ accessFile, path: "/work-brief" })).self.naming, undefined);
  const events = c.history(id, null).events.filter(e => e.type === "channel.renamed");
  assert.equal(events.length, 1);
  assert.equal(events[0].authorId, lead.self.id);
  await reopen();
  const saved = (await post({ ...spec, workers: [] })).snapshot.channel;
  assert.equal(saved.id, id);
  assert.equal(saved.title, title);
  assert.equal(saved.titleRequestId, null);
});

test("quick teams give both builders the same role, distinct names and independent settings", async (t) => {
  const { spec, post, starts } = await fixture(t);
  const choices = quickTeam("quintet");
  assert.deepEqual(choices.map((m) => m.engine), ["codex", "claude", "antigravity", "codex", "claude"]);
  choices[3] = { engine: "claude", model: "fixture", effort: "high" };
  choices[4] = { engine: "codex", model: "fixture" };
  const roles = ["Builder", "Review & QA", "Builder", "Research & Design"];
  for (const [id, size] of [["quintet", 5], ["quartet", 4]]) {
    const [lead, ...workers] = quickTeam(id, choices);
    const result = await post({ ...spec, requestId: randomUUID(), lead, workers });
    assert.equal(result.status, 201);
    const { channel, seats } = result.snapshot;
    assert.equal(channel.leadSeatId, seats[0].id);
    assert.deepEqual(seats.slice(1).map((s) => s.roles), roles.slice(0, size - 1).map((r) => [r]));
    assert.deepEqual(seats.map((s) => s.engine), choices.slice(0, size).map((m) => m.engine));
    const builders = seats.filter((s) => s.roles.includes("Builder"));
    assert.equal(new Set(builders.map((s) => s.name)).size, 2);
    assert.deepEqual(builders.map((s) => [s.model, s.effort]), [["", ""], ["fixture", "high"]]);
    assert.deepEqual(starts.splice(0).map((s) => s.seatId), seats.map((s) => s.id));
  }
  for (const [id, size] of [["team", 3], ["pair", 2], ["solo", 1], ["invite", 0]])
    assert.deepEqual(quickTeam(id, choices), choices.slice(0, size));
});

test("quick workers keep their channel slots across platforms, out-of-order claims and invitations", async (t) => {
  const { c, spec, post } = await fixture(t);
  const choices = quickTeam("quintet");
  choices[1].roles = ["Builder", "Accessibility"];
  choices[3].roles = [];
  const [lead, ...workers] = quickTeam("quintet", choices);
  const { snapshot, results } = await post({ ...spec, lead, workers });
  const id = snapshot.channel.id;
  assert.deepEqual(snapshot.seats.map((s) => s.name), ["Orchestrator", "Alice", "Bethany", "Callum", "Daniel"]);
  assert.deepEqual(snapshot.seats.map((s) => s.roles), [[], ["Builder", "Accessibility"], ["Review & QA"], [], ["Research & Design"]]);
  const claim = async (i) => (await claimSeat({
    joinFile: c.launch.joinFile(results[i].startId), engine: snapshot.seats[i].engine,
    sessionName: randomUUID(), actualCwd: spec.projectPath,
  })).self;
  assert.equal((await claim(4)).slotLetter, "D");
  assert.throws(() => c.join(id, { engine: "codex", name: "Alice", invite: c.channel(id).invite }), /reserved/);
  const extra = c.join(id, { engine: "codex", invite: c.channel(id).invite }).self;
  assert.deepEqual([extra.slotLetter, extra.name], ["E", "Ethan"]);
  for (const [i, letter] of [[2, "B"], [0, null], [3, "C"], [1, "A"]]) {
    const worker = await claim(i);
    assert.equal(worker.slotLetter, letter);
    assert.deepEqual(worker.assignedRoles, snapshot.seats[i].roles);
    assert.equal(c.agent(id, worker.id).autoNamed, i ? 1 : 0);
  }
  assert.equal(c.get("SELECT COUNT(*) AS n FROM channel_name_reservations").n, 0);
  const builder = c.seats.get(id, snapshot.seats[1].id).agentId;
  assert.equal(c.updateIdentity(id, builder, { engine: "codex" }).name, "Alex");
  c.rename(id, builder, "Plato");
  assert.equal(c.updateIdentity(id, builder, { engine: "claude" }).name, "Plato");
});

test("quick setup respects shared custom lists, secondary picks and the configured orchestrator across restarts", async (t) => {
  const { c, spec, post, reopen } = await fixture(t);
  saveSettings(c.root, { orchestratorName: "Captain", nameLists: { claude: "star-trek", antigravity: "star-trek" },
    secondaryNameLists: { claude: "muppets" }, randomizeNames: true });
  c.random = () => 0.9999;
  const { snapshot } = await post({ ...spec, start: false });
  assert.deepEqual(snapshot.seats.map((s) => s.name), ["Captain", c.nameLists().claude.at(-1), c.nameLists().antigravity.at(-1)]);
  const id = snapshot.channel.id, restored = await reopen();
  const join = () => restored.join(id, { engine: "codex", invite: restored.channel(id).invite }).self;
  assert.equal(join().slotLetter, "C");
  const first = snapshot.seats[1];
  restored.seats.update(id, first.id, { action: "retire", version: first.version });
  assert.equal(join().slotLetter, "A");
});

test("quick discovery shares probes but never waits on unrelated tools", { timeout: 5000 }, async () => {
  const catalog = new EngineCatalog();
  const calls = [];
  const slow = Promise.withResolvers();
  catalog.discover = async (id) => {
    calls.push(id);
    if (id === "cursor") await slow.promise;
    return { id, installed: true, models: [{ id: "one" }], version: calls.length };
  };
  const quick = catalog.lookup("codex");
  const all = catalog.list();
  assert.equal((await quick).id, "codex");
  assert.equal((await catalog.resolve("codex", "one")).engine, await quick);
  assert.equal(calls.filter((id) => id === "codex").length, 1);
  const updated = await catalog.lookup("codex", true);
  assert.notEqual(updated, await quick);
  slow.resolve();
  assert.equal((await all).find((e) => e.id === "codex"), updated);
  assert.equal((await catalog.list()).find((e) => e.id === "codex"), updated);
  assert.equal(calls.filter((id) => id === "codex").length, 2);
  assert.equal(calls.filter((id) => id === "cursor").length, 1);
});

test("single-platform discovery restricts refresh and keeps executable details private", async (t) => {
  const catalog = new EngineCatalog(), calls = [];
  catalog.discover = async (id) => {
    calls.push(id);
    return { id, installed: true, ...tool(id) };
  };
  const root = mkdtempSync(join(tmpdir(), "council-quick-"));
  const app = await startServer({ root, port: 0, participantOptions: { catalog, sessionFactory: unused } });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const url = app.url + "/api/engines?engine=";
  const result = await (await fetch(url + "codex")).json();
  assert.deepEqual(result.engines.map((e) => e.id), ["codex"]);
  assert.ok(!("executable" in result.engines[0]));
  assert.equal((await fetch(url + "constructor")).status, 400);
  const init = { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" };
  assert.equal((await fetch(url + "codex", init)).status, 401);
  assert.ok((await app.channels.launch.tools("codex")).executable);
  assert.deepEqual(calls, ["codex"]);
  init.headers.authorization = "Bearer " + app.control;
  assert.equal((await fetch(url + "codex", init)).status, 200);
  assert.deepEqual(calls, ["codex", "codex"]);
});

test("kickoff assembles the whole team before publishing, with one profile per worker and no duplicate launches", async (t) => {
  const { c, spec, post, starts, reopen } = await fixture(t);
  saveSettings(c.root, { orchestratorName: "Alex" });
  spec.orchestrationOnly = true;
  spec.workers.push({ engine: "codex", role: "Research" });
  const created = [];
  c.on("event", (e) => { if (e.type === "channel.created") created.push(c.snapshot(e.channelId)); });
  const [first, second] = await Promise.all([post(spec), post(spec)]);
  assert.equal(first.status, 201, JSON.stringify(first));
  assert.equal(second.status, 201);
  assert.deepEqual(first.results, second.results);
  const { channel, seats } = first.snapshot;
  assert.equal(second.snapshot.channel.id, channel.id);
  assert.equal(created.length, 1);
  assert.equal(created[0].seats.length, 4);
  assert.equal(channel.title, "Fix import errors");
  assert.equal(channel.purpose, spec.purpose);
  assert.equal(channel.projectPath, spec.projectPath);
  assert.equal(channel.orchestrationOnly, true);
  assert.equal(channel.leadSeatId, seats[0].id);
  assert.equal(seats[0].leadKind, "orchestrator");
  assert.deepEqual(seats.map((s) => s.name), ["Alex", "Alice", "Bethany", "Callum"]);
  assert.equal(starts.length, 4);
  assert.deepEqual(starts.map((s) => s.seatId), seats.map((s) => s.id));
  assert.ok(starts.every((s) => s.cwd === spec.projectPath));
  assert.ok(starts.every((s) => !s.argv.some((arg) => arg.includes("Fix import errors"))));
  assert.ok(first.results.every((r) => r.mode === "terminal"));
  assert.equal((await post({ ...spec, start: false })).status, 409);
  const restored = await reopen();
  restored.launch.tools = unused;
  const replay = await post(spec);
  assert.deepEqual(replay.results, first.results);
  assert.equal(replay.snapshot.channel.id, channel.id);
  assert.equal(starts.length, 4);
  // This fixture host returned without recording process handoff. A real
  // interrupted, not-yet-started request must not strand a seat forever.
  assert.equal(restored.launch.runView(seats[0].id).state, "failed");
  restored.run("DELETE FROM channel_start_requests WHERE channelId=?", channel.id);
  const interrupted = await post(spec);
  assert.ok(interrupted.results.every((r) => r.code === "interrupted"));
  assert.equal(starts.length, 4, "no replay of uncertain work after a crash");
});

test("a worker joining before the orchestrator keeps its role, and manual claims wait through pause", async (t) => {
  const { c, spec, post, starts } = await fixture(t);
  spec.workers = [{ engine: "cursor", role: "Reviewer" }];
  const { snapshot, results } = await post(spec);
  const id = snapshot.channel.id;
  assert.deepEqual(results.map((r) => r.mode), ["terminal", "manual"]);
  assert.equal(starts.length, 1);
  const claim = (i) => claimSeat({
    joinFile: c.launch.joinFile(results[i].startId), engine: snapshot.seats[i].engine,
    sessionName: randomUUID(), actualCwd: spec.projectPath,
  });
  c.pause(id, true);
  await assert.rejects(claim(1), { code: "project_paused" });
  assert.equal(c.snapshot(id).agents.length, 0);
  c.pause(id, false);
  const worker = await claim(1);
  assert.match(worker.self.instructions, /wait for an assignment/i);
  assert.deepEqual(worker.self.assignedRoles, ["Reviewer"]);
  const lead = await claim(0);
  assert.equal(lead.channel.orchestratorId, lead.self.id);
  assert.match(lead.self.instructions, /take the lead/i);
  assert.deepEqual(lead.agents.find((a) => a.id === worker.self.id).roles, ["Reviewer"]);
  const joinedEvent = c.history(id, null).events.find((e) => e.type === "agent.joined" && e.payload.id === worker.self.id);
  assert.deepEqual(joinedEvent.payload.assignedRoles, ["Reviewer"]);
  assert.equal(c.launch.runView(results[0].seatId).state, "joined");
  const token = c.reissueToken(id, worker.self.id);
  assert.equal((await post(spec, token)).status, 401, "members cannot launch teams");
});

test("invite-only and staged projects skip provider discovery, reject partial teams and clean up after deletion", async (t) => {
  const { c, spec, post, starts } = await fixture(t);
  c.launch.tools = unused;
  const invite = await post({ requestId: randomUUID(), purpose: "Plan an event", start: false, lead: null });
  assert.equal(invite.status, 201);
  assert.equal(invite.snapshot.channel.teamSetup, 0);
  assert.deepEqual(invite.snapshot.seats, []);
  const staged = await post({ ...spec, start: false, title: "Later" });
  assert.equal(staged.status, 201);
  assert.equal(staged.snapshot.channel.title, "Later");
  assert.ok(staged.snapshot.seats.every((s) => s.hostKind === "planned"));
  assert.deepEqual(staged.results, []);
  assert.equal(c.get("SELECT COUNT(*) AS n FROM channel_seat_runs").n, 0);
  const id = staged.snapshot.channel.id;
  c.remove(id);
  assert.equal(c.get("SELECT 1 FROM channel_kickoffs WHERE channelId=?", id), undefined);
  assert.equal(existsSync(spec.projectPath), true);
  for (const bad of [{ lead: null }, { lead: { engine: "unknown" } }, { workers: [{ engine: "codex", role: "team lead" }] },
    { workers: [{ engine: "codex", roles: ["A", "B", "C"] }] }, { workers: [{ engine: "codex", roles: "Builder" }] },
    { projectPath: "relative" }, { projectPath: "" }, { start: "true" }, { workers: new Array(13).fill({ engine: "codex" }) }]) {
    assert.equal((await post({ ...spec, ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal(starts.length, 0);
  assert.equal(c.list().length, 1);
});

test("kickoff preflight and atomic setup fail cleanly before any process starts", async (t) => {
  const { c, spec, post, starts } = await fixture(t);
  for (const [change, code] of [[{ executable: null }, "not_installed"], [{ auth: "required" }, "sign_in"], [{ error: "offline" }, "unavailable"]]) {
    c.launch.tools = async (engine) => ({ ...tool(engine), ...(engine === "antigravity" ? change : {}) });
    const result = await post(spec);
    assert.equal(result.status, 409);
    assert.equal(result.code, code);
  }
  c.launch.tools = async (engine) => tool(engine);
  assert.equal((await post({ ...spec, lead: { engine: "codex", model: "missing" } })).code, "unknown_model");
  assert.equal((await post({ ...spec, lead: { engine: "codex", effort: "missing" } })).code, "unknown_effort");
  const create = c.seats.create.bind(c.seats);
  c.seats.create = (id, input) => {
    if (input.engine === "antigravity") throw new Error("seat failure");
    return create(id, input);
  };
  await assert.rejects(kickoff(c, spec), /seat failure/);
  assert.equal(c.list().length, 0);
  assert.equal(c.get("SELECT COUNT(*) AS n FROM channel_seats").n, 0);
  assert.deepEqual(readdirSync(join(c.root, "channel-files")), []);
  assert.equal(starts.length, 0);
});

test("a project cannot contain or redirect to Council data, including after a staged kickoff", async (t) => {
  const { c, spec, starts, post } = await fixture(t);
  const base = dirname(c.root), link = join(base, "Alias");
  const redirect = (path) => symlinkSync(c.root, path, process.platform === "win32" ? "junction" : "dir");
  redirect(link);
  const child = join(c.root, "private");
  mkdirSync(child);
  for (const projectPath of [base, c.root, child, link]) {
    const result = await post({ ...spec, projectPath });
    assert.equal(result.code, "council_folder");
    assert.equal(result.status, 400);
  }
  assert.equal(c.list().length, 0);
  const staged = await post({ ...spec, start: false });
  const id = staged.snapshot.channel.id;
  renameSync(spec.projectPath, spec.projectPath + "-moved");
  redirect(spec.projectPath);
  const attempt = await c.launch.start(id, { requestId: "redirected", seatIds: [staged.snapshot.channel.leadSeatId] });
  assert.equal(attempt.results[0].code, "council_folder");
  assert.equal(starts.length, 0);
});

test("kickoff preserves the selected Git worktree, branch and uncommitted changes", async (t) => {
  const { c, spec, starts, post } = await fixture(t);
  const base = dirname(c.root);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  Object.assign(env, { GIT_CONFIG_GLOBAL: join(base, "unused-config"), GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" });
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, env, windowsHide: true, encoding: "utf8" }).trim();
  git(spec.projectPath, "init", "-q", "-b", "stable");
  git(spec.projectPath, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "-qm", "Base", "--allow-empty");
  const projectPath = join(base, "Data-worktree");
  git(spec.projectPath, "worktree", "add", "-q", "-b", "experimental", projectPath);
  const note = join(projectPath, "notes.md");
  writeFileSync(note, "Keep this draft", "utf8");
  const result = await post({ ...spec, projectPath, workers: [] });
  assert.equal(result.status, 201);
  assert.equal(starts.length, 1);
  assert.equal(starts[0].cwd, projectPath);
  assert.equal(starts[0].argv[starts[0].argv.indexOf("-C") + 1], projectPath);
  assert.equal(git(projectPath, "branch", "--show-current"), "experimental");
  assert.equal(git(projectPath, "status", "--porcelain"), "?? notes.md");
  assert.equal(git(spec.projectPath, "branch", "--show-current"), "stable");
  assert.equal(readFileSync(note, "utf8"), "Keep this draft");
});

test("orchestrator launch failure leaves the rest of the saved team staged", async (t) => {
  const { c, spec, post } = await fixture(t);
  let attempts = 0;
  c.terminalHost.start = () => { attempts++; throw new Error("spawn failed"); };
  const result = await post(spec);
  assert.equal(result.status, 201);
  assert.deepEqual(result.results.map((r) => r.code), ["start_failed", "lead_failed", "lead_failed"]);
  assert.equal(attempts, 1);
  assert.equal(result.snapshot.seats.length, 3);
  assert.equal(result.snapshot.seats[1].hostKind, "planned");
  assert.equal((await post(spec)).snapshot.channel.id, result.snapshot.channel.id);
  assert.equal(attempts, 1);
});

test("pause between reservation and launch blocks the entire batch without consuming the next start", async (t) => {
  const { c, spec, starts, post } = await fixture(t);
  const staged = await post({ ...spec, start: false });
  const id = staged.snapshot.channel.id, seatIds = staged.snapshot.seats.map((s) => s.id);
  const write = c.launch.writeJoinFile.bind(c.launch);
  c.launch.writeJoinFile = async (...args) => {
    const result = await write(...args);
    c.pause(id, true);
    return result;
  };
  const result = await c.launch.start(id, { requestId: "blocked", seatIds });
  assert.ok(result.results.every((r) => r.code === "project_paused"));
  assert.equal(starts.length, 0);
  assert.equal(c.launch.runView(seatIds[0]).state, "failed");
  assert.equal(existsSync(c.launch.joinFile(c.launch.runView(seatIds[0]).startId)), false);
  await assert.rejects(c.launch.start(id, { requestId: "retry", seatIds }), { status: 409 });
  c.pause(id, false);
  c.launch.writeJoinFile = write;
  const resumed = await c.launch.start(id, { requestId: "retry", seatIds: [seatIds[0]] });
  assert.equal(resumed.results[0].mode, "terminal");
  assert.equal(starts.length, 1);
});

test("a saved launch cannot drift into the next period or silently use a stale profile", async (t) => {
  const { c, spec, starts, post } = await fixture(t);
  const { snapshot } = await post({ ...spec, start: false }), { id } = snapshot.channel;
  const seat = snapshot.seats[0], seatIds = [seat.id];
  c.launch.tools = async (engine) => {
    c.seats.update(id, seat.id, { action: "edit", version: seat.version, model: "" });
    return tool(engine);
  };
  const changed = await c.launch.start(id, { requestId: "edited", seatIds });
  assert.equal(changed.results[0].code, "stale_seat");
  c.launch.tools = async (engine) => {
    const periodId = c.periods.currentId(id);
    c.periods.stop(id, { periodId }, true);
    c.periods.continue(id, { stoppedPeriodId: periodId, requestId: randomUUID(), seatIds: [] });
    return tool(engine);
  };
  const moved = await c.launch.start(id, { requestId: "moved", seatIds });
  assert.equal(moved.results[0].code, "earlier_period");
  assert.equal(c.launch.runView(seat.id), null);
  assert.equal(starts.length, 0);
});
