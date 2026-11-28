#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { seedPersonas } from "../src/persona.js";
import { home } from "../src/config.js";
import { saveSettings } from "../src/settings.js";
import { chooseInstallPort, portArgument } from "./install-port.mjs";
import {
  confirmReinstall,
  isInstalled,
  removeLegacyLaunchers,
} from "./install-support.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const skipLink = args.has("--no-link");
const skipInstall = args.has("--no-install");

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
  const options = {
    cwd: root,
    stdio: capture ? "pipe" : "inherit",
    encoding: "utf8",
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
portArgument(process.argv.slice(2));
const globalPrefix = skipLink ? "" : runNpm(["prefix", "--global"], true);
const prefix = isAbsolute(globalPrefix) ? globalPrefix : "";
if (isInstalled(root, prefix)) {
  if (!(await confirmReinstall({ yes: args.has("--yes") || args.has("-y") }))) {
    console.log("Installation left unchanged. Launch with: npm run launch");
    process.exit(0);
  }
}
console.log(`Installing Council of Bots from ${root}`);
const selectedPort = await chooseInstallPort(home, {
  args: process.argv.slice(2),
});

if (!skipInstall) {
  const installCmd = existsSync(join(root, "package-lock.json"))
    ? ["ci"]
    : ["install"];
  console.log(`\n1/3 Installing dependencies (npm ${installCmd.join(" ")})...`);
  const code = runNpm(installCmd);
  if (code !== 0) process.exit(code);
} else {
  console.log("\n1/3 Skipping dependency install (--no-install).");
}

console.log(
  "\n2/3 Seeding local personas directory from persona-templates/...",
);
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
    `Local personas directory is already initialized at ${seeded.dir} (existing edits preserved).`,
  );
}

let linked = false;
if (!skipLink) {
  console.log(
    "\n3/3 Linking global CLI commands (council, council-of-bots)...",
  );
  const removed = removeLegacyLaunchers(prefix);
  if (removed.length)
    console.log(
      "Replacing legacy Converso CLI launchers with Council of Bots launchers.",
    );
  const linkCode = runNpm(["link"]);
  if (linkCode === 0) {
    linked = true;
  } else {
    console.warn(
      "\nCould not link global CLI commands. See the npm error above for the cause.",
    );
    console.warn(
      "You can still launch Council of Bots from this directory with: npm run launch",
    );
    console.warn(
      "Or configure a user-owned npm prefix and re-run the installer.",
    );
  }
} else {
  console.log("\n3/3 Skipping global link (--no-link).");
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
  linked
    ? "Launch the server and open the UI anytime with:\n\n  council\n\n(or: council-of-bots)"
    : "Launch the server and open the UI from this folder with:\n\n  npm run launch\n\n(or: node bin/council-of-bots.js)",
);
