import net from "node:net";
import { createInterface } from "node:readline/promises";
import { readSettings } from "../src/settings.js";

export function probePort(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", (e) => {
      if (["EADDRINUSE", "EACCES"].includes(e.code)) resolve(null);
      else reject(e);
    });
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () => {
      const chosen = server.address().port;
      server.close(() => resolve(chosen));
    });
  });
}
export async function suggestPort(preferred = 4317) {
  return (await probePort(preferred)) || (await probePort(0));
}
export function portArgument(args) {
  const index = args.indexOf("--port");
  const equal = args.find((a) => a.startsWith("--port="));
  const value = index >= 0 ? args[index + 1] : equal?.slice(7);
  if (index < 0 && !equal) return undefined;
  if (!/^\d+$/.test(value || "") || Number(value) < 1 || Number(value) > 65535)
    throw new Error("--port requires an integer between 1 and 65535");
  return Number(value);
}
// True when Council of Bots answers on this port. On a rerun the saved port
// is usually busy only because Council's own server is using it.
export async function councilServerOn(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(1500),
    });
    return response.ok && (await response.json()).service === "council-of-bots";
  } catch {
    return false;
  }
}

export async function chooseInstallPort(
  root,
  {
    args = [],
    input = process.stdin,
    output = process.stdout,
    keepSaved = false,
  } = {},
) {
  const explicit = portArgument(args);
  const saved = readSettings(root).port;
  const savedHeldByCouncil =
    !!saved && !(await probePort(saved)) && (await councilServerOn(saved));
  const usable = async (port) =>
    (port === saved && savedHeldByCouncil) || !!(await probePort(port));
  const savedUsable = !!saved && (await usable(saved));
  if (explicit === undefined && savedUsable && keepSaved) {
    output.write(`Keeping local server port ${saved}.\n`);
    return saved;
  }
  const suggested = savedUsable ? saved : await suggestPort(saved || 4317);
  if (explicit !== undefined) {
    if (!(await usable(explicit)))
      throw new Error(
        `Port ${explicit} is in use or unavailable. Try --port ${suggested}, or stop the service using ${explicit} and retry.`,
      );
    return explicit;
  }
  output.write(`Suggested unused local port: ${suggested}\n`);
  if (!input.isTTY) {
    output.write(`Using ${suggested}. Override with --port NUMBER.\n`);
    return suggested;
  }
  const prompt = createInterface({ input, output });
  try {
    for (;;) {
      const answer = (
        await prompt.question(`Local server port [${suggested}]: `)
      ).trim();
      const selected = answer ? Number(answer) : suggested;
      if (
        (answer && !/^\d+$/.test(answer)) ||
        !Number.isInteger(selected) ||
        selected < 1 ||
        selected > 65535
      ) {
        output.write("Enter a port between 1 and 65535.\n");
        continue;
      }
      if (!(await usable(selected))) {
        output.write(`Port ${selected} is unavailable. Choose another port.\n`);
        continue;
      }
      return selected;
    }
  } finally {
    prompt.close();
  }
}
