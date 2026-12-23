# How a ticket implementer works

The brief for an agent building one ticket of a feature. The session that starts you names your
ticket (a GitHub issue, `gh issue view <n>`: `docs/agents/issue-tracker.md`), the integration branch, its tip, and where a
checkout of the target Ether's source is (the release in `.github/ether-release`). The
feature's spec and grilling notes are `docs/<feature>/spec.md` and `docs/<feature>/grilling-notes.md`. Data and settings from earlier
releases keep working (`CONTRIBUTING.md`, "Compatibility").

1. Confirm your worktree is based on the integration branch tip
   (`git merge-base --is-ancestor <integration> HEAD`, nothing else ahead); if it is only
   behind, `git merge --ff-only <integration>`; if it holds commits that are not yours, stop and say so. Work on the branch name you were given.
2. Read your ticket, the feature's spec, `CONTEXT.md`, the feature's grilling notes (their
   "Live checks" or "Verified Ether facts" are checked against Ether), and
   `docs/agents/tickets-log.md` (what earlier tickets built, and the
   seams to reuse). Ether facts: the `ether-plugins` skill, then Ether's
   `docs/plugin-kinds.md` and source. Read before guessing; add each new generic Ether fact to
   the skill, dated, with its source location.
3. Call the Skill tool with `tdd`. Build test-first through the plugin seam (MemoryHost,
   FakeStashDB, the folders fake), asserting only what a Viewer or the owner sees. Build only
   your ticket's scope. When tickets run in parallel, name new functions for your ticket's
   purpose (a shared module may gain a same-named function from another ticket).
   **A list shape Ether has not been asked for before is timed on live before it is built on**
   (a new facet, range, exclusion or sort in `kinds.browse`): `~/.ether-test/bin/live-browse`
   runs one browse there and prints its time. Ask the session that started you to run it if you
   cannot. The test doubles answer in microseconds whatever the shape.
4. `npm run typecheck` and single test files as you go, then `npm run build` for `dist/plugin.js`.
   The full `npm run check` runs once, in the pre-commit hook, and must pass; it includes Ether's
   install check, with `$ETHER_BIN`, else `~/.ether-test/bin/ether`, else `ether` on the PATH. A test written with a
   fix is shown red without it: `scripts/red-on.sh <commit before the fix> <test-file>`. A test
   that fails now and then is named in `.scratch/test-failures.log`; `scripts/flaky.sh` tallies.
5. Don't touch the issue or GitHub: the pull request that lands your branch closes the issue. Name
   in your report each of the issue's boxes you did. Where what you built departs from the spec, amend the spec in the same commit ("as built: …"): the spec is
   what a later review reads the code against. Append a short
   entry to `docs/agents/tickets-log.md`: what was built, the seams to reuse, decisions, and any
   kind item field or manifest permission you added (those can never be removed or retyped
   once installed). Stage by path, the files this ticket changed (`git add src/x.ts test/x.test.ts`):
   the checkout may hold the Owner's own untracked notes. Commit, ending the message with the
   attribution line you were given.
6. If the integration branch moved on, `git rebase <integration>` (not a merge: the landing rebases,
   and drops a merge commit), settling conflicts in each commit. Then rebuild dist, run
   `npm run check` (a rebase does not run the hook) and commit what changed.

Before you report, `git status` shows nothing uncommitted or untracked: every new file is
committed (`scripts/land-branch.sh` refuses a worktree with work left in it).

Rules: never push, open a PR or write to GitHub; never install on a live Ether.

**A change to what Matches a release to a Scene is reviewed before it lands** (`/mattpocock-skills:code-review`
against the branch's base), not after: on 2026-11-29 such a change landed with an install
scheduled, and the review that followed found three faults in it.

Report back briefly: branch name, final commit SHA, 3–6 lines on what was built and anything
left undone.
