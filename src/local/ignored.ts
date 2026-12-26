// Ignored files (spec: stories 49-53; grilling decision 15; ticket 10). The owner removes a Local
// file from the library on the Local library page; the plugin cannot delete it (folders are
// read-only), so the file is **Ignored, by its contents (`contentKey`) and path**:
//
// - Its record stays, `state: "ignored"`, with the Scene it was a file of (`was`, `sceneId`). It
//   is no Scene's Local file, so its Local Scene goes from Ether (`leave.ts`; edits and Watch
//   history stay, by Scene id), and a StashDB Scene only loses the file: the import's rules apply
//   to it again, as for any file Missing past the wait.
// - Scans skip a file at an Ignored path without probing or hashing it, and a new file with an
//   Ignored file's contents is Ignored too, so moving, renaming or copying it does not bring it back
//   (`scan.ts`). Ignored files are never paired as moves by size (`moves.ts`): the contents decide.
// - An Ignored file no longer on disk is dropped at the end of the scan that finds it unlisted (once
//   that scan's new files are hashed, so a move is still caught), never Missing and never counted
//   as a loss that holds a scan back.
// - Restoring puts the record back as it was and writes its Scene again (a Catalogue Scene fetched
//   by id from its source); when that source cannot be asked, the record is dropped and a scan
//   finds the file anew.
//
// The page names a file by its path (relative to the picked folder, or in full) or a whole Scene
// by its id: a page form cannot draw a button per row (only `ether.settingsForm` posts values).

import { readFilters } from "../catalogue/filters.ts";
import { isLocalSceneId, isSceneId } from "../catalogue/scene-id.ts";
import type { Host, KvService } from "../host.ts";
import type { StashDB } from "../stashdb/client.ts";
import { installSources, type CatalogueSources } from "../catalogue/sources.ts";
import { actionValues, type Toast } from "../actions.ts";
import { localFileLeft, removeLocalFile, scenesWithMissing } from "./leave.ts";
import { noteMissing } from "./missing.ts";
import { absolutePath } from "./roots.ts";
import { n } from "../numbers.ts";
import { LOCAL_SCAN_TASK_NAME, readScanState, runScanNow, writeScanState } from "./scan.ts";
import { RUN_NOW_JOB } from "../work/routes.ts";
import { writeLocalScene } from "./scenes.ts";
import { writeSceneWithFile } from "./scene-with-file.ts";
import { isSceneFile, LocalFileStore, sceneOfRecord, type LocalFileRecord } from "./store.ts";

/** The page's one form (`/ether/action/local-file`): `file`, and `change`, Remove or Restore. */
export const LOCAL_FILE_ACTION = "local-file";

/** The page's Ignored list (`local/ignored`), rewritten whenever a file is Ignored, restored or dropped. */
const SUMMARY_KEY = "local/ignored";
/** How many Ignored files the page lists by name (Ether draws a table's first 100 rows). */
const LISTED = 100;

export interface IgnoredFile {
  root: string;
  path: string;
  sceneId?: string;
  at: number;
}

export interface IgnoredSummary {
  count: number;
  files: IgnoredFile[];
}

export async function readIgnored(kv: KvService): Promise<IgnoredSummary> {
  try {
    const raw = await kv.get(SUMMARY_KEY);
    const s = raw ? (JSON.parse(raw) as IgnoredSummary) : null;
    if (s && Array.isArray(s.files)) return { count: s.count ?? s.files.length, files: s.files };
  } catch {
    // Unreadable: as if none.
  }
  return { count: 0, files: [] };
}

/** The page's Ignored list, from every record. */
export async function noteIgnored(host: Host, records: LocalFileRecord[]): Promise<IgnoredSummary> {
  const ignored = records.filter((r) => r.state === "ignored").sort((a, b) => (b.ignoredAt ?? 0) - (a.ignoredAt ?? 0) || a.path.localeCompare(b.path));
  const summary: IgnoredSummary = {
    count: ignored.length,
    files: ignored.slice(0, LISTED).map((r) => ({ root: r.root, path: r.path, ...(r.sceneId ? { sceneId: r.sceneId } : {}), at: r.ignoredAt ?? 0 })),
  };
  if (summary.count > 0) await host.kv.put(SUMMARY_KEY, JSON.stringify(summary));
  else await host.kv.delete(SUMMARY_KEY);
  return summary;
}

/** The Ignored record a file becomes: no longer its Scene's, remembering which it was. */
export function ignoredRecord(r: LocalFileRecord, now: number): LocalFileRecord {
  const { pairedWith: _paired, missingSince: _since, missingAt: _at, ...rest } = r;
  const before = isSceneFile(r) ? (r.state as "identified" | "unmatched") : r.was;
  return { ...rest, state: "ignored", ...(before ? { was: before } : {}), ignoredAt: r.ignoredAt ?? now };
}

interface Options {
  stashdb?: StashDB | null;
  now?: number;
}

const sourcesOf = (host: Host, options: Options): Promise<CatalogueSources> => installSources(host, { stashdb: options.stashdb });

/** Ignore one present Local file: its record changes, and its Scene follows `leave.ts`. */
async function ignore(host: Host, r: LocalFileRecord, now: number, sources: CatalogueSources): Promise<void> {
  const store = new LocalFileStore(host.kv);
  await store.put(ignoredRecord(r, now));
  const sceneId = sceneOfRecord(r);
  if (!sceneId) return;
  await localFileLeft(host, sceneId, { sources });
  // A Local Scene with a Missing file left is kept hidden, as Missing ones are (ticket 08).
  if (isLocalSceneId(sceneId) && (await store.forScene(sceneId)).length === 0) {
    const missing = (await store.all()).find((x) => x.state === "missing" && x.sceneId === sceneId);
    if (missing) await writeLocalScene(host, missing, { hidden: true });
  }
}

/** Put an Ignored file back as it was. False when its StashDB Scene could not be fetched. */
async function unignore(host: Host, r: LocalFileRecord, sources: CatalogueSources): Promise<boolean> {
  const store = new LocalFileStore(host.kv);
  const { ignoredAt: _at, was, ...rest } = r;
  if (!was || !r.sceneId) {
    await store.remove(r.root, r.path);
    return false;
  }
  const restored: LocalFileRecord = { ...rest, state: was };
  if (isLocalSceneId(r.sceneId)) {
    await store.put(restored);
    await writeLocalScene(host, restored);
    return true;
  }
  const scene = await sources.scene(r.sceneId).catch(() => null);
  if (!scene || scene.deleted) {
    // Read again by the next scan, as a new file.
    await store.remove(r.root, r.path);
    return false;
  }
  await store.put(restored);
  await writeSceneWithFile(host, scene, await readFilters(host));
  return true;
}

/** The records a typed name means: a Scene's (by its id) or the file at a path, relative or in full. */
function named(all: LocalFileRecord[], typed: string, which: (r: LocalFileRecord) => boolean): LocalFileRecord[] {
  const id = typed.toLowerCase();
  const byScene = isSceneId(id);
  return all.filter((r) => which(r) && (byScene ? r.sceneId?.toLowerCase() === id : r.path === typed || absolutePath(r.root, r.path) === typed));
}

const fail = (text: string) => ({ toast: { text, kind: "error" as const }, refresh: false });
const files = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;

const typedFile = (body: unknown) => {
  const v = actionValues(body).file;
  return typeof v === "string" ? v.trim() : "";
};

/** Write the page's lists again after a change. */
async function noteAll(host: Host): Promise<void> {
  const all = await new LocalFileStore(host.kv).all();
  await noteIgnored(host, all);
  await writeScanState(host, { ...(await readScanState(host)), missing: await noteMissing(host, all) });
}

/**
 * Remove (the page form's `file`): the file at a path, or every Local
 * file of a Scene by its id, becomes Ignored. A Missing one is not on disk: dropped.
 */
export async function localRemoveAction(host: Host, body: unknown, options: Options = {}): Promise<{ toast: Toast; refresh: boolean }> {
  const typed = typedFile(body);
  if (!typed) return fail("Type the Local file's path, or a Scene's id.");
  const store = new LocalFileStore(host.kv);
  const hits = named(await store.all(), typed, (r) => !!sceneOfRecord(r) || (r.state === "missing" && !!r.sceneId));
  if (hits.length === 0) return fail(`No Local file in the library is at "${typed}" or of that Scene.`);
  const sources = await sourcesOf(host, options);
  const now = options.now ?? Date.now();
  for (const r of hits) {
    if (r.state === "missing") {
      await removeLocalFile(host, r.root, r.path, { sources, missing: await scenesWithMissing(host) });
    } else await ignore(host, r, now, sources);
  }
  await noteAll(host);
  const ignored = hits.filter((r) => r.state !== "missing").length;
  const dropped = hits.length - ignored;
  const text = [ignored > 0 ? `Ignored ${files(ignored)}: scans skip ${ignored === 1 ? "it" : "them"} until you restore ${ignored === 1 ? "it" : "them"}.` : "", dropped > 0 ? `Removed ${files(dropped)} already Missing.` : ""]
    .filter(Boolean)
    .join(" ");
  return { toast: { text, kind: "success" }, refresh: true };
}

/** Restore: an Ignored file by its path, or a Scene's by its id, back in the library. */
export async function localRestoreAction(host: Host, body: unknown, options: Options = {}): Promise<{ toast: Toast; refresh: boolean; job?: string }> {
  const typed = typedFile(body);
  if (!typed) return fail("Type the Ignored file's path, or its Scene's id.");
  const hits = named(await new LocalFileStore(host.kv).all(), typed, (r) => r.state === "ignored");
  if (hits.length === 0) return fail(`"${typed}" is not Ignored: no Ignored file is at that path or of that Scene.`);
  const sources = await sourcesOf(host, options);
  let later = 0;
  for (const r of hits) if (!(await unignore(host, r, sources))) later++;
  await noteAll(host);
  if (later === 0) return { toast: { text: `Restored ${files(hits.length)} to the library.`, kind: "success" }, refresh: true };
  const restored = hits.length - later;
  const said = restored > 0 ? `Restored ${files(restored)} to the library. ` : "";
  // Files whose Scene could not be written now are found anew by a scan, asked for here as Run now asks.
  if (await runScanNow(host, options.now ?? Date.now())) {
    const rest = `${n(later)} ${restored > 0 ? "more " : later === 1 ? "file " : "files "}${later === 1 ? "returns" : "return"}`;
    return { job: RUN_NOW_JOB, toast: { text: `${said}${rest} with the ${LOCAL_SCAN_TASK_NAME.toLowerCase()}, which runs next.`, kind: "info" }, refresh: true };
  }
  const text = `${said}${files(later)} will be read again by a folder scan once a folder is picked.`;
  return { toast: { text, kind: "info" }, refresh: true };
}

/** The page's form: remove the named file or Scene's files from the library, or restore them, as chosen. */
export async function localFileAction(host: Host, body: unknown, options: Options = {}): Promise<{ toast: Toast; refresh: boolean; job?: string }> {
  const change = actionValues(body).change;
  if (change === "remove") return localRemoveAction(host, body, options);
  if (change === "restore") return localRestoreAction(host, body, options);
  return fail("Choose whether to remove the file or restore it.");
}
