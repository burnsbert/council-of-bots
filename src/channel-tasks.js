import { fail, string } from "./store.js";
import { taskPrefix } from "./settings.js";
import { TaskPlan, writeScopes } from "./task-readiness.js";
import { checks, holdsReservation, workspaceClaims, workspacePeers } from "./work-control.js";
import { memberName } from "./channel-names.js";

const terminal = new Set(["completed", "cancelled"]);
// What kind of work a task is. Optional: a task with no kind (every task made
// before kinds existed) completes as it always has.
export const KINDS = ["research", "requirements", "design", "build", "review", "verify"];
// Document kinds finish with a document, registered in Files under this category.
export const DOCUMENT_CATEGORY = { research: "research", requirements: "requirements", design: "tech-design" };
// Check kinds name the tasks they check and finish with a pass or a fail.
export const CHECK_KINDS = new Set(["review", "verify"]);
const optionalText = (value, label, max = 8000) => value == null || value === "" ? "" : string(value, label, max);
// A task's one ID: COB-7 by default, or one chosen for it. It is unique within its
// channel, in any letter case, so COB-7 can exist once in every channel.
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

// Shared tasks are public within one channel. Assignment is a request, not consent.
export class ChannelTasks {
  constructor(channels) {
    this.channels = channels;
    this.upgrade();
    channels.db.exec(`CREATE TABLE IF NOT EXISTS channel_tasks(
      channelId TEXT NOT NULL REFERENCES channels(id), id TEXT NOT NULL COLLATE NOCASE,
      version INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(channelId,id));
      CREATE TABLE IF NOT EXISTS channel_acknowledgments(
      eventId INTEGER NOT NULL REFERENCES channel_events(id), actorId TEXT NOT NULL,
      note TEXT NOT NULL, createdAt INTEGER NOT NULL, PRIMARY KEY(eventId,actorId));`);
  }
  rows(channelId) {
    return this.channels.all("SELECT data FROM channel_tasks WHERE channelId=? ORDER BY rowid", channelId).map((r) => JSON.parse(r.data));
  }
  // The highest number among a channel's IDs written PREFIX-number.
  highest(tasks, prefix) {
    const own = new RegExp(`^${prefix}-(\\d+)$`, "i");
    let top = 0;
    for (const { id } of tasks) {
      const n = Number(own.exec(id || "")?.[1]);
      if (Number.isSafeInteger(n) && n > top) top = n;
    }
    return top;
  }
  nextId(channelId) {
    const prefix = taskPrefix(this.channels.root);
    const tasks = this.channels.all("SELECT id FROM channel_tasks WHERE channelId=?", channelId);
    return `${prefix}-${this.highest(tasks, prefix) + 1}`;
  }
  // A chosen ID: well formed, and not another task's in this channel.
  cleanId(channelId, value, self = null) {
    const id = typeof value === "string" ? value.trim() : value;
    if (typeof id !== "string" || !ID.test(id))
      fail(400, "A Task ID must be 1 to 40 letters, digits, dots, dashes or underscores, starting with a letter or digit, with no spaces");
    if (id.toLowerCase() !== self?.toLowerCase() && this.channels.get("SELECT 1 FROM channel_tasks WHERE channelId=? AND id=?", channelId, id))
      fail(409, `${id} is already a task in this channel`);
    return id;
  }
  // Earlier versions gave each task a long internal id, and later an ID beside it
  // ("key"), numbering any task without one. Make each task's ID its only one, in
  // the task list and in the history that shows it. The long id is noted at the end
  // of the task's description, so anything that quoted it can still be traced.
  upgrade() {
    const c = this.channels;
    const columns = c.all("PRAGMA table_info(channel_tasks)");
    if (!columns.length || columns.filter((column) => column.pk).length > 1) return;
    const rows = c.all("SELECT id,channelId,data FROM channel_tasks ORDER BY rowid").map((r) => ({ long: r.id, channelId: r.channelId, task: JSON.parse(r.data) }));
    const prefix = taskPrefix(c.root), top = new Map(), ids = new Map();
    for (const row of rows) if (row.task.key)
      top.set(row.channelId, Math.max(top.get(row.channelId) || 0, this.highest([{ id: row.task.key }], prefix)));
    for (const row of rows) {
      if (!row.task.key) top.set(row.channelId, (top.get(row.channelId) || 0) + 1);
      const { key, ...task } = row.task;
      const formerly = `(formerly known as task ${row.long})`;
      row.task = { ...task, id: key || `${prefix}-${top.get(row.channelId)}`, description: task.description ? `${task.description}\n\n${formerly}` : formerly };
      ids.set(row.long, row.task.id);
    }
    c.db.exec("BEGIN IMMEDIATE");
    try {
      c.db.exec(`DROP TABLE channel_tasks;
        CREATE TABLE channel_tasks(
        channelId TEXT NOT NULL REFERENCES channels(id), id TEXT NOT NULL COLLATE NOCASE,
        version INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(channelId,id));`);
      for (const { channelId, task } of rows)
        c.run("INSERT INTO channel_tasks VALUES(?,?,?,?)", channelId, task.id, task.version, JSON.stringify(task));
      for (const event of c.all("SELECT id,payload FROM channel_events WHERE type LIKE 'task.%'")) {
        const payload = JSON.parse(event.payload);
        if (!payload.task) continue;
        const { key, ...task } = payload.task;
        payload.task = { ...task, id: key || ids.get(task.id) || task.id };
        c.run("UPDATE channel_events SET payload=? WHERE id=?", JSON.stringify(payload), event.id);
      }
      c.db.exec("COMMIT");
    } catch (error) { c.db.exec("ROLLBACK"); throw error; }
  }
  actor(channelId, agent) {
    this.channels.writable(channelId);
    if (!agent) return "human";
    const current = this.channels.agent(channelId, agent.id);
    if (current.leftAt != null) fail(403, "This membership has ended");
    return current.id;
  }
  requireWorker(channelId, id) {
    const channel = this.channels.channel(channelId);
    if (channel.orchestrationOnly && channel.orchestratorId === id)
      fail(403, "Orchestration only is on. Delegate this task to another member.");
  }
  assignee(channelId, id) {
    if (id == null || id === "") return null;
    if (typeof id !== "string") fail(400, "Assignee must be a channel member ID or human");
    if (id === "human") return id;
    const member = this.channels.agent(channelId, id);
    if (member.leftAt != null) fail(400, "Choose an active channel member");
    if (this.channels.rotation.waiting(channelId, member.id))
      fail(409, "Wait for this seat to confirm its rotation before assigning it more work.");
    this.requireWorker(channelId, member.id);
    return member.id;
  }
  // By its ID (COB-7), in any letter case.
  raw(channelId, id) {
    const row = typeof id === "string" && this.channels.get("SELECT data FROM channel_tasks WHERE channelId=? AND id=?", channelId, id);
    if (!row) fail(404, "Task not found in this channel");
    return JSON.parse(row.data);
  }
  runningChecks(channelId, tasks) {
    if (!tasks.some((t) => t.writeScopes?.some((scope) => scope.startsWith("@")))) return [];
    return checks(this.channels, channelId).running;
  }
  externalClaims(channelId, tasks) {
    if (!tasks.some(t => t.writeScopes?.length)) return [];
    return workspaceClaims(this.channels, channelId, tasks.some(t => t.writeScopes?.some(s => s.startsWith("@"))));
  }
  // Continue runs under the period transaction. A stopped task can lose any
  // part of its reservation. Reacquire the entire set together on acceptance.
  reconcileReservations(channelId) {
    const tasks = this.rows(channelId).filter(t => holdsReservation(t) && t.writeScopes?.length);
    const external = this.externalClaims(channelId, tasks);
    if (!external.length) return;
    const plan = new TaskPlan([], [], [], external);
    for (const task of tasks) {
      if (!plan.conflicts(task).length) continue;
      const note = "Another channel claimed part of this scope while stopped. Review the current work before reclaiming it.";
      if (task.status === "in_progress") {
        task.status = "assigned";
        task.acceptedAt = task.acceptedBy = null;
      } else {
        // Keep the owner's blocker or outstanding offer. Declining the offer
        // must never put a formerly active task back to work without a guard.
        task.scopesReleased = true;
        if (task.handoff?.previousStatus === "in_progress") {
          task.handoff.previousStatus = "blocked";
          task.blocker = note;
        }
      }
      task.version++;
      task.updatedAt = this.channels.now();
      this.commit(task, "park", "human", note);
    }
  }
  // Called after removing claims, inside the same transaction. Only a task
  // that overlapped the old claim and can now proceed needs an alert. The
  // caller publishes the returned local events after its transaction commits.
  releaseEvents(channel, scopes) {
    if (!scopes.length) return [];
    const c = this.channels, events = [];
    const released = new TaskPlan([], [], [], scopes);
    for (const peer of workspacePeers(c, channel)) {
      if (peer.stoppingAt != null || peer.pausedAt != null) continue;
      // Avoid building full plans for unrelated work in large checkouts.
      const candidates = c.all(`SELECT id,json_extract(data,'$.writeScopes') AS scopes FROM channel_tasks
        WHERE channelId=? AND json_extract(data,'$.status') NOT IN ('completed','cancelled')
        AND json_array_length(data,'$.writeScopes')>0`, peer.id);
      const waiting = new Set(candidates.filter(t => released.conflicts({ writeScopes: JSON.parse(t.scopes) }).length)
        .map(t => t.id));
      if (!waiting.size) continue;
      const ready = this.list(peer.id).filter(t => waiting.has(t.id) &&
        (["ready", "handoff", "active"].includes(t.readiness.state) ||
          (t.scopesReleased && t.readiness.state === "blocked")));
      if (!ready.length) continue;
      const recipients = new Set(ready.flatMap(t => [t.assigneeId, t.handoff?.to]));
      events.push(c.event(peer.id, "work.ready", {
        taskIds: ready.slice(0, 16).map(t => t.id),
        ...(ready.length > 16 ? { more: ready.length - 16 } : {}),
        notifyAgentIds: [...recipients].filter(id => id && id !== "human" && c.periods.grant(peer.id, id)),
      }, null, null, false));
    }
    return events;
  }
  get(channelId, id) {
    const task = this.raw(channelId, id);
    const related = task.dependsOn?.length || task.writeScopes?.length || task.covers?.length;
    return new TaskPlan(related ? this.rows(channelId) : [task], this.runningChecks(channelId, [task]),
      this.channels.questions.list(channelId), this.externalClaims(channelId, [task])).view(task);
  }
  list(channelId) {
    this.channels.channel(channelId);
    const tasks = this.rows(channelId), plan = new TaskPlan(tasks, this.runningChecks(channelId, tasks),
      this.channels.questions.list(channelId), this.externalClaims(channelId, tasks));
    return tasks.map((task) => plan.view(task));
  }
  kind(value) {
    if (value == null || value === "") return null;
    if (!KINDS.includes(value)) fail(400, `kind must be one of ${KINDS.join(", ")}, or null for none`);
    return value;
  }
  // Check both names when an edit renames the task and changes its inputs.
  references(channelId, field, value, selfId, was = selfId) {
    if (value == null) return [];
    if (!Array.isArray(value) || value.length > 50) fail(400, `${field} must be a list of up to 50 task IDs`);
    const self = new Set([was.toLowerCase(), selfId.toLowerCase()]);
    return [...new Set(value.map((id) => {
      const name = typeof id === "string" ? id.trim() : id;
      if (typeof name !== "string" || !ID.test(name)) fail(400, `Use task IDs in ${field}`);
      if (self.has(name.toLowerCase())) fail(400, field === "covers" ? "A task can't check itself" : "A task can't depend on itself");
      const row = this.channels.get("SELECT id FROM channel_tasks WHERE channelId=? AND id=?", channelId, name);
      if (!row) fail(404, `${name} isn't a task in this channel`);
      return row.id;
    }))];
  }
  // A rename updates each referring task exactly once, even when an ID is
  // both a prerequisite and a subject of a check. Readers must refresh.
  renameInputs(task, was, replacement) {
    if (was === replacement || (!task.covers?.includes(was) && !task.dependsOn?.includes(was))) return task;
    const changed = { ...task, version: task.version + 1 };
    for (const key of ["covers", "dependsOn"])
      if (task[key]) changed[key] = task[key].map((id) => id === was ? replacement : id);
    this.channels.run("UPDATE channel_tasks SET version=?,data=? WHERE channelId=? AND id=?",
      changed.version, JSON.stringify(changed), task.channelId, task.id);
    return changed;
  }
  renameQuestions(channelId, was, replacement) {
    // Keep both question history and the original reminder clock intact. A
    // question already notified at this version should not ping the lead again.
    const c = this.channels;
    for (const q of c.questions.list(channelId)) {
      if (!q.blocksTaskIds?.includes(was)) continue;
      q.blocksTaskIds = q.blocksTaskIds.map((id) => id === was ? replacement : id);
      q.version++;
      const change = c.run(`UPDATE channel_questions SET version=?,data=?,
        notifiedVersion=CASE WHEN notifiedVersion=version THEN version+1 ELSE notifiedVersion END
        WHERE channelId=? AND id=? AND version=?`, q.version, JSON.stringify(q), channelId, q.id, q.version - 1);
      if (!change.changes) fail(409, "A linked question changed. Refresh the plan.");
    }
  }
  // was: the task's ID before this change, which an edit may have changed.
  // before runs first in the same transaction and returns events of its own.
  commit(task, action, actorId, note, fresh = false, was = task.id, before = null) {
    const c = this.channels;
    c.seats.taskReferences(task);
    const events = [];
    let result;
    c.db.exec("SAVEPOINT channel_tasks_change");
    try {
      const affected = ["complete", "reopen", "recheck", "edit", "cancel"].includes(action) ||
        (["accept", "assign", "resume", "accept_handoff"].includes(action) && task.writeScopes?.length);
      const related = affected || task.dependsOn?.length || task.writeScopes?.length || task.covers?.length;
      const rows = related ? this.rows(task.channelId) : [];
      const runs = this.runningChecks(task.channelId, [...rows, task]);
      const questions = c.questions.list(task.channelId);
      const external = this.externalClaims(task.channelId, [...rows, task]);
      const previous = new TaskPlan(rows, runs, questions, external);
      previous.guard(task, action, was);
      if (before) events.push(...before());
      const others = rows.filter((t) => t.id !== was).map((t) => this.renameInputs(t, was, task.id));
      if (was !== task.id) this.renameQuestions(task.channelId, was, task.id);
      const plan = new TaskPlan([...others, task], runs, was === task.id ? questions : c.questions.list(task.channelId), external);
      const payload = { task, note, actorId };
      if (affected) {
        const recipients = plan.affected(previous, task.id, actorId);
        if (recipients.size) {
          const active = c.all("SELECT id FROM agents WHERE channelId=? AND leftAt IS NULL", task.channelId);
          payload.notifyAgentIds = active.map((a) => a.id).filter((id) => recipients.has(id));
        }
      }
      result = plan.view(task);
      if (fresh) c.run("INSERT INTO channel_tasks VALUES(?,?,?,?)", task.channelId, task.id, task.version, JSON.stringify(task));
      else if (c.run("UPDATE channel_tasks SET id=?,version=?,data=? WHERE channelId=? AND id=? AND version=?", task.id, task.version, JSON.stringify(task), task.channelId, was, task.version - 1).changes !== 1)
        fail(409, "Task changed; refresh it before trying again");
      events.push(c.event(task.channelId, "task." + action, payload, actorId, null, false));
      const old = previous.tasks.get(was);
      if (old?.writeScopes?.length && holdsReservation(old) && action !== "park") {
        const kept = new Set(holdsReservation(task) ? task.writeScopes : []);
        const released = old.writeScopes.filter(scope => !kept.has(scope));
        if (released.length) {
          const channel = c.channel(task.channelId);
          if (channel.stoppedAt == null) events.push(...this.releaseEvents(channel, released));
        }
      }
      c.db.exec("RELEASE channel_tasks_change");
    } catch (error) { c.db.exec("ROLLBACK TO channel_tasks_change; RELEASE channel_tasks_change"); throw error; }
    // A plan can contain multiple writes. Never wake a reader on a task
    // whose enclosing transaction might still roll back.
    if (c.pendingChannelEvents) c.pendingChannelEvents.push(...events);
    else for (const event of events) c.emit("event", event);
    return result;
  }
  create(channelId, agent, input) {
    const actorId = this.actor(channelId, agent);
    const assigneeId = this.assignee(channelId, input.assigneeId);
    const sourceMessageId = input.sourceMessageId ?? null;
    if (sourceMessageId != null) {
      if (!Number.isSafeInteger(sourceMessageId) || sourceMessageId <= 0) fail(400, "Source message ID must be a positive integer");
      const source = this.channels.get("SELECT * FROM channel_events WHERE channelId=? AND id=? AND type='message'", channelId, sourceMessageId);
      if (!source || source.recipientId) fail(400, "Shared tasks can link only to broadcast messages in this channel");
    }
    const now = this.channels.now();
    const given = typeof input.id === "string" ? input.id.trim() : input.id;
    const id = given == null || given === "" ? this.nextId(channelId) : this.cleanId(channelId, given);
    const kind = this.kind(input.kind), covers = this.references(channelId, "covers", input.covers, id);
    const dependsOn = this.references(channelId, "dependsOn", input.dependsOn ?? (kind === "verify" ? covers : []), id);
    const scopes = writeScopes(input.writeScopes);
    const milestoneId = this.channels.milestones.schedulable(channelId, input.milestoneId);
    if (covers.length && !CHECK_KINDS.has(kind)) fail(400, "Only review and verify tasks name the tasks they check (covers)");
    return this.commit({
      id, channelId, version: 1,
      title: string(input.title, "Task title", 200),
      description: optionalText(input.description, "Task description"),
      assigneeId, status: assigneeId ? "assigned" : "open", createdBy: actorId,
      createdAt: now, updatedAt: now, acceptedAt: null, acceptedBy: null,
      blocker: "", handoff: null, evidence: "", delivery: null, completedAt: null, sourceMessageId,
      kind, covers, outcome: null, fileId: null, milestoneId,
      ...(dependsOn.length ? { dependsOn } : {}),
      ...(scopes.length ? { writeScopes: scopes } : {}),
    }, "created", actorId, "", true);
  }
  update(channelId, id, agent, input) {
    const actorId = this.actor(channelId, agent), task = this.raw(channelId, id), was = task.id;
    if (!Number.isSafeInteger(input.version) || input.version !== task.version)
      fail(409, "Task changed or version missing; fetch the current task before updating");
    const action = input.action, human = actorId === "human", owner = task.assigneeId === actorId;
    // The team lead (the orchestrator, or the oldest agent when there is none) controls the whole list.
    const manager = human || this.channels.teamLeadId(channelId) === actorId;
    if (["accept", "accept_handoff", "resume"].includes(action)) {
      const ch = this.channels.channel(channelId);
      if (ch.pausedAt != null || ch.stoppingAt != null || ch.stoppedAt != null)
        fail(409, "Resume the project before starting work.");
    }
    const note = optionalText(input.note, "Action note");
    const ownerOrHuman = () => { if (!human && !owner) fail(403, "Only the task owner or human can do this"); };
    const ownerOrManager = () => { if (!manager && !owner) fail(403, "Only the task owner, the team lead or the human can do this"); };
    let before = null;
    if (terminal.has(task.status) && !["reopen", "recheck"].includes(action)) fail(409, "Reopen this task before changing it");
    if (!human && task.rechecking && (action === "cancel" || action === "edit"))
      fail(403, "Only the human can change or cancel an outstanding recheck.");
    // Existing assignments can still be delegated after a promotion or mode change.
    if (["accept", "accept_handoff", "complete"].includes(action) || (owner && action === "resume"))
      this.requireWorker(channelId, actorId);
    switch (action) {
      case "edit":
        if (!manager && !owner && task.createdBy !== actorId) fail(403, "Only the creator, owner, team lead or human can edit a task");
        if (input.title !== undefined) task.title = string(input.title, "Task title", 200);
        if (input.description !== undefined) task.description = optionalText(input.description, "Task description");
        if (input.id !== undefined) {
          if (input.id === null || (typeof input.id === "string" && !input.id.trim())) fail(400, "A task needs an ID; choose one or leave it as it is");
          task.id = this.cleanId(channelId, input.id, task.id);
        }
        // null clears the kind; leaving it out keeps it.
        if (Object.hasOwn(input, "kind")) task.kind = this.kind(input.kind);
        if (input.covers !== undefined) task.covers = this.references(channelId, "covers", input.covers, task.id, was);
        for (const key of ["writeScopes", "dependsOn"]) {
          if (input[key] === undefined) continue;
          const values = key === "writeScopes" ? writeScopes(input[key]) : this.references(channelId, key, input[key], task.id, was);
          if (JSON.stringify(task[key] || []) === JSON.stringify(values)) continue;
          if (task.acceptedAt != null) ownerOrManager();
          if (values.length) task[key] = values;
          else delete task[key];
        }
        // null unschedules it; leaving it out keeps it.
        if (Object.hasOwn(input, "milestoneId")) task.milestoneId = this.channels.milestones.schedulable(channelId, input.milestoneId);
        if (task.covers?.length && !CHECK_KINDS.has(task.kind)) {
          if (input.covers?.length) fail(400, "Only review and verify tasks name the tasks they check (covers)");
          task.covers = [];
        }
        break;
      case "assign":
        if (input.returningSeat !== undefined) {
          const c = this.channels, ch = c.channel(channelId);
          if (!human || !input.returningSeat || input.returningSeat !== task.assigneeSeatId || task.handoff ||
              c.periods.grant(channelId, task.assigneeId) || !c.periods.grant(channelId, input.assigneeId) ||
              c.seats.get(channelId, input.returningSeat).agentId !== input.assigneeId || ch.pausedAt != null)
            fail(409, "The returning session or task changed. Check current ownership first.");
        }
        if (!manager && !((!task.assigneeId || task.status === "assigned") && task.createdBy === actorId))
          fail(403, "Use a handoff for accepted work; only the team lead or the human can override ownership");
        if (task.acceptedAt != null && !note) fail(400, "Explain the ownership override");
        // Unassigning is deliberate: a missing field is a mistake, not a request to unassign.
        if (!Object.hasOwn(input, "assigneeId")) fail(400, "Say who gets the task with assigneeId; send null to unassign it");
        task.assigneeId = this.assignee(channelId, input.assigneeId);
        task.status = task.assigneeId ? "assigned" : "open";
        task.acceptedAt = task.acceptedBy = null;
        task.handoff = null; task.blocker = "";
        break;
      case "accept":
        if (!["open", "assigned"].includes(task.status)) fail(409, "Task is not awaiting acceptance");
        if (task.assigneeId && !owner) fail(403, "Only the assigned member can accept; the human cannot accept for an agent");
        task.assigneeId = actorId; task.acceptedBy = actorId;
        task.acceptedAt = this.channels.now(); task.status = "in_progress";
        break;
      case "decline":
        if (task.status !== "assigned" || !owner) fail(403, "Only the assignee can decline a pending assignment");
        if (!note) fail(400, "Explain why you declined");
        task.assigneeId = null; task.status = "open";
        break;
      case "block":
      case "resume":
        ownerOrManager();
        if (!["in_progress", "blocked"].includes(task.status)) fail(409, "Accept the task before updating progress");
        task.blocker = action === "block" ? string(input.note, "Blocker", 8000) : "";
        task.status = action === "block" ? "blocked" : "in_progress";
        break;
      case "handoff": {
        ownerOrHuman();
        if (!["in_progress", "blocked"].includes(task.status)) fail(409, "Accept the task before handing it off");
        const to = this.assignee(channelId, input.to);
        if (!to || to === task.assigneeId) fail(400, "Choose a different active recipient");
        task.handoff = { to, from: task.assigneeId, proposedBy: actorId, note: string(input.note, "Handoff context and next steps", 8000), createdAt: this.channels.now(), previousStatus: task.status };
        task.status = "handoff_pending";
        break;
      }
      case "accept_handoff":
      case "decline_handoff":
      case "cancel_handoff":
        if (task.status !== "handoff_pending" || !task.handoff) fail(409, "No pending handoff");
        if (action === "cancel_handoff") ownerOrManager();
        else if (task.handoff.to !== actorId) fail(403, "Only the handoff recipient can respond");
        if (action === "decline_handoff" && !note) fail(400, "Explain why you declined the handoff");
        if (action === "accept_handoff") {
          task.assigneeId = actorId; task.acceptedBy = actorId; task.acceptedAt = this.channels.now();
          task.status = "in_progress"; task.blocker = "";
        } else task.status = task.handoff.previousStatus;
        task.handoff = null;
        break;
      case "complete": {
        ownerOrManager();
        if (!["in_progress", "blocked"].includes(task.status)) fail(409, "Accept work and resolve any handoff before completing it");
        // Documents and checks are usually not code, so they default to not_applicable.
        const delivery = (fallback) => {
          const value = input.delivery == null || input.delivery === "" ? fallback : input.delivery;
          if (!["implemented", "committed", "live", "not_applicable"].includes(value)) fail(400, "Specify completion stage: implemented, committed, live or not_applicable");
          return value;
        };
        if (DOCUMENT_CATEGORY[task.kind]) {
          // The document is the deliverable: register it in Files, linked to this task.
          const files = this.channels.files;
          const known = input.fileId == null || input.fileId === "" ? null : files.find(channelId, string(input.fileId, "fileId", 40));
          if (!known && (input.file == null || input.file === "")) fail(400, `Completing a ${task.kind} task needs its document: give file (a path) or fileId`);
          const path = known ? known.path : string(input.file, "file", 4000);
          const name = human ? "Human" : memberName(this.channels.agent(channelId, actorId));
          const found = files.locate(channelId, path);
          // A refresh report must have the shape research-refresh-contract.md asks for.
          this.channels.research?.checkReport(channelId, task, found);
          task.evidence = input.evidence == null || input.evidence === "" ? `Document: ${found.relPath}` : string(input.evidence, "Completion evidence", 8000);
          task.delivery = delivery("not_applicable");
          // A document already in Files keeps its title and description, however it's named here.
          const prior = known?.registered ? known : files.registration(channelId, path);
          before = () => {
            const { file, event } = files.store(channelId, path, {
              title: prior ? prior.title : null, category: DOCUMENT_CATEGORY[task.kind],
              description: prior?.description || "", taskId: task.id, by: actorId, byName: name, publish: false,
              // Requirements and designs are the canonical references; research stays a working document.
              key: task.kind !== "research",
            });
            task.fileId = file.id;
            return [event];
          };
        } else if (CHECK_KINDS.has(task.kind)) {
          if (!["pass", "fail"].includes(input.outcome)) fail(400, `Completing a ${task.kind} task needs outcome: pass or fail`);
          task.outcome = input.outcome;
          task.evidence = string(input.evidence, "Completion evidence", 8000);
          task.delivery = delivery("not_applicable");
        } else {
          task.evidence = string(input.evidence, "Completion evidence", 8000);
          task.delivery = delivery(undefined);
        }
        delete task.rechecking;
        task.completedAt = this.channels.now(); task.status = "completed"; task.blocker = "";
        break;
      }
      case "cancel":
        ownerOrManager();
        if (!note) fail(400, "Explain the cancellation");
        task.status = "cancelled"; task.handoff = null;
        break;
      case "recheck":
      case "reopen":
        if (action === "recheck") {
          if (!manager) fail(403, "Only the lead or human can request a recheck");
          const readiness = this.get(channelId, was).readiness;
          if (readiness.approvals?.length) fail(409, readiness.reasons[0]);
          if (!CHECK_KINDS.has(task.kind) || task.status !== "completed" || !["failed", "stale"].includes(readiness.state))
            fail(409, "Only failed or outdated reviews and verifications can be rechecked.");
          task.rechecking = { previous: task.outcome, evidence: task.evidence, requestedBy: actorId, note };
          // A recheck may add the repair to its scope, never discard the original subjects.
          if (input.covers !== undefined) {
            const repairs = this.references(channelId, "covers", input.covers, task.id);
            const combined = [...new Set([...(task.covers || []), ...repairs])];
            if (combined.length > 50) fail(400, "Use a separate verification for additional fixes beyond 50 subjects.");
            task.covers = combined;
          }
        } else if (!human) fail(403, "Only the human can reopen completed or cancelled work");
        if (!terminal.has(task.status)) fail(409, "Task is already open");
        if (!note) fail(400, "Explain what remains to be done");
        task.status = "open"; task.assigneeId = null; task.acceptedAt = task.acceptedBy = null;
        task.evidence = ""; task.delivery = task.completedAt = null; task.blocker = "";
        if (task.outcome !== undefined) task.outcome = null;
        if (task.fileId !== undefined) task.fileId = null;
        break;
      default: fail(400, "Unknown task action");
    }
    task.version++; task.updatedAt = this.channels.now();
    // A refresh settles with its task, in the same transaction.
    const settle = this.channels.research?.taskChange(channelId, task, action, note), first = before;
    if (settle) before = () => [...(first ? first() : []), ...settle()];
    return this.commit(task, action, actorId, note, false, was, before);
  }
  acknowledge(channelId, agent, eventId, input = {}) {
    const actorId = this.actor(channelId, agent);
    const message = this.channels.get("SELECT * FROM channel_events WHERE id=? AND channelId=? AND type='message'", eventId, channelId);
    if (!message || (message.recipientId && message.recipientId !== actorId)) fail(404, "Received message not found");
    if (message.authorId === actorId) fail(400, "You cannot acknowledge your own message");
    const prior = this.channels.get("SELECT * FROM channel_acknowledgments WHERE eventId=? AND actorId=?", eventId, actorId);
    if (prior) return prior;
    const ack = { eventId, actorId, note: optionalText(input.note, "Acknowledgment note", 2000), createdAt: this.channels.now() };
    let event;
    this.channels.db.exec("SAVEPOINT channel_tasks_change");
    try {
      this.channels.run("INSERT INTO channel_acknowledgments VALUES(?,?,?,?)", eventId, actorId, ack.note, ack.createdAt);
      event = this.channels.event(channelId, "message.acknowledged", ack, actorId, message.recipientId ? message.authorId : null, false);
      this.channels.db.exec("RELEASE channel_tasks_change");
    } catch (error) { this.channels.db.exec("ROLLBACK TO channel_tasks_change; RELEASE channel_tasks_change"); throw error; }
    this.channels.emit("event", event);
    return ack;
  }
  decorate(events) {
    return events.map((e) => e.type === "message" ? { ...e, acknowledgments: this.channels.all("SELECT * FROM channel_acknowledgments WHERE eventId=? ORDER BY createdAt,actorId", e.id) } : e);
  }
}

export function taskInstructions(api, prefix = "COB") {
  return `## Shared tasks, acknowledgment and handoff
GET ${api}/tasks for the shared task list (also in the channel snapshot). Tasks are visible to every member; never copy a DM or secret into a task. Reference only broadcast messages with sourceMessageId.
POST ${api}/tasks with {"title":"Concrete deliverable","description":"Scope, owned files, dependencies and acceptance checks","assigneeId":"MEMBER_ID_OR_human"}. Omit assigneeId for unassigned work. Assignment requests responsibility; it does not imply acceptance.
On create or edit, declare prerequisites in "dependsOn":["${prefix}-7"] and exclusive "writeScopes":["src/login","@ios-simulator"]. Use relative files or directories, . for all files, or @names for shared resources. Channels sharing a project folder check reservations together. Accept a ready task before writing. Blockers and handoffs normally keep their scopes. After Continue check readiness.holdsScopes and reclaim released scopes by accepting the assignment or handoff, or resuming blocked work. Coordinate a release before editing scopes or reassigning. Check readiness.reasons for conflicts or changed inputs. Recheck changed inputs and resume before completing. Replace either list with [] to clear it.
For expensive checks, batch related work in one verify task. Put its IDs in both covers and dependsOn to wait for completion. Run focused checks first and reuse current evidence. For failed or stale results, ask the lead to request a recheck on the original task. A separate pass cannot clear it. Respect human holds.
Every task has exactly one ID, unique in this channel, such as ${prefix}-7: the prefix the human set in Settings, a dash and a number. Leave "id" out and the server gives the task the next number. If this project has its own naming convention for tasks, pass "id" to follow it, for example "id":"STAI-123" for a ticket that already has that ID. An ID is 1 to 40 letters, digits, dots, dashes or underscores. Never put an ID, step number or plan code in a title; the title says what the work is. Anyone who may edit a task may change a task's ID with action edit and "id" when the situation calls for it, such as to match the project's naming or to take a code out of a title. Use task IDs when you talk about tasks in messages.
GET ${api}/tasks/TASK_ID for its current version. POST to that URL with {"version":CURRENT_VERSION,"action":"accept"} to explicitly accept your assignment or claim an open task. Only the assignee can accept. A read receipt or message acknowledgment never accepts a task. Use action decline with note if you cannot take an assignment.
The team lead (see Team lead below) controls the whole task list; everyone else keeps to their own tasks and tells the team lead about duplicates or stale tasks.
Give a task a kind when one fits, with "kind" on create or edit: research, requirements, design, build, review or verify. Leave it out (or send null) when none fits. A research, requirements or design task finishes with a document: complete it with "file" (the document's path) or "fileId", and the server registers it in the Files tab. A review or verify task names the tasks it checks in "covers" (task IDs) and completes with "outcome" pass or fail plus evidence. Whoever built the work should not be the one who checks it.
Task actions: edit (title/description/id/kind/covers/milestoneId), assign (assigneeId; only the human or the team lead can override accepted ownership, with note), block (note required), resume, handoff (to: member ID or human, note: work done, files owned, remaining steps, dependencies and evidence). The current owner stays responsible until the recipient sends accept_handoff. Only that recipient may accept_handoff or decline_handoff (note required); the owner, team lead or human may cancel_handoff. Do not start overlapping work before the handoff is accepted. Use action complete with evidence and delivery: implemented, committed, live, or not_applicable. Evidence should identify checks, artifacts, commits and remaining deployment work as applicable; do not label implemented changes as live. Owner, team lead or human may cancel with note; only the human may reopen with note. Use action recheck with a note as lead to reopen a failed or stale check for fresh evidence. A human-only question blocking work needs explicit approval before work can proceed. Every task change requires the current version. On 409, fetch the task and reconcile; do not blindly retry or overwrite another agent's changes.
To explicitly acknowledge a received message without taking responsibility, POST ${api}/messages/MESSAGE_EVENT_ID/ack with {"note":"Optional clarification"}. This records only your acknowledgment, not consent, task acceptance or completion. It is idempotent. For responsibility, accept the actual task. Task and acknowledgment events appear in channel history; process them along with messages. On leave, hand off or tell the human which tasks need reassignment. An ended or archived channel keeps task history read-only.\n\n`;
}
