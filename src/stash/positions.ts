// Where each page of a Scene list starts, shared by every Ether instance (2026-11-22).
//
// **Why.** Ether hands each request the instance idle longest, so a list's page 2 usually lands
// on another instance than page 1. Positions were kept per instance only: a cold instance asked
// for page N walked (or cursor-paged through Ether) pages 1…N again, so page N cost N pages of
// rows. Measured with the test library (`src/testing/search-cost.ts`), "petit brunete outdoors"
// read 6,161 rows on page 1 and 36,961 on page 6. Now each list's positions live in this
// instance's memory and in KV, so any instance resumes where the last page ended: a page costs
// its own rows.
//
// **What is kept, per viewer** (Ether applies the viewer's Rules to every browse, so a list's
// positions are the viewer's) **and per list** (its query and page size): how it is paged (walked,
// or answered by Ether), the walk's estimated count, where each recent page starts, the count,
// whether that count is exact (Ether's, or what a walk listed once it reached the end), and the
// Scene ids of the last few pages, so a page asked again (StashFlow re-asks a list it returns to)
// is one browse of those ids. All of it is held while the library is unchanged (`Library.stamp`:
// Ether's library size, the catalogue job's last finished run and the last Scene written). After
// that the places alone are (`placesOf`): Ether's cursor names the sort value and the item a page
// starts after, not how many come before (`browseKeysetWhere`, `pluginitems/browse.go`,
// v0.4.2-beta.10), so a page starts after the last Scene shown whatever left, moved or came. Not so
// where the plugin filters a list by the date added: there a place is a cursor and a number of
// matches to pass over (`after`, `paging.ts`), and a Scene that leaves that stretch costs another
// its turn, one that joins it shows one again, until page 1 is asked. While Scenes are rewritten the stamp moves
// about once in five minutes for days, and a page deep in a list is read from its place all the
// same. Page 1 asked again starts the list afresh. A page that shows the library is not the stamp's
// leaves the places of what was held under it (`forget`, `paging.ts`).
//
// **Storage.** `BUCKETS` KV keys (`stash/walk/<n>`), a list in the one its key hashes to, at most
// `PER_BUCKET` lists each (the least recently used goes), `KEEP_PAGES` positions and `KEEP_IDS`
// pages of ids a list: a few KB a key, read at most once and written at most once a request.

import type { Host } from "../host.ts";
import { viewerScope } from "./exact.ts";
import { instanceMemory } from "../instance-memory.ts";

/**
 * Where a page starts: an Ether cursor ("" for the first), and how many matches of that batch came
 * before: 0 but where no cursor names the last Scene shown (`afterScene`, `paging.ts`). Of a random order (`spreadPage`, `random-scenes.ts`): how many lots of stretches were read, as
 * text, and how many Scenes of the next lot came before.
 */
export interface Position {
  cursor: string;
  skip: number;
  /** Oldest first: 1 while dated Scenes are listed, 2 for the undated ones after them. */
  phase: 1 | 2;
  /** A random order's page asked before those above it: about where it starts, not where the page above ends. */
  about?: true;
}

/** A page of a random order there was no time to fill: asked again, it goes on from here. */
export interface SoFar {
  page: number;
  /** Where the page starts. */
  at: Position;
  /** The next lot to read, and the next one above the start when the page is being filled from there (`Position.about`). */
  read: number;
  up?: number;
  /** The Scenes found, in their order. */
  ids: string[];
}

/** How a list is paged: walked (filtered here), or answered by Ether (its facets, or a text search). */
export type Mode = "walk" | "plain" | "undated-last" | "text";

/** One list, as remembered. */
export interface Remembered {
  stamp: string;
  mode?: Mode;
  /** A walked list's estimated count (`walkCount`), so a later page need not estimate again; a random order's, by which `total` stands. */
  est?: number;
  /** `known[p - 1]` is where page p starts; null past the end; undefined not known. */
  known: (Position | null | undefined)[];
  total: number;
  /** `total` is exact: Ether's, or what a walk listed once it reached the end. */
  exact?: boolean;
  /** Ether gave the list's total (`total` is Ether's count of the query, not a walk's). */
  ether?: boolean;
  /** Some places were reached in the library as it was before: how many Scenes come before them now is not known. */
  older?: true;
  /** The share of the library's Scenes a list keeps, as found by trying some of them (`triedShare`, `random-scenes.ts`). */
  share?: number;
  /** A random order's places to a stretch: kept, since its positions mean nothing under another number. */
  step?: number;
  sofar?: SoFar;
  /** The Scene ids of recent pages, by page. Of a random order: those its lot of stretches still held where the page starts. */
  pages: Map<number, string[]>;
}

export const BUCKETS = 32;
const PREFIX = "stash/walk/";
const PER_BUCKET = 8;
const KEEP_PAGES = 12;
const KEEP_IDS = 3;
/** Lists held in an instance's memory, at most. */
const MAX_IN_MEMORY = 200;

type Stored = {
  k: string;
  st: string;
  at: number;
  m?: Mode;
  e?: number;
  /** Page → [cursor, skip, phase, about], or 0 past the end. */
  p: Record<string, [string, number, 1 | 2, 1?] | 0>;
  /** `share`, `step`, `sofar`. */
  s?: number;
  c?: number;
  f?: SoFar;
  t: number;
  x?: 1;
  r?: 1;
  o?: 1;
  i?: Record<string, string[]>;
};

/** This instance's lists, by full key (viewer and list). */
const memoryOf = instanceMemory(() => new Map<string, Remembered>());
/** Buckets read in this request (the host object is new each request). */
const read = new WeakMap<object, Map<string, Stored[]>>();

/** FNV-1a: a string's bucket. */
function bucketOf(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return PREFIX + (h % BUCKETS);
}

const fullKey = (host: Host, list: string) => `${viewerScope(host)}|${list}`;

function fromStored(s: Stored): Remembered {
  const known: (Position | null | undefined)[] = [];
  for (const [page, v] of Object.entries(s.p ?? {})) known[Number(page) - 1] = v === 0 ? null : { cursor: v[0], skip: v[1], phase: v[2], ...(v[3] ? { about: true } : {}) };
  const pages = new Map<number, string[]>();
  for (const [page, ids] of Object.entries(s.i ?? {})) pages.set(Number(page), ids);
  return { stamp: s.st, ...(s.m ? { mode: s.m } : {}), ...(s.e !== undefined ? { est: s.e } : {}), known, total: s.t, ...(s.x ? { exact: true } : {}), ...(s.r ? { ether: true } : {}), ...(s.o ? { older: true as const } : {}), ...(s.s !== undefined ? { share: s.s } : {}), ...(s.c !== undefined ? { step: s.c } : {}), ...(s.f ? { sofar: s.f } : {}), pages };
}

function toStored(k: string, r: Remembered): Stored {
  const p: Stored["p"] = {};
  const at = r.known.flatMap((v, i) => (v === undefined || i === 0 ? [] : [i]));
  for (const i of at.slice(-KEEP_PAGES)) {
    const v = r.known[i]!;
    p[String(i + 1)] = v === null ? 0 : v.about ? [v.cursor, v.skip, v.phase, 1] : [v.cursor, v.skip, v.phase];
  }
  const i: Record<string, string[]> = {};
  for (const page of [...r.pages.keys()].sort((a, b) => a - b).slice(-KEEP_IDS)) i[String(page)] = r.pages.get(page)!;
  return { k, st: r.stamp, at: Date.now(), ...(r.mode ? { m: r.mode } : {}), ...(r.est !== undefined ? { e: r.est } : {}), p, t: r.total, ...(r.exact ? { x: 1 as const } : {}), ...(r.ether ? { r: 1 as const } : {}), ...(r.older ? { o: 1 as const } : {}), ...(r.share !== undefined ? { s: r.share } : {}), ...(r.step !== undefined ? { c: r.step } : {}), ...(r.sofar ? { f: r.sofar } : {}), ...(Object.keys(i).length ? { i } : {}) };
}

async function readBucket(host: Host, bucket: string): Promise<Stored[]> {
  let mine = read.get(host);
  if (!mine) read.set(host, (mine = new Map()));
  const held = mine.get(bucket);
  if (held) return held;
  let list: Stored[] = [];
  try {
    const raw = await host.kv.get(bucket);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (Array.isArray(parsed)) list = parsed as Stored[];
  } catch {
    // Unreadable: as if empty.
  }
  mine.set(bucket, list);
  return list;
}

/**
 * A list as this instance or another left it, under this library stamp: from memory when it holds
 * where `page` starts (or that page's ids), else from KV. A random order's always from both: another
 * instance may have read further into a page this one was refused.
 */
export async function recall(host: Host, list: string, stamp: string, page: number): Promise<Remembered | undefined> {
  const key = fullKey(host, list);
  const mine = memoryOf(host).get(key);
  const fresh = mine && mine.stamp === stamp ? mine : undefined;
  if (fresh && fresh.step === undefined && (page <= 1 || fresh.known[page - 1] !== undefined || fresh.pages.has(page))) return fresh;
  const stored = (await readBucket(host, bucketOf(key))).find((s) => s.k === key && s.st === stamp);
  if (!stored) return fresh;
  const kept = fromStored(stored);
  if (!fresh || fresh.step !== kept.step) return kept;
  if (kept.sofar && (!fresh.sofar || kept.sofar.page !== fresh.sofar.page || kept.sofar.ids.length >= fresh.sofar.ids.length)) fresh.sofar = kept.sofar;
  const sameEnd = fresh.step === undefined || fresh.est === kept.est;
  // Both: what either knows.
  kept.known.forEach((v, i) => {
    if (fresh.known[i] === undefined && (v !== null || sameEnd)) fresh.known[i] = v;
  });
  for (const [p, ids] of kept.pages) if (!fresh.pages.has(p)) fresh.pages.set(p, ids);
  if (kept.exact && !fresh.exact && sameEnd) {
    fresh.total = kept.total;
    fresh.exact = true;
  }
  fresh.ether ||= kept.ether;
  fresh.mode ??= kept.mode;
  fresh.est ??= kept.est;
  return fresh;
}

/** The stamp of a scroll's list (`scroll.ts`): its places are its own. */
export const scrollStamp = (id: string): string => `scroll ${id}`;
/** The stamp of a list whose places alone are left: no library's. */
const PLACES = "places";

/** The index in `known` of the nearest place at or before where this page starts; -1 when none is. */
export function nearestPlace(known: Remembered["known"], page: number): number {
  let at = Math.min(page, known.length) - 1;
  while (at >= 0 && !known[at]) at--;
  return at;
}

/** What of a list outlasts the library it was read in: how it is paged, and where its pages start. */
function placesOf(r: Remembered, stamp: string): Remembered | undefined {
  if (r.step !== undefined || r.stamp.startsWith(scrollStamp(""))) return undefined;
  const known = r.known.map((at) => at ?? undefined);
  if (!known.some((at, i) => i > 0 && at)) return undefined;
  return { stamp, ...(r.mode ? { mode: r.mode } : {}), known, total: 0, older: true, pages: new Map() };
}

/**
 * A list for a page past the first when nothing is held under this library stamp: its places as they
 * were reached under another, this instance's or KV's, whichever has one nearer the page.
 */
export async function recallPlaces(host: Host, list: string, stamp: string, page: number): Promise<Remembered | undefined> {
  if (page <= 1) return undefined;
  const key = fullKey(host, list);
  const mine = memoryOf(host).get(key);
  const stored = (await readBucket(host, bucketOf(key))).find((s) => s.k === key);
  const held = [stored && fromStored(stored), mine].flatMap((r) => (r ? (placesOf(r, stamp) ?? []) : []));
  return held.sort((a, b) => nearestPlace(b.known, page) - nearestPlace(a.known, page))[0];
}

/**
 * Forgets a list but for its places: this instance's memory of it (one per list, whatever its stamp)
 * and its KV record under `stamp`. What it holds was read while the library was not the one the
 * stamp names (a Rule changed what the Viewer can see, `paging.ts`). Another instance still holding
 * the list may write it back under that stamp; its own pages check the library before keeping a count.
 */
export async function forget(host: Host, list: string, stamp: string): Promise<void> {
  const key = fullKey(host, list);
  const memory = memoryOf(host);
  const mine = memory.get(key);
  const places = mine && placesOf(mine, PLACES);
  if (places) memory.set(key, places);
  else memory.delete(key);
  const bucket = bucketOf(key);
  try {
    const stored = await readBucket(host, bucket);
    const under = stored.find((s) => s.k === key && s.st === stamp);
    if (!under) return;
    const left = placesOf(fromStored(under), PLACES);
    const next = stored.flatMap((s) => (s !== under ? [s] : left ? [toStored(key, left)] : []));
    read.get(host)!.set(bucket, next);
    await host.kv.put(bucket, JSON.stringify(next));
  } catch {
    // Left in KV: it is read again only under this stamp.
  }
}

/** Keeps a list in memory, and in KV when `changed` (one write; a lost one only costs a walk). */
export async function keep(host: Host, list: string, value: Remembered, changed: boolean): Promise<void> {
  const key = fullKey(host, list);
  const memory = memoryOf(host);
  if (!memory.has(key) && memory.size >= MAX_IN_MEMORY) memory.delete(memory.keys().next().value!);
  memory.delete(key);
  memory.set(key, value);
  if (!changed) return;
  const bucket = bucketOf(key);
  try {
    const others = (await readBucket(host, bucket)).filter((s) => s.k !== key);
    const next = [...others.sort((a, b) => b.at - a.at).slice(0, PER_BUCKET - 1), toStored(key, value)];
    read.get(host)!.set(bucket, next);
    await host.kv.put(bucket, JSON.stringify(next));
  } catch {
    // Walked again next time.
  }
}
