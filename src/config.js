import { homedir } from "node:os";
import { resolve, join } from "node:path";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { readSettings } from "./settings.js";

const defaultHome = join(homedir(), ".council-of-bots");
const legacyHome = join(homedir(), ".converso");
const explicitHome = process.env.COUNCIL_HOME || process.env.CONVERSO_HOME;
export const home = resolve(
  explicitHome ||
    (!existsSync(defaultHome) && existsSync(legacyHome)
      ? legacyHome
      : defaultHome),
);
const rawPort = (process.env.COUNCIL_PORT ?? process.env.CONVERSO_PORT)?.trim();
export const port =
  rawPort === undefined || rawPort === ""
    ? (readSettings(home).port ?? 4317)
    : Number(rawPort);
if (!Number.isInteger(port) || port < 0 || port > 65535)
  throw new Error(
    "COUNCIL_PORT / CONVERSO_PORT must be an integer between 0 and 65535",
  );
export const baseUrl = `http://127.0.0.1:${port}`;
export const fileUrl = (p) => pathToFileURL(p).href;
export function ensureHome(dir = home) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}
export function runtime(dir = home) {
  try {
    return JSON.parse(readFileSync(join(dir, "server.json"), "utf8"));
  } catch {
    return null;
  }
}
export function openTarget(target, folder = false) {
  let command, args;
  if (process.platform === "win32") {
    command = folder ? "explorer.exe" : "rundll32.exe";
    args = folder ? [target] : ["url.dll,FileProtocolHandler", target];
  } else {
    command = process.platform === "darwin" ? "open" : "xdg-open";
    args = [target];
  }
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
export async function request(path, body, token, url = baseUrl, method) {
  const response = await fetch(url + path, {
    method: method || (body === undefined ? "GET" : "POST"),
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(35000),
  });
  const text = await response.text();
  let data,
    validJson = false;
  try {
    data = text ? JSON.parse(text) : {};
    validJson = true;
  } catch {
    data = { error: text.slice(0, 200) || response.statusText };
  }
  if (!response.ok) {
    const err = new Error(data?.error || response.statusText);
    err.status = response.status;
    err.details = data?.details;
    throw err;
  }
  if (!validJson) throw new Error("Unexpected non-JSON response");
  return data;
}
