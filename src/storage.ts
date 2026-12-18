// The plugin-storage budget (plan §8 Phase 4).
//
// Ether gives a plugin 50 MiB and 10,000 keys of kv in all, counting 256 bytes per key on top of
// each value (`internal/plugins/store.go` `KVQuotaBytes`, `KVQuotaKeys`, `KVKeyChargeBytes`, v0.3.16).
// A put past either limit fails with `plugins: storage quota exceeded` (`ErrQuotaExceeded`), and
// nothing is written. The add-on shares that space between:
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
// | `theporndb/merge/pass`, `theporndb/merge/log`, `theporndb/merge/log/<n>`, `theporndb/merge/first`, `theporndb/merge/viewer/<viewer>`, `theporndb/merge/moving/<viewer>` | ThePornDB Scenes Merged into StashDB's: the task's run, the log (200 a key, kept 30 days; the expiry's own first kept number), how far each Viewer's history has moved and a request's short claim on moving it (`theporndb/merge.ts`) | ~25 KB a 200 Merges, a few bytes a Viewer |
// | `theporndb/merge/candidate/<tpdb- id>`, `theporndb/turn/<sync or merge>` | A held Scene ThePornDB's sync found a strict twin for, until the task takes it; the sync's and the task's turns, so neither steps beside the other (`merge.ts`, `turns.ts`) | ~60 bytes each |
// | `theporndb/merge/twins/<n>` (64), `theporndb/merge/into/<2 hex>` (256) | Twins proposed for Merging, by StashDB Scene; each Merged ThePornDB Scene's StashDB twin, never dropped (`merge.ts`, `merged.ts`) | ~80 bytes a Scene |
// | `theporndb/pair/performer/<2 hex>` (256), `theporndb/pair/stashdb-performer/<2 hex>` (256) | Each ThePornDB Performer's pairing with a StashDB Performer (or none, asked again in a week); each StashDB Performer's paired ThePornDB ids and the StashDB merges followed (`theporndb/performer-pair-store.ts`) | ~100 bytes a Performer |
// | `catalogue/trending` | StashDB's 500 trending Scene ids, fetched daily (`catalogue/trending.ts`) | ~20 KB, skipped if storage is full |
// | `words/misses`, `words/learned` | Searches waiting to be learned from, and learned words (`words/learned.ts`) | ~15 KB and ~30 KB, capped |
// | `prewarm/filters-next` | Where the next sync page starts checking Viewers' saved filters (`playback/prewarm-filters.ts`) | a few bytes |
//
// Pack file lists are not in kv: each is a durable blob of its own (`PackStore` in
// `playback/pack-store.ts`, `permissions.storage: "durable"`, 1 GiB and 10,000 blobs), the Packs used
// longest ago deleted near either limit.
//
// The two caches are capped per key, so they cannot grow into the Viewers' share. If a write still
// fails for quota, `putMakingRoom` (in `playback/store.ts`) drops old Release records and tries once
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

/** A Viewer's change could not be saved because the add-on's storage is full. */
export class StorageFull extends Error {
  constructor() {
    super("This server's storage is full, so the change was not saved. Ask the owner to check the add-on in Ether.");
    this.name = "StorageFull";
  }
}

/**
 * Write a capped cache key: `items`, oldest first, as JSON, the oldest dropped until it fits in
 * `maxBytes` (the last always kept). A write past the add-on's storage is skipped, as for every cache.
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
 * callers' "else the default" is theirs (`?? { entries: [] }`).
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
