import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { startServer } from "../src/server.js";
import { teamSetupShown } from "../web/channel-setup.js";

const realToolReached = (what) => { throw new Error(`Test reached the real ${what}; use a fake`); };
const noRealTools = {
  catalog: { list: async () => realToolReached("tool catalog"), resolve: async () => realToolReached("tool catalog"), public: (e) => e },
  sessionFactory: () => realToolReached("agent session factory"),
};

// An empty channel the Human invites existing sessions to works as before Council
// started teams itself: no team setup, no Add member, no terminals.
test("a channel records whether it uses Council's team setup; older channels get it only if Council started members there", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-setup-mode-"));
  let app = await startServer({ root, port: 0, participantOptions: noRealTools });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const post = async (path, body) => (await fetch(app.url + "/api" + path, { method: "POST", headers: { Authorization: "Bearer " + app.control, "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
  const invited = (await post("/channels", { title: "Invite only", teamSetup: false })).channel;
  const assembled = (await post("/channels", { title: "Team", teamSetup: true })).channel;
  const plain = (await post("/channels", { title: "Default" })).channel;
  assert.deepEqual([invited.teamSetup, assembled.teamSetup, plain.teamSetup], [0, 1, 1]);
  assert.equal(teamSetupShown(invited), false);
  assert.equal(teamSetupShown(assembled), true);
  await post(`/channels/${plain.id}/seats`, { name: "Ada", engine: "claude" });
  await app.close();
  const db = new DatabaseSync(join(root, "channels.sqlite"));
  db.exec("ALTER TABLE channels DROP COLUMN teamSetup");
  db.close();
  app = await startServer({ root, port: 0, participantOptions: noRealTools });
  const mode = (id) => app.channels.channel(id).teamSetup;
  assert.deepEqual([mode(invited.id), mode(assembled.id), mode(plain.id)], [0, 0, 1], "only the channel with a member Council set up keeps team setup");
});
