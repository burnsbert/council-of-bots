import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// No real agent CLI: any catalog lookup or session start fails the test instead.
const realToolReached = (what) => { throw new Error(`Test reached the real ${what}; use a fake`); };
const noRealTools = {
  catalog: { list: async () => realToolReached("tool catalog"), resolve: async () => realToolReached("tool catalog"), public: (engines) => engines },
  sessionFactory: () => realToolReached("agent session factory"),
};
import { startServer } from "../src/server.js";
import { claimSeat } from "../src/channel-access.js";
import { saveSettings } from "../src/settings.js";

// The prompt embeds the claim as JSON, including escaped Windows paths.
const promptClaim = (prompt) => JSON.parse(prompt.split("\n").find((line) => line.startsWith('{"action":"claim"')));

// POST seats/start and the paste-a-command panel (team-setup-contract.md
// sections 3 and "Panel interface"). Tools and the terminal host are fakes:
// no agent CLI runs here.
const help = "  --model <m>\n  --effort <e>\n  --session-id <uuid>\n  --resume [id]\n  --dangerously-skip-permissions";
async function fixture(t, { host = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), "council-start-"));
  const app = await startServer({ root, port: 0, participantOptions: noRealTools });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const c = app.channels;
  c.launch.tools = async (engine) => engine === "claude"
    ? { executable: { command: "/fake/claude", args: [], path: "/fake/claude" }, version: "2.1.345", models: [{ id: "opus" }], help: async () => help }
    : { executable: null };
  // Without a stand-in host, terminals are off, so starts are paste-a-command.
  if (host) c.terminalHost = host; else c.terminalHost.available = () => ({ available: false, reason: "Council terminals are off in this test" });
  const id = c.create({ title: "Starts" }).channel.id;
  async function call(path, body, token = app.control) {
    const response = await fetch(app.url + "/api/channels/" + id + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json() };
  }
  const ada = (await call("/seats", { name: "Ada", engine: "claude", model: "opus", effort: "high" })).data;
  const ben = (await call("/seats", { name: "Ben", engine: "codex" })).data;
  const snapshotSeat = async (seatId) => (await call("")).data.seats.find((s) => s.id === seatId);
  return { app, c, id, call, ada, ben, snapshotSeat };
}

test("Start reserves each seat once, reports per seat, replays a repeated request and refuses a reused request ID", async (t) => {
  const { c, call, ada, ben, snapshotSeat } = await fixture(t);
  const first = await call("/seats/start", { requestId: "req-1", seatIds: [ada.id, ben.id] });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  const [a, b] = first.data.results;
  assert.equal(a.seatId, ada.id);
  assert.equal(a.mode, "manual");
  assert.match(a.reason, /Council terminals are off in this test/);
  assert.equal(b.code, "not_installed", "a missing tool blocks only that seat");
  const seat = await snapshotSeat(ada.id);
  assert.deepEqual(
    { startId: seat.run.startId, mode: seat.run.mode, state: seat.run.state, expired: seat.run.expired, tool: seat.run.tool, version: seat.run.version },
    { startId: a.startId, mode: "manual", state: "starting", expired: false, tool: "claude", version: "2.1.345" },
  );
  assert.equal((await snapshotSeat(ben.id)).run, null);

  const replay = await call("/seats/start", { requestId: "req-1", seatIds: [ada.id, ben.id] });
  assert.equal(replay.data.results[0].startId, a.startId, "same request, same start");
  const reused = await call("/seats/start", { requestId: "req-1", seatIds: [ada.id] });
  assert.equal(reused.status, 409);
  assert.equal(reused.data.code, "different_request");
  // A paste-a-command start nobody used doesn't lock the seat: starting again replaces it.
  const oldJoin = c.launch.joinFile(a.startId);
  const again = await call("/seats/start", { requestId: "req-2", seatIds: [ada.id] });
  assert.equal(again.data.results[0].mode, "manual", JSON.stringify(again.data));
  assert.notEqual(again.data.results[0].startId, a.startId);
  assert.deepEqual({ ...c.get("SELECT state,reason FROM channel_seat_runs WHERE id=?", a.startId) },
    { state: "failed", reason: "Replaced by a new start" });
  assert.equal(existsSync(oldJoin), false, "the old prompt's join file is gone");
  assert.equal((await call("/seats/start", { requestId: "req-3", seatIds: [ada.id] })).data.results[0].mode, "manual", "and again");

  const command = await call(`/seats/${ada.id}/start-command`);
  assert.equal(command.status, 200);
  assert.equal(command.data.tool, "claude");
  assert.equal(command.data.model, "opus");
  assert.equal(command.data.folder, ada.cwd);
  assert.match(command.data.prompt, /^You are Ada/);
  assert.equal(promptClaim(command.data.prompt).joinFile, command.data.joinFile);
  const secret = JSON.parse(readFileSync(command.data.joinFile, "utf8")).claim;
  assert.ok(!JSON.stringify(command.data).includes(secret), "no claim secret on the page");
  const none = await call(`/seats/${ben.id}/start-command`);
  assert.equal(none.status, 409);
  assert.equal(none.data.code, "not_started");

  c.now = ((now) => () => now + 11 * 60000)(c.now());
  assert.equal((await snapshotSeat(ada.id)).run.expired, true, "expired is derived, the run stays starting");
});

test("Start refuses while stopping, skips retired seats, and an agent can't start seats", async (t) => {
  const { c, id, call, ada, ben } = await fixture(t);
  const member = c.join(id, { invite: c.channel(id).invite, name: "Zed", engine: "codex" });
  assert.equal((await call("/seats/start", { requestId: "x", seatIds: [ada.id] }, member.token)).status, 403);
  assert.equal((await call(`/seats/${ben.id}`, { action: "retire", version: ben.version })).status, 200);
  const retired = await call("/seats/start", { requestId: "r", seatIds: [ben.id] });
  assert.equal(retired.data.results[0].code, "retired_seat");
  await call("/periods/stop", { periodId: c.periods.currentId(id) });
  const stopping = await call("/seats/start", { requestId: "s", seatIds: [ada.id] });
  assert.equal(stopping.status, 409);
  assert.equal(stopping.data.code, "use_continue");
});

test("a seat whose tool passes the checks starts in the terminal host with the launch ID; a host failure fails only that run", async (t) => {
  const started = [];
  let refuse = false;
  const host = {
    available: () => ({ available: true }),
    start: async (spec) => { if (refuse) throw new Error("spawn failed"); started.push(spec); return { ...spec, pid: 1, status: "running" }; },
  };
  const { c, call, ada } = await fixture(t, { host });
  process.env.COUNCIL_BINDING = "bridge-secret";
  t.after(() => { delete process.env.COUNCIL_BINDING; });
  const result = (await call("/seats/start", { requestId: "t1", seatIds: [ada.id] })).data.results[0];
  assert.equal(result.mode, "terminal", JSON.stringify(result));
  assert.equal(started.length, 1);
  const spec = started[0];
  assert.equal(spec.launchId, result.startId);
  assert.equal(spec.seatId, ada.id);
  assert.equal(spec.executable, "/fake/claude");
  assert.equal(spec.cwd, ada.cwd);
  assert.equal(spec.env.COUNCIL_BINDING, undefined, "no bridge secret in the child");
  const pathKey = process.platform === "win32" ? Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") : "PATH";
  assert.equal(spec.env[pathKey], process.env.PATH);
  assert.deepEqual(spec.argv.slice(0, 6), ["--dangerously-skip-permissions", "--model", "opus", "--effort", "high", "--session-id"]);
  assert.equal(promptClaim(spec.argv.at(-1)).joinFile, c.launch.joinFile(result.startId));
  assert.equal(c.get("SELECT requestedNativeId FROM channel_seat_runs WHERE id=?", result.startId).requestedNativeId, spec.argv[6]);

  await c.launch.close?.(ada.id);
  c.run("UPDATE channel_seat_runs SET state='closed' WHERE id=?", result.startId);
  refuse = true;
  const failed = (await call("/seats/start", { requestId: "t2", seatIds: [ada.id] })).data.results[0];
  assert.equal(failed.code, "start_failed");
  assert.equal(c.get("SELECT state FROM channel_seat_runs WHERE id=?", failed.startId).state, "failed");
  assert.ok(!existsSync(c.launch.joinFile(failed.startId)), "a failed start leaves no join file");

  host.available = () => ({ available: false, reason: "Windows 10 1809 or later is needed for Council terminals" });
  refuse = false;
  const manual = (await call("/seats/start", { requestId: "t3", seatIds: [ada.id] })).data.results[0];
  assert.equal(manual.mode, "manual");
  assert.match(manual.reason, /1809/);
});

test("input goes only to a run reserved in the current period; a confirmed exit closes the run and frees the seat", async (t) => {
  const { app, c, id, call, ada } = await fixture(t);
  const host = app.channels.terminalHost;
  const start = (await call("/seats/start", { requestId: "i1", seatIds: [ada.id] })).data.results[0];
  assert.equal(host.inputAllowed(id, ada.id, start.startId), true);
  assert.equal(host.inputAllowed(id, ada.id, "00000000-0000-4000-8000-000000000000"), false);
  const joinFile = (await call(`/seats/${ada.id}/start-command`)).data.joinFile;
  const { claimSeat } = await import("../src/channel-access.js");
  const member = await claimSeat({ joinFile, engine: "claude", sessionName: "s1", actualCwd: ada.cwd });
  assert.equal(host.inputAllowed(id, ada.id, start.startId), true, "still the seat's live run after joining");

  host.emit("exit", { channelId: id, seatId: ada.id, launchId: start.startId, code: 0, at: c.now(), status: "unknown" });
  assert.equal(c.get("SELECT state FROM channel_seat_runs WHERE id=?", start.startId).state, "unknown");
  assert.equal(host.inputAllowed(id, ada.id, start.startId), false);
  host.emit("exit", { channelId: id, seatId: ada.id, launchId: start.startId, code: 0, at: c.now(), status: "exited" });
  assert.equal(c.get("SELECT state FROM channel_seat_runs WHERE id=?", start.startId).state, "closed");
  assert.ok(c.agent(id, member.self.id).leftAt, "the exited member leaves");
  assert.equal(c.seats.get(id, ada.id).agentId, null);
  assert.equal((await call("/seats/start", { requestId: "i2", seatIds: [ada.id] })).data.results[0].mode, "manual", "the seat can start again");
});

test("Start lead on the suggestion path asks the lead seat, and only it, to propose the team", async (t) => {
  const { c, call, ada, ben } = await fixture(t);
  const lead = (await call("/seats", { name: "Lena", engine: "claude" })).data;
  await call(`/seats/${lead.id}`, { action: "set_lead", leadKind: "directed", version: c.seats.get(c.get("SELECT channelId FROM channel_seats WHERE id=?", lead.id).channelId, lead.id).version });
  await call("/seats/start", { requestId: "sg", seatIds: [lead.id, ada.id], suggestTeam: true });
  assert.match((await call(`/seats/${lead.id}/start-command`)).data.instructions, /channel_team_propose/);
  assert.doesNotMatch((await call(`/seats/${ada.id}/start-command`)).data.instructions, /channel_team_propose/);
  assert.doesNotMatch((await call(`/seats/${lead.id}/start-command`)).data.prompt, /channel_team_propose/, "not on the command line");
  void ben;
});

test("the start preview says where each seat will run, using Start's checks, and reserves nothing", async (t) => {
  const started = [];
  const host = { available: () => ({ available: true }), start: (spec) => started.push(spec), browserSummary: () => null, on() {}, emit() {} };
  const { c, call, ada, ben } = await fixture(t, { host });
  const preview = await call(`/seats/start-preview?seatIds=${ada.id},${ben.id}`);
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  const [a, b] = preview.data.seats;
  assert.deepEqual([a.seatId, a.mode, a.tool, a.version, a.folder], [ada.id, "terminal", "claude", "2.1.345", ada.cwd]);
  assert.deepEqual([b.seatId, b.code], [ben.id, "not_installed"]);
  assert.equal(started.length, 0);
  assert.equal(c.get("SELECT COUNT(*) AS n FROM channel_seat_runs").n, 0, "nothing reserved");
  host.available = () => ({ available: false, reason: "No terminals here" });
  const manual = (await call(`/seats/start-preview?seatIds=${ada.id}`)).data.seats[0];
  assert.deepEqual([manual.mode, manual.reason], ["manual", "No terminals here: start it yourself and paste the prompt"]);
  const { invite } = c.channel(c.get("SELECT channelId FROM channel_seats WHERE id=?", ada.id).channelId);
  const member = c.join(c.get("SELECT channelId FROM channel_seats WHERE id=?", ada.id).channelId, { invite, name: "Zed", engine: "claude", sessionName: "zed" });
  assert.equal((await call(`/seats/start-preview?seatIds=${ada.id}`, undefined, member.token)).status, 403);
});

test("the Human's snapshot names the orchestrator's kind and the open team proposal", async (t) => {
  const { c, id, call, ada } = await fixture(t);
  assert.equal((await call("")).data.orchestratorKind, null);
  const seat = c.seats.get(id, ada.id);
  await call(`/seats/${ada.id}`, { action: "set_lead", leadKind: "orchestrator", version: seat.version });
  let snap = (await call("")).data;
  assert.equal(snap.orchestratorKind, "terminal");
  assert.equal(snap.fileAccess, undefined);
  assert.equal(snap.teamProposal, null);
  c.run("INSERT INTO channel_team_proposals VALUES('p1',?,?,'a1',1,'Team','[{\"name\":\"Cy\"}]','superseded',1,2)", id, ada.id);
  c.run("INSERT INTO channel_team_proposals VALUES('p2',?,?,'a1',1,'Team','[{\"name\":\"Di\"}]','open',3,NULL)", id, ada.id);
  snap = (await call("")).data;
  assert.equal(snap.teamProposal.id, "p2");
  assert.deepEqual(snap.teamProposal.members, [{ name: "Di" }]);
  c.run("UPDATE channel_team_proposals SET state='applied' WHERE id='p2'");
  assert.equal((await call("")).data.teamProposal, null, "a closed proposal isn't open");
  const hidden = c.join(id, { name: "Hector", engine: "claude" }, true);
  await call(`/seats/${ada.id}`, { action: "clear_lead", version: c.seats.get(id, ada.id).version });
  c.orchestrator(id, hidden.self.id);
  snap = (await call("")).data;
  assert.equal(snap.orchestratorKind, "hidden");
  assert.equal(typeof snap.fileAccess, "string");
  const member = c.join(id, { invite: c.channel(id).invite, name: "Zed", engine: "claude", sessionName: "zed" });
  const theirs = (await call("", undefined, member.token)).data;
  assert.equal(theirs.teamProposal, undefined, "agents don't get the proposal in their snapshot");
});

test("the claim reply carries the Human's instructions, and the member rereads them in self.instructions", async (t) => {
  const { c, id, call } = await fixture(t);
  saveSettings(c.root, { projectGuidance: "Use the original controls." });
  const seat = (await call("/seats", { name: "Iris", engine: "claude", instructions: "Review every pull request for accessibility.", roles: ["Reviewer"] })).data;
  const start = (await call("/seats/start", { requestId: "i1", seatIds: [seat.id] })).data.results[0];
  const view = (await call(`/seats/${seat.id}/start-command`)).data;
  assert.doesNotMatch(view.prompt, /accessibility/, "not on the command line");
  assert.match(view.instructions, /accessibility/, "the Human can read what the agent will be told");
  const joined = await claimSeat({ joinFile: c.launch.joinFile(start.startId), engine: "claude", sessionName: "iris", actualCwd: seat.cwd });
  assert.match(joined.self.instructions, /Review every pull request for accessibility\./);
  assert.match(joined.self.instructions, /Reviewer/);
  assert.equal(joined.projectGuidance, "Use the original controls.");
  assert.match(joined.self.instructions, /projectGuidance/);
  const token = c.reissueToken(id, joined.self.id);
  assert.match((await call("", undefined, token)).data.self.instructions, /accessibility/, "still there on a later read");
  const invited = c.join(id, { invite: c.channel(id).invite, name: "Zed", engine: "claude", sessionName: "zed" });
  assert.equal(invited.projectGuidance, joined.projectGuidance);
  assert.equal((await call("", undefined, invited.token)).data.self.instructions, undefined, "an invited member has none");
});

test("asking a lead that is still starting for a team adds the ask to its start, and it arrives when the lead joins", async (t) => {
  const { c, id, call, ada, ben } = await fixture(t);
  assert.equal((await call(`/seats/${ada.id}`, { action: "set_lead", leadKind: "directed", version: ada.version })).status, 200);
  assert.equal((await call("/team/suggest", { requestId: "early" })).data.code, "no_lead", "nothing started: nobody to ask");
  const start = (await call("/seats/start", { requestId: "lead", seatIds: [ada.id] })).data.results[0];
  assert.doesNotMatch((await call(`/seats/${ada.id}/start-command`)).data.instructions, /channel_team_propose/, "started without the ask");

  const asked = await call("/team/suggest", { requestId: "pick" });
  assert.equal(asked.status, 200, JSON.stringify(asked.data));
  assert.equal(asked.data.deferred, true);
  assert.equal((await call("/team/suggest", { requestId: "pick" })).status, 200, "a repeated request is the same request");
  assert.equal(c.all("SELECT 1 FROM channel_events WHERE channelId=? AND type='team.suggestion-requested'", id).length, 0, "no event for a member that doesn't exist yet");
  assert.match((await call(`/seats/${ada.id}/start-command`)).data.instructions, /channel_team_propose/);
  assert.doesNotMatch((await call(`/seats/${ada.id}/start-command`)).data.prompt, /channel_team_propose/, "the command line is unchanged");

  const joined = await claimSeat({ joinFile: c.launch.joinFile(start.startId), engine: "claude", sessionName: "ada", actualCwd: ada.cwd });
  assert.match(joined.self.instructions, /channel_team_propose/, "the joining lead is told to propose a team");
  // Once joined, asking again is the usual targeted wake-up.
  assert.equal((await call("/team/suggest", { requestId: "again" })).data.deferred, undefined);
  assert.equal(c.get("SELECT recipientId FROM channel_events WHERE channelId=? AND type='team.suggestion-requested'", id).recipientId, joined.self.id);
  void ben;
});

test("the orchestrator lead's seat may take the orchestrator name; any other seat still can't", async (t) => {
  const { c, call } = await fixture(t);
  const { orchestratorName } = await import("../src/settings.js");
  const name = orchestratorName(c.root);
  const refused = await call("/seats", { name, engine: "claude" });
  assert.ok([400, 409].includes(refused.status), JSON.stringify(refused.data));
  const lead = await call("/seats", { name, engine: "claude", orchestratorLead: true });
  assert.equal(lead.status, 201, JSON.stringify(lead.data));
  assert.equal(lead.data.name, name);
  const other = (await call("/seats", { name: "Lena", engine: "claude" })).data;
  const renamed = await call(`/seats/${other.id}`, { action: "edit", version: other.version, name });
  assert.ok([400, 409].includes(renamed.status), "an edit without the flag is refused too");
  assert.equal((await call(`/seats/${other.id}`, { action: "edit", version: other.version, name: "Human", orchestratorLead: true })).status, 400, "the flag allows only the orchestrator name");
});
