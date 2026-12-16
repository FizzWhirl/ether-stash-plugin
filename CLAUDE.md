# Adult scene apps (Stash)

The add-on's name since 2026-12-08 (formerly Stash bridge); its id is `community.fizzwhirl.stash-apps` from v1
(the pre-release builds were `community.fizzwhirl.stash-bridge`: a new id is a new install, so settings and
stored data do not follow).

- Words: `CONTEXT.md` is the glossary; use its terms, never its _Avoid_ words.
- Docs: `README.md` is the short public page; `docs/user-guide.md` the Owner's full account;
  `CHANGELOG.md` gets a line under "Unreleased" for each change an Owner or Viewer sees.
- Release: `scripts/release.sh <version>` from the main checkout (`--dry-run` shows each step, `--prepare`
  stops before the tag): it raises `manifest.json`'s version (the only one), moves CHANGELOG's Unreleased
  under it, lands that, tags main `v<version>` and pushes the tag; `.github/workflows/release.yml`
  builds and publishes (while the repository is private the script does, on this machine; `gh workflow run release.yml` is the workflow's dry run).
  A pushed tag cannot be moved. CI checks the oldest supported Ether, `.github/ether-release` (the manifest's `minEther`, a test checks), and the newest stable one, `.github/ether-latest`, their builds' sha256 in `.github/ether-release.sha256` (shared with the RomM add-on: `ether-plugins` skill, releasing.md); `ether-watch` opens an issue and a draft pull request for each new stable Ether release (betas are not followed), moving `.github/ether-latest`; `minEther` rises only when the add-on needs a newer Ether, and `compat` a pull request adopting each new Stash or StashFlow release, after running StashFlow's own code against the adapter, which Claude Code then fixes or extends (`compat/README.md`); Claude Code works the Ether one too.
- Review: `CODING_STANDARDS.md` (judgement calls; everything mechanical is in `npm run check`).
  Before an install, review against what live runs: `/code-review $(~/.ether-test/bin/live-commit)`.
- Specs, tickets and bugs: GitHub issues, and work lands by pull request (`docs/agents/issue-tracker.md`).
  A spec is `docs/<feature>/spec.md` with its `grilling-notes.md` and a parent issue labelled `spec`;
  its tickets are sub-issues. `.scratch/<feature>/issues/` holds the tickets from before 2026-12-09.
- Building a ticket: `docs/agents/implementer.md`.
- A branch: `scripts/branch-worktree.sh <n>-<slug>` for issue `<n>` (the main checkout stays on main);
  landing it: `scripts/land-branch.sh <branch>`, which runs CI's checks here (`scripts/local-ci.sh`: while the repository is private, GitHub skips the Owner's PRs, to spend no Actions minutes), pushes it, opens its PR (`Closes #<n>`), reports them, waits
  for CI and merges it; never a hand-run `git merge` or `gh pr merge`. A feature kept apart from main
  until built: `--from <feature>` and `--into <feature>` on the two scripts.
- The live test Ether: the `~/.ether-test/bin/live-*` scripts and `stash-gql`; a search harvest
  runs on a throwaway Ether (`live-harvest`), never on live.
- A Play that fails on live: `docs/agents/play-diagnosis.md`.
- Ether's behaviour: the `ether-plugins` skill, then Ether's source. StashDB's schema:
  `docs/research/stashbox-schema.graphql`. A Stash client's behaviour (StashFlow): a shallow clone
  of its repo, linked in `docs/research/phone-clients.md`, into the scratchpad.

## Agent skills

### Issue tracker

GitHub issues on FizzWhirl/ether-stash-plugin; specs as files with a parent issue, tickets as sub-issues, landing by PR. See `docs/agents/issue-tracker.md`.

### Triage labels

The default five: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `CONTEXT.md` and `docs/adr/`. See `docs/agents/domain.md`.
