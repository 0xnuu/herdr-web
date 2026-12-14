#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${MINI_API_URL:-http://127.0.0.1:3002}"
MODE="md"
FORCE="1"

usage() {
  cat <<'EOF'
Usage: scripts/worktree-dashboard.sh [--json|--md] [--cached]

Print the current Mini worktree/tmux/Codex relationship dashboard.

Default:
  --md      print agent-readable Markdown
  force    refresh scan and update ~/study/.mini/worktree-dashboard.{json,md}

Options:
  --json    print JSON
  --md      print Markdown
  --cached  allow the backend short cache
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --json)
      MODE="json"
      ;;
    --md|--markdown)
      MODE="md"
      ;;
    --cached)
      FORCE="0"
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

if [ "$MODE" = "json" ]; then
  curl -fsS "${BASE_URL}/term/worktree-dashboard/export.json?force=${FORCE}"
else
  curl -fsS "${BASE_URL}/term/worktree-dashboard/export.md?force=${FORCE}"
fi
