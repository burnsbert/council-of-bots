import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startServer } from "../src/server.js";

test("restart with active agents needs an explicit force, which then restarts", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-restart-force-"));
  const restarts = [];
  const app = await startServer({
    root,
    port: 0,
    personasDir: join(root, "personas"),
    restart: async (options) => {
      restarts.push(options);
    },
  });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const call = async (path, body) => {
    const response = await fetch(app.url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${app.browserToken}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  };

  const id = app.channels.create({ title: "Busy channel" }).channel.id;
  app.channels.join(id, { invite: app.channels.channel(id).invite, engine: "Codex", sessionName: "worker" });

  const status = (await call("/api/server-status")).data;
  assert.equal(status.activeChannels, 1);
  assert.equal(status.restartAllowed, false);
  assert.equal(status.forceAllowed, true);

  assert.equal((await call("/api/restart", {})).status, 409);
  assert.equal((await call("/api/restart", { force: "yes" })).status, 409);
  assert.equal(restarts.length, 0);

  const forced = await call("/api/restart", { force: true });
  assert.equal(forced.status, 202);
  for (let i = 0; i < 100 && !restarts.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(restarts.length, 1);
});
