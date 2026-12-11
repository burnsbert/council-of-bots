import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";
import { isSupportedChannelPath } from "../src/channel-access.js";

// No real agent CLI: any catalog lookup or session start fails the test instead.
const realToolReached = (what) => { throw new Error(`Test reached the real ${what}; use a fake`); };
const noRealTools = {
  catalog: { list: async () => realToolReached("tool catalog"), resolve: async () => realToolReached("tool catalog"), public: (engines) => engines },
  sessionFactory: () => realToolReached("agent session factory"),
};
import { orchestratorName } from "../src/settings.js";

// The lead's team proposal (team-setup-contract.md section 6). The tool catalog
// is a fake; nothing starts.
async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-proposals-"));
  const app = await startServer({ root, port: 0, participantOptions: noRealTools });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const c = app.channels;
  c.proposals.resolve = async (engine, model, effort) => {
    if (engine !== "claude") throw new Error(`${engine} isn't installed`);
    if (!["opus", "sonnet"].includes(model)) throw new Error("Choose a model from the installed CLI catalog");
    if (effort && effort !== "high") throw new Error("This model does not support that thinking level");
  };
  const id = c.create({ title: "Proposals" }).channel.id;
  const member = (name) => c.join(id, { invite: c.channel(id).invite, name, engine: "claude", sessionName: name });
  const lead = member("Lena"), other = member("Otto");
  async function call(path, body, token = app.control) {
    const response = await fetch(app.url + "/api/channels/" + id + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json() };
  }
  const seat = c.seats.get(id, lead.self.seatId);
  assert.equal((await call(`/seats/${seat.id}`, { action: "set_lead", leadKind: "directed", version: seat.version })).status, 200);
  const grant = c.periods.grant(id, lead.self.id);
  const entry = (name, over = {}) => ({ name, roles: ["Builder"], instructions: "Build it.", engine: "claude", model: "opus", effort: "high", requestedCwd: "", reason: "Needed", ...over });
  const propose = (members, token = lead.token, extra = {}) => call("/team/proposals", { ...grant, summary: "A small team", members, ...extra }, token);
  return { root, app, c, id, call, lead, other, grant, entry, propose };
}

test("the lead proposes a team with its grant; a new proposal supersedes the open one; others can't propose", async (t) => {
  const { c, id, root, call, other, entry, propose } = await fixture(t);
  const missing = join(root, "not-there"), present = join(root, "here");
  mkdirSync(present);
  const first = await propose([entry("Ada", { requestedCwd: present }), entry("Ben", { requestedCwd: missing, effort: "", model: "sonnet" })]);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  const proposal = first.data.proposal;
  assert.equal(proposal.state, "open");
  assert.deepEqual(proposal.members.map((m) => [m.name, !!m.folderMissing]), [["Ada", false], ["Ben", true]]);
  const event = c.all("SELECT payload FROM channel_events WHERE channelId=? AND type='team.proposed'", id).map((e) => JSON.parse(e.payload));
  assert.deepEqual(event, [{ proposalId: proposal.id, seatId: proposal.seatId, count: 2 }]);

  assert.equal((await propose([entry("Cy")], other.token)).status, 403, "only the lead seat's member");
  const stale = await propose([entry("Cy")], undefined, { grantVersion: 99 });
  assert.equal(stale.data.code, "grant_stale");
  const second = await propose([entry("Cy")]);
  assert.equal(second.status, 200);
  const listed = (await call("/team/proposals")).data.proposals;
  assert.deepEqual(listed.map((p) => p.state), ["superseded", "open"]);
  assert.equal(c.seats.list(id).length, 2, "a proposal creates no seats");
});

test("every entry is validated and a refusal names it", async (t) => {
  const { c, id, root, entry, propose, call } = await fixture(t);
  await call("/seats", { name: "Taken", engine: "claude" });
  const refused = async (members) => { const r = await propose(members); assert.equal(r.status, 400, JSON.stringify(r.data)); return r.data.error; };
  assert.match(await refused([]), /at least one/i);
  assert.match(await refused([entry("Ada"), entry("ada")]), /Ada|ada/);
  assert.match(await refused([entry("Taken")]), /Taken/);
  assert.match(await refused([entry("Otto")]), /Otto/);
  assert.match(await refused([entry(orchestratorName(c.root))]), /orchestrator/i);
  assert.match(await refused([entry("Ada", { model: "gpt" })]), /Ada.*model/i);
  assert.match(await refused([entry("Ada", { effort: "max" })]), /Ada.*thinking/i);
  assert.match(await refused([entry("Ada", { engine: "codex" })]), /Ada.*codex/i);
  assert.match(await refused([entry("Ada", { roles: ["A", "B", "C"] })]), /Ada.*roles/i);
  assert.match(await refused([entry("Ada", { instructions: "x".repeat(12001) })]), /Ada.*instructions/i);
  assert.match(await refused([entry("Ada", { requestedCwd: "relative/path" })]), /Ada.*folder/i);
  // 12 agents fit: two members and one seat are here, so nine more fit.
  const names = ["Abe", "Bea", "Cal", "Dee", "Eli", "Fay", "Gus", "Hal", "Ivy", "Jay"];
  assert.match(await refused(names.map((n) => entry(n))), /9/);
  assert.equal((await propose(names.slice(0, 9).map((n) => entry(n)))).status, 200);
  void root; void id;
});

test("the Human closes a proposal and asks the lead again; the route and MCP tool are available to agents", async (t) => {
  const { c, id, call, lead, other, entry, propose } = await fixture(t);
  const { proposal } = (await propose([entry("Ada")])).data;
  assert.equal((await call(`/team/proposals/${proposal.id}`, { version: proposal.version, action: "close", outcome: "applied" }, lead.token)).status, 403);
  assert.equal((await call(`/team/proposals/${proposal.id}`, { version: proposal.version + 1, action: "close", outcome: "applied" })).status, 409);
  const closed = await call(`/team/proposals/${proposal.id}`, { version: proposal.version, action: "close", outcome: "applied" });
  assert.equal(closed.data.proposal.state, "applied");

  const asked = await call("/team/suggest", { requestId: "again", note: "Smaller, please" });
  assert.equal(asked.status, 200);
  const wake = c.get("SELECT recipientId,payload FROM channel_events WHERE channelId=? AND type='team.suggestion-requested'", id);
  assert.equal(wake.recipientId, lead.self.id);
  assert.match(JSON.parse(wake.payload).note, /Smaller/);
  assert.equal((await call("/team/suggest", { requestId: "again", note: "Smaller, please" })).status, 200, "a repeated request is the same request");
  assert.equal(c.all("SELECT 1 FROM channel_events WHERE channelId=? AND type='team.suggestion-requested'", id).length, 1);
  assert.equal((await call("/team/suggest", { requestId: "x" }, lead.token)).status, 403);

  // Asking again wakes the lead through its alerts, and wakes a launched orchestrator lead.
  const { isCandidateAlertType, wakesOrchestrator } = await import("../src/channel-event-types.js");
  const event = { type: "team.suggestion-requested", authorId: "human", recipientId: lead.self.id };
  assert.ok(isCandidateAlertType(event.type));
  assert.ok(wakesOrchestrator(event, lead.self.id));
  assert.equal(wakesOrchestrator(event, other.self.id), false);
  assert.ok(isSupportedChannelPath("/team/proposals"));
  const { channelToolDefinitions: channelTools } = await import("../src/channel-bound-mcp.js");
  assert.ok(channelTools.some((tool) => tool.name === "channel_team_propose" && tool.action === "/team/proposals"));
});
