import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Channels, channelInstructions } from "../src/channels.js";
import { startServer } from "../src/server.js";
import { cleanRoles, roleInstructions } from "../src/channel-roles.js";
import { readLinkHelp, readUnread } from "../src/channel-read-link.js";
import { teamLeadDuty, teamLeadReminder } from "../src/channel-team-lead.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-roles-"));
  const c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  t.after(() => { c.close(); rmSync(root, { recursive: true, force: true }); });
  const id = c.create({ title: "Roles" }).channel.id;
  const add = (name) => { const m = c.join(id, { invite: c.channel(id).invite, name, engine: "codex", sessionName: name }); return c.agent(id, m.self.id); };
  return { c, root, id, alice: add("Alice"), bob: add("Bob"), charlie: add("Charlie") };
}
const status = (code) => (error) => error.status === code;
const rolesOf = (c, id, agent) => c.snapshot(id).agents.find((a) => a.id === agent.id).roles;
const assignedOf = (c, id, agent) => c.snapshot(id).agents.find((a) => a.id === agent.id).assignedRoles;

test("roles are short focus labels: up to two, tidied, and the structural names are reserved", () => {
  assert.deepEqual(cleanRoles(["  Backend ", "unit   tests"]), ["Backend", "unit tests"]);
  assert.deepEqual(cleanRoles(["tests", "TESTS", " "]), ["tests"], "duplicates and blanks collapse");
  assert.deepEqual(cleanRoles([]), []);
  // A missing list is a mistake, not a request to clear: clearing sends an empty list.
  for (const missing of [undefined, null]) assert.throws(() => cleanRoles(missing), status(400), String(missing));
  for (const bad of ["backend", {}, [1], [["x"]], ["a", "b", "c"], ["x".repeat(41)], ["two\nlines"], ["bell\x07"], ["Orchestrator"], ["TEAM  lead"]])
    assert.throws(() => cleanRoles(bad), status(400), JSON.stringify(bad));
  assert.deepEqual(cleanRoles(["x".repeat(40)]), ["x".repeat(40)]);
});

test("editing primary roles on an invited seat preserves its settings and refuses stale edits", (t) => {
  const { c, id, bob, charlie } = fixture(t);
  const seat = c.seats.get(id, c.seats.seatId(bob.id));
  const edit = { action: "roles", agentId: bob.id, version: seat.version, roles: ["Builder", "Design"] };
  assert.throws(() => c.seats.update(id, seat.id, { ...edit, agentId: charlie.id }), status(409));
  const updated = c.seats.update(id, seat.id, edit);
  assert.deepEqual(updated, { ...seat, roles: edit.roles, version: seat.version + 1 });
  assert.deepEqual(assignedOf(c, id, bob), edit.roles);
  assert.throws(() => c.seats.update(id, seat.id, { ...edit, roles: [] }), status(409));
  c.seats.update(id, seat.id, { ...edit, version: updated.version, roles: [] });
  assert.deepEqual(assignedOf(c, id, bob), []);
  const pending = c.seats.create(id, { name: "Gail", engine: "codex" });
  const saved = c.seats.update(id, pending.id, { ...edit, agentId: null, version: pending.version });
  assert.deepEqual(saved.roles, edit.roles);
});

test("an agent sets its own roles; they are shared, and repeating them changes nothing", (t) => {
  const { c, id, bob } = fixture(t);
  assert.deepEqual(rolesOf(c, id, bob), []);
  const before = c.history(id, null).cursor;
  const set = c.setRoles(id, bob, bob.id, ["Backend", "tests"]);
  assert.deepEqual(set.roles, ["Backend", "tests"]);
  assert.deepEqual(rolesOf(c, id, bob), ["Backend", "tests"]);
  const events = c.history(id, null, before).events.filter((e) => e.type === "agent.roles");
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].payload, { agentId: bob.id, name: "Bob", roles: ["Backend", "tests"], by: bob.id });
  const cursor = c.history(id, null).cursor;
  c.setRoles(id, bob, bob.id, [" backend", "TESTS "]);
  assert.equal(c.history(id, null, cursor).events.filter((e) => e.type === "agent.roles").length, 0, "same roles, no event");
  for (const missing of [undefined, null]) assert.throws(() => c.setRoles(id, bob, bob.id, missing), status(400));
  c.setRoles(id, bob, bob.id, ["Backend"]);
  assert.throws(() => c.setRoles(id, bob, bob.id, undefined), status(400));
  assert.deepEqual(rolesOf(c, id, bob), ["Backend"], "a missing list leaves the roles alone");
  assert.deepEqual(c.setRoles(id, bob, bob.id, []).roles, [], "an empty list clears them");
  assert.throws(() => c.setRoles(id, bob, bob.id, ["a", "b", "c"]), status(400));
});

test("only the agent itself, the team lead or the human sets roles; the orchestrator's are fixed", (t) => {
  const { c, id, alice, bob, charlie } = fixture(t);
  // No orchestrator: Alice, the oldest, is the team lead.
  assert.throws(() => c.setRoles(id, charlie, bob.id, ["Docs"]), status(403));
  assert.deepEqual(c.setRoles(id, alice, bob.id, ["Docs"]).assignedRoles, ["Docs"], "the team lead sets anyone's");
  assert.deepEqual(c.setRoles(id, null, charlie.id, ["Frontend"]).assignedRoles, ["Frontend"], "the human sets anyone's");
  assert.deepEqual(c.setRoles(id, charlie, charlie.id, ["Frontend", "Design"]).assignedRoles, ["Frontend", "Design"]);
  const event = c.history(id, null).events.filter((e) => e.type === "agent.roles");
  assert.deepEqual(event.map((e) => e.payload.by), [alice.id, "human", charlie.id]);

  // An orchestrator is the team lead and its roles are orchestrator and team lead.
  c.orchestrator(id, charlie.id);
  assert.throws(() => c.setRoles(id, alice, bob.id, ["x"]), status(403), "Alice no longer leads");
  assert.deepEqual(c.setRoles(id, c.agent(id, charlie.id), bob.id, ["Release"]).assignedRoles, ["Release"]);
  assert.throws(() => c.setRoles(id, null, charlie.id, ["Anything"]), status(409));
  assert.throws(() => c.setRoles(id, c.agent(id, charlie.id), charlie.id, ["Anything"]), status(409));

  // People who left have none to set, and a finished session is read-only.
  c.leave(id, alice.id);
  assert.throws(() => c.setRoles(id, null, alice.id, ["x"]), status(409));
  assert.throws(() => c.setRoles(id, null, "00000000-0000-0000-0000-000000000000", ["x"]), status(404));
  c.end(id);
  assert.throws(() => c.setRoles(id, null, bob.id, ["x"]), status(409));
});

test("an agent shows at most two roles: orchestrator and team lead, or team lead plus one, or its own two", (t) => {
  const { c, id, alice, bob, charlie } = fixture(t);
  c.setRoles(id, null, alice.id, ["Backend", "Tests"]);
  c.setRoles(id, null, bob.id, ["Docs"]);
  // The oldest agent leads with no orchestrator, so "team lead" takes one of its two places.
  assert.deepEqual(rolesOf(c, id, alice), ["team lead", "Backend"]);
  assert.deepEqual(assignedOf(c, id, alice), ["Backend", "Tests"], "what was set is kept");
  assert.deepEqual(rolesOf(c, id, bob), ["Docs"]);
  assert.deepEqual(rolesOf(c, id, charlie), []);

  // The orchestrator's two roles are fixed; its own are kept for when it steps down.
  c.orchestrator(id, alice.id);
  assert.deepEqual(rolesOf(c, id, alice), ["orchestrator", "team lead"]);
  assert.deepEqual(rolesOf(c, id, bob), ["Docs"]);
  c.orchestrator(id, null);
  assert.deepEqual(rolesOf(c, id, alice), ["team lead", "Backend"]);

  // The role passes on with the team lead.
  c.leave(id, alice.id);
  assert.deepEqual(rolesOf(c, id, bob), ["team lead", "Docs"]);
});

test("HTTP roles: agents set their own, the team lead and human set anyone's", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-roles-http-"));
  const app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const id = app.channels.create({ title: "Roles over HTTP" }).channel.id;
  const join1 = (name) => app.channels.join(id, { invite: app.channels.channel(id).invite, name, engine: "codex", sessionName: name });
  const alice = join1("Alice"), bob = join1("Bob"), charlie = join1("Charlie");
  const post = async (token, body) => {
    const response = await fetch(`${app.url}/api/channels/${id}/roles`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const own = await post(bob.token, { roles: ["Backend"] });
  assert.equal(own.status, 200); assert.deepEqual(own.data.roles, ["Backend"]);
  assert.equal((await post(charlie.token, { agentId: bob.self.id, roles: ["Docs"] })).status, 403);
  assert.equal((await post(alice.token, { agentId: bob.self.id, roles: ["Docs"] })).status, 200, "Alice is the oldest, so the team lead");
  assert.equal((await post(app.control, { agentId: charlie.self.id, roles: ["Frontend"] })).status, 200);
  assert.equal((await post(app.control, { roles: ["Frontend"] })).status, 400, "the human names an agent");
  assert.equal((await post(bob.token, { roles: ["Orchestrator"] })).status, 400);
  // A forgotten, misspelled or null roles field must not wipe anyone's roles.
  for (const body of [{ agentId: bob.self.id }, { agentId: bob.self.id, role: ["Backend"] }, { agentId: bob.self.id, roles: null }, { agentId: bob.self.id, roles: "Backend" }])
    assert.equal((await post(alice.token, body)).status, 400, JSON.stringify(body));
  const roster = await (await fetch(`${app.url}/api/channels/${id}`, { headers: { Authorization: `Bearer ${bob.token}` } })).json();
  const byName = Object.fromEntries(roster.agents.map((a) => [a.name, a.roles]));
  assert.deepEqual(byName, { Alice: ["team lead"], Bob: ["Docs"], Charlie: ["Frontend"] });
});

test("agents read about role changes, and are told how roles work and to favor their own focus", (t) => {
  const { c, id, alice, bob, charlie } = fixture(t);
  const origin = "http://127.0.0.1:4317";
  const read = (agent) => readUnread(c, c.agent(id, agent.id), origin);
  read(bob); read(charlie);
  c.setRoles(id, alice, bob.id, ["Backend", "tests"]);
  assert.match(read(charlie), /#\d+ Bob's roles are now Backend, tests\n/);
  assert.match(read(bob), /#\d+ your roles are now Backend, tests\n/);
  c.setRoles(id, bob, bob.id, []);
  assert.match(read(charlie), /#\d+ Bob now has no roles\n/);
  assert.equal(read(bob), 'Nothing unread in "Roles".\n', "a change you made yourself is not read back to you");

  const help = readLinkHelp(c, c.agent(id, bob.id), origin);
  assert.match(help, /POST \/roles/);
  assert.match(channelInstructions(c.channel(id), origin), /readUrl\/help.*\/roles/, "the join instructions link to role guidance");
  const join = roleInstructions("http://x/api/channels/1");
  assert.match(join, /up to two roles/i);
  assert.match(join, /guidance, not strict rules/i);
  assert.match(join, /POST http:\/\/x\/api\/channels\/1\/roles/);
  assert.match(join, /orchestrator and team lead/);
  for (const orchestrator of [true, false]) {
    assert.match(teamLeadDuty(orchestrator), /roles/i);
    assert.match(teamLeadDuty(orchestrator), /guidance, not strict rules/i);
  }
});

// Roles are the lasting parts people play on the team, not what they are doing
// today, and whether a team uses them at all is the team lead's call.
test("roles are optional, lasting team roles that the team lead decides on, never task names", () => {
  const join = roleInstructions("http://x/api/channels/1");
  const duties = { orchestrator: teamLeadDuty(true), "oldest agent": teamLeadDuty(false) };
  for (const [who, text] of [["every member", join], ...Object.entries(duties)]) {
    for (const example of ["Front End", "API Work", "UX Design"]) assert.match(text, new RegExp(example), `${who} is shown ${example}`);
    assert.match(text, /optional/i, `${who} is told roles are optional`);
    assert.match(text, /not a task|never a task/i, `${who} is told a role is not a task`);
    assert.doesNotMatch(text, /"backend"|"tests"|"release notes"/, `${who} is not shown task-like examples`);
  }
  // Agents leave roles alone unless the team lead or the human asks.
  assert.match(join, /do not give yourself a role unless/i);
  assert.doesNotMatch(join, /set one or two/i, "agents are not prompted to pick roles");
  assert.doesNotMatch(join, /fit the work you have taken on/i);
  for (const [who, text] of Object.entries(duties)) {
    assert.doesNotMatch(text, /fit the work it has taken on|or ask it to set its own/i, `${who} is not told to hand every agent a role`);
    assert.doesNotMatch(text, /already doing/i, `${who} is not told to name roles after current work`);
    assert.match(text, /lasting/i, `${who} is told roles are lasting`);
  }
  // The reminder on every read also presents roles as an option, not a chore.
  for (const orchestrator of [true, false]) {
    const reminder = teamLeadReminder(orchestrator);
    assert.match(reminder, /roles/i);
    assert.match(reminder, /optional|only if/i);
    assert.doesNotMatch(reminder, /up to date|keep agents' roles/i);
  }
});
