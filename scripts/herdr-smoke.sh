#!/usr/bin/env bash
set -euo pipefail

HERDR_BIN="${HERDR_BINARY_PATH:-$(command -v herdr || echo "$HOME/.local/bin/herdr")}"
HERDR_SESSION="${HERDR_SESSION:-remote-code-canary}"
HERDR_WORKSPACE_ZDOTDIR="${HERDR_WORKSPACE_ZDOTDIR:-}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCHEMA_PATH="$ROOT/docs/vendor/herdr/v0.9.3-protocol-22.schema.json"
EXPECTED_SCHEMA_SHA256="88ff414aa996e390c2db05a37b95d28dbe4e81b98329f6ed7f7a2cc5c6ebf51a"
workspace_id=""
schema_tmp=""

cleanup() {
  if [ -n "$workspace_id" ]; then
    "$HERDR_BIN" --session "$HERDR_SESSION" workspace close "$workspace_id" >/dev/null 2>&1 || true
  fi
  [ -z "$schema_tmp" ] || rm -f "$schema_tmp"
}
trap cleanup EXIT INT TERM

version="$($HERDR_BIN --version)"
case "$version" in
  "herdr 0.9.3") ;;
  *) echo "unexpected Herdr version: $version" >&2; exit 1 ;;
esac

schema_tmp="$(mktemp "${TMPDIR:-/tmp}/herdr-schema.XXXXXX")"
"$HERDR_BIN" --session "$HERDR_SESSION" api schema --output "$schema_tmp" >/dev/null
schema_sha256="$(shasum -a 256 "$schema_tmp" | awk '{print $1}')"
[ "$schema_sha256" = "$EXPECTED_SCHEMA_SHA256" ] || {
  echo "unexpected Herdr schema checksum: $schema_sha256" >&2
  exit 1
}
cmp -s "$schema_tmp" "$SCHEMA_PATH" || {
  echo "installed Herdr schema differs from pinned repository schema" >&2
  exit 1
}

integrations="$("$HERDR_BIN" --session "$HERDR_SESSION" integration status)"
printf '%s\n' "$integrations" | grep -Eq '^claude: current \(v[0-9]+\)'
printf '%s\n' "$integrations" | grep -Eq '^codex: current \(v[0-9]+\)'

status="$("$HERDR_BIN" --session "$HERDR_SESSION" status --json)"
printf '%s' "$status" | jq -e '.server.running == true and .server.protocol == 19 and .server.compatible == true' >/dev/null

workspace_env_args=()
if [ -n "$HERDR_WORKSPACE_ZDOTDIR" ]; then
  workspace_env_args=(--env "ZDOTDIR=$HERDR_WORKSPACE_ZDOTDIR")
fi
created="$("$HERDR_BIN" --session "$HERDR_SESSION" workspace create \
  --cwd "$ROOT" --label "remote-code-adapter-smoke-$$" \
  "${workspace_env_args[@]}" --no-focus)"
workspace_id="$(printf '%s' "$created" | jq -er '.result.workspace.workspace_id')"
pane_id="$(printf '%s' "$created" | jq -er '.result.root_pane.pane_id')"

marker="HERDR_ADAPTER_SMOKE_$$"
"$HERDR_BIN" --session "$HERDR_SESSION" pane send-text "$pane_id" "printf '$marker'"
"$HERDR_BIN" --session "$HERDR_SESSION" pane send-keys "$pane_id" enter
found=0
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  output="$("$HERDR_BIN" --session "$HERDR_SESSION" pane read "$pane_id" --source recent-unwrapped --lines 40)"
  if printf '%s' "$output" | grep -Fq "$marker"; then
    found=1
    break
  fi
  sleep 0.1
done
[ "$found" -eq 1 ] || { echo "Herdr pane output marker not observed" >&2; exit 1; }

"$HERDR_BIN" --session "$HERDR_SESSION" pane send-text "$pane_id" "sleep 10"
"$HERDR_BIN" --session "$HERDR_SESSION" pane send-keys "$pane_id" enter
sleep 0.2
"$HERDR_BIN" --session "$HERDR_SESSION" pane send-keys "$pane_id" ctrl+c
interrupt_marker="HERDR_INTERRUPT_OK_$$"
"$HERDR_BIN" --session "$HERDR_SESSION" pane send-text "$pane_id" "printf '$interrupt_marker'"
"$HERDR_BIN" --session "$HERDR_SESSION" pane send-keys "$pane_id" enter
sleep 0.2
"$HERDR_BIN" --session "$HERDR_SESSION" pane read "$pane_id" --source recent-unwrapped --lines 40 | grep -Fq "$interrupt_marker"

echo "Herdr smoke PASS session=$HERDR_SESSION workspace=$workspace_id pane=$pane_id protocol=22"
