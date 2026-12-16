// Every Pack listed, kept for good (spec "Durable Pack store"): its video files and its release in a
// durable blob of its own (`PackStore`), which its Pack index entry points to (`pack-index.ts`), so a
// second Scene from the same Pack is matched without listing it again. The prepare job's pack steps
// (`pack-leads.ts`), Favourites' Packs and the Release store's short Pack Releases (`store.ts`) read
// it.

import type { Host, ReleaseFile } from "../host.ts";
import { toBytes } from "../sources/bytes.ts";
import { blobRef } from "../stash/images.ts";
import { isQuotaError } from "../storage.ts";
import { PackIndex, spanOf, type PackSpan } from "./pack-index.ts";
import { isVideoFile } from "./pack-rule.ts";
import { keptKey, withoutIndexerKey, type Candidate } from "./search.ts";

/** At most this many video files are remembered per pack. */
export const MAX_REMEMBERED_FILES = 1500;

/** One remembered pack, as its durable blob holds it: its key, its video files as `[index, path, size]`, and its release. */
interface PackRecord {
  /** The pack's `keptKey`, so no two packs' blobs share bytes, and so a ref. */
  key: string;
  /** A file inside an archive set carries a fourth element, 1 (`ReleaseFile.insideArchive`). */
  files: ([number, string, number] | [number, string, number, 1])[];
  /** The pack's release, to open it again without a search (`packRelease`, `knownPacks`). */
  release: Candidate;
}

/** What of a pack's release is kept to open it again: its name, info hash, NZB or torrent reference, and indexer. */
export function packRelease(c: Candidate): Candidate {
  const out: Candidate = {};
  for (const k of ["title", "infoHash", "magnet", "nzbRef", "torrentRef", "indexer", "indexerId", "size"] as const) {
    if (c[k] !== undefined) (out as Record<string, unknown>)[k] = c[k];
  }
  // Never an indexer's API key in storage: Ether's `r1:` references carry none, and are kept as they are.
  if (out.nzbRef) out.nzbRef = withoutIndexerKey(out.nzbRef);
  return out;
}

/** A pack read before: its release and its video files (`PackStore.withRelease`, `knownPacks`). */
export interface ReadPack {
  release: Candidate;
  files: ReleaseFile[];
}

const filesOf = (record: PackRecord): ReleaseFile[] => record.files.map(([index, path, size, inside]) => ({ index, path, size, ...(inside ? { insideArchive: true } : {}) }));

/** Blobs are deleted, the Packs used longest ago first, once a new one would pass this share of either durable quota… */
export const DURABLE_HIGH = 0.95;
/** …until this share is left. */
export const DURABLE_LOW = 0.9;
/** A Pack read again this long after its last use is marked used (`PackSpan.u`): one index write a day at most. */
const TOUCH_MS = 24 * 60 * 60 * 1000;

/** JSON in ASCII alone (`\uXXXX` escapes), so Ether's `cache.open` answers it as text and no UTF-8 decoder is needed. */
const asciiJson = (value: unknown) => JSON.stringify(value).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

function asciiOf(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return out;
}

const usedAt = (span: PackSpan) => span.u ?? span.at;

/**
 * Every Pack listed, kept for good (spec "Durable Pack store"): its video files and its release in
 * a durable blob of its own (Ether #856, `permissions.storage: "durable"`), which its Pack index
 * entry points to (`PackSpan.b`). Nothing is deleted when a Pack stops playing; the Packs used
 * longest ago are deleted, with their index entries, only near the durable quota (`makeRoom`).
 */
export class PackStore {
  private readonly host: Pick<Host, "kv" | "cache">;
  private readonly index: PackIndex;
  constructor(host: Pick<Host, "kv" | "cache">) {
    this.host = host;
    this.index = new PackIndex(host);
  }

  private async read(key: string): Promise<{ span: PackSpan; record: PackRecord } | null> {
    const span = await this.index.get(key).catch(() => null);
    const cache = this.host.cache;
    if (!span?.b || !cache) return null;
    let record: PackRecord;
    try {
      record = JSON.parse(asciiOf(toBytes(await cache.open(span.b)))) as PackRecord;
      if (!Array.isArray(record.files) || !record.release) return null;
    } catch {
      return null;
    }
    return { span, record };
  }

  /** A pack's files by its `releaseKey`, marking it used at `now`. An NZB pack is kept under its `keptKey` (no API key). */
  async get(releaseKeyOfPack: string, now: number = Date.now()): Promise<ReleaseFile[] | null> {
    const key = keptKey(releaseKeyOfPack);
    const got = await this.read(key);
    if (!got) return null;
    await this.touch(key, now);
    return filesOf(got.record);
  }

  /** A pack's files and release by its `keptKey`, as the pack index names it (`PackIndex.all`). */
  async withRelease(key: string): Promise<ReadPack | null> {
    const got = await this.read(key);
    return got ? { files: filesOf(got.record), release: got.record.release } : null;
  }

  /** Mark a pack used at `now`: the Packs used longest ago are the first deleted. */
  async touch(key: string, now: number): Promise<void> {
    const span = await this.index.get(key).catch(() => null);
    if (!span || now - usedAt(span) < TOUCH_MS) return;
    // Packs whose entries made room for it go with their blobs, as in `put`.
    const dropped = await this.index.put(key, { ...span, u: now }).catch(() => [] as string[]);
    for (const old of dropped) await this.deleteBlob(old);
  }

  /** Keep a pack's listing and its entry in the Pack index; answers the entry. */
  async put(releaseKeyOfPack: string, files: ReleaseFile[], now: number, candidate: Candidate): Promise<PackSpan> {
    const key = keptKey(releaseKeyOfPack);
    const record: PackRecord = {
      key,
      files: files.filter(isVideoFile).slice(0, MAX_REMEMBERED_FILES).map((f) => (f.insideArchive ? [f.index, f.path, f.size, 1] : [f.index, f.path, f.size])),
      release: packRelease(candidate),
    };
    const span = spanOf(candidate.title ?? "", files, now);
    const text = asciiJson(record);
    const ref = await this.save(key, text);
    const before = await this.index.get(key).catch(() => null);
    // Not kept: its days alone, for a Play's order of packs to list, marked as refused (`r`).
    if (ref) Object.assign(span, { b: ref, z: text.length, u: now });
    else span.r = 1;
    const dropped = await this.index.put(key, span);
    if (ref && before?.b && before.b !== ref) dropped.push(before.b);
    for (const old of dropped) await this.deleteBlob(old);
    return span;
  }

  /** The blob written, with room made near the quota; null when Ether refuses it (no permission, still full). */
  private async save(key: string, text: string): Promise<string | null> {
    const cache = this.host.cache;
    if (!cache) return null;
    // The fourth argument is what makes it durable: a wrapper that drops it stores an evictable blob.
    const put = async () => blobRef(await cache.put("", "pack.json", { body: text }, { durable: true })) ?? null;
    try {
      await this.makeRoom(key, text.length, false);
      return await put();
    } catch (caught) {
      if (!isQuotaError(caught)) return null;
    }
    try {
      await this.makeRoom(key, text.length, true);
      return await put();
    } catch {
      return null;
    }
  }

  /**
   * Near either durable quota (`DURABLE_HIGH`, or `force` after a refusal), delete the Packs used
   * longest ago, and their index entries, until a blob of `size` leaves `DURABLE_LOW` of it used.
   */
  private async makeRoom(key: string, size: number, force: boolean): Promise<void> {
    const usage = await this.host.cache!.usage({ durable: true });
    const near = usage.bytes + size > DURABLE_HIGH * usage.quotaBytes || usage.files + 1 > DURABLE_HIGH * usage.quotaFiles;
    if (!near && !force) return;
    let bytes = usage.bytes + size - DURABLE_LOW * usage.quotaBytes;
    let count = usage.files + 1 - DURABLE_LOW * usage.quotaFiles;
    // As stored now: another job may have used or written a pack since this store read the index.
    const oldest = (await this.index.all(true)).filter(([k, span]) => span.b && k !== key).sort(([, a], [, b]) => usedAt(a) - usedAt(b));
    const gone: string[] = [];
    for (const [k, span] of oldest) {
      if (bytes <= 0 && count <= 0) break;
      await this.deleteBlob(span.b!);
      gone.push(k);
      bytes -= span.z ?? 0;
      count--;
    }
    await this.index.remove(gone);
  }

  private async deleteBlob(ref: string): Promise<void> {
    try {
      await this.host.cache?.delete(ref);
    } catch {
      // Already gone, or Ether refused: the index no longer points to it either way.
    }
  }
}
