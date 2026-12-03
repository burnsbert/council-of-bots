import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, statSync, realpathSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Channels, channelInstructions } from "../src/channels.js";
import { ChannelSessions } from "../src/channel-sessions.js";
import { AgentSession, acpPermissionOutcome } from "../src/adapters.js";
import { claudePathRule, claudeAccess, pathInside, accessInstructions, sessionAccess, channelFolder } from "../src/session-access.js";
import { FILE_ACCESS, fileAccess, readSettings, saveSettings, validateFileAccess } from "../src/settings.js";
import { startServer } from "../src/server.js";

const protocol = fileURLToPath(new URL("../fixtures/agent-protocol.cjs", import.meta.url));

// The four settings, and an access built by hand for each, as sessionAccess would.
const project = "/work/app", folder = "/state/files";
const by = {
  "project-read": { mode: "project-read", folder, project, readAll: false, writeAll: false, readDirs: [project], writeDirs: [folder] },
  "all-read": { mode: "all-read", folder, project, readAll: true, writeAll: false, readDirs: [project], writeDirs: [folder] },
  "project-write": { mode: "project-write", folder, project, readAll: false, writeAll: false, readDirs: [project], writeDirs: [folder, project] },
  "all-write": { mode: "all-write", folder, project, readAll: true, writeAll: true, readDirs: [project], writeDirs: [folder] },
};

test("file access is one of four settings, read only in the project folder by default", (t) => {
  assert.deepEqual(FILE_ACCESS, ["project-read", "all-read", "project-write", "all-write"]);
  for (const mode of FILE_ACCESS) assert.equal(validateFileAccess(mode), mode);
  for (const bad of ["", "everything", null, 3]) assert.throws(() => validateFileAccess(bad), /File access must be/);
  const root = mkdtempSync(join(tmpdir(), "council-file-access-setting-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(fileAccess(root), "project-read", "the default, and what an older version's settings mean");
  saveSettings(root, { fileAccess: "all-write" });
  assert.equal(fileAccess(root), "all-write");
  assert.throws(() => saveSettings(root, { fileAccess: "root" }), /File access must be/);
  assert.equal(readSettings(root).fileAccess, "all-write", "a refused save changes nothing");
});

test("Claude path rules name an absolute path, with drive letters and special characters handled", () => {
  assert.equal(claudePathRule("/Users/eric/project"), "//Users/eric/project");
  assert.equal(claudePathRule("C:\\Users\\Eric\\My Project"), "//c/Users/Eric/My Project");
  assert.equal(claudePathRule("d:/work/app"), "//d/work/app");
  assert.equal(claudePathRule("/a/b[1]/c*"), "//a/b\\[1\\]/c\\*");
  assert.throws(() => claudePathRule("relative/path"), /absolute/);
});

test("Claude's file rules follow the setting, and its own folder is always writable", () => {
  const tree = (dir) => [`(${claudePathRule(dir)})`, `(${claudePathRule(dir)}/**)`];
  const read = (...dirs) => dirs.flatMap(tree).map((r) => "Read" + r), edit = (...dirs) => dirs.flatMap(tree).map((r) => "Edit" + r);
  assert.deepEqual(claudeAccess(by["project-read"]).tools, ["Read", "Glob", "Grep", "Edit", "Write"]);
  assert.deepEqual(claudeAccess(by["project-read"]).rules, [...read(project, folder), ...edit(folder)]);
  assert.deepEqual(claudeAccess(by["all-read"]).rules, ["Read(//**)", ...edit(folder)]);
  assert.deepEqual(claudeAccess(by["project-write"]).rules, [...read(project, folder), ...edit(folder, project)]);
  assert.deepEqual(claudeAccess(by["all-write"]).rules, ["Read(//**)", "Edit(//**)"]);
  assert.deepEqual(claudeAccess({ ...by["project-read"], project: "", readDirs: [] }).rules, [...read(folder), ...edit(folder)], "no project: its own folder only");
  assert.equal(claudeAccess(undefined), null);
});

test("pathInside matches the folder and what is under it, nothing else", () => {
  const roots = ["/work/app", "/state/files"];
  assert.equal(pathInside("/work/app", roots), true);
  assert.equal(pathInside("/work/app/src/a.js", roots), true);
  assert.equal(pathInside("/work/app/../secrets/key", roots), false, "dot-dot cannot climb out");
  assert.equal(pathInside("/work/application/a.js", roots), false, "a sibling that shares the prefix");
  assert.equal(pathInside("/state/files/notes.md", roots), true);
  assert.equal(pathInside("relative/a.js", roots), false);
  assert.equal(pathInside("", roots), false);
  assert.equal(pathInside("/work/app/a.js", []), false);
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
const allowed = (outcome) => outcome.optionId === "yes";

test("ACP file requests are answered by the setting; commands and deletes never are", () => {
  const a = by["project-read"];
  assert.ok(allowed(askPermission("read", ["/work/app/src/a.js"], a)));
  assert.ok(allowed(askPermission("search", ["/work/app"], a)));
  assert.ok(allowed(askPermission("read", ["/state/files/notes.md"], a)), "its own folder");
  assert.ok(allowed(askPermission("edit", ["/state/files/notes.md"], a)));
  assert.ok(!allowed(askPermission("edit", ["/work/app/src/a.js"], a)), "the project is read only");
  assert.ok(!allowed(askPermission("read", ["/etc/hosts"], a)));
  assert.ok(!allowed(askPermission("read", ["/work/app/a.js", "/etc/hosts"], a)), "every location must be allowed");
  assert.ok(!allowed(askPermission("read", ["/work/app/../secrets"], a)));
  assert.ok(!allowed(askPermission("edit", ["/state/files-evil/x"], a)));

  assert.ok(allowed(askPermission("read", ["/etc/hosts"], by["all-read"])), "anything can be read");
  assert.ok(!allowed(askPermission("edit", ["/work/app/a.js"], by["all-read"])));
  assert.ok(allowed(askPermission("edit", ["/work/app/a.js"], by["project-write"])), "the project can be changed");
  assert.ok(!allowed(askPermission("edit", ["/etc/hosts"], by["project-write"])));
  assert.ok(!allowed(askPermission("read", ["/etc/hosts"], by["project-write"])));
  assert.ok(allowed(askPermission("edit", ["/etc/hosts"], by["all-write"])), "anything can be changed");
  assert.ok(!allowed(askPermission("edit", ["relative/a.js"], by["all-write"])), "but only by absolute path");

  for (const access of Object.values(by)) {
    assert.ok(!allowed(askPermission("read", [], access)), "no location to check");
    assert.ok(!allowed(askPermission("execute", ["/work/app"], access)), "commands are never approved");
    assert.ok(!allowed(askPermission("delete", ["/state/files/a"], access)));
  }
  assert.ok(!allowed(askPermission("read", ["/work/app/a.js"], undefined)), "no access, no approval");
  assert.ok(allowed(askPermission("other", [], undefined, { toolName: "mcp__council_session__channel" })), "channel tools still approved");
});

test("the instructions say what an agent may read and change, and where its own folder is", () => {
  const channel = (mode) => accessInstructions(by[mode], "channel");
  assert.match(channel("project-read"), /read files under the project directory \(\/work\/app\)/);
  assert.match(channel("project-read"), /must not change project files/);
  assert.match(channel("all-read"), /read any file on this computer/);
  assert.match(channel("all-read"), /must not change project files/);
  assert.match(channel("project-write"), /may change files under the project directory \(\/work\/app\)/);
  assert.match(channel("all-write"), /may change any file on this computer/);
  for (const mode of FILE_ACCESS) {
    assert.match(channel(mode), /the channel's folder \(\/state\/files\)/);
    assert.match(channel(mode), /absolute paths/);
  }
  assert.doesNotMatch(channel("all-write"), /must not change/);
  const conversation = accessInstructions(by["project-read"], "conversation");
  assert.match(conversation, /this conversation's folder \(\/state\/files\), shared with the other agents in it/);
  const bare = accessInstructions({ ...by["project-read"], project: "", readDirs: [] }, "conversation");
  assert.match(bare, /no project directory/i);
  assert.match(accessInstructions({ ...by["all-read"], project: "", readDirs: [] }, "channel"), /read any file on this computer/);
});

test("an agent kept out of Council's own folder can't read it, apart from its own folder inside it", (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "council-access-hidden-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["session-access", "rooms/r1/sessions/a1", "rooms/r2/files"]) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, "server.json"), "{}");
  const own = join(root, "rooms", "r1", "files");
  const access = sessionAccess({ mode: "all-read", folder: own, hide: root });
  assert.deepEqual(access.hidden, [root]);
  const denied = ["server.json", "session-access", "rooms/r2", "rooms/r1/sessions"].map((p) => join(root, p));
  assert.deepEqual([...access.deny].sort(), denied.sort(), "everything but the way down to its own folder");

  const tree = (dir) => [`(${claudePathRule(dir)})`, `(${claudePathRule(dir)}/**)`];
  const claude = claudeAccess(access);
  assert.ok(claude.rules.includes("Read(//**)"), "everything else can still be read");
  assert.deepEqual(claude.deny, [...denied.flatMap(tree).map((r) => "Read" + r), ...denied.flatMap(tree).map((r) => "Edit" + r)]);
  assert.ok(!claude.deny.some((rule) => rule.includes("/rooms/r1/files")), "its own folder is not denied");
  assert.equal(claudeAccess(by["all-read"]).deny.length, 0, "nothing hidden unless asked");

  assert.ok(!allowed(askPermission("read", [join(root, "server.json")], access)));
  assert.ok(!allowed(askPermission("search", [root], access)));
  assert.ok(!allowed(askPermission("read", [join(root, "rooms", "r9", "later.md")], access)), "made after launch, still hidden");
  assert.ok(allowed(askPermission("read", [join(own, "notes.md")], access)));
  assert.ok(allowed(askPermission("edit", [join(own, "notes.md")], access)));
  assert.ok(allowed(askPermission("read", ["/etc/hosts"], access)), "the rest of the computer");

  const told = accessInstructions(access, "conversation");
  assert.ok(told.includes(`except in Council of Bots' own folder (${root})`), told);
  assert.doesNotMatch(accessInstructions(by["all-read"], "conversation"), /Council of Bots' own folder/);
});

test("sessionAccess makes the agent's folder and lists folders under every name they go by", (t) => {
  const base = mkdtempSync(join(tmpdir(), "council-access-real-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const projectDir = join(base, "project");
  mkdirSync(projectDir);
  const link = join(base, "project-link");
  let linked = false;
  try { symlinkSync(projectDir, link); linked = true; } catch {}
  const own = join(base, "state", "files");
  const access = sessionAccess({ mode: "project-write", folder: own, projectPath: linked ? link : projectDir });
  assert.ok(statSync(own).isDirectory(), "creates the folder");
  if (process.platform !== "win32") assert.equal(statSync(own).mode & 0o077, 0, "private to this user");
  assert.equal(access.folder, realpathSync(own));
  assert.equal(access.project, realpathSync(projectDir));
  assert.ok(access.readDirs.includes(realpathSync(projectDir)));
  if (linked) assert.ok(access.readDirs.includes(link), "the path the human typed, too");
  assert.equal(access.writeDirs[0], realpathSync(own), "its own folder first, real path first");
  assert.ok(access.writeDirs.includes(realpathSync(projectDir)), "read/write in the project");
  assert.ok(!sessionAccess({ mode: "project-read", folder: own, projectPath: projectDir }).writeDirs.includes(realpathSync(projectDir)));
  assert.deepEqual([sessionAccess({ mode: "all-read", folder: own }).readAll, sessionAccess({ mode: "all-read", folder: own }).writeAll], [true, false]);
  assert.deepEqual([sessionAccess({ mode: "all-write", folder: own }).readAll, sessionAccess({ mode: "all-write", folder: own }).writeAll], [true, true]);
  for (const missing of ["", "relative/dir", join(base, "missing")])
    assert.deepEqual(sessionAccess({ mode: "project-read", folder: own, projectPath: missing }).readDirs, [], String(missing));
  // Council's own folder is not held back.
  assert.deepEqual(sessionAccess({ mode: "project-read", folder: own, projectPath: base }).readDirs.includes(realpathSync(base)), true);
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
    rmSync(log, { force: true });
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

test("Claude is launched with the setting's rules, never asks, and has no unrestricted tool", async (t) => {
  const { launch } = recorder(t, "claude");
  const { argv } = await launch({ access: by["all-read"] });
  assert.deepEqual(flag(argv, "--tools"), ["Read,Glob,Grep,Edit,Write"]);
  assert.deepEqual(flag(argv, "--permission-mode"), ["dontAsk"], "still never asks");
  const rules = flag(argv, "--allowedTools");
  assert.ok(rules.includes("mcp__council_session__*"), "Council's tools stay allowed");
  assert.ok(rules.includes("Read(//**)") && rules.includes("Edit(//state/files/**)"));
  assert.ok(!rules.some((rule) => /^Edit\(\/\/work\/app/.test(rule)), "the project is not writable");
  assert.ok(!rules.some((rule) => /^(Read|Edit|Write|Glob|Grep|Bash)$/.test(rule)), "no unrestricted tool");
});

test("Claude is launched with deny rules for what it must not read", async (t) => {
  const { launch } = recorder(t, "claude");
  const { argv } = await launch({ access: { ...by["all-read"], hidden: ["/state"], deny: ["/state/server.json"] } });
  assert.deepEqual(flag(argv, "--disallowedTools"), ["Read(//state/server.json)", "Read(//state/server.json/**)", "Edit(//state/server.json)", "Edit(//state/server.json/**)"]);
  assert.ok(flag(argv, "--allowedTools").includes("Read(//**)"));
  assert.ok(!(await launch({ access: by["all-read"] })).argv.includes("--disallowedTools"), "none when nothing is hidden");
});

test("a Claude session with no access setting launches exactly as before", async (t) => {
  const { launch } = recorder(t, "claude");
  const { argv } = await launch({});
  assert.ok(!argv.includes("--tools"));
  assert.ok(!argv.includes("--disallowedTools"));
  assert.deepEqual(flag(argv, "--allowedTools"), ["mcp__council_session__*"]);
});

test("Codex works from its own folder, can also write the project when allowed, and everywhere for read/write full", async (t) => {
  const { launch } = recorder(t, "codex");
  const start = async (access) => (await launch({ access })).msgs.find((m) => m.method === "thread/start").params;
  const read = await start(by["project-read"]);
  assert.equal(read.sandbox, "workspace-write");
  assert.equal(read.cwd, folder, "its writable folder, not the workspace holding its credentials");
  assert.equal(read.approvalPolicy, "never");
  assert.equal(read.config?.["sandbox_workspace_write.writable_roots"], undefined, "nothing else is writable");
  const write = await start(by["project-write"]);
  assert.equal(write.sandbox, "workspace-write");
  assert.deepEqual(write.config["sandbox_workspace_write.writable_roots"], [project]);
  assert.equal((await start(by["all-write"])).sandbox, "danger-full-access");
});

test("a Codex session with no access setting stays read only in its workspace", async (t) => {
  const { launch, workspace } = recorder(t, "codex");
  const { msgs } = await launch({});
  const start = msgs.find((m) => m.method === "thread/start").params;
  assert.equal(start.sandbox, "read-only");
  assert.equal(start.cwd, workspace);
});

// A stand-in ACP CLI that asks to read, edit and run something while it handles
// a prompt, and records the answers it is given.
async function acpAnswers(t, access) {
  const root = mkdtempSync(join(tmpdir(), "council-access-acp-"));
  const log = join(root, "answers.json");
  const cli = join(root, "cli.cjs");
  const asks = [
    ["read-project", "read", "/work/app/src/a.js"],
    ["edit-project", "edit", "/work/app/src/a.js"],
    ["edit-folder", "edit", "/state/files/notes.md"],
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
  // Stop the CLI, which runs in the folder, before removing it: Windows can't delete a folder in use.
  t.after(async () => {
    await session.stop();
    rmSync(root, { recursive: true, force: true });
  });
  await session.start();
  await session.turn("hello");
  return JSON.parse(readFileSync(log, "utf8"));
}

test("an ACP agent's real permission requests are answered by its access", async (t) => {
  assert.deepEqual(await acpAnswers(t, by["project-read"]), { "read-project": "yes", "edit-project": "no", "edit-folder": "yes", "run-command": "no" });
  assert.deepEqual(await acpAnswers(t, by["project-write"]), { "read-project": "yes", "edit-project": "yes", "edit-folder": "yes", "run-command": "no" });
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
  return { sessions, channels, configs, root, id };
}

test("a launched orchestrator gets the setting's access and the channel's folder, which a revived one keeps", async (t) => {
  const projectDir = mkdtempSync(join(tmpdir(), "council-access-project-"));
  t.after(() => rmSync(projectDir, { recursive: true, force: true }));
  const { sessions, configs, id, root } = launcher(t, { projectPath: projectDir });
  saveSettings(root, { fileAccess: "all-read" });
  const first = await sessions.launch(id, { engine: "claude", model: "opus", effort: "high" });
  const { access, instructions, workspace } = configs[0];
  const own = channelFolder(root, id);
  assert.equal(access.mode, "all-read");
  assert.equal(access.folder, realpathSync(own));
  assert.ok(statSync(own).isDirectory());
  assert.ok(!workspace.startsWith(own) && !own.startsWith(workspace), "apart from the session's credentials");
  assert.equal(access.project, realpathSync(projectDir));
  assert.ok(instructions.includes(realpathSync(own)) && instructions.includes(realpathSync(projectDir)), "told where they are");
  assert.ok(instructions.includes("one primary work branch"), "the orchestrator gets the branch rule too");
  assert.match(instructions, /read any file on this computer/);
  assert.deepEqual(access.hidden, [], "the setting decides, with nothing hidden");
  writeFileSync(join(own, "notes.md"), "plan");
  await sessions.stop(first.id);
  await sessions.launch(id, { engine: "claude", model: "opus", effort: "high" });
  assert.equal(configs[1].access.folder, realpathSync(own), "the same folder for the next orchestrator");
  assert.equal(readFileSync(join(own, "notes.md"), "utf8"), "plan");
});

test("deleting a channel removes the channel's folder", async (t) => {
  const { sessions, configs, id, root } = launcher(t);
  await sessions.launch(id, { engine: "claude", model: "opus", effort: "high" });
  const own = configs[0].access.folder;
  writeFileSync(join(own, "notes.md"), "plan");
  await sessions.delete(id);
  assert.equal(existsSync(own), false);
  assert.equal(existsSync(root), true);
});

test("an orchestrator in a channel with no project folder has its own folder and is told so", async (t) => {
  const { sessions, configs, id } = launcher(t);
  await sessions.launch(id, { engine: "claude", model: "opus", effort: "high" });
  const { access, instructions } = configs[0];
  assert.equal(access.project, "");
  assert.deepEqual(access.readDirs, []);
  assert.match(instructions, /no project directory/i);
});

test("agents in their own sessions, promoted to orchestrator or not, are told about the channel's folder and keep their own permissions", (t) => {
  const { id, root, channels } = launcher(t);
  const own = channelFolder(root, id);
  const text = channelInstructions(channels.channel(id), "http://x", "general", undefined, "COB", own);
  assert.ok(text.includes(own), "where the channel's folder is");
  assert.match(text, /Existing sessions retain their own tools, workspace permissions and approval rules/);
  assert.doesNotMatch(text, /must not change project files|read any file on this computer/, "nothing taken away or granted");
  assert.ok(statSync(own).isDirectory(), "the folder is there for them");
});

test("the settings API saves and reports file access, and refuses an unknown one", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-file-access-api-"));
  const app = await startServer({ root, port: 0, personasDir: join(root, "personas"), open: async () => {} });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const call = async (body) => {
    const res = await fetch(app.url + "/api/settings", { method: body ? "PUT" : "GET", headers: { Authorization: `Bearer ${app.control}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, data: await res.json() };
  };
  assert.equal((await call()).data.fileAccess, "project-read");
  assert.equal((await call({ fileAccess: "project-write" })).data.fileAccess, "project-write");
  const bad = await call({ fileAccess: "everything" });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /File access must be/);
  assert.equal((await call()).data.fileAccess, "project-write");
});

// Conversations: agents launched into a conversation, captured before they start.
async function conversation(t, room = {}) {
  const root = mkdtempSync(join(tmpdir(), "council-access-room-"));
  const configs = [];
  const catalog = {
    resolve: async () => ({
      engine: { executable: { command: process.execPath, args: [] } },
      model: { id: "test-model", resolvedModel: "test-model", defaultEffort: "low" },
    }),
  };
  const app = await startServer({
    root, port: 0, personasDir: join(root, "personas"), open: async () => {},
    participantOptions: {
      catalog,
      sessionFactory: (config) => {
        configs.push(config);
        return { start: async () => {}, stop: async () => {}, turn: async () => "[quiet]" };
      },
    },
  });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const roomId = app.store.create({ title: "Access", roundBudget: 1, ...room }).room.id;
  const add = (name) => app.participants.add(roomId, { name, engine: "codex", model: "test-model", effort: "low" });
  return { app, root, roomId, configs, add };
}

test("a new conversation can have a project folder, which must be an absolute path", async (t) => {
  const projectDir = mkdtempSync(join(tmpdir(), "council-access-room-project-"));
  t.after(() => rmSync(projectDir, { recursive: true, force: true }));
  const { app, roomId } = await conversation(t, { projectPath: projectDir });
  assert.equal(app.store.room(roomId).projectPath, projectDir);
  assert.equal(app.store.create({ title: "None", roundBudget: 1 }).room.projectPath, "", "optional");
  assert.throws(() => app.store.create({ title: "Bad", roundBudget: 1, projectPath: "relative/dir" }), (e) => e.status === 400 && /absolute/.test(e.message));
});

test("conversation agents read every file, change only their conversation's shared folder, whatever the setting says", async (t) => {
  const projectDir = mkdtempSync(join(tmpdir(), "council-access-room-project-"));
  t.after(() => rmSync(projectDir, { recursive: true, force: true }));
  const { app, root, roomId, configs, add } = await conversation(t, { projectPath: projectDir });
  saveSettings(root, { fileAccess: "all-write" });
  await add("Ada");
  await add("Bo");
  const own = join(root, "rooms", roomId, "files");
  assert.ok(statSync(own).isDirectory(), "made for the conversation");
  for (const { access, instructions } of configs) {
    assert.equal(access.mode, "all-read", "the setting is for work channels only");
    assert.equal(access.readAll, true);
    assert.equal(access.writeAll, false);
    assert.equal(access.folder, realpathSync(own), "the same folder for every agent");
    assert.ok(!access.writeDirs.includes(realpathSync(projectDir)), "the project is read only");
    assert.ok(access.hidden.includes(realpathSync(root)), "Council's own folder is hidden");
    assert.ok(access.deny.length && !access.deny.some((p) => realpathSync(own).startsWith(p)), "but not the conversation's folder");
    assert.match(instructions, /except in Council of Bots' own folder/);
    assert.match(instructions, /read any file/);
    assert.match(instructions, /must not change project files\./);
    assert.match(instructions, /this conversation's folder/);
    assert.ok(instructions.includes(realpathSync(own)) && instructions.includes(realpathSync(projectDir)));
  }
});

test("conversation agents without a project folder still get their conversation's folder", async (t) => {
  const { roomId, root, configs, add } = await conversation(t);
  await add("Ada");
  const { access, instructions } = configs[0];
  assert.equal(access.mode, "all-read");
  assert.equal(access.folder, realpathSync(join(root, "rooms", roomId, "files")));
  assert.deepEqual(access.readDirs, []);
  assert.match(instructions, /read any file/);
});

test("conversations from v0.5.3, before project folders, open with none", async (t) => {
  const { Store } = await import("../src/store.js");
  const { DatabaseSync } = await import("node:sqlite");
  const root = mkdtempSync(join(tmpdir(), "council-access-room-upgrade-"));
  let store = new Store(root);
  const id = store.create({ title: "Old", roundBudget: 1 }).room.id;
  store.close();
  const db = new DatabaseSync(join(root, "council.sqlite"));
  db.exec("ALTER TABLE rooms DROP COLUMN projectPath");
  db.close();
  store = new Store(root);
  // Close the database before removing its folder: Windows can't delete an open file.
  t.after(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  assert.equal(store.room(id).projectPath, "");
  assert.equal(store.create({ title: "New", roundBudget: 1, projectPath: root }).room.projectPath, root);
});
