#!/bin/bash
# land-branch.sh <branch> [--into <feature-branch>] [--no-changelog]: bring an agent's finished
# branch into main through a pull request, safely, from the main checkout. With --into, it lands
# instead on a feature branch that is kept apart from main until the whole feature is built; run it
# from that branch's worktree. Such a landing
# is not noted as checked for `live-install`, which installs from main only. With --no-changelog,
# a change to src/, manifest.json or settings.schema.json may leave CHANGELOG.md as it was, because
# no Owner or Viewer sees it: the pull request gets the `no-changelog` label, which CI reads.
#
# Written after 2026-11-28, when a hand-run `git merge --ff-only … | tail -1` hid git refusing the
# merge (an untracked ticket file was in the way), the branch was then deleted and the old code
# installed, and `git worktree remove --force` would have thrown away an agent's uncommitted work.
# Work lands through GitHub pull requests (`docs/agents/issue-tracker.md`).
#
# In order, stopping at the first failure with nothing removed:
#   1. the branch's worktree (if any) must have nothing uncommitted or untracked: they are named;
#   2. untracked files here that the branch adds with the same contents are dropped (a copy of a
#      ticket handed to the agent); one that differs stops the landing;
#   3. the branch must hold everything here already (else it says to rebase it onto this branch);
#   4. it is pushed and its pull request opened if there is none: titled by its first commit, the
#      body its commit messages, with `Closes #<n>` when the branch is named `<n>-<slug>`;
#   5. CI must pass on it. On a public repository that is GitHub's own run on the pull request,
#      waited for. While the repository is private GitHub's ci and compat skip the Owner's pull
#      requests, to spend no Actions minutes, so scripts/local-ci.sh runs their checks here before
#      the push and reports them on GitHub after it. Then GitHub merges it (rebase, so main stays
#      linear) and this checkout fast-forwards to it; the result must hold exactly the branch's files;
#   6. `dist/plugin.js` is rebuilt and must match what was committed, then `npm run check` runs
#      (unless the pre-commit hook passed it on the same tree, `.git/checked-trees`), and the commit
#      is noted as checked (`.git/checked-head`, which `live-install` asks for);
#      a branch of Markdown under docs/ or .scratch/ alone runs the files check only;
#   7. only then the worktree is removed (never forced) and the branch deleted, here and on GitHub.
set -euo pipefail
usage="usage: scripts/land-branch.sh <branch> [--into <feature-branch>] [--no-changelog]"
B=${1:?$usage}
shift
TARGET=main
no_changelog=0
while [ $# -gt 0 ]; do
  case "$1" in
    --into)
      [ -n "${2:-}" ] || { echo "$usage" >&2; exit 1; }
      TARGET=$2
      [ "$TARGET" != main ] || { echo "--into main is the default; leave it out" >&2; exit 1; }
      shift 2
      ;;
    --no-changelog) no_changelog=1; shift ;;
    *) echo "$usage" >&2; exit 1 ;;
  esac
done
cd "$(git rev-parse --show-toplevel)"
git rev-parse --verify --quiet "refs/heads/$B" >/dev/null || { echo "no branch $B" >&2; exit 1; }
[ "$(git branch --show-current)" != "$B" ] || { echo "$B is checked out here: switch to the branch it lands on ($TARGET) first" >&2; exit 1; }
# 2026-12-03: another session had switched this checkout to its own branch; clean, it would have
# taken the landing, and `checked-head` would have named that branch's commit for `live-install`.
[ "$(git branch --show-current)" = "$TARGET" ] || { echo "this checkout is on $(git branch --show-current), not $TARGET: run it from the checkout of the branch it lands on (main unless --into names a feature branch)" >&2; exit 1; }
# A feature branch may ask for an Ether beta; main asks for a stable release (2026-12-23, #126).
if [ "$TARGET" = main ] && git show "$B:.github/ether-release" "$B:.github/ether-latest" | grep -q -- -; then
  echo "$B asks for an Ether beta (.github/ether-release, .github/ether-latest): pin the stable release before it lands on main" >&2; exit 1
fi
dirty=$(git status --porcelain --untracked-files=no)
[ -z "$dirty" ] || { echo "this checkout has uncommitted changes; commit them first, or set aside someone else's with git stash push -- <file> and pop it after:" >&2; echo "$dirty" >&2; exit 1; }

WT=$(git worktree list --porcelain | awk -v b="refs/heads/$B" '/^worktree /{w=$2} $0=="branch "b{print w}')
if [ -n "$WT" ]; then
  dirty=$(git -C "$WT" status --porcelain --untracked-files=all)
  [ -z "$dirty" ] || { echo "the agent's worktree $WT has work not committed:" >&2; echo "$dirty" >&2; exit 1; }
fi

for f in $(git diff --name-only --diff-filter=A HEAD..."$B"); do
  [ -e "$f" ] && ! git ls-files --error-unmatch "$f" >/dev/null 2>&1 || continue
  if git show "$B:$f" | cmp -s - "$f"; then rm "$f"; echo "dropped untracked $f (the branch adds it unchanged)"
  else echo "untracked $f differs from the branch's; move it aside first" >&2; exit 1; fi
done

# A branch behind this one was built, checked and reviewed without what landed since (2026-11-28:
# a branch cut before CODING_STANDARDS.md and the pre-commit hook was reviewed without either).
git merge-base --is-ancestor HEAD "$B" || {
  # Rebase, not merge: GitHub lands by rebase (below), which drops a merge commit and replays the
  # branch's own commits, so a conflict settled in a merge meets them again and the landing stalls
  # (2026-12-09, v1-fresh). The push below is --force-with-lease, so a rebased branch lands as is.
  echo "$B is behind $(git branch --show-current): in its worktree, git rebase $(git branch --show-current) (not a merge: the landing rebases, dropping a merge commit), settle any conflict in each commit, rebuild dist, run npm run check (and review what changed), then land again" >&2
  exit 1
}
# Markdown under docs/ or .scratch/ alone (a ticket, a spec, notes) changes nothing a test reads:
# the files check only, as the pre-commit hook does, not the full suite.
CHECKED="$(git rev-parse --git-common-dir)/checked-head"
docs_only=0
git diff --name-only HEAD..."$B" | grep -qvE '^(docs|\.scratch)/.*\.md$' || docs_only=1
before=$(git rev-parse HEAD)
tree=$(git rev-parse "$B^{tree}")
# Nothing is pushed to a repository that is not this checkout's own. After the public cut the old
# name belongs to a new repository made from one commit: a checkout of the private history whose
# `origin` still says that name would upload the history to it, where a pull request's refs keep
# it (docs/v1/cut-day.md, step 1).
git fetch --quiet origin "$TARGET"
[ -n "$(git merge-base "origin/$TARGET" "$B" 2>/dev/null)" ] || { echo "origin's $TARGET shares no history with $B: origin ($(git remote get-url origin)) is not the repository this checkout was cloned from. Nothing was pushed. After the public cut, the old checkout's origin is the -history repository (docs/v1/cut-day.md)" >&2; exit 1; }
# What CI's pull-request run refuses (ci.yml), told here before anything is pushed.
[ $no_changelog = 1 ] || scripts/check-changelog.sh HEAD "$B"
# One tree for both repositories. While this one is private, GitHub's ci and compat skip the Owner's
# pull requests, to spend no Actions minutes: their checks run here on the branch's exact commit and
# are reported as statuses once it is pushed. On a public repository GitHub runs them
# on the pull request, and the wait below is for those.
private=$(gh repo view --json isPrivate -q .isPrivate)
if [ "$private" = true ]; then
  scripts/local-ci.sh "$B" "origin/$TARGET" || { echo "the checks failed on $B: fix it in its worktree, commit, and land again" >&2; exit 1; }
fi
git push --quiet --force-with-lease -u origin "$B"
if ! gh pr view "$B" --json number >/dev/null 2>&1; then
  body=$(git log --reverse --format='%s%n%n%b' "HEAD..$B" | grep -v '^Co-Authored-By:')
  n=$(printf '%s' "$B" | sed -nE 's/^([0-9]+)-.*/\1/p')
  [ -z "$n" ] || body="Closes #$n"$'\n\n'"$body"
  gh pr create --base "$TARGET" --head "$B" --title "$(git log --reverse --format=%s "HEAD..$B" | head -1)" --body "$body" >/dev/null
fi
echo "pull request: $(gh pr view "$B" --json url -q .url)"
if [ $no_changelog = 1 ]; then
  gh label create no-changelog --color ededed --description "Changes the plugin's code, and nothing an Owner or Viewer sees" >/dev/null 2>&1 || true
  gh pr edit "$B" --add-label no-changelog >/dev/null
fi
[ "$private" != true ] || scripts/local-ci.sh --report "$B"
# GitHub needs a moment to register the run before there are checks to watch.
for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do gh pr checks "$B" >/dev/null 2>&1 && break; [ $? = 8 ] && break; sleep 5; done
gh pr checks "$B" --watch --fail-fast --interval 15 || { echo "CI failed on $B: fix it in its worktree, commit, and land again" >&2; exit 1; }
gh pr merge "$B" --rebase
git pull --quiet --ff-only origin "$TARGET"
[ "$(git rev-parse 'HEAD^{tree}')" = "$tree" ] || { echo "after the merge $TARGET does not hold exactly $B's files: look before going on" >&2; exit 1; }
if [ $docs_only = 1 ]; then
  npm run --silent files:check
  # The plugin is the one checked before, if it was: `live-install` may still take it unchecked again.
  [ "$TARGET" != main ] || [ "$(cat "$CHECKED" 2>/dev/null)" != "$before" ] || git rev-parse HEAD > "$CHECKED"
else
  node scripts/build.mjs >/dev/null
  git diff --quiet -- dist/plugin.js || { echo "dist/plugin.js differs from the committed one after a rebuild; commit the rebuild" >&2; exit 1; }
  # The pre-commit hook already passed the full check on this exact tree (`checked-trees`): not again.
  if grep -qx "$(git rev-parse 'HEAD^{tree}')" "$(git rev-parse --git-common-dir)/checked-trees" 2>/dev/null; then
    echo "the pre-commit hook passed npm run check on this tree: not run again"
  else
    npm run --silent check
  fi
  # What was checked here, for `live-install`, which installs only this commit (2026-11-29: an install
  # ran in the same line as a check that had failed).
  [ "$TARGET" != main ] || git rev-parse HEAD > "$CHECKED"
fi

[ -n "$WT" ] && git worktree remove "$WT"
# The rebase gave the commits new ids, so -D: the tree check above showed nothing is lost.
git branch -D "$B"
git push --quiet origin --delete "$B" 2>/dev/null || true
for b in $(git branch --format='%(refname:short)' | grep '^worktree-agent-' || true); do
  git merge-base --is-ancestor "$b" HEAD && git branch -d "$b" >/dev/null
done
echo "landed $B at $(git log --oneline -1)"
if [ -n "$WT" ]; then echo "its worktree $WT is removed: run what follows from $(git rev-parse --show-toplevel)"; fi
