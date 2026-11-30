// Counts are merged by agent ID, including when live receipt events arrive
// before a history page containing the original message.
export function createReadReceipts(readerName = (reader) => reader.name) {
  const readers = new Map(),
    badges = new Map();
  function update(id) {
    const badge = badges.get(id);
    if (!badge) return;
    const seen = [...(readers.get(id)?.values() || [])];
    const description = seen.length
      ? `Seen by ${seen.map((r) => `${readerName(r)}${r.engine ? ` (${r.engine})` : ""}`).join(", ")}`
      : "No agents have seen this message yet";
    const button = badge.querySelector("button");
    button.textContent = `👀 ${seen.length}`;
    button.setAttribute("aria-label", description);
    badge.querySelector(".read-receipt-tooltip").textContent = description;
  }
  return {
    refresh() { for (const id of badges.keys()) update(id); },
    clear() {
      readers.clear();
      badges.clear();
    },
    apply(event) {
      const id =
        event.type === "message.seen" ? event.payload.messageId : event.id;
      const incoming =
        event.type === "message.seen"
          ? [event.payload.reader]
          : event.seenBy || [];
      if (!incoming.length) return;
      if (!readers.has(id)) readers.set(id, new Map());
      for (const reader of incoming) readers.get(id).set(reader.id, reader);
      update(id);
    },
    badge(id) {
      const badge = document.createElement("span");
      badge.className = "read-receipt";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "read-receipt-button";
      const tooltip = document.createElement("span");
      tooltip.className = "read-receipt-tooltip";
      tooltip.setAttribute("role", "tooltip");
      tooltip.id = `seen-${crypto.randomUUID()}`;
      button.setAttribute("aria-describedby", tooltip.id);
      button.setAttribute("aria-expanded", "false");
      button.onclick = () => {
        button.setAttribute(
          "aria-expanded",
          String(button.getAttribute("aria-expanded") !== "true"),
        );
      };
      button.onblur = () => button.setAttribute("aria-expanded", "false");
      button.onkeydown = (event) => {
        if (event.key === "Escape")
          button.setAttribute("aria-expanded", "false");
      };
      badge.append(button, tooltip);
      badges.set(id, badge);
      update(id);
      return badge;
    },
  };
}
