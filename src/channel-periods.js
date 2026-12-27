import { randomUUID } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fail, string } from "./store.js";
import { retroFields, retroRequest } from "./channel-session-report.js";
import { projectGuidance } from "./project-guidance.js";
import { methodFor, projectMemory } from "./work-method.js";
import { holdsReservation } from "./work-control.js";
import { previousSessionsGuide, sessionTranscript } from "./session-transcripts.js";

const STOP_WINDOW = 180000,
  // Stop / With Retro: wrap-up notes plus a retrospective take longer.
  RETRO_WINDOW = 360000,
  CHECK_WINDOW = 600000;
const noteFields = ["finished", "inProgress", "nextStep", "files", "blockers"];
const text = (value, label, max = 8000) => (value == null || value === "" ? "" : string(value, label, max));
const asId = (value, label) => string(value, label, 100);
const stoppedNotice = "This work session has ended for now. Stop work and stop querying this channel. Wait for a Continue alert or a human reconnect request.";
export function sessionNotice(channel) {
  if (channel.endedAt != null) return "This work session has ended. Stop querying this channel and cancel monitoring. No reply needed.";
  if (channel.stoppedAt != null) return stoppedNotice;
  return null;
}
function sameDirectory(reported, expected) {
  if (typeof reported !== "string" || !isAbsolute(reported) || !expected) return false;
  try {
    return statSync(reported).isDirectory() && realpathSync(reported) === realpathSync(expected);
  } catch {
    return false;
  }
}

// A channel's own event IDs bound each period. Other channels share the global sequence.
export class ChannelPeriods {
  constructor(channels) {
    this.channels = channels;
    const columns = channels.all("PRAGMA table_info(channels)").map((column) => column.name);
    for (const [name, type] of [
      ["stoppingAt", "INTEGER"],
      ["stoppedAt", "INTEGER"],
      ["leadSeatId", "TEXT"],
    ])
      if (!columns.includes(name)) channels.db.exec(`ALTER TABLE channels ADD COLUMN ${name} ${type}`);
    channels.db.exec(`
      CREATE TABLE IF NOT EXISTS channel_periods(
        id TEXT PRIMARY KEY, channelId TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        startedAt INTEGER NOT NULL, endedAt INTEGER, firstEventId INTEGER, lastEventId INTEGER,
        focus TEXT NOT NULL DEFAULT '', checkpoint TEXT NOT NULL DEFAULT '', nextStep TEXT NOT NULL DEFAULT '',
        gaps TEXT NOT NULL DEFAULT '[]');
      CREATE UNIQUE INDEX IF NOT EXISTS channel_open_period ON channel_periods(channelId) WHERE endedAt IS NULL;
      CREATE TABLE IF NOT EXISTS channel_stops(
        periodId TEXT PRIMARY KEY REFERENCES channel_periods(id) ON DELETE CASCADE,
        deadlineAt INTEGER NOT NULL, closedAt INTEGER, taskCheckpoint TEXT, retro INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS channel_stop_notes(
        periodId TEXT NOT NULL REFERENCES channel_stops(periodId) ON DELETE CASCADE,
        seatId TEXT NOT NULL,agentId TEXT NOT NULL,submissionId TEXT,note TEXT,savedAt INTEGER,quietState TEXT NOT NULL DEFAULT 'unknown',
        PRIMARY KEY(periodId,seatId));
      CREATE TABLE IF NOT EXISTS channel_continues(
        periodId TEXT PRIMARY KEY REFERENCES channel_periods(id) ON DELETE CASCADE,
        predecessor TEXT NOT NULL UNIQUE REFERENCES channel_stops(periodId) ON DELETE CASCADE,
        requestId TEXT NOT NULL,selected TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS channel_reconnects(
        id TEXT PRIMARY KEY,periodId TEXT NOT NULL REFERENCES channel_continues(periodId) ON DELETE CASCADE,
        seatId TEXT NOT NULL,agentId TEXT,expectedCwd TEXT NOT NULL,nativeSessionId TEXT,
        expiresAt INTEGER NOT NULL,outcome TEXT NOT NULL,reason TEXT NOT NULL,plan TEXT NOT NULL,
        confirmedMode TEXT,superseded INTEGER NOT NULL DEFAULT 0,requestId TEXT, retryOf TEXT, launchClaimed INTEGER NOT NULL DEFAULT 0);
      CREATE UNIQUE INDEX IF NOT EXISTS channel_current_attempt ON channel_reconnects(periodId,seatId) WHERE superseded=0;
      CREATE INDEX IF NOT EXISTS channel_member_attempt ON channel_reconnects(agentId,periodId);
      CREATE TRIGGER IF NOT EXISTS channel_period_event AFTER INSERT ON channel_events BEGIN
        UPDATE channel_periods SET firstEventId=COALESCE(firstEventId,NEW.id),lastEventId=NEW.id
          WHERE channelId=NEW.channelId AND endedAt IS NULL;
      END;
    `);
    for (const [table, column, type] of [
      ["channel_stops", "taskCheckpoint", "TEXT"],
      ["channel_stops", "retro", "INTEGER NOT NULL DEFAULT 0"],
      ["channel_stop_notes", "quietState", "TEXT NOT NULL DEFAULT 'unknown'"],
      ["channel_reconnects", "launchClaimed", "INTEGER NOT NULL DEFAULT 0"],
    ]) {
      if (!channels.all(`PRAGMA table_info(${table})`).some((entry) => entry.name === column))
        channels.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  }
  open(channelId, startedAt, adoptHistory = false) {
    const id = randomUUID(),
      c = this.channels;
    const bounds =
      adoptHistory &&
      c.get("SELECT MIN(id) AS first,MAX(id) AS last FROM channel_events WHERE channelId=?", channelId);
    c.run(
      "INSERT INTO channel_periods(id,channelId,startedAt,firstEventId,lastEventId) VALUES(?,?,?,?,?)",
      id,
      channelId,
      startedAt,
      bounds?.first ?? null,
      bounds?.last ?? null,
    );
    return id;
  }
  currentId(channelId) {
    return (
      this.channels.get("SELECT id FROM channel_periods WHERE channelId=? AND endedAt IS NULL", channelId)?.id ??
      null
    );
  }
  list(channelId, activeOnly = false) {
    return this.channels
      .all(`SELECT * FROM channel_periods WHERE channelId=? ${activeOnly ? "AND endedAt IS NULL" : ""} ORDER BY startedAt DESC,rowid DESC`, channelId)
      .map((row) => ({
        ...row,
        gaps: JSON.parse(row.gaps),
        seatIds: this.channels
          .all("SELECT DISTINCT seatId FROM channel_period_bindings WHERE periodId=? ORDER BY seatId", row.id)
          .map((binding) => binding.seatId),
      }));
  }
  grant(channelId, agentId) {
    return (
      this.channels.get(
        `SELECT b.periodId,b.grantVersion FROM channel_period_bindings b
      JOIN channel_periods p ON p.id=b.periodId JOIN agents a ON a.id=b.agentId
      WHERE p.channelId=? AND p.endedAt IS NULL AND b.revokedAt IS NULL AND a.leftAt IS NULL AND a.id=?`,
        channelId,
        agentId,
      ) ?? null
    );
  }
  lastStop(id) {
    return this.channels.get(
      `SELECT s.* FROM channel_stops s JOIN channel_periods p ON p.id=s.periodId
      WHERE p.channelId=? ORDER BY p.rowid DESC LIMIT 1`,
      id,
    );
  }
  requireGrant(id, agentId, input, action) {
    const c = this.channels,
      ch = c.writable(id),
      grant = this.grant(id, agentId);
    if (ch.stoppedAt != null) fail(409, sessionNotice(ch), { code: "period_stopped" });
    if (action !== "rotation" && ch.stoppingAt == null && this.channels.rotation?.waiting(id, agentId))
      fail(409, "This session is in a handoff. Check self.rotation in /work-brief before acting.", { code: "rotation_pending" });
    const missing = input.periodId === undefined && input.grantVersion === undefined;
    const valid =
      grant &&
      (missing
        ? !this.lastStop(id)
        : input.periodId === grant.periodId && input.grantVersion === grant.grantVersion);
    if (!valid)
      fail(
        409,
        "Read self.grant in the channel snapshot. If absent, reconnect. Review the current task before submitting a new action.",
        { code: missing ? "grant_required" : "grant_stale" },
      );
    if (ch.stoppingAt != null) {
      const stop = this.lastStop(id);
      const finalTask =
        action.startsWith("tasks/") &&
        ["block", "complete"].includes(input.action) &&
        c.tasks.get(id, action.slice(6)).assigneeId === agentId;
      if (
        c.now() >= stop.deadlineAt ||
        !(
          action === "messages" ||
          (action === "checks" && input.action === "finish") ||
          /^messages\/\d+\/ack$/.test(action) ||
          action === "periods/wrap-up" ||
          finalTask
        )
      )
        fail(409, "Work period is stopping. Only final updates and wrap-up notes are accepted.");
    }
    return grant;
  }
  enabled(id, agentId, captured = null) {
    const ch = this.channels.channel(id);
    if (ch.endedAt != null || ch.archived || ch.stoppingAt != null || ch.stoppedAt != null) return false;
    const grant = this.grant(id, agentId);
    return (
      !!grant &&
      (!captured || (grant.periodId === captured.periodId && grant.grantVersion === captured.grantVersion))
    );
  }
  // Whether a member has finished its wrap-up. In a retro stop that takes at
  // least one retrospective answer, except from a Council-run member, which
  // answers in a single turn that can't be asked again.
  noteDone(stop, n) {
    if (n.savedAt == null) return false;
    if (!stop?.retro) return true;
    const note = n.note ? JSON.parse(n.note) : {};
    return retroFields.some((key) => note[key]) || !!this.channels.get("SELECT 1 FROM agents WHERE id=? AND managed=1", n.agentId);
  }
  notes(periodId) {
    return this.channels.all("SELECT * FROM channel_stop_notes WHERE periodId=? ORDER BY rowid", periodId);
  }
  // A terminal member uses the same membership protocol as an invited agent.
  // Use the actual launch for this member, even if the seat is later reused.
  quietState(note) {
    if (!this.channels.terminalHost) return note.quietState;
    const run = this.channels.get(`SELECT processStatus FROM channel_seat_runs
      WHERE seatId=? AND agentId=? AND mode IN ('terminal','claude_bg') ORDER BY rowid DESC LIMIT 1`,
      note.seatId, note.agentId);
    if (!run) return note.quietState;
    if (run.processStatus === "exited") return "closed";
    if (["starting", "running", "closing"].includes(run.processStatus)) return "still_stopping";
    return "unknown";
  }
  stopOperation(stop) {
    return {
      kind: "stop",
      phase: stop.closedAt == null ? "stopping" : "stopped",
      periodId: stop.periodId,
      deadlineAt: stop.deadlineAt,
      ...(stop.retro ? { retro: true } : {}),
      seats: this.notes(stop.periodId).map((n) => ({
        seatId: n.seatId,
        agentId: n.agentId,
        quietState: this.quietState(n),
        noteStatus: n.savedAt == null ? (stop.closedAt == null ? "waiting" : "missing")
          : stop.closedAt == null && !this.noteDone(stop, n) ? "retro_waiting" : "saved",
      })),
    };
  }
  stop(id, body, immediate = false) {
    const c = this.channels;
    return c.atomic(() => {
      const ch = c.writable(id),
        periodId = asId(body.periodId, "Period ID"),
        previous = this.lastStop(id);
      if (previous?.periodId === periodId && (ch.stoppingAt != null || ch.stoppedAt != null))
        return immediate ? this.closeStop(id, { periodId }) : this.stopOperation(previous);
      if (periodId !== this.currentId(id) || ch.stoppedAt != null)
        fail(409, "Refresh the channel before stopping this period");
      const now = c.now(), retro = !immediate && body.retro === true;
      const deadlineAt = immediate ? now : now + (retro ? RETRO_WINDOW : STOP_WINDOW);
      c.run("INSERT INTO channel_stops(periodId,deadlineAt,retro) VALUES(?,?,?)", periodId, deadlineAt, retro ? 1 : 0);
      c.run(
        `INSERT INTO channel_stop_notes(periodId,seatId,agentId,quietState)
        SELECT b.periodId,b.seatId,b.agentId,CASE WHEN a.managed=1 THEN 'still_stopping' ELSE 'externally_controlled' END
        FROM channel_period_bindings b JOIN agents a ON a.id=b.agentId WHERE b.periodId=? AND b.revokedAt IS NULL`,
        periodId,
      );
      c.run("UPDATE channels SET stoppingAt=? WHERE id=?", now, id);
      // Never enqueue a wrap-up turn for an immediate stop, even transiently.
      if (immediate) return this.closeStop(id, { periodId }, true);
      c.event(
        id,
        "period.stopping",
        {
          periodId,
          deadlineAt,
          ...(retro ? { retro: true } : {}),
          text: `Stop for now: submit final task updates and wrap-up notes before the deadline. Start no new work.${retro ? ` ${retroRequest}` : ""}`,
        },
        "human",
      );
      if (!this.notes(periodId).length) return this.closeStop(id, { periodId });
      return this.stopOperation(this.lastStop(id));
    });
  }
  wrapUp(id, agent, body) {
    const c = this.channels,
      periodId = asId(body.periodId, "Period ID"),
      submissionId = asId(body.submissionId, "Submission ID");
    return c.atomic(() => {
      c.writable(id);
      const row = c.get(
        `SELECT n.* FROM channel_stop_notes n JOIN channel_periods p ON p.id=n.periodId
        WHERE p.channelId=? AND n.periodId=? AND n.agentId=?`,
        id,
        periodId,
        agent.id,
      );
      if (!row) fail(409, "This member was not requested to wrap up in that period");
      if (row.submissionId === submissionId) return { savedAt: row.savedAt };
      this.requireGrant(id, agent.id, body, "periods/wrap-up");
      if (c.channel(id).stoppingAt == null) fail(409, "No wrap-up is in progress");
      const given = Object.fromEntries([...noteFields, ...retroFields].map((key) => [key, text(body[key], key, 4000)]));
      if (!Object.values(given).some(Boolean)) fail(400, "Include at least one wrap-up note");
      // A second save adds to the first: a field left empty keeps what was saved before.
      const before = row.note ? JSON.parse(row.note) : {};
      const note = Object.fromEntries(Object.entries(given).map(([key, value]) => [key, value || before[key] || ""]));
      const savedAt = c.now();
      c.run(
        "UPDATE channel_stop_notes SET note=?,savedAt=?,submissionId=? WHERE periodId=? AND seatId=?",
        JSON.stringify(note),
        savedAt,
        submissionId,
        periodId,
        row.seatId,
      );
      const stop = this.lastStop(id);
      if (this.notes(periodId).every((n) => this.noteDone(stop, n))) this.closeStop(id, { periodId });
      // Stop / With Retro: notes without the retrospective don't finish a member. Ask again.
      if (stop.retro && !this.noteDone(stop, { savedAt, note: JSON.stringify(note), agentId: agent.id }))
        return { savedAt, next: "Notes saved. This stop also asks for your retrospective: send wentWell, wentPoorly, councilIssues and suggestion in another wrap-up with a new submissionId. Your saved notes are kept." };
      return { savedAt };
    });
  }
  closeStop(id, body, immediate = false) {
    const c = this.channels;
    return c.atomic(() => {
      const ch = c.writable(id),
        stop = this.lastStop(id);
      if (!stop || stop.periodId !== body.periodId) fail(409, "This is not the stopping period");
      if (stop.closedAt != null) return this.stopOperation(stop);
      if (ch.stoppingAt == null || this.currentId(id) !== stop.periodId) fail(409, "This period is not stopping");
      const notes = this.notes(stop.periodId),
        checkpoint = [],
        next = [],
        gaps = [],
        tasks = c.tasks.rows(id);
      for (const row of notes) {
        const name = c.seats.get(id, row.seatId).name;
        if (!row.note) {
          gaps.push({
            seatId: row.seatId,
            name,
            taskIds: tasks.filter((t) => t.assigneeSeatId === row.seatId).map((t) => t.id),
          });
          continue;
        }
        const note = JSON.parse(row.note);
        checkpoint.push(
          name +
            "\n" +
            noteFields
              .filter((k) => note[k])
              .map((k) => k + ": " + note[k])
              .join("\n"),
        );
        if (note.nextStep) next.push(name + ": " + note.nextStep);
      }
      const at = c.now();
      c.event(
        id,
        "period.stopped",
        {
          periodId: stop.periodId,
          ...(immediate ? { immediate: true } : {}),
          text: stoppedNotice,
        },
        "human",
      );
      const started = c.get("SELECT startedAt FROM channel_periods WHERE id=?", stop.periodId).startedAt;
      const taskRef = ({ id, title, status, assigneeSeatId }) => ({ id, title, status, assigneeSeatId });
      const taskCheckpoint = {
        completed: tasks.filter((t) => t.status === "completed" && t.completedAt >= started).map(taskRef),
        open: tasks.filter((t) => !["completed", "cancelled"].includes(t.status)).map(taskRef),
      };
      c.run(
        "UPDATE channel_stops SET closedAt=?,taskCheckpoint=? WHERE periodId=?",
        at,
        JSON.stringify(taskCheckpoint),
        stop.periodId,
      );
      c.run(
        "UPDATE channel_periods SET endedAt=?,checkpoint=?,nextStep=?,gaps=? WHERE id=?",
        at,
        checkpoint.join("\n\n"),
        next.join("\n"),
        JSON.stringify(gaps),
        stop.periodId,
      );
      c.run(
        "UPDATE channel_period_bindings SET revokedAt=? WHERE periodId=? AND revokedAt IS NULL",
        at,
        stop.periodId,
      );
      c.run("UPDATE channels SET stoppingAt=NULL,stoppedAt=?,pausedAt=NULL WHERE id=?", at, id);
      const released = tasks.filter(holdsReservation).flatMap(t => t.writeScopes ?? []);
      for (const event of c.tasks.releaseEvents(ch, released)) c.emit("event", event);
      // The report never holds up the stop: a failed write leaves the stop closed, without one.
      if (stop.retro) try { c.reports.write(id, stop.periodId); } catch (error) { console.error(`Session report for ${id} failed: ${error.message}`); }
      return this.stopOperation({ ...stop, closedAt: at });
    });
  }
  tick() {
    const c = this.channels;
    for (const row of c.all(
      `SELECT p.channelId,s.periodId FROM channel_stops s JOIN channel_periods p ON p.id=s.periodId
      JOIN channels ch ON ch.id=p.channelId WHERE s.closedAt IS NULL AND ch.endedAt IS NULL AND ch.stoppingAt IS NOT NULL AND s.deadlineAt<=?`,
      c.now(),
    ))
      this.closeStop(row.channelId, row);
  }
  folderObservation(seat, last = this.channels.get("SELECT * FROM channel_seat_runs WHERE seatId=? ORDER BY rowid DESC LIMIT 1", seat.id)) {
    if (seat.hostKind !== "invited" || seat.cwdOwner !== "council" || !last?.actualCwd ||
        last.id === seat.clearedFolderRunId) return null;
    return { runId: last.id, cwd: last.actualCwd };
  }
  clearFolder(id, {seatId, runId}) {
    const c = this.channels;
    return c.atomic(() => {
      c.writable(id);
      const seat = c.seats.get(id, asId(seatId, "Seat"));
      const observation = this.folderObservation(seat);
      if (seat.retiredAt || !observation || observation.runId !== runId)
        fail(409, "The recorded folder changed. Refresh the member before clearing it.");
      c.run("UPDATE channel_seats SET clearedFolderRunId=? WHERE id=?", runId, seat.id);
      // A pending check used the previous comparison. Retry starts a fresh attempt.
      c.run(`UPDATE channel_reconnects SET outcome='failed',reason='Recorded folder cleared. Retry this member.'
        WHERE seatId=? AND periodId=? AND superseded=0 AND outcome IN ('checking','needs_attention')`,seat.id,this.currentId(id));
      c.event(id,"seat.folder-cleared",{seatId:seat.id},"human");
      return {ok:true};
    });
  }
  // reconnect: the Human chose to reconnect an invited member in its own session
  // rather than have Council start a new one.
  plan(seat, { reconnect = false } = {}) {
    const c = this.channels,
      last = c.get("SELECT * FROM channel_seat_runs WHERE seatId=? ORDER BY rowid DESC LIMIT 1", seat.id);
    const agent = last?.agentId && c.agent(seat.channelId, last.agentId);
    // An invited process never starts in Council's generated directory by virtue of joining.
    const unselectedInvite = seat.hostKind === "invited" && seat.cwdOwner === "council";
    let expectedCwd = seat.cwd;
    if (unselectedInvite) expectedCwd = this.folderObservation(seat,last)?.cwd || "";
    else if (seat.hostKind === "managed" && last?.actualCwd) expectedCwd = last.actualCwd;
    // A Claude background session may have moved into its own worktree (claude-background-contract.md section 6).
    else if (seat.hostKind === "claude_bg" && last?.backgroundCwd) expectedCwd = last.backgroundCwd;
    let plan = "manual_reconnect",
      outcome = "needs_attention",
      reason = "Reconnect in the original member session.";
    const hosted = ["terminal", "claude_bg"].includes(seat.hostKind);
    const live = hosted && c.get("SELECT 1 FROM channel_seat_runs WHERE seatId=? AND processStatus IN ('starting','running','closing','unknown')", seat.id);
    if (live) {
      plan = "unavailable";
      outcome = "offline";
      reason = seat.hostKind === "claude_bg" ? "Its Claude background session may still be running. Close it or confirm it's gone, then retry this seat."
        : "Its terminal may still be running. Close it or confirm its exit, then retry this seat.";
    } else if (agent && agent.leftAt == null && (agent.managed || c.notifications.status(agent).state === "ready")) {
      plan = "check_open";
      outcome = "checking";
      reason = "Checking the original session.";
    } else if (seat.hostKind === "invited" && reconnect && agent && agent.leftAt == null) {
      plan = "manual_reconnect";
      outcome = "needs_attention";
    } else if (seat.hostKind === "invited") {
      // Its own session isn't connected: Council starts a new one with the seat's
      // name, roles, tool, model, effort and folder, and from then on hosts it.
      plan = "fresh_context";
      outcome = "checking";
      reason = "Its own session isn't connected, so Council starts a new session with project context and the earlier conversation to search.";
    } else if (agent && agent.leftAt == null) {
      plan = "manual_reconnect";
      outcome = "needs_attention";
    } else if (seat.hostKind === "managed" && last?.state === "closed") {
      plan = "fresh_context";
      outcome = "checking";
      reason = "Starting the saved managed profile with project context.";
    } else if (["terminal", "manual", "planned", "claude_bg"].includes(seat.hostKind)) {
      // Council can start the saved seat again once its old process has exited.
      plan = "fresh_context";
      outcome = "checking";
      reason = seat.hostKind === "manual" ? "Council makes a new join file and prompt to paste for this seat."
        : "Council starts this seat again with the catch-up.";
    } else if (!agent || agent.leftAt != null) {
      plan = "unavailable";
      outcome = "offline";
      reason =
        seat.hostKind === "managed"
          ? "Process exit is unconfirmed. Reconcile it before starting a replacement."
          : "No original membership is available. Use a manual invitation.";
    }
    if (plan !== "fresh_context" && expectedCwd && !sameDirectory(expectedCwd, expectedCwd) && agent && agent.leftAt == null) {
      plan = "unavailable";
      outcome = "failed";
      reason = "Locate the working directory and retry this seat.";
    }
    // An invited member that could still answer may be reconnected in its own session instead.
    const reconnectable = seat.hostKind === "invited" && !!agent && agent.leftAt == null && ["fresh_context", "manual_reconnect"].includes(plan);
    return {
      // A new session replaces the old membership, which mustn't answer this attempt.
      agentId: seat.hostKind === "invited" && plan === "fresh_context" ? null : agent?.id ?? null,
      expectedCwd,
      reconnectable,
      nativeSessionId: last?.nativeSessionId || agent?.sessionName || null,
      plan,
      outcome,
      reason,
    };
  }
  startAttempt(id, periodId, seat, requestId, retryOf = null, { reconnect = false } = {}) {
    const c = this.channels,
      plan = this.plan(seat, { reconnect }),
      attemptId = randomUUID(),
      expiresAt = c.now() + CHECK_WINDOW;
    c.run(
      `INSERT INTO channel_reconnects(id,periodId,seatId,agentId,expectedCwd,nativeSessionId,expiresAt,outcome,reason,plan,requestId,retryOf)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      attemptId,
      periodId,
      seat.id,
      plan.agentId,
      plan.expectedCwd,
      plan.nativeSessionId,
      expiresAt,
      plan.outcome,
      plan.reason,
      plan.plan,
      requestId,
      retryOf,
    );
    // An invited seat Council now starts becomes a Council-started seat. One that never
    // chose a folder keeps the folder its session last worked in.
    if (plan.plan === "fresh_context" && seat.hostKind === "invited") {
      const folder = seat.cwdOwner === "council" ? this.folderObservation(seat)?.cwd : null;
      if (folder) c.run("UPDATE channel_seats SET hostKind='planned',requestedCwd=?,cwdOwner='human' WHERE id=?", folder, seat.id);
      else {
        c.run("UPDATE channel_seats SET hostKind='planned' WHERE id=?", seat.id);
        // Its own session never worked in Council's folder for it, so that folder may not exist yet.
        if (seat.cwdOwner === "council" && !existsSync(seat.cwd)) c.seats.materialize(id, seat.id, null);
      }
      c.event(id, "seat.updated", { seat: c.seats.get(id, seat.id) });
    }
    if (plan.agentId && ["checking", "needs_attention"].includes(plan.outcome)) {
      c.event(
        id,
        "period.reconnect-requested",
        {
          periodId,
          seatId: seat.id,
          attemptId,
          expiresAt,
          text: "Continue requested. Read self.reconnect and answer from the original session before resuming work.",
        },
        "human",
        plan.agentId,
      );
    }
    c.event(id, "period.seat-outcome", {
      periodId,
      seatId: seat.id,
      attemptId,
      outcome: plan.outcome,
      reason: plan.reason,
    });
    return attemptId;
  }
  continue(id, body) {
    const c = this.channels;
    return c.atomic(() => {
      const ch = c.writable(id),
        predecessor = asId(body.stoppedPeriodId, "Stopped period ID");
      const requestId = asId(body.requestId, "Request ID"),
        focus = text(body.focus, "Period focus", 4000);
      if (
        !Array.isArray(body.seatIds) ||
        body.seatIds.some((s) => typeof s !== "string") ||
        new Set(body.seatIds).size !== body.seatIds.length
      )
        fail(400, "Choose seat IDs without duplicates");
      const reconnectIds = body.reconnectSeatIds ?? [];
      if (!Array.isArray(reconnectIds) || reconnectIds.some((s) => !body.seatIds.includes(s)))
        fail(400, "Reconnect choices must name selected seats");
      const selected = JSON.stringify([...body.seatIds].sort());
      const prior = c.get(
        `SELECT op.*,p.focus FROM channel_continues op JOIN channel_periods p ON p.id=op.periodId
        WHERE p.channelId=? AND op.predecessor=?`,
        id,
        predecessor,
      );
      if (prior) {
        if (prior.selected !== selected || prior.focus !== focus)
          fail(409, "A different Continue operation already exists", { code: "already_continued", periodId: prior.periodId });
        return this.continueOperation(prior.periodId);
      }
      if (ch.stoppedAt == null || this.lastStop(id)?.periodId !== predecessor)
        fail(409, "Refresh the current stopped project");
      const seats = body.seatIds.map((seatId) => c.seats.get(id, seatId));
      if (seats.some((s) => s.retiredAt != null)) fail(409, "A selected seat was retired");
      // Stop now also shuts down a managed lead launched in an invitation channel.
      // Don't open a new period with that seat offline while its exit is pending.
      if (this.notes(predecessor).some((n) => body.seatIds.includes(n.seatId) && this.quietState(n) === "still_stopping"))
        fail(409, "Council is still closing the selected sessions. Wait for them to close and try Continue again.");
      const periodId = this.open(id, c.now());
      c.run("UPDATE channel_periods SET focus=? WHERE id=?", focus, periodId);
      c.run("INSERT INTO channel_continues VALUES(?,?,?,?)", periodId, predecessor, requestId, selected);
      c.run("UPDATE channels SET stoppedAt=NULL,pausedAt=NULL,orchestratorId=NULL WHERE id=?", id);
      c.event(
        id,
        "period.continued",
        { periodId, stoppedPeriodId: predecessor, focus, seatIds: body.seatIds },
        "human",
      );
      c.tasks.reconcileReservations(id);
      for (const seat of seats) this.startAttempt(id, periodId, seat, requestId, null, { reconnect: reconnectIds.includes(seat.id) });
      return this.continueOperation(periodId);
    });
  }
  assertCurrent(id, periodId) {
    const ch = this.channels.writable(id);
    if (ch.stoppingAt != null || this.currentId(id) !== periodId)
      fail(409, "The reconnect attempt is no longer current");
  }
  retry(id, body) {
    const c = this.channels;
    return c.atomic(() => {
      this.assertCurrent(id, body.periodId);
      const requestId = asId(body.requestId, "Retry request ID"),
        prior = c.get(
          "SELECT * FROM channel_reconnects WHERE id=? AND periodId=? AND seatId=?",
          asId(body.priorAttemptId, "Prior attempt ID"),
          body.periodId,
          asId(body.seatId, "Seat ID"),
        );
      if (!prior || prior.outcome === "confirmed") fail(409, "Choose an unresolved selected seat");
      if (prior.superseded) {
        if (c.get("SELECT id FROM channel_reconnects WHERE retryOf=? AND requestId=?", prior.id, requestId))
          return this.continueOperation(body.periodId);
        fail(409, "Refresh the current attempt");
      }
      const seat = c.seats.get(id, prior.seatId);
      if (seat.retiredAt != null) fail(409, "Seat is retired");
      // A Council-started seat's Continue start: refused while its process runs or its
      // join link is live; otherwise the lapsed run fails and a new start replaces it.
      const started = seat.hostKind !== "managed" && c.get("SELECT * FROM channel_seat_runs WHERE attemptId=? ORDER BY rowid DESC LIMIT 1", prior.id);
      if (started && started.state === "starting") {
        if (["starting", "running", "closing", "unknown"].includes(started.processStatus) || started.claimExpiresAt > c.now())
          fail(409, "Start in progress: renew its join link or close its terminal first");
        c.run("UPDATE channel_seat_runs SET state='failed',reason=?,claimHash=NULL,nextClaimHash=NULL WHERE id=?", "Replaced by a retry", started.id);
      } else if (prior.plan === "fresh_context" && prior.launchClaimed && prior.outcome === "checking" && seat.hostKind === "managed") {
        const attached = c.get(
          "SELECT state FROM channel_seat_runs WHERE seatId=? AND periodId=? AND agentId=? ORDER BY rowid DESC LIMIT 1",
          prior.seatId,
          prior.periodId,
          prior.agentId,
        );
        if (!attached || (prior.expiresAt > c.now() && attached.state !== "closed"))
          fail(409, "Start in progress; reconcile its outcome first");
      }
      c.run("UPDATE channel_reconnects SET superseded=1 WHERE id=?", prior.id);
      this.startAttempt(id, prior.periodId, seat, requestId, prior.id, { reconnect: body.reconnect === true });
      return this.continueOperation(body.periodId);
    });
  }
  reserveManaged(attemptId) {
    const c = this.channels;
    return c.atomic(() => {
      const row = c.get(
        `SELECT r.*,s.channelId FROM channel_reconnects r JOIN channel_seats s ON s.id=r.seatId
        WHERE r.id=? AND r.plan='fresh_context' AND r.outcome='checking' AND r.launchClaimed=0 AND r.superseded=0 AND s.hostKind='managed'`,
        attemptId,
      );
      if (!row) return null;
      this.assertCurrent(row.channelId, row.periodId);
      c.run("UPDATE channel_reconnects SET launchClaimed=1 WHERE id=?", row.id);
      return row;
    });
  }
  failedAttempt(id, attemptId, reason) {
    const c = this.channels;
    c.atomic(() => {
      const attempt = c.get(
        "SELECT * FROM channel_reconnects WHERE id=? AND superseded=0 AND outcome IN ('checking','needs_attention')",
        attemptId,
      );
      if (!attempt) return;
      c.run("UPDATE channel_reconnects SET outcome='failed',reason=? WHERE id=?", reason, attempt.id);
      c.event(id, "period.seat-outcome", {
        periodId: attempt.periodId,
        seatId: attempt.seatId,
        attemptId,
        outcome: "failed",
        reason,
      });
    });
  }
  attachManaged(channelId, attempt, agent, cwd) {
    const c = this.channels;
    this.assertCurrent(channelId, attempt.periodId);
    const changed = c.run(
      `UPDATE channel_reconnects SET agentId=?,expectedCwd=?,nativeSessionId=NULL
      WHERE id=? AND seatId=? AND periodId=? AND agentId=? AND superseded=0 AND expiresAt>? AND launchClaimed=1 AND outcome='checking'`,
      agent.id,
      cwd,
      attempt.id,
      attempt.seatId,
      attempt.periodId,
      attempt.agentId,
      c.now(),
    );
    if (!changed.changes) fail(409, "The managed start attempt is no longer current");
    c.run(
      "INSERT INTO channel_seat_runs(id,seatId,periodId,agentId,state,actualCwd) VALUES(?,?,?,?,'starting',?)",
      randomUUID(),
      attempt.seatId,
      attempt.periodId,
      agent.id,
      cwd,
    );
  }
  ownAttempt(id, agentId) {
    const c = this.channels,
      current = this.currentId(id);
    if (!current || c.channel(id).stoppingAt != null) return null;
    return (
      c.get(
        `SELECT r.id AS attemptId,r.periodId,r.seatId,r.expiresAt,r.expectedCwd,r.nativeSessionId
      FROM channel_reconnects r JOIN channel_seats s ON s.id=r.seatId JOIN agents a ON a.id=r.agentId
      WHERE r.agentId=? AND r.periodId=? AND r.superseded=0 AND s.retiredAt IS NULL AND a.leftAt IS NULL
      AND r.outcome IN ('checking','needs_attention') AND r.expiresAt>?`,
        agentId,
        current,
        c.now(),
      ) ?? null
    );
  }
  reconnect(id, agent, body, mode = "reused") {
    const c = this.channels;
    return c.atomic(() => {
      this.assertCurrent(id, body.periodId);
      const attempt = this.ownAttempt(id, agent.id);
      if (!attempt || attempt.attemptId !== body.attemptId || attempt.seatId !== body.seatId)
        fail(409, "Reconnect attempt expired, consumed, or belongs to another membership");
      if (
        !sameDirectory(body.actualCwd, attempt.expectedCwd || body.actualCwd) ||
        (attempt.nativeSessionId && body.nativeSessionId !== attempt.nativeSessionId)
      )
        fail(409, "The working directory or platform session differs from the expected session");
      const { seatId, periodId, attemptId } = attempt;
      const version = c.get(
        "SELECT COALESCE(MAX(grantVersion),0)+1 AS version FROM channel_period_bindings WHERE seatId=?",
        seatId,
      ).version;
      c.run("INSERT INTO channel_period_bindings VALUES(?,?,?,?,NULL)", periodId, seatId, agent.id, version);
      const nativeId = text(body.nativeSessionId, "Native session ID", 200);
      const starting = c.get(
        "SELECT id FROM channel_seat_runs WHERE periodId=? AND seatId=? AND agentId=? AND state='starting'",
        periodId,
        seatId,
        agent.id,
      );
      if (starting) {
        mode = "fresh_context";
        c.run(
          "UPDATE channel_seat_runs SET state='joined',actualCwd=?,nativeSessionId=?,lastVerifiedAt=? WHERE id=?",
          body.actualCwd,
          nativeId,
          c.now(),
          starting.id,
        );
      } else {
        c.run(
          `INSERT INTO channel_seat_runs(id,seatId,periodId,agentId,state,actualCwd,nativeSessionId,lastVerifiedAt)
          VALUES(?,?,?,?,'joined',?,?,?)`,
          randomUUID(),
          seatId,
          periodId,
          agent.id,
          body.actualCwd,
          nativeId,
          c.now(),
        );
      }
      let reason = "Session confirmed";
      if (!attempt.expectedCwd) {
        reason = attempt.nativeSessionId
          ? "Membership and platform session confirmed. Folder recorded without comparison."
          : "Membership confirmed. Folder recorded without comparison.";
      }
      c.run(
        "UPDATE channel_reconnects SET outcome='confirmed',confirmedMode=?,reason=? WHERE id=?",
        mode,
        reason,
        attemptId,
      );
      const seat = c.seats.get(id, seatId);
      if (c.channel(id).leadSeatId === seatId && seat.leadKind === "orchestrator")
        c.assignOrchestrator(id, agent.id);
      c.event(
        id,
        "period.seat-outcome",
        { periodId, seatId, attemptId, outcome: "confirmed", confirmedMode: mode, folderRecorded: !attempt.expectedCwd },
        null,
        agent.id,
      );
      return { grant: { periodId, grantVersion: version }, catchUp: this.catchUp(id, agent, periodId) };
    });
  }
  catchUp(id, agent, periodId) {
    const c = this.channels,
      ch = c.channel(id),
      seatId = c.seats.seatId(agent.id);
    const last = c.get(
      `SELECT p.* FROM channel_period_bindings b JOIN channel_periods p ON p.id=b.periodId
      WHERE b.seatId=? AND p.channelId=? AND p.id<>? ORDER BY p.rowid DESC LIMIT 1`,
      seatId,
      id,
      periodId,
    );
    const after = last?.lastEventId ?? 0;
    const decisions = c.decisions.list(id).filter((d) => d.status === "active");
    const handoff = c.get("SELECT id,payload FROM channel_events WHERE channelId=? AND type='work.checkpoint' AND recipientId IS NULL ORDER BY id DESC LIMIT 1", id);
    const throughEventId = c.get("SELECT COALESCE(MAX(id),0) AS n FROM channel_events WHERE channelId=?", id).n;
    return {
      brief: ch.purpose,
      projectGuidance: projectGuidance(c.root),
      focus: c.get("SELECT focus FROM channel_periods WHERE id=?", periodId).focus,
      decisions,
      memory: projectMemory(decisions, methodFor(c, id, ch.purpose)),
      sharedHandoff: handoff ? { ...JSON.parse(handoff.payload), eventId: handoff.id } : null,
      questions: c.questions.list(id).filter((q) => q.status === "unanswered"),
      tasks: c.tasks.list(id).filter((t) => t.assigneeSeatId === seatId || t.handoff?.toSeatId === seatId),
      keyFiles: c.files.keyFiles(id),
      checkpoint: last?.checkpoint || "",
      nextStep: last?.nextStep || "",
      afterEventId: after,
      throughEventId,
      history: c.history(id, agent, after, 100, throughEventId),
      ...this.previousSessions(id, seatId, agent),
    };
  }
  // The seat's earlier sessions, newest first, with where each one's full
  // conversation is saved on this computer when Council can find it.
  previousSessions(id, seatId, agent) {
    const c = this.channels;
    if (!seatId) return {};
    const sessions = c.all(
      `SELECT a.id,a.name,a.engine,a.sessionName,a.joinedAt,a.leftAt FROM agents a WHERE a.channelId=? AND a.id<>?
      AND a.id IN (SELECT agentId FROM channel_seat_runs WHERE seatId=? AND agentId IS NOT NULL
        UNION SELECT agentId FROM channel_period_bindings WHERE seatId=?)
      ORDER BY a.joinedAt DESC LIMIT 5`,
      id, agent.id, seatId, seatId,
    ).filter((a) => a.sessionName && a.sessionName !== agent.sessionName)
      .map((a) => ({ name: a.name, engine: a.engine, sessionId: a.sessionName, joinedAt: a.joinedAt, leftAt: a.leftAt,
        transcript: sessionTranscript(a.engine, a.sessionName, c.transcriptOptions) }));
    return sessions.length ? { previousSessions: sessions, previousSessionsGuide } : {};
  }
  continueOperation(periodId) {
    const c = this.channels;
    const seats = c.all(
      `SELECT r.id AS attemptId,r.seatId,r.plan,r.outcome,r.reason,r.confirmedMode,r.expiresAt,(r.expectedCwd='') AS willRecordFolder,(r.expectedCwd='' AND r.outcome='confirmed') AS folderRecorded
      FROM channel_reconnects r WHERE periodId=? AND superseded=0 ORDER BY rowid`,
      periodId,
    );
    for (const seat of seats) {
      if (["checking", "needs_attention"].includes(seat.outcome) && seat.expiresAt <= c.now()) {
        seat.outcome = "needs_attention";
        seat.reason = "Reconnect check expired. Retry this seat.";
      }
      seat.canRetry =
        seat.outcome !== "confirmed" && !(seat.outcome === "checking" && seat.plan === "fresh_context");
    }
    return {
      kind: "continue",
      phase: seats.some((s) => s.outcome === "checking") ? "continuing" : "working",
      periodId,
      deadlineAt: null,
      seats,
    };
  }
  operation(id) {
    const ch = this.channels.channel(id);
    if (ch.endedAt != null) return null;
    if (ch.stoppedAt != null || ch.stoppingAt != null) {
      const stop = this.lastStop(id);
      return stop ? this.stopOperation(stop) : null;
    }
    const current = this.currentId(id);
    return current && this.channels.get("SELECT 1 FROM channel_continues WHERE periodId=?", current)
      ? this.continueOperation(current)
      : null;
  }
}
