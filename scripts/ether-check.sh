#!/usr/bin/env bash
# Run a released Ether's own offline conformance kit (`ether plugin check`) against a package, the
# check Ether's install runs: copy rules, settings schema, kinds, then each declared route.
#
#   scripts/ether-check.sh <ether tag, e.g. v0.3.32> <package.etherpkg> [report.json]
#   scripts/ether-check.sh --download <ether tag>   (the binary for ETHER_BIN; runs nothing)
#   scripts/ether-check.sh --pin <ether tag>        (write that release's hashes to the pin file)
#
# Linux amd64 (CI) or macOS (scripts/local-ci.sh). Downloads the release's build with `gh` and keeps
# only the `ether` binary under $ETHER_DIR/ether-<tag>/ (ETHER_DIR defaults to .tmp). Exits non-zero
# when the kit reports a conformance error; the JSON report is written to the third argument when
# given.
#
# The download must match a sha256 written in this repository, .github/ether-release.sha256
# (`sha256sum` lines, one for each build of each release CI runs: Linux amd64 and macOS universal).
# A release's own checksums.txt sits beside its builds under a tag its publisher can move, so it
# proves nothing about a build that was swapped; the pin file does. A build with no line there is
# refused. The pinned line of the archive a binary came from is kept beside it (`archive.sha256`)
# and checked against the pin file on each run: a binary unpacked by hand, or from a build no
# longer pinned, is refused. `--pin` adds a release's two lines from its checksums.txt, the one time that file is
# taken on trust (ether-watch.yml does it on the day it first sees a release), and refuses when a
# line already there says otherwise.
#
# A workflow downloads in one step, with GH_TOKEN, and runs the kit in the next, without it: the
# binary is another project's code.
set -euo pipefail

mode=check
case "${1:-}" in
  --download) mode=download; shift ;;
  --pin) mode=pin; shift ;;
esac
tag="${1:?ether tag}"
package="${2:-}"
report="${3:-}"
repo="braedonsaunders/ether"
[[ "$tag" =~ ^v[0-9A-Za-z][0-9A-Za-z._-]{0,63}$ ]] || { echo "refusing the release tag name '$tag'" >&2; exit 2; }
[ "$mode" != check ] || [ -n "$package" ] || { echo "usage: scripts/ether-check.sh <ether tag> <package.etherpkg> [report.json] | --download <ether tag> | --pin <ether tag>" >&2; exit 2; }

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
pins="$root/.github/ether-release.sha256"
bin_dir="${ETHER_DIR:-$root/.tmp}/ether-$tag"
ether="$bin_dir/ether"
version="${tag#v}"

# The pin file's lines for one build, by its exact name.
pinned() { awk -v a="$1" '$2 == a' "$pins" 2>/dev/null || true; }

if [ "$mode" = pin ]; then
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  gh release download "$tag" -R "$repo" -p checksums.txt -D "$work"
  for asset in "ether_${version}_linux_amd64.tar.gz" "ether_${version}_darwin_universal.tar.gz"; do
    line="$(awk -v a="$asset" '$2 == a && $1 ~ /^[0-9a-f]+$/ && length($1) == 64 { print $1 "  " $2 }' "$work/checksums.txt")"
    [ -n "$line" ] || { echo "Ether $tag's checksums.txt has no sha256 for $asset" >&2; exit 1; }
    was="$(pinned "$asset")"
    if [ -z "$was" ]; then
      echo "$line" >> "$pins"
      echo "pinned $line"
    elif [ "$was" != "$line" ]; then
      echo "$asset is pinned in .github/ether-release.sha256 with another sha256 than Ether $tag's checksums.txt gives now: the release was changed after it was pinned" >&2
      echo "  pinned: $was" >&2
      echo "  now:    $line" >&2
      exit 1
    fi
  done
  exit 0
fi

case "$(uname -s)" in
  Darwin) asset="ether_${version}_darwin_universal.tar.gz" ;;
  *) asset="ether_${version}_linux_amd64.tar.gz" ;;
esac
line="$(pinned "$asset")"
[ -n "$line" ] || { echo "no sha256 for $asset in .github/ether-release.sha256: scripts/ether-check.sh --pin $tag writes it from the release's checksums.txt (read what it adds before committing it)" >&2; exit 1; }
note="$bin_dir/archive.sha256"
if [ ! -x "$ether" ]; then
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  gh release download "$tag" -R "$repo" -p "$asset" -D "$work"
  (cd "$work" && echo "$line" | shasum -a 256 -c -) || { echo "Ether $tag's $asset is not the build pinned in .github/ether-release.sha256: not run" >&2; exit 1; }
  mkdir -p "$bin_dir"
  tar xzf "$work/$asset" -C "$bin_dir" ether
  echo "$line" > "$note"
fi
if [ "$(cat "$note" 2>/dev/null || true)" != "$line" ]; then
  echo "$ether was not unpacked from the build of $asset pinned in .github/ether-release.sha256 (no note of it, or another, in $note): not run. Delete $bin_dir and run this again to download it." >&2
  exit 1
fi
[ "$mode" = check ] || exit 0

"$ether" version
if [ -n "$report" ]; then
  set +e
  "$ether" plugin check --json "$package" >"$report"
  status=$?
  set -e
  "$ether" plugin check "$package" || true
  exit "$status"
fi
"$ether" plugin check "$package"
