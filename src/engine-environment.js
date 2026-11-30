import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { home } from "./config.js";

// v1 and v2 can use incompatible schemas in the same default OpenCode database.
// Scope only Council-managed v1 processes; retain the normal config and auth paths.
export function engineEnvironment(engine, env = process.env) {
  if (engine !== "opencode") return env;
  const root = resolve(env.COUNCIL_HOME || env.CONVERSO_HOME || home);
  mkdirSync(root, { recursive: true });
  return { ...env, OPENCODE_DB: join(root, "opencode-v1.db") };
}
