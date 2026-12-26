// A passing check for another milestone cannot certify this delivery.
// While planning, suppress duplicate drafts for checks already in progress
// or awaiting a focused retry. Only a current pass counts at completion.
export function uncoveredChanges(tasks, planning = false) {
  const index = new Map(tasks.map(t => [t.id, t]));
  const covered = new Set();
  for (const t of tasks) {
    if (t.kind !== "verify" || t.status === "cancelled") continue;
    if (!planning && (t.status !== "completed" || t.outcome !== "pass" || t.readiness.state === "stale")) continue;
    for (const id of t.covers ?? []) {
      if ((index.get(id)?.milestoneId ?? null) === (t.milestoneId ?? null)) covered.add(id);
    }
  }
  return tasks.filter(t => t.status === "completed" && t.readiness.state !== "stale" &&
    !t.outcome && !covered.has(t.id) && (t.kind === "build" || !t.kind && t.delivery !== "not_applicable"));
}
