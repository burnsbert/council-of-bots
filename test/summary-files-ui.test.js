import test from "node:test";
import assert from "node:assert/strict";
import { INTERVAL_CHOICES, updatedLabel, pendingLabel } from "../web/channel-summary.js";
import { rawBlobType, sizeLabel, locationLabel, authorLabel } from "../web/channel-files.js";

const at = (ms) => `t${ms}`;

test("the summary says when it was last updated and by whom, or that it never was", () => {
  assert.equal(updatedLabel(null), "Not updated yet");
  assert.equal(updatedLabel({ updatedAt: null }), "Not updated yet");
  assert.equal(updatedLabel({ updatedAt: 5, updatedByName: "Alice" }, at), "Last updated: t5 (by Alice)");
  assert.equal(updatedLabel({ updatedAt: 5, updatedByName: null }, at), "Last updated: t5 (by a former member)");
});

test("a pending refresh says who is being waited on; the menu offers 5 to 60 minutes or manual only", () => {
  assert.equal(pendingLabel({ pending: false }), "");
  assert.equal(pendingLabel({ pending: true, refreshReason: "manual", refreshRequestedAt: 9 }, at), "Update requested at t9 · waiting for the team lead");
  assert.equal(pendingLabel({ pending: true, refreshReason: "scheduled", refreshRequestedAt: 9 }, at), "Scheduled update requested at t9 · waiting for the team lead");
  assert.deepEqual(INTERVAL_CHOICES.map(([m]) => m), [5, 15, 30, 60, 0]);
  assert.equal(INTERVAL_CHOICES.find(([m]) => m === 0)[1], "Manual only");
});

test("raw files never open as a type the browser would run", () => {
  assert.equal(rawBlobType("text/html; charset=utf-8"), "text/plain; charset=utf-8");
  assert.equal(rawBlobType("image/svg+xml"), "text/plain; charset=utf-8");
  assert.equal(rawBlobType("application/javascript"), "text/plain; charset=utf-8");
  assert.equal(rawBlobType("application/octet-stream"), "text/plain; charset=utf-8");
  assert.equal(rawBlobType(""), "text/plain; charset=utf-8");
  assert.equal(rawBlobType("application/pdf"), "application/pdf");
  assert.equal(rawBlobType("text/markdown; charset=utf-8"), "text/markdown; charset=utf-8");
  assert.equal(rawBlobType("application/json; charset=utf-8"), "application/json; charset=utf-8");
});

test("file cards say where a file is, who added it and how big it is", () => {
  assert.equal(locationLabel({ root: "channel", relPath: "notes/a.md" }), "notes/a.md");
  assert.equal(locationLabel({ root: "project", relPath: "docs/DESIGN.md" }), "Project: docs/DESIGN.md");
  assert.equal(authorLabel({ registered: false }), "Found in the channel folder");
  assert.equal(authorLabel({ registered: true, registeredByName: "Hume" }), "Added by Hume");
  assert.equal(sizeLabel(undefined), ""); assert.equal(sizeLabel(512), "512 B");
  assert.equal(sizeLabel(2048), "2.0 KB"); assert.equal(sizeLabel(20 * 1024), "20 KB"); assert.equal(sizeLabel(3 * 1024 * 1024), "3.0 MB");
});
