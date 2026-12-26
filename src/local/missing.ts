// Missing files and the safety rules (spec: "Behaviour contracts", Losses and Missing; grilling
// decision 5; ticket 08). The scan (`scan.ts`) decides; this module holds the owner's two settings,
// what a Missing file does to its Scene, removal (after the wait or by hand), the console's two
// actions, and the small read models the Local library page and the adapter use.
//
// - **Healthy scans.** A scan changes anything only when every picked folder lists, and lists
//   something. Otherwise it changes nothing and the page warns.
// - **Losses.** Files a healthy scan no longer finds are unlisted only where a listing says so: a
//   folder listed completely that no longer holds them, or a folder that vanished from its listed
//   parent. A folder that failed to list, even part-way through its pages, proves nothing.
//   Losing more than `localLossPercent` (10%) of a folder's files, or every file of a subfolder,
//   holds the whole scan back until the owner confirms on the page.
// - **Missing.** A Missing file stops counting as its Scene's: a StashDB Scene stops being Available
//   through it (kept in the library meanwhile, whatever the import's exclusions), and a Local Scene
//   left with no file is hidden from StashFlow but kept, with its id, details and Watch history. A
//   file that returns unchanged brings it all back.
// - **The wait** is `localMissingDays` (7) of healthy scanning: each healthy scan adds the time
//   since the last healthy one, at most one scan interval, so days when the folder could not be read
//   do not count. A file Missing that long, or removed by hand, leaves the library
//   (`leave.ts`): its Local Scene goes, and a StashDB Scene the import excludes leaves too.

import type { Toast } from "../actions.ts";
import { readSettings } from "../catalogue/scope.ts";
import { installSources, type CatalogueSources } from "../catalogue/sources.ts";
import { isLocalSceneId } from "../catalogue/scene-id.ts";
import type { Host, KvService } from "../host.ts";
import type { StashDB } from "../stashdb/client.ts";
import { mergedThePornDBHidden } from "../theporndb/merge.ts";
import { pendingMerges } from "./fold-merges.ts";
import { noteHidden } from "./hidden.ts";
import { localFileLeft, removeLocalFile } from "./leave.ts";
import { LOCAL_SCAN_TASK_NAME, readScanState, runScanNow, writeScanState, type ScanState } from "./scan.ts";
import { RUN_NOW_JOB } from "../work/routes.ts";
import { writeLocalScene } from "./scenes.ts";
import { LocalFileStore, sceneOfRecord, type LocalFileRecord } from "./store.ts";

/** The owner's setting: the share of a folder's files one scan may lose without asking (percent). */
export const LOCAL_LOSS_PERCENT_SETTING = "localLossPercent";
export const LOCAL_LOSS_PERCENT = 10;
/** The owner's setting: days of healthy scans a file stays Missing before it is removed. */
export const LOCAL_MISSING_DAYS_SETTING = "localMissingDays";
export const LOCAL_MISSING_DAYS = 7;
/** The Local library page's buttons (`/ether/action/<name>`). */
export const LOCAL_CONFIRM_LOSS_ACTION = "local-confirm-loss";
export const LOCAL_REMOVE_MISSING_ACTION = "local-remove-missing";

const DAY_MS = 24 * 3_600_000;
/** How many Missing files the page lists by name. */
const LISTED = 50;

async function numberSetting(host: Host, key: string, fallback: number, min: number): Promise<number> {
  const raw = (await readSettings(host))[key];
  const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  return Number.isFinite(value) && value >= min ? value : fallback;
}

export const lossPercent = (host: Host) => numberSetting(host, LOCAL_LOSS_PERCENT_SETTING, LOCAL_LOSS_PERCENT, 0);
export const missingWaitMs = async (host: Host) => (await numberSetting(host, LOCAL_MISSING_DAYS_SETTING, LOCAL_MISSING_DAYS, 0)) * DAY_MS;

/** One Missing file as the page lists it. */
export interface MissingFile {
  root: string;
  path: string;
  since: number;
  missingAt: number;
}

export interface MissingSummary {
  count: number;
  files: MissingFile[];
}

/** The page's Missing list, and the adapter's hiding flag, from every record. */
export async function noteMissing(host: Host, records: LocalFileRecord[]): Promise<MissingSummary> {
  const missing = records.filter((r) => r.state === "missing").sort((a, b) => (a.missingSince ?? 0) - (b.missingSince ?? 0));
  const present = new Set(records.map(sceneOfRecord).filter((id): id is string => !!id));
  const hidden = missing.flatMap((r) => (r.sceneId && isLocalSceneId(r.sceneId) && !present.has(r.sceneId) ? [r.sceneId] : []));
  // A folded Local Scene's item is hidden too while its Viewers' history is merged (`fold.ts`).
  // So are ThePornDB Scenes Merged into StashDB's, by a stamp of their log (`theporndb/merge.ts`).
  await noteHidden(host.kv, [...hidden, ...(await pendingMerges(host.kv)).map((m) => m.from), ...(await mergedThePornDBHidden(host.kv))]);
  return {
    count: missing.length,
    files: missing.slice(0, LISTED).map((r) => ({ root: r.root, path: r.path, since: r.missingSince ?? 0, missingAt: r.missingAt ?? 0 })),
  };
}

export interface MissingOptions {
  sources?: CatalogueSources | null;
}

/**
 * A file a healthy scan no longer finds becomes Missing. `missing` holds the Scenes with a Missing
 * file, and gains this one's; `healthyMs` is the scans' healthy time now.
 */
export async function goMissing(host: Host, record: LocalFileRecord, now: number, healthyMs: number, missing: Set<string>, options: MissingOptions): Promise<void> {
  const store = new LocalFileStore(host.kv);
  if (record.state === "missing") return;
  if (record.state === "set-aside" || record.state === "ignored" || !record.sceneId) {
    // Not a Scene's file: nothing to keep (an Ignored one is dropped at once, ticket 10).
    await store.remove(record.root, record.path);
    return;
  }
  await missingAgain(host, { ...record, state: "missing", was: record.state, missingSince: now, missingAt: healthyMs }, missing, options);
}

/**
 * Store a Missing record (`state: "missing"`, with `was` and `sceneId`) and what that does to its
 * Scene. Used for a file just unlisted, and for one paired as moved that its MD5 then told apart
 * (ticket 09), which keeps the Missing time it had.
 */
export async function missingAgain(host: Host, record: LocalFileRecord, missing: Set<string>, options: MissingOptions): Promise<void> {
  const store = new LocalFileStore(host.kv);
  const sceneId = record.sceneId!;
  await store.put(record);
  missing.add(sceneId);
  if (isLocalSceneId(sceneId)) {
    // Written with the details it has (Guessed or the owner's), so nothing is lost while hidden.
    if ((await store.forScene(sceneId)).length === 0) await writeLocalScene(host, record, { hidden: true });
  } else await localFileLeft(host, sceneId, { sources: options.sources, missing });
}

/** Remove Missing files from the library; the Scenes they leave follow `leave.ts`. */
export async function removeMissing(host: Host, removing: LocalFileRecord[], all: LocalFileRecord[], options: MissingOptions): Promise<void> {
  const left = new Map<string, number>();
  for (const r of all) if (r.state === "missing" && r.sceneId) left.set(r.sceneId, (left.get(r.sceneId) ?? 0) + 1);
  for (const r of removing) {
    if (r.sceneId) left.set(r.sceneId, (left.get(r.sceneId) ?? 1) - 1);
    const missing = new Set([...left].filter(([, n]) => n > 0).map(([id]) => id));
    await removeLocalFile(host, r.root, r.path, { sources: options.sources, missing });
  }
}

/**
 * Confirm a held-back loss: the next scan may lose that many files, and it is asked for now, as
 * Run now asks for it (`runScanNow`).
 */
export async function confirmLossAction(host: Host, now = Date.now()): Promise<{ job?: string; toast?: Toast }> {
  const s = await readScanState(host);
  if (!s.held) return { toast: { text: "No scan is held back.", kind: "info" } };
  const next: ScanState = { ...s, confirmed: { files: s.held.files } };
  delete next.held;
  await writeScanState(host, next);
  if (!(await runScanNow(host, now))) return { toast: { text: "No folder picked. Pick folders for this plugin in Ether.", kind: "error" } };
  return { job: RUN_NOW_JOB, toast: { text: `Confirmed. ${LOCAL_SCAN_TASK_NAME} runs next and marks these files Missing.`, kind: "info" } };
}

/** Remove every Missing file now, without the wait. `stashdb` is the test seam. */
export async function removeMissingAction(host: Host, options: { stashdb?: StashDB | null; now?: number } = {}): Promise<{ toast: Toast; refresh?: boolean }> {
  const store = new LocalFileStore(host.kv);
  const all = await store.all();
  const missing = all.filter((r) => r.state === "missing");
  if (missing.length === 0) return { toast: { text: "No file is Missing.", kind: "info" } };
  await removeMissing(host, missing, all, { sources: await installSources(host, { stashdb: options.stashdb }) });
  const summary = await noteMissing(host, await store.all());
  await writeScanState(host, { ...(await readScanState(host)), missing: summary });
  return { toast: { text: `Removed ${missing.length} Missing ${missing.length === 1 ? "file" : "files"}.`, kind: "info" }, refresh: true };
}
