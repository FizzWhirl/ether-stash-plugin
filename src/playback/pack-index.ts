// What each pack listed holds, in brief, so the next Scene lists the right pack first (2026-11-23).
//
// A pack's file list is kept in a durable blob of its own (`pack-store.ts`, `PackStore`), which this
// index points to (`b`). What decides which pack to list for a Scene is smaller: the pack's
// dates. Many SiteRips date every file (G-G 98% of 990 files, SCORE, PervMom, Bella da Semana
// 100%, live listings 2026-11-23); a performer's MegaPACK mostly does not. So each pack listed, by
// a Play or by the favourites job (`pack-favourites.ts`), leaves its title, its video count and the
// first and last day its files name, in `pack-index/<hex>` (16 keys, at most
// `PACK_INDEX_BUCKET_BYTES` each; past it the Packs used longest ago are dropped, their blobs with
// them, which room for more Packs than the durable quota's 10,000 makes rare). A pack whose days
// cover the Scene's date is listed first, one whose days are all elsewhere last, and a numbered
// series is listed from the part its known parts put the Scene's date in (`orderLeads`).

import type { Host, ReleaseFile } from "../host.ts";
import { yearIn } from "../matching/in-pack.ts";
import { datesIn } from "../matching/rule-f.ts";
import { isQuotaError } from "../storage.ts";
import { keptKey } from "./search.ts";

export const PACK_INDEX_PREFIX = "pack-index/";
/** 16 keys of this: 4 MiB, about 15,000 packs (about 270 bytes each with a blob's ref). */
export const PACK_INDEX_BUCKET_BYTES = 256 * 1024;
const DAY_MS = 86_400_000;
/** A Scene's date this close to a pack's first or last day counts as inside: release dates drift. */
export const SPAN_SLACK_DAYS = 3;

/** One pack, as listed: its title, when, its videos, and the days (UTC ms) its files name. */
export interface PackSpan {
  /** The pack's title, for its series and part (`packPart`). */
  t: string;
  at: number;
  /** Video files in the pack. */
  n: number;
  /** The first and last day the videos' names give; absent when none names a day. */
  lo?: number;
  hi?: number;
  /** Videos naming a day. */
  dated?: number;
  /** The durable blob holding the pack's files and release (`PackStore`), and its size in bytes. */
  b?: string;
  z?: number;
  /** When the pack was last used (listed, or read for a Scene); `at` until then. */
  u?: number;
  /**
   * 1: listed, but Ether refused its blob (no permission, still full), so its days alone are kept,
   * and it is not listed again.
   */
  r?: 1;
}

const VIDEO = /\.(?:mp4|m4v|mkv|avi|wmv|mov|webm|flv|mpe?g|ts)$/i;
const base = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** A listing in brief: its videos and the days they name (a day alone in a name, or a year). */
export function spanOf(title: string, files: ReleaseFile[], now: number): PackSpan {
  const videos = files.filter((f) => VIDEO.test(f.path));
  const span: PackSpan = { t: title, at: now, n: videos.length };
  let lo = Infinity;
  let hi = -Infinity;
  let dated = 0;
  for (const f of videos) {
    const days = datesIn(base(f.path));
    if (days.length === 0) continue;
    dated++;
    lo = Math.min(lo, ...days);
    hi = Math.max(hi, ...days);
  }
  // A few dated files among many undated ones say little about the rest.
  if (dated > 0 && dated >= videos.length / 2) {
    span.lo = lo;
    span.hi = hi;
    span.dated = dated;
  }
  return span;
}

/** Where a Scene's day falls for a pack: inside its days, outside them, or unknown (undated). */
export function coverOf(span: PackSpan | undefined, day: number | null): "in" | "out" | "unknown" {
  if (!span || day === null || span.lo === undefined || span.hi === undefined) return "unknown";
  const slack = SPAN_SLACK_DAYS * DAY_MS;
  return day >= span.lo - slack && day <= span.hi + slack ? "in" : "out";
}

/** A pack's year from its title (`WowGirls.2023.54Clips…MegaPACK`), else null. */
export const titleYear = (title: string) => yearIn(title);

function bucketOf(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return PACK_INDEX_PREFIX + (h % 16).toString(16);
}

type Bucket = Record<string, PackSpan>;

/** The packs listed so far, in brief. A cache: a write that does not fit is skipped. */
export class PackIndex {
  private readonly host: Pick<Host, "kv">;
  private readonly read = new Map<string, Promise<Bucket>>();
  constructor(host: Pick<Host, "kv">) {
    this.host = host;
  }

  /** A bucket, read once per `PackIndex` unless `reread` (another writer may have changed it since). */
  private bucket(name: string, reread = false): Promise<Bucket> {
    if (!reread && this.read.has(name)) return this.read.get(name)!;
    const got = (async () => {
      try {
        const raw = await this.host.kv.get(name);
        const parsed = raw ? (JSON.parse(raw) as unknown) : null;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
        return parsed as Bucket;
      } catch {
        return {};
      }
    })();
    this.read.set(name, got);
    return got;
  }

  /** A pack's entry by its `releaseKey` (kept as its `keptKey`, without an NZB link's API key). */
  async get(releaseKeyOfPack: string): Promise<PackSpan | null> {
    const key = keptKey(releaseKeyOfPack);
    return (await this.bucket(bucketOf(key)))[key] ?? null;
  }

  /** Entries for several packs, by `releaseKey`; packs not listed yet are left out. */
  async getMany(releaseKeys: string[]): Promise<Map<string, PackSpan>> {
    const out = new Map<string, PackSpan>();
    for (const rk of new Set(releaseKeys)) {
      const span = await this.get(rk);
      if (span) out.set(rk, span);
    }
    return out;
  }

  /** Every pack listed so far, by `keptKey`: 16 reads (`reread`: not the ones this `PackIndex` made before). */
  async all(reread = false): Promise<[string, PackSpan][]> {
    const out: [string, PackSpan][] = [];
    for (let i = 0; i < 16; i++) out.push(...Object.entries(await this.bucket(PACK_INDEX_PREFIX + i.toString(16), reread)));
    return out;
  }

  /**
   * Keep a pack's entry. One without a blob keeps the blob the pack had (`b`, `z`, `u`). Answers
   * the blobs of entries dropped to make room, for the caller to delete (`PackStore`).
   */
  async put(releaseKeyOfPack: string, span: PackSpan): Promise<string[]> {
    const key = keptKey(releaseKeyOfPack);
    const name = bucketOf(key);
    const bucket = { ...(await this.bucket(name, true)) };
    const before = bucket[key];
    bucket[key] = span.b || !before?.b ? span : { ...span, b: before.b, z: before.z, u: Math.max(before.u ?? before.at, span.at) };
    const used = (s: PackSpan) => s.u ?? s.at;
    const oldest = Object.entries(bucket).filter(([k]) => k !== key).sort(([, a], [, b]) => used(a) - used(b));
    const dropped: string[] = [];
    while (JSON.stringify(bucket).length > PACK_INDEX_BUCKET_BYTES && oldest.length > 0) {
      const [k, s] = oldest.shift()!;
      if (s.b) dropped.push(s.b);
      delete bucket[k];
    }
    await this.write(name, bucket);
    return dropped;
  }

  /** Drop packs' entries, by `keptKey`. */
  async remove(keys: string[]): Promise<void> {
    const byBucket = new Map<string, string[]>();
    for (const key of keys) byBucket.set(bucketOf(key), [...(byBucket.get(bucketOf(key)) ?? []), key]);
    for (const [name, gone] of byBucket) {
      const bucket = { ...(await this.bucket(name, true)) };
      for (const key of gone) delete bucket[key];
      await this.write(name, bucket);
    }
  }

  private async write(name: string, bucket: Bucket): Promise<void> {
    this.read.set(name, Promise.resolve(bucket));
    try {
      await this.host.kv.put(name, JSON.stringify(bucket));
    } catch (caught) {
      if (!isQuotaError(caught)) throw caught;
    }
  }
}
