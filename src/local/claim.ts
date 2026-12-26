// Who claims a file the folder scan reads (#165): the order, as code. The scan (`scan.ts`) lists
// the folders, judges the listings and works the queue; for the file at its head it asks
// `claimFile`, which runs `CLAIM_ORDER`. The first step that applies takes the file and the rest
// never see it, so a new rule for files is a step put at its place here, checked against every
// step above it (ticket 30's first fix sat at the name Match and missed copies, which the copy step
// takes):
//
//   1. returned: a Missing file listed again unchanged is restored;
//   2. read: probed, its oshash read (or, under 64 KiB, its MD5): a file being written, not a
//      video, or unreadable stops here;
//   3. paired: a file paired as moved before the run was judged (`moves.ts`): its contents confirm
//      the move, or undo it and it goes on;
//   4. Ignored: its contents are an Ignored file's (ticket 10);
//   5. without a Catalogue source nothing can be told unmatched: tried again next scan;
//   6. moved: its contents are a Missing file's;
//   7. copied: its contents are a present file's; matched as that one was;
//   8. identified: a Fingerprint match (StashDB first, then ThePornDB by pHash: #13), else a name
//      Match on StashDB (unless a fingerprint settled it or the path held a Local Scene's file with
//      the same contents), else a Local Scene.
//
// Folds happen at steps 7 and 8 (the path held a Local Scene's file, `localSceneFileAt`).
//
// A step answers null (not its file: the next step), "taken" (done with: off the queue), "again"
// (changed so it is claimed afresh from step 1) or `{ wait }` (an Ether job runs: the call pauses).

import type { CatalogueFilters } from "../catalogue/filters.ts";
import { isLocalSceneId, localSceneId } from "../catalogue/scene-id.ts";
import type { FolderHashJob, Host } from "../host.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import type { CatalogueSources } from "../catalogue/sources.ts";
import { ThePornDBError } from "../theporndb/client.ts";
import type { StashDB, StashScene } from "../stashdb/client.ts";
import { faultCode } from "../words/model.ts";
import { autoFill } from "./auto-fill.ts";
import type { LocalSceneDetailsStore } from "./details.ts";
import { fingerprintQuery, lookUpFingerprintInTurn, lookUpFingerprints, OSHASH_MIN_BYTES, sceneOf, usableHash, type FingerprintVerdict } from "./fingerprint.ts";
import { identifyByName } from "./identify.ts";
import { partNumber, partOfLocalScene, splitParts, splittable } from "./parts.ts";
import { ignoredRecord } from "./ignored.ts";
import { ByContent, movedRecord, undoPairing } from "./moves.ts";
import { absolutePath, foldersOf } from "./roots.ts";
import type { Queued, ScanRun } from "./scan.ts";
import { guessedDetails, writeLocalScene } from "./scenes.ts";
import { writeSceneWithFile } from "./scene-with-file.ts";
import { contentKey, matchedScene, type LocalFileRecord, type LocalFileStore } from "./store.ts";
import type { TaskStep } from "../work/task.ts";

/** What a step answers for the file at the head of the queue. */
export type Claim = null | "taken" | "again" | { wait: number; refused?: TaskStep["refused"] };

/** What the steps work with: the run, the stores, the Catalogue sources, and the scan's own writes. */
export interface ClaimContext {
  host: Host;
  run: ScanRun;
  /** When the run's listings were last healthy (`ScanState.healthyMs`), for undoing a pairing. */
  healthyMs: number;
  store: LocalFileStore;
  /** StashDB, for a new Local Scene's details read from its path; null with no StashDB key. */
  db: StashDB | null;
  /** The install's Catalogue sources: a file's Scene is fetched from its own, and looked up by fingerprint on each. */
  sources: CatalogueSources;
  /** StashDB's source, for a name Match and numbered parts; null with no StashDB key. */
  source: CatalogueSource | null;
  filters: CatalogueFilters;
  /** Performer names by id, read once a call for name Matches. */
  performers: Map<string, string[]>;
  detailsStore: LocalSceneDetailsStore;
  clock: () => number;
  /** Store a file's record; a Scene it was the Local file of, and no longer is, may leave (ticket 15). */
  record: (next: LocalFileRecord) => Promise<void>;
  /** Fold a Local Scene into a StashDB Scene (`fold.ts`); the contents index is read again. */
  fold: (localId: string, scene: StashScene) => Promise<void>;
  /** What the recorded files' contents are (`moves.ts`), read again after a fold or an undone pairing. */
  contents: { current: ByContent };
}

type Step = (ctx: ClaimContext, file: Queued) => Promise<Claim>;

/**
 * A Fingerprint match's file at `path` that is a numbered part of `scene`: with another part beside
 * it, each becomes its own Local Scene (#176, `parts.ts`). A name Match is never a part.
 */
async function splitIfPart(ctx: ClaimContext, path: string, scene: StashScene): Promise<void> {
  if (partNumber(path)) await splitParts({ ...ctx, counts: ctx.run.counts }, scene);
}

/** 1. A Missing file listed again unchanged: its record and Scene as they were. */
const returned: Step = async (ctx, file) => {
  if (!file.returned) return null;
  const { run } = ctx;
  // A part of its Scene back beside parts split meanwhile is split too (`parts.ts`).
  const split = async (scene: StashScene, r: LocalFileRecord) => {
    if (splittable(r)) await splitIfPart(ctx, r.path, scene);
  };
  if (await restore(ctx.host, file, ctx.store, ctx.sources, ctx.filters, split)) {
    run.counts.returned = (run.counts.returned ?? 0) + 1;
    return "taken";
  }
  // Its Scene could not be fetched: without a Catalogue source, tried again next scan; when its
  // source no longer has it (or its source's key is gone), read again as a changed file.
  if (ctx.sources.list.length > 0) {
    delete file.returned;
    file.counted = true;
    run.counts.changed++;
    return "again";
  }
  run.counts.retry++;
  return "taken";
};

/** 2. Probed, and its contents told apart: its oshash, or under 64 KiB its MD5. */
const read: Step = async (ctx, file) => {
  const { host, run } = ctx;
  if (!file.probe) {
    // Looked at again just before the probe: a file that grew since the listing is still being written.
    const now = await Promise.resolve()
      .then(() => foldersOf(host).stat(file.root, file.path))
      .catch(() => null);
    if (now && (now.size !== file.size || (file.mtime !== undefined && now.mtime !== undefined && now.mtime !== file.mtime))) {
      if (file.counted) run.counts.changed--;
      run.counts.writing = (run.counts.writing ?? 0) + 1;
      return "taken";
    }
    try {
      const p = await host.media!.probe({ pattern: "file", path: absolutePath(file.root, file.path) });
      file.probe = { durationSec: p.durationSec ?? 0, ...("width" in p ? { width: p.width, height: p.height, container: p.container } : {}) };
    } catch (caught) {
      if (faultCode(caught) === "host_error") {
        await ctx.record({ root: file.root, path: file.path, size: file.size, mtime: file.mtime, state: "set-aside", seenAt: ctx.clock() });
        run.counts.setAside++;
      } else unread(run, file);
      return "taken";
    }
  }
  if (file.md5 === undefined && file.fingerprints?.oshash === undefined) {
    // Its oshash first (#133): Ether reads its first and last 64 KiB, at any size.
    let oshash: string | null = null;
    if (file.size >= OSHASH_MIN_BYTES) {
      try {
        oshash = usableHash("oshash", (await foldersOf(host).hash(file.root, file.path, { algorithms: ["oshash"] })).oshash);
      } catch {
        unread(run, file);
        return "taken";
      }
    }
    file.fingerprints = { ...file.fingerprints, oshash };
  }
  if (contentKey(file) === undefined) {
    // No oshash (a file under 64 KiB): its MD5 tells its contents apart.
    const md5 = await md5Of(host, run, file, ctx.clock());
    if (md5 === "wait") return { wait: 2000 };
    if (!md5) {
      unread(run, file);
      return "taken";
    }
    file.md5 = md5;
  }
  return null;
};

/** 3. A file paired as moved: its contents confirm the move, or undo it (`moves.ts`). */
const paired: Step = async (ctx, file) => {
  if (file.checked) return null;
  const before = await ctx.store.get(file.root, file.path);
  if (!before?.pairedWith) return null;
  if (contentKey(before.pairedWith) === contentKey(file)) {
    const { pairedWith: _paired, ...confirmed } = before;
    await ctx.record({ ...confirmed, size: file.size, mtime: file.mtime, probe: file.probe });
    ctx.run.counts.moved = (ctx.run.counts.moved ?? 0) + 1;
    return "taken";
  }
  await undoPairing(ctx.host, before, ctx.clock(), ctx.healthyMs, ctx.sources);
  ctx.contents.current = new ByContent(ctx.store);
  ctx.run.counts.split = (ctx.run.counts.split ?? 0) + 1;
  return null;
};

/** 4. An Ignored file's contents: the owner removed this file, moved, renamed or copied (ticket 10). */
const ignored: Step = async (ctx, file) => {
  if (file.checked) return null;
  const twin = (await twinsOf(ctx, file)).ignored;
  if (!twin) return null;
  const { root, path, size, mtime, probe } = file;
  const md5 = file.md5 ?? twin.md5;
  await ctx.record({ ...ignoredRecord(twin, ctx.clock()), root, path, size, mtime, probe, ...(md5 ? { md5 } : {}), seenAt: ctx.clock() });
  ctx.run.counts.ignored = (ctx.run.counts.ignored ?? 0) + 1;
  return "taken";
};

/** 5. Without a Catalogue source nothing can be told unmatched: the file is tried again next scan. */
const needsCatalogueSource: Step = async (ctx) => {
  if (ctx.sources.list.length > 0) return null;
  ctx.run.counts.retry++;
  return "taken";
};

/** 6. A Missing file's contents: that file moved. */
const moved: Step = async (ctx, file) => {
  if (file.checked) return null;
  const twin = (await twinsOf(ctx, file)).moved;
  if (!twin) return null;
  const record = await movedRecord(ctx.host, file, twin, ctx.sources, ctx.filters, false);
  if (!record) return null;
  await ctx.record({ ...record, ...(file.md5 ? { md5: file.md5 } : {}), seenAt: twin.seenAt });
  await ctx.store.remove(twin.root, twin.path);
  ctx.contents.current.note(twin, true);
  ctx.run.counts.moved = (ctx.run.counts.moved ?? 0) + 1;
  return "taken";
};

/** 7. A present file's contents: a second Local file of its Scene, matched the way the original was. */
const copied: Step = async (ctx, file) => {
  if (file.checked) return null;
  const original = (await twinsOf(ctx, file)).copied;
  // Past the contents checks either way: only its Fingerprint match or name Match is left.
  file.checked = true;
  if (!original) return null;
  const { run } = ctx;
  // The same contents: the same fingerprints and MD5.
  const md5 = file.md5 ?? original.md5;
  const second: LocalFileRecord = {
    root: file.root, path: file.path, size: file.size, mtime: file.mtime, probe: file.probe, ...(md5 ? { md5 } : {}), state: original.state, sceneId: original.sceneId, ...(original.partOf ? { partOf: original.partOf } : {}), seenAt: ctx.clock(),
    fingerprints: { ...file.fingerprints, ...original.fingerprints },
    ...(original.matchedBy ? { matchedBy: original.matchedBy } : {}),
  };
  if (isLocalSceneId(original.sceneId!)) {
    await ctx.record(second);
    await writeLocalScene(ctx.host, original);
    run.counts.unmatched++;
    return "taken";
  }
  const known = await ctx.sources.scene(original.sceneId!).catch(() => null);
  if (!known || known.deleted) return null;
  second.matched = matchedScene(known);
  // A Local Scene's file replaced in place by a copy of a Fingerprint match folds it (decision 25).
  const held = original.matchedBy === "fingerprint" ? localSceneFileAt(await ctx.store.get(file.root, file.path), contentKey(file)!) : null;
  if (held && !held.same) await ctx.fold(held.id, known);
  await ctx.record(second);
  await writeSceneWithFile(ctx.host, known, ctx.filters);
  run.counts.identified++;
  return "taken";
};

/** 8. A Fingerprint match first (ticket 18), else a name Match, else a Local Scene. */
const identified: Step = async (ctx, file) => {
  const { host, run, store, clock } = ctx;
  const { db, source } = ctx;
  const key = contentKey(file)!;
  // A Fingerprint match first (ticket 18): it beats any name. A file already found to be no
  // Catalogue Scene waits only for its MD5.
  const verdict = file.local ? null : await fingerprintStage(host, run, file, ctx.sources, ctx.clock());
  if (verdict === "wait") return { wait: 2000 };
  if (typeof verdict === "object" && verdict && "wait" in verdict) return verdict;
  if (verdict === "retry") {
    run.counts.retry++;
    return "taken";
  }
  const fingerprints = file.fingerprints ?? {};
  const byFingerprint = sceneOf(verdict);
  // A Local Scene's own file read again: only a fingerprint takes it from its Local Scene,
  // folding it; a name Match never does (`localSceneFileAt`).
  const was = await store.get(file.root, file.path);
  const held = localSceneFileAt(was, key);
  const ofLocalScene = held?.same ? held.id : null;
  const replacedOf = held && !held.same ? held.id : null;
  // A fingerprint on several Scenes, none clearly closest, leaves the file Unmatched: no name settles it.
  const found = file.local ? null : byFingerprint ?? (verdict || ofLocalScene || !source ? null : await identifyByName(source, file.path, file.probe!.durationSec, ctx.performers));
  // A part split from this Scene (`parts.ts`), or a file of its Local Scene, found to be it again
  // stays that Local Scene's.
  const partOf = was?.partOf ?? (held ? await partOfLocalScene(store, held.id) : undefined);
  const scene = found && ofLocalScene && partOf === found.id ? null : found;
  // The same contents read again keep their MD5; a new Local Scene's id is its file's MD5, read
  // in full now (#133), and only for it.
  if (!file.md5 && was?.md5 && contentKey(was) === key) file.md5 = was.md5;
  if (!scene && !ofLocalScene && !file.md5) {
    file.local = true;
    const md5 = await md5Of(host, run, file, ctx.clock());
    if (md5 === "wait") return { wait: 2000 };
    if (!md5) {
      unread(run, file);
      return "taken";
    }
    file.md5 = md5;
  }
  const md5 = file.md5;
  if (byFingerprint) run.counts.byFingerprint = (run.counts.byFingerprint ?? 0) + 1;
  // A Local Scene keeps the details it has (Guessed or confirmed); a new one is filled in
  // from its path (ticket 06), and tried again next scan when StashDB cannot read its names
  // (with no StashDB key, its date alone).
  const localId = scene ? null : (ofLocalScene ?? localSceneId(md5!));
  let details = localId ? await ctx.detailsStore.get(localId) : null;
  let fresh = false;
  if (!scene && !details) {
    const filled = await autoFill(db, file.path).catch(() => null);
    if (!filled) {
      run.counts.retry++;
      return "taken";
    }
    details = guessedDetails(file.path, filled);
    fresh = true;
  }
  const next: LocalFileRecord = {
    root: file.root,
    path: file.path,
    size: file.size,
    mtime: file.mtime,
    probe: file.probe,
    ...(md5 ? { md5 } : {}),
    // A video StashDB does not know is the Local file of its own Local Scene (ticket 05).
    state: scene ? "identified" : "unmatched",
    sceneId: scene ? scene.id : localId!,
    // A phash asked for again changes nothing about when the file came.
    seenAt: file.rephash && was ? was.seenAt : clock(),
    fingerprints,
    ...(scene ? { matchedBy: byFingerprint ? ("fingerprint" as const) : ("name" as const), matched: matchedScene(scene) } : {}),
    ...(!scene && partOf && ofLocalScene ? { partOf } : {}),
  };
  // Folded first, so the Local Scene's item is never deleted as its last file leaves (`fold.ts`).
  if (scene && ofLocalScene) await ctx.fold(ofLocalScene, scene);
  else if (byFingerprint && replacedOf && partOf !== byFingerprint.id) await ctx.fold(replacedOf, byFingerprint);
  await ctx.record(next);
  if (scene) {
    await writeSceneWithFile(host, scene, ctx.filters);
    run.counts.identified++;
    if (byFingerprint) await splitIfPart(ctx, file.path, scene);
  } else {
    if (fresh) await ctx.detailsStore.put(localId!, details!);
    await writeLocalScene(host, next, { details: details! });
    if (!file.rephash) run.counts.unmatched++;
  }
  return "taken";
};

/** Who claims a file, in order: the first step that answers takes it. */
export const CLAIM_ORDER: readonly Step[] = [returned, read, paired, ignored, needsCatalogueSource, moved, copied, identified];

/** The claim on the file at the head of the queue: the first step's answer, or "taken" when none had one. */
export async function claimFile(ctx: ClaimContext, file: Queued): Promise<Exclude<Claim, null>> {
  twins.delete(file);
  for (const step of CLAIM_ORDER) {
    const claim = await step(ctx, file);
    if (claim) return claim;
  }
  return "taken";
}

// ---------------------------------------------------------------------------------------------
// What the steps read

type Twins = Awaited<ReturnType<ByContent["twins"]>>;
/** A file's twins by contents, read once per claim (after a pairing is undone, the index read again). */
const twins = new WeakMap<Queued, { of: ByContent; twins: Twins }>();

async function twinsOf(ctx: ClaimContext, file: Queued): Promise<Twins> {
  const kept = twins.get(file);
  if (kept && kept.of === ctx.contents.current) return kept.twins;
  const found = await ctx.contents.current.twins(contentKey(file)!, file.root, file.path);
  twins.set(file, { of: ctx.contents.current, twins: found });
  return found;
}

/**
 * The Local Scene whose file this path held, as it is now or as it was before it went Missing (not
 * Ignored), and whether `key` (`contentKey`) is the same contents. Read again unchanged inside, only a fingerprint
 * takes it from its Local Scene (ticket 16); replaced in place (a better copy downloaded over it),
 * it is still that Local Scene's file, and a Fingerprint match folds it (decision 25).
 */
function localSceneFileAt(was: LocalFileRecord | null | undefined, key: string): { id: string; same: boolean } | null {
  const unmatched = was?.state === "unmatched" || (was?.state === "missing" && was.was === "unmatched");
  if (!unmatched || !was.sceneId || !isLocalSceneId(was.sceneId)) return null;
  return { id: was.sceneId, same: contentKey(was) === key };
}

/** A new file whose probe or read failed: tried again next scan, its size noted (see `ScanRun.unread`). */
function unread(run: ScanRun, file: Queued): void {
  run.counts.retry++;
  run.unread = [...(run.unread ?? []), file.size];
}

/** Max wall time for a single Ether `phash` background job before cancelling it. */
export const PHASH_TIMEOUT_MS = 5 * 60_000;
/** Max time an Ether `md5` background job can stay at the same byte count before cancelling it. */
export const MD5_STALL_MS = 5 * 60_000;
/** Max total wall time for a single Ether `md5` background job even while bytes keep advancing. */
export const MD5_MAX_MS = 30 * 60_000;
/** Max time to wait on another plugin job occupying Ether's single folder-hash slot. */
export const HASH_SLOT_WAIT_MS = 10 * 60_000;

function trackHashProgress(run: ScanRun, job: FolderHashJob, now: number): void {
  const bytes = job.bytes ?? 0;
  const current = run.hashing;
  if (!current || current.id !== job.id) {
    run.hashing = { id: job.id, startedAt: now, lastBytes: bytes, lastProgressAt: now };
    return;
  }
  const startedAt = current.startedAt ?? now;
  const lastBytes = current.lastBytes ?? 0;
  const lastProgressAt = current.lastProgressAt ?? startedAt;
  run.hashing = bytes > lastBytes
    ? { id: job.id, startedAt, lastBytes: bytes, lastProgressAt: now }
    : { id: job.id, startedAt, lastBytes, lastProgressAt };
}

function clearHashState(run: ScanRun): void {
  delete run.hashing;
  delete run.hashSlotWaitAt;
}

function hashTimedOut(kind: "phash" | "md5", hashing: NonNullable<ScanRun["hashing"]>, now: number): boolean {
  const startedAt = hashing.startedAt ?? now;
  if (kind === "phash") return now - startedAt >= PHASH_TIMEOUT_MS;
  const lastProgressAt = hashing.lastProgressAt ?? startedAt;
  return now - lastProgressAt >= MD5_STALL_MS || now - startedAt >= MD5_MAX_MS;
}

/**
 * Start, or poll, the background hash job of the file at the head of the queue (Ether runs one per
 * plugin, `plugins/hash_jobs.go`). "wait": it still runs, or another job of the plugin does. Null
 * when it failed or timed out.
 */
async function hashJob(
  host: Host,
  run: ScanRun,
  kind: "phash" | "md5",
  now: number,
  start: () => Promise<FolderHashJob> | FolderHashJob,
): Promise<FolderHashJob | "wait" | null> {
  const folders = foldersOf(host);
  const startedNow = !run.hashing;
  let activeId = run.hashing?.id;
  let job: FolderHashJob;
  try {
    job = run.hashing ? await folders.hashPoll(run.hashing.id) : await start();
    if (startedNow) {
      activeId = job.id;
      delete run.hashSlotWaitAt;
    }
    if (job.state === "running") {
      trackHashProgress(run, job, now);
      if (startedNow) {
        job = await folders.hashPoll(job.id);
        if (job.state === "running") trackHashProgress(run, job, now);
      }
    }
  } catch (caught) {
    // Another job of this plugin still runs (Ether allows one): wait for it, up to HASH_SLOT_WAIT_MS.
    if (/already has a running job|global job limit/.test(caught instanceof Error ? caught.message : String(caught))) {
      if (run.hashSlotWaitAt === undefined) run.hashSlotWaitAt = now;
      if (now - run.hashSlotWaitAt >= HASH_SLOT_WAIT_MS) {
        delete run.hashSlotWaitAt;
        return null;
      }
      return "wait";
    }
    // Best-effort cancel so a poll error does not leave an orphaned job holding the single hash slot.
    if (activeId) {
      try {
        await folders.hashCancel(activeId);
      } catch {
        // Ignore cancel failure; we still drop the broken handle.
      }
    }
    clearHashState(run);
    return null;
  }
  if (job.state === "running") {
    if (hashTimedOut(kind, run.hashing!, now)) {
      let cancelled: FolderHashJob | undefined;
      try {
        cancelled = await folders.hashCancel(job.id);
      } catch {
        cancelled = undefined;
      }
      clearHashState(run);
      // If the job finished just before cancel reached Ether, keep its completed result.
      return cancelled?.state === "done" ? cancelled : null;
    }
    return "wait";
  }
  clearHashState(run);
  return job;
}

/** The file's MD5 from Ether's background job, asked for alone (#133). "wait": it still runs; null when it failed. */
async function md5Of(host: Host, run: ScanRun, file: Queued, now: number): Promise<string | "wait" | null> {
  const job = await hashJob(host, run, "md5", now, () => foldersOf(host).hashStart(file.root, file.path, { algorithms: ["md5"] }));
  if (job === "wait") return "wait";
  return (job?.state === "done" ? job.result?.md5?.toLowerCase() : undefined) ?? null;
}

/**
 * The file's Fingerprint match (`fingerprint.ts`): its oshash looked up on StashDB first (read
 * before the checks); a match there settles it. Otherwise Ether's phash job, and both looked up
 * together, then ThePornDB by the pHash when StashDB has nothing (#13). "wait": the phash job runs;
 * `{ wait }`: ThePornDB's pace has not come round; "retry": a source failed (or ThePornDB is cooling
 * down after a 429), the file is tried again next scan.
 */
async function fingerprintStage(host: Host, run: ScanRun, file: Queued, sources: CatalogueSources, now: number): Promise<FingerprintVerdict | "wait" | Exclude<Claim, string | null> | "retry"> {
  const fp = (file.fingerprints ??= {});
  const durationSec = file.probe?.durationSec ?? 0;
  if (!file.oshashLookedUp) {
    if (sources.stashdb && usableHash("oshash", fp.oshash)) {
      let verdict;
      try {
        [verdict] = await lookUpFingerprints(sources.stashdb, [{ fingerprints: { oshash: fp.oshash }, durationSec }]);
      } catch {
        return "retry";
      }
      if (sceneOf(verdict)) return verdict!;
    }
    file.oshashLookedUp = true;
  }
  if (fp.phash === undefined) {
    if (!(durationSec > 0)) fp.phash = null;
    else {
      const job = await hashJob(host, run, "phash", now, () => foldersOf(host).hashStart(file.root, file.path, { algorithms: ["phash"] }));
      if (job === "wait") return "wait";
      fp.phash = job?.state === "done" ? usableHash("phash", job.result?.phash) : null;
    }
  }
  if (fingerprintQuery(fp).length === 0) return null;
  try {
    return await lookUpFingerprintInTurn(sources, { fingerprints: fp, durationSec }, host);
  } catch (caught) {
    if (caught instanceof ThePornDBError && caught.failure === "paced") return { wait: caught.retryInMs, refused: { hadTurn: caught.hadTurn } };
    return "retry";
  }
}

/** A Missing file found again unchanged: its record and Scene as they were. False when its Catalogue Scene cannot be fetched. */
async function restore(host: Host, file: Queued, store: LocalFileStore, sources: CatalogueSources, filters: CatalogueFilters, after: (scene: StashScene, r: LocalFileRecord) => Promise<void>): Promise<boolean> {
  const r = await store.get(file.root, file.path);
  if (!r || r.state !== "missing" || !r.was || !r.sceneId) return true;
  const { was, missingSince: _since, missingAt: _at, ...rest } = r;
  const restored: LocalFileRecord = { ...rest, state: was };
  if (isLocalSceneId(r.sceneId)) {
    await store.put(restored);
    await writeLocalScene(host, restored);
    return true;
  }
  let scene;
  try {
    scene = await sources.scene(r.sceneId);
  } catch {
    return false;
  }
  if (!scene || scene.deleted) return false;
  await store.put(restored);
  await writeSceneWithFile(host, scene, filters);
  await after(scene, restored);
  return true;
}
