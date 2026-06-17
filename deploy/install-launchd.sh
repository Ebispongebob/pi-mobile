#!/usr/bin/env bash
# install-launchd.sh — install pi-mobile as a launchd agent (auto-start + restart).
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE_PATH="$(command -v node)"
HOME_DIR="$HOME"
PLIST_SRC="$PROJECT_DIR/deploy/com.pi-mobile.server.plist"
PLIST_DST="$HOME/Library/LaunchAgents/com.pi-mobile.server.plist"

if [ -z "$NODE_PATH" ]; then
  echo "node not found in PATH" >&2; exit 1
fi

mkdir -p "$HOME/.pi-mobile" "$HOME/Library/LaunchAgents"

sed -e "s#__NODE_PATH__#$NODE_PATH#g" \
    -e "s#__PROJECT_DIR__#$PROJECT_DIR#g" \
    -e "s#__HOME__#$HOME_DIR#g" \
    "$PLIST_SRC" > "$PLIST_DST"

# Reload if already loaded.
launchctl unload "$PLIST_DST" 2>/dev/null || true
launchctl load "$PLIST_DST"

echo "✓ installed and loaded: $PLIST_DST"
echo "  node:    $NODE_PATH"
echo "  project: $PROJECT_DIR"
echo ""
echo "Logs:   tail -f ~/.pi-mobile/server.log"
echo "Token:  cat ~/.pi-mobile/token"
echo "Stop:   launchctl unload $PLIST_DST"
echo ""
echo "Waiting for boot..." && sleep 2
grep -A6 "pi-mobile listening" ~/.pi-mobile/server.log | tail -8 || echo "(check ~/.pi-mobile/server.log)"
