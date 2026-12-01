#!/usr/bin/env node
import { spawn } from "node:child_process";
import {
  openSync,
  closeSync,
  existsSync,
  readFileSync,
  mkdirSync,
  copyFileSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import {
  home,
  ensureHome,
  runtime,
  request,
  openTarget,
  fileUrl,
} from "../src/config.js";

const self = fileURLToPath(import.meta.url);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
export async function live() {
  const r = runtime();
  if (!r) return null;
  try {
    const health = await fetch(r.url + "/api/health", {
      signal: AbortSignal.timeout(1000),
    }).then((r) => r.json());
    return (health.service === "council-of-bots" ||
      health.service === "converso") &&
      health.instance === r.instance
      ? r
      : null;
  } catch {
    return null;
  }
}
export async function start() {
  let r = await live();
  if (r) return r;
  ensureHome();
  const log = openSync(join(home, "server.log"), "a");
  const child = spawn(process.execPath, [self, "serve"], {
    detached: true,
    stdio: ["ignore", log, log],
    windowsHide: true,
    env: process.env,
  });
  closeSync(log);
  let spawnError;
  child.once("error", (e) => {
    spawnError = e;
  });
  child.unref();
  async function discardCandidate() {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid)
      return;
    const waitExit = (ms) => {
      let timer;
      return Promise.race([
        new Promise((resolve) => child.once("exit", resolve)),
        new Promise((resolve) => {
          timer = setTimeout(resolve, ms);
        }),
      ]).finally(() => clearTimeout(timer));
    };
    try {
      child.kill("SIGTERM");
    } catch {}
    await waitExit(2000);
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {}
      await waitExit(1000);
    }
  }
  for (let i = 0; i < 100; i++) {
    if (spawnError) throw spawnError;
    await pause(100);
    r = await live();
    if (r) {
      // This invocation may have lost a simultaneous launch. Do not leave its
      // retrying child alive to take over unexpectedly during a later stop.
      if (r.pid !== child.pid) await discardCandidate();
      return r;
    }
  }
  await discardCandidate();
  const logPath = join(home, "server.log");
  const detail = existsSync(logPath)
    ? readFileSync(logPath, "utf8").slice(-4000)
    : "No server log was created.";
  throw new Error(`Server did not start. Inspect ${logPath}\n${detail}`);
}
async function stop() {
  const r = await live();
  if (!r) return;
  await request("/api/shutdown", {}, r.token, r.url);
  for (let i = 0; i < 100; i++) {
    if (!(await live())) return;
    await pause(100);
  }
  throw new Error("Server did not stop; no replacement was started");
}
async function setup(engine) {
  const dirs = {
    codex: ".codex",
    claude: ".claude",
    gemini: ".gemini",
    antigravity: ".gemini/config",
    cursor: ".cursor",
    grok: ".grok",
    opencode: ".config/opencode",
    opencode2: ".config/opencode",
    copilot: ".copilot",
    vibe: ".vibe",
  };
  if (!dirs[engine])
    throw new Error(
      "Use setup codex|claude|gemini|antigravity|cursor|grok|opencode|opencode2|copilot|vibe",
    );
  const dest = join(homedir(), dirs[engine], "skills", "council-of-bots");
  mkdirSync(dest, { recursive: true });
  copyFileSync(
    fileURLToPath(
      new URL("../skills/council-of-bots/SKILL.md", import.meta.url),
    ),
    join(dest, "SKILL.md"),
  );
  // Print an exact configuration snippet: preserve all existing host settings.
  const command = process.execPath,
    args = [self, "mcp"];
  console.log(`Skill installed: ${fileUrl(join(dest, "SKILL.md"))}`);
  if (engine === "codex" || engine === "grok") {
    const file =
      engine === "codex" ? "~/.codex/config.toml" : "~/.grok/config.toml";
    console.log(
      `Add to ${file}:\n\n[mcp_servers.council_of_bots]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\ntool_timeout_sec = 60\n`,
    );
  } else if (engine === "vibe") {
    console.log(
      `Add to ~/.vibe/config.toml:\n\n[[mcp_servers]]\nname = "council-of-bots"\ntransport = "stdio"\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\n`,
    );
  } else if (engine === "copilot") {
    console.log(
      `Merge into ~/.copilot/mcp-config.json:\n${JSON.stringify({ mcpServers: { "council-of-bots": { type: "local", command, args, tools: ["*"] } } }, null, 2)}`,
    );
  } else if (engine === "opencode" || engine === "opencode2") {
    const localServer = {
      type: "local",
      command: [command, ...args],
      enabled: true,
    };
    console.log(
      `Merge into ~/.config/opencode/opencode.json (OpenCode v1):\n${JSON.stringify({ mcp: { "council-of-bots": localServer } }, null, 2)}\n\nOr for OpenCode v2:\n${JSON.stringify({ mcp: { servers: { "council-of-bots": localServer } } }, null, 2)}\n\nOr run: opencode2 mcp add --global council-of-bots -- ${JSON.stringify(command)} ${args.map((a) => JSON.stringify(a)).join(" ")}`,
    );
  } else {
    const target =
      engine === "claude"
        ? "~/.claude.json (user scope)"
        : engine === "gemini"
          ? "~/.gemini/settings.json"
          : engine === "cursor"
            ? "~/.cursor/mcp.json"
            : "~/.gemini/config/mcp_config.json";
    console.log(
      `Merge into ${target}:\n${JSON.stringify({ mcpServers: { "council-of-bots": { command, args } } }, null, 2)}`,
    );
  }
  console.log(
    "Restart the agent host after adding the configuration. See README for native add commands and channel support.",
  );
}
export async function main() {
  const [command = "launch", ...args] = process.argv.slice(2);
  if (["--version", "-v", "version"].includes(command)) {
    console.log(
      JSON.parse(
        readFileSync(new URL("../package.json", import.meta.url), "utf8"),
      ).version,
    );
    return;
  }
  if (command === "serve") {
    const { startServer } = await import("../src/server.js");
    const s = await startServer();
    console.log(`Council of Bots listening at ${s.url}`);
    process.once("SIGTERM", () => s.close());
    process.once("SIGINT", () => s.close());
    await s.closed;
    return;
  }
  if (command === "mcp") {
    const { runMcp } = await import("../src/mcp.js");
    await runMcp({ channels: args.includes("--claude-channel") });
    return;
  }
  if (command === "channel-request") {
    const { channelRequestCli } = await import("../src/channel-access.js");
    return channelRequestCli();
  }
  if (command === "notifications") {
    const { notificationCli } = await import("../src/notification-client.js");
    return notificationCli(args);
  }
  if (command === "setup") return setup(args[0]);
  if (command === "seed-personas" || command === "seed-souls") {
    const { seedPersonas } = await import("../src/persona.js");
    try {
      const result = seedPersonas(undefined, {
        restoreMissing: args.includes("--restore"),
      });
      if (result.copied.length)
        console.log(
          `Seeded ${result.copied.length} default persona${result.copied.length === 1 ? "" : "s"} into ${result.dir}`,
        );
      if (result.updated.length)
        console.log(
          `Updated ${result.updated.length} unchanged default persona${result.updated.length === 1 ? "" : "s"} in ${result.dir}`,
        );
      if (result.retired.length)
        console.log(
          `Retired ${result.retired.length} unchanged removed default persona${result.retired.length === 1 ? "" : "s"} in ${result.dir}`,
        );
    } catch (e) {
      if (e.code === "EACCES" || e.code === "EROFS" || e.code === "EPERM") {
        console.error(
          `Skipped seeding personas into read-only directory: ${e.message}`,
        );
        return;
      }
      throw e;
    }
    return;
  }
  if (command === "personas" || command === "souls") {
    const { examplePersonas } = await import("../src/persona.js");
    for (const s of examplePersonas())
      console.log(`${s.name}${s.focus ? ` — ${s.focus}` : ""}\n${s.fileUrl}\n`);
    return;
  }
  if (command === "stop") {
    await stop();
    console.log("Council of Bots stopped.");
    return;
  }
  if (command === "status") {
    const r = await live();
    console.log(
      r ? `Council of Bots running at ${r.url}` : "Council of Bots is stopped.",
    );
    return;
  }
  if (command === "restart") await stop();
  if (
    ["start", "restart", "open", "launch", "create", "rooms"].includes(command)
  ) {
    const alreadyRunning =
      (command === "open" || command === "launch") && !!(await live());
    const r = await start();
    if (command === "open" || command === "launch") {
      if (!args.includes("--no-open")) {
        try {
          await openTarget(r.url);
        } catch (e) {
          console.error(`Could not open browser automatically: ${e.message}`);
        }
      }
      console.log(
        alreadyRunning
          ? `Council of Bots is already running at ${r.url}`
          : `Council of Bots started at ${r.url}`,
      );
      console.log(fileUrl(join(home, "open.html")));
      return;
    }
    if (command === "rooms") {
      console.log(
        JSON.stringify(
          await request("/api/rooms", undefined, r.token, r.url),
          null,
          2,
        ),
      );
      return;
    }
    if (command === "create") {
      let roundBudget;
      const titleParts = [];
      for (let i = 0; i < args.length; i++) {
        if (args[i] === "--rounds") {
          roundBudget = Number(args[++i]);
          if (
            !Number.isInteger(roundBudget) ||
            roundBudget < 1 ||
            roundBudget > 50
          )
            throw new Error("--rounds must be an integer between 1 and 50");
        } else if (args[i].startsWith("--rounds=")) {
          roundBudget = Number(args[i].slice(9));
          if (
            !Number.isInteger(roundBudget) ||
            roundBudget < 1 ||
            roundBudget > 50
          )
            throw new Error("--rounds must be an integer between 1 and 50");
        } else titleParts.push(args[i]);
      }
      const result = await request(
        "/api/rooms",
        {
          title: titleParts.join(" ") || "New conversation",
          ...(roundBudget !== undefined ? { roundBudget } : {}),
        },
        r.token,
        r.url,
      );
      console.log(
        `Created ${result.room.title}\nRoom: ${result.room.id}\nRound budget: ${result.room.roundBudget}\n${r.url}/#room=${result.room.id}\n${result.folderUrl}`,
      );
      return;
    }
    console.log(
      `Council of Bots running at ${r.url}\n${fileUrl(join(home, "open.html"))}`,
    );
    return;
  }
  console.log(
    'Council of Bots — local collaboration for agents and humans\n\n  council-of-bots                          Start server (if needed) and open UI in default browser\n  council-of-bots launch | open [--no-open]\n  council-of-bots start | restart | stop | status\n  council-of-bots create [--rounds N] "Design discussion"\n  council-of-bots rooms\n  council-of-bots personas\n  council-of-bots seed-personas [--restore]\n  council-of-bots setup codex|claude|gemini|antigravity|cursor|grok|opencode|opencode2|copilot|vibe\n  council-of-bots notifications             Enable alerts for this session (JSON on stdin)\n  council-of-bots mcp [--claude-channel]\n\nAliases: council, converso. Environment: COUNCIL_HOME (or CONVERSO_HOME), COUNCIL_PORT (default 4317), COUNCIL_PERSONAS_DIR. Node >=22.13.',
  );
  if (command !== "help" && command !== "--help" && command !== "-h")
    process.exitCode = 1;
}
let isMain = false;
try {
  isMain =
    !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(self);
} catch {}
if (isMain)
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
