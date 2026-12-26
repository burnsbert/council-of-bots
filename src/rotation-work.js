import { fail } from "./store.js";
import { checks } from "./work-control.js";

const open = (task) => task.status !== "completed" && task.status !== "cancelled";

// A running job has a real owner outside Council. A pending handoff has two
// people who must settle it before either participant can be replaced.
export function rotationBlocker(c, id, agentId, running = checks(c, id).running, tasks = c.tasks.rows(id)) {
  const run = running.find((r) => r.by === agentId);
  if (run) return `Finish check #${run.id} on ${run.resource} before rotating.`;
  const pending = tasks.find((t) => open(t) && t.handoff &&
    (t.assigneeId === agentId || t.handoff.to === agentId));
  return pending ? `Resolve the handoff for ${pending.id} before rotating.` : "";
}

export function rotationAssignments(c, id, agentId) {
  return c.tasks.rows(id).filter((t) => open(t) && t.assigneeId === agentId)
    .map(({ id, version, title, status, writeScopes = [], blocker = "" }) =>
      ({ id, version, title, status, writeScopes, blocker }));
}

// The caller records the successor's explicit acknowledgment in the same
// atomic mutation. Use raw tasks, never persist computed readiness or copy
// private handoff text into a shared event.
export function acceptAssignments(c, id, rotation, newAgentId) {
  const { seatId, periodId, fromAgentId, assignments } = rotation;
  const ch = c.writable(id);
  if (ch.pausedAt != null || ch.stoppingAt != null || ch.stoppedAt != null)
    fail(409, "Resume the project before accepting the handoff.");
  const grant = c.periods.grant(id, newAgentId);
  if (!grant || grant.periodId !== periodId || c.seats.get(id, seatId).agentId !== newAgentId ||
      !c.get(`SELECT 1 FROM channel_period_bindings
        WHERE periodId=? AND seatId=? AND agentId=? AND revokedAt IS NOT NULL`, periodId, seatId, fromAgentId))
    fail(409, "The member, seat or work period changed. Review the current handoff.");
  const blocker = rotationBlocker(c, id, fromAgentId);
  if (blocker) fail(409, blocker);

  // Reassigned and finished work stays where it is. A changed or new task
  // still held by the outgoing member requires a fresh acknowledgment.
  if (!Array.isArray(assignments) || assignments.some((t) =>
    !t || typeof t.id !== "string" || !Number.isSafeInteger(t.version) || t.version < 1))
    fail(400, "Confirm the list of task IDs and versions from your handoff.");
  const versions = new Map(assignments.map((t) => [t.id, t.version]));
  if (versions.size !== assignments.length) fail(400, "Confirm each assignment only once.");
  const tasks = c.tasks.rows(id).filter((t) => open(t) && t.assigneeId === fromAgentId);
  for (const task of tasks) {
    if (task.assigneeSeatId !== seatId || task.version !== versions.get(task.id))
      fail(409, `${task.id} changed. Review the current assignments before accepting the handoff.`);
  }
  if (tasks.length) c.tasks.requireWorker(id, newAgentId);
  for (const task of tasks) {
    // Ordinary reassignment releases scopes and clears blockers. This is the
    // same seat continuing already accepted work, with the same input versions.
    task.assigneeId = newAgentId;
    task.version++;
    task.updatedAt = c.now();
    if (task.acceptedAt != null) {
      task.acceptedBy = newAgentId;
      task.acceptedAt = task.updatedAt;
    }
    c.tasks.commit(task, "takeover", newAgentId, "Fresh session confirmed the handoff for this seat.");
  }
  return tasks.map((task) => task.id);
}
