import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { MAX_CHANNEL_AGENTS, channelNamePlatform, channelNames, isReservedName } from "./channel-names.js";
import { nameListThemes, platformLabels } from "./name-list-themes.js";
import { readSettings, saveSettings } from "./settings.js";

// Name Lists: the library of ten-name lists agents are named from. Each
// platform uses one list: its own default list unless Settings picks another.
// Work-channel slots A-J take the list's names in order. A conversation agent
// with no persona and no chosen name takes the first free name from the list
// Settings picked for its platform, and keeps the usual random names otherwise.
//
// Built-in lists (each platform's default and the shipped themes) come from
// the code. name-lists.json records only edits, deleted themes and lists the
// human made, so shipped changes reach every built-in list nobody edited.

export const defaultListId = (platform) => `${platform}-default`;
export const builtInLists = [
  ...Object.entries(channelNames).map(([platform, names]) => ({
    id: defaultListId(platform),
    title: `${platformLabels[platform]} Default`,
    names,
    kind: "default",
    platform,
  })),
  ...nameListThemes.map((list) => ({ ...list, kind: "theme" })),
];
const builtIn = new Map(builtInLists.map((list) => [list.id, list]));
const key = (name) => name.normalize("NFKC").toLowerCase();
const libraryFile = (root) => join(root, "name-lists.json");

function listError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function readLibrary(root) {
  let data;
  try {
    data = JSON.parse(readFileSync(libraryFile(root), "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return { edited: {}, deleted: [], custom: [] };
    throw new Error(`Invalid name lists file: ${e.message}`);
  }
  const object = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
  const usable = (list) => list && typeof list.title === "string" && Array.isArray(list.names) &&
    list.names.length === MAX_CHANNEL_AGENTS && list.names.every((name) => typeof name === "string");
  const edited = Object.fromEntries(Object.entries(object(data.edited))
    .filter(([id, list]) => builtIn.has(id) && usable(list))
    .map(([id, list]) => [id, { title: list.title, names: [...list.names] }]));
  // Only themes can be deleted; a platform always has its default list.
  const deleted = (Array.isArray(data.deleted) ? data.deleted : []).filter((id) => builtIn.get(id)?.kind === "theme");
  const custom = (Array.isArray(data.custom) ? data.custom : [])
    .filter((list) => usable(list) && typeof list.id === "string" && /^list-[a-f0-9]+$/.test(list.id))
    .map(({ id, title, names }) => ({ id, title, names: [...names] }));
  return { edited, deleted: [...new Set(deleted)], custom };
}

function writeLibrary(root, library) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const temp = join(root, `.name-lists-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, JSON.stringify(library, null, 2) + "\n", { mode: 0o600 });
    renameSync(temp, libraryFile(root));
  } finally {
    rmSync(temp, { force: true });
  }
}

// Every list in the library: platform defaults first, then the shipped
// themes, then lists the human made.
export function listNameLists(root) {
  const library = readLibrary(root);
  return [
    ...builtInLists.filter((list) => !library.deleted.includes(list.id)).map((list) => ({
      ...list,
      ...library.edited[list.id],
      names: [...(library.edited[list.id]?.names || list.names)],
      builtIn: true,
      edited: Boolean(library.edited[list.id]),
    })),
    ...library.custom.map((list) => ({ ...list, kind: "theme", builtIn: false, edited: false })),
  ];
}

// The lists Settings picked, leaving out any that no longer exist.
function pickedLists(root, lists) {
  const ids = new Set(lists.map((list) => list.id));
  return Object.fromEntries(Object.entries(readSettings(root).nameLists || {}).filter(([, id]) => ids.has(id)));
}

// The list each platform uses, by ID.
export function assignedLists(root, lists = listNameLists(root)) {
  const picked = pickedLists(root, lists);
  return Object.fromEntries(Object.keys(channelNames).map((platform) => [platform, picked[platform] || defaultListId(platform)]));
}

// Each platform's ten names, for work-channel slots A-J.
export function resolveNameLists(root) {
  const lists = listNameLists(root);
  const byId = new Map(lists.map((list) => [list.id, list]));
  return Object.fromEntries(Object.entries(assignedLists(root, lists)).map(([platform, id]) =>
    [platform, [...(byId.get(id)?.names || channelNames[platform])]],
  ));
}

// Names for a conversation agent without a persona: the list Settings picked
// for its platform, or none so the usual random names apply.
export function conversationNames(root, engine) {
  try {
    const lists = listNameLists(root);
    const id = pickedLists(root, lists)[channelNamePlatform(engine)];
    return id ? lists.find((list) => list.id === id).names : [];
  } catch {
    return [];
  }
}

function validateList(input, lists, id) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw listError(400, "Send a title and ten names");
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title || title.length > 60 || /[\x00-\x1f\x7f]/.test(title))
    throw listError(400, "Give the list a title of up to 60 characters");
  if (lists.some((list) => list.id !== id && key(list.title) === key(title)))
    throw listError(409, `There is already a list called ${title}`);
  if (!Array.isArray(input.names) || input.names.length !== MAX_CHANNEL_AGENTS)
    throw listError(400, "A name list needs exactly ten names");
  const seen = new Set();
  const names = input.names.map((raw, slot) => {
    const name = typeof raw === "string" ? raw.trim() : "";
    const where = `Slot ${String.fromCharCode(65 + slot)}`;
    if (!name || name.length > 40 || !/^\p{L}[\p{L}\p{M}'-]*$/u.test(name))
      throw listError(400, `${where}: use a first name of up to 40 letters, apostrophes or hyphens`);
    if (isReservedName(name)) throw listError(400, `${where}: ${name} is reserved; choose another name`);
    if (seen.has(key(name))) throw listError(400, `${where}: ${name} is already in this list`);
    seen.add(key(name));
    return name;
  });
  return { title, names };
}

// Platforms can't share a list, and the lists in use can't share a name, so
// an agent's name always shows its platform.
function checkAssignments(picked, lists) {
  const byId = new Map(lists.map((list) => [list.id, list]));
  const owners = new Map(), names = new Map();
  for (const platform of Object.keys(channelNames)) {
    const list = byId.get(picked[platform] || defaultListId(platform));
    if (!list) continue;
    if (owners.has(list.id))
      throw listError(409, `${list.title} is already used for ${platformLabels[owners.get(list.id)]}`);
    owners.set(list.id, platform);
    for (const name of list.names) {
      const other = names.get(key(name));
      if (other)
        throw listError(409, `${name} would be in the names for both ${platformLabels[other]} and ${platformLabels[platform]}. Each platform's names must be different.`);
      names.set(key(name), platform);
    }
  }
}

// Validates the lists picked in Settings and returns them as { platform: id },
// leaving out platforms that use their own default list.
export function normalizeAssignments(input, lists) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw listError(400, "Name lists must map platforms to list IDs");
  const ids = new Set(lists.map((list) => list.id)), picked = {};
  for (const [platform, id] of Object.entries(input)) {
    if (!Object.hasOwn(channelNames, platform)) throw listError(400, `Unknown platform: ${platform}`);
    if (id === "" || id === null || id === defaultListId(platform)) continue;
    if (typeof id !== "string" || !ids.has(id)) throw listError(400, `${platformLabels[platform]}: unknown name list`);
    picked[platform] = id;
  }
  checkAssignments(picked, lists);
  return picked;
}

export function createNameList(root, input) {
  const library = readLibrary(root), lists = listNameLists(root);
  const list = { id: `list-${randomBytes(6).toString("hex")}`, ...validateList(input, lists) };
  library.custom.push(list);
  writeLibrary(root, library);
  return listNameLists(root).find((item) => item.id === list.id);
}

function existing(lists, id) {
  const list = lists.find((item) => item.id === id);
  if (!list) throw listError(404, "Unknown name list");
  return list;
}

export function updateNameList(root, id, input) {
  const library = readLibrary(root), lists = listNameLists(root);
  const current = existing(lists, id), next = validateList(input, lists, id);
  const after = lists.map((list) => (list.id === id ? { ...list, ...next } : list));
  checkAssignments(pickedLists(root, after), after);
  if (!current.builtIn) library.custom = library.custom.map((list) => (list.id === id ? { id, ...next } : list));
  else {
    const original = builtIn.get(id);
    const unchanged = next.title === original.title && next.names.every((name, i) => name === original.names[i]);
    if (unchanged) delete library.edited[id];
    else library.edited[id] = next;
  }
  writeLibrary(root, library);
  return listNameLists(root).find((list) => list.id === id);
}

// Puts a built-in list back the way it shipped.
export function resetNameList(root, id) {
  const library = readLibrary(root), lists = listNameLists(root);
  const current = existing(lists, id);
  if (!current.builtIn) throw listError(409, "Only built-in lists can be reset");
  const original = builtIn.get(id);
  const after = lists.map((list) => (list.id === id ? { ...list, title: original.title, names: [...original.names] } : list));
  checkAssignments(pickedLists(root, after), after);
  delete library.edited[id];
  writeLibrary(root, library);
  return listNameLists(root).find((list) => list.id === id);
}

// Deletes a theme. Platforms that used it go back to their default list.
export function deleteNameList(root, id) {
  const library = readLibrary(root), lists = listNameLists(root);
  const current = existing(lists, id);
  if (current.kind === "default")
    throw listError(409, "A platform's default list can be edited or reset, but not deleted");
  const after = lists.filter((list) => list.id !== id);
  const picked = pickedLists(root, lists);
  const freed = Object.keys(picked).filter((platform) => picked[platform] === id);
  for (const platform of freed) delete picked[platform];
  checkAssignments(picked, after);
  if (current.builtIn) {
    library.deleted.push(id);
    delete library.edited[id];
  } else library.custom = library.custom.filter((list) => list.id !== id);
  writeLibrary(root, library);
  if (freed.length) saveSettings(root, { nameLists: picked });
  return { freed };
}

// Brings back deleted built-in themes as they shipped.
export function restoreNameLists(root) {
  const library = readLibrary(root);
  const restored = library.deleted.length;
  library.deleted = [];
  writeLibrary(root, library);
  return { restored };
}

export function deletedThemeCount(root) {
  return readLibrary(root).deleted.length;
}

// Before Name Lists, each platform's list was edited in Settings
// (settings.channelNames). Carry customized lists over once as edits of that
// platform's default list.
export function migrateLegacyNames(root) {
  if (existsSync(libraryFile(root))) return;
  const legacy = readSettings(root).channelNames || {};
  const edited = {};
  for (const [platform, names] of Object.entries(legacy))
    if (names.some((name, slot) => name !== channelNames[platform][slot]))
      edited[defaultListId(platform)] = { title: `${platformLabels[platform]} Default`, names: [...names] };
  if (Object.keys(edited).length) writeLibrary(root, { edited, deleted: [], custom: [] });
}
