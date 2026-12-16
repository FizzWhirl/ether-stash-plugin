#!/bin/bash
# branch-worktree.sh <branch> [--from <feature-branch>]: a worktree for a new branch off main (or
# off a feature branch kept apart from main, landed back with land-branch.sh --into), ready to build in.
#
# The owner works in the main checkout, and it stays on main: every change is made in a worktree
# (`.claude/worktrees/<name>`) and brought back with `scripts/land-branch.sh <branch>`, which lands
# on main only (2026-12-03: a session switched the main checkout to its own branch). A new worktree
# has no `node_modules`; it is linked to the main checkout's. Run from the main checkout or any
# worktree. Prints the worktree's path.
set -euo pipefail
B=${1:?usage: branch-worktree.sh <branch> [--from <feature-branch>]}
BASE=main
if [ $# -gt 1 ]; then
  [ "$2" = --from ] && [ -n "${3:-}" ] && [ $# -eq 3 ] || { echo "usage: branch-worktree.sh <branch> [--from <feature-branch>]" >&2; exit 1; }
  BASE=$3
fi
ROOT=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")
WT="$ROOT/.claude/worktrees/${B//\//-}"
[ ! -e "$WT" ] || { echo "$WT is already there" >&2; exit 1; }
git -C "$ROOT" worktree add -q -b "$B" "$WT" "$BASE"
[ ! -e "$ROOT/node_modules" ] || ln -s "$ROOT/node_modules" "$WT/node_modules"
echo "$WT"
