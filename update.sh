#!/usr/bin/env bash
# Updates Council of Bots: pulls the latest code, reinstalls without asking
# (keeping your port and PATH choice) and restarts the server if it was
# running. Usage: ./update.sh [--yes]
#
# Everything is inside main(), which bash reads in full before running it,
# because git can rewrite this file while it runs.
set -euo pipefail

main() {
  local dir yes=0 arg upstream old_version new_version council answer
  local was_running=0
  dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  cd "$dir"
  for arg in ${1+"$@"}; do
    case $arg in
      --yes | -y) yes=1 ;;
      *)
        echo "Usage: ./update.sh [--yes]" >&2
        return 2
        ;;
    esac
  done
  version() { sed -n 's/^  "version": "\(.*\)",$/\1/p' "$dir/package.json" | head -n 1; }

  if ! command -v git >/dev/null 2>&1; then
    echo "Error: git is needed to update Council of Bots." >&2
    return 1
  fi
  if ! upstream=$(git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null); then
    echo "Error: this copy isn't on a branch that tracks the online repository, so there is nothing to update from." >&2
    return 1
  fi

  echo "Checking for updates..."
  if ! git fetch --quiet; then
    echo "Error: could not reach the repository to check for updates." >&2
    return 1
  fi
  if [ "$(git rev-parse HEAD)" = "$(git rev-parse '@{u}')" ]; then
    echo "Council of Bots is already up to date (version $(version))."
    return 0
  fi
  if ! git merge-base --is-ancestor HEAD '@{u}'; then
    echo "Error: this copy has commits that aren't on $upstream, so it can't be updated automatically. Update it with git yourself." >&2
    return 1
  fi

  council="$dir/.council/bin/council"
  if [ -x "$council" ] && "$council" status 2>/dev/null | grep -q "running at"; then
    was_running=1
    if [ "$yes" != 1 ]; then
      if [ ! -t 0 ]; then
        echo "Council of Bots is running. Run ./update.sh --yes to restart it as part of the update." >&2
        return 1
      fi
      printf 'Council of Bots is running. Updating restarts it, which ends agents in active conversations. Continue? [y/N] '
      read -r answer || answer=
      case $answer in
        y | Y | yes | Yes | YES) ;;
        *)
          echo "Update cancelled. Nothing was changed."
          return 1
          ;;
      esac
    fi
  fi

  old_version=$(version)
  if ! git merge --ff-only --quiet '@{u}'; then
    echo "Error: git could not apply the update, usually because of local changes to the same files. Nothing else was changed." >&2
    return 1
  fi
  if [ "$was_running" = 1 ]; then
    echo "Stopping Council of Bots..."
    "$council" stop >/dev/null
  fi
  if ! "$dir/install.sh" --yes --no-path; then
    echo "Error: the code was updated, but reinstalling failed (see above). Fix the problem, then run ./install.sh." >&2
    return 1
  fi
  new_version=$(version)
  if [ "$was_running" = 1 ]; then
    "$council" start
    echo
    echo "Council of Bots updated from $old_version to $new_version and restarted."
  elif [ -x "$council" ] && "$council" status 2>/dev/null | grep -q "running at"; then
    echo
    echo "Council of Bots updated from $old_version to $new_version. It is still running the previous version; restart it with: council restart"
  else
    echo
    echo "Council of Bots updated from $old_version to $new_version. Start it with: council"
  fi
}

main ${1+"$@"}; exit $?
