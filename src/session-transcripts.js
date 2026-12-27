// Where an earlier member session's full conversation is saved on this computer,
// so a fresh session for the same seat can search it with ordinary text tools.
// Council only points at the file: it never copies, parses or edits it.
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";

const safeId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const maxProjects = 2000, maxCodexFiles = 50000;

const file = (path) => { try { const info = lstatSync(path); return info.isFile() ? path : null; } catch { return null; } };
const inside = (root, path) => { const rel = relative(root, path); return !!rel && !isAbsolute(rel) && !rel.split(sep).includes(".."); };
const entries = (dir) => { try { return readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

function claudeTranscript(home, id) {
  const root = join(home, "projects");
  for (const project of entries(root).slice(0, maxProjects)) {
    if (!project.isDirectory()) continue;
    const found = file(join(root, project.name, id + ".jsonl"));
    if (found) return found;
  }
  return null;
}

function codexTranscript(home, id) {
  const sessions = join(home, "sessions");
  const wanted = (name) => /^rollout-[A-Za-z0-9._-]+\.jsonl$/.test(name) && name.endsWith("-" + id + ".jsonl");
  // Codex's own thread index names the file. Fall back to a bounded walk of its sessions folder.
  for (const index of entries(home).filter((e) => /^state_\d+\.sqlite$/.test(e.name)).map((e) => e.name).sort().reverse()) {
    let path = null;
    try {
      const db = new DatabaseSync(join(home, index), { readOnly: true });
      try { path = db.prepare("SELECT rollout_path FROM threads WHERE id=?").get(id)?.rollout_path ?? null; } finally { db.close(); }
    } catch { /* Codex may change its index; the walk below still finds the file. */ }
    if (typeof path === "string" && isAbsolute(path) && inside(sessions, path) && wanted(basename(path)) && file(path)) return path;
  }
  let seen = 0;
  const walk = (dir, depth) => {
    for (const entry of entries(dir).sort((a, b) => b.name.localeCompare(a.name))) {
      if (++seen > maxCodexFiles) return null;
      const path = join(dir, entry.name);
      if (entry.isDirectory() && depth < 4) { const found = walk(path, depth + 1); if (found) return found; }
      else if (entry.isFile() && wanted(entry.name)) return path;
    }
    return null;
  };
  return existsSync(sessions) ? walk(sessions, 0) : null;
}

const READERS = {
  claude: {
    format: "Claude Code JSONL: one JSON record per line. Conversation turns have type \"user\" or \"assistant\"; their text is in .message.content (a string, or a list of parts with .text). Tool calls and results are parts of those messages.",
    commands: (f) => [
      `wc -l ${f}`,
      `grep -n -i 'KEYWORD' ${f} | cut -c1-400`,
      `jq -r 'select(.type=="user" or .type=="assistant") | "\\(.type): \\(.message.content | if type=="string" then . else ([.[] | .text? // empty] | join(" ")) end)"' ${f} | grep -v ': $' | tail -n 80`,
    ],
  },
  codex: {
    format: "Codex rollout JSONL: one JSON record per line. Messages have type \"response_item\" with .payload.type \"message\", the speaker in .payload.role and the text in .payload.content[].text. Tool calls are response_item records of other payload types.",
    commands: (f) => [
      `wc -l ${f}`,
      `grep -n -i 'KEYWORD' ${f} | cut -c1-400`,
      `jq -r 'select(.type=="response_item" and .payload.type=="message") | "\\(.payload.role): \\([.payload.content[]? | .text? // empty] | join(" "))"' ${f} | tail -n 80`,
    ],
  },
};

const quote = (path) => "'" + path.replace(/'/g, "'\\''") + "'";

// engine: the member's platform; id: its native session ID. Returns null when the
// platform's storage is unknown or the file isn't on this computer.
export function sessionTranscript(engine, id, { userHome = homedir(), env = process.env } = {}) {
  if (typeof id !== "string" || !safeId.test(id)) return null;
  const platform = ["claude", "claudecode", "claude_desktop"].includes(engine) ? "claude" : engine === "codex" ? "codex" : null;
  if (!platform) return null;
  const path = platform === "claude"
    ? claudeTranscript(env.CLAUDE_CONFIG_DIR || join(userHome, ".claude"), id)
    : codexTranscript(env.CODEX_HOME || join(userHome, ".codex"), id);
  if (!path) return null;
  const reader = READERS[platform];
  return { path, format: reader.format, commands: reader.commands(quote(path)) };
}

export const previousSessionsGuide = "previousSessions lists this seat's earlier sessions, newest first, with the file holding each one's full conversation where Council found it on this computer. Search it with ordinary command-line tools (grep, rg, jq, head, tail, sed) as often as you need: decisions, findings, file paths, commands and dead ends from earlier work are all there. The files are large; filter before printing and never load a whole file. Read only: never edit or delete them. The project record (tasks, decisions, handoff) stays the authority on current state; a transcript shows how it got there.";
