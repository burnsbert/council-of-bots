// Run this experiment alongside an installed Council. Read configuration
// only after selecting its own data, persona and server paths.
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(process.env.COUNCIL_CONDUCTOR_HOME || join(homedir(), ".council-conductor"));
process.env.COUNCIL_HOME = root;
process.env.COUNCIL_PORT = process.env.COUNCIL_CONDUCTOR_PORT || "4389";
process.env.COUNCIL_PERSONAS_DIR = join(root, "personas");

try {
  const { main } = await import("../bin/council-of-bots.js");
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
