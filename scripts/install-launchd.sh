#!/usr/bin/env bash
# Install (or reinstall) dsh-im-connect as a per-user launchd agent.
# Re-run this after editing config.json so the daemon picks up the new config.
set -euo pipefail

LABEL="com.dsh.im-connect"
PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE="$(command -v node || true)"
TSX_CLI="$PROJECT_DIR/node_modules/tsx/dist/cli.mjs"
PATH_VAL="/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
PLIST_SRC="$PROJECT_DIR/launchd/$LABEL.plist.template"
PLIST_DST="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_="$(id -u)"

if [ -z "$NODE" ] || [ ! -x "$NODE" ]; then
  echo "error: node not found on PATH" >&2
  exit 1
fi
if [ ! -f "$TSX_CLI" ]; then
  echo "error: tsx not installed; run 'npm install' first" >&2
  exit 1
fi

mkdir -p "$HOME/Library/LaunchAgents"

sed \
  -e "s#__NODE__#$NODE#g" \
  -e "s#__TSX_CLI__#$TSX_CLI#g" \
  -e "s#__PROJECT_DIR__#$PROJECT_DIR#g" \
  -e "s#__PATH__#$PATH_VAL#g" \
  -e "s#__HOME__#$HOME#g" \
  "$PLIST_SRC" > "$PLIST_DST"

# Unload any previous instance, then (re)load.
launchctl bootout "gui/$UID_/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$UID_" "$PLIST_DST"
launchctl enable "gui/$UID_/$LABEL"
launchctl kickstart -k "gui/$UID_/$LABEL"

echo "installed and started: $LABEL"
echo "  plist: $PLIST_DST"
echo "  logs : $PROJECT_DIR/launchd.out.log  $PROJECT_DIR/launchd.err.log"
echo "  check: launchctl print gui/$UID_/$LABEL | head -30"
