import test from "node:test";
import { DEFAULT_MIN_STINT_MINUTES } from "../src/settings.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";
import { readUnread } from "../src/channel-read-link.js";

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-invited-"));
  const projectPath = join(root, "workspace");
  mkdirSync(projectPath);
  const app = await startServer({ root, port: 0, participantOptions: { catalog: { list: assert.fail }, sessionFactory: assert.fail } });
  const c = app.channels;
  clearInterval(c.rotation.timer);
  let now = Date.now();
  c.now = () => now;
  c.rotation.counter = { sample: assert.fail };
  c.identityResolver = { resolve: () => ({}) };
  c.launch.tools = assert.fail;
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const id = c.create({ title: "Personal workspace", projectPath, rotationMode: "frequent" }).channel.id;
  const periodId = c.periods.currentId(id), invite = c.channel(id).invite;
  const joinMember = (name) => c.join(id, { engine: "codex", name, sessionName: randomUUID(), invite, model: "fixture", effort: "high" });
  const original = joinMember("Plato"), outgoing = original.self;
  const member = () => c.agent(id, outgoing.id);
  const current = () => c.rotation.current(id);
  const api = async (path, body, token, status = 200) => {
    const res = await fetch(app.url + "/api/channels/" + id + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json();
    assert.equal(res.status, status, data.error ?? path);
    return data;
  };
  const human = (action, extras = {}) => ({ action, periodId, rotationId: current()?.id, ...extras });
  const request = () => c.rotation.command(id, null, human("request", { agentId: outgoing.id }));
  const park = () => c.rotation.command(id, member(), { ...outgoing.grant, action: "handoff", rotationId: current().id, safe: true,
    summary: "Targeted notes", next: "Check the result", evidence: "storage.js" });
  const issue = () => c.rotation.invites.issue(id, human("invite"), app.url);
  const form = (prompt) => ({ code: prompt.split("/").at(-1), fresh: true, actualCwd: projectPath,
    engine: "codex", model: "fixture", effort: "high", sessionName: randomUUID() });
  return { app, c, id, invite, periodId, joinMember, member, original, outgoing, current, api, human, request, park, issue, form,
    advance: (ms) => { now += ms; } };
}

test("invited sessions get recommendations only, a scoped preview and atomic takeover without launching any CLI", async (t) => {
  const { app, c, id, joinMember, outgoing, original, member, api, human, current, form, advance } = await fixture(t);
  const second = joinMember("Ada");
  assert.equal(c.teamLeadId(id), outgoing.id);
  // Sessions older than the minimum stint, so a schedule may rotate them.
  c.run("UPDATE agents SET joinedAt=joinedAt-?", DEFAULT_MIN_STINT_MINUTES * 60000);
  const report = await api("/rotation", { ...outgoing.grant, action: "report", compactions: 3 }, original.token);
  assert.equal(report.rotation.action, null);
  await c.rotation.inspect(id);
  assert.equal(current(), undefined);
  const m = c.rotation.view(id).members.find((a) => a.agentId === outgoing.id);
  assert.equal(m.invited, true);
  assert.equal(m.reason, "3 reported compactions");
  const task = c.tasks.create(id, null, { id: "Sync", title: "Merge edits", assigneeId: outgoing.id, writeScopes: ["src/storage"] });
  c.tasks.update(id, task.id, member(), { action: "accept", version: task.version });
  c.setRoles(id, null, outgoing.id, ["Builder"]);
  c.message(id, null, { to: outgoing.id, text: "Original private direction" });
  await api("/rotation", human("request", { agentId: outgoing.id }), app.control);
  await api("/rotation", human("invite"), app.control, 409);
  assert.match(readUnread(c, member(), app.url), /Keep your app open/);
  const parked = await api("/rotation", { ...outgoing.grant, action: "handoff", safe: true, rotationId: current().id,
    summary: "Targeted notes", next: "Confirm sync", evidence: "storage.js" }, original.token);
  assert.match(parked.instruction, /Stay parked/);
  const during = c.message(id, null, { text: "A new direction while the old member is parked" });
  for (let i = 0; i < 60; i++) c.message(id, second.self, { text: "Update " + i });
  advance(1800000);
  await c.rotation.tick();
  assert.equal(current().state, "inviting");
  assert.equal(c.seats.get(id, outgoing.seatId).agentId, outgoing.id);
  await api("/messages", { ...outgoing.grant, text: "Should not write" }, original.token, 409);
  await api("/rotation", human("invite"), second.token, 403);
  const { prompt } = await api("/rotation", human("invite"), app.control);
  const input = form(prompt), url = prompt.split("\n").at(-1);
  const instructions = await fetch(url);
  assert.equal(instructions.status, 200);
  const text = await instructions.text();
  assert.ok(text.includes("/rotation/preview") && text.includes("/rotation/claim") && text.includes("Plato-2"));
  assert.doesNotMatch(text, /\?platform=general|reading initial history/);
  assert.ok(!text.includes(c.channel(id).invite) && !text.includes("Targeted notes"));
  const publicText = JSON.stringify(await api("", null, second.token)) + JSON.stringify(await api("/history", null, second.token));
  assert.ok(!publicText.includes(input.code) && !publicText.includes("Targeted notes"));
  await api("/join", { ...input, invite: input.code }, null, 401);
  await api("/rotation/preview", { ...input, code: c.channel(id).invite }, null, 404);
  for (const patch of [{ fresh: false }, { sessionName: outgoing.sessionName }, { sessionName: "  " + outgoing.sessionName.toUpperCase() },
    { sessionName: "  " }, { sessionName: "" }, { engine: "claude" }, { actualCwd: tmpdir() }])
    await api("/rotation/preview", { ...input, ...patch }, null, 409);
  const preview = await api("/rotation/preview", input);
  assert.equal(preview.name, "Plato-2");
  assert.equal(preview.lead, "interim");
  assert.equal(preview.handoff.summary, "Targeted notes");
  assert.deepEqual(preview.assignments.map((a) => a.id), [task.id]);
  assert.ok(!JSON.stringify(preview).includes("Original private direction") && !preview.token);
  const claim = { ...input, ready: true, assignmentKey: preview.assignmentKey };
  await api("/rotation/claim", { ...claim, sessionName: randomUUID() }, null, 409);
  c.message(id, null, { text: "Change of scope. Do not edit the importer." });
  await api("/rotation/claim", claim, null, 409);
  claim.assignmentKey = (await api("/rotation/preview", input)).assignmentKey;
  c.tasks.update(id, task.id, null, { action: "edit", version: c.tasks.get(id, task.id).version, title: "Verify offline edits" });
  await api("/rotation/claim", claim, null, 409);
  assert.ok(c.periods.grant(id, outgoing.id));
  claim.assignmentKey = (await api("/rotation/preview", input)).assignmentKey;
  c.pause(id, true);
  await api("/rotation/claim", claim, null, 409);
  c.pause(id, false);
  const replacement = await api("/rotation/claim", claim, null, 201);
  assert.ok(replacement.sessionAccess.accessFile);
  assert.equal(replacement.self.name, "Plato-2");
  assert.equal(replacement.self.slot, outgoing.slot);
  assert.equal(replacement.self.seatId, outgoing.seatId);
  assert.equal(replacement.teamLeadId, replacement.self.id);
  assert.deepEqual(replacement.self.roles, ["team lead", "Builder"]);
  assert.equal(replacement.self.rotation.action, null);
  assert.equal(replacement.self.grant.grantVersion, 2);
  assert.deepEqual(replacement.transferred, [task.id]);
  assert.equal(c.tasks.get(id, task.id).assigneeId, replacement.self.id);
  assert.equal(c.tasks.get(id, task.id).readiness.holdsScopes, true);
  assert.equal(c.seats.get(id, outgoing.seatId).hostKind, "invited");
  assert.equal(c.terminalHost.owners(id).length, 0);
  assert.equal(c.periods.grant(id, outgoing.id), null);
  const firstRead = c.deliveryPage(replacement.self, 0, 100);
  assert.ok(firstRead.condensedThrough > during.id);
  assert.ok(firstRead.events.some((e) => e.id === during.id));
  assert.ok(!firstRead.events.some((e) => e.payload.text === "Update 0"));
  const unread = await fetch(replacement.readUrl).then((r) => r.text());
  assert.match(unread, /A new direction while the old member is parked/);
  assert.doesNotMatch(unread, /Original private direction|Update 0\b/);
  assert.equal((await fetch(app.url + "/r/" + c.readKey(member()))).status, 404);
  assert.ok(!JSON.stringify(await api("/history", null, replacement.token)).includes("Original private direction"));
  await api("/work-brief", null, original.token, 401);
  await api("/rotation/claim", claim, null, 404);
  assert.equal((await fetch(url)).status, 404);
  c.leave(id, replacement.self.id);
  assert.equal(c.teamLeadId(id), second.self.id);
});

test("an invited orchestrator can cancel, renew and recover a failed claim without losing leadership", async (t) => {
  const { c, id, joinMember, outgoing, member, issue, request, park, human, form, advance, current } = await fixture(t);
  const other = joinMember("Ada");
  c.orchestrator(id, outgoing.id);
  request();
  park();
  const invites = c.rotation.invites, evaluate = (input) => invites.review(id, input).preview;
  const expired = form(issue().prompt);
  advance(600000);
  assert.throws(() => evaluate(expired), { status: 410 });
  const replaced = form(issue().prompt);
  const abandoned = form(issue().prompt);
  assert.throws(() => evaluate(replaced), { status: 404 });
  c.rotation.command(id, null, human("cancel"));
  assert.throws(() => evaluate(abandoned), { status: 404 });
  assert.equal(c.teamLeadId(id), outgoing.id);
  assert.equal(c.rotation.waiting(id, outgoing.id), false);
  c.periods.requireGrant(id, outgoing.id, outgoing.grant, "messages");
  request();
  park();
  const input = form(issue().prompt);
  const otherChannel = c.create({ title: "Other" }).channel.id;
  assert.throws(() => invites.review(otherChannel, input), { status: 404 });
  const claim = (v) => invites.claim(id, { ...v, ready: true, assignmentKey: evaluate(v).assignmentKey });
  assert.throws(() => claim({ ...input, sessionName: other.self.sessionName }), { status: 409 });
  assert.equal(current().state, "inviting");
  assert.equal(member().leftAt, null);
  assert.equal(c.teamLeadId(id), outgoing.id);
  const result = claim(input);
  assert.equal(result.self.name, "Orchestrator-2");
  assert.equal(c.channel(id).orchestratorId, result.self.id);
  assert.equal(c.teamLeadId(id), result.self.id);
  assert.equal(c.seats.list(id).length, 2);
});

test("unknown native IDs require an explicit fresh session and revoked invitations lose preview access", async (t) => {
  const { app, c, id, request, park, human, api, current, issue, form, outgoing } = await fixture(t);
  c.updateIdentity(id, outgoing.id, { sessionName: "not exposed" });
  request();
  await api("/rotation", human("configure", { mode: "manual" }), app.control);
  assert.equal(current().state, "requested");
  park();
  const first = { ...form(issue().prompt), sessionName: "" };
  await api("/rotation/preview", { ...first, fresh: false }, null, 409);
  await api("/rotation/preview", first);
  await api("/rotate-invite", {}, app.control);
  await api("/rotation/preview", first, null, 404);
  const input = { ...form(issue().prompt), sessionName: "" };
  const { assignmentKey } = await api("/rotation/preview", input);
  const result = await api("/rotation/claim", { ...input, ready: true, assignmentKey }, null, 201);
  assert.equal(result.self.name, "Plato-2");
  assert.equal(result.self.sessionName, "");
});

test("stopping the project invalidates a pending invitation and closes no external process", async (t) => {
  const { c, id, issue, request, park, periodId, form } = await fixture(t);
  request();
  park();
  const input = form(issue().prompt);
  c.periods.stop(id, { periodId }, true);
  assert.throws(() => c.rotation.invites.review(id, input), { status: 404 });
  assert.equal(c.rotation.latest(id).state, "cancelled");
});

test("Continue reconnects the invited successor, then hands off to the next number without recycling identities", async (t) => {
  const { c, id, outgoing, periodId, request, park, issue, form, current, api } = await fixture(t);
  c.orchestrator(id, outgoing.id);
  request();
  park();
  const next = form(issue().prompt);
  const take = async (data) => {
    const { assignmentKey } = await api("/rotation/preview", data);
    return api("/rotation/claim", { ...data, assignmentKey, ready: true }, null, 201);
  };
  const second = await take(next);
  assert.equal(second.self.name, "Orchestrator-2");
  c.periods.stop(id, { periodId }, true);
  c.periods.continue(id, { stoppedPeriodId: periodId, requestId: "next", seatIds: [outgoing.seatId], reconnectSeatIds: [outgoing.seatId] });
  assert.equal(c.periods.ownAttempt(id, outgoing.id), null);
  const attempt = c.periods.ownAttempt(id, second.self.id);
  assert.ok(attempt);
  const { grant } = c.periods.reconnect(id, second.self, { ...attempt, actualCwd: next.actualCwd, nativeSessionId: next.sessionName });
  assert.equal(c.teamLeadId(id), second.self.id);
  assert.equal(c.rotation.view(id).members[0].name, "Orchestrator-2");
  c.rotation.command(id, null, { action: "request", periodId: grant.periodId, agentId: second.self.id });
  await api("/rotation", { ...grant, action: "handoff", rotationId: current().id, safe: true, summary: "Back at work", next: "Assign QA" }, second.token);
  const third = form(c.rotation.invites.issue(id, { rotationId: current().id, periodId: grant.periodId }, "http://localhost").prompt);
  for (const sessionName of [outgoing.sessionName, next.sessionName])
    await api("/rotation/preview", { ...third, sessionName }, null, 409);
  const last = await take(third);
  assert.equal(last.self.name, "Orchestrator-3");
  assert.equal(c.teamLeadId(id), last.self.id);
  assert.equal(c.rotation.view(id).completed, 2);
  assert.equal(c.rotation.current(id), undefined);
});
