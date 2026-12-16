#!/usr/bin/env bash
# StashFlow's own code against a Stash API (compat/stashflow/adapter_compat_test.dart).
#
#   STASH_SECRET=<token or API key> compat/run-stashflow.sh <StashFlow checkout> <url> bearer|apiKey
#
# The checkout must have had `flutter pub get` and `dart run build_runner build` (its generated
# models). The test is copied into it, run, and removed.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
checkout="$(cd "${1:?StashFlow checkout}" && pwd)" url="${2:?url}" auth="${3:?bearer or apiKey}"
mkdir -p "$checkout/test/adapter_compat"
cp "$root/compat/stashflow/adapter_compat_test.dart" "$checkout/test/adapter_compat/"
trap 'rm -rf "$checkout/test/adapter_compat"' EXIT
cd "$checkout"
STASH_URL="$url" STASH_AUTH="$auth" flutter test test/adapter_compat --reporter expanded
