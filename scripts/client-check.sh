#!/usr/bin/env bash
# Check the adapter against a release of a client API it answers: Stash's schema or StashFlow's
# operations. Compares the release with the pinned one (`.github/stash-release`,
# `.github/stashflow-release`), runs the adapter's tests against it, and writes a Markdown report.
#
#   scripts/client-check.sh stash <tag> [--adopt]
#   scripts/client-check.sh stashflow <tag> [--adopt]
#
# stash:     Stash's `graphql/schema` at <tag>, tabled by generate-stash-schema.mjs, diffed with
#            `src/stash/schema.generated.ts`; then the whole test suite with the new table.
# stashflow: StashFlow's source at <tag>, its contract extracted against the pinned Stash's schema
#            by extract-client-contract.mjs, diffed with the pinned fixture; then
#            `test/stash.test.ts` with the new contract (STASHFLOW_CONTRACT).
#
# The report is .tmp/client-<kind>-<tag>/report.md. Exits 1 when the tests fail with the release.
# --adopt keeps the new table or fixture, the pin and STASH_VERSION, and leaves the rest to a
# branch: the comments naming the old version, and whatever the failing tests ask for.
# Needs git, node and npm (it installs `graphql` under .tmp/ for the extractor, and rebuilds dist/).
set -euo pipefail
# One exact version, its install scripts not run: this script runs in jobs that can write to the
# repository.
GRAPHQL_VERSION=16.15.0

kind="${1:?usage: client-check.sh stash|stashflow <tag> [--adopt]}"
tag="${2:?usage: client-check.sh stash|stashflow <tag> [--adopt]}"
adopt="${3:-}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

case "$kind" in
  stash) repo=stashapp/stash; name=Stash ;;
  stashflow) repo=Alchemist-Aloha/StashFlow; name=StashFlow ;;
  *) echo "kind must be stash or stashflow" >&2; exit 2 ;;
esac
pinned="$(cat ".github/$kind-release")"
work="$root/.tmp/client-$kind-$tag"
rm -rf "$work"
mkdir -p "$work"

# Stash's schema at a tag, as one file (its parts, in path order; the generated table is the same
# whatever the order).
stash_schema() {
  local at="$1" out="$2" dir="$work/stash-$1"
  [ -f "$out" ] && return
  git clone -q --depth 1 --branch "$at" --filter=blob:none --sparse "https://github.com/stashapp/stash" "$dir" 2>/dev/null
  git -C "$dir" sparse-checkout set graphql/schema
  find "$dir/graphql/schema" -name '*.graphql' | LC_ALL=C sort | xargs cat >"$out"
}

tests=pass
if [ "$kind" = stash ]; then
  stash_schema "$tag" "$work/stash-$tag-schema.graphql"
  node scripts/generate-stash-schema.mjs "$work/stash-$tag-schema.graphql" "$work/schema.generated.ts" >/dev/null
  node scripts/client-diff.mjs schema src/stash/schema.generated.ts "$work/schema.generated.ts" >"$work/diff.md"
  # The suite reads the table, the pin, STASH_VERSION and the bundle from the tree, so the release
  # stands in for all four during the run, and the pinned ones are put back however it ends (unless
  # adopting).
  cp src/stash/schema.generated.ts "$work/pinned.generated.ts"
  cp src/stash/graphql.ts "$work/pinned.graphql.ts"
  cp dist/plugin.js "$work/pinned.plugin.js"
  [ "$adopt" = --adopt ] || trap 'cp "$work/pinned.generated.ts" src/stash/schema.generated.ts; cp "$work/pinned.graphql.ts" src/stash/graphql.ts; cp "$work/pinned.plugin.js" dist/plugin.js; echo "$pinned" >".github/$kind-release"' EXIT
  cp "$work/schema.generated.ts" src/stash/schema.generated.ts
  sed -i.bak -E "s/^(export const STASH_VERSION = )\"[^\"]*\";/\1\"$tag\";/" src/stash/graphql.ts
  rm -f src/stash/graphql.ts.bak
  echo "$tag" >".github/$kind-release"
  npm run build >/dev/null
  npm test >"$work/tests.txt" 2>&1 || tests=fail
else
  stash_pin="$(cat .github/stash-release)"
  stash_schema "$stash_pin" "$work/stash-schema.graphql"
  git clone -q --depth 1 --branch "$tag" "https://github.com/$repo" "$work/source" 2>/dev/null
  [ -d .tmp/graphql/node_modules/graphql ] || npm install -q --no-save --ignore-scripts --prefix .tmp/graphql "graphql@$GRAPHQL_VERSION" >/dev/null
  NODE_PATH="$root/.tmp/graphql/node_modules" node scripts/extract-client-contract.mjs \
    "$work/source" "$work/stash-schema.graphql" "$work/contract.json" >/dev/null
  node scripts/client-diff.mjs contract "test/fixtures/stashflow-$pinned-contract.json" "$work/contract.json" >"$work/diff.md"
  STASHFLOW_CONTRACT="$work/contract.json" node --test test/stash.test.ts >"$work/tests.txt" 2>&1 || tests=fail
  if [ "$adopt" = --adopt ]; then
    git rm -q "test/fixtures/stashflow-$pinned-contract.json"
    cp "$work/contract.json" "test/fixtures/stashflow-$tag-contract.json"
    echo "$tag" >".github/$kind-release"
  fi
fi

{
  echo "$name [$tag](https://github.com/$repo/releases/tag/$tag) against the pinned \`$pinned\` ([changes](https://github.com/$repo/compare/$pinned...$tag))."
  echo
  echo "**The adapter's tests with it: $tests**"
  echo
  echo "### What changed"
  echo
  cat "$work/diff.md"
  echo
  if [ "$tests" = fail ]; then
    echo
    echo "<details><summary>Failing tests</summary>"
    echo
    echo '```'
    # The spec reporter's summary of failures when it printed one, else the end of the output.
    if grep -q '^✖ failing tests' "$work/tests.txt"; then sed -n '/^✖ failing tests/,$p' "$work/tests.txt" | head -150; else tail -30 "$work/tests.txt"; fi
    echo '```'
    echo "</details>"
  fi
} >"$work/report.md"

cat "$work/report.md"
[ "$tests" = pass ]
