import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Session effectiveness reports (Stop / With Retro). When a retro stop closes,
// Council measures the work period from its own event log, adds each member's
// wrap-up notes and retrospective, and writes session-report-<date>.md into the
// channel folder. The numbers are kept in the database too, to compare sessions.
export const retroFields = ["wentWell", "wentPoorly", "councilIssues", "suggestion"];
const noteLabels = { finished: "Finished", inProgress: "In progress", nextStep: "Next step", files: "Files", blockers: "Blockers" };
const retroLabels = { wentWell: "What went well", wentPoorly: "What went poorly", councilIssues: "Council itself", suggestion: "Suggestions" };

export const retroRequest = "This stop includes a retrospective. In the same wrap-up, besides your notes, fill these fields honestly and specifically, citing event numbers (#N) as evidence: wentWell (what worked), wentPoorly (what slowed or broke the work), councilIssues (anything in Council itself that got in the way: setup, instructions, alerts, tools), suggestion (one change that would most improve the next session).";

const minutes = (ms) => {
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

export class ChannelSessionReports {
  constructor(channels) {
    this.channels = channels;
    channels.db.exec(`CREATE TABLE IF NOT EXISTS channel_session_reports(
      periodId TEXT PRIMARY KEY, channelId TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      createdAt INTEGER NOT NULL, metrics TEXT NOT NULL, path TEXT NOT NULL)`);
  }
  // What the work period's own records show, without asking anyone.
  metrics(channelId, periodId) {
    const c = this.channels;
    const period = c.get("SELECT * FROM channel_periods WHERE id=?", periodId);
    const stopping = c.get("SELECT id,createdAt FROM channel_events WHERE channelId=? AND type='period.stopping' AND json_extract(payload,'$.periodId')=? ORDER BY id DESC LIMIT 1", channelId, periodId);
    const from = period.firstEventId ?? 0, to = stopping?.id ?? Number.MAX_SAFE_INTEGER;
    const count = (where, ...args) => c.get(`SELECT count(*) AS n FROM channel_events WHERE channelId=? AND id>=? AND id<? AND ${where}`, channelId, from, to, ...args).n;
    // Starts Council made for a seat. One the Human replaced before it was used isn't a failure.
    const runs = c.all("SELECT state,agentId FROM channel_seat_runs WHERE periodId=? AND requestId IS NOT NULL AND COALESCE(reason,'')<>'Replaced by a new start'", periodId);
    const notes = c.all("SELECT note FROM channel_stop_notes WHERE periodId=?", periodId);
    const asked = count("type='question.created'"), answered = count("type='question.answered'");
    const open = c.get(`SELECT count(*) AS n FROM (
      SELECT json_extract(payload,'$.question.status') status,
        row_number() OVER (PARTITION BY json_extract(payload,'$.question.id') ORDER BY id DESC) rank
      FROM channel_events WHERE channelId=? AND id<? AND type LIKE 'question.%'
        AND type <> 'question.working_answer_due'
    ) WHERE rank=1 AND status='unanswered'`, channelId, to).n;
    return {
      durationMs: (stopping?.createdAt ?? c.now()) - period.startedAt,
      members: c.get("SELECT count(DISTINCT agentId) AS n FROM channel_period_bindings WHERE periodId=?", periodId).n,
      messages: { human: count("type='message' AND authorId='human'"), agents: count("type='message' AND authorId<>'human' AND authorId IS NOT NULL"), direct: count("type='message' AND recipientId IS NOT NULL") },
      tasks: { created: count("type='task.created'"), completed: count("type='task.complete'"), blocked: count("type='task.block'"), cancelled: count("type='task.cancel'") },
      decisions: { created: count("type='decision.created'"), revised: count("type='decision.revise'"), flagged: count("type='decision.flag'") },
      milestones: { started: count("type='milestone.started'"), completed: count("type='milestone.completed'") },
      questions: { asked, answered, open },
      starts: { requested: runs.length, joined: runs.filter((r) => r.agentId).length, failed: runs.filter((r) => r.state === "failed").length },
      wrapUps: { saved: notes.filter((n) => n.note).length, missing: notes.filter((n) => !n.note).length },
    };
  }
  write(channelId, periodId) {
    const saved = this.channels.get("SELECT path FROM channel_session_reports WHERE channelId=? AND periodId=?", channelId, periodId);
    if (saved) return saved.path;
    const c = this.channels, channel = c.channel(channelId), m = this.metrics(channelId, periodId);
    const rows = c.all("SELECT seatId,note FROM channel_stop_notes WHERE periodId=? ORDER BY rowid", periodId)
      .map((r) => ({ name: c.seats.get(channelId, r.seatId).name, note: r.note ? JSON.parse(r.note) : null }));
    const at = c.now(), date = new Date(at).toISOString().replace(/:\d\d\.\d+Z$/, "").replace(/:/g, "-").replace("T", "-");
    const lines = [
      `# Session report: ${channel.title}`, "",
      `${new Date(at).toISOString().slice(0, 10)} · ran ${minutes(m.durationMs)} · ${m.members} member${m.members === 1 ? "" : "s"}`, "",
      "## By the numbers", "",
      "| | |", "|---|---|",
      `| Messages | ${m.messages.human} from the Human, ${m.messages.agents} from members (${m.messages.direct} direct) |`,
      `| Tasks | ${m.tasks.created} created, ${m.tasks.completed} completed, ${m.tasks.blocked} blocked, ${m.tasks.cancelled} cancelled |`,
      `| Decisions | ${m.decisions.created} made, ${m.decisions.revised} revised, ${m.decisions.flagged} flagged |`,
      `| Milestones | ${m.milestones.started} started, ${m.milestones.completed} completed |`,
      `| Questions | ${m.questions.asked} asked, ${m.questions.answered} answered, ${m.questions.open} open |`,
      `| Starts | ${m.starts.requested} requested, ${m.starts.joined} joined, ${m.starts.failed} failed |`,
      `| Wrap-ups | ${m.wrapUps.saved} saved, ${m.wrapUps.missing} missing |`,
    ];
    // Each retro question across the team, then each member's wrap-up notes.
    for (const key of retroFields) {
      const said = rows.filter((r) => r.note?.[key]);
      lines.push("", `## ${retroLabels[key]}`, "");
      if (!said.length) lines.push("Nobody said.");
      for (const r of said) lines.push(`- **${r.name}:** ${r.note[key].replace(/\s*\n\s*/g, " ")}`);
    }
    lines.push("", "## Wrap-up notes");
    for (const r of rows) {
      lines.push("", `### ${r.name}`, "");
      const kept = r.note && Object.keys(noteLabels).filter((k) => r.note[k]);
      if (!kept?.length) lines.push(r.note ? "No wrap-up notes, only a retrospective." : "Saved nothing before the stop.");
      else for (const k of kept) lines.push(`- **${noteLabels[k]}:** ${r.note[k].replace(/\s*\n\s*/g, " ")}`);
    }
    const folder = join(realpathSync(c.root), "channel-files", channelId);
    mkdirSync(folder, { recursive: true });
    const path = join(folder, `session-report-${date}-${periodId}.md`);
    writeFileSync(path, lines.join("\n") + "\n", { flag: "wx" });
    c.run("INSERT OR REPLACE INTO channel_session_reports VALUES(?,?,?,?,?)", periodId, channelId, at, JSON.stringify(m), path);
    c.files.store(channelId, path, { title: `Session report ${date.slice(0, 10)}`, category: "report", description: "What went well and poorly in this work session, with its numbers", taskId: null, by: null, byName: "Council of Bots", publish: true });
    return path;
  }
}
