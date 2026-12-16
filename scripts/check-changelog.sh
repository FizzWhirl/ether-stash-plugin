#!/usr/bin/env bash
# A change to what the add-on is (src/, manifest.json or settings.schema.json) comes with a line in
# CHANGELOG.md, under "Unreleased", unless no Owner or Viewer sees it: then its pull request carries
# the `no-changelog` label (ci.yml reads it; `scripts/land-branch.sh --no-changelog` sets it).
#
#   scripts/check-changelog.sh <base> [<head>]     the change is <base>...<head> (head: HEAD)
#
# Exits 1 when such a change leaves CHANGELOG.md as it was. It cannot tell whether the line says
# the right thing: that stays the reviewer's.
set -euo pipefail
base="${1:?usage: scripts/check-changelog.sh <base> [<head>]}"
head="${2:-HEAD}"
changed="$(git diff --name-only "$base...$head")"
grep -qE '^(src/|manifest\.json$|settings\.schema\.json$)' <<<"$changed" || exit 0
! grep -qx 'CHANGELOG\.md' <<<"$changed" || exit 0
{
  echo "This change touches src/, manifest.json or settings.schema.json and leaves CHANGELOG.md as it was:"
  grep -E '^(src/|manifest\.json$|settings\.schema\.json$)' <<<"$changed" | head -10 | sed 's/^/  /'
  echo "Add a line under \"Unreleased\" for what an Owner or Viewer sees. When they see nothing, say so:"
  echo "the \`no-changelog\` label on the pull request (scripts/land-branch.sh <branch> --no-changelog)."
} >&2
exit 1
