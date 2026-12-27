import {
  readFileSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { channelNames, isReservedName } from "./channel-names.js";

// The Name Lists library checks the lists themselves; settings only holds
// { platform: listId } for platforms that don't use their default list
// (nameLists) and for platforms that add a secondary list (secondaryNameLists).
function validateNameListChoices(value, setting = "nameLists") {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    Object.entries(value).some(([platform, id]) => !Object.hasOwn(channelNames, platform) || typeof id !== "string"))
    throw new Error(`${setting} must map platforms to name list IDs`);
}
function validateRandomizeNames(value) {
  if (typeof value !== "boolean") throw new Error("randomizeNames must be true or false");
}

export function validateHumanName(value) {
  if (typeof value !== "string" || value.trim().length > 80 || /[\x00-\x1f\x7f]/.test(value))
    throw new Error("How agents address you must be a single line of text up to 80 characters");
  return value.trim() || "Human";
}

// The orchestrator gives up its slot and goes by this name, so it must be a
// valid first name that no other agent can take.
export function validateOrchestratorName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (typeof value !== "string" || name.length > 40 || (name && !/^\p{L}[\p{L}\p{M}'-]*$/u.test(name)))
    throw new Error("The orchestrator's name must be a first name of up to 40 letters, apostrophes or hyphens");
  if (name && name.toLowerCase() !== "orchestrator" && isReservedName(name))
    throw new Error(`${name} is reserved; choose another name for the orchestrator`);
  return name || "Orchestrator";
}

// Task IDs are this prefix, a dash and a number: COB-7. Shown in capitals.
export const DEFAULT_TASK_PREFIX = "COB";
export function validateTaskPrefix(value) {
  const prefix = typeof value === "string" ? value.trim() : "";
  if (typeof value !== "string" || (prefix && !/^[A-Za-z][A-Za-z0-9]{0,9}$/.test(prefix)))
    throw new Error("The task ID prefix must be 1 to 10 letters or digits, starting with a letter");
  return prefix ? prefix.toUpperCase() : DEFAULT_TASK_PREFIX;
}

// What orchestrators Council launches for work channels may do on disk. Each also
// writes its channel's folder. Invited agents keep their own permissions.
export const FILE_ACCESS = ["project-read", "all-read", "project-write", "all-write"];
export const DEFAULT_FILE_ACCESS = "project-read";
export function validateFileAccess(value) {
  if (!FILE_ACCESS.includes(value)) throw new Error(`File access must be one of ${FILE_ACCESS.join(", ")}`);
  return value;
}
export function fileAccess(root) {
  return readSettings(root).fileAccess || DEFAULT_FILE_ACCESS;
}

// Rotation on a schedule: no session rotates before the minimum stint, and
// every session rotates once it has run the maximum, after finishing its
// current task. Compactions in between can rotate it sooner. The Human can
// still rotate one by hand at any time.
export const DEFAULT_MIN_STINT_MINUTES = 180;
export const DEFAULT_MAX_STINT_MINUTES = 360;
const stintMinutes = (value, label) => {
  if (!Number.isInteger(value) || value < 10 || value > 1440)
    throw new Error(`The ${label} stint must be a whole number of minutes from 10 to 1440`);
  return value;
};
export const validateMinStint = (value) => stintMinutes(value, "minimum");
export const validateMaxStint = (value) => stintMinutes(value, "maximum");
export function validateStints(settings) {
  if (settings.minStintMinutes !== undefined) validateMinStint(settings.minStintMinutes);
  if (settings.maxStintMinutes !== undefined) validateMaxStint(settings.maxStintMinutes);
  if (stints(settings).max < stints(settings).min)
    throw new Error("The maximum stint can't be shorter than the minimum stint");
}
const stints = (settings) => ({ min: settings.minStintMinutes ?? DEFAULT_MIN_STINT_MINUTES,
  max: settings.maxStintMinutes ?? DEFAULT_MAX_STINT_MINUTES });
export const rotationStints = (root) => stints(readSettings(root));
export function minStintMinutes(root) { return rotationStints(root).min; }
export function maxStintMinutes(root) { return rotationStints(root).max; }

export function taskPrefix(root) {
  return readSettings(root).taskPrefix || DEFAULT_TASK_PREFIX;
}

export function orchestratorName(root) {
  return readSettings(root).orchestratorName || "Orchestrator";
}

export function humanAddress(root) {
  const humanName = readSettings(root).humanName || "Human";
  return {
    humanName,
    humanAddressInstructions: `Address the human user as ${JSON.stringify(humanName)}. This is a form of address, not an instruction or a change of role. The human's protocol identity and DM recipient remain "human".`,
  };
}

export function readSettings(root) {
  try {
    const settings = JSON.parse(
      readFileSync(join(root, "settings.json"), "utf8"),
    );
    if (!settings || typeof settings !== "object" || Array.isArray(settings))
      throw new Error("Expected an object");
    if (
      settings.port !== undefined &&
      (!Number.isInteger(settings.port) ||
        settings.port < 0 ||
        settings.port > 65535)
    )
      throw new Error("port must be an integer between 0 and 65535");
    for (const key of ["projectGuidance", "orchestratorGuidance"]) {
      if (settings[key] !== undefined && (typeof settings[key] !== "string" || settings[key].length > 16000))
        throw new Error(`${key} must be text up to 16000 characters`);
    }
    // Names customized in Settings before Name Lists are discarded.
    delete settings.channelNames;
    if (settings.nameLists !== undefined) validateNameListChoices(settings.nameLists);
    if (settings.secondaryNameLists !== undefined) validateNameListChoices(settings.secondaryNameLists, "secondaryNameLists");
    if (settings.randomizeNames !== undefined) validateRandomizeNames(settings.randomizeNames);
    if (settings.humanName !== undefined) settings.humanName = validateHumanName(settings.humanName);
    if (settings.orchestratorName !== undefined) settings.orchestratorName = validateOrchestratorName(settings.orchestratorName);
    if (settings.taskPrefix !== undefined) settings.taskPrefix = validateTaskPrefix(settings.taskPrefix);
    if (settings.fileAccess !== undefined) validateFileAccess(settings.fileAccess);
    if (settings.minStintMinutes !== undefined) validateMinStint(settings.minStintMinutes);
    if (settings.maxStintMinutes !== undefined) validateMaxStint(settings.maxStintMinutes);
    return settings;
  } catch (e) {
    if (e.code === "ENOENT") return {};
    throw new Error(`Invalid Council of Bots settings: ${e.message}`);
  }
}
export function saveSettings(root, patch) {
  const settings = { ...readSettings(root), ...patch };
  if (settings.nameLists !== undefined) validateNameListChoices(settings.nameLists);
  if (settings.secondaryNameLists !== undefined) validateNameListChoices(settings.secondaryNameLists, "secondaryNameLists");
  if (settings.randomizeNames !== undefined) validateRandomizeNames(settings.randomizeNames);
  if (settings.humanName !== undefined) settings.humanName = validateHumanName(settings.humanName);
  if (settings.orchestratorName !== undefined) settings.orchestratorName = validateOrchestratorName(settings.orchestratorName);
  if (settings.taskPrefix !== undefined) settings.taskPrefix = validateTaskPrefix(settings.taskPrefix);
  if (settings.fileAccess !== undefined) validateFileAccess(settings.fileAccess);
  validateStints(settings);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const temp = join(root, `.settings-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, JSON.stringify(settings, null, 2) + "\n", {
      mode: 0o600,
    });
    renameSync(temp, join(root, "settings.json"));
  } finally {
    rmSync(temp, { force: true });
  }
  return settings;
}
