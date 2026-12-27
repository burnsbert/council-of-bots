import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sessionTranscript } from "../src/session-transcripts.js";

function home(t) {
  const root = mkdtempSync(join(tmpdir(), "council-transcript-o'home-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const codexId = "01a2b04b-22cf-70e2-953b-c7b0d0a7ad86";
const codexLine = JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Fixed the iPad focus bug" }] } });

test("finds a Claude session's transcript in any project folder, with commands that run against it", (t) => {
  const root = home(t), id = "4cc40f92-c40b-432d-bc30-81f6491354f5";
  mkdirSync(join(root, ".claude", "projects", "-other"), { recursive: true });
  mkdirSync(join(root, ".claude", "projects", "-work-app"), { recursive: true });
  const file = join(root, ".claude", "projects", "-work-app", id + ".jsonl");
  writeFileSync(file, JSON.stringify({ type: "user", message: { content: "Fix the iPad focus bug" } }) + "\n" +
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Done in e79a1fb" }] } }) + "\n");
  const found = sessionTranscript("claude", id, { userHome: root, env: {} });
  assert.equal(found.path, file);
  assert.match(found.format, /JSONL/);
  // The path has an apostrophe: each command must still quote it correctly for a shell.
  const read = found.commands.find((command) => command.startsWith("jq"));
  assert.equal(execFileSync("sh", ["-c", read], { encoding: "utf8" }), "user: Fix the iPad focus bug\nassistant: Done in e79a1fb\n");
  assert.equal(sessionTranscript("claude", "missing", { userHome: root, env: {} }), null);
});

test("finds a Codex session through its thread index, and by walking its sessions folder without one", (t) => {
  const root = home(t), codex = join(root, ".codex"), day = join(codex, "sessions", "2026", "12", "25");
  mkdirSync(day, { recursive: true });
  const file = join(day, `rollout-2026-12-25T22-00-44-${codexId}.jsonl`);
  writeFileSync(file, codexLine + "\n");
  const walked = sessionTranscript("codex", codexId, { userHome: root, env: {} });
  assert.equal(walked.path, file);
  const read = walked.commands.find((command) => command.startsWith("jq"));
  assert.equal(execFileSync("sh", ["-c", read], { encoding: "utf8" }), "assistant: Fixed the iPad focus bug\n");
  // The index wins over the walk, which would find the 2026 file first.
  const indexed = join(codex, "sessions", "0000", `rollout-x-${codexId}.jsonl`);
  mkdirSync(join(codex, "sessions", "0000"));
  writeFileSync(indexed, codexLine + "\n");
  const db = new DatabaseSync(join(codex, "state_5.sqlite"));
  db.exec("CREATE TABLE threads(id TEXT PRIMARY KEY, rollout_path TEXT)");
  db.prepare("INSERT INTO threads VALUES(?,?)").run(codexId, indexed);
  db.close();
  assert.equal(sessionTranscript("codex", codexId, { userHome: root, env: {} }).path, indexed);
  assert.equal(sessionTranscript("codex", codexId, { userHome: "/nowhere", env: { CODEX_HOME: codex } }).path, indexed);
});

test("refuses IDs that could leave the provider folder, and platforms without a known transcript", (t) => {
  const root = home(t);
  mkdirSync(join(root, ".claude", "projects", "p"), { recursive: true });
  writeFileSync(join(root, ".claude", "secret.jsonl"), "{}\n");
  assert.equal(sessionTranscript("claude", "../../secret", { userHome: root, env: {} }), null);
  assert.equal(sessionTranscript("claude", "", { userHome: root, env: {} }), null);
  assert.equal(sessionTranscript("gemini", "abc", { userHome: root, env: {} }), null);
});

test("a long join reply that gets shortened still carries the earlier sessions' transcripts", async () => {
  const { initialContext } = await import("../src/channel-access.js");
  const previousSessions = [{ name: "Zed", engine: "claude", sessionId: "s", transcript: { path: "/t.jsonl", format: "JSONL", commands: [] } }];
  const reply = { self: {}, channel: { id: "c" }, agents: [], memory: {}, filler: "x".repeat(30000),
    catchUp: { focus: "Next", tasks: [], previousSessions, previousSessionsGuide: "grep it" } };
  const short = initialContext(reply);
  assert.equal(short.filler, undefined, "the reply was shortened");
  assert.deepEqual(short.catchUp.previousSessions, previousSessions);
  assert.equal(short.catchUp.previousSessionsGuide, "grep it");
});
