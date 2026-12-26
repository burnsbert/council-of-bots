import { fail } from "./store.js";
import { policies } from "./rotation-options.js";
import { memberName } from "./channel-names.js";

export function rotationMode(mode) {
  if (typeof mode !== "string" || !Object.hasOwn(policies, mode)) fail(400, "Choose a rotation schedule");
  return mode;
}

export function eligibleRuns(c, id, periodId) {
  const runs = c.all(`SELECT r.id AS runId,r.seatId,r.agentId,r.nativeSessionId,
      a.name,a.sessionNumber,a.lastSeen,s.version,s.engine,s.leadKind,s.hostKind,x.reported,x.detected
    FROM channel_seat_runs r JOIN channel_seats s ON s.id=r.seatId
    JOIN channel_period_bindings b ON b.seatId=r.seatId AND b.agentId=r.agentId AND b.periodId=r.periodId
    JOIN agents a ON a.id=r.agentId
    LEFT JOIN rotation_counts x ON x.agentId=a.id
    WHERE s.channelId=? AND r.periodId=? AND s.retiredAt IS NULL AND r.state='joined'
      AND (s.hostKind='invited' OR (s.hostKind='terminal' AND r.mode='terminal' AND r.deliveredAt IS NOT NULL
        AND r.launchProfile=json_array(s.engine,s.model,s.effort,s.requestedCwd)))
      AND a.leftAt IS NULL AND b.revokedAt IS NULL ORDER BY a.joinedAt,a.rowid`, id, periodId);
  return runs.filter((r) => {
    if (r.hostKind === "invited") return true;
    const terminal = c.terminalHost?.get?.(id, r.seatId);
    return terminal?.launchId === r.runId && terminal.status === "running";
  }).map((r) => ({ ...r, baseName: r.name, name: memberName(r), invited: r.hostKind === "invited",
    online: r.hostKind === "terminal" || c.now() - r.lastSeen <= 300000 }));
}

// Invited members can provide continuity for a hosted teammate while they
// are checking in. An invitation handoff itself is an atomic membership swap.
export const hasPeer = (runs, seatId) => runs.some((r) => r.seatId !== seatId && r.online);

// Polls, wake-ups and receipts are not contributions. Count separately from compactions.
export function workload(c, id, runs, mode) {
  const p = policies[mode];
  return runs.map((r) => {
    const actions = c.get(`SELECT COUNT(*) AS n FROM channel_events
      WHERE channelId=? AND authorId=? AND type<>'task.takeover' AND (type='message' OR type LIKE 'task.%' OR type LIKE 'decision.%'
        OR type LIKE 'question.%' OR type LIKE 'milestone.%' OR type LIKE 'work.%')`, id, r.agentId).n;
    const compactions = Math.max(r.reported ?? 0, r.detected ?? 0);
    const signal = r.reported == null && r.detected == null ? null :
      r.detected != null && r.detected >= (r.reported || 0) ? "detected" : "reported";
    const reason = compactions >= p.compactions ? `${compactions} ${signal} compaction${compactions === 1 ? "" : "s"}` :
      actions >= p.actions ? `${actions} work actions` : null;
    return { seatId: r.seatId, agentId: r.agentId, name: r.name, lead: !!r.leadKind,
      invited: r.invited, online: r.online, actions, compactions, signal, reason };
  });
}

// Prefer actual context pressure. On a tie, keep the lead present for the first handoff.
export function dueFirst(a, b) {
  return b.compactions - a.compactions || b.actions - a.actions || Number(a.lead) - Number(b.lead);
}
