// A member whose tool has run out of quota is not broken: replacing it only meets
// the same limit. Council reads the tool's own notice off its terminal, records
// when the limit resets, shows that to the Human, and brings the member back.

// The notice itself, at the start of a line: an agent may mention limits in prose.
const NOTICE = /^[\s│┃|⚠■✘✗⎿●•*!>-]*(?:you['’]ve (?:reached|hit) your .{0,60}?limit|you have (?:reached|hit) your .{0,60}?limit|(?:claude(?: ai)? )?usage limit reached|(?:5-hour|weekly|session) limit reached|(?:individual )?quota (?:limit )?reached|antigravity cli\s+quota limit reached)/i;
// How long to wait before trying again when the notice names no reset time.
export const UNKNOWN_RESET_MS = 60 * 60000;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

// The reset time a notice names, in this computer's time, or null.
export function resetTime(text, now) {
  const after = /(?:resets?|try again|available again)[^.\n]{0,12}?\bin\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])[\s,]*(?:and\s+)?)+)/i.exec(text);
  if (after) {
    let ms = 0;
    for (const [, n, unit] of after[1].matchAll(/(\d+)\s*([dhms])/gi)) ms += Number(n) * { d: 86400000, h: 3600000, m: 60000, s: 1000 }[unit.toLowerCase()];
    return now + ms;
  }
  const at = /(?:resets?|try again)(?:\s+at|\s+on)?\s+(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(?:\d{4},?\s*)?(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?/i.exec(text);
  if (!at) return null;
  const [, month, day, hour, minute = "0", half] = at;
  const when = new Date(now);
  when.setHours((Number(hour) % 12) + (half.toLowerCase() === "p" ? 12 : 0), Number(minute), 0, 0);
  if (month) {
    const index = MONTHS.indexOf(month.toLowerCase());
    if (index < 0) return null;
    when.setMonth(index, Number(day));
    if (when.getTime() < now - 86400000) when.setFullYear(when.getFullYear() + 1);
  } else if (when.getTime() <= now) when.setDate(when.getDate() + 1);
  return when.getTime();
}

// The newest limit notice on screen: its own words, for telling one notice from
// the next, and the lines after it where the reset time may be.
export function limitNotice(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!NOTICE.test(lines[i])) continue;
    // Walk up to the first line of this notice, which tools repeat in a menu below it.
    let first = i;
    for (let j = i - 1; j >= Math.max(0, i - 12); j--) if (NOTICE.test(lines[j])) first = j;
    const text = lines.slice(first, i + 12).map((line) => line.trim()).filter(Boolean).join(" ");
    return { key: lines[first].trim(), text };
  }
  return null;
}

export class UsageLimits {
  constructor(channels) {
    this.c = channels;
    channels.db.exec(`CREATE TABLE IF NOT EXISTS channel_usage_limits(
      seatId TEXT PRIMARY KEY REFERENCES channel_seats(id) ON DELETE CASCADE,
      channelId TEXT NOT NULL, runId TEXT NOT NULL, notice TEXT NOT NULL,
      detectedAt INTEGER NOT NULL, resetsAt INTEGER NOT NULL, estimated INTEGER NOT NULL, resumedAt INTEGER)`);
  }
  get(seatId) {
    return this.c.get("SELECT * FROM channel_usage_limits WHERE seatId=?", seatId);
  }
  // What the Human sees on the member's card, while it is out.
  view(seatId) {
    const row = this.get(seatId);
    return row && row.resumedAt == null ? { since: row.detectedAt, resetsAt: row.resetsAt, estimated: !!row.estimated } : null;
  }
  // Records a notice seen in this run. Returns the open limit, or null.
  see(run, notice, now) {
    const row = this.get(run.seatId);
    // The same words stay on screen after the limit is over.
    if (row && row.runId === run.launchId && row.notice === notice.key) return row.resumedAt == null ? row : null;
    const named = resetTime(notice.text, now);
    this.c.run(`INSERT OR REPLACE INTO channel_usage_limits(seatId,channelId,runId,notice,detectedAt,resetsAt,estimated,resumedAt)
      VALUES(?,?,?,?,?,?,?,NULL)`, run.seatId, run.channelId, run.launchId, notice.key, now, named ?? now + UNKNOWN_RESET_MS, named ? 0 : 1);
    this.event(run, "member.limited", { resetsAt: named ?? now + UNKNOWN_RESET_MS, estimated: !named });
    return this.get(run.seatId);
  }
  resume(run, now, how) {
    const changed = this.c.run("UPDATE channel_usage_limits SET resumedAt=? WHERE seatId=? AND resumedAt IS NULL", now, run.seatId);
    if (changed.changes) this.event(run, "member.resumed", { how });
  }
  event(run, type, data) {
    const seat = this.c.get("SELECT name FROM channel_seats WHERE id=?", run.seatId);
    const agentId = this.c.get("SELECT agentId FROM channel_seat_runs WHERE id=?", run.launchId)?.agentId;
    this.c.event(run.channelId, type, { id: agentId ?? null, seatId: run.seatId, name: seat?.name ?? "A member", ...data });
  }
}
