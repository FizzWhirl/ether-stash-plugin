#!/bin/bash
# red-on.sh <commit> <test-file> [file...]: is this test red on that commit?
#
# A test written with a fix proves the fix only if it fails without it. This runs the working
# tree's <test-file> (and any other files named: a new test helper, say) against <commit>'s source
# in a throwaway worktree, and says which tests failed there. Exit 0 when at least one fails (red,
# as wanted), 1 when all pass (the test does not show the fault).
#
# Written after 2026-11-30, when that was done three times by copying an old `paging.ts` over the
# new one and back, and a first fix passed a test that was green on the old code too.
set -euo pipefail
[ $# -ge 2 ] || { echo "usage: red-on.sh <commit> <test-file> [file...]" >&2; exit 2; }
C=$(git rev-parse --verify --quiet "$1^{commit}") || { echo "no such commit: $1" >&2; exit 2; }
shift
HERE=$(git rev-parse --show-toplevel)
MAIN=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
TMP=$(mktemp -d)
trap 'git worktree remove --force "$TMP/wt" >/dev/null 2>&1 || true; rm -rf "$TMP"' EXIT
git worktree add -q --detach "$TMP/wt" "$C"
for m in "$HERE/node_modules" "$MAIN/node_modules"; do [ -e "$m" ] && { ln -s "$m" "$TMP/wt/node_modules"; break; }; done
for f in "$@"; do
  mkdir -p "$TMP/wt/$(dirname "$f")"
  cp "$HERE/$f" "$TMP/wt/$f"
done
if (cd "$TMP/wt" && node --test "$1") > "$TMP/out" 2>&1; then
  echo "GREEN on $(git log --oneline -1 "$C"): every test of $1 passes there, so none shows the fault"
  exit 1
fi
echo "RED on $(git log --oneline -1 "$C"):"
grep -E '^\s*✖ ' "$TMP/out" | sort -u | sed 's/ ([0-9.]*ms)$//' || true
grep -E 'AssertionError|Error \[' "$TMP/out" | sort | uniq -c | head -10 || true
