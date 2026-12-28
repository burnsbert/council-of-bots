import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";
import { claimSeat } from "../src/channel-access.js";
import { TerminalScreen } from "../src/channel-terminal-screen.js";
import { TerminalWake, QUIET_MS, TYPING_MS, RETRY_MS, NUDGE_MS, REPAIR_MS, RESET_GRACE_MS, URGENT_MS } from "../src/channel-terminal-wake.js";
import { limitNotice, resetTime } from "../src/channel-usage-limits.js";

// A member Council runs in its terminal can't hear the channel once its turn ends.
// Council types one line into its prompt when something new is there for it.
const realToolReached = (what) => { throw new Error(`Test reached the real ${what}; use a fake`); };
const noRealTools = {
  catalog: { list: async () => realToolReached("tool catalog"), resolve: async () => realToolReached("tool catalog"), public: (e) => e },
  sessionFactory: () => realToolReached("agent session factory"),
};
const PROMPT = ["", "● Joined the channel.", "", "────────────", "❯ ", "────────────", "  ? for shortcuts"];

async function fixture(t, { join: joinSeat = true, folder = "", codexLead = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "council-wake-"));
  const app = await startServer({ root, port: 0, participantOptions: noRealTools });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const c = app.channels;
  c.launch.tools = async () => ({ executable: { command: "/fake/claude", args: [], path: "/fake/claude" }, version: "2.1.345", models: [], help: async () => "" });
  const id = c.create({ title: "Wake" }).channel.id;
  const call = async (path, body) => {
    const r = await fetch(`${app.url}/api/channels/${id}${path}`, { method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + app.control, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return r.json();
  };
  const engine = codexLead ? "codex" : "claude";
  const seat = await call("/seats", { name: "Ada", engine, ...(folder ? { requestedCwd: folder } : {}) });
  if (codexLead) {
    c.lead.set(id, seat.id, { leadKind: "orchestrator", version: seat.version });
    c.launch.tools = async () => ({ executable: { command: "/fake/codex", args: [] }, version: "codex-cli 0.177.3", help: async () => "--dangerously-bypass-approvals-and-sandbox -C" });
    c.terminalHost = { available: () => ({ available: true }), start() {} };
  }
  const start = (await call("/seats/start", { requestId: "s", seatIds: [seat.id], suggestTeam: codexLead })).results[0];
  if (codexLead) assert.equal(start.mode, "terminal");
  const joined = joinSeat ? await claimSeat({ joinFile: c.launch.joinFile(start.startId), engine, sessionName: "ada", actualCwd: seat.cwd }) : null;
  const agentId = joined?.self.id;
  if (joined) c.run("UPDATE agents SET readThrough=(SELECT MAX(id) FROM channel_events WHERE channelId=?) WHERE id=?", id, agentId);
  let clock = 1_000_000;
  const writes = [];
  const run = { channelId: id, seatId: seat.id, launchId: start.startId, lastInputAt: 0,
    // The screen has looked like this for a while: the member is idle.
    seenScreen: PROMPT.join("\n"), screenAt: clock - QUIET_MS,
    screen: { lines: () => run.shown }, shown: PROMPT, child: { write: (d) => writes.push(d) } };
  const wake = new TerminalWake(c, { screens: new Map([[seat.id, run]]) }, { now: () => clock, later: (fn) => fn() });
  return { c, id, agentId, run, wake, writes, call, now: () => clock, tick: (ms = 0) => { clock += ms; wake.tick(); }, read: () => c.run("UPDATE agents SET readThrough=(SELECT MAX(id) FROM channel_events WHERE channelId=?) WHERE id=?", id, agentId) };
}

test("an idle terminal follows its read link to the changed brief and a released reservation", async t => {
  const { c, id, agentId, call, writes, tick } = await fixture(t);
  await call("/brief", { purpose: "New acceptance criterion" });
  tick();
  assert.equal(writes.length, 2);
  const first = await fetch(writes[0].split(" ").at(-1));
  assert.match(await first.text(), /updated the project brief.*work-brief/);
  c.event(id, "work.ready", { taskIds: ["Parser"], notifyAgentIds: [agentId] });
  tick(QUIET_MS);
  assert.equal(writes.length, 4);
  const next = await fetch(writes[2].split(" ").at(-1));
  assert.match(await next.text(), /Parser.*tasks/);
});

test("an idle terminal member is woken once for something new addressed to it, with its read link", async (t) => {
  const { c, id, agentId, writes, tick, read } = await fixture(t);
  tick();
  assert.deepEqual(writes, [], "nothing new: nothing typed");
  c.message(id, null, { text: "Ada, please start", to: agentId });
  tick();
  assert.equal(writes.length, 2, JSON.stringify(writes));
  assert.match(writes[0], /^Council: new activity in .*Wake.*Read it: curl(?:\.exe)? -sS http:\/\/127\.0\.0\.1:\d+\/r\/\S+$/);
  assert.doesNotMatch(writes[0], /[\r\n]/, "one line, then Enter on its own");
  assert.equal(writes[1], "\r");
  tick(QUIET_MS);
  assert.equal(writes.length, 2, "rings once until it reads");
  tick(RETRY_MS);
  assert.equal(writes.length, 4, "then once more if it still hasn't read");
  tick(RETRY_MS * 3);
  assert.equal(writes.length, 7, "then only the cleared-prompt nudge for a member gone silent");
  read();
  c.message(id, null, { text: "Next thing" });
  tick();
  assert.equal(writes.length, 9, "a new broadcast from the Human after it read rings again");
});

test("Council doesn't type while the member is busy, the Human is typing, or the screen is asking something", async (t) => {
  const { c, id, agentId, run, writes, tick, now } = await fixture(t);
  c.message(id, null, { text: "Hello", to: agentId });
  // An idle CLI still repaints; what counts is whether the text on screen changes.
  run.shown = [...PROMPT, "✻ Working… (3s)"];
  tick();
  run.shown = [...PROMPT, "✻ Working… (4s)"];
  tick(QUIET_MS - 1);
  assert.equal(writes.length, 0, "the screen is still changing: it's working");
  run.shown = PROMPT;
  tick(1);
  assert.equal(writes.length, 0, "it has only just settled");
  run.lastInputAt = now() + QUIET_MS;
  tick(QUIET_MS);
  assert.equal(writes.length, 0, "the Human typed here a moment ago");
  run.shown = [...PROMPT.slice(0, 3), " Do you want to proceed?", " ❯ 1. Yes", "   2. No", " Esc to cancel"];
  tick(TYPING_MS);
  tick(QUIET_MS);
  assert.equal(writes.length, 0, "a question on screen would take the typing as its answer");
  run.shown = ["❯ half a sentence the Human left"];
  tick();
  tick(QUIET_MS);
  assert.equal(writes.length, 0, "only into an empty prompt");
  run.shown = PROMPT;
  tick();
  tick(QUIET_MS);
  assert.equal(writes.length, 2);
});

test("Council doesn't wake a member for its own posts or for others' DMs, nor one with working alerts", async (t) => {
  const { c, id, agentId, writes, tick, read } = await fixture(t);
  const other = c.join(id, { invite: c.channel(id).invite, name: "Zed", engine: "codex" });
  read(); // Ada leads the channel, so Zed joining is news for her; this test is about what comes after.
  c.message(id, c.agent(id, agentId), { text: "My own update" });
  c.message(id, null, { text: "For Zed only", to: other.self.id });
  tick();
  assert.equal(writes.length, 0);
  c.run("INSERT INTO channel_notifications(agentId,connectionId,engine,sessionId,cursor,checkedAt,state) VALUES(?,?,?,?,?,?,?)", agentId, "x", "claude", "ada", 0, c.now(), "ready");
  c.run("UPDATE agents SET sessionName='ada' WHERE id=?", agentId);
  c.message(id, null, { text: "Ada?", to: agentId });
  tick();
  assert.equal(writes.length, 0, "its own alert helper rings it");
});

test("a Codex orchestrator waiting after its proposal wakes for a join and then a Human DM", async (t) => {
  const { c, id, agentId, run, tick, writes, read } = await fixture(t, { codexLead: true });
  assert.equal(c.channel(id).orchestratorId, agentId);
  assert.equal(c.get("SELECT suggestTeam FROM channel_seat_runs WHERE id=?", run.launchId).suggestTeam, 1);
  c.proposals.resolve = async () => {};
  const { proposal } = await c.proposals.propose(id, c.agent(id, agentId), {
    ...c.periods.grant(id, agentId), members: [{ engine: "codex", roles: ["Builder"] }],
  });
  const worker = c.seats.create(id, proposal.members[0]);
  c.proposals.close(id, proposal.id, { action: "close", version: proposal.version, outcome: "applied" });
  read();
  const screen = new TerminalScreen(() => {});
  run.screen = screen;
  t.after(() => screen.dispose());
  const draw = (text, column = 3, footer = "") => screen.write(
    `\x1b[2J\x1b[HWaiting for Start.\r\n────────────\r\n› ${text}\x1b[0m\r\n────────────\r\n${footer}\x1b[3;${column}H`);
  const hint = "\x1b[2mAsk Codex to do anything";
  await draw(hint);
  tick();
  tick(QUIET_MS);
  assert.deepEqual(writes, [], "nothing to do before Start");
  const start = await c.launch.startSeat(id, worker.id, "start-worker");
  await claimSeat({ joinFile: c.launch.joinFile(start.startId), engine: "codex", sessionName: "worker", actualCwd: worker.cwd });
  for (const args of [
    ["Ask Codex to do anything"], ["draft"], ["draft", 3, "› "],
    [hint, 7], [hint, 3, "Enter to confirm"], ["\x1b[?25l" + hint],
  ]) {
    await draw(...args);
    tick();
    tick(QUIET_MS);
    assert.deepEqual(writes, [], "leave drafts, other cursor positions and menus alone");
  }
  await draw("\x1b[?25h" + hint);
  tick();
  tick(QUIET_MS);
  assert.equal(writes.length, 2, "dim placeholder at the input cursor is empty");
  assert.equal(writes[1], "\r");
  const response = await fetch(writes[0].split(" ").at(-1));
  assert.ok((await response.text()).includes(`${worker.name} joined`));
  tick(RETRY_MS);
  assert.equal(writes.length, 2, "no repeat after reading");
  c.message(id, null, { text: "Next steps?", to: agentId });
  await draw("");
  tick();
  tick(QUIET_MS);
  assert.equal(writes.length, 4, "a plain empty prompt still works");
});

test("a real terminal screen reads as plain rows, and an empty Claude prompt counts as ready", async () => {
  const { readyForInput } = await import("../src/channel-terminal-wake.js");
  const screen = new TerminalScreen(() => {});
  try {
    await screen.write("\x1b[1m● Done.\x1b[0m\r\n\r\n────────\r\n❯ \r\n────────\r\n  ? for shortcuts");
    const lines = screen.lines();
    assert.equal(lines.length, 24);
    assert.equal(lines[0], "● Done.");
    assert.equal(readyForInput(lines), true);
    await screen.write("\x1b[4;1H❯ draft text");
    assert.equal(readyForInput(screen.lines()), false, "the Human's half-typed text");
  } finally { screen.dispose(); }
});

const TRUST = (yes) => ["Accessing workspace:", "", " Quick safety check: Is this a project you created or one you trust?", "",
  ` ${yes ? " " : "❯"} No, exit`, ` ${yes ? "❯" : " "} Yes, I trust this folder`, "", " Enter to confirm · Esc to cancel"];

test("Claude's folder-trust question is answered Yes in a folder Council made, checking the choice before Enter", async (t) => {
  const { run, writes, tick } = await fixture(t, { join: false });
  run.shown = TRUST(false);
  tick();
  assert.deepEqual(writes, ["\x1b[B"], "moves to Yes first");
  tick();
  assert.deepEqual(writes, ["\x1b[B", "\x1b[B"], "the screen hasn't changed yet: tries again");
  run.shown = TRUST(true);
  tick();
  assert.deepEqual(writes.at(-1), "\r", "Enter only with Yes selected");
  const count = writes.length;
  tick(); tick();
  assert.equal(writes.length, count, "answered once");
});

// agy 1.6.4's question, as it draws it in a Council terminal.
const AGY_TRUST = (yes) => ["Accessing workspace:", "/tmp/council/working-sessions/x", "Do you trust the contents of this project?",
  "Antigravity CLI requires permission to read, edit, and execute", "files here.", `${yes ? ">" : " "} Yes, I trust this folder`, `${yes ? " " : ">"} No, exit`,
  "  ↑/↓ Navigate · enter Confirm", "                                      auto · Gemini Neon · xhigh"];

test("Antigravity's folder-trust question is answered Yes in a folder Council made", async (t) => {
  const { c, run, writes, tick } = await fixture(t, { join: false });
  c.run("UPDATE channel_seats SET engine='antigravity' WHERE id=?", run.seatId);
  run.shown = AGY_TRUST(false);
  tick();
  assert.deepEqual(writes, ["\x1b[B"], "never Enter on No");
  run.shown = AGY_TRUST(true);
  tick();
  assert.deepEqual(writes.at(-1), "\r", "Enter with Yes selected");
  const count = writes.length;
  tick(); tick();
  assert.equal(writes.length, count, "answered once");
});

test("the trust question in a folder the Human chose for the member is answered Yes too", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "council-own-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const { run, writes, tick } = await fixture(t, { join: false, folder });
  run.shown = TRUST(true);
  tick();
  assert.deepEqual(writes, ["\r"]);
});

test("the trust question waits while the Human is typing in that terminal", async (t) => {
  const { run, writes, tick, now } = await fixture(t, { join: false });
  run.shown = TRUST(true);
  run.lastInputAt = now();
  tick();
  assert.deepEqual(writes, []);
  tick(TYPING_MS);
  assert.deepEqual(writes, ["\r"]);
});

// codex-cli 0.180.0's question, as it draws it for an untrusted git repository.
const CODEX_TRUST = ["  Folder access", "E:\\project", "", "Trust this folder? Codex can read, edit, and run files here, subject to your permission",
  "settings. Your trust decision will be saved.", "› 1. Trust and continue", "  2. Back to Agent Command Center", "enter  continue ·  esc  back"];

test("Codex's folder-trust question is answered Yes", async (t) => {
  const { c, run, writes, tick } = await fixture(t, { join: false });
  c.run("UPDATE channel_seats SET engine='codex' WHERE id=?", run.seatId);
  run.shown = CODEX_TRUST;
  tick(); tick();
  assert.deepEqual(writes, ["\r"], "answered once");
});

test("the lead's read shows the Human's request for a team, not just its event type", async () => {
  const { describeEvent } = await import("../src/channel-read-link.js");
  const text = describeEvent({ type: "team.suggestion-requested", authorId: "human", recipientId: "a", payload: { text: "The Human asks you to propose the rest of the team. Use channel_team_propose." } }, { id: "a" }, () => "the human");
  assert.match(text, /propose the rest of the team/);
  assert.match(text, /channel_team_propose/);
});

test("the agent's own words never count as a question on screen; only a menu does", async () => {
  const { readyForInput } = await import("../src/channel-terminal-wake.js");
  const prose = ["  - Do you want Ada added? Please approve or allow once.", "", "────────", "❯ ", "────────"];
  assert.equal(readyForInput(prose), true, "a question in the agent's reply");
  assert.equal(readyForInput([" Do you want to proceed?", " ❯ 1. Yes", "   2. No"]), false, "a numbered menu");
  assert.equal(readyForInput(["❯ ", " Enter to confirm · Esc to cancel"]), false, "menu keys");
});

test("terminal reports the browser sends on its own aren't typing; keys are", async () => {
  const { typedByHuman } = await import("../src/channel-terminal-wake.js");
  for (const report of ["\x1b[O", "\x1b[I", "\x1b[?1;2c", "\x1b[>0;276;0c", "\x1b[12;40R", "\x1b[?22;3R", "\x1b[?2026;2$y", "\x1b]11;rgb:0000/0000/0000\x07", "\x1b[<0;10;5M\x1b[<0;10;5m", "\x1b[O\x1b[I"])
    assert.equal(typedByHuman(report), false, JSON.stringify(report));
  for (const key of ["a", "\r", "\x1b[A", "\x7f", "\x03", "hi\x1b[O"])
    assert.equal(typedByHuman(key), true, JSON.stringify(key));
});

test("an idle terminal member is woken when the Human stops with a retro, and the read asks for the retro", async (t) => {
  const { c, id, writes, tick } = await fixture(t);
  c.periods.stop(id, { periodId: c.periods.currentId(id), retro: true });
  tick();
  assert.equal(writes.length, 2, "the stop rings an idle member");
  const url = writes[0].match(/curl(?:\.exe)? -sS (\S+)/)[1];
  const text = await (await fetch(url)).text();
  assert.match(text, /stopping the project/);
  assert.match(text, /wentWell.*wentPoorly.*councilIssues.*suggestion/s);
});

test("the team lead is woken when a member joins, so it can hand out work; other members and the joiner aren't", async (t) => {
  const { c, id, agentId, writes, tick, read } = await fixture(t);
  read();
  tick();
  assert.equal(writes.length, 0);
  const bob = await c.join(id, { invite: c.channel(id).invite, name: "Bob", engine: "claude" });
  tick();
  assert.equal(writes.length, 2, "Ada leads the channel: Bob joining wakes her");
  const n = c.notifications, channel = c.get("SELECT * FROM channels WHERE id=?", id);
  const event = c.get("SELECT * FROM channel_events WHERE channelId=? AND type='agent.joined' ORDER BY id DESC LIMIT 1", id);
  const joined = { ...event, payload: JSON.parse(event.payload) };
  const member = (agent) => c.get("SELECT * FROM agents WHERE id=?", agent);
  const context = (agent) => n.relevanceContext(channel, member(agent), c.teamLeadId(id));
  assert.equal(n.isRelevantEvent(joined, member(agentId), context(agentId)), true);
  assert.equal(n.isRelevantEvent(joined, member(bob.self.id), context(bob.self.id)), false, "a member who doesn't lead isn't alerted to joins");
  const own = c.all("SELECT * FROM channel_events WHERE channelId=? AND type='agent.joined'", id).map((e) => ({ ...e, payload: JSON.parse(e.payload) })).find((e) => e.payload.id === agentId);
  assert.equal(n.isRelevantEvent(own, member(agentId), context(agentId)), false, "the lead isn't alerted to its own join");
  const cy = await c.join(id, { invite: c.channel(id).invite, name: "Cy", engine: "claude" });
  const third = c.get("SELECT * FROM channel_events WHERE channelId=? AND type='agent.joined' ORDER BY id DESC LIMIT 1", id);
  assert.equal(n.isRelevantEvent({ ...third, payload: JSON.parse(third.payload) }, member(bob.self.id), context(bob.self.id)), false, "a member who doesn't lead isn't alerted to joins");
  assert.ok(cy.self.id);
});

test("a member's own spelling of its engine doesn't stop Codex's hint counting as an empty prompt", async (t) => {
  const { c, id, agentId, run, writes, tick } = await fixture(t);
  c.run("UPDATE channel_seats SET engine='codex' WHERE id=?", run.seatId);
  c.run("UPDATE agents SET engine='Codex' WHERE id=?", agentId);
  const screen = new TerminalScreen(() => {});
  t.after(() => screen.dispose());
  await screen.write("› \x1b[2mAsk Codex to do anything\x1b[0m\x1b[1;3H");
  run.screen = screen;
  c.message(id, null, { text: "Start", to: agentId });
  tick();
  tick(QUIET_MS);
  assert.equal(writes.length, 2);
});

test("a grey hint in Antigravity's prompt is empty; typed text isn't", async (t) => {
  const { readyForInput } = await import("../src/channel-terminal-wake.js");
  const screen = new TerminalScreen(() => {});
  t.after(() => screen.dispose());
  await screen.write("> \x1b[38;2;154;160;166mAuto mode: edits auto-approved\x1b[0m\x1b[1;3H");
  assert.equal(readyForInput(screen.lines(), "antigravity", screen), true);
  await screen.write("\x1b[2J\x1b[H> typed words\x1b[1;3H");
  assert.equal(readyForInput(screen.lines(), "antigravity", screen), false);
});

test("a member that never reads is prompted again on any screen, then replaced once, and the lead is told", async (t) => {
  const { c, id, agentId, run, writes, tick } = await fixture(t);
  const replaced = [];
  c.rotation.repair = (...args) => replaced.push(args);
  run.shown = ["❯ something Council can't read as empty"];
  run.seenScreen = run.shown.join("\n");
  c.message(id, null, { text: "Start", to: agentId });
  tick();
  assert.deepEqual(writes, []);
  tick(NUDGE_MS);
  assert.equal(writes[0], "\x15", "clears the prompt first");
  assert.match(writes[1], /^Council: new activity/);
  assert.equal(writes[2], "\r");
  tick(REPAIR_MS);
  assert.deepEqual(replaced, [[id, agentId]]);
  tick(REPAIR_MS);
  assert.equal(replaced.length, 1, "once");
  assert.equal(c.get("SELECT count(*) n FROM channel_events WHERE channelId=? AND type='member.stalled'", id).n, 1);
});

test("a silent member at a question is reported, never typed at or replaced", async (t) => {
  const { c, id, agentId, run, writes, tick } = await fixture(t);
  c.rotation.repair = () => assert.fail("replaced");
  run.shown = [" Do you want to proceed?", " ❯ 1. Yes", "   2. No"];
  run.seenScreen = run.shown.join("\n");
  c.message(id, null, { text: "Start", to: agentId });
  tick();
  tick(NUDGE_MS);
  tick(REPAIR_MS);
  assert.deepEqual(writes, []);
  assert.equal(c.get("SELECT count(*) n FROM channel_events WHERE channelId=? AND type='member.stalled'", id).n, 1);
});

test("a member that reads, or keeps working, is left alone", async (t) => {
  const { c, id, agentId, run, writes, tick, read } = await fixture(t);
  c.rotation.repair = () => assert.fail("replaced");
  c.message(id, null, { text: "Start", to: agentId });
  tick();
  read();
  tick(NUDGE_MS);
  tick(REPAIR_MS);
  assert.equal(writes.length, 2, "it read");
  c.message(id, null, { text: "More", to: agentId });
  tick();
  for (let i = 0; i < 100; i++) { run.shown = [...PROMPT, `Working (${i}s)`]; tick(10_000); }
  assert.equal(writes.includes("\x15"), false);
});

// Claude Code 2.1.358's question has the same heading as Codex's.
test("Claude's newer \"Trust this folder?\" question is answered Yes", async (t) => {
  const ask = (yes) => [" Trust this folder?", "", " E:\\project", "", " Files here can run code without asking. Learn more", "",
    ` ${yes ? " " : "❯"} No, exit`, ` ${yes ? "❯" : " "} Yes, I trust this folder`, "", " enter to confirm · esc to cancel"];
  const { run, writes, tick } = await fixture(t, { join: false });
  run.shown = ask(false);
  tick();
  assert.deepEqual(writes, ["\x1b[B"]);
  run.shown = ask(true);
  tick();
  assert.deepEqual(writes.at(-1), "\r");
});

const AGY_QUOTA = [
  "⚠ You've reached your Google AI Pro quota limit. Resets 5:04 AM.",
  "You can upgrade to a Google AI Ultra plan to receive higher rate limits.",
  "> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)",
  "Antigravity CLI  quota limit reached",
  "> Upgrade to AI Ultra",
  "  Not now",
  "Keyboard: ↑/↓ Navigate  enter Select  esc Close",
];

test("reset times and limit notices are read from each tool's own words", () => {
  const now = new Date(2026, 11, 28, 3, 27).getTime();
  assert.equal(resetTime(AGY_QUOTA[0], now), new Date(2026, 11, 28, 5, 4).getTime());
  assert.equal(resetTime("Individual quota reached. Resets in 1h37m13s.", now), now + 5833000);
  assert.equal(resetTime("You've hit your limit · resets 1am", now), new Date(2026, 11, 29, 1, 0).getTime());
  assert.equal(resetTime("You've hit your weekly limit · resets Dec 31, 10am", now), new Date(2026, 11, 31, 10, 0).getTime());
  assert.equal(resetTime("You've hit your usage limit. Try again in 2 days 3 hours.", now), now + 183600000);
  assert.equal(resetTime("Quota limit reached", now), null);
  assert.ok(limitNotice(AGY_QUOTA));
  assert.ok(limitNotice(["■ You've hit your usage limit. Try again at 5:04 PM."]));
  assert.ok(limitNotice(["  ⎿  Claude usage limit reached. Your limit will reset at 3pm"]));
  assert.equal(limitNotice(["• I handled the case where you've reached your plan limit."]), null);
});

test("a member out of quota is shown as such, left alone, and brought back after the reset", async (t) => {
  const { c, id, agentId, run, writes, tick } = await fixture(t);
  c.message(id, null, { text: "Ada, please start", to: agentId });
  run.shown = AGY_QUOTA;
  // The fixture's clock is its own; the member was last heard from before it.
  c.run("UPDATE agents SET lastSeen=0 WHERE id=?", agentId);
  tick();
  const seat = run.seatId;
  const limit = c.limits.view(seat);
  assert.equal(limit.estimated, false);
  for (let i = 0; i < 4; i++) tick(NUDGE_MS);
  assert.deepEqual(writes, [], "nothing typed while it is out of quota");
  tick(limit.resetsAt + RESET_GRACE_MS);
  tick(QUIET_MS);
  assert.ok(writes.length && writes.every((w) => w === "\x1b"), "only Escape reaches a quota menu");
  assert.ok(!writes.includes("\r"), "Enter would pick the upgrade offer");
  run.shown = ["⚠ You've reached your Google AI Pro quota limit. Resets 5:04 AM.", "", "❯ "];
  tick(QUIET_MS);
  tick(QUIET_MS);
  assert.match(writes.at(-2), /usage limit has reset/);
  assert.equal(writes.at(-1), "\r");
  assert.equal(c.limits.view(seat), null);
  assert.ok(c.get("SELECT 1 FROM channel_events WHERE channelId=? AND type='member.limited'", id));
  assert.ok(c.get("SELECT 1 FROM channel_events WHERE channelId=? AND type='member.resumed'", id));
});

test("a member that hit its limit before joining stays limited until its restart can work", async (t) => {
  const { c, run, tick } = await fixture(t, { join: false });
  const answers = [false, true];
  c.rotation.relaunch = async () => answers.shift();
  run.shown = [AGY_QUOTA[0], "", "❯ "];
  tick();
  const limit = c.limits.view(run.seatId);
  tick(limit.resetsAt + RESET_GRACE_MS);
  tick(QUIET_MS);
  await new Promise(setImmediate);
  assert.ok(c.limits.view(run.seatId), "still waiting");
  tick(QUIET_MS);
  await new Promise(setImmediate);
  assert.equal(c.limits.view(run.seatId), null);
  assert.deepEqual(answers, []);
});

test("a note left unsent in the input box is submitted", async (t) => {
  const { c, id, agentId, run, writes, tick } = await fixture(t);
  c.message(id, null, { text: "Ada, please start", to: agentId });
  run.shown = ["", "› Council: new activity in \"Wake\" (#9). Read it: curl.exe -sS http://x/r/y", "", "", "  status"];
  run.screen.visibleCursor = () => ({ row: 3, column: 2 });
  tick();
  tick(QUIET_MS);
  assert.deepEqual(writes, ["\r"]);
});

test("the Human's unread message reaches a member in the middle of a long turn, once", async (t) => {
  const { c, id, agentId, run, writes, tick } = await fixture(t);
  let second = 0;
  // A working screen changes on every look.
  const work = (ms) => { run.shown = [`Working (${++second}s)`, "────", "❯ ", "────"]; tick(ms); };
  c.message(id, null, { text: "Are you there?", to: agentId });
  work(5000);
  assert.deepEqual(writes, [], "given a minute to read it on its own");
  work(URGENT_MS);
  assert.equal(writes.length, 2, JSON.stringify(writes));
  assert.match(writes[0], /^Council: new activity/);
  work(URGENT_MS);
  assert.equal(writes.length, 2, "one note for it");
});
