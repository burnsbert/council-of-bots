import { outstandingChecks } from "./channel-milestones.js";
import { TaskPlan } from "./task-readiness.js";
import { uncoveredChanges } from "./work-coverage.js";

const roles = {
  research: /research|analys|investigat/i, requirements: /product|research|requirements/i,
  design: /design|ux|ui\b/i, build: /builder|engineer|develop|implement/i,
  review: /review|qa\b|test/i, verify: /review|qa\b|test|verif/i,
};

// A small preference between developers, only for clearly one-sided work.
// Mixed tasks keep the ordinary ranking by inputs, model and workload.
function buildSpecialty(task) {
  if (task.kind && task.kind !== "build") return null;
  const text = [task.title, ...(task.writeScopes ?? [])].join(" ").replaceAll("_", " ");
  const front = /\b(front[ -]?end|ui|ux|interface|layout|css|accessibility|screens?|components?)\b/i.test(text);
  const back = /\b(back[ -]?end|api|endpoints?|database|sql|schema|migrations?|server|data pipeline)\b/i.test(text);
  if (front === back) return null;
  return front ? /\bfront[ -]?end\b/i : /\bback[ -]?end\b/i;
}

export function activeTeam(c, id, ch, members, tasks) {
  const rotating = c.rotation.current(id);
  const load = new Map();
  for (const t of tasks) if (t.status !== "completed" && t.status !== "cancelled")
    load.set(t.assigneeId, (load.get(t.assigneeId) ?? 0) + 1);
  return [...members].filter(m => m.seatId).map(m => ({
    id: m.id, seatId: m.seatId, name: m.name, roles: Array.isArray(m.roles) ? m.roles : c.rolesOf(m), engine: m.engine, model: m.model || null, effort: m.effort || null,
    phase: m.phase, lastSeen: m.lastSeen, openAssignments: load.get(m.id) ?? 0,
    ...(m.seatId === rotating?.seatId ? { rotating: true } : {}),
    ...(ch.orchestrationOnly && m.id === ch.orchestratorId ? { coordinationOnly: true } : {}),
  }));
}

// Recommend, never dispatch or accept. Unknown models have no invented ranking.
// A second model is useful for checks. Familiarity is useful for dependent builds.
function recommend(task, team, index, proposed, now) {
  const check = ["review", "verify"].includes(task.kind);
  const specialty = buildSpecialty(task);
  const inputs = [...(task.covers ?? []), ...(task.dependsOn ?? [])].map(id => index.get(id)).filter(Boolean);
  const authors = new Set(inputs.map(t => t.assigneeId).filter(Boolean));
  for (const m of team) if (inputs.some(t => t.assigneeSeatId === m.seatId)) authors.add(m.id);
  const authorModels = team.filter(m => authors.has(m.id) && m.model).map(m => m.model);
  const candidates = team.filter(m => !m.coordinationOnly && !m.rotating && m.phase !== "blocked");
  const ranked = candidates.map(m => {
    const specialist = specialty && m.roles.find(r => specialty.test(r));
    const match = m.roles.find(r => roles[task.kind]?.test(r));
    const independent = check && authors.size > 0 && !authors.has(m.id);
    const different = independent && authorModels.length && m.model && !authorModels.includes(m.model);
    const context = !check && authors.has(m.id);
    const scrutiny = check || task.kind === "research" || task.kind === "design" || !!task.rechecking;
    const deep = scrutiny && /^(high|xhigh|max|extra.high)$/i.test(m.effort ?? "");
    const count = m.openAssignments + (proposed.get(m.id) ?? 0);
    const quiet = now - m.lastSeen > 5 * 60000;
    const score = (independent ? 100 : 0) + (different ? 2 : 0) + (context ? 3 : 0) +
      (match ? 5 : 0) + (specialist ? 1 : 0) + (deep ? 3 : 0) - count * 6 - (quiet ? 20 : 0) - (m.phase === "working" ? 1 : 0);
    const why = [independent ? "independent of the covered work" : check && authors.has(m.id) ? "self-check only" : "",
      different && "second model", specialist || match, context && "owns an input",
      [m.model || m.engine, m.effort].filter(Boolean).join(" · "), count ? count + " open or proposed" : "no assignments",
      quiet && "confirm availability"].filter(Boolean).join(" · ");
    return { score, memberId: m.id, name: m.name, why };
  }).sort((a,b) => b.score - a.score);
  if (!ranked.length) return null;
  const { score, ...choice } = ranked[0];
  return choice;
}

export function direction(tasks, team, milestone, method, checks, now, checkpoint) {
  const index = new Map(tasks.map(t => [t.id, t]));
  const living = tasks.filter(t => !["completed", "cancelled"].includes(t.status));
  const inScope = (t) => !t.milestoneId || t.milestoneId === milestone?.id;
  const stalled = living.filter(t => t.status === "blocked" || t.readiness.conflicts.length);
  const holds = tasks.filter(t => t.readiness.approvals?.length);
  const defects = outstandingChecks(tasks).filter(inScope);
  const unlocks = new Map();
  for (const t of living) for (const id of t.readiness.waitingOn)
    unlocks.set(id, (unlocks.get(id) || 0) + 1);
  const schedulable = t => !milestone || ["research", "requirements", "design"].includes(t.kind) ||
    (milestone.status === "active" && t.milestoneId === milestone.id);
  const ready = living.filter(t => t.status === "open" && t.readiness.state === "ready" && schedulable(t))
    .sort((a,b) => Number(!!b.rechecking) - Number(!!a.rechecking) ||
      (unlocks.get(b.id) || 0) - (unlocks.get(a.id) || 0) || a.createdAt - b.createdAt);
  const suggestions = [], proposed = new Map(), claimed = [];
  for (const task of ready) {
    if (suggestions.length >= 5) break;
    // Simulate each recommendation as a live claim, including parent directories.
    if (claimed.length && new TaskPlan(claimed).conflicts(task).length) continue;
    const candidate = recommend(task, team, index, proposed, now);
    if (!candidate) break;
    suggestions.push({ taskId: task.id, version: task.version, unlocks: unlocks.get(task.id) || 0, ...candidate });
    proposed.set(candidate.memberId, (proposed.get(candidate.memberId) ?? 0) + 1);
    if (task.writeScopes?.length) claimed.push({ ...task, status: "in_progress", assigneeId: candidate.memberId });
  }
  // Propose one integrated check for completed work with no current or pending verification.
  const changes = uncoveredChanges(tasks, true).filter(inScope);
  const batch = changes.filter(t => t.milestoneId === changes[0]?.milestoneId).slice(0, 50);
  const covers = batch.map(t => t.id);
  const pending = living.filter(t => (batch.length ? t.milestoneId === batch[0].milestoneId : inScope(t)) &&
    !t.readiness.approvals?.length && t.status !== "blocked" && (t.kind === "build" || !t.kind));
  const verification = batch.length ? {
    covers, milestoneId: batch[0].milestoneId, waitingFor: pending.map(t => t.id).slice(0, 8),
    // This is an alternative draft for later. Rank against real assignments.
    candidate: recommend({ kind: "verify", covers }, team, index, new Map(), now),
  } : null;
  const alerts = [];
  const rechecks = defects.filter(t => !t.readiness.approvals?.length);
  if (rechecks.length) alerts.push({ type: "proof", text: "Repair and recheck " + rechecks.slice(0, 4).map(t => t.id).join(", ") + " before relying on the result." });
  if (checks.running.some(r => r.orphaned)) alerts.push({ type: "owner", text: "A check lost its owner. Verify the external job stopped before releasing the reservation." });
  if (checks.spend?.overBudget) alerts.push({ type: "budget", text: "Check budget reached. Review the evidence and justify the next expensive run." });
  if (stalled.length) alerts.push({ type: "blocked", text: "Resolve " + stalled.slice(0, 4).map(t => t.id).join(", ") + ". Keep independent work moving." });
  if (checks.spend?.failed >= 2) alerts.push({ type: "method", text: "Multiple expensive checks failed. Reproduce the issue cheaply and change one variable before another full run." });
  if (milestone?.status === "planned") alerts.push({ type: "milestone", text: "Confirm the outcome and start " + milestone.id + " before assigning its build work." });
  if (holds.length) alerts.push({ type: "approval", text: "Leave " + holds.slice(0, 4).map(t => t.id).join(", ") + " on hold until approved." });
  const action = alerts.find(a => a.type !== "approval")?.text || (suggestions.length ? "Offer " + suggestions[0].taskId + " to " + suggestions[0].name + " and confirm acceptance." :
    !tasks.length ? method.approach : verification && !pending.length ? "Verify " + covers.slice(0, 5).join(", ") + (covers.length > 5 ? " and related changes" : "") + " in one pass." :
    pending.length ? "Keep local checks focused. Batch the integrated pass when related work lands." :
    holds.length ? alerts.at(-1).text :
    living.length ? "Review outstanding ownership and the next dependency." : "Compare the evidence with the outcome. Record any remaining gap or finish.");
  // When the queue is empty a final handoff may explicitly say to stop.
  // Keep any proof gaps visible without prescribing another run.
  if (checkpoint?.current && !living.length && !milestone && !checks.running.length && !defects.length)
    return { action: "From " + checkpoint.author + " · " + checkpoint.next, suggestions, alerts, verification: null };
  return { action, suggestions, alerts, verification };
}
