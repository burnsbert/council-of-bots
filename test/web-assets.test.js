import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startServer } from "../src/server.js";

// The server serves web files from a fixed list. A module the UI imports that
// is missing from it fails to load, and the whole page stays empty.
test("every module the web UI imports is served", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-web-assets-"));
  const app = await startServer({ root, port: 0, personasDir: join(root, "personas"), open: async () => {} });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const web = new URL("../web/", import.meta.url);
  const imported = new Set(["app.js"]);
  for (const file of readdirSync(web).filter((f) => f.endsWith(".js")))
    for (const match of readFileSync(new URL(file, web), "utf8").matchAll(/from\s+"\.\/([\w-]+\.js)"/g))
      imported.add(match[1]);
  assert.ok(imported.size > 4, "found the UI's modules");
  for (const name of imported) {
    const response = await fetch(`${app.url}/${name}`);
    assert.equal(response.status, 200, `${name} is served`);
  }
});

// A control the page script wires up must exist in the page, or the script
// fails when it loads and the page stays empty.
test("Settings has a Copy default control the script wires up", () => {
  const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  const script = readFileSync(new URL("../web/app.js", import.meta.url), "utf8");
  assert.match(html, /id="orchestrator-guidance-copy-default"/);
  assert.match(script, /\$\("orchestrator-guidance-copy-default"\)/);
  assert.match(html, /id="orchestrator-guidance"/);
});
