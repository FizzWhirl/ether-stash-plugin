// Favourites' Packs listed ahead of Play (2026-11-23).
//
// StashDB's and ThePornDB's Favourites alike (#39): a ThePornDB Favourite's name is the one its kept
// Scenes gave (else ThePornDB's record of it), its Scenes come from ThePornDB at its pace (its pace
// or cooldown puts the call off, the state as it was), and only Scenes the Catalogue keeps are
// written (`pack-matching.ts`). The same limits cover both.
//
// A Studio's SiteRips (`WowGirls.SiteRip.PART.53.MegaPACK`, 50+ parts) and a performer's MegaPACKs
// hold many of their Scenes, but a Play can list only a few packs before it must answer
// (`PACK_WINDOW_MS`): an NZB listing is a grab through the indexer, 15–20 s. So for every Viewer's
// favourite Studio and performer, this task of Background work (`queue-tasks.ts`) searches their packs the way a Play would
// (`<Studio> siterip`, `<Studio> megapack`, `<name> megapack`, `<name> pack`, answers kept a day in
// `pack-search-cache.ts`) and lists them one at a time, leaving each pack's file list
// (`PackStore`, a durable blob, matched for free by the next Play) and its days (`pack-index.ts`, which tell a
// Play which part of a series holds its Scene). A favourite newly starred goes first; each is
// looked at again every `RESCAN_MS` for new packs, and packs listed before are not listed again.
//
// **Matching** (pack-favourites-match, `pack-matching.ts`): each Pack listed, or found kept from
// before, is Matched in the calls that follow, before the next is listed, against the favourite's
// own Scenes. A Scene given a file of a debrid-cached torrent is made Available at once; one given
// an NZB's file once that file's own Usenet check passes. Those checks (`pack-checks.ts`) are asked
// one a call, ahead of the passes' work, while the day's background checks last and the feed has
// none waiting. A Pack Matched for a favourite is not Matched again.
//
// **Un-starred** (ticket 06): a favourite no Viewer has any more keeps what is done (its Scenes
// Available with their Pack Releases, its Packs kept, its record of Matched Packs) and gets no new
// work: a pass under way for it stops and its Usenet checks waiting are dropped
// (`dropUnstarredChecks`). Starred again, its next pass, when due, Matches only what is new.
//
// **Costs, and the owner's indexers:** one search or one listing a call, calls `STEP_MS` apart, and
// at most so many NZB listings a UTC day (indexers count grabs) and packs per favourite a pass. The
// owner sets both, how often a favourite is looked at again, and whether the job runs at all
// (settings `packFavourites*`, `limitsOf`; defaults `GRABS_PER_DAY`, `LISTINGS_PER_FAVOURITE`,
// `RESCAN_MS`). A debrid-cached torrent's listing (about a second) is not a grab. While a
// Play's preparation is going the job waits (`YIELD_MS`), as prewarming does. Nothing is
// downloaded: a listing reads a torrent's file list from the debrid service or an NZB's from the
// NZB itself.

import { plural } from "../actions.ts";
import { countsSentence, endJobRun } from "../job-reply.ts";
import { asJobHost } from "../catalogue/job.ts";
import type { Host } from "../host.ts";
import type { SceneFacts } from "../matching/rule-f.ts";
import type { StashDB } from "../stashdb/client.ts";
import { allFavourites } from "../stash/viewer-state.ts";
import { sourceOfId } from "../catalogue/scene-id.ts";
import { readThePornDBKey, thePornDBFor } from "../theporndb/key.ts";
import { installSources, type CatalogueSources } from "../catalogue/sources.ts";
import { askThePornDBName, thePornDBNames } from "../theporndb/names.ts";
import { thePornDBWaiting } from "../theporndb/refusals.ts";
import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import { PackIndex } from "./pack-index.ts";
import { packSearch } from "./pack-search-cache.ts";
import { isPackFor } from "./pack-rule.ts";
import { listFiles, listingCost } from "./pack-leads.ts";
import { PackStore } from "./pack-store.ts";
import {
  dropHeldScenes,
  holdScenesPage,
  matchedPacks,
  matchedScenes,
  matchSlice,
  newHeldScenes,
  noteMatched,
  noteMatchedScenes,
  weighMatch,
  withdrawAssigned,
  writeAssigned,
  type HeldScenes,
  type NotCached,
  type PackAssignment,
  type PackMatching,
  type PackWithdrawal,
} from "./pack-matching.ts";
import { dropPendingOf, notePendingMatch, readPackFileMatch, updatePackFileMatch, type PackFileMatch } from "./pack-match-record.ts";
import { checkNextPackFile, DAILY_BUDGET_HINT, dropUnstarredChecks, packCheckDue, packChecksOutlook } from "./pack-checks.ts";
import { playBeingPrepared } from "./prewarm.ts";
import { candidatesOf, checkDescriptors, debridTorrent, descriptorOnly, keptKeyOf, markCached, releaseKey, studioWord, type Candidate } from "./search.ts";
import { isUsenet, playsNow } from "./readiness.ts";
import { utcDay } from "./prewarm-queue.ts";
import type { TaskStep } from "../work/task.ts";

export const STATE_KEY = "pack-fav/state";
/** A favourite's packs are searched again this long after its last pass, for new ones. */
export const RESCAN_MS = 7 * 24 * 60 * 60 * 1000;
/** NZB listings a UTC day: each is a grab the indexer counts. */
export const GRABS_PER_DAY = 40;
export const SETTINGS = {
  on: "packFavourites",
  grabsPerDay: "packFavouritesNzbPerDay",
  perFavourite: "packFavouritesPerFavourite",
  everyDays: "packFavouritesEveryDays",
} as const;

/** The owner's limits (settings), each falling back to its default when unset or not a number. */
export interface PackFavouritesLimits {
  on: boolean;
  grabsPerDay: number;
  perFavourite: number;
  rescanMs: number;
}

export async function limitsOf(host: Host): Promise<PackFavouritesLimits> {
  let raw: Record<string, unknown> = {};
  try {
    raw = (await host.settings?.get()) ?? {};
  } catch {
    raw = {};
  }
  const num = (key: string, fallback: number, min: number) => {
    const v = raw[key];
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
    return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
  };
  const on = raw[SETTINGS.on];
  return {
    on: on === undefined || on === null ? true : on === true || on === "true",
    grabsPerDay: num(SETTINGS.grabsPerDay, GRABS_PER_DAY, 0),
    perFavourite: num(SETTINGS.perFavourite, LISTINGS_PER_FAVOURITE, 1),
    rescanMs: num(SETTINGS.everyDays, RESCAN_MS / 86_400_000, 1) * 86_400_000,
  };
}
/** Packs listed for one favourite in one pass (the rest wait for the next pass). */
export const LISTINGS_PER_FAVOURITE = 60;
/** Between two calls. */
export const STEP_MS = 5000;
/** Between two calls of Matching (no indexer is asked). */
export const MATCH_STEP_MS = 1000;
/** Between two calls that each ask a Pack file's Usenet check. */
export const CHECK_STEP_MS = 1000;
/** While a Play's preparation is going, ask again after this long. */
export const YIELD_MS = 20_000;
/** Favourites remembered in the state (the rest are looked at as room is made). */
const MAX_FAVOURITES = 400;

type Kind = "studio" | "performer";

/**
 * The favourite being worked on, stored between calls (`STATE_KEY`). Which of its queues holds work
 * decides what a call does (`nextPhase`). `fresh` here, as in `pack-matching.ts`, always means the
 * Scenes the favourite gained since its last pass (ticket 05).
 */
export interface FavouritePass {
  key: string;
  kind: Kind;
  name: string;
  startedAt: number;
  // Searching and listing.
  /** Searches left to make. */
  queries: string[];
  /** Packs found not listed before, to list: torrents first. */
  leads: Candidate[];
  listed: number;
  found: number;
  // Matching.
  /** Packs listed (or kept before) this pass, waiting to be Matched, by `keptKey`: debrid-cached torrents and NZBs. */
  toMatch?: string[];
  /** Packs Matched for the favourite before, to Match its fresh Scenes against. */
  fresh?: string[];
  /** The Pack being Matched. */
  matching?: PackMatching;
  /** The Favourite's Scenes, held for the pass once a Pack is to be Matched. */
  scenes?: HeldScenes;
  /** Torrent Packs Matched from their kept lists that the debrid service no longer holds. */
  notCached?: NotCached;
  // Writing what Matching decided: files taken before files given.
  /** Scenes that lost a file to a stronger or tied Scene (a fresh one, or another favourite's), waiting to be written. */
  toWithdraw?: PackWithdrawal[];
  /** Scenes a Matched Pack gave a file, waiting to be written. */
  toWrite?: PackAssignment[];
  /** Packs Matched whose Scenes are still being written: recorded as Matched once none waits. */
  toNote?: string[];
  /** A Pack's record changes from the fresh Scenes, kept once its Scenes are written. */
  toRecord?: [string, PackFileMatch][];
  // Counts.
  /** Scenes made Available, and Scenes already Available given another Release. */
  available?: number;
  versions?: number;
}

export interface PackFavouritesState {
  v: 1;
  /** When each favourite (`studio:<id>`, `performer:<id>`) last finished a pass. */
  done: Record<string, number>;
  /** NZB listings made on `day`. */
  day: string;
  grabs: number;
  current?: FavouritePass;
  /** The last finished pass, for the job's log line. */
  last?: { name: string; listed: number; found: number; at: number; available?: number; versions?: number };
}

/**
 * What a run has done so far, for its last line: the favourites it looked at and the packs it
 * listed for them. Carried as the task's tally in Background work's `continuation`, which Ether
 * hands back to the run's next call and to no other run (`runActionJob`,
 * internal/plugins/action_jobs.go, read at 50d70b575), so a run Ether drops mid-way takes its
 * counts with it. What a pass must take up again is in the
 * stored state.
 */
interface RunCounts {
  favourites: number;
  listed: number;
  /** Scenes made Available, and Scenes already Available given another Release. */
  available: number;
  versions: number;
}

const runOf = (body: unknown): RunCounts => {
  const c = (body as { continuation?: Partial<RunCounts> } | null)?.continuation;
  return { favourites: Number(c?.favourites) || 0, listed: Number(c?.listed) || 0, available: Number(c?.available) || 0, versions: Number(c?.versions) || 0 };
};

const empty = (now: number): PackFavouritesState => ({ v: 1, done: {}, day: utcDay(now), grabs: 0 });

export async function readPackFavouritesState(host: Host, now: number): Promise<PackFavouritesState> {
  try {
    const raw = await host.kv.get(STATE_KEY);
    const s = raw ? (JSON.parse(raw) as PackFavouritesState) : null;
    if (s && s.v === 1 && s.done && typeof s.done === "object") {
      if (s.day !== utcDay(now)) {
        s.day = utcDay(now);
        s.grabs = 0;
      }
      return s;
    }
  } catch {
    // Unreadable: start again.
  }
  return empty(now);
}

const write = (host: Host, s: PackFavouritesState) => host.kv.put(STATE_KEY, JSON.stringify(s));

/**
 * Every Viewer's favourites of either Catalogue source, Studios first, as `kind:id` keys (a
 * ThePornDB Performer paired with StashDB's is StashDB's, `allFavourites`). A Local id has no Packs.
 */
async function favouriteKeys(host: Host): Promise<string[]> {
  const f = await allFavourites(host.kv);
  const sourced = (ids: Set<string>) => [...ids].filter((id) => sourceOfId(id) !== "local");
  return [...sourced(f.studio).map((id) => `studio:${id}`), ...sourced(f.performer).map((id) => `performer:${id}`)];
}

/** A favourite's `kind:id` key, parsed. */
function favouriteKey(key: string): { kind: Kind; id: string } {
  const at = key.indexOf(":");
  return { kind: key.slice(0, at) as Kind, id: key.slice(at + 1) };
}

/** The Favourite's source, as the progress lines name it. */
const sourceWord = (id: string) => (sourceOfId(id) === "theporndb" ? "ThePornDB" : "StashDB");

/** The favourites whose source the install can ask: a pass starts only for those. */
const askable = (keys: string[], sources: CatalogueSources) => keys.filter((k) => sources.forId(favouriteKey(k).id) !== null);

/**
 * The favourites that want a call: those `askable`, and StashDB's even without its key, whose call
 * says StashDB is not set up. A ThePornDB favourite waits for a ThePornDB token.
 */
const callable = (keys: string[], sources: CatalogueSources) =>
  keys.filter((k) => {
    const { id } = favouriteKey(k);
    return sourceOfId(id) === "stashdb" || sources.forId(id) !== null;
  });

/**
 * A favourite's name: StashDB's for its ids; for ThePornDB's, the one its kept Scenes gave
 * (`theporndb/names.ts`), else ThePornDB's own record of it (a request, at its pace: a Favourite
 * starred before its walk kept a Scene).
 */
async function nameOf(host: Host, stashdb: StashDB | null, kind: Kind, id: string): Promise<string | undefined> {
  if (sourceOfId(id) === "theporndb") {
    const kept = (await thePornDBNames(host, kind, [id]).catch(() => new Map<string, string>())).get(id);
    if (kept) return kept;
    const token = await readThePornDBKey(host);
    return token ? askThePornDBName(thePornDBFor(host, token), kind, id) : undefined;
  }
  return stashdb ? (await stashdb.names(kind, [id]).catch(() => [] as string[]))[0] : undefined;
}

/** The favourite to look at next: one never looked at first (newly starred), then the longest ago, when due. */
export function nextFavourite(keys: string[], s: PackFavouritesState, now: number, rescanMs = RESCAN_MS): string | null {
  const newlyStarred = keys.find((k) => s.done[k] === undefined);
  if (newlyStarred) return newlyStarred;
  const due = keys.filter((k) => now - s.done[k]! >= rescanMs).sort((a, b) => s.done[a]! - s.done[b]!);
  return due[0] ?? null;
}

/** The searches a Play makes for this Studio's or performer's packs (`packQueries`). */
export function favouriteQueries(kind: Kind, name: string): string[] {
  if (kind === "studio") {
    const word = studioWord(name);
    return word.length >= 3 ? [`${word} siterip`, `${word} megapack`] : [];
  }
  return [`${name} megapack`, `${name} pack`];
}

/** What a pack's name is checked against: the Studio or the performer alone. */
const factsOf = (kind: Kind, name: string): SceneFacts =>
  kind === "studio" ? { title: "", studio: name, date: null, performers: [] } : { title: "", studio: null, date: null, performers: [name], featured: [name] };

/** Wanted while a pass is under way, a Pack file's check is due, or a favourite is due and today's grabs leave room. */
export async function packFavouritesWanted(host: Host, now = Date.now()): Promise<boolean> {
  if (!host.sources) return false;
  const limits = await limitsOf(host);
  if (!limits.on) return false;
  const s = await readPackFavouritesState(host, now);
  const keys = await favouriteKeys(host);
  if (s.current) return true;
  // An un-starred Favourite's checks are no work (ticket 06).
  await dropUnstarredChecks(host, new Set(keys));
  if (await packCheckDue(host, now)) return true;
  // With no NZB listings left today, a pass may still read debrid-cached torrents; it starts tomorrow
  // unless the owner reads torrents only (0 a day).
  if (limits.grabsPerDay > 0 && s.grabs >= limits.grabsPerDay) return false;
  return nextFavourite(callable(keys, await installSources(host, { stashdb: null })), s, now, limits.rescanMs) !== null;
}

/** The job's name in the add-on's log. */
const LOG_NAME = "Favourites' Packs";

export interface PackFavouritesStep {
  done: boolean;
  progress: string;
  continueInMs?: number;
  refused?: TaskStep["refused"];
  continuation?: RunCounts;
}

/**
 * What one call does. Each is one slow step at most (a search, a listing, a Usenet check, a StashDB
 * page, a slice of Matching, or `WRITES_PER_CALL` Scenes written), and `nextPhase` alone picks it.
 */
type Phase =
  /** An un-starred Favourite's pass with nothing its Matching decided left to write: it stops. */
  | "stop"
  /** Files the pass's Matching took from Scenes. */
  | "withdraw"
  /** Scenes the pass's Matching gave a file. */
  | "write"
  /** One Pack file's Usenet check (`pack-checks.ts`). */
  | "check"
  /** The next favourite due starts its pass, or the run ends. */
  | "start"
  /** One of the favourite's searches. */
  | "search"
  /** One page of the favourite's Scenes held for Matching. */
  | "hold"
  /** A Pack Matched against the held Scenes, a slice a call. */
  | "match"
  /** One Pack listed. */
  | "list"
  /** The pass ends: every Pack listed, its share listed, or the day's NZB listings used. */
  | "finish";

/** What every phase of one call reads. */
interface Call {
  job: Host;
  s: PackFavouritesState;
  /** Every Viewer's favourites, as `kind:id`. */
  keys: string[];
  /** The install's Catalogue sources; a Scene is read from its own. */
  sources: CatalogueSources;
  /** StashDB's client, for a StashDB favourite's name. */
  stashdb: StashDB | null;
  /** Any source to read Scenes from: without one, nothing is Matched, written or checked. */
  readable: boolean;
  limits: PackFavouritesLimits;
  run: RunCounts;
  now: number;
  /** Call again: the run's counts go with every answer, since Ether keeps only the last one's. */
  again: (progress: string, continueInMs: number) => PackFavouritesStep;
  /** The run's last answer: what it listed as the Owner's sentence, the detail as its one log line. */
  end: (detail: string) => Promise<PackFavouritesStep>;
}

/** One call: the phase `nextPhase` picks. */
export async function packFavouritesStep(host: Host, now = Date.now(), stashdb?: StashDB, body: unknown = {}): Promise<PackFavouritesStep> {
  const job = asJobHost(host);
  const run = runOf(body);
  const again = (progress: string, continueInMs: number): PackFavouritesStep => ({ done: false, progress, continueInMs, continuation: run });
  if (!job.sources) return { done: true, progress: "Favourites' Packs: Ether has no indexers or debrid service for the add-on." };
  const limits = await limitsOf(host);
  if (!limits.on) return { done: true, progress: "Favourites' Packs: turned off in the add-on's settings." };
  if (await playBeingPrepared(job, [], now)) return again("Favourites' Packs: waiting while a Play is prepared.", YIELD_MS);
  const s = await readPackFavouritesState(job, now);
  const end = async (detail: string): Promise<PackFavouritesStep> => {
    const checks = await packChecksOutlook(job, now);
    const sentence = countsSentence([
      [run.listed, `${plural(run.listed, "pack", "packs")} listed for ${plural(run.favourites, "favourite", "favourites")}`],
      [run.available, `${plural(run.available, "Scene", "Scenes")} made Available`],
      [run.versions, `${plural(run.versions, "version", "versions")} added`],
      [checks.waiting, `${plural(checks.waiting, "Usenet check", "Usenet checks")} waiting`],
    ]);
    return endJobRun(host, LOG_NAME, checks.pastTheDay ? `${sentence} ${DAILY_BUDGET_HINT}` : sentence, detail);
  };
  const apiKey = stashdb ? null : await readApiKey(job);
  const db = stashdb ?? (apiKey ? stashdbFor(job, apiKey) : null);
  const sources = await installSources(job, { stashdb: db });
  const keys = await favouriteKeys(job);
  const call: Call = { job, s, keys, sources, stashdb: db, readable: sources.list.length > 0, limits, run, now, again, end };

  // A Favourite no Viewer has any more keeps what is done and gets no new work (ticket 06): its
  // checks waiting are dropped, and its pass keeps only what its Matching decided, to write it.
  await dropUnstarredChecks(job, new Set(keys));
  if (s.current && !keys.includes(s.current.key)) dropUndecided(s.current);

  try {
    return await PHASES[await nextPhase(call)](call);
  } catch (caught) {
    // ThePornDB's pace or cooldown: the phase left its queues as they were, so the state is kept
    // and the same work is taken up again once ThePornDB may be asked.
    const waiting = thePornDBWaiting(caught);
    if (!waiting) throw caught;
    await write(job, s);
    return { ...again(`Favourites' Packs: ${waiting.words}.`, waiting.retryInMs), ...waiting.wait };
  }
}

/**
 * What this call does: the one place the job's order is kept.
 * - An un-starred Favourite's pass writes what its Matching decided, files taken before files
 *   given (no two Scenes left holding one file), then stops.
 * - Files the pass's Matching took from Scenes go ahead of the checks: a check of a file its Scene
 *   lost would make that Scene Available by another Scene's file.
 * - A Pack file's Usenet check a call while the day's last, ahead of the passes' work.
 * - Then the pass: its searches, then each Pack it found Matched (its Scenes written as it goes,
 *   pending Match records ahead of them) before the next is listed, then the pass ends.
 */
async function nextPhase({ job, s, keys, readable, limits, now }: Call): Promise<Phase> {
  const pass = s.current;
  if (pass && !keys.includes(pass.key)) {
    if (readable && pass.toWithdraw?.length) return "withdraw";
    if (readable && pass.toWrite?.length) return "write";
    return "stop";
  }
  if (readable && pass?.toWithdraw?.length) return "withdraw";
  if (readable && (await packCheckDue(job, now))) return "check";
  if (!pass) return "start";
  if (pass.queries.length > 0) return "search";
  if (readable && pass.toWrite?.length) return "write";
  if (readable && (pass.matching || pass.toMatch?.length || pass.fresh?.length)) return pass.scenes?.done ? "match" : "hold";
  // One listing a call, within the favourite's share and, for an NZB, the day's grabs.
  const lead = pass.leads[0];
  if (!lead || pass.listed >= limits.perFavourite || (isUsenet(lead) && s.grabs >= limits.grabsPerDay)) return "finish";
  return "list";
}

const PHASES: Record<Phase, (c: Call) => Promise<PackFavouritesStep>> = {
  stop: stopPass,
  withdraw: (c) => matching(c, withdrawFiles),
  write: (c) => matching(c, writeScenes),
  check: checkPackFile,
  start: startPass,
  search,
  hold: (c) => matching(c, holdScenes),
  match: (c) => matching(c, matchPack),
  list: listPack,
  finish: finishPass,
};

/** An un-starred Favourite's pass keeps only what its Matching decided: nothing more is searched, listed or Matched. */
function dropUndecided(pass: FavouritePass): void {
  Object.assign(pass, { queries: [], leads: [], toMatch: undefined, matching: undefined, fresh: undefined });
}

async function stopPass({ job, s, keys, again }: Call): Promise<PackFavouritesStep> {
  const stopped = s.current!;
  await dropHeldScenes(job, stopped.scenes);
  // What its Matching decided and no pass of it will now write (a pass lost before this one).
  await dropPendingOf(job, stopped.key);
  delete s.current;
  await write(job, trim(s, keys));
  return again(`Favourites' Packs: ${stopped.name} is no longer a favourite; its pass stopped.`, 1000);
}

async function checkPackFile({ job, sources, run, now, again }: Call): Promise<PackFavouritesStep> {
  const checked = await checkNextPackFile(job, sources, now);
  run.available += checked.available;
  return again(checked.progress, checked.waitMs ?? CHECK_STEP_MS);
}

async function startPass({ job, s, keys, sources, stashdb, limits, now, again, end }: Call): Promise<PackFavouritesStep> {
  const next = nextFavourite(askable(keys, sources), s, now, limits.rescanMs);
  // None the install can ask is due, but a StashDB favourite is, and StashDB has no key.
  const waitsOnStashDB = !next && nextFavourite(callable(keys, sources), s, now, limits.rescanMs) !== null;
  if (waitsOnStashDB) return { done: true, progress: "Favourites' Packs: StashDB is not set up." };
  if (!next) return end(summary(s, "Favourites' Packs: every favourite is up to date."));
  if (limits.grabsPerDay > 0 && s.grabs >= limits.grabsPerDay) return end(summary(s, `Favourites' Packs: today's ${limits.grabsPerDay} NZB listings are used; the rest wait for tomorrow.`));
  const { kind, id } = favouriteKey(next);
  const name = await nameOf(job, stashdb, kind, id);
  if (!name) {
    // Unknown or deleted on StashDB, or no ThePornDB Scene of theirs kept yet: not looked at again
    // until the next pass is due.
    s.done[next] = now;
    await write(job, trim(s, keys));
    return again("Favourites' Packs: a favourite whose name is not known was skipped.", 1000);
  }
  s.current = { key: next, kind, name, queries: favouriteQueries(kind, name), leads: [], listed: 0, found: 0, startedAt: now };
  // The Scenes it gained since its last pass are Matched against the Packs Matched for it then.
  const before = await matchedPacks(job, next);
  if (before.size > 0) s.current.fresh = [...before];
  await write(job, trim(s, keys));
  return again(`Favourites' Packs: looking for ${name}'s packs.`, 1000);
}

/** One of the favourite's searches: its Packs not listed before become leads, those kept wait to be Matched. */
async function search({ job, s, limits, now, again }: Call): Promise<PackFavouritesStep> {
  const pass = s.current!;
  const query = pass.queries.shift()!;
  const facts = factsOf(pass.kind, pass.name);
  const index = new PackIndex(job);
  // Nobody waits on this job (`complete`), and Ether answers it from the results it saved, so none is kept (`savedOnly`).
  const answer = await packSearch(job, query, now, { complete: true, savedOnly: true }).catch(() => ({ candidates: [] as Candidate[] }));
  const packs = candidatesOf(answer).filter((c) => typeof c.title === "string" && isPackFor(facts, c.title) && releaseKey(c));
  await markCached(job, packs);
  const seen = new Set(pass.leads.map(keptKeyOf));
  const matched = await matchedPacks(job, pass.key);
  const toMatch = new Set(pass.toMatch ?? []);
  for (const c of packs) {
    // A torrent known by Ether's descriptor alone is listed to learn whether debrid holds it.
    if (!(playsNow(c) || descriptorOnly(c)) || seen.has(keptKeyOf(c))) continue;
    // Torrents only: the owner allows no NZB listings.
    if (isUsenet(c) && limits.grabsPerDay === 0) continue;
    seen.add(keptKeyOf(c));
    // Listed before (by a Play or an earlier pass): not listed again. A Pack the durable store
    // keeps is Matched from its kept list, once for the favourite.
    const span = await index.get(releaseKey(c));
    if (span) {
      if (span.b && !matched.has(keptKeyOf(c))) toMatch.add(keptKeyOf(c));
      continue;
    }
    pass.leads.push(c);
  }
  if (toMatch.size > 0) pass.toMatch = [...toMatch];
  // Torrents first (a debrid listing, about a second), then those Ether fetches first, then NZBs.
  pass.leads.sort((a, b) => listingCost(a) - listingCost(b));
  await write(job, s);
  return again(`Favourites' Packs: searched "${query}", ${pass.leads.length} packs to list for ${pass.name}.`, STEP_MS);
}

/** List the next lead: its files kept in the durable store, to be Matched next. */
async function listPack({ job, s, now, again }: Call): Promise<PackFavouritesStep> {
  const pass = s.current!;
  const lead = pass.leads.shift()!;
  pass.listed++;
  if (isUsenet(lead)) s.grabs++;
  const files = await listFiles(job, lead);
  if (files) {
    const span = await new PackStore(job).put(releaseKey(lead), files, now, lead);
    pass.found++;
    // Kept: Matched next (an NZB Pack's Matched files then wait for their Usenet checks).
    if (span.b) pass.toMatch = [...(pass.toMatch ?? []), keptKeyOf(lead)];
  }
  await write(job, s);
  return again(`Favourites' Packs: listed ${lead.title ?? "a pack"} for ${pass.name} (${pass.leads.length} left).`, STEP_MS);
}

/** The pass ends: done when every lead or its share is listed; else the day's NZB listings are used and the run ends. */
async function finishPass({ job, s, limits, run, now, again, end }: Call): Promise<PackFavouritesStep> {
  const pass = s.current!;
  const finished = pass.leads.length === 0 || pass.listed >= limits.perFavourite;
  if (finished) s.done[pass.key] = now;
  s.last = { name: pass.name, listed: pass.listed, found: pass.found, at: now, available: pass.available ?? 0, versions: pass.versions ?? 0 };
  run.favourites++;
  run.listed += pass.listed;
  // Every Scene held has now been Matched against every Pack Matched for the favourite.
  // Not when a Pack's Match was left for a later pass (its download refused).
  const leftForLater = Object.values(pass.notCached ?? {}).includes("refused");
  if (pass.scenes?.done && !pass.scenes.failed && !leftForLater) await noteMatchedScenes(job, pass.key, pass.scenes);
  await dropHeldScenes(job, pass.scenes);
  delete s.current;
  await write(job, s);
  const why = finished ? "" : ` Today's ${limits.grabsPerDay} NZB listings are used; the rest wait for tomorrow.`;
  return finished
    ? again(`Favourites' Packs: ${pass.name} done, ${pass.listed} packs listed.`, STEP_MS)
    : end(`Favourites' Packs: ${pass.name}, ${pass.listed} packs listed.${why}`);
}

/** What a phase of Matching (`pack-matching.ts`) is given; it answers the call's progress line. */
interface MatchingCall {
  job: Host;
  sources: CatalogueSources;
  pass: FavouritePass;
  run: RunCounts;
  now: number;
}

/** A phase of Matching: the state written after it, the next call soon (no indexer is asked). */
async function matching(c: Call, phase: (m: MatchingCall) => Promise<string>): Promise<PackFavouritesStep> {
  const progress = await phase({ job: c.job, sources: c.sources, pass: c.s.current!, run: c.run, now: c.now });
  await write(c.job, c.s);
  return c.again(progress, MATCH_STEP_MS);
}

/** Take files from the Scenes that lost them; one left with nothing is written as not Available. */
async function withdrawFiles({ job, sources, pass }: MatchingCall): Promise<string> {
  const { waiting } = await withdrawAssigned(job, sources, pass.toWithdraw!);
  if (waiting) throw waiting;
  await noteWritten(job, pass);
  return `Favourites' Packs: taking pack files from Scenes another Scene matches as well or better, ${pass.toWithdraw!.length} left.`;
}

/** Write the Scenes a Matched Pack gave a file. */
async function writeScenes({ job, sources, pass, run, now }: MatchingCall): Promise<string> {
  const written = await writeAssigned(job, sources, pass.toWrite!, now, pass.key, pass.notCached);
  pass.available = (pass.available ?? 0) + written.available;
  pass.versions = (pass.versions ?? 0) + written.versions;
  run.available += written.available;
  run.versions += written.versions;
  // ThePornDB's pace: the counts of the Scenes written are kept with the state (`packFavouritesStep`).
  if (written.waiting) throw written.waiting;
  await noteWritten(job, pass);
  return `Favourites' Packs: ${pass.available} of ${pass.name}'s Scenes made Available, ${pass.toWrite!.length} left to write.`;
}

/** Hold one more page of the favourite's Scenes, for every Pack the pass Matches. */
async function holdScenes({ job, sources, pass }: MatchingCall): Promise<string> {
  const held = (pass.scenes ??= newHeldScenes());
  const { id } = favouriteKey(pass.key);
  await holdScenesPage(job, sources, pass.kind, id, held, await matchedScenes(job, pass.key));
  return `Favourites' Packs: read ${held.seen} of ${pass.name}'s Scenes from ${sourceWord(id)}.`;
}

/**
 * The next Pack to Match: one listed or found kept this pass, else one Matched before against the
 * Scenes the favourite gained since (ticket 05), when it gained any.
 */
function nextPackToMatch(pass: FavouritePass, held: HeldScenes): PackMatching | undefined {
  if (pass.toMatch?.length) return { key: pass.toMatch.shift()!, chunk: 0, at: 0, best: {} };
  if (held.fresh && pass.fresh?.length) return { key: pass.fresh.shift()!, chunk: 0, at: 0, best: {}, fresh: true };
  return undefined;
}

/**
 * Match a Pack against the held Scenes, a slice a call; once every Scene is scored, weigh the Match
 * against the Pack's record and queue the Scenes to write.
 */
async function matchPack({ job, pass }: MatchingCall): Promise<string> {
  const held = pass.scenes!;
  if (held.failed) {
    // Not recorded as Matched: the next pass Matches them from their kept lists.
    delete pass.matching;
    delete pass.toMatch;
    delete pass.fresh;
    return `Favourites' Packs: ${sourceWord(favouriteKey(pass.key).id)} did not answer for ${pass.name}'s Scenes; its packs are Matched on its next pass.`;
  }
  pass.matching ??= nextPackToMatch(pass, held);
  if (!pass.matching) {
    delete pass.fresh;
    return `Favourites' Packs: ${pass.name} gained no Scenes since its last pass.`;
  }
  const m = pass.matching;
  const pack = await new PackStore(job).withRelease(m.key);
  if (!pack) {
    delete pass.matching;
    return `Favourites' Packs: a pack of ${pass.name}'s is no longer kept.`;
  }
  // A gained Scenes' Match is of a Pack with no search this pass: the debrid service is asked
  // whether it still holds a torrent, once, before its Scenes are given its files. One known by
  // Ether's descriptor alone is asked at the start of every Match (`checkDescriptors`, through
  // `release_files`): a search lets it through unasked, since `debrid_check` takes info hashes only.
  const unasked = m.fresh ? debridTorrent(pack.release) : descriptorOnly(pack.release);
  if (unasked && m.at === 0 && m.chunk === 0 && !pass.notCached?.[m.key]) {
    const asked = { ...pack.release };
    const answered = asked.infoHash ? await markCached(job, [asked]) : (await checkDescriptors(job, [asked], 1)) > 0 && asked.cached !== undefined;
    if (!answered || !playsNow(asked)) pass.notCached = { ...pass.notCached, [m.key]: asked.downloadRefused ? "refused" : "uncached" };
  }
  // A Pack whose download the Owner refuses is not Matched at all (no file given or taken): the
  // gained Scenes are left for a later pass (not recorded as Matched, `finishPass`).
  if (m.fresh && pass.notCached?.[m.key] === "refused") {
    delete pass.matching;
    return `Favourites' Packs: ${pack.release.title ?? "a pack"} is no longer cached; ${pass.name}'s new Scenes are Matched against it on a later pass.`;
  }
  if (!(await matchSlice(job, pack, m, held))) return `Favourites' Packs: Matching ${pack.release.title ?? "a pack"} against ${pass.name}'s Scenes.`;
  // Weighed against the Pack's record (another favourite's Match, or this one's before), so one
  // Scene at most holds each file; the record (which Scene each file went to, for a wrong length's
  // next file, `applyVerdict`) is kept once the Scenes are written, as pending until then.
  const { changes, writes, withdrawals } = weighMatch(pack, (await readPackFileMatch(job, m.key)) ?? {}, m);
  pass.toWithdraw = [...(pass.toWithdraw ?? []), ...withdrawals];
  pass.toWrite = [...(pass.toWrite ?? []), ...writes];
  if (Object.keys(changes).length > 0) {
    // Read with the record from now on (a wrong length's next file), though the record takes them
    // only once the Scenes are written: Recheck may probe one of them before the rest are.
    await notePendingMatch(job, m.key, changes, pass.key);
    pass.toRecord = [...(pass.toRecord ?? []), [m.key, changes]];
  }
  if (!m.fresh) pass.toNote = [...(pass.toNote ?? []), m.key];
  delete pass.matching;
  await noteWritten(job, pass);
  return m.fresh
    ? `Favourites' Packs: Matched ${pass.name}'s new Scenes against ${pack.release.title ?? "a pack"}, ${writes.length} to write.`
    : `Favourites' Packs: Matched ${pack.release.title ?? "a pack"} against ${pass.name}'s Scenes, ${pass.toWrite.length} to write.`;
}

/**
 * Record as Matched the pass's Packs whose Scenes are all written. Not before: a pass lost with
 * Scenes still to write (its state reset or dropped) leaves the Pack to be Matched again.
 */
async function noteWritten(job: Host, pass: FavouritePass): Promise<void> {
  const waiting = new Set([...(pass.toWrite ?? []), ...(pass.toWithdraw ?? [])].map(([, pack]) => pack));
  const done = (pass.toNote ?? []).filter((key) => !waiting.has(key));
  for (const key of done) await noteMatched(job, pass.key, key);
  pass.toNote = (pass.toNote ?? []).filter((key) => waiting.has(key));
  // Likewise a Pack's record changes from the Scenes the favourite gained: a pass lost before then
  // weighs them again, and writes the same Scenes.
  for (const [key, changes] of pass.toRecord ?? []) if (!waiting.has(key)) await updatePackFileMatch(job, key, changes);
  pass.toRecord = (pass.toRecord ?? []).filter(([key]) => waiting.has(key));
  if (pass.toRecord.length === 0) delete pass.toRecord;
}

/** The state without favourites no Viewer has any more, and at most `MAX_FAVOURITES`. */
function trim(s: PackFavouritesState, keys: string[]): PackFavouritesState {
  const now = new Set(keys);
  s.done = Object.fromEntries(Object.entries(s.done).filter(([k]) => now.has(k)).sort((a, b) => b[1] - a[1]).slice(0, MAX_FAVOURITES));
  return s;
}

function summary(s: PackFavouritesState, head: string): string {
  return s.last ? `${head} Last: ${s.last.name}, ${s.last.listed} packs listed.` : head;
}
