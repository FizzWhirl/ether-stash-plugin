# Adult scene apps (Stash)

An Ether add-on, `community.fizzwhirl.stash-apps`: it holds a catalogue of adult scenes and presents
it to Stash client apps as if it were a Stash server. Released since v1.0.0, so an update reads what
the release before it wrote, except that moving from 1.0 is a reinstall: no code reads 1.0's data
(`CONTRIBUTING.md`, "Compatibility").

## Working here

- `npm run typecheck` and `node --test test/<name>.test.ts` for what you changed. `npm run build`
  after a change to `src/`: `dist/plugin.js` is committed. The pre-commit hook runs the full
  `npm run check` (about 30 s), so committing is the one full run; don't repeat a run that passed.
  A bug that is hard to reproduce, a change to Matching or one to stored data gets as much checking
  as it needs.
- Do what was asked. Other work worth doing goes in a list at the end, not in the change.
- Words: `CONTEXT.md` is the glossary; use its terms, never its _Avoid_ words.
- Read `CODING_STANDARDS.md` before changing `src/` or `test/`, and again at review. It holds the
  judgement calls; what is mechanical is in `npm run check`.
- `CHANGELOG.md` gets a line under "Unreleased", and `docs/user-guide.md` its account, for each
  change an Owner or Viewer sees. `README.md` is the short public page.
- A worktree's `node_modules` is a link to the main checkout's: `npm ci` there empties the main one.

## Landing and releasing

- The main checkout stays on main. A branch: `scripts/branch-worktree.sh <n>-<slug>` for issue
  `<n>`. Landing it: `scripts/land-branch.sh <branch>` from the main checkout, which pushes, opens
  the PR, waits for CI and merges; a hand-run `git merge` or `gh pr merge` skips its checks. A
  feature kept apart from main until built: `--from <feature>` and `--into <feature>`.
- Release: `scripts/release.sh <version>` from the main checkout (`--dry-run` shows each step;
  `CONTRIBUTING.md`, "Versions and releases"). A pushed tag cannot be moved.
- Before an install on live, review against what live runs:
  `/mattpocock-skills:code-review $(~/.ether-test/bin/live-commit)`. The bare `/code-review` is Claude
  Code's own review, which does not check the spec.
- New Ether, Stash and StashFlow releases arrive as pull requests from the `ether-watch` and `compat`
  workflows: `CONTRIBUTING.md`, "Ether version", and `compat/README.md`.

## Where to look

- Building a ticket: `docs/agents/implementer.md`.
- A Play that fails on live: `docs/agents/play-diagnosis.md`, before naming a cause.
- The live test Ether: the `~/.ether-test/bin/live-*` scripts and `stash-gql`. A search harvest runs
  on a throwaway Ether (`live-harvest`), never on live.
- Ether's behaviour: the `ether-plugins` skill, then Ether's source; what this add-on relies on is
  `upstream/contract.md`. StashDB's schema: `docs/research/stashbox-schema.graphql`. A Stash client's
  behaviour (StashFlow): a shallow clone of its repo, linked in `docs/research/phone-clients.md`,
  into the scratchpad.

## Agent skills

### Issue tracker

GitHub issues on FizzWhirl/ether-stash-plugin; a spec is `docs/<feature>/spec.md` with a parent issue, its tickets are sub-issues, and work lands by PR. See `docs/agents/issue-tracker.md`.

### Triage labels

The default five: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `CONTEXT.md` and `docs/adr/`. See `docs/agents/domain.md`.
