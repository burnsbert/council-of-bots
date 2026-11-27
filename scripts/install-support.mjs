import {
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  unlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";

export function isInstalled(root, prefix, platform = process.platform) {
  if (existsSync(join(root, "node_modules", ".package-lock.json"))) return true;
  if (!prefix) return false;
  const modules =
    platform === "win32"
      ? join(prefix, "node_modules")
      : join(prefix, "lib", "node_modules");
  return ["council-of-bots", "converso"].some((name) =>
    existsSync(join(modules, "@burnsbert", name, "package.json")),
  );
}

export async function confirmReinstall({
  yes = false,
  input = process.stdin,
  output = process.stdout,
} = {}) {
  if (yes) return true;
  if (!input.isTTY) {
    output.write(
      "Council of Bots is already installed. Use --yes to rerun the installation non-interactively.\n",
    );
    return false;
  }
  const prompt = createInterface({ input, output });
  try {
    const answer = await prompt.question(
      "Council of Bots is already installed. Would you like to rerun the installation? [y/N] ",
    );
    return /^(y|yes)$/i.test(answer.trim());
  } catch (error) {
    if (error.code === "ABORT_ERR" || error.code === "ERR_USE_AFTER_CLOSE")
      return false;
    throw error;
  } finally {
    prompt.close();
  }
}

// The former package owns these launchers, so npm cannot replace them when
// linking the renamed package. Never force-overwrite unrelated commands.
export function removeLegacyLaunchers(prefix, platform = process.platform) {
  if (!prefix) return [];
  const bin = platform === "win32" ? prefix : join(prefix, "bin");
  const names =
    platform === "win32"
      ? ["converso", "converso.cmd", "converso.ps1"]
      : ["converso"];
  const removed = [];
  for (const name of names) {
    const path = join(bin, name);
    let stat;
    try {
      stat = lstatSync(path);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    let owned = false;
    if (stat.isSymbolicLink()) {
      const target = resolve(dirname(path), readlinkSync(path));
      owned =
        target ===
        join(
          prefix,
          "lib",
          "node_modules",
          "@burnsbert",
          "converso",
          "bin",
          "converso.js",
        );
    } else if (platform === "win32" && stat.isFile()) {
      const content = readFileSync(path, "utf8").replaceAll("\\", "/");
      owned =
        /"(?:%dp0%|\$basedir)\/node_modules\/@burnsbert\/converso\/bin\/converso\.js"/.test(
          content,
        );
    }
    if (owned) {
      unlinkSync(path);
      removed.push(path);
    }
  }
  return removed;
}
