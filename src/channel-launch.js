import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { execFile } from "node:child_process";
import { channelRequestCommand, protectSecret } from "./channel-access.js";
import { backgroundPlan, backgroundVerified, joinPrompt, launchPlan, launchProfiles, seatInstructions, verifiedVersions } from "./channel-launch-profiles.js";
import { channelNamePlatform } from "./channel-names.js";
import { fail, string } from "./store.js";
import { engineNames } from "./engines.js";
import { kickoffFolder, validateProfile } from "./channel-kickoff.js";

const CLAIM_WINDOW = 600000;
const LIVE_RUN = "('starting','joined','unknown')";
const hashClaim = (claim) => createHash("sha256").update(String(claim)).digest();
const refuse = (status, code, message) => fail(status, message, { code });
function activePeriod(c, channelId, expected) {
  const ch = c.writable(channelId);
  if (ch.stoppingAt != null || ch.stoppedAt != null) refuse(409, "use_continue", "The project is stopping or stopped: use Continue");
  if (ch.pausedAt != null) refuse(409, "project_paused", "This project is paused. Resume it before starting members.");
  const periodId = c.periods.currentId(channelId);
  if (!periodId || (expected && expected !== periodId)) refuse(409, "earlier_period", "This start belongs to an earlier work period");
  return periodId;
}
function checkKickoffSeat(c, seat) {
  if (seat.cwdOwner === "human" && c.get("SELECT 1 FROM channel_kickoffs WHERE channelId=?", seat.channelId))
    kickoffFolder(c.root, seat.cwd);
}
// A started CLI gets the user's environment minus Council's own bridge secrets and,
// when an agent session started Council, that session's variables: its messaging
// token, and markers that make a member run as its child. The user's own settings
// (CLAUDE_CODE_USE_BEDROCK and the like) stay.
const PRIVATE_ENV = /^((COUNCIL|CONVERSO)_BINDING|CODEX_THREAD_ID|ANTIGRAVITY_CONVERSATION_ID|CLAUDE_SESSION_ID|CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|AI_AGENT|CLAUDE_CODE_(CHILD_\w+|SESSION_\w+|MESSAGING_\w+|ENTRYPOINT|EXECPATH|STARTER_READS_FOLDER_SETTINGS))$/i;
export const childEnvironment = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([key]) => !PRIVATE_ENV.test(key)));
// Known aliases match by platform; anything else must be the same ID once
// normalized, so two different unknown engines never match.
export function sameEngine(reported, expected) {
  const id = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!id(reported) || !id(expected)) return false;
  const a = channelNamePlatform(reported), b = channelNamePlatform(expected);
  return a !== "general" || b !== "general" ? a === b : id(reported) === id(expected);
}
export const sameDirectory = (reported, expected) => {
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
    this.backgroundVerified = backgroundVerified;
    this.tools = async () => ({ executable: null }); // server.js wires the engine catalog
    this.helpCache = new Map();
    this.inFlight = new Map();
    this.kickoffs = new Map();
    this.renewing = new Map();
    // Continue's fresh-context attempts for Council-started seats start here (section 8).
    channels.on("event", (e) => {
      if (e.type !== "period.seat-outcome" || e.payload.outcome !== "checking") return;
      const attempt = this.claimAttempt(e.payload.attemptId);
      if (attempt) void this.startSeat(e.channelId, attempt.seatId, "continue:" + attempt.id, { attemptId: attempt.id })
        .then((result) => { if (result.code) throw new Error(result.error); })
        .catch((error) => {
          // The server may have closed meanwhile; the attempt then stays for the next start.
          try { if (channels.get("SELECT 1 FROM channels WHERE id=?", e.channelId)) channels.periods.failedAttempt(e.channelId, attempt.id, error.message); } catch {}
        });
    });
    const columns = new Set(channels.all("PRAGMA table_info(channel_seat_runs)").map((column) => column.name));
    for (const [name, type] of [["requestId", "TEXT"], ["launchMode", "TEXT"], ["requestedNativeId", "TEXT"], ["reason", "TEXT"],
      ["claimHash", "TEXT"], ["claimExpiresAt", "INTEGER"], ["readyAt", "INTEGER"], ["mode", "TEXT"], ["tool", "TEXT"],
      ["nextClaimHash", "TEXT"], ["deliveredAt", "INTEGER"], ["confirmedMode", "TEXT"], ["attemptId", "TEXT"], ["suggestTeam", "INTEGER"], ["instructions", "TEXT"], ["launchProfile", "TEXT"]])
      if (!columns.has(name)) channels.db.exec(`ALTER TABLE channel_seat_runs ADD COLUMN ${name} ${type}`);
    channels.db.exec(`CREATE TABLE IF NOT EXISTS channel_start_requests(channelId TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      requestId TEXT NOT NULL,seatIds TEXT NOT NULL,results TEXT NOT NULL,PRIMARY KEY(channelId,requestId));
      CREATE TABLE IF NOT EXISTS channel_kickoffs(requestId TEXT PRIMARY KEY, fingerprint TEXT NOT NULL,
      channelId TEXT UNIQUE NOT NULL REFERENCES channels(id) ON DELETE CASCADE)`);
    // A crash between reservation and handing the run to a host leaves no
    // terminal to close. Both hosts record 'starting' before any spawn.
    // Only abandon requests that provably never reached either host.
    if (columns.has("processStatus")) channels.run(`UPDATE channel_seat_runs SET state='failed',
      reason='Start interrupted before launch. Start this member again.',claimHash=NULL,nextClaimHash=NULL,claimExpiresAt=NULL
      WHERE mode IN ('terminal','claude_bg') AND state='starting' AND processStatus IS NULL AND agentId IS NULL`);
  }
  joinFile(startId) { return join(this.pending, startId + ".json"); }
  // A run from an earlier work period is live only while the host still has its process.
  // A paste-a-command start nobody has used yet holds nothing: a new Start replaces it.
  static replaceable(run) { return !!run && run.mode === "manual" && run.state === "starting" && !run.agentId; }
  liveRun(seatId) {
    const c = this.channels, seat = c.get("SELECT channelId FROM channel_seats WHERE id=?", seatId);
    return c.get(`SELECT * FROM channel_seat_runs WHERE seatId=? AND state IN ${LIVE_RUN}
      AND (periodId IS ? OR processStatus IN ('starting','running','closing','unknown')) ORDER BY rowid DESC LIMIT 1`,
      seatId, seat ? c.periods.currentId(seat.channelId) : null);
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
  async reserve(channelId, seatId, { requestId, startId = randomUUID(), launchMode = "fresh", requestedNativeId = null, cliVersion = null, mode = "manual", tool = null, reason = null, attemptId = null, suggestTeam = false, instructions = null, periodId: expectedPeriod, seatVersion } = {}) {
    const c = this.channels, claim = randomBytes(32).toString("hex");
    let replaced = null;
    c.atomic(() => {
      const periodId = activePeriod(c, channelId, expectedPeriod);
      c.rotation.guardStart(channelId, seatId, startId);
      const seat = c.seats.get(channelId, seatId);
      if (seatVersion != null && seatVersion !== seat.version) refuse(409, "stale_seat", "The seat changed during setup. Review it before starting.");
      if (seat.retiredAt != null) refuse(409, "retired_seat", "This seat was removed");
      const live = seat.agentId ? null : this.liveRun(seatId);
      // Replacing it stops its prompt working, so a closed dialog or a wrong choice never strands the seat.
      if (ChannelLaunch.replaceable(live)) {
        c.run("UPDATE channel_seat_runs SET state='failed',reason='Replaced by a new start',claimHash=NULL WHERE id=?", live.id);
        replaced = live.id;
      } else if (seat.agentId || live) refuse(409, "already_running", `${seat.name} is already starting or running`);
      // The seat's earlier member, cut off by a Stop, leaves now, before a new process
      // exists: the new member takes its name, and the terminal host closes nothing live.
      for (const { agentId } of c.all(`SELECT DISTINCT b.agentId FROM channel_period_bindings b JOIN agents a ON a.id=b.agentId
        WHERE b.seatId=? AND b.revokedAt IS NOT NULL AND a.leftAt IS NULL
        AND NOT EXISTS (SELECT 1 FROM channel_period_bindings live WHERE live.agentId=b.agentId AND live.revokedAt IS NULL)`, seatId))
        c.leave(channelId, agentId);
      // A Continue attempt this start answers waits for the claim (section 8). Start
      // pressed on a seat with an open attempt answers that attempt rather than stranding it.
      attemptId ??= c.get("SELECT id FROM channel_reconnects WHERE seatId=? AND periodId=? AND superseded=0 AND outcome<>'confirmed'", seatId, periodId)?.id ?? null;
      if (attemptId) {
        const changed = c.run(`UPDATE channel_reconnects SET outcome='checking',plan='fresh_context',reason=?,expiresAt=MAX(expiresAt,?)
          WHERE id=? AND seatId=? AND periodId=? AND superseded=0`, "Started by Council; waiting for it to join", c.now() + CLAIM_WINDOW, attemptId, seatId, periodId);
        if (!changed.changes) refuse(409, "attempt_not_current", "This Continue attempt is no longer current");
      }
      c.run(`INSERT INTO channel_seat_runs(id,seatId,periodId,agentId,state,cliVersion,requestId,launchMode,requestedNativeId,claimHash,claimExpiresAt,mode,tool,reason,attemptId,suggestTeam,instructions)
        VALUES(?,?,?,NULL,'starting',?,?,?,?,?,?,?,?,?,?,?,?)`, startId, seatId, periodId, cliVersion, string(requestId, "requestId", 100),
        launchMode, requestedNativeId, hashClaim(claim).toString("hex"), c.now() + CLAIM_WINDOW, mode, tool ?? seat.engine, reason, attemptId, suggestTeam ? 1 : 0, instructions);
      // A later edit to this seat must not change the runtime or folder of an automatic replacement.
      c.run(`UPDATE channel_seat_runs SET launchProfile=(SELECT json_array(engine,model,effort,requestedCwd)
        FROM channel_seats WHERE id=?) WHERE id=?`, seatId, startId);
      // Section 1: a started seat records how it's hosted; invited seats keep theirs.
      if (["planned", "terminal", "manual", "claude_bg"].includes(seat.hostKind))
        c.run("UPDATE channel_seats SET hostKind=? WHERE id=?", mode, seatId);
    });
    if (replaced) await rm(this.joinFile(replaced), { force: true });
    try {
      return { startId, joinFile: await this.writeJoinFile(channelId, { id: startId, seatId }, claim) };
    } catch (error) {
      c.run("UPDATE channel_seat_runs SET state='failed',reason=?,claimHash=NULL WHERE id=?", "Could not write the join file", startId);
      throw error;
    }
  }
  // A lapsed claim gets a fresh secret in the same file, for the same run and process.
  // Renewals of one run are serialized. The new hash waits beside the current one
  // until its file is on disk, so the file always matches a live claim and a failed
  // write leaves the previous claim usable.
  renew(channelId, seatId, startId) {
    const key = string(startId, "startId", 100);
    const previous = this.renewing.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(() => this.renewOnce(channelId, seatId, key));
    this.renewing.set(key, next);
    const forget = () => { if (this.renewing.get(key) === next) this.renewing.delete(key); };
    next.then(forget, forget);
    return next;
  }
  async renewOnce(channelId, seatId, startId) {
    const c = this.channels, claim = randomBytes(32).toString("hex"), pending = hashClaim(claim).toString("hex");
    c.atomic(() => {
      c.writable(channelId);
      const run = c.get("SELECT * FROM channel_seat_runs WHERE id=? AND seatId=?", startId, seatId);
      if (!run || run.state !== "starting" || run.agentId || run.periodId !== c.periods.currentId(channelId))
        refuse(409, "not_renewable", "This start can't be renewed: it already joined, ended or belongs to an earlier period");
      c.run("UPDATE channel_seat_runs SET nextClaimHash=?,claimExpiresAt=? WHERE id=?", pending, c.now() + CLAIM_WINDOW, run.id);
    });
    let joinFile;
    try {
      joinFile = await this.writeJoinFile(channelId, { id: startId, seatId }, claim);
    } catch (error) {
      c.run("UPDATE channel_seat_runs SET nextClaimHash=NULL WHERE id=? AND nextClaimHash=?", startId, pending);
      throw error;
    }
    c.run("UPDATE channel_seat_runs SET claimHash=nextClaimHash,nextClaimHash=NULL WHERE id=? AND nextClaimHash=?", startId, pending);
    return { startId, joinFile };
  }
  // Called inside the claim's transaction, before any member exists. A claim whose
  // member joined but whose access file wasn't saved may be presented again.
  check(channelId, seatId, input) {
    const c = this.channels, seat = c.seats.get(channelId, seatId);
    const run = c.get("SELECT * FROM channel_seat_runs WHERE id=? AND seatId=?", string(input.startId, "startId", 100), seatId);
    if (!run) refuse(409, "claim_invalid", "This join file belongs to another seat or start");
    const offered = hashClaim(string(input.claim, "claim", 200));
    const live = [run.claimHash, run.nextClaimHash].filter(Boolean).map((h) => Buffer.from(h, "hex"));
    if (!live.length) refuse(409, "claim_used", "This join link was already used or the start ended");
    if (!live.some((stored) => timingSafeEqual(offered, stored))) refuse(403, "claim_invalid", "Invalid join claim");
    if (run.periodId !== c.periods.currentId(channelId)) refuse(409, "earlier_period", "This start belongs to an earlier work period");
    if (run.claimExpiresAt <= c.now())
      refuse(410, "claim_expired", `This join link expired${run.cliVersion ? ` (${seat.engine} ${run.cliVersion})` : ""}. Ask the Human to press Renew on ${seat.name}, then run the same command again.`);
    if (!sameEngine(input.engine, seat.engine))
      refuse(409, "wrong_engine", `${seat.name} is a ${seat.engine} seat; this session reported ${input.engine}`);
    if (!sameDirectory(input.actualCwd, seat.cwd)) refuse(409, "wrong_folder", `${seat.name} works in ${seat.cwd}; this session is in another folder`);
    const redeliver = run.state === "joined" && run.agentId && run.deliveredAt == null && seat.agentId === run.agentId;
    if (redeliver) return { seat, run, redeliver: true };
    if (run.state !== "starting" || run.agentId) refuse(409, "claim_used", "This join link was already used or the start ended");
    if (c.channel(channelId).pausedAt != null)
      refuse(409, "project_paused", "This project is paused. Wait for the Human to resume it, then run this same join command again.");
    checkKickoffSeat(c, seat);
    if (seat.retiredAt != null || seat.agentId) refuse(409, "seat_taken", `${seat.name} is no longer free to join`);
    return { seat, run };
  }
  // The claim route's transaction: join (or, for an undelivered claim, the same
  // member with a new token). The claim stays live until delivered() runs.
  claim(channelId, seatId, input) {
    const c = this.channels;
    return c.atomic(() => {
      const checked = this.check(channelId, seatId, input);
      if (!checked.redeliver) {
        // Council generated this UUID and passed it to Claude via --session-id.
        // A requested resume ID, in contrast, is never evidence that resume worked.
        const { run } = checked;
        const chosen = run.tool === "claude" && run.launchMode === "fresh" &&
          ["terminal", "claude_bg"].includes(run.mode) ? run.requestedNativeId : null;
        const supplied = [input.sessionName, input.sessionId].find(value =>
          value != null && (typeof value !== "string" || value.trim()));
        const sessionName = supplied ?? chosen ?? "";
        const joined = c.join(channelId, { ...input, sessionName }, false, { seatClaim: { seatId, checked } });
        // A member returning through Continue gets the catch-up with its join.
        const catchUp = checked.run.attemptId ? c.periods.catchUp(channelId, c.agent(channelId, joined.self.id), checked.run.periodId) : undefined;
        return { runId: checked.run.id, ...joined, ...(catchUp ? { catchUp } : {}) };
      }
      const member = c.agent(channelId, checked.run.agentId);
      return { runId: checked.run.id, ...c.joinedView(channelId, member, c.reissueToken(channelId, member.id)) };
    });
  }
  delivered(runId) {
    this.channels.run("UPDATE channel_seat_runs SET deliveredAt=?,claimHash=NULL,nextClaimHash=NULL,claimExpiresAt=NULL WHERE id=?", this.channels.now(), runId);
  }
  // Bind the new member to the seat at a fresh grant version and mark the run joined.
  bind(channelId, agent, { seat, run }, input) {
    const c = this.channels;
    const version = c.get("SELECT COALESCE(MAX(grantVersion),0)+1 AS version FROM channel_period_bindings WHERE seatId=?", seat.id).version;
    // Keep the roster, the joined event and the original seat prompt in sync.
    if (seat.roles.length) {
      agent.roles = JSON.stringify(seat.roles);
      c.run("UPDATE agents SET roles=? WHERE id=?", agent.roles, agent.id);
    }
    // The reported native ID is compared with the one Council asked for: an exact
    // resume is recorded only when they match; otherwise it is a fresh context.
    const matched = !!run.requestedNativeId && agent.sessionName === run.requestedNativeId;
    const confirmedMode = run.launchMode === "resume" ? (matched ? "resume" : "fresh_context") : "fresh";
    agent.sessionNumber = c.rotation.numberFor(seat, confirmedMode === "resume");
    if (confirmedMode === "fresh_context" && agent.sessionNumber > 1 && run.instructions) {
      const fresh = c.rotation.launchIdentity(seat);
      c.run("UPDATE channel_seat_runs SET instructions=? WHERE id=?",
        run.instructions.replace(/^You are [^,]+,/, `You are ${fresh.name},`), run.id);
    }
    c.run("UPDATE agents SET sessionNumber=? WHERE id=?", agent.sessionNumber, agent.id);
    c.run("INSERT INTO channel_period_bindings VALUES(?,?,?,?,NULL)", run.periodId, seat.id, agent.id, version);
    c.run(`UPDATE channel_seat_runs SET agentId=?,state='joined',actualCwd=?,nativeSessionId=?,lastVerifiedAt=?,confirmedMode=? WHERE id=?`,
      agent.id, input.actualCwd, agent.sessionName || null, c.now(), confirmedMode, run.id);
    if (run.attemptId) {
      const mode = confirmedMode === "resume" ? "resume" : "fresh_context";
      const settled = c.run(`UPDATE channel_reconnects SET outcome='confirmed',confirmedMode=?,reason=? WHERE id=? AND superseded=0`, mode,
        mode === "resume" ? "Started by Council and resumed its earlier session" : "Started by Council with a fresh context and the catch-up", run.attemptId).changes;
      // The same event a confirmed reconnect sends, so the Continue view and listeners see it.
      if (settled) c.event(channelId, "period.seat-outcome", { periodId: run.periodId, seatId: seat.id, attemptId: run.attemptId, outcome: "confirmed", confirmedMode: mode, folderRecorded: false }, null, agent.id);
    }
    // Section 7: the host keeps a native ID only once a claim confirms the one Council chose.
    if (run.processStatus === "running" && matched)
      c.terminalHost?.confirm(channelId, seat.id, run.id, agent.sessionName);
  }
  ready(agentId) {
    this.channels.run("UPDATE channel_seat_runs SET readyAt=? WHERE agentId=? AND state='joined' AND readyAt IS NULL AND requestId IS NOT NULL",
      this.channels.now(), agentId);
  }
  claimAttempt(attemptId) {
    const c = this.channels;
    return c.atomic(() => {
      const row = c.get(`SELECT r.* FROM channel_reconnects r JOIN channel_seats s ON s.id=r.seatId
        WHERE r.id=? AND r.plan='fresh_context' AND r.outcome='checking' AND r.launchClaimed=0 AND r.superseded=0
        AND s.hostKind IN ('terminal','manual','planned','claude_bg')`, attemptId);
      if (row) c.run("UPDATE channel_reconnects SET launchClaimed=1 WHERE id=?", row.id);
      return row ?? null;
    });
  }
  // POST seats/start (section 3). Each seat succeeds or fails alone; nothing is substituted.
  async start(channelId, { requestId, seatIds, suggestTeam = false }, { leadFirst = false } = {}) {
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
    const periodId = activePeriod(c, channelId);
    const promise = this.startAll(channelId, requestId, seatIds, asked, suggestTeam === true, periodId, leadFirst);
    this.inFlight.set(key, { seatIds: asked, promise });
    try { return await promise; } finally { this.inFlight.delete(key); }
  }
  async startAll(channelId, requestId, seatIds, asked, suggestTeam, periodId, leadFirst) {
    const c = this.channels;
    const results = [];
    for (const seatId of new Set(seatIds)) {
      if (leadFirst && (results[0]?.code || results[0]?.mode === "manual")) {
        results.push({ seatId, code: "lead_failed", error: "Saved for later. Start the orchestrator first." });
        continue;
      }
      results.push(await this.startSeat(channelId, seatId, requestId, { suggestTeam, periodId }).catch((error) => {
        if (!error.status || error.status >= 500) throw error;
        return { seatId, code: error.details?.code || (error.status === 404 ? "not_found" : "not_started"), error: error.message };
      }));
    }
    c.run("INSERT OR IGNORE INTO channel_start_requests(channelId,requestId,seatIds,results) VALUES(?,?,?,?)",
      channelId, requestId, asked, JSON.stringify(results));
    return { requestId, results };
  }
  // Start's checks and plan, shared with the preview; reserves nothing.
  async planSeat(channelId, seatId, { attemptId = null, suggestTeam = false, startId = randomUUID(), replacing = null } = {}) {
    const c = this.channels, seat = c.seats.get(channelId, seatId);
    if (seat.retiredAt != null) refuse(409, "retired_seat", "This seat was removed");
    if (seat.hostKind === "invited" || seat.hostKind === "managed") refuse(409, "not_startable", `${seat.name} joins on its own; Council doesn't start it`);
    checkKickoffSeat(c, seat);
    const live = seat.agentId ? null : this.liveRun(seatId);
    if ((seat.agentId && seat.agentId !== replacing) || (live && !ChannelLaunch.replaceable(live))) refuse(409, "already_running", `${seat.name} is already starting or running`);
    const tool = await this.tools(seat.engine, seat);
    if (!tool?.executable) refuse(409, "not_installed", `${engineNames[seat.engine] || seat.engine} is not installed on this computer`);
    if (c.get("SELECT 1 FROM channel_kickoffs WHERE channelId=?", channelId)) validateProfile(tool, seat);
    const model = !seat.model ? null : !tool.models?.length ? { resolvedModel: seat.model }
      : tool.models.find((m) => m.id === seat.model || m.model === seat.model) ?? null;
    if (seat.model && !model) refuse(409, "unknown_model", `Model ${seat.model} is not offered by ${seat.engine} here; pick another model`);
    const joinFile = this.joinFile(startId);
    // Section 6: only the lead seat, started on the suggestion path, is asked for a team.
    const suggest = suggestTeam && c.channel(channelId).leadSeatId === seatId;
    const prompt = this.prompt(seat, joinFile);
    const backgroundOn = seat.engine === "claude" && !!this.backgroundVerified[process.platform]?.baseline;
    const helpText = launchProfiles[seat.engine] || backgroundOn ? await this.help(tool) : "";
    // On Continue, a seat whose last run exited with a confirmed native ID may resume it (section 4).
    // A background run's own session ID is the one to resume.
    const previous = attemptId && c.get(`SELECT COALESCE(backgroundSessionId,nativeSessionId) AS nativeSessionId FROM channel_seat_runs
      WHERE seatId=? AND state='closed' AND COALESCE(backgroundSessionId,nativeSessionId) IS NOT NULL ORDER BY rowid DESC LIMIT 1`, seatId);
    const resume = previous ? { nativeSessionId: previous.nativeSessionId, prompt: this.prompt(seat, joinFile, true) } : null;
    const plan = launchPlan({ seat, prompt, cliVersion: tool.version, helpText, executable: tool.executable, model, newSessionId: randomUUID(), verified: this.verified, resume });
    const host = c.terminalHost;
    // Claude's background host, once switched on for this OS (decision 0371440b). Its
    // viewer needs the pseudo-terminal; failing any check, the seat uses a Council terminal.
    const background = backgroundOn && backgroundPlan({ seat, prompt, cliVersion: tool.version, helpText, executable: tool.executable, model,
      newSessionId: randomUUID(), verified: this.backgroundVerified, resume });
    if (background && host?.startBackground && host.available?.().available) return { seat, tool, plan: background, mode: "claude_bg", reason: null, suggest };
    const available = plan.mode === "terminal" ? host?.available?.() ?? { available: false, reason: "Council terminals aren't available" } : null;
    const mode = plan.mode === "terminal" && available.available ? "terminal" : "manual";
    const reason = mode === "manual" ? (plan.reason || `${available.reason}: start it yourself and paste the prompt`) : null;
    return { seat, tool, plan, mode, reason, suggest };
  }
  // GET seats/start-preview: where each seat would run, before anything starts.
  async preview(channelId, seatIds) {
    const seats = [];
    for (const seatId of new Set(seatIds)) {
      try {
        const { seat, tool, plan, mode, reason } = await this.planSeat(channelId, seatId);
        seats.push({ seatId, mode, reason, tool: seat.engine, version: tool.version ?? null, folder: seat.cwd });
      } catch (error) {
        if (!error.details?.code && error.status !== 404) throw error;
        seats.push({ seatId, code: error.details?.code ?? "not_found", error: error.message });
      }
    }
    return { seats };
  }
  async startSeat(channelId, seatId, requestId, { attemptId = null, suggestTeam = false, periodId = null, startId = randomUUID(), rotation = null } = {}) {
    const c = this.channels;
    periodId = activePeriod(c, channelId, periodId);
    const { seat, tool, plan, mode, reason, suggest } = await this.planSeat(channelId, seatId, { attemptId, suggestTeam, startId });
    if (rotation && (seat.version !== rotation.seatVersion || mode !== "terminal" || plan.launchMode !== "fresh" ||
        c.rotation.current(channelId)?.id !== rotation.id || c.rotation.stopping))
      refuse(409, "rotation_changed", "This rotation can no longer start a fresh copy of the same seat.");
    await this.reserve(channelId, seatId, { requestId, startId, attemptId, suggestTeam: suggest, instructions: this.instructions(channelId, seat, suggest, mode, plan.launchMode === "resume"), cliVersion: tool.version ?? null, mode, tool: seat.engine, reason,
      periodId, seatVersion: seat.version,
      launchMode: mode === "manual" ? "fresh" : plan.launchMode, requestedNativeId: mode === "manual" ? null : plan.requestedNativeId });
    // Writing a protected file can take seconds. Don't launch through a
    // pause, stop/continue or profile edit that arrived during that wait.
    try {
      activePeriod(c, channelId, periodId);
      if (rotation && c.rotation.stopping) refuse(409, "rotation_stopped", "Server is stopping.");
      checkKickoffSeat(c, seat);
      if (c.seats.get(channelId, seatId).version !== seat.version)
        refuse(409, "stale_seat", "The seat changed during setup. Review it before starting.");
      if (!c.get("SELECT 1 FROM channel_seat_runs WHERE id=? AND state='starting'", startId))
        refuse(409, "start_superseded", "This start is no longer current.");
    } catch (error) {
      c.run("UPDATE channel_seat_runs SET state='failed',reason=?,claimHash=NULL,nextClaimHash=NULL,claimExpiresAt=NULL WHERE id=? AND state='starting'", error.message, startId);
      await this.consumed(startId);
      throw error;
    }
    if (mode === "manual") return { seatId, startId, mode, reason };
    const host = c.terminalHost;
    if (mode === "claude_bg") {
      let record;
      try {
        record = await host.startBackground({ channelId, seatId, launchId: startId, executable: plan.executable, argv: plan.argv, cwd: plan.cwd,
          env: childEnvironment(), sessionId: plan.requestedNativeId });
      } catch (error) {
        c.run("UPDATE channel_seat_runs SET state='failed',reason=?,claimHash=NULL,claimExpiresAt=NULL WHERE id=?", String(error.message).slice(0, 500), startId);
        await this.consumed(startId);
        return { seatId, startId, code: "start_failed", error: error.message };
      }
      // A session Council can't name may still be running: Needs attention, and nothing replaces it.
      if (record?.status === "unknown") {
        c.run("UPDATE channel_seat_runs SET state='unknown',reason=? WHERE id=?", record.reason, startId);
        return { seatId, startId, code: "start_unknown", error: record.reason };
      }
      return { seatId, startId, mode, version: tool.version ?? null };
    }
    try {
      await host.start({ channelId, seatId, launchId: startId, executable: plan.executable, argv: plan.argv, cwd: plan.cwd, env: childEnvironment() });
    } catch (error) {
      c.run("UPDATE channel_seat_runs SET state='failed',reason=?,claimHash=NULL,claimExpiresAt=NULL WHERE id=?", String(error.message).slice(0, 500), startId);
      await this.consumed(startId);
      return { seatId, startId, code: "start_failed", error: error.message };
    }
    return { seatId, startId, mode, version: tool.version ?? null };
  }
  prompt(seat, joinFile, resume = false) {
    return joinPrompt({ seat: this.channels.rotation.launchIdentity(seat, resume), joinFile, command: channelRequestCommand() });
  }
  instructions(channelId, seat, suggestTeam = false, mode = "manual", resume = false) {
    return seatInstructions({ seat: this.channels.rotation.launchIdentity(seat, resume), channelTitle: this.channels.channel(channelId).title, suggestTeam, mode });
  }
  // A Council-started member's full first prompt, from its latest run (#7155).
  memberInstructions(agentId) {
    return this.channels.get("SELECT instructions FROM channel_seat_runs WHERE agentId=? AND instructions IS NOT NULL ORDER BY rowid DESC LIMIT 1", agentId)?.instructions ?? null;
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
      command: seat.engine, prompt: this.prompt(seat, joinFile), instructions: run.instructions ?? this.instructions(channelId, seat, run.suggestTeam === 1, run.mode), joinFile, reason: run.reason };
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
