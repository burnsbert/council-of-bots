import { fail, string } from "./store.js";
import { channelPauseText, channelResumeText } from "./channel-pause.js";
import { methods, methodDefaults } from "./method-options.js";

export function methodFor(c, id, goal) {
  const row = c.get(`SELECT id, createdAt, authorId, payload FROM channel_events
    WHERE channelId=? AND type='work.method' ORDER BY id DESC LIMIT 1`, id);
  const saved = row ? JSON.parse(row.payload) : {};
  const mode = saved.mode ?? "auto";
  const { kind, label, approach, quick, integrated, budgetMinutes } = methodDefaults(mode, goal ?? c.channel(id).purpose);
  return {
    eventId: row?.id ?? 0, by: row?.authorId ?? null, mode, kind, label,
    approach: saved.approach || approach, quick: saved.quick || quick, integrated: saved.integrated || integrated,
    budgetMinutes: saved.budgetMinutes ?? budgetMinutes,
    lessons: saved.lessons ?? "", target: saved.target ?? "",
    // Preserve the difference between a human override and a fallback.
    overrides: Object.keys(saved).filter((key) => key !== "mode"),
  };
}

// Called inside the lead-authorized transaction. Omitted fields keep earlier
// learning. An empty field deliberately restores its default.
export function saveMethod(c, id, body, authorId) {
  const last = c.get("SELECT id,payload FROM channel_events WHERE channelId=? AND type='work.method' ORDER BY id DESC LIMIT 1", id);
  if (body.after !== (last?.id ?? 0)) fail(409, "The working plan changed. Read the current method and reconcile your changes.");
  const saved = last ? JSON.parse(last.payload) : { mode: "auto" };
  if (body.mode !== undefined) {
    if (typeof body.mode !== "string" || (body.mode !== "auto" && !Object.hasOwn(methods, body.mode))) fail(400, "Choose a supported working method");
    saved.mode = body.mode;
  }
  for (const [field, max] of Object.entries({ approach: 600, quick: 400, integrated: 500, lessons: 1600, target: 400 })) {
    if (body[field] === undefined) continue;
    if (body[field] === "") delete saved[field];
    else saved[field] = string(body[field], field, max);
  }
  if (body.budgetMinutes !== undefined) {
    if (body.budgetMinutes === null) delete saved.budgetMinutes;
    else if (!Number.isSafeInteger(body.budgetMinutes) || body.budgetMinutes < 0 || body.budgetMinutes > 10080)
      fail(400, "Choose a whole number of minutes from 0 to 10080");
    else saved.budgetMinutes = body.budgetMinutes;
  }
  return c.event(id, "work.method", saved, authorId);
}

// No participant-private messages, file contents, terminal text or credentials.
// New instructions invalidate the takeover review, even when task versions match.
export function instructionRevision(c, id) {
  return c.get(`SELECT coalesce(max(id),0) n FROM channel_events WHERE channelId=? AND
    (type IN ('work.method','work.checkpoint','channel.brief') OR type GLOB 'decision.*'
     OR type GLOB 'question.*' OR (type='message' AND authorId='human' AND recipientId IS NULL
       AND json_extract(payload,'$.text') NOT IN (?,?)))`, id, channelPauseText, channelResumeText).n;
}

export function projectMemory(decisions, method) {
  const rules = (decisions || []).filter(d => d.kind === "decree" && d.status === "active" && d.current)
    .map(d => ({ id: d.id, version: d.version, title: d.title, text: d.current.text }));
  // Large rulebooks stay available via the existing decisions route. Never
  // silently turn a clipped sentence into an instruction.
  let remaining = 6000, moreRules = 0;
  const pinned = [];
  for (const rule of rules) {
    const size = rule.title.length + rule.text.length + 100;
    if (size <= remaining) { pinned.push(rule); remaining -= size; }
    else moreRules++;
  }
  return { method, rules: pinned, moreRules, ...(moreRules ? {
    requiredReading: "Before acting, read every active decree via GET /decisions or channel_decisions.",
  } : {}) };
}

export function sessionSpend(runs, periodId, now) {
  const current = runs.filter((run) => run.periodId === periodId);
  return {
    runs: current.length,
    reservedMs: current.reduce((sum, r) => sum + Math.max(0, (r.endedAt ?? now) - r.startedAt), 0),
    repeats: current.filter((r) => r.previous != null).length,
    failed: current.filter((r) => r.outcome === "fail").length,
  };
}
