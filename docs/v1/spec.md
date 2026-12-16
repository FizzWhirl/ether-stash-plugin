# Spec: v1, the first release

Labels: `spec` (GitHub issue #3); tickets are its sub-issues
Sources: the Owner's decisions of 2026-12-08 (this session, one question at a time); `docs/plan.md`
§2 "Ether version" and "The release step for the (old) fields"; the shared release set-up in the
`ether-plugins` skill's `releasing.md`. `docs/plan.md` and the Ether reviews cited here stay in the
private history, as `.scratch/` does.

## Problem Statement

Until v1 the add-on keeps no compatibility: each build may discard stored data, settings and item
fields, and live is rebuilt when it must be (plan D15). From v1 on, stored data, settings, item
fields and StashFlow behaviour must not break without a migration, and the Ether release v1 ships
against stays supported. So everything that discards data has to land before v1, in one fresh
install, and the repository has to go public in a state that can be maintained.

## What v1 contains (decided 2026-12-08)

1. **The new id.** `community.fizzwhirl.stash-bridge` becomes `community.fizzwhirl.stash-apps`;
   packages become `stash-apps-<version>.etherpkg`. The name is already "Adult scene apps (Stash)".
   A new id installs as a new add-on: this is the one fresh install, and the night's rebuild.
2. **The fields dropped at the first release** (`docs/plan.md`, "The fields to drop at the first
   release"): the seven "(old)" Scene fields, Every age known (`agesAll`), and the six Performer
   fields declared twice.
3. **Age known (`ageKnown`) dropped too.** Its three readers move to the per-gender numbers first:
   the Performer age filter's "is empty" and "is set", the age sort, and the Scene counts. Then the
   field is no longer written or declared. *As built (#11, 2026-12-09):* they read the text
   `ages` instead (every age 0–120 left out, or any of them), which holds exactly the Featured
   Performers' known ages, so no answer changes; the per-gender numbers count every credited
   Performer and would have.
4. **Pack-favourites ticket 09:** the temporary catch-up is removed
   (`.scratch/pack-favourites-match/issues/09-remove-catch-up.md`).
5. **Local-library ticket 31:** the two fold tests that fail now and then under load are made
   reliable, since CI is the gate (`.scratch/local-library/issues/31-*.md`).
6. **No code for older Ethers or older add-on data** is left (plan D15), found by a read of the
   whole tree for such branches.
7. **The supported Ether** is written in `.github/ether-release`: the release live runs when v1 is
   cut, and **v0.3.33 or later**, because item 8 needs it. Live moves to it before the release
   candidate. The README's Ether version matches it. *As of 2026-12-10:* v0.3.35
   (`docs/ether-0334/review.md`).
8. **StashDB as a card on Ether's Settings › Integrations** (decided 2026-12-08;
   `docs/research/ether-integrations.md`, step 1): a `catalog` integration on Scenes, key `stashdb`,
   `requiredFields: ["stashdbApiKey"]`, a test route under `/ether/v1/setup/`, and the StashDB logo.
   The add-on publishes `integration.stashdb.status` (count, last sync, health) at the end of each
   sync, and stops syncing while `integration.stashdb.enabled` is off. The settings lose the
   "Connect to StashDB" tab; the Set up checklist's step 1, the Test sentences, the user guide and
   the README point to the card. The add-on's own Test and Status page keep explaining failures,
   which the card can't.

## Not in v1

- The plan's §9 question to StashDB's maintainers (many installs each pulling about 755 pages,
  about 4.2 GB; a shared export?): not asked (Owner, 2026-12-09).

- Release-codes tickets 01 and 02: stay closed, not built (Owner, 2026-12-04; confirmed
  2026-12-08). Neither changes stored data, so either can come after v1 without a migration.
- The "Internal: …" field labels keep their wording: the fields are hidden from Rules, so the wording
  is barely seen.
- Fewest-first count sorts: nothing to do, built 2026-12-01 (`a77c59b`).
- Catalogues per library (`library.catalogueField`, step 2 of the integrations research): not in v1
  (2026-12-08). It would need an indexed field on every Scene, and its browse cost is untimed.
  After v1 it costs a rewrite night and a migration.

## How the items land (2026-12-09)

Ether refuses an update that removes a declared item field, so items 1–3's removals reach live
only as the new id's fresh install. They are built on a feature branch, `v1-fresh`
(`scripts/branch-worktree.sh --from v1-fresh`, landed with `--into v1-fresh`), kept apart from
main until the release candidate; live installs from main meanwhile. What changes no declared
field (Age known's readers, items 4–6, item 8) lands on main.

## Before the release

- **Quality:** `/code-review $(~/.ether-test/bin/live-commit)` over everything since live's
  commit; CI green on Node 22 and 24 on several runs; `ether-watch` run once by hand. *Done
  2026-12-10:* the review at `d5aa614` and its fixes; the last 40 CI runs green; `ether-watch` run
  by hand, which opened #46 (Ether v0.3.35).
- **Kodi:** tested in Kodi itself, or the README and user guide say it is checked against the Kodi
  add-on's source only.
- **Docs:** `docs/plan.md` §9 corrected (the TPB 4K Porn hints are on by default); a CHANGELOG
  `[1.0.0]` section; the user guide read against what v1 does; the compatibility rule ("from v1 on,
  it matters") stated in CONTRIBUTING.md. *Done 2026-12-10:* §9, the user guide and CONTRIBUTING;
  the `[1.0.0]` section is written at the tag.

## The release

1. **Release candidate in the private repository:** tag `v1.0.0-rc.1`; the release workflow builds
   the package as a pre-release. Install that package on live (a new id: a fresh install and a
   night's build), put the settings, the StashDB key and the grants back, and run the live checks:
   the Set up checklist, a sync, Play from StashFlow (Direct and a chosen stream), Packs, Kodi, the
   Owner's own files, Rules, Diagnostics. A few days' use; `rc.2` and on for fixes.
   *As built (#210, 2026-12-16):* a release is `scripts/release.sh <version>`. While the repository
   is private the workflow leaves a tag alone and the script publishes from the Owner's machine
   (Actions minutes ran out on 2026-12-14; rc.9 to rc.20 were published by hand); on a public
   repository the tag starts the workflow, in two jobs: the one that builds and checks holds no
   write token, the one that signs and publishes runs nothing of the build.
2. **The public cut** (`releasing.md`, "Repository settings and going public"; the day's checklist,
   each command in order and what cannot be undone, is [`cut-day.md`](cut-day.md)): the history and
   tree audit; the third-party fixtures kept only where a test reads them (Owner, 2026-12-15; the
   one no test read was removed by #139); the tree audit done 2026-12-16 (two real torrent
   hashes in test data made up, #193; nothing else found); the public commit leaves out `.scratch/`,
   the tickets from before 2026-12-09 (Owner, 2026-12-16): they stay in the private history, and the
   docs' "Tickets: `.scratch/…`" lines then say so; the private repository renamed `ether-stash-plugin-history`; a new public
   `FizzWhirl/ether-stash-plugin` from one commit of the final tree; tag `v1.0.0` there; branch
   protection requiring `ci`, private vulnerability reporting and Dependabot alerts turned on;
   `gh attestation verify` and the README's install steps tried from a clean machine.
3. **After:** `CLAUDE.md`, `CODING_STANDARDS.md` (done before the cut) and the "latest Ether only" memory say compatibility
   now matters; `ether-watch` issues mean adopting a new Ether without dropping the supported one.
