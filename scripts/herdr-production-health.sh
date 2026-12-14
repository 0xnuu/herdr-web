#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HERDR_BIN="${HERDR_BINARY_PATH:-$(command -v herdr || echo "$HOME/.local/bin/herdr")}"
HERDR_SESSION="${HERDR_SESSION:-remote-code}"
HERDR_SOCKET_PATH="${HERDR_PRODUCTION_SOCKET_PATH:-$HOME/.config/herdr/sessions/$HERDR_SESSION/herdr.sock}"
HERDR_LAUNCHD_LABEL="${HERDR_LAUNCHD_LABEL:-com.remote-code.herdr-server}"
PYTHON_BIN="${PYTHON_BIN:-python3}"

[ "$HERDR_SESSION" != "default" ] || {
  echo "Network Error: production health refuses HERDR_SESSION=default" >&2
  exit 1
}
launchctl print "gui/$(id -u)/$HERDR_LAUNCHD_LABEL" >/dev/null
[ -x "$HERDR_BIN" ]
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  [ -S "$HERDR_SOCKET_PATH" ] && break
  sleep 0.25
done
[ -S "$HERDR_SOCKET_PATH" ]
version="$($HERDR_BIN --version)"
case "$version" in
  "herdr 0.9.3") ;;
  *) echo "Network Error: expected Herdr 0.9.3, got $version" >&2; exit 1 ;;
esac

HERDR_SESSION="$HERDR_SESSION" HERDR_SOCKET_PATH="$HERDR_SOCKET_PATH" \
  "$PYTHON_BIN" "$ROOT/scripts/herdr_live_adapter_smoke.py"
echo "Herdr production health PASS process=launchd socket=ready protocol=22 snapshot=ready events=ready"
