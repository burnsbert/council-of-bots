import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { release } from "node:os";
import { createRequire } from "node:module";
import { fail } from "./store.js";
import {
  TerminalScreen,
  CHECKPOINT_BYTES,
  RECENT_BYTES,
  checkGeometry,
} from "./channel-terminal-screen.js";
import { typedByHuman } from "./channel-terminal-wake.js";
import {
  observeProcess,
  stopTree,
  treeAbsent,
} from "./channel-terminal-process.js";

const require = createRequire(import.meta.url);
const select = `SELECT s.channelId,r.seatId,r.id AS launchId,r.pid,r.processStartedAt,r.processIdentity,r.processTty,
  r.actualCwd AS cwd,r.processStatus AS status,r.nativeSessionId,r.exitCode,r.exitedAt
  FROM channel_seat_runs r JOIN channel_seats s ON s.id=r.seatId`;
const unfinished = "('starting','running','closing','unknown')";
const reject = (status, code, message) => fail(status, message, { code });

export class ChannelTerminalHost extends EventEmitter {
  // Runs this host owns. The Claude background owner (channel-claude-background.js)
  // extends this host for its viewers and owns the runs with mode 'claude_bg'.
  modeSql(alias = "r") {
    return `COALESCE(${alias}.mode,'')<>'claude_bg'`;
  }
  // A Council restart ends Council terminals, so what was live is unknown until checked.
  startupSql() {
    return `UPDATE channel_seat_runs SET processStatus='unknown' WHERE processStatus IN ('running','starting','closing') AND ${this.modeSql("channel_seat_runs")}`;
  }
  constructor(channels) {
    super();
    this.channels = channels;
    this.screens = new Map();
    this.inputAllowed = () => false;
    this.stopping = false;
    const columns = channels
      .all("PRAGMA table_info(channel_seat_runs)")
      .map((row) => row.name);
    for (const [name, type] of Object.entries({
      pid: "INTEGER",
      processIdentity: "TEXT",
      processTty: "TEXT",
      processStatus: "TEXT",
      exitCode: "INTEGER",
      exitedAt: "INTEGER",
      mode: "TEXT",
    }))
      if (!columns.includes(name))
        channels.db.exec(
          `ALTER TABLE channel_seat_runs ADD COLUMN ${name} ${type}`,
        );
    channels.run(this.startupSql());
    this.onChannelEvent = (event) => {
      const type = event.type;
      if (type === "period.stopping" || type === "period.stopped")
        for (const run of this.screens.values())
          if (run.channelId === event.channelId) this.release(run, "stopped");
      // Let members finish their notes first. The committed cutoff also covers
      // Stop now, the deadline and launches that haven't claimed a seat yet.
      // Each host closes only its own launches, never an invited session.
      if (
        type === "period.stopped" ||
        type === "channel.ended" ||
        (type === "channel.archived" && event.payload.archived)
      )
        void this.closeChannel(event.channelId).catch((error) =>
          console.error("Could not close channel sessions", event.channelId, error.message),
        );
      if (type === "agent.left" || type === "seat.retired") {
        const id =
          event.payload.seat?.id ||
          this.channels.seats.seatId(event.payload.agentId);
        const run = this.get(event.channelId, id);
        if (run) {
          this.releaseSeat(id, "closed");
          queueMicrotask(() => {
            if (
              this.stopping ||
              !this.channels.get(
                "SELECT 1 FROM channels WHERE id=?",
                event.channelId,
              )
            )
              return;
            void this.close(event.channelId, id, run.launchId).catch(() => {});
          });
        }
      }
    };
    channels.on("event", this.onChannelEvent);
  }
  get(channelId, seatId) {
    return (
      this.channels.get(
        select +
          ` WHERE s.channelId=? AND r.seatId=? AND r.processStatus IS NOT NULL AND ${this.modeSql()} ORDER BY r.rowid DESC LIMIT 1`,
        channelId,
        seatId,
      ) ?? null
    );
  }
  owners(channelId) {
    return this.channels.all(
      select +
        ` WHERE r.processStatus IN ${unfinished} AND ${this.modeSql()}` +
        (channelId ? " AND s.channelId=?" : ""),
      ...(channelId ? [channelId] : []),
    );
  }
  browserSummary(channelId, seatId) {
    const record = this.get(channelId, seatId);
    if (!record) return null;
    const run = this.screens.get(seatId);
    return {
      launchId: record.launchId,
      status: record.status,
      available: !!run?.screen,
      outputSeq: run?.screen?.seq ?? 0,
    };
  }
  available(
    platform = process.platform,
    version = release(),
    arch = process.arch,
  ) {
    if (
      !["darwin", "linux", "win32"].includes(platform) ||
      !["x64", "arm64"].includes(arch)
    )
      return {
        available: false,
        reason: `Council has no terminal prebuild for ${platform}-${arch}. Use a manual invitation.`,
      };
    // The build floor is testable on macOS; ConPTY behavior still needs a Windows run.
    if (platform === "win32" && !(Number(version.split(".")[2]) >= 17763))
      return {
        available: false,
        reason:
          "Council terminals require Windows 10 version 1809 (build 17763) or later. Use a manual invitation.",
      };
    try {
      const nativeBinary = process.platform === "win32" ? "conpty.node" : "pty.node";
      require.resolve(`@lydell/node-pty-${process.platform}-${process.arch}/${nativeBinary}`);
      require("@lydell/node-pty");
      return { available: true };
    } catch {
      return {
        available: false,
        reason: `The terminal binary for ${platform}-${arch} is unavailable. Reinstall Council with optional dependencies or use a manual invitation.`,
      };
    }
  }
  start({ channelId, seatId, launchId, executable, argv, cwd, env }) {
    const c = this.channels;
    const checked = this.startChecks({ channelId, seatId, launchId, executable, argv, cwd, env });
    if (checked.prior) return checked.prior;
    const directory = checked.directory;
    const capability = this.available();
    if (!capability.available)
      reject(409, "terminal_unavailable", capability.reason);
    const pty = require("@lydell/node-pty");
    this.forget(seatId);
    const run = {
      channelId,
      seatId,
      launchId,
      viewers: new Map(),
      lease: null,
      queue: Promise.resolve(),
      pending: 0,
      exitCode: null,
    };
    run.screen = new TerminalScreen((frame) => this.broadcast(run, frame));
    c.run(
      "UPDATE channel_seat_runs SET actualCwd=?,processStatus='starting',processStartedAt=? WHERE id=?",
      directory,
      c.now(),
      launchId,
    );
    let child;
    try {
      child = pty.spawn(executable, argv, {
        cwd: directory,
        env,
        name: "xterm-256color",
        cols: 80,
        rows: 24,
      });
    } catch {
      run.screen.dispose();
      c.run(
        "UPDATE channel_seat_runs SET processStatus='exited',exitedAt=? WHERE id=?",
        c.now(),
        launchId,
      );
      fail(
        409,
        "Terminal program could not start. Check its profile and native installation.",
      );
    }
    return this.track(run, child);
  }
  // Shared by both owners: the run is reserved in this period, the seat can start,
  // nothing else is live for it, and the profile is resolved. Returns {prior} when
  // this launch already started, otherwise {directory}.
  startChecks({ channelId, seatId, launchId, executable, argv, cwd, env }) {
    const c = this.channels;
    const seat = c.seats.get(channelId, seatId);
    const prior = c.get(
      select + " WHERE s.channelId=? AND r.seatId=? AND r.id=?",
      channelId,
      seatId,
      launchId,
    );
    if (!prior) fail(409, "Reserve this terminal launch before starting");
    if (prior.status) return { prior };
    const ch = c.writable(channelId);
    if (
      this.stopping ||
      ch.stoppedAt ||
      ch.stoppingAt ||
      seat.retiredAt ||
      seat.hostKind === "invited"
    )
      reject(409, "not_working", "Seat cannot start a terminal");
    if (
      !c.get(
        "SELECT 1 FROM channel_seat_runs WHERE id=? AND periodId=?",
        launchId,
        c.periods.currentId(channelId),
      )
    )
      fail(409, "Launch belongs to a different work period");
    if (
      c.get(
        `SELECT 1 FROM channel_seat_runs WHERE seatId=? AND processStatus IN ${unfinished}`,
        seatId,
      )
    )
      fail(
        409,
        "Close or reconcile the previous terminal before starting another",
      );
    if (
      !isAbsolute(executable) ||
      !Array.isArray(argv) ||
      !argv.every((arg) => typeof arg === "string") ||
      !isAbsolute(cwd) ||
      !statSync(cwd).isDirectory() ||
      !env ||
      typeof env !== "object"
    )
      fail(400, "Expected a resolved terminal profile");
    return { directory: realpathSync(cwd) };
  }
  track(run, child) {
    const c = this.channels;
    const { channelId, seatId, launchId } = run;
    run.child = child;
    run.pid = child.pid;
    // When the Human last typed, for Council's wake-ups (channel-terminal-wake.js).
    run.lastInputAt = 0;
    this.screens.set(seatId, run);
    const observed = observeProcess(child.pid);
    run.start = observed?.start ?? null;
    run.tty = observed?.tty ?? null;
    c.run(
      "UPDATE channel_seat_runs SET pid=?,processIdentity=?,processTty=?,processStatus='running' WHERE id=?",
      child.pid,
      run.start,
      run.tty,
      launchId,
    );
    child.onData((data) => this.output(run, data));
    child.onExit(({ exitCode }) => {
      run.exitCode = exitCode;
      run.childEnded = true;
      if (
        run.finished &&
        !this.stopping &&
        this.channels.get(
          "SELECT 1 FROM channel_seat_runs WHERE id=?",
          launchId,
        )
      ) {
        c.run(
          "UPDATE channel_seat_runs SET exitCode=? WHERE id=?",
          exitCode,
          launchId,
        );
        return;
      }
      if (!run.closing)
        void run.queue.then(() => {
          if (run.closing || run.finished) return;
          const absent = this.absent(this.get(channelId, seatId));
          this.finish(run, absent ? "exited" : "unknown");
        });
    });
    return this.get(channelId, seatId);
  }
  confirm(channelId, seatId, launchId, nativeSessionId) {
    const r = this.get(channelId, seatId);
    if (r?.launchId !== launchId || r.status !== "running")
      fail(409, "Terminal launch is no longer current");
    if (
      nativeSessionId != null &&
      (typeof nativeSessionId !== "string" || nativeSessionId.length > 240)
    )
      fail(400, "Invalid platform session ID");
    this.channels.run(
      "UPDATE channel_seat_runs SET nativeSessionId=? WHERE id=?",
      nativeSessionId || null,
      launchId,
    );
    return this.get(channelId, seatId);
  }
  output(run, data) {
    if (run.finished || !run.screen) return;
    const bytes = Buffer.byteLength(data);
    run.pending += bytes;
    if (run.pending >= RECENT_BYTES && !run.paused) {
      run.child.pause();
      run.paused = true;
    }
    run.queue = run.queue
      .then(async () => {
        // Split on code-point boundaries even if a platform delivers one very large event.
        for (let i = 0; i < data.length;) {
          let end = Math.min(data.length, i + 8192);
          if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
          await run.screen.write(data.slice(i, end));
          i = end;
        }
      })
      .catch(() => {
        if (!run.closing)
          void this.close(run.channelId, run.seatId, run.launchId);
      })
      .finally(() => {
        run.pending -= bytes;
        if (run.paused && run.pending < RECENT_BYTES / 2 && !run.childEnded) {
          run.child.resume();
          run.paused = false;
        }
      });
  }
  send(viewer, frame) {
    if (viewer.res.destroyed || viewer.res.writableEnded) return;
    const line = JSON.stringify(frame) + "\n";
    if (viewer.res.writableLength + Buffer.byteLength(line) > CHECKPOINT_BYTES + RECENT_BYTES) {
      viewer.res.destroy();
      return;
    }
    viewer.res.write(line);
  }
  broadcast(run, frame) {
    for (const viewer of run.viewers.values()) this.send(viewer, frame);
  }
  leaseFrames(run, reason) {
    for (const [id, v] of run.viewers)
      this.send(v, {
        type: "lease",
        writer: run.lease?.attachmentId === id,
        held: !!run.lease,
        reason,
      });
  }
  releaseSeat(seatId, reason) {
    const run = this.screens.get(seatId);
    if (run) this.release(run, reason);
  }
  release(run, reason) {
    if (run.lease) {
      run.lease = null;
      this.leaseFrames(run, reason);
    }
  }
  attach(channelId, seatId, res) {
    const seat = this.channels.seats.get(channelId, seatId);
    if (seat.hostKind === "invited")
      reject(404, "not_owned", "Invited sessions have no Council terminal");
    const run = this.screens.get(seatId);
    if (!run?.screen || run.channelId !== channelId)
      reject(404, "no_terminal", "No retained terminal screen");
    const record = this.get(channelId, seatId);
    const frames = run.screen.frames(),
      attachmentId = randomUUID(),
      viewer = { attachmentId, res };
    res.writeHead(200, {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    });
    run.viewers.set(attachmentId, viewer);
    const timer = setInterval(() => this.send(viewer, { type: "ping" }), 15000);
    timer.unref();
    res.once("close", () => {
      clearInterval(timer);
      run.viewers.delete(attachmentId);
      if (run.lease?.attachmentId === attachmentId)
        this.release(run, "disconnect");
    });
    this.send(viewer, {
      type: "attached",
      attachmentId,
      launchId: run.launchId,
      status: record.status,
    });
    for (const frame of frames) this.send(viewer, frame);
    this.send(viewer, { type: "lease", writer: false, held: !!run.lease });
    if (run.finished) {
      this.send(viewer, {
        type: "exit",
        status: record.status,
        exitCode: record.exitCode,
      });
      res.end();
    }
  }
  async action(channelId, seatId, action, body) {
    const seat = this.channels.seats.get(channelId, seatId);
    if (seat.hostKind === "invited")
      reject(404, "not_owned", "Invited sessions have no Council terminal");
    if (action === "close") return this.close(channelId, seatId, body.launchId);
    const run = this.screens.get(seatId);
    if (!run || run.channelId !== channelId)
      reject(404, "no_terminal", "Terminal is unavailable");
    const viewer = run.viewers.get(body.attachmentId);
    if (!viewer || viewer.res.destroyed || viewer.res.writableEnded)
      reject(409, "lease_stale", "Terminal attachment is no longer connected");
    if (action === "detach") {
      if (run.lease?.attachmentId === body.attachmentId)
        this.release(run, "detach");
      run.viewers.delete(body.attachmentId);
      viewer.res.end();
      return { ok: true };
    }
    const ch = this.channels.channel(channelId);
    if (run.finished || run.closing || run.childEnded)
      reject(409, "exited", "The terminal has closed");
    if (
      ch.endedAt ||
      ch.archived ||
      ch.stoppingAt ||
      ch.stoppedAt ||
      seat.retiredAt ||
      !this.inputAllowed(channelId, seatId, run.launchId)
    )
      reject(
        409,
        "not_working",
        "Terminal input is unavailable for this seat in the current period",
      );
    if (action === "claim") {
      if (
        run.lease &&
        run.lease.attachmentId !== body.attachmentId &&
        body.takeover !== true
      )
        reject(409, "lease_held", "Another viewer has typing control");
      const reason = run.lease ? "takeover" : undefined;
      run.lease = {
        attachmentId: body.attachmentId,
        id: randomUUID(),
        order: 1,
      };
      this.leaseFrames(run, reason);
      return { leaseId: run.lease.id, nextOrder: 1 };
    }
    if (
      !run.lease ||
      run.lease.id !== body.leaseId ||
      run.lease.attachmentId !== body.attachmentId
    )
      reject(409, "lease_stale", "Typing control changed");
    if (body.order !== run.lease.order)
      reject(409, "order_mismatch", "Terminal action is out of order");
    if (action === "input") {
      if (typeof body.data !== "string")
        fail(400, "Terminal input must be text");
      if (Buffer.byteLength(body.data) > 16384)
        reject(413, "too_large", "Terminal input exceeds 16 KiB");
      if (typedByHuman(body.data)) run.lastInputAt = Date.now();
      if (process.env.COUNCIL_WAKE_DEBUG) console.error(`[input] ${typedByHuman(body.data) ? "typed" : "report"} ${JSON.stringify(body.data).slice(0, 80)}`);
      run.child.write(body.data);
    } else if (action === "resize") {
      checkGeometry(body.cols, body.rows);
      run.child.resize(body.cols, body.rows);
      run.queue = run.queue.then(() => run.screen.resize(body.cols, body.rows));
    } else fail(404, "Unknown terminal operation");
    return { nextOrder: ++run.lease.order };
  }
  absent(record) {
    const unjoined = !!record && !this.channels.get("SELECT agentId FROM channel_seat_runs WHERE id=?", record.launchId)?.agentId;
    return treeAbsent(record, { unjoined });
  }
  reconcile(channelId, seatId) {
    const record = this.get(channelId, seatId);
    if (record?.status === "unknown" && this.absent(record)) {
      const run = this.screens.get(seatId);
      if (run) this.finish(run, "exited");
      else this.recordExit(record, "exited", null);
    }
    return this.get(channelId, seatId);
  }
  recordExit(run, status, code) {
    const at = this.channels.now();
    this.channels.run(
      "UPDATE channel_seat_runs SET processStatus=?,exitCode=?,exitedAt=? WHERE id=?",
      status,
      code,
      status === "exited" ? at : null,
      run.launchId,
    );
    this.emit("exit", {
      channelId: run.channelId,
      seatId: run.seatId,
      launchId: run.launchId,
      code,
      at,
      status,
    });
  }
  finish(run, status) {
    this.release(run, "exited");
    run.finished = true;
    this.recordExit(run, status, run.exitCode);
    this.broadcast(run, { type: "exit", status, exitCode: run.exitCode });
    for (const viewer of run.viewers.values()) viewer.res.end();
    const closed = [...this.screens.values()].filter(
      (r) => r.finished && r.screen,
    );
    if (closed.length > 8) {
      closed[0].screen.dispose();
      closed[0].screen = null;
    }
  }
  async close(channelId, seatId, launchId) {
    const record = this.get(channelId, seatId);
    if (!record || record.launchId !== launchId)
      reject(409, "exited", "Terminal launch is no longer current");
    if (record.status === "exited") return record;
    const run = this.screens.get(seatId);
    if (!run || (run.finished && !run.start))
      return this.reconcile(channelId, seatId);
    if (run.finished && this.absent(record))
      return this.reconcile(channelId, seatId);
    if (run.closing) return run.closing;
    this.release(run, "closed");
    this.channels.run(
      "UPDATE channel_seat_runs SET processStatus='closing' WHERE id=?",
      launchId,
    );
    run.closing = (async () => {
      const gone = await stopTree(run);
      await run.queue;
      this.finish(run, gone ? "exited" : "unknown");
      return this.get(channelId, seatId);
    })();
    try {
      return await run.closing;
    } finally {
      run.closing = null;
    }
  }
  async closeChannel(channelId) {
    return Promise.all(
      this.owners(channelId).map((r) =>
        this.close(channelId, r.seatId, r.launchId),
      ),
    );
  }
  forget(seatId) {
    const run = this.screens.get(seatId);
    if (run) {
      run.screen?.dispose();
      this.screens.delete(seatId);
    }
  }
  async shutdown() {
    this.stopping = true;
    this.channels.off("event", this.onChannelEvent);
    await Promise.all(
      this.owners().map((r) => this.close(r.channelId, r.seatId, r.launchId)),
    );
    for (const seatId of this.screens.keys()) this.forget(seatId);
  }
}
