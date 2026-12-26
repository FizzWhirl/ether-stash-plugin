# Contributing

Thanks for helping. Bug reports, fixes and improvements are welcome.

## Reporting a bug

Open an issue with the plugin version, the Ether version, the client (StashFlow or Kodi, and its
version), what you did and what happened. Numbers from the plugin's **Diagnostics** page help.
Please leave out titles, names and other details of specific Scenes where a description will do.

## Building

You need Node.js 22.18 or later (the tests run TypeScript directly) and an Ether binary of the version the plugin targets (see
`.github/ether-release`), for Ether's own install check.

```bash
npm ci
export ETHER_BIN=/path/to/ether   # or have `ether` on your PATH
npm run check                     # files, types, bundle, Ether's install check, tests
npm run pack -- adult-scenes.etherpkg
```

`npm run build` writes `dist/plugin.js`, which is committed: the check fails when it does not match
the source, so commit the rebuilt bundle with your change. `npm install` turns on a pre-commit hook
that runs the check.

## Pull requests

- Keep each pull request to one change, with tests for the behaviour it adds or fixes.
- Use the words of [CONTEXT.md](CONTEXT.md), the project's glossary, and follow
  [CODING_STANDARDS.md](CODING_STANDARDS.md).
- When a change alters what an Owner or Viewer sees, update [docs/user-guide.md](docs/user-guide.md) (how it works underneath: [docs/upkeep.md](docs/upkeep.md))
  in the same pull request, and add a line under "Unreleased" in [CHANGELOG.md](CHANGELOG.md).
- CI fails a pull request that changes `src/`, `manifest.json` or `settings.schema.json` and leaves
  CHANGELOG.md as it was. A change no Owner or Viewer sees (a refactor, a test helper) carries the
  `no-changelog` label instead: a maintainer adds it and runs the failed job again
  (`scripts/land-branch.sh <branch> --no-changelog` sets it when landing).
- CI must pass. While the repository is private, GitHub's `ci` and `compat` skip the maintainer's
  own pull requests, to spend no Actions minutes: `scripts/land-branch.sh` runs the same checks on
  the maintainer's machine
  (`scripts/local-ci.sh`: Ether's conformance kit and gate with Ether's macOS build, actionlint,
  and StashFlow against the adapter with a local Flutter) and reports them as the `check (24)` and
  `stashflow` statuses. On GitHub, each workflow is one job where it can be (Actions bills each job
  by the minute): ci on bot pull requests (Dependabot, monthly; adoptions), weekly and by hand;
  ether-watch once a day for Ether, Stash and StashFlow releases, starting compat only when one is
  new; releases.

## Design notes

`docs/<feature>/spec.md` are the features' designs, `docs/adr/` the recorded decisions, and
`upstream/contract.md` every Ether behaviour the plugin relies on.

## Ether version

`.github/ether-release` names the oldest Ether release the plugin supports (the manifest's
`minEther`; a test keeps them equal), `.github/ether-latest` the newest stable release it is checked
against. A feature branch may name a beta in both; `scripts/land-branch.sh` keeps one out of main. CI and releases run each one's own install check (`scripts/ether-check.sh <tag> <package>`, on Linux or macOS). It
downloads the release's build and runs it only when its SHA-256 is the one written in
`.github/ether-release.sha256`: a release's own `checksums.txt` sits under the same tag as its
builds, so it cannot show that a build was swapped. `scripts/ether-check.sh --pin <tag>` adds a
release's lines there. The `ether-watch` workflow opens an
`ether-release` issue for each new stable Ether release (betas are not followed), with the check's result and what to do to adopt
it, and a draft `ether/<tag>` pull request closing it, whose first commit pins the release's SHA-256 and
moves `.github/ether-latest` to it, and which Claude Code works through with Ether's
source and its changes since the supported release (`@claude` in the maintainer's comment starts it
again). Claude Code marks it ready once the checks pass; installing on the test
Ether, playing a Scene and merging stay a person's. `.github/ether-release` and `minEther` rise only
when the plugin starts to use something a newer Ether brings, with a CHANGELOG line naming the Ether
now needed; an older Ether then refuses the install.

## Stash and StashFlow versions

The adapter answers as the Stash release in `.github/stash-release` (its schema is
`src/stash/schema.generated.ts`) and is tested against what the StashFlow release in
`.github/stashflow-release` sends (`test/fixtures/stashflow-<tag>-contract.json`); a test keeps
the pins and those files in step. The `compat` workflow builds StashFlow from its source and drives
its own code against the adapter, and diffs the replies with a real Stash's (`compat/README.md`).
When `ether-watch` sees a newer StashFlow or Stash release, `compat` runs the same against it and opens a `client-release` pull request adopting new
ones (`compat/adopt.sh`), with `scripts/client-check.sh`'s account of what changed in each API: a
draft labelled `client-breaks` when something fails. Claude Code then works on its branch, fixing
what fails or looking for new fields worth answering, and comments with what it did; `@claude` in
the maintainer's comment starts it again (`.github/workflows/claude.yml`). Both need the Claude GitHub App
and the `CLAUDE_CODE_OAUTH_TOKEN` secret; without them the pull request waits for a person. GitHub holds a
pull request's own runs for the maintainer's approval when github-actions[bot] opened it, so the workflows
start `ci` (and `compat`) on such a branch themselves, on opening and after Claude Code works: the
held runs can be left as they are. A person
reviews and merges it either way.

## Compatibility

Before 1.0 the plugin kept no code for older Ethers or for data an older plugin wrote. From 1.0 on,
compatibility matters. One update is excepted: Ether refuses this version over 1.0 (#110), so moving from
1.0 is a reinstall, and no code reads 1.0's data. From the next release on:

- **Stored data:** an update must read what the version before it wrote (settings, stored data, the
  Catalogue's items), or move it on, without the Owner reinstalling or losing anything. A change to
  an item's shape says how existing items are rewritten; Ether refuses an update that removes a
  declared item field, so a field is retired (left empty), not deleted.
- **Settings:** a renamed or removed setting carries the Owner's value over, or falls back to its
  default with a CHANGELOG line saying so.
- **Ether:** raising `minEther` is a change Owners see: it gets a CHANGELOG line naming the Ether
  release now needed.
- **Clients:** what StashFlow and Kodi read keeps working; a reply that changes shape is checked
  against the client's source first.

## Versions and releases (maintainers)

The manifest's `version` is the only version number; Ether replaces an installed plugin only with a
higher one. To release, from the main checkout:

```bash
scripts/release.sh <version> --dry-run   # each step it would take, and nothing done
scripts/release.sh <version>
```

It refuses a version that is not above the manifest's, a checkout with uncommitted changes, and a
CHANGELOG.md with nothing under "Unreleased". Then:

1. The release commit, on a `release-<version>` branch: `version` in `manifest.json`, and the
   "Unreleased" notes in CHANGELOG.md moved under `## [<version>] - <date>`.
2. It lands as any change does (`scripts/land-branch.sh`: a pull request, CI).
3. main is tagged `v<version>` and the tag pushed. A release tag cannot be moved or pushed again:
   after this step a mistake is fixed by the next version.
4. The tag starts the release workflow, which the script watches. It checks the tag against the
   manifest and that its commit is on main, runs the gate and Ether's install check, and publishes
   the `.etherpkg` with its SHA-256 and a provenance attestation: as a draft first, so a run that
   fails can be run again. The release's text is the version's CHANGELOG section and "Requires
   Ether `<.github/ether-release>` or later".

A run that stops part-way is taken up by running the script again. `gh workflow run release.yml` is
the workflow's dry run: every step but the release itself (with `-f attest=true`, the attestation
too, whose entry in the public transparency log stays). While the repository is private the
workflow leaves a tag alone, and the script packs, checks and publishes from the machine it runs on.
