import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";
import { channelRequest, claimSeat } from "../src/channel-access.js";
import { sameEngine } from "../src/channel-launch.js";

// No real agent CLI: any catalog lookup or session start fails the test instead.
const realToolReached = (what) => { throw new Error(`Test reached the real ${what}; use a fake`); };
const noRealTools = {
  catalog: { list: async () => realToolReached("tool catalog"), resolve: async () => realToolReached("tool catalog"), public: (engines) => engines },
  sessionFactory: () => realToolReached("agent session factory"),
};
import { orchestratorName } from "../src/settings.js";

// The one-time seat claim (team-setup-contract.md section 5, decision af7cacf0).
async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-claim-"));
  const app = await startServer({ root, port: 0, participantOptions: noRealTools });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const c = app.channels, project = join(root, "project");
  mkdirSync(project);
  // These tests deliberately send malformed and repeated HTTP claims. On
  // Windows the file contains DPAPI ciphertext, not the value for the wire.
  // Retain only this fixture's generated test inputs in memory, keyed by the
  // exact encoded value saved on disk. The claimSeat test below exercises
  // real protected file decoding without this stand-in.
  const claims = new Map(), write = c.launch.writeJoinFile.bind(c.launch);
  c.launch.writeJoinFile = async (channelId, run, claim) => {
    const file = await write(channelId, run, claim);
    const saved = JSON.parse(readFileSync(file, "utf8"));
    if (process.platform === "win32") {
      assert.equal(saved.protection, "dpapi-current-user");
      assert.ok(saved.claim && !JSON.stringify(saved).includes(claim));
    } else {
      assert.equal(saved.protection, "owner-only-file");
      assert.equal(statSync(file).mode & 0o777, 0o600, "owner-only on macOS and Linux");
      assert.ok(saved.claim === claim);
    }
    claims.set(saved.claim, claim);
    return file;
  };
  const fileClaim = (file) => claims.get(JSON.parse(readFileSync(file, "utf8")).claim);
  const id = c.create({ title: "Claims", projectPath: project }).channel.id;
  async function call(path, body, token = app.control) {
    const response = await fetch(app.url + "/api/channels/" + id + path, {
      method: body ? "POST" : "GET",
      headers: { ...(token ? { Authorization: "Bearer " + token } : {}), "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json() };
  }
  const seat = (await call("/seats", { name: "Ada", engine: "claude", model: "opus" })).data;
  return { root, app, c, id, call, seat, project, fileClaim };
}
const claimBody = (start, over = {}) => ({ startId: start.startId, claim: start.claim, engine: "claude_code", model: "claude-opus-5-5", effort: "high", sessionName: "sess-1", ...over });

test("a reserved run is claimed once: a new member bound to the seat, its access file written by the server, the join file gone", async (t) => {
  const { c, id, call, seat, fileClaim } = await fixture(t);
  const start = await c.launch.reserve(id, seat.id, { requestId: "r1", cliVersion: "2.1.345" });
  assert.equal(start.startId.length, 36);
  const joinFile = start.joinFile;
  assert.ok(joinFile.includes(join("session-access", "pending")));
  const saved = JSON.parse(readFileSync(joinFile, "utf8"));
  const claim = fileClaim(joinFile);
  assert.equal(saved.startId, start.startId);
  const run = c.get("SELECT * FROM channel_seat_runs WHERE id=?", start.startId);
  assert.equal(run.agentId, null);
  assert.equal(run.state, "starting");
  assert.ok(run.claimHash && run.claimHash !== claim, "only a hash of the claim is stored");
  assert.equal(c.seats.get(id, seat.id).agentId, null);

  const claimed = await call(`/seats/${seat.id}/claim`, claimBody({ ...start, claim }, { actualCwd: seat.cwd }), null);
  assert.equal(claimed.status, 201, JSON.stringify(claimed.data));
  assert.equal(claimed.data.token, undefined, "the token never leaves the server");
  const member = claimed.data.self;
  assert.equal(member.name, "Ada");
  assert.equal(member.seatId, seat.id);
  assert.ok(member.grant.grantVersion >= 1);
  assert.ok(existsSync(claimed.data.sessionAccess.accessFile));
  assert.ok(!existsSync(joinFile), "the server deletes the join file");
  assert.match(claimed.data.readUrl, /\/r\//);
  const after = c.get("SELECT * FROM channel_seat_runs WHERE id=?", start.startId);
  assert.equal(after.agentId, member.id);
  assert.equal(after.state, "joined");
  assert.equal(after.claimHash, null);
  assert.equal(after.readyAt, null);
  assert.equal(c.seats.get(id, seat.id).agentId, member.id);

  const again = await call(`/seats/${seat.id}/claim`, claimBody({ ...start, claim }, { actualCwd: seat.cwd }), null);
  assert.equal(again.status, 409, "single use");
});

test("the claim checks the secret, the engine, the folder, the seat and expiry, and Renew keeps the same run", async (t) => {
  const { c, id, call, seat, root, app, fileClaim } = await fixture(t);
  // A Council terminal start: a second Start is refused (an unused paste-a-command one is replaced instead).
  const start = await c.launch.reserve(id, seat.id, { requestId: "r1", mode: "terminal" });
  const claim = fileClaim(start.joinFile);
  const ok = { ...start, claim };
  const refused = async (seatId, body) => { const r = await call(`/seats/${seatId}/claim`, body, null); return `${r.status} ${r.data.code}`; };
  assert.equal(await refused(seat.id, claimBody({ ...start, claim: "0".repeat(64) }, { actualCwd: seat.cwd })), "403 claim_invalid");
  assert.equal(await refused(seat.id, claimBody(ok, { engine: "codex", actualCwd: seat.cwd })), "409 wrong_engine");
  assert.equal(await refused(seat.id, claimBody(ok, { actualCwd: root })), "409 wrong_folder");
  const other = (await call("/seats", { name: "Ben", engine: "claude" })).data;
  assert.equal(await refused(other.id, claimBody(ok, { actualCwd: seat.cwd })), "409 claim_invalid");
  await assert.rejects(c.launch.reserve(id, seat.id, { requestId: "r2" }), (e) => e.status === 409 && e.details?.code === "already_running");

  c.now = ((now) => () => now + 11 * 60000)(c.now());
  const lapsed = await call(`/seats/${seat.id}/claim`, claimBody(ok, { actualCwd: seat.cwd }), null);
  assert.equal(lapsed.status, 410);
  assert.equal(lapsed.data.code, "claim_expired");
  assert.match(lapsed.data.error, /Renew/);
  assert.equal((await call(`/seats/${seat.id}/renew-claim`, { startId: start.startId })).data.code, "browser_required");
  const renewed = await call(`/seats/${seat.id}/renew-claim`, { startId: start.startId }, app.browserToken);
  assert.equal(renewed.status, 200);
  assert.equal(renewed.data.startId, start.startId);
  const fresh = fileClaim(start.joinFile);
  assert.ok(fresh && fresh !== claim);
  assert.equal((await call(`/seats/${seat.id}/claim`, claimBody(ok, { actualCwd: seat.cwd }), null)).status, 403, "the old secret is spent");
  assert.equal((await call(`/seats/${seat.id}/claim`, claimBody({ ...start, claim: fresh }, { actualCwd: seat.cwd }), null)).status, 201);
  assert.equal((await call(`/seats/${seat.id}/renew-claim`, { startId: start.startId }, app.browserToken)).status, 409, "nothing to renew once claimed");
});

test("an agent cannot renew; the first history read marks the run ready; the helper claims from the join file alone", async (t) => {
  const { c, id, call, seat } = await fixture(t);
  const start = await c.launch.reserve(id, seat.id, { requestId: "r1" });
  const prior = c.join(id, { invite: c.channel(id).invite, name: "Zed", engine: "codex" });
  assert.equal((await call(`/seats/${seat.id}/renew-claim`, { startId: start.startId }, prior.token)).status, 403);
  const result = await claimSeat({ joinFile: start.joinFile, engine: "claude", model: "opus", sessionName: "s", actualCwd: seat.cwd });
  assert.equal(result.self.name, "Ada");
  assert.equal(result.token, undefined);
  assert.ok(result.sessionAccess.accessFile);
  await channelRequest({ accessFile: result.sessionAccess.accessFile, path: "/history?after=0" });
  assert.ok(c.get("SELECT readyAt FROM channel_seat_runs WHERE id=?", start.startId).readyAt);
});

test("a failed access-file write keeps the claimed member and the same claim delivers again; join-file cleanup can't fail a claim", async (t) => {
  const { c, id, call, seat, fileClaim } = await fixture(t);
  const start = await c.launch.reserve(id, seat.id, { requestId: "d1" });
  const body = claimBody({ ...start, claim: fileClaim(start.joinFile) }, { actualCwd: seat.cwd });
  const remember = c.access.remember.bind(c.access);
  let failures = 1;
  c.access.remember = async (...args) => { if (failures-- > 0) throw new Error("disk full"); return remember(...args); };
  const first = await call(`/seats/${seat.id}/claim`, body, null);
  assert.equal(first.status, 503, JSON.stringify(first.data));
  assert.equal(first.data.code, "access_not_delivered");
  assert.match(first.data.error, /same command again/);
  const memberId = c.get("SELECT agentId FROM channel_seat_runs WHERE id=?", start.startId).agentId;
  assert.ok(memberId, "the member stays bound to the seat");
  c.launch.consumed = async () => { throw new Error("file busy"); };
  const second = await call(`/seats/${seat.id}/claim`, body, null);
  assert.equal(second.status, 201, JSON.stringify(second.data));
  assert.equal(second.data.self.id, memberId, "the same member, not a second one");
  assert.equal(c.all("SELECT id FROM agents WHERE channelId=? AND leftAt IS NULL AND name='Ada'", id).length, 1);
  await channelRequest({ accessFile: second.data.sessionAccess.accessFile, path: "/history?after=0" });
  assert.equal((await call(`/seats/${seat.id}/claim`, body, null)).data.code, "claim_used", "spent once delivered");
});

test("renewals are serialized per run, and a failed join-file write leaves the previous claim usable", async (t) => {
  const { c, id, call, seat, app, fileClaim } = await fixture(t);
  const start = await c.launch.reserve(id, seat.id, { requestId: "n1" });
  const before = fileClaim(start.joinFile);
  const write = c.launch.writeJoinFile.bind(c.launch);
  c.launch.writeJoinFile = async () => { throw new Error("disk full"); };
  const failed = await call(`/seats/${seat.id}/renew-claim`, { startId: start.startId }, app.browserToken);
  assert.equal(failed.status, 500);
  c.launch.writeJoinFile = write;
  assert.ok(fileClaim(start.joinFile) === before);
  let calls = 0;
  c.launch.writeJoinFile = async (...args) => { const slow = calls++ === 0; await new Promise((r) => setTimeout(r, slow ? 60 : 0)); return write(...args); };
  const both = await Promise.all([1, 2].map(() => call(`/seats/${seat.id}/renew-claim`, { startId: start.startId }, app.browserToken)));
  c.launch.writeJoinFile = write;
  assert.deepEqual(both.map((r) => r.status), [200, 200]);
  const claimed = await call(`/seats/${seat.id}/claim`, claimBody({ ...start, claim: fileClaim(start.joinFile) }, { actualCwd: seat.cwd }), null);
  assert.equal(claimed.status, 201, "the file on disk always matches a live claim");

  const other = (await call("/seats", { name: "Ben", engine: "claude" })).data;
  const second = await c.launch.reserve(id, other.id, { requestId: "n2" });
  const kept = fileClaim(second.joinFile);
  c.launch.writeJoinFile = async () => { throw new Error("disk full"); };
  await call(`/seats/${other.id}/renew-claim`, { startId: second.startId }, app.browserToken);
  c.launch.writeJoinFile = write;
  const keptClaim = await call(`/seats/${other.id}/claim`, claimBody({ ...second, claim: kept }, { actualCwd: other.cwd, sessionName: "sess-2" }), null);
  assert.equal(keptClaim.status, 201, JSON.stringify(keptClaim.data));
});

test("a claim on the orchestrator lead seat appoints the orchestrator under the Settings name in the same transaction", async (t) => {
  const { c, id, call, root, fileClaim } = await fixture(t);
  const lead = (await call("/seats", { name: "Lead", engine: "claude" })).data;
  c.run("UPDATE channel_seats SET leadKind='orchestrator' WHERE id=?", lead.id);
  c.run("UPDATE channels SET leadSeatId=? WHERE id=?", lead.id, id);
  const start = await c.launch.reserve(id, lead.id, { requestId: "o1" });
  const joined = await call(`/seats/${lead.id}/claim`, claimBody({ ...start, claim: fileClaim(start.joinFile) }, { actualCwd: lead.cwd }), null);
  assert.equal(joined.status, 201, JSON.stringify(joined.data));
  assert.equal(c.channel(id).orchestratorId, joined.data.self.id);
  assert.equal(joined.data.self.name, orchestratorName(root));
  assert.equal(c.seats.get(id, lead.id).leadKind, "orchestrator");
  assert.equal(c.channel(id).leadSeatId, lead.id);
});

test("the reported native ID is compared with the one requested, and a Continue claim settles its attempt", async (t) => {
  const { c, id, call, seat, fileClaim } = await fixture(t);
  const other = (await call("/seats", { name: "Ben", engine: "claude" })).data;
  const wanted = "11111111-2222-4333-8444-555555555555";
  const resumed = await c.launch.reserve(id, seat.id, { requestId: "m1", launchMode: "resume", requestedNativeId: wanted });
  await call(`/seats/${seat.id}/claim`, claimBody({ ...resumed, claim: fileClaim(resumed.joinFile) }, { actualCwd: seat.cwd, sessionName: wanted }), null);
  assert.equal(c.get("SELECT confirmedMode FROM channel_seat_runs WHERE id=?", resumed.startId).confirmedMode, "resume");
  const differs = await c.launch.reserve(id, other.id, { requestId: "m2", launchMode: "resume", requestedNativeId: wanted });
  await call(`/seats/${other.id}/claim`, claimBody({ ...differs, claim: fileClaim(differs.joinFile) }, { actualCwd: other.cwd, sessionName: "another" }), null);
  assert.equal(c.get("SELECT confirmedMode FROM channel_seat_runs WHERE id=?", differs.startId).confirmedMode, "fresh_context");

  const periodId = c.periods.currentId(id);
  await call("/periods/stop", { periodId });
  await call("/periods/stop-now", { periodId });
  await call("/periods/continue", { requestId: "c1", stoppedPeriodId: periodId, seatIds: [seat.id], focus: "Next" });
  const attempt = c.get("SELECT * FROM channel_reconnects WHERE seatId=? AND superseded=0", seat.id);
  const again = await c.launch.reserve(id, seat.id, { requestId: "m3", attemptId: attempt.id });
  assert.equal(c.get("SELECT outcome FROM channel_reconnects WHERE id=?", attempt.id).outcome, "checking");
  const back = await call(`/seats/${seat.id}/claim`, claimBody({ ...again, claim: fileClaim(again.joinFile) }, { actualCwd: seat.cwd, sessionName: "new" }), null);
  assert.equal(back.status, 201, JSON.stringify(back.data));
  const settled = c.get("SELECT outcome,confirmedMode FROM channel_reconnects WHERE id=?", attempt.id);
  assert.deepEqual({ ...settled }, { outcome: "confirmed", confirmedMode: "fresh_context" });
});

test("engines match by known alias or by exact ID, never because both are unknown", () => {
  assert.equal(sameEngine("claude_code", "claude"), true);
  assert.equal(sameEngine("Codex CLI", "codex"), true);
  assert.equal(sameEngine("mystery-one", "mystery-two"), false);
  assert.equal(sameEngine("Mystery One", "mystery_one"), true);
  assert.equal(sameEngine("", "general"), false);
});

test("a seat Council starts keeps the platform, model and thinking level the Human chose; the member shows the level it was started with", async (t) => {
  const { c, id, call, fileClaim } = await fixture(t);
  const seat = (await call("/seats", { name: "Lead", engine: "claude", model: "haiku", effort: "low" })).data;
  const start = await c.launch.reserve(id, seat.id, { requestId: "r-low", cliVersion: "2.1.345" });
  const claim = fileClaim(start.joinFile);
  // Claude can't see its own thinking level, so it reports "default"; Council passed --effort low.
  const claimed = await call(`/seats/${seat.id}/claim`, claimBody({ ...start, claim }, { model: "Haiku 5.5 (claude-haiku-5-5)", effort: "default", actualCwd: seat.cwd }), null);
  assert.equal(claimed.status, 201, JSON.stringify(claimed.data));
  const memberId = claimed.data.self.id;
  assert.equal(c.agent(id, memberId).effort, "low", "the member shows the level Council started it with");
  // Renaming the member, or it reporting its identity, must not rewrite the seat's launch settings.
  assert.equal((await call(`/agents/${memberId}/rename`, { name: "Boss" })).status, 200);
  c.updateIdentity(id, memberId, { engine: "claude_code", model: "Haiku 5.5 (claude-haiku-5-5)", effort: "default" });
  assert.equal(c.agent(id, memberId).effort, "low", "its own later report doesn't change the level it was started with");
  const after = c.seats.get(id, seat.id);
  assert.deepEqual({ name: after.name, engine: after.engine, model: after.model, effort: after.effort }, { name: "Boss", engine: "claude", model: "haiku", effort: "low" });
});
