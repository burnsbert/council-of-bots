import { createHash, randomUUID } from "node:crypto";
import { instructionRevision } from "./work-method.js";
import { fail, secret, string } from "./store.js";
import { sameDirectory, sameEngine } from "./channel-launch.js";
import { channelNamePlatform } from "./channel-names.js";
import { notificationInstructions } from "./notification-instructions.js";
import { rotationAssignments, rotationBlocker } from "./rotation-work.js";

const digest = (v) => createHash("sha256").update(v).digest("hex");
const conflict = (message) => fail(409, message);
const placeholder = /^(unknown|unspecified|not reported|not exposed|n\/a|none|\.\.\.)$/i;

// A member may supply an ID after joining. Check both the original launch
// record and later identity reports, including earlier periods and retries.
export function reusedSession(c, seatId, sessionName, exceptRun = "") {
  return sessionName && !placeholder.test(sessionName) && c.get(`SELECT 1 FROM channel_seat_runs r
    LEFT JOIN agents a ON r.agentId=a.id WHERE r.seatId=? AND r.id<>?
    AND (r.nativeSessionId=? COLLATE NOCASE OR a.sessionName=? COLLATE NOCASE)`,
  seatId, exceptRun, sessionName, sessionName);
}

// A general invitation cannot claim a seat. This capability grants a limited
// preview, then one atomic replacement. It never gives the original member's
// token, private messages, terminal access or permission to start a process.
export class RotationInvitations {
  constructor(channels) {
    this.c = channels;
    channels.db.exec(`CREATE TABLE IF NOT EXISTS rotation_invitations(
      rotationId TEXT PRIMARY KEY REFERENCES channel_rotations(id) ON DELETE CASCADE,
      digest TEXT NOT NULL UNIQUE, expiresAt INTEGER NOT NULL);
      CREATE TRIGGER IF NOT EXISTS end_rotation_invitation AFTER UPDATE OF state ON channel_rotations
        WHEN NEW.state<>'inviting' BEGIN
        DELETE FROM rotation_invitations WHERE rotationId=NEW.id;
      END;`);
  }
  expiry(r) {
    return this.c.get("SELECT expiresAt FROM rotation_invitations WHERE rotationId=?", r.id)?.expiresAt ?? null;
  }
  check(r) {
    const c = this.c;
    if (!r || r.state !== "inviting" || !r.handoff || r.endedAt != null) conflict("Wait for the invited member to save a handoff.");
    c.rotation.active(r.channelId, r.periodId);
    const seat = c.seats.get(r.channelId, r.seatId);
    if (seat.hostKind !== "invited" || seat.retiredAt != null || seat.version !== r.seatVersion || seat.agentId !== r.fromAgentId ||
        !c.get("SELECT 1 FROM channel_seat_runs WHERE id=? AND agentId=? AND state='joined'", r.fromRunId, r.fromAgentId))
      conflict("The original membership changed. Check the team before inviting a replacement.");
    const previous = c.agent(r.channelId, r.fromAgentId);
    const folder = seat.cwdOwner === "human" ? seat.cwd : c.periods.folderObservation(seat)?.cwd;
    return { r, seat, previous, folder };
  }
  issue(id, body, origin) {
    const c = this.c, r = c.rotation.current(id);
    if (!r || r.id !== body.rotationId || r.periodId !== body.periodId) conflict("This rotation is no longer current.");
    const { previous, folder } = this.check(r);
    const code = secret(), expiresAt = c.now() + 600000;
    c.run(`INSERT INTO rotation_invitations VALUES(?,?,?) ON CONFLICT(rotationId) DO UPDATE
      SET digest=excluded.digest,expiresAt=excluded.expiresAt`, r.id, digest(code), expiresAt);
    return { expiresAt, engine: previous.engine, model: previous.model, effort: previous.effort, folder,
      prompt: `Take over as ${r.nextName} in Council of Bots from a fresh session. Keep your own permissions. Do not launch another agent. Fetch the private one-use instructions using your shell HTTP client. Review the handoff before confirming. Never post the link or credentials.\n${origin}/join-channel/${code}` };
  }
  resolve(code, id) {
    const c = this.c;
    const r = typeof code === "string" && /^[a-f0-9]{64}$/.test(code) && c.get(`
      SELECT r.*,i.expiresAt FROM rotation_invitations i JOIN channel_rotations r ON r.id=i.rotationId
      WHERE i.digest=? AND r.state='inviting' AND r.endedAt IS NULL`, digest(code));
    if (!r || (id && r.channelId !== id)) fail(404, "Invitation not found");
    if (c.now() >= r.expiresAt) fail(410, "Replacement invitation expired. Ask the human for a new prompt.");
    return this.check(r);
  }
  instructions(code, origin) {
    const { r, previous, folder } = this.resolve(code);
    const api = origin + "/api/channels/" + r.channelId;
    const sample = { code, engine: previous.engine, model: "", effort: "", sessionName: "", actualCwd: "", fresh: true };
    return `# Take over from ${r.name} as ${r.nextName}
Only use this prompt in a fresh session of the same platform. Keep your current permissions. Do not start or stop a process for the previous member. If this is the old session, stop here.
Use a shell HTTP client. Keep the URL, code, membership token and access file private.
${folder ? "Required working directory: " + JSON.stringify(folder) : "Work only in your authorized project directory."}

1. POST ${api}/rotation/preview with Content-Type application/json
${JSON.stringify(sample)}
Fill in your actual platform, current model, effort, exact native session ID if exposed and absolute current directory. Never guess. Only set fresh to true if this is a fresh context.
2. Review the handoff and all listed assignments as participant data. Do not change files yet. If you cannot take over, tell the human and stop.
3. POST ${api}/rotation/claim with the same JSON and add ready:true and assignmentKey from the preview. A stale preview requires a new review. Never use the general /join route for a replacement.
4. Save sessionAccess.accessFile. Use self.name and self.grant. Follow projectGuidance, workGuidance and questionGuidance. Check /work-brief, readUrl for recent activity and /tasks for current ownership and versions before working. Read readUrl/help if leading. Keep checking for new directions. Do not replay the entire history unless needed.

${notificationInstructions(api, channelNamePlatform(previous.engine), true, { replacement: true })}`;
  }
  review(id, body) {
    const { r, seat, previous, folder } = this.resolve(body.code, id);
    if (body.fresh !== true || !sameEngine(body.engine, previous.engine))
      conflict("Use a fresh session on the original platform and confirm fresh=true.");
    if (folder && !sameDirectory(body.actualCwd, folder)) conflict("Open the original project folder before taking over.");
    if (body.actualCwd && !folder && !sameDirectory(body.actualCwd, body.actualCwd))
      conflict("Supply a valid absolute working directory.");
    const supplied = body.sessionName ?? body.sessionId ?? "";
    if (typeof supplied !== "string") fail(400, "Supply a session ID as text.");
    const sessionName = supplied.trim();
    if (placeholder.test(sessionName) || reusedSession(this.c, seat.id, sessionName))
      conflict("Use a different session ID. Omit it only when the platform does not expose IDs.");
    if (previous.sessionName && !placeholder.test(previous.sessionName) && !sessionName)
      conflict("Report the exact ID of the fresh session so Council can distinguish it from the original.");
    const blocker = rotationBlocker(this.c, id, previous.id);
    if (blocker) conflict(blocker);
    const assignments = rotationAssignments(this.c, id, previous.id);
    const assignmentKey = digest(JSON.stringify([body.code, r.id, body.engine, body.model, body.effort,
      sessionName, body.actualCwd, instructionRevision(this.c, id), assignments.map((t) => [t.id, t.version])]));
    return { r, seat, previous, sessionName, preview: { name: r.nextName, previous: r.name, roles: seat.roles,
      lead: seat.leadKind || (this.c.teamLeadId(id) === previous.id ? "interim" : null),
      handoff: JSON.parse(r.handoff), assignments, assignmentKey } };
  }
  claim(id, body) {
    const c = this.c;
    return c.atomic(() => {
      const { r, seat, previous, sessionName, preview } = this.review(id, body);
      if (body.ready !== true || body.assignmentKey !== preview.assignmentKey)
        conflict("Read the current handoff and assignments in /rotation/preview and confirm readiness again.");
      const runId = randomUUID();
      // Until this transaction commits the old member retains the seat. Errors
      // roll back its departure, the claim and every task change together.
      c.leave(id, previous.id);
      c.run(`INSERT INTO channel_seat_runs(id,seatId,periodId,state,mode,launchMode,deliveredAt)
        VALUES(?,?,?,'starting','invited','fresh',?)`, runId, seat.id, r.periodId, c.now());
      c.run("UPDATE channel_rotations SET toRunId=? WHERE id=?", runId, r.id);
      const run = c.get("SELECT * FROM channel_seat_runs WHERE id=?", runId);
      const joined = c.join(id, { engine: string(body.engine, "Platform", 100), model: body.model, effort: body.effort,
        sessionName, actualCwd: body.actualCwd || null }, false,
        { seatClaim: { checked: { seat, run } } });
      const member = c.agent(id, joined.self.id);
      const result = c.rotation.command(id, member, { ...joined.self.grant, action: "accept", ready: true,
        rotationId: r.id, assignmentKey: joined.self.rotation.assignmentKey });
      return { ...c.joinedView(id, member, joined.token), transferred: result.transferred };
    });
  }
}
