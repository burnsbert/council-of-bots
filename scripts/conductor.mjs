import { homedir } from "node:os";
import { join, resolve } from "node:path";

// The usual launch is an alias for Council. Let src/config.js resolve the
// installed profile, saved port, legacy paths and environment overrides.
const preview = process.argv[2] === "--preview";
if (preview) process.argv.splice(2, 1);

// Keep the old preview library accessible without mixing its projects or
// personas into the installed profile. Select it before importing the CLI.
const { COUNCIL_CONDUCTOR_HOME: home, COUNCIL_CONDUCTOR_PORT: port } = process.env;
if (preview || home || port) {
  const root = resolve(home || join(homedir(), ".council-conductor"));
  process.env.COUNCIL_HOME = root;
  process.env.COUNCIL_PERSONAS_DIR = join(root, "personas");
  if (port || preview) process.env.COUNCIL_PORT = port || "4389";
}

try {
  const { main } = await import("../bin/council-of-bots.js");
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
