import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, realpathSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, parse } from "node:path";
import { listFolders, drives } from "../src/folders.js";
import { startServer } from "../src/server.js";

function tree(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "council-folders-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  for (const dir of ["beta", "Alpha", "gamma/inner", ".hidden"]) mkdirSync(join(base, dir), { recursive: true });
  writeFileSync(join(base, "notes.txt"), "a file, not a folder");
  return base;
}

test("a folder lists its subfolders by name, without files or hidden folders, with its parent", (t) => {
  const base = tree(t);
  let linked = false;
  try { symlinkSync(join(base, "beta"), join(base, "link-to-beta")); linked = true; } catch {}
  const listed = listFolders(base);
  assert.equal(listed.path, base);
  assert.equal(listed.parent, join(base, ".."));
  assert.equal(listed.home, homedir());
  assert.deepEqual(listed.folders.map((f) => f.name), ["Alpha", "beta", "gamma", ...(linked ? ["link-to-beta"] : [])], "sorted, any case; a link to a folder counts");
  assert.equal(listed.folders[0].path, join(base, "Alpha"));
  assert.equal(listFolders(join(base, "gamma")).folders[0].name, "inner");
});

test("with no folder given it starts at the home folder, and the top of a drive has no parent", () => {
  assert.equal(listFolders().path, homedir());
  assert.equal(listFolders("").path, homedir());
  const top = parse(homedir()).root;
  assert.equal(listFolders(top).parent, null);
});

test("a relative path, a missing folder or a file is refused with a reason", (t) => {
  const base = tree(t);
  assert.throws(() => listFolders("relative/dir"), (e) => e.status === 400 && /absolute/.test(e.message));
  assert.throws(() => listFolders(join(base, "missing")), (e) => e.status === 404 && /not found/i.test(e.message));
  assert.throws(() => listFolders(join(base, "notes.txt")), (e) => e.status === 400 && /not a folder/i.test(e.message));
});

test("the folders API lists folders for the signed-in UI only", async (t) => {
  const base = tree(t);
  const root = mkdtempSync(join(tmpdir(), "council-folders-api-"));
  const app = await startServer({ root, port: 0, personasDir: join(root, "personas"), open: async () => {} });
  t.after(async () => { await app.close(); rmSync(root, { recursive: true, force: true }); });
  const get = (query, token = app.control) => fetch(`${app.url}/api/folders${query}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const listed = await (await get(`?path=${encodeURIComponent(base)}`)).json();
  assert.deepEqual(listed.folders.map((f) => f.name), ["Alpha", "beta", "gamma"]);
  assert.equal((await (await get("")).json()).path, homedir());
  const missing = await get(`?path=${encodeURIComponent(join(base, "missing"))}`);
  assert.equal(missing.status, 404);
  assert.equal((await get(`?path=${encodeURIComponent(base)}`, null)).status, 401);
});

test("on Windows the picker offers every drive that exists, so any drive can be reached", () => {
  const present = new Set(["C:\\", "D:\\", "Z:\\"]);
  assert.deepEqual(drives("win32", (root) => present.has(root)), ["C:\\", "D:\\", "Z:\\"]);
  assert.deepEqual(drives("darwin", () => true), [], "elsewhere every disk is under /");
  assert.deepEqual(drives("linux", () => true), []);
  assert.deepEqual(listFolders().drives, drives(), "listed with every folder");
});
