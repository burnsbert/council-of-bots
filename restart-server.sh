#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

. "$SCRIPT_DIR/scripts/ensure-node.sh"
council_use_windows_script "$SCRIPT_DIR/restart-server.ps1" ${1+"$@"}
council_find_node "$SCRIPT_DIR" || exit 1

exec "$COUNCIL_NODE_BIN" "$SCRIPT_DIR/bin/council-of-bots.js" restart ${1+"$@"}
