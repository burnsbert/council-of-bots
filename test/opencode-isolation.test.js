import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EngineCatalog } from "../src/engines.js";
import { AgentSession } from "../src/adapters.js";
import { engineEnvironment } from "../src/engine-environment.js";

test("OpenCode v1 discovery and launch isolate their database from v2 and inherited settings", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-v1-isolation-"));
  const saved = { ...process.env };
  let session;
  t.after(async () => {
    await session?.stop();
    for (const key of ["COUNCIL_HOME", "COUNCIL_OPENCODE_PATH", "OPENCODE_DB"])
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    rmSync(root, { recursive: true, force: true });
  });
  const shared = join(root, "shared.db");
  const expected = join(root, "council", "opencode-v1.db");
  const log = join(root, "launches.jsonl");
  const cli = join(root, "fake.cjs");
  writeFileSync(shared, "existing user history");
  process.env.COUNCIL_HOME = join(root, "council");
  process.env.OPENCODE_DB = shared;
  process.env.COUNCIL_OPENCODE_PATH = cli;
  writeFileSync(
    cli,
    `
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({args:process.argv.slice(2),db:process.env.OPENCODE_DB})+'\\n');
if(process.env.OPENCODE_DB !== ${JSON.stringify(expected)}) throw Error('no such column: project_id');
fs.writeFileSync(process.env.OPENCODE_DB,'managed history');
if(process.argv.includes('--version')) {console.log('1.19.0');process.exit(0);}
if(process.argv.includes('auth')) {console.log('credentials');process.exit(0);}
require('node:readline').createInterface({input:process.stdin}).on('line', line=>{
 const m=JSON.parse(line);
 const result=m.method==='session/new' ? {sessionId:'test-v1',models:{currentModelId:'test',availableModels:[{modelId:'test',name:'Test'}]}} : {};
 console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result}));
});
`,
  );
  const info = await new EngineCatalog().discover("opencode");
  assert.equal(info.error, undefined);
  assert.equal(info.models.length, 1);
  session = new AgentSession({
    engine: "opencode",
    executable: info.executable,
    model: "test",
    instructions: "Test",
    workspace: root,
    setupOnly: true,
  });
  await session.start();
  await session.stop();
  const launches = readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(launches.filter((x) => x.args.includes("acp")).length, 2);
  assert.ok(launches.every((x) => x.db === expected));
  assert.equal(readFileSync(shared, "utf8"), "existing user history");
  assert.equal(readFileSync(expected, "utf8"), "managed history");
  assert.equal(process.env.OPENCODE_DB, shared);
  for (const engine of ["opencode2", "codex", "claude"])
    assert.equal(engineEnvironment(engine), process.env);
});
