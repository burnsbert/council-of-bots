import { fail } from "./store.js";

// The stopped period's session report (Stop / With Retro), as a file to open.
function sessionReport(c, id, periodId) {
  const row = periodId && c.get("SELECT path FROM channel_session_reports WHERE periodId=?", periodId);
  if (!row) return null;
  try {
    const file = c.files.registration(id, row.path);
    return file ? { fileId: file.id, title: file.title || "Session report" } : null;
  } catch { return null; }
}

export function projectReturn(c, id, afterEventId, until) {
  const ch = c.channel(id),
    periods = c.periods.list(id),
    latest = c.periods.lastStop(id);
  const last = latest && periods.find((p) => p.id === latest.periodId);
  const highest = c.get("SELECT COALESCE(MAX(id),0) AS n FROM channel_events WHERE channelId=?", id).n;
  const throughEventId = until == null ? highest : Number(until);
  // Without a saved visit, include the work the team did in the most recently stopped period.
  const after = afterEventId == null ? (last?.firstEventId ?? 1) - 1 : Number(afterEventId);
  if (
    ![after, throughEventId].every((v) => Number.isSafeInteger(v) && v >= 0) ||
    throughEventId > highest ||
    after > throughEventId
  )
    fail(400, "Invalid return-view cursor");
  const rows = c.all(
    `SELECT id,type,authorId,payload,createdAt FROM channel_events WHERE channelId=? AND id>? AND id<=?
    AND recipientId IS NULL AND (type LIKE 'task.%' OR type LIKE 'file.%' OR type LIKE 'decision.%' OR type LIKE 'question.%'
      OR type LIKE 'milestone.%' OR type='channel.brief' OR type='research.refreshed') ORDER BY id LIMIT 101`,
    id,
    after,
    throughEventId,
  );
  const changes = rows.slice(0, 100).map((row) => {
    const data = JSON.parse(row.payload),
      [category, action] = row.type.split("."),
      kind = category === "channel" ? "brief" : category;
    const record = data[kind] ?? data;
    return {
      kind,
      id: record.id || data.fileId || id,
      title: record.title || record.current?.title || record.proposal?.title || record.relPath || kind,
      action,
      at: row.createdAt,
      by: row.authorId || data.actorId || null,
      eventId: row.id,
    };
  });
  return {
    state:
      ch.endedAt != null
        ? "finished"
        : ch.stoppingAt != null
          ? "stopping"
          : ch.stoppedAt != null
            ? "stopped"
            : "working",
    stoppedPeriodId: last?.id ?? null,
    throughEventId,
    hasMore: rows.length > 100,
    cursor: changes.at(-1)?.eventId ?? after,
    taskCheckpoint: latest?.taskCheckpoint ? JSON.parse(latest.taskCheckpoint) : null,
    checkpoint: last?.checkpoint || "",
    nextStep: last?.nextStep || "",
    gaps: last?.gaps || [],
    keyFiles: c.files.keyFiles(id),
    report: sessionReport(c, id, last?.id),
    changes,
    seats: c.seats
      .list(id)
      .filter((s) => s.retiredAt == null)
      .map((s) => ({ ...s, ...c.periods.plan(s), seatId: s.id, selected: true })),
    operation: c.periods.operation(id),
  };
}
