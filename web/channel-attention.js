// What is waiting on the human. With no orchestrator the human leads the
// project alongside the team lead, so one strip above the tabs counts
// everything that wants them, and the browser tab title carries the total.
// It is worked out from the channel snapshot alone.

// Whether an orchestrator leads the channel now: one is assigned and still a member.
export const hasOrchestrator = (state) =>
  !!state?.channel?.orchestratorId && state.teamLeadId === state.channel.orchestratorId;

// A flagged decision the human hasn't answered yet.
export const awaitsReview = (decision) =>
  !!decision.review && !decision.review.endorsedAt && decision.status !== "retired";

// A milestone change the team lead made tentatively, which the human hasn't
// confirmed or undone.
export const isTentative = (milestone) => !!milestone.tentative;

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function needsYou(state) {
  const channel = state?.channel;
  if (!channel || channel.archived || channel.endedAt != null) return { show: false, total: 0, items: [] };
  // A refresh that continued a stopped project is done, but its member may keep
  // spending quota: say so, with or without an orchestrator.
  const refreshes = (state.refreshNotices || []).map((n) => ({
    key: "refresh", count: 1, action: "stop", refreshId: n.refreshId,
    label: `Refresh ${n.outcome === "complete" ? "done" : "incomplete"}; ${n.seatName} is still running`,
  }));
  // A team whose orchestrator is stopped or on its way back after Continue still has
  // one: its reviews wait for it instead of landing on the human for a few seconds.
  const lead = (state.seats || []).find((s) => !s.retiredAt && s.leadKind === "orchestrator");
  const leadOutcome = state.operation?.kind === "continue" ? state.operation.seats?.find((s) => s.seatId === lead?.id)?.outcome : null;
  const leadReturning = !!lead && (channel.stoppedAt != null || ["checking", "needs_attention"].includes(leadOutcome));
  if (hasOrchestrator(state) || leadReturning) return { show: refreshes.length > 0, total: refreshes.length, items: refreshes };
  const finished = (t) => t.status === "completed" || t.status === "cancelled";
  const questions = (state.questions || []).filter((q) => q.status === "unanswered").length;
  const decisions = (state.decisions || []).filter(awaitsReview).length;
  const tentative = (state.milestones || []).filter(isTentative);
  const contested = tentative.filter((m) => m.tentative.contested).length;
  const tasks = (state.tasks || []).filter((t) => !finished(t) && (t.assigneeId === "human" || t.handoff?.to === "human")).length;
  const petitions = (state.decisions || []).reduce((n, d) => n + (d.status === "retired" ? 0 : (d.petitions || []).filter((p) => p.status === "open").length), 0);
  const items = [
    questions && { key: "questions", count: questions, view: "questions", label: `${plural(questions, "question")} to answer` },
    decisions && { key: "decisions", count: decisions, view: "decisions", label: `${plural(decisions, "decision")} to review` },
    tentative.length && { key: "milestones", count: tentative.length, view: "milestones", label: `${plural(tentative.length, "tentative milestone")}${contested ? `, ${contested} contested` : ""}` },
    tasks && { key: "tasks", count: tasks, view: "tasks", label: `${plural(tasks, "task")} assigned to you` },
    petitions && { key: "petitions", count: petitions, view: "decisions", label: `${plural(petitions, "petition")} to answer` },
    ...refreshes,
  ].filter(Boolean);
  const total = items.reduce((n, item) => n + item.count, 0);
  return { show: true, total, items };
}

// The browser tab title: the total first, so a human watching another tab sees it.
export function channelTitle(state) {
  const title = `${state.channel.title} · Work channel`;
  const { show, total } = needsYou(state);
  return show && total ? `(${total}) ${title}` : title;
}
