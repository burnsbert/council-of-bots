import { randomUUID } from "node:crypto";
import { channelAlert, fetchCommand } from "./channel-read-link.js";
import { candidateAlertSql } from "./channel-event-types.js";
import { limitNotice } from "./channel-usage-limits.js";

// A member Council runs in its terminal hears nothing once its turn ends: an idle
// CLI doesn't poll. Council owns that terminal, so when something new is there for
// the member (the same relevance rules as alerts), it types one line into the empty
// prompt naming the member's read link, and presses Enter. Rings once until the
// member reads, with one repeat. It never types while the text on screen is changing,
// shortly after the Human typed there, or while the screen is asking a question,
// where the typing would become the answer.
//
// A member that still hasn't read is repaired (stalled): after NUDGE_MS idle Council
// clears the prompt and types the note even on a screen it doesn't recognize; after
// REPAIR_MS more it replaces the session through a rotation. Either way the lead and
// the Human are told. A screen asking a question or showing a menu is only reported.
//
// A member whose tool is out of quota is neither typed at nor replaced. Once the
// limit resets, Council closes the tool's menu and asks the member to continue.
export const NUDGE_MS = 6 * 60000;
export const REPAIR_MS = 5 * 60000;
// A screen changing for this long on its own is work, and restarts the clock.
const WORKING_MS = 60000;
export const QUIET_MS = 15000;
export const TYPING_MS = 60000;
export const RETRY_MS = 5 * 60000;
const TICK_MS = 5000;
// Wait this long past a reset time, in case the tool's clock differs.
export const RESET_GRACE_MS = 60000;
// How long the Human's direct message waits on a busy member before Council says so.
export const URGENT_MS = 60000;
// The tools known to take a message in the middle of a turn.
const STEERABLE = ["codex", "claude"];
// How many times to press Enter again on a note a tool left unsent.
const PRESSES = 3;

// A menu on screen, not words: the agent's own reply may well say "Do you want…".
const QUESTION = /enter to (?:confirm|select)|enter select\b|esc (?:to )?(?:cancel|close)|↑\/↓\s*navigate|\(y\/n\)|\[y\/n\]|trust this folder|^\s*[❯>›]\s*\d+\.\s/i;
const EMPTY_PROMPT = /^[\s│┃|]*[❯>›]\s*[│┃|]?\s*$/;

// What a browser terminal sends by itself: focus in/out, answers to the CLI's
// queries (device attributes, cursor position, colors) and mouse reports.
const REPORTS = /\x1b\[[IO]|\x1b\[[?>][\d;]*c|\x1b\[\??[\d;]*R|\x1b\[\??[\d;]*\$y|\x1b\[<[\d;]*[Mm]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
// Whether terminal input holds anything a person typed (keys, Enter, arrows).
export function typedByHuman(data) {
  return String(data).replace(REPORTS, "").length > 0;
}

// An empty composer may hold a dim hint or suggestion (Codex's "Ask Codex to do
// anything", Claude's predicted next prompt). A person can type the same words, so
// require the input cursor at its start and the hint styling: dim, or for agy, which
// writes its hint in grey and typed text in the default color, any color.
function hintOnly(lines, screen, engine) {
  const cursor = screen?.visibleCursor?.();
  const text = cursor && lines[cursor.row]?.trimEnd();
  const marker = text && /^[\s│┃|]*[❯>›]\s/.exec(text);
  if (!marker || cursor.column !== marker[0].length) return false;
  for (let i = cursor.column; i < text.length; i++) {
    const cell = cursor.line.getCell(i);
    // Claude draws its own cursor over the hint's first letter, in reverse video.
    const styled = cell?.isDim() || (engine === "antigravity" && cell && !cell.isFgDefault());
    if (text[i].trim() && !styled && !(i === cursor.column && cell?.isInverse())) return false;
  }
  return true;
}

// Council's own note still in the input box: the tool took its Enter as a line
// break (Codex does when it reads the line and the Enter together, as pasted text).
export function unsentNote(lines, screen) {
  const cursor = screen?.visibleCursor?.();
  if (!cursor) return false;
  for (let row = cursor.row; row >= Math.max(0, cursor.row - 12); row--)
    if (/^[\s│┃|]*[❯>›](\s|$)/.test(lines[row] ?? "")) return /^[\s│┃|]*[❯>›]\s*Council: /.test(lines[row]);
  return false;
}

// The screen shows an empty input prompt and isn't asking anything.
export function readyForInput(lines, engine, screen) {
  if (lines.some((line) => QUESTION.test(line))) return false;
  if (hintOnly(lines, screen, engine)) return true;
  // Codex keeps sent prompts on screen, so only the cursor's row counts there.
  if (engine !== "codex") return lines.some((line) => EMPTY_PROMPT.test(line));
  const cursor = screen?.visibleCursor?.();
  return !!cursor && EMPTY_PROMPT.test(lines[cursor.row]?.trimEnd() ?? "");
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
        const why = this.trust(run) ? "trust" : this.limited(run) ? "out of quota" : this.check(run);
        // COUNCIL_WAKE_DEBUG=1 logs why a terminal was or wasn't woken, when that changes.
        if (process.env.COUNCIL_WAKE_DEBUG && why !== run.wakeWhy) {
          run.wakeWhy = why;
          console.error(`[wake] ${run.seatId.slice(0, 8)} ${why}${why === "screen" ? ` ${JSON.stringify(run.screen.lines().filter((l) => l.trim()).slice(-6))}` : ""}`);
        }
      } catch { /* a run that closed meanwhile */ }
    }
  }
  // Each tool asks whether to trust a folder the first time it starts there (Claude
  // marks the choice with ❯, agy with >, Codex with ›). A member's folder is one the
  // Human chose for it or one Council made, so Council answers Yes, pressing Enter
  // only once Yes is the selected choice. Nobody is watching a replacement or a new
  // start, which would otherwise wait on the question until its join link expired.
  // Returns whether the screen was that question.
  trust(run) {
    if (run.trusted || run.finished || run.closing || run.childEnded || !run.screen || !run.child) return false;
    const lines = run.screen.lines();
    // Claude Code 2.1.358 also asks "Trust this folder?", so tell them apart by the option.
    const codex = lines.some((line) => /\d\.\s+Trust and continue/.test(line));
    const yes = lines.findIndex((line) => (codex ? /\d\.\s+Trust and continue/ : /Yes, I trust this folder/).test(line));
    if (yes < 0) return false;
    const c = this.channels;
    const seat = c.get("SELECT engine FROM channel_seats WHERE id=?", run.seatId);
    const joined = c.get("SELECT agentId FROM channel_seat_runs WHERE id=?", run.launchId)?.agentId;
    const asks = codex ? seat?.engine === "codex" : ["claude", "antigravity"].includes(seat?.engine);
    if (!asks || joined || this.now() - (run.lastInputAt ?? 0) < TYPING_MS) return true;
    if (/^\s*[❯>›]/.test(lines[yes])) {
      run.child.write("\r");
      run.trusted = true;
    } else if ((run.trustSteps = (run.trustSteps ?? 0) + 1) <= 4) run.child.write(codex ? "\x1b[A" : "\x1b[B");
    return true;
  }
  // Returns whether the member is waiting out a usage limit, so nothing else
  // should type at it or replace it.
  limited(run) {
    const c = this.channels, limits = c.limits, now = this.now();
    if (!limits || run.finished || run.closing || run.childEnded || !run.screen || !run.child) return false;
    const lines = run.screen.lines();
    const agentId = c.get("SELECT agentId FROM channel_seat_runs WHERE id=?", run.launchId)?.agentId;
    const member = agentId && c.get("SELECT * FROM agents WHERE channelId=? AND id=?", run.channelId, agentId);
    const notice = limitNotice(lines);
    let row = notice ? limits.see(run, notice, now, member?.lastSeen) : limits.get(run.seatId);
    if (!row || row.resumedAt != null || row.runId !== run.launchId) return false;
    // The Human switched its model or account, say: it has been heard from since.
    if (member && member.lastSeen > row.detectedAt + 2 * 60000) {
      limits.resume(run, now, "It is working again.");
      return false;
    }
    if (now < row.resetsAt + RESET_GRACE_MS || now - (run.lastInputAt ?? 0) < TYPING_MS) return true;
    // Escape closes the tool's menu ("Not now"); Enter would pick its upgrade offer.
    if (lines.some((line) => QUESTION.test(line))) {
      if (now - (run.escapedAt ?? 0) >= QUIET_MS) {
        run.child.write("\x1b");
        run.escapedAt = now;
      }
      return true;
    }
    if (!member) {
      // It hit the limit before joining, and its join link has since expired.
      void this.restart(run);
      return true;
    }
    const url = `${c.origin?.() ?? ""}/r/${c.readKey(member)}`;
    this.send(run, `Council: your usage limit has reset. Continue where you stopped, after reading what is new: ${fetchCommand(url)}`);
    limits.resume(run, now, "Council asked it to continue.");
    run.stall = null;
    return true;
  }
  async restart(run) {
    const c = this.channels, { channelId, seatId, launchId } = run;
    if (run.restarting) return;
    run.restarting = true;
    const starting = () => c.limits.resume(run, this.now(), "Council is starting it again.");
    try {
      // A replacement keeps its handoff, and waits until it can be retried.
      const retried = await c.rotation.relaunch(channelId, seatId, launchId);
      if (retried) starting();
      if (retried !== null) return;
      starting();
      await c.terminalHost.close(channelId, seatId, launchId);
      await c.launch.start(channelId, { requestId: randomUUID(), seatIds: [seatId] });
    } catch (error) {
      console.error("Could not restart a member after its usage limit reset", error.message);
    } finally {
      run.restarting = false;
    }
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
    if (now - (run.screenAt ?? now) < QUIET_MS) {
      run.busyFrom ??= now;
      if (now - run.busyFrom >= WORKING_MS && now - (run.wroteAt ?? -WORKING_MS) >= WORKING_MS) run.stall = null;
      return this.urgent(run, lines, now) ?? "busy";
    }
    run.busyFrom = null;
    if (now - (run.lastInputAt ?? 0) < TYPING_MS) return "typing";
    const agentId = c.get("SELECT agentId FROM channel_seat_runs WHERE id=?", run.launchId)?.agentId;
    if (!agentId) return "not joined";
    const member = c.get("SELECT * FROM agents WHERE channelId=? AND id=?", run.channelId, agentId);
    const channel = c.get("SELECT * FROM channels WHERE id=?", run.channelId);
    if (!member || member.leftAt != null || member.managed || !channel || channel.endedAt != null || channel.archived) return "not a member";
    if (c.notifications?.status(member).state === "ready") return "alerts";
    if (!unsentNote(lines, run.screen)) run.presses = 0;
    else if ((run.presses ?? 0) < PRESSES && !lines.some((line) => QUESTION.test(line))) {
      if (now - (run.wroteAt ?? 0) >= QUIET_MS) {
        run.child.write("\r");
        run.presses++;
        run.wroteAt = now;
      }
      return "submitting";
    }
    const target = this.latestFor(channel, member);
    if (!target) { run.stall = null; return "nothing new"; }
    const repaired = this.stalled(run, channel, member, target, lines);
    if (repaired) return repaired;
    const last = run.wake;
    const fresh = target > (last?.through ?? 0);
    const repeat = !fresh && last && member.readThrough < last.through && last.tries < 2 && now - last.at >= RETRY_MS;
    if (!fresh && !repeat) return "rang";
    // The seat's engine, not the member's own report of it ("Codex", "claude-code").
    const engine = c.get("SELECT engine FROM channel_seats WHERE id=?", run.seatId)?.engine;
    if (!readyForInput(lines, engine, run.screen)) return "screen";
    this.type(run, channel, member, target);
    run.wake = { through: target, at: now, tries: fresh ? 1 : last.tries + 1 };
    return `woke #${target}`;
  }
  // A long turn can last an hour, and the Human shouldn't wait it out. Their
  // unread direct message is announced mid-turn, into an empty input box only.
  urgent(run, lines, now) {
    const c = this.channels;
    if (now - (run.lastInputAt ?? 0) < TYPING_MS) return;
    const agentId = c.get("SELECT agentId FROM channel_seat_runs WHERE id=?", run.launchId)?.agentId;
    const member = agentId && c.get("SELECT * FROM agents WHERE channelId=? AND id=?", run.channelId, agentId);
    const channel = c.get("SELECT * FROM channels WHERE id=?", run.channelId);
    const engine = c.get("SELECT engine FROM channel_seats WHERE id=?", run.seatId)?.engine;
    if (!member || member.leftAt != null || member.managed || !channel || channel.endedAt != null || channel.archived ||
        !STEERABLE.includes(engine) || c.notifications?.status(member).state === "ready") return;
    const id = c.get("SELECT max(id) AS id FROM channel_events WHERE channelId=? AND id>? AND type='message' AND authorId='human' AND recipientId=?",
      channel.id, member.readThrough, member.id)?.id;
    if (!id) { run.urgent = null; return; }
    // Timed from the first unread message, so a stream of them can't put it off.
    run.urgent ??= { since: now };
    if (id <= (run.wake?.through ?? 0) || now - run.urgent.since < URGENT_MS || !readyForInput(lines, engine, run.screen)) return;
    this.type(run, channel, member, id);
    run.wake = { through: id, at: now, tries: 1 };
    run.urgent = null;
    return `interrupted #${id}`;
  }
  type(run, channel, member, target) {
    const c = this.channels;
    const readUrl = `${c.origin?.() ?? ""}/r/${c.readKey(member)}`;
    this.send(run, channelAlert(channel, target, readUrl));
  }
  send(run, text) {
    run.child.write(text);
    this.later(() => { if (!run.finished && !run.childEnded) run.child.write("\r"); });
    run.wroteAt = this.now();
  }
  // Repairs an idle member that has left something unread too long. Returns what it
  // did, or nothing while the normal wake-up still applies.
  stalled(run, channel, member, target, lines) {
    const c = this.channels, now = this.now();
    if (run.stall?.agentId !== member.id || run.stall.read !== member.readThrough)
      run.stall = { agentId: member.id, read: member.readThrough, since: now };
    const stall = run.stall;
    if (stall.done) return;
    const report = (action) => c.event(channel.id, "member.stalled", { id: member.id, name: member.name, action });
    const question = lines.some((line) => QUESTION.test(line));
    if (stall.nudgedAt == null) {
      if (now - stall.since < NUDGE_MS) return;
      stall.nudgedAt = now;
      if (question) {
        report("Its terminal is waiting at a question. Open the terminal and answer it.");
        stall.done = true;
        return "stalled at a question";
      }
      run.child.write("\x15"); // Ctrl-U: drop a suggestion or an unsent note.
      this.type(run, channel, member, target);
      return "nudged";
    }
    if (now - stall.nudgedAt < REPAIR_MS || question) return;
    stall.done = true;
    // The member never got the note, so a new session wouldn't help.
    if (unsentNote(lines, run.screen)) {
      report("Council's note is sitting unsent in its input box. Open the terminal and press Enter.");
      return "unsent";
    }
    try {
      c.rotation.repair(channel.id, member.id);
      report("Council is replacing its session.");
      return "replacing";
    } catch (error) {
      report(`Council couldn't replace its session: ${error.message}`);
      return "repair failed";
    }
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
