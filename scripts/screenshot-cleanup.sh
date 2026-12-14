#!/bin/zsh
set -euo pipefail

dir="${SCREENSHOT_DIR:-$HOME/study/Screenshot}"
dry_run=0
min_age_hours="${SCREENSHOT_CLEANUP_MIN_AGE_HOURS:-0}"
limit="${SCREENSHOT_CLEANUP_LIMIT:-0}"

usage() {
  cat <<'EOF'
Usage: screenshot-cleanup.sh [--dir PATH] [--min-age-hours N] [--limit N] [--dry-run]

Removes Mini Remote screenshot uploads in ~/study/Screenshot.
This script is intended to run from launchd once per day at 05:00 UTC+8.
It is no longer called during screenshot upload.

Matching files:
  - mini-*
  - assistant-mini-remote-*

Options:
  --dir PATH          Screenshot directory. Default: ~/study/Screenshot
  --min-age-hours N  Only remove files at least N hours old. Default: 0
  --limit N          Only remove when matching count is at least N. Default: 0
  --dry-run          Show what would be removed without deleting files.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir)
      dir="${2:-}"
      shift 2
      ;;
    --min-age-hours)
      min_age_hours="${2:-}"
      shift 2
      ;;
    --limit)
      limit="${2:-}"
      shift 2
      ;;
    --dry-run)
      dry_run=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

case "$min_age_hours" in
  ''|*[!0-9]*)
    echo "invalid min age hours: $min_age_hours" >&2
    exit 2
    ;;
esac

case "$limit" in
  ''|*[!0-9]*)
    echo "invalid limit: $limit" >&2
    exit 2
    ;;
esac

if [[ ! -d "$dir" ]]; then
  echo "removed=0 count=0 threshold=$limit min_age_hours=$min_age_hours dir=$dir reason=missing_dir"
  exit 0
fi

now="$(date +%s)"
min_age_seconds=$(( min_age_hours * 3600 ))
files=()
while IFS= read -r -d '' file; do
  if (( min_age_seconds > 0 )); then
    mtime="$(stat -f %m "$file" 2>/dev/null || echo 0)"
    if (( now - mtime < min_age_seconds )); then
      continue
    fi
  fi
  files+=("$file")
done < <(
  find "$dir" -maxdepth 1 -type f \( -name 'mini-*' ! -name 'mini-prompt-*.txt' -o -name 'assistant-mini-remote-*' \) -print0
)

count=${#files[@]}
if (( limit > 0 && count < limit )); then
  echo "removed=0 count=$count threshold=$limit min_age_hours=$min_age_hours dir=$dir"
  exit 0
fi

if (( count == 0 )); then
  echo "removed=0 count=0 threshold=$limit min_age_hours=$min_age_hours dir=$dir"
  exit 0
fi

if (( dry_run )); then
  printf 'would_remove=%s count=%s threshold=%s min_age_hours=%s dir=%s\n' "$count" "$count" "$limit" "$min_age_hours" "$dir"
  printf '%s\n' "${files[@]}"
  exit 0
fi

for file in "${files[@]}"; do
  rm -f -- "$file"
done

echo "removed=$count count=$count threshold=$limit min_age_hours=$min_age_hours dir=$dir"
