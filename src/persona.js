import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const templatesDir = fileURLToPath(
  new URL("../persona-templates/", import.meta.url),
);
export function defaultPersonasDir() {
  return resolve(
    process.env.COUNCIL_PERSONAS_DIR ||
      process.env.COUNCIL_SOULS_DIR ||
      fileURLToPath(new URL("../personas/", import.meta.url)),
  );
}

const RESERVED_STEM_RE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const PERSONA_ID_RE = /^[a-z0-9][a-z0-9_-]{0,79}\.md$/;

function personaError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function frontmatterField(front, key) {
  if (!front) return undefined;
  const raw = front
    .match(new RegExp(`^${key}:[ \\t]*(.*)$`, "im"))?.[1]
    ?.trim();
  if (!raw) return undefined;
  if (
    (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) ||
    (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2)
  )
    return raw.slice(1, -1).trim();
  return raw;
}

export function parsePersona(content, filename = "PERSONA.md") {
  if (typeof content !== "string" || Buffer.byteLength(content) > 65536)
    throw new Error("PERSONA.md must be UTF-8 text up to 64 KiB");
  const normalized = content.replace(/^\uFEFF/, "");
  const front = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
  let name =
    frontmatterField(front, "(?:first_name|firstName|name)") ||
    normalized.match(
      /^(?:\*\*)?(?:First name|Name)(?:\*\*)?:\s*(?:\*\*)?([\p{L}\p{M}'-]+)(?:\*\*)?\s*$/imu,
    )?.[1] ||
    normalized.match(/^#\s+([\p{L}\p{M}'-]+)\s*$/mu)?.[1];
  if (!name || name.length > 40 || !/^\p{L}[\p{L}\p{M}'-]*$/u.test(name))
    throw new Error(
      "PERSONA.md needs one first name: YAML first_name: Lucy (or name: Lucy), Name: Lucy, or a # Lucy heading",
    );
  const rawName = typeof filename === "string" ? basename(filename.trim()) : "";
  const safeFilename =
    rawName && rawName !== "." && rawName !== ".."
      ? rawName.slice(0, 120)
      : "PERSONA.md";
  const focus = frontmatterField(front, "focus")?.slice(0, 200);
  return {
    name,
    filename: safeFilename,
    content: normalized,
    ...(focus ? { focus } : {}),
  };
}

export function loadPersona(path) {
  if (typeof path !== "string" || !isAbsolute(path))
    throw new Error("personaPath must be an absolute local path");
  return parsePersona(readFileSync(path, "utf8"), path);
}

export function formatPersonaMarkdown({ name, focus = "", body = "" }) {
  const cleanName = String(name ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim();
  if (
    !cleanName ||
    cleanName.length > 40 ||
    !/^\p{L}[\p{L}\p{M}'-]*$/u.test(cleanName)
  )
    throw personaError(
      400,
      "First name must be one word using letters (optional apostrophe or hyphen)",
    );
  const cleanFocus = String(focus ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 200);
  const cleanBody = String(body ?? "")
    .replace(/^\uFEFF/, "")
    .trim();
  if (!cleanBody)
    throw personaError(400, "Persona instructions cannot be empty");
  const yamlQuote = (v) =>
    /[:#"'{}[\],&*!?|>%@`]|^\s|\s$/.test(v) ? JSON.stringify(v) : v;
  const front = [
    "---",
    `name: ${yamlQuote(cleanName)}`,
    ...(cleanFocus ? [`focus: ${yamlQuote(cleanFocus)}`] : []),
    "---",
  ].join("\n");
  const content = `${front}\n\n# ${cleanName}\n\n${cleanBody}\n`;
  parsePersona(content, `${cleanName.toLowerCase()}.md`);
  return content;
}

export function validatePersonaId(id) {
  if (typeof id !== "string" || !PERSONA_ID_RE.test(id))
    throw personaError(
      400,
      "Persona ID must be a lowercase .md filename with letters, digits, dashes, or underscores",
    );
  const stem = id.slice(0, -3);
  if (RESERVED_STEM_RE.test(stem))
    throw personaError(400, "Persona ID uses a reserved device name");
  return id;
}

function safePersonaPath(dir, id) {
  validatePersonaId(id);
  const resolvedDir = resolve(dir);
  if (existsSync(resolvedDir) && lstatSync(resolvedDir).isSymbolicLink())
    throw personaError(400, "Personas directory must not be a symlink");
  const target = resolve(resolvedDir, id);
  if (dirname(target) !== resolvedDir)
    throw personaError(400, "Invalid persona path");
  if (existsSync(target) && lstatSync(target).isSymbolicLink())
    throw personaError(
      400,
      "Symlinks are not allowed in the personas directory",
    );
  return target;
}

function atomicWrite(target, content) {
  mkdirSync(dirname(target), { recursive: true });
  const temp = join(dirname(target), `.persona-${randomUUID()}.tmp`);
  writeFileSync(temp, content, { encoding: "utf8", flag: "wx" });
  try {
    renameSync(temp, target);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

function templateFilenames() {
  if (!existsSync(templatesDir)) return [];
  return readdirSync(templatesDir)
    .filter((n) => n.endsWith(".md"))
    .sort();
}

export function templatePersonas({ includeContent = false } = {}) {
  return templateFilenames().map((filename) => {
    const path = join(templatesDir, filename);
    const persona = loadPersona(path);
    return {
      id: filename,
      name: persona.name,
      focus: persona.focus,
      ...(includeContent ? { content: persona.content } : {}),
      path,
      fileUrl: pathToFileURL(path).href,
    };
  });
}

export function seedPersonas(
  dir = defaultPersonasDir(),
  { restoreMissing = false } = {},
) {
  const resolvedDir = resolve(dir);
  mkdirSync(resolvedDir, { recursive: true });
  if (lstatSync(resolvedDir).isSymbolicLink())
    throw personaError(400, "Personas directory must not be a symlink");
  // Import the old local library once, including its deleted-default tracking.
  // Leave the source intact and never replace an existing customization.
  const legacyDir = fileURLToPath(new URL("../souls/", import.meta.url));
  const defaultDir = fileURLToPath(new URL("../personas/", import.meta.url));
  const importedPath = join(resolvedDir, ".legacy-imported");
  if (
    resolvedDir === resolve(defaultDir) &&
    existsSync(legacyDir) &&
    !existsSync(importedPath)
  ) {
    if (lstatSync(legacyDir).isSymbolicLink())
      throw personaError(
        400,
        "Legacy personas directory must not be a symlink",
      );
    for (const filename of readdirSync(legacyDir)) {
      if (filename !== ".initialized" && !PERSONA_ID_RE.test(filename))
        continue;
      const source = join(legacyDir, filename);
      const target = join(resolvedDir, filename);
      if (lstatSync(source).isFile() && !existsSync(target))
        copyFileSync(source, target);
    }
    atomicWrite(importedPath, "Imported legacy library\n");
  }
  const markerPath = join(resolvedDir, ".initialized");
  let seeded = new Set();
  if (existsSync(markerPath)) {
    try {
      const parsed = JSON.parse(readFileSync(markerPath, "utf8"));
      if (Array.isArray(parsed?.seeded)) seeded = new Set(parsed.seeded);
    } catch {}
  }
  const templates = templateFilenames();
  const copied = [];
  for (const filename of templates) {
    const target = join(resolvedDir, filename);
    if (!restoreMissing && seeded.has(filename)) continue;
    if (!existsSync(target)) {
      copyFileSync(join(templatesDir, filename), target);
      copied.push(filename);
    }
    seeded.add(filename);
  }
  atomicWrite(
    markerPath,
    JSON.stringify({ seeded: [...seeded].sort() }, null, 2) + "\n",
  );
  return { dir: resolvedDir, copied, totalTemplates: templates.length };
}

export function ensurePersonasSeeded(dir = defaultPersonasDir()) {
  const resolvedDir = resolve(dir);
  if (existsSync(join(resolvedDir, ".initialized"))) return;
  seedPersonas(resolvedDir);
}

export function missingDefaultPersonas(dir = defaultPersonasDir()) {
  const resolvedDir = resolve(dir);
  ensurePersonasSeeded(resolvedDir);
  return templateFilenames().filter(
    (filename) => !existsSync(join(resolvedDir, filename)),
  );
}

export function listPersonas({
  dir = defaultPersonasDir(),
  includeContent = false,
  autoSeed = true,
} = {}) {
  const resolvedDir = resolve(dir);
  if (autoSeed) ensurePersonasSeeded(resolvedDir);
  if (!existsSync(resolvedDir)) return [];
  const items = [];
  for (const filename of readdirSync(resolvedDir)
    .filter((n) => n.endsWith(".md"))
    .sort()) {
    const path = join(resolvedDir, filename);
    try {
      if (lstatSync(path).isSymbolicLink()) continue;
      const persona = loadPersona(path);
      items.push({
        id: filename,
        name: persona.name,
        focus: persona.focus,
        ...(includeContent ? { content: persona.content } : {}),
        path,
        fileUrl: pathToFileURL(path).href,
      });
    } catch {}
  }
  return items.sort(
    (a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
      a.id.localeCompare(b.id),
  );
}

export function examplePersonas(options = {}) {
  return listPersonas(options);
}

function slugForName(name) {
  let stem = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  if (!stem || !/^[a-z0-9]/.test(stem) || RESERVED_STEM_RE.test(stem))
    stem = `persona-${stem || "persona"}`;
  return stem;
}

function contentFromInput(input, fallbackName = "PERSONA.md") {
  if (typeof input?.content === "string") {
    try {
      return parsePersona(input.content, input.filename || fallbackName);
    } catch (e) {
      throw personaError(400, e.message);
    }
  }
  const formatted = formatPersonaMarkdown({
    name: input?.name,
    focus: input?.focus,
    body: input?.body,
  });
  return parsePersona(formatted, fallbackName);
}

export function createPersona(input, dir = defaultPersonasDir()) {
  const resolvedDir = resolve(dir);
  ensurePersonasSeeded(resolvedDir);
  const parsed = contentFromInput(input);
  const existing = listPersonas({ dir: resolvedDir, autoSeed: false });
  const targetLower = parsed.name.normalize("NFKC").toLowerCase();
  if (
    existing.some((s) => s.name.normalize("NFKC").toLowerCase() === targetLower)
  )
    throw personaError(
      409,
      `A persona named ${parsed.name} already exists in the library`,
    );
  const baseStem = slugForName(parsed.name);
  let id = `${baseStem}.md`;
  for (let n = 2; existsSync(join(resolvedDir, id)); n++)
    id = `${baseStem}-${n}.md`;
  const target = safePersonaPath(resolvedDir, id);
  atomicWrite(target, parsed.content);
  return {
    id,
    name: parsed.name,
    focus: parsed.focus,
    content: parsed.content,
    path: target,
    fileUrl: pathToFileURL(target).href,
  };
}

export function updatePersona(id, input, dir = defaultPersonasDir()) {
  const resolvedDir = resolve(dir);
  ensurePersonasSeeded(resolvedDir);
  const target = safePersonaPath(resolvedDir, id);
  if (!existsSync(target)) throw personaError(404, "Persona not found");
  const parsed = contentFromInput(input, id);
  const existing = listPersonas({ dir: resolvedDir, autoSeed: false });
  const targetLower = parsed.name.normalize("NFKC").toLowerCase();
  if (
    existing.some(
      (s) =>
        s.id !== id && s.name.normalize("NFKC").toLowerCase() === targetLower,
    )
  )
    throw personaError(
      409,
      `Another persona named ${parsed.name} already exists in the library`,
    );
  atomicWrite(target, parsed.content);
  return {
    id,
    name: parsed.name,
    focus: parsed.focus,
    content: parsed.content,
    path: target,
    fileUrl: pathToFileURL(target).href,
  };
}

export function deletePersona(id, dir = defaultPersonasDir()) {
  const resolvedDir = resolve(dir);
  ensurePersonasSeeded(resolvedDir);
  const target = safePersonaPath(resolvedDir, id);
  if (!existsSync(target)) throw personaError(404, "Persona not found");
  unlinkSync(target);
  return { ok: true, id };
}
