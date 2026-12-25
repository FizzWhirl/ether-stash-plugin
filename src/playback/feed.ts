// Recent releases from the owner's indexers, matched to Scenes without searching (2026-11-23).
//
// Ether watches its indexers' newest releases for its own titles (`internal/availability`: one
// page per indexer every 30 minutes, matched locally). A plugin can read the same pages:
// `indexer_search` with an empty query and a category answers each indexer's newest releases
// (#583). So every `FEED_EVERY` the feed (a task of Background work, `work-tasks.ts`):
//
// 1. reads that page once, keeping only releases not seen before (`seen`, at most `MAX_SEEN` keys);
// 2. keeps those named the way scene releases are (`Studio YY MM DD Performer Name Title …`) with a
//    date in the last `MAX_AGE_DAYS`;
//    A release named by a JAV title's product code (`SAVR-242 …`) is kept too while the Owner keeps
//    ThePornDB's JAV titles, and found by that code (`javTitleOfRelease`);
// 3. finds the Scene on the Catalogue source (`catalogue/source.ts`): the performer the name starts with (two or three words, by name or
//    alias), then that performer's Scenes on that date, kept when the release Matches by rule (f).
//    Ether's own library search (`kinds.browse`) is refused in a job ("requires an authenticated
//    frontend adapter viewer", v0.3.18 candidate, 2026-11-23), so the source answers instead:
//    StashDB with its key, then ThePornDB with its token, for a release StashDB has no Scene for
//    (StashDB is the record; a release it was asked about is not asked again, `notOnStashDB`). A
//    Porn Tube entry names its ThePornDB Scene (`porndb:<number>`), which is read by that number
//    first, kept when the release Matches it by the same rule. A ThePornDB Scene Matched is kept in
//    the Catalogue (`keepThePornDBScenes`: with both keys, only when no StashDB Scene Matches it),
//    that Scene alone: a Studio's whole history comes only from a Favourite (the Owner's
//    decision, 2026-12-19). ThePornDB is paced (`theporndb/client.ts`): a release whose
//    request has to wait goes back to the head of the queue, and the step comes back then; one it
//    answers badly for is put back for a later retry (`putBack`);
// 4. stores the release for that Scene when it has nothing that plays now, so a Play needs no
//    search. A debrid-cached torrent marks the Scene Available at once (`debrid_check` may run in a
//    job). An NZB is checked on Usenet at once while the day's background checks last (Ether
//    v0.3.19, #735), its running time read and held to the Scene's (#926, `checkForScene`): it
//    marks the Scene Available when complete and the right length, is put aside (`PutAside`) when
//    incomplete or the wrong length, and waits for Play's check when Ether cannot check now.
//    A torrent nobody holds is kept for Ether to download when the owner allows (#708).
//
// The Hint providers' catalogues are read on the same poll (`hints/catalogues.ts`, 2026-11-24):
// their release names join the queue (any date: an addon's catalogue is not only this month's), and
// the StashDB ids TPB holds torrents for are asked about one by one (`stashIds`), as Play does. A
// provider or indexer that fails costs only its own part of the poll.
//
// One page per indexer per run is what Ether's own feed costs. Matching costs two small StashDB
// calls per release kept in step 2 (a performer's id is remembered for the run); on ThePornDB a
// few more the first time a Performer is seen (their number, kept for good).

import { plural } from "../actions.ts";
import { countsSentence, endJobRun } from "../job-reply.ts";
import { readFilters, keepScene } from "../catalogue/filters.ts";
import { sceneToItem } from "../catalogue/item.ts";
import { kvRecords } from "../kv-records.ts";
import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import type { Host, KindItemInput } from "../host.ts";
import { sceneFacts } from "../matching/facts.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import { SCENES_ON_A_DATE, type StashDB, type StashScene } from "../stashdb/client.ts";
import { catalogueSources } from "../catalogue/sources.ts";
import { releaseMatchesScene, scenesItNames } from "../matching/rule-f.ts";
import { pollHintCatalogues } from "../hints/catalogues.ts";
import { PROVIDERS } from "../hints/providers.ts";
import { errorMessage, tpbAddonBase, tpbHints } from "../hints/tpb.ts";
import { MAX_PACK_FILES_TRIED } from "./verdict.ts";
import { withSkipped } from "./indexers.ts";
import { heldSceneItem } from "../catalogue/held-item.ts";
import { writeReleases } from "./availability.ts";
import { notePrepared } from "./prepared.ts";
import { PutAside } from "./put-aside.ts";
import { candidatesOf, checkDescriptors, noIndexerAnswered, NO_INDEXER_ANSWERED, debridTorrent, factsFromItem, markCached, MAX_RELEASES, rank, releaseKey, sameFile, sceneSeconds, type Candidate } from "./search.ts";
import { isUsenet, playsNow, startsAtOnce, waitsForDownload } from "./readiness.ts";
import { ReleaseStore } from "./store.ts";
import { checkForScene } from "./usenet.ts";
import { applyVerdict } from "./verdict.ts";
import { noteIndexerAnswer } from "../status/setup.ts";
import { PER_PAGE, type ThePornDB } from "../theporndb/client.ts";
import { thePornDBKeyRejected, thePornDBWaiting } from "../theporndb/refusals.ts";
import type { TaskStep } from "../work/task.ts";
import { noteLookedUp } from "../scope/seen.ts";
import { creatorSiteLeftOut, keepThePornDBScenes, readCreatorSites } from "../theporndb/keep.ts";
import { stashDbKeyRemoved } from "../theporndb/key-removed.ts";
import { readThePornDBKey, thePornDBFor } from "../theporndb/key.ts";
import { StashDBError } from "../stashdb/client.ts";
import { codeSearches, releaseProductCodes, listsKept } from "../theporndb/jav-movies.ts";
import { sameProductCode } from "../matching/product-code.ts";
import { kvIds, thePornDBSourceFor } from "../theporndb/source.ts";
import type { HintCandidate } from "../hints/catalogues.ts";

export const FEED_STATE_KEY = "feed/state";
/** How often the feed is read (the manifest's schedule says the same). */
export const FEED_EVERY_MS = 30 * 60 * 1000;
/**
 * After a poll no indexer answered (#7, `noIndexerAnswered`), the next is due this much later, less
 * the minute of slack every poll has (`readDueAt`). The Hint providers are read again with it.
 */
export const FEED_RETRY_MS = 5 * 60 * 1000;
export const MAX_SEEN = 3000;
/** Hint catalogue entries already read (`hints/catalogues.ts`). */
export const MAX_HINT_SEEN = 6000;
/** StashDB ids from TPB's catalogue waiting to be asked about. */
export const MAX_STASH_IDS = 500;
const HINT_PROVIDER = new Map(Object.values(PROVIDERS).map((p) => [p.label, p.id]));
export const MAX_QUEUE = 300;
export const MAX_AGE_DAYS = 60;
export const MAX_PER_CALL = 8;
/** A job call stops starting new lookups after this long. */
export const CALL_BUDGET_MS = 4000;

/**
 * A release waiting to be Matched; a Porn Tube one with its ThePornDB Scene once read
 * (`sceneOfQueued`); one named by a product code with how many of its searches were answered
 * (`javTitleOfRelease`); one whose Performers' days are asked one by one (`daysMatches`): so a
 * lookup thrown back by ThePornDB's pace goes on from the next request, never from the first again.
 */
export type QueuedRelease = HintCandidate & {
  numbered?: StashScene | null;
  codeSearchesDone?: number;
  /** ThePornDB's Scenes of its date that it Matches, by the Performer asked about (`daysMatches`). */
  days?: Record<string, StashScene[]>;
  /** With both keys: StashDB was asked and has no Scene for it, so ThePornDB is asked next. */
  notOnStashDB?: true;
  /** Its bad answers from ThePornDB, and when the first came (ms). */
  badAnswers?: { count: number; first: number };
  /** Put back: when it is asked about again (ms). */
  retryAt?: number;
};

/**
 * Bad answers from ThePornDB (an error status, no answer, an answer that cannot be read) that give a
 * queued release up, once the first is also `GIVE_UP_AFTER_MS` old: part of ThePornDB can fail for
 * hours while the rest answers, and a release waiting then is as good as any. An outage longer than
 * that can still cost the releases asked about in it.
 */
export const MAX_BAD_ANSWERS = 3;
export const GIVE_UP_AFTER_MS = 24 * 60 * 60 * 1000;
/** The wait before ThePornDB is asked again after its first bad answer is `FEED_RETRY_MS`; after a later one, this. */
const LATER_RETRY_MS = 60 * 60 * 1000;
const retryWait = (badAnswers: number) => (badAnswers <= 1 ? FEED_RETRY_MS : LATER_RETRY_MS);

export interface FeedState {
  v: 1;
  /** Release keys already read, newest last. */
  seen: string[];
  /** Releases waiting to be matched (a Porn Tube one with its ThePornDB Scene's number). */
  queue: QueuedRelease[];
  /** When the feed was last read (ms). */
  polledAt?: number;
  /** The current or last run's numbers. */
  run?: FeedRun;
  /** Performer names looked up this run, to their ids (empty: none found); ThePornDB's prefixed `theporndb:`. */
  performerIds?: Record<string, string[]>;
  /** Hint catalogue entries already read, newest last. */
  hintSeen?: string[];
  /** StashDB ids TPB holds torrents for, waiting to be asked about. */
  stashIds?: string[];
  /** The next deeper page of TPB's `stashdb_cat`. */
  tpbSkip?: number;
  /** Releases waiting for their `retryAt`, apart from the queue so that neither it nor the run waits for them. */
  putBack?: QueuedRelease[];
  /**
   * Set by a bad answer from ThePornDB, removed by a good one: the release it was for, and, once two
   * different releases in a row had one, until when nothing is asked of ThePornDB (it may be down
   * for everyone) and how often that wait was set.
   */
  bad?: { release: string; until?: number; waits: number };
  /** What failed on the last poll (an indexer read, a Hint provider). */
  errors?: string[];
  /** The last finished run, for the Diagnostics page. */
  last?: FeedRun & { at: number };
}

export interface FeedRun {
  read: number;
  fresh: number;
  named: number;
  matched: number;
  stored: number;
  ready: number;
  /** Releases and Scene ids read from the Hint providers' catalogues. */
  hints?: number;
}

const emptyRun = (): FeedRun => ({ read: 0, fresh: 0, named: 0, matched: 0, stored: 0, ready: 0, hints: 0 });

const states = kvRecords<FeedState>((s) => s.v === 1 && Array.isArray(s.seen) && Array.isArray(s.queue), () => ({ v: 1, seen: [], queue: [] }));
/** Where the feed is. Throws when storage fails: begun again, the releases waiting would be lost and those seen read again. */
export const readFeedState = (host: Host): Promise<FeedState> => states.read(host.kv, FEED_STATE_KEY);

const writeState = (host: Host, s: FeedState) => host.kv.put(FEED_STATE_KEY, JSON.stringify(s));

/** A scene release's name: Studio, date, and the words after it up to the first tag. */
export interface SceneName {
  studio: string;
  /** `YYYY-MM-DD`. */
  date: string;
  /** The words after the date, before `XXX`, a resolution or a format. */
  words: string[];
}

const TAG = /^(?:xxx|\d{3,4}p|4k|uhd|hd|sd|mp4|mkv|web(?:-?dl|rip)?|hevc|x26[45]|h26[45]|repack|proper|internal|split|scenes?|vr\d*|.*-[a-z0-9]+)$/i;

/** A release-name word that starts the tech tail (`XXX`, `1080p`, `MP4-WRB`): the words before it are the name. */
export const isTagWord = (word: string) => TAG.test(word);

export function sceneName(title: string, now: number, maxAgeDays = MAX_AGE_DAYS): SceneName | null {
  const m = /^([A-Za-z][A-Za-z0-9]*)[ ._-]+(\d{2})[ ._-](\d{2})[ ._-](\d{2})[ ._-]+(.+)$/.exec(title.trim());
  if (!m) return null;
  const [, studio, yy, mm, dd, rest] = m;
  const date = `20${yy}-${mm}-${dd}`;
  const at = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(at) || at > now + 2 * 86_400_000 || now - at > maxAgeDays * 86_400_000) return null;
  const words: string[] = [];
  for (const w of rest!.split(/[ ._]+/)) {
    if (!w || TAG.test(w)) break;
    words.push(w);
  }
  return words.length >= 2 ? { studio: studio!, date, words } : null;
}

/** The performer the words start with: two or three words, as a `performers` facet takes names. */
export const leadNames = (words: string[]) => [words.slice(0, 2).join(" "), ...(words.length >= 3 ? [words.slice(0, 3).join(" ")] : [])];

/** Whether the feed can be read here: Ether's indexers, the kinds and a Catalogue source's key. */
const feedReadable = async (host: Host) => !!host.sources && !!host.kinds && ((await readApiKey(host)) !== null || (await readThePornDBKey(host)) !== null);

/** Wanted when the feed is due, or releases wait to be Matched or for a retry that is due. */
export async function feedWanted(host: Host, now = Date.now()): Promise<boolean> {
  if (!(await feedReadable(host))) return false;
  const s = await readFeedState(host);
  const due = dueAt(s);
  return due === null || now >= due || s.queue.length > 0 || (s.stashIds?.length ?? 0) > 0;
}

/** Whether as many releases wait as are held: the indexers are not read, since what they gave would be lost. */
const full = (s: FeedState) => s.queue.length + (s.putBack?.length ?? 0) >= MAX_QUEUE;

/**
 * When the indexers are next read: a minute short of `FEED_EVERY_MS` after the last read, so a want
 * read just early still reads it; null: never read, due now.
 */
const readDueAt = (s: FeedState): number | null => (full(s) ? Infinity : s.polledAt === undefined ? null : s.polledAt + FEED_EVERY_MS - 60_000);

/** When the feed next has work with an empty queue: its next read or its next retry, whichever is first. */
function dueAt(s: FeedState): number | null {
  const read = readDueAt(s);
  return read === null ? null : Math.min(read, ...(s.putBack ?? []).map((q) => q.retryAt ?? 0));
}

/** When the feed next falls due; null when it cannot be read here or has never been read (due now). */
export async function feedDueAt(host: Host): Promise<number | null> {
  if (!(await feedReadable(host))) return null;
  return dueAt(await readFeedState(host));
}

/** Run now: the feed due at once (its last read forgotten); false when it cannot be read here. */
export async function runFeedNow(host: Host): Promise<boolean> {
  if (!(await feedReadable(host))) return false;
  const s = await readFeedState(host);
  if (s.polledAt !== undefined) {
    delete s.polledAt;
    await writeState(host, s);
  }
  return true;
}

export type FeedStep = Pick<TaskStep, "done" | "progress" | "continueInMs" | "refused">;

/** One step of New releases. */
export async function feedStep(host: Host, now = Date.now(), clock: () => number = Date.now, stashdb?: StashDB): Promise<FeedStep> {
  const started = clock();
  const s = await readFeedState(host);
  const apiKey = stashdb ? null : await readApiKey(host);
  const db = stashdb ?? (apiKey ? stashdbFor(host, apiKey) : null);
  const tpdbKey = await readThePornDBKey(host);
  // StashDB's key removed from a both-keys install: ThePornDB adds only what Viewers look up (`key-removed.ts`).
  const tpdb = tpdbKey && !(await stashDbKeyRemoved(host)) ? notingAnswers(thePornDBFor(host, tpdbKey), s) : null;
  // StashDB with its key first, the record; then ThePornDB with its token.
  const sources = catalogueSources({ stashdb: db, theporndb: tpdb, ids: kvIds(host.kv) });
  // Where a release named by a product code is looked up, while the Owner keeps JAV titles: ThePornDB's JAV list.
  const javList = tpdb && (await listsKept(host)).includes("jav") ? thePornDBSourceFor(host, tpdb, { list: "jav" }) : null;
  const named = (title: string, maxAgeDays?: number) => !!sceneName(title, now, maxAgeDays) || (javList !== null && releaseProductCodes(title).length > 0);
  const run = (s.run ??= emptyRun());
  takeRetriesDue(s, now);
  if (s.queue.length === 0 && (s.stashIds?.length ?? 0) === 0 && now >= (readDueAt(s) ?? now)) {
    s.polledAt = now;
    s.errors = [];
    let answer: unknown = null;
    try {
      answer = await host.sources!.resolve(await withSkipped(host, { kind: "indexer_search", query: "", category: "adult" }));
      await noteIndexerAnswer(host, answer);
      if (noIndexerAnswered(answer)) {
        s.errors.push(`Indexers: ${NO_INDEXER_ANSWERED}`);
        s.polledAt = now - FEED_EVERY_MS + FEED_RETRY_MS;
      }
    } catch (caught) {
      s.errors.push(`Indexers: ${errorMessage(caught)}`);
    }
    const seen = new Set(s.seen);
    for (const c of answer ? candidatesOf(answer) : []) {
      run.read++;
      const key = releaseKey(c);
      if (!key || !c.title || seen.has(key)) continue;
      seen.add(key);
      s.seen.push(key);
      run.fresh++;
      if (!named(c.title)) continue;
      run.named++;
      if (!full(s)) s.queue.push(c);
    }
    if (s.seen.length > MAX_SEEN) s.seen = s.seen.slice(-MAX_SEEN);
    const hints = await pollHintCatalogues(host, now, new Set(s.hintSeen ?? []), s.tpbSkip ?? 0);
    s.hintSeen = [...(s.hintSeen ?? []), ...hints.seen].slice(-MAX_HINT_SEEN);
    s.tpbSkip = hints.tpbSkip;
    s.errors.push(...hints.errors);
    run.hints = (run.hints ?? 0) + hints.candidates.length + hints.stashIds.length;
    for (const c of hints.candidates) {
      if (!named(c.title ?? "", Infinity)) continue;
      run.named++;
      if (!full(s)) s.queue.push(c);
    }
    // TPB's StashDB ids are asked about only with a StashDB key.
    if (sources.stashdb) s.stashIds = [...(s.stashIds ?? []), ...hints.stashIds].slice(0, MAX_STASH_IDS);
  }
  const store = new ReleaseStore(host);
  const ids = new Map(Object.entries(s.performerIds ?? {}));
  let looked = 0;
  // Once Ether says the day's background checks are spent (or it cannot check), none is asked this call.
  const checks = { spent: false };
  // What a request put off answers: when to come back, and whether ThePornDB's pace refused it.
  let wait: Pick<FeedStep, "continueInMs" | "refused"> | null = null;
  while (sources.list.some((source) => source.scenesOn) && s.queue.length > 0 && looked < MAX_PER_CALL && clock() - started < CALL_BUDGET_MS) {
    const queued = s.queue.shift()!;
    const { tpdbNumber: _number, numbered: _numbered, codeSearchesDone: _tried, days: _days, notOnStashDB: _asked, badAnswers: _bad, retryAt: _retry, ...c } = queued;
    looked++;
    const hint = HINT_PROVIDER.get(c.indexer ?? "") ?? null;
    let scene: StashScene | null = null;
    let kept: Awaited<ReturnType<typeof keepThePornDBScenes>> | null = null;
    // A creator site's Scene on "Only when looked up": its Match alone brings it, so it is kept only
    // once its Release is stored (#83).
    let byReleaseOnly = false;
    // Whether ThePornDB is being asked for this release's Scene: what fails then is its answer.
    let askingThePornDB = false;
    try {
      for (const source of sources.list) {
        if (source.name === "stashdb" && queued.notOnStashDB) continue;
        if (source.name === "theporndb" && (s.bad?.until ?? 0) > now) {
          (s.putBack ??= []).push({ ...queued, retryAt: s.bad!.until! });
          break;
        }
        askingThePornDB = source.name === "theporndb";
        scene = await sceneOfQueued(source, queued, now, hint ? Infinity : MAX_AGE_DAYS, ids);
        if (!scene && source.name === "theporndb" && javList) scene = await javTitleOfRelease(javList, queued);
        askingThePornDB = false;
        if (scene) {
          // A ThePornDB Scene is in the Catalogue only once kept; one left out (What to import, a
          // creator site, a Scene StashDB holds) stores nothing.
          if (source.name === "theporndb") {
            byReleaseOnly = (await readCreatorSites(host)) === "lookups" && (await creatorSiteLeftOut(host, [scene], { recentDaysWalk: true, choice: "lookups", nowMs: now }))(scene);
            if (!byReleaseOnly) {
              kept = await keepThePornDBScenes(host, [scene], now, { newScenes: true });
              // Found by a Release, as a lookup finds a Scene: its Rolling window starts now (#67), so
              // an older Scene is not removed by the next pass before a Viewer can see it.
              await noteLookedUp(host, kept.written.map((i) => i.id), now);
            }
          }
          break;
        }
        if (source.name === "stashdb") queued.notOnStashDB = true;
      }
    } catch (caught) {
      const paced = thePornDBWaiting(caught);
      if (!paced && askingThePornDB && !thePornDBKeyRejected(caught)) {
        if (!putBack(s, queued, now)) host.log?.(`feed: gave up a release ThePornDB answered badly for a day: ${errorMessage(caught)}`);
        continue;
      }
      // StashDB unreachable while asked whether it holds a ThePornDB Scene: tried again later.
      if (!paced && !(caught instanceof StashDBError && caught.failure === "unreachable" && queued.notOnStashDB)) throw caught;
      s.queue.unshift(queued);
      wait = paced?.wait ?? { continueInMs: FEED_RETRY_MS };
      break;
    }
    if (!scene) continue;
    run.matched++;
    if (kept && kept.written.length === 0) continue;
    const stored = await keep(host, store, scene, c, now, checks, byReleaseOnly);
    if (byReleaseOnly) {
      // Nothing stored now, yet a Release that starts and no Scene held: an earlier call stored it and
      // its keep then failed (StashDB or Ether did not answer).
      const waiting = !stored && ((await store.get(scene.id))?.releases.some(startsAtOnce) ?? false) && !(await heldSceneItem(host, scene.id));
      if (!stored && !waiting) continue;
      // Its Release stored: the Scene now, Available as the record says, and noted looked up.
      const after = await keepThePornDBScenes(host, [scene], now, { newScenes: true });
      await noteLookedUp(host, after.written.map((i) => i.id), now);
      if (after.written.length === 0) continue;
      if (stored === "ready" || waiting) await notePrepared(host.kv, scene.id, now);
    }
    if (stored) run.stored++;
    if (stored === "ready") run.ready++;
  }
  // StashDB ids TPB holds torrents for: ask it about each, as Play does, and keep what Matches.
  const tpbBase = (s.stashIds?.length ?? 0) > 0 ? await tpbAddonBase(host, now) : null;
  if ((s.stashIds?.length ?? 0) > 0 && !tpbBase) s.stashIds = [];
  let filters: Awaited<ReturnType<typeof readFilters>> | undefined;
  while (sources.stashdb && tpbBase && (s.stashIds?.length ?? 0) > 0 && looked < MAX_PER_CALL && clock() - started < CALL_BUDGET_MS) {
    const id = s.stashIds!.shift()!;
    looked++;
    // Only a Scene with a tier-1 Release is skipped (play-tiers decision 16): one holding only
    // never-checked NZBs or torrents nobody holds may gain one that starts at once.
    if ((await store.get(id))?.releases.some(startsAtOnce)) continue;
    const scene = await sources.stashdb.scene(id).catch(() => null);
    // Only a Scene the library holds, before asking TPB about it.
    if (!scene || scene.deleted || !keepScene(scene, (filters ??= await readFilters(host)))) continue;
    const hint = await tpbHints(host, tpbBase, id, sceneFacts(scene));
    if (hint.releases.length > 0) run.matched++;
    for (const c of hint.releases) {
      const stored = await keep(host, store, scene, c, now, checks);
      if (stored) run.stored++;
      if (stored === "ready") {
        run.ready++;
        break;
      }
    }
  }
  // Performer ids for the run (bounded): a name read twice costs one lookup.
  s.performerIds = Object.fromEntries([...ids].slice(-500));
  if (s.queue.length > 0 || (s.stashIds?.length ?? 0) > 0) {
    await writeState(host, s);
    return { done: false, progress: progressOf(run, s.queue.length + (s.stashIds?.length ?? 0)), continueInMs: 1000, ...wait };
  }
  s.last = { ...run, at: now };
  delete s.run;
  delete s.performerIds;
  await writeState(host, s);
  return endJobRun(host, "Recent releases", sentenceOf(run), progressOf(run, 0));
}

/** ThePornDB's client; an answer from it ends what its bad ones said of the whole (`FeedState.bad`). */
function notingAnswers(tpdb: ThePornDB, s: FeedState): ThePornDB {
  return {
    ...tpdb,
    get: async <T>(path: string, query?: Record<string, string | number>) => {
      const answer = await tpdb.get<T>(path, query);
      delete s.bad;
      return answer;
    },
  };
}

/** Releases put back whose retry is due join the queue, those with the fewest bad answers first. */
function takeRetriesDue(s: FeedState, now: number): void {
  const due = (s.putBack ?? []).filter((q) => (q.retryAt ?? 0) <= now);
  if (due.length === 0) return;
  s.putBack = s.putBack!.filter((q) => !due.includes(q));
  s.queue.push(...due.sort((a, b) => (a.badAnswers?.count ?? 0) - (b.badAnswers?.count ?? 0)));
}

/**
 * Puts a release ThePornDB answered badly for aside until its retry, so those behind it go on; false
 * when it is given up instead (`MAX_BAD_ANSWERS`).
 */
function putBack(s: FeedState, queued: QueuedRelease, now: number): boolean {
  const release = queued.title ?? "";
  const waits = s.bad?.waits ?? 0;
  // The same release again says nothing of ThePornDB as a whole.
  if (!s.bad || s.bad.release === release) s.bad = { release, waits };
  else s.bad = { release, waits: waits + 1, until: now + retryWait(waits + 1) };
  const { count, first } = queued.badAnswers ?? { count: 0, first: now };
  const badAnswers = { count: count + 1, first };
  if (badAnswers.count >= MAX_BAD_ANSWERS && now - first > GIVE_UP_AFTER_MS) return false;
  (s.putBack ??= []).push({ ...queued, badAnswers, retryAt: now + retryWait(badAnswers.count) });
  return true;
}

/**
 * The Scene a release name Matches, found on a Catalogue source without a search (steps 2 and 3 above): the
 * Scenes of the name's date with the performer it starts with, kept when the name Matches by rule
 * (f), the first it is not another Scene's of (`scenesItNames`). Null when the name is not a scene
 * release's (`sceneName`, within `maxAgeDays`) or Matches none.
 */
export async function sceneOfRelease(source: Pick<CatalogueSource, "performersNamed" | "scenesOn"> & { name?: CatalogueSource["name"] }, title: string, now: number, maxAgeDays: number, ids: Map<string, string[]>, days: Record<string, StashScene[]>): Promise<StashScene | null> {
  const name = sceneName(title, now, maxAgeDays);
  if (!name || !source.scenesOn) return null;
  const performerIds = await performersNamed(source, leadNames(name.words), ids);
  if (performerIds.length === 0) return null;
  return scenesItNames(await daysMatches(source, title, name.date, performerIds, days), sceneFacts, title)[0] ?? null;
}

/**
 * The Scenes of `date` with any of these Performers that a release's name Matches. StashDB answers
 * them all at once; ThePornDB a Performer a request, so each Performer's are kept in `days` as they
 * come: a name two Performers share (seen on live, 2026-12-23) needs two turns of ThePornDB's pace,
 * and a call has one.
 */
async function daysMatches(source: Pick<CatalogueSource, "scenesOn"> & { name?: CatalogueSource["name"] }, title: string, date: string, performerIds: string[], days: Record<string, StashScene[]>): Promise<StashScene[]> {
  const matching = async (ids: string[]) => (await source.scenesOn!(date, ids, SCENES_ON_A_DATE)).filter((sc) => !sc.deleted && releaseMatchesScene(sceneFacts(sc), title));
  if (source.name !== "theporndb") return matching(performerIds);
  const found = new Map<string, StashScene>();
  for (const id of new Set(performerIds)) for (const sc of (days[id] ??= await matching([id]))) found.set(sc.id, sc);
  return [...found.values()];
}

/**
 * The JAV title a release name starting with a product code is of (`SAVR-242 …`), found on
 * ThePornDB's JAV list (`theporndb/jav-movies.ts`) by the code as the release writes it, then as
 * ThePornDB pads it (`SAVR-00242`), a request each. ThePornDB's search is fuzzy (`SAVR-1242` answered 29 rows, mostly the label's other titles, 2026-12-19), so a row is taken only when its
 * code is the release's code (`sameProductCode`): never on its Performers, title or Studio alone,
 * as rule (f)'s other steps would. A name with `AI` apart after its number is looked up by the plain code first, then by the AI title's. Null when the name starts with no code or none has it. A search
 * that found it is not counted as done: when the find cannot be kept yet (StashDB unreachable), it
 * is found again.
 */
async function javTitleOfRelease(jav: CatalogueSource, queued: QueuedRelease): Promise<StashScene | null> {
  const title = queued.title ?? "";
  const searches = releaseProductCodes(title).flatMap((code) => codeSearches(code).map((query) => ({ query, code })));
  for (let i = queued.codeSearchesDone ?? 0; i < searches.length; i++) {
    const { query, code } = searches[i]!;
    const found = (await jav.search(query, PER_PAGE)).filter((sc) => !sc.deleted && sameProductCode(sc.code, code));
    const best = scenesItNames(found, sceneFacts, title)[0] ?? found[0];
    if (best) return best;
    queued.codeSearchesDone = i + 1;
  }
  return null;
}

/**
 * The Scene a queued release Matches. A Porn Tube entry's ThePornDB number is read first
 * (`numbered`, kept on the queued release so a call thrown back by ThePornDB's pace does not read
 * it again): the numbered Scene and that day's Scenes of its Performers are tried together, as
 * `sceneOfRelease` tries the day's Scenes, so a sister Scene the release names wins over the
 * numbered one (`scenesItNames`). When none fits, the number is dropped and the release's name is
 * looked up as any other's.
 */
async function sceneOfQueued(source: CatalogueSource, queued: QueuedRelease, now: number, maxAgeDays: number, ids: Map<string, string[]>): Promise<StashScene | null> {
  const title = queued.title ?? "";
  if (queued.tpdbNumber !== undefined && source.sceneByNumber && source.scenesOn) {
    const name = sceneName(title, now, maxAgeDays);
    if (name) {
      if (queued.numbered === undefined) queued.numbered = await source.sceneByNumber(queued.tpdbNumber);
      const numbered = queued.numbered;
      if (numbered && !numbered.deleted) {
        const day = await daysMatches(source, title, name.date, numbered.performers.map((p) => p.performer.id), (queued.days ??= {}));
        const tried = [...[numbered].filter((sc) => releaseMatchesScene(sceneFacts(sc), title)), ...day.filter((d) => d.id !== numbered.id)];
        const found = scenesItNames(tried, sceneFacts, title)[0];
        if (found) return found;
      }
    }
    delete queued.tpdbNumber;
    delete queued.numbered;
  }
  return sceneOfRelease(source, title, now, maxAgeDays, ids, (queued.days ??= {}));
}

/**
 * The ids of a source's Performers named exactly so (name or alias, any case), remembered in
 * `cache`: StashDB's by the name, another source's by its name and the name (`theporndb:…`).
 */
export async function performersNamed(source: Pick<CatalogueSource, "performersNamed"> & { name?: CatalogueSource["name"] }, names: string[], cache: Map<string, string[]>): Promise<string[]> {
  const out: string[] = [];
  for (const name of names) {
    const key = source.name && source.name !== "stashdb" ? `${source.name}:${name.toLowerCase()}` : name.toLowerCase();
    let found = cache.get(key);
    if (!found) {
      found = await source.performersNamed(name);
      cache.set(key, found);
    }
    out.push(...found);
  }
  return [...new Set(out)];
}

/**
 * Store `c` for the Scene unless it already has something that plays now. Answers `"ready"` when
 * it can start now (and the Scene is marked Available), `"kept"` when stored to be checked or
 * downloaded at Play, or `null` when nothing was written. A Scene `notYetKept` is written by the
 * caller once its Release is stored, as Available as the record then says.
 */
async function keep(host: Host, store: ReleaseStore, stashScene: StashScene, c: Candidate, now: number, checks: { spent: boolean }, notYetKept = false): Promise<"ready" | "kept" | null> {
  // Only a Scene the library holds: the owner's filters (Performers' genders) decide, as at import.
  const filters = await readFilters(host);
  if (!keepScene(stashScene, filters)) return null;
  const scene: KindItemInput = sceneToItem(stashScene, false, filters);
  const before = await store.get(scene.id);
  // A Scene with a tier-1 Release is left as it is (play-tiers decision 16).
  if (before?.releases.some(startsAtOnce)) return null;
  let putAside = before?.putAside ?? PutAside.none;
  if (putAside.has(c, now)) return null;
  let candidate: Candidate = { ...c };
  if (candidate.infoHash) await markCached(host, [candidate]);
  await checkDescriptors(host, [candidate], 1);
  // A torrent nobody holds is kept for Ether to download, one known only by its descriptor too
  // (play-tiers decision 26).
  if (!playsNow(candidate) && !waitsForDownload(candidate)) return null;
  // An NZB is checked now while the day's background checks last (Ether v0.3.19, #735), its running
  // time read and held to the Scene's (#926) as the prepare job does; a bad one is put aside, and
  // one Ether cannot check now waits for Play's check as before.
  let nzbGood = false;
  // One check, and one more per next file of a Pack (`applyVerdict`), `MAX_PACK_FILES_TRIED` in
  // all: they come from the day's background allowance. A next file left unchecked waits for Play's.
  for (let tried = 0; isUsenet(candidate) && !checks.spent && tried < MAX_PACK_FILES_TRIED; tried++) {
    const result = await checkForScene(host, candidate, sceneSeconds(scene));
    // The verdict on what the Scene would keep: the candidate beside its stored Releases.
    const kept = { releases: [candidate, ...(before?.releases ?? []).filter((r) => !sameFile(r, candidate))], putAside };
    const out = await applyVerdict(host, kept, candidate, result, { facts: factsFromItem(scene), sceneId: scene.id, now });
    putAside = out.record.putAside;
    if (result.outcome === "bad") {
      // Incomplete: put aside, as every other check does (play-tiers decision 18), so no later
      // search keeps it (`PutAside`'s table).
      await store.update(scene.id, (latest) => ({ ...latest, putAside }));
      return null;
    }
    if (result.outcome === "good" && result.wrongLength) {
      // A trailer or another Scene: put aside, so no later read or search offers it. A Pack's file
      // gives way to the Pack's next Matching file, checked in turn.
      if (out.next) {
        candidate = out.next;
        continue;
      }
      await store.update(scene.id, (latest) => ({ ...latest, putAside }));
      return null;
    }
    if (result.outcome === "good") {
      candidate = out.record.releases[0]!;
      nzbGood = true;
    } else if (result.outcome === "limited" || result.outcome === "unavailable") checks.spent = true;
    break;
  }
  // A cached torrent, or an NZB Ether found complete, starts now: the Scene is Available when the
  // record kept it (play-tiers decision 30: five stored Releases that score higher can rank it out).
  const starts = (debridTorrent(candidate) && playsNow(candidate)) || nzbGood;
  const found = candidate;
  const settling = starts && !notYetKept ? ({ cause: "feed", scene: { stash: stashScene, filters, shown: false }, onceStarting: true } as const) : null;
  const { available, record } = await writeReleases(host, scene.id, settling, () =>
    store.update(scene.id, (latest) => ({
      ...latest,
      putAside,
      releases: rank([found, ...latest.releases.filter((r) => !sameFile(r, found))]).slice(0, MAX_RELEASES),
      // As a search that found it now, so a Play uses it and does not search first.
      checkedAt: now,
      failed: undefined,
    })),
  );
  const ready = notYetKept ? (record?.releases.some(startsAtOnce) ?? false) : available === "yes";
  return ready ? "ready" : "kept";
}

/** The Owner's sentence for a run: its counts that are not 0, or "Nothing new." */
function sentenceOf(run: FeedRun): string {
  return countsSentence([
    [run.fresh, `${plural(run.fresh, "new Release", "new Releases")} read`],
    [run.matched, `${plural(run.matched, "Matched to a Scene", "Matched to Scenes")}`],
    [run.ready, `${plural(run.ready, "Scene", "Scenes")} ready to play`],
  ]);
}

/** A run so far, in detail: a running job's line, and the finished run's line in the add-on's log. */
function progressOf(run: FeedRun, left: number): string {
  const hints = run.hints ? `, ${run.hints} from Hint providers` : "";
  const head = `Read ${run.read} recent release${run.read === 1 ? "" : "s"}, ${run.fresh} new${hints}, ${run.named} named after a Scene's date`;
  const tail = `; ${run.matched} matched a Scene, ${run.stored} stored for Play, ${run.ready} ready now`;
  return `${head}${tail}${left > 0 ? `; ${left} left to match` : ""}.`;
}
