#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

. "$SCRIPT_DIR/scripts/ensure-node.sh"
council_use_windows_script "$SCRIPT_DIR/start.ps1" ${1+"$@"}
council_find_node "$SCRIPT_DIR" || exit 1
NODE="$COUNCIL_NODE_BIN"

needs_install() {
  [ ! -f "$SCRIPT_DIR/node_modules/.package-lock.json" ] && return 0
  # Missing command, or one made for a different Node.js (an earlier fallback).
  grep -qF "$NODE" "$SCRIPT_DIR/.council/bin/council" 2>/dev/null || return 0
  "$NODE" -e '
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
  COUNCIL_NODE="$NODE" "$NODE" "$SCRIPT_DIR/scripts/install.mjs" --yes
fi

exec "$NODE" "$SCRIPT_DIR/bin/council-of-bots.js" launch ${1+"$@"}
