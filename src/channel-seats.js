import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync, rmdirSync, statSync } from "node:fs";
import { workInFolder } from "./folder-work.js";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { cleanRoles, parseStoredRoles } from "./channel-roles.js";
import { fail, string } from "./store.js";

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
// Seats Council starts itself, as opposed to members that joined on their own (invited) or Council-run sessions (managed).
const COUNCIL_STARTED = "('planned','terminal','manual','claude_bg')";
const optional = (value, label, max) => value === "" || value == null ? "" : string(value, label, max);

const memberLeftTrigger = `CREATE TRIGGER IF NOT EXISTS member_binding_ended AFTER UPDATE OF leftAt ON agents
      WHEN NEW.leftAt IS NOT NULL AND OLD.leftAt IS NULL BEGIN
        UPDATE channel_period_bindings SET revokedAt=NEW.leftAt WHERE agentId=NEW.id AND revokedAt IS NULL;
        UPDATE channel_seat_runs SET state='left' WHERE agentId=NEW.id AND state='joined';
      END;`;

// Memberships carry credentials and history. A seat holds the durable configuration.
export class ChannelSeats {
  constructor(channels) {
    this.channels = channels;
    channels.db.exec(`
      CREATE TABLE IF NOT EXISTS channel_seats(
        id TEXT PRIMARY KEY,channelId TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        name TEXT NOT NULL,roles TEXT NOT NULL,instructions TEXT NOT NULL,leadKind TEXT,
        engine TEXT NOT NULL,model TEXT NOT NULL,effort TEXT NOT NULL,requestedCwd TEXT NOT NULL,cwdOwner TEXT NOT NULL,
        hostKind TEXT NOT NULL,retiredAt INTEGER,version INTEGER NOT NULL DEFAULT 1,
        fixedEngine INTEGER NOT NULL DEFAULT 0,fixedModel INTEGER NOT NULL DEFAULT 0,fixedEffort INTEGER NOT NULL DEFAULT 0,
        directoryIdentity TEXT);
      CREATE INDEX IF NOT EXISTS seats_by_channel ON channel_seats(channelId);
      CREATE TABLE IF NOT EXISTS channel_name_reservations(
        seatId TEXT PRIMARY KEY REFERENCES channel_seats(id) ON DELETE CASCADE,
        slot INTEGER NOT NULL,name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS channel_seat_runs(
        id TEXT PRIMARY KEY,seatId TEXT NOT NULL REFERENCES channel_seats(id) ON DELETE CASCADE,
        periodId TEXT NOT NULL REFERENCES channel_periods(id) ON DELETE CASCADE,agentId TEXT REFERENCES agents(id) ON DELETE CASCADE,
        state TEXT NOT NULL,cliVersion TEXT,nativeSessionId TEXT,actualCwd TEXT,ownerHandle TEXT,processStartedAt INTEGER,lastVerifiedAt INTEGER);
      CREATE TABLE IF NOT EXISTS channel_period_bindings(
        periodId TEXT NOT NULL REFERENCES channel_periods(id) ON DELETE CASCADE,
        seatId TEXT NOT NULL REFERENCES channel_seats(id) ON DELETE CASCADE,
        agentId TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE, grantVersion INTEGER NOT NULL,revokedAt INTEGER,
        PRIMARY KEY(periodId,seatId,agentId));
      CREATE UNIQUE INDEX IF NOT EXISTS live_seat_binding ON channel_period_bindings(seatId) WHERE revokedAt IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS live_member_binding ON channel_period_bindings(agentId) WHERE revokedAt IS NULL;
      CREATE INDEX IF NOT EXISTS member_seat_history ON channel_period_bindings(agentId);
      ${memberLeftTrigger}
    `);
    this.allowReservedRuns();
    if (!channels.all("PRAGMA table_info(channel_seats)").some(c => c.name === "clearedFolderRunId")) {
      channels.atomic(() => {
        channels.db.exec("ALTER TABLE channel_seats ADD COLUMN clearedFolderRunId TEXT");
        // Preserve the distinction in activity recorded before folder evidence was labelled.
        channels.db.exec(`UPDATE channel_events SET payload=json_set(payload,'$.folderRecorded',json('true'))
          WHERE type='period.seat-outcome' AND json_extract(payload,'$.outcome')='confirmed'
          AND EXISTS (SELECT 1 FROM channel_reconnects r WHERE r.id=json_extract(payload,'$.attemptId')
            AND r.expectedCwd='')`);
      });
    }
  }
  // M-1 made a run's agentId NOT NULL. A launch reserves its run before any member
  // exists, so rebuild the table once with it nullable, keeping every row, column
  // (including ones other modules added later) and index, and the leave trigger.
  allowReservedRuns() {
    const db = this.channels.db;
    const column = this.channels.all("PRAGMA table_info(channel_seat_runs)").find((c) => c.name === "agentId");
    if (!column?.notnull) return;
    const { sql } = this.channels.get("SELECT sql FROM sqlite_master WHERE type='table' AND name='channel_seat_runs'");
    const rebuilt = sql
      .replace(/^CREATE TABLE (?:IF NOT EXISTS )?"?channel_seat_runs"?/i, "CREATE TABLE channel_seat_runs_rebuild")
      .replace(/agentId TEXT NOT NULL REFERENCES/i, "agentId TEXT REFERENCES");
    if (rebuilt === sql || /agentId TEXT NOT NULL/i.test(rebuilt)) throw new Error("Unexpected channel_seat_runs schema");
    const indexes = this.channels.all("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='channel_seat_runs' AND sql IS NOT NULL");
    db.exec("SAVEPOINT reserved_runs");
    try {
      db.exec(`DROP TRIGGER IF EXISTS member_binding_ended; ${rebuilt};
        INSERT INTO channel_seat_runs_rebuild SELECT * FROM channel_seat_runs;
        DROP TABLE channel_seat_runs; ALTER TABLE channel_seat_runs_rebuild RENAME TO channel_seat_runs;
        ${indexes.map((i) => i.sql + ";").join("\n")}
        ${memberLeftTrigger}`);
      db.exec("RELEASE reserved_runs");
    } catch (error) {
      db.exec("ROLLBACK TO reserved_runs; RELEASE reserved_runs");
      throw error;
    }
  }
  // A member's name and roles flow back to its seat. Its platform, model and
  // thinking level do only for a seat that joined on its own: a seat Council
  // starts keeps the launch settings the Human chose, not the agent's own report.
  syncProfile(agent) {
    this.channels.run(`UPDATE channel_seats SET name=?,roles=?,
      engine=CASE WHEN fixedEngine OR hostKind IN ${COUNCIL_STARTED} THEN engine ELSE ? END,
      model=CASE WHEN fixedModel OR hostKind IN ${COUNCIL_STARTED} THEN model ELSE ? END,
      effort=CASE WHEN fixedEffort OR hostKind IN ${COUNCIL_STARTED} THEN effort ELSE ? END,version=version+1
      WHERE id=(SELECT seatId FROM channel_period_bindings WHERE agentId=? AND revokedAt IS NULL)`,
      agent.name, agent.roles, agent.engine, agent.model, agent.effort, agent.id);
  }
  seatId(agentId) {
    if (!agentId || agentId === "human") return null;
    return this.channels.get("SELECT seatId FROM channel_period_bindings WHERE agentId=? ORDER BY rowid DESC LIMIT 1", agentId)?.seatId ?? null;
  }
  adopt(channel, agent, previousSeat = null) {
    const c = this.channels, id = previousSeat || randomUUID(), period = c.periods.currentId(channel.id);
    if (!previousSeat) {
      c.run(`INSERT INTO channel_seats(id,channelId,name,roles,instructions,leadKind,engine,model,effort,requestedCwd,cwdOwner,hostKind)
        VALUES(?,?,?,?,'',?,?,?,?,?,?,?)`,
        id, channel.id, agent.name, agent.roles, agent.id === channel.orchestratorId ? "orchestrator" : null,
        agent.engine, agent.model, agent.effort, channel.projectPath, channel.projectPath ? "human" : "council", agent.managed ? "managed" : "invited");
    }
    c.run("INSERT INTO channel_seat_runs(id,seatId,periodId,agentId,state) VALUES(?,?,?,?,'joined')", randomUUID(), id, period, agent.id);
    c.run(`INSERT INTO channel_period_bindings SELECT ?,?,?,COALESCE(MAX(grantVersion),0)+1,NULL
      FROM channel_period_bindings WHERE seatId=?`, period, id, agent.id, id);
    if (previousSeat) this.syncProfile(agent);
    return id;
  }
  backfill() {
    const c = this.channels;
    const adopted = c.all(`SELECT * FROM channels c WHERE endedAt IS NULL AND archived=0 AND stoppedAt IS NULL
      AND NOT EXISTS (SELECT 1 FROM channel_periods p WHERE p.channelId=c.id AND p.endedAt IS NULL)`);
    for (const ch of adopted) {
      c.periods.open(ch.id, ch.createdAt, true);
      for (const agent of c.all("SELECT * FROM agents WHERE channelId=? AND leftAt IS NULL", ch.id)) {
        const seatId = this.adopt(ch, agent);
        if (agent.id === ch.orchestratorId) c.run("UPDATE channels SET leadSeatId=? WHERE id=?", seatId, ch.id);
      }
    }
    for (const ch of adopted) this.backfillTasks("channelId=?", ch.id);
    this.backfillTasks("json_type(data,'$.assigneeSeatId') IS NULL");
  }
  backfillTasks(where, ...args) {
    const c = this.channels;
    for (const row of c.all("SELECT id,channelId,data FROM channel_tasks WHERE " + where, ...args)) {
      const task = JSON.parse(row.data);
      this.taskReferences(task);
      c.run("UPDATE channel_tasks SET data=? WHERE channelId=? AND id=?", JSON.stringify(task), row.channelId, row.id);
    }
  }
  taskReferences(task) {
    task.assigneeSeatId = this.seatId(task.assigneeId);
    if (task.handoff) task.handoff.toSeatId = this.seatId(task.handoff.to);
  }
  directory(channelId, seatId) {
    return resolve(this.channels.root, "working-sessions", channelId, seatId);
  }
  view(row) {
    const { fixedEngine, fixedModel, fixedEffort, directoryIdentity, ...seat } = row;
    return { ...seat, roles: parseStoredRoles(row.roles), cwd: row.requestedCwd || this.directory(row.channelId, row.id) };
  }
  rows(channelId, id = null) {
    return this.channels.all(`SELECT s.*,b.agentId FROM channel_seats s
      LEFT JOIN channel_period_bindings b ON b.seatId=s.id AND b.revokedAt IS NULL
      WHERE s.channelId=? ${id ? "AND s.id=?" : ""} ORDER BY s.rowid`, channelId, ...(id ? [id] : []));
  }
  get(channelId, id) {
    const row = this.rows(channelId, id)[0];
    if (!row) fail(404, "Seat not found in this channel");
    return this.view(row);
  }
  list(channelId) { return this.rows(channelId).map((row) => this.view(row)); }
  preview(channelId, id = randomUUID(), requestedCwd = "") {
    if (typeof id !== "string" || !uuid.test(id)) fail(400, "Choose a valid seat ID");
    if (typeof requestedCwd !== "string" || requestedCwd.includes("\0") || requestedCwd.length > 4000)
      fail(400, "Choose a valid working directory");
    const cwd = requestedCwd || this.directory(channelId, id);
    const exists = isAbsolute(cwd) && statSync(cwd, { throwIfNoEntry: false })?.isDirectory() === true;
    if (requestedCwd && !exists) fail(400, "Choose an existing directory with its absolute path");
    return { id, requestedCwd, cwd, cwdOwner: requestedCwd ? "human" : "council", exists, willCreate: !requestedCwd && !exists };
  }
  // Never traverse a replaced parent or remove a directory merely because its name matches.
  ownedParents(channelId, create) {
    let path = realpathSync(this.channels.root);
    for (const part of ["working-sessions", channelId]) {
      path = join(path, part);
      if (create && !existsSync(path)) mkdirSync(path, { mode: 0o700 });
      if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return false;
    }
    return true;
  }
  directoryIdentity(path) {
    const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    return stat?.isDirectory() ? String(stat.dev) + ":" + String(stat.ino) : null;
  }
  materialize(channelId, id, savedIdentity) {
    if (!this.ownedParents(channelId, true)) fail(409, "Council working directory parent is unavailable");
    const path = this.directory(channelId, id), identity = this.directoryIdentity(path);
    if (savedIdentity && identity === savedIdentity) return false;
    if (existsSync(path) || savedIdentity) fail(409, "The Council working directory has changed or already exists");
    mkdirSync(path, { mode: 0o700 });
    const created = this.directoryIdentity(path);
    try {
      this.channels.run("UPDATE channel_seats SET directoryIdentity=? WHERE id=?", created, id);
    } catch (error) {
      rmdirSync(path);
      throw error;
    }
    return created;
  }
  foldersToDelete(channelId) {
    const c = this.channels, owned = c.all("SELECT id,directoryIdentity FROM channel_seats WHERE channelId=? AND directoryIdentity IS NOT NULL", channelId);
    if (!owned.length) return [];
    // A Human may have deliberately selected a generated folder for a second seat or project.
    const selected = c.all(`SELECT requestedCwd AS path FROM channel_seats WHERE cwdOwner='human'
      UNION SELECT projectPath AS path FROM channels WHERE projectPath<>''`).map(({ path }) => {
      try { return realpathSync(path); } catch { return resolve(path); }
    });
    return owned.filter((row) => {
      const path = this.directory(channelId, row.id);
      if (!existsSync(path)) return false;
      const directory = realpathSync(path);
      return !selected.some((chosen) => {
        const child = relative(directory, chosen);
        return !isAbsolute(child) && child !== ".." && !child.startsWith(".." + sep);
      });
    });
  }
  // The only place a member's Council-created folder is deleted with its contents.
  // A folder where git shows unsaved work is kept and named instead (COB-35).
  async cleanup(channelId, rows) {
    const kept = [];
    if (!rows.length) return { pending: false, kept };
    if (!this.ownedParents(channelId, false)) return { pending: true, kept };
    let pending = false;
    for (const row of rows) {
      const path = this.directory(channelId, row.id);
      if (this.directoryIdentity(path) !== row.directoryIdentity) { pending = true; continue; }
      const reason = await this.workInFolder(path);
      if (reason) { kept.push({ path, reason }); continue; }
      // The check waited on git: delete only the folder it checked (COB-37).
      if (!this.ownedParents(channelId, false) || this.directoryIdentity(path) !== row.directoryIdentity) { pending = true; continue; }
      rmSync(path, { recursive: true });
    }
    return { pending, kept };
  }
  // The git check for any member folder Council made. `git` is replaceable in tests.
  workInFolder(path) {
    return workInFolder(path, this.git);
  }
  create(channelId, input) { return this.save(channelId, input.id ?? randomUUID(), input, true); }
  update(channelId, id, input) { return this.save(channelId, id, input, false); }
  save(channelId, id, input, fresh) {
    const c = this.channels;
    c.writable(channelId);
    let createdFolder = null;
    try {
      return c.atomic(() => {
        const old = fresh ? null : this.get(channelId, id);
        if (old && c.rotation.forSeat(channelId, id))
          fail(409, "Finish or cancel the rotation before editing this seat.");
        if (old && (old.retiredAt != null || old.version !== input.version)) fail(409, "Seat retired or changed; refresh before editing");
        if (fresh && (typeof id !== "string" || !uuid.test(id))) fail(400, "Choose a valid seat ID");
        if (fresh && c.get("SELECT id FROM channel_seats WHERE id=?", id)) fail(409, "Seat already exists");
        let event;
        if (!fresh && input.action === "retire") {
          if (old.agentId) fail(409, "Use Remove member to retire an occupied seat");
          c.run("UPDATE channel_seats SET retiredAt=?,leadKind=NULL,version=version+1 WHERE id=?", c.now(), id);
          c.run("UPDATE channels SET leadSeatId=NULL WHERE id=? AND leadSeatId=?", channelId, id);
          event = "seat.retired";
        } else if (!fresh && input.action === "roles") {
          // A role-only change never touches launch settings or materializes
          // a folder for an invited member. Guard the session as well as the seat.
          if (old.agentId !== input.agentId) fail(409, "The session changed. Reopen the current member’s roles.");
          if (old.leadKind === "orchestrator") fail(409, "The orchestrator’s roles are fixed.");
          const roles = cleanRoles(input.roles);
          if (old.agentId) c.setRoles(channelId, null, old.agentId, roles);
          else c.run("UPDATE channel_seats SET roles=?,version=version+1 WHERE id=?", JSON.stringify(roles), id);
          event = "seat.updated";
        } else {
          if (!fresh && input.action !== "edit") fail(400, "Unknown seat action");
          const name = input.name === undefined && old ? old.name : string(input.name, "Seat name", 40);
          if (!old || name !== old.name) c.validName(channelId, name, old?.agentId || [], { orchestratorSeat: input.orchestratorLead === true, claimSeatId: old?.id });
          const roles = cleanRoles(input.roles ?? old?.roles ?? []);
          const engine = string(input.engine ?? old?.engine, "Platform", 100);
          const model = optional(input.model ?? old?.model, "Model", 200);
          const effort = optional(input.effort ?? old?.effort, "Thinking level", 100);
          const instructions = optional(input.instructions ?? old?.instructions, "Seat instructions", 8000);
          const folder = this.preview(channelId, id, input.requestedCwd ?? old?.requestedCwd ?? "");
          if (fresh) {
            c.run(`INSERT INTO channel_seats(id,channelId,name,roles,instructions,engine,model,effort,requestedCwd,cwdOwner,hostKind)
              VALUES(?,?,?,?,?,?,?,?,?,?,'planned')`, id, channelId, name, JSON.stringify(roles), instructions, engine, model, effort, folder.requestedCwd, folder.cwdOwner);
          } else {
            if (old.agentId && name !== old.name) c.rename(channelId, old.agentId, name);
            if (old.agentId && JSON.stringify(roles) !== JSON.stringify(old.roles)) c.setRoles(channelId, null, old.agentId, roles);
            c.run(`UPDATE channel_seats SET name=?,roles=?,instructions=?,engine=?,model=?,effort=?,requestedCwd=?,cwdOwner=?,
              fixedEngine=MAX(fixedEngine,?),fixedModel=MAX(fixedModel,?),fixedEffort=MAX(fixedEffort,?),version=version+1 WHERE id=?`,
              name, JSON.stringify(roles), instructions, engine, model, effort, folder.requestedCwd, folder.cwdOwner,
              Number(engine !== old.engine), Number(model !== old.model), Number(effort !== old.effort), id);
          }
          if (!folder.requestedCwd) createdFolder = this.materialize(channelId, id, c.get("SELECT directoryIdentity FROM channel_seats WHERE id=?", id).directoryIdentity);
          event = fresh ? "seat.created" : "seat.updated";
        }
        const seat = this.get(channelId, id);
        c.event(channelId, event, { seat }, "human");
        return seat;
      });
    } catch (error) {
      // If an event listener failed after commit, the saved folder still belongs to the seat.
      if (createdFolder && c.get("SELECT directoryIdentity FROM channel_seats WHERE id=?", id)?.directoryIdentity !== createdFolder) {
        const path = this.directory(channelId, id);
        if (this.directoryIdentity(path) === createdFolder) rmdirSync(path);
      }
      throw error;
    }
  }
}
