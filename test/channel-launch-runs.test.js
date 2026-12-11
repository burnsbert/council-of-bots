import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Channels } from "../src/channels.js";

const open = (root) => new Channels(root, { identityResolver: { resolve: () => ({}) } });

// M-1 created channel_seat_runs with agentId NOT NULL. A launch reserves its run
// before any member exists (team-setup-contract.md section 1), so the upgrade
// rebuilds the table with a nullable agentId, keeping every row and column.
test("upgrading twice makes run agentId nullable and keeps rows, added columns, the leave trigger and foreign keys", (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-launch-runs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  let c = open(root);
  const id = c.create({ title: "Runs" }).channel.id;
  const ada = c.join(id, { invite: c.channel(id).invite, name: "Ada", engine: "codex" });
  const seatId = ada.self.seatId, periodId = c.periods.currentId(id);
  c.close();
  // Put the table back in its M-1 shape, plus a column another module added later.
  const db = new DatabaseSync(join(root, "channels.sqlite"));
  db.exec(`PRAGMA foreign_keys=OFF; DROP TRIGGER member_binding_ended;
    CREATE TABLE old_runs AS SELECT * FROM channel_seat_runs; DROP TABLE channel_seat_runs;
    CREATE TABLE channel_seat_runs(
      id TEXT PRIMARY KEY,seatId TEXT NOT NULL REFERENCES channel_seats(id) ON DELETE CASCADE,
      periodId TEXT NOT NULL REFERENCES channel_periods(id) ON DELETE CASCADE,agentId TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
      state TEXT NOT NULL,cliVersion TEXT,nativeSessionId TEXT,actualCwd TEXT,ownerHandle TEXT,processStartedAt INTEGER,lastVerifiedAt INTEGER);
    INSERT INTO channel_seat_runs SELECT id,seatId,periodId,agentId,state,cliVersion,nativeSessionId,actualCwd,ownerHandle,processStartedAt,lastVerifiedAt FROM old_runs; DROP TABLE old_runs;
    ALTER TABLE channel_seat_runs ADD COLUMN processStatus TEXT;
    UPDATE channel_seat_runs SET processStatus='running';
    CREATE INDEX runs_by_status ON channel_seat_runs(processStatus);`);
  db.close();
  const notNull = (ch) => ch.all("PRAGMA table_info(channel_seat_runs)").find((col) => col.name === "agentId").notnull;
  for (let attempt = 0; attempt < 2; attempt++) {
    c = open(root);
    try {
      assert.equal(notNull(c), 0);
      const kept = c.get("SELECT * FROM channel_seat_runs WHERE agentId=?", ada.self.id);
      assert.equal(kept.seatId, seatId);
      assert.equal(kept.processStatus, "running");
      assert.ok(c.get("SELECT 1 FROM sqlite_master WHERE type='index' AND name='runs_by_status'"));
      assert.ok(c.get("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='member_binding_ended'"), "leave trigger present right after the upgrade");
      assert.deepEqual(c.all("PRAGMA foreign_key_check"), []);
      c.run("INSERT INTO channel_seat_runs(id,seatId,periodId,agentId,state) VALUES(?,?,?,NULL,'starting')", randomUUID(), seatId, periodId);
    } finally { c.close(); }
  }
  c = open(root);
  try {
    c.leave(id, ada.self.id);
    assert.equal(c.get("SELECT state FROM channel_seat_runs WHERE agentId=?", ada.self.id).state, "left");
    assert.equal(c.get("SELECT COUNT(*) AS n FROM channel_seat_runs WHERE agentId IS NULL").n, 2);
  } finally { c.close(); }
});
