#!/usr/bin/env bash
# Keep fetching prices through the US session. One job loops about every
# 2 minutes, commits only when the files changed, and starts the next job
# before the runner time limit. Outside the session it records one mark.
set -euo pipefail

cd "$(dirname "$0")/.."

INTERVAL=120
REF="${GITHUB_REF_NAME:-main}"
REPO="${GITHUB_REPOSITORY:-}"
EVENT="${GITHUB_EVENT_NAME:-workflow_dispatch}"
STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"

read_updated_at() {
  if [[ -f data/prices.json ]]; then
    python -c 'import json; print(json.load(open("data/prices.json")).get("updatedAt") or "")'
  fi
}

phase() {
  local event="$1"
  python scripts/market_window.py \
    --started "$STARTED" \
    --event "$event" \
    --updated-at "$(read_updated_at || true)"
}

commit_price_files() {
  git add -- data/prices.json data/history/value.json data/history/fx.json
  if git diff --cached --quiet; then
    echo "No price changes to commit."
    return 1
  fi
  git commit -m "Update market prices"
}

run_update() {
  if ! python scripts/update_prices.py; then
    echo "Price fetch failed. Will try again next pass."
    return 0
  fi
  if ! commit_price_files; then
    return 0
  fi
  local attempt
  for attempt in 1 2 3 4; do
    git rebase --abort >/dev/null 2>&1 || true
    if git pull --rebase origin "$REF" && git push origin "HEAD:${REF}"; then
      echo "Pushed price update."
      return 0
    fi
    # A failed rebase leaves this job on its old commit, so the next pass
    # replays the same conflict. Drop that commit, take origin, and price
    # again so this pass reads the holdings that are on the branch now.
    echo "Push failed (attempt ${attempt}). Resetting to origin/${REF} and pricing again."
    git rebase --abort >/dev/null 2>&1 || true
    if ! git fetch origin "$REF" || ! git reset --hard "origin/${REF}"; then
      echo "Could not reset to origin/${REF}."
      sleep $((attempt * 5))
      continue
    fi
    if ! python scripts/update_prices.py; then
      echo "Price fetch failed after reset. Will try again next pass."
      return 0
    fi
    if ! commit_price_files; then
      return 0
    fi
    sleep $((attempt * 5))
  done
  echo "Could not push price update. Continuing."
  return 0
}

dispatch_next() {
  if [[ -z "$REPO" ]]; then
    echo "GITHUB_REPOSITORY is not set, so the next run was not dispatched."
    return 1
  fi
  local attempt
  for attempt in 1 2 3 4; do
    if gh workflow run update-prices.yml --repo "$REPO" --ref "$REF"; then
      echo "Dispatched the next price run."
      return 0
    fi
    echo "Dispatch failed (attempt ${attempt}); retrying."
    sleep $((attempt * 5))
  done
  echo "Could not dispatch the next price run."
  return 1
}

sleep_rest() {
  local began="$1"
  local now wait
  now="$(date +%s)"
  wait=$((INTERVAL - (now - began)))
  if (( wait > 0 )); then
    sleep "$wait"
  fi
}

# Sleep until 15 minutes before the next 9:30 America/New_York open when this job can reach it. Otherwise
# sleep until the handoff and dispatch the next job, so cron is not required
# to wake the session. Returns 0 when this job should enter the session loop.
hold_for_open() {
  local action seconds
  read -r action seconds < <(python scripts/market_window.py \
    --started "$STARTED" \
    --event "$EVENT" \
    --plan cover \
    --updated-at "$(read_updated_at || true)")
  case "$action" in
    wait)
      echo "Sleeping ${seconds}s until the US cash window, then this job will loop."
      if (( seconds > 0 )); then
        sleep "$seconds"
      fi
      return 0
      ;;
    relay)
      echo "The next open is beyond this job. Sleeping ${seconds}s, then dispatching the next run."
      if (( seconds > 0 )); then
        sleep "$seconds"
      fi
      dispatch_next || echo "The next run was not dispatched."
      return 1
      ;;
    *)
      echo "Outside the session. Recorded one update and did not chain."
      return 1
      ;;
  esac
}

case "$(phase "$EVENT")" in
  skip)
    echo "A price run is already writing. This scheduled kick will stop."
    exit 0
    ;;
  once)
    run_update
    if ! hold_for_open; then
      exit 0
    fi
    ;;
esac

while true; do
  case "$(phase loop)" in
    handoff)
      dispatch_next || echo "The next run was not dispatched."
      exit 0
      ;;
    once)
      run_update
      if hold_for_open; then
        continue
      fi
      exit 0
      ;;
    loop)
      iter="$(date +%s)"
      run_update
      sleep_rest "$iter"
      ;;
    *)
      echo "Unexpected phase. Stopping."
      exit 1
      ;;
  esac
done
