import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  chmodSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { EngineCatalog, findEngine } from "../src/engines.js";
import { AgentSession } from "../src/adapters.js";

const exec = promisify(execFile);
const fixture = fileURLToPath(
  new URL("../fixtures/acp-harness.cjs", import.meta.url),
);
const cli = fileURLToPath(
  new URL("../bin/council-of-bots.js", import.meta.url),
);
function temp(t) {
  const root = mkdtempSync(join(tmpdir(), "council-harness-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function env(t, name, value) {
  const previous = process.env[name];
  if (value == null) delete process.env[name];
  else process.env[name] = value;
  t.after(() => {
    if (previous == null) delete process.env[name];
    else process.env[name] = previous;
  });
}
for (const engine of ["copilot", "vibe"]) {
  test(`${engine} discovers and runs ACP with model selection and scoped shared-file permissions`, async (t) => {
    const root = temp(t),
      log = join(root, "calls.jsonl"),
      entry = join(root, "cli.cjs");
    writeFileSync(
      entry,
      `globalThis.harnessFixture = ${JSON.stringify({ engine, log })}; require(${JSON.stringify(fixture)});`,
    );
    env(t, `COUNCIL_${engine.toUpperCase()}_PATH`, entry);
    const catalog = new EngineCatalog();
    const info = await catalog.discover(engine);
    assert.equal(info.error, undefined);
    assert.equal(info.installed, true);
    assert.deepEqual(
      info.models.map((m) => m.id),
      ["standard", "reasoner"],
    );
    assert.equal(info.auth, "unknown"); // A catalog alone does not prove model access.
    if (engine === "vibe") {
      assert.deepEqual(info.models[0].efforts, ["off"]);
      assert.deepEqual(info.models[1].efforts, ["off", "high"]);
    }
    const recorded = () =>
      readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(
      recorded().some((m) => m.method === "session/prompt"),
      false,
    );
    const bindingPath = join(root, "binding.json");
    writeFileSync(bindingPath, "{}");
    const session = new AgentSession({
      engine,
      executable: info.executable,
      model: "reasoner",
      effort: engine === "vibe" ? "high" : "",
      instructions: "Discuss the shared files.",
      workspace: root,
      bindingPath,
    });
    t.after(() => session.stop());
    await session.start();
    const reply = JSON.parse(await session.turn("Research the topic"));
    assert.equal(reply.model, "reasoner");
    assert.equal(reply.thinking, engine === "vibe" ? "high" : "off");
    assert.deepEqual(reply.decisions, [
      "allow",
      "deny",
      "deny",
      "deny",
      "deny",
      "deny",
      "deny",
    ]);
    assert.equal(reply.bridge.length, 1);
    assert.equal(reply.bridge[0].name, "council_session");
    assert.deepEqual(reply.bridge[0].env, [
      { name: "COUNCIL_BINDING", value: bindingPath },
    ]);
    await session.stop();
    const launches = recorded().filter(
      (m) => m.argv && !m.argv.includes("--version"),
    );
    assert.equal(launches.length, 2);
    for (const launch of launches)
      assert.deepEqual(
        launch.argv,
        engine === "copilot" ? ["--acp", "--stdio"] : [],
      );
  });
  for (const scenario of ["auth", "empty"]) {
    test(`${engine} exposes ${scenario} catalog errors without interactive fallback`, async (t) => {
      const root = temp(t),
        log = join(root, "calls.jsonl"),
        entry = join(root, "cli.cjs");
      writeFileSync(
        entry,
        `globalThis.harnessFixture = ${JSON.stringify({ engine, log, scenario })}; require(${JSON.stringify(fixture)});`,
      );
      env(t, `COUNCIL_${engine.toUpperCase()}_PATH`, entry);
      const info = await new EngineCatalog().discover(engine);
      assert.equal(info.installed, true);
      assert.equal(info.models.length, 0);
      assert.match(
        info.error,
        scenario === "auth" ? /Authentication required/ : /no model catalog/,
      );
      if (scenario === "auth") assert.equal(info.auth, "required");
      const calls = readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map(JSON.parse);
      assert.equal(calls.filter((m) => m.argv).length, 2);
      assert.equal(
        calls.some((m) => m.method === "session/prompt"),
        false,
      );
    });
  }
}

test("Copilot npm loader and dedicated vibe-acp executable are discovered without shell wrappers", (t) => {
  const root = temp(t),
    pkg = join(root, "node_modules", "@github", "copilot");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "npm-loader.js"), "// fixture");
  const vibe = join(
    root,
    process.platform === "win32" ? "vibe-acp.exe" : "vibe-acp",
  );
  writeFileSync(vibe, "fixture");
  chmodSync(vibe, 0o755);
  env(t, "PATH", root);
  for (const key of [
    "COUNCIL_COPILOT_PATH",
    "CONVERSO_COPILOT_PATH",
    "COUNCIL_VIBE_PATH",
    "CONVERSO_VIBE_PATH",
  ])
    env(t, key, undefined);
  assert.equal(findEngine("copilot").command, process.execPath);
  assert.deepEqual(findEngine("copilot").args, [realpathSync(join(pkg, "npm-loader.js"))]);
  assert.equal(findEngine("vibe").path, realpathSync(vibe));
});

test("setup installs Copilot and Vibe skills and prints native MCP formats without overwriting config", async (t) => {
  const root = temp(t);
  for (const engine of ["copilot", "vibe"]) {
    const dir = join(root, `.${engine}`),
      config = join(
        dir,
        engine === "copilot" ? "mcp-config.json" : "config.toml",
      );
    mkdirSync(dir, { recursive: true });
    writeFileSync(config, "preserve existing settings");
    const { stdout } = await exec(process.execPath, [cli, "setup", engine], {
      env: {
        ...process.env,
        HOME: root,
        USERPROFILE: root,
        COUNCIL_HOME: join(root, "council"),
      },
      timeout: 15000,
    });
    assert.equal(readFileSync(config, "utf8"), "preserve existing settings");
    assert.ok(existsSync(join(dir, "skills", "council-of-bots", "SKILL.md")));
    assert.match(
      stdout,
      engine === "copilot" ? /"type": "local"/ : /\[\[mcp_servers\]\]/,
    );
    assert.match(
      stdout,
      engine === "copilot" ? /"tools":/ : /transport = "stdio"/,
    );
    assert.match(stdout, /council-of-bots/);
  }
});
