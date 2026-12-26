// A Favourite's Packs Matched against its own Scenes (pack-favourites-match, ticket 03), for the
// "Packs of Favourites" job (`pack-favourites.ts`), one bounded step a call.
//
// - **The Favourite's Scenes** are paged from the Catalogue source (`studioScenes` and
//   `performerScenes`: a Performer's every Scene, a Studio's with its sub-studios'), one page a
//   call, oldest created first (an
//   order an edit does not change), and held for the pass in kv (`pack-fav/scenes/<n>`, a page
//   each), deleted when the pass ends. Scenes the plugin's Owner settings leave out of the
//   Catalogue are held and scored too, so they tie; only the Catalogue's are written (`keepScene`
//   in `writeAssigned`; a ThePornDB Scene only when the Catalogue keeps that Scene, as the keep
//   leaves out more than What to import: creator sites, Scenes StashDB holds, `theporndb/keep.ts`).
//   A ThePornDB Favourite's Scenes come from ThePornDB (25 a page, at its pace): its pace or
//   cooldown goes to the caller (`pack-favourites.ts`), which comes back later for the work not
//   done, never counted as a failed page; Scenes written before it are counted.
// - **Each file goes to one Scene at most** (spec "One Scene per file"): every Scene is scored
//   against every file by the in-pack rule (`fileScores`), whose score is its tie order (the exact
//   date, the title, the Studio, agreeing numbers); a file goes to the Scene with the highest score,
//   and to none when two Scenes share it (Same-day Scenes, a file of a date and the Studio only:
//   Play decides as before). A Scene given several files takes its best (the score, then the
//   larger: `byScoreThenSize`, as `ruleChoice` sorts). `MATCH_PAIRS_PER_CALL` Scene-and-file pairs a call at most: a
//   Pack holds up to 1,500 files and a Studio thousands of Scenes.
// - **A Scene given a file of a debrid-cached torrent Pack** is stored with that file as a Release
//   and written to Ether as Available at once, with no probe first (spec "Making a Scene
//   Available"). A Pack Matched against fresh Scenes had no search this pass, so is asked of the
//   debrid service first: one it no longer holds gives its file unchecked, for Play, not Available
//   (`NotCached`); Recheck probes it soon, from a queue of its own (`settle`'s `packMatch`), and it is kept
//   out of "Newly prepared". A Scene already Available gains it as another Release.
//   `WRITES_PER_CALL` Scenes a call (a StashDB read and an item write each).
// - **A record of Matched Packs** per Favourite (`pack-fav/matched/<favourite>`): a Pack Matched
//   before is not Matched again on a later pass. A Pack is recorded only once every Scene it gave
//   a file is written, so a pass lost before then leaves it to be Matched again.
// - **Scenes a Favourite gains later** (ticket 05), called `fresh` throughout (`HeldScene.n`,
//   `HeldScenes.fresh`, `PackMatching.fresh`, `FavouritePass.fresh`): the record keeps which Scenes
//   have been Matched (a short hash of each id); on a later pass the Scenes not in it are scored
//   against every Pack Matched for the Favourite before, from its kept list, with no listing.
// - **One Scene per file across Matches** (ticket 05): every Match of a Pack, a Favourite's first,
//   another Favourite's, or its gained Scenes', is weighed against the Pack's record of the score
//   each file was given at (`weighMatch`, `pack-match-record.ts`), as if every Scene had been
//   Matched at once: a Scene that out-scores the Scene a file went to takes it, and one that ties
//   leaves it to neither; a Scene that loses its file loses that Release, and is written as not
//   Available when nothing else it has starts at once (`withdrawAssigned`), and takes its next
//   best file of the Pack, if it has one of its own.
//
// - **A Scene given a file of an NZB Pack** is stored with it unchecked, and the file is queued for
//   a Usenet check of its own (`pack-checks.ts`), which makes the Scene Available. A Scene already
//   Available has the file held, not checked, until it leaves Available (play-tiers decision 13).
//   A file inside an archive set is not queued: no check can say it is the Scene's (a probe cannot
//   name it), so Play does.
// - **Files are named by `packFileId`**: the index, and inside an archive set the path's hash too
//   (the set's files share one index).

import type { Host } from "../host.ts";
import { withTagsOf } from "../catalogue/write-scenes.ts";
import { keepScene, readFilters, type CatalogueFilters } from "../catalogue/filters.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import { sceneFacts } from "../matching/facts.ts";
import type { SceneFacts } from "../matching/rule-f.ts";
import type { CatalogueSources } from "../catalogue/sources.ts";
import { thePornDBWaiting } from "../theporndb/refusals.ts";
import { byScoreThenSize, fileScores } from "./pack-rule.ts";
import { PackStore, type ReadPack } from "./pack-store.ts";
import { withFile } from "./pack-leads.ts";
import { packFileId, type PackFileMatch } from "./pack-match-record.ts";
import { catalogueScene, queuePackChecks, type PackCheck } from "./pack-checks.ts";
import { settle, writeReleases } from "./availability.ts";
import { utcDay } from "./prewarm-queue.ts";
import { debridTorrent, hashText, MAX_RELEASES, rank, sameFile } from "./search.ts";
import { ReleaseStore, startsNow } from "./store.ts";

/** Scenes asked of the Favourite's source a page (a call); ThePornDB answers 25 of them. */
export const SCENES_PER_PAGE = 100;
/** Scene-and-file pairs scored a call, at most (the in-pack rule runs in Ether's slow guest). */
export const MATCH_PAIRS_PER_CALL = 30_000;
/** Scenes written a call, at most: a Catalogue source read and an item write each. */
export const WRITES_PER_CALL = 10;
/** A source's page that fails is asked again this many times before the pass Matches nothing. */
const PAGE_TRIES = 3;

const SCENES_PREFIX = "pack-fav/scenes/";
const MATCHED_PREFIX = "pack-fav/matched/";

/** A held Scene: its id and what the in-pack rule reads of it. */
interface HeldScene {
  i: string;
  f: SceneFacts;
  /** Fresh: not Matched for the Favourite before (ticket 05). */
  n?: 1;
}

/** The Favourite's Scenes held for the pass. */
export interface HeldScenes {
  /** Next page to ask of the Favourite's source (from 1). */
  page: number;
  /** Scenes the source has answered so far. */
  seen: number;
  /** Kv chunks written (`pack-fav/scenes/<n>`). */
  chunks: number;
  /** Every page read. */
  done: boolean;
  /** Pages that failed in a row. */
  fails: number;
  /** Fresh Scenes held: not Matched for the Favourite before (ticket 05). */
  fresh?: number;
  /** The source failed `PAGE_TRIES` times: this pass Matches nothing. */
  failed?: boolean;
}

/** One Pack being Matched, between calls. */
export interface PackMatching {
  /** The Pack's `keptKey`. */
  key: string;
  /** Where the next call starts: a chunk, and a Scene in it. */
  chunk: number;
  at: number;
  /** For each file Matched so far (`packFileId`): the best score, and the Scenes holding it. */
  best: Record<string, [number, string[]]>;
  /** Only the fresh Scenes, against a Pack Matched for the Favourite before (ticket 05). */
  fresh?: true;
}

/**
 * A torrent Pack Matched against fresh Scenes (no search this pass) that the debrid service no
 * longer holds, by `keptKey`: "uncached", its files are stored for Play, not Available; "refused",
 * the Owner's "Cached torrents only" refuses its download, so it is not Matched at all and the
 * gained Scenes wait for a later pass (`pack-favourites.ts`).
 */
export type NotCached = Record<string, "uncached" | "refused">;

/**
 * A Scene and one Pack file: the Scene's id, the Pack's `keptKey`, the file's `packFileId`. Stored
 * as a tuple in the pass's queues (`FavouritePass.toWrite`, `toWithdraw`); a Pack file's Usenet
 * check names the same three as `PackCheck.s`, `.p` and `.f`.
 */
export type PackAssignment = [scene: string, pack: string, file: string];

export const newHeldScenes = (): HeldScenes => ({ page: 1, seen: 0, chunks: 0, done: false, fails: 0 });


const compact = (f: SceneFacts): SceneFacts => ({
  title: f.title,
  studio: f.studio,
  date: f.date,
  performers: f.performers,
  ...(f.studioAliases?.length ? { studioAliases: f.studioAliases } : {}),
  ...(f.code ? { code: f.code } : {}),
  ...(f.movie ? { movie: f.movie } : {}),
});

/** Read one more page of the Favourite's Scenes into the pass's chunks; `held` is updated in place. */
export async function holdScenesPage(host: Host, sources: CatalogueSources, kind: "studio" | "performer", id: string, held: HeldScenes, matchedBefore: Set<string> = new Set()): Promise<void> {
  let got;
  try {
    // Oldest created first: an edit made between two calls does not move a Scene to a page read already.
    // The Favourite's own source answers for it; another's id has no Scenes here.
    const source = sources.forId(id);
    got = !source ? { count: 0, scenes: [] } : await (kind === "studio" ? source.studioScenes(id, held.page, SCENES_PER_PAGE) : source.performerScenes(id, held.page, SCENES_PER_PAGE));
  } catch (caught) {
    if (thePornDBWaiting(caught)) throw caught;
    held.fails++;
    if (held.fails >= PAGE_TRIES) Object.assign(held, { failed: true, done: true });
    return;
  }
  held.fails = 0;
  // Every Scene, those the plugin's Owner settings leave out of the Catalogue too: such a Same-day
  // Scene still ties for a file. Only the Catalogue's are written (`writeAssigned`).
  const scenes: HeldScene[] = got.scenes
    .filter((s) => !s.deleted)
    .map((s) => ({ i: s.id, f: compact(sceneFacts(s)), ...(matchedBefore.has(sceneMark(s.id)) ? {} : { n: 1 as const }) }));
  held.fresh = (held.fresh ?? 0) + scenes.filter((s) => s.n).length;
  if (scenes.length > 0) {
    await host.kv.put(`${SCENES_PREFIX}${held.chunks}`, JSON.stringify(scenes));
    held.chunks++;
  }
  held.seen += got.scenes.length;
  held.page++;
  if (got.scenes.length === 0 || held.seen >= got.count) held.done = true;
}

/** Drop the pass's held Scenes. */
export async function dropHeldScenes(host: Host, held: HeldScenes | undefined): Promise<void> {
  for (let n = 0; n < (held?.chunks ?? 0); n++) await Promise.resolve(host.kv.delete(`${SCENES_PREFIX}${n}`)).catch(() => undefined);
}

const chunks = kvRecords<HeldScene[]>(Array.isArray, () => []);
const readChunk = (host: Host, n: number): Promise<HeldScene[]> => chunks.read(host.kv, `${SCENES_PREFIX}${n}`);

/**
 * Score the next Scenes against the Pack's files, `MATCH_PAIRS_PER_CALL` pairs at most; answers
 * true once every held Scene has been scored.
 */
export async function matchSlice(host: Host, pack: ReadPack, m: PackMatching, held: HeldScenes): Promise<boolean> {
  const videos = pack.files;
  const perCall = Math.max(1, Math.floor(MATCH_PAIRS_PER_CALL / Math.max(1, videos.length)));
  let scored = 0;
  while (m.chunk < held.chunks && scored < perCall) {
    const chunk = await readChunk(host, m.chunk);
    for (; m.at < chunk.length && scored < perCall; m.at++, scored++) {
      const scene = chunk[m.at]!;
      if (m.fresh && !scene.n) continue;
      for (const { f, score } of fileScores(scene.f, videos, pack.release.title)) {
        const key = packFileId(f);
        const best = m.best[key];
        if (!best || score > best[0]) m.best[key] = [score, [scene.i]];
        else if (score === best[0] && !best[1].includes(scene.i)) best[1].push(scene.i);
      }
    }
    if (m.at >= chunk.length) {
      m.chunk++;
      m.at = 0;
    }
  }
  return m.chunk >= held.chunks;
}

/** Each Scene's file (`packFileId`) from a Match's files: a Scene given several takes the best, in the in-pack rule's order (`byScoreThenSize`). */
function chosenFiles(pack: ReadPack, match: PackFileMatch): Map<string, string> {
  const sizes = new Map(pack.files.map((f) => [packFileId(f), f.size]));
  const chosen = new Map<string, { file: string; score: number; f: { size: number } }>();
  for (const [file, [score, owner]] of Object.entries(match)) {
    if (owner === 0) continue;
    const here = { file, score, f: { size: sizes.get(file) ?? 0 } };
    const was = chosen.get(owner);
    if (!was || byScoreThenSize(here, was) < 0) chosen.set(owner, here);
  }
  return new Map([...chosen].map(([id, { file }]) => [id, file]));
}

/** The Scene a file goes to among those holding its best score: the one, or 0 for an even tie. */
const ownerOf = (ids: string[]): string | 0 => (ids.length === 1 ? ids[0]! : 0);

/** What a Match changes in a Pack's record, and in the Scenes' Releases. */
export interface MatchOutcome {
  /** The record's files whose Scene changed, to keep once the Scenes below are written. */
  changes: PackFileMatch;
  /** Scenes given a file they did not have. */
  writes: PackAssignment[];
  /** Scenes that may hold a file now another Scene's or tied: each loses it if it does. */
  withdrawals: PackAssignment[];
}

/**
 * A scored Match (`m`) weighed against the Pack's record, as if every Scene, of every Favourite the
 * Pack was Matched for, had been Matched at once (ticket 05): a file goes to a Scene that out-scores
 * the record's, and to none on an even tie. Used for a Pack's first Match for a Favourite (every
 * Scene scored; a Pack another Favourite Matched has a record) and for its fresh Scenes. A Scene
 * is never weighed against itself, so a pass Matched again after it was lost changes nothing more. Every Scene that may hold a changed file (the record's, and those this
 * Match scored best on it) is to lose it, unless it is the file's new Scene: a Scene's file is
 * not always its best in the record (a wrong length moves it to the Pack's next file).
 */
export function weighMatch(pack: ReadPack, record: PackFileMatch, m: PackMatching): MatchOutcome {
  const changes: PackFileMatch = {};
  const withdrawals: PackAssignment[] = [];
  for (const [file, [score, ids]] of Object.entries(m.best)) {
    const was = record[file];
    const owner = ownerOf(ids);
    if (!was || score > was[0]) changes[file] = [score, owner];
    else if (score === was[0] && was[1] !== 0 && owner !== was[1]) changes[file] = [score, 0];
    else continue;
    const holders = new Set([...(was && was[1] !== 0 ? [was[1]] : []), ...ids]);
    for (const id of holders) if (id !== changes[file]![1]) withdrawals.push([id, m.key, file]);
  }
  const before = chosenFiles(pack, record);
  const after = chosenFiles(pack, { ...record, ...changes });
  const writes: PackAssignment[] = [...after].filter(([id, file]) => before.get(id) !== file).map(([id, file]) => [id, m.key, file]);
  return { changes, writes, withdrawals };
}

/** What writing Scenes did, for the job's counts. */
export interface Written {
  available: number;
  versions: number;
  /** ThePornDB's pace or cooldown, which stopped the slice: the caller keeps the counts, then throws it. */
  waiting?: unknown;
}

/**
 * Write up to `WRITES_PER_CALL` of the waiting Scenes (`queue`, taken from its front): each Scene's
 * Pack file stored as a Release. A debrid-cached torrent's: the Scene written to Ether as Available
 * (not "Newly prepared") and queued for Recheck. An NZB's: stored unchecked and queued for its
 * Usenet check (`pack-checks.ts`), which makes the Scene Available; one inside an archive set is
 * left to Play, which checks it. A Scene already Available gains
 * it as another Release. `favourite` (`kind:id`) is the Favourite whose Match this is. ThePornDB's
 * pace stops the slice: the Scenes not yet written go back to the front of `queue`, and those
 * written are counted (`waiting`).
 */
export async function writeAssigned(host: Host, sources: CatalogueSources, queue: PackAssignment[], now: number, favourite: string, notCached: NotCached = {}): Promise<Written> {
  const out: Written = { available: 0, versions: 0 };
  const store = new ReleaseStore(host);
  const packs = new PackStore(host);
  const opened = new Map<string, ReadPack | null>();
  let filters: CatalogueFilters | undefined;
  const checks: PackCheck[] = [];
  const slice = queue.splice(0, WRITES_PER_CALL);
  for (const [at, [id, key, fileId]] of slice.entries()) {
    if (!opened.has(key)) opened.set(key, await packs.withRelease(key));
    const pack = opened.get(key);
    const file = pack?.files.find((f) => packFileId(f) === fileId);
    if (!pack || !file) continue;
    // A torrent: Matched in this pass from a debrid-cached one (`playsNow` when listed, or asked
    // again before a Match from its kept list, `notCached`); Recheck asks again. An NZB's file:
    // unchecked until its own check.
    // A torrent known by Ether's descriptor alone is a torrent too (`debridTorrent`), never an NZB.
    const nzb = !debridTorrent(pack.release);
    const uncached = !nzb && notCached[key] === "uncached";
    // An NZB's file is never checked (`readiness.ts`): it starts at once only once its own check passes.
    const candidate = withFile({ candidate: nzb || uncached ? pack.release : { ...pack.release, cached: true } }, file);
    const before = await store.get(id).catch(() => null);
    // A file put aside for the Scene, a Usenet Pack's incomplete file only until it lapses.
    if (before?.putAside?.has(candidate, now)) continue;
    const others = before?.releases ?? [];
    if (others.some((r) => sameFile(r, candidate))) continue;
    const releases = rank([candidate, ...others]).slice(0, MAX_RELEASES);
    if (!releases.some((r) => sameFile(r, candidate))) continue;
    let scene: Awaited<ReturnType<typeof catalogueScene>>;
    try {
      scene = await catalogueScene(host, sources, id);
    } catch (caught) {
      // ThePornDB's pace: this one and the rest wait, and the checks of those written go now.
      queue.unshift(...slice.slice(at));
      await queuePackChecks(host, checks);
      return { ...out, waiting: caught };
    }
    filters ??= await readFilters(host);
    if (!scene || scene.stash.deleted || !keepScene(scene.held ? withTagsOf(scene.held, scene.stash) : scene.stash, filters)) continue;
    const wasAvailable = startsNow(before);
    // Made Available by the Match: a held torrent on a Scene not Available before. Queued for
    // Recheck and not "Newly prepared" (`settle`'s `packMatch`). An NZB waits for its check
    // (`pack-checks.ts`), a torrent no debrid service holds for Play.
    const makes = !nzb && !uncached && !wasAvailable;
    await writeReleases(host, id, makes ? { cause: "packMatch", scene: { stash: scene.stash, filters, shown: false } } : null, () => store.update(id, (latest) =>
      nzb || uncached
        ? {
          // What a search found stays as it was: an incomplete file or a Pack put aside leaves the
          // record the Match found (`pack-checks.ts`).
          ...latest,
          releases,
        }
        : {
          ...latest,
          releases,
          // As a search that found it now, so a Play uses it and does not search first.
          checkedAt: wasAvailable ? latest.checkedAt : now,
          failed: undefined,
          miss: undefined,
        },
    ));
    // A file inside an archive set gets no background check (play-tiers decision 39): a probe cannot
    // name it (`probedQuery`), so its check could not make the Scene Available. Play decides.
    if (nzb && !file.insideArchive) {
      // An Available Scene's file is held, never checked, until the Scene leaves Available (`pack-checks.ts`).
      checks.push({ s: id, p: key, f: fileId, d: scene.stash.release_date ?? "", x: wasAvailable ? 1 : 0, a: utcDay(now), k: favourite });
    }
    // A torrent no debrid service holds: kept for Play, which may queue its download.
    if (uncached) continue;
    if (wasAvailable) {
      out.versions++;
      continue;
    }
    if (nzb) continue;
    out.available++;
  }
  await queuePackChecks(host, checks);
  return out;
}

/** A file to withdraw from a Scene, and the tries it has had (its source or Ether failing). */
export type PackWithdrawal = [...PackAssignment, tries?: number];

/** A withdrawal is tried this many times before it is dropped. */
const WITHDRAW_TRIES = 5;

/**
 * Withdraw from each Scene (`queue`, `WRITES_PER_CALL` taken from its front) the Pack file a later
 * Match gave another Scene or left tied (ticket 05): the Release goes if the Scene holds it, and a
 * Scene with nothing that starts at once is written as not Available (one with a Local file
 * stays). Decided by what starts now, not by whether the Release was there, so a withdrawal
 * whose source read or item write failed is tried again (to the back of the queue) and writes
 * the Scene then. Answers how many Scenes were written as not Available; ThePornDB's pace stops
 * the slice as in `writeAssigned` (`waiting`), the rest back at the front of `queue`.
 */
export async function withdrawAssigned(host: Host, sources: CatalogueSources, queue: PackWithdrawal[]): Promise<{ unmarked: number; waiting?: unknown }> {
  let unmarked = 0;
  const store = new ReleaseStore(host);
  const packs = new PackStore(host);
  const opened = new Map<string, ReadPack | null>();
  const again: PackWithdrawal[] = [];
  const retry = (entry: PackWithdrawal) => {
    const tries = (entry[3] ?? 0) + 1;
    if (tries < WITHDRAW_TRIES) again.push([entry[0], entry[1], entry[2], tries]);
  };
  const slice = queue.splice(0, WRITES_PER_CALL);
  for (const [at, entry] of slice.entries()) {
    const [id, key, fileId] = entry;
    if (!opened.has(key)) opened.set(key, await packs.withRelease(key));
    const pack = opened.get(key);
    const file = pack?.files.find((f) => packFileId(f) === fileId);
    if (!pack || !file) continue;
    const gone = withFile({ candidate: pack.release }, file);
    const record = await store.get(id).catch(() => null);
    if (!record) continue;
    if (record.releases.some((r) => sameFile(r, gone))) {
      await store.update(id, (latest) => {
        const releases = latest.releases.filter((r) => !sameFile(r, gone));
        // With nothing left, searched again on the next Play.
        return { ...latest, releases, ...(releases.length === 0 ? { checkedAt: 0, searchedAt: undefined } : {}) };
      });
    }
    try {
      // Not Available once nothing starts at once (a Local file keeps it): the item rebuilt from
      // its Catalogue source, a ThePornDB Scene's from the one Ether holds.
      if ((await settle(host, id, "packMatch", { stash: () => sources.scene(id), shown: true })) === "no") unmarked++;
    } catch (caught) {
      // ThePornDB's pace: written again by a later call, its tries not counted.
      if (thePornDBWaiting(caught)) {
        queue.unshift(...slice.slice(at), ...again);
        return { unmarked, waiting: caught };
      }
      retry(entry);
    }
  }
  queue.push(...again);
  return { unmarked };
}

/** A Scene as the record of Matched Scenes keeps it: a short hash of its id. */
const sceneMark = (id: string) => hashText(id).slice(0, MARK_LENGTH);
const MARK_LENGTH = 12;

interface MatchedRecord {
  packs: string[];
  /** The Scenes Matched for the Favourite (ticket 05): `sceneMark`s run together. */
  scenes?: string;
}

/** Strict: only the job reads it, and what it could not read it would list and Match again. */
const matchedKept = kvRecords<{ packs?: unknown; scenes?: unknown }>(isKeyed, () => ({}));
async function readMatched(host: Host, favourite: string): Promise<MatchedRecord> {
  const record = await matchedKept.read(host.kv, `${MATCHED_PREFIX}${favourite}`);
  return {
    packs: Array.isArray(record.packs) ? record.packs.filter((k): k is string => typeof k === "string") : [],
    ...(typeof record.scenes === "string" ? { scenes: record.scenes } : {}),
  };
}

/** The Packs Matched for a Favourite (`kind:id`), by `keptKey`. */
export async function matchedPacks(host: Host, favourite: string): Promise<Set<string>> {
  return new Set((await readMatched(host, favourite)).packs);
}

/** Record a Pack Matched for a Favourite. */
export async function noteMatched(host: Host, favourite: string, key: string): Promise<void> {
  const record = await readMatched(host, favourite);
  if (record.packs.includes(key)) return;
  await host.kv.put(`${MATCHED_PREFIX}${favourite}`, JSON.stringify({ ...record, packs: [...record.packs, key] }));
}

/** The Scenes Matched for a Favourite before (`sceneMark`s), for `holdScenesPage`. */
export async function matchedScenes(host: Host, favourite: string): Promise<Set<string>> {
  const marks = (await readMatched(host, favourite)).scenes ?? "";
  const out = new Set<string>();
  for (let i = 0; i + MARK_LENGTH <= marks.length; i += MARK_LENGTH) out.add(marks.slice(i, i + MARK_LENGTH));
  return out;
}

/**
 * Record every Scene held this pass as Matched for the Favourite: each has been scored against
 * every Pack the record holds (ticket 05). Scenes no longer the Favourite's drop out.
 */
export async function noteMatchedScenes(host: Host, favourite: string, held: HeldScenes): Promise<void> {
  let marks = "";
  for (let n = 0; n < held.chunks; n++) for (const s of await readChunk(host, n)) marks += sceneMark(s.i);
  const record = await readMatched(host, favourite);
  await host.kv.put(`${MATCHED_PREFIX}${favourite}`, JSON.stringify({ ...record, scenes: marks }));
}
