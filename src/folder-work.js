import { execFile } from "node:child_process";
import { readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

// Before Council deletes a folder it created for a member, git says whether work
// would be lost there (COB-34 decision b68181ee, widened to every member in COB-35).
const inside = (parent, child) => {
  const rel = relative(parent, child);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
};
const realOrSelf = (path) => {
  try { return realpathSync(path); } catch { return path; }
};
// git runs through execFile, so the server keeps answering while it works (COB-37).
// A call that fails or passes the timeout rejects, and the folder is kept.
export function gitRunner({ command = "git", prefix = [], timeout = 15000 } = {}) {
  return (args) => new Promise((resolve, reject) => {
    const child = execFile(command, [...prefix, ...args], { encoding: "utf8", timeout, windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)));
    child.stdin?.end();
  });
}
const defaultGit = gitRunner();
// Repositories at or below a folder, a few levels deep. null: too many entries to check.
function nestedRepos(folder, depth = 3, budget = { left: 2000 }) {
  const found = [];
  let entries;
  try { entries = readdirSync(folder, { withFileTypes: true }); } catch { return found; }
  if ((budget.left -= entries.length) < 0) return null;
  for (const entry of entries) {
    if (entry.name === ".git") found.push(folder);
    else if (entry.isDirectory() && !entry.isSymbolicLink() && depth > 0 && entry.name !== "node_modules") {
      const more = nestedRepos(join(folder, entry.name), depth - 1, budget);
      if (more === null) return null;
      found.push(...more);
    }
  }
  return found;
}

// Returns a reason to keep the folder, or null when deleting it loses nothing git can see.
export async function workInFolder(folder, git = defaultGit) {
  const run = async (args) => {
    try { return { ok: true, out: String(await git(args)) }; } catch { return { ok: false, out: "" }; }
  };
  const repos = new Set();
  const top = await run(["-C", folder, "rev-parse", "--show-toplevel"]);
  if (top.ok && top.out.trim()) repos.add(top.out.trim());
  const nested = nestedRepos(folder);
  if (nested === null) return "it holds too many files for Council to check for unsaved work";
  for (const repo of nested) repos.add(repo);
  const here = realOrSelf(folder);
  for (const repo of repos) {
    // Explicit flags, so a user setting such as status.showUntrackedFiles=no can't hide work.
    const status = await run(["-C", repo, "status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=none", "--", inside(here, realOrSelf(repo)) ? "." : here]);
    if (!status.ok) return "it holds a git repository Council couldn't check";
    if (status.out.trim()) return "it has uncommitted changes";
    const worktrees = await run(["-C", repo, "worktree", "list", "--porcelain"]);
    if (!worktrees.ok) return "it holds a git repository Council couldn't check";
    if (worktrees.out.split(/\r?\n/).filter((line) => line.startsWith("worktree ")).length > 1)
      return "its repository has another worktree, where a background session may have left edits";
    // A repository inside the folder goes with it: keep it if it has commits no remote holds.
    if (inside(here, realOrSelf(repo))) {
      const unpushed = await run(["-C", repo, "log", "--branches", "--not", "--remotes", "--oneline", "-n", "1"]);
      if (!unpushed.ok) return "it holds a git repository Council couldn't check";
      if (unpushed.out.trim()) return "it holds commits that no remote has";
    }
  }
  return null;
}
