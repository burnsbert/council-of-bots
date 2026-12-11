import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";
import { claimSeat } from "../src/channel-access.js";

// The one-time seat claim (team-setup-contract.md section 5, decision af7cacf0).
async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-claim-"));
  const app = await startServer({ root, port: 0 });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const c = app.channels, project = join(root, "project");
  mkdirSync(project);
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
  return { root, app, c, id, call, seat, project };
}
const claimBody = (start, over = {}) => ({ startId: start.startId, claim: start.claim, engine: "claude_code", model: "claude-opus-5-5", effort: "high", sessionName: "sess-1", ...over });

test("a reserved run is claimed once: a new member bound to the seat, its access file written by the server, the join file gone", async (t) => {
  const { c, id, call, seat, project } = await fixture(t);
  const start = await c.launch.reserve(id, seat.id, { requestId: "r1", cliVersion: "2.1.345" });
  assert.equal(start.startId.length, 36);
  const joinFile = start.joinFile;
  assert.ok(joinFile.includes(join("session-access", "pending")));
  assert.equal(statSync(joinFile).mode & 0o777, 0o600, "owner-only on macOS and Linux");
  const saved = JSON.parse(readFileSync(joinFile, "utf8"));
  assert.equal(saved.startId, start.startId);
  assert.equal(saved.protection, "owner-only-file");
  const run = c.get("SELECT * FROM channel_seat_runs WHERE id=?", start.startId);
  assert.equal(run.agentId, null);
  assert.equal(run.state, "starting");
  assert.notEqual(run.claimHash, saved.claim, "only a hash of the claim is stored");
  assert.equal(c.seats.get(id, seat.id).agentId, null);

  const claimed = await call(`/seats/${seat.id}/claim`, claimBody({ ...start, claim: saved.claim }, { actualCwd: seat.cwd }), null);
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

  const again = await call(`/seats/${seat.id}/claim`, claimBody({ ...start, claim: saved.claim }, { actualCwd: seat.cwd }), null);
  assert.equal(again.status, 409, "single use");
});

test("the claim checks the secret, the engine, the folder, the seat and expiry, and Renew keeps the same run", async (t) => {
  const { c, id, call, seat, project, root } = await fixture(t);
  const start = await c.launch.reserve(id, seat.id, { requestId: "r1" });
  const claim = JSON.parse(readFileSync(start.joinFile, "utf8")).claim;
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
  const renewed = await call(`/seats/${seat.id}/renew-claim`, { startId: start.startId });
  assert.equal(renewed.status, 200);
  assert.equal(renewed.data.startId, start.startId);
  const fresh = JSON.parse(readFileSync(start.joinFile, "utf8")).claim;
  assert.notEqual(fresh, claim);
  assert.equal((await call(`/seats/${seat.id}/claim`, claimBody(ok, { actualCwd: seat.cwd }), null)).status, 403, "the old secret is spent");
  assert.equal((await call(`/seats/${seat.id}/claim`, claimBody({ ...start, claim: fresh }, { actualCwd: seat.cwd }), null)).status, 201);
  assert.equal((await call(`/seats/${seat.id}/renew-claim`, { startId: start.startId })).status, 409, "nothing to renew once claimed");
});

test("an agent cannot renew; the first history read marks the run ready; the helper claims from the join file alone", async (t) => {
  const { c, id, call, seat, project, app } = await fixture(t);
  const start = await c.launch.reserve(id, seat.id, { requestId: "r1" });
  const prior = c.join(id, { invite: c.channel(id).invite, name: "Zed", engine: "codex" });
  assert.equal((await call(`/seats/${seat.id}/renew-claim`, { startId: start.startId }, prior.token)).status, 403);
  const result = await claimSeat({ joinFile: start.joinFile, engine: "claude", model: "opus", sessionName: "s", actualCwd: seat.cwd });
  assert.equal(result.self.name, "Ada");
  assert.equal(result.token, undefined);
  assert.ok(result.sessionAccess.accessFile);
  const { channelRequest } = await import("../src/channel-access.js");
  await channelRequest({ accessFile: result.sessionAccess.accessFile, path: "/history?after=0" });
  assert.ok(c.get("SELECT readyAt FROM channel_seat_runs WHERE id=?", start.startId).readyAt);
  void app;
});
