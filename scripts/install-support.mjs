import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

export function isInstalled(root, prefix, platform = process.platform) {
  if (existsSync(join(root, "node_modules", ".package-lock.json"))) return true;
  if (!prefix) return false;
  const modules =
    platform === "win32"
      ? join(prefix, "node_modules")
      : join(prefix, "lib", "node_modules");
  return ["council-of-bots", "converso"].some((name) =>
    existsSync(join(modules, "@burnsbert", name, "package.json")),
  );
}

async function ask(question, { input, output, defaultYes }) {
  const prompt = createInterface({ input, output });
  try {
    const answer = (await prompt.question(question)).trim();
    return answer ? /^(y|yes)$/i.test(answer) : defaultYes;
  } catch (error) {
    if (error.code === "ABORT_ERR" || error.code === "ERR_USE_AFTER_CLOSE")
      return false;
    throw error;
  } finally {
    prompt.close();
  }
}

export async function confirmReinstall({
  yes = false,
  input = process.stdin,
  output = process.stdout,
} = {}) {
  if (yes) return true;
  if (!input.isTTY) {
    output.write(
      "Council of Bots is already installed. Use --yes to rerun the installation non-interactively.\n",
    );
    return false;
  }
  return ask(
    "Council of Bots is already installed. Would you like to rerun the installation? [y/N] ",
    { input, output, defaultYes: false },
  );
}

// The commands live in <clone>/.council/bin and run the CLI on the Node.js the
// installer used, so switching Node versions later (nvm, Homebrew) can't break
// them. Windows gets .cmd files for PowerShell and cmd plus extensionless sh
// files for Git Bash, which is also what Claude Code runs commands in.
export const commandNames = ["council", "council-of-bots", "converso"];

export function commandDir(root) {
  return join(root, ".council", "bin");
}

const shQuote = (text) => `'${text.replaceAll("'", "'\\''")}'`;

export function writeCommands(root, node, platform = process.platform) {
  const dir = commandDir(root);
  mkdirSync(dir, { recursive: true });
  const cli = join(root, "bin", "council-of-bots.js");
  const win = platform === "win32";
  const slashes = (path) => (win ? path.replaceAll("\\", "/") : path);
  const sh = `#!/bin/sh\nexec ${shQuote(slashes(node))} ${shQuote(slashes(cli))} "$@"\n`;
  // %~dp0 keeps the .cmd working in folders whose names cmd.exe would misread
  // in a batch file, such as ones with non-ASCII characters.
  const own = join(root, ".council", "node", "node.exe");
  const cmdNode =
    node.toLowerCase() === own.toLowerCase()
      ? "%~dp0..\\node\\node.exe"
      : node.replaceAll("%", "%%");
  const cmd = `@echo off\r\n"${cmdNode}" "%~dp0..\\..\\bin\\council-of-bots.js" %*\r\n`;
  for (const name of commandNames) {
    writeFileSync(join(dir, name), sh);
    if (!win) chmodSync(join(dir, name), 0o755);
    if (win) writeFileSync(join(dir, `${name}.cmd`), cmd);
  }
  return dir;
}

// macOS and Linux: a marked block in the login shell's startup file.
const begin = "# >>> council-of-bots >>>";
const end = "# <<< council-of-bots <<<";

// Removes every complete marked block, plus the blank line added before it.
function stripBlocks(text) {
  const lines = text.split("\n");
  for (;;) {
    const first = lines.indexOf(begin);
    const last = first < 0 ? -1 : lines.indexOf(end, first);
    if (last < 0) return lines.join("\n");
    const blank = first > 0 && lines[first - 1] === "" ? 1 : 0;
    lines.splice(first - blank, last - first + 1 + blank);
  }
}

export function shellStartupFile({
  shell = process.env.SHELL,
  home = homedir(),
  platform = process.platform,
  zdotdir = process.env.ZDOTDIR,
} = {}) {
  const name = basename(shell || (platform === "darwin" ? "zsh" : "bash"));
  if (name === "zsh") return join(zdotdir || home, ".zshrc");
  if (name !== "bash") return null;
  if (platform !== "darwin") return join(home, ".bashrc");
  // macOS terminals start login shells, which read only the first of these.
  return (
    [".bash_profile", ".bash_login", ".profile"]
      .map((file) => join(home, file))
      .find((file) => existsSync(file)) ?? join(home, ".bash_profile")
  );
}

export function pathBlock(dir) {
  const quoted = dir.replace(/["\\$`]/g, "\\$&");
  return `${begin}\nexport PATH="${quoted}:$PATH"\n${end}\n`;
}

// Startup files are handled byte for byte (latin1), so text in any encoding
// outside the block comes back unchanged. The block itself is UTF-8.
const readText = (file) =>
  existsSync(file) ? readFileSync(file, "latin1") : "";
const writeText = (file, text) => writeFileSync(file, text, "latin1");
const blockText = (dir) =>
  Buffer.from(pathBlock(dir), "utf8").toString("latin1");

export function hasPathBlock(file, dir) {
  return readText(file).includes(blockText(dir));
}

export function addPathBlock(file, dir) {
  const rest = stripBlocks(readText(file));
  const base = rest === "" ? "" : `${rest.endsWith("\n") ? rest : `${rest}\n`}\n`;
  writeText(file, base + blockText(dir));
}

export function removePathBlock(file) {
  const text = readText(file);
  const rest = stripBlocks(text);
  if (rest === text) return false;
  writeText(file, rest);
  return true;
}

export function startupFilesWithBlock(
  home = homedir(),
  zdotdir = process.env.ZDOTDIR,
) {
  return [
    join(zdotdir || home, ".zshrc"),
    ...[".bashrc", ".bash_profile", ".bash_login", ".profile"].map((file) =>
      join(home, file),
    ),
  ].filter((file) => {
    const text = readText(file);
    return stripBlocks(text) !== text;
  });
}

// Windows: the user PATH in the registry, through scripts/windows-path.ps1.
export function windowsUserPath(mode, dir) {
  const env = { ...process.env, COUNCIL_PATH_MODE: mode, COUNCIL_PATH_DIR: dir };
  // A PowerShell 7 module path stops Windows PowerShell 5.1 loading its own.
  for (const key of Object.keys(env))
    if (key.toLowerCase() === "psmodulepath") delete env[key];
  const script = fileURLToPath(new URL("./windows-path.ps1", import.meta.url));
  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script],
    { env, encoding: "utf8" },
  );
  const answer = (result.stdout || "").trim().split(/\r?\n/).pop();
  if (result.status !== 0 || !answer)
    throw new Error(
      (result.stderr || result.error?.message || "PowerShell failed").trim(),
    );
  return answer;
}

// Offers to put the commands on PATH. Returns true when they are on it.
export async function offerPath(
  dir,
  {
    add = false,
    platform = process.platform,
    input = process.stdin,
    output = process.stdout,
    startupFile = shellStartupFile(),
  } = {},
) {
  const say = (text) => output.write(`${text}\n`);
  const where =
    platform === "win32" ? "your user PATH" : startupFile ?? "your shell startup file";
  if (platform !== "win32" && !startupFile) {
    say(`Your shell isn't zsh or bash, so add this folder to PATH yourself:\n  ${dir}`);
    return false;
  }
  let present;
  try {
    present =
      platform === "win32"
        ? windowsUserPath("check", dir) === "present"
        : hasPathBlock(startupFile, dir);
  } catch (error) {
    say(`Could not read ${where} (${error.message}). Add this folder to PATH yourself:\n  ${dir}`);
    return false;
  }
  if (present) {
    say(`Council's command folder is already in ${where}.`);
    return true;
  }
  if (!add) {
    if (!input.isTTY) {
      say(`To run "council" from any terminal, add ${dir} to PATH (or rerun with --add-path).`);
      return false;
    }
    const yes = await ask(
      `\nAdd Council's command folder to ${where} so "council" works in new terminals?\n` +
        `You can undo this anytime with --remove-path. [Y/n] `,
      { input, output, defaultYes: true },
    );
    if (!yes) {
      say(`PATH left unchanged. To add it later, rerun the installer with --add-path.`);
      return false;
    }
  }
  try {
    if (platform === "win32") windowsUserPath("add", dir);
    else addPathBlock(startupFile, dir);
  } catch (error) {
    say(`Could not update ${where} (${error.message}). Add this folder to PATH yourself:\n  ${dir}`);
    return false;
  }
  say(`Added ${dir} to ${where}.`);
  return true;
}

export function removeFromPath(
  dir,
  {
    platform = process.platform,
    output = process.stdout,
    home = homedir(),
    zdotdir = process.env.ZDOTDIR,
  } = {},
) {
  const say = (text) => output.write(`${text}\n`);
  if (platform === "win32") {
    say(
      windowsUserPath("remove", dir) === "removed"
        ? `Removed ${dir} from your user PATH.`
        : "Council's command folder was not on your user PATH.",
    );
    return;
  }
  const files = startupFilesWithBlock(home, zdotdir);
  for (const file of files) {
    removePathBlock(file);
    say(`Removed Council's PATH lines from ${file}.`);
  }
  if (!files.length) say("No shell startup file had Council's PATH lines.");
}
