import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PassThrough } from "node:stream";
import {
  cpSync,
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  confirmReinstall,
  isInstalled,
  removeLegacyLaunchers,
} from "../scripts/install-support.mjs";

const exec = promisify(execFile);
const source = fileURLToPath(new URL("../", import.meta.url));
function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), "council-install-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function put(path, contents = "{}") {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}

test("detects existing local dependencies and both global package names", (t) => {
  const root = temporary(t);
  const prefix = temporary(t);
  assert.equal(isInstalled(root, prefix, "win32"), false);
  for (const platform of ["win32", "linux"]) {
    for (const name of ["converso", "council-of-bots"]) {
      const packagePath = join(
        prefix,
        ...(platform === "win32" ? [] : ["lib"]),
        "node_modules",
        "@burnsbert",
        name,
        "package.json",
      );
      put(packagePath);
      assert.equal(isInstalled(root, prefix, platform), true);
      rmSync(packagePath);
    }
  }
  put(join(root, "node_modules", ".package-lock.json"));
  assert.equal(isInstalled(root, ""), true);
});

test("rerun prompt defaults to no and accepts only an explicit yes", async () => {
  for (const [answer, expected] of [
    ["", false],
    ["n", false],
    ["no", false],
    ["anything", false],
    ["Y", true],
    [" yes ", true],
  ]) {
    const input = new PassThrough();
    input.isTTY = true;
    const output = new PassThrough();
    let text = "";
    output.on("data", (chunk) => {
      text += chunk;
    });
    const pending = confirmReinstall({ input, output });
    input.write(answer + "\n");
    assert.equal(await pending, expected);
    assert.match(text, /already installed.*rerun the installation\? \[y\/N\]/);
    input.destroy();
    output.destroy();
  }
});

test("non-interactive reruns decline unless --yes was given", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  assert.equal(await confirmReinstall({ input, output }), false);
  assert.match(output.read().toString(), /--yes/);
  assert.equal(await confirmReinstall({ yes: true, input, output }), true);
  input.destroy();
  output.destroy();
});

test("legacy Windows shims are removed without touching unrelated commands or package files", (t) => {
  const prefix = temporary(t);
  put(
    join(prefix, "converso.cmd"),
    '@ECHO off\n"%dp0%\\node_modules\\@burnsbert\\converso\\bin\\converso.js" %*',
  );
  put(
    join(prefix, "converso.ps1"),
    '& node "$basedir/node_modules/@burnsbert/converso/bin/converso.js" $args',
  );
  put(
    join(prefix, "converso"),
    'exec node "$basedir/node_modules/@burnsbert/converso/bin/converso.js" "$@"',
  );
  put(join(prefix, "council.cmd"), "unrelated command");
  const legacyPackage = join(
    prefix,
    "node_modules",
    "@burnsbert",
    "converso",
    "package.json",
  );
  put(legacyPackage);
  assert.equal(removeLegacyLaunchers(prefix, "win32").length, 3);
  assert.ok(existsSync(legacyPackage));
  assert.equal(
    readFileSync(join(prefix, "council.cmd"), "utf8"),
    "unrelated command",
  );
  assert.deepEqual(removeLegacyLaunchers(prefix, "win32"), []);
  for (const name of ["converso", "converso.cmd", "converso.ps1"])
    put(join(prefix, name), "unrelated command");
  assert.deepEqual(removeLegacyLaunchers(prefix, "win32"), []);
  assert.equal(
    readFileSync(join(prefix, "converso.cmd"), "utf8"),
    "unrelated command",
  );
});

test(
  "POSIX cleanup recognizes even dangling legacy links and preserves other links",
  { skip: process.platform === "win32" },
  (t) => {
    const prefix = temporary(t);
    mkdirSync(join(prefix, "bin"));
    const path = join(prefix, "bin", "converso");
    symlinkSync(
      "../lib/node_modules/@burnsbert/converso/bin/converso.js",
      path,
    );
    assert.deepEqual(removeLegacyLaunchers(prefix, "linux"), [path]);
    symlinkSync("../other-command.js", path);
    assert.deepEqual(removeLegacyLaunchers(prefix, "linux"), []);
  },
);

test("installer exits before changes on repeat runs and preserves personas on explicit reruns", async (t) => {
  const root = temporary(t);
  for (const path of [
    "scripts",
    "src/persona.js",
    "src/config.js",
    "src/settings.js",
    "src/channel-names.js",
    "persona-templates",
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    cpSync(join(source, path), join(root, path), { recursive: true });
  }
  put(join(root, "package.json"), '{"type":"module"}');
  const personas = join(root, "personas");
  const run = (...args) =>
    exec(
      process.execPath,
      [join(root, "scripts/install.mjs"), "--no-install", "--no-link", ...args],
      {
        env: {
          ...process.env,
          COUNCIL_HOME: join(root, "data"),
          COUNCIL_PERSONAS_DIR: personas,
        },
        timeout: 10000,
      },
    );
  assert.match((await run()).stdout, /Installation complete/);
  put(join(personas, "lucy.md"), "my customized persona");
  put(join(root, "node_modules", ".package-lock.json"));
  rmSync(join(personas, "harmony.md"));
  const declined = await run();
  assert.match(declined.stdout, /already installed/);
  assert.doesNotMatch(declined.stdout, /1\/3|2\/3|3\/3/);
  assert.equal(existsSync(join(personas, "harmony.md")), false);
  assert.match((await run("--yes")).stdout, /Installation complete/);
  assert.equal(
    readFileSync(join(personas, "lucy.md"), "utf8"),
    "my customized persona",
  );
  assert.equal(existsSync(join(personas, "harmony.md")), false);
  assert.match((await run("-y")).stdout, /Installation complete/);
});

test(
  "confirmed reinstall migrates legacy commands and can link again using an isolated npm prefix",
  { timeout: 60000 },
  async (t) => {
    const root = temporary(t);
    const prefix = temporary(t);
    for (const path of [
      "scripts",
      "src/persona.js",
      "src/config.js",
      "src/settings.js",
    "src/channel-names.js",
      "persona-templates",
    ]) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      cpSync(join(source, path), join(root, path), { recursive: true });
    }
    put(
      join(root, "package.json"),
      JSON.stringify({
        name: "@burnsbert/council-of-bots",
        version: "0.0.0",
        type: "module",
        bin: {
          council: "bin/council-of-bots.js",
          "council-of-bots": "bin/council-of-bots.js",
          converso: "bin/council-of-bots.js",
        },
      }),
    );
    put(
      join(root, "bin", "council-of-bots.js"),
      '#!/usr/bin/env node\nconsole.log("fixture CLI");\n',
    );
    const modules =
      process.platform === "win32"
        ? join(prefix, "node_modules")
        : join(prefix, "lib", "node_modules");
    put(join(modules, "@burnsbert", "converso", "package.json"));
    if (process.platform === "win32") {
      put(
        join(prefix, "converso.cmd"),
        '@ECHO off\n"%dp0%\\node_modules\\@burnsbert\\converso\\bin\\converso.js" %*',
      );
      put(
        join(prefix, "converso.ps1"),
        '& node "$basedir/node_modules/@burnsbert/converso/bin/converso.js" $args',
      );
      put(
        join(prefix, "converso"),
        'exec node "$basedir/node_modules/@burnsbert/converso/bin/converso.js" "$@"',
      );
    } else {
      mkdirSync(join(prefix, "bin"));
      symlinkSync(
        "../lib/node_modules/@burnsbert/converso/bin/converso.js",
        join(prefix, "bin", "converso"),
      );
    }
    const run = () =>
      exec(
        process.execPath,
        [join(root, "scripts/install.mjs"), "--yes", "--no-install"],
        {
          env: {
            ...process.env,
            npm_config_prefix: prefix,
            npm_config_cache: join(root, "npm-cache"),
            npm_config_audit: "false",
            npm_config_fund: "false",
            npm_config_update_notifier: "false",
            COUNCIL_PERSONAS_DIR: join(root, "personas"),
            COUNCIL_HOME: join(root, "data"),
          },
          timeout: 25000,
        },
      );
    const migrated = await run();
    assert.match(migrated.stdout, /Replacing legacy Converso/);
    assert.doesNotMatch(migrated.stderr, /EEXIST|Could not link/);
    assert.match(migrated.stdout, /Launch the server and open the UI anytime/);
    const repeated = await run();
    assert.doesNotMatch(repeated.stderr, /EEXIST|Could not link/);
    assert.match(repeated.stdout, /Launch the server and open the UI anytime/);
    const cli = await exec(process.execPath, [
      join(
        modules,
        "@burnsbert",
        "council-of-bots",
        "bin",
        "council-of-bots.js",
      ),
    ]);
    assert.equal(cli.stdout.trim(), "fixture CLI");
  },
);

test("macOS and Linux shell scripts use LF endings, bash 3.2-safe argument forwarding, and work end-to-end", async (t) => {
  for (const name of ["install.sh", "start.sh", "restart-server.sh"]) {
    const scriptPath = join(source, name);
    const script = readFileSync(scriptPath, "utf8");
    assert.ok(
      script.startsWith("#!/usr/bin/env bash\n"),
      `${name} needs bash shebang`,
    );
    assert.ok(!script.includes("\r\n"), `${name} must use LF line endings`);
    assert.ok(
      !script.includes('"$@"') || script.includes('${1+"$@"}'),
      `${name} must avoid bare "$@" under set -u for macOS bash 3.2`,
    );
  }
  if (process.platform === "win32") return;

  for (const name of ["install.sh", "start.sh", "restart-server.sh"])
    accessSync(join(source, name), constants.X_OK);

  for (const name of ["install.sh", "start.sh", "restart-server.sh"])
    await exec("bash", ["-n", join(source, name)], { timeout: 10000 });
  const root = temporary(t);
  for (const name of ["install.sh", "start.sh", "restart-server.sh"])
    cpSync(join(source, name), join(root, name));
  put(
    join(root, "package.json"),
    JSON.stringify({
      name: "fixture-start",
      type: "module",
      dependencies: { "dep-a": "^1.0.0" },
    }),
  );
  const log = join(root, "events.log");
  put(
    join(root, "scripts", "install.mjs"),
    `import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
appendFileSync(${JSON.stringify(log)}, "install:" + process.argv.slice(2).join(",") + "\\n");
mkdirSync(join(${JSON.stringify(root)}, "node_modules", "dep-a"), { recursive: true });
writeFileSync(join(${JSON.stringify(root)}, "node_modules", ".package-lock.json"), "{}");
writeFileSync(join(${JSON.stringify(root)}, "node_modules", "dep-a", "package.json"), "{}");
`,
  );
  put(
    join(root, "bin", "council-of-bots.js"),
    `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(log)}, "cli:" + process.argv.slice(2).join(",") + "\\n");
`,
  );
  // Zero-arg install.sh works under set -u.
  await exec(join(root, "install.sh"), [], { timeout: 15000 });
  // Already installed -> start.sh skips install and launches.
  await exec(join(root, "start.sh"), ["--no-open"], { timeout: 15000 });
  // Missing dependency -> start.sh runs install before launching.
  rmSync(join(root, "node_modules", "dep-a"), { recursive: true, force: true });
  await exec(join(root, "start.sh"), ["--no-open"], { timeout: 15000 });
  // Zero-arg restart-server.sh invokes restart.
  await exec(join(root, "restart-server.sh"), [], { timeout: 15000 });
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), [
    "install:",
    "cli:launch,--no-open",
    "install:--yes",
    "cli:launch,--no-open",
    "cli:restart",
  ]);
});

test(
  "Windows PowerShell scripts install, launch, and restart cleanly",
  { skip: process.platform !== "win32" },
  async (t) => {
    const root = temporary(t);
    for (const name of ["install.ps1", "start.ps1", "restart-server.ps1"])
      cpSync(join(source, name), join(root, name));
    put(
      join(root, "package.json"),
      JSON.stringify({
        name: "fixture-start-ps",
        type: "module",
        dependencies: { "@scope/dep-a": "^1.0.0" },
      }),
    );
    const log = join(root, "events.log");
    put(
      join(root, "scripts", "install.mjs"),
      `import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
appendFileSync(${JSON.stringify(log)}, "install:" + process.argv.slice(2).join(",") + "\\n");
mkdirSync(join(${JSON.stringify(root)}, "node_modules", "@scope", "dep-a"), { recursive: true });
writeFileSync(join(${JSON.stringify(root)}, "node_modules", ".package-lock.json"), "{}");
writeFileSync(join(${JSON.stringify(root)}, "node_modules", "@scope", "dep-a", "package.json"), "{}");
`,
    );
    put(
      join(root, "bin", "council-of-bots.js"),
      `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(log)}, "cli:" + process.argv.slice(2).join(",") + "\\n");
`,
    );
    const runPs = (script, ...args) =>
      exec(
        "powershell.exe",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, ...args],
        { timeout: 15000 },
      );
    await runPs(join(root, "install.ps1"));
    await runPs(join(root, "start.ps1"), "--no-open");
    rmSync(join(root, "node_modules", "@scope", "dep-a"), {
      recursive: true,
      force: true,
    });
    await runPs(join(root, "start.ps1"), "--no-open");
    await runPs(join(root, "restart-server.ps1"));
    assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), [
      "install:",
      "cli:launch,--no-open",
      "install:--yes",
      "cli:launch,--no-open",
      "cli:restart",
    ]);
  },
);
