#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (>= 22.13.0) is required but was not found on PATH." >&2
  echo "Install Node.js from https://nodejs.org/ and re-run this script." >&2
  exit 1
fi

node -e '
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 13)) {
    console.error(`Error: Node.js >= 22.13.0 is required (detected ${process.version}).`);
    process.exit(1);
  }
'

needs_install() {
  [ ! -f "$SCRIPT_DIR/node_modules/.package-lock.json" ] && return 0
  node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const root = process.argv[1];
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    for (const dep of Object.keys(pkg.dependencies || {})) {
      if (!fs.existsSync(path.join(root, "node_modules", dep, "package.json"))) {
        process.exit(1);
      }
    }
  ' "$SCRIPT_DIR" >/dev/null 2>&1 || return 0
  return 1
}

if needs_install; then
  if ! command -v npm >/dev/null 2>&1; then
    echo "Error: npm is required to install dependencies but was not found on PATH." >&2
    exit 1
  fi
  node "$SCRIPT_DIR/scripts/install.mjs" --yes
fi

exec node "$SCRIPT_DIR/bin/council-of-bots.js" launch ${1+"$@"}
