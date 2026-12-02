import { randomUUID } from "node:crypto";
import { fail } from "./store.js";
import { alertNotice } from "./channel-read-link.js";

export const notificationEngines = [
  "antigravity",
  "codex",
  "claude",
  "claude_desktop",
  "opencode",
  "opencode2",
];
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
    // A restart rings agents in active channels again: an alert sent before it
    // may never have arrived, and its agent would wait without another one.
    // Agents with nothing unread get no alert.
    channels.db.exec(`UPDATE channel_notifications SET ringAt=NULL WHERE ringAt IS NOT NULL AND agentId IN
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
    if (!agent.sessionName)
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
    if (row.ringAt != null) return { cursor: latest, alerts: [], hasMore: false, ringing: true };
    const member = this.channels.agent(agent.channelId, agent.id);
    const alerts = this.channels.all(
      `SELECT id,type,payload FROM channel_events WHERE channelId=? AND id>? AND id<=?
      AND (authorId IS NULL OR authorId<>?) AND (recipientId IS NULL OR recipientId=?)
      AND (type IN ('message','agent.renamed','human.address-changed') OR type LIKE 'task.%' OR type LIKE 'decision.%')
      ORDER BY id LIMIT 100`,
      agent.channelId, member.readThrough, latest, agent.id, agent.id,
    ).map((e) => {
      if (e.type !== "agent.renamed") return { id: e.id };
      const { agentId, oldName, name } = JSON.parse(e.payload);
      return { id: e.id, type: e.type, agentId, oldName, name };
    });
    return {
      cursor: latest,
      hasMore: false,
      alerts,
      ...(alerts.length && origin
        ? { notice: alertNotice(this.channels.channel(agent.channelId).title, alerts.at(-1).id, `${origin}/r/${this.channels.readKey(member)}`) }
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
