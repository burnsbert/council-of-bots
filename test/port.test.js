import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readSettings, saveSettings } from "../src/settings.js";
import {
  probePort,
  suggestPort,
  portArgument,
  chooseInstallPort,
} from "../scripts/install-port.mjs";
const exec = promisify(execFile);
test("installer suggests an unused port, validates overrides, and saves settings outside the repo", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-port-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const server = net.createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const occupied = server.address().port;
  assert.equal(await probePort(occupied), null);
  const suggestion = await suggestPort(occupied);
  assert.notEqual(suggestion, occupied);
  assert.equal(await probePort(suggestion), suggestion);
  for (const args of [
    ["--port"],
    ["--port", "0"],
    ["--port", "65536"],
    ["--port=abc"],
  ])
    assert.throws(() => portArgument(args));
  assert.equal(portArgument(["--port=12345"]), 12345);
  await assert.rejects(
    chooseInstallPort(root, { args: ["--port", String(occupied)] }),
    /in use|unavailable/,
  );
  const input = new PassThrough(),
    output = new PassThrough();
  input.isTTY = true;
  let prompted = false;
  output.on("data", (b) => {
    if (String(b).includes("Local server port") && !prompted) {
      prompted = true;
      queueMicrotask(() => input.write(String(suggestion) + "\n"));
    }
  });
  assert.equal(await chooseInstallPort(root, { input, output }), suggestion);
  saveSettings(root, { port: suggestion, other: "preserved" });
  saveSettings(root, { port: suggestion });
  assert.equal(readSettings(root).other, "preserved");
  const env = { ...process.env, COUNCIL_HOME: root };
  delete env.COUNCIL_PORT;
  delete env.CONVERSO_PORT;
  const code = "import('./src/config.js').then(c=>console.log(c.port))";
  assert.equal(
    (await exec(process.execPath, ["-e", code], { env })).stdout.trim(),
    String(suggestion),
  );
  assert.equal(
    (
      await exec(process.execPath, ["-e", code], {
        env: { ...env, COUNCIL_PORT: "12346" },
      })
    ).stdout.trim(),
    "12346",
  );
});
