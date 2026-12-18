// Fingerprint match (spec: "File identification"; grilling decisions 11 and 22; ticket 18): which
// StashDB Scene a Local file is by its content, looked up before any name Match.
//
// Ether 0.3.24 gives two fingerprints for a file in a picked folder: `oshash` (with the MD5 job, or
// on its own from `folders.hash`, cheap) and the video `phash` (its own background job, a minute at
// most). StashDB's `findScenesBySceneFingerprints` takes them, 40 files a call, and answers each
// file's Scenes with every fingerprint they hold and its duration. StashDB takes no MD5, reads a hash
// longer than 16 digits as 0 (which matches junk), and holds Scenes whose PHASH is 0: so only a
// 16-digit OSHASH or PHASH is ever sent, and a PHASH of 0 is no fingerprint.
//
// The rules (decision 11): a fingerprint beats a name. A file's length must agree with the matched
// fingerprint's within about 5%, or the fingerprint does not count (a trailer, a preview). Several
// Scenes holding the file's fingerprints within that 5% go to the clearly closest duration; when none is clearly
// closest the file stays Unmatched, and no name Match settles it.
//
// `lookUpFingerprints` is the one lookup on a source, for the scan's new and changed files (scan.ts)
// and the slow relook of Local Scenes (ticket 16). Every file is fingerprinted from its first scan.
// With a ThePornDB key (#13), a file StashDB answers nothing for, or every file with no StashDB key,
// is asked of ThePornDB by its pHash alone (`lookUpFingerprintInTurn`), a request a file and paced.

import { sceneDuration } from "../catalogue/item.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import type { CatalogueSources } from "../catalogue/sources.ts";
import type { FingerprintQuery, StashScene } from "../stashdb/client.ts";
import type { Host } from "../host.ts";
import { stashDbHolds, strictTwin } from "../theporndb/gap-fill.ts";
import { mergedInto } from "../theporndb/merged.ts";
import { keepsWithLocalFile } from "../theporndb/keep.ts";
import { mayBeStashDbs, stashDbKeyRemoved } from "../theporndb/key-removed.ts";
import { DURATION_AGREES } from "./identify.ts";

/** The fingerprints Ether can give, each asked for every new or changed file. */
export const FINGERPRINT_ALGORITHMS = ["oshash", "phash"] as const;
export type FingerprintAlgorithm = (typeof FINGERPRINT_ALGORITHMS)[number];

/**
 * A file's fingerprints: the hash, or null when Ether could not give one (a file under 64 KiB has no
 * oshash, a video Ether cannot read has no phash). Absent: not asked yet.
 */
export type Fingerprints = Partial<Record<FingerprintAlgorithm, string | null>>;

/** The smallest file with an oshash (its first and last 64 KiB). */
export const OSHASH_MIN_BYTES = 64 * 1024;

/** A hash fit to send: 16 hex digits, lower case; a PHASH of 0 is no fingerprint. Null otherwise. */
export function usableHash(algorithm: FingerprintAlgorithm, hash: string | null | undefined): string | null {
  const h = hash?.trim().toLowerCase();
  if (!h || !/^[0-9a-f]{16}$/.test(h)) return null;
  if (algorithm === "phash" && /^0+$/.test(h)) return null;
  return h;
}

/** The fingerprints of a file as StashDB's lookup takes them (only usable hashes). */
export function fingerprintQuery(fp: Fingerprints): FingerprintQuery[] {
  const out: FingerprintQuery[] = [];
  for (const a of FINGERPRINT_ALGORITHMS) {
    const h = usableHash(a, fp[a]);
    if (h) out.push({ hash: h, algorithm: a === "oshash" ? "OSHASH" : "PHASH" });
  }
  return out;
}

/** What a file's fingerprints say: one Scene, several none clearly closest (stays Unmatched), or nothing. */
export type FingerprintVerdict = { scene: StashScene } | { tie: true } | null;

/** The Scene a verdict names, or null (a tie, nothing, or not a verdict). */
export const sceneOf = (v: FingerprintVerdict | "wait" | "retry" | undefined): StashScene | null => (v && typeof v === "object" && "scene" in v ? v.scene : null);

/** The next closest must be at least this many times as far off, and this many seconds, for the closest to be clearly so. */
const CLEARLY_TIMES = 2;
const CLEARLY_SEC = 2;

/**
 * Decide among the Scenes StashDB answered for one file's fingerprints, by the file's length: each
 * Scene's length is that of its fingerprint matching the file's (the closest, if several), or the
 * Scene's own when StashDB matched it otherwise (a near PHASH).
 */
export function decideByFingerprint(found: StashScene[], asked: FingerprintQuery[], durationSec: number): FingerprintVerdict {
  const hashes = new Set(asked.map((q) => q.hash.toLowerCase()));
  const byId = new Map<string, StashScene>();
  for (const s of found) if (!s.deleted && !byId.has(s.id)) byId.set(s.id, s);
  const candidates = [...byId.values()].map((scene) => {
    const own = (scene.fingerprints ?? []).filter((f) => f.hash !== undefined && hashes.has(f.hash.toLowerCase()) && f.duration > 0).map((f) => f.duration);
    const lengths = own.length > 0 ? own : [sceneDuration(scene)].filter((d): d is number => !!d && d > 0);
    let best: { off: number; length: number } | null = null;
    for (const length of lengths) {
      const off = Math.abs(durationSec - length);
      if (!best || off < best.off) best = { off, length };
    }
    return { scene, off: best?.off ?? Infinity, length: best?.length ?? 0 };
  });
  if (!(durationSec > 0)) return null;
  // A duration more than about 5% off blocks the match: such a Scene does not compete at all.
  const agreeing = candidates.filter((c) => c.off <= c.length * DURATION_AGREES).sort((a, b) => a.off - b.off);
  const [closest, next] = agreeing;
  if (!closest) return null;
  if (next && !(next.off >= closest.off * CLEARLY_TIMES && next.off - closest.off >= CLEARLY_SEC)) return { tie: true };
  return { scene: closest.scene };
}

/** One file to look up: its fingerprints and its probed length. */
export interface FingerprintFile {
  fingerprints: Fingerprints;
  durationSec: number;
}

/**
 * Look files up on the Catalogue source by their fingerprints (StashDB's client sends 40 a call),
 * and decide each. A file with no usable fingerprint is not sent and answers null. Throws when the
 * source fails.
 */
export async function lookUpFingerprints(source: CatalogueSource, files: FingerprintFile[]): Promise<FingerprintVerdict[]> {
  const verdicts: FingerprintVerdict[] = files.map(() => null);
  const asked = files.map((f) => fingerprintQuery(f.fingerprints));
  const sent = files.map((_, i) => i).filter((i) => asked[i]!.length > 0);
  if (sent.length === 0) return verdicts;
  const answers = await source.scenesByHashes(sent.map((i) => asked[i]!));
  sent.forEach((i, k) => {
    verdicts[i] = decideByFingerprint(answers[k] ?? [], asked[i]!, files[i]!.durationSec);
  });
  return verdicts;
}

/** What ThePornDB is asked of a file: its pHash alone, one request a file (spec "Local files"). */
export function thePornDBQuery(fp: Fingerprints): FingerprintQuery[] {
  return fingerprintQuery(fp).filter((q) => q.algorithm === "PHASH");
}

/**
 * Look a file up on each Catalogue source in turn (#13): StashDB first, the Catalogue of record;
 * a file StashDB answers nothing for (no Scene within its length) is then asked of ThePornDB by its
 * pHash. A tie on StashDB settles it: ThePornDB is not asked. Throws when a source fails, ThePornDB's
 * `paced` and `cooling_down` included (`theporndb/client.ts`).
 */
export async function lookUpFingerprintInTurn(sources: CatalogueSources, file: FingerprintFile, host: Host, now = Date.now()): Promise<FingerprintVerdict> {
  if (sources.stashdb) {
    const [verdict] = await lookUpFingerprints(sources.stashdb, [file]);
    if (verdict) return verdict;
  }
  return lookUpOnThePornDB(sources, file, host, now);
}

/**
 * A file looked up on ThePornDB alone, by its pHash; null with no ThePornDB key or no pHash. A
 * ThePornDB Scene Merged into StashDB's (`theporndb/merge.ts`) answers as its StashDB twin, read
 * from StashDB; with no StashDB key to read it from, nothing (the file is not made that ThePornDB
 * Scene's again). With a StashDB key too, a ThePornDB Scene StashDB surely holds (`strictTwin`, the
 * Merge's rule) answers as that StashDB Scene, so the file is StashDB's record's; with no strict
 * twin it stays ThePornDB's (showing a Scene twice beats a wrong link). Throws when StashDB
 * cannot be asked.
 */
export async function lookUpOnThePornDB(sources: CatalogueSources, file: FingerprintFile, host: Host, now = Date.now()): Promise<FingerprintVerdict> {
  const asked = thePornDBQuery(file.fingerprints);
  if (!sources.theporndb || asked.length === 0) return null;
  const [found] = await sources.theporndb.scenesByHashes([asked]);
  const verdict = decideByFingerprint(found ?? [], asked, file.durationSec);
  const hit = sceneOf(verdict);
  if (!hit) return verdict;
  const merged = (await mergedInto(host.kv, [hit.id])).get(hit.id.toLowerCase());
  if (merged === undefined) {
    // A hit the keep would not write (deleted, left out) is no Scene's: the file stays a Local Scene.
    const ours = async () => ((await keepsWithLocalFile(host, hit)) ? verdict : null);
    if (!sources.stashdb) {
      // StashDB's key removed: only a Studio StashDB was found not to hold (`key-removed.ts`).
      if ((await stashDbKeyRemoved(host)) && (await mayBeStashDbs(host, [hit])).has(hit.id)) return null;
      return ours();
    }
    const twin = strictTwin(hit, (await stashDbHolds(host, [hit], now, sources.stashdb)).matches.get(hit.id));
    if (!twin) return ours();
    const scene = await sources.stashdb.scene(twin.id);
    return scene && !scene.deleted ? { scene } : ours();
  }
  const scene = sources.stashdb ? await sources.stashdb.scene(merged) : null;
  return scene && !scene.deleted ? { scene } : null;
}
