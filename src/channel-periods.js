import { randomUUID } from "node:crypto";

// A channel's own event IDs bound each period. Other channels share the global sequence.
export class ChannelPeriods {
  constructor(channels) {
    this.channels = channels;
    const columns = channels.all("PRAGMA table_info(channels)").map((column) => column.name);
    for (const [name, type] of [["stoppingAt", "INTEGER"], ["stoppedAt", "INTEGER"], ["leadSeatId", "TEXT"]])
      if (!columns.includes(name)) channels.db.exec(`ALTER TABLE channels ADD COLUMN ${name} ${type}`);
    channels.db.exec(`
      CREATE TABLE IF NOT EXISTS channel_periods(
        id TEXT PRIMARY KEY, channelId TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        startedAt INTEGER NOT NULL, endedAt INTEGER, firstEventId INTEGER, lastEventId INTEGER,
        focus TEXT NOT NULL DEFAULT '', checkpoint TEXT NOT NULL DEFAULT '', nextStep TEXT NOT NULL DEFAULT '',
        gaps TEXT NOT NULL DEFAULT '[]');
      CREATE UNIQUE INDEX IF NOT EXISTS channel_open_period ON channel_periods(channelId) WHERE endedAt IS NULL;
      CREATE TRIGGER IF NOT EXISTS channel_period_event AFTER INSERT ON channel_events BEGIN
        UPDATE channel_periods SET firstEventId=COALESCE(firstEventId,NEW.id),lastEventId=NEW.id
          WHERE channelId=NEW.channelId AND endedAt IS NULL;
      END;
    `);
  }
  open(channelId, startedAt, adoptHistory = false) {
    const id = randomUUID(), c = this.channels;
    const bounds = adoptHistory && c.get("SELECT MIN(id) AS first,MAX(id) AS last FROM channel_events WHERE channelId=?", channelId);
    c.run("INSERT INTO channel_periods(id,channelId,startedAt,firstEventId,lastEventId) VALUES(?,?,?,?,?)",
      id, channelId, startedAt, bounds?.first ?? null, bounds?.last ?? null);
    return id;
  }
  currentId(channelId) {
    return this.channels.get("SELECT id FROM channel_periods WHERE channelId=? AND endedAt IS NULL", channelId)?.id ?? null;
  }
  list(channelId) {
    return this.channels.all("SELECT * FROM channel_periods WHERE channelId=? ORDER BY startedAt DESC,rowid DESC", channelId).map((row) => ({
      ...row, gaps: JSON.parse(row.gaps), seatIds: this.channels.all(
        "SELECT DISTINCT seatId FROM channel_period_bindings WHERE periodId=? ORDER BY seatId", row.id).map((binding) => binding.seatId),
    }));
  }
}
