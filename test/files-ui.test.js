import test from "node:test";
import assert from "node:assert/strict";
import { rawBlobType, sizeLabel, locationLabel, authorLabel } from "../web/channel-files.js";

test("raw files never open as a type the browser would run", () => {
  assert.equal(rawBlobType("text/html; charset=utf-8"), "text/plain; charset=utf-8");
  assert.equal(rawBlobType("image/svg+xml"), "text/plain; charset=utf-8");
  assert.equal(rawBlobType("image/png"), "image/png");
  assert.equal(rawBlobType("image/jpeg"), "image/jpeg");
  assert.equal(rawBlobType("image/unknown"), "text/plain; charset=utf-8");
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
