#!/usr/bin/env bash
# The name Stash's recorded replies go by: the Stash and StashFlow releases and a hash of what makes
# the recording (the test, the recorder, the seeding action's pin). compat.yml keys its cache by it,
# and compat/local.sh finds the matching recording by it.
#
#   compat/reference-key.sh <stash tag> <stashflow tag>
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
stash="${1:?stash tag}" stashflow="${2:?stashflow tag}"
# Not all of compat.yml: an edit elsewhere in it reseeded a real Stash (ten minutes) on its pull
# request and again on main.
made_by="$({ cat compat/stashflow/* compat/record.ts compat/record.sh compat/run-stashflow.sh; grep -o 'stash-test-server@[0-9a-f]*' .github/workflows/compat.yml; } | shasum -a 256 | cut -c1-16)"
echo "stash-replies-$stash-stashflow-$stashflow-$made_by"
