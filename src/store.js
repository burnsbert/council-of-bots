import { DatabaseSync } from "node:sqlite";
import { randomUUID, randomBytes } from "node:crypto";
import {
  mkdirSync,
  lstatSync,
  existsSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  rmdirSync,
  rmSync,
} from "node:fs";
import { join, dirname, resolve, relative, isAbsolute } from "node:path";
import { EventEmitter } from "node:events";
import { humanAddress, readSettings } from "./settings.js";
import { conversationNames } from "./name-lists.js";
import { fileUrl } from "./config.js";
import { ReadReceipts } from "./read-receipts.js";
import {
  parsePersona,
  resolveTemperament,
  agentPersonaInstructions,
} from "./persona.js";

export const DEFAULT_ROUND_BUDGET = 5;
export const MAX_ROUND_BUDGET = 50;
export const MAX_AGENTS_PER_ROOM = 6;

export const secret = () => randomBytes(32).toString("hex");
// An ended or archived conversation takes no new messages, teammates or rounds.
export const roomReadOnly = (room) => !!room.archived || room.endedAt != null;
export function fail(status, message, details) {
  const e = new Error(message);
  e.status = status;
  e.details = details;
  throw e;
}
export function string(value, field, max = 200) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    fail(400, `${field} must be nonempty text, at most ${max} characters`);
  return value.trim();
}
export function artifactPath(value) {
  const path = string(value, "path", 240);
  if (
    !/^[a-z0-9_./-]+$/.test(path) ||
    path
      .split("/")
      .some(
        (p) =>
          !p ||
          p === "." ||
          p === ".." ||
          p.endsWith(".") ||
          /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(p),
      )
  )
    fail(
      400,
      "Use a lowercase relative path with letters, digits, dot, dash or underscore; no traversal or device names",
    );
  return path;
}
const names = [
  "Alex",
  "Bailey",
  "Charlie",
  "Drew",
  "Elliot",
  "Frank",
  "Grace",
  "Harper",
  "Iris",
  "Jamie",
  "Kai",
  "Lucy",
  "Morgan",
  "Noah",
  "Olive",
  "Parker",
  "Quinn",
  "Riley",
  "Sam",
  "Taylor",
  "Uma",
  "Violet",
  "Wren",
  "Zoe",
];
export class Store extends EventEmitter {
  constructor(root, options = {}) {
    super();
    this.setMaxListeners(0);
    this.root = root;
    this.now = options.now || Date.now;
    this.random = options.random || Math.random;
    this.stickMs = options.stickMs ?? 120000;
    this.presenceMs = options.presenceMs ?? 60000;
    this.leaseMs = options.leaseMs ?? 300000;
    this.maxAgents = options.maxAgents ?? MAX_AGENTS_PER_ROOM;
    mkdirSync(root, { recursive: true });
    const dbPath =
      !existsSync(join(root, "council.sqlite")) &&
      existsSync(join(root, "converso.sqlite"))
        ? join(root, "converso.sqlite")
        : join(root, "council.sqlite");
    this.db = new DatabaseSync(dbPath);
    try {
      this.db.exec(
        "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;",
      );
      const version = this.db.prepare("PRAGMA user_version").get().user_version;
      if (version > 6)
        throw new Error("Database is newer than this Council of Bots version");
      if (version === 1) {
        this.db.exec(`
          PRAGMA foreign_keys=OFF;
          BEGIN IMMEDIATE;
          CREATE TABLE members_v2(id TEXT PRIMARY KEY,roomId TEXT NOT NULL REFERENCES rooms(id),name TEXT NOT NULL COLLATE NOCASE,engine TEXT NOT NULL,model TEXT NOT NULL,secret TEXT NOT NULL UNIQUE,joinedAt INTEGER NOT NULL,lastSeen INTEGER NOT NULL,leftAt INTEGER);
          INSERT INTO members_v2 SELECT * FROM members;
          DROP TABLE members;
          ALTER TABLE members_v2 RENAME TO members;
          PRAGMA user_version=2;
          COMMIT;
          PRAGMA foreign_keys=ON;
        `);
      }
      // Keep the legacy souls table name so existing databases remain compatible.
      this.db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,title TEXT NOT NULL,purpose TEXT NOT NULL,createdAt INTEGER NOT NULL,archived INTEGER NOT NULL DEFAULT 0,roundBudget INTEGER NOT NULL DEFAULT ${DEFAULT_ROUND_BUDGET},maxPrepMinutes INTEGER NOT NULL DEFAULT 3,endedAt INTEGER);
        CREATE TABLE IF NOT EXISTS members(id TEXT PRIMARY KEY,roomId TEXT NOT NULL REFERENCES rooms(id),name TEXT NOT NULL COLLATE NOCASE,engine TEXT NOT NULL,model TEXT NOT NULL,secret TEXT NOT NULL UNIQUE,joinedAt INTEGER NOT NULL,lastSeen INTEGER NOT NULL,leftAt INTEGER);
        CREATE INDEX IF NOT EXISTS members_room ON members(roomId);
        CREATE UNIQUE INDEX IF NOT EXISTS members_active_name ON members(roomId,name) WHERE leftAt IS NULL;
        CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT,roomId TEXT NOT NULL REFERENCES rooms(id),type TEXT NOT NULL,payload TEXT NOT NULL,createdAt INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS events_room ON events(roomId,id);
        CREATE TABLE IF NOT EXISTS sticks(roomId TEXT PRIMARY KEY REFERENCES rooms(id),memberId TEXT NOT NULL REFERENCES members(id),token TEXT NOT NULL,expiresAt INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS leases(roomId TEXT NOT NULL REFERENCES rooms(id),path TEXT NOT NULL,memberId TEXT NOT NULL REFERENCES members(id),token TEXT NOT NULL,expiresAt INTEGER NOT NULL,PRIMARY KEY(roomId,path));
        CREATE TABLE IF NOT EXISTS artifacts(roomId TEXT NOT NULL REFERENCES rooms(id),path TEXT NOT NULL,content BLOB,version INTEGER NOT NULL,mime TEXT NOT NULL,updatedBy TEXT NOT NULL,updatedAt INTEGER NOT NULL,PRIMARY KEY(roomId,path));
        CREATE TABLE IF NOT EXISTS attachments(roomId TEXT NOT NULL REFERENCES rooms(id),path TEXT NOT NULL,name TEXT NOT NULL,kind TEXT NOT NULL,PRIMARY KEY(roomId,path));
        CREATE TABLE IF NOT EXISTS requests(memberId TEXT NOT NULL,key TEXT NOT NULL,result TEXT NOT NULL,PRIMARY KEY(memberId,key));
        CREATE TABLE IF NOT EXISTS souls(memberId TEXT PRIMARY KEY REFERENCES members(id),filename TEXT NOT NULL,content TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS member_temperaments(memberId TEXT PRIMARY KEY REFERENCES members(id),data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS participants(id TEXT PRIMARY KEY REFERENCES members(id),roomId TEXT NOT NULL REFERENCES rooms(id),data TEXT NOT NULL);
        COMMIT;
      `);
      const roomCols = this.all("PRAGMA table_info(rooms)").map((c) => c.name);
      this.receipts = new ReadReceipts(this, {
        eventTable: "events",
        readerTable: "members",
        isHuman: (e) => e.type === "message" && e.payload.author.engine === "Human",
        visible: () => true,
        publish: (e, payload) => this.event(e.roomId, "message.seen", payload),
      });
      const migrations = [];
      if (!roomCols.includes("roundBudget"))
        migrations.push(
          `ALTER TABLE rooms ADD COLUMN roundBudget INTEGER NOT NULL DEFAULT ${DEFAULT_ROUND_BUDGET};`,
        );
      if (!roomCols.includes("maxPrepMinutes"))
        migrations.push(
          "ALTER TABLE rooms ADD COLUMN maxPrepMinutes INTEGER NOT NULL DEFAULT 3;",
        );
      // Archiving used to be how a conversation ended, so every archived one is ended too.
      if (!roomCols.includes("endedAt"))
        migrations.push(
          "ALTER TABLE rooms ADD COLUMN endedAt INTEGER;",
          "UPDATE rooms SET endedAt=COALESCE((SELECT MAX(createdAt) FROM events e WHERE e.roomId=rooms.id),createdAt) WHERE archived=1;",
        );
      // A conversation's project folder came later; older ones have none.
      if (!roomCols.includes("projectPath"))
        migrations.push("ALTER TABLE rooms ADD COLUMN projectPath TEXT NOT NULL DEFAULT '';");
      if (migrations.length || version < 6) {
        this.db.exec(`
          BEGIN IMMEDIATE;
          ${migrations.join("\n")}
          PRAGMA user_version=6;
          COMMIT;
        `);
      }
      this.tx(() => {
        for (const m of this.all("SELECT * FROM members WHERE leftAt IS NULL"))
          this.leave(m.id, "server restarted");
        this.db.exec("DELETE FROM sticks; DELETE FROM leases;");
      });
      // Materialize tombstones before active files so replaced file/dir paths never collide.
      for (const a of this.all(
        "SELECT * FROM artifacts ORDER BY CASE WHEN content IS NULL THEN 0 ELSE 1 END, path",
      )) {
        try {
          this.materialize(a);
        } catch (e) {
          process.stderr.write(
            `Council of Bots startup materialization warning (${a.roomId}/${a.path}): ${e.message}\n`,
          );
        }
      }
    } catch (e) {
      try {
        this.db.close();
      } catch {}
      throw e;
    }
  }
  get(sql, ...args) {
    return this.db.prepare(sql).get(...args);
  }
  all(sql, ...args) {
    return this.db.prepare(sql).all(...args);
  }
  run(sql, ...args) {
    return this.db.prepare(sql).run(...args);
  }
  tx(fn) {
    if (this.pending) return fn();
    let result, events;
    let begun = false;
    try {
      this.db.exec("BEGIN IMMEDIATE");
      begun = true;
      this.pending = [];
      result = fn();
      this.db.exec("COMMIT");
      begun = false;
      events = this.pending;
    } catch (e) {
      if (begun) {
        try {
          this.db.exec("ROLLBACK");
        } catch {}
      }
      throw e;
    } finally {
      this.pending = null;
    }
    this.dispatch(events);
    return result;
  }
  dispatch(events) {
    this.eventQueue ||= [];
    this.eventQueue.push(...events);
    if (this.dispatching) return;
    this.dispatching = true;
    try {
      while (this.eventQueue.length)
        this.emit("event", this.eventQueue.shift());
    } finally {
      this.dispatching = false;
    }
  }
  event(roomId, type, payload) {
    const createdAt = this.now();
    const { lastInsertRowid } = this.run(
      "INSERT INTO events(roomId,type,payload,createdAt) VALUES(?,?,?,?)",
      roomId,
      type,
      JSON.stringify(payload),
      createdAt,
    );
    const e = { id: Number(lastInsertRowid), roomId, type, payload, createdAt };
    if (this.pending) this.pending.push(e);
    else this.dispatch([e]);
    return e;
  }
  room(id) {
    return (
      this.get("SELECT * FROM rooms WHERE id=?", id) ||
      fail(404, "Room not found")
    );
  }
  roomDir(id) {
    this.room(id);
    return join(this.root, "rooms", id);
  }
  // With contents off, a search matches only titles and initial briefs.
  list(query = "", { contents = true } = {}) {
    if (typeof query !== "string" || query.length > 200)
      fail(400, "Search must be at most 200 characters");
    query = query.trim();
    return this.all(
      `SELECT r.*, (SELECT COUNT(*) FROM members m WHERE m.roomId=r.id AND m.leftAt IS NULL) AS activeCount, COALESCE((SELECT MAX(createdAt) FROM events e WHERE e.roomId=r.id),r.createdAt) AS activityAt FROM rooms r
       WHERE ? = '' OR instr(lower(r.title), lower(?)) > 0 OR instr(lower(r.purpose), lower(?)) > 0
       OR (? AND EXISTS (SELECT 1 FROM events e WHERE e.roomId=r.id AND e.type='message' AND instr(lower(json_extract(e.payload,'$.text')), lower(?)) > 0))
       ORDER BY activityAt DESC, r.id`,
      query,
      query,
      query,
      contents ? 1 : 0,
      query,
    );
  }
  deleteRoom(roomId) {
    this.sweep();
    this.room(roomId);
    if (
      this.get(
        "SELECT id FROM members WHERE roomId=? AND leftAt IS NULL",
        roomId,
      )
    )
      fail(
        409,
        "End this conversation and wait for connected agents to leave before deleting it",
      );
    const memberIds = this.all(
      "SELECT id FROM members WHERE roomId=?",
      roomId,
    ).map((m) => m.id);
    const base = resolve(this.root, "rooms"),
      source = resolve(base, roomId);
    const rel = relative(base, source);
    if (
      !rel ||
      rel.startsWith("..") ||
      isAbsolute(rel) ||
      dirname(source) !== base
    )
      fail(400, "Invalid conversation directory");
    for (const path of [resolve(this.root), base, source])
      if (existsSync(path) && lstatSync(path).isSymbolicLink())
        fail(400, "Conversation directories must not be symlinks");
    // Move only the validated managed directory. Restore it if SQL rolls back.
    const staged = resolve(base, `.deleted-${randomUUID()}`);
    const moved = existsSync(source);
    if (moved) renameSync(source, staged);
    try {
      this.tx(() => {
        for (const table of ["requests", "souls", "member_temperaments"])
          this.run(
            `DELETE FROM ${table} WHERE memberId IN (SELECT id FROM members WHERE roomId=?)`,
            roomId,
          );
        for (const table of [
          "sticks",
          "leases",
          "participants",
          "attachments",
          "artifacts",
          "events",
          "members",
        ])
          this.run(`DELETE FROM ${table} WHERE roomId=?`, roomId);
        this.run("DELETE FROM rooms WHERE id=?", roomId);
      });
    } catch (e) {
      if (moved) renameSync(staged, source);
      throw e;
    }
    let cleanupPending = false;
    if (moved) {
      try {
        rmSync(staged, { recursive: true, force: true });
      } catch {
        cleanupPending = true;
      }
    }
    this.emit("room.deleted", { roomId, memberIds });
    return { ok: true, cleanupPending };
  }
  create(input) {
    const id = randomUUID();
    const maxPrepMinutes = input.maxPrepMinutes ?? 3;
    if (
      !Number.isInteger(maxPrepMinutes) ||
      maxPrepMinutes < 1 ||
      maxPrepMinutes > 30
    )
      fail(400, "maxPrepMinutes must be an integer between 1 and 30");
    const attachments = input.attachments ?? [];
    if (!Array.isArray(attachments) || attachments.length > 20)
      fail(400, "Attach up to 20 files");
    const files = attachments.map((a) => this.attachmentInput(a));
    if (files.reduce((sum, a) => sum + a.bytes.length, 0) > 10 * 1024 * 1024)
      fail(413, "Attachments exceed 10 MiB total");
    const title = string(input.title, "title", 120);
    const purpose =
      input.purpose === undefined ||
      input.purpose === null ||
      (typeof input.purpose === "string" && !input.purpose.trim())
        ? "Share ideas, ask for help, and collaborate."
        : string(input.purpose, "purpose", 2000);
    // Optional: the project its agents are told about. They may read it, not change it.
    const projectPath = input.projectPath == null || (typeof input.projectPath === "string" && !input.projectPath.trim()) ? "" : string(input.projectPath, "projectPath", 2000);
    if (projectPath && !isAbsolute(projectPath)) fail(400, "Project directory must be an absolute path");
    const roundBudget =
      input.roundBudget === undefined
        ? DEFAULT_ROUND_BUDGET
        : input.roundBudget;
    if (
      !Number.isInteger(roundBudget) ||
      roundBudget < 1 ||
      roundBudget > MAX_ROUND_BUDGET
    )
      fail(
        400,
        `roundBudget must be an integer between 1 and ${MAX_ROUND_BUDGET}`,
      );
    return this.tx(() => {
      this.run(
        "INSERT INTO rooms(id,title,purpose,createdAt,archived,roundBudget,maxPrepMinutes,projectPath) VALUES(?,?,?,?,0,?,?,?)",
        id,
        title,
        purpose,
        this.now(),
        roundBudget,
        maxPrepMinutes,
        projectPath,
      );
      mkdirSync(join(this.roomDir(id), "artifacts"), { recursive: true });
      mkdirSync(join(this.roomDir(id), "files"), { recursive: true, mode: 0o700 });
      this.event(id, "room.created", { title, purpose, roundBudget });
      for (const file of files) this.addAttachment(id, file);
      return this.snapshot(id);
    });
  }
  publicMember(m) {
    const { secret: _, ...publicFields } = m;
    const persona =
      this.get("SELECT filename FROM souls WHERE memberId=?", m.id) || null;
    const style = this.get(
      "SELECT data FROM member_temperaments WHERE memberId=?",
      m.id,
    );
    return {
      ...publicFields,
      persona,
      soul: persona, // Compatibility for existing API clients.
      temperament: style ? JSON.parse(style.data) : null,
    };
  }
  join(roomId, input) {
    input = { ...input, persona: input.persona ?? input.soul };
    this.sweep();
    const engine = string(input.engine, "engine", 80),
      model = string(input.model, "model", 120);
    let persona = null;
    if (input.persona) {
      try {
        persona = parsePersona(input.persona.content, input.persona.filename);
      } catch (e) {
        fail(400, e.message);
      }
    }
    const temperament = resolveTemperament(
      input.temperament === "" || input.temperament == null
        ? persona?.temperament
        : input.temperament,
    );
    let requestedName = persona?.name || input.name;
    if (requestedName) {
      requestedName = string(requestedName, "name", 40);
      if (!/^\p{L}[\p{L}\p{M}'-]*$/u.test(requestedName))
        fail(400, "Name must be a first name using letters");
    }
    return this.tx(() => {
      if (roomReadOnly(this.room(roomId)))
        fail(409, "Conversation has ended; reopen it before joining");
      const active = this.all(
        "SELECT name FROM members WHERE roomId=? AND leftAt IS NULL",
        roomId,
      );
      if (active.length >= this.maxAgents)
        fail(
          409,
          `This conversation already has the maximum of ${this.maxAgents} active agents; stop or wait for one to leave before adding another`,
        );
      let name = requestedName;
      if (!name) {
        const activeLower = new Set(
          active.map((m) => m.name.normalize("NFKC").toLowerCase()),
        );
        const available = names.filter(
          (n) => !activeLower.has(n.normalize("NFKC").toLowerCase()),
        );
        // The name lists Settings picked for this platform come first: the next
        // free name, or a random free one if Settings says so.
        const listed = conversationNames(this.root, engine).filter(
          (n) => !activeLower.has(n.normalize("NFKC").toLowerCase()),
        );
        name =
          (readSettings(this.root).randomizeNames === true
            ? listed[Math.floor(this.random() * listed.length)]
            : listed[0]) ||
          available[Math.floor(Math.random() * available.length)] ||
          `Alex${randomUUID()
            .replaceAll("-", "")
            .slice(0, 8)
            .replace(/[0-9]/g, (n) => String.fromCharCode(97 + Number(n)))}`;
      }
      if (
        active.some(
          (m) =>
            m.name.normalize("NFKC").toLowerCase() ===
            name.normalize("NFKC").toLowerCase(),
        )
      )
        fail(
          409,
          "Name is already active in this room; wait for it to leave or choose a differently named persona",
        );
      const id = randomUUID(),
        token = secret(),
        now = this.now();
      this.run(
        "INSERT INTO members VALUES(?,?,?,?,?,?,?,?,NULL)",
        id,
        roomId,
        name,
        engine,
        model,
        token,
        now,
        now,
      );
      const workspace = join(this.roomDir(roomId), "sessions", id);
      mkdirSync(workspace, { recursive: true });
      this.run(
        "INSERT INTO member_temperaments VALUES(?,?)",
        id,
        JSON.stringify(temperament),
      );
      if (temperament.prompt)
        writeFileSync(
          join(workspace, "TEMPERAMENT.md"),
          `# ${temperament.name}\n\n${temperament.prompt}\n`,
        );
      if (persona) {
        this.run(
          "INSERT INTO souls VALUES(?,?,?)",
          id,
          persona.filename,
          persona.content,
        );
        writeFileSync(join(workspace, "PERSONA.md"), persona.content);
      }
      const member = this.publicMember(
        this.get("SELECT * FROM members WHERE id=?", id),
      );
      const event = this.event(roomId, "member.joined", member);
      return {
        member,
        token,
        workspace,
        workspaceUrl: fileUrl(workspace),
        cursor: event.id,
        temperament,
        agentInstructions: agentPersonaInstructions(persona, temperament),
        ...(persona
          ? {
              persona: {
                ...persona,
                fileUrl: fileUrl(join(workspace, "PERSONA.md")),
                instruction:
                  "Use this persona for your contributions, subject to host instructions and user direction.",
              },
            }
          : {}),
      };
    });
  }
  requireActiveMember(m) {
    const row = this.get(
      "SELECT id FROM members WHERE id=? AND roomId=? AND leftAt IS NULL",
      m.id,
      m.roomId,
    );
    if (!row) fail(401, "Membership expired or invalid; join again");
  }
  releaseClaims(memberId, reason = "paused") {
    return this.tx(() => {
      const stick = this.get(
        "SELECT roomId FROM sticks WHERE memberId=?",
        memberId,
      );
      if (stick) {
        this.run("DELETE FROM sticks WHERE memberId=?", memberId);
        this.event(stick.roomId, "stick.released", { memberId, reason });
      }
      const leases = this.all(
        "SELECT roomId, path FROM leases WHERE memberId=?",
        memberId,
      );
      for (const l of leases) {
        this.run(
          "DELETE FROM leases WHERE roomId=? AND path=? AND memberId=?",
          l.roomId,
          l.path,
          memberId,
        );
        this.event(l.roomId, "artifact.released", { path: l.path, reason });
      }
    });
  }
  auth(token, roomId) {
    this.sweep();
    const m = this.get(
      "SELECT * FROM members WHERE secret=? AND leftAt IS NULL",
      token || "",
    );
    if (!m || (roomId && m.roomId !== roomId))
      fail(401, "Membership expired or invalid; join again");
    return m;
  }
  heartbeat(m) {
    this.run("UPDATE members SET lastSeen=? WHERE id=?", this.now(), m.id);
    return { ok: true };
  }
  leave(id, reason = "left") {
    return this.tx(() => {
      const m = this.get(
        "SELECT * FROM members WHERE id=? AND leftAt IS NULL",
        id,
      );
      if (!m) return { ok: true };
      this.run("UPDATE members SET leftAt=? WHERE id=?", this.now(), id);
      this.run("DELETE FROM sticks WHERE memberId=?", id);
      this.run("DELETE FROM leases WHERE memberId=?", id);
      this.event(m.roomId, "member.left", { id, name: m.name, reason });
      return { ok: true };
    });
  }
  sweep() {
    const now = this.now();
    if (
      !this.get(
        "SELECT 1 FROM members WHERE leftAt IS NULL AND lastSeen<=? LIMIT 1",
        now - this.presenceMs,
      ) &&
      !this.get("SELECT 1 FROM sticks WHERE expiresAt<=? LIMIT 1", now) &&
      !this.get("SELECT 1 FROM leases WHERE expiresAt<=? LIMIT 1", now)
    )
      return;
    this.tx(() => {
      const t = this.now();
      for (const m of this.all(
        "SELECT id FROM members WHERE leftAt IS NULL AND lastSeen<=?",
        t - this.presenceMs,
      ))
        this.leave(m.id, "connection timed out");
      for (const s of this.all("SELECT * FROM sticks WHERE expiresAt<=?", t)) {
        this.run("DELETE FROM sticks WHERE roomId=?", s.roomId);
        this.event(s.roomId, "stick.released", {
          memberId: s.memberId,
          reason: "expired",
        });
      }
      for (const l of this.all("SELECT * FROM leases WHERE expiresAt<=?", t)) {
        this.run(
          "DELETE FROM leases WHERE roomId=? AND path=?",
          l.roomId,
          l.path,
        );
        this.event(l.roomId, "artifact.released", {
          path: l.path,
          reason: "expired",
        });
      }
    });
  }
  claim(m) {
    return this.tx(() => {
      this.requireActiveMember(m);
      this.discussion?.requireTurn(m);
      const held = this.get("SELECT * FROM sticks WHERE roomId=?", m.roomId);
      if (held)
        fail(409, "Talking stick is held", {
          memberId: held.memberId,
          expiresAt: held.expiresAt,
        });
      const stick = {
        memberId: m.id,
        token: secret(),
        expiresAt: this.now() + this.stickMs,
      };
      this.run(
        "INSERT INTO sticks VALUES(?,?,?,?)",
        m.roomId,
        m.id,
        stick.token,
        stick.expiresAt,
      );
      this.event(m.roomId, "stick.claimed", {
        memberId: m.id,
        expiresAt: stick.expiresAt,
      });
      return stick;
    });
  }
  checkStick(m, token) {
    const held = this.get("SELECT * FROM sticks WHERE roomId=?", m.roomId);
    if (
      !held ||
      held.memberId !== m.id ||
      held.token !== token ||
      held.expiresAt <= this.now()
    )
      fail(409, "A current talking-stick token is required");
  }
  release(m, token, reason = "released") {
    return this.tx(() => {
      this.requireActiveMember(m);
      this.checkStick(m, token);
      this.run("DELETE FROM sticks WHERE roomId=?", m.roomId);
      this.event(m.roomId, "stick.released", { memberId: m.id, reason });
      return { ok: true };
    });
  }
  speak(m, input) {
    const text = string(input.text, "text", 65536),
      key = string(input.requestId, "requestId", 100);
    return this.tx(() => {
      this.requireActiveMember(m);
      const previous = this.get(
        "SELECT result FROM requests WHERE memberId=? AND key=?",
        m.id,
        key,
      );
      if (previous) return JSON.parse(previous.result);
      this.discussion?.requireTurn(m);
      this.checkStick(m, input.token);
      const summary = this.discussion?.get(m.roomId).summary;
      const result = this.event(m.roomId, "message", {
        author: { id: m.id, name: m.name, engine: m.engine, model: m.model },
        text,
        ...(summary?.status === "pending" && summary.memberId === m.id
          ? { kind: "summary", summaryId: summary.id }
          : {}),
      });
      this.run("DELETE FROM sticks WHERE roomId=?", m.roomId);
      this.event(m.roomId, "stick.released", {
        memberId: m.id,
        reason: "message sent",
      });
      this.run(
        "INSERT INTO requests VALUES(?,?,?)",
        m.id,
        key,
        JSON.stringify(result),
      );
      return result;
    });
  }
  human(roomId, text) {
    return this.tx(() => {
      if (roomReadOnly(this.room(roomId)))
        fail(409, "Conversation has ended; reopen it before sending messages");
      return this.event(roomId, "message", {
        author: { name: "You", engine: "Human", model: "" },
        text: string(text, "text", 65536),
      });
    });
  }
  markSeen(member, events) {
    this.tx(() => {
      const current = this.get("SELECT * FROM members WHERE id=? AND roomId=?", member.id, member.roomId);
      this.receipts.mark(current, events.filter((e) => e.roomId === member.roomId));
    });
  }
  history(roomId, after = 0, limit = 200) {
    this.room(roomId);
    if (!Number.isSafeInteger(after) || after < 0)
      fail(400, "Invalid event cursor");
    const safeLimit =
      Number.isSafeInteger(limit) && limit >= 1 ? Math.min(limit, 200) : 200;
    const rows = this.all(
      "SELECT * FROM events WHERE roomId=? AND id>? ORDER BY id LIMIT ?",
      roomId,
      after,
      safeLimit + 1,
    );
    const events = rows
      .slice(0, safeLimit)
      .map((r) => ({ ...r, payload: JSON.parse(r.payload) }));
    return {
      events: this.receipts.decorate(events),
      cursor: events.at(-1)?.id ?? after,
      hasMore: rows.length > safeLimit,
    };
  }
  snapshot(roomId) {
    this.sweep();
    const room = this.room(roomId),
      folder = this.roomDir(roomId);
    return {
      room,
      ...humanAddress(this.root),
      maxAgents: this.maxAgents,
      folder,
      folderUrl: fileUrl(folder),
      attachments: this.all(
        "SELECT a.*,f.version,f.mime,length(f.content) AS size FROM attachments a JOIN artifacts f USING(roomId,path) WHERE a.roomId=? AND f.content IS NOT NULL ORDER BY f.updatedAt,a.rowid",
        roomId,
      ).map((a) => ({
        ...a,
        fileUrl: fileUrl(this.safeTarget(roomId, a.path)),
      })),
      members: this.all(
        "SELECT * FROM members WHERE roomId=? ORDER BY joinedAt",
        roomId,
      ).map((m) => this.publicMember(m)),
      stick:
        this.get(
          "SELECT memberId,expiresAt FROM sticks WHERE roomId=?",
          roomId,
        ) || null,
      leases: this.all(
        "SELECT path,memberId,expiresAt FROM leases WHERE roomId=?",
        roomId,
      ),
      artifacts: this.all(
        "SELECT path,version,mime,length(content) AS size,updatedBy,updatedAt FROM artifacts WHERE roomId=? AND content IS NOT NULL ORDER BY path",
        roomId,
      ),
      cursor: this.get(
        "SELECT COALESCE(MAX(id),0) AS id FROM events WHERE roomId=?",
        roomId,
      ).id,
    };
  }
  // Renames only the title; the initial brief and history stay as they were.
  rename(roomId, title) {
    this.room(roomId);
    title = string(title, "title", 120);
    this.run("UPDATE rooms SET title=? WHERE id=?", title, roomId);
    return this.room(roomId);
  }
  // active -> ended -> archived. Ending stops the conversation; archiving only
  // hides an ended one from the list; reopening makes it active again.
  end(roomId) {
    this.sweep();
    const room = this.room(roomId);
    if (room.endedAt != null) return { ok: true };
    return this.tx(() => {
      if (this.get("SELECT id FROM members WHERE roomId=? AND leftAt IS NULL", roomId))
        fail(409, "Wait for participants to leave before ending");
      const endedAt = this.now();
      this.run("UPDATE rooms SET endedAt=? WHERE id=?", endedAt, roomId);
      this.event(roomId, "room.updated", { ended: true, endedAt });
      return { ok: true };
    });
  }
  // Checked without side effects so a refused request never stops anything first.
  archivable(roomId, archived) {
    const room = this.room(roomId);
    if (archived && room.endedAt == null) fail(409, "End the conversation before archiving it");
    return room;
  }
  archive(roomId, archived) {
    const room = this.archivable(roomId, archived);
    if (!!room.archived === !!archived) return { ok: true };
    return this.tx(() => {
      this.run("UPDATE rooms SET archived=? WHERE id=?", archived ? 1 : 0, roomId);
      this.event(roomId, "room.updated", { archived: !!archived });
      return { ok: true };
    });
  }
  reopen(roomId) {
    const room = this.room(roomId);
    if (!roomReadOnly(room)) return { ok: true };
    return this.tx(() => {
      this.run("UPDATE rooms SET endedAt=NULL,archived=0 WHERE id=?", roomId);
      this.event(roomId, "room.updated", { ended: false, archived: false });
      return { ok: true };
    });
  }
  claimArtifact(m, path) {
    path = artifactPath(path);
    return this.tx(() => {
      this.requireActiveMember(m);
      const held = this.get(
        "SELECT * FROM leases WHERE roomId=? AND path=?",
        m.roomId,
        path,
      );
      if (held)
        fail(409, "Artifact is claimed", {
          memberId: held.memberId,
          expiresAt: held.expiresAt,
        });
      const lease = {
        path,
        token: secret(),
        expiresAt: this.now() + this.leaseMs,
        version:
          this.get(
            "SELECT version FROM artifacts WHERE roomId=? AND path=?",
            m.roomId,
            path,
          )?.version ?? 0,
      };
      this.run(
        "INSERT INTO leases VALUES(?,?,?,?,?)",
        m.roomId,
        path,
        m.id,
        lease.token,
        lease.expiresAt,
      );
      this.event(m.roomId, "artifact.claimed", {
        path,
        memberId: m.id,
        expiresAt: lease.expiresAt,
      });
      return lease;
    });
  }
  attachmentInput(input) {
    if (!input || typeof input !== "object") fail(400, "Invalid attachment");
    const name = string(input.name, "attachment name", 240);
    if (typeof input.content !== "string")
      fail(400, "Attachment content must be base64");
    if (input.content.length > Math.ceil((10 * 1024 * 1024) / 3) * 4)
      fail(413, "Attachment exceeds 10 MiB");
    const bytes = Buffer.from(input.content, "base64");
    if (bytes.toString("base64") !== input.content)
      fail(400, "Attachment content must be base64");
    if (bytes.length > 10 * 1024 * 1024) fail(413, "Attachment exceeds 10 MiB");
    return {
      name,
      bytes,
      mime: string(input.mime || "application/octet-stream", "mime", 120),
    };
  }
  addAttachment(
    roomId,
    { name, bytes, mime },
    memberId = "human",
    kind = "upload",
  ) {
    this.room(roomId);
    const filename =
      name
        .toLowerCase()
        .replace(/[^a-z0-9._-]/g, "_")
        .slice(-120)
        .replace(/\.+$/, "") || "file";
    const path = `attachments/${randomUUID()}-${filename}`;
    this.safeTarget(roomId, path);
    const result = this.tx(() => {
      this.run(
        "INSERT INTO artifacts VALUES(?,?,?,?,?,?,?)",
        roomId,
        path,
        bytes,
        1,
        mime,
        memberId,
        this.now(),
      );
      this.run(
        "INSERT INTO attachments VALUES(?,?,?,?)",
        roomId,
        path,
        name,
        kind,
      );
      this.event(roomId, "attachment.added", { path, name, kind, memberId });
      return {
        path,
        name,
        kind,
        fileUrl: fileUrl(this.safeTarget(roomId, path)),
      };
    });
    try {
      this.materialize(this.readArtifact(roomId, path));
    } catch (e) {
      result.materializationWarning = e.message;
    }
    return result;
  }
  checkLease(m, path, token) {
    const l = this.get(
      "SELECT * FROM leases WHERE roomId=? AND path=?",
      m.roomId,
      path,
    );
    if (
      !l ||
      l.memberId !== m.id ||
      l.token !== token ||
      l.expiresAt <= this.now()
    )
      fail(409, "A current artifact lease is required");
    return l;
  }
  lease(m, input, renew) {
    const path = artifactPath(input.path);
    return this.tx(() => {
      this.requireActiveMember(m);
      this.checkLease(m, path, input.token);
      const expiresAt = renew ? this.now() + this.leaseMs : null;
      if (renew)
        this.run(
          "UPDATE leases SET expiresAt=? WHERE roomId=? AND path=?",
          expiresAt,
          m.roomId,
          path,
        );
      else
        this.run(
          "DELETE FROM leases WHERE roomId=? AND path=?",
          m.roomId,
          path,
        );
      this.event(
        m.roomId,
        renew ? "artifact.renewed" : "artifact.released",
        renew ? { path, expiresAt } : { path },
      );
      return { ok: true, expiresAt };
    });
  }
  readArtifact(roomId, path) {
    this.room(roomId);
    path = artifactPath(path);
    return (
      this.get(
        "SELECT * FROM artifacts WHERE roomId=? AND path=? AND content IS NOT NULL",
        roomId,
        path,
      ) || fail(404, "Artifact not found")
    );
  }
  publish(m, input, deleting = false) {
    const path = artifactPath(input.path);
    let bytes = null;
    if (!deleting) {
      if (typeof input.content !== "string") fail(400, "content is required");
      if (input.encoding && !["utf8", "base64"].includes(input.encoding))
        fail(400, "encoding must be utf8 or base64");
      bytes = Buffer.from(
        input.content,
        input.encoding === "base64" ? "base64" : "utf8",
      );
      if (bytes.length > 10 * 1024 * 1024) fail(413, "Artifact exceeds 10 MiB");
    }
    this.safeTarget(m.roomId, path);
    const result = this.tx(() => {
      this.requireActiveMember(m);
      this.checkLease(m, path, input.token);
      if (!deleting) {
        const collision = this.all(
          "SELECT path FROM artifacts WHERE roomId=? AND content IS NOT NULL",
          m.roomId,
        ).find(
          (a) =>
            a.path !== path &&
            (a.path.startsWith(path + "/") || path.startsWith(a.path + "/")),
        );
        if (collision)
          fail(409, "Artifact conflicts with an existing file/directory", {
            path: collision.path,
          });
      }
      const old = this.get(
        "SELECT version FROM artifacts WHERE roomId=? AND path=?",
        m.roomId,
        path,
      );
      if (input.version !== (old?.version ?? 0))
        fail(409, "Artifact version changed", { version: old?.version ?? 0 });
      const version = (old?.version ?? 0) + 1,
        now = this.now();
      const mime = deleting
        ? "application/octet-stream"
        : string(input.mime || "text/plain", "mime", 120);
      this.run(
        "INSERT INTO artifacts VALUES(?,?,?,?,?,?,?) ON CONFLICT(roomId,path) DO UPDATE SET content=excluded.content,version=excluded.version,mime=excluded.mime,updatedBy=excluded.updatedBy,updatedAt=excluded.updatedAt",
        m.roomId,
        path,
        bytes,
        version,
        mime,
        m.id,
        now,
      );
      this.run("DELETE FROM leases WHERE roomId=? AND path=?", m.roomId, path);
      this.event(
        m.roomId,
        deleting ? "artifact.deleted" : "artifact.published",
        { path, version, memberId: m.id },
      );
      return { path, version, deleted: deleting };
    });
    try {
      this.materialize(
        this.get(
          "SELECT * FROM artifacts WHERE roomId=? AND path=?",
          m.roomId,
          path,
        ),
      );
    } catch (e) {
      result.materializationWarning = `Saved in database; disk copy failed: ${e.message}`;
    }
    return result;
  }
  safeTarget(roomId, path) {
    const base = join(this.root, "rooms", roomId, "artifacts");
    const segments = ["rooms", roomId, "artifacts", ...path.split("/")];
    let current = this.root;
    if (lstatSync(current).isSymbolicLink())
      fail(400, "Data root must not be a symlink");
    for (const segment of segments) {
      current = join(current, segment);
      let stat;
      try {
        stat = lstatSync(current);
      } catch (e) {
        if (e.code === "ENOENT" || e.code === "ENOTDIR") continue;
        throw e;
      }
      if (stat.isSymbolicLink())
        fail(400, "Symlinks are not allowed in managed artifact paths");
    }
    return join(base, ...path.split("/"));
  }
  pruneEmptyDirs(dir, stopAt) {
    let current = dir;
    while (current !== stopAt && current.startsWith(stopAt)) {
      try {
        rmdirSync(current);
      } catch {
        break;
      }
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  materialize(a) {
    const base = join(this.root, "rooms", a.roomId, "artifacts");
    const target = this.safeTarget(a.roomId, a.path);
    let existing = null;
    try {
      existing = lstatSync(target);
    } catch (e) {
      if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e;
    }
    if (a.content === null) {
      if (existing?.isFile()) {
        unlinkSync(target);
        this.pruneEmptyDirs(dirname(target), base);
      }
      return;
    }
    if (existing?.isDirectory()) {
      rmdirSync(target);
    }
    mkdirSync(dirname(target), { recursive: true });
    const temp = join(dirname(target), `.council-${randomUUID()}.tmp`);
    writeFileSync(temp, a.content, { flag: "wx" });
    try {
      renameSync(temp, target);
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
    }
  }
  close() {
    this.db.close();
  }
}
