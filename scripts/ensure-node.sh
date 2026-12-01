# Sourced by install.sh, start.sh and restart-server.sh.
#
# council_find_node ROOT sets COUNCIL_NODE_BIN to a Node.js that can run
# Council of Bots, meaning one with node:sqlite (Node 22.13 or newer). It
# prefers Council's own copy in ROOT/.council/node and downloads the version
# pinned in scripts/node-runtime.txt when that copy is missing or out of date.
# Without a download it falls back to the Node.js on PATH. Setting COUNCIL_NODE
# to a Node.js path skips all of this.

council_node_works() {
  [ -n "$1" ] && "$1" -e "require('node:sqlite')" >/dev/null 2>&1
}

council_node_platform() {
  case "$(uname -s)" in
    Darwin)
      # Node.js 24 needs macOS 13.5 or newer. Older Macs use their own Node.js.
      sw_vers -productVersion 2>/dev/null |
        awk -F. '{ exit !($1 > 13 || ($1 == 13 && $2 >= 5)) }' || return 0
      # A terminal running under Rosetta reports x86_64 on Apple silicon.
      if [ "$(sysctl -in hw.optional.arm64 2>/dev/null)" = 1 ]; then
        echo darwin-arm64
      else
        echo darwin-x64
      fi
      ;;
    Linux)
      case "$(uname -m)" in
        x86_64) echo linux-x64 ;;
        aarch64 | arm64) echo linux-arm64 ;;
      esac
      ;;
  esac
}

# Prints "sha256 file" for PLATFORM from the manifest.
council_node_asset() {
  grep -- "-$2\.tar\.gz\$" "$1/scripts/node-runtime.txt" 2>/dev/null | head -n 1
}

council_download_node() {
  local root=$1 platform=$2 line sum file name version tmp actual
  line=$(council_node_asset "$root" "$platform")
  [ -n "$line" ] || return 1
  sum=${line%% *}
  file=${line##* }
  name=${file%.tar.gz}
  version=${name#node-}
  version=${version%-"$platform"}
  tmp="$root/.council/download"
  rm -rf "$tmp" && mkdir -p "$tmp" || return 1

  echo "Downloading Node.js $version for Council of Bots..." >&2
  if command -v curl >/dev/null 2>&1; then
    curl -fL --progress-bar --retry 2 -o "$tmp/$file" "https://nodejs.org/dist/$version/$file"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$tmp/$file" "https://nodejs.org/dist/$version/$file"
  else
    echo "Neither curl nor wget is available to download Node.js." >&2
    false
  fi || {
    rm -rf "$tmp"
    return 1
  }

  if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum "$tmp/$file")
  else
    actual=$(shasum -a 256 "$tmp/$file" 2>/dev/null)
  fi
  if [ "${actual%% *}" != "$sum" ]; then
    echo "The Node.js download failed its checksum check, so it was not used." >&2
    rm -rf "$tmp"
    return 1
  fi
  (cd "$tmp" && tar -xzf "$file" --no-same-owner) || {
    rm -rf "$tmp"
    return 1
  }
  if ! council_node_works "$tmp/$name/bin/node"; then
    echo "The downloaded Node.js does not run on this system." >&2
    rm -rf "$tmp"
    return 1
  fi
  rm -rf "$root/.council/node.old"
  if [ -d "$root/.council/node" ]; then
    mv "$root/.council/node" "$root/.council/node.old" || return 1
  fi
  if ! mv "$tmp/$name" "$root/.council/node"; then
    [ -d "$root/.council/node.old" ] && mv "$root/.council/node.old" "$root/.council/node"
    return 1
  fi
  rm -rf "$tmp" "$root/.council/node.old"
}

council_find_node() {
  local root=$1 own="$1/.council/node/bin/node" platform line want system
  COUNCIL_NODE_BIN=
  if [ -n "${COUNCIL_NODE:-}" ]; then
    if council_node_works "$COUNCIL_NODE"; then
      COUNCIL_NODE_BIN=$COUNCIL_NODE
      return 0
    fi
    echo "Error: COUNCIL_NODE ($COUNCIL_NODE) is not Node.js 22.13 or newer." >&2
    return 1
  fi

  platform=$(council_node_platform)
  if [ -n "$platform" ]; then
    line=$(council_node_asset "$root" "$platform")
    want=${line##* node-}
    want=${want%%-*}
    if [ -n "$want" ] && [ -x "$own" ] && [ "$("$own" -v 2>/dev/null)" = "$want" ]; then
      COUNCIL_NODE_BIN=$own
      return 0
    fi
    if council_download_node "$root" "$platform"; then
      COUNCIL_NODE_BIN=$own
      return 0
    fi
  fi

  # An older copy from an earlier install still works while offline.
  if council_node_works "$own"; then
    COUNCIL_NODE_BIN=$own
    return 0
  fi
  system=$(command -v node 2>/dev/null || true)
  if council_node_works "$system"; then
    echo "Using the Node.js on your PATH ($system)." >&2
    COUNCIL_NODE_BIN=$system
    return 0
  fi
  echo "Error: Council of Bots needs Node.js 22.13 or newer." >&2
  echo "It could not download its own copy, and the Node.js on your PATH is missing or older." >&2
  echo "Install Node.js 22.13 or newer (24 recommended) from https://nodejs.org/ and run this script again." >&2
  return 1
}

# Git Bash, MSYS2 and Cygwin on Windows: run the PowerShell version of the
# script instead, which sets up Council's Windows Node.js.
council_use_windows_script() {
  case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*) ;;
    *) return 0 ;;
  esac
  local script=$1
  shift
  exec env -u PSModulePath powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(cygpath -w "$script")" ${1+"$@"}
}
