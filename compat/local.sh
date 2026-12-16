#!/usr/bin/env bash
# What compat.yml's `stashflow` job checks on a pull request, run on this machine: while the
# repository is private, instead of that job, so the Owner's pull requests spend no Actions minutes
# (scripts/local-ci.sh calls it; issue #108), and by hand at any time:
# StashFlow, built from its source at the pin, driven against the adapter; and the reply shapes diffed
# with a real Stash's, as GitHub's compat last recorded them for the same key (compat/reference-key.sh).
#
#   compat/local.sh
#
# Needs Flutter. StashFlow's checkout and build are kept under $COMPAT_CACHE (default .tmp) by
# release; Stash's recording is taken from a successful compat run's `compat-recordings` artifact
# whose reference-key.txt matches. When none matches (new pins, or a change to the test or the
# recorder), a real Stash must be seeded once: `gh workflow run compat.yml` on main, then again.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
cache="${COMPAT_CACHE:-$root/.tmp}"
stashflow="$(cat .github/stashflow-release)" stash="$(cat .github/stash-release)"
key="$(compat/reference-key.sh "$stash" "$stashflow")"

# StashFlow at the pin, its generated models built once.
sf="$cache/clients/stashflow-$stashflow"
if [ ! -f "$sf/.built" ]; then
  rm -rf "$sf"
  mkdir -p "$cache/clients"
  git -c advice.detachedHead=false clone -q --depth 1 --branch "$stashflow" https://github.com/Alchemist-Aloha/StashFlow "$sf"
  (cd "$sf" && flutter pub get >/dev/null && dart run build_runner build >/dev/null)
  touch "$sf/.built"
fi

# Stash's recorded replies for this key.
reference="$cache/compat/$key.jsonl"
if [ ! -f "$reference" ]; then
  mkdir -p "$cache/compat"
  for run in $(gh run list -w compat -s success -L 30 --json databaseId -q '.[].databaseId'); do
    tmp="$(mktemp -d)"
    if gh run download "$run" -n compat-recordings -D "$tmp" >/dev/null 2>&1 &&
      [ "$(cat "$tmp/reference-key.txt" 2>/dev/null)" = "$key" ] && [ -s "$tmp/stash.jsonl" ]; then
      cp "$tmp/stash.jsonl" "$reference"
      rm -rf "$tmp"
      break
    fi
    rm -rf "$tmp"
  done
fi
[ -f "$reference" ] || { echo "no recording of a real Stash for $key: run \`gh workflow run compat.yml\` on main once, then this again" >&2; exit 2; }

out="$cache/compat/adapter-$$.jsonl"
cleanup() { pkill -f "compat/serve-adapter.ts 18790" || true; pkill -f "compat/record.ts 18795" || true; rm -f "$out"; }
trap cleanup EXIT
compat/serve.sh 18790 >/dev/null
compat/record.sh 18795 http://127.0.0.1:18790/stash "$out" >/dev/null
STASH_SECRET=compat compat/run-stashflow.sh "$sf" http://127.0.0.1:18795 bearer
node compat/parity.ts "$reference" "$out"
