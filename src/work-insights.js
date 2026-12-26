import { fail } from "./store.js";
import { WORKING_ANSWER_DELAY } from "./channel-questions.js";
import { memberName } from "./channel-names.js";

// Count transitions, not the current status of tasks. A reopen or a new attempt
// must never rewrite a previous period. Skip payloads for chat and receipts.
const countedActions = `e.type IN ('task.created','task.complete','task.block','task.reopen',
  'work.check-start','work.check-end','question.created','question.answered')`;
const counts = `
  count(*) FILTER (WHERE e.type='task.created') AS created,
  count(*) FILTER (WHERE e.type='task.complete') AS completed,
  count(*) FILTER (WHERE e.type='task.complete' AND json_extract(e.payload,'$.task.outcome')='fail') AS failedChecks,
  count(*) FILTER (WHERE e.type='task.block') AS blocked,
  count(*) FILTER (WHERE e.type='task.reopen') AS reopened,
  count(*) FILTER (WHERE e.type='work.check-start') AS checksStarted,
  count(*) FILTER (WHERE e.type='work.check-start' AND json_extract(e.payload,'$.previous') IS NOT NULL) AS repeats,
  count(*) FILTER (WHERE e.type='work.check-end' AND json_extract(e.payload,'$.outcome')='fail') AS checksFailed,
  count(*) FILTER (WHERE e.type='question.created') AS questions,
  count(*) FILTER (WHERE e.type='question.answered') AS answered`;

const basis = "Elapsed includes pauses and wrap-up, excluding gaps between sessions. Project counts also include events between sessions. Counts are actions, including repeat completions and failed checks. Tasks count toward their owner at the time. Messages include direct messages. Names and platforms reflect current membership records. Repeat reservations match a prior check name and revision.";
const excerpt = (value, limit = 140) => {
  const line = (value || "").replace(/\s+/gu, " ").trim();
  return line.length > limit ? line.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") + "…" : line;
};

function memberActivity(c, id, period) {
  // A team lead can update somebody else's task. Use the owner in the event,
  // never the author of the action or today's owner of a similarly named task.
  return c.all(`
    WITH recent AS (
      SELECT agentId,grantVersion FROM channel_period_bindings
      WHERE periodId=? ORDER BY revokedAt IS NULL DESC,rowid DESC LIMIT 50
    ), totals AS (
      SELECT json_extract(payload,'$.task.assigneeId') AS memberId,
        count(*) FILTER (WHERE type='task.complete') AS completed,
        count(*) FILTER (WHERE type='task.block') AS blocked
      FROM channel_events WHERE channelId=? AND id BETWEEN ? AND ? AND type IN ('task.complete','task.block')
      GROUP BY memberId
    )
    SELECT DISTINCT a.id,a.name,a.sessionNumber,a.engine,
      (SELECT count(*) FROM channel_events WHERE channelId=a.channelId AND type='message'
        AND authorId=a.id AND id BETWEEN ? AND ?) AS messages,
      coalesce(t.completed,0) AS completed,coalesce(t.blocked,0) AS blocked
    FROM recent b JOIN agents a ON a.id=b.agentId
      LEFT JOIN totals t ON t.memberId=a.id
    WHERE a.channelId=? ORDER BY a.name COLLATE NOCASE,b.grantVersion,a.id`,
    period.id, id, period.firstEventId, period.lastEventId, period.firstEventId, period.lastEventId, id)
    .map((m) => ({ ...m, name: memberName(m) }));
}

// Inspect one period in order. Event numbers are global across all channels.
// Never fetch chat bodies, terminal text, launch settings or credentials.
function observations(c, id, period) {
  // An ID-only scan for ORDER BY would walk every message and receipt in a
  // long channel. Restrict it to the event kinds we inspect first.
  const events = c.db.prepare(`
    SELECT id,type,payload FROM channel_events INDEXED BY channel_events_kind
    WHERE channelId=? AND id BETWEEN ? AND ? AND recipientId IS NULL
      AND type IN ('task.created','task.edit','task.complete','task.block','task.reopen','task.decline',
        'task.decline_handoff','question.answered','milestone.completed','period.stopped','work.check-start','work.check-end')
    ORDER BY id`).iterate(id, period.firstEventId, period.lastEventId);
  const signals = [], byType = new Map(), checks = new Map(), changes = new Map();
  let repeated = null, longest = null, stopped = null;
  for (const e of events) {
    const data = JSON.parse(e.payload);
    const { task, question, milestone, note } = data;
    if (e.type === "period.stopped") stopped = e.id;
    if (e.type === "work.check-start" && data.previous != null) {
      const reason = data.repeatReason ? " · " + excerpt(data.repeatReason) : "";
      byType.set("repeat", { detail: `${excerpt(data.name, 75)} · ${excerpt(data.revision, 60)}${reason}`,
        eventIds: [data.previous, e.id], taskIds: [] });
    }
    if (e.type === "work.check-end" && data.outcome === "fail")
      byType.set("run-failed", { detail: `Reservation #${data.runId} · ${excerpt(data.evidence)}`,
        eventIds: [data.runId, e.id], taskIds: [] });
    if (question && question.blocksTaskIds?.length && question.askedAt >= period.startedAt) {
      const delay = question.answer?.answeredAt - question.askedAt;
      if (delay >= WORKING_ANSWER_DELAY && delay > (longest?.delay || 0))
        longest = { delay, question, eventId: e.id };
    }
    if (milestone?.completedWithoutVerify)
      byType.set("unverified", { taskIds: [], eventIds: [e.id], detail: `${milestone.id} · ${excerpt(milestone.title)}` });
    if (!task) continue;
    const check = task.kind === "review" || task.kind === "verify";
    const key = task.id.toLowerCase();
    if (["task.created", "task.edit", "task.reopen", "task.complete"].includes(e.type))
      changes.set(key, e.id);
    if (e.type === "task.complete" && check && task.covers?.length) {
      // This detects repeated *coverage*, not duplicate work. Two checks of a
      // build may exercise different behavior. Keep only the latest example.
      const scope = task.covers.map((v) => v.toLowerCase()).sort();
      const signature = [task.kind, ...scope].join("/");
      const previous = checks.get(signature);
      if (task.outcome === "pass" && previous && scope.every((v) => (changes.get(v) ?? 0) < previous.eventId))
        repeated = { previous, task, eventId: e.id };
      if (task.outcome === "pass") checks.set(signature, { id: task.id, eventId: e.id });
      else checks.delete(signature);
    }
    const type = e.type === "task.complete" && task.outcome === "fail" ? "failed" :
      ["task.decline", "task.decline_handoff"].includes(e.type) ? "declined" : e.type;
    if (!["task.block", "task.reopen", "failed", "declined"].includes(type)) continue;
    const group = byType.get(type) ?? { taskIds: [], eventIds: [] };
    group.taskIds = [...new Set([task.id, ...group.taskIds])].slice(0, 4);
    group.eventIds = [e.id, ...group.eventIds].slice(0, 4);
    group.detail = `${task.id} · ${excerpt(note || task.evidence || task.title)}`;
    byType.set(type, group);
  }
  const add = (type, title, action) => {
    if (byType.has(type)) signals.push({ title, ...byType.get(type), action });
  };
  add("failed", "A check failed", "Check for a later fix and passing result. Give any unresolved finding an owner and a focused retest.");
  add("run-failed", "A reserved check failed", "Compare this report with later runs on the same revision. Record the smallest reproducible failure before retrying.");
  add("task.reopen", "Work reopened", "Turn the reason for reopening into a concrete acceptance test for the next pass.");
  add("repeat", "Same check and revision reserved again", "Compare the receipts. A retry can be justified after a failure or to confirm intermittent behavior.");
  add("unverified", "A milestone closed without verification", "Check the recorded exception before relying on this milestone for a release.");
  if (repeated) {
    const { previous, task, eventId } = repeated;
    signals.push({
      title: "Two passes covered the same tasks",
      detail: `${previous.id} and ${task.id} both passed ${task.kind} for ${excerpt(task.covers.join(", "))}. No new completion of those targets was recorded between them.`,
      action: "Compare the evidence for different cases. Batch expensive checks that exercise the same behavior.",
      eventIds: [previous.eventId, eventId], taskIds: [previous.id, task.id],
    });
  }
  if (longest) {
    const { question, delay, eventId } = longest;
    signals.push({
      title: "A task-linked question took time",
      detail: `${question.id} · ${Math.round(delay / 60000)} min elapsed from the latest wording to the first answer. ${excerpt(question.title)}`,
      action: "Raise known decisions in the opening brief. Identify independent work while waiting for an answer.",
      taskIds: question.blocksTaskIds.slice(0, 4), eventIds: [eventId],
    });
  }
  add("task.block", "A blocker was recorded", "Check whether this dependency can be settled before the next assignment.");
  add("declined", "An assignment was declined", "Confirm scope and available capacity before requesting a handoff.");
  if (period.missingNotes > 0) signals.push({
    title: "Incomplete handoff",
    detail: `${period.missingNotes} seat${period.missingNotes === 1 ? "" : "s"} without saved notes at stop.`,
    action: "Recover unfinished tasks from their owners. Allow time for wrap-up at the next stop.",
    taskIds: [], eventIds: stopped ? [stopped] : [],
  });
  return signals;
}

// A short, inspectable record of what was actually delivered during this
// session. Use the immutable event, even if a later edit changes the task.
function deliveries(c, id, period) {
  return c.all(`SELECT id,createdAt,type,payload FROM channel_events INDEXED BY channel_events_kind
    WHERE channelId=? AND id BETWEEN ? AND ? AND recipientId IS NULL
    AND type IN ('task.complete','work.check-end','work.checkpoint','milestone.completed')
    AND (type<>'work.checkpoint' OR id=(SELECT max(id) FROM channel_events WHERE channelId=?
      AND id BETWEEN ? AND ? AND type='work.checkpoint' AND recipientId IS NULL))
    ORDER BY id DESC LIMIT 12`, id, period.firstEventId, period.lastEventId,
    id, period.firstEventId, period.lastEventId).map((e) => {
    const { task, runId, outcome, evidence, summary, milestone } = JSON.parse(e.payload);
    const title = task ? `${task.id} · ${task.title}` : milestone ? `${milestone.id} · ${milestone.title}`
      : runId ? `Check #${runId}` : "Shared handoff";
    const result = task?.outcome || outcome || task?.delivery || (milestone ? "completed" : "saved");
    return { eventId: e.id, at: e.createdAt, title: excerpt(title, 155), result,
      detail: excerpt(task?.evidence || evidence || summary || milestone?.outcome, 180) };
  });
}

export function workInsights(c, id, now, periodId) {
  // Left join preserves empty sessions. A period owns events in its inclusive
  // ID range, including final updates during wrap-up. The clock can be tied.
  const rows = c.all(`
    SELECT p.id,p.startedAt,p.endedAt,p.firstEventId,p.lastEventId,CASE WHEN length(p.focus)>240 THEN substr(p.focus,1,239)||'…' ELSE p.focus END AS focus,
      (SELECT count(DISTINCT agentId) FROM channel_period_bindings WHERE periodId=p.id) AS members,
      (SELECT count(*) FROM channel_events WHERE channelId=p.channelId AND type='message'
        AND id BETWEEN p.firstEventId AND p.lastEventId) AS messages,
      (SELECT count(*) FROM channel_stop_notes n JOIN channel_stops s ON s.periodId=n.periodId
        WHERE n.periodId=p.id AND s.closedAt IS NOT NULL AND n.note IS NULL) AS missingNotes,
      ${counts}
    FROM channel_periods p LEFT JOIN channel_events e
      ON e.channelId=p.channelId AND e.id BETWEEN p.firstEventId AND p.lastEventId AND ${countedActions}
    WHERE p.channelId=? GROUP BY p.rowid ORDER BY p.rowid DESC`, id);
  const selected = periodId == null ? rows[0] : rows.find((row) => row.id === periodId);
  if (periodId != null && !selected) fail(404, "Work session not found in this channel");
  const project = {
    ...c.get(`SELECT ${counts},
      (SELECT count(*) FROM channel_events WHERE channelId=? AND type='message') AS messages
      FROM channel_events e WHERE e.channelId=? AND ${countedActions}`, id, id),
    periods: rows.length, elapsedMs: 0, missingNotes: 0,
    members: c.get("SELECT count(*) AS n FROM agents WHERE channelId=?", id).n,
  };
  const pageSize = 24;
  const offset = selected ? Math.floor(rows.indexOf(selected) / pageSize) * pageSize : 0;
  const periods = [];
  for (const [i, row] of rows.entries()) {
    const elapsedMs = Math.max(0, (row.endedAt ?? now) - row.startedAt);
    project.elapsedMs += elapsedMs;
    project.missingNotes += row.missingNotes;
    if (i >= offset && i < offset + pageSize) periods.push({ ...row, number: rows.length - i, elapsedMs });
  }
  return {
    periods, project, selectedId: selected?.id ?? null, basis,
    newerId: rows[offset - 1]?.id ?? null, olderId: rows[offset + pageSize]?.id ?? null,
    focus: selected ? c.get("SELECT focus FROM channel_periods WHERE id=?", selected.id).focus : "",
    deliveries: selected ? deliveries(c, id, selected) : [],
    rotations: selected ? c.all(`SELECT id,seatId,name,nextName,reason,state,requestedAt,updatedAt,endedAt,
      count(*) OVER () AS total, count(*) FILTER (WHERE state='accepted') OVER () AS completed,
      handoff IS NOT NULL AS hasHandoff,
      json_array_length(transferred) AS transferred FROM channel_rotations
      WHERE channelId=? AND periodId=? ORDER BY rowid DESC LIMIT 12`, id, selected.id) : [],
    members: selected ? memberActivity(c, id, selected) : [],
    signals: selected ? observations(c, id, selected) : [],
  };
}
