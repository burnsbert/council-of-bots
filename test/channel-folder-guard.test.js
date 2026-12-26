import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";
import { gitRunner, workInFolder } from "../src/folder-work.js";

// COB-35: a folder Council made for any member is kept on Delete, and named, when
// git shows work that deleting it would lose. Real git in temporary folders, with
// this computer's git settings shut out; no agent CLI runs.
// Windows Git rejects os.devNull as a config path. A missing ordinary
// file in a private temporary directory also isolates all the child checks.
const gitHome = mkdtempSync(join(tmpdir(), "council-guard-git-"));
test.after(() => rmSync(gitHome, { recursive: true, force: true }));
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: join(gitHome, "unused"), GIT_CONFIG_NOSYSTEM: "1" };
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args],
  { cwd, env: gitEnv, stdio: ["ignore", "pipe", "pipe"] }).toString();
const isolatedGit = (args) => execFileSync("git", args, { encoding: "utf8", env: gitEnv, stdio: ["ignore", "pipe", "pipe"] });

test("work in a folder: uncommitted changes, another worktree, unpushed commits and an uncheckable repository keep it", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "council-work-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const plain = join(base, "plain");
  mkdirSync(plain);
  writeFileSync(join(plain, "notes.txt"), "x");
  assert.equal(await workInFolder(plain, isolatedGit), null, "no git: nothing to lose that Council can see");

  const remote = join(base, "remote.git");
  git(base, "init", "-q", "--bare", remote);
  const folder = join(base, "seat"), repo = join(folder, "project");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a");
  assert.equal(await workInFolder(folder, isolatedGit), "it has uncommitted changes", "a nested repository is found");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "a");
  assert.equal(await workInFolder(folder, isolatedGit), "it holds commits that no remote has");
  git(repo, "remote", "add", "origin", remote);
  git(repo, "push", "-q", "origin", "main");
  assert.equal(await workInFolder(folder, isolatedGit), null, "clean, pushed and single: safe to delete");
  git(repo, "worktree", "add", "-q", "-b", "side", join(base, "side"));
  assert.match(await workInFolder(folder, isolatedGit), /another worktree/);
  git(repo, "worktree", "remove", join(base, "side"));
  assert.equal(await workInFolder(folder, isolatedGit), null);

  // A seat folder inside a bigger repository: only changes under the folder count.
  const sub = join(repo, "sub");
  mkdirSync(sub);
  writeFileSync(join(repo, "elsewhere.txt"), "x");
  assert.equal(await workInFolder(sub, isolatedGit), null);
  writeFileSync(join(sub, "mine.txt"), "x");
  assert.equal(await workInFolder(sub, isolatedGit), "it has uncommitted changes");

  const broken = () => { throw new Error("git missing"); };
  assert.equal(await workInFolder(folder, broken), "it holds a git repository Council couldn't check");
  assert.equal(await workInFolder(plain, broken), null);
});

const noRealTools = {
  catalog: { list: async () => { throw new Error("real catalog reached"); }, resolve: async () => { throw new Error("real catalog reached"); }, public: (e) => e },
  sessionFactory: () => { throw new Error("real session factory reached"); },
};
async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "council-guard-"));
  const app = await startServer({ root, port: 0, participantOptions: noRealTools });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const c = app.channels, id = c.create({ title: "Guard" }).channel.id;
  const call = async (path, body) => {
    const response = await fetch(app.url + "/api/channels/" + id + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + app.control, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json() };
  };
  const seat = async (name) => (await call("/seats", { name, engine: "codex" })).data;
  return { c, id, call, seat, root, url: app.url };
}

test("Delete keeps every member folder Council made that holds unsaved work, names each, and deletes the rest", async (t) => {
  const { c, id, call, seat, root } = await fixture(t);
  const [ada, ben, cy, dee] = [await seat("Ada"), await seat("Ben"), await seat("Cy"), await seat("Dee")];
  assert(ada.cwdOwner === "council" && existsSync(ada.cwd), "members get a Council folder by default");
  // Ada: a repository with an uncommitted file. Never started: the guard doesn't depend on how a member ran.
  const adaRepo = join(ada.cwd, "app");
  mkdirSync(adaRepo);
  git(adaRepo, "init", "-q");
  writeFileSync(join(adaRepo, "draft.md"), "unsaved");
  // Ben: plain files and no git. Nothing git can protect, so it goes.
  writeFileSync(join(ben.cwd, "notes.txt"), "x");
  // Cy: committed, but no remote has the commit.
  git(cy.cwd, "init", "-q", "-b", "main");
  writeFileSync(join(cy.cwd, "a.txt"), "a");
  git(cy.cwd, "add", "-A");
  git(cy.cwd, "commit", "-q", "-m", "a");
  // Dee: clean and pushed, but the repository has another worktree.
  const remote = join(root, "remote.git");
  git(root, "init", "-q", "--bare", remote);
  git(dee.cwd, "init", "-q", "-b", "main");
  writeFileSync(join(dee.cwd, "b.txt"), "b");
  git(dee.cwd, "add", "-A");
  git(dee.cwd, "commit", "-q", "-m", "b");
  git(dee.cwd, "remote", "add", "origin", remote);
  git(dee.cwd, "push", "-q", "origin", "main");
  git(dee.cwd, "worktree", "add", "-q", "-b", "side", join(root, "dee-side"));

  const deleted = await call("/delete", {});
  assert.equal(deleted.status, 200, JSON.stringify(deleted.data));
  const folder = (s) => c.seats.directory(id, s.id);
  assert.deepEqual(deleted.data.keptFolders.sort((a, b) => a.path.localeCompare(b.path)), [
    { path: folder(ada), reason: "it has uncommitted changes" },
    { path: folder(cy), reason: "it holds commits that no remote has" },
    { path: folder(dee), reason: "its repository has another worktree, where a background session may have left edits" },
  ].sort((a, b) => a.path.localeCompare(b.path)));
  assert(existsSync(join(adaRepo, "draft.md")) && existsSync(join(cy.cwd, "a.txt")) && existsSync(join(dee.cwd, "b.txt")), "the work is still there");
  assert(!existsSync(ben.cwd), "a folder with nothing to lose is deleted");
  assert.equal(c.get("SELECT 1 FROM channels WHERE id=?", id), undefined, "the channel itself is gone");
});

test("the folder cleanup itself keeps work, whoever calls it", async (t) => {
  const { c, id, seat } = await fixture(t);
  const [ada, ben] = [await seat("Ada"), await seat("Ben")];
  git(ada.cwd, "init", "-q");
  writeFileSync(join(ada.cwd, "x.txt"), "x");
  const rows = c.seats.foldersToDelete(id);
  assert.equal(rows.length, 2);
  const result = await c.seats.cleanup(id, rows);
  assert.deepEqual(result, { pending: false, kept: [{ path: c.seats.directory(id, ada.id), reason: "it has uncommitted changes" }] });
  assert(existsSync(join(ada.cwd, "x.txt")));
  assert(!existsSync(ben.cwd));
  assert.deepEqual(await c.seats.cleanup(id, []), { pending: false, kept: [] });
});

test("Delete keeps a managed orchestrator's workspace that holds unsaved work, without its binding, and deletes a clean one", async (t) => {
  const managed = {
    catalog: { resolve: async () => ({ engine: { label: "Fixture", executable: {} }, model: { id: "model", efforts: [] } }) },
    sessionFactory: () => ({ start: async () => {}, turn: async () => "[quiet]", stop: async () => {} }),
  };
  const launch = async () => {
    const root = mkdtempSync(join(tmpdir(), "council-guard-"));
    const app = await startServer({ root, port: 0, participantOptions: managed });
    t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
    const c = app.channels, id = c.create({ title: "Guard" }).channel.id;
    const call = async (path, body) => {
      const response = await fetch(`${app.url}/api/channels/${id}${path}`, { method: "POST",
        headers: { Authorization: "Bearer " + app.control, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, data: await response.json() };
    };
    assert.equal((await call("/launch", { engine: "codex", model: "model" })).status, 200);
    const orchestrator = c.get("SELECT id FROM agents WHERE channelId=? AND leftAt IS NULL", id).id;
    const workspace = join(root, "channel-sessions", orchestrator);
    assert(existsSync(join(workspace, "binding.json")), "a managed orchestrator works in its own workspace");
    return { c, call, workspace };
  };

  // Work the orchestrator left uncommitted in its workspace.
  const busy = await launch();
  git(busy.workspace, "init", "-q");
  writeFileSync(join(busy.workspace, "plan.md"), "unsaved");
  const kept = await busy.call("/delete", {});
  assert.equal(kept.status, 200, JSON.stringify(kept.data));
  assert.deepEqual(kept.data.keptFolders, [{ path: busy.workspace, reason: "it has uncommitted changes" }]);
  assert(existsSync(join(busy.workspace, "plan.md")), "the work is still there");
  assert(!existsSync(join(busy.workspace, "binding.json")), "the revoked membership's binding is gone");

  // A workspace with nothing git can protect goes, as before.
  const idle = await launch();
  writeFileSync(join(idle.workspace, "scratch.txt"), "x");
  const deleted = await idle.call("/delete", {});
  assert.deepEqual(deleted.data.keptFolders, []);
  assert(!existsSync(idle.workspace));
});

test("Delete removes the binding from a kept workspace even when the session didn't", async (t) => {
  const { c, id, call, root } = await fixture(t);
  const member = c.join(id, { invite: c.channel(id).invite, name: "Moe", engine: "codex", model: "m" }).self;
  const workspace = join(root, "channel-sessions", member.id);
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, "binding.json"), JSON.stringify({ token: "stale" }));
  git(workspace, "init", "-q");
  writeFileSync(join(workspace, "notes.md"), "unsaved");
  const deleted = await call("/delete", {});
  assert.deepEqual(deleted.data.keptFolders, [{ path: workspace, reason: "it has uncommitted changes" }]);
  assert(!existsSync(join(workspace, "binding.json")));
  assert(existsSync(join(workspace, "notes.md")));
});

// COB-37: git runs while the server keeps answering, and a folder swapped during the check stays.
test("the server answers other requests while a slow git checks a folder on Delete", async (t) => {
  const { c, call, seat, root, url } = await fixture(t);
  const ada = await seat("Ada");
  git(ada.cwd, "init", "-q");
  writeFileSync(join(ada.cwd, "draft.md"), "unsaved");
  // A git that waits for the test to let it go (or 2 s at most), then runs the real git.
  const script = join(root, "slow-git.cjs"), started = join(root, "started"), release = join(root, "release");
  writeFileSync(script, `const fs = require("node:fs"), { spawnSync } = require("node:child_process");
fs.writeFileSync(${JSON.stringify(started)}, "");
const until = Date.now() + 2000;
while (!fs.existsSync(${JSON.stringify(release)}) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
const r = spawnSync("git", process.argv.slice(2), { stdio: "inherit", env: { ...process.env, GIT_CONFIG_GLOBAL: ${JSON.stringify(gitEnv.GIT_CONFIG_GLOBAL)}, GIT_CONFIG_NOSYSTEM: "1" } });
process.exit(r.status ?? 1);
`);
  c.seats.git = gitRunner({ command: process.execPath, prefix: [script] });
  let settled = false;
  const deleting = call("/delete", {}).finally(() => { settled = true; });
  for (let i = 0; i < 200 && !existsSync(started); i++) await new Promise((r) => setTimeout(r, 10));
  assert(existsSync(started), "git started");
  const before = Date.now();
  const other = await fetch(url + "/api/bootstrap");
  assert.equal(other.status, 200);
  assert(Date.now() - before < 1000, "another request is answered at once");
  assert.equal(settled, false, "while Delete is still waiting on git");
  writeFileSync(release, "");
  const deleted = await deleting;
  assert.deepEqual(deleted.data.keptFolders.map((f) => f.reason), ["it has uncommitted changes"]);
  assert(existsSync(join(ada.cwd, "draft.md")));
});

test("a folder swapped while git checks it is not deleted, for a member and a managed orchestrator alike", async (t) => {
  const { c, id, call, seat, root } = await fixture(t);
  const ada = await seat("Ada");
  const member = c.join(id, { invite: c.channel(id).invite, name: "Moe", engine: "codex", model: "m" }).self;
  const workspace = join(root, "channel-sessions", member.id);
  mkdirSync(workspace, { recursive: true });
  // A clean check, during which each folder is replaced by another at the same path.
  const swapped = new Set();
  c.seats.git = async (args) => {
    const folder = args[1];
    if (!swapped.has(folder)) {
      swapped.add(folder);
      rmSync(folder, { recursive: true });
      mkdirSync(folder);
      writeFileSync(join(folder, "new.txt"), "arrived during the check");
    }
    throw new Error("not a git repository");
  };
  const deleted = await call("/delete", {});
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.data.keptFolders, []);
  assert.equal(deleted.data.cleanupPending, true, "Council says it couldn't finish cleaning up");
  assert(existsSync(join(ada.cwd, "new.txt")), "the member's replacement folder stays");
  assert(existsSync(join(workspace, "new.txt")), "the orchestrator's replacement folder stays");
  assert.equal(swapped.size, 2);
});

test("a git that runs past its time limit keeps the folder", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-guard-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, "work");
  mkdirSync(folder);
  git(folder, "init", "-q");
  const script = join(root, "stuck-git.cjs");
  writeFileSync(script, `setTimeout(() => process.exit(0), 3000);`);
  const stuck = gitRunner({ command: process.execPath, prefix: [script], timeout: 200 });
  const before = Date.now();
  assert.equal(await workInFolder(folder, stuck), "it holds a git repository Council couldn't check");
  assert(Date.now() - before < 2500, "the time limit ended it");
});
