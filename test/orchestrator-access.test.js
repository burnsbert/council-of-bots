import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, statSync, realpathSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Channels } from "../src/channels.js";
import { ChannelSessions } from "../src/channel-sessions.js";
import { AgentSession, acpPermissionOutcome } from "../src/adapters.js";
import { claudePathRule, claudeAccess, pathInside, accessInstructions, orchestratorAccess } from "../src/session-access.js";

const protocol = fileURLToPath(new URL("../fixtures/agent-protocol.cjs", import.meta.url));

test("Claude path rules name an absolute path, with drive letters and special characters handled", () => {
  assert.equal(claudePathRule("/Users/eric/project"), "//Users/eric/project");
  assert.equal(claudePathRule("C:\\Users\\Eric\\My Project"), "//c/Users/Eric/My Project");
  assert.equal(claudePathRule("d:/work/app"), "//d/work/app");
  assert.equal(claudePathRule("/a/b[1]/c*"), "//a/b\\[1\\]/c\\*");
  assert.throws(() => claudePathRule("relative/path"), /absolute/);
});

test("Claude gets read rules for the project and scratch folders and edit rules for scratch only", () => {
  const access = { readDirs: ["/work/app"], writeDirs: ["/state/scratch"] };
  const { tools, rules } = claudeAccess(access);
  assert.deepEqual(tools, ["Read", "Glob", "Grep", "Edit", "Write"]);
  assert.deepEqual(rules, [
    "Read(//work/app)",
    "Read(//work/app/**)",
    "Read(//state/scratch)",
    "Read(//state/scratch/**)",
    "Edit(//state/scratch)",
    "Edit(//state/scratch/**)",
  ]);
  // No project folder: scratch only.
  assert.ok(!claudeAccess({ readDirs: [], writeDirs: ["/state/scratch"] }).rules.some((r) => r.includes("/work/app")));
  assert.equal(claudeAccess(undefined), null);
});

test("pathInside matches the folder and what is under it, nothing else", () => {
  const roots = ["/work/app", "/state/scratch"];
  assert.equal(pathInside("/work/app", roots), true);
  assert.equal(pathInside("/work/app/src/a.js", roots), true);
  assert.equal(pathInside("/work/app/../secrets/key", roots), false, "dot-dot cannot climb out");
  assert.equal(pathInside("/work/application/a.js", roots), false, "a sibling that shares the prefix");
  assert.equal(pathInside("/state/scratch/notes.md", roots), true);
  assert.equal(pathInside("relative/a.js", roots), false);
  assert.equal(pathInside("", roots), false);
  assert.equal(pathInside("/work/app/a.js", []), false);
});

test("the instructions say where an orchestrator can read and where it can write", () => {
  const text = accessInstructions({ readDirs: ["/work/app"], writeDirs: ["/state/scratch"] });
  assert.match(text, /read files under the project directory \(\/work\/app\)/);
  assert.match(text, /must not change project files/);
  assert.match(text, /write only in your scratch folder \(\/state\/scratch\)/);
  assert.match(text, /absolute paths/);
  const bare = accessInstructions({ readDirs: [], writeDirs: ["/state/scratch"] });
  assert.match(bare, /no project directory/i);
  assert.match(bare, /scratch folder \(\/state\/scratch\)/);
});

// A stand-in CLI that records how it was launched and every message it receives,
// then behaves like the protocol fixture. It never starts a model.
function recorder(t, engine) {
  const root = mkdtempSync(join(tmpdir(), "council-access-"));
  const log = join(root, "calls.jsonl");
  const script = join(root, "cli.cjs");
  writeFileSync(
    script,
    `const fs = require("node:fs");
const [log, engine] = process.argv.slice(2);
fs.appendFileSync(log, JSON.stringify({ argv: process.argv.slice(4) }) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  try { fs.appendFileSync(log, JSON.stringify({ msg: JSON.parse(line) }) + "\\n"); } catch {}
});
process.argv.splice(2, 2, engine);
require(${JSON.stringify(protocol)});
`,
  );
  const sessions = [];
  t.after(async () => {
    for (const s of sessions) await s.stop();
    rmSync(root, { recursive: true, force: true });
  });
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const launch = async (config) => {
    const session = new AgentSession({
      engine,
      model: "m",
      effort: "",
      workspace,
      bindingPath: join(workspace, "binding.json"),
      instructions: "SYS",
      executable: { command: process.execPath, args: [script, log, engine] },
      ...config,
    });
    sessions.push(session);
    await session.start();
    const calls = readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
    return { argv: calls.find((c) => c.argv).argv, msgs: calls.filter((c) => c.msg).map((c) => c.msg) };
  };
  return { root, workspace, launch };
}
const flag = (argv, name) => {
  const at = argv.indexOf(name);
  const values = [];
  for (let i = at + 1; at >= 0 && i < argv.length && !argv[i].startsWith("--"); i++) values.push(argv[i]);
  return values;
};

test("a Claude orchestrator can read the project and write its scratch folder, and nothing else", async (t) => {
  const { launch } = recorder(t, "claude");
  const access = { readDirs: ["/work/app"], writeDirs: ["/state/scratch"] };
  const { argv } = await launch({ access });
  assert.deepEqual(flag(argv, "--tools"), ["Read,Glob,Grep,Edit,Write"]);
  assert.deepEqual(flag(argv, "--permission-mode"), ["dontAsk"], "still never asks");
  const allowed = flag(argv, "--allowedTools");
  assert.ok(allowed.includes("mcp__council_session__*"), "channel tools stay allowed");
  assert.ok(allowed.includes("Read(//work/app/**)") && allowed.includes("Edit(//state/scratch/**)"));
  assert.ok(!allowed.some((rule) => /^(Edit|Write)\(\/\/work\/app/.test(rule)), "the project is never writable");
  assert.ok(!allowed.some((rule) => /^(Read|Edit|Write|Glob|Grep|Bash)$/.test(rule)), "no unrestricted tool");
  assert.ok(!argv.includes("--add-dir"));
});

test("a Claude session with no access setting launches exactly as before", async (t) => {
  const { launch } = recorder(t, "claude");
  const { argv } = await launch({});
  assert.ok(!argv.includes("--tools"));
  assert.deepEqual(flag(argv, "--allowedTools"), ["mcp__council_session__*"]);
});

test("a Codex orchestrator writes only its scratch folder and temp space; the project stays read-only", async (t) => {
  const { launch, workspace } = recorder(t, "codex");
  const scratch = join(workspace, "scratch");
  const { msgs } = await launch({ access: { readDirs: ["/work/app"], writeDirs: [scratch] } });
  const start = msgs.find((m) => m.method === "thread/start").params;
  assert.equal(start.sandbox, "workspace-write");
  assert.equal(start.cwd, scratch, "its writable folder is the scratch folder, not the workspace holding its credentials");
  assert.equal(start.approvalPolicy, "never");
});

test("a Codex session with no access setting stays read-only in its workspace", async (t) => {
  const { launch, workspace } = recorder(t, "codex");
  const { msgs } = await launch({});
  const start = msgs.find((m) => m.method === "thread/start").params;
  assert.equal(start.sandbox, "read-only");
  assert.equal(start.cwd, workspace);
});

const askPermission = (kind, locations, access, extra = {}) =>
  acpPermissionOutcome(
    {
      options: [
        { optionId: "yes", kind: "allow_once" },
        { optionId: "no", kind: "reject_once" },
      ],
      toolCall: { kind, locations: locations.map((path) => ({ path })), ...extra },
    },
    access,
  ).outcome;
const access = { readDirs: ["/work/app"], writeDirs: ["/state/scratch"] };
const allowed = (outcome) => outcome.optionId === "yes";

test("ACP orchestrators may read the project and edit scratch; other requests are refused as before", () => {
  assert.ok(allowed(askPermission("read", ["/work/app/src/a.js"], access)));
  assert.ok(allowed(askPermission("search", ["/work/app"], access)));
  assert.ok(allowed(askPermission("read", ["/state/scratch/notes.md"], access)), "its own notes");
  assert.ok(allowed(askPermission("edit", ["/state/scratch/notes.md"], access)));

  assert.ok(!allowed(askPermission("edit", ["/work/app/src/a.js"], access)), "the project is read-only");
  assert.ok(!allowed(askPermission("read", ["/etc/passwd"], access)));
  assert.ok(!allowed(askPermission("read", ["/work/app/a.js", "/etc/passwd"], access)), "every location must be allowed");
  assert.ok(!allowed(askPermission("read", ["/work/app/../secrets"], access)));
  assert.ok(!allowed(askPermission("edit", ["/state/scratch/../x"], access)));
  assert.ok(!allowed(askPermission("edit", ["/state/scratch-evil/x"], access)));
  assert.ok(!allowed(askPermission("read", [], access)), "no location to check");
  assert.ok(!allowed(askPermission("execute", ["/work/app"], access)), "commands are never approved");
  assert.ok(!allowed(askPermission("delete", ["/state/scratch/a"], access)));
  assert.ok(!allowed(askPermission("read", ["/work/app/a.js"], undefined)), "no access setting, no approval");
  assert.ok(allowed(askPermission("other", [], undefined, { toolName: "mcp__council_session__channel" })), "channel tools still approved");
});

test("orchestratorAccess lists the project and scratch under both their names", (t) => {
  const base = mkdtempSync(join(tmpdir(), "council-access-real-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const project = join(base, "project"), state = join(base, "state");
  mkdirSync(project);
  mkdirSync(state);
  const link = join(base, "project-link");
  let linked = false;
  try { symlinkSync(project, link); linked = true; } catch {}
  const scratch = join(state, "workspace", "scratch");
  const access = orchestratorAccess({ projectPath: linked ? link : project, scratch, stateDir: state });
  assert.ok(statSync(scratch).isDirectory(), "creates the scratch folder");
  assert.ok(access.readDirs.includes(realpathSync(project)));
  if (linked) assert.ok(access.readDirs.includes(link), "the path the human typed, too");
  assert.equal(access.writeDirs[0], realpathSync(scratch), "real path first");
  assert.equal(access.skipped, undefined);
});

test("orchestratorAccess leaves out a project that is missing, relative, or tangled up with Council's own state", (t) => {
  const base = mkdtempSync(join(tmpdir(), "council-access-skip-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const state = join(base, "home", ".council");
  mkdirSync(state, { recursive: true });
  const scratch = join(state, "workspace", "scratch");
  const readable = (projectPath) => orchestratorAccess({ projectPath, scratch, stateDir: state });
  assert.deepEqual(readable("").readDirs, []);
  assert.deepEqual(readable("relative/dir").readDirs, []);
  assert.deepEqual(readable(join(base, "missing")).readDirs, []);
  assert.equal(readable(join(base, "missing")).skipped, undefined, "nothing to explain for a project that is not there");
  // The human's home folder holds Council's files; so does the state folder itself.
  const home = readable(join(base, "home"));
  assert.deepEqual(home.readDirs, []);
  assert.match(home.skipped, /Council's own files/);
  assert.deepEqual(readable(state).readDirs, []);
  assert.deepEqual(readable(join(state, "workspace")).readDirs, [], "inside the state folder");
  assert.deepEqual(home.writeDirs.includes(realpathSync(scratch)), true, "scratch is still there");
  // A sibling that only shares a name prefix is fine.
  mkdirSync(join(base, "home", ".council-notes"));
  assert.deepEqual(readable(join(base, "home", ".council-notes")).readDirs.length > 0, true);
});

test("the instructions explain why a project was not shared", () => {
  const text = accessInstructions({ readDirs: [], writeDirs: ["/state/scratch"], skipped: "it contains Council's own files" });
  assert.match(text, /not shared with you because it contains Council's own files/);
});

// A stand-in ACP CLI that asks to read, edit and run something while it handles
// a prompt, and records the answers it is given.
async function acpAnswers(t, access) {
  const root = mkdtempSync(join(tmpdir(), "council-access-acp-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = join(root, "answers.json");
  const cli = join(root, "cli.cjs");
  const asks = [
    ["read-project", "read", "/work/app/src/a.js"],
    ["edit-project", "edit", "/work/app/src/a.js"],
    ["edit-scratch", "edit", "/state/scratch/notes.md"],
    ["run-command", "execute", "/work/app"],
  ];
  writeFileSync(
    cli,
    `const fs = require("node:fs");
const asks = ${JSON.stringify(asks)};
const answers = {};
let promptId = null;
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1 } });
  else if (m.method === "session/new") send({ id: m.id, result: { sessionId: "s1" } });
  else if (m.method === "session/prompt") {
    promptId = m.id;
    asks.forEach(([name, kind, path], i) =>
      send({ id: 100 + i, method: "session/request_permission", params: { sessionId: "s1", options: [{ optionId: "yes", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }], toolCall: { toolCallId: name, kind, locations: [{ path }] } } }));
  } else if (m.id >= 100) {
    answers[asks[m.id - 100][0]] = m.result.outcome.optionId;
    if (Object.keys(answers).length === asks.length) {
      fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(answers));
      send({ id: promptId, result: { stopReason: "end_turn" } });
    }
  } else if (m.id != null) send({ id: m.id, result: {} });
});
`,
  );
  const session = new AgentSession({
    engine: "grok",
    model: "",
    effort: "",
    workspace: root,
    bindingPath: join(root, "binding.json"),
    instructions: "SYS",
    access,
    executable: { command: process.execPath, args: [cli] },
  });
  t.after(() => session.stop());
  await session.start();
  await session.turn("hello");
  return JSON.parse(readFileSync(log, "utf8"));
}

test("an ACP orchestrator's real permission requests are answered by its access", async (t) => {
  const answers = await acpAnswers(t, { readDirs: ["/work/app"], writeDirs: ["/state/scratch"] });
  assert.deepEqual(answers, { "read-project": "yes", "edit-project": "no", "edit-scratch": "yes", "run-command": "no" });
});

test("an ACP session with no access setting refuses all of them", async (t) => {
  const answers = await acpAnswers(t, undefined);
  assert.deepEqual(Object.values(answers), ["no", "no", "no", "no"]);
});

// What the orchestrator launcher hands the session.
function launcher(t, { projectPath } = {}) {
  const root = mkdtempSync(join(tmpdir(), "council-access-launch-"));
  const channels = new Channels(root, { identityResolver: { resolve: () => ({}) } });
  const models = [{ id: "opus", resolvedModel: "claude-opus-5-5", efforts: ["high"] }];
  const catalog = {
    list: async () => [{ id: "claude", label: "Claude Code", models }],
    resolve: async () => ({ engine: { label: "Claude Code", executable: {} }, model: models[0] }),
  };
  const configs = [];
  const sessionFactory = (config) => {
    configs.push(config);
    return { start: async () => {}, stop: async () => {}, turn: async () => "[quiet]" };
  };
  const sessions = new ChannelSessions(channels, { root, catalog, sessionFactory });
  t.after(async () => {
    await sessions.close();
    channels.close();
    rmSync(root, { recursive: true, force: true });
  });
  const id = channels.create({ title: "Access", ...(projectPath ? { projectPath } : {}) }).channel.id;
  return { sessions, configs, root, id };
}

test("a launched orchestrator can read the channel's project folder and write a scratch folder of its own", async (t) => {
  const project = mkdtempSync(join(tmpdir(), "council-access-project-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const { sessions, configs, id, root } = launcher(t, { projectPath: project });
  await sessions.launch(id, { engine: "claude", model: "opus", effort: "high" });
  const { access, instructions, workspace } = configs[0];
  const scratch = join(workspace, "scratch");
  assert.ok(statSync(scratch).isDirectory(), "the scratch folder exists");
  assert.ok(scratch.startsWith(root), "inside Council's state, so it goes with the channel");
  if (process.platform !== "win32") assert.equal(statSync(scratch).mode & 0o077, 0, "private to this user");
  assert.ok(access.writeDirs.includes(realpathSync(scratch)), "writable through its real path");
  assert.ok(access.readDirs.includes(realpathSync(project)), "the project, through its real path");
  assert.ok(access.readDirs.every((dir) => !access.writeDirs.includes(dir)), "nothing is both");
  assert.ok(!access.readDirs.some((dir) => workspace.startsWith(dir)), "its credentials folder is not readable");
  assert.ok(instructions.includes(realpathSync(scratch)) && instructions.includes(realpathSync(project)), "told where they are");
  assert.match(instructions, /must not change project files/);
  assert.doesNotMatch(instructions, /not a grant of filesystem permissions/);
});

test("deleting a channel removes its orchestrator's scratch folder with its workspace", async (t) => {
  const { sessions, configs, id, root } = launcher(t);
  await sessions.launch(id, { engine: "claude", model: "opus", effort: "high" });
  const scratch = configs[0].access.writeDirs.at(-1);
  writeFileSync(join(scratch, "notes.md"), "plan");
  await sessions.delete(id);
  assert.equal(existsSync(scratch), false);
  assert.equal(existsSync(root), true);
});

test("a project folder that holds Council's own state is not shared with the orchestrator", async (t) => {
  const { sessions, configs, id, root } = launcher(t, { projectPath: tmpdir() });
  await sessions.launch(id, { engine: "claude", model: "opus", effort: "high" });
  assert.ok(root.startsWith(tmpdir()), "this test's state really is under the project");
  assert.deepEqual(configs[0].access.readDirs, []);
  assert.match(configs[0].instructions, /not shared with you because it contains Council's own files/);
  assert.ok(configs[0].access.writeDirs.length > 0, "it still has its scratch folder");
});

test("an orchestrator in a channel with no project folder gets only its scratch folder", async (t) => {
  const { sessions, configs, id } = launcher(t);
  await sessions.launch(id, { engine: "claude", model: "opus", effort: "high" });
  const { access, instructions } = configs[0];
  assert.deepEqual(access.readDirs, []);
  assert.equal(access.writeDirs.length > 0, true);
  assert.match(instructions, /no project directory/i);
});

test("a project folder that does not exist is left out rather than failing the launch", async (t) => {
  const missing = join(tmpdir(), `council-access-missing-${process.pid}`);
  const { sessions, configs, id } = launcher(t, { projectPath: missing });
  await sessions.launch(id, { engine: "claude", model: "opus", effort: "high" });
  assert.deepEqual(configs[0].access.readDirs, []);
});
