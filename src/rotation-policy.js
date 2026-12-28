import { fail } from "./store.js";
import { policies } from "./rotation-options.js";
import { rotationStints } from "./settings.js";
import { memberName } from "./channel-names.js";

export function rotationMode(mode) {
  if (typeof mode !== "string" || !Object.hasOwn(policies, mode)) fail(400, "Choose a rotation schedule");
  return mode;
}

export function eligibleRuns(c, id, periodId) {
  const runs = c.all(`SELECT r.id AS runId,r.seatId,r.agentId,
      COALESCE(NULLIF(r.nativeSessionId,''),NULLIF(a.sessionName,''),
        CASE WHEN s.engine='claude' AND r.tool='claude' AND r.mode='terminal' AND r.launchMode='fresh'
          THEN r.requestedNativeId END) AS nativeSessionId,
      a.name,a.sessionNumber,a.lastSeen,a.joinedAt,s.version,s.engine,s.leadKind,s.hostKind,x.reported,x.detected
    FROM channel_seat_runs r JOIN channel_seats s ON s.id=r.seatId
    JOIN channel_period_bindings b ON b.seatId=r.seatId AND b.agentId=r.agentId AND b.periodId=r.periodId
    JOIN agents a ON a.id=r.agentId
    LEFT JOIN rotation_counts x ON x.agentId=a.id
    WHERE s.channelId=? AND r.periodId=? AND s.retiredAt IS NULL AND r.state='joined'
      AND NOT EXISTS (SELECT 1 FROM channel_rotations h WHERE h.periodId=r.periodId AND h.seatId=s.id
        AND h.endedAt IS NULL AND h.deferredAt IS NOT NULL)
      AND (s.hostKind='invited' OR (s.hostKind='terminal' AND r.mode='terminal' AND r.deliveredAt IS NOT NULL
        AND r.launchProfile=json_array(s.engine,s.model,s.effort,s.requestedCwd)))
      AND a.leftAt IS NULL AND b.revokedAt IS NULL ORDER BY a.joinedAt,a.rowid`, id, periodId);
  return runs.filter((r) => {
    if (r.hostKind === "invited") return true;
    const terminal = c.terminalHost?.get?.(id, r.seatId);
    return terminal?.launchId === r.runId && terminal.status === "running";
  }).map((r) => ({ ...r, baseName: r.name, name: memberName(r), invited: r.hostKind === "invited",
    online: c.now() - r.lastSeen <= 300000 }));
}

// Invited members can provide continuity for a hosted teammate while they
// are checking in. An invitation handoff itself is an atomic membership swap.
export const hasPeer = (runs, seatId) => runs.some((r) => r.seatId !== seatId && r.online);

// A session is due on compactions or on time, never on how much it posts.
// None is due before the minimum stint; every one is due at the maximum.
export const MAX_STINT = "maximum stint";
const upFor = (ms) => {
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60;
  return [h ? `${h} h` : "", m || !h ? `${m} min` : ""].filter(Boolean).join(" ");
};
export function workload(c, id, runs, mode, nextAt = null, lastSeatId = null) {
  const p = policies[mode], { min, max } = rotationStints(c.root);
  return runs.map((r) => {
    const compactions = Math.max(r.reported ?? 0, r.detected ?? 0);
    const signal = r.reported == null && r.detected == null ? null :
      r.detected != null && r.detected >= (r.reported || 0) ? "detected" : "reported";
    const now = c.now(), age = now - r.joinedAt;
    const maximumAt = r.joinedAt + Math.max(min, max) * 60000;
    const overdue = now >= maximumAt;
    const reason = age < min * 60000 ? null :
      overdue ? `Up ${upFor(age)} · ${MAX_STINT}` :
      compactions >= p.compactions ? `${compactions} ${signal} compaction${compactions === 1 ? "" : "s"}` : null;
    const thresholdAt = compactions >= p.compactions ? r.joinedAt + min * 60000 : maximumAt;
    // A different seat can skip the gap at its deadline. Cancelling a request
    // still gives that same seat the full gap before another automatic request.
    const earliest = Math.max(thresholdAt, nextAt ?? 0);
    const eligibleAt = mode === "manual" || r.invited ? null :
      r.seatId === lastSeatId ? earliest : Math.min(maximumAt, earliest);
    const tracking = r.invited || !["codex", "claude"].includes(r.engine) ? "reported" :
      !r.nativeSessionId ? "missing" : c.rotation?.tracking?.get(r.agentId) ?? "pending";
    return { seatId: r.seatId, agentId: r.agentId, name: r.name, lead: !!r.leadKind,
      invited: r.invited, online: r.online, joinedAt: r.joinedAt, compactions, signal, reason,
      tracking, overdue, eligibleAt, maximumAt };
  });
}

// Oldest deadline first. Only the early turns compete by compaction count.
export function dueFirst(a, b) {
  if (a.overdue || b.overdue)
    return Number(b.overdue) - Number(a.overdue) || a.joinedAt - b.joinedAt || Number(a.lead) - Number(b.lead);
  return b.compactions - a.compactions || a.joinedAt - b.joinedAt || Number(a.lead) - Number(b.lead);
}
