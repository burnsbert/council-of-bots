import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";

// No real agent CLI: any catalog lookup or session start fails the test instead.
const realToolReached = (what) => { throw new Error(`Test reached the real ${what}; use a fake`); };
const noRealTools = {
  catalog: { list: async () => realToolReached("tool catalog"), resolve: async () => realToolReached("tool catalog"), public: (engines) => engines },
  sessionFactory: () => realToolReached("agent session factory"),
};
import { claimSeat } from "../src/channel-access.js";

// The lead (team-setup-contract.md section 2; decision 75c5ecce with its
// "never two orchestrators" condition).
async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-lead-"));
  const app = await startServer({ root, port: 0, participantOptions: noRealTools });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const c = app.channels, id = c.create({ title: "Leads" }).channel.id;
  const member = (name) => c.join(id, { invite: c.channel(id).invite, name, engine: "codex", sessionName: name });
  const bob = member("Bob"), alice = member("Alice"), carol = member("Carol");
  async function call(path, body, token = app.control) {
    const response = await fetch(app.url + "/api/channels/" + id + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json() };
  }
  const seat = (seatId) => c.seats.get(id, seatId);
  const lead = (seatId, leadKind, extra = {}) => call(`/seats/${seatId}`, { action: "set_lead", leadKind, version: seat(seatId).version, ...extra });
  return { app, c, id, bob, alice, carol, call, seat, lead };
}

test("a directed lead leads ahead of older members, never gets orchestrator powers, and clearing it hands back to the oldest", async (t) => {
  const { c, id, bob, alice, call, seat, lead } = await fixture(t);
  assert.equal(c.teamLeadId(id), bob.self.id, "oldest first");
  const set = await lead(alice.self.seatId, "directed");
  assert.equal(set.status, 200, JSON.stringify(set.data));
  assert.equal(c.channel(id).leadSeatId, alice.self.seatId);
  assert.equal(seat(alice.self.seatId).leadKind, "directed");
  assert.equal(c.teamLeadId(id), alice.self.id);
  assert.deepEqual(c.rolesOf(c.agent(id, alice.self.id)).slice(0, 1), ["team lead"]);
  assert.ok(!c.rolesOf(c.agent(id, alice.self.id)).includes("orchestrator"));
  assert.equal(c.channel(id).orchestratorId, null);

  const stale = await call(`/seats/${bob.self.seatId}`, { action: "set_lead", leadKind: "directed", version: seat(bob.self.seatId).version - 1 });
  assert.equal(stale.status, 409);
  assert.equal((await lead(bob.self.seatId, "directed")).status, 200);
  assert.equal(seat(alice.self.seatId).leadKind, null, "one lead seat");
  assert.equal((await call(`/seats/${bob.self.seatId}`, { action: "clear_lead", version: seat(bob.self.seatId).version })).status, 200);
  assert.equal(c.channel(id).leadSeatId, null);
  assert.equal((await lead(bob.self.seatId, "boss")).status, 400);
  assert.equal((await call(`/seats/${alice.self.seatId}`, { action: "set_lead", leadKind: "directed", version: 1 }, alice.token)).status, 403);
});

test("never two orchestrators: choosing another asks to replace, naming both, and replace moves the role", async (t) => {
  const { c, id, bob, alice, lead } = await fixture(t);
  assert.equal((await lead(alice.self.seatId, "orchestrator")).status, 200);
  assert.equal(c.channel(id).orchestratorId, alice.self.id, "a live member on an orchestrator lead seat is assigned now");
  const orchestratorName = c.agent(id, alice.self.id).name;

  const refused = await lead(bob.self.seatId, "orchestrator");
  assert.equal(refused.status, 409);
  assert.equal(refused.data.code, "orchestrator_exists");
  assert.match(refused.data.error, new RegExp(orchestratorName));
  assert.match(refused.data.error, /Bob/);
  assert.equal(c.channel(id).orchestratorId, alice.self.id, "a refusal changes nothing");

  assert.equal((await lead(bob.self.seatId, "orchestrator", { replace: true })).status, 200);
  assert.equal(c.channel(id).orchestratorId, bob.self.id);
  assert.equal(c.seats.get(id, alice.self.seatId).leadKind, null);

  const directed = await lead(alice.self.seatId, "directed");
  assert.equal(directed.data.code, "orchestrator_exists");
  assert.equal((await lead(alice.self.seatId, "directed", { replace: true })).status, 200);
  assert.equal(c.channel(id).orchestratorId, null);
  assert.equal(c.teamLeadId(id), alice.self.id);
});

test("an interim lead has no orchestrator powers while the orchestrator seat is empty; a claim on that seat restores it", async (t) => {
  const { c, id, bob, alice, carol, call, lead } = await fixture(t);
  const planned = (await call("/seats", { name: "Lead", engine: "claude" })).data;
  assert.equal((await lead(planned.id, "orchestrator")).status, 200);
  assert.equal(c.channel(id).orchestratorId, null, "nobody on the seat yet");
  assert.equal(c.teamLeadId(id), bob.self.id, "the oldest member present leads meanwhile");
  assert.ok(!c.rolesOf(c.agent(id, bob.self.id)).includes("orchestrator"));
  const proposal = (await call("/decisions", { kind: "agreement", title: "Use tabs", text: "Tabs.", reason: "Consistency" }, carol.token)).data;
  const agreed = await call(`/decisions/${proposal.id}`, { version: proposal.version, action: "agree" }, bob.token);
  assert.equal(agreed.status, 200, "an interim lead's agree is support and needs no orchestrator review");
  void alice;

  const start = await c.launch.reserve(id, planned.id, { requestId: "lead-1" });
  const joined = await claimSeat({ joinFile: start.joinFile, engine: "claude", sessionName: "lead-session", actualCwd: c.seats.get(id, planned.id).cwd });
  assert.equal(c.channel(id).orchestratorId, joined.self.id, "binding to an orchestrator lead seat assigns it");
  assert.equal(c.teamLeadId(id), joined.self.id);
});

test("Launch orchestrator is refused while a seat is the orchestrator lead, before any tool runs", async (t) => {
  const { c, id, call, lead } = await fixture(t);
  const planned = (await call("/seats", { name: "Lead", engine: "claude" })).data;
  await lead(planned.id, "orchestrator");
  const launch = await call("/launch", { engine: "codex" });
  assert.equal(launch.status, 409);
  assert.equal(launch.data.code, "orchestrator_exists");
  assert.match(launch.data.error, /Lead/);
  assert.equal(c.seats.get(id, planned.id).leadKind, "orchestrator");
});
