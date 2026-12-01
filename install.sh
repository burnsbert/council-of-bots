#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Council runs on its own copy of Node.js in .council/node, so the Node.js on
# your PATH (if any) is never changed or required.
. "$SCRIPT_DIR/scripts/ensure-node.sh"
council_use_windows_script "$SCRIPT_DIR/install.ps1" ${1+"$@"}
council_find_node "$SCRIPT_DIR" || exit 1

COUNCIL_NODE="$COUNCIL_NODE_BIN" exec "$COUNCIL_NODE_BIN" "$SCRIPT_DIR/scripts/install.mjs" ${1+"$@"}
