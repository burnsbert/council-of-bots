import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { probePort } from "../scripts/install-port.mjs";

const exec = promisify(execFile);
const project = fileURLToPath(new URL("../", import.meta.url));

// Exercises the actual distribution with its populated npm cache and bundled Node.
// Opt in on the platform being certified: this installs the full dependency tree twice.
test(
  "macOS installer and updater both launch the prebuilt PTY without a compiler",
  {
    skip:
      process.platform !== "darwin" ||
      process.env.COUNCIL_TEST_TERMINAL_INSTALL !== "1",
    timeout: 180000,
  },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), "council-terminal-distribution-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const upstream = join(root, "upstream"),
      checkout = join(root, "projet café partagé");
    mkdirSync(upstream);
    const env = {
      ...process.env,
      COUNCIL_HOME: join(root, "data"),
      COUNCIL_NODE: process.execPath,
      CC: "/usr/bin/false",
      CXX: "/usr/bin/false",
      npm_config_offline: "true",
      npm_config_audit: "false",
      npm_config_fund: "false",
      npm_config_omit: "optional",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.test",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.test",
    };
    const run = (cwd, command, args) =>
      exec(command, args, {
        cwd,
        env,
        timeout: 90000,
        maxBuffer: 4 * 1024 * 1024,
      });
    const files = (await run(project, "git", ["ls-files", "-z"])).stdout
      .split("\0")
      .filter(Boolean);
    for (const name of files) {
      const target = join(upstream, name);
      mkdirSync(dirname(target), { recursive: true });
      cpSync(join(project, name), target);
    }
    await run(upstream, "git", ["init", "-b", "fixture"]);
    await run(upstream, "git", ["add", "."]);
    await run(upstream, "git", ["commit", "-m", "Installer input"]);
    await run(root, "git", ["clone", "-q", upstream, checkout]);
    const port = await probePort(0);
    await run(checkout, "bash", [
      "install.sh",
      "--yes",
      "--no-path",
      "--port",
      String(port),
    ]);
    const child =
      "process.stdout.write(JSON.stringify([process.cwd(),process.argv.slice(1),process.stdin.isTTY,process.stdout.isTTY]))";
    const probe = `
    const pty=require('@lydell/node-pty'),fs=require('node:fs');
    const child=pty.spawn(process.execPath,['-e',${JSON.stringify(child)},'--','two words','déjà ☃'],{cwd:process.cwd(),env:process.env});
    let out='';child.onData(data=>out+=data);
    child.onExit(({exitCode})=>{require('node:assert/strict').deepEqual(JSON.parse(out),[fs.realpathSync('.'),['two words','déjà ☃'],true,true]);process.exitCode=exitCode;});
  `;
    await run(checkout, process.execPath, ["-e", probe]);
    writeFileSync(join(upstream, "fixture-update"), "second revision");
    await run(upstream, "git", ["add", "fixture-update"]);
    await run(upstream, "git", ["commit", "-m", "Update input"]);
    const updated = await run(checkout, "bash", ["update.sh", "--yes"]);
    assert.match(updated.stdout, /Installing dependencies/);
    await run(checkout, process.execPath, ["-e", probe]);
  },
);
