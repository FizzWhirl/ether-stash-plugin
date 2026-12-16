# Cut day: the public repository and v1.0.0

The checklist the Owner and Claude follow on the day (`docs/v1/spec.md`, "The public cut"), from
the CI/CD review of 2026-12-16 (#210). In order: a step is done, and looked at, before the next.
**Cannot be undone** marks what stays whatever is done after it.

Two repositories, named so in the commands:

```bash
H=FizzWhirl/ether-stash-plugin-history   # the private one, with the history, after its rename
P=FizzWhirl/ether-stash-plugin           # the new public one, made from one commit
```

Who types: `gh` here is the Owner's login. Claude runs a command of this page only when the Owner
says so for that step; the secret's value (step 9) is typed by the Owner and never shown to Claude.

## Before the day

- [ ] #210's changes are on main (one tree, right private and public: nothing in `.github/` or
      `scripts/` is edited on the day), and the copy ticket's (README badge, the bug form, issue
      numbers that point at the private repository).
- [ ] The release candidate has had its days on live (`docs/v1/spec.md`, "The release", step 1).
- [ ] CHANGELOG.md's "Unreleased" holds what `[1.0.0]` should say. Then, from the main checkout:

      ```bash
      scripts/release.sh 1.0.0 --prepare --dry-run   # what it would do
      scripts/release.sh 1.0.0 --prepare             # the release commit lands; no tag, no release
      ```

      main's manifest now says `1.0.0`. The tag is made on the public repository (step 12), not here.
- [ ] Every other branch is landed or given up, and its worktree removed (`git worktree list` shows
      the main checkout alone): after step 1 this checkout only reads the history.
- [ ] **Actions and the account's billing.** Every Actions job on this account has failed before
      starting since 2026-12-14, with the annotation "recent account payments have failed or your
      spending limit needs to be increased" (so rc.9 to rc.20 were published by hand). A public
      repository's standard runners are not billed, but whether an account in that state starts
      them was not checked. Either clear it first (GitHub → Settings → Billing and licensing:
      the payment method, and the Actions budget), or take step 5's first run as the proof. A run
      that fails in seconds with no log says so in its annotation:

      ```bash
      gh run view <run id> -R $P --json jobs -q '.jobs[].databaseId'
      gh api repos/$P/check-runs/<job id>/annotations -q '.[].message'
      ```

      **Do not push the tag (step 12) until a run on `$P` has started and passed.**

## The day

### 1. The old checkout stops pointing at the public name — first, before `$P` exists

After the rename and the new repository, the address the old checkout calls `origin` is the public
repository. `scripts/land-branch.sh` pushes a branch to `origin`: one landing from the old checkout
would upload the whole private history there, and GitHub keeps a pull request's commits under
`refs/pull/` after the branch is deleted. So, in the old checkout (its worktrees share the setting),
and in **every other clone of the private repository on any machine**:

```bash
git remote set-url origin https://github.com/FizzWhirl/ether-stash-plugin-history.git
git remote -v                                  # both lines say -history
git config --get-regexp '^remote\.origin\.'    # no pushurl left pointing elsewhere
```

Until step 2 that address does not exist, so a push fails: the safe way round.

- [ ] Done in the main checkout. Other clones: none, or each one done.

`scripts/land-branch.sh` also refuses to push when `origin`'s main shares no history with the
branch, and `scripts/release.sh` when main is not `origin`'s main. They are the second line, not a
reason to skip this step: a plain `git push` has neither.

### 2. Rename the private repository

```bash
gh repo rename ether-stash-plugin-history -R FizzWhirl/ether-stash-plugin --yes
gh repo view $H --json isPrivate,nameWithOwner   # private, and the new name
git fetch origin                                 # the old checkout reaches it under the new name
```

GitHub redirects the old name to `$H` only until step 4 takes the name.

- [ ] Renamed, and still private.

### 3. Quiet the private repository

Its schedules (ci, ether-watch, codeql) and Dependabot would go on running, and its secret is no
longer needed there.

```bash
gh secret delete CLAUDE_CODE_OAUTH_TOKEN -R $H
gh api -X PUT repos/$H/actions/permissions -F enabled=false
```

- [ ] Secret deleted, Actions off. (Archiving it, which also stops Dependabot, waits for step 13:
      an archived repository's issues cannot be commented on.)

### 4. The one commit

In a new folder, never in the old checkout. The tree is main's, without `.scratch/` (the tickets
from before 2026-12-09 stay in the private history: `docs/v1/spec.md`).

```bash
old=<the old checkout>            # on main, at the 1.0.0 release commit, clean
new=<a new folder>
mkdir "$new" && git -C "$old" archive main | tar -x -C "$new"
rm -rf "$new/.scratch"
cd "$new"
git init -b main
git config user.name FizzWhirl
git config user.email "$(git -C "$old" config user.email)"   # the account's noreply address
git config user.email                                        # look: it ends users.noreply.github.com
```

The audit of the tree was done on 2026-12-16 (`docs/v1/spec.md`); look once more at what is about
to be public:

```bash
grep -rnIE '/Users/[A-Za-z]|/home/[a-z]+/|btih:[0-9a-fA-F]{40}|ether-admin-|ghp_|github_pat_|sk-ant-|BEGIN [A-Z ]*PRIVATE' . | grep -v '^./node_modules/' | head
grep -rnIoE '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}' . | grep -vE 'noreply|example\.|@types|@esbuild|@typescript|^./node_modules/' | head
```

Then the commit, and the same package as the private tree gives:

```bash
git add -A
git commit -m "Adult scene apps (Stash) 1.0.0"
git log --oneline | wc -l        # 1
npm ci                           # also turns the pre-commit hook on
npm run check                    # with ETHER_BIN, or the test Ether's binary
npm run -s pack -- .tmp/a.etherpkg && shasum -a 256 .tmp/a.etherpkg
(cd "$old" && npm run -s pack -- .tmp/a.etherpkg && shasum -a 256 .tmp/a.etherpkg)   # the same sha256
```

- [ ] One commit, the check passes, the two sha256 are equal.

### 5. Create `$P` and push the commit — **cannot be undone**

Once pushed, the tree is public: deleting the repository does not take back what was fetched. The
push comes before any ruleset (main's ruleset would refuse it).

```bash
gh repo create $P --public --disable-wiki \
  --description "Ether add-on: a StashDB catalogue served as a Stash server"
git remote add origin https://github.com/$P.git
git push -u origin main
```

The push starts `ci` and `codeql` (public: `ci` runs on a push to main). This is the first proof
that Actions starts on this account:

```bash
gh run list -R $P --limit 5
gh run watch -R $P "$(gh run list -R $P --workflow ci.yml --limit 1 --json databaseId -q '.[0].databaseId')" --exit-status
```

- [ ] Pushed; `ci` started and passed (Node 24, then the tests on 22 and 26), `codeql` passed.
      Node 26's tests have not run anywhere before this.

### 6. Actions settings

```bash
gh api -X PUT repos/$P/actions/permissions -F enabled=false -f allowed_actions=all -F sha_pinning_required=false
gh api -X PUT repos/$P/actions/permissions/workflow -f default_workflow_permissions=read -F can_approve_pull_request_reviews=true
gh api -X PUT repos/$P/actions/permissions/fork-pr-contributor-approval -f approval_policy=all_external_contributors
gh api repos/$P/actions/permissions; gh api repos/$P/actions/permissions/workflow
```

`sha_pinning_required` stays off: GitHub's setting also refuses the actions another action calls by
tag (StashFlow's `stash-test-server` calls `actions/cache@v6`), which stopped `compat` on 2026-12-16.
`test/workflows.test.ts` keeps every action this repository names pinned to a full commit SHA.

`can_approve_pull_request_reviews` is "Allow GitHub Actions to create and approve pull requests":
without it the adoption pull requests (`compat`, `ether-watch`) cannot be opened.

- [ ] Read back as set.

### 7. Security settings

```bash
gh api -X PUT repos/$P/vulnerability-alerts
gh api -X PUT repos/$P/automated-security-fixes
gh api -X PUT repos/$P/private-vulnerability-reporting
gh api -X PATCH repos/$P \
  -f 'security_and_analysis[secret_scanning][status]=enabled' \
  -f 'security_and_analysis[secret_scanning_push_protection][status]=enabled' \
  --jq .security_and_analysis
gh api repos/$P/private-vulnerability-reporting
```

SECURITY.md's link (`…/security/advisories/new`) works only once private vulnerability reporting
is on: open it.

- [ ] Dependabot alerts and security updates, private vulnerability reporting, secret scanning and
      push protection are on.

### 8. Labels and merging

```bash
gh label clone $H -R $P
gh label create no-changelog -R $P --color ededed \
  --description "Changes the add-on's code, and nothing an Owner or Viewer sees" 2>/dev/null || true
gh repo edit $P --enable-auto-merge --delete-branch-on-merge --enable-merge-commit=false
gh api repos/$P --jq '{allow_auto_merge,delete_branch_on_merge,allow_merge_commit,allow_rebase_merge,allow_squash_merge}'
```

Rebase merging stays on: `scripts/land-branch.sh` merges with `gh pr merge --rebase`.

- [ ] Labels there (`gh label list -R $P`), merging as set.

### 9. Claude Code

```bash
gh secret set CLAUDE_CODE_OAUTH_TOKEN -R $P     # the Owner pastes the value at the prompt
gh secret list -R $P
```

And add `$P` to the Claude GitHub App's repositories (GitHub → Settings → Applications → Claude →
Repository access). Without both, adoption pull requests wait for a person, which is safe.

- [ ] Secret set, the App reaches `$P`.

### 10. Rulesets, and immutable releases

The jobs that run Claude Code, or `node` over other projects' release text, hold a token that can
write contents (`claude.yml`, the `adopt` and `claude` jobs of `ether-watch.yml` and `compat.yml`).
The rulesets are what keeps such a token off main and off tags.

**main**, as on `$H`, with the required check bound to GitHub Actions (`integration_id` 15368: a
status posted by anything else, such as `scripts/local-ci.sh --report`, no longer counts) and the
branch to be up to date:

```bash
gh api repos/$H/rulesets/29388923 --jq '{name,target,enforcement,conditions,bypass_actors,rules}
  | (.rules[] | select(.type == "required_status_checks") | .parameters)
    |= (.strict_required_status_checks_policy = true
        | .required_status_checks = [{context: "check (24)", integration_id: 15368}])' \
  | gh api -X POST repos/$P/rulesets --input -
```

**release tags** (`refs/tags/v*`: no update, no deletion, no bypass), as on `$H`:

```bash
gh api repos/$H/rulesets/29388925 --jq '{name,target,enforcement,conditions,bypass_actors,rules}' \
  | gh api -X POST repos/$P/rulesets --input -
```

**tag creation**, new: only a repository admin creates a tag, any tag. It is its own ruleset
because a bypass covers every rule of its ruleset, and nobody bypasses "a release tag does not
move":

```bash
gh api -X POST repos/$P/rulesets --input - <<'JSON'
{
  "name": "tag creation",
  "target": "tag",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~ALL"], "exclude": [] } },
  "bypass_actors": [{ "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always" }],
  "rules": [{ "type": "creation" }]
}
JSON
gh api repos/$P/rulesets --jq '.[] | "\(.id) \(.name) \(.enforcement)"'
```

(`actor_id` 5 is the repository admin role. Not tried on a personal account's repository: if GitHub
refuses the bypass actor, make the ruleset in Settings → Rules → Rulesets and choose "Repository
admin" there.)

**Immutable releases** (a published release's files and tag are locked; the workflow publishes a
draft first, which is what this asks for):

```bash
gh api -X PUT repos/$P/immutable-releases
gh api repos/$P/immutable-releases       # {"enabled":true,…}
```

(The read answers on `$H` today, `{"enabled":false}`; the write was not tried. Otherwise:
Settings → General → Releases → "Enable release immutability".)

Then try them:

```bash
git push origin main:refs/heads/ruleset-test && gh api -X DELETE repos/$P/git/refs/heads/ruleset-test   # a branch: allowed
git commit --no-verify --allow-empty -m test && git push origin main; git reset --hard origin/main      # main: refused
```

- [ ] Three rulesets active; a direct push to main is refused; immutable releases on.

### 11. Every workflow once, and the release's dry run

```bash
gh workflow run ci.yml -R $P
gh workflow run codeql.yml -R $P
gh workflow run ether-watch.yml -R $P
gh workflow run release.yml -R $P -f attest=true
gh run list -R $P --limit 8
```

- `ether-watch`: when Ether's newest stable release is the one in `.github/ether-latest`, it says
  "nothing new" and opens nothing. When Ether has released since, it opens that release's issue
  and draft pull request, and Claude Code starts on it: expected, and it can wait.
- `release.yml` by hand is the dry run: the `build` job (tag check skipped, the commit on main, the
  release's text, the package, Ether's kit, the gate) and the `publish` job without its Publish
  step: nothing is released and no tag is made. With `attest=true` it also signs the provenance
  attestation, the one step that has never run anywhere (a private repository cannot).
  **Cannot be undone:** the attestation's entry in the public transparency log stays. It says only
  what is true (this workflow built this package from this commit), for the same bytes step 12
  publishes. Leave `-f attest=true` out to run everything but that.

The dry run's package is the one step 4 hashed:

```bash
run="$(gh run list -R $P --workflow release.yml --limit 1 --json databaseId -q '.[0].databaseId')"
gh run watch -R $P "$run" --exit-status
gh run download -R $P "$run" -n release-package -D .tmp/dry-run
cat .tmp/dry-run/*.sha256 .tmp/dry-run/release-body.md      # step 4's sha256; the text ends "Requires Ether … or later."
gh attestation verify .tmp/dry-run/stash-apps-1.0.0.etherpkg -R $P
```

- [ ] All four green. The sha256 is step 4's. The attestation verifies.

### 12. Tag v1.0.0 — **cannot be undone**

The tag cannot be moved or deleted (the `release tags` ruleset), the published release is locked
(immutable releases), and its attestation is in the public log. A fault found after this is fixed
by 1.0.1.

From the new clone, on main, clean:

```bash
scripts/release.sh 1.0.0 --dry-run     # "would start at: tag", then the tag, the push, the watch
scripts/release.sh 1.0.0
```

The manifest already says 1.0.0, so the script makes no commit: it tags main, pushes the tag and
watches `release.yml` publish. (By hand: `git tag v1.0.0 && git push origin v1.0.0`, then
`gh run watch`.) If the run fails, nothing is published, or a draft is left that the re-run
replaces: `gh run rerun <run id> --failed -R $P`.

Then, from a clean machine, as the README tells an Owner:

```bash
gh release download v1.0.0 -R $P
sha256sum -c stash-apps-1.0.0.etherpkg.sha256
gh attestation verify stash-apps-1.0.0.etherpkg -R $P
```

- [ ] Released; the sha256 is step 4's; the attestation verifies; the README's install steps work.

### 13. What does not come across by itself

- [ ] Open issues: GitHub does not move an issue from a private repository to a public one.
      Recreate what is still open on `$H` (`gh issue list -R $H --state open`; #196 on
      2026-12-16) by hand, without what the private one may name (`gh issue create -R $P`).
- [ ] Dependabot opens its own pull requests on `$P` (as #192's bump on `$H`): nothing to copy.
- [ ] `gh repo archive $H --yes` (it can be unarchived), once nothing more is to be written there.
- [ ] The Owner's machine: the new clone becomes the working checkout (`npm ci`; the test Ether's
      scripts and Claude's project memory go by the checkout's path, so give the new clone the old
      path and move the old checkout aside, or point them at the new one). The old checkout stays
      a reader of `$H`.
- [ ] `docs/v1/spec.md`, "After": `CLAUDE.md` and the "latest Ether only"
      memory say compatibility now matters.

## After v1 (not this day)

From the same review, left for later (#210, items 10 to 13): remove the local-CI path from
`scripts/land-branch.sh` and `scripts/local-ci.sh`; split Dependabot's groups and merge its minor
and patch bumps automatically; keep the scheduled workflows from being switched off after 60 days
without activity; run Node 22, 24 and 26 on every pull request, a time limit on compat's `refs`
job, `contents: read` in codeql, CODEOWNERS.
