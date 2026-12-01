import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const source = fileURLToPath(new URL("../", import.meta.url));
const win = process.platform === "win32";
const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.com",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.com",
  GIT_CONFIG_NOSYSTEM: "1",
};
const put = (path, text, mode) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  if (mode) chmodSync(path, mode);
};
const git = (cwd, ...args) => exec("git", args, { cwd, env: gitEnv });
const packageJson = (version) =>
  JSON.stringify({ name: "fixture", version, private: true }, null, 2) + "\n";

// A repository with the real update scripts and stand-ins for the installer
// and the council command, which log what they were asked to do.
async function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), "council-update-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const origin = join(base, "origin");
  const app = join(base, "app");
  mkdirSync(origin);
  await git(origin, "init", "-q", "-b", "main");
  if (win) {
    copyFileSync(join(source, "update.ps1"), join(origin, "update.ps1"));
    copyFileSync(join(source, "update.cmd"), join(origin, "update.cmd"));
    put(
      join(origin, "install.ps1"),
      'Add-Content -LiteralPath (Join-Path $PSScriptRoot "log.txt") -Value ("install " + ($args -join " "))\r\nexit 0\r\n',
    );
  } else {
    copyFileSync(join(source, "update.sh"), join(origin, "update.sh"));
    chmodSync(join(origin, "update.sh"), 0o755);
    put(join(origin, "install.sh"), '#!/bin/sh\necho "install $*" >> "$(dirname "$0")/log.txt"\n', 0o755);
  }
  put(join(origin, ".gitignore"), ".council/\nlog.txt\n");
  put(join(origin, "package.json"), packageJson("1.0.0"));
  await git(origin, "add", "-A");
  await git(origin, "commit", "-q", "-m", "1.0.0");
  await git(base, "clone", "-q", origin, app);
  if (win) {
    put(
      join(app, ".council", "bin", "council.cmd"),
      [
        "@echo off",
        'echo council %*>>"%~dp0..\\..\\log.txt"',
        'if "%1"=="status" if exist "%~dp0..\\running" (echo Council of Bots running at http://127.0.0.1:1) else (echo Council of Bots is stopped.)',
        'if "%1"=="stop" del "%~dp0..\\running" 2>nul',
        'if "%1"=="start" type nul>"%~dp0..\\running"',
        "exit /b 0",
        "",
      ].join("\r\n"),
    );
  } else {
    put(
      join(app, ".council", "bin", "council"),
      `#!/bin/sh
here=$(dirname "$0")
echo "council $*" >> "$here/../../log.txt"
case "$1" in
  status) if [ -f "$here/../running" ]; then echo "Council of Bots running at http://127.0.0.1:1"; else echo "Council of Bots is stopped."; fi ;;
  stop) rm -f "$here/../running" ;;
  start) touch "$here/../running"; echo "Council of Bots started" ;;
esac
`,
      0o755,
    );
  }
  const release = async (version, change) => {
    put(join(origin, "package.json"), packageJson(version));
    change?.(origin);
    await git(origin, "add", "-A");
    await git(origin, "commit", "-q", "-m", version);
  };
  const update = (...args) =>
    (win
      ? exec(process.env.ComSpec || "cmd.exe", ["/d", "/c", join(app, "update.cmd"), ...args], { cwd: app, env: gitEnv })
      : exec(join(app, "update.sh"), args, { cwd: app, env: gitEnv })
    ).then(
      (r) => ({ code: 0, out: r.stdout + r.stderr }),
      (e) => ({ code: e.code, out: (e.stdout || "") + (e.stderr || "") }),
    );
  // Everything the stand-ins did, except status checks.
  const log = () =>
    existsSync(join(app, "log.txt"))
      ? readFileSync(join(app, "log.txt"), "utf8")
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line && line !== "council status")
      : [];
  const clearLog = () => rmSync(join(app, "log.txt"), { force: true });
  const running = (on) =>
    on
      ? writeFileSync(join(app, ".council", "running"), "")
      : rmSync(join(app, ".council", "running"), { force: true });
  const head = async (cwd) => (await git(cwd, "rev-parse", "HEAD")).stdout.trim();
  return { origin, app, release, update, log, clearLog, running, head };
}

test("update pulls, reinstalls without questions and restarts only what was running", { timeout: 120000 }, async (t) => {
  const f = await fixture(t);

  let r = await f.update();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /already up to date \(version 1\.0\.0\)/);
  assert.deepEqual(f.log(), []);

  // Stopped server: update and reinstall, leave it stopped.
  await f.release("1.1.0");
  r = await f.update();
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(f.log(), ["install --yes --no-path"]);
  assert.match(r.out, /updated from 1\.0\.0 to 1\.1\.0\. Start it with: council/);
  assert.equal(await f.head(f.app), await f.head(f.origin));

  // Running server, --yes: stop, reinstall, start. The update also rewrites
  // the update script itself while it runs, shifting every line.
  f.clearLog();
  f.running(true);
  const script = win ? "update.cmd" : "update.sh";
  await f.release("1.2.0", (dir) => {
    const path = join(dir, script);
    const text = readFileSync(path, "utf8");
    const comment = win ? "rem " + "x".repeat(200) + "\r\n" : "# " + "x".repeat(200) + "\n";
    const firstLineEnd = text.indexOf("\n") + 1;
    writeFileSync(path, text.slice(0, firstLineEnd) + comment.repeat(5) + text.slice(firstLineEnd));
  });
  r = await f.update("--yes");
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(f.log(), ["council stop", "install --yes --no-path", "council start"]);
  assert.match(r.out, /updated from 1\.1\.0 to 1\.2\.0 and restarted/);

  // Running server without --yes and no terminal to ask: refuse, change nothing.
  f.clearLog();
  await f.release("1.3.0");
  const before = await f.head(f.app);
  r = await f.update();
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /--yes/);
  assert.equal(await f.head(f.app), before);
  assert.deepEqual(f.log(), []);

  // Unknown option.
  r = await f.update("--bogus");
  assert.equal(r.code, 2, r.out);
});

test("update stops before touching anything when git can't apply the update cleanly", { timeout: 120000 }, async (t) => {
  const f = await fixture(t);
  f.running(true);

  // A local edit to a file the update changes.
  await f.release("1.1.0");
  const local = packageJson("1.0.0").replace("fixture", "my-local-edit");
  writeFileSync(join(f.app, "package.json"), local);
  const before = await f.head(f.app);
  let r = await f.update("--yes");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /could not apply the update/);
  assert.equal(await f.head(f.app), before);
  assert.equal(readFileSync(join(f.app, "package.json"), "utf8"), local);
  assert.deepEqual(f.log(), []);
  await git(f.app, "checkout", "--", "package.json");

  // A local commit that isn't in the remote branch.
  put(join(f.app, "mine.txt"), "local work\n");
  await git(f.app, "add", "mine.txt");
  await git(f.app, "commit", "-q", "-m", "local work");
  r = await f.update("--yes");
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /commits that aren't on origin\/main/);
  assert.deepEqual(f.log(), []);
});
