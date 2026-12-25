// The folder scan, a task of Background work (spec: "Local library"; order of work, "Behaviour
// contracts"): reads the picked folders, and for each new or changed file probes it, reads its oshash, and
// identifies it. One call does a little and asks to be called again, as every job here does.
//
// **Only what changed** (ticket 07, grilling decision 13). The listing gives each file's size and
// modified time; a file whose stored record has both unchanged costs nothing beyond the listing.
// Every file is considered, whatever its name: the probe decides. A file Ether cannot probe (not a
// video, or a video it cannot read, which the Local library page lists under Unreadable videos) is
// passed over (its record's state `set-aside`), never hashed, and not probed again until its size
// or modified time changes.
//
// The order of work for a file: probe first, then its oshash (#133: Ether reads its first and last
// 64 KiB, at once; a file under 64 KiB has none and is read whole for its MD5 instead), which tells
// its contents apart (`contentKey`), then a Fingerprint match (`fingerprint.ts`, ticket 18: the
// oshash looked up, and when it names no Scene, Ether's phash job and both looked up), then a name
// Match (`identify.ts`) unless a fingerprint settled it, then the file becomes the Scene's Local file
// and the Scene is written to Ether as Available. A file is read whole (Ether's background MD5 job,
// one at a time per plugin) only when it becomes a Local Scene, whose id is its MD5. A video that matches no Scene becomes a Local Scene
// (`scenes.ts`, ticket 05), and one that cannot be checked against StashDB (no API key) is tried
// again next scan. A probe refused `forbidden` means the file went between listing and probing
// (Ether cannot tell that from a path outside the folders): nothing is recorded, so the next scan
// tries again.
//
// **Every folder is read completely** (ticket 19). Ether 0.3.24's `folders.list` answers pages of
// up to 1,000 entries by name; a folder is read page after page until Ether says there are no
// more. A listing that fails on any page counts as one that failed: it proves nothing and takes
// nothing in for that folder (ticket 08).
//
// The scan is a task of Background work (`work-task.ts`): wanted every `localScanMinutes` (hourly
// by default), when the picked folders change, when a run is under way, and when asked for
// (`askForScan`: the Local library page's Scan now, `scan-now.ts`, and its buttons that rescan).
//
// **Missing and the safety rules** (ticket 08, `missing.ts`). Once every folder is listed the run
// is settled: a picked folder that failed to list or listed nothing ends it changing nothing (a
// warning on the page); a loss over the owner's share, or of a whole subfolder, ends it changing
// nothing too, held back until the owner confirms. Otherwise the files unlisted become Missing, files
// that came back are restored, the new and changed files are worked through, and at the end files
// Missing past the wait are removed.
//
// **Moves and copies** (ticket 09, `moves.ts`). Before the run is judged, new files the size of a
// unlisted or Missing file are probed; one with its duration too takes that file's place at once (so
// it is not lost), and its contents confirm or undo the pairing. A file with a Missing file's
// contents is that file moved; one with a present file's contents is a copy, a second
// Local file of the same Scene.
//
// **Folds** (ticket 16, `fold.ts`). A Fingerprint match for a Local Scene's file folds the Local
// Scene into the StashDB Scene; a name Match never does, not even for a Local Scene's file read
// again. A Local Scene's file replaced in place (new contents at its path, also one back from
// Missing) folds the same way (decision 25). StashDB gains fingerprints over time, so every
// `RELOOK_DAYS` a healthy run looks every Local Scene up again by its stored fingerprints (40 a
// call, after the new files), without hashing, except a phash Ether could not give before (stored
// null), which is asked for again then. A file that changes is read afresh, so its phash is asked
// for again too.
//
// **Who claims a file, in order** (#165): `claim.ts`, `CLAIM_ORDER`. The work loop here hands the
// file at the head of the queue to `claimFile` and pauses when a step waits on an Ether job. Folds
// happen in its copy and identify steps, and in the slow relook, outside this loop.

import { kvRecords } from "../kv-records.ts";
import { partNumber, splitParts, splittable, type SplitContext } from "./parts.ts";
import { plural } from "../actions.ts";
import { countsSentence, endJobRun } from "../job-reply.ts";
import { pressRunNow } from "../work/routes.ts";
import { readFilters } from "../catalogue/filters.ts";
import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import { type FolderEntry, type Host } from "../host.ts";
import { fingerprintQuery, lookUpFingerprints, lookUpOnThePornDB, sceneOf, thePornDBQuery, type FingerprintFile, type Fingerprints, type FingerprintVerdict } from "./fingerprint.ts";
import { ThePornDBError } from "../theporndb/client.ts";
import { faultCode } from "../words/model.ts";
import { takeFrames } from "./frames.ts";
import { bestFirst } from "./pictures.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import { FINGERPRINT_FILES_PER_CALL, type StashDB, type StashScene } from "../stashdb/client.ts";
import { installSources, type CatalogueSources } from "../catalogue/sources.ts";
import { identifyByName } from "./identify.ts";
import { isLocalSceneId } from "../catalogue/scene-id.ts";
import { localFileLeft, noteLeaving, retryLeaving } from "./leave.ts";
import { goMissing, lossPercent, missingWaitMs, noteMissing, removeMissing, type MissingSummary } from "./missing.ts";
import { foldersOf, picksChanged, readLocalRoots, rootsForScanStart } from "./roots.ts";
import { LocalSceneDetailsStore } from "./details.ts";
import { writeLocalScene } from "./scenes.ts";
import { noteIgnored } from "./ignored.ts";
import { expireFolds, foldLocalScene } from "./fold.ts";
import { clearParked, FRONT, park, takeParked, type Parked } from "./parked.ts";
import { ByContent, movedRecord, pairMoves, probeForMoves, type MoveCandidate } from "./moves.ts";
import { claimFile, type ClaimContext } from "./claim.ts";
import { contentKey, LocalFileStore, sceneOfRecord, type LocalFileRecord } from "./store.ts";
import { hasVideoName } from "./sources.ts";
import type { TaskStep } from "../work/task.ts";

/** Scan now: the Local library page's button (`/ether/action/local-scan`). */
export const LOCAL_SCAN_ACTION = "local-scan";
/** The owner's setting: minutes between scheduled scans. */
export const LOCAL_SCAN_MINUTES_SETTING = "localScanMinutes";
export const LOCAL_SCAN_MINUTES = 60;
/** Ether's shortest schedule. */
const SHORTEST_MINUTES = 15;
const STATE_KEY = "local/scan";
/** How long one call works before handing back. */
const CALL_BUDGET_MS = 4000;
/** How deep a folder tree is read. */
const MAX_DEPTH = 12;
/** A run whose job has not called for this long has stopped (Ether restarted): start it again. */
const STALLED_MS = 10 * 60_000;
/** How often every Local Scene is looked up again on StashDB by its stored fingerprints (ticket 16). */
export const RELOOK_DAYS = 7;

/**
 * A file listed and waiting for its probe, hash and identification. `returned`: a Missing file listed
 * again unchanged, restored, not probed or hashed again. `looked`/`from`: probed while looking for
 * a move, and the unlisted file it was paired with (`moves.ts`).
 */
export type Queued = MoveCandidate & {
  /** Its MD5, once Ether's job gave it: only a file with no oshash, or one becoming a Local Scene (#133). */
  md5?: string;
  /** Its oshash and phash, as far as Ether gave them (ticket 18). */
  fingerprints?: Fingerprints;
  /** Past the contents checks (move, same contents, Ignored): only its identification is left. */
  checked?: true;
  /** Identified as no StashDB Scene: a Local Scene, waiting for the MD5 its id is made of. */
  local?: true;
  /** Its oshash was looked up on StashDB, and named no Scene. */
  oshashLookedUp?: true;
  /** A Local Scene's file, unchanged, queued by the slow relook for the phash Ether could not give before. */
  rephash?: true;
  /** Counted in `counts.changed`: a file found still being written before its probe is taken back off it. */
  counted?: true;
};

/** A folder still to list. */
interface Folder {
  root: string;
  path: string;
  depth: number;
}

export interface ScanCounts {
  /** Every file the listings gave. */
  listed: number;
  /** Of those, new or changed since the last scan: probed, and hashed if a video. */
  changed: number;
  setAside: number;
  identified: number;
  unmatched: number;
  /** Not there any more, or unreadable, before it could be probed or hashed: tried again next scan. */
  retry: number;
  /** Unlisted since the last scan: Missing now. */
  missing?: number;
  /** Missing files found again. */
  returned?: number;
  /** Missing past the wait: removed from the library. */
  removed?: number;
  /** Moved or renamed files, confirmed by their contents (ticket 09). */
  moved?: number;
  /** Taken for a moved file by size and duration, then told apart by their contents. */
  split?: number;
  /** New files with an Ignored file's contents: Ignored too (ticket 10). */
  ignored?: number;
  /** Ignored files no longer on disk: dropped. */
  dropped?: number;
  /** Numbered parts of a Scene split off as Local Scenes of their own (#176). */
  splitParts?: number;
  /** Of the identified, those identified by a Fingerprint match (ticket 18). */
  byFingerprint?: number;
  /** Local Scenes a Fingerprint match folded into StashDB Scenes (ticket 16). */
  folded?: number;
  /** New or changed files still being written (`stillWriting`): left for a scan a few minutes later (issue #81). */
  writing?: number;
}

/** Why a scan changed nothing: a picked folder that could not be read, or was empty. */
export interface ScanWarning {
  /** "" for `none-picked`. */
  root: string;
  /**
   * `not-picked`: Ether refused the folder (`forbidden`): it is not one picked for the add-on.
   * `none-picked`: no folder is picked, with only Missing (or Ignored) files stored (decision 5).
   */
  reason: "unreadable" | "empty" | "not-picked" | "none-picked";
}

/** A warning's words: the folder, and what is wrong with it. */
export function warningText(w: ScanWarning): string {
  if (w.reason === "none-picked") return "No folder is picked for this add-on in Ether";
  if (w.reason === "empty") return `${w.root} is empty`;
  if (w.reason === "not-picked") return `${w.root} could not be read: Ether says it is not a folder picked for this add-on`;
  return `${w.root} could not be read`;
}

/** A loss held back until the owner confirms it. */
export interface HeldLoss {
  at: number;
  /** How many files would go. */
  files: number;
  reasons: string[];
  /** Some of them, by path. */
  sample: string[];
}

/** A file's place: its picked folder and path. */
export interface Place {
  root: string;
  path: string;
}

/**
 * What a Local Scene's item carries, raised whenever `writeLocalScene` writes something new: at
 * the end of the next scan every Local Scene is written again once, as the Catalogue's Scenes are
 * at a new `ITEM_SHAPE`. 1 (1.0.0-rc.16, #148): the picture in its link (#125) and its Performer
 * and Tag counts (#141). 2: its frame as the item's artwork (#125).
 */
export const LOCAL_SCENE_SHAPE = 2;
/** The `LOCAL_SCENE_SHAPE` every Local Scene was last written in. */
export const LOCAL_SCENE_SHAPE_KEY = "local/scene-shape";
/** Set once the parts identified before #176 were split off (`splitEarlierParts`); a new part is split as it is identified. */
export const PARTS_SPLIT_KEY = "local/parts-split";

/** How many times `settle` waits 60 s on `probeForMoves` `rate_limited` before continuing with moves already probed. */
export const MAX_PROBE_RATE_WAITS = 3;

export interface ScanRun {
  startedAt: number;
  lastCallAt: number;
  /** Folders still to list; the files wait until every folder is listed. */
  folders: Folder[];
  /** New or changed files waiting for their probe, hash and identification: the next ones, once the rest are parked. */
  queue: Queued[];
  /** The files waiting after `queue`, in their own keys (`parked.ts`); `filesWaiting` counts both. */
  queueParked?: Parked;
  counts: ScanCounts;
  hashing?: { id: string; startedAt?: number; lastBytes?: number; lastProgressAt?: number };
  /** When the scan first waited for a busy Ether folder-hash slot (`claim.ts`). */
  hashSlotWaitAt?: number;
  /** How many times `settle` has waited on `probeForMoves` `rate_limited`. */
  moveProbeWaits?: number;
  /** Last Local Scene id checked by `takeFrames` in this run (`frames.ts`). */
  framesAfter?: string;
  /** Recorded files a complete listing no longer shows: unlisted. */
  unlisted: Place[];
  /** Ignored files unlisted: dropped once the run's new files are hashed (one may be them moved). */
  dropping?: Place[];
  /**
   * Sizes of new files left unread this run (probe or read failed, tried again next scan): any of
   * them may be an unlisted Ignored file moved, so an Ignored record that size is not dropped yet.
   */
  unread?: number[];
  warning?: ScanWarning;
  /** The listings were judged: healthy, and the unlisted files made Missing. */
  settled?: true;
  /** The slow relook under way: Local Scenes still to look up again by their stored fingerprints. */
  relook?: string[];
  /** The slow relook's Local Scenes StashDB had nothing for, still to look up on ThePornDB by pHash (#13). */
  relookOnThePornDB?: string[];
  /** Those after `relookOnThePornDB`, in their own keys (`parked.ts`). */
  relookParked?: Parked;
  /** Local Scenes still to write again in the current `LOCAL_SCENE_SHAPE`. Absent until the scan's end gets there. */
  reshaping?: string[];
  /** StashDB Scenes whose numbered parts, identified before #176, are still to split off (`PARTS_SPLIT_KEY`). */
  splitting?: string[];
  /** A Scene in `splitting` StashDB did not answer: the split is tried again at the next scan's end. */
  splitRetry?: true;
}

export interface ScanState {
  v: 2;
  run?: ScanRun;
  last?: ScanCounts & { startedAt: number; at: number; warning?: ScanWarning; held?: true };
  /** When the last healthy scan started, and the healthy time counted so far (the Missing wait). */
  healthyAt?: number;
  healthyMs?: number;
  held?: HeldLoss;
  /** The owner confirmed a held-back loss of this many files: the next scan may lose them. */
  confirmed?: { files: number };
  missing?: MissingSummary;
  /** The videos Ether could not read, for the page: how many, and the first by path. */
  unreadable?: UnreadableSummary;
  /** When every Local Scene was last looked up again by its fingerprints (ms; ticket 16). */
  relookedAt?: number;
  /** A scan asked for (Scan now, a button that rescans): wanted until a run starts. */
  asked?: true;
  /** Files were still being written when the last scan ended: the next scan is due then (ms; issue #81). */
  settleAt?: number;
}

export interface UnreadableSummary {
  count: number;
  files: Place[];
}

/** How many unreadable videos the page lists by name (Ether draws a table's first 100 rows). */
const UNREADABLE_LISTED = 100;

/**
 * The files whose probe failed that are videos by their names (`hasVideoName`): damaged, or in a
 * format Ether cannot read. The rest of what a scan sets aside (pictures, subtitles, text) is what
 * a folder of videos holds anyway and needs nothing from the Owner; on live 2026-12-16 the page
 * listed a `.jpg` and a `.txt` as videos that may be damaged (#211).
 */
function noteUnreadable(records: LocalFileRecord[]): UnreadableSummary {
  const files = records
    .filter((r) => r.state === "set-aside" && hasVideoName(r.path))
    .map((r) => ({ root: r.root, path: r.path }))
    .sort((a, b) => a.root.localeCompare(b.root) || a.path.localeCompare(b.path));
  return { count: files.length, files: files.slice(0, UNREADABLE_LISTED) };
}

const emptyCounts = (): ScanCounts => ({ listed: 0, changed: 0, setAside: 0, identified: 0, unmatched: 0, retry: 0 });

const states = kvRecords<ScanState>((v) => v.v === 2, () => ({ v: 2 }));
/** Where the scan is. Throws when storage fails: begun again, the Missing files' wait would lose its healthy time. */
export const readScanState = (host: Host): Promise<ScanState> => states.read(host.kv, STATE_KEY);
/** The same for a page, which draws without it what it can. */
export const scanStateForPage = (host: Host): Promise<ScanState> => readScanState(host).catch(() => ({ v: 2 }));

export const writeScanState = (host: Host, s: ScanState) => host.kv.put(STATE_KEY, JSON.stringify(s));
const writeState = writeScanState;

/** The owner's interval in minutes: hourly when unset, never under Ether's 15. Hourly too while the settings cannot be read: it only says when the next look is. */
export async function scanMinutes(host: Host): Promise<number> {
  let raw: unknown;
  try {
    raw = (await host.settings?.get())?.[LOCAL_SCAN_MINUTES_SETTING];
  } catch {
    raw = undefined;
  }
  const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  return Number.isFinite(value) && value > 0 ? Math.max(SHORTEST_MINUTES, Math.floor(value)) : LOCAL_SCAN_MINUTES;
}

/** Whether a run is under way and its job still calls. */
export const scanRunning = (s: ScanState, now: number) => !!s.run && now - s.run.lastCallAt < STALLED_MS;

/** When the next scheduled scan is due (ms); null before the first scan (due at once). */
export async function nextScanAt(host: Host, s: ScanState): Promise<number | null> {
  const regular = s.last ? s.last.startedAt + (await scanMinutes(host)) * 60_000 : null;
  return s.settleAt === undefined || regular === null ? regular : Math.min(regular, s.settleAt);
}

/**
 * **Files still being written** (issue #81, after Ether 0.4's own scanner, `scan/diff.go`): a new or
 * changed file modified under `SETTLE_SECONDS` before the listing, or whose size or modified time
 * changed between the listing and its probe, is left alone: not probed, hashed or recorded, so a
 * copy is never read half-written. A scan that left any is due again `SETTLE_RESCAN_MS` after it ends.
 */
export const SETTLE_SECONDS = 60;
export const SETTLE_RESCAN_MS = 5 * 60_000;

/** Modified under `SETTLE_SECONDS` before `nowMs`. A time ahead of the clock (a NAS's) is left to the probe-time check. */
const stillWriting = (mtime: number | undefined, nowMs: number) => mtime !== undefined && nowMs / 1000 - mtime >= 0 && nowMs / 1000 - mtime < SETTLE_SECONDS;

/**
 * **A folder marked to be left out** (issue #81): one holding a `.ignore` (Jellyfin's convention) or
 * `.nomedia` file is skipped with everything under it, as if it were not there: its files already
 * in the library go Missing, under the scan's safety rules. (`.plexignore` and `.etherignore` hold
 * patterns, and Ether's folder services cannot read a file's text.)
 */
const LEAVE_OUT = new Set([".ignore", ".nomedia"]);

/**
 * Whether a scan has anything to do: a folder picked, or files in the library whose folders are no
 * longer picked (the last one un-picked, or Ether's access revoked), which a scan holds back.
 */
const scannable = async (host: Host) => (await readLocalRoots(host)).length > 0 || (await new LocalFileStore(host.kv).anyInLibrary());

/**
 * Wanted when a scan is due, when the folders picked in Ether changed since the last scan started,
 * when one was asked for, or while a run is under way (one that stopped calling too).
 */
export async function localScanWanted(host: Host, now = Date.now()): Promise<boolean> {
  if (!(await scannable(host))) return false;
  const s = await readScanState(host);
  if (s.run || s.asked) return true;
  if (await picksChanged(host)) return true;
  const next = await nextScanAt(host, s);
  return next === null || now >= next;
}

/** When the next scheduled scan falls due; null with nothing to scan, or before the first scan. */
export async function localScanDueAt(host: Host): Promise<number | null> {
  if (!(await scannable(host))) return null;
  return nextScanAt(host, await readScanState(host));
}

/** A scan asked for: wanted at once. False when there is nothing to scan. */
export async function askForScan(host: Host): Promise<boolean> {
  if (!(await scannable(host))) return false;
  const s = await readScanState(host);
  if (!s.asked) await writeState(host, { ...s, asked: true });
  return true;
}

/** The folder scan as a task of Background work (`work-task.ts`): its id, and its name as the Owner reads it. */
export const LOCAL_SCAN_TASK_ID = "local-scan";
export const LOCAL_SCAN_TASK_NAME = "Folder scan";

/**
 * A scan asked for by a button of the Local library (restore, the held loss's confirm), as Run now
 * asks for it: wanted at once, and stepped at the job's next call, a pause after its last run
 * lifted. False when there is nothing to scan. Here, not through the job, which imports every task.
 */
export async function runScanNow(host: Host, now: number): Promise<boolean> {
  if (!(await askForScan(host))) return false;
  await pressRunNow(host, LOCAL_SCAN_TASK_ID, now);
  return true;
}

/** Whether a listed file is the one already recorded (same size and modified time). */
const unchanged = (f: Queued, r: LocalFileRecord | undefined) => !!r && r.size === f.size && r.mtime === f.mtime;

const placeKey = (root: string, path: string) => `${root}\u0000${path}`;
const parentOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** The recorded files, by root and path, and what is known inside each folder. */
class Known {
  private readonly records = new Map<string, LocalFileRecord>();
  private readonly inside = new Map<string, { files: string[]; dirs: Set<string> }>();

  constructor(records: LocalFileRecord[]) {
    for (const r of records) {
      this.records.set(placeKey(r.root, r.path), r);
      this.at(r.root, parentOf(r.path)).files.push(r.path);
      // Every folder on the way up knows the subfolder below it.
      for (let child = parentOf(r.path); child !== ""; child = parentOf(child)) this.at(r.root, parentOf(child)).dirs.add(child);
    }
  }

  private at(root: string, folder: string) {
    const key = placeKey(root, folder);
    let entry = this.inside.get(key);
    if (!entry) this.inside.set(key, (entry = { files: [], dirs: new Set() }));
    return entry;
  }

  get = (root: string, path: string) => this.records.get(placeKey(root, path));
  /** Every recorded file inside a folder, at any depth. */
  filesUnder = (root: string, folder: string) => [...this.records.values()].filter((r) => r.root === root && r.path.startsWith(`${folder}/`)).map((r) => r.path);
  filesIn = (root: string, folder: string) => this.inside.get(placeKey(root, folder))?.files ?? [];
  /** Every recorded file inside a folder at any depth, the picked folder itself ("") included. */
  filesBelow = (root: string, folder: string) => (folder === "" ? [...this.records.values()].filter((r) => r.root === root).map((r) => r.path) : this.filesUnder(root, folder));
  dirsIn = (root: string, folder: string) => [...(this.inside.get(placeKey(root, folder))?.dirs ?? [])];
}

/** Every entry of one folder, page after page until Ether's `nextCursor` is empty. */
async function readFolder(host: Host, root: string, path: string): Promise<FolderEntry[]> {
  const entries: FolderEntry[] = [];
  let cursor = "";
  do {
    const page = await foldersOf(host).list(root, path, cursor ? { cursor } : {});
    entries.push(...page.entries);
    // A cursor that does not move would page forever.
    if (page.nextCursor && page.nextCursor === cursor) throw new Error(`folders.list: the listing of ${path || root} did not move on`);
    cursor = page.nextCursor;
  } while (cursor);
  return entries;
}

/**
 * Lists one folder, every page of it: its files into `files`, its subfolders onto the run's
 * folders, and the known files it no longer shows into the run's unlisted.
 */
async function listFolder(host: Host, folder: Folder, known: Known, run: ScanRun, files: Queued[]): Promise<void> {
  const { root, path, depth } = folder;
  let entries;
  try {
    entries = await readFolder(host, root, path);
  } catch (caught) {
    // A picked folder that cannot be read, even part-way, makes the scan change nothing; a
    // subfolder is left out, and its files are not taken as unlisted.
    if (depth === 0) run.warning = { root, reason: faultCode(caught) === "forbidden" ? "not-picked" : "unreadable" };
    return;
  }
  if (depth === 0 && entries.length === 0) {
    run.warning = { root, reason: "empty" };
    return;
  }
  if (entries.some((e) => !e.dir && LEAVE_OUT.has(e.name.toLowerCase()))) {
    for (const p of known.filesBelow(root, path)) run.unlisted.push({ root, path: p });
    return;
  }
  const seen = new Set<string>();
  const file = (p: string, size: number | undefined, mtime: number | undefined) => {
    seen.add(p);
    files.push({ root, path: p, size: size ?? 0, ...(mtime !== undefined ? { mtime } : {}) });
  };
  const sub = (p: string) => {
    seen.add(p);
    if (depth < MAX_DEPTH) run.folders.push({ root, path: p, depth: depth + 1 });
  };
  for (const e of entries) {
    if (e.dir) sub(e.path);
    else file(e.path, e.size, e.mtime);
  }
  // A complete listing: known files it leaves out are unlisted, and so is every file of a known
  // subfolder it leaves out.
  for (const p of known.filesIn(root, path)) if (!seen.has(p)) run.unlisted.push({ root, path: p });
  for (const d of known.dirsIn(root, path)) if (!seen.has(d)) for (const p of known.filesUnder(root, d)) run.unlisted.push({ root, path: p });
}

/** How many files of the run wait to be read, those parked included. */
export const filesWaiting = (run: ScanRun): number => run.queue.length + (run.queueParked?.entries ?? 0);

export type ScanStep = Pick<TaskStep, "done" | "progress" | "continueInMs" | "refused">;

/** The Owner's sentence for a finished scan: its counts that are not 0, or "Nothing new." */
function sentenceOf(c: ScanCounts): string {
  const removed = c.removed ?? 0;
  return countsSentence([
    [c.changed, plural(c.changed, "new or changed file", "new or changed files")],
    [c.identified, plural(c.identified, "Matched to a Scene", "Matched to Scenes")],
    [c.unmatched, plural(c.unmatched, "made a Local Scene", "made Local Scenes")],
    [c.setAside, plural(c.setAside, "passed over (not a video, or unreadable)", "passed over (not videos, or unreadable)")],
    [c.retry, `${plural(c.retry, "file", "files")} to try again next scan`],
    [removed, plural(removed, "Missing file removed", "Missing files removed")],
    [c.writing ?? 0, `${plural(c.writing ?? 0, "file", "files")} still being copied, read again in a few minutes`],
  ]);
}

/** A scan so far, in detail: a running job's line, and the finished scan's line in the add-on's log. */
function progressOf(run: ScanRun | ScanCounts, listing: boolean): string {
  const c = "counts" in run ? run.counts : run;
  const left = "queue" in run ? filesWaiting(run) : 0;
  const head = `Listed ${c.listed} ${c.listed === 1 ? "file" : "files"}${listing ? " so far" : ""}, ${c.changed} new or changed`;
  const body = `; ${c.identified} identified as Scenes, ${c.unmatched} made Local Scenes, ${c.setAside} passed over (not videos, or unreadable)`;
  const retry = c.retry > 0 ? `, ${c.retry} to try again next scan` : "";
  return `${head}${body}${retry}${left > 0 ? `; ${left} waiting to be identified` : ""}.`;
}

/** One step of the folder scan. `stashdb` is the test seam; Ether's own is built from the key. */
export async function localScanStep(host: Host, options: { stashdb?: StashDB; now?: () => number } = {}): Promise<ScanStep> {
  const clock = options.now ?? Date.now;
  const started = clock();
  const s = await readScanState(host);
  const store = new LocalFileStore(host.kv);

  if (!s.run) {
    const roots = await rootsForScanStart(host);
    if (roots.length === 0 && !(await store.anyInLibrary())) return { done: true, progress: "No folder picked for the local library." };
    await clearParked(host.kv);
    s.run = { startedAt: started, lastCallAt: started, folders: roots.map((root) => ({ root, path: "", depth: 0 })), queue: [], counts: emptyCounts(), unlisted: [] };
    delete s.asked;
    delete s.settleAt;
  }
  const run = s.run;
  run.lastCallAt = started;
  /** Hand back, the run saved: the job calls again after `continueInMs`. */
  const pause = async (progress: string, continueInMs: number, refused?: ScanStep["refused"]): Promise<ScanStep> => {
    await writeState(host, s);
    return { done: false, progress, continueInMs, ...(refused ? { refused } : {}) };
  };

  // The listings first, folder by folder, within the call's time (always at least one).
  if (run.folders.length > 0) {
    const known = new Known(await store.all());
    let listed = 0;
    while (run.folders.length > 0 && (listed === 0 || clock() - started < CALL_BUDGET_MS)) {
      listed++;
      const files: Queued[] = [];
      await listFolder(host, run.folders.shift()!, known, run, files);
      if (run.warning) {
        run.folders = [];
        break;
      }
      run.counts.listed += files.length;
      for (const f of files) {
        const r = known.get(f.root, f.path);
        // An Ignored path is skipped, changed or not: never probed nor hashed (ticket 10).
        if (r?.state === "ignored") {
          if (!unchanged(f, r)) await store.put({ ...r, size: f.size, ...(f.mtime !== undefined ? { mtime: f.mtime } : {}) });
          continue;
        }
        if (unchanged(f, r)) {
          if (r?.state === "missing") run.queue.push({ ...f, returned: true });
          // Paired as a moved file, its contents not yet checked: read now.
          else if (r?.pairedWith) run.queue.push({ ...f, ...(r.probe ? { probe: r.probe } : {}) });
          continue;
        }
        if (stillWriting(f.mtime, started)) {
          run.counts.writing = (run.counts.writing ?? 0) + 1;
          continue;
        }
        run.queue.push({ ...f, counted: true });
        run.counts.changed++;
      }
    }
    return pause(progressOf(run, run.folders.length > 0), 0);
  }

  const key = options.stashdb ? null : await readApiKey(host);
  const db = options.stashdb ?? (key ? stashdbFor(host, key) : null);
  // StashDB's and ThePornDB's, by the saved keys: a file's Scene is fetched from its own (#13).
  const sources = await installSources(host, { stashdb: db });
  const source = sources.stashdb;

  if (!run.settled) {
    const verdict = await settle(host, s, run, store, sources, started, () => clock() - started < CALL_BUDGET_MS);
    if (verdict) {
      if ("done" in verdict) return verdict;
      return pause("Looking for moved files.", verdict.wait);
    }
    await writeState(host, s);
  }

  const filters = await readFilters(host);
  const performers = new Map<string, string[]>();
  const detailsStore = new LocalSceneDetailsStore(host.kv);
  const contents = { current: new ByContent(store) };
  /** Store a file's record; a Scene it was the Local file of, and no longer is, may leave (ticket 15). */
  const record = async (next: LocalFileRecord) => {
    const before = await store.get(next.root, next.path);
    const was = sceneOfRecord(before);
    const left = was !== sceneOfRecord(next) ? was : undefined;
    if (left) await noteLeaving(host, left);
    await store.put(next);
    contents.current.note(next);
    if (left) await localFileLeft(host, left, { sources });
  };

  const fold = async (localId: string, scene: StashScene) => {
    await foldLocalScene(host, localId, scene, filters, clock());
    contents.current = new ByContent(store);
    run.counts.folded = (run.counts.folded ?? 0) + 1;
  };

  const ctx: ClaimContext = { host, run, healthyMs: s.healthyMs ?? 0, store, db, sources, source, filters, performers, detailsStore, clock, record, fold, contents };
  // The listings are judged: only the next files stay in the state (also a run an earlier version began, and the relook's).
  if (run.queue.length > FRONT) {
    const { front, parked } = await park(host.kv, "files", run.queue);
    run.queue = front;
    run.queueParked = parked;
    await writeState(host, s);
  }
  const nextFiles = async (): Promise<void> => {
    while (run.queue.length === 0 && run.queueParked) {
      const { front, parked } = await takeParked<Queued>(host.kv, "files", run.queueParked);
      run.queue = front;
      if (parked) run.queueParked = parked;
      else delete run.queueParked;
      await writeState(host, s);
    }
  };
  await nextFiles();
  let claimed = 0;
  while (run.queue.length > 0 && (claimed === 0 || clock() - started < CALL_BUDGET_MS)) {
    claimed++;
    const claim = await claimFile(ctx, run.queue[0]!);
    if (claim === "again") continue;
    if (claim !== "taken") return pause(progressOf(run, false), claim.wait, claim.refused);
    run.queue.shift();
    await nextFiles();
  }

  if (run.queue.length > 0) {
    return pause(progressOf(run, false), 0);
  }
  // Every Local Scene looked up again by its stored fingerprints, now and then (ticket 16): on
  // StashDB 40 a call, then those StashDB has nothing for on ThePornDB by pHash, one a request at
  // its pace (#13).
  if (sources.list.length > 0) {
    if (s.relookedAt === undefined) s.relookedAt = run.startedAt;
    else if (!run.relook && !run.relookOnThePornDB && run.startedAt - s.relookedAt >= RELOOK_DAYS * 86_400_000) {
      const all = await store.all();
      // A phash Ether could not give before (no ffmpeg, say) is asked for again first, through the
      // queue as the Local Scene's file read again; those Scenes are looked up there, with it.
      const rephash = all.filter(phashToRetry);
      const again = new Set(rephash.map((r) => r.sceneId));
      run.relook = localScenesToRelook(all).filter((id) => !again.has(id));
      if (rephash.length > 0) {
        run.queue.push(...rephash.map((r): Queued => ({ root: r.root, path: r.path, size: r.size, ...(r.mtime !== undefined ? { mtime: r.mtime } : {}), probe: r.probe, md5: r.md5, fingerprints: { oshash: r.fingerprints?.oshash ?? null }, checked: true, oshashLookedUp: true, rephash: true })));
        return pause("Looking Local Scenes up again.", 0);
      }
    }
    let relooked = 0;
    while (run.relook && (relooked === 0 || clock() - started < CALL_BUDGET_MS)) {
      relooked++;
      const ids = run.relook.slice(0, FINGERPRINT_FILES_PER_CALL);
      if (ids.length === 0) {
        delete run.relook;
        if (!run.relookOnThePornDB) s.relookedAt = run.startedAt;
        break;
      }
      const files = await relookFiles(store, ids);
      const asked = files.map(([, r]): FingerprintFile => ({ fingerprints: r.fingerprints ?? {}, durationSec: r.probe?.durationSec ?? 0 }));
      let verdicts: FingerprintVerdict[] = files.map(() => null);
      if (source) {
        try {
          verdicts = await lookUpFingerprints(source, asked);
        } catch {
          // StashDB failed: the next scan tries again.
          delete run.relook;
          delete run.relookOnThePornDB;
          break;
        }
      }
      for (let i = 0; i < files.length; i++) {
        const scene = sceneOf(verdicts[i]);
        if (scene) await fold(files[i]![0], scene);
        else if (!verdicts[i] && sources.theporndb && thePornDBQuery(asked[i]!.fingerprints).length > 0) (run.relookOnThePornDB ??= []).push(files[i]![0]);
      }
      run.relook = run.relook.slice(ids.length);
      if (run.relook.length === 0) {
        delete run.relook;
        if (!run.relookOnThePornDB) s.relookedAt = run.startedAt;
        break;
      }
    }
    if (!run.relook && (run.relookOnThePornDB?.length ?? 0) > FRONT) {
      const { front, parked } = await park(host.kv, "relook", run.relookOnThePornDB!);
      run.relookOnThePornDB = front;
      run.relookParked = parked;
      await writeState(host, s);
    }
    let relookedTpdb = 0;
    while (!run.relook && run.relookOnThePornDB && (relookedTpdb === 0 || clock() - started < CALL_BUDGET_MS)) {
      relookedTpdb++;
      const [id] = run.relookOnThePornDB;
      if (id === undefined && run.relookParked) {
        const { front, parked } = await takeParked<string>(host.kv, "relook", run.relookParked);
        run.relookOnThePornDB = front;
        if (parked) run.relookParked = parked;
        else delete run.relookParked;
        await writeState(host, s);
        continue;
      }
      if (id === undefined) {
        delete run.relookOnThePornDB;
        s.relookedAt = run.startedAt;
        break;
      }
      const [file] = await relookFiles(store, [id]);
      if (file) {
        let verdict: FingerprintVerdict;
        try {
          verdict = await lookUpOnThePornDB(sources, { fingerprints: file[1].fingerprints ?? {}, durationSec: file[1].probe?.durationSec ?? 0 }, host);
        } catch (caught) {
          if (caught instanceof ThePornDBError && caught.failure === "paced") return pause("Looking Local Scenes up again on ThePornDB.", caught.retryInMs, { hadTurn: caught.hadTurn });
          // ThePornDB failed or is cooling down after a 429: the next scan tries again.
          delete run.relookOnThePornDB;
          delete run.relookParked;
          break;
        }
        const scene = sceneOf(verdict);
        if (scene) await fold(id, scene);
      }
      run.relookOnThePornDB = run.relookOnThePornDB.slice(1);
      if (run.relookOnThePornDB.length === 0 && !run.relookParked) {
        delete run.relookOnThePornDB;
        s.relookedAt = run.startedAt;
        break;
      }
    }
    if (run.relook || run.relookOnThePornDB) {
      return pause("Looking Local Scenes up again.", 0);
    }
  }
  // Frames as pictures for Local Scenes with no image beside their video (ticket 20, `frames.ts`).
  const framing = await takeFrames(host, () => clock() - started < CALL_BUDGET_MS, (file) => writeLocalScene(host, file), {
    after: run.framesAfter,
    onCursor: (id) => {
      run.framesAfter = id;
    },
  });
  if (framing) {
    return pause("Taking pictures from videos.", framing.wait);
  }
  delete run.framesAfter;
  if (await reshape(host, store, run, !s.last, () => clock() - started < CALL_BUDGET_MS)) {
    return pause("Writing Local Scenes again.", 0);
  }
  if (source && (await splitEarlierParts({ host, store, detailsStore, record, counts: run.counts }, source, run, () => clock() - started < CALL_BUDGET_MS))) {
    return pause("Splitting numbered parts into Local Scenes.", 0);
  }
  // Ignored files no longer on disk are dropped, now that any of them moved is Ignored at its new place.
  // One the size of a file left unread may be that file: it waits for the scan that reads it.
  const unreadSizes = new Set(run.unread ?? []);
  for (const d of run.dropping ?? []) {
    const r = await store.get(d.root, d.path);
    if (r?.state !== "ignored" || unreadSizes.has(r.size)) continue;
    await store.remove(d.root, d.path);
    run.counts.dropped = (run.counts.dropped ?? 0) + 1;
  }
  // Files Missing past the wait leave the library.
  const all = await store.all();
  const wait = await missingWaitMs(host);
  const healthy = s.healthyMs ?? 0;
  const past = all.filter((r) => r.state === "missing" && healthy - (r.missingAt ?? 0) >= wait);
  if (past.length > 0) {
    await removeMissing(host, past, all, { sources });
    run.counts.removed = past.length;
  }
  await retryLeaving(host, { sources });
  // Folded Local Scenes' items kept past the wait for their Viewers go (`fold.ts`).
  await expireFolds(host, clock());
  const after = past.length > 0 ? await store.all() : all;
  const missing = await noteMissing(host, after);
  await noteIgnored(host, after);
  const last = { ...run.counts, startedAt: run.startedAt, at: clock() };
  const next: ScanState = { ...s, last, missing, unreadable: noteUnreadable(after), ...(run.counts.writing ? { settleAt: clock() + SETTLE_RESCAN_MS } : {}) };
  delete next.run;
  await writeState(host, next);
  return endJobRun(host, "Local scan", sentenceOf(last), progressOf(last, false));
}

/** A Local Scene's present file whose phash Ether could not give (stored null): asked for again on the slow relook. */
const phashToRetry = (r: LocalFileRecord) =>
  r.state === "unmatched" && !!r.md5 && !!r.sceneId && isLocalSceneId(r.sceneId) && (r.probe?.durationSec ?? 0) > 0 && r.fingerprints?.phash === null;

/** A Local Scene's present file with a fingerprint to look up again. */
const relookable = (r: LocalFileRecord) => r.state === "unmatched" && fingerprintQuery(r.fingerprints ?? {}).length > 0;

/** Every Local Scene with a present file that has a fingerprint to look up. */
function localScenesToRelook(records: LocalFileRecord[]): string[] {
  const ids = new Set<string>();
  // A part split from its Scene (`parts.ts`): StashDB knows it as that Scene already.
  const parts = new Set(records.filter((r) => r.partOf && r.sceneId).map((r) => r.sceneId!));
  for (const r of records) if (r.sceneId && relookable(r) && !parts.has(r.sceneId)) ids.add(r.sceneId);
  return [...ids];
}

/** Each Local Scene's file to look up: its first present one with a fingerprint (its copies have the same). */
async function relookFiles(store: LocalFileStore, ids: string[]): Promise<[string, LocalFileRecord][]> {
  const out: [string, LocalFileRecord][] = [];
  for (const id of ids) {
    const file = (await store.forScene(id)).find(relookable);
    if (file) out.push([id, file]);
  }
  return out;
}

/**
 * Every Local Scene written again, from its best present file, when the add-on writes Local Scenes
 * in a newer `LOCAL_SCENE_SHAPE` than they were written in, while `more()` allows. True while some
 * are left for the next call. A library never scanned to the end (`fresh`) wrote its Local Scenes
 * in this shape already.
 */
async function reshape(host: Host, store: LocalFileStore, run: ScanRun, fresh: boolean, more: () => boolean): Promise<boolean> {
  if (!run.reshaping) {
    if (Number((await host.kv.get(LOCAL_SCENE_SHAPE_KEY)) ?? 0) >= LOCAL_SCENE_SHAPE) return false;
    run.reshaping = fresh ? [] : [...new Set((await store.all()).filter((r) => r.state === "unmatched" && r.sceneId).map((r) => r.sceneId!))];
  }
  let reshaped = 0;
  while (run.reshaping.length > 0 && (reshaped === 0 || more())) {
    reshaped++;
    const id = run.reshaping[0]!;
    const file = bestFirst((await store.forScene(id)).filter((f) => f.state === "unmatched"))[0];
    if (file) await writeLocalScene(host, file);
    run.reshaping = run.reshaping.slice(1);
  }
  if (run.reshaping.length > 0) return true;
  await host.kv.put(LOCAL_SCENE_SHAPE_KEY, String(LOCAL_SCENE_SHAPE));
  return false;
}

/**
 * Once: the numbered parts identified before #176 split off (`parts.ts`), Scene by Scene while
 * `more()` allows. True while some are left for the next call. A Scene StashDB does not answer now
 * is tried again at the next scan's end.
 */
async function splitEarlierParts(ctx: SplitContext, source: CatalogueSource, run: ScanRun, more: () => boolean): Promise<boolean> {
  if (!run.splitting) {
    if ((await ctx.host.kv.get(PARTS_SPLIT_KEY)) === "1") return false;
    const numbered = new Map<string, number>();
    for (const r of await ctx.store.all()) if (splittable(r) && r.sceneId && partNumber(r.path)) numbered.set(r.sceneId, (numbered.get(r.sceneId) ?? 0) + 1);
    run.splitting = [...numbered].filter(([, n]) => n >= 2).map(([id]) => id);
  }
  let splitCount = 0;
  while (run.splitting.length > 0 && (splitCount === 0 || more())) {
    splitCount++;
    const scene = await source.scene(run.splitting[0]!).catch(() => null);
    if (scene && !scene.deleted) await splitParts(ctx, scene);
    else if (!scene) run.splitRetry = true;
    run.splitting = run.splitting.slice(1);
  }
  if (run.splitting.length > 0) return true;
  if (!run.splitRetry) await ctx.host.kv.put(PARTS_SPLIT_KEY, "1");
  return false;
}

/** A run ending with nothing changed: the warning or held-back loss stays for the page. */
async function endUnchanged(host: Host, s: ScanState, run: ScanRun, at: number, why: { warning?: ScanWarning; held?: HeldLoss }): Promise<ScanStep> {
  const last = { ...run.counts, startedAt: run.startedAt, at, ...(why.warning ? { warning: why.warning } : { held: true as const }) };
  const next: ScanState = { ...s, last };
  delete next.run;
  if (why.held) next.held = why.held;
  await writeState(host, next);
  const progress = why.warning
    ? `Changed nothing: ${warningText(why.warning)}.`
    : `Changed nothing: held back until you confirm the loss (${why.held!.reasons.join("; ")}).`;
  return { done: true, progress };
}

/**
 * Judges the finished listings: a warning or a large loss ends the run unchanged; otherwise the
 * scan is healthy, counts toward the Missing wait, and the unlisted files become Missing.
 */
async function settle(
  host: Host,
  s: ScanState,
  run: ScanRun,
  store: LocalFileStore,
  sources: CatalogueSources,
  now: number,
  inTime: () => boolean,
): Promise<ScanStep | { wait: number } | null> {
  if (run.warning) return endUnchanged(host, s, run, now, { warning: run.warning });
  const all = await store.all();
  const byPlace = new Map(all.map((r) => [placeKey(r.root, r.path), r]));
  // Ignored files are not the library's: losing them is no loss, and they are dropped, never Missing.
  const present = all.filter((r) => r.state !== "missing" && r.state !== "ignored");
  const seen = new Set<string>();
  const dropping: Place[] = [];
  // A folder no longer picked in Ether: all its files are unlisted, a loss like any other.
  const roots = new Set(await readLocalRoots(host));
  const unpicked = new Set(all.filter((r) => !roots.has(r.root)).map((r) => r.root));
  const unnamed = all.filter((r) => unpicked.has(r.root)).map((r) => ({ root: r.root, path: r.path }));
  const unlisted = [...run.unlisted, ...unnamed]
    .map((g) => byPlace.get(placeKey(g.root, g.path)))
    .filter((r): r is LocalFileRecord => {
      if (!r || r.state === "missing" || seen.has(placeKey(r.root, r.path))) return false;
      seen.add(placeKey(r.root, r.path));
      if (r.state === "ignored") dropping.push({ root: r.root, path: r.path });
      return r.state !== "ignored";
    });

  // Moves first (`moves.ts`): a new file the same size and duration as an unlisted or Missing one is
  // that file, so it is not lost.
  const known = new Set(byPlace.keys());
  const returning = new Set(run.queue.filter((q) => q.returned).map((q) => placeKey(q.root, q.path)));
  const origins = [...unlisted, ...all.filter((r) => r.state === "missing" && !returning.has(placeKey(r.root, r.path)))];
  const probed = await probeForMoves(host, run.queue, origins, known, inTime);
  if (probed === "rate") {
    run.moveProbeWaits = (run.moveProbeWaits ?? 0) + 1;
    if (run.moveProbeWaits <= MAX_PROBE_RATE_WAITS) return { wait: 60_000 };
    host.log?.(`local-scan: gave up waiting on move probe rate limit after ${MAX_PROBE_RATE_WAITS} waits`);
  } else if (probed !== true) {
    return { wait: 0 };
  }
  delete run.moveProbeWaits;
  const paired = pairMoves(run.queue, origins, known, (id) => sources.forId(id) !== null);
  const lost = unlisted.filter((r) => !paired.has(placeKey(r.root, r.path)));

  if (lost.length > 0 && !(s.confirmed && lost.length <= s.confirmed.files)) {
    const reasons = lossReasons(present, lost, await lossPercent(host), unpicked);
    if (reasons.length > 0) {
      return endUnchanged(host, s, run, now, { held: { at: now, files: lost.length, reasons, sample: lost.slice(0, 10).map((r) => r.path) } });
    }
  }

  // No folder picked and nothing to lose: nothing was read, so the scan is not healthy (decision 5)
  // and Missing files' wait does not run. A loss of present files was held back above instead.
  if (roots.size === 0 && lost.length === 0) return endUnchanged(host, s, run, now, { warning: { root: "", reason: "none-picked" } });

  // Healthy: the time since the last healthy scan counts toward the wait, at most one interval.
  const interval = (await scanMinutes(host)) * 60_000;
  s.healthyMs = (s.healthyMs ?? 0) + (s.healthyAt !== undefined ? Math.max(0, Math.min(run.startedAt - s.healthyAt, interval)) : 0);
  s.healthyAt = run.startedAt;
  delete s.held;
  delete s.confirmed;
  run.settled = true;
  if (dropping.length > 0) run.dropping = dropping;
  // Each paired file takes its unlisted file's place at once; one that cannot (its StashDB Scene not
  // fetched) is a new file again, and the unlisted one goes Missing.
  const filters = await readFilters(host);
  for (const q of run.queue) {
    if (!q.from) continue;
    const origin = byPlace.get(placeKey(q.from.root, q.from.path))!;
    const moved = await movedRecord(host, q, origin, sources, filters, true);
    if (!moved) {
      delete q.from;
      if (origin.state !== "missing") lost.push(origin);
      continue;
    }
    await store.put(moved);
    await store.remove(origin.root, origin.path);
  }
  const missing = new Set((await store.all()).filter((r) => r.state === "missing" && r.sceneId).map((r) => r.sceneId!));
  for (const r of lost) {
    await goMissing(host, r, now, s.healthyMs, missing, { sources });
    if (r.state !== "set-aside" && r.sceneId) run.counts.missing = (run.counts.missing ?? 0) + 1;
  }
  run.unlisted = [];
  return null;
}

/** The fewest files a subfolder held for its emptying to be held back (grilling decision 23). */
const WHOLE_FOLDER_FILES = 3;

/** Why a loss is too large to make without the owner: a folder's share, or a whole subfolder. */
function lossReasons(present: LocalFileRecord[], losing: LocalFileRecord[], percent: number, unpicked: Set<string>): string[] {
  const reasons: string[] = [];
  for (const root of new Set(losing.map((r) => r.root))) {
    const had = present.filter((r) => r.root === root).length;
    const lost = losing.filter((r) => r.root === root).length;
    if (unpicked.has(root)) {
      reasons.push(`${root} is no longer picked in Ether: its ${lost} ${lost === 1 ? "file" : "files"} would go`);
      continue;
    }
    if (had > 0 && (lost / had) * 100 > percent) reasons.push(`${lost} of ${had} files in ${root} would go, more than ${percent}%`);
    // Folders of at least WHOLE_FOLDER_FILES files, every one of which would go; only the
    // outermost is named. A smaller one emptied follows the usual Missing wait.
    const perFolder = (list: LocalFileRecord[]) => {
      const m = new Map<string, number>();
      for (const r of list) if (r.root === root) for (let f = parentOf(r.path); f !== ""; f = parentOf(f)) m.set(f, (m.get(f) ?? 0) + 1);
      return m;
    };
    const inside = perFolder(present);
    const whole = [...perFolder(losing)].filter(([f, n]) => n === inside.get(f) && n >= WHOLE_FOLDER_FILES).map(([f]) => f);
    for (const f of whole.filter((f) => !whole.includes(parentOf(f))).sort()) reasons.push(`the whole folder ${f} would go`);
  }
  return reasons;
}
