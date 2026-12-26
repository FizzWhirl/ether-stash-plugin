# StashFlow compatibility and Stash parity

Three checks, run by `.github/workflows/compat.yml`:

| Check | What runs | Fails when |
| --- | --- | --- |
| StashFlow against the adapter | StashFlow's own repositories, generated models and mapping code (`stashflow/adapter_compat_test.dart`, dropped into its `test/`), with Bearer auth as StashFlow sends Ether's token | a call throws, or a reply does not become StashFlow's entities |
| StashFlow against Stash | the same test against a real Stash, seeded by [stash-test-server](https://github.com/Alchemist-Aloha/stash-test-server), with its API key | the test itself no longer holds for a real Stash |
| Stash parity | `parity.ts` on both runs' recorded replies (`record.ts`) | a reply has a shape Stash's does not, and the difference is not in `stash-parity-baseline.txt` |

The adapter is `serve-adapter.ts`: the real request handler on a memory host with a small
Catalogue (a recorded StashDB page, StashDB faked from it), standing where Ether's frontend adapter
does. No StashFlow code is kept here: CI checks it out at the pinned tag (StashFlow is GPL-3; this
repository is MIT).

On a pull request that touches the adapter, StashFlow and Stash run at the pins
(`.github/stashflow-release`, `.github/stash-release`). When
`ether-watch.yml`'s daily look finds a newer release, they run at their latest release, and releases newer than the pins get a `client-release` pull request adopting them
(`adopt.sh`: `scripts/client-check.sh <client> <tag> --adopt`, `STASH_VERSION`, `dist/`), a draft
labelled `client-breaks` when something fails. Claude Code then works on its branch with the report
and both recordings (CONTRIBUTING.md, "Stash and StashFlow versions").

Stash's recorded replies are kept in the Actions cache, keyed by both pins and the files that make
them (`stashflow/`, `record.*`, `run-stashflow.sh`, the stash-test-server pin), so a real Stash is seeded (most
of a run's minutes) only for a new key. `ether-watch.yml` starts a run once a day only when a
release is new and no `client/` pull request adopts it yet, or main has no recording for the pins.

`record.ts` keeps each request's query, so a fix can be checked without Flutter: `replay.ts` sends
StashFlow's recorded calls to the adapter again, and `parity.ts` diffs the replies with Stash's.

The same checks run on your machine with `compat/local.sh` (it needs Flutter): it builds StashFlow
at the pin under `.tmp/clients/`, drives it against the adapter and diffs the shapes with Stash's
recording for the same key (`reference-key.sh`), taken from a compat run's `compat-recordings`
artifact (its `reference-key.txt`). When no run has recorded that key yet,
`gh workflow run compat.yml` on main seeds one. While the repository is private, GitHub skips this
workflow on the Owner's own pull requests, to spend no Actions minutes, and
`scripts/land-branch.sh` runs `compat/local.sh` instead (through `scripts/local-ci.sh`); on a public
repository the workflow runs on every pull request.

By hand (Flutter, and StashFlow built: `flutter pub get`, `dart run build_runner build`):

```bash
compat/serve.sh
```

```bash
compat/record.sh 8795 http://127.0.0.1:8790/stash compat/adapter.jsonl
```

```bash
STASH_SECRET=compat compat/run-stashflow.sh <StashFlow checkout> http://127.0.0.1:8795 bearer
```

The parity baseline lists the known differences, one per line, exactly as `parity.ts` prints them
(`--update` rewrites it). A line it reports as gone comes out of the baseline; a new one is either
fixed in the adapter or, when the plugin has nothing behind the field (Images, galleries, files on
disk), added with the reason in the commit.
