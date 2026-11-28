import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServer } from "../src/server.js";
import {
  defaultOrchestratorGuidance,
  orchestratorGuidance,
} from "../src/orchestrator.js";
import { saveSettings, readSettings } from "../src/settings.js";

async function fixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), "council-settings-test-"));
  const app = await startServer({
    root,
    port: 0,
    personasDir: join(root, "personas"),
    ...options,
  });
  const cleanup = [];
  t.after(async () => {
    for (const fn of cleanup) await fn();
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const call = async (
    path,
    body,
    token = app.browserToken,
    method = body === undefined ? "GET" : "POST",
  ) => {
    const response = await fetch(app.url + "/api" + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  };
  return { app, root, call, cleanup };
}
const waitFor = async (fn) => {
  for (let i = 0; i < 150; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.fail("Timed out");
};

test("restart requires human authorization and inactive rooms, channels, and setup", async (t) => {
  let restarted;
  const { app, root, call } = await fixture(t, {
    restart: async (options) => {
      restarted = options;
    },
  });
  assert.equal((await call("/server-status", undefined, "")).status, 401);
  assert.equal((await call("/restart", {}, "")).status, 401);
  assert.equal((await call("/server-status")).data.restartAllowed, true);
  const room = app.store.create({ title: "Brainstorm", purpose: "Plan" });
  const member = app.store.join(room.room.id, {
    name: "Alice",
    engine: "fixture",
    model: "fixture",
  });
  assert.equal((await call("/server-status")).data.activeRooms, 1);
  assert.equal((await call("/restart", {})).status, 409);
  app.store.leave(member.member.id);
  const channel = app.channels.create({ title: "Build" });
  const agent = app.channels.join(channel.channel.id, {
    name: "Bob",
    engine: "fixture",
    invite: app.channels.channel(channel.channel.id).invite,
  });
  assert.equal((await call("/server-status")).data.activeChannels, 1);
  assert.equal((await call("/restart", {})).status, 409);
  assert.equal((await call("/restart", {}, agent.token)).status, 401);
  app.channels.leave(channel.channel.id, agent.self.id);
  app.channelSessions.starting.add(channel.channel.id);
  assert.equal((await call("/restart", {})).status, 409);
  app.channelSessions.starting.clear();
  app.participants.live.set("pending", {});
  assert.equal((await call("/restart", {})).status, 409);
  app.participants.live.clear();
  assert.equal((await call("/restart", {})).status, 202);
  assert.equal((await call("/channels", { title: "Too late" })).status, 503);
  await waitFor(() => restarted);
  assert.equal(restarted.root, root);
  assert.equal(restarted.port, Number(new URL(app.url).port));
});

test("orchestrator settings persist, preserve unrelated settings, and blank restores default without persona", async (t) => {
  const configs = [];
  const { app, root, call } = await fixture(t, {
    participantOptions: {
      catalog: {
        resolve: async () => ({
          engine: { label: "fixture", executable: {} },
          model: { id: "fixture" },
        }),
      },
      sessionFactory: (config) => {
        configs.push(config);
        return {
          start: async () => {},
          stop: async () => {},
          turn: async () => "[quiet]",
        };
      },
    },
  });
  saveSettings(root, { port: 4318 });
  assert.equal((await call("/settings", undefined, "")).status, 401);
  assert.equal((await call("/settings")).data.orchestratorGuidance, "");
  const channel = app.channels.create({ title: "Build" });
  const launch = () =>
    app.channelSessions.launch(channel.channel.id, {
      engine: "fixture",
      model: "fixture",
    });
  const first = await launch();
  assert.ok(configs[0].instructions.includes(defaultOrchestratorGuidance));
  assert.equal(configs[0].persona, undefined);
  assert.equal(configs[0].temperament, undefined);
  await app.channelSessions.stop(first.id);
  assert.equal(
    (
      await call(
        "/settings",
        { orchestratorGuidance: "  Coordinate release milestones.  " },
        undefined,
        "PUT",
      )
    ).status,
    200,
  );
  assert.equal(readSettings(root).port, 4318);
  assert.equal(orchestratorGuidance(root), "Coordinate release milestones.");
  const external = app.channels.join(channel.channel.id, {
    name: "Morgan",
    engine: "fixture",
    invite: app.channels.channel(channel.channel.id).invite,
  });
  app.channels.orchestrator(channel.channel.id, external.self.id);
  assert.equal(
    app.channels.snapshot(channel.channel.id, external.self).channel
      .orchestratorGuidance,
    "Coordinate release milestones.",
  );
  const assignment = app.channels
    .history(channel.channel.id, external.self)
    .events.findLast((e) => e.type === "channel.orchestrator");
  assert.equal(assignment.payload.guidance, "Coordinate release milestones.");
  app.channels.leave(channel.channel.id, external.self.id);
  const second = await launch();
  assert.ok(configs[1].instructions.includes("Coordinate release milestones."));
  assert.ok(!configs[1].instructions.includes(defaultOrchestratorGuidance));
  assert.ok(
    configs[1].instructions.includes("no assigned persona or temperament"),
  );
  assert.ok(configs[0].instructions.includes(defaultOrchestratorGuidance));
  await app.channelSessions.stop(second.id);
  assert.equal(
    (await call("/settings", { orchestratorGuidance: 4 }, undefined, "PUT"))
      .status,
    400,
  );
  assert.equal(
    (
      await call(
        "/settings",
        { orchestratorGuidance: "x".repeat(16001) },
        undefined,
        "PUT",
      )
    ).status,
    400,
  );
  await call("/settings", { orchestratorGuidance: "  \n " }, undefined, "PUT");
  assert.equal(orchestratorGuidance(root), defaultOrchestratorGuidance);
  assert.equal(
    JSON.parse(readFileSync(join(root, "settings.json"))).orchestratorGuidance,
    "",
  );
});

test("restart launches replacement on the same port with the same isolated data and settings", async (t) => {
  const { app, root, call, cleanup } = await fixture(t);
  app.store.create({ title: "Preserved conversation", purpose: "Plan" });
  saveSettings(root, {
    orchestratorGuidance: "Keep release milestones current.",
  });
  let runtime;
  cleanup.push(async () => {
    if (runtime) {
      await fetch(runtime.url + "/api/shutdown", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${runtime.token}`,
          "Content-Type": "application/json",
        },
        body: "{}",
      }).catch(() => {});
      await new Promise((r) => setTimeout(r, 300));
    }
  });
  // Register cleanup before the fixture removes its isolated directory.
  assert.equal((await call("/restart", {})).status, 202);
  await waitFor(async () => {
    try {
      const next = JSON.parse(readFileSync(join(root, "server.json")));
      if (next.instance === app.instance) return false;
      const health = await (await fetch(app.url + "/api/health")).json();
      if (health.instance !== next.instance) return false;
      runtime = next;
      return true;
    } catch {
      return false;
    }
  });
  const rooms = await (await fetch(app.url + "/api/rooms")).json();
  assert.equal(rooms.rooms[0].title, "Preserved conversation");
  assert.equal(
    readSettings(root).orchestratorGuidance,
    "Keep release milestones current.",
  );
  await fetch(runtime.url + "/api/shutdown", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${runtime.token}`,
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  await waitFor(() => {
    try {
      readFileSync(join(root, "server.json"));
      return false;
    } catch {
      return true;
    }
  });
  runtime = null;
});
