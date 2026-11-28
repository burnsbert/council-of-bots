import {
  readFileSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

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
    if (
      settings.orchestratorGuidance !== undefined &&
      (typeof settings.orchestratorGuidance !== "string" ||
        settings.orchestratorGuidance.length > 16000)
    )
      throw new Error(
        "orchestratorGuidance must be text up to 16000 characters",
      );
    return settings;
  } catch (e) {
    if (e.code === "ENOENT") return {};
    throw new Error(`Invalid Council of Bots settings: ${e.message}`);
  }
}
export function saveSettings(root, patch) {
  const settings = { ...readSettings(root), ...patch };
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
