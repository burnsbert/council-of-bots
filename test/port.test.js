import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import http from "node:http";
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

test("reruns keep the saved port when it is free or held by Council itself", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-port-keep-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const quiet = () => {
    const output = new PassThrough();
    let text = "";
    output.on("data", (b) => (text += b));
    return { output, text: () => text };
  };
  const listen = (service) =>
    new Promise((resolve) => {
      const server = http.createServer((req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ service, version: 1 }));
      });
      server.listen(0, "127.0.0.1", () => resolve(server));
    });
  const close = (server) =>
    new Promise((r) => {
      server.close(r);
      server.closeAllConnections();
    });

  // Free saved port: kept without asking on a --yes rerun.
  const free = await suggestPort(40000);
  saveSettings(root, { port: free });
  let out = quiet();
  assert.equal(await chooseInstallPort(root, { keepSaved: true, output: out.output }), free);
  assert.match(out.text(), new RegExp(`Keeping local server port ${free}`));

  // Saved port held by a running Council server (our own): still kept, both
  // on a --yes rerun and as the interactive default.
  const council = await listen("council-of-bots");
  t.after(() => close(council));
  const held = council.address().port;
  saveSettings(root, { port: held });
  out = quiet();
  assert.equal(await chooseInstallPort(root, { keepSaved: true, output: out.output }), held);
  const input = new PassThrough();
  input.isTTY = true;
  out = quiet();
  out.output.on("data", (b) => {
    if (String(b).includes("Local server port")) queueMicrotask(() => input.write("\n"));
  });
  assert.equal(await chooseInstallPort(root, { input, output: out.output }), held);
  assert.match(out.text(), new RegExp(`Local server port \\[${held}\\]`));
  assert.equal(await chooseInstallPort(root, { args: ["--port", String(held)], output: quiet().output }), held);

  // Saved port taken by something else: falls back to a new suggestion.
  const other = await listen("some-other-app");
  t.after(() => close(other));
  const taken = other.address().port;
  saveSettings(root, { port: taken });
  out = quiet();
  const fallback = await chooseInstallPort(root, { keepSaved: true, output: out.output });
  assert.notEqual(fallback, taken);
  assert.doesNotMatch(out.text(), /Keeping/);
});
