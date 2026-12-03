import { roomReadOnly } from "./room-lifecycle.js";
// Derive display state from the server's round counters, never local timers.
export function roundProgress(state) {
  const r = state.rounds || {};
  const total = r.total || state.room.roundBudget || 5;
  const completed = Math.min(r.completed || 0, total);
  const current = Math.min(completed + 1, total);
  const names = (items) =>
    (items || [])
      .map((p) => p.name)
      .filter(Boolean)
      .join(", ");
  let title = `Round ${current} of ${total}`;
  let phase = "Ready",
    detail = "Send a prompt to begin.",
    tone = "waiting";
  if (roomReadOnly(state.room)) {
    title = state.room.archived ? "Conversation archived" : "Conversation ended";
    phase = state.room.archived ? "Archived" : "Ended";
    detail = "History saved.";
  } else if (
    r.paused ||
    ((state.participants || []).some((p) => p.status === "paused") &&
      !(state.members || []).some((m) => !m.leftAt))
  ) {
    // "attention": stopped until the person clicks something.
    phase = "Paused";
    detail = "Waiting for you. Click Resume to continue.";
    tone = "attention";
  } else if (r.phase === "preparing") {
    if (!completed && !r.roundId) title = "Round 0";
    phase = "Preparing";
    const pending = names(
      (r.preparation || []).filter((p) => p.status === "pending"),
    );
    detail = pending
      ? `${pending} studying files and researching`
      : "Agents are preparing for the discussion.";
    tone = "active";
  } else if (r.phase === "researching") {
    // Research can outlive its speaking slot; don't label it as the next round.
    title = `Round ${Math.max(1, completed)} of ${total}`;
    phase = "Researching";
    detail = names(r.researching)
      ? `${names(r.researching)} working on research`
      : "Waiting for research results.";
    tone = "active";
  } else if (r.exhausted && !r.active) {
    title =
      r.stoppedEarly === "quiet"
        ? `Settled after round ${completed}`
        : `Round ${completed} of ${total}`;
    phase = "Your turn";
    detail =
      r.stoppedEarly === "quiet"
        ? "Everyone passed. Continue for more rounds, or send a message."
        : "All rounds are done. Continue for more rounds, or send a message.";
    tone = "attention";
    if (r.summary?.status === "pending") {
      phase = "Summarizing";
      detail = `${r.summary.name} is writing the wrap-up summary`;
      tone = "active";
    } else if (r.summary?.status === "complete") {
      title = "Resolution reached";
      detail = "Challenge it, expand on it, or continue the discussion.";
    } else if (r.summary?.status === "failed") {
      detail =
        "Summary unavailable. Continue for more rounds, or send a follow-up.";
    }
  } else if (r.active && r.phase === "speaking") {
    phase = "Typing";
    const name = (state.members || []).find(
      (m) => m.id === r.currentMemberId,
    )?.name;
    detail = name ? `${name} is typing` : "Waiting for the next agent";
    tone = "active";
  } else if (r.phase === "bidding" && r.eligibleCount) {
    phase = "Bidding";
    const count = r.pendingBids?.length || 0;
    detail = `Waiting for ${count} bid${count === 1 ? "" : "s"}`;
    tone = r.active ? "active" : "waiting";
  } else if (!r.active && !r.exhausted) {
    title = "Not started";
    detail =
      r.phase === "ready"
        ? "Opening bids ready. Send a prompt to begin."
        : "Add teammates or send a prompt to begin.";
  }
  return { title, phase, detail, tone, total, completed };
}
