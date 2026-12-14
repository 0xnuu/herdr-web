#!/bin/zsh
# claude-auto-name.sh — 周期性给最近活跃的 Claude session 自动命名
#
# 行为：
#   - 扫描 ~/.claude/projects/ 下所有 jsonl
#   - 对 mtime 在 ACTIVE_WINDOW_MIN 分钟内的 session：
#     * 如果 session 没有 AI 命名 → 调 claude-s -o 命名（默认行为）
#     * 如果有 AI 命名但 session.mtime > 上次命名时间 + REFRESH_AFTER_MIN 分钟 → 强制刷新
#   - 状态文件 ~/.claude/auto-name-mtime.json 记录每个 uuid 上次命名时的 session.mtime
#
# 用法：
#   bash scripts/claude-auto-name.sh           # 单次跑，默认参数
#   ACTIVE_WINDOW_MIN=120 bash scripts/...     # 覆盖参数
#
# Can be scheduled periodically (e.g. via launchd or cron) to label unnamed sessions.

set -u
ACTIVE_WINDOW_MIN=${ACTIVE_WINDOW_MIN:-60}    # 只看最近 60 分钟有改动的 session
REFRESH_AFTER_MIN=${REFRESH_AFTER_MIN:-30}    # 已命名 session 至少间隔 30 分钟才允许重命名
PROJECTS=${HOME}/.claude/projects
NAMES=${HOME}/.claude/session-names.json
STATE=${HOME}/.claude/auto-name-mtime.json
CLAUDE_S=${HOME}/.local/bin/claude-s
LOG=${HOME}/Library/Logs/claude-auto-name.log

mkdir -p "$(dirname "$LOG")"

log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*" >> "$LOG"; }

[[ -x "$CLAUDE_S" ]] || { log "claude-s not found at $CLAUDE_S"; exit 1; }
[[ -d "$PROJECTS" ]] || { log "no projects dir"; exit 0; }

now=$(date +%s)
threshold=$(( now - ACTIVE_WINDOW_MIN * 60 ))

log "scan start active=${ACTIVE_WINDOW_MIN}m refresh=${REFRESH_AFTER_MIN}m"

# 找出最近活跃的 session（按项目去重，每项目只取最新一个，避免对同一项目刷多次）
typeset -A latest_per_proj
typeset -A latest_mtime
while IFS= read -r f; do
  [[ -z "$f" ]] && continue
  m=$(stat -f %m "$f" 2>/dev/null) || continue
  (( m >= threshold )) || continue
  proj_dir="$(/usr/bin/dirname -- "$f")"
  proj_name="${proj_dir##*/}"
  cur="${latest_mtime[$proj_name]:-0}"
  if (( m > cur )); then
    latest_per_proj[$proj_name]="$f"
    latest_mtime[$proj_name]=$m
  fi
done < <(find "$PROJECTS" -mindepth 2 -maxdepth 2 -name "*.jsonl" -type f 2>/dev/null)

if (( ${#latest_per_proj[@]} == 0 )); then
  log "no active session in last ${ACTIVE_WINDOW_MIN}m, exit"
  exit 0
fi

# 加载已有命名 + 上次命名时的 mtime
have_named=$(/usr/bin/python3 -c "
import json, os, sys
names = {}
state = {}
try: names = json.load(open(os.path.expanduser('$NAMES')))
except: pass
try: state = json.load(open(os.path.expanduser('$STATE')))
except: pass
print(json.dumps({'names': names, 'state': state}))
")

renamed=0
named_new=0
skipped=0
for proj in ${(k)latest_per_proj}; do
  f="${latest_per_proj[$proj]}"
  uuid="${f##*/}"; uuid="${uuid%.jsonl}"
  m=${latest_mtime[$proj]}
  cwd=$(/usr/bin/python3 -c "
import json, sys
try:
    with open('$f') as fp:
        for line in fp:
            d = json.loads(line)
            cwd = d.get('cwd','')
            if cwd: print(cwd); break
except: pass
" 2>/dev/null)
  [[ -z "$cwd" ]] && { log "skip $uuid no cwd"; skipped=$((skipped+1)); continue; }
  [[ -d "$cwd" ]] || { log "skip $uuid cwd not exist: $cwd"; skipped=$((skipped+1)); continue; }

  # 决定是新命名还是强制刷新
  has_name=$(/usr/bin/python3 -c "
import json
d = $have_named
print('yes' if d['names'].get('$uuid','').strip() else 'no')
")
  last_named_mtime=$(/usr/bin/python3 -c "
import json
d = $have_named
print(d['state'].get('$uuid', 0))
")
  force=""
  if [[ "$has_name" == "no" ]]; then
    log "name new $proj $uuid"
  elif (( m > last_named_mtime + REFRESH_AFTER_MIN * 60 )); then
    log "refresh $proj $uuid (last_named=$last_named_mtime current_mtime=$m)"
    force=1
  else
    skipped=$((skipped+1))
    continue
  fi

  # claude-s 在新版会按 mtime 排序，第 1 号就是最新。统一用 -o 1（强制刷新），
  # 我们自己已经在上面判断好「该不该刷新」，不再依赖 claude-s 的内部检测
  cd "$cwd" 2>/dev/null || { skipped=$((skipped+1)); continue; }
  if "$CLAUDE_S" -o 1 >> "$LOG" 2>&1; then
    if [[ -n "$force" ]]; then renamed=$((renamed+1)); else named_new=$((named_new+1)); fi
  fi

  # 更新 state
  /usr/bin/python3 -c "
import json, os
state_path = os.path.expanduser('$STATE')
try: state = json.load(open(state_path))
except: state = {}
state['$uuid'] = $m
with open(state_path, 'w') as fp:
    json.dump(state, fp, indent=2)
"
done

log "done: refreshed=$renamed named_new=$named_new skipped=$skipped"
