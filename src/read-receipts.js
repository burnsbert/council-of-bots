// One ledger per database. Message history stays immutable; receipt events
// update connected clients, and the ledger restores counts on history replay.
export class ReadReceipts {
  constructor(owner, { eventTable, readerTable, isHuman, visible, publish }) {
    Object.assign(this, { owner, isHuman, visible, publish });
    owner.db.exec(`CREATE TABLE IF NOT EXISTS message_receipts(
      messageId INTEGER NOT NULL REFERENCES ${eventTable}(id) ON DELETE CASCADE,
      readerId TEXT NOT NULL REFERENCES ${readerTable}(id) ON DELETE CASCADE,
      name TEXT NOT NULL, engine TEXT NOT NULL, seenAt INTEGER NOT NULL,
      PRIMARY KEY(messageId,readerId))`);
  }
  mark(reader, events) {
    if (!reader || reader.leftAt) return;
    for (const event of events) {
      if (!this.isHuman(event) || !this.visible(event, reader)) continue;
      const seenAt = this.owner.now();
      const added = this.owner.run(
        "INSERT OR IGNORE INTO message_receipts VALUES(?,?,?,?,?)",
        event.id,
        reader.id,
        reader.name,
        reader.engine,
        seenAt,
      );
      if (added.changes)
        this.publish(event, {
          messageId: event.id,
          reader: {
            id: reader.id,
            name: reader.name,
            engine: reader.engine,
            seenAt,
          },
        });
    }
  }
  decorate(events) {
    const messages = events.filter(this.isHuman);
    if (!messages.length) return events;
    const byId = new Map(messages.map((e) => [e.id, []]));
    const rows = this.owner.all(
      `SELECT messageId,readerId AS id,name,engine,seenAt FROM message_receipts
       WHERE messageId IN (${messages.map(() => "?").join(",")}) ORDER BY seenAt,readerId`,
      ...messages.map((e) => e.id),
    );
    for (const { messageId, ...reader } of rows)
      byId.get(messageId).push(reader);
    for (const event of messages) event.seenBy = byId.get(event.id);
    return events;
  }
}
