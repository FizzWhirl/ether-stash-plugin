---
status: accepted; ether#607 and ether#608 verified fixed on Ether main, released in v0.3.16 (decided 2026-11-19, verified 2026-11-20)
---

# The whole of StashDB is published into Ether's item store

Every StashDB Scene (1,128,986 on 2026-11-18) becomes an Ether item, so browsing and filtering
in Ether's console covers the entire Catalogue, the way Ether treats TMDB for movies. A Scene
does not have to be Available to be published.

**The fallback below is triggered by any of:** opening a filter list ≥ 1 s, a filtered browse
page ≥ 500 ms, or a first full publish ≥ 6 h. If Ether's own movie library also misses these on
the same machine, the hardware is the bottleneck, and the thresholds are revisited rather than
this decision.

## Phase 0 result (2026-11-19): two thresholds failed, both from Ether bugs

Measured with the synthetic-items plugin (`bench/synthetic-items`) on one Mac. The publish ran on the
official v0.3.14 build (its cause is unchanged in v0.3.15's source). The filters and browse pages
were timed on the official v0.3.15 build, on the same data:

| Measure | Result | Threshold | Cause |
|---|---|---|---|
| First full publish | **~2.4 items/s**: 119,000 items in ~12 h (315–465 s per 1,000-item batch, slowing as the store grows). 1.13M would take days | ≥ 6 h: **fail** | Every upsert first pages through up to 50,000 existing items for its undo record. [ether#607](https://github.com/braedonsaunders/ether/issues/607), still present in v0.3.15 |
| Filter lists at 119,000 items (v0.3.15) | tags **2,340 ms**, performers **1,089 ms**, studio 427 ms | ≥ 1 s: **fail** (at ~10% of full size) | Each open aggregates every value row of the field with a join (2.38M tag rows at 119,000 items, about 22M at full size). [ether#608](https://github.com/braedonsaunders/ether/issues/608) |
| Filtered browse pages at 119,000 items (v0.3.15) | 2–397 ms | ≥ 500 ms: pass, but the common-value pages (247–397 ms) grow with size | — |
| Hardware check: Movies library, 24,243 titles, same instance | every filter list 1–7 ms | — | The machine is not the limit (a different code path, so not like-for-like) |

So the trigger fired, but both failures are Ether defects with a filed fix, not limits of the
design. **Decided 2026-11-19: keep the whole Catalogue in Ether and wait for #607 and #608**
rather than apply the fallback. When an Ether release fixes either one, re-run
`bench/synthetic-items` against it. If both thresholds then pass, this ADR stands as written. If
they still fail, the subset fallback below applies.

**2026-11-20:** the maintainer reports both fixed for v0.3.16. #607: the snapshot looks up only
the batch's ids (`KindItemsByID`). #608: a per-library value-count table
(`plugin_item_field_tally`), kept in the write transaction, with a covering index, so a filter
list reads at most `limit` rows.

**Verified 2026-11-20 on Ether `main` (`658f75d`, unreleased v0.3.16)**, built from source on
the Phase 0 machine, on a copy of the Phase 0 data (119,000 synthetic items):

| Measure | v0.3.15 | `main` | Threshold |
|---|---|---|---|
| Filter list, tags / performers, 119,000 synthetic items (#608) | 2,340 / 1,089 ms | **1 / 2 ms** | 1 s |
| Every filter list and browse page, synthetic library | 2 failures | all pass | |
| Import of real Scenes from 20,000 to 120,000 (#607) | not measured | **100,000 in 35 min**: ~6 s per 1,000-item write at 120,000, flat | |
| Filters and browse at 120,000 Scenes | | all pass; worst is a Tag on most Scenes, 205 ms | 500 ms |
| Search "water" (#621) | 19 s at 20,000 | **19 ms** at 120,000 | 500 ms |

`snapshotKindItems` no longer appears in a CPU profile of the import. Two things to know:

- **Writes slowed for a while as the library grew, then recovered.** From about 40,000 to 80,000
  Scenes each write held the database for 20–40 s, because the statistics were stale (the #621
  pattern, now in the write path). Ether's new statistics refresh fires when a library reaches 4×
  its last analysed size; its first try failed on the lock our writes held, it ran a minute later,
  and writes fell back to ~6 s per 1,000.
- **What a write spends its time on now is the field index**: ~16 rows per Scene in
  `plugin_item_fields`, each updating the table and four indexes. Two of those indexes
  (`lookup_int`, `lookup_real`) get an entry for every text row although only 4% of rows hold a
  number and none a decimal; partial indexes would skip them. Not filed.

At ~78 Scenes/s including StashDB and the 1 s pauses, the whole Catalogue would take about
**4 hours**, inside the 6-hour threshold, but that is an extrapolation from 120,000. Re-check the
common-Tag browse page at full size: it grows with the number of matching Scenes.

So both thresholds now pass and this ADR stands as written, from v0.3.16 on. The subset
fallback below is kept only as an option considered: the add-on supports Ether from its
manifest's `minEther` on, so nothing is kept for an owner on an older Ether.

## Consequences

- **The item cap is no longer a constraint.** Since v0.3.15 (#582) the per-plugin cap is an owner
  setting with no upper ceiling, and the console shows each plugin's items against it. The
  default of 2,000,000 still holds 1.13M Scenes.
- The first publish is at least 1,130 writes (`MaxKindUpsertItems = 1000`), run as a
  background job.

## Considered options

- **Exclude unwanted Tags or Studios at import.** Rejected for now: excluded Scenes become
  unfindable, where Ether's library Rules only hide.
- **Keep the full Catalogue in the add-on's own index, and publish only a working subset into
  Ether.** The fallback. Extrapolating linearly from the measurements above, a subset of
  roughly 40,000 items or fewer keeps the tags filter list under 1 s (2.3 s at 119,000) and the
  first publish under 6 h (about 3.5 h at ~300 s per batch) on v0.3.15. That is an estimate,
  not a measurement.
