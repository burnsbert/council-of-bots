import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";

// Own the process group/tree. Never invoke a command shell for user input.
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
export const stripAnsi = (text) => String(text ?? "").replace(ANSI_RE, "");

function waitRace(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
export class JsonProcess extends EventEmitter {
  constructor(command, args, options = {}) {
    super();
    const { parseJson = true, jsonrpc = false, ...spawnOptions } = options;
    this.jsonrpc = jsonrpc;
    this.pending = new Map();
    this.sequence = 0;
    this.stderr = "";
    this.closed = false;
    this.failed = false;
    this.spawnError = null;
    this.child = spawn(command, args, {
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
      ...spawnOptions,
    });
    this.exit = new Promise((resolve) => {
      this.child.once("close", (code) => {
        this.closed = true;
        const detail = stripAnsi(this.stderr.slice(-2000)).trim();
        this.failure(
          this.lastError ||
            new Error(
              detail
                ? `Agent process exited (${code}). ${detail}`
                : `Agent process exited (${code}).`,
            ),
        );
        resolve(code);
      });
    });
    this.child.on("error", (e) => {
      this.spawnError ||= e;
      this.failure(e);
    });
    this.child.stdin.on("error", (e) => this.failure(e));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (s) => {
      this.stderr = (this.stderr + s).slice(-8000);
    });
    this.child.stdout.setEncoding("utf8");
    if (parseJson) {
      let buffer = "";
      this.child.stdout.on("data", (s) => {
        if (this.closed || this.failed) return;
        buffer += s;
        let i;
        while ((i = buffer.indexOf("\n")) !== -1) {
          if (i > 4 * 1024 * 1024) {
            buffer = "";
            this.failure(new Error("Agent output exceeded the protocol limit"));
            void this.stop();
            return;
          }
          const line = buffer.slice(0, i).trim();
          buffer = buffer.slice(i + 1);
          if (!line) continue;
          let data;
          try {
            data = JSON.parse(line);
          } catch {
            continue;
          }
          if (!data || typeof data !== "object") continue;
          const p = this.pending.get(data.id);
          if (p && !data.method) {
            this.pending.delete(data.id);
            if (data.error) {
              const message =
                typeof data.error === "string"
                  ? data.error
                  : data.error.message || JSON.stringify(data.error);
              p.reject(new Error(message));
            } else p.resolve(data.result);
          } else this.emit("message", data);
        }
        if (buffer.length > 4 * 1024 * 1024) {
          buffer = "";
          this.failure(new Error("Agent output exceeded the protocol limit"));
          void this.stop();
        }
      });
    }
  }
  failure(error) {
    this.lastError ||= error;
    for (const p of this.pending.values()) p.reject(this.lastError);
    this.pending.clear();
    if (this.failed) return;
    this.failed = true;
    this.emit("failure", this.lastError);
  }
  send(data) {
    if (this.closed || this.lastError || !this.child.stdin?.writable)
      throw this.lastError || new Error("Agent stopped");
    this.child.stdin.write(JSON.stringify(data) + "\n");
  }
  request(method, params = {}, timeout = 30000) {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeout);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      try {
        this.send({
          ...(this.jsonrpc ? { jsonrpc: "2.0" } : {}),
          id,
          method,
          params,
        });
      } catch (e) {
        const entry = this.pending.get(id);
        this.pending.delete(id);
        entry?.reject(e);
      }
    });
  }
  waitFor(predicate, timeout = 30000, signal) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        this.off("message", onMessage);
        this.off("failure", onFailure);
        signal?.removeEventListener("abort", onAbort);
      };
      const onMessage = (m) => {
        if (!settled && predicate(m)) {
          settled = true;
          cleanup();
          resolve(m);
        }
      };
      const onFailure = (e) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(e);
      };
      const onAbort = () =>
        onFailure(
          signal?.reason instanceof Error
            ? signal.reason
            : new Error("Agent wait cancelled"),
        );
      const timer = setTimeout(
        () => onFailure(new Error("Agent response timed out")),
        timeout,
      );
      this.on("message", onMessage);
      this.on("failure", onFailure);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
      else if (this.lastError) onFailure(this.lastError);
    });
  }
  async stop() {
    if (this.stopping) return this.stopping;
    this.stopping = (async () => {
      if (this.closed) return;
      const pid = this.child.pid;
      if (!pid) return;
      // Kill while the owned parent is still alive so Windows can find its descendants.
      if (process.platform === "win32") {
        await new Promise((resolve) => {
          const killer = spawn(
            "taskkill.exe",
            ["/PID", String(pid), "/T", "/F"],
            { windowsHide: true, stdio: "ignore" },
          );
          killer.once("error", resolve);
          killer.once("close", resolve);
        });
      } else {
        try {
          process.kill(-pid, "SIGTERM");
        } catch {}
      }
      await waitRace(this.exit, 1500);
      if (!this.closed) {
        try {
          process.platform === "win32"
            ? this.child.kill("SIGKILL")
            : process.kill(-pid, "SIGKILL");
        } catch {}
        await waitRace(this.exit, 1500);
      }
    })();
    return this.stopping;
  }
}

export async function capture(
  command,
  args,
  options = {},
  timeout = 20000,
  acceptFailure = false,
) {
  const p = new JsonProcess(command, args, { ...options, parseJson: false });
  p.child.stdin?.end();
  let output = "";
  let timedOut = false;
  p.child.stdout.on("data", (s) => {
    output = (output + s).slice(-1024 * 1024);
  });
  const timer = setTimeout(() => {
    timedOut = true;
    void p.stop();
  }, timeout);
  try {
    const code = await p.exit;
    if (timedOut) throw new Error(`Command timed out after ${timeout}ms`);
    if (p.spawnError && !acceptFailure) throw p.spawnError;
    if (code !== 0 && !acceptFailure)
      throw new Error(
        stripAnsi(p.stderr).trim() ||
          p.lastError?.message ||
          `Command exited (${code})`,
      );
    return output.trim();
  } finally {
    clearTimeout(timer);
  }
}
