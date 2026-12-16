#!/usr/bin/env bash
# Adopt new releases of Stash and StashFlow on this tree, as compat.yml's pull request does:
# scripts/client-check.sh --adopt for each (pin, schema table or contract fixture, STASH_VERSION),
# and dist/ rebuilt. An empty tag leaves that client at its pin. Stash goes first, so StashFlow's
# contract is read against the new schema.
#
#   compat/adopt.sh <stash tag or ""> <stashflow tag or "">
#
# Writes .tmp/adopt-report.md (what changed in each API, and the checks' failures), and exits 1
# when `npm run check` fails with the new releases: what is left for a fix.
set -uo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
stash="${1:-}" stashflow="${2:-}"
# Release tag names from other projects go into file names, a sed expression and the report:
# letters, digits, dots, dashes and underscores only (issue #86; compat.yml checks them too).
for tag in "$stash" "$stashflow"; do
  [ -z "$tag" ] || [[ "$tag" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]] || { echo "refusing the release tag name '$tag'" >&2; exit 2; }
done
report="$root/.tmp/adopt-report.md"
mkdir -p .tmp
: >"$report"

if [ -n "$stash" ]; then
  scripts/client-check.sh stash "$stash" --adopt >/dev/null
  { echo "## Stash $stash"; echo; cat ".tmp/client-stash-$stash/report.md"; echo; } >>"$report"
fi
if [ -n "$stashflow" ]; then
  scripts/client-check.sh stashflow "$stashflow" --adopt >/dev/null
  { echo "## StashFlow $stashflow"; echo; cat ".tmp/client-stashflow-$stashflow/report.md"; echo; } >>"$report"
fi

npm run build >/dev/null
if npm run check >.tmp/adopt-check.txt 2>&1; then
  { echo "## \`npm run check\`"; echo; echo "**pass**"; } >>"$report"
  exit 0
fi
{
  echo "## \`npm run check\`"
  echo
  echo "**fail**"
  echo
  echo '```'
  if grep -q '^✖ failing tests' .tmp/adopt-check.txt; then sed -n '/^✖ failing tests/,$p' .tmp/adopt-check.txt | head -150; else tail -40 .tmp/adopt-check.txt; fi
  echo '```'
} >>"$report"
exit 1
