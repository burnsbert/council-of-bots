import { constants } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const timestamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/;
const bytesPerSample = 1024 * 1024;
const maxSessions = 32, maxProjects = 512, maxBoundaries = 1024;

// A provider index is a hint. Never follow redirects out of its own tree,
// open devices or pipes, or pick a session by date or working directory.
async function regular(home, file) {
  const rel = relative(home, file);
  if (!rel || isAbsolute(rel) || rel.split(sep).includes("..")) return null;
  const info = await lstat(file, { bigint: true });
  if (!info.isFile() || info.nlink !== 1n) return null;
  if (relative(await realpath(home), await realpath(file)) !== rel) return null;
  return info;
}

async function codexPath(home, id) {
  const index = join(home, "state_5.sqlite");
  if (!await regular(home, index)) return null;
  const db = new DatabaseSync(index, { readOnly: true });
  let file;
  try {
    db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0");
    file = db.prepare("SELECT rollout_path FROM threads WHERE id=?").get(id)?.rollout_path;
  } finally {
    db.close();
  }
  if (typeof file !== "string" || !isAbsolute(file)) return null;
  // Windows Rust paths can carry the extended-length drive prefix.
  if (process.platform === "win32") file = file.replace(/^\\\\\?\\(?=[a-z]:\\)/i, "");
  const rel = relative(join(home, "sessions"), file);
  if (isAbsolute(rel) || rel.split(sep).includes("..") || rel.includes(":")) return null;
  const name = basename(file);
  return /^rollout-[a-zA-Z0-9._-]+\.jsonl$/.test(name) && name.endsWith("-" + id + ".jsonl") ? resolve(file) : null;
}

async function claudePath(home, id) {
  const root = join(home, "projects");
  if (!(await lstat(root)).isDirectory()) return null;
  let count = 0, match = null;
  for await (const entry of await opendir(root)) {
    if (++count > maxProjects) return null;
    if (!entry.isDirectory()) continue;
    const file = join(root, entry.name, id + ".jsonl");
    try {
      if (!await regular(home, file) || match) return null;
      match = file;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return match;
}

// A single Codex compacted item can span many megabytes of replacement
// history. Project only the envelope and immediate payload fields into a
// bounded JSON skeleton, skipping string bodies and nested collections.
// No transcript line or partial message is cached between reads.
const fields = new Set(["type", "subtype", "sessionId", "uuid", "isSidechain",
  "timestamp", "payload", "id", "window_id", "message"]);
const tags = new Set(["session_meta", "compacted", "user", "assistant", "system", "compact_boundary"]);
const values = new Set(["type", "subtype", "sessionId", "uuid", "timestamp", "id", "window_id"]);
const quote = 34, backslash = 92, openBrace = 123, openBracket = 91, closeBrace = 125, closeBracket = 93;

class Envelope {
  skeleton = "";
  stack = "";
  key = "";
  quoted = false;
  escaped = false;
  word = "";
  invalid = false;

  push(byte) {
    if (this.invalid) return;
    if (this.skeleton.length > 4096 || this.stack.length > 128) {
      this.invalid = true;
      return;
    }
    const visible = this.stack.length <= 2;
    if (this.quoted) {
      if (this.escaped) { this.escaped = false; return; }
      if (byte === backslash) { this.escaped = true; this.word = null; return; }
      if (byte !== quote) {
        if (this.word != null) this.word = this.word.length < 40 && byte >= 45 && byte <= 122
          ? this.word + String.fromCharCode(byte) : null;
        return;
      }
      this.quoted = false;
      if (!visible) return;
      const word = this.word || "";
      if (!this.skeleton.endsWith(":")) this.key = fields.has(word) ? word : "";
      const keep = fields.has(word) || tags.has(word) || uuid.test(word) || timestamp.test(word);
      this.skeleton += keep ? '"' + word + '"' : '""';
      return;
    }
    if (byte === quote) {
      this.quoted = true;
      this.word = visible && (!this.skeleton.endsWith(":") || values.has(this.key)) ? "" : null;
    } else if (byte === openBrace || byte === openBracket) {
      if (visible) this.skeleton += String.fromCharCode(byte);
      this.stack += byte === openBrace ? "}" : "]";
    } else if (byte === closeBrace || byte === closeBracket) {
      if (this.stack.charCodeAt(this.stack.length - 1) !== byte) this.invalid = true;
      this.stack = this.stack.slice(0, -1);
      if (this.stack.length <= 2) this.skeleton += String.fromCharCode(byte);
    } else if (visible && byte > 32) {
      const char = String.fromCharCode(byte);
      if (!",:truefalsenull0123456789E.+-".includes(char)) this.invalid = true;
      else this.skeleton += char;
    }
  }

  finish() {
    if (this.invalid || this.stack || this.quoted || !this.skeleton) return null;
    try { return JSON.parse(this.skeleton); } catch { return null; }
  }
}

function record(state, row, engine, id) {
  if (!row) return;
  if (engine === "codex") {
    // The session header identifies the thread. Copied fork histories that
    // contain a different session header are ambiguous. Ignore event_msg
    // companions, which can describe the same checkpoint a second time.
    if (!state.verified && row.type !== "session_meta") state.ambiguous = true;
    if (row.type === "session_meta") {
      if (row.payload?.id !== id) state.ambiguous = true;
      else state.verified = true;
    } else if (row.type === "compacted" && state.verified && typeof row.payload?.message === "string") {
      if (uuid.test(row.payload.window_id)) state.seen.add(row.payload.window_id);
      else if (timestamp.test(row.timestamp)) state.seen.add(row.timestamp);
    }
  } else if (row.sessionId === id && !row.isSidechain &&
      ["assistant", "user", "system"].includes(row.type)) {
    state.verified = true;
    if (row.type === "system" && row.subtype === "compact_boundary" && uuid.test(row.uuid))
      state.seen.add(row.uuid);
  }
}

// Only pass exact native session IDs from Council-hosted runs. The JSONL
// formats are provider implementation details. Unsupported storage, partial
// scans and missing identity return null, distinct from zero checkpoints.
export class RotationCompactions {
  #homes;
  #states = new Map();
  #pending = new Map();

  constructor({ userHome = homedir(), env = process.env } = {}) {
    this.#homes = {
      codex: env.CODEX_HOME || join(userHome, ".codex"),
      claude: env.CLAUDE_CONFIG_DIR || join(userHome, ".claude"),
    };
  }

  async sample(run) {
    const { engine, sessionName: id } = run || {};
    if (typeof id !== "string" || !uuid.test(id) || !["codex", "claude"].includes(engine)) return null;
    const key = engine + ":" + id;
    if (this.#pending.has(key)) return this.#pending.get(key);
    if (this.#pending.size >= 4) return null;
    const pending = this.#scan(key, engine, id).catch(() => {
      this.#states.delete(key);
      return null;
    }).finally(() => this.#pending.delete(key));
    this.#pending.set(key, pending);
    return pending;
  }

  async #scan(key, engine, id) {
    const home = this.#homes[engine];
    if (!isAbsolute(home) || !(await lstat(home)).isDirectory()) return null;
    let state = this.#states.get(key);
    // Recheck the provider index. Cache Claude's more expensive directory
    // search briefly, but validate the file and its real path on every read.
    const now = Date.now();
    const cached = engine === "claude" && state && now < state.recheck;
    const path = cached ? state.path : await (engine === "codex" ? codexPath : claudePath)(home, id);
    if (!path) return null;
    const expected = await regular(home, path);
    if (!expected) return null;
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const info = await file.stat({ bigint: true });
      if (!info.isFile() || expected.dev !== info.dev || expected.ino !== info.ino || info.nlink !== 1n) return null;
      const size = Number(info.size);
      if (!Number.isSafeInteger(size)) return null;
      if (!state || state.path !== path || state.ino !== info.ino || state.dev !== info.dev || size < state.offset ||
          (size === state.offset && state.modified !== info.mtimeNs)) {
        state = { path, dev: info.dev, ino: info.ino, offset: 0, row: new Envelope(), seen: new Set() };
      }
      if (!cached) state.recheck = now + 60000;
      state.modified = info.mtimeNs;
      const bytes = Buffer.allocUnsafe(Math.min(bytesPerSample, size - state.offset));
      if (bytes.length) {
        const { bytesRead } = await file.read(bytes, 0, bytes.length, state.offset);
        for (let i = 0; i < bytesRead; i++) {
          if (bytes[i] !== 10) state.row.push(bytes[i]);
          else {
            record(state, state.row.finish(), engine, id);
            state.row = new Envelope();
            if (state.ambiguous || state.seen.size > maxBoundaries) {
              this.#states.delete(key);
              return null;
            }
          }
        }
        state.offset += bytesRead;
      }
      this.#states.delete(key);
      this.#states.set(key, state);
      if (this.#states.size > maxSessions) this.#states.delete(this.#states.keys().next().value);
      return state.verified && state.offset === size ? state.seen.size : null;
    } finally {
      await file.close();
    }
  }
}
