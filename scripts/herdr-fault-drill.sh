#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HERDR_BIN="${HERDR_BINARY_PATH:-$(command -v herdr || echo "$HOME/.local/bin/herdr")}"
FAULT_SESSION="${HERDR_FAULT_SESSION:-remote-code-fault-$(date +%Y%m%d%H%M%S)-$$}"
LOG_PATH="${TMPDIR:-/tmp}/${FAULT_SESSION}.log"
SERVER_PID=""
WORKSPACE_ID=""

case "$FAULT_SESSION" in
  default|remote-code|remote-code-canary)
    echo "refusing to fault-drill protected Herdr session: $FAULT_SESSION" >&2
    exit 2
    ;;
esac

cleanup() {
  if [ -n "$WORKSPACE_ID" ]; then
    "$HERDR_BIN" --session "$FAULT_SESSION" workspace close "$WORKSPACE_ID" >/dev/null 2>&1 || true
  fi
  "$HERDR_BIN" session stop "$FAULT_SESSION" --json >/dev/null 2>&1 || true
  if [ -n "$SERVER_PID" ]; then
    wait "$SERVER_PID" >/dev/null 2>&1 || true
  fi
  "$HERDR_BIN" session delete "$FAULT_SESSION" --json >/dev/null 2>&1 || true
  rm -f "$LOG_PATH"
}
trap cleanup EXIT

start_server() {
  "$HERDR_BIN" --session "$FAULT_SESSION" server >>"$LOG_PATH" 2>&1 &
  SERVER_PID=$!
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
    if "$HERDR_BIN" --session "$FAULT_SESSION" status --json 2>/dev/null |
      jq -e '.server.running == true and .server.protocol == 19 and .server.compatible == true' >/dev/null; then
      return
    fi
    sleep 0.1
  done
  echo "temporary Herdr server did not become ready; log=$LOG_PATH" >&2
  exit 1
}

start_server
created="$("$HERDR_BIN" --session "$FAULT_SESSION" workspace create \
  --cwd "$ROOT" --label "remote-code-fault-drill" --no-focus)"
WORKSPACE_ID="$(printf '%s' "$created" | jq -er '.result.workspace.workspace_id')"
PANE_ID="$(printf '%s' "$created" | jq -er '.result.root_pane.pane_id')"

marker="HERDR_FAULT_BEFORE_$$"
"$HERDR_BIN" --session "$FAULT_SESSION" pane send-text "$PANE_ID" "printf '$marker'"
"$HERDR_BIN" --session "$FAULT_SESSION" pane send-keys "$PANE_ID" enter
sleep 0.2
"$HERDR_BIN" --session "$FAULT_SESSION" pane read "$PANE_ID" --source recent-unwrapped --lines 40 |
  grep -Fq "$marker"

"$HERDR_BIN" session stop "$FAULT_SESSION" --json >/dev/null
wait "$SERVER_PID" >/dev/null 2>&1 || true
SERVER_PID=""
start_server

snapshot="$("$HERDR_BIN" --session "$FAULT_SESSION" api snapshot)"
printf '%s' "$snapshot" | jq -e --arg workspace "$WORKSPACE_ID" \
  '.. | objects | select(.workspace_id? == $workspace)' >/dev/null

echo "Herdr isolated fault drill PASS session=$FAULT_SESSION protocol=22 workspace=$WORKSPACE_ID"
