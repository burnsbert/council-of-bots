import { EventEmitter } from "node:events";
import { execFile, execFileSync } from "node:child_process";
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";
import { fail } from "./store.js";
import { ChannelTerminalHost } from "./channel-terminal-host.js";
import { TerminalScreen } from "./channel-terminal-screen.js";
import { observeProcess, stopTree } from "./channel-terminal-process.js";
import { childEnvironment } from "./channel-launch.js";

// Claude's background host (claude-background-contract.md; decisions f249107a,
// b68181ee, 0371440b). Council starts a member with `claude --bg`, finds it in
// `claude agents --json` by exact ID, shows it through a `claude attach <id>`
// viewer, and stops it with `claude stop <id>`. It is switched off until the
// live test passes (backgroundVerified in channel-launch-profiles.js).

const require = createRequire(import.meta.url);
export const BACKGROUND_MODE = "claude_bg";
const reject = (status, code, message) => fail(status, message, { code });
// Observed: 8 characters. Exact match only; never a name or part of one.
const SHORT_ID = /^[0-9a-z]{4,32}$/i;
// Claude state words seen so far. Others are shown as Claude's word and never acted on.
export const KNOWN_STATES = new Set(["blocked"]);

// The only claude commands this host runs (decision f249107a). rm deletes the
// worktree, respawn restarts sessions, logs would copy output, and bare `agents`
// opens a view that can dispatch new sessions.
export function claudeArgs(argv) {
  if (!Array.isArray(argv) || !argv.length || !argv.every((arg) => typeof arg === "string"))
    throw new Error("Invalid claude arguments");
  const [command] = argv;
  if (command === "--bg") return argv;
  if (command === "agents" && argv[1] === "--json" && argv.length <= 3 && (argv.length === 2 || argv[2] === "--all")) return argv;
  if ((command === "attach" || command === "stop") && argv.length === 2 && SHORT_ID.test(argv[1])) return argv;
  throw new Error(`Council's Claude background host doesn't run claude ${argv.slice(0, 2).join(" ")}`);
}

// A list read is an array of objects, or null: a failed read proves nothing.
export function parseAgents(text) {
  try {
    const list = JSON.parse(text);
    return Array.isArray(list) && list.every((e) => e && typeof e === "object" && !Array.isArray(e)) ? list : null;
  } catch {
    return null;
  }
}
const backgroundEntry = (list, test) => list?.find((e) => e.kind === "background" && test(e)) ?? null;
export const byId = (list, id) => backgroundEntry(list, (e) => typeof e.id === "string" && e.id === id);
export const bySession = (list, sessionId) => backgroundEntry(list, (e) => typeof e.sessionId === "string" && e.sessionId === sessionId);
// Short-ID-shaped words in what --bg printed. Only those that are listed background IDs count.
const printedIds = (text) => [...new Set(String(text || "").match(/\b[0-9a-z]{8}\b/gi) || [])];
const firstLine = (text) => String(text || "").split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 300) || "";

// What a `claude --bg` start produced (contract section 3). `since` is when Council
// ran it, in the same clock as the list's startedAt.
export function startOutcome({ ok, output = "", error = "" }, list, sessionId, since) {
  if (!list) return { status: ok ? "unknown" : "failed", reason: ok ? "Council couldn't read claude agents --json after starting it" : firstLine(error) || "claude --bg failed" };
  const printed = printedIds(output).filter((id) => byId(list, id));
  const mine = bySession(list, sessionId);
  if (mine) {
    if (printed.length && !printed.includes(mine.id))
      return { status: "unknown", reason: `Claude printed ${printed.join(", ")}, but lists this session as ${mine.id}` };
    return { status: "running", entry: mine, keptSessionId: true };
  }
  // Fallback if --bg doesn't keep --session-id: one printed ID, listed, started after --bg.
  const fresh = printed.map((id) => byId(list, id)).filter((e) => typeof e.startedAt === "number" && e.startedAt >= since);
  if (fresh.length === 1) return { status: "running", entry: fresh[0], keptSessionId: false };
  if (!ok) return { status: "failed", reason: firstLine(error) || "claude --bg failed" };
  return { status: "unknown", reason: "Claude may have started a session Council can't find; check claude agents" };
}

// Where a recorded session stands (contract section 5). status null: the read failed, change nothing.
export function listStatus(active, all, id) {
  if (!active) return { status: null };
  const live = byId(active, id);
  if (live) return { status: "running", state: typeof live.state === "string" ? live.state : null, cwd: typeof live.cwd === "string" ? live.cwd : null };
  if (!all) return { status: null };
  if (byId(all, id)) return { status: "exited" };
  return { status: "unknown", reason: "Claude no longer lists this session" };
}

const inside = (parent, child) => {
  const rel = relative(parent, child);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
};
const realOrSelf = (path) => {
  try { return realpathSync(path); } catch { return path; }
};
function defaultGit(args) {
  return execFileSync("git", args, { encoding: "utf8", timeout: 15000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
}
// Repositories at or below a folder, a few levels deep. null: too many entries to check.
function nestedRepos(folder, depth = 3, budget = { left: 2000 }) {
  const found = [];
  let entries;
  try { entries = readdirSync(folder, { withFileTypes: true }); } catch { return found; }
  if ((budget.left -= entries.length) < 0) return null;
  for (const entry of entries) {
    if (entry.name === ".git") found.push(folder);
    else if (entry.isDirectory() && !entry.isSymbolicLink() && depth > 0 && entry.name !== "node_modules") {
      const more = nestedRepos(join(folder, entry.name), depth - 1, budget);
      if (more === null) return null;
      found.push(...more);
    }
  }
  return found;
}

// Decision b68181ee's condition: before deleting a background member's Council-created
// folder, keep it if work could be lost there. Returns a reason to keep it, or null.
export function workInFolder(folder, git = defaultGit) {
  const run = (args) => {
    try { return { ok: true, out: String(git(args)) }; } catch { return { ok: false, out: "" }; }
  };
  const repos = new Set();
  const top = run(["-C", folder, "rev-parse", "--show-toplevel"]);
  if (top.ok && top.out.trim()) repos.add(top.out.trim());
  const nested = nestedRepos(folder);
  if (nested === null) return "it holds too many files for Council to check for unsaved work";
  for (const repo of nested) repos.add(repo);
  const here = realOrSelf(folder);
  for (const repo of repos) {
    // Explicit flags, so a user setting such as status.showUntrackedFiles=no can't hide work.
    const status = run(["-C", repo, "status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none", "--", inside(here, realOrSelf(repo)) ? "." : here]);
    if (!status.ok) return "it holds a git repository Council couldn't check";
    if (status.out.trim()) return "it has uncommitted changes";
    const worktrees = run(["-C", repo, "worktree", "list", "--porcelain"]);
    if (!worktrees.ok) return "it holds a git repository Council couldn't check";
    if (worktrees.out.split(/\r?\n/).filter((line) => line.startsWith("worktree ")).length > 1)
      return "its repository has another worktree, where a background session may have left edits";
    // A repository inside the folder goes with it: keep it if it has commits no remote holds.
    if (inside(here, realOrSelf(repo))) {
      const unpushed = run(["-C", repo, "log", "--branches", "--not", "--remotes", "--oneline", "-n", "1"]);
      if (!unpushed.ok) return "it holds a git repository Council couldn't check";
      if (unpushed.out.trim()) return "it holds commits that no remote has";
    }
  }
  return null;
}

export class ChannelClaudeBackground extends ChannelTerminalHost {
  modeSql(alias = "r") {
    return `${alias}.mode='claude_bg'`;
  }
  // A Council restart leaves background sessions running. Only a start or a stop
  // interrupted by a crash is unknown until checked.
  startupSql() {
    return `UPDATE channel_seat_runs SET processStatus='unknown' WHERE processStatus IN ('starting','closing') AND ${this.modeSql("channel_seat_runs")}`;
  }
  constructor(channels, { cli = null } = {}) {
    super(channels);
    const columns = new Set(channels.all("PRAGMA table_info(channel_seat_runs)").map((row) => row.name));
    for (const name of ["backgroundId", "backgroundSessionId", "backgroundCwd", "backgroundState"])
      if (!columns.has(name)) channels.db.exec(`ALTER TABLE channel_seat_runs ADD COLUMN ${name} TEXT`);
    // server.js wires the engine catalog: async () => ({command, args}) for claude.
    this.claude = async () => null;
    this.cli = cli ?? ((argv, options) => this.exec(argv, options));
    this.environment = childEnvironment;
    this.attachSettle = 1500;
    this.stopWait = 10000;
    this.pollEvery = 250;
    this.closings = new Map();
    this.opening = new Map();
  }
  get(channelId, seatId) {
    const record = super.get(channelId, seatId);
    if (!record) return null;
    const extra = this.channels.get("SELECT backgroundId,backgroundSessionId,backgroundCwd,backgroundState,reason FROM channel_seat_runs WHERE id=?", record.launchId);
    return { ...record, ...extra };
  }
  browserSummary(channelId, seatId) {
    const summary = super.browserSummary(channelId, seatId);
    if (!summary) return null;
    const record = this.get(channelId, seatId);
    return { ...summary, host: BACKGROUND_MODE, backgroundId: record.backgroundId, state: record.backgroundState,
      stateKnown: KNOWN_STATES.has(record.backgroundState), reason: record.reason };
  }
  async exec(argv, { cwd, env, timeout = 15000 } = {}) {
    const exe = await this.claude();
    if (!exe?.command) return { code: null, stdout: "", stderr: "Claude Code isn't installed on this computer" };
    return new Promise((resolve) => {
      execFile(exe.command, [...(exe.args || []), ...claudeArgs(argv)], { cwd, env: env ?? this.environment(), timeout, maxBuffer: 4 << 20, windowsHide: true },
        (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === "number" ? error.code : null) : 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") }));
    });
  }
  async list(all = false) {
    const result = await this.cli(claudeArgs(["agents", "--json", ...(all ? ["--all"] : [])]), { timeout: 15000 });
    return result?.code === 0 ? parseAgents(result.stdout) : null;
  }
  // The launch layer reserved the run with mode 'claude_bg'. argv is claude's own
  // arguments, starting with --bg; sessionId is the one Council chose.
  async start({ channelId, seatId, launchId, executable, argv, cwd, env, sessionId }) {
    const c = this.channels;
    const checked = this.startChecks({ channelId, seatId, launchId, executable: executable?.command, argv, cwd, env });
    if (checked.prior) return this.get(channelId, seatId);
    if (argv[0] !== "--bg") fail(400, "Expected a claude --bg profile");
    const capability = this.available();
    if (!capability.available) reject(409, "terminal_unavailable", capability.reason);
    c.run("UPDATE channel_seat_runs SET actualCwd=?,processStatus='starting',processStartedAt=? WHERE id=?", checked.directory, c.now(), launchId);
    const since = Date.now();
    let result;
    try {
      result = await this.cli(claudeArgs(argv), { cwd: checked.directory, env, timeout: 60000 });
    } catch (error) {
      result = { code: null, stdout: "", stderr: error.message };
    }
    const outcome = startOutcome({ ok: result.code === 0, output: `${result.stdout}\n${result.stderr}`, error: result.stderr || result.stdout },
      await this.list(false), sessionId, since);
    if (outcome.status === "failed") {
      c.run("UPDATE channel_seat_runs SET processStatus='exited',exitedAt=?,reason=? WHERE id=?", c.now(), outcome.reason, launchId);
      fail(409, `Claude's background host couldn't start it: ${outcome.reason}`);
    }
    if (outcome.status === "unknown") {
      c.run("UPDATE channel_seat_runs SET processStatus='unknown',reason=? WHERE id=?", outcome.reason, launchId);
      return this.get(channelId, seatId);
    }
    const e = outcome.entry;
    c.run(`UPDATE channel_seat_runs SET processStatus='running',backgroundId=?,backgroundSessionId=?,backgroundCwd=?,backgroundState=?,reason=? WHERE id=?`,
      e.id, e.sessionId, typeof e.cwd === "string" ? e.cwd : null, typeof e.state === "string" ? e.state : null,
      outcome.keptSessionId ? null : "Claude didn't keep the session ID Council chose; Council follows the one it printed", launchId);
    return this.get(channelId, seatId);
  }
  // Re-read Claude's lists for a recorded session. A failed read changes nothing.
  async refresh(channelId, seatId) {
    const c = this.channels, record = this.get(channelId, seatId);
    if (!record?.backgroundId || !["running", "unknown"].includes(record.status)) return record;
    const active = await this.list(false);
    const all = active && !byId(active, record.backgroundId) ? await this.list(true) : null;
    const seen = listStatus(active, all, record.backgroundId);
    if (seen.status === "running")
      c.run("UPDATE channel_seat_runs SET backgroundState=?,backgroundCwd=COALESCE(?,backgroundCwd) WHERE id=?", seen.state, seen.cwd, record.launchId);
    else if (seen.status === "exited") this.ended(record, "exited");
    else if (seen.status === "unknown" && record.status === "running") {
      c.run("UPDATE channel_seat_runs SET reason=? WHERE id=?", seen.reason, record.launchId);
      this.ended(record, "unknown");
    }
    return this.get(channelId, seatId);
  }
  ended(record, status) {
    const run = this.screens.get(record.seatId);
    if (run && !run.finished) {
      if (run.child && !run.childEnded) void stopTree(run);
      run.exitCode = null; // the viewer's exit code isn't the session's
      this.finish(run, status);
    } else this.recordExit(record, status, null);
  }
  reconcile(channelId, seatId) {
    return this.refresh(channelId, seatId);
  }
  // The panel's viewer: one `claude attach <id>` per seat, shared by every browser.
  // It is not the session; when it ends, Claude's list says whether the session did.
  async viewer(record) {
    const { channelId, seatId } = record;
    if (this.opening.has(seatId)) return this.opening.get(seatId);
    const opening = (async () => {
      const capability = this.available();
      if (!capability.available) reject(409, "terminal_unavailable", capability.reason);
      const exe = await this.claude();
      if (!exe?.command) reject(409, "attach_failed", "Claude Code isn't installed on this computer");
      const pty = require("@lydell/node-pty");
      this.forget(seatId);
      const run = { channelId, seatId, launchId: record.launchId, viewers: new Map(), lease: null, queue: Promise.resolve(), pending: 0, exitCode: null, firstOutput: "" };
      run.screen = new TerminalScreen((frame) => this.broadcast(run, frame));
      let child;
      try {
        child = pty.spawn(exe.command, [...(exe.args || []), ...claudeArgs(["attach", record.backgroundId])],
          { cwd: record.cwd || undefined, env: this.environment(), name: "xterm-256color", cols: 80, rows: 24 });
      } catch (error) {
        run.screen.dispose();
        reject(409, "attach_failed", `Council couldn't run claude attach: ${error.message}`);
      }
      run.child = child;
      run.pid = child.pid;
      const observed = observeProcess(child.pid);
      run.start = observed?.start ?? null;
      run.tty = observed?.tty ?? null;
      this.screens.set(seatId, run);
      const exited = new Promise((resolve) => child.onExit(({ exitCode }) => {
        run.exitCode = exitCode;
        run.childEnded = true;
        resolve(true);
        void this.viewerEnded(run);
      }));
      child.onData((data) => {
        if (run.firstOutput.length < 300) run.firstOutput += data;
        this.output(run, data);
      });
      // A client that ends at once couldn't attach: answer that, and leave the run as it was.
      if (await Promise.race([exited, delay(this.attachSettle).then(() => false)])) {
        this.forget(seatId);
        reject(409, "attach_failed", `claude attach ${record.backgroundId} ended at once: ${firstLine(run.firstOutput.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")) || `exit code ${run.exitCode}`}`);
      }
      return run;
    })();
    this.opening.set(seatId, opening);
    try { return await opening; } finally { this.opening.delete(seatId); }
  }
  async viewerEnded(run) {
    await run.queue;
    if (run.finished || run.closing || this.stopping || this.screens.get(run.seatId) !== run) return;
    await this.refresh(run.channelId, run.seatId);
    if (run.finished) return;
    // The session is still listed (or unknown): only the viewer ended. Streams close
    // without an exit frame, so a panel reconnects and Council attaches again.
    run.finished = true;
    this.release(run, "detach");
    for (const viewer of run.viewers.values()) viewer.res.end();
  }
  async attach(channelId, seatId, res) {
    const seat = this.channels.seats.get(channelId, seatId);
    if (seat.hostKind === "invited") reject(404, "not_owned", "Invited sessions have no Council terminal");
    const record = await this.refresh(channelId, seatId);
    if (!record) reject(404, "no_terminal", "No retained terminal screen");
    const run = this.screens.get(seatId);
    if (record.status === "running" && (!run?.screen || run.finished || run.childEnded)) {
      const listed = byId(await this.list(false), record.backgroundId);
      if (!listed) reject(409, "attach_failed", "Claude doesn't list this session right now; try again");
      await this.viewer(this.get(channelId, seatId));
    }
    return super.attach(channelId, seatId, res);
  }
  // The Human settles an unknown run (contract section 5): Council takes their word
  // only for a session Claude doesn't list.
  async action(channelId, seatId, action, body) {
    if (action !== "confirm_gone") return super.action(channelId, seatId, action, body);
    const record = this.get(channelId, seatId);
    if (!record || record.launchId !== body?.launchId) reject(409, "exited", "Terminal launch is no longer current");
    if (record.status !== "unknown") reject(409, "not_unknown", "Only a session Council can't account for can be confirmed gone");
    if (record.backgroundId && byId(await this.list(false), record.backgroundId))
      reject(409, "still_listed", "Claude still lists this session: close it instead");
    this.channels.run("UPDATE channel_seat_runs SET reason=? WHERE id=?", "The Human confirmed it's gone", record.launchId);
    this.ended(record, "exited");
    return this.get(channelId, seatId);
  }
  // Close session, Finish, Delete, Archive, member removal: end the viewer, run
  // claude stop, and call it exited only once Claude's active list drops the ID.
  async close(channelId, seatId, launchId) {
    const record = this.get(channelId, seatId);
    if (!record || record.launchId !== launchId) reject(409, "exited", "Terminal launch is no longer current");
    if (record.status === "exited") return record;
    if (this.closings.has(seatId)) return this.closings.get(seatId);
    const closing = (async () => {
      const c = this.channels, run = this.screens.get(seatId);
      if (run) {
        this.release(run, "closed");
        run.closing = true;
        if (run.child && !run.childEnded) await stopTree(run);
        await run.queue;
      }
      if (!record.backgroundId) return this.get(channelId, seatId); // nothing Council can name to stop
      c.run("UPDATE channel_seat_runs SET processStatus='closing' WHERE id=?", launchId);
      await this.cli(claudeArgs(["stop", record.backgroundId]), { timeout: 15000 }).catch(() => null);
      let gone = false;
      for (const end = Date.now() + this.stopWait; ;) {
        const active = await this.list(false);
        if (active && !byId(active, record.backgroundId)) { gone = true; break; }
        if (Date.now() >= end) break;
        await delay(this.pollEvery);
      }
      if (!gone) c.run("UPDATE channel_seat_runs SET reason=? WHERE id=?", "Couldn't confirm it stopped", launchId);
      if (run && !run.finished) {
        run.exitCode = null;
        this.finish(run, gone ? "exited" : "unknown");
      }
      else this.recordExit(record, gone ? "exited" : "unknown", null);
      return this.get(channelId, seatId);
    })();
    this.closings.set(seatId, closing);
    try { return await closing; } finally { this.closings.delete(seatId); }
  }
  // Council restart or shutdown: end viewers only. Background sessions keep running.
  async shutdown() {
    this.stopping = true;
    this.channels.off("event", this.onChannelEvent);
    await Promise.all([...this.screens.values()].map(async (run) => {
      if (run.child && !run.childEnded) await stopTree(run);
    }));
    for (const seatId of [...this.screens.keys()]) this.forget(seatId);
  }
}

// One host interface for every route: each seat goes to the owner of its latest run.
export class ChannelSeatHosts extends EventEmitter {
  constructor(terminal, background) {
    super();
    this.terminal = terminal;
    this.background = background;
    for (const host of [terminal, background]) host.on("exit", (event) => this.emit("exit", event));
  }
  // Council terminals' run state, for callers and tests that look at it directly.
  get screens() { return this.terminal.screens; }
  get inputAllowed() { return this.terminal.inputAllowed; }
  set inputAllowed(check) {
    this.terminal.inputAllowed = check;
    this.background.inputAllowed = check;
  }
  owner(seatId) {
    const row = this.terminal.channels.get("SELECT mode FROM channel_seat_runs WHERE seatId=? AND processStatus IS NOT NULL ORDER BY rowid DESC LIMIT 1", seatId);
    return row?.mode === BACKGROUND_MODE ? this.background : this.terminal;
  }
  get(channelId, seatId) { return this.owner(seatId).get(channelId, seatId); }
  owners(channelId) { return [...this.terminal.owners(channelId), ...this.background.owners(channelId)]; }
  // What a Council restart ends: Council terminals only.
  restartOwners() { return this.terminal.owners(); }
  browserSummary(channelId, seatId) { return this.owner(seatId).browserSummary(channelId, seatId); }
  available(...args) { return this.terminal.available(...args); }
  start(options) { return this.terminal.start(options); }
  startBackground(options) { return this.background.start(options); }
  confirm(channelId, seatId, launchId, nativeSessionId) { return this.owner(seatId).confirm(channelId, seatId, launchId, nativeSessionId); }
  attach(channelId, seatId, res) { return this.owner(seatId).attach(channelId, seatId, res); }
  action(channelId, seatId, action, body) { return this.owner(seatId).action(channelId, seatId, action, body); }
  reconcile(channelId, seatId) { return this.owner(seatId).reconcile(channelId, seatId); }
  close(channelId, seatId, launchId) { return this.owner(seatId).close(channelId, seatId, launchId); }
  async closeChannel(channelId) {
    const [a, b] = await Promise.all([this.terminal.closeChannel(channelId), this.background.closeChannel(channelId)]);
    return [...a, ...b];
  }
  forget(seatId) { this.terminal.forget(seatId); this.background.forget(seatId); }
  async shutdown() { await Promise.all([this.terminal.shutdown(), this.background.shutdown()]); }
}
