#!/usr/bin/env bash
# Keep the FLIGHTS snapshot fresh from inside one long GitHub Actions job.
#
# GitHub drops many runs of frequent cron schedules, so a 20-minute cron
# alone gave refreshes 4-8 hours apart. Instead, one run stays open for up to
# LOOP_SECONDS and fetches every INTERVAL_SECONDS itself; the cron only has to
# start a new run when the previous one ends (runs queue behind each other
# through the workflow's concurrency group).
#
# Each round fetches OpenSky into a temp file and force-pushes it as the single
# commit of the orphan `flight-data` branch, using git plumbing so the main
# checkout is never touched. A failed round is logged and retried next round;
# the last good snapshot stays in place. Exits non-zero only when no round
# published anything.
#
# Environment (all optional):
#   LOOP_SECONDS      total time to keep looping   (default 19800 = 5 h 30 min)
#   INTERVAL_SECONDS  time between round starts    (default 1200  = 20 min)
#   ROUNDS            run exactly this many rounds instead (1-17); overrides
#                     LOOP_SECONDS. Empty means use LOOP_SECONDS.
#   FETCH_CMD         command that writes JSON to the path given as $1
#                     (default: python scripts/fetch-flight-snapshot.py --out)
#   REMOTE            git remote to push to        (default origin)
set -uo pipefail

LOOP_SECONDS=${LOOP_SECONDS:-19800}
INTERVAL_SECONDS=${INTERVAL_SECONDS:-1200}
REMOTE=${REMOTE:-origin}
FETCH_CMD=${FETCH_CMD:-"python scripts/fetch-flight-snapshot.py --out"}
ROUNDS=${ROUNDS:-}
if [ -n "$ROUNDS" ]; then
  if ! [[ "$ROUNDS" =~ ^[0-9]+$ ]] || [ "$ROUNDS" -lt 1 ] || [ "$ROUNDS" -gt 17 ]; then
    echo "::error::ROUNDS must be a whole number from 1 to 17 (got '$ROUNDS')"
    exit 1
  fi
  # Round k starts at (k-1)*INTERVAL; stopping half an interval after the
  # last start gives exactly ROUNDS rounds.
  LOOP_SECONDS=$((ROUNDS * INTERVAL_SECONDS - INTERVAL_SECONDS / 2))
fi
TMP_DIR=${RUNNER_TEMP:-$(mktemp -d)}
OUT="$TMP_DIR/flight-snapshot.json"

export GIT_AUTHOR_NAME="github-actions[bot]"
export GIT_AUTHOR_EMAIL="41898282+github-actions[bot]@users.noreply.github.com"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME"
export GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"

publish() {
  local blob tree commit attempt
  blob=$(git hash-object -w "$OUT") || return 1
  tree=$(printf '100644 blob %s\tflight-snapshot.json\n' "$blob" | git mktree) || return 1
  commit=$(git commit-tree "$tree" -m "chore(flights): refresh OpenSky flight snapshot") || return 1
  for attempt in 1 2 3; do
    if git push --force --quiet "$REMOTE" "$commit:refs/heads/flight-data"; then
      return 0
    fi
    sleep $((attempt * 5))
  done
  return 1
}

start=$(date +%s)
round=0
published=0
while :; do
  round=$((round + 1))
  round_start=$(date +%s)
  rm -f "$OUT"
  # shellcheck disable=SC2086 # FETCH_CMD is a command line on purpose
  if $FETCH_CMD "$OUT" && [ -s "$OUT" ]; then
    if publish; then
      published=$((published + 1))
      echo "round $round: published flight-snapshot.json ($(date -u +%H:%M:%SZ))"
    else
      echo "::warning::round $round: could not push the flight-data branch; keeping the previous snapshot"
    fi
  else
    echo "::warning::round $round: fetch failed; keeping the previous snapshot"
  fi

  now=$(date +%s)
  next=$((round_start + INTERVAL_SECONDS))
  if [ $((next - start)) -ge "$LOOP_SECONDS" ]; then
    break
  fi
  if [ "$next" -gt "$now" ]; then
    sleep $((next - now))
  fi
done

echo "Published $published of $round rounds."
if [ "$published" -eq 0 ]; then
  echo "::error::No flight snapshot was published in this run"
  exit 1
fi
