# Issue tracker: GitHub

Specs, tickets and bugs for this repo are GitHub issues in `FizzWhirl/ether-adult-scenes-plugin`, and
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

## Conventions

- **Create a ticket**: `gh issue create --title "..." --label ready-for-agent --body-file <file> --parent <spec issue>`,
  with `--blocked-by <n>,<n>` for its blockers. On an issue that exists: `gh issue edit <n> --parent <n>`
  and `--add-blocked-by <n>`.
- **Read an issue**: `gh issue view <n> --json number,title,body,labels,comments,parent,blockedBy`.
  A ticket is startable when every issue in `blockedBy` is closed.
- **List issues**: `gh issue list --state open --json number,title,labels`, with `--label` and
  `--state` filters.
- **Close without a PR** (a decision, a duplicate): comment the reason, then `gh issue close <n>`.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

## When a skill says "publish to the issue tracker"

Create a GitHub issue as above (a spec: the file and its parent issue).

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above, and the spec file its parent issue links.

## Issue numbers from before the public cut

The public repository began on 2026-12-16 with no history. An issue number written before then may
name an issue of the private `FizzWhirl/ether-stash-plugin-history`, which keeps the earlier issues
and pull requests (`docs/v1/cut-day.md`).
