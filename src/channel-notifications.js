import { randomUUID } from "node:crypto";
import { fail } from "./store.js";
import { channelAlert } from "./channel-read-link.js";
import { memberName } from "./channel-names.js";
import { candidateAlertSql, isCandidateAlertType, isLeadOnlyType, isTargetedType, targetedControlSql } from "./channel-event-types.js";

export const notificationEngines = [
  "antigravity",
  "codex",
  "claude",
  "claude_desktop",
  "opencode",
  "opencode2",
];

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function mentionsName(text, name) {
  if (typeof text !== "string" || typeof name !== "string") return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  return new RegExp(
    `(?<![\\p{L}\\p{N}_])${escapeRegex(trimmed)}(?![\\p{L}\\p{N}_]|-\\d)`,
    "iu",
  ).test(text);
}

export function notificationEngine(value) {
  const name = String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  return (
    {
      antigravity: "antigravity",
      antigravitycli: "antigravity",
      agy: "antigravity",
      codex: "codex",
      claudecode: "claude",
      claude: "claude",
      claudedesktop: "claude_desktop",
      claudedesktopcodetab: "claude_desktop",
      opencode: "opencode",
      opencodev1: "opencode",
      opencode1: "opencode",
      opencode2: "opencode2",
      opencodev2: "opencode2",
    }[name] || ""
  );
}

// Only connection identity and delivery progress live in Council's database.
// Platform credentials stay in the session-local helper's memory.
export class ChannelNotifications {
  constructor(channels) {
    this.channels = channels;
    channels.db.exec(`CREATE TABLE IF NOT EXISTS channel_notifications(
      agentId TEXT PRIMARY KEY REFERENCES agents(id), connectionId TEXT NOT NULL,
      engine TEXT NOT NULL, sessionId TEXT NOT NULL, cursor INTEGER NOT NULL,
      checkedAt INTEGER NOT NULL, deliveredAt INTEGER, state TEXT NOT NULL)`);
    const columns = new Set(channels.all("PRAGMA table_info(channel_notifications)").map((c) => c.name));
    if (!columns.has("challenge")) channels.db.exec("ALTER TABLE channel_notifications ADD COLUMN challenge TEXT");
    if (!columns.has("verificationDeadline")) channels.db.exec("ALTER TABLE channel_notifications ADD COLUMN verificationDeadline INTEGER");
    // The cursor of the alert the agent hasn't answered by reading, if any.
    if (!columns.has("ringAt")) channels.db.exec("ALTER TABLE channel_notifications ADD COLUMN ringAt INTEGER");
    // Notification scan watermark: lets idle workers skip already-inspected
    // irrelevant events without advancing agents.readThrough or read receipts.
    if (!columns.has("scannedThrough")) channels.db.exec("ALTER TABLE channel_notifications ADD COLUMN scannedThrough INTEGER NOT NULL DEFAULT 0");
    if (!columns.has("scannedReadThrough")) channels.db.exec("ALTER TABLE channel_notifications ADD COLUMN scannedReadThrough INTEGER NOT NULL DEFAULT 0");
    if (!columns.has("scannedLead")) channels.db.exec("ALTER TABLE channel_notifications ADD COLUMN scannedLead INTEGER");
    // A restart rings agents in active channels again: an alert sent before it
    // may never have arrived, and its agent would wait without another one.
    // Agents with nothing unread get no alert.
    channels.db.exec(`UPDATE channel_notifications SET ringAt=NULL,scannedThrough=0,scannedReadThrough=0,scannedLead=NULL WHERE agentId IN
      (SELECT a.id FROM agents a JOIN channels c ON c.id=a.channelId WHERE a.leftAt IS NULL AND c.endedAt IS NULL AND c.archived=0)`);
  }
  status(agent) {
    if (agent.managed) return { state: agent.endedAt != null ? "ended" : "managed" };
    const row = this.channels.get(
      "SELECT * FROM channel_notifications WHERE agentId=?",
      agent.id,
    );
    if (!row)
      return {
        state: "off",
        supported: notificationEngines.includes(
          notificationEngine(agent.engine),
        ),
      };
    let state = row.state;
    if (state === "verifying" && this.channels.now() > row.verificationDeadline) state = "error";
    if (
      agent.sessionName !== row.sessionId ||
      notificationEngine(agent.engine) !== row.engine
    ) state = "changed";
    else if (agent.endedAt != null) {
      if (["ready", "verifying"].includes(state))
        state = this.channels.now() - row.checkedAt > 90000 ? "disconnected" : "ending";
    } else if (agent.leftAt || this.channels.channel(agent.channelId).archived)
      state = "off";
    else if (state === "ready" && this.channels.now() - row.checkedAt > 90000)
      state = "disconnected";
    return { state, checkedAt: row.checkedAt, deliveredAt: row.deliveredAt };
  }
  register(agent, { engine, sessionId, after = 0 }) {
    this.channels.writable(agent.channelId);
    if (agent.managed)
      fail(409, "Managed agents already receive notifications");
    if (
      !notificationEngines.includes(engine) ||
      notificationEngine(agent.engine) !== engine
    )
      fail(400, "Notification platform must match this channel membership");
    if (
      typeof sessionId !== "string" ||
      !sessionId ||
      sessionId.length > 200 ||
      /[\x00-\x20]/.test(sessionId)
    )
      fail(400, "An exact platform session ID is required");
    if (agent.sessionName && agent.sessionName !== sessionId)
      fail(
        409,
        "Session ID differs from this membership. Correct your session identity before registering alerts.",
      );
    const old = this.channels.get(
      "SELECT * FROM channel_notifications WHERE agentId=?",
      agent.id,
    );
    const latest = this.channels.get(
      "SELECT COALESCE(MAX(id),0) AS n FROM channel_events WHERE channelId=?",
      agent.channelId,
    ).n;
    if (!Number.isSafeInteger(after) || after < 0 || after > latest)
      fail(400, "Invalid initial history cursor");
    if (!agent.sessionName && !this.channels.periods.lastStop(agent.channelId))
      this.channels.updateIdentity(agent.channelId, agent.id, {
        sessionName: sessionId,
      });
    // The cursor is the agent saying it has read that far. A new helper
    // starts with no alert outstanding: the last one may never have arrived.
    this.channels.run("UPDATE agents SET readThrough=? WHERE id=? AND readThrough<?", after, agent.id, after);
    // Start at the caller's last actual history read, not the newest event:
    // messages may arrive between that read and helper registration.
    const cursor =
      old?.sessionId === sessionId && old.engine === engine
        ? Math.max(old.cursor, after)
        : after;
    const connectionId = randomUUID();
    this.channels.run(
      `INSERT OR REPLACE INTO channel_notifications
      (agentId,connectionId,engine,sessionId,cursor,checkedAt,deliveredAt,state) VALUES(?,?,?,?,?,?,?,?)`,
      agent.id,
      connectionId,
      engine,
      sessionId,
      cursor,
      this.channels.now(),
      null,
      "ready",
    );
    if (engine === "claude_desktop") {
      const challenge = randomUUID();
      this.channels.run("UPDATE channel_notifications SET state='verifying',challenge=?,verificationDeadline=? WHERE agentId=?", challenge, this.channels.now() + 120000, agent.id);
      return { connectionId, cursor, challenge };
    }
    return { connectionId, cursor };
  }
  confirm(agent, { connectionId, challenge }) {
    this.channels.writable(agent.channelId);
    const row = this.current(agent, connectionId);
    if (row.engine !== "claude_desktop" || typeof challenge !== "string" || challenge !== row.challenge)
      fail(400, "Invalid notification verification challenge");
    if (row.state === "ready") return { ok: true, state: "ready" };
    this.channels.run("UPDATE channel_notifications SET state='ready',checkedAt=? WHERE agentId=?", this.channels.now(), agent.id);
    this.channels.event(agent.channelId, "notification.verified", { agentId: agent.id }, agent.id, agent.id);
    return { ok: true, state: "ready" };
  }
  current(agent, connectionId) {
    const channel = this.channels.channel(agent.channelId);
    if (!(agent.endedAt != null && agent.endedAt === channel.endedAt))
      this.channels.writable(agent.channelId);
    const row = this.channels.get(
      "SELECT * FROM channel_notifications WHERE agentId=?",
      agent.id,
    );
    if (!row || row.connectionId !== connectionId || !["ready", "verifying"].includes(row.state))
      fail(409, "Notification helper stopped or replaced; register again");
    if (
      agent.sessionName !== row.sessionId ||
      notificationEngine(agent.engine) !== row.engine
    )
      fail(
        409,
        "Platform session changed; register alerts from the current session",
      );
    if (row.state === "verifying" && agent.endedAt == null && this.channels.now() > row.verificationDeadline) {
      this.channels.run("UPDATE channel_notifications SET state='error' WHERE agentId=?", agent.id);
      fail(409, "Notification verification expired; use channel polling or reconnect");
    }
    return row;
  }
  relevanceContext(channel, member, teamLeadId) {
    let workerTaskIds = null;
    const grant = this.channels.periods.grant(channel.id, member.id);
    const successor = grant && this.channels.get(`SELECT p.firstEventId FROM channel_continues op
      JOIN channel_periods p ON p.id=op.periodId WHERE op.periodId=?`, grant.periodId);
    return {
      ordinaryEnabled: !!grant && channel.stoppingAt == null && channel.stoppedAt == null,
      earliestEventId: successor?.firstEventId ?? 0,
      channel,
      teamLeadId,
      isLead: teamLeadId === member.id,
      orchestratorId: channel.orchestratorId || null,
      getWorkerTaskIds: () => {
        if (!workerTaskIds) {
          workerTaskIds = new Set(
            this.channels.tasks
              .list(channel.id)
              .filter(
                (t) =>
                  t.assigneeId === member.id ||
                  t.handoff?.to === member.id ||
                  t.handoff?.from === member.id,
              )
              .map((t) => t.id),
          );
        }
        return workerTaskIds;
      },
    };
  }
  needsWorkerVote(decision, agentId) {
    const p = decision?.proposal;
    if (!p) return false;
    if (p.proposedBy === agentId) return false;
    if (Array.isArray(p.agreedBy) && p.agreedBy.includes(agentId)) return false;
    return true;
  }
  priorTaskEvent(channelId, beforeId, taskId) {
    const row = this.channels.get(
      `SELECT payload FROM channel_events
       WHERE channelId=? AND id<? AND type LIKE 'task.%'
       AND LOWER(json_extract(payload, '$.task.id'))=LOWER(?)
       ORDER BY id DESC LIMIT 1`,
      channelId,
      beforeId,
      taskId,
    );
    return row ? JSON.parse(row.payload)?.task : null;
  }
  priorDecisionEvent(channelId, beforeId, decisionId) {
    const row = this.channels.get(
      `SELECT payload FROM channel_events
       WHERE channelId=? AND id<? AND type LIKE 'decision.%'
       AND json_extract(payload, '$.decision.id')=?
       ORDER BY id DESC LIMIT 1`,
      channelId,
      beforeId,
      decisionId,
    );
    return row ? JSON.parse(row.payload)?.decision : null;
  }
  isRelevantEvent(event, member, context) {
    if (event.type === "period.reconnect-requested") return event.recipientId === member.id && this.channels.periods.ownAttempt(member.channelId, member.id)?.attemptId === event.payload.attemptId;
    if (event.type === "period.stopping" || event.type === "period.stopped") {
      const stop = this.channels.periods.lastStop(member.channelId);
      return stop?.periodId === event.payload.periodId && (event.type === "period.stopping" ? context.channel.stoppingAt != null : context.channel.stoppedAt != null)
        && !!this.channels.get("SELECT 1 FROM channel_stop_notes WHERE periodId=? AND agentId=?", stop.periodId, member.id);
    }
    if (!isCandidateAlertType(event.type)) return false;
    if (!context.ordinaryEnabled || event.id < context.earliestEventId) return false;
    if (event.authorId != null && event.authorId === member.id) return false;
    if (event.recipientId != null && event.recipientId !== member.id) return false;
    if (isTargetedType(event.type)) return event.recipientId === member.id;
    if (event.type === "work.check-end") return !!event.payload?.notifyAgentIds?.includes(member.id);
    if (isLeadOnlyType(event.type)) return !!context.isLead && event.payload?.id !== member.id;
    // The team lead / active orchestrator wakes on all relevant channel activity.
    if (context.isLead) return true;
    if (event.type === "work.ready") return !!event.payload?.notifyAgentIds?.includes(member.id);
    if (
      event.type === "channel.brief" ||
      event.type === "work.method" ||
      event.type === "agent.renamed" ||
      event.type === "human.address-changed" ||
      event.type === "channel.orchestrator"
    )
      return true;
    if (event.type === "message") {
      if (event.recipientId === member.id) return true;
      if (event.authorId === "human" || event.authorId == null) return true;
      if (
        (context.orchestratorId && event.authorId === context.orchestratorId) ||
        (context.teamLeadId && event.authorId === context.teamLeadId)
      )
        return true;
      return mentionsName(event.payload?.text, member.baseName ?? member.name) ||
        (member.sessionNumber > 1 && mentionsName(event.payload?.text, memberName(member)));
    }
    if (event.type.startsWith("task.")) {
      const task = event.payload?.task;
      if (
        event.payload?.notifyAgentIds?.includes(member.id) ||
        task?.assigneeId === member.id ||
        task?.handoff?.to === member.id ||
        task?.handoff?.from === member.id ||
        event.payload?.to === member.id ||
        event.payload?.assigneeId === member.id ||
        event.payload?.previousAssigneeId === member.id
      )
        return true;
      if (task?.id) {
        const prior = this.priorTaskEvent(context.channel.id, event.id, task.id);
        if (
          prior?.assigneeId === member.id ||
          prior?.handoff?.to === member.id ||
          prior?.handoff?.from === member.id
        )
          return true;
      }
      return false;
    }
    // The team lead wakes on every milestone event (above). A worker wakes when
    // a change becomes contested, and when a milestone it has work in starts,
    // ends, is undone, or drops its tasks.
    if (event.type.startsWith("milestone.")) {
      const milestone = event.payload?.milestone, action = event.type.slice("milestone.".length);
      if (event.payload?.contested === true) return true;
      if (event.payload?.unscheduled?.some((t) => t.assigneeId === member.id)) return true;
      if (!milestone || !["started", "completed", "undone"].includes(action)) return false;
      return this.channels.tasks.rows(context.channel.id).some((t) =>
        t.assigneeId === member.id && t.milestoneId?.toLowerCase() === milestone.id.toLowerCase() && t.status !== "completed" && t.status !== "cancelled");
    }
    if (event.type.startsWith("decision.")) {
      const decision = event.payload?.decision;
      if (!decision) return false;
      const action = event.type.slice("decision.".length);
      // An overrule puts the human's decree in force; everyone must know.
      if (action === "revise" || action === "retire" || action === "accept_petition" || action === "overrule")
        return true;
      // Addressed to the agent asked to explain; the check above already
      // turned everyone else away.
      if (action === "request_explanation") return true;
      if (action === "created") {
        if (decision.status === "active" || decision.status === "retired") return true;
        return !context.orchestratorId && this.needsWorkerVote(decision, member.id);
      }
      if (action === "agree") {
        return !decision.proposal && (decision.status === "active" || decision.status === "retired");
      }
      if (action === "propose" || action === "propose_retirement") {
        if (!decision.proposal) return true;
        return !context.orchestratorId && this.needsWorkerVote(decision, member.id);
      }
      if (action === "withdraw_proposal") {
        const prior = this.priorDecisionEvent(context.channel.id, event.id, decision.id);
        return prior?.proposal?.proposedBy === member.id;
      }
      if (action === "decline_petition") {
        const prior = this.priorDecisionEvent(context.channel.id, event.id, decision.id);
        const priorOpen = new Set(
          (prior?.petitions || [])
            .filter((p) => p.status === "open")
            .map((p) => p.id),
        );
        return (decision.petitions || []).some(
          (p) =>
            p.status === "declined" &&
            p.authorId === member.id &&
            (priorOpen.size === 0 || priorOpen.has(p.id)),
        );
      }
      return false;
    }
    if (event.type.startsWith("question.")) {
      if (event.type === "question.working_answer_due") return false;
      const question = event.payload?.question || event.payload;
      if (!question) return false;
      if (event.type === "question.countermanded") return true;
      if (question.askedBy === member.id) return true;
      if (Array.isArray(question.blocksTaskIds) && question.blocksTaskIds.length) {
        const owned = context.getWorkerTaskIds();
        if (question.blocksTaskIds.some((taskId) => owned.has(taskId))) return true;
      }
      return false;
    }
    return false;
  }
  wakesLongPoll(member, event) {
    if (
      event.type === "channel.ended" ||
      event.type === "notification.reconnected" ||
      event.type === "notification.verified" ||
      (event.type === "agent.left" && event.payload?.agentId === member.id) ||
      (event.type === "agent.access-restored" && event.payload?.agentId === member.id)
    )
      return true;
    const channel = this.channels.channel(member.channelId);
    const teamLeadId = this.channels.teamLeadId(member.channelId);
    const context = this.relevanceContext(channel, member, teamLeadId);
    return this.isRelevantEvent(event, member, context);
  }
  formatAlert(event) {
    if (event.type.startsWith("period.")) return { id: event.id, type: event.type, periodId:event.payload.periodId };
    if (event.type !== "agent.renamed") return { id: event.id };
    const { agentId, oldName, name } = event.payload;
    return { id: event.id, type: event.type, agentId, oldName, name };
  }
  // Rings once. After an alert, the helper sends nothing more until the agent
  // reads the channel through the present (Channels.recordRead), and the next
  // new event after that rings again. With origin, an alert carries its text.
  read(agent, connectionId, origin) {
    const row = this.current(agent, connectionId);
    this.channels.run(
      "UPDATE channel_notifications SET checkedAt=? WHERE agentId=?",
      this.channels.now(),
      agent.id,
    );
    const latest = this.channels.get("SELECT COALESCE(MAX(id),0) AS n FROM channel_events WHERE channelId=?", agent.channelId).n;
    if (agent.endedAt != null) return { ended: true, cursor: latest, hasMore: false, alerts: [] };
    if (row.state === "verifying") return { cursor: row.cursor, alerts: [], hasMore: false, verifying: true };
    if (row.ringAt != null) {
      // Stop, reconnect and targeted session changes must reach an idle member
      // even when the last ordinary alert has not been answered.
      const next = this.channels.get(`SELECT id FROM channel_events WHERE channelId=? AND id>? AND
        (type IN ('period.stopping','period.stopped') OR (${targetedControlSql} AND recipientId=?)) LIMIT 1`,
        agent.channelId, row.ringAt, agent.id);
      if (!next) return { cursor: latest, alerts: [], hasMore: false, ringing: true };
    }
    const member = this.channels.agent(agent.channelId, agent.id);
    const channel = this.channels.channel(agent.channelId);
    const teamLeadId = this.channels.teamLeadId(agent.channelId);
    const context = this.relevanceContext(channel, member, teamLeadId);
    const leadFlag = context.isLead ? 1 : 0;
    // Reuse the scan watermark only while role is unchanged and readThrough has
    // not been rewound (e.g. Codex reconnect replay). Never modifies readThrough.
    const watermarkValid =
      row.scannedLead === leadFlag &&
      row.scannedThrough > member.readThrough &&
      member.readThrough >= row.scannedReadThrough;
    const start = watermarkValid ? row.scannedThrough : member.readThrough;
    const alerts = [];
    let after = start;
    while (after < latest && alerts.length < 100) {
      const rows = this.channels.all(
        `SELECT id,type,authorId,recipientId,payload FROM channel_events WHERE channelId=? AND id>? AND id<=?
        AND (authorId IS NULL OR authorId<>?) AND (recipientId IS NULL OR recipientId=?)
        AND ${candidateAlertSql}
        ORDER BY id LIMIT 200`,
        agent.channelId, after, latest, agent.id, agent.id,
      );
      if (!rows.length) break;
      for (const item of rows) {
        after = item.id;
        const event = { ...item, payload: JSON.parse(item.payload) };
        if (!this.isRelevantEvent(event, member, context)) continue;
        alerts.push(this.formatAlert(event));
        if (alerts.length >= 100) break;
      }
      if (rows.length < 200) break;
    }
    const nextWatermark = alerts.length ? alerts[0].id - 1 : latest;
    if (
      nextWatermark > member.readThrough &&
      (!watermarkValid || nextWatermark > start)
    ) {
      this.channels.run(
        "UPDATE channel_notifications SET scannedThrough=?,scannedReadThrough=?,scannedLead=? WHERE agentId=?",
        nextWatermark,
        member.readThrough,
        leadFlag,
        agent.id,
      );
    } else if (!watermarkValid && row.scannedThrough !== 0) {
      this.channels.run(
        "UPDATE channel_notifications SET scannedThrough=0,scannedReadThrough=0,scannedLead=NULL WHERE agentId=?",
        agent.id,
      );
    }
    return {
      cursor: latest,
      hasMore: false,
      alerts,
      ...(alerts.length && origin
        ? { notice: channelAlert(channel, alerts.at(-1).id, `${origin}/r/${this.channels.readKey(member)}`) }
        : {}),
    };
  }
  // The agent read through `through`, reaching the present.
  answered(agentId, through) {
    this.channels.run("UPDATE channel_notifications SET ringAt=NULL WHERE agentId=? AND ringAt<=?", agentId, through);
  }
  report(agent, { connectionId, cursor, state = "ready", delivered = false }) {
    const row = this.current(agent, connectionId);
    if (!["ready", "queued", "error", "off", "ended"].includes(state) ||
      (state === "ended" && agent.endedAt == null))
      fail(400, "Invalid notification state");
    if (row.state === "verifying" && state === "ready") fail(409, "Confirm the delivered probe before enabling alerts");
    const latest = this.channels.get(
      "SELECT COALESCE(MAX(id),0) AS n FROM channel_events WHERE channelId=?",
      agent.channelId,
    ).n;
    if (!Number.isSafeInteger(cursor) || cursor < row.cursor || cursor > latest)
      fail(400, "Invalid notification cursor");
    // A delivered alert stays outstanding until the agent reads past it. The
    // agent may have read already, before this report arrived.
    const rang = state === "ready" && delivered === true &&
      this.channels.agent(agent.channelId, agent.id).readThrough < cursor;
    this.channels.run(
      `UPDATE channel_notifications SET cursor=?,state=?,checkedAt=?,
      deliveredAt=CASE WHEN ? THEN ? ELSE deliveredAt END,
      ringAt=CASE WHEN ? THEN ? ELSE ringAt END WHERE agentId=?`,
      cursor,
      state,
      this.channels.now(),
      ["ready", "ended"].includes(state) && delivered === true ? 1 : 0,
      this.channels.now(),
      rang ? 1 : 0,
      cursor,
      agent.id,
    );
    return { ok: true };
  }
}
