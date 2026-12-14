#!/bin/bash
set -u

LOG_FILE="${AI_WINDOW_SCAN_LOG:-/tmp/tmux-ai-window-scan.log}"
LOCK_DIR="${AI_WINDOW_SCAN_LOCK:-/tmp/tmux-ai-window-scan.lock}"

log() {
  printf '%s %s\n' "$(date '+%F %T')" "$*" >> "$LOG_FILE"
}

command -v tmux >/dev/null 2>&1 || exit 0
command -v jq >/dev/null 2>&1 || exit 0

if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  exit 0
fi
LIVE_SESSION_FILES="$(mktemp "${TMPDIR:-/tmp}/tmux-ai-session-files.XXXXXX")" || LIVE_SESSION_FILES=""
cleanup() {
  rmdir "$LOCK_DIR" 2>/dev/null || true
  [ -n "${LIVE_SESSION_FILES:-}" ] && rm -f "$LIVE_SESSION_FILES" 2>/dev/null || true
}
trap cleanup EXIT

session_id_from_file() {
  printf '%s\n' "$1" | grep -Eo '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | tail -n 1
}

find_codex_child() {
  local pane_pid="$1"

  ps -axo pid=,ppid=,command= 2>/dev/null \
    | awk -v parent="$pane_pid" '
        $2 == parent {
          cmd = $0
          sub(/^[[:space:]]*[0-9]+[[:space:]]+[0-9]+[[:space:]]+/, "", cmd)
          if (cmd ~ /(^|\/)(codex-real|codex)([-_.[:alnum:]]*)?([[:space:]]|$)/) {
            print $1
            exit 0
          }
        }
      '
}

find_grok_child() {
  local pane_pid="$1"

  ps -axo pid=,ppid=,command= 2>/dev/null \
    | awk -v parent="$pane_pid" '
        $2 == parent {
          cmd = $0
          sub(/^[[:space:]]*[0-9]+[[:space:]]+[0-9]+[[:space:]]+/, "", cmd)
          if (cmd ~ /(^|\/)(grok|grok-macos[a-z0-9-]*)([-_.[:alnum:]]*)?([[:space:]]|$)/) {
            print $1
            exit 0
          }
        }
      '
}

find_session_file() {
  local codex_pid="$1"

  lsof -Fn -p "$codex_pid" 2>/dev/null \
    | sed -n 's/^n//p' \
    | grep '/\.codex/sessions/.*/rollout-.*\.jsonl$' \
    | while IFS= read -r file; do
        [ -f "$file" ] || continue
        printf '%s\t%s\n' "$(stat -f %m "$file" 2>/dev/null || echo 0)" "$file"
      done \
    | LC_ALL=C sort -rn \
    | head -n 1 \
    | cut -f2-
}

grok_updates_from_session_path() {
  local file="$1"

  case "$file" in
    */updates.jsonl) printf '%s\n' "$file" ;;
    */events.jsonl) printf '%s\n' "${file%/events.jsonl}/updates.jsonl" ;;
    */chat_history.jsonl) printf '%s\n' "${file%/chat_history.jsonl}/updates.jsonl" ;;
    *) return 1 ;;
  esac
}

find_grok_session_file() {
  local grok_pid="$1"
  local file updates_file weight

  lsof -Fn -p "$grok_pid" 2>/dev/null \
    | sed -n 's/^n//p' \
    | grep -E '/\.grok/sessions/.*/(updates|chat_history|events)\.jsonl$' \
    | while IFS= read -r file; do
        updates_file="$(grok_updates_from_session_path "$file" || true)"
        [ -n "$updates_file" ] && [ -f "$updates_file" ] || continue
        case "$file" in
          */updates.jsonl) weight=3 ;;
          */events.jsonl) weight=2 ;;
          *) weight=1 ;;
        esac
        printf '%s\t%s\t%s\n' "$weight" "$(stat -f %m "$updates_file" 2>/dev/null || echo 0)" "$updates_file"
      done \
    | LC_ALL=C sort -rn \
    | head -n 1 \
    | awk -F'\t' '{print $3}'
}

find_grok_session_file_from_active_sessions() {
  local grok_pid="$1"
  local active_file="${GROK_HOME:-$HOME/.grok}/active_sessions.json"
  local session_id session_dir updates_file

  [ -f "$active_file" ] || return 0
  session_id="$(jq -r --argjson pid "$grok_pid" '.[] | select(.pid == $pid) | .session_id' "$active_file" 2>/dev/null | head -n 1)"
  [ -n "$session_id" ] && [ "$session_id" != "null" ] || return 0
  session_dir="$(find "${GROK_HOME:-$HOME/.grok}/sessions" -mindepth 2 -maxdepth 2 -type d -name "$session_id" 2>/dev/null | head -n 1)"
  [ -n "$session_dir" ] || return 0
  updates_file="$session_dir/updates.jsonl"
  [ -f "$updates_file" ] || return 0
  printf '%s\n' "$updates_file"
}

last_turn_state() {
  local session_file="$1"

  tail -n 8000 "$session_file" 2>/dev/null \
    | jq -r '
      select(
        .type == "event_msg"
        and (.payload.type == "task_started"
          or .payload.type == "user_message"
          or .payload.type == "task_complete"
          or .payload.type == "turn_aborted")
      )
      | .payload.type
    ' 2>/dev/null \
    | tail -n 1
}

active_turn_state() {
  [ "$1" = "task_started" ] || [ "$1" = "user_message" ]
}

grok_updates_path_for_session_file() {
  local session_file="$1"

  case "$session_file" in
    */chat_history.jsonl) printf '%s\n' "${session_file%/chat_history.jsonl}/updates.jsonl" ;;
    */events.jsonl) printf '%s\n' "${session_file%/events.jsonl}/updates.jsonl" ;;
    *) printf '%s\n' "$session_file" ;;
  esac
}

last_grok_turn_state_pair() {
  local session_file="$1"
  local updates_file

  updates_file="$(grok_updates_path_for_session_file "$session_file")"
  [ -f "$updates_file" ] || return 0

  tail -n 8000 "$updates_file" 2>/dev/null \
    | jq -r '
      select(.params.update.sessionUpdate != null)
      | [
          .params.update.sessionUpdate,
          (
            if .params.update.sessionUpdate == "tool_call" then
              (.params.update.status // .params.update.updateParams.status // "")
            else
              (.params.update.status // "")
            end
          )
        ] | @tsv
    ' 2>/dev/null \
    | tail -n 1
}

active_grok_turn_state() {
  local kind="$1"
  local status="${2:-}"

  status="$(printf '%s' "$status" | tr '[:upper:]' '[:lower:]')"
  case "$kind" in
    turn_started|user_message_chunk|agent_thought_chunk|agent_message_chunk)
      return 0
      ;;
    tool_call|tool_call_update)
      case "$status" in
        ''|pending|in_progress) return 0 ;;
      esac
      return 1
      ;;
    turn_completed)
      return 1
      ;;
  esac
  return 1
}

grok_turn_in_progress() {
  local session_file="$1"
  local updates_file

  updates_file="$(grok_updates_path_for_session_file "$session_file")"
  [ -f "$updates_file" ] || return 1

  tail -n 8000 "$updates_file" 2>/dev/null | jq -se '
    [.[] | select(.params.update.sessionUpdate != null) | {
      k: .params.update.sessionUpdate,
      ts: (.timestamp // 0)
    }]
    | if length == 0 then false
      else
        (. | map(select(.k == "turn_completed")) | last) as $done
        | if $done == null then true
          else any(.[]; (.k == "user_message_chunk" or .k == "turn_started") and .ts > $done.ts)
          end
      end
  ' 2>/dev/null | grep -qx true
}

visible_working() {
  local pane_id="$1"

  tmux capture-pane -p -t "$pane_id" -S -80 2>/dev/null \
    | grep -Eq 'Working \([0-9]+[smhd]?.*esc to interrupt|Working \([0-9]+[smhd]?'
}

visible_grok_working() {
  local pane_id="$1"

  # `❙ ◆ Run` is Grok's idle action, not an in-flight status cue.
  tmux capture-pane -p -t "$pane_id" -S -24 2>/dev/null \
    | grep -Eq '\[stop\]|⠴|⠼|⠦|⠇|⠏|⠋|⠙|⠹|⠸|⠧'
}

visible_claude_working() {
  # Claude Code 工作中会显示 spinner 行 `✽ Envisioning… (9m 18s · ↓ 15.7k tokens)`
  # 和状态栏 `esc to interrupt`，idle 时两者都消失。
  local pane_id="$1"

  tmux capture-pane -p -t "$pane_id" -S -24 2>/dev/null \
    | grep -Eq 'esc to interrupt|^[[:space:]]*[·✢✳✶✻✽✦✧*][[:space:]]+[^[:space:]]{1,60}…[[:space:]]*\('
}

find_claude_child() {
  # claude-s 包装启动时 pane_current_command 是 Python，claude 是孙进程：
  # zsh(pane_pid) → python(claude-s) → claude。向下找两层。
  local pane_pid="$1" child grandchild

  for child in $(pgrep -P "$pane_pid" 2>/dev/null); do
    if ps -o command= -p "$child" 2>/dev/null | grep -Eq '(^|/)claude(\.exe)?([[:space:]]|$)'; then
      printf '%s\n' "$child"
      return 0
    fi
  done
  for child in $(pgrep -P "$pane_pid" 2>/dev/null); do
    for grandchild in $(pgrep -P "$child" 2>/dev/null); do
      if ps -o command= -p "$grandchild" 2>/dev/null | grep -Eq '(^|/)claude(\.exe)?([[:space:]]|$)'; then
        printf '%s\n' "$grandchild"
        return 0
      fi
    done
  done
  return 1
}

window_option() {
  local window_id="$1"
  local option_name="$2"

  tmux show-option -wqv -t "$window_id" "$option_name" 2>/dev/null || true
}

set_window_option_if_changed() {
  local window_id="$1"
  local option_name="$2"
  local option_value="$3"
  local current_value

  current_value="$(window_option "$window_id" "$option_name")"
  [ "$current_value" = "$option_value" ] && return 0
  tmux set-option -w -t "$window_id" "$option_name" "$option_value" >/dev/null 2>&1 || true
}

unset_window_option_if_set() {
  local window_id="$1"
  local option_name="$2"

  [ -z "$(window_option "$window_id" "$option_name")" ] && return 0
  tmux set-option -uw -t "$window_id" "$option_name" >/dev/null 2>&1 || true
}

window_active() {
  local window_id="$1"

  tmux display-message -p -t "$window_id" '#{window_active}' 2>/dev/null || true
}

mark_working() {
  local window_id="$1"
  local provider="$2"
  local session_file="$3"
  local session_id="$4"
  local now

  unset_window_option_if_set "$window_id" @ai_done
  unset_window_option_if_set "$window_id" @ai_done_provider
  unset_window_option_if_set "$window_id" @ai_done_at

  set_window_option_if_changed "$window_id" @ai_working 1
  set_window_option_if_changed "$window_id" @ai_working_provider "$provider"
  if [ -z "$(window_option "$window_id" @ai_working_at)" ]; then
    now="$(date +%s)"
    set_window_option_if_changed "$window_id" @ai_working_at "$now"
  fi
  [ -n "$session_file" ] && set_window_option_if_changed "$window_id" @ai_session_file "$session_file"
  [ -n "$session_id" ] && set_window_option_if_changed "$window_id" @ai_session_id "$session_id"
}

clear_working() {
  local window_id="$1"

  unset_window_option_if_set "$window_id" @ai_working
  unset_window_option_if_set "$window_id" @ai_working_provider
  unset_window_option_if_set "$window_id" @ai_working_at
}

clear_session() {
  local window_id="$1"

  unset_window_option_if_set "$window_id" @ai_session_file
  unset_window_option_if_set "$window_id" @ai_session_id
}

mark_done() {
  local window_id="$1"
  local provider="$2"
  local session_file="$3"
  local session_id="$4"
  local now

  clear_working "$window_id"
  if [ "$(window_active "$window_id")" = "1" ]; then
    unset_window_option_if_set "$window_id" @ai_done
    unset_window_option_if_set "$window_id" @ai_done_provider
    unset_window_option_if_set "$window_id" @ai_done_at
    [ -n "$session_file" ] && set_window_option_if_changed "$window_id" @ai_session_file "$session_file"
    [ -n "$session_id" ] && set_window_option_if_changed "$window_id" @ai_session_id "$session_id"
    return 0
  fi

  set_window_option_if_changed "$window_id" @ai_done 1
  set_window_option_if_changed "$window_id" @ai_done_provider "$provider"
  if [ -z "$(window_option "$window_id" @ai_done_at)" ]; then
    now="$(date +%s)"
    set_window_option_if_changed "$window_id" @ai_done_at "$now"
  fi
  [ -n "$session_file" ] && set_window_option_if_changed "$window_id" @ai_session_file "$session_file"
  [ -n "$session_id" ] && set_window_option_if_changed "$window_id" @ai_session_id "$session_id"
}

if [ -n "$LIVE_SESSION_FILES" ]; then
  tmux list-panes -a -F '#{pane_id}|#{window_id}|#{pane_current_command}|#{pane_pid}' 2>/dev/null \
    | while IFS='|' read -r _pane_id _window_id _pane_cmd _pane_pid; do
        case "$_pane_cmd" in
          codex-real*|codex*) ;;
          *) continue ;;
        esac

        _codex_pid="$(find_codex_child "$_pane_pid" || true)"
        [ -n "$_codex_pid" ] || continue
        _session_file="$(find_session_file "$_codex_pid" || true)"
        [ -n "$_session_file" ] || continue
        printf '%s\n' "$_session_file" >> "$LIVE_SESSION_FILES"
      done
fi

tmux list-panes -a -F '#{pane_id}|#{window_id}|#{pane_current_command}|#{pane_pid}' 2>/dev/null \
  | while IFS='|' read -r pane_id window_id pane_cmd pane_pid; do
      case "$pane_cmd" in
        codex-real*|codex*) ;;
        *) continue ;;
      esac

      pane_visible_working=0
      if visible_working "$pane_id"; then
        pane_visible_working=1
      fi

      codex_pid="$(find_codex_child "$pane_pid" || true)"
      live_session_file=""
      if [ -n "$codex_pid" ]; then
        live_session_file="$(find_session_file "$codex_pid" || true)"
      fi

      state=""
      session_file="$(tmux show-option -wqv -t "$window_id" @ai_session_file 2>/dev/null || true)"
      if [ -n "$live_session_file" ]; then
        session_file="$live_session_file"
        state="$(last_turn_state "$session_file")"
      elif [ "$pane_visible_working" -eq 1 ]; then
        session_file=""
        state="task_started"
      else
        # If the live Codex process has no readable rollout file and the visible
        # screen is idle, cached @ai_session_file/@ai_working options are stale.
        clear_working "$window_id"
        clear_session "$window_id"
        continue
      fi

      if [ -z "$session_file" ] || [ ! -f "$session_file" ]; then
        if [ "$pane_visible_working" -eq 1 ]; then
          mark_working "$window_id" "codex_scan_visible" "" ""
        else
          clear_working "$window_id"
          clear_session "$window_id"
        fi
        continue
      fi

      session_id="$(session_id_from_file "$session_file")"
      session_file_users=0
      if [ -n "$LIVE_SESSION_FILES" ]; then
        session_file_users="$(grep -Fxc -- "$session_file" "$LIVE_SESSION_FILES" 2>/dev/null || echo 0)"
      fi
      case "$session_file_users" in
        ''|*[!0-9]*) session_file_users=0 ;;
      esac
      # The visible TUI status is the most reliable source for duplicate
      # resumed sessions: jsonl state can be shared by several windows, but only
      # the pane currently rendering "Working (... esc to interrupt)" is truly
      # busy.
      if [ "$pane_visible_working" -eq 1 ]; then
        mark_working "$window_id" "codex_scan_visible" "$session_file" "$session_id"
        continue
      fi

      if active_turn_state "$state"; then
        # A resumed Codex session can be open in multiple tmux windows. In that
        # case jsonl state is shared, so only the pane visibly showing Working
        # should receive the blue working marker. For unique session files, the
        # jsonl active turn is still a valid working signal.
        if [ "$session_file_users" -gt 1 ]; then
          clear_working "$window_id"
          [ -n "$session_file" ] && set_window_option_if_changed "$window_id" @ai_session_file "$session_file"
          [ -n "$session_id" ] && set_window_option_if_changed "$window_id" @ai_session_id "$session_id"
          continue
        fi
        mark_working "$window_id" "codex_scan" "$session_file" "$session_id"
        continue
      fi

      if [ "$state" = "task_complete" ]; then
        if [ "$(window_option "$window_id" @ai_working)" = "1" ]; then
          mark_done "$window_id" "codex_scan" "$session_file" "$session_id"
        else
          clear_working "$window_id"
          [ -n "$session_file" ] && set_window_option_if_changed "$window_id" @ai_session_file "$session_file"
          [ -n "$session_id" ] && set_window_option_if_changed "$window_id" @ai_session_id "$session_id"
        fi
        continue
      fi

      if [ "$state" = "turn_aborted" ]; then
        clear_working "$window_id"
        [ -n "$session_file" ] && set_window_option_if_changed "$window_id" @ai_session_file "$session_file"
        [ -n "$session_id" ] && set_window_option_if_changed "$window_id" @ai_session_id "$session_id"
        continue
      fi

      if [ "$pane_visible_working" -eq 1 ]; then
        mark_working "$window_id" "codex_scan_visible" "$session_file" "$session_id"
      fi
    done

if [ -n "$LIVE_SESSION_FILES" ]; then
  tmux list-panes -a -F '#{pane_id}|#{window_id}|#{pane_current_command}|#{pane_pid}' 2>/dev/null \
    | while IFS='|' read -r _pane_id _window_id _pane_cmd _pane_pid; do
        case "$_pane_cmd" in
          grok*|*grok*) ;;
          *) continue ;;
        esac

        _grok_pid="$(find_grok_child "$_pane_pid" || true)"
        [ -n "$_grok_pid" ] || continue
        _session_file="$(find_grok_session_file "$_grok_pid" || true)"
        if [ -z "$_session_file" ]; then
          _session_file="$(find_grok_session_file_from_active_sessions "$_grok_pid" || true)"
        fi
        [ -n "$_session_file" ] || continue
        case "$_session_file" in
          */chat_history.jsonl) _session_file="${_session_file%/chat_history.jsonl}/updates.jsonl" ;;
          */events.jsonl) _session_file="${_session_file%/events.jsonl}/updates.jsonl" ;;
        esac
        [ -f "$_session_file" ] || continue
        printf '%s\n' "$_session_file" >> "$LIVE_SESSION_FILES"
      done
fi

tmux list-panes -a -F '#{pane_id}|#{window_id}|#{pane_current_command}|#{pane_pid}' 2>/dev/null \
  | while IFS='|' read -r pane_id window_id pane_cmd pane_pid; do
      case "$pane_cmd" in
        grok*|*grok*) ;;
        *) continue ;;
      esac

      pane_visible_working=0
      if visible_grok_working "$pane_id"; then
        pane_visible_working=1
      fi

      grok_pid="$(find_grok_child "$pane_pid" || true)"
      live_session_file=""
      if [ -n "$grok_pid" ]; then
        live_session_file="$(find_grok_session_file "$grok_pid" || true)"
        if [ -z "$live_session_file" ]; then
          live_session_file="$(find_grok_session_file_from_active_sessions "$grok_pid" || true)"
        fi
      fi

      state_kind=""
      state_status=""
      session_file="$(tmux show-option -wqv -t "$window_id" @ai_session_file 2>/dev/null || true)"
      if [ -n "$live_session_file" ]; then
        session_file="$live_session_file"
        state_pair="$(last_grok_turn_state_pair "$session_file")"
        state_kind="${state_pair%%	*}"
        state_status="${state_pair#*	}"
        [ "$state_kind" = "$state_status" ] && state_status=""
      elif [ "$pane_visible_working" -eq 1 ]; then
        session_file=""
        state_kind="user_message_chunk"
        state_status=""
      else
        clear_working "$window_id"
        clear_session "$window_id"
        continue
      fi

      case "$session_file" in
        */chat_history.jsonl) session_file="${session_file%/chat_history.jsonl}/updates.jsonl" ;;
        */events.jsonl) session_file="${session_file%/events.jsonl}/updates.jsonl" ;;
      esac

      if [ -z "$session_file" ] || [ ! -f "$session_file" ]; then
        if [ "$pane_visible_working" -eq 1 ]; then
          mark_working "$window_id" "grok_scan_visible" "" ""
        else
          clear_working "$window_id"
          clear_session "$window_id"
        fi
        continue
      fi

      session_id="$(session_id_from_file "$session_file")"
      session_file_users=0
      if [ -n "$LIVE_SESSION_FILES" ]; then
        session_file_users="$(grep -Fxc -- "$session_file" "$LIVE_SESSION_FILES" 2>/dev/null || echo 0)"
      fi
      case "$session_file_users" in
        ''|*[!0-9]*) session_file_users=0 ;;
      esac

      if [ "$pane_visible_working" -eq 1 ]; then
        mark_working "$window_id" "grok_scan_visible" "$session_file" "$session_id"
        continue
      fi

      if ! grok_turn_in_progress "$session_file"; then
        if [ "$state_kind" = "turn_completed" ] || [ "$(window_option "$window_id" @ai_working)" = "1" ]; then
          mark_done "$window_id" "grok_scan" "$session_file" "$session_id"
        else
          clear_working "$window_id"
          [ -n "$session_file" ] && set_window_option_if_changed "$window_id" @ai_session_file "$session_file"
          [ -n "$session_id" ] && set_window_option_if_changed "$window_id" @ai_session_id "$session_id"
        fi
        continue
      fi

      if active_grok_turn_state "$state_kind" "$state_status"; then
        if [ "$session_file_users" -gt 1 ]; then
          clear_working "$window_id"
          [ -n "$session_file" ] && set_window_option_if_changed "$window_id" @ai_session_file "$session_file"
          [ -n "$session_id" ] && set_window_option_if_changed "$window_id" @ai_session_id "$session_id"
          continue
        fi
        mark_working "$window_id" "grok_scan" "$session_file" "$session_id"
        continue
      fi

      if [ "$state_kind" = "turn_completed" ]; then
        if [ "$(window_option "$window_id" @ai_working)" = "1" ]; then
          mark_done "$window_id" "grok_scan" "$session_file" "$session_id"
        else
          clear_working "$window_id"
          [ -n "$session_file" ] && set_window_option_if_changed "$window_id" @ai_session_file "$session_file"
          [ -n "$session_id" ] && set_window_option_if_changed "$window_id" @ai_session_id "$session_id"
        fi
        continue
      fi

      # jsonl can pause on completed tool_call_update while the turn is still running.
      # Keep the blue working marker until turn_completed — never flash done early.
      if [ "$(window_option "$window_id" @ai_working)" = "1" ]; then
        mark_working "$window_id" "grok_scan_hold" "$session_file" "$session_id"
        continue
      fi

      clear_working "$window_id"
      [ -n "$session_file" ] && set_window_option_if_changed "$window_id" @ai_session_file "$session_file"
      [ -n "$session_id" ] && set_window_option_if_changed "$window_id" @ai_session_id "$session_id"
    done

# ── Claude Code panes ─────────────────────────────────────────────
# Claude Code 追加写完即关 session jsonl，不持有打开句柄，lsof 定位不到；
# 呼吸灯基于可见 spinner 的状态机：可见工作 → 蓝灯；工作 → 不工作的下降沿 → 琥珀完成灯。
tmux list-panes -a -F '#{pane_id}|#{window_id}|#{pane_current_command}|#{pane_pid}' 2>/dev/null \
  | while IFS='|' read -r pane_id window_id pane_cmd pane_pid; do
      case "$pane_cmd" in
        claude*) ;;
        node*|python*|Python*|bun*|deno*)
          # claude-s / happy 等包装层：确认子树里真的有 claude 进程
          find_claude_child "$pane_pid" >/dev/null || continue
          ;;
        *) continue ;;
      esac

      if visible_claude_working "$pane_id"; then
        mark_working "$window_id" "claude_scan_visible" "" ""
        continue
      fi

      if [ "$(window_option "$window_id" @ai_working)" = "1" ]; then
        case "$(window_option "$window_id" @ai_working_provider)" in
          claude*)
            mark_done "$window_id" "claude_scan" "" ""
            ;;
        esac
      fi
    done

# status-interval already redraws the status line. Calling refresh-client from
# inside status-right creates constant full-client redraws and cursor jitter.
