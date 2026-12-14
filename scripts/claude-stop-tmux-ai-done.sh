#!/bin/bash
set -u

TMUX_BIN="${TMUX_BIN:-/opt/homebrew/bin/tmux}"
if [ ! -x "$TMUX_BIN" ]; then
  TMUX_BIN="$(command -v tmux 2>/dev/null || true)"
fi
[ -n "$TMUX_BIN" ] || exit 0

INPUT="$(cat 2>/dev/null || true)"
session_file=""
session_id=""

if command -v jq >/dev/null 2>&1 && [ -n "$INPUT" ]; then
  event_name="$(printf '%s' "$INPUT" | jq -r '.hook_event_name // empty' 2>/dev/null || true)"
  [ -z "$event_name" ] || [ "$event_name" = "Stop" ] || exit 0
  running_tasks="$(printf '%s' "$INPUT" | jq -r '[.background_tasks[]? | select((.status // "") | test("running|pending|in_progress|active"; "i"))] | length' 2>/dev/null || echo 0)"
  case "$running_tasks" in
    ''|*[!0-9]*) running_tasks=0 ;;
  esac
  [ "$running_tasks" -gt 0 ] && exit 0
  session_file="$(printf '%s' "$INPUT" | jq -r '.transcript_path // empty' 2>/dev/null || true)"
  session_id="$(printf '%s' "$INPUT" | jq -r '.session_id // empty' 2>/dev/null || true)"
fi

pane_id="${TMUX_PANE:-}"
[ -n "$pane_id" ] || exit 0

window_id="$("$TMUX_BIN" display-message -p -t "$pane_id" '#{window_id}' 2>/dev/null || true)"
[ -n "$window_id" ] || exit 0

window_option() {
  "$TMUX_BIN" show-option -wqv -t "$window_id" "$1" 2>/dev/null || true
}

set_window_option_if_changed() {
  local option_name="$1"
  local option_value="$2"
  [ "$(window_option "$option_name")" = "$option_value" ] && return 0
  "$TMUX_BIN" set-option -w -t "$window_id" "$option_name" "$option_value" >/dev/null 2>&1 || true
}

unset_window_option_if_set() {
  local option_name="$1"
  [ -z "$(window_option "$option_name")" ] && return 0
  "$TMUX_BIN" set-option -uw -t "$window_id" "$option_name" >/dev/null 2>&1 || true
}

now="$(date +%s)"
unset_window_option_if_set @ai_working
unset_window_option_if_set @ai_working_provider
unset_window_option_if_set @ai_working_at
set_window_option_if_changed @ai_done 1
set_window_option_if_changed @ai_done_provider claude_hook
if [ -z "$(window_option @ai_done_at)" ]; then
  set_window_option_if_changed @ai_done_at "$now"
fi
[ -n "$session_file" ] && set_window_option_if_changed @ai_session_file "$session_file"
[ -n "$session_id" ] && set_window_option_if_changed @ai_session_id "$session_id"

exit 0
