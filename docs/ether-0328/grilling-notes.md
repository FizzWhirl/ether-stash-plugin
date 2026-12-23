# Ether v0.3.28: verified facts

No grilling session: the Owner asked for the spec straight from the check of the fixes
(2026-12-01). These are the facts it rests on, read in Ether's source at v0.3.28 (`9e06f652a`)
or on live that day.

## Live

- Live runs v0.3.28 (`9e06f652a`) since 2026-12-01, 08:55 NZ, in `~/.ether-test/live`. The add-on
  is `6ebafaa`; all 1,525 tests pass with `ETHER_BIN` on v0.3.28.
- v0.3.28 serves an add-on page only by POST (commit 1e3ee7f87); a GET falls through to the
  plugin list. Ether's console already posts; `live-page` was changed to match.
- The add-on's stored grants on live hold only `folders`: no stale operator-host approval (#975).
- Background jobs keep 16 runs in memory, lost on restart.

## Kind updates (`internal/pluginitems/store.go`, `internal/plugins/manifest_kinds.go`)

- An update re-indexes every item when the kind's `fields` or `browse.searchFields` differ,
  compared as JSON with only each field's `rules` blanked (`indexShapeChanged`). A field's
  `label`, `fact`, `values` or `enum` change therefore rewrites every item, though the comment
  above it says labels must not. `rules` and `browse.sorts` do not.
- An update is refused when a field is removed, changes type, loses its index or loses an enum
  value. Removal is still refused in v0.3.28.

## #948, field sorts (56c3989f7, `docs/plugin-kinds.md`)

- `browse.sorts` takes `"field:<key>"` for an indexed `int`, `float`, `date` or `duration` field.
- `kinds.browse` with `sort: "field:<key>"` is ascending; `desc: true` or `:desc` descending; an
  explicit suffix wins over `desc`.
- Ties by item ref in the same direction; items without a value last either way (by title, then
  ref); a stored 0 sorts as a number; `empty: {k: false}` returns only items with a value.
- `nextCursor` back with the same sort, direction and filters; `total: "cheap"` (default) or
  `"none"`. A text search orders by relevance.
- A sort not declared answers `validation`: "must name a field sort declared in browse.sorts"
  (`host_kinds.go`). So no live timing is possible before the sorts are declared and installed.

## #976, `rules: false` (8bf4842d0)

- Hides a field from new Rules conditions and from library facet pickers. Existing Rules, stored
  values and indexed lookups through `kinds.browse` keep working.

## #974, job labels (093fc8ad1)

- A `{job}` reply (from a job route, a pending resolve or a match) may carry `label`: plain text
  or `$t:key`, at most 1,024 UTF-8 bytes (longer is ignored); missing or unresolved falls back to
  the route.
- At 16 snapshots, older finished runs of a repeated route are evicted first, then the oldest
  finished one; running jobs are kept.

## #926, Usenet running time (`sources.resolve`, v0.3.28 release notes)

- `usenet_check` takes `probe: true`: after the articles pass, Ether reads the file's duration,
  resolution, container and size. It shares the background verification budget; a missing probe
  leaves the passing check standing.
- Read at 9e06f652a (`ResolveSourcesWithResult`, `internal/plugins/host_kinds.go`, and
  `checkUsenetCandidate`, `internal/plugins/adapters/kindresolver_usenet_check.go`): the probe runs
  inside the one `usenet_check` call, so it counts once against the 20 a minute (on-demand) or
  once against the daily candidate allowance (background), never twice; its NNTP reads (at most
  32 MiB) share the daily verification byte allowance, and it lengthens the call by up to 10 s.
  With `probe: true` the probe reads `candidate.fileIndex`, else the default playable file; a
  cached verdict with cached probe facts spends nothing. The add-on's `CheckLedger` counts a
  probed check as one.

## The add-on today (`6ebafaa`)

- Count sorts most first are read in buckets, one per count (`count-sort.ts`); fewest first is
  newest first. The age sort is read in buckets, one per age (`age-sort.ts`). Both are newest
  first beside an age asked of the Performers' numbers.
- Performer sorts use item columns (`performer-catalogue.ts`): no change needed. (Gone since, with the
  Performers library, 627df45: StashDB sorts Performers.)
- The check of a Release's running time before Play probes the Scene's first ready torrent only
  (`length-check.ts`).
- Job replies carry no label; nine job routes, the prepare job started from `resolve`.
