import { channelAlert } from "./channel-read-link.js";
import { candidateAlertSql } from "./channel-event-types.js";

// A member Council runs in its terminal hears nothing once its turn ends: an idle
// CLI doesn't poll. Council owns that terminal, so when something new is there for
// the member (the same relevance rules as alerts), it types one line into the empty
// prompt naming the member's read link, and presses Enter. Rings once until the
// member reads, with one repeat. It never types while the text on screen is changing,
// shortly after the Human typed there, or while the screen is asking a question,
// where the typing would become the answer.
export const QUIET_MS = 15000;
export const TYPING_MS = 60000;
export const RETRY_MS = 5 * 60000;
const TICK_MS = 5000;

// A menu on screen, not words: the agent's own reply may well say "Do you want…".
const QUESTION = /enter to confirm|esc to cancel|\(y\/n\)|\[y\/n\]|trust this folder|^\s*[❯>›]\s*\d+\.\s/i;
const EMPTY_PROMPT = /^[\s│┃|]*[❯>›]\s*[│┃|]?\s*$/;

// What a browser terminal sends by itself: focus in/out, answers to the CLI's
// queries (device attributes, cursor position, colors) and mouse reports.
const REPORTS = /\x1b\[[IO]|\x1b\[[?>][\d;]*c|\x1b\[\??[\d;]*R|\x1b\[\??[\d;]*\$y|\x1b\[<[\d;]*[Mm]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
// Whether terminal input holds anything a person typed (keys, Enter, arrows).
export function typedByHuman(data) {
  return String(data).replace(REPORTS, "").length > 0;
}

// The screen shows an empty input prompt and isn't asking anything.
export function readyForInput(lines, engine, screen) {
  if (lines.some((line) => QUESTION.test(line))) return false;
  if (engine !== "codex") return lines.some((line) => EMPTY_PROMPT.test(line));

  // Codex 0.177.3 draws a dim hint in the empty composer. A user can type
  // those exact words too, so require the input cursor and the hint styling.
  const cursor = screen?.visibleCursor?.();
  if (!cursor) return false;
  const prompt = lines[cursor.row]?.trimEnd();
  if (EMPTY_PROMPT.test(prompt)) return true;
  if (cursor.column !== 2 || prompt !== "› Ask Codex to do anything") return false;
  for (let i = cursor.column; i < prompt.length; i++) {
    if (prompt[i] !== " " && !cursor.line.getCell(i)?.isDim()) return false;
  }
  return true;
}

export class TerminalWake {
  constructor(channels, host, { now = () => Date.now(), later = (fn) => setTimeout(fn, 400) } = {}) {
    this.channels = channels;
    this.host = host;
    this.now = now;
    this.later = later;
  }
  start() {
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref?.();
  }
  stop() {
    clearInterval(this.timer);
  }
  tick() {
    for (const run of this.host.screens.values()) {
      try {
        const why = this.trust(run) ? "trust" : this.check(run);
        // COUNCIL_WAKE_DEBUG=1 logs why a terminal was or wasn't woken, when that changes.
        if (process.env.COUNCIL_WAKE_DEBUG && why !== run.wakeWhy) {
          run.wakeWhy = why;
          console.error(`[wake] ${run.seatId.slice(0, 8)} ${why}${why === "screen" ? ` ${JSON.stringify(run.screen.lines().filter((l) => l.trim()).slice(-6))}` : ""}`);
        }
      } catch { /* a run that closed meanwhile */ }
    }
  }
  // Each tool asks whether to trust a folder the first time it starts there (Claude
  // marks the choice with ❯, agy with >, Codex with ›). A folder Council made for the
  // member is Council's own, so Council answers Yes, pressing Enter only once Yes is
  // the selected choice. A folder the Human chose is theirs to answer, with one
  // exception: Codex asks only once a folder is a git repository, so a team that
  // started in a plain folder and then ran `git init` leaves every replacement waiting
  // on the question. If a Codex member Council started here already joined this channel
  // from the same folder, Council answers. Returns whether the screen was that question.
  trust(run) {
    if (run.trusted || run.finished || run.closing || run.childEnded || !run.screen || !run.child) return false;
    const lines = run.screen.lines();
    const codex = lines.some((line) => /Trust this folder\?/.test(line));
    const yes = lines.findIndex((line) => (codex ? /\d\.\s+Trust and continue/ : /Yes, I trust this folder/).test(line));
    if (yes < 0) return false;
    const c = this.channels;
    const seat = c.get("SELECT engine,cwdOwner,requestedCwd FROM channel_seats WHERE id=?", run.seatId);
    const joined = c.get("SELECT agentId FROM channel_seat_runs WHERE id=?", run.launchId)?.agentId;
    const asks = codex ? seat?.engine === "codex" : ["claude", "antigravity"].includes(seat?.engine);
    if (!asks || joined || this.now() - (run.lastInputAt ?? 0) < TYPING_MS) return true;
    if (seat.cwdOwner !== "council" && !(codex && this.workedHere(run.channelId, seat.requestedCwd))) return true;
    if (/^\s*[❯>›]/.test(lines[yes])) {
      run.child.write("\r");
      run.trusted = true;
    } else if ((run.trustSteps = (run.trustSteps ?? 0) + 1) <= 4) run.child.write(codex ? "\x1b[A" : "\x1b[B");
    return true;
  }
  // Whether a Codex member Council started has joined this channel from this folder.
  workedHere(channelId, folder) {
    return !!this.channels.get(`SELECT 1 FROM channel_seat_runs r JOIN channel_seats s ON s.id=r.seatId
      WHERE s.channelId=? AND r.agentId IS NOT NULL AND r.mode='terminal'
        AND json_extract(r.launchProfile,'$[0]')='codex' AND json_extract(r.launchProfile,'$[3]')=?`, channelId, folder);
  }
  check(run) {
    if (run.finished || run.closing || run.childEnded || !run.screen || !run.child) return "closed";
    const c = this.channels, now = this.now();
    // Idle means the text on screen hasn't changed for a while. An idle CLI still
    // sends output (it repaints), so output alone can't tell; a working one's
    // spinner and timer change the text.
    const lines = run.screen.lines();
    const shown = lines.join("\n");
    if (shown !== run.seenScreen) { run.seenScreen = shown; run.screenAt = now; }
    if (now - (run.screenAt ?? now) < QUIET_MS) return "busy";
    if (now - (run.lastInputAt ?? 0) < TYPING_MS) return "typing";
    const agentId = c.get("SELECT agentId FROM channel_seat_runs WHERE id=?", run.launchId)?.agentId;
    if (!agentId) return "not joined";
    const member = c.get("SELECT * FROM agents WHERE channelId=? AND id=?", run.channelId, agentId);
    const channel = c.get("SELECT * FROM channels WHERE id=?", run.channelId);
    if (!member || member.leftAt != null || member.managed || !channel || channel.endedAt != null || channel.archived) return "not a member";
    if (c.notifications?.status(member).state === "ready") return "alerts";
    const target = this.latestFor(channel, member);
    const last = run.wake;
    const fresh = target > (last?.through ?? 0);
    const repeat = !fresh && last && member.readThrough < last.through && last.tries < 2 && now - last.at >= RETRY_MS;
    if (!target) return "nothing new";
    if (!fresh && !repeat) return "rang";
    if (!readyForInput(lines, member.engine, run.screen)) return "screen";
    const readUrl = `${c.origin?.() ?? ""}/r/${c.readKey(member)}`;
    run.child.write(channelAlert(channel, target, readUrl));
    this.later(() => { if (!run.finished && !run.childEnded) run.child.write("\r"); });
    run.wake = { through: target, at: now, tries: fresh ? 1 : last.tries + 1 };
    return `woke #${target}`;
  }
  // The newest unread event this member would be alerted to, or 0.
  latestFor(channel, member) {
    const c = this.channels, n = c.notifications;
    const context = n.relevanceContext(channel, member, c.teamLeadId(channel.id));
    const rows = c.all(`SELECT id,type,authorId,recipientId,payload FROM channel_events WHERE channelId=? AND id>?
      AND (authorId IS NULL OR authorId<>?) AND (recipientId IS NULL OR recipientId=?) AND ${candidateAlertSql}
      ORDER BY id DESC LIMIT 200`, channel.id, member.readThrough, member.id, member.id);
    for (const row of rows) if (n.isRelevantEvent({ ...row, payload: JSON.parse(row.payload) }, member, context)) return row.id;
    return 0;
  }
}
