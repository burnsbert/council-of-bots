import { workBrief } from "./work-brief.js";

// Keep a turn proportional to the change since the last turn. Never cut a
// message in half or report delivery of items left for a later page.
export function promptPage(page, budget = 16000) {
  let used = 0;
  for (const [i, event] of page.events.entries()) {
    used += JSON.stringify(event).length;
    if (i > 0 && used > budget) {
      const events = page.events.slice(0, i);
      return { ...page, events, hasMore: true, cursor: events.at(-1).id };
    }
  }
  return page;
}

export function promptState(c, id, self, snapshot, catchUp, condensed = false) {
  const full = { ...snapshot, ...(catchUp ? { catchUp } : {}) };
  if (!condensed && JSON.stringify(full).length <= 14000) return full;
  const { channel, teamLeadId, agents } = snapshot;
  const { text, throughEventId, team, memory, direction, checkpoint } = workBrief(c, id, self);
  return {
    channel: {
      id, title: channel.title, orchestrationOnly: channel.orchestrationOnly,
      orchestratorId: channel.orchestratorId, orchestratorGuidance: channel.orchestratorGuidance,
      pausedAt: channel.pausedAt, currentPeriodId: channel.currentPeriodId,
    },
    teamLeadId, self: { id: self.id, name: self.name, grant: snapshot.self.grant,
      ...(snapshot.self.naming ? { naming: snapshot.self.naming } : {}) },
    agents: team ?? agents.filter((a) => !a.leftAt).map(({ id, name, roles, phase, engine, model, effort }) =>
      ({ id, name, roles, phase, engine, model, effort })),
    handoff: { text, throughEventId, checkpoint }, memory, ...(direction ? { direction } : {}),
    context: "Large project. This is a shared excerpt. Use channel for the full brief, channel_tasks for current versions and channel_history for earlier messages. Follow current human directions and reconcile assignments before acting.",
    ...(catchUp ? { catchUp: { afterEventId: catchUp.afterEventId, throughEventId: catchUp.throughEventId, focus: catchUp.focus,
      ...(catchUp.previousSessions ? { previousSessions: catchUp.previousSessions, previousSessionsGuide: catchUp.previousSessionsGuide } : {}) } } : {}),
  };
}
