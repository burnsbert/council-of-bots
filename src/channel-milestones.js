import { fail, string } from "./store.js";
import { compareResults } from "./task-readiness.js";
import { uncoveredChanges } from "./work-coverage.js";

const optionalText = (value, label, max) => value == null || value === "" ? "" : string(value, label, max);
const finished = (task) => task.status === "completed" || task.status === "cancelled";

// A new pass may refresh stale coverage. Failed checks need a deliberate
// recheck of the original task, even if another test covers the same code.
export function outstandingChecks(tasks) {
  const checked = tasks.filter((t) => t.status === "completed" && t.outcome);
  const key = (t) => JSON.stringify([t.milestoneId, t.kind, [...(t.covers ?? [])].sort()]);
  const passes = new Map();
  for (const t of checked) {
    if (t.outcome !== "pass" || !t.covers?.length || t.readiness.state === "stale") continue;
    const old = passes.get(key(t));
    if (!old || compareResults(t, old) > 0) passes.set(key(t), t);
  }
  return checked.filter((t) => {
    if (t.outcome === "fail") return true;
    if (t.readiness.state !== "stale") return false;
    const newer = passes.get(key(t));
    return !newer || compareResults(newer, t) <= 0;
  });
}
// The event each action writes, as milestone.<name>.
const EVENT = {
  create: "created", edit: "edited", move: "moved", start: "started", complete: "completed", drop: "dropped", reopen: "reopened",
  confirm: "confirmed", undo: "undone", object: "objected", withdraw_objection: "objection_withdrawn",
};
// Actions that change the plan, which the team lead's are tentative without an orchestrator.
const CHANGES = new Set(["create", "edit", "move", "start", "complete", "drop", "reopen"]);

// The project's milestones, in order: each is a stage with an outcome that
// says when it's done. The team lead and the human change them. With no
// orchestrator the human co-leads, so the lead's changes take effect at once
// but stay tentative until the human confirms or undoes them, and the other
// agents may object. More than half of them objecting makes a change contested.
export class ChannelMilestones {
  constructor(channels) {
    this.channels = channels;
    channels.db.exec(`CREATE TABLE IF NOT EXISTS channel_milestones(
      channelId TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      id TEXT NOT NULL COLLATE NOCASE, version INTEGER NOT NULL, position INTEGER NOT NULL,
      data TEXT NOT NULL, PRIMARY KEY(channelId,id))`);
  }
  rows(channelId) {
    return this.channels.all("SELECT position,data FROM channel_milestones WHERE channelId=? ORDER BY position,rowid", channelId)
      .map((r) => ({ ...JSON.parse(r.data), position: r.position }));
  }
  get(channelId, id) {
    const row = typeof id === "string" && this.channels.get("SELECT position,data FROM channel_milestones WHERE channelId=? AND id=?", channelId, id.trim());
    if (!row) fail(404, "Milestone not found in this channel");
    return { ...JSON.parse(row.data), position: row.position };
  }
  // The other active agents whose objections count, and the lead.
  team(channelId) {
    const leadId = this.channels.teamLeadId(channelId);
    const orchestrator = leadId != null && this.channels.channel(channelId).orchestratorId === leadId;
    const others = new Set(this.channels.all("SELECT a.id FROM agents a JOIN channel_period_bindings b ON b.agentId=a.id AND b.revokedAt IS NULL WHERE a.channelId=? AND a.leftAt IS NULL AND a.id<>?", channelId, leadId ?? "").map((r) => r.id));
    return { leadId, orchestrator, others };
  }
  // Contested once more than half of the other active agents object. An
  // agent who has left no longer counts, on either side.
  contested(tentative, others) {
    const counted = tentative.objections.filter((o) => others.has(o.by)).length;
    return others.size > 0 && counted * 2 > others.size;
  }
  // What readers see: the stored milestone plus progress worked out now.
  present(m, tasks, team) {
    const mine = tasks.filter((t) => t.milestoneId && t.milestoneId.toLowerCase() === m.id.toLowerCase());
    const verify = mine.filter((t) => t.kind === "verify" && t.status === "completed" && t.outcome)
      .sort((a, b) => compareResults(b, a))[0];
    const blockers = [
      ...mine.filter((t) => !finished(t)).map((t) => ({ id: t.id, reason: "unfinished" })),
      ...outstandingChecks(mine).map((t) => ({ id: t.id, reason: t.outcome === "fail" ? "failed" : "stale" })),
      ...uncoveredChanges(mine).map(t => ({ id: t.id, reason: "unverified" })),
      ...mine.filter((t) => t.status === "completed" && !t.outcome && t.readiness.state === "stale")
        .map((t) => ({ id: t.id, reason: "stale" })),
    ];
    return {
      ...m,
      blockers,
      tasks: { total: mine.filter((t) => t.status !== "cancelled").length, finished: mine.filter((t) => t.status === "completed").length },
      lastVerify: verify ? { taskId: verify.id, outcome: verify.readiness.state === "stale" ? "stale" : verify.outcome } : null,
      ...(m.tentative ? { tentative: { ...m.tentative, contested: this.contested(m.tentative, team.others) } } : {}),
    };
  }
  list(channelId, tasks = this.channels.tasks.list(channelId)) {
    this.channels.channel(channelId);
    const team = this.team(channelId);
    return this.rows(channelId).map((m) => this.present(m, tasks, team));
  }
  view(channelId, id) {
    return this.present(this.get(channelId, id), this.channels.tasks.list(channelId), this.team(channelId));
  }
  // Renumber positions 0..n-1 in the given order.
  renumber(channelId, ordered) {
    ordered.forEach((m, i) => { if (m.position !== i) this.channels.run("UPDATE channel_milestones SET position=? WHERE channelId=? AND id=?", i, channelId, m.id); m.position = i; });
  }
  // The order with id placed before `before` (another milestone's ID), at a
  // numeric position, or at the end.
  place(channelId, id, { before, position }) {
    const rest = this.rows(channelId).filter((m) => m.id.toLowerCase() !== id.toLowerCase());
    let index = rest.length;
    if (before != null && before !== "") {
      const target = this.get(channelId, before);
      if (target.id.toLowerCase() === id.toLowerCase()) fail(400, "A milestone can't move before itself");
      index = rest.findIndex((m) => m.id.toLowerCase() === target.id.toLowerCase());
    } else if (position != null) {
      if (!Number.isSafeInteger(position) || position < 0) fail(400, "position must be a whole number from 0");
      index = Math.min(position, rest.length);
    }
    return { rest, index };
  }
  activeOther(channelId, id) {
    return this.rows(channelId).find((m) => m.status === "active" && m.id.toLowerCase() !== id.toLowerCase());
  }
  // Write the milestone (and any reorder) and its event in one transaction.
  // work() runs inside it and returns { milestone, action, payload, order? }.
  write(channelId, agent, work) {
    const c = this.channels;
    const events = [];
    let result;
    c.db.exec("SAVEPOINT channel_milestones_change");
    try {
      const actorId = c.tasks.actor(channelId, agent);
      result = work(actorId, c.now(), events);
      const { milestone: m } = result;
      const { position, tasks, lastVerify, ...stored } = m;
      if (stored.tentative) delete stored.tentative.contested;
      c.run(`INSERT INTO channel_milestones(channelId,id,version,position,data) VALUES(?,?,?,?,?) ON CONFLICT(channelId,id)
        DO UPDATE SET version=excluded.version,position=excluded.position,data=excluded.data`,
        channelId, m.id, m.version, position, JSON.stringify(stored));
      if (result.order) this.renumber(channelId, result.order.map((x) => x.id.toLowerCase() === m.id.toLowerCase() ? m : x));
      const milestone = this.view(channelId, m.id);
      result.milestone = milestone;
      events.push(c.event(channelId, "milestone." + EVENT[result.action], { milestone, actorId, note: result.note || "", ...result.payload }, actorId, null, false));
      c.db.exec("RELEASE channel_milestones_change");
    } catch (error) { c.db.exec("ROLLBACK TO channel_milestones_change; RELEASE channel_milestones_change"); throw error; }
    for (const event of events) c.emit("event", event);
    return result.milestone;
  }
  // Record the lead's change as tentative, keeping what to restore on undo.
  // A further change before the human answers keeps the first restore point,
  // so undo goes back to what was last settled, and starts the objections afresh.
  mark(m, action, actorId, now, before) {
    const previous = m.tentative ? m.tentative.previous : before;
    m.tentative = { action, by: actorId, at: now, previous, objections: [] };
  }
  create(channelId, agent, input) {
    return this.write(channelId, agent, (actorId, now) => {
      const team = this.lead(channelId, actorId);
      const { count } = this.channels.get("SELECT COUNT(*) AS count FROM channel_milestones WHERE channelId=?", channelId);
      const id = `M-${count + 1}`;
      const { rest, index } = this.place(channelId, id, input);
      const m = {
        channelId, id, version: 1, position: index,
        title: string(input.title, "Milestone title", 200), outcome: string(input.outcome, "Done when", 4000),
        status: "planned", evidence: "", createdBy: actorId, createdAt: now, updatedAt: now,
        startedAt: null, completedAt: null, droppedAt: null, completedWithoutVerify: false, tentative: null, notes: [],
      };
      if (this.tentative(team, actorId)) this.mark(m, "create", actorId, now, { status: null });
      const order = [...rest]; order.splice(index, 0, m);
      return { milestone: m, action: "create", order };
    });
  }
  // Only the team lead and the human change the plan.
  lead(channelId, actorId) {
    const team = this.team(channelId);
    if (actorId !== "human" && actorId !== team.leadId) fail(403, "Only the team lead or the human can change milestones; suggest changes in the channel");
    return team;
  }
  tentative(team, actorId) { return actorId !== "human" && actorId === team.leadId && !team.orchestrator; }
  update(channelId, id, agent, input) {
    return this.write(channelId, agent, (actorId, now) => {
      const m = this.get(channelId, id), action = input.action, human = actorId === "human";
      if (!Number.isSafeInteger(input.version) || input.version !== m.version) fail(409, "Milestone changed or version missing; fetch it and reconcile before updating");
      if (!EVENT[action] || action === "create") fail(400, "Unknown milestone action");
      const team = CHANGES.has(action) || action === "undo" ? this.lead(channelId, actorId) : this.team(channelId);
      const before = { status: m.status, position: m.position, title: m.title, outcome: m.outcome, startedAt: m.startedAt, completedAt: m.completedAt, droppedAt: m.droppedAt, evidence: m.evidence, completedWithoutVerify: m.completedWithoutVerify };
      const note = () => string(input.note, "Note", 4000);
      let order = null, payload = {}, text = "";
      switch (action) {
        case "edit":
          if (input.title !== undefined) m.title = string(input.title, "Milestone title", 200);
          if (input.outcome !== undefined) m.outcome = string(input.outcome, "Done when", 4000);
          break;
        case "move": {
          if (input.before == null && input.position == null) fail(400, "Say where it goes: before (a milestone ID) or position");
          const placed = this.place(channelId, m.id, input);
          order = [...placed.rest]; order.splice(placed.index, 0, m);
          if (placed.index === m.position) fail(409, `${m.id} is already there`);
          m.position = placed.index;
          break;
        }
        case "start": {
          if (m.status !== "planned") fail(409, "Only a planned milestone can start");
          const active = this.activeOther(channelId, m.id);
          if (active) fail(409, `${active.id} is still active; complete or drop it first`);
          m.status = "active"; m.startedAt = now;
          break;
        }
        case "complete": {
          if (m.status !== "active") fail(409, "Only the active milestone can be completed");
          m.evidence = string(input.evidence, "Completion evidence", 8000);
          const { lastVerify, blockers } = this.view(channelId, m.id);
          const verified = lastVerify?.outcome === "pass" && !blockers.length;
          if (!human && blockers.length)
            fail(409, `Cannot complete ${m.id}. ${blockers.slice(0, 6).map((b) => b.id + " is " + b.reason).join(", ")}. Finish outstanding work or request a focused recheck.`, { blockers });
          if (!human && lastVerify?.outcome === "stale")
            fail(409, `The latest verify task, ${lastVerify.taskId}, is stale. Recheck the changed work or ask the human to complete the milestone anyway.`);
          if (!verified && !human) fail(409, lastVerify ? `The latest verify task, ${lastVerify.taskId}, failed. Fix the work and verify it again, or ask the human to complete the milestone anyway` : "Add a verify task to this milestone and complete it with a pass first, or ask the human to complete the milestone anyway");
          m.completedWithoutVerify = !verified;
          m.status = "done"; m.completedAt = now;
          break;
        }
        case "drop": {
          if (!["planned", "active"].includes(m.status)) fail(409, "Only a planned or active milestone can be dropped");
          text = note();
          payload.unscheduled = this.unschedule(channelId, m.id, now);
          m.status = "dropped"; m.droppedAt = now;
          break;
        }
        case "reopen":
          if (!["done", "dropped"].includes(m.status)) fail(409, "Only a done or dropped milestone can be reopened");
          text = note();
          m.status = "planned"; m.completedAt = m.droppedAt = null; m.evidence = ""; m.completedWithoutVerify = false;
          break;
        case "confirm":
          if (!human) fail(403, "Only the human can confirm the team lead's change");
          if (!m.tentative) fail(409, "This milestone has no tentative change");
          payload.confirmed = m.tentative.action;
          m.tentative = null;
          break;
        case "undo": {
          if (!m.tentative) fail(409, "This milestone has no tentative change");
          text = human ? optionalText(input.note, "Note", 4000) : note();
          const previous = m.tentative.previous;
          payload.undone = m.tentative.action;
          if (previous.status == null) {
            // Undoing a new milestone drops it, keeping the record.
            payload.unscheduled = this.unschedule(channelId, m.id, now);
            m.status = "dropped"; m.droppedAt = now;
          } else {
            if (previous.status === "active" && m.status !== "active") {
              const active = this.activeOther(channelId, m.id);
              if (active) fail(409, `${active.id} is active now; settle it before undoing this change`);
            }
            Object.assign(m, { status: previous.status, title: previous.title, outcome: previous.outcome, startedAt: previous.startedAt, completedAt: previous.completedAt, droppedAt: previous.droppedAt, evidence: previous.evidence, completedWithoutVerify: previous.completedWithoutVerify });
            if (previous.position !== m.position) {
              const placed = this.place(channelId, m.id, { position: previous.position });
              order = [...placed.rest]; order.splice(placed.index, 0, m); m.position = placed.index;
            }
          }
          m.tentative = null;
          break;
        }
        case "object":
        case "withdraw_objection": {
          if (human || actorId === team.leadId) fail(403, "Only the other agents object to the team lead's change; the human confirms or undoes it");
          if (!m.tentative) fail(409, "This milestone has no tentative change");
          const was = this.contested(m.tentative, team.others);
          if (action === "object") {
            if (m.tentative.objections.some((o) => o.by === actorId)) fail(409, "You have already objected to this change");
            text = string(input.reason, "Reason", 2000);
            m.tentative.objections.push({ by: actorId, reason: text, at: now });
          } else {
            if (!m.tentative.objections.some((o) => o.by === actorId)) fail(409, "You have not objected to this change");
            m.tentative.objections = m.tentative.objections.filter((o) => o.by !== actorId);
          }
          const is = this.contested(m.tentative, team.others);
          if (is !== was) payload.contested = is;
          break;
        }
      }
      if (CHANGES.has(action)) {
        if (this.tentative(team, actorId)) this.mark(m, action, actorId, now, before);
        // The human taking a change on settles whatever was tentative.
        else if (human && m.tentative) { payload.confirmed = m.tentative.action; m.tentative = null; }
      }
      if (text && ["drop", "reopen", "undo"].includes(action)) m.notes.push({ action, by: actorId, text, at: now });
      m.version++; m.updatedAt = now;
      return { milestone: m, action, payload, order, note: text };
    });
  }
  // A dropped milestone's unfinished tasks become unscheduled. Returns which, with their owners.
  unschedule(channelId, milestoneId, now) {
    const c = this.channels, moved = [];
    for (const task of c.tasks.rows(channelId)) {
      if (!task.milestoneId || task.milestoneId.toLowerCase() !== milestoneId.toLowerCase() || finished(task)) continue;
      task.milestoneId = null; task.version++; task.updatedAt = now;
      c.run("UPDATE channel_tasks SET version=?,data=? WHERE channelId=? AND id=?", task.version, JSON.stringify(task), channelId, task.id);
      moved.push({ id: task.id, assigneeId: task.assigneeId });
    }
    return moved;
  }
  // The milestone a task may be scheduled in: one that is planned or active.
  schedulable(channelId, id) {
    if (id == null || id === "") return null;
    const m = this.get(channelId, string(id, "milestoneId", 40));
    if (!["planned", "active"].includes(m.status)) fail(409, `${m.id} is ${m.status}; schedule tasks only in a planned or active milestone`);
    return m.id;
  }
}

// What a joining agent is told about milestones.
export function milestoneInstructions(api) {
  return `## Milestones
Milestones are the project's stages, in order. Each has an outcome that says when it is done ("done when"), and one at a time is active. GET ${api}/milestones lists them with their progress (also in the channel snapshot). Schedule a task in one with action edit and "milestoneId" on the task (null unschedules it).
Only the team lead and the human change milestones: POST ${api}/milestones with {"title":"Short name","outcome":"Done when ...","before":"M-2"} (before is optional; the default is the end), and POST ${api}/milestones/M-1 with {"version":CURRENT_VERSION,"action":"..."}: edit (title, outcome), move (before or position), start (only when no other milestone is active), complete (evidence; finish all scheduled tasks, resolve failed or stale checks and pass the latest verification. Use verify.covers in this milestone for every delivered build or untyped implementation), drop (note; its unfinished tasks become unscheduled) or reopen (note). Nothing starts the next milestone automatically: the lead replans, then starts the next one.
With no orchestrator, the team lead's milestone changes take effect at once but are tentative until the human confirms them. Any other agent may object to a tentative change with action object and {"reason":"..."}, or take it back with withdraw_objection. When more than half of the other agents object, the change is contested: the lead starts no new work that depends on it, sets out the objections in the channel, and discusses them, then revises the change, withdraws it (action undo with a note), or leaves it for the human. The human may confirm or undo any tentative change.
Other agents: suggest milestone changes to the team lead in the channel.

`;
}
