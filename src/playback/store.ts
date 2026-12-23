// The Releases found for each Scene, kept in plugin storage.
//
// Ether's plugin storage allows 10,000 keys and 50 MiB (v0.3.15). One key per Scene would run out
// of keys at 10,000 Available Scenes, so records are grouped into 256 keys by the first two hex
// digits of the Scene's id (`releases/a3`).
//
// **Budget (measured 2026-11-20, `scripts/measure-storage.ts`):** a searched Scene with 5 Releases
// takes about 1,460 bytes, 1 Release 390, nothing found 120; 20 Releases put aside add about 900.
// Each key
// holds at most `RELEASE_BUCKET_BYTES` (32 MiB in all, about 23,000 Scenes with 5 Releases each):
// past that, Scenes with nothing found and then those used longest ago are dropped, and searched
// again when next played (`trim`).
//
// **A Pack Release is kept short** (`PackFileRef`, spec "Short Pack Releases"): the Pack's key,
// the chosen file's index and what the checks found, about 100 bytes against about 360 in full.
// The Pack's name, info hash or NZB reference and indexer, and the file's path and size, are read
// from the Pack's durable blob (`PackStore`) when the record is read, so every reader and writer
// of a record (Play, Recheck, the length check, the menus) sees whole Releases. A Pack whose blob
// is gone takes its Releases with it; a Scene left with none is searched again when next played.
// A Pack file the blob does not hold is kept in full.
//
// **Two writes** (play-tiers ticket 14, grilling notes decision 8), each on the latest record, read
// in the same pass as its key is written: `searched` puts a search's outcome in place of the
// record's search part and keeps the rest (`Searched`), and `update` makes any other change. No
// caller writes a whole record it read earlier.

import type { Host, KvService } from "../host.ts";
import type { WhyCounts } from "../matching/rule-f.ts";
import { isQuotaError, RELEASE_BUCKET_BYTES, StorageFull } from "../storage.ts";
import { PackStore, type ReadPack } from "./pack-store.ts";
import { PutAside } from "./put-aside.ts";
import { debridTorrent, hashText, keptKeyOf, type Candidate } from "./search.ts";
import { startsAtOnce } from "./readiness.ts";

/** What the add-on remembers about one Scene. */
export interface SceneReleases {
  /** Best first; empty when the last search found nothing. */
  releases: Candidate[];
  /**
   * When this record's Releases were last refreshed (ms): a search, the recent-release feed's new
   * Release, a Pack Match. Recheck's due date, `trim`'s order, resolve's revisit and the prepare
   * job's gate read it. 0: searched again when next played.
   */
  checkedAt: number;
  /**
   * When a search last ran for the Scene (ms; play-tiers decision 29): only the prepare job's search
   * sets it, and only for a Play's (`SearchState.savedOnly`). What asks whether the Scene was searched
   * reads it: Prepared ahead, opening a Scene, a Play's "nothing found" and the prepare job's repeat.
   * Absent: never searched.
   */
  searchedAt?: number;
  /** When the add-on last handed these Releases to Ether (ms), for the 15-minute rule. */
  servedAt?: number;
  /** The last search failed (indexers unreachable), as opposed to finding nothing. */
  failed?: boolean;
  /**
   * What the Scene has put aside (`put-aside.ts`): Releases, or Packs' files, that failed to play,
   * that Ether found incomplete or that are the wrong length, skipped by later searches. Kept in
   * the bucket as `excluded` (`PutAside.stored`).
   */
  putAside?: PutAside;
  /** When the torrents' debrid cache state was last asked again on a revisit (ms; `REVISIT_CHECK_MS`). */
  cacheCheckedAt?: number;
  /** When the Hint provider was last asked and had nothing new (ms). */
  hintedAt?: number;
  /** Release names the Hint provider gave, searched by exact name when its torrents fail. */
  hintNames?: string[];
  /**
   * The Hint provider's torrents when the debrid service did not have them cached: kept for the
   * search to rank with what it finds, instead of being played first. At most 5.
   */
  hintReleases?: Candidate[];
  /** The Release whose running time was checked and fitted (`lengthKey`, `length-check.ts`). */
  lengthChecked?: string;
  /** When the recheck last looked at this Available Scene (ms; `recheck.ts`, weekly). */
  recheckedAt?: number;
  /** Why the last search kept nothing (`MissNote`); absent when something was kept. */
  miss?: MissNote;
  /**
   * Handed over while the prepare job was still going (2026-11-26): the first Releases known to
   * play (a debrid-cached torrent, an NZB Ether checked), so Play starts at once. The job replaces
   * it with the full ranked record when it ends.
   */
  provisional?: boolean;
}

/**
 * What a search that kept nothing saw (2026-11-22), for finding out why Scenes are not found:
 * read from storage by a measurement, never shown to Viewers. About 1.2 KB at most.
 */
export interface MissNote {
  /** Searches made, and results they returned that did not Match the Scene. */
  searches: number;
  unmatched: number;
  /** Results that Matched, and of those how many could play now (cached torrents, NZBs). */
  matched: number;
  playable: number;
  /** NZBs Ether found incomplete. */
  bad: number;
  /** NZBs whose running time was not the Scene's (#926), when any. */
  wrongLength?: number;
  /** The unmatched results by why the Match rule refused them (`Why`), when any. */
  why?: WhyCounts;
  /** Unmatched results that look close (a performer's or the Studio's name), at most 6, as `"<why>: <name>"`. */
  near?: string[];
  /** The pack search's note (`packNoteOf`), when packs were looked for. */
  packs?: string;
}

/** At most this many hint names are kept per Scene. */
export const MAX_HINT_NAMES = 5;

const PREFIX = "releases/";

/**
 * The storage key for a Scene: one of 256, from an FNV-1a hash of its whole id (2026-11-27). Until
 * then it was the id's first two hex digits, but StashDB's newer ids are time-ordered (UUIDv7) and
 * all begin `01`: every recent Scene shared one key, which sat at `RELEASE_BUCKET_BYTES` and kept
 * dropping Available Scenes' records (54 of 429 on live) while the other 194 keys held about 1 KiB.
 */
export function bucketOf(sceneId: string): string {
  const id = sceneId.toLowerCase();
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return PREFIX + ((h >>> 0) & 0xff).toString(16).padStart(2, "0");
}

/**
 * Whether a Scene's Releases start at once (`startsAtOnce`, `readiness.ts`), which is what Available
 * (StashFlow's Organized) promises. Reads a short Pack Release without its blob.
 */
export function startsNow(record: { releases: Kept[] } | null | undefined): boolean {
  if (!record) return false;
  return record.releases.some((kept) => startsAtOnce(isRef(kept) ? stateOfRef(kept) : kept));
}

/**
 * A Pack Release as kept: the Pack's `keptKey` (its Pack index entry names its durable blob), the
 * chosen file's index, and its state (`readiness.ts`: `c`, `ok` and `at`, `u`) and the length
 * check's probe, with what ranks it (score, resolution). Read back whole by `ReleaseStore.get`.
 */
export interface PackFileRef {
  /** The Pack's `keptKey`: `h:<info hash>`, `t:<Ether's torrent descriptor>` or `n#<hash>`. */
  p: string;
  /** The file's index in the Pack. */
  i: number;
  /** A hash of the file's path, for a file inside an archive set: the set's files share one index. */
  h?: string;
  /** A torrent the debrid service holds. */
  c?: 1;
  /** A good NZB, and when it was found so (`Candidate.usenetOk`, `usenetCheckedAt`). */
  ok?: boolean;
  at?: number;
  /** An NZB a finished pass could not reach, from when (`Candidate.usenetMissedAt`). */
  u?: number;
  s?: number;
  r?: number;
  /** The file's facts, once its running time was checked (`Candidate.probe`). */
  pr?: Candidate["probe"];
}

/** A Release as a record keeps it: whole, or a Pack file in short. */
type Kept = Candidate | PackFileRef;
type KeptRecord = Omit<SceneReleases, "releases" | "putAside"> & { releases: Kept[]; excluded?: string[] };

const isRef = (kept: Kept): kept is PackFileRef => typeof (kept as PackFileRef).p === "string";

/** A short Pack Release's state, as `startsNow` reads it without its blob. */
const stateOfRef = (ref: PackFileRef): Candidate =>
  ref.p.startsWith("h:")
    ? { infoHash: ref.p.slice(2), cached: ref.c === 1 }
    : ref.p.startsWith("t:")
      ? { torrentRef: ref.p.slice(2), cached: ref.c === 1 }
      : { nzbRef: ref.p, ...usenetStateOf(ref) };

/** A short NZB Release's state as a Release carries it. */
const usenetStateOf = (ref: PackFileRef): Pick<Candidate, "usenetOk" | "usenetCheckedAt" | "usenetMissedAt"> => ({
  ...(ref.ok !== undefined && ref.at !== undefined ? { usenetOk: ref.ok, usenetCheckedAt: ref.at } : {}),
  ...(ref.u !== undefined ? { usenetMissedAt: ref.u } : {}),
});

/** The Pack keys a short Release may name: a torrent's info hash or Ether's descriptor, an NZB's hashed link. */
const shortable = (key: string) => key.startsWith("h:") || key.startsWith("t:") || key.startsWith("n#");

/** A Pack's file in short, when the Pack's blob holds it; null otherwise (kept in full). */
function refOf(c: Candidate, pack: ReadPack | null): PackFileRef | null {
  if (!pack || c.fileIndex === undefined || !c.file) return null;
  const file = pack.files.find((f) => f.index === c.fileIndex && f.path === c.file);
  if (!file) return null;
  const ref: PackFileRef = { p: keptKeyOf(c), i: file.index };
  if (file.insideArchive) ref.h = hashText(file.path);
  if (debridTorrent(c) && c.cached === true) ref.c = 1;
  if (c.usenetOk !== undefined && c.usenetCheckedAt !== undefined) Object.assign(ref, { ok: c.usenetOk, at: c.usenetCheckedAt });
  if (c.usenetMissedAt !== undefined) ref.u = c.usenetMissedAt;
  if (c.score !== undefined) ref.s = c.score;
  if (c.resolution !== undefined) ref.r = c.resolution;
  if (c.probe !== undefined) ref.pr = c.probe;
  return ref;
}

/** A short Pack Release whole again, from its Pack's blob; null when the blob no longer holds it. */
function opened(ref: PackFileRef, pack: ReadPack | null): Candidate | null {
  const file = pack?.files.find((f) => f.index === ref.i && (ref.h ? f.insideArchive === true && hashText(f.path) === ref.h : !f.insideArchive));
  if (!pack || !file) return null;
  const c: Candidate = { ...pack.release, fileIndex: file.index, file: file.path, fileSize: file.size };
  if (file.insideArchive) c.insideArchive = true;
  if (debridTorrent(c)) c.cached = ref.c === 1;
  Object.assign(c, usenetStateOf(ref));
  if (ref.s !== undefined) c.score = ref.s;
  if (ref.r !== undefined) c.resolution = ref.r;
  if (ref.pr !== undefined) c.probe = ref.pr;
  return c;
}

/** Only what is needed to play and rank a Release again, so records stay small. */
function compact(c: Candidate): Candidate {
  const out: Candidate = {};
  for (const k of ["infoHash", "magnet", "nzbRef", "torrentRef", "fileIndex", "file", "fileSize", "insideArchive", "downloadRefused", "title", "size", "seeders", "cached", "cachedBy", "indexer", "score", "resolution", "probe"] as const) {
    if (c[k] !== undefined && c[k] !== null) (out as Record<string, unknown>)[k] = c[k];
  }
  // An NZB's state (`readiness.ts`).
  if (c.usenetOk !== undefined && c.usenetCheckedAt !== undefined) Object.assign(out, { usenetOk: c.usenetOk, usenetCheckedAt: c.usenetCheckedAt });
  if (c.usenetMissedAt !== undefined) out.usenetMissedAt = c.usenetMissedAt;
  // A magnet is only needed when there is no info hash to rebuild it from.
  if (out.infoHash) delete out.magnet;
  // Ether's torrent descriptor is only needed when there is nothing else to open the torrent by.
  if (out.infoHash || out.magnet) delete out.torrentRef;
  return out;
}

/** When a record was last used: played, searched or hinted (ms). */
const lastUsed = (r: KeptRecord) => Math.max(r.servedAt ?? 0, r.checkedAt ?? 0, r.hintedAt ?? 0);

/**
 * Drop records from a bucket until its JSON is at most `target` characters: Scenes with nothing
 * found first (cheapest to find again), then the ones used longest ago. `keep` (one id or several)
 * is never dropped.
 * Returns how many were dropped.
 */
export function trim(bucket: Record<string, KeptRecord>, target: number, keep?: string | ReadonlySet<string>): number {
  let size = JSON.stringify(bucket).length;
  if (size <= target) return 0;
  const order = Object.entries(bucket)
    .filter(([id]) => (typeof keep === "string" ? id !== keep : !keep?.has(id)))
    .sort(([, a], [, b]) => (a.releases.length > 0 ? 1 : 0) - (b.releases.length > 0 ? 1 : 0) || lastUsed(a) - lastUsed(b));
  let dropped = 0;
  for (const [id, record] of order) {
    if (size <= target) break;
    // The record's own text, its key and the comma: close enough to stop at the right place.
    size -= JSON.stringify(record).length + id.length + 4;
    delete bucket[id];
    dropped++;
  }
  return dropped;
}

/** The number of Scenes with a record and with Releases, from a bucket's text without parsing it. */
function countIn(raw: string): { scenes: number; available: number } {
  // `"releases":[` cannot appear inside a string value: JSON escapes the quotes there.
  const scenes = raw.split('"releases":[').length - 1;
  const empty = raw.split('"releases":[]').length - 1;
  return { scenes, available: scenes - empty };
}

/** A record as kept, with its Releases as kept (`ReleaseStore.kept`): the lists bounded, empty lists left out. */
function stored(record: SceneReleases, releases: Kept[]): KeptRecord {
  const excluded = record.putAside?.stored();
  const hintNames = record.hintNames?.slice(0, MAX_HINT_NAMES);
  const hintReleases = record.hintReleases?.slice(0, MAX_HINT_NAMES).map(compact);
  const { putAside: _p, ...rest } = record;
  const out: KeptRecord = {
    ...rest,
    releases,
    ...(excluded?.length ? { excluded } : {}),
    ...(hintNames?.length ? { hintNames } : {}),
    ...(hintReleases?.length ? { hintReleases } : {}),
  };
  if (!excluded?.length) delete out.excluded;
  if (!hintNames?.length) delete out.hintNames;
  if (!hintReleases?.length) delete out.hintReleases;
  return out;
}

/** A change to one Scene's latest record (null: none yet): the record to write, or null for none. */
type Change = (latest: SceneReleases | null) => SceneReleases | null | Promise<SceneReleases | null>;

/**
 * What a search, or a rebuild that stands in for one, puts in place of a record's search part
 * (`ReleaseStore.searched`): its Releases and when they were refreshed (`checkedAt`), when a search
 * ran (`searchedAt`: only a search sets it), whether it failed, why it kept nothing (`miss`), whether
 * it is a hand-over before the prepare job ends (`provisional`) and when it was handed over
 * (`servedAt`). What the record knew of the Releases it replaces goes with them (`recheckedAt`,
 * `lengthChecked`, `cacheCheckedAt`). The rest is kept from the latest record unless given here:
 * what is put aside, the Hint provider's names, when it was asked (`hintedAt`) and its torrents
 * nobody holds, which are used up only when the search ranked them (`hintsRanked`).
 */
export interface Searched {
  releases: Candidate[];
  checkedAt: number;
  searchedAt?: number;
  failed?: boolean;
  miss?: MissNote;
  provisional?: boolean;
  servedAt?: number;
  /** The search ranked the Hint provider's torrents with what it found: they are not kept. */
  hintsRanked?: boolean;
  putAside?: PutAside;
  hintedAt?: number;
  hintNames?: string[];
  hintReleases?: Candidate[];
}

/** The latest record with a search's part replaced (`Searched`). */
function afterSearch(latest: SceneReleases | null, s: Searched): SceneReleases {
  const record: SceneReleases = { releases: s.releases, checkedAt: s.checkedAt };
  const set = <K extends keyof SceneReleases>(k: K, v: SceneReleases[K] | undefined) => {
    if (v !== undefined) record[k] = v;
  };
  set("searchedAt", s.searchedAt);
  set("failed", s.failed);
  set("miss", s.miss);
  set("provisional", s.provisional);
  set("servedAt", s.servedAt);
  set("putAside", s.putAside ?? latest?.putAside);
  set("hintedAt", s.hintedAt ?? latest?.hintedAt);
  set("hintNames", s.hintNames ?? latest?.hintNames);
  set("hintReleases", s.hintReleases ?? (s.hintsRanked ? undefined : latest?.hintReleases));
  return record;
}

export class ReleaseStore {
  readonly kv: KvService;
  private readonly packStore: PackStore;
  /** Packs read for this store's records, by `keptKey`. */
  private readonly packs = new Map<string, Promise<ReadPack | null>>();
  constructor(host: Pick<Host, "kv" | "cache">) {
    this.kv = host.kv;
    this.packStore = new PackStore(host);
  }

  private async bucket(key: string): Promise<Record<string, KeptRecord>> {
    const raw = await this.kv.get(key);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as Record<string, KeptRecord>) : {};
    } catch {
      return {};
    }
  }

  private pack(key: string): Promise<ReadPack | null> {
    if (!this.packs.has(key)) this.packs.set(key, this.packStore.withRelease(key).catch(() => null));
    return this.packs.get(key)!;
  }

  /** A record whole: its put-aside list read (`PutAside.of`), short Pack Releases read from their Packs' blobs, each Pack marked used. */
  private async whole(kept: KeptRecord): Promise<SceneReleases> {
    const { excluded, ...rest } = kept;
    const record = { ...rest, ...(excluded?.length ? { putAside: PutAside.of(excluded) } : {}) } as Omit<SceneReleases, "releases"> & { releases: Kept[] };
    if (!record.releases.some(isRef)) return record as SceneReleases;
    const releases: Candidate[] = [];
    for (const kept of record.releases) {
      if (!isRef(kept)) {
        releases.push(kept);
        continue;
      }
      const c = opened(kept, await this.pack(kept.p));
      if (!c) continue;
      releases.push(c);
      await this.packStore.touch(kept.p, Date.now()).catch(() => undefined);
    }
    // A Scene whose only Releases were in Packs no longer kept is searched again when next played.
    return releases.length === 0 ? { ...record, releases, checkedAt: 0, searchedAt: undefined } : { ...record, releases };
  }

  /** A Release as kept: a Pack's file in short when its Pack's blob holds that file, else compacted. */
  private async kept(c: Candidate): Promise<Kept> {
    const key = c.file && c.fileIndex !== undefined ? keptKeyOf(c) : "";
    const ref = shortable(key) ? refOf(c, await this.pack(key)) : null;
    return ref ?? compact(c);
  }

  async get(sceneId: string): Promise<SceneReleases | null> {
    const record = (await this.bucket(bucketOf(sceneId)))[sceneId];
    return record ? this.whole(record) : null;
  }

  /**
   * A search's outcome in place of the record's search part (`Searched`), the rest of the latest
   * record kept: the six writes that rebuild a record (the prepare job's hand-over, end and failed
   * search; resolve's three rebuilds). `outcome` may be a function of the latest record, answering
   * null to write nothing. Answers the record written, or null.
   */
  async searched(sceneId: string, outcome: Searched | ((latest: SceneReleases | null) => Searched | null)): Promise<SceneReleases | null> {
    return this.write(sceneId, (latest) => {
      const s = typeof outcome === "function" ? outcome(latest) : outcome;
      return s ? afterSearch(latest, s) : null;
    });
  }

  /**
   * Any other change to the Scene's record: `change` is given the latest one (an empty one for a
   * Scene with none) and answers it changed, keeping what it does not change, or null to write
   * nothing. Answers the record written, or null.
   */
  async update(sceneId: string, change: (latest: SceneReleases) => SceneReleases | null | Promise<SceneReleases | null>): Promise<SceneReleases | null> {
    return this.write(sceneId, (latest) => change(latest ?? { releases: [], checkedAt: 0 }));
  }

  /**
   * `update` for several Scenes, each key read and written once (2026-11-25: the recheck job
   * touches dozens of Scenes that share a key).
   */
  async updateMany(changes: Map<string, (latest: SceneReleases) => SceneReleases | null>): Promise<void> {
    await this.writeMany(new Map([...changes].map(([id, change]) => [id, (latest: SceneReleases | null) => change(latest ?? { releases: [], checkedAt: 0 })])));
  }

  /**
   * Drops these Scenes' records, each key read and written once (Scenes removed from the Catalogue,
   * `scope/removal.ts`). Ether's KV has no conditional write, so a write of the same key between
   * this read and put (a Play's job recording another Scene) can be lost, or can put a removed
   * Scene's record back. Each key is written straight after it is read, and only when it held one
   * of these Scenes, to keep that rare. Both outcomes are harmless: a record is a cache of Releases
   * found, so a lost one is searched for again at that Scene's next Play or recheck (as a record
   * `trim` drops is), and a removed Scene's record is never read and is trimmed oldest first.
   */
  async forget(sceneIds: string[]): Promise<void> {
    const byKey = new Map<string, string[]>();
    for (const id of sceneIds) byKey.set(bucketOf(id), [...(byKey.get(bucketOf(id)) ?? []), id]);
    for (const [key, ids] of byKey) {
      const bucket = await this.bucket(key);
      const had = ids.filter((id) => id in bucket);
      if (had.length === 0) continue;
      for (const id of had) delete bucket[id];
      if (Object.keys(bucket).length === 0) await this.kv.delete(key);
      else await this.kv.put(key, JSON.stringify(bucket));
    }
  }

  private async write(sceneId: string, change: Change): Promise<SceneReleases | null> {
    return (await this.writeMany(new Map([[sceneId, change]]))).get(sceneId) ?? null;
  }

  /** Each Scene's latest record changed, each key read and written once; answers the records written. */
  private async writeMany(changes: Map<string, Change>): Promise<Map<string, SceneReleases>> {
    const byKey = new Map<string, [string, Change][]>();
    for (const [id, change] of changes) {
      const key = bucketOf(id);
      byKey.set(key, [...(byKey.get(key) ?? []), [id, change]]);
    }
    const written = new Map<string, SceneReleases>();
    for (const [key, entries] of byKey) {
      const bucket = await this.bucket(key);
      const keep = new Set<string>();
      for (const [id, change] of entries) {
        const latest = bucket[id] ? await this.whole(bucket[id]) : null;
        const record = await change(latest);
        if (!record) continue;
        bucket[id] = stored(record, await Promise.all(record.releases.map((c) => this.kept(c))));
        keep.add(id);
        written.set(id, record);
      }
      if (keep.size === 0) continue;
      trim(bucket, RELEASE_BUCKET_BYTES, keep);
      try {
        await this.kv.put(key, JSON.stringify(bucket));
      } catch (caught) {
        if (!isQuotaError(caught)) throw caught;
        // Storage is full of something else: give back half this key and try once more. If that
        // fails too the records are not kept; the Releases still play, and are searched for again.
        trim(bucket, RELEASE_BUCKET_BYTES / 2, keep);
        try {
          await this.kv.put(key, JSON.stringify(bucket));
        } catch (again) {
          if (!isQuotaError(again)) throw again;
        }
      }
    }
    return written;
  }

  /**
   * Free about `bytes` by halving buckets, starting at a random one so repeated calls spread out.
   * Only called when a put has already failed for quota. Returns the bytes freed.
   */
  async shed(bytes: number): Promise<number> {
    const start = Math.floor(Math.random() * 256);
    let freed = 0;
    for (let i = 0; i < 256 && freed < bytes; i++) {
      const key = PREFIX + ((start + i) % 256).toString(16).padStart(2, "0");
      const raw = await this.kv.get(key);
      if (!raw) continue;
      const bucket = await this.bucket(key);
      if (trim(bucket, raw.length / 2) === 0) continue;
      const text = JSON.stringify(bucket);
      try {
        await this.kv.put(key, text);
        freed += raw.length - text.length;
      } catch {
        // A smaller value cannot exceed the quota; a busy store is someone else's write.
      }
    }
    return freed;
  }

  /** How many Scenes have a record, and how many of those have Releases (reads all 256 keys). */
  async counts(): Promise<{ scenes: number; available: number }> {
    const total = { scenes: 0, available: 0 };
    for (let i = 0; i < 256; i++) {
      const raw = await this.kv.get(PREFIX + i.toString(16).padStart(2, "0"));
      if (!raw) continue;
      const c = countIn(raw);
      total.scenes += c.scenes;
      total.available += c.available;
    }
    return total;
  }

  /** Which of these Scenes are Available (`startsNow`), reading each bucket once. */
  async availability(sceneIds: string[]): Promise<Set<string>> {
    const byBucket = new Map<string, string[]>();
    for (const id of sceneIds) {
      const key = bucketOf(id);
      const list = byBucket.get(key);
      if (list) list.push(id);
      else byBucket.set(key, [id]);
    }
    const available = new Set<string>();
    for (const [key, ids] of byBucket) {
      // Most Scenes an import writes were never searched: a bucket that names none of them as a
      // key is not parsed (up to 128 KiB each, 0.2–6 s a page in QuickJS, measured 2026-11-21).
      const raw = await this.kv.get(key);
      if (!raw || !ids.some((id) => raw.includes(`"${id}":`))) continue;
      let bucket: Record<string, KeptRecord>;
      try {
        bucket = JSON.parse(raw) as Record<string, KeptRecord>;
      } catch {
        continue;
      }
      if (!bucket || typeof bucket !== "object") continue;
      for (const id of ids) if (startsNow(bucket[id])) available.add(id);
    }
    return available;
  }
}

/** How much `putMakingRoom` frees before trying again. */
export const ROOM_BYTES = 1024 * 1024;

/**
 * Put a value that must not be dropped (a Viewer's own data, the catalogue's state). If storage is
 * full, drop about 1 MiB of old Release records and try once more; then throw `StorageFull`.
 */
export async function putMakingRoom(kv: KvService, key: string, value: string): Promise<void> {
  try {
    await kv.put(key, value);
    return;
  } catch (caught) {
    if (!isQuotaError(caught)) throw caught;
  }
  await new ReleaseStore({ kv }).shed(ROOM_BYTES);
  try {
    await kv.put(key, value);
  } catch (caught) {
    if (isQuotaError(caught)) throw new StorageFull();
    throw caught;
  }
}
