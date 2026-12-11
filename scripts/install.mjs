#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { seedPersonas } from "../src/persona.js";
import { home } from "../src/config.js";
import { saveSettings } from "../src/settings.js";
import { chooseInstallPort, portArgument } from "./install-port.mjs";
import {
  commandDir,
  confirmReinstall,
  isInstalled,
  offerPath,
  removeFromPath,
  writeCommands,
} from "./install-support.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
// --no-link keeps its old meaning: no commands at all (tests use it).
const skipCommands = args.has("--no-link");
const skipPath = skipCommands || args.has("--no-path");
const skipInstall = args.has("--no-install");
// install.sh passes the Node.js it chose: on macOS and Linux process.execPath
// can be a versioned path (Homebrew's Cellar) that disappears on upgrade. On
// Windows process.execPath keeps the path Node.js was started by.
const node =
  process.platform === "win32"
    ? process.execPath
    : process.env.COUNCIL_NODE || process.execPath;
const bin = commandDir(root);
const command = join(bin, process.platform === "win32" ? "council.cmd" : "council");

function parseNodeVersion(version) {
  const [major = 0, minor = 0, patch = 0] = version
    .replace(/^v/, "")
    .split(".")
    .map(Number);
  return { major, minor, patch };
}

function checkNodeVersion() {
  const { major, minor } = parseNodeVersion(process.version);
  if (major < 22 || (major === 22 && minor < 13)) {
    console.error(
      `Council of Bots requires Node.js 22.13.0 or newer (detected ${process.version}).`,
    );
    console.error("Install Node.js 22.13+ or 24 LTS from https://nodejs.org/");
    process.exit(1);
  }
}

function runNpm(npmArgs, capture = false) {
  const isWin = process.platform === "win32";
  // Use the npm that ships with this Node.js, not whichever is first on PATH,
  // and let it trust certificates added to the OS (corporate proxies). Its
  // "update npm globally" notice would be wrong advice for Council's own copy.
  const env = { ...process.env, npm_config_update_notifier: "false" };
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  env[pathKey] = `${dirname(node)}${delimiter}${env[pathKey] ?? ""}`;
  if (process.allowedNodeEnvironmentFlags.has("--use-system-ca"))
    env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ""} --use-system-ca`.trim();
  const options = {
    cwd: root,
    stdio: capture ? "pipe" : "inherit",
    encoding: "utf8",
    env,
  };
  const result = isWin
    ? spawnSync(
        process.env.ComSpec || "cmd.exe",
        ["/d", "/s", "/c", "npm", ...npmArgs],
        options,
      )
    : spawnSync("npm", npmArgs, options);
  if (result.error) throw result.error;
  if (capture) return result.status === 0 ? result.stdout.trim() : "";
  return result.status ?? 1;
}

checkNodeVersion();
if (args.has("--remove-path")) {
  removeFromPath(bin);
  process.exit(0);
}
if (args.has("--add-path")) {
  writeCommands(root, node);
  process.exit((await offerPath(bin, { add: true })) ? 0 : 1);
}
portArgument(process.argv.slice(2));
// Installs from before .council/bin existed get the commands on a rerun.
if (isInstalled(root, "") && (skipCommands || existsSync(command))) {
  if (!(await confirmReinstall({ yes: args.has("--yes") || args.has("-y") }))) {
    console.log("Installation left unchanged. Launch with: council");
    process.exit(0);
  }
}
console.log(`Installing Council of Bots from ${root}`);
const selectedPort = await chooseInstallPort(home, {
  args: process.argv.slice(2),
  keepSaved: args.has("--yes") || args.has("-y"),
});

if (!skipInstall) {
  const installCmd = existsSync(join(root, "package-lock.json"))
    ? ["ci", "--include=optional"]
    : ["install", "--include=optional"];
  console.log(`\n1/3 Installing dependencies (npm ${installCmd.join(" ")})...`);
  const code = runNpm(installCmd);
  if (code !== 0) process.exit(code);
} else {
  console.log("\n1/3 Skipping dependency install (--no-install).");
}

console.log("\n2/3 Seeding user personas directory from persona-templates/...");
const seeded = seedPersonas();
if (seeded.copied.length) {
  console.log(
    `Copied ${seeded.copied.length} default persona${seeded.copied.length === 1 ? "" : "s"} into ${seeded.dir}`,
  );
}
if (seeded.updated.length) {
  console.log(
    `Updated ${seeded.updated.length} unchanged default persona${seeded.updated.length === 1 ? "" : "s"} in ${seeded.dir}`,
  );
}
if (seeded.retired.length) {
  console.log(
    `Retired ${seeded.retired.length} unchanged removed default persona${seeded.retired.length === 1 ? "" : "s"} in ${seeded.dir}`,
  );
}
if (!seeded.copied.length && !seeded.updated.length && !seeded.retired.length) {
  console.log(
    `User personas directory is already initialized at ${seeded.dir} (existing edits preserved).`,
  );
}

let onPath = false;
if (skipCommands) {
  console.log("\n3/3 Skipping the council command (--no-link).");
} else {
  console.log("\n3/3 Creating the council command...");
  writeCommands(root, node);
  console.log(`Created ${command}`);
  onPath = !skipPath && (await offerPath(bin));
}

saveSettings(home, { port: selectedPort });
console.log(
  `\nLocal server port saved: ${selectedPort}. Environment variables COUNCIL_PORT / CONVERSO_PORT override this setting.`,
);
console.log("\nInstallation complete!");
console.log(
  "If the server is already running, restart it to use the saved port.",
);
console.log(
  onPath
    ? "Launch the server and open the UI from a new terminal with:\n\n  council\n\n(or: council-of-bots)"
    : `Launch the server and open the UI with:\n\n  ${command}`,
);
