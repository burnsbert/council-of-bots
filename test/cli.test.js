import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  existsSync,
  mkdirSync,
  cpSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import {
  examplePersonas,
  loadPersona,
  seedPersonas,
  templatePersonas,
  templatesDir,
} from "../src/persona.js";

const exec = promisify(execFile),
  cli = fileURLToPath(new URL("../bin/council-of-bots.js", import.meta.url)),
  legacyCli = fileURLToPath(new URL("../bin/converso.js", import.meta.url)),
  installer = fileURLToPath(new URL("../scripts/install.mjs", import.meta.url));
async function unusedPort() {
  const server = createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  await new Promise((r) => server.close(r));
  return port;
}
test("CLI starts once under contention, creates rooms, restarts, preserves history, and stops", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-cli-")),
    port = await unusedPort();
  const env = {
    ...process.env,
    COUNCIL_HOME: root,
    COUNCIL_PORT: String(port),
  };
  const run = (...args) =>
    exec(process.execPath, [cli, ...args], { env, timeout: 15000 });
  t.after(async () => {
    await run("stop");
    rmSync(root, { recursive: true, force: true });
  });
  const starts = await Promise.all(
    Array.from({ length: 6 }, () => run("start")),
  );
  assert.ok(starts.every((s) => s.stdout.includes("Council of Bots running")));
  const before = JSON.parse(readFileSync(join(root, "server.json"), "utf8"));
  assert.match((await run("status")).stdout, /running/);
  // Legacy bin/converso.js shim and CONVERSO_HOME/CONVERSO_PORT env vars still work.
  const legacyStatus = await exec(process.execPath, [legacyCli, "status"], {
    env: {
      ...process.env,
      CONVERSO_HOME: root,
      CONVERSO_PORT: String(port),
    },
    timeout: 15000,
  });
  assert.match(legacyStatus.stdout, /running/);
  const created = await run("create", "--rounds", "8", "CLI-created room");
  assert.match(created.stdout, /Round budget: 8/);
  assert.match((await run("rooms")).stdout, /CLI-created room/);
  await assert.rejects(run("create", "--rounds", "0", "Invalid"), /1 and 50/);
  assert.ok(existsSync(join(root, "open.html")));
  await run("restart");
  const after = JSON.parse(readFileSync(join(root, "server.json"), "utf8"));
  assert.notEqual(before.instance, after.instance);
  assert.match((await run("rooms")).stdout, /CLI-created room/);
  // Kill only the authenticated daemon created by this test; OS locks must release.
  const health = await fetch(after.url + "/api/health").then((r) => r.json());
  assert.equal(health.service, "council-of-bots");
  assert.equal(health.instance, after.instance);
  process.kill(after.pid, "SIGKILL");
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(after.url + "/api/health", {
        signal: AbortSignal.timeout(100),
      });
    } catch {
      break;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  await run("start");
  assert.match((await run("rooms")).stdout, /CLI-created room/);
  await run("stop");
  assert.match((await run("status")).stdout, /stopped/);
  // launch starts server when stopped and adopts it when already running.
  const launched1 = await run("launch", "--no-open");
  assert.match(launched1.stdout, /started at/i);
  const launched2 = await run("launch", "--no-open");
  assert.match(launched2.stdout, /already running/i);
  await run("stop");
});
test("packaged persona templates have 28 distinct unified personas including Harmony and seed cleanly", (t) => {
  const templates = templatePersonas();
  assert.equal(templates.length, 28);
  assert.equal(new Set(templates.map((s) => s.name)).size, 28);
  assert.ok(
    templates.some((s) => s.name === "Harmony" && s.id === "harmony.md"),
  );
  assert.ok(templates.every((s) => !("collection" in s)));
  for (const s of templates) {
    assert.ok(s.focus);
    const parsed = loadPersona(s.path);
    assert.equal(parsed.name, s.name);
    assert.ok(parsed.content.length > 700);
  }
  // Seeding into a fresh personas directory copies all 28 defaults, preserves edits,
  // respects deletions across re-seeding, and restores missing defaults on request.
  const dir = mkdtempSync(join(tmpdir(), "council-personas-seed-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const first = seedPersonas(dir);
  assert.equal(first.copied.length, 28);
  assert.equal(examplePersonas({ dir }).length, 28);
  const yuiPath = join(dir, "yui.md");
  const templateYuiBefore = readFileSync(join(templatesDir, "yui.md"), "utf8");
  rmSync(join(dir, "archie.md"));
  const second = seedPersonas(dir);
  assert.equal(second.copied.length, 0);
  assert.ok(!existsSync(join(dir, "archie.md")));
  const restored = seedPersonas(dir, { restoreMissing: true });
  assert.deepEqual(restored.copied, ["archie.md"]);
  assert.ok(existsSync(join(dir, "archie.md")));
  assert.equal(
    readFileSync(join(templatesDir, "yui.md"), "utf8"),
    templateYuiBefore,
  );
  assert.ok(existsSync(yuiPath));
});
test("CLI rejects invalid COUNCIL_PORT/CONVERSO_PORT, seeds isolated personas via installer, and lists personas", async (t) => {
  await assert.rejects(
    exec(process.execPath, [cli, "status"], {
      env: { ...process.env, COUNCIL_PORT: "not-a-port" },
      timeout: 10000,
    }),
    /COUNCIL_PORT/,
  );
  const personasDir = mkdtempSync(join(tmpdir(), "council-cli-personas-"));
  t.after(() => rmSync(personasDir, { recursive: true, force: true }));
  const testEnv = {
    ...process.env,
    COUNCIL_HOME: join(personasDir, "data"),
    COUNCIL_PERSONAS_DIR: personasDir,
  };
  const installed = await exec(
    process.execPath,
    [installer, "--yes", "--no-install", "--no-link"],
    {
      env: testEnv,
      timeout: 10000,
    },
  );
  assert.match(installed.stdout, /Copied 28 default personas/);
  assert.ok(
    Number.isInteger(
      JSON.parse(
        readFileSync(join(testEnv.COUNCIL_HOME, "settings.json"), "utf8"),
      ).port,
    ),
  );
  const listed = await exec(process.execPath, [cli, "personas"], {
    env: testEnv,
    timeout: 10000,
  });
  assert.match(listed.stdout, /Yui —/);
  assert.match(listed.stdout, /Harmony —/);
  const legacyEnv = { ...testEnv, COUNCIL_SOULS_DIR: personasDir };
  delete legacyEnv.COUNCIL_PERSONAS_DIR;
  const legacyListed = await exec(process.execPath, [cli, "souls"], {
    env: legacyEnv,
  });
  assert.equal(legacyListed.stdout, listed.stdout);
  await exec(process.execPath, [cli, "seed-souls", "--restore"], {
    env: legacyEnv,
  });
});

test("default personas migrate to user data and survive replacing the installed package", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-persona-upgrade-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, "data"),
    env = { ...process.env, COUNCIL_HOME: data };
  delete env.COUNCIL_PERSONAS_DIR;
  delete env.COUNCIL_SOULS_DIR;
  const source = fileURLToPath(new URL("../", import.meta.url));
  const seed = async (version, legacy = false) => {
    const installed = join(root, version);
    mkdirSync(join(installed, "src"), { recursive: true });
    for (const name of ["persona.js", "config.js", "settings.js", "channel-names.js"])
      cpSync(join(source, "src", name), join(installed, "src", name));
    cpSync(
      join(source, "persona-templates"),
      join(installed, "persona-templates"),
      { recursive: true },
    );
    writeFileSync(join(installed, "package.json"), '{"type":"module"}');
    if (legacy) {
      mkdirSync(join(installed, "personas"));
      writeFileSync(
        join(installed, "personas", "custom.md"),
        "# Custom\nUser-created persona",
      );
      writeFileSync(
        join(installed, "personas", "ada.md"),
        "# Ada\nEdited default",
      );
      writeFileSync(
        join(installed, "personas", ".initialized"),
        JSON.stringify({ seeded: ["ada.md", "harmony.md"], revision: 2 }),
      );
    }
    const result = await exec(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        "import {seedPersonas,defaultPersonasDir} from './src/persona.js';seedPersonas();console.log(defaultPersonasDir());",
      ],
      { cwd: installed, env },
    );
    assert.equal(result.stdout.trim(), join(data, "personas"));
    return installed;
  };
  const first = await seed("first", true);
  const library = join(data, "personas");
  assert.equal(
    readFileSync(join(library, "ada.md"), "utf8"),
    "# Ada\nEdited default",
  );
  assert.ok(existsSync(join(library, "custom.md")));
  assert.equal(existsSync(join(library, "harmony.md")), false);
  // Remove only the test-owned installation, as a package upgrade does.
  rmSync(first, { recursive: true, force: true });
  await seed("second");
  assert.equal(
    readFileSync(join(library, "ada.md"), "utf8"),
    "# Ada\nEdited default",
  );
  assert.ok(existsSync(join(library, "custom.md")));
  assert.equal(existsSync(join(library, "harmony.md")), false);
});
