import { channelPauseText, channelResumeText } from "./channel-pause.js";
import { compareResults } from "./task-readiness.js";
import { assignmentGuidance, awaitingOrchestrator, checkSummary, namingRequest } from "./work-control.js";
import { workInsights } from "./work-insights.js";
import { memberName } from "./channel-names.js";
import { activeTeam, direction } from "./work-direction.js";
import { methodFor, projectMemory } from "./work-method.js";
import { outstandingChecks } from "./channel-milestones.js";

const open = (t) => !["completed", "cancelled"].includes(t.status);
const waiting = (t) => t.readiness?.state === "waiting";
const onHold = (q) => q.status === "human_answered" && q.requiresHuman && q.blocksTaskIds.length && q.answer?.allowWork !== true;
const issue = (t) => t.readiness?.reasons.slice(0, 3).join(" ") || t.blocker || "";

function projectState(ch) {
  if (ch.endedAt != null) return "finished";
  if (ch.stoppedAt != null) return "stopped";
  if (ch.stoppingAt != null) return "stopping";
  return ch.pausedAt != null ? "paused" : "working";
}

// The text is safe to paste back into this channel. Never include DMs, stored
// credentials, native session IDs or private orchestrator/seat instructions.
export function lastCheckpoint(c, id, name) {
  const e = c.get(`SELECT id,authorId,createdAt,payload FROM channel_events
    WHERE channelId=? AND type='work.checkpoint' AND recipientId IS NULL ORDER BY id DESC LIMIT 1`, id);
  if (!e) return null;
  const { summary, next, risks } = JSON.parse(e.payload);
  // Presence, receipts and a pause followed by a resume do not supersede a
  // handoff. A new session or a material change in direction or work does.
  const current = !c.get(`SELECT 1 FROM channel_events WHERE channelId=? AND id>? AND
    (type GLOB 'task.*' OR type GLOB 'decision.*' OR type GLOB 'question.*' OR type GLOB 'milestone.*'
     OR type GLOB 'work.check-*' OR type IN ('channel.brief','work.method','work.ready')
     OR (type='message' AND authorId='human' AND recipientId IS NULL AND json_extract(payload,'$.text') NOT IN (?,?))) LIMIT 1`,
    id, e.id, channelPauseText, channelResumeText) && !c.get(`SELECT 1 FROM channel_periods
      WHERE channelId=? AND firstEventId>? LIMIT 1`, id, e.id);
  return { eventId: e.id, author: name(e.authorId), at: e.createdAt, summary, next, risks, current };
}

function lastBroadcast(c, id) {
  return c.get(`SELECT id,json_extract(payload,'$.text') AS text FROM channel_events
    WHERE channelId=? AND type='message' AND authorId='human' AND recipientId IS NULL
    AND json_extract(payload,'$.text') NOT IN (?,?) ORDER BY id DESC LIMIT 1`, id, channelPauseText, channelResumeText);
}

function nextStep({ state, agent, ch, lead, awaitingLead, active, seatId, name, work, questions, milestone, done, reservations, latest, rotationFor }) {
  if (state === "finished") return "This channel has ended. No more work can be assigned here.";
  if (state === "stopped") return agent ? "Stop work and monitoring. Wait for Continue." :
    `Review the handoff${work.length ? " for " + work[0].id : ""}${reservations.length ? " and outstanding checks" : ""} before choosing which seats to continue.`;
  if (state === "stopping") return "Start no new work. Save final task updates and wrap-up notes before the deadline.";
  if (state === "paused") return "Park work safely. Wait for the human to unpause before starting or resuming work.";
  if (agent && !active(agent.id)) return "Check your reconnect request and current grant before acting. You have no active work grant.";

  const actor = agent?.id ?? "human", manages = !agent || (!awaitingLead && lead === actor);
  const mine = work.filter((t) => t.assigneeId === actor || t.handoff?.to === actor);
  if (agent && awaitingLead && !mine.length) return "Wait for the orchestrator or human to assign work. The orchestrator seat is unfilled.";
  const linked = questions.find((q) => q.status === "unanswered" &&
    (manages || q.blocksTaskIds.some((id) => mine.some((t) => t.id === id))));
  if (linked && (linked.requiresHuman || linked.blocksTaskIds.length)) {
    const target = linked.blocksTaskIds.length ? ` for ${linked.blocksTaskIds.slice(0, 3).join(", ")}` : "";
    if (!agent) return `Answer ${linked.id}${target} in Q&A. ${linked.title}`;
    if (linked.requiresHuman) return `Wait for the human on ${linked.id}${target}. Keep unrelated work moving.`;
    return `Check ${linked.id}${target} in Q&A before proceeding on the affected tasks.`;
  }
  const incoming = mine.find((t) => t.handoff?.to === actor);
  if (incoming) return `Review the handoff for ${incoming.id}. ${name(incoming.assigneeId)} remains responsible until you accept.`;
  const personal = mine.find((t) => !waiting(t)) || mine[0];
  if (personal) {
    const t = personal;
    if (ch.orchestrationOnly && ch.orchestratorId === actor) return `Delegate ${t.id}. This orchestrator coordinates only.`;
    if (t.handoff) return `Keep ownership of ${t.id} until ${name(t.handoff.to)} accepts the handoff.`;
    if (waiting(t)) return `Wait before proceeding on ${t.id}. ${issue(t)} Coordinate with the owners first.`;
    if (t.status === "blocked") return `Resolve the blocker on ${t.id} before resuming. ${t.blocker}`;
    if (t.status === "assigned") return `Review ${t.id} and accept or decline it before starting. ${t.title}`;
    return `Continue ${t.id} within its agreed scope. ${t.title}`;
  }
  const inherited = seatId && work.find((t) => t.assigneeSeatId === seatId || t.handoff?.toSeatId === seatId);
  if (inherited) return `Confirm ownership of ${inherited.id} with the lead. Your seat matches, but the membership changed.`;
  if (manages) {
    const absent = work.find((t) => (t.assigneeId && !active(t.assigneeId)) || (t.handoff && !active(t.handoff.to)));
    const rotating = absent?.assigneeId && rotationFor(absent.assigneeId);
    if (rotating?.deferredAt != null) return `Keep ${absent.id} reserved for ${rotating.name}. The handoff is held for review. Continue independent work.`;
    if (rotating && rotating.fromAgentId === absent.assigneeId)
      return rotating.state === "failed" ? `Check the failed rotation for ${rotating.name} before reassigning ${absent.id}.` :
        `Keep ${absent.id} reserved for ${rotating.name} until the fresh session confirms takeover. Continue independent work.`;
    if (absent) return `Restore or reassign ${absent.id}. ${name(!active(absent.assigneeId) ? absent.assigneeId : absent.handoff.to)} has no active grant.`;
    const handoff = work.find((t) => t.handoff);
    if (handoff) return `Confirm the ${handoff.id} handoff with ${name(handoff.handoff.to)}. ${name(handoff.assigneeId)} still owns it.`;
    const blocked = work.find((t) => t.status === "blocked");
    if (blocked) return `Help ${name(blocked.assigneeId)} unblock ${blocked.id}. ${blocked.blocker}`;
    const free = work.find((t) => t.status === "open" && !waiting(t));
    if (free) return `Assign one owner to ${free.id} and confirm acceptance. ${free.title}`;
    const ongoing = work.find((t) => !waiting(t)) || work[0];
    if (ongoing) {
      if (waiting(ongoing)) return `Resolve the hold on ${ongoing.id}. ${issue(ongoing)}`;
      if (ongoing.status === "assigned") return `Await acceptance of ${ongoing.id} by ${name(ongoing.assigneeId)} before counting it as started.`;
      return `${name(ongoing.assigneeId)} owns ${ongoing.id}. Check the evidence before integrating or assigning overlapping edits.`;
    }
    if (reservations.length) return `Reconcile open check #${reservations[0].id} with ${name(reservations[0].by)} before launching another run.`;
    if (linked) return `Review ${linked.id} in Q&A. ${linked.title}`;
    const check = outstandingChecks(done).find(t => !t.milestoneId || t.milestoneId === milestone?.id);
    if (check?.readiness.approvals?.length) return `Keep ${check.id} on hold until the human approves ${check.readiness.approvals.join(", ")}.`;
    if (check && (check.outcome === "fail" || check.readiness?.state === "stale"))
      return `Inspect ${check.id} and confirm a fix and fresh evidence before relying on this result.`;
    if (milestone) return `Check the outcome for ${milestone.id} and plan any missing work. ${milestone.outcome}`;
    if (latest) return `From ${latest.author} · ${latest.next}`;
    if (ch.delivered) return "Review this session’s evidence against the goal, then save a handoff with any remaining work.";
    if (ch.focus) return `Plan the next outcome for this session. ${ch.focus}`;
    return done.length ? "Check the delivered evidence against the brief and agree on any remaining work." :
      "Define an observable first outcome. Give the riskiest unknown a task and one owner.";
  }
  const available = work.find((t) => t.status === "open" && !waiting(t));
  return available ? `Coordinate with the lead before accepting unassigned ${available.id}. ${available.title}` :
    "No open assignment for you. Check unread messages and coordinate with the lead before starting new work.";
}

// Draw from durable state in a fixed budget. Limit each section separately so
// one long goal, huge task backlog or noisy history cannot bury the handoff.
// Viewing this projection is never a history read or an acknowledgment.
export function workBrief(c, id, agent = null, { periodId } = {}) {
  const ch = c.channel(id), state = projectState(ch), asOf = c.now();
  const throughEventId = c.get("SELECT coalesce(max(id),0) AS n FROM channel_events WHERE channelId=?", id).n;
  const period = c.get("SELECT focus,firstEventId FROM channel_periods WHERE channelId=? ORDER BY rowid DESC LIMIT 1", id);
  const lead = c.teamLeadId(id), seatId = agent ? c.seats.seatId(c.agent(id, agent.id).id) : null;
  const awaitingLead = awaitingOrchestrator(c, ch);
  const members = new Map(c.all(`SELECT a.id,a.name,a.sessionNumber,b.seatId,a.work,a.phase,a.channelId,
    a.engine,a.model,a.effort,a.roles,a.lastSeen FROM agents a
    LEFT JOIN channel_period_bindings b ON b.agentId=a.id AND b.revokedAt IS NULL AND a.leftAt IS NULL
    WHERE a.channelId=?`, id).map((member) => [member.id, { ...member, name: memberName(member) }]));
  const name = (memberId) => memberId === "human" ? "Human" : members.get(memberId)?.name ?? "Unassigned";
  const active = (memberId) => memberId === "human" || !!members.get(memberId)?.seatId;
  const checkpoint = lastCheckpoint(c, id, name), broadcast = lastBroadcast(c, id);
  const tasks = c.tasks.list(id), work = tasks.filter(open);
  const done = tasks.filter((t) => t.status === "completed").sort((a, b) => compareResults(b, a));
  const milestones = c.milestones.rows(id);
  const milestone = milestones.find((m) => m.status === "active") ?? milestones.find((m) => m.status === "planned");
  const decisions = c.decisions.list(id).filter((d) => d.status === "active" && d.current)
    .sort((a, b) => Number(b.kind === "decree") - Number(a.kind === "decree") || b.current.acceptedAt - a.current.acceptedAt);
  const checks = checkSummary(c, id);
  const rotation = agent && c.rotation.self(id, agent.id);
  const actor = agent?.id ?? "human", owned = new Set(), unblocks = new Map();
  const naming = active(actor) && !rotation?.action && namingRequest(ch, agent?.id);
  // Only a current grant is evidence that a session can take work. Use the
  // running member's identity, not the seat's preferences for its next start.
  const rotationFor = (memberId) => c.rotation.forMember(id, memberId);
  const team = agent && actor === lead && !awaitingLead ? activeTeam(c, id, ch, members.values(), work) : null;
  const method = methodFor(c, id, ch.purpose);
  const memory = projectMemory(decisions, method);
  const plan = team && state === "working" ? direction(tasks, team, milestone, method, checks, asOf, checkpoint) : null;
  const inherited = new Set();
  for (const task of rotation?.assignments ?? []) owned.add(task.id);
  for (const t of work) {
    if (t.assigneeId === actor || t.handoff?.to === actor) owned.add(t.id);
    else if (seatId && (t.assigneeSeatId === seatId || t.handoff?.toSeatId === seatId)) inherited.add(t.id);
    for (const dep of t.readiness?.waitingOn ?? []) unblocks.set(dep, (unblocks.get(dep) || 0) + 1);
  }
  // Show the reader's assignments first. Prefer prerequisites that would free
  // other work. Requests and handoffs never transfer ownership implicitly.
  const rank = (t) => (owned.has(t.id) ? 200 : inherited.has(t.id) ? 100 : 0) + (t.handoff || t.status === "blocked" ? 30 : 0) +
    (t.status === "in_progress" ? 20 : 0) + (waiting(t) ? 0 : 10) + Math.min(unblocks.get(t.id) || 0, 9);
  work.sort((a, b) => rank(b) - rank(a) || b.updatedAt - a.updatedAt);
  const questionRank = (q) => (q.status === "unanswered" ? 20 : onHold(q) ? 15 : 0) +
    (q.blocksTaskIds.some((key) => owned.has(key)) ? 10 : 0) + (q.requiresHuman ? 5 : 0) + (q.blocksTaskIds.length ? 1 : 0);
  const questions = c.questions.list(id).filter((q) => q.status !== "withdrawn")
    .sort((a, b) => questionRank(b) - questionRank(a) || (b.answer?.answeredAt ?? b.askedAt) - (a.answer?.answeredAt ?? a.askedAt));

  let truncated = false;
  function clip(value, max) {
    const line = String(value ?? "").replace(/[\s\x00-\x1f]+/gu, " ").trim();
    if (line.length <= max) return line;
    truncated = true;
    return line.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
  }
  const latest = checkpoint?.current ? checkpoint : null;
  const delivered = done.length && c.get(`SELECT 1 FROM channel_events
    WHERE channelId=? AND type='task.complete' AND id>=? LIMIT 1`, id, period?.firstEventId ?? 0);
  const next = clip(state === "working" && rotation?.action ? "Check self.rotation. " + rotation.instruction :
    naming?.instruction ?? nextStep({ state, agent, ch: { ...ch, focus: period?.focus, delivered }, lead, awaitingLead, active, seatId, name, work, questions, milestone, done, latest, reservations: checks.running, rotationFor }), 220);
  const lines = [
    `${clip(ch.title, 90)} · ${state}${agent ? " · " + name(actor) : ""}`,
    "Shared excerpts only. Review unread messages and current assignments before acting. DMs are excluded.",
    `Next · ${next}`,
  ];
  if (team && state === "working") lines.push(assignmentGuidance);
  function section(title, items, count, length, describe) {
    if (!items.length) return;
    const omitted = items.length - count;
    if (omitted > 0) truncated = true;
    lines.push("", title + (omitted > 0 ? ` (+${omitted} more)` : ""));
    for (const item of items.slice(0, count)) lines.push("• " + clip(describe(item), length));
  }
  const goalAt = lines.length;
  if (memory.rules.length || memory.moreRules) {
    lines.push(`Human rules · ${memory.rules.length + memory.moreRules} active. Read memory.rules in full before acting.`);
    if (memory.requiredReading) lines.push(memory.requiredReading);
  }
  if (method.eventId || method.kind !== "general") {
    lines.push(`Method · ${method.label} · ${clip(method.approach, 145)}`);
    if (method.target) lines.push("Done when · " + clip(method.target, 150));
    if (method.lessons) lines.push("What we learned · " + clip(method.lessons, 165));
  }
  if (plan?.alerts.length) lines.push("Attention · " + clip(plan.alerts[0].text, 160));

  if (milestone) lines.push(`${milestone.id} (${milestone.status}) · ${clip(milestone.title, 65)} · ${clip(milestone.outcome, 125)}`);
  if (broadcast) lines.push(`Human broadcast #${broadcast.id}${broadcast.id < period?.firstEventId ? " (earlier)" : ""} · ${clip(broadcast.text, 180)}`);
  if (checkpoint) {
    lines.push("", `Checkpoint #${checkpoint.eventId}${checkpoint.eventId < period?.firstEventId ? " (earlier session)" : ""} · ${checkpoint.author} · ${new Date(checkpoint.at).toISOString()}`,
      clip(checkpoint.summary, 184), `Suggested next · ${clip(checkpoint.next, 145)}`);
    if (checkpoint.risks) lines.push(`Risks · ${clip(checkpoint.risks, 120)}`);
  }
  section("Open work", work, 6, 182, (t) => {
    const owner = name(t.assigneeId) + (t.assigneeId && !active(t.assigneeId) ? " (no grant)" : "");
    const label = t.handoff?.to === actor ? " · offered to you" : t.assigneeId !== actor ? "" :
      t.status === "assigned" ? " · awaiting your acceptance" : " · yours";
    const scope = t.writeScopes?.length ? ` · ${t.readiness?.holdsScopes ? "holds" : "scope"} ${t.writeScopes.join(", ")}` : "";
    const detail = t.handoff ? ` · to ${name(t.handoff.to)} pending · ${t.handoff.note}` :
      issue(t) ? ` · ${issue(t)}` : t.description && owned.has(t.id) ? ` · ${t.description}` : "";
    const status = waiting(t) ? "waiting" : t.status.replaceAll("_", " ");
    return `${t.id} · ${owner}${label} · ${status} · ${clip(t.title, 65)}${scope}${detail}`;
  });
  if (!work.length) section("Last member reports", [...members.values()].filter((m) => m.seatId && m.work), 3, 130,
    (m) => `${m.name} (${m.phase}) · ${m.work}`);
  section("Open check reservations", checks.running, 2, 126,
    (r) => `#${r.id} · ${name(r.by)} · ${r.resource} · ${r.name} · ${r.revision}`);
  section("Q&A", questions, 3, 135, (q) => {
    const context = q.blocksTaskIds.length ? ` (${q.blocksTaskIds.join(", ")})` : "";
    const label = onHold(q) ? "human answer · work on hold" : q.answer ? (q.status === "human_answered" ? "human answer" : "working answer") :
      (q.requiresHuman ? "human required" : "open");
    const answer = q.answer ? " · " + [q.answer.optionText, q.answer.text].filter(Boolean).join(" ") : "";
    return `${q.id}${context} · ${label} · ${clip(q.title, 60)}${answer}`;
  });
  section("Decisions in force", decisions, 3, 145,
    (d) => `${d.kind} · ${clip(d.title, 48)} · ${d.current.text}`);
  section("Recent evidence", done, 3, 145, (t) => {
    const stale = t.readiness?.state === "stale" ? "OUTDATED · " : "";
    const covers = t.covers?.length ? " for " + t.covers.join(", ") : "";
    return `${t.id} · ${stale}${t.outcome || t.delivery || "completed"}${covers} · ${clip(t.title, 40)} · ${t.evidence}`;
  });
  const notes = c.all(`SELECT n.agentId,n.note FROM channel_stop_notes n WHERE n.periodId=(
      SELECT p.id FROM channel_periods p JOIN channel_stops s ON s.periodId=p.id
      WHERE p.channelId=? AND s.closedAt IS NOT NULL ORDER BY p.rowid DESC LIMIT 1)
      ORDER BY n.seatId=? DESC,n.note IS NOT NULL DESC,n.rowid`, id, seatId);
  const gaps = notes.filter((row) => !row.note).length;
  section(gaps ? `Last stop · ${gaps} missing wrap-up${gaps === 1 ? "" : "s"}` : "Last stop", notes, 3, 122, (row) => {
    const n = JSON.parse(row.note || "{}");
    const note = [n.nextStep, n.blockers && "Blocked by " + n.blockers, n.inProgress, n.finished, n.files].filter(Boolean).join(" · ");
    return `${name(row.agentId)} · ${note || "No handoff notes saved"}`;
  });
  const files = c.files.registered(id).filter((f) => f.key && f.status !== "superseded").reverse();
  section("Key files", files, 3, 85, (f) => `${c.files.describe(f).missing ? "Missing · " : ""}${f.relPath}`);
  if (period?.focus) {
    const available = Math.max(170, Math.min(1800, 5120 - lines.join("\n").length));
    lines.splice(goalAt, 0, `Session focus · ${clip(period.focus, available)}`);
  }
  if (ch.purpose) {
    const available = Math.max(330, Math.min(2400, 5470 - lines.join("\n").length));
    lines.splice(goalAt, 0, `Goal · ${clip(ch.purpose, available)}`);
  }
  const text = lines.join("\n");
  const request = agent && c.periods.ownAttempt(id, actor);
  const reconnect = request ? { attemptId: request.attemptId, periodId: request.periodId, seatId: request.seatId, expiresAt: request.expiresAt } : null;
  return {
    state, asOf, throughEventId, text, next, truncated, checkpoint, memory, spend: checks.spend,
    ...(plan ? { direction: plan } : {}),
    ...(team ? { team } : {}),
    ...(agent ? { self: { id: actor, name: name(actor), grant: c.periods.grant(id, actor), reconnect, ...(naming ? { naming } : {}), ...(rotation ? { rotation } : {}) } }
      : { insights: workInsights(c, id, asOf, periodId) }),
  };
}
