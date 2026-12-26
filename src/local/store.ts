// The Local library's stored records (spec: docs/local-library/spec.md, "Local library").
//
// One record per file seen in a picked folder: where it is (root and path), what it was when last
// read (size and modified time, the change check), its probe, its fingerprints and, for a Local
// Scene's file, its MD5 (StashDB takes no MD5, grilling decision 22), its state, and the Scene it
// belongs to. A Scene index
// answers "which Local files does this Scene have" for Play, FindScene and the Available flag.
//
// A second index, of Missing files by Scene, answers "which Scenes still wait for a Missing file":
// such a Scene stays in the library through the Missing wait (spec story 62), though no longer
// Available through the file.
//
// Ether's plugin storage allows 10,000 keys, so each is grouped into 256 keys by an FNV-1a hash
// (`local/files/a3` by root and path, `local/scenes/a3` and `local/missing-scenes/a3` by Scene
// id), as the Release store is.

import type { KvService } from "../host.ts";
import type { StashScene } from "../stashdb/client.ts";
import { localSceneId } from "../catalogue/scene-id.ts";
import type { Fingerprints } from "./fingerprint.ts";

/** A file's place in the library. */
export type FileState =
  /** A video identified as a Scene: it is that Scene's Local file. */
  | "identified"
  /** Not a valid video (the probe failed `host_error`); not looked at again until it changes. */
  | "set-aside"
  /** A valid video that matched no StashDB Scene: the Local file of its own Local Scene (`sceneId`). */
  | "unmatched"
  /**
   * A Local file a healthy scan no longer finds (ticket 08): no longer counted as its Scene's file,
   * but kept, with `was` and `sceneId`, until it returns or the wait is over.
   */
  | "missing"
  /**
   * Removed from the library by the owner (ticket 10): no Scene's file, skipped by every scan at
   * this path, and a file with its contents (`contentKey`) anywhere is Ignored too. Keeps `was` and `sceneId`, so a
   * restore brings its Scene back.
   */
  | "ignored";

export interface Probe {
  durationSec: number;
  width?: number;
  height?: number;
  container?: string;
}

/** What the Local library page shows of the StashDB Scene a file was Matched to. */
export interface MatchedScene {
  title: string;
  studio?: string;
  date?: string;
}

/** A StashDB Scene as `LocalFileRecord.matched` keeps it. */
export function matchedScene(scene: StashScene): MatchedScene {
  const date = scene.release_date ?? scene.production_date ?? undefined;
  return { title: scene.title || scene.id, ...(scene.studio?.name ? { studio: scene.studio.name } : {}), ...(date ? { date } : {}) };
}

export interface LocalFileRecord {
  /** The picked folder, exactly as the owner's setting names it (Ether's `root`). */
  root: string;
  /** Relative to `root`, `/`-separated, as `folders.list` gives it. */
  path: string;
  size: number;
  /** Unix seconds, as `folders.list` gives it. */
  mtime?: number;
  state: FileState;
  probe?: Probe;
  /**
   * Lower-case hex, from Ether's background hash job: taken for a file that becomes a Local Scene
   * (its id), kept by a file moved or copied from one that had it, absent otherwise (#133).
   */
  md5?: string;
  /**
   * Its oshash and phash, from Ether (ticket 18), each once looked up on StashDB: null when Ether
   * could not give one, absent when not asked yet (the scan asks for both when it reads a file).
   */
  fingerprints?: Fingerprints;
  /** How it was identified: by a Fingerprint match, or by a name Match. */
  matchedBy?: "fingerprint" | "name";
  /** The Scene this file is a Local file of: a StashDB Scene (`identified`) or a Local Scene (`unmatched`). */
  sceneId?: string;
  /**
   * The StashDB Scene's title, Studio and date when this file was Matched to it, for the Local
   * library page (a page cannot read Ether's items). Absent on a Local Scene's file.
   */
  matched?: MatchedScene;
  /** When the scan last recorded it (ms). */
  seenAt: number;
  /** A Missing or Ignored file's state before it went or was removed. */
  was?: "identified" | "unmatched";
  /** When the owner removed it, Ignored (ms). */
  ignoredAt?: number;
  /** When it went Missing (ms). */
  missingSince?: number;
  /** The scans' healthy time (`ScanState.healthyMs`) when it went Missing: the wait counts from it. */
  missingAt?: number;
  /**
   * The unlisted or Missing file this one was taken for, moved here (ticket 09): same size and
   * duration, attached to its Scene at once. Kept, as it was, until this file's contents confirm the
   * move (then dropped) or disagrees (then it is put back, Missing, and this file is identified on
   * its own).
   */
  pairedWith?: LocalFileRecord;
  /** The StashDB Scene this file is a numbered part of, split off as its own Local Scene (#176, `parts.ts`). */
  partOf?: string;
}

/**
 * What tells a file's contents apart in the scan's checks (moved, copied, Ignored, read again;
 * #133): its oshash, which holds its size and its first and last 64 KiB, as Stash's own does; a
 * file under 64 KiB, which has none, by its MD5.
 */
export const contentKey = (r: { md5?: string; fingerprints?: Fingerprints }): string | undefined => r.fingerprints?.oshash ?? r.md5;

/** A file's own digits for the ids made from it (a source's, a picture's): its MD5's, else its oshash's. */
export const fileDigits = (r: { md5?: string; fingerprints?: Fingerprints }): string => r.md5 ?? r.fingerprints?.oshash ?? "";

/**
 * The Local Scene id a file makes: `local-` and its MD5; a file with none, identified by its oshash
 * alone (#133) and unfolded from a Scene StashDB deleted (`deleted.ts`), sixteen 0s and its oshash.
 * Null when it has neither.
 */
export function localSceneIdOf(r: { md5?: string; fingerprints?: Fingerprints }): string | null {
  if (r.md5) return localSceneId(r.md5);
  const oshash = r.fingerprints?.oshash;
  return oshash ? localSceneId("0".repeat(16) + oshash) : null;
}

const FILES = "local/files/";
const SCENES = "local/scenes/";
const MISSING_SCENES = "local/missing-scenes/";
const PARTS = "local/parts/";

/** 32-bit FNV-1a of a string's UTF-16 code units, unsigned. */
export function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** One of 256 buckets (two hex digits) by FNV-1a. */
export const fnvBucket = (text: string): string => (fnv1a(text) & 0xff).toString(16).padStart(2, "0");

/** A file's key inside its bucket: root and path, which cannot hold a NUL. */
const fileKey = (root: string, path: string) => `${root}\u0000${path}`;
const fileBucket = (root: string, path: string) => FILES + fnvBucket(fileKey(root, path));
const sceneBucket = (index: string, sceneId: string) => index + fnvBucket(sceneId.toLowerCase());

/** Whether a record is a Scene's Local file now: identified, or a Local Scene's own. */
export const isSceneFile = (r: LocalFileRecord): boolean => r.state === "identified" || r.state === "unmatched";

/** The Scene a record is a Local file of, if it is one (identified, or a Local Scene's own). */
export const sceneOfRecord = (r: LocalFileRecord | null | undefined) => (r && isSceneFile(r) ? r.sceneId : undefined);

/** The StashDB Scene a Local Scene's file was split from as a part (`parts.ts`). */
const partOfRecord = (r: LocalFileRecord | null | undefined) => (r?.state === "unmatched" ? r.partOf : undefined);

/** The Scene a Missing record still holds in the library. */
const sceneMissing = (r: LocalFileRecord | null | undefined) => (r?.state === "missing" ? r.sceneId : undefined);

type FileBucket = Record<string, LocalFileRecord>;
/** Scene id -> its files, as `[root, path]`. */
type SceneBucket = Record<string, [string, string][]>;

export function parse<T>(raw: string | null): T {
  if (!raw) return {} as T;
  try {
    const value = JSON.parse(raw) as unknown;
    return (value && typeof value === "object" ? value : {}) as T;
  } catch {
    return {} as T;
  }
}

export class LocalFileStore {
  private readonly kv: KvService;
  constructor(kv: KvService) {
    this.kv = kv;
  }

  async get(root: string, path: string): Promise<LocalFileRecord | null> {
    return parse<FileBucket>(await this.kv.get(fileBucket(root, path)))[fileKey(root, path)] ?? null;
  }

  /** Every file record, reading each of the (at most 256) file keys once. */
  async all(): Promise<LocalFileRecord[]> {
    const out: LocalFileRecord[] = [];
    for (const key of (await this.kv.list(FILES)) ?? []) out.push(...Object.values(parse<FileBucket>(await this.kv.get(key))));
    return out;
  }

  /**
   * Store a file's record, keeping the Scene indexes in step with it. Its new Scene is told before the
   * record is written, its old one after: stopped on the way, the file is still found under the Scene
   * its record names (an index entry the record does not bear out is passed over, `indexedFiles`).
   */
  async put(record: LocalFileRecord): Promise<void> {
    const { root, path } = record;
    const before = await this.get(root, path);
    const links = [
      { index: SCENES, from: sceneOfRecord(before), to: sceneOfRecord(record) },
      { index: MISSING_SCENES, from: sceneMissing(before), to: sceneMissing(record) },
      { index: PARTS, from: partOfRecord(before), to: partOfRecord(record) },
    ].filter(({ from, to }) => from !== to);
    for (const { index, to } of links) if (to) await this.link(index, to, root, path);
    const key = fileBucket(root, path);
    const bucket = parse<FileBucket>(await this.kv.get(key));
    bucket[fileKey(root, path)] = record;
    await this.kv.put(key, JSON.stringify(bucket));
    for (const { index, from } of links) if (from) await this.unlink(index, from, root, path);
  }

  /** Forget a file altogether (removed from the library), dropping it from its Scene's files. */
  async remove(root: string, path: string): Promise<LocalFileRecord | null> {
    const key = fileBucket(root, path);
    const bucket = parse<FileBucket>(await this.kv.get(key));
    const before = bucket[fileKey(root, path)];
    if (!before) return null;
    delete bucket[fileKey(root, path)];
    if (Object.keys(bucket).length > 0) await this.kv.put(key, JSON.stringify(bucket));
    else await this.kv.delete(key);
    for (const [index, sceneId] of [[SCENES, sceneOfRecord(before)], [MISSING_SCENES, sceneMissing(before)], [PARTS, partOfRecord(before)]] as const) {
      if (sceneId) await this.unlink(index, sceneId, root, path);
    }
    return before;
  }

  private async link(index: string, sceneId: string, root: string, path: string): Promise<void> {
    const key = sceneBucket(index, sceneId);
    const bucket = parse<SceneBucket>(await this.kv.get(key));
    const files = bucket[sceneId] ?? [];
    if (!files.some(([r, p]) => r === root && p === path)) files.push([root, path]);
    bucket[sceneId] = files;
    await this.kv.put(key, JSON.stringify(bucket));
  }

  private async unlink(index: string, sceneId: string, root: string, path: string): Promise<void> {
    const key = sceneBucket(index, sceneId);
    const bucket = parse<SceneBucket>(await this.kv.get(key));
    const files = (bucket[sceneId] ?? []).filter(([r, p]) => r !== root || p !== path);
    if (files.length > 0) bucket[sceneId] = files;
    else delete bucket[sceneId];
    if (Object.keys(bucket).length > 0) await this.kv.put(key, JSON.stringify(bucket));
    else await this.kv.delete(key);
  }

  /** A Scene's Local files (a StashDB Scene's or a Local Scene's), in the order they were found. */
  forScene(sceneId: string): Promise<LocalFileRecord[]> {
    return this.indexedFiles(SCENES, sceneId, sceneOfRecord);
  }

  /** A Scene's Local files and its Missing ones still waiting: every record holding it in the library. */
  async inLibraryFor(sceneId: string): Promise<LocalFileRecord[]> {
    return [...(await this.forScene(sceneId)), ...(await this.indexedFiles(MISSING_SCENES, sceneId, sceneMissing))];
  }

  /**
   * Whether the Scene has a Local file or a Missing one still waiting, no file record read for a
   * Scene that has neither: the removal task's question for each Scene it reads (a Scene
   * with a Local file is Touched, `scope/touched.ts`).
   */
  async holdsAnyFor(sceneId: string): Promise<boolean> {
    return (await this.scenesWithFiles([sceneId])).size > 0 || (await this.scenesWithMissing([sceneId])).size > 0;
  }

  private async indexedFiles(index: string, sceneId: string, of: (r: LocalFileRecord) => string | undefined): Promise<LocalFileRecord[]> {
    const refs = parse<SceneBucket>(await this.kv.get(sceneBucket(index, sceneId)))[sceneId] ?? [];
    const out: LocalFileRecord[] = [];
    for (const [root, path] of refs) {
      const record = await this.get(root, path);
      if (record && of(record) === sceneId) out.push(record);
    }
    return out;
  }

  /** The files split from a StashDB Scene as its parts, each now its own Local Scene's (`parts.ts`). */
  async partsOf(sceneId: string): Promise<LocalFileRecord[]> {
    const refs = parse<SceneBucket>(await this.kv.get(sceneBucket(PARTS, sceneId)))[sceneId] ?? [];
    const out: LocalFileRecord[] = [];
    for (const [root, path] of refs) {
      const record = await this.get(root, path);
      if (record && partOfRecord(record) === sceneId) out.push(record);
    }
    return out;
  }

  /** Which of these Scenes have a Local file, reading each Scene-index key once, and each key of the files found there. */
  scenesWithFiles(sceneIds: string[]): Promise<Set<string>> {
    return this.indexed(SCENES, sceneIds, sceneOfRecord);
  }

  /** Which of these Scenes have a Missing file: kept in the library through the wait. */
  scenesWithMissing(sceneIds: string[]): Promise<Set<string>> {
    return this.indexed(MISSING_SCENES, sceneIds, sceneMissing);
  }

  /**
   * Every Scene in the library through a Local file: one with a file now, or a Missing one still
   * waiting. Reads the two indexes' keys (at most 256 each), never the file records, so a Scene a file
   * left as the plugin stopped may be among them (`put`): for choosing what to show, not what to write.
   */
  async scenesInLibrary(): Promise<Set<string>> {
    const out = new Set<string>();
    for (const index of [SCENES, MISSING_SCENES]) {
      for (const key of (await this.kv.list(index)) ?? []) for (const [id, files] of Object.entries(parse<SceneBucket>(await this.kv.get(key)))) if (files.length > 0) out.add(id);
    }
    return out;
  }

  /** Whether any Scene is in the library through a Local file, from the indexes' key listings alone. */
  async anyInLibrary(): Promise<boolean> {
    for (const index of [SCENES, MISSING_SCENES]) if (((await this.kv.list(index)) ?? []).length > 0) return true;
    return false;
  }

  /** Of these Scenes, those the index names a file for whose record bears it out (`put`). */
  private async indexed(index: string, sceneIds: string[], of: (r: LocalFileRecord) => string | undefined): Promise<Set<string>> {
    const byBucket = new Map<string, string[]>();
    for (const id of sceneIds) {
      const key = sceneBucket(index, id);
      byBucket.set(key, [...(byBucket.get(key) ?? []), id]);
    }
    const out = new Set<string>();
    const files = new Map<string, FileBucket>();
    const isOf = async (sceneId: string, [root, path]: [string, string]): Promise<boolean> => {
      const key = fileBucket(root, path);
      if (!files.has(key)) files.set(key, parse<FileBucket>(await this.kv.get(key)));
      const record = files.get(key)![fileKey(root, path)];
      return record !== undefined && of(record) === sceneId;
    };
    for (const [key, ids] of byBucket) {
      const raw = await this.kv.get(key);
      // Most Scenes have no Local file: a key that names none of them is not parsed.
      if (!raw || !ids.some((id) => raw.includes(`"${id}":`))) continue;
      const bucket = parse<SceneBucket>(raw);
      for (const id of ids) for (const file of bucket[id] ?? []) if (!out.has(id) && (await isOf(id, file))) out.add(id);
    }
    return out;
  }
}
