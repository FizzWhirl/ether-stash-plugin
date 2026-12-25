#!/usr/bin/env bash
# The checks GitHub's ci and compat run on a pull request, run on this machine on a commit's exact
# tree, so the Owner's pull requests spend no Actions minutes. While the repository is
# private, those jobs skip the Owner's pull requests on GitHub; scripts/land-branch.sh runs this
# before pushing and reports what passed as commit statuses with the jobs' names, which main's
# ruleset requires (`check (24)`). On a public repository GitHub runs the jobs itself and
# land-branch.sh waits for them: this still runs the checks by hand, and reports nothing.
#
#   scripts/local-ci.sh <commit> [<base>]     run the checks; remember what passed
#   scripts/local-ci.sh --report <commit>     post what passed as statuses on GitHub's copy
#
# The checks, as ci.yml's and compat.yml's: the package, Ether's conformance kit at
# .github/ether-release (its macOS build, checked against .github/ether-release.sha256) and that
# binary for the gate; the glossary words against <base> (origin/main); actionlint on the workflows;
# `npm run check`; and, when the change touches what compat.yml's pull requests run on,
# compat/local.sh (StashFlow against the adapter, shapes against Stash's recording).
# Markdown under docs/ or .scratch/ alone gets the files check only. Results are kept in
# .git/local-ci/<commit> (one context a line).
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
common="$(cd "$(git rev-parse --git-common-dir)" && pwd)"
results="$common/local-ci"
cache="$(cd "$common/.." && pwd)/.tmp" # the main checkout's: downloads and builds kept between runs
ACTIONLINT_VERSION=1.7.12
ACTIONLINT_SHA256_ARM64=aba9ced2dee8d27fecca3dc7feb1a7f9a52caefa1eb46f3271ea66b6e0e6953f
ACTIONLINT_SHA256_AMD64=5b44c3bc2255115c9b69e30efc0fecdf498fdb63c5d58e17084fd5f16324c644

if [ "${1:-}" = --report ]; then
  sha="$(git rev-parse "${2:?commit}^{commit}")"
  [ -s "$results/$sha" ] || { echo "nothing checked here for $sha: run scripts/local-ci.sh $sha first" >&2; exit 1; }
  # A status posted from here would stand in for the run GitHub makes itself on a public repository.
  [ "$(gh repo view --json isPrivate -q .isPrivate)" = true ] || { echo "the repository is public: GitHub's own ci and compat runs are its checks, and none is reported from here" >&2; exit 1; }
  repo="$(gh repo view --json nameWithOwner -q .nameWithOwner)"
  while read -r context; do
    gh api -X POST "repos/$repo/statuses/$sha" -f state=success -f context="$context" \
      -f description="Passed on the Owner's machine (scripts/local-ci.sh)" >/dev/null
    echo "reported $context on ${sha:0:7}"
  done < "$results/$sha"
  exit 0
fi

sha="$(git rev-parse "${1:?commit}^{commit}")"
base="${2:-origin/main}"
# `check (24)` is ci.yml's check job on Node 24: reported only when that is the Node run here.
node_major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$node_major" = 24 ] || { echo "check (24) runs on Node 24; this machine runs Node $(node --version)" >&2; exit 1; }
git fetch -q origin main
mkdir -p "$results" "$cache"
rm -f "$results/$sha" "$results/$sha.part"

# A clean copy of exactly that commit, with the main checkout's node_modules.
work="$(mktemp -d)"
git worktree add -q --detach "$work/tree" "$sha"
cleanup() { git worktree remove --force "$work/tree" >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT
ln -s "$(cd "$common/.." && pwd)/node_modules" "$work/tree/node_modules"
cd "$work/tree"

# ci.yml's actionlint step.
lint="$cache/actionlint-$ACTIONLINT_VERSION"
if [ ! -x "$lint/actionlint" ]; then
  case "$(uname -m)" in arm64) arch=arm64 sum=$ACTIONLINT_SHA256_ARM64 ;; *) arch=amd64 sum=$ACTIONLINT_SHA256_AMD64 ;; esac
  mkdir -p "$lint"
  curl -fsSLo "$lint/a.tar.gz" "https://github.com/rhysd/actionlint/releases/download/v$ACTIONLINT_VERSION/actionlint_${ACTIONLINT_VERSION}_darwin_$arch.tar.gz"
  echo "$sum  $lint/a.tar.gz" | shasum -a 256 -c - >/dev/null
  tar xzf "$lint/a.tar.gz" -C "$lint" actionlint
  rm "$lint/a.tar.gz"
fi
SHELLCHECK_OPTS=--severity=warning "$lint/actionlint"

# Markdown under docs/ or .scratch/ alone changes nothing a test reads: the files check only, as the
# pre-commit hook and scripts/land-branch.sh do.
if ! git diff --name-only "$base...$sha" | grep -qvE '^(docs|\.scratch)/.*\.md$'; then
  npm run --silent files:check
  echo "check (24)" >> "$results/$sha.part"
  mv "$results/$sha.part" "$results/$sha"
  echo "passed here (Markdown only): $(paste -sd, "$results/$sha")"
  exit 0
fi

# ci.yml's `check` job.
tag="$(cat .github/ether-release)"
mkdir -p .tmp
npm run --silent pack -- .tmp/adult-scenes.etherpkg >/dev/null
ETHER_DIR="$cache" scripts/ether-check.sh "$tag" .tmp/adult-scenes.etherpkg
export ETHER_BIN="$cache/ether-$tag/ether"
node scripts/check-avoid-words.mjs "$base"
npm run --silent check
echo "check (24)" >> "$results/$sha.part"

# compat.yml's `stashflow` job, on the paths its pull requests run on.
if git diff --name-only "$base...$sha" | grep -qE '^(src/|compat/|test/fixtures/stash|\.github/stash.*-release|\.github/workflows/compat\.yml)'; then
  COMPAT_CACHE="$cache" compat/local.sh
  echo "stashflow" >> "$results/$sha.part"
fi
mv "$results/$sha.part" "$results/$sha"
echo "passed here: $(paste -sd, "$results/$sha")"
