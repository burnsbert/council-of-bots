import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { MAX_CHANNEL_AGENTS, channelNamePlatform, channelNames, isReservedName } from "./channel-names.js";
import { nameListThemes, platformLabels } from "./name-list-themes.js";
import { orchestratorName, readSettings, saveSettings } from "./settings.js";

// Name Lists: the library of twelve-name lists agents are named from. Each
// platform uses one primary list: its own default list unless Settings picks
// another. A platform can add a secondary list, which makes its names the
// primary list's twelve followed by the secondary list's twelve.
// Work-channel slots A-L take the primary names in order; the secondary names
// are more to choose from, and take the first free slot. A conversation agent with no persona and no chosen name takes the first
// free name from the lists Settings picked for its platform (or a random one,
// if Settings says so), and keeps the usual random names otherwise.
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

// Every list in the library, in alphabetical order by title.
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
  ].sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
}

// The lists Settings picked, leaving out any that no longer exist.
function pick(saved, lists) {
  const ids = new Set(lists.map((list) => list.id));
  return Object.fromEntries(Object.entries(saved || {}).filter(([, id]) => ids.has(id)));
}
const pickedLists = (root, lists) => pick(readSettings(root).nameLists, lists);
const pickedSecondary = (root, lists) => pick(readSettings(root).secondaryNameLists, lists);

// The list each platform uses, by ID.
export function assignedLists(root, lists = listNameLists(root)) {
  const picked = pickedLists(root, lists);
  return Object.fromEntries(Object.keys(channelNames).map((platform) => [platform, picked[platform] || defaultListId(platform)]));
}

// The secondary list each platform adds, by ID; blank for none.
export function assignedSecondaryLists(root, lists = listNameLists(root)) {
  const picked = pickedSecondary(root, lists);
  return Object.fromEntries(Object.keys(channelNames).map((platform) => [platform, picked[platform] || ""]));
}

// A platform's names: its primary list, then its secondary list if it has one.
function pool(byId, platform, primaryId, secondaryId) {
  const names = (id) => byId.get(id)?.names || [];
  const primary = byId.has(primaryId) ? names(primaryId) : channelNames[platform];
  return [...primary, ...(secondaryId && secondaryId !== primaryId ? names(secondaryId) : [])];
}

// Each platform's names, for work-channel slots A-L (twenty-four to choose from with a secondary list; the slots are still twelve).
export function resolveNameLists(root) {
  const lists = listNameLists(root);
  const byId = new Map(lists.map((list) => [list.id, list]));
  const secondary = pickedSecondary(root, lists);
  return Object.fromEntries(Object.entries(assignedLists(root, lists)).map(([platform, id]) =>
    [platform, [...pool(byId, platform, id, secondary[platform])]],
  ));
}

// Names for a conversation agent without a persona: the lists Settings picked
// for its platform, or none so the usual random names apply.
export function conversationNames(root, engine) {
  try {
    const lists = listNameLists(root), platform = channelNamePlatform(engine);
    const primary = pickedLists(root, lists)[platform], secondary = pickedSecondary(root, lists)[platform];
    if (!primary && !secondary) return [];
    return pool(new Map(lists.map((list) => [list.id, list])), platform, primary || defaultListId(platform), secondary);
  } catch {
    return [];
  }
}

function validateList(input, lists, id) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw listError(400, "Send a title and twelve names");
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title || title.length > 60 || /[\x00-\x1f\x7f]/.test(title))
    throw listError(400, "Give the list a title of up to 60 characters");
  if (lists.some((list) => list.id !== id && key(list.title) === key(title)))
    throw listError(409, `There is already a list called ${title}`);
  if (!Array.isArray(input.names) || input.names.length !== MAX_CHANNEL_AGENTS)
    throw listError(400, "A name list needs exactly twelve names");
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

// Several platforms can use the same list: work-channel slots are
// channel-wide, so each agent takes a different name from it. Different lists
// in use can't share a name, or two agents could need the same one. None of
// them can use the orchestrator's name either. Primary and secondary lists
// count alike, and a platform's two lists must differ.
function checkAssignments(picked, secondary, lists, orchestrator) {
  const byId = new Map(lists.map((list) => [list.id, list]));
  const names = new Map();
  for (const platform of Object.keys(channelNames)) {
    const primaryId = picked[platform] || defaultListId(platform);
    if (secondary[platform] && secondary[platform] === primaryId)
      throw listError(409, `${platformLabels[platform]}: the secondary list must be different from the primary list`);
    for (const [id, label] of [[primaryId, platformLabels[platform]], [secondary[platform], `${platformLabels[platform]} secondary`]]) {
      const list = byId.get(id);
      if (!list) continue;
      for (const name of list.names) {
        const other = names.get(key(name));
        if (other && other.list !== list)
          throw listError(409, `${name} is in both ${other.list.title} (${other.label}) and ${list.title} (${label}). Different lists in use can't share a name.`);
        if (!other) names.set(key(name), { list, platform, label });
      }
    }
  }
  const taken = orchestrator && names.get(key(orchestrator));
  if (taken)
    throw listError(409, `${orchestrator} is in the names for ${platformLabels[taken.platform]}. The orchestrator's name must be different.`);
}

// Checks a new orchestrator name against the lists platforms use.
export function checkOrchestratorName(root, name) {
  const lists = listNameLists(root);
  checkAssignments(pickedLists(root, lists), pickedSecondary(root, lists), lists, name);
}

// Reads the lists picked in a request as { platform: id }, leaving out
// platforms that use their default list (primary) or add no list (secondary).
function parsePicks(input, lists, { secondary = false } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw listError(400, "Name lists must map platforms to list IDs");
  const ids = new Set(lists.map((list) => list.id)), picked = {};
  for (const [platform, id] of Object.entries(input)) {
    if (!Object.hasOwn(channelNames, platform)) throw listError(400, `Unknown platform: ${platform}`);
    if (id === "" || id === null || (!secondary && id === defaultListId(platform))) continue;
    if (typeof id !== "string" || !ids.has(id)) throw listError(400, `${platformLabels[platform]}: unknown name list`);
    picked[platform] = id;
  }
  return picked;
}

// Validates the lists picked in Settings and returns them as { platform: id },
// leaving out platforms that use their own default list.
export function normalizeAssignments(input, lists, orchestrator) {
  const picked = parsePicks(input, lists);
  checkAssignments(picked, {}, lists, orchestrator);
  return picked;
}

// Validates the primary and secondary lists in a settings request, each checked
// against the other's saved picks when only one is sent, and returns the
// settings to save.
export function normalizePicks(root, body, orchestrator) {
  const lists = listNameLists(root);
  const hasPrimary = Object.hasOwn(body, "nameLists"), hasSecondary = Object.hasOwn(body, "secondaryNameLists");
  const primary = hasPrimary ? parsePicks(body.nameLists, lists) : pickedLists(root, lists);
  const secondary = hasSecondary ? parsePicks(body.secondaryNameLists, lists, { secondary: true }) : pickedSecondary(root, lists);
  checkAssignments(primary, secondary, lists, orchestrator);
  return { ...(hasPrimary && { nameLists: primary }), ...(hasSecondary && { secondaryNameLists: secondary }) };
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
  checkAssignments(pickedLists(root, after), pickedSecondary(root, after), after, orchestratorName(root));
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
  checkAssignments(pickedLists(root, after), pickedSecondary(root, after), after, orchestratorName(root));
  delete library.edited[id];
  writeLibrary(root, library);
  return listNameLists(root).find((list) => list.id === id);
}

// Deletes a theme. Platforms that used it go back to their default list, and
// lose a secondary list that was it.
export function deleteNameList(root, id) {
  const library = readLibrary(root), lists = listNameLists(root);
  const current = existing(lists, id);
  if (current.kind === "default")
    throw listError(409, "A platform's default list can be edited or reset, but not deleted");
  const after = lists.filter((list) => list.id !== id);
  const picked = pickedLists(root, lists), secondary = pickedSecondary(root, lists);
  const freedPrimary = Object.keys(picked).filter((platform) => picked[platform] === id);
  const freedSecondary = Object.keys(secondary).filter((platform) => secondary[platform] === id);
  for (const platform of freedPrimary) delete picked[platform];
  for (const platform of freedSecondary) delete secondary[platform];
  checkAssignments(picked, secondary, after, orchestratorName(root));
  if (current.builtIn) {
    library.deleted.push(id);
    delete library.edited[id];
  } else library.custom = library.custom.filter((list) => list.id !== id);
  writeLibrary(root, library);
  const freed = [...new Set([...freedPrimary, ...freedSecondary])];
  if (freed.length) saveSettings(root, {
    ...(freedPrimary.length && { nameLists: picked }),
    ...(freedSecondary.length && { secondaryNameLists: secondary }),
  });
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
