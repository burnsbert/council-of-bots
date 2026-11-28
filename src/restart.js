import { spawn } from "node:child_process";
import { openSync, closeSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Called only after the old listener and data-directory lock have closed.
export async function restartProcess({ root, port, personasDir }) {
  const log = openSync(join(root, "server.log"), "a");
  try {
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(new URL("../bin/council-of-bots.js", import.meta.url)),
        "serve",
      ],
      {
        detached: true,
        windowsHide: true,
        stdio: ["ignore", log, log],
        env: {
          ...process.env,
          COUNCIL_HOME: root,
          COUNCIL_PORT: String(port),
          COUNCIL_PERSONAS_DIR: personasDir,
        },
      },
    );
    await new Promise((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.unref();
  } finally {
    closeSync(log);
  }
}
