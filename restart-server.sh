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

exec node "$SCRIPT_DIR/bin/council-of-bots.js" restart ${1+"$@"}
