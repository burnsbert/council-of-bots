import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fail } from "./store.js";

// Windows keeps each drive apart (C:\, D:\ ...), so the picker lists the ones
// that exist. Elsewhere every disk is a folder under /, reached through Up.
export function drives(platform = process.platform, exists = existsSync) {
  if (platform !== "win32") return [];
  return [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((letter) => `${letter}:\\`).filter((root) => exists(root));
}

// What the folder picker shows: a folder's subfolders, so the human can choose a
// project folder without typing its path. Files and hidden folders are left out.
export function listFolders(path = "") {
  const folder = path ? path : homedir();
  if (!isAbsolute(folder)) fail(400, "Give the folder as an absolute path");
  const at = resolve(folder);
  let stat;
  try { stat = statSync(at); } catch { fail(404, `Folder not found: ${at}`); }
  if (!stat.isDirectory()) fail(400, `${at} is not a folder`);
  let entries;
  try { entries = readdirSync(at, { withFileTypes: true }); }
  catch { fail(403, `Council can't open ${at}`); }
  const folders = entries
    .filter((entry) => !entry.name.startsWith("."))
    .filter((entry) => {
      if (entry.isDirectory()) return true;
      if (!entry.isSymbolicLink()) return false;
      try { return statSync(join(at, entry.name)).isDirectory(); } catch { return false; }
    })
    .map((entry) => ({ name: entry.name, path: join(at, entry.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  return { path: at, parent: dirname(at) === at ? null : dirname(at), home: homedir(), drives: drives(), folders };
}
