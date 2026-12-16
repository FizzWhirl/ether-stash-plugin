# Issue tracker: GitHub

Specs, tickets and bugs for this repo are GitHub issues in `FizzWhirl/ether-stash-plugin`, and
work lands through pull requests. Use the `gh` CLI for all of it. (Until 2026-12-09 tickets were
files under `.scratch/<feature>/issues/`; those files stay as the record of finished work.)

## How this repo uses it

- **A spec** is a file, `docs/<feature>/spec.md` (with its `grilling-notes.md`), reviewed with the
  code. It also gets a **parent issue** labelled `spec`, titled `Spec: <feature>`, whose body is
  the spec's Problem Statement and a link to the file. When a skill says "publish the spec to the
  issue tracker", write the file and open that issue.
- **A ticket** is an issue: a **sub-issue** of its spec's issue, labelled `ready-for-agent` (or
  `ready-for-human`), its body what the ticket files held (What to build, Blocked by, the
  checklist). Blocking edges are GitHub's native dependencies (below).
- **A bug or request** from outside starts `needs-triage`.
- **A branch** for an issue is named `<number>-<slug>` (`42-remove-catch-up`), made with
  `scripts/branch-worktree.sh`. **It lands through a pull request:** `scripts/land-branch.sh`
  pushes it, opens the PR with `Closes #<number>`, waits for CI, merges it and brings main up to
  date; the merge closes the issue. Never merge by hand.
- **When work departs from its spec,** the spec file is amended in the same branch ("as built: …"),
  and the landing session comments on the issue.
- Ether's own issues are filed upstream, under the rules in the `ether-plugins` skill; never here.

## Conventions (`gh` 2.88 here: no `--blocked-by` or `--add-sub-issue` flags yet)

- **Create an issue**: `gh issue create --title "..." --label ready-for-agent --body-file <file>`.
- **Read an issue**: `gh issue view <number> --json number,title,body,labels,comments`.
- **List issues**: `gh issue list --state open --json number,title,labels --jq '.[] | "#\(.number) \(.title) \([.labels[].name])"'`,
  with `--label` and `--state` filters.
- **Database id** (for the two calls below): `gh api repos/FizzWhirl/ether-stash-plugin/issues/<n> --jq .id`.
- **Make a sub-issue**: `gh api --method POST repos/FizzWhirl/ether-stash-plugin/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>`.
- **Blocking**: `gh api --method POST repos/FizzWhirl/ether-stash-plugin/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`.
  A ticket is startable when it has no open blocker:
  `gh api repos/FizzWhirl/ether-stash-plugin/issues/<n> --jq .issue_dependencies_summary.blocked_by` is 0.
- **Comment**: `gh issue comment <number> --body "..."`.
- **Labels**: `gh issue edit <number> --add-label "..."` / `--remove-label "..."`.
- **Close without a PR** (a decision, a duplicate): comment the reason, then `gh issue close <number>`.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

## When a skill says "publish to the issue tracker"

Create a GitHub issue as above (a spec: the file and its parent issue).

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above, and the spec file its parent issue links.

## Going public

The public repository is made from a fresh history (`docs/v1/spec.md`, "The public cut"): the
private repository is renamed `FizzWhirl/ether-stash-plugin-history` and keeps every issue and PR
made before the cut, and a new public `FizzWhirl/ether-stash-plugin` starts with none. GitHub does
not transfer an issue from a private repository to a public one, so at the cut each open issue is
recreated on the public repository (its text copied, a line linking the old one), and the old one
closed. An issue number written before the cut (`#86`) names the old repository's issue.
