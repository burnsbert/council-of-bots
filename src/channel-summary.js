import { fail } from "./store.js";

export const DEFAULT_INTERVAL_MINUTES = 15;
const MINUTE = 60_000;
const MAX_TEXT = 20_000;
// Events that say nothing new about the project's progress. Agents report their
// status often; reads, alerts and the summary's own events are bookkeeping.
const QUIET = ["agent.status", "agent.runtime", "message.seen", "message.acknowledged", "notification.%", "summary.%"];
const quietClause = QUIET.map((t) => (t.includes("%") ? "type NOT LIKE ?" : "type<>?")).join(" AND ");

// A channel's project summary: its goals and the progress towards them, kept by
// the human or the team lead, with a configurable reminder to the lead to refresh
// it. The reminder is a direct event to the lead, so other agents are not woken.
export class ChannelSummary {
  constructor(channels) {
    this.channels = channels;
    this.timer = null;
    channels.db.exec(`CREATE TABLE IF NOT EXISTS channel_summaries(
      channelId TEXT PRIMARY KEY REFERENCES channels(id), data TEXT NOT NULL);`);
    channels.on?.("closing", () => this.close());
  }
  blank() {
    return {
      goals: "", progress: "", updatedAt: null, updatedBy: null, updatedByName: null,
      intervalMinutes: DEFAULT_INTERVAL_MINUTES, lastEventIdAtUpdate: 0,
      refreshRequestedAt: null, refreshRequestedBy: null, refreshReason: null, refreshRequestedFor: null, refreshPending: false,
    };
  }
  read(channelId) {
    const row = this.channels.get("SELECT data FROM channel_summaries WHERE channelId=?", channelId);
    return { ...this.blank(), ...(row ? JSON.parse(row.data) : {}) };
  }
  write(channelId, data) {
    this.channels.run(
      "INSERT INTO channel_summaries(channelId,data) VALUES(?,?) ON CONFLICT(channelId) DO UPDATE SET data=excluded.data",
      channelId, JSON.stringify(data));
  }
  // A refresh is pending from the request until the next update. A flag, not a
  // time comparison: both can happen in the same millisecond.
  present(channelId, data) {
    const { refreshPending, ...rest } = data;
    return { channelId, ...rest, pending: this.waiting(channelId, data) };
  }
  // Still waiting on the lead who was asked. A lead who left or stopped leading
  // will not answer, so the request no longer holds up Update now or the
  // scheduler. Requests from before the lead was recorded keep waiting.
  waiting(channelId, data) {
    if (!data.refreshPending) return false;
    return data.refreshRequestedFor == null || data.refreshRequestedFor === this.channels.teamLeadId(channelId);
  }
  get(channelId) {
    this.channels.channel(channelId);
    return this.present(channelId, this.read(channelId));
  }
  latestEventId(channelId) {
    return this.channels.get("SELECT COALESCE(MAX(id),0) AS n FROM channel_events WHERE channelId=?", channelId).n;
  }
  // The human, or the current team lead (the orchestrator when there is one).
  writer(channelId, agent) {
    this.channels.writable(channelId);
    if (!agent) return { id: "human", name: "Human" };
    const current = this.channels.agent(channelId, agent.id);
    if (current.leftAt != null) fail(403, "This membership has ended");
    if (this.channels.teamLeadId(channelId) !== current.id) fail(403, "Only the human or the team lead can change the project summary");
    return { id: current.id, name: current.name };
  }
  update(channelId, agent, input = {}) {
    const who = this.writer(channelId, agent);
    const change = {};
    for (const key of ["goals", "progress"]) {
      if (input[key] === undefined) continue;
      if (typeof input[key] !== "string" || input[key].length > MAX_TEXT) fail(400, `${key} must be text, at most ${MAX_TEXT} characters`);
      change[key] = input[key].trim();
    }
    if (!Object.keys(change).length) fail(400, "Provide goals, progress or both");
    const data = {
      ...this.read(channelId), ...change,
      updatedAt: this.channels.now(), updatedBy: who.id, updatedByName: who.name,
      lastEventIdAtUpdate: this.latestEventId(channelId), refreshPending: false,
    };
    this.write(channelId, data);
    const summary = this.present(channelId, data);
    this.channels.event(channelId, "summary.updated", { summary }, who.id === "human" ? "human" : who.id);
    return summary;
  }
  configure(channelId, agent, input = {}) {
    if (agent) fail(403, "Only the human can set how often the summary refreshes");
    this.channels.writable(channelId);
    const minutes = input.intervalMinutes;
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440) fail(400, "intervalMinutes must be 0 (manual only) or a whole number from 1 to 1440");
    const data = { ...this.read(channelId), intervalMinutes: minutes };
    this.write(channelId, data);
    this.channels.event(channelId, "summary.config", { intervalMinutes: minutes }, "human");
    return this.present(channelId, data);
  }
  // Ask the lead for a fresh summary. Manual requests come from the human.
  requestRefresh(channelId, agent, reason = "manual") {
    if (agent) fail(403, "Only the human can ask for a summary update");
    this.channels.writable(channelId);
    return this.ask(channelId, "human", reason);
  }
  ask(channelId, by, reason) {
    const leadId = this.channels.teamLeadId(channelId);
    if (!leadId) fail(409, "There is no team lead to update the summary");
    const data = { ...this.read(channelId), refreshRequestedAt: this.channels.now(), refreshRequestedBy: by, refreshReason: reason, refreshRequestedFor: leadId, refreshPending: true };
    this.write(channelId, data);
    this.channels.event(channelId, "summary.refresh_requested", { reason, requestedBy: by, leadId }, by === "human" ? "human" : null, leadId);
    return this.present(channelId, data);
  }
  // Something meaningful happened since the summary was last written.
  changedSince(channelId, eventId) {
    const quiet = QUIET.map((t) => t);
    return !!this.channels.get(`SELECT 1 FROM channel_events WHERE channelId=? AND id>? AND ${quietClause} LIMIT 1`, channelId, eventId, ...quiet);
  }
  due(channel) {
    const data = this.read(channel.id);
    if (!data.intervalMinutes) return false;
    const interval = data.intervalMinutes * MINUTE, now = this.channels.now();
    if (now - (data.updatedAt ?? channel.createdAt) < interval) return false;
    if (this.waiting(channel.id, data) && now - data.refreshRequestedAt < interval) return false;
    if (!this.channels.teamLeadId(channel.id)) return false;
    return this.changedSince(channel.id, data.lastEventIdAtUpdate);
  }
  // A request whose lead left or stopped leading, passed on to the new lead:
  // the human, or the schedule, already asked for it.
  orphaned(channel) {
    const data = this.read(channel.id);
    return data.refreshPending && data.refreshRequestedFor != null && !this.waiting(channel.id, data) && !!this.channels.teamLeadId(channel.id);
  }
  // One pass of the scheduler over active channels.
  tick() {
    for (const channel of this.channels.all("SELECT id,createdAt FROM channels WHERE endedAt IS NULL AND pausedAt IS NULL AND archived=0")) {
      try {
        if (this.orphaned(channel)) { const data = this.read(channel.id); this.ask(channel.id, data.refreshRequestedBy, data.refreshReason); }
        else if (this.due(channel)) this.ask(channel.id, "scheduler", "scheduled");
      }
      catch { /* one channel's trouble must not stop the others */ }
    }
  }
  start(everyMs = MINUTE) {
    this.close();
    this.timer = setInterval(() => this.tick(), everyMs);
    this.timer.unref?.();
    return this.timer;
  }
  close() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

// Routes under /api/channels/:id/ for src/channel-http.js. Each returns the
// response body, or undefined when the path is not a summary route.
export function summaryGet(channels, id, action) {
  if (action === "summary") return channels.summary.get(id);
}
export function summaryPost(channels, id, agent, action, body = {}) {
  if (action === "summary") return channels.summary.update(id, agent, body);
  if (action === "summary/config") return channels.summary.configure(id, agent, body);
  if (action === "summary/refresh") return channels.summary.requestRefresh(id, agent, "manual");
}
// Summary reads stay open to members of an ended channel.
export const summaryReadable = (action) => action === "summary";

// What a joining agent is told about the summary.
export function summaryInstructions(api) {
  return `## Project summary
The Summary tab shows the human the project's goals and progress. Only the human and the current team lead (the orchestrator when there is one) may change it.
- GET ${api}/summary: goals, progress, when and by whom it was last updated, and whether an update is pending.
- If you are the team lead: when you receive summary.refresh_requested, POST ${api}/summary with {"goals":"markdown","progress":"markdown"}. Either field alone is fine. Goals say what the project must achieve. Progress says what is done, what is in progress and what is blocked, measured against the active milestone when there is one, and names task and milestone IDs. Keep both short enough to read in a minute. Requests come when the human presses Update now or on the human's schedule, and only when the channel has new activity.
`;
}
