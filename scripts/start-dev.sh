#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [ -f "$ROOT/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
fi

if [ -z "${PORTAL_PASSWORD:-}" ] || [ "${PORTAL_PASSWORD}" = "change-me-to-a-strong-password" ]; then
  echo "Error: set a strong PORTAL_PASSWORD in .env before starting." >&2
  exit 1
fi

HOST="${REMOTE_CODE_HOST:-127.0.0.1}"
PORT="${REMOTE_CODE_PORT:-3002}"

cd "$ROOT/file-server"
exec "$ROOT/file-server/.venv/bin/uvicorn" main:app --host "$HOST" --port "$PORT"
