#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { main, live, start } from "./council-of-bots.js";

export { live, start, main };
const self = fileURLToPath(import.meta.url);
let isMain = false;
try {
  isMain =
    !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(self);
} catch {}
if (isMain)
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
