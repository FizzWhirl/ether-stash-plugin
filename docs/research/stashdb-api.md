# StashDB's API, measured

Measured on 2026-11-19 against stashdb.org with a READ-role API key. Live StashDB runs
stash-box **v0.10.3** (build `5eb3551`, 2026-08-14); source read at stash-box `main`
`96fb033` (2026-11-01). Trimmed real responses are in `test/fixtures/stashdb-2026-11-19/`.
The schema at that commit is kept whole in `docs/research/stashbox-schema.graphql`: read it before
writing a query (`child_studios` exists and is deprecated for `sub_studios`).

## What the client relies on

| Fact | Measured | Consequence |
|---|---|---|
| Auth is an `ApiKey` header | Works with a READ key | Secret setting |
| A wrong key | HTTP 401, empty body | `key_rejected` |
| No key | HTTP 200, GraphQL error `not authorized` | `key_rejected` |
| No rate-limit headers | None on any response | Back off on 429/5xx only |
| `queryScenes` total | 1,130,426 Scenes (1,128,986 on 2026-11-18) | |
| 100 Scenes, `UPDATED_AT` DESC | 0.9–2.1 s, ~190–250 KB, page 1 and page 11,304 alike | Deep offsets are not slower |
| Bigger pages | 500: 1.1–2.3 s, 1.2 MiB · 1,000: 1.0–1.1 s, 2.1 MiB · 2,000: 1.1–1.6 s, 4.2 MiB · 5,000: 2.0 s, 10.9 MiB · 10,000: 4.0 s, 21.8 MiB | v0.10.3 has no cap; ~2.2–2.6 KB per Scene |
| stash-box `main` | Caps `per_page` at 100, silently (`MaxPerPage`) | The walk detects a short page that isn't the end |
| Deleted Scenes in `queryScenes` | Never (`scenes.deleted = false`, `internal/service/scene/query.go`) | Deletions come from DESTROY edits |
| `findScene(id)` on a deleted Scene | Returns it with `deleted: true` | Spot checks work |
| `findScenes(ids)` | Absent on v0.10.3 | One id per call |

**The ceiling is Ether's, not StashDB's.** A hosted plugin's `http.fetch` refuses a body over
10 MiB (`MaxFetchBytes` = `wasm.MaxFetchBodyBytes`, `internal/plugins/host.go:351`, v0.3.15),
fixed: it ignores the manifest's granted `fetchBytes`, which `fetchToCache` and archive reads do
honour. That allows ~4,000 Scenes; we asked for **2,000** (4.2 MiB, over 2× headroom) on a full
import and 500 on an incremental one, and halve on a `too_large` refusal. Since 2026-11-20 the
query also asks for each Performer's images (no way to ask for just one; 8.9 on average), which
takes 500 Scenes from 1.35 MiB to 2.0 MiB. Pages of 2,000 then measured 6.15, 8.44, 7.32, 7.14,
7.35 and 6.23 MiB across the catalogue (updates from 2026 back to 2020; 3.2–4.3 KiB per Scene), so
a full import now asks for **1,500** (at most ~6.3 MiB).

**Full import time** (at 2,000 per page, before portraits): 566 pages. Three live pages averaged ~2.3 s, so about
**22 minutes** of fetching, one request at a time (100 per page would be ~4.7 hours).
Publishing into Ether, not fetching, is the bottleneck ([ether#607](https://github.com/braedonsaunders/ether/issues/607)).

## How StashDB changes

| Stream | Applied, all time | Recent rate |
|---|---|---|
| Scene updates (`updated`) | – | ~235 in 6 hours; page 50 of `UPDATED_AT` DESC reached back 4 days (~1,250/day) |
| New Scenes (`created`) | – | ~100 in 8 hours |
| Scene DESTROY | 7,666 | ~100 in the month to 2026-11-19 |
| **Scene MERGE** | **0** (7 ever submitted, none accepted) | – |
| Performer MERGE | 12,642 | 31 in 6 hours |
| Performer DESTROY | 1,985 | |
| Tag MERGE | 1,208 | |
| Tag DESTROY | 897 | |
| Studio MERGE | 6 | |
| Studio DESTROY | 584 | |

So **Scene Merges do not happen on StashDB**: Watch history only ever needs to follow a
deleted Scene, never a merged one. Performer merges are frequent.

## Merges and renames do not touch the Scenes they affect

For the three latest Tag merges, three Studio merges and three Performer merges, the surviving
entity's Scenes all had `updated` **older** than the merge (e.g. a Tag merge on 2026-09-24 whose
3,401 Scenes go back to 2020). Renames behave the same: of 9 recent renames (3 Tag, 3 Studio,
3 Performer), 8 left every affected Scene's `updated` older than the rename. A merge or rename
rewrites the join rows or the entity, not the Scene.

| MODIFY edits | Applied, all time | Recent rate | Of which renames |
|---|---|---|---|
| Performer | 142,240 | ~100/day | ~1 in 75 (name or disambiguation) |
| Studio | 13,626 | ~8/day | ~1 in 11 (name or parent) |
| Tag | 5,311 | ~0.6/day | ~1 in 14 |

So the sync walks MERGE edits and MODIFY edits per type as well, and for each merge or each
MODIFY that changes a field a Scene shows (`details.name`, a Performer's `disambiguation`, a
Studio's `parent`), it **re-fetches the target's Scenes** with `queryScenes` narrowed by
`tags`/`performers` `INCLUDES` or by `parentStudio` (the Studio and its child Studios). StashDB
cannot filter edits by what they changed, so all MODIFY edits are read and filtered here.

`tags` and `performers` take many ids, so re-fetches are batched up to 100 targets a walk;
`parentStudio` takes one.

**Measured over the 7 days to 2026-11-19:** 14 Scene deletions, 196 Performer moves, and
re-fetches for 220 targets (193 merged Performers, 21 renamed Performers, 6 renamed Studios),
covering 6,061 Scenes. One at a time that was 221 requests and 75 s; batched, **11 requests and
7 s**. The edit streams themselves took 8 pages.

## Offset paging during a walk

Pages are offsets over a live table. Walking `UPDATED_AT` newest first:

- A Scene updated mid-walk jumps to page 1, behind the walk. One later Scene is seen twice, and
  the moved Scene is fetched by the next sync, since its new `updated` is after this walk's
  newest timestamp. Tested in `test/stashdb.test.ts`.
- A Scene deleted mid-walk shifts later pages up, so one Scene is skipped. At ~3 deletions a day
  and a 22-minute import, a skip is rare. The import compares its total
  with `count`, and a periodic full pass repairs it.
