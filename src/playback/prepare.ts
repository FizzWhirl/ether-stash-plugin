// The prepare job (plan §5.3–5.5): what `resolve` names when it answers "pending".
//
// **Short calls** (2026-11-22). Ether runs the plugin on at most four instances and lets jobs hold
// all but one (`jobSlots`, `internal/plugins/wasm/wasm.go`, v0.3.17 preview `dfbdedb`); Play's
// `resolve`, StashFlow's requests and health checks share the last one. A job call holds its
// instance for as long as it runs, waiting on Ether's own searches included. Seen live
// (2026-11-21): prepare calls of 17–60 s, 32 "plugin instance pool exhausted" warnings, Plays
// answered "plugin is busy" or "call exceeded its 5 s deadline for …/resolve". So the job works in
// steps and answers `{done: false, continueInMs}` between them, as the catalogue job does: a call
// starts a slow step (a wave of searches, an NZB listing, a round of Usenet checks) only in its
// first `SLOW_STEP_BEFORE_MS`, so it holds an instance for about one step (5–20 s), and Ether
// calls again a second later. What is left waits in `pack-runs/<scene id>` (`PackRun`):
//
// 1. `search`: the Scene's own searches (§5.1), a wave of six at a time (`searchWave`);
// 2. `packs`: when nothing found plays now, the packs that may hold it (§5.4);
// 3. `check`: Ether's article check on every NZB to be kept (§5.5, `checkRound`);
//
// Inside packs, when the in-pack rule ties or finds nothing and Ether has a language model, the
// job may ask it which file is the Scene (`pack-ai.ts`), as a call of its own inside the pack window.
//
// **Hand over first, then check** (ADR 0007): as soon as the search is in (debrid answers with it),
// the job writes what it will keep (`handOver`), and the Play waiting on `pending` is handed it in
// Play's tiers at once; NZBs not checked yet go in the second. Then the same job checks the top
// NZBs and writes each verdict to the Scene's stored record as it lands (`applyVerdict`, play-tiers
// decision 19), whoever wrote the record: a good one lifts its NZB into the first tier and makes the
// Scene Available; a bad one puts it aside. The job's run keeps only what it needs to go on (the
// Releases still to check, the rounds made). The job is the Play's own, so Ether runs it in the
// foreground and its checks spend the 20 a minute, never the day's background allowance
// (`action_jobs.go:569-571` at 9e06f652a). Torrents nobody holds are kept last (Ether may download
// one, #708). The job's end writes what it keeps in place of the search's part (`finish`,
// `ReleaseStore.searched`).

import { onSceneItIsNow } from "./now-of.ts";
import { writeReleases } from "./availability.ts";
import { exactNameQuery, tpbAddonBase } from "../hints/tpb.ts";
import type { Host, KindItemInput } from "../host.ts";
import { plural } from "../actions.ts";
import { endJobRun, titleInLine } from "../job-reply.ts";
import { emptyStats, knownPacks, listPacks, MAX_LEADS, MAX_PACK_LISTINGS, PACK_WINDOW_MS, packQueries, MAX_DOWNLOADABLE, searchPacks, startPackSearch, type ListingBudget, type PackSearchState, type PackStats } from "./pack-leads.ts";
import { maySlowStep, tookSlowStep } from "./call-clock.ts";
import { PutAside } from "./put-aside.ts";
import { factsFromItem, MAX_RELEASES, rank, releaseKey, sameFile, sceneSeconds, searchDone, searchWave, startSearch, type Candidate, type SearchState } from "./search.ts";
import { afterPass, checkedGood, playsNow, startsAtOnce, stateOf, waitsForDownload } from "./readiness.ts";
import { ReleaseStore, type SceneReleases } from "./store.ts";
import { withoutTheDaysOtherScenes } from "./days-scenes.ts";
import { withoutOtherScenes, type WhyCounts } from "../matching/rule-f.ts";
import { checkRound } from "./usenet.ts";
import { ASK_WINDOW_MS, askNoteOf, newAskState, PackAsker, type AskState } from "./pack-ai.ts";

/** What one prepare-job call answers Ether with (`runActionJob`, like the catalogue job). */
export interface PrepareStep {
  done: boolean;
  progress: string;
  continueInMs?: number;
}

/**
 * A call's answer before the job's last line is logged: with `detail`, `progress` is the Owner's
 * sentence and `detail` what goes to the plugin's log (the searches, packs and Usenet checks).
 */
export interface PrepareOutcome extends PrepareStep {
  detail?: string;
}

/** The job's name in the plugin's log. */
const LOG_NAME = "Play";

/** The Owner's sentence for a finished search: how many Releases play now, or that none does yet. */
function sentenceOf(item: { title?: unknown }, ready: number, fresh = true): string {
  const title = titleInLine(item.title);
  // No promise of a search that never comes: a Play searches again only after `NOTHING_FOUND_TTL_MS`
  // from the search (`fresh`: this one; a repeat answers from one made moments ago).
  if (ready > 0) return `${title}: ${plural(ready, "Release", "Releases")} found.`;
  return fresh ? `${title}: nothing to play yet. A Play an hour or more from now searches again.` : `${title}: nothing to play yet.`;
}

/** What Ether sends to the prepare job: the resolve request that named it. */
export interface PrepareRequest {
  item?: KindItemInput & { unavailable?: unknown };
}

/** Ether calls a job that is still going again after this long. */
export const PACK_CONTINUE_MS = 1000;
/** A call that finds another one working on the same Scene asks to be called again after this long. */
export const PACK_WAIT_MS = 5000;
/** How long a call may hold a run to itself while it works (`PackRun.busyUntil`). */
export const PACK_BUSY_MS = 90_000;
/** A prepare call this soon after a search that finished is a repeat (two jobs for one Play). */
export const REPEAT_WINDOW_MS = 60_000;
/**
 * Matching Releases carried to the Usenet checks: twice the `MAX_RELEASES` kept, so a bad NZB's
 * place goes to the next one found (checked in turn), not to nothing.
 */
export const MAX_CANDIDATES = 2 * MAX_RELEASES;

/**
 * The job's message about the pack search: the owner's only view of it. `known` packs were listed
 * before and looked through for free (a pack that "could play now" was looked inside, one way or
 * the other); `stopped`: the packs had `PACK_WINDOW_MS` with `left` of them not listed.
 */
function packNoteOf(stats: PackStats, left: number, stopped = false): string {
  if (stats.seen === 0 && stats.listings === 0) return "";
  const read = stats.listings - (stats.unread ?? 0);
  const listed = read > 0 ? ` (${stats.videos} videos, ${stats.archives} archive parts)` : "";
  const unread = stats.unread ? `, ${stats.unread} could not be read` : "";
  const known = stats.known ? `, ${stats.known} listed before and looked inside` : "";
  const rest = !stopped && left > 0 ? `, ${left} left to list` : "";
  const series = stats.skipped ? ` ${stats.skipped} part${stats.skipped === 1 ? "" : "s"} of a series not listed: another part held only archives.` : "";
  const window = stopped ? ` Stopped looking after ${PACK_WINDOW_MS / 1000} s${left > 0 ? ` with ${left} pack${left === 1 ? "" : "s"} not listed` : ""}.` : "";
  // Every pack found is counted under why it was or was not looked at: none is left out unsaid.
  const unchecked = stats.unchecked ? `, ${stats.unchecked} torrent${stats.unchecked === 1 ? "" : "s"} debrid is asked about only when listed` : "";
  const putAside = stats.putAside ? `, ${stats.putAside} put aside for this Scene` : "";
  const beyond = stats.beyondLeads ? ` ${stats.beyondLeads} more beyond the first ${MAX_LEADS} not kept to list.` : "";
  return ` Packs: ${stats.seen} found, ${stats.packs} could play now (${stats.uncached} not cached, ${stats.noLink} without a link${unchecked}${putAside})${known}, ${stats.listings} of at most ${MAX_PACK_LISTINGS} listed${listed}${unread}${rest}.${series}${beyond}${window}`;
}

const packFailed = (e: unknown) => ` Pack search failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200);
const searchesOf = (n: number, what = "search") => `${n} ${what}${n === 1 ? "" : "es"}`;

/** A new run with nothing in it, at `phase`. */
function newRun(now: number, phase: PackRun["phase"]): PackRun {
  return { leads: [], queries: [], tried: [], searches: 0, stats: emptyStats(), startedAt: now, touchedAt: now, releases: [], ownSearches: 0, phase };
}

/**
 * One call of the prepare job for the Scene in the original request. Works on the Scene's run
 * (`PackRun`) for about one slow step and answers `done: false` while there is more, so Ether
 * calls again; the Scene's record is written once the search is in, after each round of checks, and
 * whole when the job ends. A Scene that became another (Merged, or folded) is prepared as
 * that one, whose record the waiting Play reads (`now-of.ts`). `now` is the call's time; `clock` times the call itself.
 */
export async function prepare(host: Host, given: PrepareRequest, now = Date.now(), clock: () => number = Date.now): Promise<PrepareStep> {
  const request = await onSceneItIsNow(host, given);
  const { detail, ...step } = await prepareCall(host, request, now, clock);
  if (!step.done || detail === undefined) return step;
  // The Scene by title and id; the Viewer who pressed Play is never named.
  return { ...step, ...endJobRun(host, LOG_NAME, step.progress, `${titleInLine(request.item?.title)} (${request.item?.id}): ${detail}`) };
}

/**
 * `prepare` without the log line: the prepared-ahead job calls it and logs its own run (`prewarm.ts`).
 * That job's searches ask no indexer (`savedOnly`, `SearchState.savedOnly`): a Play starts such a run
 * again with its own searches, and one that finds nothing is not stored as a search.
 */
export async function prepareCall(host: Host, request: PrepareRequest, now = Date.now(), clock: () => number = Date.now, savedOnly = false): Promise<PrepareOutcome> {
  const item = request.item;
  if (!item?.id) return { done: true, progress: "No Scene in the request." };
  const store = new ReleaseStore(host);
  const runs = new PackRunStore(host);
  const before = await store.get(item.id);
  const aside = (before?.putAside ?? PutAside.none).at(now);
  const facts = factsFromItem(item);

  let run = await runs.get(item.id);
  if (run && now - run.touchedAt >= PACK_RUN_STALE_MS) run = null;
  if (run?.busyUntil !== undefined && run.busyUntil > now) {
    return { done: false, progress: "Another call is working on this Scene.", continueInMs: PACK_WAIT_MS };
  }
  // A Play's run is its own: Background work leaves it to end.
  if (run && savedOnly && !run.savedOnly) return { done: false, progress: "A Play is being prepared for this Scene.", continueInMs: PACK_WAIT_MS };
  if (run?.savedOnly && !savedOnly) run = null;
  if (!run) {
    if (before && before.checkedAt > 0 && before.searchedAt !== undefined && now - before.searchedAt < REPEAT_WINDOW_MS) {
      return { done: true, progress: sentenceOf(item, before.releases.filter(playsNow).length, false), detail: "Searched just now." };
    } else {
      // One exact-name search at most, so the Scene's own terms still get their turn. The first
      // pack searches ride in the last wave's spare places (`SEARCH_WAVE`).
      const exact = (before?.hintNames ?? []).slice(0, 1).map(exactNameQuery);
      // Packs read before go first (`knownPacks`); the Scene's own searches follow.
      run = { ...newRun(now, "known"), search: startSearch(facts, exact, packQueries(facts), savedOnly), ...(savedOnly ? { savedOnly } : {}) };
    }
  }
  const current: PackRun = run;
  // Hold the run while working, so a second job for the same Play does not do the same work.
  await runs.put(item.id, { ...current, touchedAt: now, busyUntil: now + PACK_BUSY_MS });
  // The call's budget counts from here, when its work starts, so reading storage (a large record
  // bucket can take seconds in QuickJS) never leaves a call that starts no step at all.
  // No new pack search or listing once the packs have had `PACK_WINDOW_MS`: Play waits for all of it.
  // The window opens when the Scene's own searches end (`PackRun.packWindowFrom`).
  const windowFrom = () => current.packWindowFrom ?? current.startedAt;
  const budget: ListingBudget = { startedAt: clock(), clock, steps: 0, listed: 0, windowOver: now - windowFrom() >= PACK_WINDOW_MS };
  // The language model's tie-breaker inside packs, only when this Ether has one (`pack-ai.ts`).
  // What is left of the pack window is counted in this call's own time.
  const windowLeft = () => windowFrom() + PACK_WINDOW_MS - (now + clock() - budget.startedAt);
  // The tie-breaker's own, longer window (`ASK_WINDOW_MS`): its questions about packs already listed
  // go on after Play's wait, so a second press finds the remembered answer.
  const askLeft = () => windowFrom() + ASK_WINDOW_MS - (now + clock() - budget.startedAt);
  const asker = typeof host.ai?.complete === "function" ? new PackAsker(host, item.id, (current.ai ??= newAskState()), askLeft, aside) : undefined;

  /** Save the run and ask Ether to call again. */
  const later = async (progress: string, continueInMs = PACK_CONTINUE_MS): Promise<PrepareOutcome> => {
    const { busyUntil: _busy, ...rest } = current;
    await runs.put(item.id, { ...rest, touchedAt: now });
    return { done: false, progress, continueInMs: Math.max(PACK_CONTINUE_MS, Math.min(continueInMs, 60_000)) };
  };

  /** What will be kept of these Releases, best first, each once: those that play now, then torrents nobody holds yet. */
  const keepable = (releases: Candidate[]) => {
    const seen = new Set<string>();
    const unique = rank(releases).filter((c) => {
      const key = releaseKey(c) + (c.file ? `|${c.file}` : "");
      if (!releaseKey(c) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const playNow = unique.filter((c) => playsNow(c) && !aside.has(c)).slice(0, MAX_CANDIDATES);
    // Torrents nobody holds yet go last, for Ether to download when the owner allows (#708).
    const toDownload = unique.filter((c) => waitsForDownload(c) && !aside.has(c)).slice(0, MAX_DOWNLOADABLE);
    return { unique, playNow, toDownload };
  };

  /** Move on to checking the NZBs of what will be kept. Torrents nobody holds are kept last, unchecked. */
  const toCheck = (releases: Candidate[], searches: number, note: string, inPack: boolean) => {
    const { unique, playNow, toDownload } = keepable(releases);
    current.phase = "check";
    const saw = { unmatched: current.seen?.unmatched ?? 0, matched: unique.length, playable: playNow.length, ...whyAndNear(current.seen) };
    current.check = { releases: [...playNow, ...toDownload], leftOut: current.leftOutBefore ?? { incomplete: 0, wrongLength: 0 }, searches, note, inPack, rounds: 0, seen: saw };
  };

  /**
   * The search's Releases so far, as they would be kept: the day's other Scenes' left out (by the
   * results together, `withoutOtherScenes`, then by StashDB's Scenes of the day, `days-scenes.ts`),
   * the Hint provider's torrents ranked with them (the same Release once).
   */
  const foundSoFar = async (found: Candidate[]) => {
    const own = await withoutTheDaysOtherScenes(host, item, withoutOtherScenes(facts, found));
    const hintReleases = (before?.hintReleases ?? []).filter((c) => !aside.has(c));
    const seen = new Set(own.map(releaseKey));
    return { own, releases: rank([...own, ...hintReleases.filter((c) => !seen.has(releaseKey(c)))]).slice(0, MAX_CANDIDATES) };
  };

  if (current.phase === "known") {
    try {
      let found: Candidate | null = null;
      let said = "";
      if (asker?.state.pending) {
        // The question about a pack read before is this call's slow step.
        if (asker.mayAsk()) tookSlowStep(budget);
        const answer = await asker.askPending(facts, now);
        // Before the searches only the model's own pick is played; anything else leaves the pack to them.
        found = answer.byModel ? answer.found : null;
        said = answer.said;
      } else {
        found = await knownPacks(host, facts, aside, asker);
        if (!found && asker?.state.pending) return later("Asking the language model about a pack read before, ahead of the searches.");
      }
      if (found) {
        toCheck([found], 0, ` Found inside a pack read before, with no search.${said}${askNoteOf(current.ai)}`, true);
        current.beforeSearch = true;
      }
      else current.phase = "search";
    } catch {
      // Looking in packs read before is extra: the searches go on.
      current.phase = "search";
    }
  }

  if (current.phase === "search" && current.search) {
    const search = current.search;
    let alongside = new Map<string, unknown>();
    try {
      while (!searchDone(search) && maySlowStep(budget)) {
        tookSlowStep(budget);
        alongside = await searchWave(host, facts, search, aside);
        // Play is handed what the waves found so far as soon as one of them plays now (play-tiers
        // decision 28): the job carries on with the later waves and the Packs for the next Play.
        // Torrents nobody holds alone wait for the Packs, which may hold a cached file (ticket 05);
        // a Release that starts at once goes straight on to the checks, which hand over. The
        // search is not whole yet, so the Hint provider's torrents are kept for the waves to come
        // (play-tiers decision 31).
        if (search.found.some(playsNow) && !search.found.some(startsAtOnce)) {
          const { playNow, toDownload } = keepable((await foundSoFar(search.found)).releases);
          if (playNow.length > 0) {
            await handOver(host, item, store, [...playNow, ...toDownload], now, false, savedOnly);
          }
        }
      }
    } catch (caught) {
      // The Hint provider's torrents wait for a search that ranks them (play-tiers decision 31).
      if (!savedOnly) await store.searched(item.id, { releases: [], checkedAt: now, searchedAt: now, failed: true });
      await runs.delete(item.id);
      const message = caught instanceof Error ? caught.message : String(caught);
      return { done: true, progress: `${titleInLine(item.title)}: the indexers could not be searched. A Play a few minutes from now tries again.`, detail: `Could not search the indexers: ${message}` };
    }
    if (!searchDone(search)) {
      const made = search.searches;
      return later(`Searching the indexers for this Scene: ${searchesOf(made)} made, ${search.queries.length} to go.${search.timings?.length ? ` Each round of searches took ${search.timings.join(", ")}.` : ""}`);
    }
    // The search is whole: releases of the day's other Scenes go, and the Hint provider's join.
    const whole = await foundSoFar(search.found);
    search.found = whole.own;
    const releases = whole.releases;
    const searches = search.searches;
    current.seen = { unmatched: search.raw ?? 0, ...whyAndNear(search) };
    current.search = undefined;
    current.packWindowFrom = now + clock() - budget.startedAt;
    budget.windowOver = false;
    current.waves = search.timings;
    if (releases.some(startsAtOnce)) {
      // Something starts at once: no need to look inside packs (#644; play-tiers decision 27).
      toCheck(releases, searches, "", false);
    } else {
      try {
        const start = await startPackSearch(host, facts, aside, now, await tpbAddonBase(host), alongside, budget, asker, savedOnly);
        if (start.found) {
          toCheck([start.found, ...releases, ...(start.state.found ?? [])], searches + start.state.searches, packNoteOf(start.state.stats, 0) + askNoteOf(current.ai), true);
        } else {
          Object.assign(current, start.state, { phase: "packs", releases, ownSearches: searches });
        }
      } catch (e) {
        // The pack search is extra: its failure leaves what the Scene's own searches found.
        toCheck(releases, searches, packFailed(e), false);
      }
    }
  }

  if ((current.phase ?? "packs") === "packs") {
    const searches = () => current.ownSearches + current.searches;
    const noteOf = (left: number, stopped = false) => packNoteOf(current.stats, left, stopped) + askNoteOf(current.ai);
    try {
      let found: Candidate | null = null;
      // A question for the language model (`pack-ai.ts`) is a call's only slow step: asked as the
      // call's first, and the call ends after it unless its pick is played.
      if (asker?.state.pending) {
        if (budget.steps && asker.mayAsk()) return later(`Asking the language model which file of a pack is this Scene next.${noteOf(current.leads.length)}`);
        if (asker.mayAsk()) tookSlowStep(budget);
        const answer = await asker.askPending(facts, now);
        found = answer.found;
        if (!found && answer.asked) return later(`Looking inside packs for this Scene.${answer.said}${packNoteOf(current.stats, current.leads.length)}`);
      }
      if (!found) found = await listPacks(host, facts, current.leads, current.stats, now, budget, asker, current.tried, aside);
      // The curated packs did not hold it: now the indexers' packs (`startPackSearch` held them back).
      if (!found && !asker?.state.pending && current.leads.length === 0 && current.queries.length > 0) {
        found = (await searchPacks(host, facts, aside, current, budget, asker)) ?? (await listPacks(host, facts, current.leads, current.stats, now, budget, asker, current.tried, aside));
      }
      const exhausted = current.leads.length === 0 && current.queries.length === 0;
      if (found) toCheck([found, ...current.releases, ...(current.found ?? [])], searches(), noteOf(0), true);
      else if (asker?.state.pending) return later(`Looking inside packs for this Scene: asking the language model about a pack next.${noteOf(current.leads.length)}`);
      else if (exhausted || current.stats.listings >= MAX_PACK_LISTINGS) toCheck([...current.releases, ...(current.found ?? [])], searches(), noteOf(0), false);
      else if (budget.windowOver) toCheck([...current.releases, ...(current.found ?? [])], searches(), noteOf(current.leads.length, true), false);
      else {
        const queued = current.queries.length > 0 ? `, ${searchesOf(current.queries.length, "pack search")} to make` : "";
        return later(`Looking inside packs for this Scene after ${searchesOf(searches())}${queued}.${noteOf(current.leads.length)}`);
      }
    } catch (e) {
      toCheck([...current.releases, ...(current.found ?? [])], searches(), packFailed(e), false);
    }
  }

  const check = current.check;
  if (!check) {
    // Not a run this version knows: start over.
    await runs.delete(item.id);
    return { done: false, progress: "Starting again.", continueInMs: PACK_CONTINUE_MS };
  }
  // Play is handed what the job will keep at once (`handOver`); each verdict is written to the
  // Scene's record as it lands (`writeVerdicts`, play-tiers decision 19), and the job hands over
  // again after each round (a bad NZB's place goes to the next one found).
  // A Pack read before, with no search, ranked none of the Hint provider's torrents: they are kept
  // for the search that does (play-tiers decision 31).
  const ranked = !current.beforeSearch;
  const early = async () => void (await handOver(host, item, store, check.releases, now, ranked, savedOnly));
  await early();
  const write = (change: (record: SceneReleases) => Promise<SceneReleases>) => writeVerdicts(host, item, store, change, now);
  const round = await checkRound(host, check, now, budget, { afterRound: early, sceneSec: sceneSeconds(item), facts, sceneId: item.id, write });
  // A pack read before held the Scene, but its file failed the check: the searches follow, without it.
  if (round.done && current.beforeSearch && check.releases.length === 0) {
    current.leftOutBefore = check.leftOut;
    current.check = undefined;
    current.beforeSearch = undefined;
    current.phase = "search";
    return later("A pack read before held this Scene, but its file failed the Usenet check: searching the indexers instead.");
  }
  if (!round.done) {
    const good = check.releases.filter(checkedGood).length;
    const waiting = round.waitMs !== undefined && round.waitMs > PACK_CONTINUE_MS ? " Waiting for Ether's limit of Usenet checks a minute." : "";
    const { incomplete, wrongLength } = check.leftOut;
    const wrong = wrongLength > 0 ? `, ${wrongLength} of the wrong length` : "";
    return later(`Checking Usenet releases handed over: ${good} good, ${incomplete} incomplete${wrong} so far.${waiting}`, round.waitMs);
  }
  // How long the job ran and from when, and its search waves: what a Play's time is pieced together from.
  const waves = current.waves?.length ? ` Each round of searches took ${current.waves.join(", ")}.` : "";
  const ran = ` Ran ${Math.round((now - current.startedAt) / 1000)} s from ${new Date(current.startedAt).toISOString().slice(11, 19)}Z.`;
  return finish(host, item, store, runs, before, check, now, ranked, waves + ran, savedOnly);
}

/**
 * What the Scene leaves out, as its record keeps it: what was put aside (failed at Play, say, or by
 * the job's check as each verdict landed), less those lapsed by `now`.
 */
const leftOut = (latest: SceneReleases | null | undefined, now: number) => (latest?.putAside ?? PutAside.none).current(now);

/**
 * Write a round of the check's verdicts to the Scene's stored record (`change`, applied to the latest
 * one) as they land (play-tiers decision 19), whoever wrote it: Play reads a good NZB in the first
 * tier and leaves out a bad one at once. Makes the Scene Available once it holds a Release that
 * starts at once. Answers what the record puts aside now.
 */
async function writeVerdicts(host: Host, item: KindItemInput & { unavailable?: unknown }, store: ReleaseStore, change: (record: SceneReleases) => Promise<SceneReleases>, now: number): Promise<PutAside> {
  const { record } = await writeReleases(host, item.id, { cause: "check", scene: { item }, onceStarting: true }, () =>
    store.update(item.id, (latest) => change({ ...latest, putAside: leftOut(latest, now) })),
  );
  return record?.putAside ?? PutAside.none;
}

/** What the job keeps of its Releases, best first: those that play now, then torrents waiting to be downloaded, less those put aside. */
function keptOf(releases: Candidate[], putAside: PutAside, now: number): Candidate[] {
  const gone = putAside.at(now);
  const left = releases.filter((c) => !gone.has(c));
  return [...left.filter(playsNow).slice(0, MAX_RELEASES), ...left.filter(waitsForDownload).slice(0, MAX_DOWNLOADABLE)];
}

/**
 * What Background work's saved results brought (`savedOnly`), with the Releases the Scene's record holds
 * beside them: a few saved results do not stand in for what a real search found.
 */
function besideKept(found: Candidate[], latest: SceneReleases | null | undefined): Candidate[] {
  return rank([...found, ...(latest?.releases ?? []).filter((c) => !found.some((f) => sameFile(f, c)))]);
}

/** What a provisional record says of its Releases, to tell whether a round changed it: each Release and its state. */
const saying = (releases: Candidate[]) => JSON.stringify(releases.map((c) => [releaseKey(c), c.file ?? "", stateOf(c).is]));

/**
 * Store, before the job ends, what it will keep with its verdicts so far (ADR 0007): as soon as the
 * search is in, and after each round of checks. `resolve` hands it over in Play's tiers at once
 * (NZBs not checked yet in the second), so the Play waiting on `pending` starts after the search,
 * not after the checks. A good verdict lifts its NZB into the first tier and makes the Scene
 * Available; one found bad leaves the Releases and is put aside (`PutAside`), so a Play after it is
 * not handed it. Nothing is written when a full record that plays is stored, or when the round
 * changed nothing (a provisional record keeps when it was handed over).
 */
export async function handOver(
  host: Host,
  item: KindItemInput & { unavailable?: unknown },
  store: ReleaseStore,
  found: Candidate[],
  now: number,
  /** Whether a search ranked the Hint provider's torrents with these: only then are they used up. */
  hintsRanked: boolean,
  savedOnly = false,
): Promise<boolean> {
  const { record: written } = await writeReleases(host, item.id, { cause: "search", scene: { item }, onceStarting: true }, () => store.searched(item.id, (latest) => {
    if (latest && !latest.provisional && latest.releases.some(playsNow)) return null;
    const putAside = leftOut(latest, now);
    const releases = keptOf(savedOnly ? besideKept(found, latest) : found, putAside, now);
    if (releases.length === 0) return null;
    if (latest?.provisional && saying(latest.releases) === saying(releases) && (latest.putAside ?? PutAside.none).sameAs(putAside)) return null;
    return {
      releases,
      checkedAt: now,
      searchedAt: savedOnly ? latest?.searchedAt : now,
      provisional: true,
      putAside,
      hintsRanked,
      ...(latest?.provisional && latest.servedAt !== undefined ? { servedAt: latest.servedAt } : {}),
    };
  }));
  return written !== null;
}

/**
 * A Scene's record after Ether's saved results held nothing for it: as it was, a real search's
 * Releases and time with it, less what is put aside. Left with none by that, it is searched when next played.
 */
function nothingSaved(latest: SceneReleases, now: number): SceneReleases {
  const putAside = leftOut(latest, now);
  const gone = putAside.at(now);
  const releases = latest.releases.filter((c) => !gone.has(c));
  // A search that kept nothing says so (`miss`) or failed: any other empty record was emptied since.
  const emptied = releases.length === 0 && !latest.miss && !latest.failed;
  return { ...latest, releases, putAside, provisional: undefined, ...(emptied ? { checkedAt: 0, searchedAt: undefined } : {}) };
}

/** End the job: store what is kept, best first, and say what was found. */
async function finish(
  host: Host,
  item: KindItemInput & { unavailable?: unknown },
  store: ReleaseStore,
  runs: PackRunStore,
  before: SceneReleases | null,
  check: NonNullable<PackRun["check"]>,
  now: number,
  /** Whether a search ranked the Hint provider's torrents with these: only then are they used up. */
  hintsRanked: boolean,
  /** The job's time, for its last line (search waves, how long it ran and from when). */
  timing = "",
  savedOnly = false,
): Promise<PrepareOutcome> {
  const { incomplete, wrongLength } = check.leftOut;
  let kept: Candidate[] = [];
  // The pass's end: Available settled either way.
  const settling = { cause: "search", scene: { item } } as const;
  const record = savedOnly ? await store.get(item.id) : null;
  if (savedOnly && keptOf(check.releases, leftOut(record, now), now).length === 0) {
    if (record) await writeReleases(host, item.id, settling, () => store.update(item.id, (latest) => nothingSaved(latest, now)));
  } else {
    await writeReleases(host, item.id, settling, () => store.searched(item.id, (found) => {
      const latest = found ?? before;
      // What the record puts aside: the check's verdicts were written there as they landed.
      const stored = leftOut(latest, now);
      // An NZB kept that the pass did not find good is *couldn't be checked* from now (`afterPass`),
      // unless Ether could not check at all (`CheckState.unavailable`): then each
      // stays as it was, and a never-checked one does not make the Scene Available (decision 33).
      const passed = keptOf(check.releases, stored, now);
      kept = check.unavailable ? passed : passed.map((c) => afterPass(c, now));
      if (savedOnly) kept = keptOf(besideKept(kept, latest), stored, now);
      return {
        releases: kept,
        checkedAt: now,
        searchedAt: savedOnly ? latest?.searchedAt : now,
        putAside: stored,
        hintedAt: latest?.hintedAt,
        hintNames: latest?.hintNames,
        hintsRanked,
        // Handed over already (`handOver`): when it was handed over still counts.
        ...(latest?.provisional && latest?.servedAt !== undefined ? { servedAt: latest.servedAt } : {}),
        ...(kept.some(playsNow)
          ? {}
          : {
              miss: {
                searches: check.searches,
                unmatched: check.seen?.unmatched ?? 0,
                matched: check.seen?.matched ?? 0,
                playable: check.seen?.playable ?? 0,
                bad: incomplete,
                ...(wrongLength > 0 ? { wrongLength } : {}),
                ...whyAndNear(check.seen),
                ...(check.note.trim() ? { packs: check.note.trim().slice(0, 300) } : {}),
              },
            }),
      };
    }));
  }
  // Kept but not playing now can only be a torrent nobody holds: every NZB kept plays now, a
  // never-checked one included (`playsNow`), so the miss line below counts them as torrents.
  const ready = kept.filter(playsNow);
  await runs.delete(item.id);
  const releasesOf = (n: number) => `${n} Usenet release${n === 1 ? "" : "s"}`;
  const bad = (incomplete > 0 ? ` ${releasesOf(incomplete)} Ether found incomplete left out.` : "") + (wrongLength > 0 ? ` ${releasesOf(wrongLength)} of the wrong length left out.` : "");
  const unchecked = check.unavailable ? " Ether could not check Usenet releases." : "";
  const where = check.inPack && kept.some((c) => c.file) ? " (one inside a pack)" : "";
  const searched = searchesOf(check.searches);
  return {
    done: true,
    progress: sentenceOf(item, ready.length, !savedOnly),
    detail: ready.length > 0
      ? `Found ${ready.length} matching release${ready.length === 1 ? "" : "s"}${where} in ${searched}.${bad}${unchecked}${check.note}${timing}`
      : `No matching release that plays now in ${searched}${kept.length > 0 ? `; ${kept.length} torrent${kept.length === 1 ? "" : "s"} a debrid service could download` : ""}.${unmatchedNote(check.seen)}${bad}${unchecked}${check.note}${timing}`,
  };
}

/** What the searches saw that the miss note keeps beside the counts: the reasons and near names, when any. */
const whyAndNear = (seen?: { why?: WhyCounts; near?: string[] }) => ({ ...(seen?.why ? { why: seen.why } : {}), ...(seen?.near?.length ? { near: seen.near } : {}) });

/**
 * How many results did not Match and the three commonest reasons the Match rule gave, for the
 * job's last line (` 41 results did not Match (no performer 23, date off 9, pack 5).`); empty when none.
 */
function unmatchedNote(seen: CheckState["seen"]): string {
  if (!seen?.unmatched) return "";
  const top = Object.entries(seen.why ?? {})
    .sort(([, a], [, b]) => b - a)
    .slice(0, 3)
    .map(([why, n]) => `${why} ${n}`);
  return ` ${plural(seen.unmatched, "result", "results")} did not Match${top.length > 0 ? ` (${top.join(", ")})` : ""}.`;
}

/** A pack search no call has worked on for this long is started again. */
export const PACK_RUN_STALE_MS = 10 * 60 * 1000;

// ---- The job's own state between its calls --------------------------------------------------------

/**
 * The Usenet checks that end a prepare job (plan §5.5): the Releases to keep, best first, as they
 * stand (bad NZBs taken out, good ones carrying their verdict), and how the checking goes.
 */
export interface CheckState {
  releases: Candidate[];
  /**
   * How many Releases the check put aside, by why, for the job's last line: Ether found their
   * articles missing, or their probed running time was not the Scene's (#926). What is put aside
   * is written to the Scene's record as each verdict lands (`checkRound`, play-tiers decision 19),
   * never kept here. A stored run whose check has none cannot be read, and starts over
   * (`PackRunStore.get`).
   */
  leftOut: { incomplete: number; wrongLength: number };
  /** The searches the job made, and its note on packs, for the job's last message. */
  searches: number;
  note: string;
  inPack: boolean;
  /** Check rounds made (each a few checks at once, `USENET_CHECKS_PER_CALL`). */
  rounds: number;
  /** Ether's limit of checks a minute was reached: no check before then. */
  waitUntil?: number;
  /** Ether could not check (Usenet not set up, the day's checks spent, a background call): the rest stay as they were (decision 33). */
  unavailable?: boolean;
  /** NZBs whose check failed on their own (`keptKey`, e.g. the indexer did not answer): kept *couldn't be checked*, or as they were when `unavailable`. */
  skipped?: string[];
  /** What the searches saw, kept in the record if nothing is kept (`MissNote`). */
  seen?: { unmatched: number; matched: number; playable: number; why?: WhyCounts; near?: string[] };
}

/**
 * A prepare job that spans several calls (plan §5.3–5.5): the Scene's own searches (`phase:
 * "search"`), then the packs that may hold it (`"packs"`, what is left to list), then the Usenet
 * checks of the NZBs to keep (`"check"`). Kept at `pack-runs/<scene id>` while it runs, deleted
 * when it ends; `resolve` answers "pending" meanwhile.
 */
export interface PackRun extends PackSearchState {
  startedAt: number;
  /** When the Scene's own searches ended: `PACK_WINDOW_MS` counts from here. */
  packWindowFrom?: number;
  /** When a call last worked on it. A run left alone `PACK_RUN_STALE_MS` is started again. */
  touchedAt: number;
  /** A call is working until then; another call for the same Scene waits instead of doing the same. */
  busyUntil?: number;
  /** What the Scene's own searches found (nothing that plays now), ranked: kept for the end. */
  releases: Candidate[];
  /** The Scene's own searches (`findReleases`). */
  ownSearches: number;
  /** Where the job is (`"known"`: packs read before, `knownPacks`); absent: `"packs"`. */
  phase?: "known" | "search" | "packs" | "check";
  /** The Scene's own searches still to make. */
  search?: SearchState;
  /** The language model's questions about packs in this run (`pack-ai.ts`). */
  ai?: AskState;
  /** What the Scene's own searches saw (`SearchState.raw`, `why`, `near`), once they are done. */
  seen?: { unmatched: number; why?: WhyCounts; near?: string[] };
  /** How long each wave of the Scene's own searches took (`SearchState.timings`), for the job's last line. */
  waves?: string[];
  check?: CheckState;
  /** The Releases being checked came from a pack read before, with no search yet: if none passes, the searches follow. */
  beforeSearch?: boolean;
  /** What the check of a pack read before put aside (`CheckState.leftOut`): carried into the next check, so the job's last line counts it. */
  leftOutBefore?: CheckState["leftOut"];
}

const RUN_PREFIX = "pack-runs/";

export class PackRunStore {
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
  }

  async get(sceneId: string): Promise<PackRun | null> {
    try {
      const raw = await this.host.kv.get(RUN_PREFIX + sceneId);
      const run = raw ? (JSON.parse(raw) as PackRun) : null;
      // A stored run this build cannot read is none, and the job starts over: read anyway, it would
      // throw on every call. A check's counts (`leftOut`) are read on every call that checks.
      if (!run || !Array.isArray(run.leads) || !Array.isArray(run.queries) || !Array.isArray(run.tried) || typeof run.touchedAt !== "number") return null;
      if (run.check && typeof run.check.leftOut !== "object") return null;
      return run;
    } catch {
      return null;
    }
  }

  /** A run is going for this Scene: one a call worked on in the last `PACK_RUN_STALE_MS`. */
  async active(sceneId: string, now: number): Promise<boolean> {
    const run = await this.get(sceneId);
    return run !== null && now - run.touchedAt < PACK_RUN_STALE_MS;
  }

  async put(sceneId: string, run: PackRun): Promise<void> {
    await this.host.kv.put(RUN_PREFIX + sceneId, JSON.stringify(run));
  }

  async delete(sceneId: string): Promise<void> {
    await this.host.kv.delete(RUN_PREFIX + sceneId);
  }
}
