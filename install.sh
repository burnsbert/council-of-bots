#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (>= 22.13.0) is required but was not found on PATH." >&2
  echo "Install Node.js from https://nodejs.org/ and re-run this script." >&2
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "Error: npm is required but was not found on PATH." >&2
  exit 1
fi

exec node "$SCRIPT_DIR/scripts/install.mjs" ${1+"$@"}
