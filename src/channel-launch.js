import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { protectSecret } from "./channel-access.js";
import { channelNamePlatform } from "./channel-names.js";
import { fail, string } from "./store.js";

const CLAIM_WINDOW = 600000;
const LIVE_RUN = "('starting','joined','unknown')";
const hashClaim = (claim) => createHash("sha256").update(String(claim)).digest();
const sameDirectory = (reported, expected) => {
  if (typeof reported !== "string" || !isAbsolute(reported) || !expected) return false;
  try { return statSync(reported).isDirectory() && realpathSync(reported) === realpathSync(expected); } catch { return false; }
};

// Council-started members join through a one-time claim, never a shared invite
// (team-setup-contract.md section 5, decision af7cacf0). A run is reserved before
// any process exists; the join file names it and holds the claim secret.
export class ChannelLaunch {
  constructor(channels) {
    this.channels = channels;
    this.pending = join(channels.root, "session-access", "pending");
    const columns = new Set(channels.all("PRAGMA table_info(channel_seat_runs)").map((column) => column.name));
    for (const [name, type] of [["requestId", "TEXT"], ["launchMode", "TEXT"], ["requestedNativeId", "TEXT"], ["reason", "TEXT"],
      ["claimHash", "TEXT"], ["claimExpiresAt", "INTEGER"], ["readyAt", "INTEGER"]])
      if (!columns.has(name)) channels.db.exec(`ALTER TABLE channel_seat_runs ADD COLUMN ${name} ${type}`);
  }
  joinFile(startId) { return join(this.pending, startId + ".json"); }
  liveRun(seatId) {
    return this.channels.get(`SELECT * FROM channel_seat_runs WHERE seatId=? AND state IN ${LIVE_RUN} ORDER BY rowid DESC LIMIT 1`, seatId);
  }
  async writeJoinFile(channelId, run, claim) {
    await mkdir(this.pending, { recursive: true, mode: 0o700 });
    const protection = process.platform === "win32" ? "dpapi-current-user" : "owner-only-file";
    // Windows: DPAPI protects the claim as it does session-access credentials.
    // Reading it from inside an agent's sandbox there is untested.
    const data = { channelUrl: `${this.channels.origin?.() ?? ""}/api/channels/${channelId}`, channelId, seatId: run.seatId, startId: run.id,
      protection, claim: await protectSecret(claim) };
    const file = this.joinFile(run.id), temporary = file + "." + randomUUID() + ".tmp";
    try {
      await writeFile(temporary, JSON.stringify(data), { encoding: "utf8", mode: 0o600, flag: "wx" });
      await rename(temporary, file);
    } finally { await rm(temporary, { force: true }); }
    return file;
  }
  // Reserve the seat's run and write its join file. The run's id is the launch ID.
  async reserve(channelId, seatId, { requestId, launchMode = "fresh", requestedNativeId = null, cliVersion = null } = {}) {
    const c = this.channels, claim = randomBytes(32).toString("hex"), startId = randomUUID();
    c.atomic(() => {
      const ch = c.writable(channelId);
      if (ch.stoppingAt != null || ch.stoppedAt != null) fail(409, "The project is stopping or stopped");
      const seat = c.seats.get(channelId, seatId), periodId = c.periods.currentId(channelId);
      if (seat.retiredAt != null) fail(409, "This seat was removed");
      if (seat.agentId || this.liveRun(seatId)) fail(409, `${seat.name} is already starting or running`, { code: "already_running" });
      c.run(`INSERT INTO channel_seat_runs(id,seatId,periodId,agentId,state,cliVersion,requestId,launchMode,requestedNativeId,claimHash,claimExpiresAt)
        VALUES(?,?,?,NULL,'starting',?,?,?,?,?,?)`, startId, seatId, periodId, cliVersion, string(requestId, "requestId", 100),
        launchMode, requestedNativeId, hashClaim(claim).toString("hex"), c.now() + CLAIM_WINDOW);
    });
    try {
      return { startId, joinFile: await this.writeJoinFile(channelId, { id: startId, seatId }, claim) };
    } catch (error) {
      c.run("UPDATE channel_seat_runs SET state='failed',reason=?,claimHash=NULL WHERE id=?", "Could not write the join file", startId);
      throw error;
    }
  }
  // A lapsed claim gets a fresh secret in the same file, for the same run and process.
  async renew(channelId, seatId, startId) {
    const c = this.channels, claim = randomBytes(32).toString("hex");
    c.atomic(() => {
      c.writable(channelId);
      const run = c.get("SELECT * FROM channel_seat_runs WHERE id=? AND seatId=?", string(startId, "startId", 100), seatId);
      if (!run || run.state !== "starting" || run.agentId || run.periodId !== c.periods.currentId(channelId))
        fail(409, "This start can't be renewed: it already joined, ended or belongs to an earlier period");
      c.run("UPDATE channel_seat_runs SET claimHash=?,claimExpiresAt=? WHERE id=?", hashClaim(claim).toString("hex"), c.now() + CLAIM_WINDOW, run.id);
    });
    return { startId, joinFile: await this.writeJoinFile(channelId, { id: startId, seatId }, claim) };
  }
  // Called inside channels.join's transaction, before the member exists.
  check(channelId, seatId, input) {
    const c = this.channels, seat = c.seats.get(channelId, seatId);
    const run = c.get("SELECT * FROM channel_seat_runs WHERE id=? AND seatId=?", string(input.startId, "startId", 100), seatId);
    if (!run) fail(409, "This join file belongs to another seat or start");
    const offered = hashClaim(string(input.claim, "claim", 200)), stored = run.claimHash ? Buffer.from(run.claimHash, "hex") : null;
    if (run.state !== "starting" || run.agentId || !stored) fail(409, "This join link was already used or the start ended");
    if (!timingSafeEqual(offered, stored)) fail(403, "Invalid join claim");
    if (run.periodId !== c.periods.currentId(channelId)) fail(409, "This start belongs to an earlier work period");
    if (run.claimExpiresAt <= c.now())
      fail(410, `This join link expired${run.cliVersion ? ` (${seat.engine} ${run.cliVersion})` : ""}. Ask the Human to press Renew on ${seat.name}, then run the same command again.`, { code: "claim_expired" });
    if (seat.retiredAt != null || seat.agentId) fail(409, `${seat.name} is no longer free to join`);
    if (channelNamePlatform(input.engine) !== channelNamePlatform(seat.engine))
      fail(409, `${seat.name} is a ${seat.engine} seat; this session reported ${input.engine}`);
    if (!sameDirectory(input.actualCwd, seat.cwd)) fail(409, `${seat.name} works in ${seat.cwd}; this session is in another folder`);
    return { seat, run };
  }
  // Bind the new member to the seat at a fresh grant version and mark the run joined.
  bind(channelId, agent, { seat, run }, input) {
    const c = this.channels;
    const version = c.get("SELECT COALESCE(MAX(grantVersion),0)+1 AS version FROM channel_period_bindings WHERE seatId=?", seat.id).version;
    c.run("INSERT INTO channel_period_bindings VALUES(?,?,?,?,NULL)", run.periodId, seat.id, agent.id, version);
    c.run(`UPDATE channel_seat_runs SET agentId=?,state='joined',actualCwd=?,nativeSessionId=?,lastVerifiedAt=?,claimHash=NULL,claimExpiresAt=NULL WHERE id=?`,
      agent.id, input.actualCwd, agent.sessionName || null, c.now(), run.id);
  }
  ready(agentId) {
    this.channels.run("UPDATE channel_seat_runs SET readyAt=? WHERE agentId=? AND state='joined' AND readyAt IS NULL AND requestId IS NOT NULL",
      this.channels.now(), agentId);
  }
  async consumed(startId) {
    if (/^[a-f0-9-]{36}$/i.test(startId)) await rm(this.joinFile(startId), { force: true });
  }
}
