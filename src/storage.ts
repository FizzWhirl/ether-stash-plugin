// The plugin-storage budget (plan §8 Phase 4).
//
// Ether gives a plugin 50 MiB and 10,000 keys of kv in all, counting 256 bytes per key on top of
// each value (`internal/plugins/store.go` `KVQuotaBytes`, `KVQuotaKeys`, `KVKeyChargeBytes`, v0.3.16).
// A put past either limit fails with `plugins: storage quota exceeded` (`ErrQuotaExceeded`), and
// nothing is written. The plugin shares that space between:
//
// | Keys | What | Budget |
// |---|---|---|
// | `releases/<2 hex>` (256) | Releases per Scene | 32 MiB: at most `RELEASE_BUCKET_BYTES` each, oldest Scenes dropped first |
// | `images/<2 hex>` (256) | Image refs in the blob cache | 8 MiB: at most `IMAGE_BUCKET_BYTES` each, oldest dropped first |
// | `packs/tpb-catalogue` | The TPB addon's curated packs, read a day (`playback/pack-leads.ts`) | ~50 KB |
// | `pack-index/<hex>` (16) | Each listed pack in brief: title, videos, the days its files name, and its durable blob (`playback/pack-index.ts`) | 4 MiB: at most `PACK_INDEX_BUCKET_BYTES` each, the Packs used longest ago dropped first, with their blobs |
// | `pack-fav/state` | The favourites' pack job: when each favourite was last looked at, today's NZB listings (`playback/pack-favourites.ts`) | a few KB, at most 400 favourites |
// | `pack-fav/scenes/<n>` | The favourite being Matched: its Scenes as the in-pack rule reads them, a StashDB page a key (`playback/pack-matching.ts`) | ~15 KB a key, a key per 100 Scenes, deleted when the pass ends |
// | `pack-fav/matched/<favourite>` | The Packs and Scenes Matched for each favourite (`playback/pack-matching.ts`) | ~50 bytes a Pack, 12 bytes a Scene |
// | `pack-fav/files/<pack keptKey>` | Which Scene a favourite's Match gave each file of a Pack, and its score, for a wrong length's next file and Scenes gained later (`playback/pack-match-record.ts`) | ~50 bytes a Matched file (~65 inside an archive set), a key per Matched Pack |
// | `pack-fav/pending/<pack keptKey>` | A Match's changes to that record, decided but its Scenes not all written yet, and the favourite whose pass decided them, read with it (`playback/pack-match-record.ts`) | as above, deleted once the Scenes are written |
// | `pack-fav/checks` | Favourites' NZB Pack files waiting for their Usenet check, in the order they are asked (and extra versions held until their Scene leaves Available), and the UTC day Ether said its checks are spent (`playback/pack-checks.ts`) | at most 2,000 (~300 KB) |
// | `recheck/packs` | Scenes a favourite's Pack made Available, waiting for their first recheck (`playback/recheck.ts`) | at most 2,000 (~100 KB) |
// | `pack-search/<hex>` (16) | Pack searches' answers, kept a day (`playback/pack-search-cache.ts`) | 1 MiB: at most `PACK_SEARCH_BUCKET_BYTES` each, oldest dropped first |
// | `pack-runs/<scene id>` | A prepare job's pack search between its calls | a few KB each, deleted when the job ends |
// | `pack-ai/<hex>` (16) | The language model's answers per Scene and pack (`playback/pack-ai.ts`) | at most `MAX_ANSWERS_PER_BUCKET` each (~10 KB), oldest dropped first |
// | `prewarm/queue`, `prewarm/state`, `prewarm/items/<scene id>` | New Scenes from favourites and saved filters (and Groups') waiting to be prepared, or to be tried again (`playback/prewarm-queue.ts`) | at most 200 queued + 200 retrying items (~2–4 KB each), ~10 KB, skipped if storage is full |
// | `ai/calls` | Model calls in the last minute, shared by every caller (`model-ledger.ts`) | under 1 KB |
// | `watch/<viewer>/<hex>` (16 per Viewer), `favourites/<viewer>`, `presets/<viewer>` | Each Viewer's own | the rest, never dropped |
// | `catalogue/state` | The catalogue job | under 2 KB |
// | `theporndb/sync`, `theporndb/held` | ThePornDB's sync and its run's held ids; whether the Catalogue holds ThePornDB Scenes (`theporndb/sync.ts`, `keep.ts`) | under 8 KB |
// | `theporndb/pace`, `theporndb/pace-refused`, `theporndb/viewer-wait`, `theporndb/catalogue`, `theporndb/platforms`, `theporndb/window` | ThePornDB's pace and cooldown, when it last refused a request, and the one Viewer's request waiting on it (`client.ts`); the Status page's figures (`catalogue-counts.ts`); the clip platforms learnt (`keep.ts`); the window of new releases (`widening.ts`) | under 50 KB in all |
// | `theporndb/names/<studio, performer or tag>/<2 hex>` (768), `theporndb/n/<2 hex>` (256) | The names of ThePornDB's Studios, Performers and Tags kept (`names.ts`); ThePornDB's numeric ids by uuid (`source.ts` `kvIds`: looked up, or stored by a Viewer's request; 200 a key at most, the oldest dropped) | ~60 bytes a name or id; the ids at most ~3 MB |
// | `theporndb/names/tag-ids`, `theporndb/names/tag-ids/<hex>` (16) | ThePornDB's Tag ids by name, for the Tags of a Scene (`names.ts`), and the mark that every kept Tag name is in them | ~70 bytes a Tag |
// | `theporndb/pair/studio/<2 hex>` (256), `theporndb/pair/tags`, `theporndb/pair/tags/<hex>` (16) | Each ThePornDB Studio's StashDB Studios, asked again in a week (`studio-pairs.ts`); StashDB's Tag list by plain name, read a week (`tags.ts`) | ~100 bytes a Studio; ~400 KB the Tags |
// | `theporndb/solo/<hex>` (16), `theporndb/solo-reads` | Whether each parentless ThePornDB Studio the Recent days' walk kept is a single creator's own (rule B), kept 90 days (14 for one with under 4 Scenes); the Studios waiting to be read (`single-creator.ts`) | at most 300 Studios a key (~70 bytes each, ~340 KB in all), the oldest read dropped; at most 100 waiting (~5 KB) |
// | `theporndb/history/<studio or performer>/<uuid>` | A whole history wanted (a Favourite) and how far its walk is (`history.ts`) | ~200 bytes each; one per Favourite Studio or Performer, written only while a ThePornDB token is saved |
// | `theporndb/left-out/<merge, sync, history, window or index>` (5) | What ThePornDB (or StashDB, on a Studio's day) fails on every time while it answers for the rest: how often it was tried, when, and why (`theporndb/left-out.ts`) | ~400 bytes each, at most 100 left out a key; `merge` holds each Scene of the Studios StashDB fails on, at most 1,000 (~400 KB) |
// | `theporndb/index/state` | How far ThePornDB's part of the Scene index is, written each step (`theporndb/index-state.ts`) | under 20 KB |
// | `theporndb/index/sites/<0-63>`, `theporndb/index/above` | What each ThePornDB Studio is under, or that it is a creator's, but for creators' named after their platform; and the names of those above (`theporndb/index-studios.ts`) | about 750 KB; under 300 KB |
// | `theporndb/index/studios/<n>` (about 110), `theporndb/index/lists/<0 or 1>/<n>` (at most about 90) | ThePornDB's list of Studios while it is read, 1,000 a key; then the lists of the walk's round and of the next, 500 a key (`theporndb/index-walk.ts`) | under 5 MB, deleted once the lists are made; under 500 KB, deleted once the walk ends |
// | `theporndb/popular`, `theporndb/popular-next` | The 600 Performers with most Scenes in a Catalogue of ThePornDB alone, and a count under way (`theporndb/popular.ts`) | under 120 KB each |
// | `stash/places/<hex>` (16) | Where the pages of a list with rows left out start in its source, kept a day (`stash/list-places.ts`) | 4 lists a key, 4 bytes or so a batch read, and how far the search for a list's start got |
// | `stash/scroll/<hex>`, `stash/scroll-index` | Which Scenes each page of a Viewer's list showed, while a source is asked for it, kept a day; and when each was last used (`stash/scroll.ts`) | ~24 bytes a Scene shown, 20,000 Scenes a scroll and two scrolls a list; 64 lists and 2 MB beside the one in use |
// | `stash/sizes` | How many Performers, Studios and Tags StashDB has, for the home counts, asked once a day (`stash/directory.ts` `keptSizes`) | under 100 bytes |
// | `theporndb/lists/<n>` (16) | ThePornDB's answers to StashFlow's Studios, Performers and Tags with ThePornDB alone, kept 10 minutes (`stash/theporndb-directory.ts`) | at most 6 answers a key (~8 KB each, a page's rows) |
// | `lookups/ask/<source>/<search, studio or performer>/<id or hash>` | A Viewer's ask of a Catalogue source and how far it is fetched (`lookups/lookups.ts`; StashDB's `stashdb/lookups.ts`, ThePornDB's `theporndb/on-demand.ts`) | ~200 bytes each; one per distinct search, Studio or Performer looked up, forgotten a week after it is fetched; at most 1,000 (`MAX_ASKS`), the oldest done ask forgotten first |
// | `lookups/found/<hash>` | The ids and release days of what StashDB finds for a search, newest first, beside its ask (`stashdb/found.ts`) | ~55 bytes a Scene, at most 1,000 (~55 KB); one a search asked within a day, forgotten by Background work after that |
// | `lookups/ask-smaller` | Until when large requests of StashDB's are not tried (`lookups/lookups.ts`) | 13 bytes |
// | `lookups/widened-at` | When a settings save last let more Scenes in, so a lookup answered before it is asked again (`lookups/widened.ts`) | 13 bytes |
// | `local/scan-parked/<files or relook>/<n>` | The files a scan has still to read, and the Local Scenes its relook has still to ask ThePornDB of, after those in `local/scan` (`local/parked.ts`) | 50 a key (~8 KB), deleted when the next scan starts |
// | `scope/seen/<2 hex>` (256, by a hash of the id) | Each looked-up or opened Scene's last day (`scope/seen.ts`), read by the removal task; on the whole of StashDB too | ~50 bytes a Scene, at most 1,000 a key (~50 KB); a full key drops its oldest record |
// | `scope/seen/page/<2 hex>` (256, by a hash of the first id) | The same of the Scenes of a page, noted together (`scope/seen.ts`) | the same; a Scene is in the one or the other, or both |
// | `scope/played/<hex>` (16, by a hash of the id) | Scenes played in Ether's own apps, from Ether's watch events, for good (`scope/ether-touches.ts`) | ~40 bytes a Scene |
// | `scope/ether/<viewer>` | A Viewer's Ether stars, playlist entries and the due Scenes they played or rated, from their last daily sweep (`scope/ether-touches.ts`) | ~40 bytes a Scene, one key a Viewer |
// | `scene-index/state`, `scene-index/parts/<list>`, `scene-index/writing`, `scene-index/upkeep` | The Scene index's list of parts, which are durable blobs; whose turn it is to change it, and to write parts anew (`index/part-list.ts`) | ~120 bytes a part: the parts come since the last list (64 at most), and one list of all, with those replaced in the last half hour (~100 KB on a busy walk) |
// | `scene-index/filled` | What of Ether's own is in the Scene index, how far StashDB's walk is, why it stands still, and the last upkeep (`catalogue/index-state.ts`) | under 1 KB |
// | `scene-index/missed` | The Scenes whose writes the index missed, until its task puts them right (`catalogue/index-state.ts`) | ~40 bytes a Scene, the newest 2,000 |
// | `scene-index/ahead` | The pages after those opened, whose Scenes are to be fetched (`lookups/fetch-ahead.ts`) | at most 8 pages of ids, for ten minutes (~40 bytes a Scene) |
// | `scope/state`, `scope/left-out-at`, `scope/due`, `scope/due/<gen>/<n>` | The removal task's pass and figures; when a save last left out a Tag or Studio on Recent days; the due list published (each page's last id) and its pages, the Scenes about to go for the Viewers' sweeps (`scope/due.ts`), a pass writing the next list as the walk deletes the last one's pages behind it | under 8 KB; under 5 KB; at most 100 pages of 500 (~20 KB each, ~2 MB; ~50 KB each when every Scene is listed for a Tag or Studio left out), up to twice that while a pass writes the next list |
// | `theporndb/merge/pass`, `theporndb/merge/log`, `theporndb/merge/log/<n>`, `theporndb/merge/first`, `theporndb/merge/key-gone`, `theporndb/merge/viewer/<viewer>`, `theporndb/merge/moving/<viewer>` | ThePornDB Scenes Merged into StashDB's: the task's run, the log (200 a key, kept 30 days; the expiry's own first kept number; StashDB's key seen removed, so the run starts again when it is back), how far each Viewer's history has moved and a request's short claim on moving it (`theporndb/merge.ts`) | ~25 KB a 200 Merges, a few bytes a Viewer |
// | `theporndb/merge/candidate/<tpdb- id>`, `theporndb/turn/<sync, merge or removal>` | A held Scene ThePornDB's sync or the daily check found a strict twin for (its twin, day and time), until the task takes it or the run starts afresh; the sync's, the task's and the removal's turns, so the task steps beside neither (`merge.ts`, `turns.ts`) | ~60 bytes each |
// | `theporndb/merge/outdated`, `theporndb/merge/titles/<n>` (64) | The held Scenes ThePornDB has given another Studio or day than their items have, so the Merge run asks about them (`outdated.ts`); while a run is under way, the titles of the StashDB Scenes proposed (`merge.ts`) | ~60 bytes a Scene |
// | `theporndb/merge/unhidden` | The Merged Scenes whose items Ether did not hide, tried again by the daily checks (`merge.ts`) | ~70 bytes each; seldom any |
// | `catalogue/late-writes` | The Scenes Ether did not write in time, to be tried again on their own (`catalogue/late-scenes.ts`) | ~90 bytes a Scene, at most 200 |
// | `theporndb/merge/twins/<n>` (64), `theporndb/merge/into/<2 hex>` (256) | Twins proposed for Merging, by StashDB Scene; each Merged ThePornDB Scene's StashDB twin, never dropped (`merge.ts`, `merged.ts`) | ~80 bytes a Scene |
// | `theporndb/pair/performer/<2 hex>` (256), `theporndb/pair/stashdb-performer/<2 hex>` (256) | Each ThePornDB Performer's pairing with a StashDB Performer (or none, asked again in a week); each StashDB Performer's paired ThePornDB ids and the StashDB merges followed (`theporndb/performer-pair-store.ts`) | ~100 bytes a Performer |
// | `theporndb/pair/stashdb-studio/<2 hex>` (256), `theporndb/more/<2 hex>` (64) | Each StashDB Studio's ThePornDB twins (name and address agree); whether ThePornDB clearly has more Scenes of a twin than StashDB, kept 30 days and dropped after (`theporndb/stashdb-lists.ts`) | ~80 bytes a Studio; ~80 bytes a twin opened within the month |
// | `stashdb/history/<studio or performer>/<uuid>` | A Favourite StashDB Studio's or Performer's whole StashDB history wanted, and how far its walk is (`stashdb/history.ts`) | ~150 bytes each; one per Favourite, written only on a StashDB Scope that is not whole |
// | `catalogue/trending` | StashDB's 500 trending Scene ids, fetched daily (`catalogue/trending.ts`) | ~20 KB, skipped if storage is full |
// | `words/misses`, `words/learned` | Searches waiting to be learned from, and learned words (`words/learned.ts`) | ~15 KB and ~30 KB, capped |
// | `damaged/<key>` | What a record's key held when it was no JSON or not of the record's shape, kept as the record is changed or dropped; a task's position keeps none (`kv-records.ts`) | none on a sound install; one a damaged key, the size of its value |
// | `prewarm/filters-next` | Where the next sync page starts checking Viewers' saved filters (`playback/prewarm-filters.ts`) | a few bytes |
//
// With a ThePornDB token, ThePornDB's fixed keys are 2,584 (`names` 785, `n` 256, the four
// pairings 1,024, `more` 64, `merge/into` 256 and `merge/twins` 64, `pair/tags` 17, `lists` 16, `solo` 16, `index/sites` 64, 22 singletons; the Scene index's walk adds about 200 while it runs) and two a
// Viewer (`merge/viewer`, `merge/moving`); an install of StashDB alone writes one of them, the removal's turn. The
// `scope/` keys, written on any install, are 530 fixed (`seen` 512, `played` 16, `state`, `due`), one
// a Viewer (`ether`) and at most 100 due pages (200 while a pass writes the next list). The per-item
// keys of both sources: one an ask (`lookups/ask`, every source's together, for at most a week, 1,000
// at most), one a search StashDB answered within a day (`lookups/found`), one a wanted history (`theporndb/history`, `stashdb/history`: a Favourite),
// ThePornDB's `merge/candidate` until the task takes it and `merge/log/<n>`
// one a 200 Merges for 30 days. With the rest of the plugin's (about 3,000 fixed), the fixed keys
// and the due pages come to about 6,510 (2,584 + 530 + 3,000 + 200, and the walk's 200), which leaves some 3,500 of the
// 10,000 keys for the per-item ones (the asks up to 1,000 of them) and the Viewers' (about 20 each).
// `test/storage-budget.test.ts` fails when a `theporndb/`, `lookups/`, `stashdb/`, `scope/` or `scene-index/` key family is not listed.
//
// The Scene index is in durable blobs too, 2 MB each at most (`index/part-write.ts`): some 700 MB with
// every StashDB Scene and ThePornDB's studio Scenes.
//
// Pack file lists are not in kv: each is a durable blob of its own (`PackStore` in
// `playback/pack-store.ts`, `permissions.storage: "durable"`, 1 GiB and 10,000 blobs), the Packs used
// longest ago deleted near either limit.
//
// The two caches are capped per key, so they cannot grow into the Viewers' share. If a write still
// fails for quota, `putMakingRoom` (`making-room.ts`) drops old Release records and tries once
// more; a cache write that fails is skipped, and a Viewer's write that fails answers a plain error.

import type { KvService, KvUsage } from "./host.ts";

/** At most this much JSON per `releases/<2 hex>` key: 32 MiB across 256 keys. */
export const RELEASE_BUCKET_BYTES = 128 * 1024;
/** At most this much JSON per `images/<2 hex>` key: 8 MiB across 256 keys. */
export const IMAGE_BUCKET_BYTES = 32 * 1024;
/** Health asks for attention from this share of either quota. */
export const NEAR_FULL = 0.9;

/** Ether's answer to a put past the quota (`plugins: storage quota exceeded`), however wrapped. */
export function isQuotaError(caught: unknown): boolean {
  const message = caught instanceof Error ? caught.message : String(caught);
  return /quota exceeded/i.test(message);
}

/** A Viewer's change could not be saved because the plugin's storage is full. */
export class StorageFull extends Error {
  constructor() {
    super("This server's storage is full, so the change was not saved. Ask the owner to check the plugin in Ether.");
    this.name = "StorageFull";
  }
}

/**
 * Write a capped cache key: `items`, oldest first, as JSON, the oldest dropped until it fits in
 * `maxBytes` (the last always kept). A write past the plugin's storage is skipped, as for every cache.
 */
export async function putNewestThatFit<T>(kv: KvService, key: string, items: T[], maxBytes: number): Promise<void> {
  const kept = [...items];
  let json = JSON.stringify(kept);
  while (json.length > maxBytes && kept.length > 1) {
    kept.shift();
    json = JSON.stringify(kept);
  }
  try {
    await kv.put(key, json);
  } catch (caught) {
    if (!isQuotaError(caught)) throw caught;
  }
}

/** `kv.usage()`, or null when it fails. */
export async function kvUsage(kv: KvService): Promise<KvUsage | null> {
  try {
    const usage = await kv.usage();
    return usage && typeof usage.bytes === "number" && usage.quotaBytes > 0 ? usage : null;
  } catch {
    return null;
  }
}

/** The fuller of bytes and keys, 0–1. */
export function fullness(usage: KvUsage): number {
  return Math.max(usage.bytes / usage.quotaBytes, usage.quotaKeys > 0 ? usage.keys / usage.quotaKeys : 0);
}

// Thousands separators by hand: QuickJS's `toLocaleString` ignores the locale (see `n` in catalogue/job.ts).
const thousands = (value: number) => String(Math.trunc(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const mib = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1);

/** "Storage: 3.2 of 50.0 MiB, 540 of 10,000 keys." */
export function describeUsage(usage: KvUsage): string {
  return `Storage: ${mib(usage.bytes)} of ${mib(usage.quotaBytes)} MiB, ${thousands(usage.keys)} of ${thousands(usage.quotaKeys)} keys.`;
}

/**
 * A kv value read as JSON; null when absent, unreadable, or not of the shape `fits` asks for. The
 * callers' "else the default" is theirs (`?? { entries: [] }`). For caches, hints, queues that fill
 * again and what a page shows, whose loss costs a request or a row. Records
 * kept for good and tasks' positions are read through `kvRecords` (`kv-records.ts`), which never
 * takes a failed read for nothing.
 */
export async function readJSON<T>(kv: Pick<KvService, "get">, key: string, fits: (v: T) => boolean = () => true): Promise<T | null> {
  try {
    const raw = await kv.get(key);
    const parsed = raw ? (JSON.parse(raw) as T | null) : null;
    return parsed !== null && fits(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
