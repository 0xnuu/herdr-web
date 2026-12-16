#!/usr/bin/env bash
# Install user-level systemd units for Herdr Web on Linux.
#
# Renders scripts/systemd/*.service.in into the user unit directory
# (${XDG_CONFIG_HOME:-~/.config}/systemd/user), substituting this checkout's
# path and the herdr/bash binaries. By default it only installs the units and
# reloads the user manager; pass --enable to also enable and start them.
# Set HERDR_WEB_SKIP_SYSTEMCTL=1 to skip every systemctl call (e.g. in tests
# or when staging units for another machine).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UNIT_DIR="${HERDR_WEB_SYSTEMD_USER_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user}"
HERDR_BIN="${HERDR_BINARY_PATH:-$(command -v herdr || echo "$HOME/.local/bin/herdr")}"
# systemd requires absolute paths in ExecStart; expand a leading ~/ ourselves.
case "$HERDR_BIN" in
  "~/"*) HERDR_BIN="$HOME/${HERDR_BIN#\~/}" ;;
esac
BASH_BIN="$(command -v bash || echo /bin/bash)"
UNITS=(herdr-server.service herdr-web-api.service)
ENABLE=0
[ "${1:-}" = "--enable" ] && ENABLE=1

mkdir -p "$UNIT_DIR"
for unit in "${UNITS[@]}"; do
  rendered="$(mktemp)"
  sed -e "s|@ROOT@|$ROOT|g" \
      -e "s|@HERDR_BIN@|$HERDR_BIN|g" \
      -e "s|@BASH_BIN@|$BASH_BIN|g" \
      "$ROOT/scripts/systemd/$unit.in" > "$rendered"
  if grep -q '@[A-Z_]*@' "$rendered"; then
    echo "Error: unsubstituted placeholder left in $unit" >&2
    rm -f "$rendered"
    exit 1
  fi
  install -m 0644 "$rendered" "$UNIT_DIR/$unit"
  rm -f "$rendered"
  echo "Installed $UNIT_DIR/$unit"
done

if [ "${HERDR_WEB_SKIP_SYSTEMCTL:-0}" = "1" ]; then
  echo "Skipping systemctl (HERDR_WEB_SKIP_SYSTEMCTL=1)."
  exit 0
fi
if ! command -v systemctl >/dev/null 2>&1; then
  echo "systemctl not found; units installed but not loaded." >&2
  exit 0
fi

systemctl --user daemon-reload
if [ "$ENABLE" = "1" ]; then
  systemctl --user enable --now "${UNITS[@]}"
  echo "Enabled and started: ${UNITS[*]}"
else
  echo "Next:"
  echo "  systemctl --user enable --now ${UNITS[*]}"
  echo "  loginctl enable-linger \"\$USER\"   # keep services running after logout"
fi
