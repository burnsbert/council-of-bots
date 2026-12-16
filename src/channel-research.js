import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, extname, join, sep } from "node:path";
import { fail, string } from "./store.js";

const refuse = (status, code, message, extra = {}) => fail(status, message, { code, ...extra });
const optional = (value, label, max) => (value == null || value === "" ? "" : string(value, label, max));
// The Council computer's local date, written out by hand so no locale changes it.
export const localDate = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
// The report's base name: the file name without its extension, a trailing date or a same-day suffix.
export const reportBase = (path) =>
  basename(path, extname(path)).replace(/-\d{4}-\d{2}-\d{2}(?:-\d+)?$/, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "research";

export const TEMPLATE = `# <title>, <date>

## What changed since the last run
- New: …
- Changed: … (was …, now …)
- Rechecked, still true: …
- Not rechecked: … (why)

Earlier report: [<earlier title>](<relative path to the earlier report>)

## Claims
| Claim | Source | Date checked | Status |
| --- | --- | --- | --- |
| … | URL or document | YYYY-MM-DD | new / changed / still true / not rechecked / couldn't check |

## What couldn't be checked`;

// Refresh research (research-refresh-contract.md): rerun a research question into
// a new dated report that leads with what changed and links the earlier one.
// No scheduler, no background start, no claim database.
export class ChannelResearch {
  constructor(channels) {
    this.channels = channels;
    channels.db.exec(`CREATE TABLE IF NOT EXISTS channel_research_refreshes(
      id TEXT PRIMARY KEY, channelId TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE, requestId TEXT NOT NULL, body TEXT NOT NULL,
      priorFileId TEXT NOT NULL, seatId TEXT NOT NULL, periodId TEXT NOT NULL, fromStopped INTEGER NOT NULL, taskId TEXT NOT NULL,
      outputPath TEXT NOT NULL, outputFileId TEXT, outcome TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', createdAt INTEGER NOT NULL,
      settledAt INTEGER, dismissedAt INTEGER, UNIQUE(channelId, requestId), UNIQUE(channelId, outputPath));`);
    // A refresh from a stopped project goes to whichever member its seat confirms.
    channels.on("event", (e) => {
      if (e.type !== "period.seat-outcome" || e.payload.outcome !== "confirmed") return;
      try { this.assignConfirmed(e.channelId, e.payload.periodId, e.payload.seatId); } catch {}
    });
  }
  list(channelId) {
    return this.channels.all("SELECT * FROM channel_research_refreshes WHERE channelId=? ORDER BY createdAt,rowid", channelId)
      .map(({ body, ...row }) => ({ ...row, fromStopped: !!row.fromStopped }));
  }
  get(channelId, id) {
    const row = this.channels.get("SELECT * FROM channel_research_refreshes WHERE channelId=? AND id=?", channelId, id);
    if (!row) fail(404, "Refresh not found in this channel");
    return this.list(channelId).find((r) => r.id === row.id);
  }
  // A free dated name: neither reserved by another refresh nor already on disk.
  outputPath(channelId, prior) {
    const c = this.channels, folder = c.files.folder(channelId), date = localDate(c.now()), base = reportBase(prior.path);
    for (let n = 1; n < 1000; n++) {
      const rel = `research/${base}-${date}${n > 1 ? `-${n}` : ""}.md`;
      if (c.get("SELECT 1 FROM channel_research_refreshes WHERE channelId=? AND outputPath=?", channelId, rel)) continue;
      if (existsSync(join(folder, ...rel.split("/")))) continue;
      return rel;
    }
    fail(409, "Too many refreshes of this report today");
  }
  // POST research/refresh (Human).
  refresh(channelId, input = {}) {
    const c = this.channels;
    return c.atomic(() => {
      const ch = c.writable(channelId);
      const requestId = string(input.requestId, "requestId", 100), fileId = string(input.fileId, "fileId", 40);
      const focus = optional(input.focus, "Focus", 4000);
      const body = JSON.stringify({ fileId, seatId: input.seatId ?? null, focus, stoppedPeriodId: input.stoppedPeriodId ?? null });
      const replay = c.get("SELECT * FROM channel_research_refreshes WHERE channelId=? AND requestId=?", channelId, requestId);
      if (replay) {
        if (replay.body !== body) refuse(409, "different_request", "That request ID was used for a different refresh");
        return { refresh: this.get(channelId, replay.id) };
      }
      if (ch.stoppingAt != null) refuse(409, "stopping", "The team is wrapping up; refresh once it has stopped");
      const prior = c.files.find(channelId, fileId);
      if (!["research", "report"].includes(prior.category)) fail(400, "Choose a research report or report to refresh");
      if (prior.missing) fail(409, `${prior.title} no longer exists`);
      const running = c.get("SELECT taskId FROM channel_research_refreshes WHERE channelId=? AND priorFileId=? AND outcome='running'", channelId, prior.id);
      if (running) refuse(409, "refresh_running", `${prior.title} is already being refreshed in ${running.taskId}`, { taskId: running.taskId });
      const seatId = input.seatId == null || input.seatId === "" ? ch.leadSeatId : string(input.seatId, "seatId", 40);
      if (!seatId) fail(400, "Choose the member who refreshes it");
      const seat = c.seats.get(channelId, seatId);
      if (seat.retiredAt != null) refuse(409, "retired_seat", `${seat.name} was removed`);
      if (ch.orchestrationOnly && seat.leadKind === "orchestrator")
        fail(403, "Orchestration only is on. Choose another member to refresh research.");
      const stopped = ch.stoppedAt != null;
      let periodId, assigneeId = null;
      if (stopped) {
        // One press: Continue with just this member, for this one job.
        if (input.stoppedPeriodId == null) refuse(409, "stopped_period_required", "The project is stopped: send stoppedPeriodId to continue it for the refresh");
        periodId = c.periods.continue(channelId, {
          requestId: "refresh:" + requestId, stoppedPeriodId: input.stoppedPeriodId, seatIds: [seat.id],
          focus: `Refresh research: ${prior.title}.${focus ? " " + focus : ""}`,
        }).periodId ?? c.periods.currentId(channelId);
      } else {
        periodId = c.periods.currentId(channelId);
        const bound = c.get(`SELECT b.agentId FROM channel_period_bindings b JOIN agents a ON a.id=b.agentId
          WHERE b.periodId=? AND b.seatId=? AND b.revokedAt IS NULL AND a.leftAt IS NULL`, periodId, seat.id);
        if (!bound) refuse(409, "seat_offline", `${seat.name} isn't working now. Continue it first, or choose another member`);
        assigneeId = bound.agentId;
      }
      const outputPath = this.outputPath(channelId, prior);
      const task = c.tasks.create(channelId, null, {
        title: `Refresh research: ${prior.title}`.slice(0, 200), kind: "research", assigneeId,
        description: [
          `Recheck the earlier report and write a new dated report. Council checks its shape when you complete this task.`,
          `Earlier report: ${prior.relPath}`,
          `Write the new report at exactly: ${outputPath} (in the channel folder, ${c.files.folder(channelId)}).`,
          ...(focus ? [`Focus from the Human: ${focus}`] : []),
          `Lead with what changed, link the earlier report, and give every claim its source, the date you checked it and its status. Say what you couldn't check. Template:`,
          TEMPLATE,
          `Then complete this task with file: ${outputPath}.`,
        ].join("\n\n").slice(0, 8000),
      });
      const id = randomUUID();
      c.run(`INSERT INTO channel_research_refreshes(id,channelId,requestId,body,priorFileId,seatId,periodId,fromStopped,taskId,outputPath,outcome,createdAt)
        VALUES(?,?,?,?,?,?,?,?,?,?,'running',?)`, id, channelId, requestId, body, prior.id, seat.id, periodId, stopped ? 1 : 0, task.id, outputPath, c.now());
      return { refresh: this.get(channelId, id) };
    });
  }
  assignConfirmed(channelId, periodId, seatId) {
    const c = this.channels;
    c.atomic(() => {
      for (const op of c.all("SELECT * FROM channel_research_refreshes WHERE channelId=? AND periodId=? AND seatId=? AND outcome='running'", channelId, periodId, seatId)) {
        const task = c.tasks.get(channelId, op.taskId);
        const bound = c.get("SELECT agentId FROM channel_period_bindings WHERE periodId=? AND seatId=? AND revokedAt IS NULL", periodId, seatId);
        if (!bound || task.assigneeId || task.status !== "open") continue;
        const channel = c.channel(channelId);
        if (channel.orchestrationOnly && channel.orchestratorId === bound.agentId) continue;
        c.tasks.update(channelId, op.taskId, null, { action: "assign", version: task.version, assigneeId: bound.agentId });
      }
    });
  }
  running(channelId, taskId) {
    return this.channels.get("SELECT * FROM channel_research_refreshes WHERE channelId=? AND taskId=? AND outcome='running'", channelId, taskId) ?? null;
  }
  // Called by ChannelTasks before a refresh task completes: its report's shape.
  checkReport(channelId, task, found) {
    const op = this.running(channelId, task.id);
    if (!op) return;
    const folder = this.channels.files.roots(channelId).find((r) => r.name === "channel");
    const expected = folder && join(folder.path, ...op.outputPath.split("/"));
    if (found.realPath !== expected) fail(400, `Write the refreshed report at ${op.outputPath} and complete with that file`);
    const text = readFileSync(found.realPath, "utf8");
    const prior = this.channels.files.find(channelId, op.priorFileId);
    const problems = [];
    const first = text.match(/^##\s+(.+)$/m);
    if (!first || !/^what changed/i.test(first[1].trim())) problems.push("its first section must be \"What changed since the last run\"");
    const links = [prior.relPath, basename(prior.path)].map((p) => p.split(sep).join("/"));
    if (!links.some((p) => text.includes(p))) problems.push(`it must link the earlier report (${prior.relPath})`);
    const header = text.split("\n").find((line) => /^\s*\|/.test(line) && /claim/i.test(line));
    const cells = header ? header.split("|").map((s) => s.trim().toLowerCase()) : [];
    if (!["claim", "source", "date checked", "status"].every((name) => cells.includes(name))) problems.push("it needs a claims table with Claim, Source, Date checked and Status columns");
    if (problems.length) fail(400, `The refreshed report isn't ready: ${problems.join("; ")}`);
  }
  // Called by ChannelTasks inside the change: settles a refresh whose task completed or
  // was cancelled. Returns the events to publish after the commit.
  taskChange(channelId, task, action, note) {
    const op = this.running(channelId, task.id);
    if (!op || !["complete", "cancel"].includes(action)) return null;
    return () => {
      const c = this.channels, events = [], now = c.now();
      const row = (id) => { const r = c.get("SELECT data FROM channel_files WHERE channelId=? AND id=?", channelId, id); return r ? JSON.parse(r.data) : null; };
      const save = (file) => c.run("UPDATE channel_files SET data=? WHERE channelId=? AND id=?", JSON.stringify(file), channelId, file.id);
      let outcome, reason = "", outputFileId = null;
      if (action === "complete") {
        outcome = "complete"; outputFileId = task.fileId;
        // The earlier report stays readable as superseded; the new one takes over key.
        const prior = row(op.priorFileId) ?? (() => { const f = c.files.find(channelId, op.priorFileId); return c.files.store(channelId, f.path, { title: null, category: f.category, description: "", taskId: null, by: null, byName: "Council of Bots", publish: false }).file; })();
        const output = row(outputFileId);
        // Named after the report it refreshes, unless someone gave it a title of its own.
        const named = output.title === basename(output.path) ? `${prior.title}, ${localDate(op.createdAt)}`.slice(0, 200) : output.title;
        Object.assign(output, { title: named, key: !!(output.key || prior.key), status: "current", supersededBy: null });
        Object.assign(prior, { key: false, status: "superseded", supersededBy: output.id });
        save(prior); save(output);
        events.push(c.event(channelId, "file.updated", { action: "refresh", actorId: "council", files: [prior, output].map(({ id, title, category, relPath, key, status, supersededBy }) => ({ id, title, category, relPath, key, status, supersededBy })) }, null, null, false));
      } else {
        outcome = "incomplete"; reason = `The refresh task was cancelled: ${note}`.slice(0, 2000);
        // A partial report someone registered is labelled, never promoted.
        const partial = c.files.registered(channelId).find((f) => f.root === "channel" && f.relPath === op.outputPath);
        if (partial) save({ ...partial, description: `Incomplete refresh, not checked. ${partial.description || ""}`.trim().slice(0, 2000) });
      }
      c.run("UPDATE channel_research_refreshes SET outcome=?,reason=?,outputFileId=?,settledAt=? WHERE id=?", outcome, reason, outputFileId, now, op.id);
      // title and id let the return view list it under "What changed since".
      const title = c.files.find(channelId, op.priorFileId).title;
      events.push(c.event(channelId, "research.refreshed", { refreshId: op.id, id: op.id, title, taskId: task.id, priorFileId: op.priorFileId, outputFileId, outcome, reason }, null, null, false));
      return events;
    };
  }
  // Needs you: a refresh that continued a stopped project has settled and its member
  // is still working, so quota may still be spent. Shown until the Human stops or dismisses it.
  notices(channelId) {
    const c = this.channels, ch = c.channel(channelId), current = c.periods.currentId(channelId);
    if (ch.stoppedAt != null || ch.stoppingAt != null || ch.endedAt != null) return [];
    return c.all(`SELECT r.id,r.outcome,r.seatId,s.name AS seatName FROM channel_research_refreshes r JOIN channel_seats s ON s.id=r.seatId
      WHERE r.channelId=? AND r.fromStopped=1 AND r.outcome<>'running' AND r.dismissedAt IS NULL AND r.periodId=?`, channelId, current)
      .map((r) => ({ refreshId: r.id, outcome: r.outcome, seatId: r.seatId, seatName: r.seatName }));
  }
  dismiss(channelId, id) {
    const c = this.channels;
    return c.atomic(() => {
      c.writable(channelId);
      const op = c.get("SELECT * FROM channel_research_refreshes WHERE channelId=? AND id=?", channelId, id);
      if (!op) fail(404, "Refresh not found in this channel");
      if (op.dismissedAt == null) c.run("UPDATE channel_research_refreshes SET dismissedAt=? WHERE id=?", c.now(), id);
      return { refresh: this.get(channelId, id) };
    });
  }
}
