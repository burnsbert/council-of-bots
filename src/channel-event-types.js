// Which channel events can wake an agent or a launched orchestrator. The list
// lives here once, so a new kind of coordination event (milestones, say) is
// added in one place instead of in every filter that decides who to wake.

// Every event whose type starts with one of these is coordination work.
export const COORDINATION_PREFIXES = ["task.", "decision.", "question.", "milestone."];
// Channel notices that concern every member.
const NOTICES = ["channel.orchestration-only", "agent.renamed", "human.address-changed", "work.method", "channel.brief"];
// What an agent's alert helper looks at; relevance rules then narrow it down.
// Instructions for a specific membership, including workers who do not lead.
const ROTATION_NOTICES = ["rotation.requested", "rotation.takeover", "rotation.cancelled"];
const TARGETED = ["team.suggestion-requested", ...ROTATION_NOTICES];
// A member joining or going silent: news for the team lead alone, so it can hand out work.
const LEAD_ONLY = ["agent.joined", "member.stalled", "member.limited", "member.resumed"];
const ALERT_TYPES = ["work.check-end", "work.ready", "period.stopping", "period.stopped", "period.reconnect-requested", "message", ...NOTICES, ...TARGETED, ...LEAD_ONLY, "channel.orchestrator"];

export const isLeadOnlyType = (type) => LEAD_ONLY.includes(type);
export const isTargetedType = (type) => TARGETED.includes(type);
export const targetedControlSql = `type IN ('period.reconnect-requested',${ROTATION_NOTICES.map((t) => `'${t}'`).join(",")})`;

export const isCoordinationType = (type) => COORDINATION_PREFIXES.some((prefix) => type.startsWith(prefix));

export const isCandidateAlertType = (type) => ALERT_TYPES.includes(type) || isCoordinationType(type);

// The same test as isCandidateAlertType, as SQL over channel_events.type.
export const candidateAlertSql = `(type IN (${ALERT_TYPES.map((t) => `'${t}'`).join(",")}) OR ${COORDINATION_PREFIXES.map((p) => `type LIKE '${p}%'`).join(" OR ")})`;

// Whether an event should start a launched orchestrator's next turn. It wakes
// on coordination work and notices, on messages sent to it, and on the human's
// broadcasts. An event addressed to someone else, such as the human's private
// record that they endorsed a decision, never wakes it.
export function wakesOrchestrator(event, orchestratorId) {
  if (event.authorId === orchestratorId) return false;
  if (event.recipientId && event.recipientId !== orchestratorId) return false;
  if (event.type === "work.check-end") return event.payload?.notifyAgentIds?.includes(orchestratorId) ?? false;
  if (event.type === "work.ready") return true;
  if (event.type === "message") return event.recipientId === orchestratorId || (!event.recipientId && event.authorId === "human");
  if (isTargetedType(event.type)) return event.recipientId === orchestratorId;
  if (LEAD_ONLY.includes(event.type)) return event.payload?.id !== orchestratorId;
  return NOTICES.includes(event.type) || isCoordinationType(event.type);
}
