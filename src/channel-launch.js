import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { execFile } from "node:child_process";
import { channelRequestCommand, protectSecret } from "./channel-access.js";
import { firstPrompt, launchPlan, verifiedVersions } from "./channel-launch-profiles.js";
import { channelNamePlatform } from "./channel-names.js";
import { fail, string } from "./store.js";
import { engineNames } from "./engines.js";

const CLAIM_WINDOW = 600000;
const LIVE_RUN = "('starting','joined','unknown')";
const hashClaim = (claim) => createHash("sha256").update(String(claim)).digest();
const refuse = (status, code, message) => fail(status, message, { code });
// A started CLI gets the user's environment minus Council's own bridge secrets.
const childEnvironment = () => Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(COUNCIL|CONVERSO)_BINDING$/i.test(key)));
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
    this.verified = verifiedVersions;
    this.tools = async () => ({ executable: null }); // server.js wires the engine catalog
    this.helpCache = new Map();
    this.inFlight = new Map();
    const columns = new Set(channels.all("PRAGMA table_info(channel_seat_runs)").map((column) => column.name));
    for (const [name, type] of [["requestId", "TEXT"], ["launchMode", "TEXT"], ["requestedNativeId", "TEXT"], ["reason", "TEXT"],
      ["claimHash", "TEXT"], ["claimExpiresAt", "INTEGER"], ["readyAt", "INTEGER"], ["mode", "TEXT"], ["tool", "TEXT"]])
      if (!columns.has(name)) channels.db.exec(`ALTER TABLE channel_seat_runs ADD COLUMN ${name} ${type}`);
    channels.db.exec(`CREATE TABLE IF NOT EXISTS channel_start_requests(channelId TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      requestId TEXT NOT NULL,seatIds TEXT NOT NULL,results TEXT NOT NULL,PRIMARY KEY(channelId,requestId))`);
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
  async reserve(channelId, seatId, { requestId, startId = randomUUID(), launchMode = "fresh", requestedNativeId = null, cliVersion = null, mode = "manual", tool = null, reason = null } = {}) {
    const c = this.channels, claim = randomBytes(32).toString("hex");
    c.atomic(() => {
      const ch = c.writable(channelId);
      if (ch.stoppingAt != null || ch.stoppedAt != null) refuse(409, "use_continue", "The project is stopping or stopped: use Continue");
      const seat = c.seats.get(channelId, seatId), periodId = c.periods.currentId(channelId);
      if (seat.retiredAt != null) refuse(409, "retired_seat", "This seat was removed");
      if (seat.agentId || this.liveRun(seatId)) refuse(409, "already_running", `${seat.name} is already starting or running`);
      c.run(`INSERT INTO channel_seat_runs(id,seatId,periodId,agentId,state,cliVersion,requestId,launchMode,requestedNativeId,claimHash,claimExpiresAt,mode,tool,reason)
        VALUES(?,?,?,NULL,'starting',?,?,?,?,?,?,?,?,?)`, startId, seatId, periodId, cliVersion, string(requestId, "requestId", 100),
        launchMode, requestedNativeId, hashClaim(claim).toString("hex"), c.now() + CLAIM_WINDOW, mode, tool ?? seat.engine, reason);
      // Section 1: a started seat records how it's hosted; invited seats keep theirs.
      if (seat.hostKind === "planned" || seat.hostKind === "terminal" || seat.hostKind === "manual")
        c.run("UPDATE channel_seats SET hostKind=? WHERE id=?", mode, seatId);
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
        refuse(409, "not_renewable", "This start can't be renewed: it already joined, ended or belongs to an earlier period");
      c.run("UPDATE channel_seat_runs SET claimHash=?,claimExpiresAt=? WHERE id=?", hashClaim(claim).toString("hex"), c.now() + CLAIM_WINDOW, run.id);
    });
    return { startId, joinFile: await this.writeJoinFile(channelId, { id: startId, seatId }, claim) };
  }
  // Called inside channels.join's transaction, before the member exists.
  check(channelId, seatId, input) {
    const c = this.channels, seat = c.seats.get(channelId, seatId);
    const run = c.get("SELECT * FROM channel_seat_runs WHERE id=? AND seatId=?", string(input.startId, "startId", 100), seatId);
    if (!run) refuse(409, "claim_invalid", "This join file belongs to another seat or start");
    const offered = hashClaim(string(input.claim, "claim", 200)), stored = run.claimHash ? Buffer.from(run.claimHash, "hex") : null;
    if (run.state !== "starting" || run.agentId || !stored) refuse(409, "claim_used", "This join link was already used or the start ended");
    if (!timingSafeEqual(offered, stored)) refuse(403, "claim_invalid", "Invalid join claim");
    if (run.periodId !== c.periods.currentId(channelId)) refuse(409, "earlier_period", "This start belongs to an earlier work period");
    if (run.claimExpiresAt <= c.now())
      fail(410, `This join link expired${run.cliVersion ? ` (${seat.engine} ${run.cliVersion})` : ""}. Ask the Human to press Renew on ${seat.name}, then run the same command again.`, { code: "claim_expired" });
    if (seat.retiredAt != null || seat.agentId) refuse(409, "seat_taken", `${seat.name} is no longer free to join`);
    if (channelNamePlatform(input.engine) !== channelNamePlatform(seat.engine))
      refuse(409, "wrong_engine", `${seat.name} is a ${seat.engine} seat; this session reported ${input.engine}`);
    if (!sameDirectory(input.actualCwd, seat.cwd)) refuse(409, "wrong_folder", `${seat.name} works in ${seat.cwd}; this session is in another folder`);
    return { seat, run };
  }
  // Bind the new member to the seat at a fresh grant version and mark the run joined.
  bind(channelId, agent, { seat, run }, input) {
    const c = this.channels;
    const version = c.get("SELECT COALESCE(MAX(grantVersion),0)+1 AS version FROM channel_period_bindings WHERE seatId=?", seat.id).version;
    c.run("INSERT INTO channel_period_bindings VALUES(?,?,?,?,NULL)", run.periodId, seat.id, agent.id, version);
    c.run(`UPDATE channel_seat_runs SET agentId=?,state='joined',actualCwd=?,nativeSessionId=?,lastVerifiedAt=?,claimHash=NULL,claimExpiresAt=NULL WHERE id=?`,
      agent.id, input.actualCwd, agent.sessionName || null, c.now(), run.id);
    // Section 7: the host keeps a native ID only once a claim confirms the one Council chose.
    if (run.processStatus === "running" && run.requestedNativeId && agent.sessionName === run.requestedNativeId)
      c.terminalHost?.confirm(channelId, seat.id, run.id, agent.sessionName);
  }
  ready(agentId) {
    this.channels.run("UPDATE channel_seat_runs SET readyAt=? WHERE agentId=? AND state='joined' AND readyAt IS NULL AND requestId IS NOT NULL",
      this.channels.now(), agentId);
  }
  // POST seats/start (section 3). Each seat succeeds or fails alone; nothing is substituted.
  async start(channelId, { requestId, seatIds }) {
    const c = this.channels;
    requestId = string(requestId, "requestId", 100);
    if (!Array.isArray(seatIds) || !seatIds.length || seatIds.length > 50 || !seatIds.every((id) => typeof id === "string"))
      fail(400, "seatIds must list 1 to 50 seats");
    const asked = [...new Set(seatIds)].sort().join(), key = channelId + "\n" + requestId;
    const prior = c.get("SELECT seatIds,results FROM channel_start_requests WHERE channelId=? AND requestId=?", channelId, requestId);
    const running = this.inFlight.get(key);
    if ((prior ?? running) && (prior ?? running).seatIds !== asked) refuse(409, "different_request", "This request ID was already used for other seats");
    if (prior) return { requestId, results: JSON.parse(prior.results) };
    if (running) return running.promise;
    const ch = c.writable(channelId);
    if (ch.stoppingAt != null || ch.stoppedAt != null) refuse(409, "use_continue", "The project is stopping or stopped: use Continue");
    const promise = this.startAll(channelId, requestId, seatIds, asked);
    this.inFlight.set(key, { seatIds: asked, promise });
    try { return await promise; } finally { this.inFlight.delete(key); }
  }
  async startAll(channelId, requestId, seatIds, asked) {
    const c = this.channels;
    const results = [];
    for (const seatId of new Set(seatIds)) results.push(await this.startSeat(channelId, seatId, requestId).catch((error) => {
      if (!error.status || error.status >= 500) throw error;
      return { seatId, code: error.details?.code || (error.status === 404 ? "not_found" : "not_started"), error: error.message };
    }));
    c.run("INSERT OR IGNORE INTO channel_start_requests(channelId,requestId,seatIds,results) VALUES(?,?,?,?)",
      channelId, requestId, asked, JSON.stringify(results));
    return { requestId, results };
  }
  async startSeat(channelId, seatId, requestId) {
    const c = this.channels, seat = c.seats.get(channelId, seatId);
    if (seat.retiredAt != null) refuse(409, "retired_seat", "This seat was removed");
    if (seat.hostKind === "invited" || seat.hostKind === "managed") refuse(409, "not_startable", `${seat.name} joins on its own; Council doesn't start it`);
    if (seat.agentId || this.liveRun(seatId)) refuse(409, "already_running", `${seat.name} is already starting or running`);
    const tool = await this.tools(seat.engine, seat);
    if (!tool?.executable) refuse(409, "not_installed", `${engineNames[seat.engine] || seat.engine} is not installed on this computer`);
    const model = !seat.model ? null : !tool.models?.length ? { resolvedModel: seat.model }
      : tool.models.find((m) => m.id === seat.model || m.model === seat.model) ?? null;
    if (seat.model && !model) refuse(409, "unknown_model", `Model ${seat.model} is not offered by ${seat.engine} here; pick another model`);
    const startId = randomUUID(), joinFile = this.joinFile(startId);
    const prompt = this.prompt(channelId, seat, joinFile);
    const helpText = this.verified[seat.engine]?.baseline ? await this.help(tool) : "";
    const plan = launchPlan({ seat, prompt, cliVersion: tool.version, helpText, executable: tool.executable, model, newSessionId: randomUUID(), verified: this.verified });
    const host = c.terminalHost, available = plan.mode === "terminal" ? host?.available?.() ?? { available: false, reason: "Council terminals aren't available" } : null;
    const mode = plan.mode === "terminal" && available.available ? "terminal" : "manual";
    const reason = mode === "manual" ? (plan.reason || `${available.reason}: start it yourself and paste the prompt`) : null;
    await this.reserve(channelId, seatId, { requestId, startId, cliVersion: tool.version ?? null, mode, tool: seat.engine, reason,
      launchMode: mode === "terminal" ? plan.launchMode : "fresh", requestedNativeId: mode === "terminal" ? plan.requestedNativeId : null });
    if (mode === "manual") return { seatId, startId, mode, reason };
    try {
      await host.start({ channelId, seatId, launchId: startId, executable: plan.executable, argv: plan.argv, cwd: plan.cwd, env: childEnvironment() });
    } catch (error) {
      c.run("UPDATE channel_seat_runs SET state='failed',reason=?,claimHash=NULL,claimExpiresAt=NULL WHERE id=?", String(error.message).slice(0, 500), startId);
      await this.consumed(startId);
      return { seatId, startId, code: "start_failed", error: error.message };
    }
    return { seatId, startId, mode, testedOn: plan.testedOn, version: tool.version ?? null };
  }
  prompt(channelId, seat, joinFile) {
    const ch = this.channels.channel(channelId);
    return firstPrompt({ seat, channelTitle: ch.title, joinFile, command: channelRequestCommand(), suggestTeam: false });
  }
  // Help text proves flags exist; it's read once per executable and version.
  help(tool) {
    const key = `${tool.executable.path || tool.executable.command}@${tool.version}`;
    if (!this.helpCache.has(key)) this.helpCache.set(key, (tool.help ? tool.help() : new Promise((resolve) => {
      execFile(tool.executable.command, [...tool.executable.args, "--help"], { timeout: 15000, maxBuffer: 1 << 20, windowsHide: true },
        (error, stdout, stderr) => resolve(error ? "" : `${stdout}\n${stderr}`));
    })).catch(() => ""));
    return this.helpCache.get(key);
  }
  // GET seats/:seat/start-command: what a paste-a-command seat shows. No secret.
  startCommand(channelId, seatId) {
    const c = this.channels, seat = c.seats.get(channelId, seatId), run = this.liveRun(seatId);
    if (!run || run.state !== "starting" || run.agentId || !run.requestId) refuse(409, "not_started", `${seat.name} has no start waiting to join`);
    const joinFile = this.joinFile(run.id);
    return { startId: run.id, tool: seat.engine, folder: seat.cwd, model: seat.model || "", effort: seat.effort || "",
      command: seat.engine, prompt: this.prompt(channelId, seat, joinFile), joinFile, reason: run.reason };
  }
  // The snapshot's seat.run (Panel interface): the latest Council start, or null.
  runView(seatId) {
    const r = this.channels.get("SELECT * FROM channel_seat_runs WHERE seatId=? AND requestId IS NOT NULL ORDER BY rowid DESC LIMIT 1", seatId);
    if (!r) return null;
    return { startId: r.id, mode: r.mode, state: r.state, expired: r.state === "starting" && !r.agentId && r.claimExpiresAt != null && r.claimExpiresAt <= this.channels.now(),
      claimExpiresAt: r.claimExpiresAt, readyAt: r.readyAt, reason: r.reason, tool: r.tool, version: r.cliVersion, launchMode: r.launchMode };
  }
  // The host asks before forwarding keystrokes. A run reserved in the current work
  // period takes input, including one a Continue attempt started, so the Human can
  // answer first-run login and trust prompts while the channel continues.
  inputAllowed(channelId, seatId, launchId) {
    const c = this.channels, periodId = c.periods.currentId(channelId);
    return !!periodId && !!c.get(`SELECT 1 FROM channel_seat_runs WHERE id=? AND seatId=? AND periodId=? AND state IN ('starting','joined')`, launchId, seatId, periodId);
  }
  // terminalHost "exit": a confirmed exit closes the run and the member leaves, so the
  // seat is free to start again; an unknown exit waits for reconciliation.
  exited({ channelId, seatId, launchId, status }) {
    const c = this.channels, run = c.get("SELECT * FROM channel_seat_runs WHERE id=? AND seatId=?", launchId, seatId);
    if (!run || !["starting", "joined", "unknown"].includes(run.state)) return;
    if (status === "unknown") { c.run("UPDATE channel_seat_runs SET state='unknown' WHERE id=?", launchId); return; }
    if (status !== "exited") return;
    const member = run.agentId ? c.get("SELECT id FROM agents WHERE id=? AND leftAt IS NULL", run.agentId) : null;
    if (member) c.leave(channelId, member.id);
    c.run("UPDATE channel_seat_runs SET state='closed',claimHash=NULL,claimExpiresAt=NULL WHERE id=?", launchId);
    void this.consumed(launchId).catch(() => {});
  }
  async consumed(startId) {
    if (/^[a-f0-9-]{36}$/i.test(startId)) await rm(this.joinFile(startId), { force: true });
  }
}
