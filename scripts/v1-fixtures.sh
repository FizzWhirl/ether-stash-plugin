#!/usr/bin/env bash
# Writes test/fixtures/v1-install-from-2024.json and v1-install-whole.json: a v1.0.0 install's data
# as v1.0.0's own code wrote it (scripts/v1-fixtures.mts), for test/v1-upgrade.test.ts. Run from
# the repo; needs the v1.0.0 tag. The fixtures are committed; run this only to change them.
set -euo pipefail
repo=$(git rev-parse --show-toplevel)
tree=$(mktemp -d)
trap 'rm -rf "$tree"' EXIT
git -C "$repo" archive v1.0.0 | tar -x -C "$tree"
cp "$repo/scripts/v1-fixtures.mts" "$tree/"
cd "$tree"
node v1-fixtures.mts 2024 "$repo/test/fixtures/v1-install-from-2024.json"
node v1-fixtures.mts 0 "$repo/test/fixtures/v1-install-whole.json"
