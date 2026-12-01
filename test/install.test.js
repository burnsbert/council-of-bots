import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { PassThrough } from "node:stream";
import {
  chmodSync,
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
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  addPathBlock,
  confirmReinstall,
  hasPathBlock,
  isInstalled,
  offerPath,
  pathBlock,
  removeFromPath,
  removePathBlock,
  shellStartupFile,
  windowsUserPath,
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

function collect() {
  const output = new PassThrough();
  let text = "";
  output.on("data", (chunk) => {
    text += chunk;
  });
  return { output, text: () => text };
}

test("PATH block is added once and removed without touching the rest of the file", (t) => {
  const home = temporary(t);
  const file = join(home, ".zshrc");
  const original = "export A=1\n\n\n# end of my config";
  put(file, original);
  addPathBlock(file, "/opt/c/.council/bin");
  const added = readFileSync(file, "utf8");
  assert.ok(added.startsWith(original + "\n\n"));
  assert.ok(added.endsWith(pathBlock("/opt/c/.council/bin")));
  assert.ok(hasPathBlock(file, "/opt/c/.council/bin"));
  addPathBlock(file, "/opt/c/.council/bin");
  assert.equal(readFileSync(file, "utf8"), added);
  // A moved clone replaces the old block instead of adding a second one.
  addPathBlock(file, "/new/.council/bin");
  assert.equal(readFileSync(file, "utf8").split(">>> council-of-bots >>>").length, 2);
  assert.equal(hasPathBlock(file, "/opt/c/.council/bin"), false);
  assert.equal(removePathBlock(file), true);
  assert.equal(readFileSync(file, "utf8"), original + "\n");
  assert.equal(removePathBlock(file), false);

  // A block the user broke (no end marker) is left alone.
  const broken = "a\n# >>> council-of-bots >>>\nexport PATH=x\nb\n";
  put(file, broken);
  assert.equal(removePathBlock(file), false);
  assert.equal(readFileSync(file, "utf8"), broken);

  // A file the installer created is emptied, not left with stray lines.
  const created = join(home, ".bashrc");
  addPathBlock(created, "/opt/c/.council/bin");
  removePathBlock(created);
  assert.equal(readFileSync(created, "utf8"), "");
});

test("startup file follows the login shell and what macOS bash reads", (t) => {
  const home = temporary(t);
  const pick = (shell, platform, zdotdir) =>
    shellStartupFile({ shell, home, platform, zdotdir });
  assert.equal(pick("/bin/zsh", "darwin"), join(home, ".zshrc"));
  assert.equal(pick("/usr/bin/zsh", "linux", join(home, "z")), join(home, "z", ".zshrc"));
  assert.equal(pick("/bin/bash", "linux"), join(home, ".bashrc"));
  assert.equal(pick("/bin/bash", "darwin"), join(home, ".bash_profile"));
  put(join(home, ".profile"), "");
  assert.equal(pick("/bin/bash", "darwin"), join(home, ".profile"));
  put(join(home, ".bash_login"), "");
  assert.equal(pick("/bin/bash", "darwin"), join(home, ".bash_login"));
  assert.equal(pick("/usr/local/bin/fish", "darwin"), null);
  assert.equal(pick("", "darwin"), join(home, ".zshrc"));
});

test("PATH block keeps bytes outside it and writes non-ASCII folders as UTF-8", (t) => {
  const home = temporary(t);
  const file = join(home, ".zshrc");
  const original = Buffer.from([0x23, 0x20, 0xe9, 0xff, 0x0a]); // "# \xe9\xff\n", not UTF-8
  writeFileSync(file, original);
  const dir = "/Users/zoë/Жу/.council/bin";
  addPathBlock(file, dir);
  const added = readFileSync(file);
  assert.deepEqual(added.subarray(0, original.length), original);
  assert.ok(added.includes(Buffer.from(dir, "utf8")));
  assert.ok(hasPathBlock(file, dir));
  removePathBlock(file);
  assert.deepEqual(readFileSync(file), original);
});

test(
  "a PATH check that fails explains what to do instead of crashing the install",
  // On Windows the check really runs; elsewhere powershell.exe is missing.
  { skip: process.platform === "win32" },
  async () => {
    const out = collect();
    assert.equal(await offerPath("C:\\c\\.council\\bin", { platform: "win32", output: out.output }), false);
    assert.match(out.text(), /Could not read your user PATH[\s\S]*add this folder to PATH yourself/i);
  },
);

test(
  "macOS older than 13.5 skips the Node.js 24 download and uses the Node.js on PATH",
  { skip: process.platform !== "darwin" },
  async (t) => {
    const root = temporary(t);
    for (const name of ["ensure-node.sh", "node-runtime.txt"])
      put(join(root, "scripts", name), readFileSync(join(source, "scripts", name)));
    const fake = join(root, "fake-bin");
    const calls = join(root, "curl-calls");
    put(join(fake, "curl"), `#!/bin/sh\necho "$@" >> '${calls}'\nexit 22\n`);
    put(join(fake, "sw_vers"), '#!/bin/sh\necho "$FAKE_MACOS"\n');
    for (const name of ["curl", "sw_vers"]) chmodSync(join(fake, name), 0o755);
    const env = { ...process.env, PATH: `${fake}:${dirname(process.execPath)}:/usr/bin:/bin` };
    delete env.COUNCIL_NODE;
    const find = (version) =>
      exec("bash", ["-c", '. "$1/scripts/ensure-node.sh"; council_find_node "$1" && echo "$COUNCIL_NODE_BIN"', "bash", root], {
        env: { ...env, FAKE_MACOS: version },
      });
    const pathNode = join(dirname(process.execPath), "node");
    assert.equal((await find("12.7.6")).stdout.trim(), pathNode);
    assert.equal((await find("13.4.1")).stdout.trim(), pathNode);
    assert.equal(existsSync(calls), false);
    // 13.5 and later try the download (the fake curl fails, so it falls back).
    assert.equal((await find("13.5")).stdout.trim(), pathNode);
    assert.match(readFileSync(calls, "utf8"), /nodejs\.org\/dist\/v24\./);
    assert.equal(existsSync(join(root, ".council", "download")), false);
  },
);

test(
  "PATH block works in sh for folders with quotes, dollars and spaces",
  { skip: process.platform === "win32" },
  async (t) => {
    const home = temporary(t);
    const dir = join(home, `it's "a" $HOME \\ \`x\` dir`, ".council", "bin");
    const file = join(home, ".profile");
    addPathBlock(file, dir);
    const { stdout } = await exec("sh", ["-c", '. "$1"; printf %s "$PATH"', "sh", file]);
    assert.ok(stdout.startsWith(dir + ":"), stdout);
  },
);

test("PATH offer asks first, respects no, and needs a terminal or --add-path", async (t) => {
  const home = temporary(t);
  const startupFile = join(home, ".zshrc");
  const dir = "/opt/c/.council/bin";
  const base = { platform: "darwin", startupFile };

  let out = collect();
  assert.equal(await offerPath(dir, { ...base, input: new PassThrough(), output: out.output }), false);
  assert.match(out.text(), /--add-path/);
  assert.equal(existsSync(startupFile), false);

  for (const [answer, expected] of [["n", false], ["no", false], ["", true]]) {
    rmSync(startupFile, { force: true });
    const input = new PassThrough();
    input.isTTY = true;
    out = collect();
    const pending = offerPath(dir, { ...base, input, output: out.output });
    input.write(answer + "\n");
    assert.equal(await pending, expected);
    assert.match(out.text(), /--remove-path\. \[Y\/n\]/);
    assert.equal(hasPathBlock(startupFile, dir), expected);
    input.destroy();
  }

  out = collect();
  assert.equal(await offerPath(dir, { ...base, output: out.output }), true);
  assert.match(out.text(), /already in/);

  out = collect();
  assert.equal(await offerPath(dir, { platform: "linux", startupFile: null, output: out.output }), false);
  assert.match(out.text(), /add this folder to PATH yourself/);

  out = collect();
  removeFromPath(dir, { platform: "darwin", home, zdotdir: home, output: out.output });
  assert.equal(hasPathBlock(startupFile, dir), false);
  assert.match(out.text(), /Removed/);
});

test(
  "Windows user PATH keeps unexpanded entries and is restored afterwards",
  // Changes the real user PATH, so it only runs on CI machines.
  { skip: process.platform !== "win32" || !process.env.CI },
  async (t) => {
    const dir = temporary(t);
    // Each script gets its own folder: the restore below runs after the
    // test's temporary folder is already gone.
    const ps = async (code) => {
      const scripts = mkdtempSync(join(tmpdir(), "council-ps-"));
      try {
        const file = join(scripts, "run.ps1");
        writeFileSync(file, code);
        const env = { ...process.env };
        for (const key of Object.keys(env))
          if (key.toLowerCase() === "psmodulepath") delete env[key];
        return (
          await exec("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file], { env })
        ).stdout.trim();
      } finally {
        rmSync(scripts, { recursive: true, force: true });
      }
    };
    const read =
      "$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment'); " +
      "$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames'); $k.GetValueKind('Path')";
    const write = (value) =>
      ps(
        "$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment'); " +
          `$k.SetValue('Path', '${value.replaceAll("'", "''")}', 'ExpandString')`,
      );
    const [original] = (await ps(read)).split(/\r?\n/);
    t.after(() => write(original));
    await write("%USERPROFILE%\\tools;C:\\Other");
    const bin = join(dir, ".council", "bin");
    assert.equal(windowsUserPath("check", bin), "absent");
    assert.equal(windowsUserPath("add", bin), "added");
    assert.equal(windowsUserPath("check", bin + "\\"), "present");
    const [raw, kind] = (await ps(read)).split(/\r?\n/);
    assert.equal(raw, `${bin};%USERPROFILE%\\tools;C:\\Other`);
    assert.equal(kind, "ExpandString");
    assert.equal(windowsUserPath("remove", bin), "removed");
    assert.equal((await ps(read)).split(/\r?\n/)[0], "%USERPROFILE%\\tools;C:\\Other");
    assert.equal(windowsUserPath("remove", bin), "absent");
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
  "installer creates council commands that run the CLI on the chosen Node",
  { timeout: 30000 },
  async (t) => {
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
    put(
      join(root, "bin", "council-of-bots.js"),
      'console.log("fixture CLI", process.version, process.argv.slice(2).join(","));\n',
    );
    const result = await exec(
      process.execPath,
      [join(root, "scripts/install.mjs"), "--yes", "--no-install", "--no-path"],
      {
        env: {
          ...process.env,
          COUNCIL_HOME: join(root, "data"),
          COUNCIL_PERSONAS_DIR: join(root, "personas"),
        },
        timeout: 25000,
      },
    );
    assert.match(result.stdout, /3\/3 Creating the council command/);
    const bin = join(root, ".council", "bin");
    const expected = `fixture CLI ${process.version} a b,c`;
    if (process.platform === "win32") {
      for (const name of ["council", "council-of-bots", "converso"]) {
        assert.ok(existsSync(join(bin, `${name}.cmd`)));
        assert.ok(existsSync(join(bin, name)));
      }
      const cli = await exec(process.env.ComSpec || "cmd.exe", ["/d", "/c", join(bin, "council.cmd"), "a b,c"]);
      assert.equal(cli.stdout.trim().replace(/"/g, ""), expected);
    } else {
      for (const name of ["council", "council-of-bots", "converso"])
        accessSync(join(bin, name), constants.X_OK);
      // Runs from another folder with a PATH that has no Node.js at all.
      const cli = await exec(join(bin, "council"), ["a b,c"], {
        cwd: tmpdir(),
        env: { PATH: "/usr/bin:/bin" },
      });
      assert.equal(cli.stdout.trim(), expected);
    }
    assert.ok(
      result.stdout.includes(
        join(bin, process.platform === "win32" ? "council.cmd" : "council"),
      ),
    );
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
  put(join(root, "scripts", "ensure-node.sh"), readFileSync(join(source, "scripts", "ensure-node.sh")));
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
writeFileSync(join(${JSON.stringify(root)}, "chosen-node.txt"), process.env.COUNCIL_NODE);
mkdirSync(join(${JSON.stringify(root)}, "node_modules", "dep-a"), { recursive: true });
mkdirSync(join(${JSON.stringify(root)}, ".council", "bin"), { recursive: true });
writeFileSync(join(${JSON.stringify(root)}, "node_modules", ".package-lock.json"), "{}");
writeFileSync(join(${JSON.stringify(root)}, "node_modules", "dep-a", "package.json"), "{}");
writeFileSync(join(${JSON.stringify(root)}, ".council", "bin", "council"), "exec '" + process.env.COUNCIL_NODE + "' cli");
`,
  );
  put(
    join(root, "bin", "council-of-bots.js"),
    `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(log)}, "cli:" + process.argv.slice(2).join(",") + "\\n");
`,
  );
  // The fixture has no scripts/node-runtime.txt, so nothing is downloaded and
  // the scripts fall back to the Node.js on PATH.
  const env = { ...process.env, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH}` };
  delete env.COUNCIL_NODE;
  const run = (name, args = []) => exec(join(root, name), args, { env, timeout: 15000 });
  // Zero-arg install.sh works under set -u.
  const installed = await run("install.sh");
  assert.match(installed.stderr, /Using the Node\.js on your PATH/);
  assert.equal(readFileSync(join(root, "chosen-node.txt"), "utf8"), join(dirname(process.execPath), "node"));
  // Already installed -> start.sh skips install and launches.
  await run("start.sh", ["--no-open"]);
  // Missing dependency -> start.sh runs install before launching.
  rmSync(join(root, "node_modules", "dep-a"), { recursive: true, force: true });
  await run("start.sh", ["--no-open"]);
  // A council command made for another Node.js (an earlier fallback, or an
  // install from before .council/bin) -> install again.
  writeFileSync(join(root, ".council", "bin", "council"), "exec '/old/nvm/node' cli");
  await run("start.sh", ["--no-open"]);
  // Zero-arg restart-server.sh invokes restart.
  await run("restart-server.sh");
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), [
    "install:",
    "cli:launch,--no-open",
    "install:--yes",
    "cli:launch,--no-open",
    "install:--yes",
    "cli:launch,--no-open",
    "cli:restart",
  ]);
  // A COUNCIL_NODE that can't run Council stops with a clear message.
  await assert.rejects(
    exec(join(root, "install.sh"), [], { env: { ...env, COUNCIL_NODE: join(root, "missing-node") } }),
    (error) => /COUNCIL_NODE .* is not Node\.js 22\.13 or newer/.test(error.stderr),
  );
});

test(
  "Windows PowerShell scripts install, launch, and restart cleanly",
  { skip: process.platform !== "win32" },
  async (t) => {
    const root = temporary(t);
    for (const name of ["install.ps1", "start.ps1", "restart-server.ps1", "scripts/ensure-node.ps1"])
      put(join(root, name), readFileSync(join(source, name)));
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
mkdirSync(join(${JSON.stringify(root)}, ".council", "bin"), { recursive: true });
writeFileSync(join(${JSON.stringify(root)}, ".council", "bin", "council.cmd"), "");
writeFileSync(join(${JSON.stringify(root)}, ".council", "bin", "council"), "exec '" + process.execPath.replaceAll("\\\\", "/") + "' cli");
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
    // The fixture has no scripts\\node-runtime.txt, so nothing is downloaded
    // and the scripts fall back to the Node.js on PATH.
    const env = { ...process.env };
    const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH");
    env[pathKey] = `${dirname(process.execPath)}${delimiter}${env[pathKey]}`;
    delete env.COUNCIL_NODE;
    const runPs = (script, ...args) =>
      exec(
        "powershell.exe",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, ...args],
        { env, timeout: 15000 },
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
