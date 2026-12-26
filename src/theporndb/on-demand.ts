// ThePornDB's lookups (#7, ADR-0008 "On demand"; ADR-0009): ThePornDB's adapter of Lookups
// (`lookups/lookups.ts`), so a Viewer's search in StashFlow, or a ThePornDB Studio, Performer or Tag
// they open, has its ThePornDB Scenes fetched and kept (`keep.ts`: What to import, creator sites,
// and with StashDB's key the gap-fill) within their request, as Lookups says.
//
// - **Its pages:** pages of 25 (ThePornDB's most), of Scenes with a required gender alone for a search (`searchQuery`), a search's newest first where ThePornDB's answer proves to be (`searched`), else its best first; a Studio's or
//   Performer's newest first by release date (`TPDB_QUERY.newestReleased`), to its 10,000-result
//   cap; ThePornDB's `meta.total` the list's count.
// - **Its pace:** each request takes the pool's next turn at once (`getNow`) when it is at most
//   `VIEWER_AHEAD_MS` (two turns) ahead, so no minute holds more than 23 requests and Background
//   work's next request waits a turn longer. A later turn is taken and waited for (the client
//   spins: the guest has no timers) when it comes in time and no other Viewer's request is waiting
//   (`client.ts`, `VIEWER_WAIT_KEY`), so one lane of the pool at most spins on the pace; the others
//   answer at once with what is held. Each request `VIEWER_FETCH_MS` (4 s, Ether's `timeoutMs`) at
//   most. While ThePornDB cools down nothing is sent (`viewerThePornDB`).
// - **Its keep:** `keepThePornDBScenes`, StashDB's Scene shown in place of one StashDB holds; with
//   StashDB's key the keep asks StashDB which Scenes it holds, the whole page's in three rounds
//   (its Studios, their days, its Performers), each up to 6 requests at once (one by one a new search took 10 to 14 s on live, 2026-12-24, #156), at most
//   `CHECKS_AN_ANSWER` requests, each ending by the answer's time (`boundedBy`); a search's sooner
//   (`SEARCH_EARLIER_MS`, later where the page would be short). What is not checked by then is held back, and a Scene whose Performers
//   StashDB was not asked about shows, and Background work keeps it again (`AskRecord.unpaired`).
// - **Numbers:** the site and Performer numbers of the Scenes fetched are stored
//   (`rememberThePornDBNumbers`), so a Studio or Performer they name opens with no look-up.
//
// **A StashDB Tag's list** (both keys, the Owner's rule Q7) asks ThePornDB by every ThePornDB Tag
// shown as it (`pairedTag`, `tagQuery`), always, beside StashDB's ask.
//
// **A StashDB Studio's or Performer's list** (both keys, the Owner's decision of 2026-12-19,
// "Cheaper") asks its ThePornDB twin's list the same way (`besideList`), the same ask, pace
// and rule of how far down a page may show (`lookups.ts`, `AskRecord.through`), but only where ThePornDB clearly has more Scenes of it than
// StashDB (`stashdb-lists.ts`: the pairings kept, a verdict asked once a month). What is kept shows
// among StashDB's Scenes in date order, and the count stays what is held.
//
// Background work fetches the rest (task "What Viewers look up on ThePornDB", level 1, as a Scene a
// Viewer opened): a Studio's or Performer's newest 250 Scenes, a search's JAV titles and
// movies its request could not read, a search's pages not all checked with StashDB in time, and
// an opened Studio or Performer (FindStudio, FindPerformer). Its asks are
// `lookups/ask/theporndb/<kind>/<id or the search's hash>`, written by any adapter call on any
// instance and stepped by the one job.
//
// - **A search** is one request a list: ThePornDB's best 25 for the words, among its Scenes, and its
//   JAV titles and movies when the Owner keeps those (`jav-movies.ts`). With ThePornDB alone the
//   Viewer's request reads those too after its Scenes, so a product code or a film's title is
//   answered at once: waiting for a turn only while the search has found nothing, or to ask the JAV
//   titles for a product code (`/scenes` answers `MIDE-700` with Scenes that are not it), else only
//   when one is free. With StashDB's key StashDB, which has both, answers first.
// - **A Studio or Performer** is read newest first, up to `BACKGROUND_SCENES`: its first page says
//   how many there are, and the walk then goes from the last page back (the list is oldest created
//   first, `CatalogueSource.studioScenes`), from each list kept. Its whole history is the Favourites' (#8).
//   One a Viewer's request fetched from goes on from the pages it kept instead, newest first as the
//   request reads them, to the same newest 250, and is then done (`fetchOnFromRequest`).
// - **Asked again** only a day after it was fetched (`ASK_AGAIN_MS`); a fetched ask is forgotten
//   after a week.
//
// With a StashDB key too, what is fetched is kept only where StashDB holds no Scene that Matches it
// (`gap-fill.ts`, through the keep): a search drops the results StashDB holds. With StashDB's key
// removed, only Scenes of a Studio StashDB was found not to hold (`key-removed.ts`).
//
// An ask ThePornDB answers with an error asking again would not change (a 4xx but a 429, a body it
// cannot read) fails alone: it is noted done with the reason and logged, and the next ask goes on.
// ThePornDB's pace, its cooldown and StashDB not answering put the step off.

import { indexAnswersLists } from "../catalogue/index-state.ts";
import { isStashDbId, isThePornDbId, sourceOfId, THEPORNDB_PREFIX, thePornDBUuidOf } from "../catalogue/scene-id.ts";
import { keepScene, readFilters } from "../catalogue/filters.ts";
import { plain } from "../matching/fold-name.ts";
import { readApiKey } from "../stashdb/key.ts";
import { thePornDBNames } from "./names.ts";
import { stashDbTagPairs } from "./tags.ts";
import type { Host } from "../host.ts";
import { sceneIndex } from "../index/scene-index.ts";
import {
  askNamed,
  askStepEnd,
  BACKGROUND_SCENES,
  boundedBy,
  changeAsk,
  frontierOn,
  KEEP_MS,
  leaveForBackground,
  searchWithin,
  openAsks,
  settledOf,
  withPage,
  WRITE_MS,
  writeAsk,
  type Ask,
  type AskRecord,
  isOpen,
  type Lacks,
  type LookupAdapter,
  type PageKept,
  type RequestsLeft,
  type SearchAhead,
  type SearchWords,
  type UnpairedPage,
  type ViewersPage,
} from "../lookups/lookups.ts";
import { StashDBError, type ScenePage, type StashScene } from "../stashdb/client.ts";
import { count } from "../numbers.ts";
import { FIRST } from "../work/chooser.ts";
import { stopped, type Task, type TaskStep } from "../work/task.ts";
import { LAST_PAGE, PER_PAGE, untilNextTurn, ThePornDBError, VIEWER_AHEAD_MS, type ThePornDB, type Waiting } from "./client.ts";
import { LEAST_FETCH_MS } from "../lookups/wait.ts";
import { readThePornDBKey, thePornDBFor } from "./key.ts";
import { stashDbBeside } from "./gap-fill.ts";
import { mayBeStashDbs, stashDbKeyRemoved } from "./key-removed.ts";
import { refused, STASHDB_RETRY_MS } from "./refusals.ts";
import { keepThePornDBScenes } from "./keep.ts";
import { noteLookedUp } from "../scope/seen.ts";
import { thePornDBTwinOf, twinVerdict } from "./stashdb-lists.ts";
import { listsKept, releaseProductCodes, type ThePornDBList } from "./jav-movies.ts";
import { rememberThePornDBNumbers, thePornDBListsFor, thePornDBSourceFor, TPDB_QUERY, type ThePornDBLists } from "./source.ts";

/** How long one ThePornDB request a Viewer waits on may take. */
export const VIEWER_FETCH_MS = 4_000;
/**
 * With StashDB's key, ThePornDB's part of a search ends this much before the answer is due
 * (`viewerAnswerBy`: 13 s after Ether took it), so the search answers within 8 s with what is
 * checked: a page of new Studios and Performers took 12 to 15 s (2026-12-25, #176).
 */
const SEARCH_EARLIER_MS = 6_500;
/**
 * The same for a search whose page would be short without it (not full though
 * ThePornDB has more): 11 s after Ether took it. StashDB's search and the write of its 100 Scenes can
 * take 4.7 s (measured 2026-12-25, #196), too much to ask ThePornDB in the shorter time. The 2 s are for writing the last Scenes, which no request's time bounds.
 */
const SHORT_SEARCH_EARLIER_MS = 2_000;
/**
 * StashDB requests one answer's checks may send, whatever it asks ThePornDB for (a search's words, each
 * Studio and Performer a filter names): six rounds (`FETCH_PER_ORIGIN`), about a page of 25 Scenes
 * whose Studios and Performers are all new. The rest are held back for the next ask, or
 * Background work, which has no such limit.
 */
export const CHECKS_AN_ANSWER = 36;

/** Pages of ThePornDB's checked together, at most: a Viewer's page of 40 takes two. */
const PAGES_TOGETHER = 2;
/** The same of a search: What to import may leave most of its Scenes out, and each round of checks takes as long for four pages as for two. */
const SEARCH_PAGES_TOGETHER = 4;
/** StashDB's three rounds of checks, and the writes after them, about (measured 2026-12-26). */
const CHECK_MS = 2_500;
/** Pages of a search an answer reads: what answers the words may lie past a page that has none, and three requests go at once. */
const SEARCH_PAGES = 3;
/** Scenes of a search's first pages that are checked before more is read: StashDB's part has taken most of a first page's time. */
const FEW_TO_CHECK = 10;

type Search = Pick<Extract<Ask, { kind: "search" }>, "term" | "within">;

/**
 * What a search asks ThePornDB for: its words, the genders the Owner requires, as a Scene without one is not kept
 * (`keepScene`) and its pages take ThePornDB's pace, and what of the filter it can answer (`searchWithin`): of the 800 Scenes
 * a search found, 12 were long enough (2026-12-26, #208). Null when it has no such Tag.
 */
async function searchQuery(host: Host, lists: ThePornDBLists, { term, within }: Search, now: number): Promise<Record<string, string | number> | null> {
  const tag = within?.tag === undefined ? {} : await tagQuery(host, lists, within.tag, now);
  return tag && { q: term, ...TPDB_QUERY.genders((await readFilters(host)).keep), ...tag, ...(within?.longerThan !== undefined ? TPDB_QUERY.longest : {}) };
}

/** The lists a search reads beside ThePornDB's Scenes: the JAV titles and movies the Owner keeps. */
const otherListsKept = async (host: Host): Promise<ThePornDBList[]> => (await listsKept(host)).filter((l) => l !== "scenes");

/** ThePornDB as Lookups asks it within a Viewer's request. */
export const thePornDBLookups: LookupAdapter = {
  source: "theporndb",
  perPage: PER_PAGE,
  lastPage: LAST_PAGE,
  countsSearch: true,
  bestFirst: SEARCH_PAGES,
  owns: (id) => id.toLowerCase().startsWith(THEPORNDB_PREFIX),
  // A StashDB Tag's page asks ThePornDB's Tags paired with it, beside StashDB's ask (`besideList`).
  asksTag: (id) => id.toLowerCase().startsWith(THEPORNDB_PREFIX) || isStashDbId(id),
  keyId: (id) => (isThePornDbId(id) ? thePornDBUuidOf(id) : id.toLowerCase()),
  // Its pages are of those genders alone: required anew, they are other pages.
  searchLists: async (host) => [...(await otherListsKept(host)), ...Object.keys(TPDB_QUERY.genders((await readFilters(host)).keep))],
  within: (criteria) => searchWithin(criteria, (id) => isThePornDbId(id) || isStashDbId(id)),
  searchBy: async (host, answerBy, short) => ((await readApiKey(host)) ? answerBy - (short ? SHORT_SEARCH_EARLIER_MS : SEARCH_EARLIER_MS) : answerBy),
  async searchAhead(host, { term, within }, newest, until) {
    const token = await readThePornDBKey(host);
    if (!token) throw new Error("No ThePornDB token");
    const tpdb = viewerThePornDB(thePornDBFor(host, token), until, false);
    const lists = thePornDBListsFor(host, tpdb);
    const query = await searchQuery(host, lists, { term: term.trim().replace(/\s+/g, " "), ...(within ? { within } : {}) }, Date.now());
    if (!query) throw new Error("ThePornDB has no such Tag");
    return lists.scenes({ ...query, ...(newest ? TPDB_QUERY.newestReleased : {}) }, 1, PER_PAGE);
  },
  checksAnAnswer: CHECKS_AN_ANSWER,
  async connect(host) {
    const token = await readThePornDBKey(host);
    if (!token) return null;
    // A search's JAV titles and movies the request could not read are Background work's.
    const read = new Set<ThePornDBList>(["scenes"]);
    return {
      reader: (ask, { fetchUntil, answerBy, now, checks, words, ahead, dated }) => {
        const tpdb = thePornDBFor(host, token);
        return thePornDBReader(host, viewerThePornDB(tpdb, fetchUntil), ask, answerBy, now, checks, { read, atOnce: viewerThePornDB(tpdb, fetchUntil, false) }, words, ahead, dated);
      },
      laterLists: async () => (await otherListsKept(host)).filter((l) => !read.has(l)),
    };
  },
  besideList: (host, list, answerBy, now) => {
    if (sourceOfId(list.id) !== "stashdb") return Promise.resolve(null);
    return list.kind === "tag" ? pairedTag(host, list.id) : twinWorthFetching(host, { kind: list.kind, id: list.id }, answerBy, now);
  },
  async besideLater(host, list) {
    if (list.kind === "tag") return pairedTag(host, list.id);
    const twin = (await readApiKey(host)) ? await thePornDBTwinOf(host.kv, { kind: list.kind, id: list.id }) : null;
    return twin ? { kind: list.kind, id: twin } : null;
  },
};

/**
 * Leaves an ask for Background work: a search's words, or a ThePornDB Studio or Performer a Viewer
 * opened. Answers whether it was left; never throws, and never asks ThePornDB anything.
 */
export const askThePornDB = (host: Host, ask: Ask, now = Date.now()): Promise<boolean> => leaveForBackground(host, thePornDBLookups, ask, now);

/**
 * With both keys, a StashDB Studio's or Performer's ThePornDB twin as an ask, when ThePornDB clearly
 * has more of its Scenes (`stashdb-lists.ts`, `twinVerdict`: remembered a month, else asked within
 * this request, at its pace and by its deadline); null otherwise, or when it could not be asked.
 * Never throws.
 */
async function twinWorthFetching(host: Host, list: { kind: "studio" | "performer"; id: string }, answerBy: number, now: number): Promise<Ask | null> {
  try {
    const twin = await thePornDBTwinOf(host.kv, list);
    if (!twin) return null;
    const token = await readThePornDBKey(host);
    const stashdb = token ? await stashDbBeside(boundedBy(host, answerBy)) : null;
    if (!token || !stashdb) return null;
    const more = await twinVerdict(host, viewerThePornDB(thePornDBFor(host, token), answerBy - KEEP_MS), stashdb, list, twin, now);
    return more ? { kind: list.kind, id: twin } : null;
  } catch {
    return null;
  }
}

/**
 * With both keys, a StashDB Tag's page asks ThePornDB too (the Owner's rule, Q7): its list is
 * every ThePornDB Tag paired with it (`tagQuery`), an empty one when none is. Never throws.
 */
async function pairedTag(host: Host, id: string): Promise<Ask | null> {
  try {
    return isStashDbId(id) && (await readThePornDBKey(host)) && (await readApiKey(host)) ? { kind: "tag", id } : null;
  } catch {
    return null;
  }
}

/**
 * A Tag's Scenes on ThePornDB: a ThePornDB Tag's own by the name its kept
 * Scenes gave it (`theporndb/names.ts`), a StashDB Tag's by every ThePornDB Tag shown as it
 * (`stashDbTagPairs`), each Tag's number stored or looked up once (`tagsNamed`). Null when there
 * is none: the list is empty.
 */
async function tagQuery(host: Host, lists: ThePornDBLists, id: string, now: number): Promise<Record<string, string | number> | null> {
  let tags: [number, string][];
  if (isThePornDbId(id)) {
    const name = (await thePornDBNames(host, "tag", [id])).get(id);
    if (!name) return null;
    tags = await lists.tagsNamed(name, [plain(name)], thePornDBUuidOf(id));
  } else {
    const pairs = await stashDbTagPairs(host, id, now);
    if (!pairs) return null;
    const first = plain(pairs.name);
    tags = await lists.tagsNamed(pairs.name, [first, ...pairs.plains.filter((p) => p !== first)]);
  }
  return tags.length === 0 ? null : TPDB_QUERY.tags(tags);
}

/**
 * An ask's ThePornDB pages of 25 as a Viewer's request reads them (a search's on `/scenes`, a
 * Studio's or Performer's newest first), each kept as it comes (`keepInRequest`); a Studio or
 * Performer ThePornDB does not have is an empty list. A Viewer's search with ThePornDB alone (`others`
 * given: the lists read so far, and ThePornDB asked only when a turn is free) reads the JAV titles and
 * movies the Owner keeps with its first page.
 * At most the `checks` left ask StashDB which of the Scenes it holds. With StashDB's key, a search's
 * Scenes that do not answer its words (`words`) are left for Background work, so no check is spent on
 * them. The numbers its Scenes name are stored after.
 */
function thePornDBReader(host: Host, tpdb: ThePornDB, ask: Ask, answerBy: number, now: number, checks: RequestsLeft, others?: { read: Set<ThePornDBList>; atOnce: ThePornDB }, words?: SearchWords, ahead?: Promise<SearchAhead>, dated?: true) {
  const lists = thePornDBListsFor(host, tpdb);
  const checking = boundedBy(host, answerBy, checks);
  const numbers: [string, number][] = [];
  let query: Promise<Record<string, string | number> | null> | undefined;
  const queryOf = async (): Promise<Record<string, string | number> | null> => {
    if (ask.kind === "search") return searchQuery(host, lists, ask, now);
    if (ask.kind === "tag") {
      const tag = await tagQuery(host, lists, ask.id, now);
      return tag && { ...tag, ...TPDB_QUERY.newestReleased };
    }
    const number = await lists.numberOf(ask.kind === "studio" ? "sites" : "performers", ask.id);
    return number === null ? null : { ...(ask.kind === "studio" ? TPDB_QUERY.site(number) : TPDB_QUERY.performer(number)), ...TPDB_QUERY.newestReleased };
  };
  /** A search's JAV titles and movies, each list's best page kept; a list that cannot be read in time, and those after it, are left unread. */
  const otherLists = async (found: number): Promise<string[]> => {
    const written: string[] = [];
    let shown = found;
    if (!others || ask.kind !== "search" || (await stashDbBeside(host))) return written;
    try {
      for (const list of (await listsKept(host)).filter((l) => !others.read.has(l))) {
        const worthWaiting = shown === 0 || (list === "jav" && releaseProductCodes(ask.term).length > 0);
        const from = worthWaiting ? lists : thePornDBListsFor(host, others.atOnce);
        const got = await from.scenes({ q: ask.term }, 1, PER_PAGE, list);
        const kept = await keepInRequest(checking, got.scenes, now, answerBy);
        numbers.push(...got.numbers);
        others.read.add(list);
        written.push(...kept.written);
        shown += kept.shown.length;
      }
    } catch {
      // Paced, slow or failing: Background work reads them.
    }
    return written;
  };
  const longerThan = ask.kind === "search" ? ask.within?.longerThan : undefined;
  const fits = (s: StashScene) => longerThan === undefined || (s.duration ?? 0) > longerThan;
  /** A page of the ask's list; longest first, the first Scene that is not long enough ends it. */
  const pageAt = async (asked: Record<string, string | number>, page: number, ahead?: Promise<SearchAhead>): Promise<SearchAhead> => {
    const got = await (ahead ?? lists.scenes(asked, page, PER_PAGE));
    if (asked.orderBy !== TPDB_QUERY.longest.orderBy) return got;
    const scenes = got.scenes.filter(fits);
    return scenes.length < got.scenes.length ? { ...got, count: (page - 1) * PER_PAGE + scenes.length, scenes } : got;
  };
  interface Read {
    count: number;
    scenes: StashScene[];
    /** Those still to be kept, and how many of them What to import may keep. */
    fresh: StashScene[];
    likely: number;
    /** How many do not answer the search's words, or its length. */
    passed: number;
  }
  const readOf = async (got: Awaited<ReturnType<typeof lists.scenes>>, settled: ReadonlySet<string>): Promise<Read> => {
    numbers.push(...got.numbers);
    const answering = words ? await words.answers(got.scenes, true) : null;
    const listed = got.scenes.filter((s) => fits(s) && (!answering || answering.has(s.id)));
    const fresh = listed.filter((s) => !settled.has(s.id));
    const filters = await readFilters(host);
    return { count: got.count, scenes: got.scenes, fresh, likely: fresh.filter((s) => keepScene(s, filters)).length, passed: got.scenes.length - listed.length };
  };
  /** The pages of `asked` from this one on that `goesOn` says to read; `first`: read already. */
  const pagesFrom = async (asked: Record<string, string | number>, page: number, settled: ReadonlySet<string>, first: Read | null, goesOn: (read: Read[]) => Promise<boolean>): Promise<Read[]> => {
    const read = first ? [first] : [];
    while (read.length === 0 || (read.at(-1)!.scenes.length === PER_PAGE && (page + read.length - 1) * PER_PAGE < read.at(-1)!.count && (await goesOn(read)))) {
      const got = await pageAt(asked, page + read.length).catch((caught) => {
        // Paced or slow: what was read is kept.
        if (read.length === 0) throw caught;
        return null;
      });
      if (!got) break;
      read.push(await readOf(got, settled));
    }
    return read;
  };
  /** Pages read together, checked and kept together: a check takes StashDB's three rounds, whether of one page or of two (2026-12-25, #208). */
  const keptTogether = async (read: Read[], settled: ReadonlySet<string>, byDate: boolean): Promise<PageKept> => {
    const fresh = read.flatMap((r) => r.fresh);
    // As many as these take a while to write, once checked.
    const checkBy = answerBy - fresh.length * WRITE_MS;
    const kept = await keepInRequest(boundedBy(host, checkBy, checks), fresh, now, checkBy);
    const left = new Set(kept.whole ? [] : fresh.map((s) => s.id).filter((id) => !kept.settled.includes(id)));
    const pages = read.map(({ count, scenes, fresh, passed }, i): PageKept => {
      const mine = new Set(fresh.map((s) => s.id));
      // A Scene of StashDB's in the place of one of these counts with the first page.
      const of = (ids: string[]) => ids.filter((id) => mine.has(id) || (i === 0 && !read.some((r) => r.fresh.some((s) => s.id === id))));
      const whole = !scenes.some((s) => left.has(s.id));
      const done = new Set(scenes.map((s) => s.id).filter((id) => !left.has(id)));
      return {
        count, scenes: scenes.length, written: of(kept.written), shown: of(kept.shown), whole, settled: of(kept.settled), unpaired: of(kept.unpaired),
        ...(byDate ? frontierOn(scenes, whole ? undefined : done) : {}), ...(passed > 0 ? { passed } : {}), ...(scenes.length > 0 && passed === scenes.length ? { dry: true as const } : {}), ...(whole ? {} : { failure: kept.failure }),
      };
    });
    return { ...pages[0]!, ...(pages.length > 1 ? { next: pages.slice(1) } : {}) };
  };
  /** This answer read some already, and the page is not full: of a filtered search's, fewer are on it than were kept. */
  let readOn = false;
  /** A page of a list newest first, and those after it the Viewer's page needs even with every one of these kept. */
  const byDay = async (asked: Record<string, string | number>, page: number, settled: ReadonlySet<string>, lacks: Lacks, first: Read | null = null): Promise<PageKept> => {
    const again = readOn && ask.kind === "search";
    readOn = true;
    const read = await pagesFrom(asked, page, settled, first, async (read) => {
      if (again && read.length < PAGES_TOGETHER) return true;
      // Those after the second only while there is time to check and write them all.
      if (read.length >= (ask.kind === "search" ? SEARCH_PAGES_TOGETHER : PAGES_TOGETHER) || (read.length >= PAGES_TOGETHER && Date.now() > answerBy - KEEP_MS - CHECK_MS)) return false;
      const { through } = frontierOn(read.at(-1)!.scenes);
      return through !== undefined && (await lacks(through).catch(() => 0)) > read.reduce((n, r) => n + r.likely, 0);
    });
    return keptTogether(read, settled, true);
  };
  /** Best first, on to the pages an answer reads while those read leave fewer than this to check. */
  const bestOn = (most: number) => async (read: Read[]) => read.length < SEARCH_PAGES && read.reduce((n, r) => n + r.fresh.length, 0) < most;
  /**
   * A search's page for a list newest first. ThePornDB answers with any Scene that has one of the words. Where most of its newest
   * do answer, and it does give them by date, it is read so. Else it is read best first (a search for a least length, longest first), some pages at once until none
   * answers, as where the next one stands by date nothing says.
   */
  const searched = async (asked: Record<string, string | number>, page: number, settled: ReadonlySet<string>, lacks: Lacks): Promise<PageKept> => {
    const newest = { ...asked, ...TPDB_QUERY.newestReleased };
    if (dated && (page > 1 || settled.size > 0)) return byDay(newest, page, settled, lacks);
    if (page > 1) return keptTogether(await pagesFrom(asked, page, settled, null, bestOn(PAGES_TOGETHER * PER_PAGE)), settled, false);
    if (dated !== undefined || settled.size === 0) {
      const byDate = await (ahead ?? lists.scenes(newest, 1, PER_PAGE));
      const days = byDate.scenes.flatMap((s) => s.release_date ?? []);
      const inOrder = days.length > 0 && days.every((day, i) => i === 0 || day <= days[i - 1]!);
      const first = await readOf(byDate, settled);
      if (inOrder && first.passed * 2 <= byDate.scenes.length) {
        // The pages after it in the same answer too.
        dated = true;
        return { ...(await byDay(newest, 1, settled, lacks, first)), dated: true };
      }
      dated = undefined;
      // It finds nothing.
      if (byDate.count === 0) return { count: 0, scenes: 0, written: [], shown: [], whole: true };
    }
    const got = await pageAt(asked, 1);
    const first = await readOf(got, settled);
    return { ...(await keptTogether(await pagesFrom(asked, 1, settled, first, bestOn(FEW_TO_CHECK)), settled, false)), dated: false };
  };
  return {
    async page(page: number, settled: ReadonlySet<string> = new Set(), _viewers?: ViewersPage, lacks?: Lacks): Promise<PageKept> {
      const asked = await (query ??= queryOf());
      // No such Studio or Performer on ThePornDB: its list is empty.
      if (asked === null) return { count: 0, scenes: 0, written: [], shown: [], whole: true };
      if (lacks) {
        if (ask.kind !== "search") return byDay(asked, page, settled, lacks);
        const kept = await searched(asked, page, settled, lacks);
        return page === 1 ? { ...kept, written: [...kept.written, ...(await otherLists(kept.shown.length))] } : kept;
      }
      const got = await pageAt(dated ? { ...asked, ...TPDB_QUERY.newestReleased } : asked, page, page === 1 ? ahead : undefined);
      numbers.push(...got.numbers);
      const fresh = got.scenes.filter((s) => !settled.has(s.id));
      const answering = words ? await words.answers(got.scenes) : null;
      const later = answering && (await stashDbBeside(host)) ? fresh.filter((s) => !answering.has(s.id)).map((s) => s.id) : [];
      const kept = await keepInRequest(checking, fresh.filter((s) => !later.includes(s.id)), now, answerBy);
      if (answering && later.length === 0) kept.shown = kept.shown.filter((id) => !isThePornDbId(id) || answering.has(id));
      if (later.length > 0) Object.assign(kept, { later, settled: [...kept.settled, ...later] });
      const more = page === 1 ? await otherLists(kept.shown.length) : [];
      // `shown` is of the Scenes' own list alone: later pages follow it, and the other lists answer rows without the words too.
      const { through } = frontierOn(got.scenes, kept.whole ? undefined : new Set([...settled, ...kept.settled]));
      return { count: got.count, scenes: got.scenes.length, ...(through && ask.kind !== "search" ? { through } : {}), ...(answering ? { passed: got.scenes.length - answering.size } : {}), ...(answering?.size === 0 && got.scenes.length > 0 ? { dry: true as const } : {}), ...kept, written: [...kept.written, ...more] };
    },
    /** These Scenes of the page kept once more, and which are no longer on it. */
    async again(page: number, ids: ReadonlySet<string>) {
      const asked = await (query ??= queryOf());
      const got = asked === null ? { scenes: [], numbers: [] } : await lists.scenes(dated ? { ...asked, ...TPDB_QUERY.newestReleased } : asked, page, PER_PAGE);
      numbers.push(...got.numbers);
      const scenes = got.scenes.filter((s) => ids.has(s.id));
      const moved = [...ids].filter((id) => !scenes.some((s) => s.id === id));
      return { ...(await keepInRequest(checking, scenes, now, answerBy)), moved };
    },
    /** A Scene kept once more that is on no page known: one request. */
    async one(id: string) {
      const scene = await thePornDBSourceFor(host, tpdb, { list: "scenes" }).scene(id);
      return { ...(await keepInRequest(checking, scene ? [scene] : [], now, answerBy)), moved: [] as string[] };
    },
    finish: () => rememberThePornDBNumbers(host, numbers),
  };
}

/**
 * ThePornDB as a Viewer's request asks it, the one pace rule for every Viewer's request (a search,
 * a Scene list, the Studios, Performers and Tags tabs, `stash/theporndb-directory.ts`): each
 * request goes at once when the turns are at most `VIEWER_AHEAD_MS` ahead, else takes a later turn
 * and waits for it when it comes in time and no other Viewer's request is waiting on the pace
 * (`client.ts`, `VIEWER_WAIT_KEY`; each turn read back), each `VIEWER_FETCH_MS` at most, none sent
 * with less than `LEAST_FETCH_MS` left before `until`. `waits` false: a later turn is refused, not waited for.
 */
export function viewerThePornDB(tpdb: ThePornDB, until: number, waits = true): ThePornDB {
  const inTime = <T>(ask: (waiting: Waiting) => Promise<T>): Promise<T> => {
    if (until - Date.now() < LEAST_FETCH_MS) return Promise.reject(new ThePornDBError("unreachable", "The Viewer's time for ThePornDB ran out"));
    return ask({ aheadMs: VIEWER_AHEAD_MS, ...(waits ? { deadline: until } : {}), timeoutMs: Math.max(1, Math.min(VIEWER_FETCH_MS, until - Date.now())) });
  };
  const get = <T>(path: string, query?: Record<string, string | number>) => inTime((waiting) => tpdb.getNow<T>(path, query, waiting));
  return { ...tpdb, get, getNow: get, graphql: <T>(query: string) => inTime((waiting) => tpdb.graphql<T>(query, waiting)) };
}

/**
 * Keeps a page a Viewer's request fetched, as Background work would (`keepFetched`), StashDB's Scene
 * shown in place of one StashDB holds. With StashDB's key every StashDB request ends by `until` (`host`
 * is `boundedBy` it), and where StashDB fails the Scenes of the Studios it answered for are kept
 * (`partly`): `whole` false when some could not be, `settled` the ones that were and `failure` why. A
 * Scene kept with a Performer StashDB was not asked about is settled, and `unpaired`: keeping it again
 * names StashDB's Performer if there is one.
 */
async function keepInRequest(host: Host, scenes: StashScene[], now: number, until: number): Promise<Pick<PageKept, "written" | "shown" | "whole" | "failure"> & { settled: string[]; unpaired: string[] }> {
  if (!(await stashDbBeside(host))) {
    const kept = await keepFetched(host, scenes, now);
    const written = kept.written.map((i) => i.id);
    return { written, shown: [...written, ...kept.inPlace], whole: true, settled: [], unpaired: [] };
  }
  try {
    if (scenes.length > 0 && Date.now() >= until) throw new Error("The Viewer's time ran out");
    const kept = await keepFetched(host, scenes, now, true);
    const written = kept.written.map((i) => i.id);
    // StashDB slow or failing, or the answer's requests spent: the rest are held back.
    const held = kept.unchecked.size > 0 ? { whole: false, failure: kept.failure } : { whole: true };
    return { written, shown: [...written, ...kept.inPlace], ...held, settled: scenes.map((s) => s.id).filter((id) => !kept.unchecked.has(id)), unpaired: [...kept.unpaired] };
  } catch (failure) {
    return { written: [], shown: [], whole: false, settled: [], unpaired: [], failure };
  }
}

/**
 * Those of these Scenes ThePornDB's walk put in the Scene index, once lists are answered from it: they
 * are listed, held or not, and fetched by a page that shows them, so StashDB is not asked about them.
 */
async function listedAlready(host: Host, scenes: StashScene[]): Promise<Set<string>> {
  if (scenes.length === 0 || !(await indexAnswersLists(host))) return new Set();
  const known = await (await sceneIndex(host).at()).known(scenes.map((s) => s.id));
  return new Set([...known].flatMap(([id, { source }]) => (source === "theporndb" ? [id] : [])));
}

/** Keeps fetched Scenes, but for those `listedAlready`, StashDB's in place of those it holds; with StashDB's key removed, only those of a Studio StashDB was found not to hold (`key-removed.ts`). */
async function keepFetched(host: Host, scenes: StashScene[], now: number, partly = false) {
  const fits = (await stashDbKeyRemoved(host)) ? await mayBeStashDbs(host, scenes) : new Set<string>();
  const listed = await listedAlready(host, scenes);
  const kept = await keepThePornDBScenes(host, scenes.filter((s) => !fits.has(s.id) && !listed.has(s.id)), now, { inPlace: true, ...(partly ? { partly: true } : {}) });
  // Looked up: each kept Scene's lookup record restarts its Rolling window (`scope/seen.ts`), a
  // StashDB Scene's shown in place of ThePornDB's too: outside the Scope nothing else keeps it.
  await noteLookedUp(host, [...kept.written.map((i) => i.id), ...kept.inPlace], now);
  return { ...kept, inPlace: [...kept.inPlace, ...listed] };
}

/** One page of an ask, over the list under way (`/scenes`, `/jav`, `/movies`); a search's as a Viewer's request asks for it. */
async function pageOf(host: Host, tpdb: ThePornDB, list: ThePornDBList, ask: Ask, page: number): Promise<ScenePage> {
  if (ask.kind === "search") {
    const lists = thePornDBListsFor(host, tpdb);
    const query = list === "scenes" ? await searchQuery(host, lists, ask, Date.now()) : { q: ask.term };
    return query ? lists.scenes(query, 1, PER_PAGE, list) : { count: 0, scenes: [] };
  }
  // A Tag's list is read as a Viewer's request reads it (`fetchOnFromRequest`), never here.
  if (ask.kind === "tag") return { count: 0, scenes: [] };
  const source = thePornDBSourceFor(host, tpdb, { list });
  return ask.kind === "studio" ? source.studioScenes(ask.id, page, PER_PAGE) : source.performerScenes(ask.id, page, PER_PAGE);
}

/**
 * One request's worth of an ask: the Scenes it fetched, the pages of its list still to fetch,
 * and the lists still to fetch (none: done). A search is one page a list; a Studio's or
 * Performer's list its newest `BACKGROUND_SCENES`.
 */
async function fetchOnce(host: Host, tpdb: ThePornDB, record: AskRecord, kept: ThePornDBList[]) {
  const { ask } = record;
  const todo = (record.lists as ThePornDBList[] | undefined) ?? kept;
  const [list = "scenes", ...later] = todo;
  let scenes;
  let pages: number[] = [];
  if (record.pages === undefined) {
    const first = await pageOf(host, tpdb, list, ask, 1);
    scenes = first.scenes;
    if (ask.kind !== "search") {
      for (let p = Math.ceil(first.count / PER_PAGE); p > 1 && (pages.length + 1) * PER_PAGE < BACKGROUND_SCENES; p--) pages.push(p);
    }
  } else {
    const [page, ...rest] = record.pages;
    scenes = page === undefined ? [] : (await pageOf(host, tpdb, list, ask, page)).scenes;
    pages = rest;
  }
  return pages.length > 0 ? { scenes, pages, lists: todo } : { scenes, pages: undefined, lists: later };
}

/** A Studio's or Performer's newest pages Background work fetches for a Viewer. */
const BACKGROUND_PAGES = Math.ceil(BACKGROUND_SCENES / PER_PAGE);
/** A step's time for keeping a page, StashDB asked which Scenes it holds (`keepInRequest`). */
const STEP_KEEP_MS = 30_000;

/** The pages of a list Background work wants kept, to the list's end: a search's as far as a Viewer asked, the newest `BACKGROUND_PAGES` of the others, and a page further on a Viewer's request could not keep whole. */
function pagesWanted(record: AskRecord): number {
  const pages = record.ask.kind === "search" ? Math.min(LAST_PAGE, Math.max(record.triedNeed ?? 1, Math.ceil((record.triedTo ?? 0) / PER_PAGE))) : Math.max(BACKGROUND_PAGES, record.underWay?.page ?? 0);
  return record.total === undefined ? pages : Math.min(pages, Math.ceil(record.total / PER_PAGE));
}

/** Whether Background work goes on with the ask's list as a Viewer's request read of it; a search's until its pages are kept and its other lists are next. */
const goesOnFromRequest = (record: AskRecord) =>
  (record.fetched !== undefined || record.underWay !== undefined) && (record.ask.kind !== "search" || record.lists === undefined || (record.fetched ?? 0) < pagesWanted(record));

/**
 * A list a Viewer's request fetched from: Background work goes on from the pages it kept, and from
 * the Scenes it settled of the next (`AskRecord.underWay`), in the order the request reads them, to
 * `pagesWanted`, a page a step, with no limit on StashDB's requests. A search's other lists come
 * then; the ask is done after (asked again a day later), so nothing the request kept is fetched again.
 */
async function fetchOnFromRequest(host: Host, tpdb: ThePornDB, head: { key: string; record: AskRecord }, open: number, now: number): Promise<TaskStep> {
  let record = head.record;
  const fetched = record.fetched ?? 0;
  if (fetched < pagesWanted(record)) {
    const reader = thePornDBReader(host, tpdb, record.ask, Date.now() + STEP_KEEP_MS, now, { left: Infinity }, undefined, undefined, undefined, record.dated);
    let got: PageKept;
    try {
      got = await reader.page(fetched + 1, new Set(settledOf(record, fetched + 1).settled));
      await reader.finish();
    } catch (caught) {
      return notGoneOn(host, head, open, caught, now);
    }
    record = await changeAsk(host, head.key, record, (latest) => withPage(thePornDBLookups, latest, fetched + 1, got));
    if (!got.whole) return notChecked(host, { key: head.key, record }, got.failure, now);
  }
  const lists = record.ask.kind === "search" ? (record.lists ?? (await otherListsKept(host))) : [];
  record = await changeAsk(host, head.key, record, (latest) => {
    if ((latest.fetched ?? 0) < pagesWanted(latest)) return latest;
    return lists.length > 0 ? { ...latest, lists } : { ...latest, doneAt: now };
  });
  return askStepEnd("ThePornDB", record, open - (isOpen(record) ? 0 : 1), await untilNextTurn(host.kv));
}

const fetchingOf = (record: AskRecord) => `Fetching ${askNamed(record.ask)} from ThePornDB`;

/** An ask StashDB's failure stopped goes behind those asked meanwhile, so none waits for one StashDB keeps failing on. */
const putOff = (host: Host, { key, record }: { key: string; record: AskRecord }, now: number) => changeAsk(host, key, record, (latest) => ({ ...latest, putOffAt: now }));

/** A step stopped as StashDB could not say which of the ask's Scenes it holds: `failure` why. */
async function notChecked(host: Host, head: { key: string; record: AskRecord }, failure: unknown, now: number): Promise<TaskStep> {
  await putOff(host, head, now);
  const doing = fetchingOf(head.record);
  return refused(failure, doing) ?? { done: false, progress: `${doing}: StashDB could not say which of these Scenes it holds; trying again later.`, continueInMs: STASHDB_RETRY_MS };
}

/** What a step answers to an error on the way: put off, or, when asking ThePornDB again would not change it (a 4xx, a body it cannot read), the ask fails and the queue goes on. */
async function notGoneOn(host: Host, head: { key: string; record: AskRecord }, open: number, caught: unknown, now: number): Promise<TaskStep> {
  if (caught instanceof StashDBError) return notChecked(host, head, caught, now);
  const later = refused(caught, fetchingOf(head.record));
  if (later) return later;
  if (caught instanceof ThePornDBError && caught.failure === "bad_response") return failAsk(host, head, open, caught.message, now);
  throw caught;
}

/** How often Background work asks StashDB about the Performers of a page's Scenes: they then stay ThePornDB's, until the Scenes are looked up again. */
const PAIR_TRIES = 3;

/**
 * An ask whose list is kept, but for Scenes to be kept once more (`AskRecord.unpaired`): keeps those of
 * one page (each no longer on it by its id, one a step), which pairs the Performers StashDB could not be asked about. StashDB failing on
 * them once more is a try, `PAIR_TRIES` at most.
 */
async function pairOnce(host: Host, tpdb: ThePornDB, head: { key: string; record: AskRecord }, given: UnpairedPage, open: number, now: number): Promise<TaskStep> {
  const reader = thePornDBReader(host, tpdb, head.record.ask, Date.now() + STEP_KEEP_MS, now, { left: Infinity }, undefined, undefined, undefined, head.record.dated);
  let got;
  try {
    got = given.moved ? await reader.one(given.ids[0]!) : await reader.again(given.page, new Set(given.ids));
    await reader.finish();
  } catch (caught) {
    return notGoneOn(host, head, open, caught, now);
  }
  if (!got.whole) return notChecked(host, head, got.failure, now);
  const left = new Set(got.unpaired);
  const moved = new Set(got.moved);
  const done = new Set(given.moved ? given.ids.slice(0, 1) : given.ids);
  const record = await changeAsk(host, head.key, head.record, (latest) => {
    const { unpaired = [], ...out } = latest;
    // A Viewer's request may have added Scenes of the page meanwhile: they stay.
    const pages = unpaired.flatMap((u) => {
      if (u.page !== given.page) return [u];
      const again = u.ids.filter((id) => left.has(id) && u.tries + 1 < PAIR_TRIES);
      const rest = u.ids.filter((id) => !done.has(id) || moved.has(id));
      if (rest.length === 0) return again.length > 0 ? [{ ...u, ids: again, tries: u.tries + 1 }] : [];
      // Asked for one at a time, at ThePornDB's pace; one whose Performers failed goes last.
      const byId = given.moved || rest.every((id) => moved.has(id));
      return [{ page: u.page, ids: [...rest, ...again], tries: again.length > 0 ? u.tries + 1 : u.tries, ...(byId ? { moved: true as const } : {}) }];
    });
    return { ...out, ...(pages.length > 0 ? { unpaired: pages } : {}), ...(left.size > 0 ? { putOffAt: now } : {}) };
  });
  const openNow = open - (isOpen(record) ? 0 : 1);
  if (left.size === 0 || openNow === 0) return askStepEnd("ThePornDB", record, openNow, await untilNextTurn(host.kv));
  return { done: false, progress: `${fetchingOf(record)}: StashDB could not be asked about some of the Performers; trying again later.`, continueInMs: STASHDB_RETRY_MS };
}

/** Whether an ask left beside a StashDB Studio's or Performer's list is worth it (`twinVerdict`): the ask goes on, or is done. */
async function judgeBeside(host: Host, tpdb: ThePornDB, head: { key: string; record: AskRecord }, { kind, id }: NonNullable<AskRecord["beside"]>, open: number, now: number): Promise<TaskStep> {
  const { ask } = head.record;
  const stashdb = await stashDbBeside(host);
  const more = kind === "tag" || ask.kind === "search" ? true : stashdb ? await twinVerdict(host, tpdb, stashdb, { kind, id }, ask.id, now) : false;
  // Either could not be asked: its turn comes again.
  if (more === null) await putOff(host, head, now);
  else {
    await changeAsk(host, head.key, head.record, ({ beside: _, ...rest }) => (more ? rest : { ...rest, doneAt: now }));
    if (!more && open === 1) return { done: true, progress: `ThePornDB has no more than StashDB of ${askNamed(ask)}.` };
  }
  return { done: false, progress: `Looking whether ThePornDB has more of ${askNamed(ask)}.`, continueInMs: more === null ? Math.max(STASHDB_RETRY_MS, await untilNextTurn(host.kv)) : await untilNextTurn(host.kv) };
}

/** One step of ThePornDB's lookups as Background work: one ask's next request, its Scenes kept. */
export async function thePornDBStep(host: Host, now: number): Promise<TaskStep> {
  const key = await readThePornDBKey(host);
  const asks = await openAsks(host, thePornDBLookups, now);
  const head = asks[0];
  if (!key || !head) return { done: true, progress: "Nothing asked of ThePornDB." };
  const tpdb = thePornDBFor(host, key);
  if (head.record.beside) return judgeBeside(host, tpdb, head, head.record.beside, asks.length, now);
  // Its list is kept: only Scenes to be kept once more are left.
  const [unpaired] = head.record.unpaired ?? [];
  if (head.record.doneAt !== undefined && unpaired) return pairOnce(host, tpdb, head, unpaired, asks.length, now);
  // A Tag's list, and a list a Viewer's request fetched from, go on as a request reads them.
  if (head.record.ask.kind === "tag" || goesOnFromRequest(head.record)) return fetchOnFromRequest(host, tpdb, head, asks.length, now);
  let fetched;
  try {
    fetched = await fetchOnce(host, tpdb, head.record, await listsKept(host));
  } catch (caught) {
    return notGoneOn(host, head, asks.length, caught, now);
  }
  let kept;
  try {
    kept = await keepFetched(host, fetched.scenes, now);
  } catch (caught) {
    // StashDB could not say which of them it holds: nothing kept, asked again later.
    return notGoneOn(host, head, asks.length, caught, now);
  }
  const record: AskRecord = { ...head.record, pages: fetched.pages, lists: fetched.lists, kept: (head.record.kept ?? 0) + kept.written.length };
  if (fetched.pages === undefined) delete record.pages;
  if (fetched.lists.length === 0) record.doneAt = now;
  await writeAsk(host, head.key, record);
  return askStepEnd("ThePornDB", record, asks.length - (isOpen(record) ? 0 : 1), await untilNextTurn(host.kv));
}

/** An ask that failed for good: noted as done with the reason, logged, and the queue goes on. */
async function failAsk(host: Host, head: { key: string; record: AskRecord }, open: number, why: string, now: number): Promise<TaskStep> {
  const record: AskRecord = { ...head.record, doneAt: now, failed: why.slice(0, 200) };
  delete record.pages;
  delete record.lists;
  delete record.unpaired;
  await writeAsk(host, head.key, record);
  const said = `Fetching ${askNamed(record.ask)} from ThePornDB failed: ${record.failed}`;
  host.log?.(`theporndb-lookups: ${said}`);
  const left = open - 1;
  if (left === 0) return { done: true, progress: `${said}.` };
  return { done: false, progress: `${said}; ${count(left, "lookup")} left.`, continueInMs: await untilNextTurn(host.kv) };
}

async function thePornDBWanted(host: Host, now: number) {
  if (!(await readThePornDBKey(host))) return null;
  return (await openAsks(host, thePornDBLookups, now)).length > 0 ? FIRST : null;
}

/** ThePornDB's lookups as a task of Background work: level 1, as a Scene a Viewer opened. */
export const thePornDBTask: Task = {
  id: "theporndb-lookups",
  name: "What Viewers look up on ThePornDB",
  does: "Fetches the rest of what a Viewer searched for or opened",
  sources: ["theporndb"],
  periodMs: 15 * 60_000,
  wanted: thePornDBWanted,
  step: (host, now) => thePornDBStep(host, now).catch(stopped("Fetching from ThePornDB")),
  // Nothing to run without an ask: a Viewer's search or opened page leaves one.
  runNow: async (host, now) => (await thePornDBWanted(host, now)) !== null,
};
