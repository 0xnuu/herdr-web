#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "[1/4] Setting up Python virtual environment..."
if [ ! -d "file-server/.venv" ]; then
  python3 -m venv file-server/.venv
fi
file-server/.venv/bin/pip install --upgrade pip >/dev/null
file-server/.venv/bin/pip install -r file-server/requirements.txt

echo "[2/4] Installing frontend dependencies..."
npm --prefix terminal-web ci --ignore-scripts

echo "[3/4] Building frontend assets..."
npm --prefix terminal-web run build

echo "[4/4] Preparing .env configuration..."
if [ ! -f ".env" ]; then
  cp .env.example .env
  echo "Created .env from .env.example — edit PORTAL_PASSWORD and FILE_ROOT before starting."
else
  echo ".env already exists; leaving it untouched."
fi

echo "Setup complete. Next:"
echo "  1. Edit .env (set PORTAL_PASSWORD and FILE_ROOT)"
case "$(uname -s)" in
  Linux)
    echo "  2. Install user systemd services (Herdr + API):"
    echo "       ./scripts/install-systemd-services.sh --enable"
    echo "       loginctl enable-linger \"\$USER\"   # keep them running after logout"
    echo "     Or run manually: herdr --session remote-code server, then ./scripts/start-dev.sh"
    ;;
  Darwin)
    echo "  2. Start Herdr: herdr --session remote-code server"
    echo "     (or install the launchd service: ./scripts/install-herdr-service.sh)"
    echo "  3. Start API:   ./scripts/start-dev.sh"
    ;;
  *)
    echo "  2. Start Herdr: herdr --session remote-code server"
    echo "  3. Start API:   ./scripts/start-dev.sh"
    ;;
esac
echo "  Then serve the UI with Nginx (terminal-web/nginx.conf) as in README step 4."
