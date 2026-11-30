import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const knownIdentityValue = (value) =>
  typeof value === "string" &&
  value.trim() &&
  !/^(unknown|unspecified|not reported|n\/a)$/i.test(value.trim()) &&
  value.length <= 200 &&
  !/[\x00-\x1f]/.test(value)
    ? value.trim()
    : "";
const dirs = (path) => {
  try {
    return readdirSync(path, { withFileTypes: true }).slice(0, 512);
  } catch {
    return [];
  }
};
const json = (value) => {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};
function records(path) {
  try {
    // Bounded reads, no scans of message content for model-like strings.
    if (statSync(path).size > 8 * 1024 * 1024) return [];
    const text = readFileSync(path, "utf8");
    const whole = json(text);
    return whole ? [whole] : text.split("\n").map(json).filter(Boolean);
  } catch {
    return [];
  }
}
function database(path, read) {
  if (!existsSync(path)) return {};
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=50");
    return read(db) || {};
  } catch {
    return {};
  } finally {
    db?.close();
  }
}
// Antigravity stores generation metadata as protobuf. Read only the verified
// model fields (1.19 and 1.21), never prompts, tool output or arbitrary strings.
function protobufField(bytes, wanted) {
  if (!bytes || bytes.length > 8 * 1024 * 1024) return null;
  let i = 0;
  const varint = () => {
    let n = 0,
      shift = 0;
    for (let k = 0; k < 8; k++) {
      if (i >= bytes.length) throw new Error("Truncated protobuf");
      const b = bytes[i++];
      n += (b & 127) * 2 ** shift;
      if (!(b & 128)) return n;
      shift += 7;
    }
    throw new Error("Oversized protobuf integer");
  };
  while (i < bytes.length) {
    const key = varint(),
      field = Math.floor(key / 8),
      wire = key % 8;
    if (!field) return null;
    if (wire === 0) varint();
    else if (wire === 1) i += 8;
    else if (wire === 5) i += 4;
    else if (wire === 2) {
      const size = varint();
      if (size < 0 || i + size > bytes.length) return null;
      const value = bytes.subarray(i, i + size);
      i += size;
      if (field === wanted) return value;
    } else return null;
  }
  return null;
}

export class SessionIdentityResolver {
  constructor({
    userHome = homedir(),
    env = process.env,
    now = Date.now,
  } = {}) {
    Object.assign(this, { userHome, env, now });
    this.cache = new Map();
  }
  resolve(engine, sessionId) {
    const platform = String(engine)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
    if (
      !uuid.test(sessionId || "") &&
      !(
        /^opencode/.test(platform) && /^ses_[a-zA-Z0-9]+$/.test(sessionId || "")
      )
    )
      return {};
    const key = `${platform}:${sessionId}`,
      cached = this.cache.get(key);
    if (cached && this.now() - cached.at < 15000) return cached.value;
    let value = {};
    try {
      value = this.read(platform, sessionId);
    } catch {
      /* Host versions may change schemas. */
    }
    value = {
      model: knownIdentityValue(value?.model),
      effort: knownIdentityValue(value?.effort),
    };
    if (value.effort.length > 100) value.effort = "";
    if (this.cache.size > 1024) this.cache.clear();
    this.cache.set(key, { at: this.now(), value });
    return value;
  }
  read(platform, id) {
    const root = this.userHome,
      env = this.env;
    if (platform === "codex") {
      const home = env.CODEX_HOME || join(root, ".codex");
      for (const file of dirs(home)
        .filter((e) => /^state_\d+\.sqlite$/.test(e.name))
        .sort((a, b) =>
          b.name.localeCompare(a.name, undefined, { numeric: true }),
        )) {
        const identity = database(join(home, file.name), (db) =>
          db
            .prepare(
              "SELECT model,reasoning_effort AS effort FROM threads WHERE id=?",
            )
            .get(id),
        );
        if (identity.model) return identity;
      }
    } else if (platform === "antigravity" || platform === "agy") {
      return database(
        join(root, ".gemini", "antigravity-cli", "conversations", `${id}.db`),
        (db) => {
          for (const row of db
            .prepare("SELECT data FROM gen_metadata ORDER BY idx DESC LIMIT 8")
            .all()) {
            const metadata = protobufField(Buffer.from(row.data), 1);
            const model = protobufField(metadata, 19)?.toString("utf8");
            const label = protobufField(metadata, 21)?.toString("utf8") || "";
            if (model)
              return {
                model,
                effort:
                  label
                    .match(/\((low|medium|high|xhigh|max|ultra)\)$/i)?.[1]
                    .toLowerCase() || "",
              };
          }
        },
      );
    } else if (["claude", "claudecode"].includes(platform)) {
      const home = env.CLAUDE_CONFIG_DIR || join(root, ".claude");
      for (const project of dirs(join(home, "projects")).filter((e) =>
        e.isDirectory(),
      )) {
        const rows = records(
          join(home, "projects", project.name, `${id}.jsonl`),
        );
        const latest = rows
          .reverse()
          .find(
            (r) =>
              r.sessionId === id &&
              r.type === "assistant" &&
              knownIdentityValue(r.message?.model),
          );
        if (latest)
          return {
            model: latest.message.model,
            effort: latest.effort || latest.reasoningEffort,
          };
      }
    } else if (["gemini", "geminicli"].includes(platform)) {
      const home = join(root, ".gemini", "tmp");
      for (const project of dirs(home).filter((e) => e.isDirectory())) {
        const chats = join(home, project.name, "chats");
        for (const file of dirs(chats).filter(
          (e) =>
            e.isFile() &&
            e.name.includes(id.slice(0, 8)) &&
            /\.jsonl?$/.test(e.name),
        )) {
          const rows = records(join(chats, file.name));
          if (rows[0]?.sessionId !== id) continue;
          const messages = rows[0].messages || rows;
          const latest = [...messages]
            .reverse()
            .find((r) => r.type === "gemini" && knownIdentityValue(r.model));
          if (latest) return { model: latest.model };
        }
      }
    } else if (
      ["copilot", "githubcopilot", "githubcopilotcli"].includes(platform)
    ) {
      const rows = records(
        join(
          env.COPILOT_HOME || join(root, ".copilot"),
          "session-state",
          id,
          "events.jsonl",
        ),
      );
      let identity = {};
      for (const event of rows) {
        if (event.agentId) continue; // A subagent's model is not the parent model.
        if (
          ["session.start", "session.resume", "session.model_change"].includes(
            event.type,
          )
        ) {
          const data = event.data || {};
          if (data.sessionId && data.sessionId !== id) return {};
          const model = data.newModel || data.selectedModel;
          if (model) identity = { model, effort: data.reasoningEffort || "" };
        }
      }
      return identity;
    } else if (/^opencode(?:v?[12])?$/.test(platform)) {
      const home = join(
        env.XDG_DATA_HOME || join(root, ".local", "share"),
        "opencode",
      );
      return database(join(home, "opencode.db"), (db) => {
        const tables = db
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all()
          .map((r) => r.name);
        if (tables.includes("session_v2")) {
          const model = json(
            db.prepare("SELECT model FROM session_v2 WHERE id=?").get(id)
              ?.model,
          );
          if (model?.id)
            return {
              model: model.providerID
                ? `${model.providerID}/${model.id}`
                : model.id,
              effort: /^(none|minimal|low|medium|high|xhigh|max|ultra)$/i.test(
                model.variant || "",
              )
                ? model.variant
                : "",
            };
        }
        if (tables.includes("message")) {
          const rows = db
            .prepare(
              "SELECT data FROM message WHERE session_id=? ORDER BY time_created DESC LIMIT 20",
            )
            .all(id);
          for (const row of rows) {
            const data = json(row.data);
            if (data?.role === "assistant" && data.modelID)
              return {
                model: data.providerID
                  ? `${data.providerID}/${data.modelID}`
                  : data.modelID,
                effort:
                  /^(none|minimal|low|medium|high|xhigh|max|ultra)$/i.test(
                    data.variant || "",
                  )
                    ? data.variant
                    : "",
              };
          }
        }
      });
    }
    return {};
  }
}

export function identityRequest(agent) {
  const fields = ["model", "effort"].filter(
    (key) => !knownIdentityValue(agent[key]),
  );
  if (!fields.length) return undefined;
  return {
    fields,
    endpoint: `/api/channels/${agent.channelId}/identity`,
    instruction:
      "Report your actual current model and thinking/reasoning level using POST to this endpoint with your member token. Inspect your own runtime/session metadata, selected model or session-scoped configuration first. Supply sessionName as your exact platform session ID when available. This applies to Codex, Claude Code, Antigravity, Gemini CLI, Cursor, Grok Build, OpenCode, Copilot, Vibe and other hosts. Do not substitute a global default, another session, or a guess. Use 'not exposed' only if the runtime does not expose the setting; update identity when the model or thinking level changes.",
  };
}
