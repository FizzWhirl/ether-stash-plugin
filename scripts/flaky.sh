#!/bin/bash
# flaky.sh [runs] [test-file...]: run the tests several times (10) and tally which fail how often.
# Reads the lines `scripts/failures-reporter.mjs` adds to `.scratch/test-failures.log`.
set -uo pipefail
N=${1:-10}
shift || true
cd "$(git rev-parse --show-toplevel)"
LOG=.scratch/test-failures.log
BEFORE=$( [ -f "$LOG" ] && wc -l < "$LOG" || echo 0 )
FAILED=0
for i in $(seq 1 "$N"); do
  if [ $# -gt 0 ]; then node --test --test-reporter=dot --test-reporter-destination=stdout --test-reporter=./scripts/failures-reporter.mjs --test-reporter-destination=/dev/null "$@" >/dev/null 2>&1; else npm test --silent >/dev/null 2>&1; fi || FAILED=$((FAILED + 1))
done
echo "$FAILED of $N runs failed"
[ -f "$LOG" ] && tail -n +"$((BEFORE + 1))" "$LOG" | cut -f2,3 | sort | uniq -c | sort -rn
exit 0
