import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { RotationCompactions } from "../src/rotation-compactions.js";

const id = "11111111-2222-4333-8444-555555555555";
const other = "22222222-3333-4444-8555-666666666666";
const stamp = "2026-12-26T12:00:00.123Z";
const lines = (...items) => items.map((item) => JSON.stringify(item) + "\n").join("");
const header = { type: "session_meta", payload: { id } };
const checkpoint = { timestamp: stamp, type: "compacted", payload: { message: "private", replacement_history: [] } };
const boundary = { sessionId: id, type: "system", subtype: "compact_boundary", uuid: other, compactMetadata: { trigger: "auto" } };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-compaction-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { CODEX_HOME: join(root, "codex-test"), CLAUDE_CONFIG_DIR: join(root, "claude-test") };
  const codex = join(env.CODEX_HOME, "sessions", "2026", "12", "26", `rollout-2026-12-26T12-00-00-${id}.jsonl`);
  const claude = join(env.CLAUDE_CONFIG_DIR, "projects", "project", id + ".jsonl");
  for (const file of [codex, claude]) mkdirSync(dirname(file), { recursive: true });
  function index(path, thread = id) {
    const db = new DatabaseSync(join(env.CODEX_HOME, "state_5.sqlite"));
    try {
      db.exec("CREATE TABLE IF NOT EXISTS threads(id TEXT PRIMARY KEY, rollout_path TEXT)");
      db.prepare("INSERT OR REPLACE INTO threads VALUES(?,?)").run(thread, path);
    } finally { db.close(); }
  }
  const counter = new RotationCompactions({ userHome: root, env });
  const sample = (engine = "codex", sessionName = id) => counter.sample({ engine, sessionName });
  return { root, codex, claude, index, sample, counter };
}

test("Codex counts installed checkpoints once and ignores event messages, summaries and embedded JSON", async (t) => {
  const { codex, index, sample, counter } = fixture(t);
  index(codex);
  writeFileSync(codex, lines(header,
    { type: "response_item", payload: { type: "message", content: [checkpoint, JSON.stringify(checkpoint)] } },
    { type: "event_msg", payload: { type: "context_compacted" } },
    { type: "compacted", timestamp: stamp, payload: {} }));
  assert.equal(await sample(), 0);
  appendFileSync(codex, lines(checkpoint, checkpoint));
  assert.deepEqual(await Promise.all([sample(), sample()]), [1, 1]);
  const again = { ...checkpoint, payload: { message: "", window_id: other } };
  appendFileSync(codex, lines(again, { ...again, timestamp: "2026-12-26T12:31:00.000Z" }));
  assert.equal(await sample(), 2);
  assert.equal(await sample(), 2);
  assert.ok(!JSON.stringify(counter).includes("private"));
  writeFileSync(codex, lines(header));
  assert.equal(await sample(), 0, "a shorter file is rescanned");
});

test("large replacement histories are scanned incrementally without counting an in-flight write", async (t) => {
  const { codex, index, sample } = fixture(t);
  index(codex);
  const payload = { message: 'quoted " brace } slash \\ 🦊', replacement_history: [{ text: "x".repeat(2 * 1024 * 1024) }] };
  writeFileSync(codex, lines(header) + JSON.stringify({ ...checkpoint, payload }));
  assert.equal(await sample(), null);
  assert.equal(await sample(), null);
  assert.equal(await sample(), 0);
  appendFileSync(codex, "\r\n");
  assert.equal(await sample(), 1);
});

test("a cached transcript cannot mask a thread index change", async (t) => {
  const { codex, index, sample } = fixture(t);
  writeFileSync(codex, lines(header, checkpoint));
  index(codex, other);
  assert.equal(await sample(), null);
  index(codex);
  assert.equal(await sample(), 1);
  index(codex.replace(id, other));
  assert.equal(await sample(), null);
  index(codex);
  assert.equal(await sample(), 1);
});

test("Claude counts only distinct main-session system boundaries", async (t) => {
  const { claude, sample } = fixture(t);
  writeFileSync(claude, lines(
    { ...boundary, sessionId: other },
    { ...boundary, isSidechain: true },
    { sessionId: id, type: "assistant", message: boundary },
    { sessionId: id, type: "user", isCompactSummary: true, content: JSON.stringify(boundary) },
    { ...boundary, type: "user" },
    { ...boundary, uuid: "garbled" }));
  assert.equal(await sample("claude"), 0);
  appendFileSync(claude, '{"type":"system","subtype":"compact_boundary",broken}\n');
  appendFileSync(claude, lines(boundary, boundary, { ...boundary, uuid: id }));
  assert.equal(await sample("claude"), 2);
  assert.equal(await sample("claude", other), null);
});

test("unsupported engines, inaccessible data and ambiguous session identities stay unknown", async (t) => {
  const { codex, claude, index, sample } = fixture(t);
  for (const session of ["", "not exposed", "../" + id, id + "\n"])
    assert.equal(await sample("codex", session), null);
  assert.equal(await sample("antigravity"), null);
  assert.equal(await sample(), null);
  index(codex);
  writeFileSync(codex, lines({ type: "session_meta", payload: { id: other } }, checkpoint));
  assert.equal(await sample(), null);
  writeFileSync(codex, lines(header, { type: "session_meta", payload: { id: other } }, checkpoint));
  assert.equal(await sample(), null);
  writeFileSync(claude, lines({ ...boundary, sessionId: other }));
  assert.equal(await sample("claude"), null);
});

test("Claude refuses duplicate exact-ID files instead of picking the newest", async (t) => {
  const { claude, sample } = fixture(t);
  const duplicate = join(dirname(claude), "..", "copy", id + ".jsonl");
  mkdirSync(dirname(duplicate));
  writeFileSync(claude, lines(boundary));
  writeFileSync(duplicate, lines(boundary));
  assert.equal(await sample("claude"), null);
});

test("provider metadata cannot redirect the reader to another file, hard link or linked project", async (t) => {
  const { root, codex, claude, index, sample } = fixture(t);
  const outside = join(root, `rollout-2026-12-26T12-00-00-${id}.jsonl`);
  const wrong = codex.replace(id, other);
  writeFileSync(outside, lines(header, checkpoint));
  writeFileSync(wrong, lines(header, checkpoint));
  for (const path of [outside, wrong]) {
    index(path);
    assert.equal(await sample(), null);
  }
  index(codex);
  linkSync(outside, codex);
  assert.equal(await sample(), null);
  const target = join(root, "elsewhere");
  mkdirSync(target);
  writeFileSync(join(target, id + ".jsonl"), lines(boundary));
  symlinkSync(target, join(dirname(claude), "..", "alias"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(await sample("claude"), null);
});
