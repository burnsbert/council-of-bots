import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Channels } from "../src/channels.js";
import { startServer } from "../src/server.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-decisions-"));
  const c = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  t.after(() => { c.close(); rmSync(root, { recursive: true, force: true }); });
  const id = c.create({ title: "Decisions" }).channel.id;
  const add = (name) => { const m = c.join(id, { invite: c.channel(id).invite, name, engine: "codex", sessionName: name }); return c.agent(id, m.self.id); };
  return { c, id, alice: add("Alice"), bob: add("Bob"), charlie: add("Charlie") };
}
const status = (code) => (error) => error.status === code;
const proposal = { kind: "agreement", title: "API contract", text: "Use version one.", reason: "Stable consumers" };

test("agreements need two explicit active-agent endorsements; revisions preserve current wording until accepted", (t) => {
  const { c, id, alice, bob } = fixture(t);
  let d = c.decisions.create(id, alice, proposal);
  const act = (actor, action, extra = {}) => d = c.decisions.update(id, d.id, actor, { version: d.version, action, ...extra });
  assert.equal(d.current, null); assert.deepEqual(d.proposal.agreedBy, []);
  assert.throws(() => act(null, "agree"), status(403));
  act(alice, "agree"); const version = d.version;
  act(alice, "agree"); assert.equal(d.version, version); assert.equal(d.status, "proposed");
  act(bob, "agree"); assert.equal(d.current.text, proposal.text); assert.deepEqual(d.current.agreedBy, [alice.id, bob.id]);
  act(bob, "propose", { title: "API contract", text: "Use version two.", reason: "New consumers" });
  assert.equal(d.current.text, proposal.text); assert.deepEqual(d.proposal.agreedBy, []);
  assert.throws(() => act(alice, "propose", proposal), status(409));
  act(alice, "agree"); assert.equal(d.current.number, 1);
  act(bob, "agree"); assert.equal(d.current.number, 2); assert.equal(d.history[0].text, proposal.text);
  assert.equal(d.history[0].disposition, "superseded");
  act(alice, "propose_retirement", { reason: "API is being removed" });
  act(alice, "agree"); assert.equal(d.status, "active");
  act(bob, "agree"); assert.equal(d.status, "retired"); assert.deepEqual(d.retirement.agreedBy, [alice.id, bob.id]);
  assert.throws(() => act(alice, "propose", proposal), status(409));
});

test("agents cannot issue or change decrees, including through petition acceptance", (t) => {
  const { c, id, alice, bob } = fixture(t);
  assert.throws(() => c.decisions.create(id, alice, { ...proposal, kind: "decree" }), status(403));
  let d = c.decisions.create(id, null, { ...proposal, kind: "decree" });
  const act = (actor, action, extra = {}) => d = c.decisions.update(id, d.id, actor, { version: d.version, action, ...extra });
  for (const action of ["revise", "retire", "propose"]) assert.throws(() => act(alice, action, proposal), status(403));
  assert.throws(() => act(alice, "agree"), status(409));
  act(alice, "petition", { title: "API contract", text: "Use version two.", reason: "Compatibility is ready" });
  const petitionId = d.petitions[0].id;
  assert.equal(d.current.text, proposal.text); assert.equal(d.current.number, 1);
  assert.throws(() => act(alice, "petition", proposal), status(409));
  assert.throws(() => act(alice, "accept_petition", { petitionId, reason: "Approve myself" }), status(403));
  assert.throws(() => act(bob, "decline_petition", { petitionId, reason: "No" }), status(403));
  assert.throws(() => act(bob, "withdraw_petition", { petitionId, reason: "No" }), status(403));
  act(null, "accept_petition", { petitionId, reason: "Reviewed the migration plan" });
  assert.equal(d.current.text, "Use version two."); assert.equal(d.current.proposedBy, "human");
  assert.equal(d.petitions[0].status, "accepted"); assert.equal(d.history[0].text, proposal.text);
  assert.throws(() => act(null, "accept_petition", { petitionId, reason: "Again" }), status(409));
});

test("decree revisions invalidate old petitions; decline and withdrawal leave wording unchanged", (t) => {
  const { c, id, alice, bob } = fixture(t);
  let d = c.decisions.create(id, null, { ...proposal, kind: "decree" });
  const act = (actor, action, extra = {}) => d = c.decisions.update(id, d.id, actor, { version: d.version, action, ...extra });
  act(alice, "petition", proposal); act(bob, "petition", proposal);
  act(null, "decline_petition", { petitionId: d.petitions[0].id, reason: "Keep the current API" });
  assert.equal(d.current.number, 1); assert.equal(d.petitions[0].status, "declined");
  act(bob, "withdraw_petition", { petitionId: d.petitions[1].id, reason: "Reconsidered" });
  assert.equal(d.current.number, 1); assert.equal(d.petitions[1].status, "withdrawn");
  act(alice, "petition", proposal); const old = d.petitions.at(-1).id;
  act(null, "revise", { ...proposal, text: "Use version three." });
  assert.equal(d.petitions.at(-1).status, "outdated");
  assert.throws(() => act(null, "accept_petition", { petitionId: old, reason: "Too late" }), status(409));
  act(null, "retire", { reason: "Project finished" }); assert.equal(d.status, "retired");
});

test("stale decision versions and departed endorsers cannot silently change consensus", (t) => {
  const { c, id, alice, bob, charlie } = fixture(t);
  let d = c.decisions.create(id, alice, proposal);
  d = c.decisions.update(id, d.id, alice, { action: "agree", version: d.version });
  assert.throws(() => c.decisions.update(id, d.id, bob, { action: "agree", version: 1 }), status(409));
  c.leave(id, alice.id);
  assert.throws(() => c.decisions.update(id, d.id, alice, { action: "agree", version: d.version }), status(403));
  d = c.decisions.update(id, d.id, bob, { action: "agree", version: d.version });
  assert.equal(d.current, null); assert.deepEqual(d.proposal.agreedBy, [bob.id]);
  d = c.decisions.update(id, d.id, charlie, { action: "agree", version: d.version }); assert.equal(d.status, "active");
});

test("decision state and audit commit atomically, with source privacy and channel boundaries", (t) => {
  const { c, id, alice, bob } = fixture(t);
  const dm = c.message(id, alice, { text: "Private", to: bob.id });
  const broadcast = c.message(id, alice, { text: "Public" });
  for (const sourceMessageId of [dm.id, {}, -1, "1"]) assert.throws(() => c.decisions.create(id, alice, { ...proposal, sourceMessageId }), status(400));
  const d = c.decisions.create(id, alice, { ...proposal, sourceMessageId: broadcast.id });
  const other = c.create({ title: "Another channel" }).channel.id;
  assert.throws(() => c.decisions.get(other, d.id), status(404));
  assert.throws(() => c.decisions.create(other, null, { ...proposal, sourceMessageId: broadcast.id }), status(400));
  const before = c.history(id, null).cursor;
  c.db.exec("CREATE TRIGGER reject_decision_event BEFORE INSERT ON channel_events WHEN NEW.type LIKE 'decision.%' BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END");
  assert.throws(() => c.decisions.update(id, d.id, alice, { version: d.version, action: "agree" }), /fixture audit failure/);
  assert.deepEqual(c.decisions.get(id, d.id), d); assert.equal(c.history(id, null).cursor, before);
});

test("withdrawal preserves a decision label and cannot erase an active agreement", (t) => {
  const { c, id, alice, bob } = fixture(t);
  const d = c.decisions.create(id, alice, proposal);
  assert.throws(() => c.decisions.update(id, d.id, bob, { version: 1, action: "withdraw_proposal", reason: "No" }), status(403));
  const retired = c.decisions.update(id, d.id, alice, { version: 1, action: "withdraw_proposal", reason: "Rework" });
  assert.equal(retired.status, "retired"); assert.equal(retired.title, proposal.title);
});

test("decision alerts are passive and do not supply an endorsement", (t) => {
  const { c, id, alice, bob } = fixture(t);
  const reg = c.notifications.register(bob, { engine: "codex", sessionId: bob.sessionName });
  const d = c.decisions.create(id, alice, proposal);
  assert.equal(c.notifications.read(bob, reg.connectionId).alerts.length, 1);
  assert.deepEqual(c.decisions.get(id, d.id).proposal.agreedBy, []);
  assert.equal(c.history(id, null).events.some((e) => e.type === "message.seen"), false);
});

test("HTTP decision permissions survive restart and become read-only after end", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-decisions-http-"));
  let app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const id = app.channels.create({ title: "Decision persistence" }).channel.id;
  const member = app.channels.join(id, { invite: app.channels.channel(id).invite, name: "Alice", engine: "cursor_ide" });
  const call = async (suffix, body, token = member.token) => {
    const response = await fetch(`${app.url}/api/channels/${id}${suffix}`, { method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, data: await response.json() };
  };
  assert.equal((await call("/decisions", { ...proposal, kind: "decree" })).status, 403);
  const d = (await call("/decisions", { ...proposal, kind: "decree" }, app.control)).data;
  assert.equal((await call(`/decisions/${d.id}`, { action: "petition", version: 1, ...proposal })).status, 200);
  await app.close(); app = await startServer({ root, port: 0, personasDir: join(root, "personas") });
  assert.equal((await call("/decisions")).data.decisions[0].petitions.length, 1);
  assert.equal((await call("/decisions", undefined, "invalid")).status, 401);
  assert.equal((await call("/archive", { archived: true }, app.control)).status, 200);
  assert.equal((await call("/decisions", proposal, app.control)).status, 409);
  await call("/archive", { archived: false }, app.control);
  await call("/end", {}, app.control);
  assert.equal((await call("/decisions")).status, 200);
  assert.equal((await call(`/decisions/${d.id}`)).status, 200);
  assert.equal((await call("/decisions", proposal)).status, 401);
  assert.equal((await call("/decisions", proposal, app.control)).status, 409);
});
