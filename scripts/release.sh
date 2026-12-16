#!/bin/bash
# release.sh <version> [--prepare] [--dry-run]: release the add-on, from the main checkout.
#
# In order, stopping at the first failure:
#   1. it refuses a version that is not above manifest.json's, a CHANGELOG.md with nothing under
#      "Unreleased", a main checkout with uncommitted changes, one that is not origin's main, and a
#      version whose tag or release is already there;
#   2. the release commit, on the branch `release-<version>` in a worktree
#      (scripts/branch-worktree.sh): manifest.json's version, and the "Unreleased" lines moved under
#      `## [<version>] - <today>` (scripts/release-edit.ts), committed as `Release <version>`;
#   3. it lands (scripts/land-branch.sh: the checks, the pull request, the merge);
#   4. main is tagged `v<version>` and the tag pushed. A release tag cannot be moved or pushed
#      again (the `release tags` ruleset): from here on a mistake is fixed by the next version;
#   5. the release is published. On a public repository the tag starts
#      .github/workflows/release.yml, which is watched to its end. While the repository is private
#      that workflow leaves a tag alone (Actions minutes are billed), and the release is made here
#      as the workflow makes it: the text from CHANGELOG.md's section and "Requires Ether <pin> or
#      later", `npm run pack`, the sha256 written from inside the folder, Ether's conformance kit
#      on the package (scripts/ether-check.sh), `npm run check`, then `gh release create`, a
#      pre-release for a `0.` or `-rc` version. No attestation: that needs a public repository.
#
# It takes up where an earlier run stopped, by what is there: a `release-<version>` branch is
# landed (after a failed landing: fix it in its worktree, commit, run this again); a main whose
# manifest already says <version> is tagged (so on a new repository made from one commit,
# `scripts/release.sh 1.0.0` tags it and watches the workflow); a tag here that origin lacks (its
# push failed) is pushed; a pushed tag with no release is published.
#
#   --prepare   stop after step 3: the release commit is on main, with no tag and no release
#   --dry-run   change nothing: say where this run would start and each command it would run
set -euo pipefail
usage="usage: scripts/release.sh <version> [--prepare] [--dry-run]"
V="" prepare=0 dry=0
for arg in "$@"; do
  case "$arg" in
    --prepare) prepare=1 ;;
    --dry-run) dry=1 ;;
    -*) echo "$usage" >&2; exit 1 ;;
    *) [ -z "$V" ] || { echo "$usage" >&2; exit 1; }; V=$arg ;;
  esac
done
[ -n "$V" ] || { echo "$usage" >&2; exit 1; }
V=${V#v}
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] || { echo "not a version: $V (as 1.2.3 or 1.2.3-rc.1)" >&2; exit 1; }
TAG="v$V"
B="release-$V"
NAME="Adult scene apps (Stash)"

cd "$(git rev-parse --show-toplevel)"
die() { echo "$*" >&2; exit 1; }
# In a dry run a refusal about where it runs is told and passed over, so the rest can be shown.
refuse() { if [ $dry = 1 ]; then echo "would refuse: $*"; else die "$*"; fi; }
# A command that changes something: shown in a dry run, run otherwise.
run() { if [ $dry = 1 ]; then echo "  $*"; else "$@"; fi; }
say() { if [ $dry = 1 ]; then echo "$*"; fi; }

[ "$(git rev-parse --absolute-git-dir)" = "$(git rev-parse --path-format=absolute --git-common-dir)" ] || refuse "this is a worktree: run it from the main checkout"
[ "$(git branch --show-current)" = main ] || refuse "this checkout is on $(git branch --show-current), not main"
dirty=$(git status --porcelain --untracked-files=no)
[ -z "$dirty" ] || refuse "this checkout has uncommitted changes: commit or set them aside first"
if [ $dry = 0 ]; then
  git fetch --quiet origin main
  [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || die "main here is not origin's main: git pull --ff-only (or land what is ahead) first"
fi

current=$(node -p 'require("./manifest.json").version')
have_tag=0
git rev-parse --quiet --verify "refs/tags/$TAG" >/dev/null && have_tag=1
if [ $have_tag = 0 ] && [ $dry = 0 ] && git ls-remote --exit-code --tags origin "refs/tags/$TAG" >/dev/null; then
  die "origin has the tag $TAG and this checkout does not: git fetch --tags, and look at what it names"
fi

# Where this run starts.
if [ $have_tag = 1 ]; then
  [ "$(git show "$TAG:manifest.json" | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).version')" = "$V" ] || die "the tag $TAG is not a commit whose manifest.json says $V"
  # A tag made here whose push failed is pushed before anything is published.
  rc=0
  remote=$(git ls-remote --exit-code --tags origin "refs/tags/$TAG") || rc=$?
  if [ $rc = 0 ]; then
    [ "${remote%%[[:space:]]*}" = "$(git rev-parse "refs/tags/$TAG")" ] || die "the tag $TAG here is not origin's: git fetch --tags --force, and look at what each names"
    start=publish
  elif [ $rc = 2 ]; then
    start=push
  else
    refuse "cannot ask origin whether it has the tag $TAG (git ls-remote): run this again"
    start=publish
  fi
elif git rev-parse --quiet --verify "refs/heads/$B" >/dev/null; then
  [ "$(git show "$B:manifest.json" | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).version')" = "$V" ] || die "the branch $B is there and its manifest.json does not say $V: finish or delete it first"
  start=land
elif [ "$current" = "$V" ]; then
  [ -n "$(node scripts/release-edit.ts body "$V" 2>/dev/null)" ] || die "manifest.json says $V and CHANGELOG.md has no section for it"
  # Lines under "Unreleased" landed after the release commit: this tree is more than <version>.
  if node scripts/release-edit.ts body "$V" --unreleased >/dev/null 2>&1; then
    die "manifest.json already says $V, and CHANGELOG.md has lines under \"Unreleased\" that landed since: release them as the next version"
  fi
  start=tag
else
  node scripts/release-edit.ts check "$V" || exit 1
  start=commit
fi
say "release $V (manifest.json says $current): this run would start at: $start"

if [ $start = commit ]; then
  today=$(date +%Y-%m-%d)
  say "the release commit, in a worktree:"
  if [ $dry = 1 ]; then
    echo "  scripts/branch-worktree.sh $B"
    echo "  node scripts/release-edit.ts apply $V $today    # manifest.json: $current -> $V; CHANGELOG.md: ## [$V] - $today"
    echo "  git add manifest.json CHANGELOG.md && git commit -m \"Release $V\"    # the pre-commit hook runs npm run check"
  else
    WT=$(scripts/branch-worktree.sh "$B")
    (
      cd "$WT"
      node scripts/release-edit.ts apply "$V" "$today"
      git add manifest.json CHANGELOG.md
      git commit --quiet -m "Release $V"
    ) || die "the release commit failed in $WT: fix it there and commit (git add manifest.json CHANGELOG.md; git commit -m \"Release $V\"), then run this again"
  fi
  start=land
fi

if [ $start = land ]; then
  say "landing it:"
  run scripts/land-branch.sh "$B"
  [ $dry = 1 ] || [ "$(node -p 'require("./manifest.json").version')" = "$V" ] || die "after the landing main's manifest.json does not say $V: look before going on"
  start=tag
fi

if [ $prepare = 1 ]; then
  case $start in publish|push) die "$TAG is already tagged: --prepare has nothing to stop before" ;; esac
  say "--prepare: stops here, with no tag and no release"
  [ $dry = 1 ] || echo "prepared $V at $(git log --oneline -1): no tag, no release"
  exit 0
fi

if [ $start = tag ]; then
  say "tagging main and pushing the tag (it cannot be moved or pushed again):"
  run git tag "$TAG"
  start=push
elif [ $start = push ]; then
  say "pushing the tag $TAG, which origin does not have (it cannot be moved or pushed again):"
fi
if [ $start = push ]; then
  run git push --quiet origin "$TAG"
fi

private=$(gh repo view --json isPrivate -q .isPrivate 2>/dev/null) || private=unknown
[ $dry = 1 ] || [ "$private" != unknown ] || die "cannot ask GitHub whether the repository is private (gh repo view): the tag $TAG is pushed; run this again to publish"
if url=$(gh release view "$TAG" --json url,isDraft -q 'select(.isDraft | not) | .url' 2>/dev/null) && [ -n "$url" ]; then
  echo "$V is already released: $url"
  exit 0
fi

publish_here() {
  local pin out pkg pre
  pin=$(cat .github/ether-release)
  out=".tmp/release-$V"
  pkg="stash-apps-$V.etherpkg"
  pre=""
  case "$V" in 0.*|*-*) pre=--prerelease ;; esac
  if [ $dry = 1 ]; then
    echo "  node scripts/release-edit.ts body $V > $out/release-body.md"
    echo "  npm run -s pack -- $out/$pkg"
    echo "  (cd $out && shasum -a 256 $pkg > $pkg.sha256)"
    echo "  scripts/ether-check.sh $pin $out/$pkg"
    echo "  ETHER_BIN=.tmp/ether-$pin/ether npm run -s check"
    echo "  gh release create $TAG --verify-tag ${pre:+$pre }--title \"$NAME $V\" --notes-file $out/release-body.md $out/$pkg $out/$pkg.sha256"
    return
  fi
  [ "$(git rev-parse HEAD)" = "$(git rev-parse "$TAG^{commit}")" ] || die "this checkout is not at $TAG: the package is built from the tag's tree (git switch --detach $TAG in a worktree, or publish before landing more)"
  rm -rf "$out"
  mkdir -p "$out"
  node scripts/release-edit.ts body "$V" > "$out/release-body.md"
  npm run -s pack -- "$out/$pkg"
  (cd "$out" && shasum -a 256 "$pkg" > "$pkg.sha256")
  scripts/ether-check.sh "$pin" "$out/$pkg"
  ETHER_BIN="$PWD/.tmp/ether-$pin/ether" npm run -s check
  gh release create "$TAG" --verify-tag ${pre:+"$pre"} --title "$NAME $V" --notes-file "$out/release-body.md" "$out/$pkg" "$out/$pkg.sha256"
  echo "released $V: $(gh release view "$TAG" --json url -q .url)"
  echo "sha256: $(cat "$out/$pkg.sha256")"
}

watch_workflow() {
  local sha id
  if [ $dry = 1 ]; then
    echo "  gh run list --workflow release.yml --event push --commit <the tag's commit>    # until the run is there"
    echo "  gh run watch <run> --exit-status"
    echo "  gh release view $TAG --json url -q .url"
    return
  fi
  sha=$(git rev-parse "$TAG^{commit}")
  id=""
  # GitHub needs a moment to start the run the tag asks for.
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24; do
    id=$(gh run list --workflow release.yml --event push --commit "$sha" --limit 1 --json databaseId -q '.[0].databaseId // empty')
    [ -z "$id" ] || break
    sleep 5
  done
  [ -n "$id" ] || die "no release.yml run for $TAG appeared in two minutes: gh run list --workflow release.yml; run this again to watch it"
  gh run watch "$id" --exit-status --interval 15 || die "the release workflow failed: gh run view $id --log-failed. Nothing is published (at most a draft, which a re-run replaces): gh run rerun $id --failed, then run this again; what needs a change to the tree needs the next version"
  echo "released $V: $(gh release view "$TAG" --json url -q .url)"
}

case "$private" in
  true) say "publishing from this machine (the repository is private: release.yml leaves the tag alone):"; publish_here ;;
  false) say "watching .github/workflows/release.yml publish it (the repository is public):"; watch_workflow ;;
  *)
    say "GitHub did not say whether the repository is private. If private, from this machine:"; publish_here
    say "If public, .github/workflows/release.yml publishes it, watched from here:"; watch_workflow
    ;;
esac
