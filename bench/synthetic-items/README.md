# Synthetic items: Phase 0 step 3

A throwaway Ether plugin that publishes **1,128,986 synthetic items** (StashDB's scene count on
2026-11-18), plus a script that times Ether's filter lists and browse pages against
[ADR-0003](../../docs/adr/0003-whole-stashdb-in-ether.md)'s thresholds:

| Measure | Fallback triggers at |
|---|---|
| Opening a filter list | ≥ 1 s (median of 5) |
| A filtered browse page | ≥ 500 ms (median of 5) |
| First full publish | ≥ 6 h |

**Run it on a separate Ether instance**, never on your real one: it writes over a million items
and one plugin's worth of database growth. **Watch disk space:** this Mac had 18 GiB free when the
test instance was set up, and the database for 1.13M items is likely several GiB.

## What it publishes

One kind, `scene`, with the fields the real add-on will declare (plan §4.3): `studio`,
`performers` (list), `tags` (list), `available`, `hinted` (all indexed) and `duration`, plus a
title, a 400-character summary, a year and one poster URL. Values are generated
deterministically from the item number and are skewed: a few studios, performers and tags are
very common, and most are rare, as in real catalogues.

The vocabulary sizes are **estimates**, and are settings:

| Setting | Default |
|---|---|
| Items | 1,128,986 |
| Distinct studios | 15,000 |
| Distinct performers | 120,000 |
| Distinct tags | 2,500 |
| Tags per item | 5–35 |
| Performers per item | 1–4 |

## Steps

1. **A separate Ether v0.3.14 is already running** (set up 2026-11-19): the official release
   binary `ether-darwin-universal` (SHA-256 verified against the release), on
   `http://localhost:32520/ether/`, with its data in `/private/tmp/ether-bench` (port set in its
   `config.json`, bound to localhost). Restart it with
   `/private/tmp/ether-bench/bin/ether-darwin-universal -data-dir /private/tmp/ether-bench`.
   **Finish its first-run setup** in the browser, which creates the owner account.
   Another local Ether at `/tmp/ether-bin-v0.3.14` (port 32420) is a *modified* source build
   (`vcs.modified=true`), so it is not used for measurements.
2. **Install the plugin package.** Build it with
   `cd bench/synthetic-items && zip -X synthetic-items.etherpkg manifest.json plugin.js settings.schema.json`
   (a `.etherpkg` is a zip with `manifest.json` at its root; `internal/plugins/install.go`,
   `readPkg`), then upload it in the console's plugin install screen. Approve its runtime grant
   (256 MiB, 12 h).
3. **Open the plugin's page "Synthetic items" and press _Publish all items_.** Ether runs it as a
   job with progress in the plugin drawer. Each call works for 4 minutes and hands back. The page
   shows items published, the rate, **active and wall-clock time**, and the mean time per
   1,000-item batch for every 50,000 items, which shows whether writes slow down as the store
   grows. **Wall-clock time to the end is the publish measurement.**
4. **Time the library** from any machine that can reach the test instance:

   ```bash
   ETHER_URL=http://<test-ether-host>:<port> ETHER_TOKEN=<owner token> node bench/synthetic-items/time-library.mjs --out bench/synthetic-items/results-synthetic.json
   ```

   The owner token is the `Authorization: Bearer …` value the console sends: in the browser's
   developer tools, open any `/ether/api/` request on the test instance and copy it.

5. **Time your movie library the same way, as the hardware check.** On your real Ether, find its
   library id from the console's URL and pick fields it has:

   ```bash
   ETHER_URL=http://<real-ether-host>:<port> ETHER_TOKEN=<owner token> node bench/synthetic-items/time-library.mjs --library <id> --facets genre,year,studio --out bench/synthetic-items/results-movies.json
   ```

   If the movie library also misses the thresholds, the machine is the bottleneck, and
   ADR-0003 says the thresholds are revisited rather than the decision.

6. **Clean up:** _Delete all items_ on the page, then uninstall the plugin or remove the test
   instance.

The script prints each request's median and max, marks anything over its threshold `FAIL`, and
exits non-zero if anything failed.

## Testing the plugin itself

```bash
node --test bench/synthetic-items/plugin.test.mjs
```

The plugin runs in a fresh context with a fake `ether` host that applies Ether's per-item checks
(`CheckKindItem`) and the 1,000-item batch limit. The manifest validates against Ether v0.3.14's
`schemas/plugin-manifest.v1.json`.

## What this does not cover

- **Not installed on a real Ether yet.** Install-time checks such as the console's page validator
  and string-key rules may still find something, as they did for the RomM plugin.
- **The vocabulary sizes are guesses.** If StashDB's real counts differ a lot (especially tags
  per scene), re-run with the real numbers before trusting a borderline result.
- **v0.3.15 changes catalogue sync limits** (`c71f4548b`), so the publish time is measured
  again on v0.3.15 (plan §1).
