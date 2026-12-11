#!/usr/bin/env bash
# Stop and remove the dsh-im-connect launchd agent.
set -euo pipefail

LABEL="com.dsh.im-connect"
UID_="$(id -u)"

launchctl bootout "gui/$UID_/$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"
echo "uninstalled: $LABEL"
