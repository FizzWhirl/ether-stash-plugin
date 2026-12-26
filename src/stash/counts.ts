// How many Scenes carry each Tag, Studio, network, look, age and year: the plugin's own tally,
// kept by the catalogue job as it writes items (plan §7, "Scene counts"; decided 2026-11-21).
//
// **Why not Ether.** Every `kinds.browse` computes an exact `COUNT(*)` of what matches, and a
// browse by a field value fetches every matching row to do it (`pluginitems/browse.go`, v0.3.17):
// measured on the live 886,527-Scene library, the Tag Big Tits (182,457 Scenes) took 30–35 s for
// the count and as long again for its first page, past the plugin's 30 s call limit. Directory
// lists asked one such browse per row (25 a Tag page, 200 for Kodi). Ether keeps exact per-value
// tallies itself (`plugin_item_field_tally`) but has no host call that reads them. Ether v0.3.18
// lets a browse skip its total (`total: "cheap" | "none" | "exact"`, ether#682), which removes the throwaway counts but gives no filtered count for free:
// a Tag's count still costs Ether a count of its Scenes.
//
// **What is counted.** Every item the job writes during a walk of every Scene (an import, or a
// full sync such as an item-shape rewrite) is added to a fresh tally, which replaces the one in
// use when the walk finishes. A sync of changed Scenes adds the Scenes new since the last run;
// a Scene's Tags changing, or a Scene being removed, is not followed until the next full walk or
// recount from Ether.
// The counts are the library's, for every viewer: an owner's Rules are not applied.
//
// **A tally started partway** (the plugin updated during a full walk) is scaled by the share of
// the walk it saw (`coverage`): a Tag's count is then an estimate. Scene lists read its unscaled
// `share` instead and apply it to the Scenes it stands for (`estimates.ts`;
// 2026-11-22): the scaled counts stood for StashDB's walk size, not Ether's library, and scaled
// the looks to every Scene though only rewritten ones have them.
//
// **Age ranges** ("a Performer under 25") are asked as a list of ages, and a Scene with several
// featured Performers has several. Their union cannot be told from per-age counts (taken as
// independent it was 10–18% low on the live library, 2026-11-22: 389,136 for "under 25", truly
// 430,908), so each Scene is also counted by its youngest and oldest featured Performer's ages
// (`agespan`, "19-24"): exact for the 97% of Scenes with one or two ages (`estimates.ts`, `agesCount`).
//
// **A recount from Ether** (`recountStep`, 2026-11-22): a tally begun partway was scaled as if the
// Scenes it missed were like those it saw, but they were the walk's first ones and differ (live:
// Red hair 2.8% low, young ages 3% high). When the tally in use is such an estimate, or predates
// `TALLY_VERSION`, the catalogue job, between runs, reads the plugin's own items back from Ether
// and counts them into `next`, which then replaces it, exact. No StashDB walk, and no writes.
//
// It reads with `kinds.items` (the catalog provider's own library, keyset-paged by external id,
// `pluginitems/store.go` `KindItems`, v0.3.17), not `kinds.browse`: Ether answers a browse only
// inside a frontend adapter request with an authenticated viewer (`host_kinds.go` `KindBrowse`), so
// the first recount, which browsed, failed at its first page in the job (2026-11-22). Measured on
// the live database: a page of 1,000 items 0.2 s, its total 0.07 s warm (3 s cold). A recount that
// fails is retried later with a wait, says why in the job's progress and on Diagnostics, and after
// `RECOUNT_TRIES` failures begins again a day later.
//
// **Scenes no StashDB walk writes** (#147): ThePornDB's, those looked up and Local Scenes are in Ether
// too, and a walk's tally has none of them. Live (2026-12-24) a first build counted 1,862 Scenes, 1 of
// them Available, beside 8,990 in Ether, 125 Available: every Studio and Tag only the others carry
// was left out of the lists as having none. So a walk's tally whose size
// is not Ether's own count is recounted as soon as it is in use. A recounted one is counted again
// after an hourly sync once that count has moved by `RECOUNT_DRIFT`; hourly in any case in a Catalogue
// of at most `RECOUNT_SMALL` Scenes, which keeps Scenes Available current, and weekly in a larger one,
// where Scenes added and removed can leave the count as it was. One that has doubled is recounted at
// once: a young Catalogue's hour-old counts would leave out most of what it holds.
//
// **Whose turn** it is: the StashDB sync's, between its runs; where StashDB does not sync, the
// Scene counts task's (`recount-task.ts`), which also takes the first tally (`fromNothing`), as no walk does there.
//
// **Places** (`places.ts`): beside the counts, up to 32,768 Scenes in date order, for a random order.
//
// **Storage:** one key per field and generation (`counts/live/tags`, `counts/next/studio`…),
// about 1.3 MB in all for 1.1M Scenes (21,000 Studios, 5,700 Tags), and `counts/meta`. Each
// instance keeps what it read for ten minutes.

import type { Host, KindItemInput, KvService } from "../host.ts";
import { instanceMemory } from "../instance-memory.ts";
import { isHiddenFromLists } from "../local/file-marks.ts";
import { joinPlaces, noPlaces, rateFor, takePlaces, type Places } from "./places.ts";

/** The fields counted: every one a Scene filter or a directory list asks for by value. */
export const COUNTED_FIELDS = ["tags", "studio", "network", "availability", "hair", "eyes", "ethnicity", "country", "breasts", "debuts", "ages", "agespan", "year", "length"] as const;

/**
 * Scenes by length (`length`, 2026-11-23): the start of each `LENGTH_STEP` seconds, up to
 * `LENGTH_MAX`. A length filter ("longer than 30 minutes") has no other estimate, so it was handed
 * to Ether, which reads every match before the first page (39 s for 408,000 Scenes live, past the
 * 30 s call limit); with these counts a broad one is walked (`paging.ts`).
 */
export const LENGTH_STEP = 300;
export const LENGTH_MAX = 6 * 3600;

/**
 * What a tally counts: 2 added `agespan`; 3 (item shape 5) counts `availability` and `debuts`; 4
 * counts `length`; 5 keeps `places`. A tally in use of an older version is
 * recounted from Ether (`needsRecount`).
 */
export const TALLY_VERSION = 5;

/**
 * Fields only items of shape 4 carry (the featured Performers' looks and ages). While a rewrite to
 * that shape runs, only the Scenes it has written have them: a share of the tally stands for
 * those Scenes, not the library (`estimates.ts`, `Library.shaped`).
 */
export const LOOK_FIELDS: ReadonlySet<string> = new Set(["hair", "eyes", "ethnicity", "country", "breasts", "debuts", "ages", "agespan"]);

/** A Scene's youngest and oldest featured Performers' ages, as an `agespan` value: "19-24", "22-22". */
export const ageSpan = (lo: number, hi: number) => `${lo}-${hi}`;

/** An `agespan` value as its two ages; null when it is not one. */
export function parseSpan(v: string): [number, number] | null {
  const m = /^(\d+)-(\d+)$/.exec(v);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** Scenes per value, per field, and how many Scenes were counted. */
export interface Tally {
  scenes: number;
  values: Record<string, Record<string, number>>;
  /** Places among them for a random order to read from (`places.ts`); absent from a sync's new Scenes, whose places wait for the next recount. */
  places?: Places;
}

/** A tally of nothing; one that keeps places too is told how many Scenes are to be counted in all (null: not known). */
export const emptyTally = (expected?: number | null): Tally => ({ scenes: 0, values: {}, ...(expected !== undefined ? { places: noPlaces(rateFor(expected)) } : {}) });

const valuesOf = (item: KindItemInput, field: string): string[] => {
  if (field === "year") return item.year ? [String(item.year)] : [];
  if (field === "length") {
    const d = (item.fields ?? {}).duration;
    return typeof d === "number" && d > 0 ? [String(Math.min(LENGTH_MAX, Math.floor(d / LENGTH_STEP) * LENGTH_STEP))] : [];
  }
  if (field === "agespan") {
    const ages = valuesOf(item, "ages").map(Number).filter((n) => Number.isFinite(n));
    return ages.length > 0 ? [ageSpan(Math.min(...ages), Math.max(...ages))] : [];
  }
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined || v === null ? [] : [v];
  return [...new Set(list.map((x) => (typeof x === "object" && x !== null ? String((x as { name?: unknown }).name ?? "") : String(x))).filter(Boolean))];
};

/** Adds items to a tally (a new one when none is given). */
export function tallyItems(items: KindItemInput[], into: Tally = emptyTally()): Tally {
  if (into.places) takePlaces(into.places, items);
  for (const item of items) {
    into.scenes++;
    for (const field of COUNTED_FIELDS) {
      for (const value of valuesOf(item, field)) {
        const counts = (into.values[field] ??= {});
        counts[value] = (counts[value] ?? 0) + 1;
      }
    }
  }
  return into;
}

/** Adds `delta` to `into`. */
export function addTally(into: Tally, delta: Tally): Tally {
  into.scenes += delta.scenes;
  for (const [field, counts] of Object.entries(delta.values)) {
    const to = (into.values[field] ??= {});
    for (const [value, n] of Object.entries(counts)) to[value] = (to[value] ?? 0) + n;
  }
  return into;
}

// ---------------------------------------------------------------------------------------------
// Storage

export const META_KEY = "counts/meta";
type Gen = "live" | "next";
const fieldKey = (gen: Gen, field: string) => `counts/${gen}/${field}`;
const PLACES = "places";
const lotKey = (n: number) => `${fieldKey("next", PLACES)}/${n}`;

interface GenMeta {
  /** Scenes counted. */
  scenes: number;
  /** Scenes the counts stand for: the walk's size; for `live`, its Scenes when promoted. */
  expected: number | null;
  /** Counted from the walk's first Scene (else from partway, and scaled when promoted). */
  fromStart: boolean;
  at: string;
  /** `TALLY_VERSION` it was counted with (absent: 1). */
  v?: number;
  /** Ether's own count of the plugin's Scenes when a recount from it finished; absent on a walk's tally. */
  inEther?: number;
  /** A recount from Ether (`recountStep`). */
  recount?: Recount;
  /** Its places as stored; absent when it has none. */
  places?: StoredPlaces;
}

/**
 * A tally's places as stored. While one is counted each lot is written once, under a key of its
 * own, and joined to those before it only when they have grown by `PLACES_GREW`: a list of up to
 * 0.9 MB rewritten with every store of the counts was 350 MB an import.
 */
interface StoredPlaces {
  /** Names the joined list: when it was last written with other places in it. */
  at: string;
  /** Places in the joined list, in the lots beside it, and how many lots. */
  joined: number;
  beside: number;
  lots: number;
}
const PLACES_GREW = 0.5;
/** …and no sooner than this after the last time. */
const PLACES_EVERY_MS = 10 * 60_000;

/** A recount's progress, kept in `next` so it survives installs and restarts. */
export interface Recount {
  /** How it reads Ether: a record without it (the browse of 2026-11-22) is begun again. */
  method?: typeof RECOUNT_METHOD;
  /** The last external id counted ("" before the first page). */
  cursor: string;
  /** Failures in a row, the last one's reason, and when to try again (ISO). */
  failures?: number;
  error?: string;
  retryAt?: string;
}

export interface CountsMeta {
  version: 1;
  /** The tally in use. */
  live?: GenMeta & { coverage: number };
  /** The one being counted by a walk of every Scene. */
  next?: GenMeta;
}

export async function readMeta(kv: KvService): Promise<CountsMeta | null> {
  const raw = await kv.get(META_KEY);
  if (!raw) return null;
  try {
    const meta = JSON.parse(raw) as CountsMeta;
    return meta.version === 1 ? meta : null;
  } catch {
    return null;
  }
}

async function readField(kv: KvService, gen: Gen, field: string): Promise<Record<string, number>> {
  const raw = await kv.get(fieldKey(gen, field));
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, number>;
  } catch {
    return {};
  }
}

async function placesAt(kv: KvService, key: string): Promise<Places | null> {
  const raw = await kv.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Places;
  } catch {
    return null;
  }
}

/** The places of the tally being counted, joined with a last lot not stored. */
async function joinNext(kv: KvService, stored: StoredPlaces | undefined, last?: Places): Promise<Places> {
  const lots = [await placesAt(kv, fieldKey("next", PLACES)), last ?? null];
  for (let n = 0; n < (stored?.lots ?? 0); n++) lots.push(await placesAt(kv, lotKey(n)));
  return joinPlaces(lots.filter((p) => p !== null));
}

/** Stores a lot of the places of the tally being counted. */
async function storePlaces(kv: KvService, target: GenMeta, lot: Places, nowMs: number): Promise<void> {
  const stored = (target.places ??= { at: new Date(nowMs).toISOString(), joined: 0, beside: 0, lots: 0 });
  if (stored.joined > 0 && (stored.beside + lot.at.length < stored.joined * PLACES_GREW || nowMs - Date.parse(stored.at) < PLACES_EVERY_MS)) {
    await kv.put(lotKey(stored.lots), JSON.stringify(lot));
    stored.lots++;
    stored.beside += lot.at.length;
    return;
  }
  const all = await joinNext(kv, stored, lot);
  await kv.put(fieldKey("next", PLACES), JSON.stringify(all));
  for (let n = 0; n < stored.lots; n++) await kv.delete(lotKey(n));
  target.places = { at: new Date(nowMs).toISOString(), joined: all.at.length, beside: 0, lots: 0 };
}

/** Every key of a tally being counted. */
async function dropNext(kv: KvService): Promise<void> {
  for (const field of COUNTED_FIELDS) await kv.delete(fieldKey("next", field));
  for (const key of await kv.list(fieldKey("next", PLACES))) await kv.delete(key);
}

/**
 * Drops a `next` tally left without its walk (2026-11-23): one is begun with a walk of every Scene
 * and promoted when it ends, so a `next` with no run going (the run was removed or replaced) is
 * never finished, and while it stands no recount starts. A recount's own `next` is kept.
 */
export async function dropOrphanTally(host: Host): Promise<boolean> {
  const kv = host.kv;
  const meta = await readMeta(kv);
  if (!meta?.next || meta.next.recount) return false;
  await dropNext(kv);
  delete meta.next;
  await kv.put(META_KEY, JSON.stringify(meta));
  forgetCounts(host);
  return true;
}

/** Begins a fresh `next` tally for a walk of every Scene; `fromStart` when the walk has written nothing yet. */
export async function startTally(kv: KvService, fromStart: boolean, expected: number | null, now: string): Promise<void> {
  const meta = (await readMeta(kv)) ?? { version: 1 };
  await dropNext(kv);
  meta.next = { scenes: 0, expected, fromStart, at: now, v: TALLY_VERSION };
  await kv.put(META_KEY, JSON.stringify(meta));
}

/**
 * Adds a delta to a stored tally. To `next` only while one is being counted, to `live` only when
 * one exists; otherwise the delta is dropped (the next full walk counts everything). A sync's
 * delta has no places: the Scenes it adds are in the stretches between those there are.
 */
export async function flushTally(host: Host, gen: Gen, delta: Tally, expected?: number | null, patch?: (target: GenMeta) => void, nowMs = Date.now()): Promise<boolean> {
  const kv = host.kv;
  if (delta.scenes === 0 && !patch) return true;
  const meta = await readMeta(kv);
  const target = meta?.[gen];
  if (!meta || !target) return false;
  for (const [field, counts] of Object.entries(delta.values)) {
    const stored = await readField(kv, gen, field);
    for (const [value, n] of Object.entries(counts)) stored[value] = (stored[value] ?? 0) + n;
    await kv.put(fieldKey(gen, field), JSON.stringify(stored));
  }
  if (gen === "next" && delta.places && delta.places.at.length > 0) await storePlaces(kv, target, delta.places, nowMs);
  target.scenes += delta.scenes;
  if (expected !== undefined) target.expected = expected;
  patch?.(target);
  await kv.put(META_KEY, JSON.stringify(meta));
  forgetCounts(host);
  return true;
}

/**
 * The walk finished: `next` becomes `live`. A tally begun partway is scaled up to the Scenes the
 * walk wrote (`written`), and its coverage kept, so readers know its counts are estimates.
 * `inEther`: a recount finished, with Ether's count of the Scenes it read. `last`: the last delta,
 * not flushed before: its places are written once, here, with all the others; not at all when they are those in use.
 *
 * `next` stands until the meta record says it is in use, so one stopped at any write is done again whole.
 */
export async function promoteTally(host: Host, written: number, now: string, inEther?: number, last?: Tally): Promise<void> {
  const kv = host.kv;
  const meta = await readMeta(kv);
  const next = meta?.next;
  if (!meta || !next) return;
  const scenes = next.scenes + (last?.scenes ?? 0);
  const coverage = next.fromStart || written <= 0 ? 1 : Math.min(1, scenes / written);
  const scale = coverage > 0 ? 1 / coverage : 1;
  const all = JSON.stringify(await joinNext(kv, next.places, last?.places));
  const same = meta.live?.places !== undefined && all === (await kv.get(fieldKey("live", PLACES)));
  if (!same && meta.live?.places) {
    // The places in use lose their name first: other places are never read under it, should this
    // stop before the end, and the tally is counted again (`needsRecount`).
    delete meta.live.places;
    delete meta.live.v;
    await kv.put(META_KEY, JSON.stringify(meta));
  }
  for (const field of COUNTED_FIELDS) {
    const counts = await readField(kv, "next", field);
    for (const [value, n] of Object.entries(last?.values[field] ?? {})) counts[value] = (counts[value] ?? 0) + n;
    if (scale !== 1) for (const value of Object.keys(counts)) counts[value] = Math.max(1, Math.round(counts[value]! * scale));
    await kv.put(fieldKey("live", field), JSON.stringify(counts));
  }
  if (!same) await kv.put(fieldKey("live", PLACES), all);
  const places: StoredPlaces = same ? meta.live!.places! : { at: now, joined: 0, beside: 0, lots: 0 };
  meta.live = { scenes, expected: written, fromStart: next.fromStart, at: now, coverage, places, ...(next.v ? { v: next.v } : {}), ...(inEther !== undefined ? { inEther } : {}) };
  delete meta.next;
  await kv.put(META_KEY, JSON.stringify(meta));
  forgetCounts(host);
  await dropNext(kv);
}

/** The stored records of a whole library counted at once, as a finished walk leaves them. */
export function countRecords(items: KindItemInput[], now = "2026-11-21T00:00:00Z"): [string, string][] {
  const tally = tallyItems(items, emptyTally(items.length));
  const meta: CountsMeta = { version: 1, live: { scenes: tally.scenes, expected: tally.scenes, fromStart: true, at: now, coverage: 1, v: TALLY_VERSION, places: { at: now, joined: 0, beside: 0, lots: 0 } } };
  return [[META_KEY, JSON.stringify(meta)], ...COUNTED_FIELDS.map((f) => [fieldKey("live", f), JSON.stringify(tally.values[f] ?? {})] as [string, string]), [fieldKey("live", PLACES), JSON.stringify(joinPlaces([tally.places!]))]];
}

/** Counts a whole library at once (tests, benches). */
export async function countLibrary(host: Host, items: KindItemInput[], now?: string): Promise<void> {
  for (const [key, value] of countRecords(items, now)) await host.kv.put(key, value);
  forgetCounts(host);
}

// ---------------------------------------------------------------------------------------------
// Recounting from Ether

/** The only way a recount reads Ether now: `kinds.items`. */
export const RECOUNT_METHOD = "items" as const;

/** Failures in a row after which a recount waits `RECOUNT_GIVE_UP_MS`, then begins again. */
export const RECOUNT_TRIES = 4;

/** The wait after a recount's first failure, doubled after each one after it. */
export const RECOUNT_RETRY_MS = 15 * 60_000;

/** The wait once a recount has failed `RECOUNT_TRIES` times. */
export const RECOUNT_GIVE_UP_MS = 24 * 60 * 60_000;

/**
 * Whether the tally in use should be counted again from Ether: it is an estimate (begun partway
 * through a walk), counts less than this version does (or lost its places, `promoteTally`), or no longer stands for the Catalogue
 * (`stale`; `inEther`: Ether's count of the plugin's Scenes, when known). Not while a walk counts a
 * new one, nor for a day after a recount has failed `RECOUNT_TRIES` times. One under way is carried on.
 * With no tally at all, only for a caller no walk counts for (`fromNothing`), once Ether holds a Scene.
 */
export function needsRecount(meta: CountsMeta | null, nowMs: number, inEther?: number, fromNothing = false): boolean {
  const r = meta?.next?.recount;
  if (meta?.next && !r) return false;
  if (r?.method === RECOUNT_METHOD) return !gaveUp(r) || (r.retryAt !== undefined && nowMs >= Date.parse(r.retryAt));
  const live = meta?.live;
  if (!live) return fromNothing && (inEther ?? 0) > 0;
  return live.coverage < 1 || !live.fromStart || (live.v ?? 1) < TALLY_VERSION || (inEther !== undefined && stale(live, nowMs, inEther));
}

const gaveUp = (r: Recount): boolean => (r.failures ?? 0) >= RECOUNT_TRIES;

/** The share of Ether's Scenes a recounted tally may be out by before it is counted again. */
export const RECOUNT_DRIFT = 0.01;
/** A Catalogue this small (ten pages) is counted again every `RECOUNT_EVERY_MS`. */
export const RECOUNT_SMALL = 10_000;
/** A recounted tally is left this long: a little under the hour, so it is due after each hourly sync. */
export const RECOUNT_EVERY_MS = 55 * 60_000;
/** A larger Catalogue's is left this long when its size has hardly moved. */
export const RECOUNT_LARGE_MS = 7 * 24 * 60 * 60_000;

function stale(live: GenMeta, nowMs: number, inEther: number): boolean {
  if (live.inEther === undefined && inEther !== live.scenes) return true;
  const had = live.inEther ?? live.scenes;
  if (inEther > had && inEther >= 2 * had) return true;
  const drifted = Math.abs(inEther - had) > inEther * RECOUNT_DRIFT;
  return nowMs - Date.parse(live.at) >= (drifted || inEther <= RECOUNT_SMALL ? RECOUNT_EVERY_MS : RECOUNT_LARGE_MS);
}

/** …and is due now: not waiting after a failure. */
export function recountDue(meta: CountsMeta | null, nowMs: number, inEther?: number, fromNothing = false): boolean {
  if (!needsRecount(meta, nowMs, inEther, fromNothing)) return false;
  const r = meta?.next?.recount;
  return !(r?.method === RECOUNT_METHOD && r.retryAt && Date.parse(r.retryAt) > nowMs);
}

/** Why a recount gave up, for health; null when it has not. */
export function recountGaveUp(meta: CountsMeta | null): string | null {
  const r = meta?.next?.recount;
  return r?.method === RECOUNT_METHOD && gaveUp(r) ? (r.error ?? "unknown error") : null;
}

/**
 * Where a recount under way stands (the last external id it counted), or null when none is. A
 * sync between its calls adds the new Scenes at or before it to the recount too (`flushRecounted`):
 * the recount reads only ids after it.
 */
export function recountCursor(meta: CountsMeta | null): string | null {
  const r = meta?.next?.recount;
  return r?.method === RECOUNT_METHOD && r.cursor !== "" ? r.cursor : null;
}

/** Adds a sync's new Scenes the recount has read past to it (dropped when no recount is under way). */
export async function flushRecounted(host: Host, delta: Tally): Promise<void> {
  if (delta.scenes === 0) return;
  const meta = await readMeta(host.kv);
  if (meta?.next?.recount?.method !== RECOUNT_METHOD) return;
  await flushTally(host, "next", delta);
}

/** Items per `kinds.items` page (Ether's most, `MaxBrowseLimit`). */
const RECOUNT_BATCH = 1000;

/** How long one call of the job spends recounting: well within the plugin's 30 s call limit. */
export const RECOUNT_BUDGET_MS = 12_000;

/** The plugin's own items, keyset-paged by external id, as `kinds.items(kind, cursor, limit)` answers. */
export type ListItems = (cursor: string, limit: number) => Promise<{ items: KindItemInput[]; nextCursor?: string; total?: number }>;

/** What one call of a recount did: counted so far, of how many, finished; or the failure and the wait. */
export interface RecountResult {
  counted: number;
  total: number | null;
  done: boolean;
  /** Set when this call failed: why, and whether it will be tried again. */
  error?: string;
  retryInMs?: number | null;
}

/**
 * One call's share of a recount from Ether: pages of the plugin's own items, counted into `next`,
 * which replaces the tally in use at the end. Returns what it did, or null when no recount is due.
 * A walk that starts meanwhile counts afresh (`startTally`) and the recount is dropped.
 */
export async function recountStep(
  host: Host,
  list: ListItems,
  now: string,
  { clock = Date.now, budgetMs = RECOUNT_BUDGET_MS, inEther, fromNothing }: { clock?: () => number; budgetMs?: number; inEther?: number | undefined; fromNothing?: boolean } = {},
): Promise<RecountResult | null> {
  const kv = host.kv;
  let meta = await readMeta(kv);
  if (!recountDue(meta, Date.parse(now), inEther, fromNothing)) return null;
  if (meta?.next?.recount?.method !== RECOUNT_METHOD || gaveUp(meta.next.recount)) {
    // None yet, one that gave up a day ago, or one recorded by an earlier way of recounting (whose cursor means nothing here).
    await startTally(kv, true, null, now);
    meta = (await readMeta(kv))!;
    meta.next!.recount = { method: RECOUNT_METHOD, cursor: "" };
    await kv.put(META_KEY, JSON.stringify(meta));
  }
  const at = meta.next!.recount!;
  let cursor = at.cursor;
  let total: number | null = meta.next!.expected;
  const delta = emptyTally(total);
  const t0 = clock();
  let done = false;
  let failure: string | null = null;
  try {
    do {
      const page = await list(cursor, RECOUNT_BATCH);
      if (typeof page.total === "number") total = page.total;
      // One hidden from every list (Merged into StashDB's, or its Local file gone) counts for none.
      tallyItems(page.items.filter((i) => (i.level ?? "scene") === "scene" && !isHiddenFromLists(i)), delta);
      const last = page.items.at(-1)?.id;
      if (!page.nextCursor || !last) done = true;
      else cursor = page.nextCursor;
    } while (!done && clock() - t0 < budgetMs);
  } catch (caught) {
    // Pages read before the failure are kept: the cursor stands after the last one.
    failure = caught instanceof Error ? caught.message : String(caught);
    done = false;
  }
  let retryInMs: number | null = null;
  if (done) {
    // What this call counted goes in as the tally goes into use. Stopped before then, the call is made again from the same cursor.
    const next = (await readMeta(kv))?.next;
    // A walk began counting afresh meanwhile: its tally wins.
    if (!next?.recount) return { counted: delta.scenes, total, done: false };
    const counted = next.scenes + delta.scenes;
    await promoteTally(host, counted, now, total ?? counted, delta);
    return { counted, total, done };
  }
  const kept = await flushTally(host, "next", delta, total, (next) => {
    const r = next.recount;
    if (!r) return;
    r.cursor = cursor;
    if (failure) {
      const failures = (r.failures = (r.failures ?? 0) + 1);
      r.error = failure;
      retryInMs = failures < RECOUNT_TRIES ? RECOUNT_RETRY_MS * 2 ** (failures - 1) : null;
      r.retryAt = new Date(Date.parse(now) + (retryInMs ?? RECOUNT_GIVE_UP_MS)).toISOString();
    } else {
      delete r.failures;
      delete r.error;
      delete r.retryAt;
    }
  }, Date.parse(now));
  const after = await readMeta(kv);
  if (!kept || !after?.next?.recount) return { counted: delta.scenes, total, done: false };
  return { counted: after.next.scenes, total, done, ...(failure ? { error: failure, retryInMs } : {}) };
}

// ---------------------------------------------------------------------------------------------
// Reading

/** Scene counts as the adapter reads them. */
export interface SceneCounts {
  /** Scenes with this value (an estimate when `coverage` < 1); 0 when none was counted. */
  of(field: string, value: string): number;
  /**
   * The share, 0–1, of the Scenes counted that have this value: the sample's own share, before
   * any scaling. Times the Scenes it stands for, it is an estimate (`estimates.ts`, `valueEstimate`).
   */
  share(field: string, value: string): number;
  /**
   * The share of the catalogue the counts were taken from, 0–1: 1 when a whole walk was counted,
   * less while the first tally is still being counted or when it began partway.
   */
  coverage: number;
  /** Scenes in the library, as counted (scaled like the rest). */
  scenes: number;
  /** The values counted for a field (one read with the counts), unordered. */
  keys(field: string): string[];
}

const TTL_MS = 10 * 60_000;
const cacheOf = instanceMemory(() => ({ held: null as { at: number; meta: string; fields: Map<string, Record<string, number>>; keys: Map<string, string[]> } | null }));

/** Forgets what this instance read (after a write here, and in tests that write the counts themselves). */
export function forgetCounts(host: Host) {
  cacheOf(host).held = null;
}

/** The places of the tally in use as stored (`readPlace`), in the list's order, newest first. */
export interface LibraryPlaces {
  places: string[];
  /** Names these places: another when they are written anew. */
  stamp: string;
}

/** Kept until they are written anew: with a sync's counts they stay the same. */
const placesHeld = instanceMemory(() => ({ held: null as LibraryPlaces | null }));

/** The places a random order reads from; null when the tally in use has none. */
export async function readPlaces(host: Host): Promise<LibraryPlaces | null> {
  const meta = await readMeta(host.kv);
  const gen: Gen = meta?.live ? "live" : "next";
  const at = meta?.[gen]?.places?.at;
  if (at === undefined) return null;
  const memory = placesHeld(host);
  const stamp = `${gen}:${at}`;
  if (memory.held?.stamp !== stamp) {
    const stored = await placesAt(host.kv, fieldKey(gen, PLACES));
    memory.held = stored && stored.at.length > 0 ? { places: stored.at, stamp } : null;
  }
  return memory.held;
}

/**
 * The counts for these fields, or null when none have been counted yet. Uses the finished tally;
 * while the first one is still being counted, that one, scaled up to the walk's size.
 */
export async function readCounts(host: Host, fields: readonly string[] = COUNTED_FIELDS, clock: () => number = Date.now): Promise<SceneCounts | null> {
  const kv = host.kv;
  const raw = await Promise.resolve()
    .then(() => kv.get(META_KEY))
    .catch(() => null);
  if (!raw) return null;
  let meta: CountsMeta;
  try {
    meta = JSON.parse(raw) as CountsMeta;
  } catch {
    return null;
  }
  const gen: Gen | null = meta.live ? "live" : meta.next && meta.next.scenes > 0 ? "next" : null;
  if (!gen) return null;
  // An age range is counted from the Scenes' spans of ages.
  if (fields.includes("ages") && !fields.includes("agespan")) fields = [...fields, "agespan"];
  const now = clock();
  const cache = cacheOf(host);
  if (!cache.held || cache.held.meta !== raw || now - cache.held.at > TTL_MS) cache.held = { at: now, meta: raw, fields: new Map(), keys: new Map() };
  const held = cache.held;
  for (const field of fields) {
    if (!held.fields.has(field)) held.fields.set(field, await readField(kv, gen, field));
  }
  let scale = 1;
  let coverage = 1;
  let scenes: number;
  // What the stored counts are counts of: a promoted partial tally was scaled to its walk.
  let sampled: number;
  if (gen === "live") {
    coverage = meta.live!.coverage;
    scenes = meta.live!.expected ?? meta.live!.scenes;
    sampled = meta.live!.fromStart ? meta.live!.scenes : scenes;
  } else {
    const next = meta.next!;
    const expected = next.expected && next.expected > next.scenes ? next.expected : next.scenes;
    coverage = next.scenes / expected;
    scale = expected / next.scenes;
    scenes = expected;
    sampled = next.scenes;
  }
  return {
    of: (field, value) => {
      const n = held.fields.get(field)?.[value] ?? 0;
      return n > 0 ? Math.max(1, Math.round(n * scale)) : 0;
    },
    share: (field, value) => (sampled > 0 ? Math.min(1, (held.fields.get(field)?.[value] ?? 0) / sampled) : 0),
    coverage,
    scenes,
    keys: (field) => {
      const known = held.keys.get(field) ?? Object.keys(held.fields.get(field) ?? {});
      held.keys.set(field, known);
      return known;
    },
  };
}

/** Counts this sure tell "no Scene" from "a few": a value with 0 is then left out of lists. */
export const SURE_COVERAGE = 0.9;
