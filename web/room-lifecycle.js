// A conversation has the same lifecycle as a work channel: active, then ended,
// then archived. Ending stops it and keeps the history; archiving only hides an
// ended one from the list; Reopen makes it active again.

// Ended and archived conversations take no new messages, teammates or rounds.
// A conversation an earlier version archived without ending counts too.
export const roomReadOnly = (room = {}) => !!room.archived || room.endedAt != null;

// The gear menu's lifecycle items. End and Reopen share a slot, since only one applies.
export function roomMenuItems(room = {}) {
  const closed = roomReadOnly(room);
  return {
    end: { hidden: closed },
    reopen: { hidden: !closed },
    archive: { hidden: !closed, label: room.archived ? "Unarchive" : "Archive" },
  };
}

export function roomHeaderButton(room = {}) {
  return roomReadOnly(room)
    ? { label: "Reopen", title: "Reopen this conversation", danger: false }
    : { label: "End conversation", title: "Stop all teammates and end this conversation", danger: true };
}

// The sidebar's second line, worded like a work channel's.
export function roomListStatus(room = {}, activeCount = 0) {
  if (room.endedAt != null) return room.archived ? "Conversation ended · Archived" : "Conversation ended";
  if (room.archived) return "Archived";
  return activeCount ? `${activeCount} agent${activeCount === 1 ? "" : "s"} active` : "Idle · history saved";
}

// Under the room header; the message box is not shown while it is up.
export function roomEndedBanner(room = {}, formatDate = (ms) => new Date(ms).toLocaleString()) {
  if (!roomReadOnly(room)) return { hidden: true, text: "" };
  if (room.endedAt == null) return { hidden: false, text: "Archived · read-only · reopen it to continue" };
  return {
    hidden: false,
    text: `Conversation ended ${formatDate(room.endedAt)}${room.archived ? " · archived" : ""} · history is read-only · reopen it to continue`,
  };
}

export const roomStatusText = (room = {}) =>
  `${room.archived ? "Conversation archived" : "Conversation ended"} · history saved`;
