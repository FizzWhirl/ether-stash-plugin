# Tickets log

What each ticket built, the seams to reuse, decisions, and anything left for later
(`docs/agents/implementer.md`). The log of the work before v1.0.0 is in the private history.

## #6 ThePornDB 02: ThePornDB key and a paced ThePornDB client (2026-12-18)

- **Built:** `src/theporndb/client.ts` (`createThePornDB`: REST, Bearer, `User-Agent` "Ether add-on
  (stash-apps)", `check` (`/auth/user`), `scenesOn(kind, date, page)` 25 a page and never past page
  400, `changes(type, from, page)`, `get(path, query)` with null for a 404; `Tpdb*` record types);
  `src/theporndb/key.ts` (secret `theporndbApiKey`, `readThePornDBKey`, `thePornDBFor(host, key)`,
  the card's Test connection, the Test button's note); `src/testing/fake-theporndb.ts`
  (`FakeThePornDB`, an HTTP-level fake on an injected clock: 422 past 25 a page, empty past 10,000,
  429 past 25 requests a minute or with `refuseAll`, `/changes`, hash and by-id lookups).
- **Seams to reuse:** `thePornDBFor(host, key)` for every caller; catch `ThePornDBError` with
  failure `paced` / `cooling_down` and return `continueInMs: error.retryInMs` (no timers in the guest).
  The fake's `received` / `receivedAt` show what was asked and when.
- **Decisions:** pace and cooldown share one KV value (`theporndb/pace`): one request every 3 s from
  the whole pool; a 429 cools down 60 s, doubling to an hour, reset by a success. No compare-and-set
  in KV, so two instances can share a slot. 401 is a rejected token; 403 and 5xx unreachable.
- **Manifest (permanent):** network `api.theporndb.net`, `cdn.theporndb.net`, `thumb.theporndb.net`;
  secret `theporndbApiKey`; integration card `theporndb` (catalog, scene, no logo, no status key
  written yet, `integration.theporndb.enabled` not read yet: the sync tickets should honour it).
## #5 ThePornDB 01: a Catalogue source seam (2026-12-18)

Built: `CatalogueSource` (`src/catalogue/source.ts`) with StashDB's adapter `stashdbSource`
(`src/stashdb/source.ts`). The feed (`sceneOfRelease`, TPB's ids), the day's other Scenes, Favourites'
Pack matching (`studioScenes`/`performerScenes`), Recheck and prepared-ahead reads, Local files
(identify, fingerprints, restore, moves, leaving, Ignored, deleted, parts) and a sync's changed
Scenes (`changesSince`) ask the interface; directory lists, names, phrases, edits, trending and the
import scope stay on the StashDB client. Ids: `sourceOfId`, `isThePornDbId`, `thePornDbId`,
`THEPORNDB_PREFIX` (`scene-id.ts`); `isSceneId` takes `tpdb-`; `stash_ids` and the StashDB ID
filter read the source from the id (`src/stash/stash-ids.ts`, `THEPORNDB_URL`); FindPerformer,
FindStudio and FindTag answer null for a `tpdb-` id without asking StashDB; the Tag id map keeps
StashDB ids only; a ThePornDB Scene's watch history is grouped by its UUID's first digit.

Seams to reuse: `catalogueSourceCases` (the ThePornDB adapter's test calls it with its fake built
from `SOURCE_WORLD`); call sites wrap their StashDB client with `stashdbSource(db)`, so #7 replaces
that with a choice by id or by install. Left for later: `performersNamed`'s per-run cache in the feed
is keyed by name alone (one source); `stash_id_endpoint` IS_NULL/NOT_NULL at ThePornDB's endpoint and
the Local-Scene facet do not tell ThePornDB Scenes apart yet; `wouldAsk` (`asked.ts`) and
`notEditable` (`local/edit.ts`) treat only StashDB ids as Catalogue Scenes; personal mutations on a
Performer, Studio or Tag take StashDB ids only. No kind item field or manifest permission added.
