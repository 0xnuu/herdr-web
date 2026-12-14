#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SOURCE="${HERDR_PLIST_SOURCE:-$ROOT/scripts/com.remote-code.herdr-server.plist}"
TARGET="$HOME/Library/LaunchAgents/com.remote-code.herdr-server.plist"
ZDOT_SOURCE="$ROOT/scripts/herdr-zdotdir.zsh"
ZDOT_TARGET="$HOME/.config/herdr/remote-code-zdotdir"
DOMAIN="gui/$(id -u)"
LABEL="${HERDR_LAUNCHD_LABEL:-com.remote-code.herdr-server}"
BACKUP_ROOT="${REMOTE_CODE_BACKUP_ROOT:-$HOME/.local/state/remote-code/backups}"
STAMP="$(date +%Y%m%d-%H%M%S)"
HERDR_BIN="${HERDR_BINARY_PATH:-$(command -v herdr || echo "$HOME/.local/bin/herdr")}"
PYTHON_BIN="${PYTHON_BIN:-python3}"

plutil -lint "$SOURCE" >/dev/null
mkdir -p "$(dirname "$TARGET")" "$BACKUP_ROOT" "$ZDOT_TARGET"
chmod 0700 "$ZDOT_TARGET"
for startup_file in .zshenv .zprofile .zshrc; do
  current="$ZDOT_TARGET/$startup_file"
  if [ -f "$current" ] && ! cmp -s "$ZDOT_SOURCE" "$current"; then
    cp -p "$current" "$BACKUP_ROOT/herdr-${startup_file#.}-$STAMP"
  fi
  install -m 0600 "$ZDOT_SOURCE" "$current"
done
if [ -f "$TARGET" ] && ! cmp -s "$SOURCE" "$TARGET"; then
  backup="$BACKUP_ROOT/herdr-launchd-$STAMP.plist"
  cp -p "$TARGET" "$backup"
  echo "existing launchd config backed up: $backup"
fi
install -m 0644 "$SOURCE" "$TARGET"

if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
  pane_count="$($HERDR_BIN --session remote-code pane list 2>/dev/null | "$PYTHON_BIN" -c 'import json,sys; print(len(json.load(sys.stdin)["result"]["panes"]))' 2>/dev/null || printf 'unknown')"
  if [ "$pane_count" = "0" ]; then
    launchctl bootout "$DOMAIN/$LABEL"
    for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
      [ ! -S "$HOME/.config/herdr/sessions/remote-code/herdr.sock" ] && break
      sleep 0.1
    done
    launchctl bootstrap "$DOMAIN" "$TARGET"
    echo "Herdr production service reloaded after confirming zero active panes"
  else
    echo "Herdr config staged without restart; active pane count is $pane_count"
    echo "Run an explicitly approved handoff/restart only after inventorying production panes"
  fi
else
  launchctl bootstrap "$DOMAIN" "$TARGET"
  echo "Herdr production service bootstrapped: $DOMAIN/$LABEL"
fi

"$ROOT/scripts/herdr-production-health.sh"
