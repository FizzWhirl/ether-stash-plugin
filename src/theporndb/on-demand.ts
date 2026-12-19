// On demand from ThePornDB (#7, ADR-0008 "On demand"): a Viewer's search in StashFlow, or a Studio or
// Performer they open, has its ThePornDB Scenes fetched and kept (`keep.ts`), so a Scene nobody
// imported yet can be found, opened and played.
//
// **Within the Viewer's own request** (the Owner's requirement of 2026-12-19, "No one will search
// again"): a search, and a ThePornDB Studio's or Performer's Scene list, ask ThePornDB at once for
// the pages of 25 the page asked reaches and not kept yet (`answerInRequest`): a search's in
// ThePornDB's order, a Studio's or Performer's newest first by release date, so a Viewer scrolling
// finds each next page. What comes is kept (`keep.ts`: What to import, creator sites, and with
// StashDB's key the gap-fill) before the answer is read from the Catalogue, so every Scene shown
// is held and opens, shows its picture and plays by its `tpdb-` id. A Studio's or Performer's list
// alone counts ThePornDB's Scenes of them (`total`), and a page that ended it before it grew is
// read again (`listsGrew`, `stash/paging.ts`).
//
// - **The time:** StashFlow gives up on a GraphQL request 15 s after sending it
//   (`graphqlRequestTimeout`), Ether 30 s after taking it. Ether's `X-Ether-Deadline` says when it
//   took it, so time queued for a lane counts (`viewerAnswerBy`): the answer is due 13 s from then,
//   ThePornDB asked until 2 s before that (`KEEP_MS`), each request at most `VIEWER_FETCH_MS` (4 s,
//   Ether's `timeoutMs`). With StashDB's key the keep asks StashDB which Scenes it holds, every
//   StashDB request ending by the answer's time (`boundedBy`).
// - **The pace:** the request takes the pool's next turn at once (`getNow`) when it is at most
//   `VIEWER_AHEAD_MS` (two turns) ahead, so no minute holds more than 23 requests and Background
//   work's next request waits a turn longer. A later turn is taken and waited for (the client
//   spins: the guest has no timers) when it comes in time and no other Viewer's request is waiting
//   (`client.ts`, `VIEWER_WAIT_KEY`), so one lane of the pool at most spins on the pace; the others
//   answer at once with what is held. While ThePornDB cools down nothing is sent.
// - **In order, the page full:** pages of 25 are fetched and kept one by one until the Scenes
//   shown from them (`covered`: kept, or StashDB's Scene in place of one StashDB holds) reach the
//   page's end, so a page the keep left Scenes out of is followed by the next, and a Studio's or
//   Performer's list newest first is whole up to there. A first page that could not reach
//   ThePornDB, with no other request fetching the list, answers with what is held from elsewhere
//   and the list stays so (`heldOnly`: its later pages fetch nothing and count what is held) until
//   a later request's pages reach its page, so no Scene newer than page 1's shows after it.
// - **One request fetches a list:** it claims the ask (`fetching`, read back) and writes each page
//   kept as it goes; another request for the same list meanwhile (StashFlow sends a Studio's strip
//   of 24 and its grid of 30 at once) asks it to reach its page too and waits for those pages,
//   taking no turn of the pace (`waitForFetch`), then answers from the Catalogue. A request for
//   another list goes on at once. Each waiting request holds its own lane, as any request does
//   until it answers; only the fetching one spends ThePornDB's turns.
// - **Asked once:** the pages kept and ThePornDB's count are kept on the ask (`changeAsk`: each
//   change from a fresh read), so the same words or page sent again (a sort changed, StashFlow
//   re-reading) ask nothing for a day, a page past ThePornDB's last asks nothing, and pages tried
//   and not got (`triedAt`, `triedNeed`) are tried again by a request `TRY_AGAIN_MS` later.
// - **Numbers:** the site and Performer numbers of the Scenes fetched are stored
//   (`rememberThePornDBNumbers`), so a Studio or Performer they name opens with no look-up.
// - **Falling back:** paced, cooling down, out of time, failing, or StashDB not answering: the
//   Viewer gets what is held, nothing errors, and the ask is left for Background work
//   (`thePornDBTask`, level 1, as a Scene a Viewer opened); their next look or page tries again.
//
// **A StashDB Studio's or Performer's list** (both keys, the Owner's decision of 2026-12-19,
// "Cheaper") asks its ThePornDB twin's list the same way, the same ask, deadline, pace, coverage and
// held-only rule, but only where ThePornDB clearly has more Scenes of it than StashDB
// (`stashdb-lists.ts`: the pairings kept, a verdict asked once a month). What is kept shows among
// StashDB's Scenes in date order, and the count stays what is held.
//
// Background work fetches the rest: a Studio's or Performer's newest 250 Scenes, a search's JAV
// titles and movies, and an opened Studio or Performer (FindStudio, FindPerformer).
// One key per ask (`theporndb/ask/<kind>/<id or the search's hash>`), written by any adapter call
// on any instance and stepped by the one job.
//
// - **A search** is one request a list: ThePornDB's best 25 for the words, among its Scenes, and its
//   JAV titles and movies when the Owner keeps those (`jav-movies.ts`).
// - **A Studio or Performer** is read newest first, up to `ON_DEMAND_SCENES`: its first page says
//   how many there are, and the walk then goes from the last page back (the list is oldest created
//   first, `CatalogueSource.studioScenes`), from each list kept. Its whole history is the Favourites' (#8).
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

import { sourceOfId, THEPORNDB_PREFIX, thePornDBUuidOf } from "../catalogue/scene-id.ts";
import { idsOf } from "../stash/criteria.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import type { Host, HostFetchRequest } from "../host.ts";
import type { ScenePage, StashScene } from "../stashdb/client.ts";
import { n } from "../numbers.ts";
import { sha256Hex } from "../playback/sha256.ts";
import { FIRST } from "../work/chooser.ts";
import { stopped, type Task, type TaskStep } from "../work/task.ts";
import { LAST_PAGE, LEAST_FETCH_MS, pause, PER_PAGE, REQUEST_GAP_MS, ThePornDBError, VIEWER_AHEAD_MS, type ThePornDB } from "./client.ts";
import { readThePornDBKey, thePornDBFor } from "./key.ts";
import { stashDbBeside } from "./gap-fill.ts";
import { mayBeStashDbs, stashDbKeyRemoved } from "./key-removed.ts";
import { refused } from "./refusals.ts";
import { keepThePornDBScenes } from "./keep.ts";
import { thePornDBTwinOf, twinVerdict, type StashDbList } from "./stashdb-lists.ts";
import { listsKept, type ThePornDBList } from "./jav-movies.ts";
import { rememberThePornDBNumbers, thePornDBListsFor, thePornDBSourceFor, TPDB_QUERY } from "./source.ts";

export const ASK_PREFIX = "theporndb/ask/";
/** A Studio's or Performer's newest Scenes fetched when a Viewer opens it: ten requests at the pace. */
export const ON_DEMAND_SCENES = 250;
/** An ask fetched is not fetched again for a day. */
export const ASK_AGAIN_MS = 24 * 60 * 60_000;
/** A fetched ask is forgotten after a week. */
export const FORGET_AFTER_MS = 7 * 24 * 60 * 60_000;
/** The longest search kept as asked. */
const MAX_TERM = 200;

export type Ask = { kind: "search"; term: string } | { kind: "studio" | "performer"; id: string };

interface AskRecord {
  v: 1;
  ask: Ask;
  askedAt: number;
  /** The pages of the list under way still to fetch, in order; absent until its first page said how many there are. */
  pages?: number[];
  /**
   * The lists still to fetch it from, the one under way first (`/scenes`, then `/jav` and
   * `/movies` when the Owner keeps those, `jav-movies.ts`); absent until the first step, which
   * reads the switches.
   */
  lists?: ThePornDBList[];
  /** Scenes kept for it so far. */
  kept?: number;
  /** When a Viewer's request last asked ThePornDB for it (`answerInRequest`), and up to which page. */
  triedAt?: number;
  triedNeed?: number;
  /** The pages of 25 a Viewer's request kept, from the first (a search's in ThePornDB's order, a Studio's or Performer's newest first). */
  fetched?: number;
  /** ThePornDB's count of the list (within its 10,000 cap), once a Viewer's request read a page of it. */
  total?: number;
  /** The Scenes kept from the `fetched` pages (a Studio's or Performer's: what of the list newest first is held whole). */
  covered?: number;
  /** A Studio's or Performer's first page was answered with what is held alone: later pages fetch nothing until it is asked again. */
  heldOnly?: true;
  /**
   * The Viewer's request fetching it now, until its time ends: another request for the same list
   * waits for its pages, asking it to reach `wantTo` Scenes too (`waitForFetch`).
   */
  fetching?: { by: string; until: number; wantTo?: number };
  doneAt?: number;
  /** Why it failed for good (ThePornDB answered it with an error that asking again would not change); done then. */
  failed?: string;
}

const keyOf = (ask: Ask) =>
  ask.kind === "search" ? `${ASK_PREFIX}search/${sha256Hex(ask.term.toLowerCase()).slice(0, 32)}` : `${ASK_PREFIX}${ask.kind}/${thePornDBUuidOf(ask.id)}`;

async function readAsk(host: Host, key: string): Promise<AskRecord | null> {
  try {
    const raw = await host.kv.get(key);
    const parsed = raw ? (JSON.parse(raw) as AskRecord) : null;
    return parsed?.v === 1 && parsed.ask ? parsed : null;
  } catch {
    return null;
  }
}

/** An ask as it is kept: a search's words trimmed, one space apart; null when it is no ask. */
function normalised(ask: Ask): Ask | null {
  if (ask.kind !== "search") return ask.id.toLowerCase().startsWith(THEPORNDB_PREFIX) ? ask : null;
  const term = ask.term.trim().replace(/\s+/g, " ");
  return term === "" || term.length > MAX_TERM ? null : { kind: "search", term };
}

/**
 * Leaves an ask for Background work: a search's words, or a ThePornDB Studio or Performer a Viewer
 * opened. Answers whether it was left; never throws, and never asks ThePornDB anything.
 */
export async function askThePornDB(host: Host, given: Ask, now = Date.now()): Promise<boolean> {
  try {
    const ask = normalised(given);
    if (!ask) return false;
    if (!(await readThePornDBKey(host))) return false;
    const key = keyOf(ask);
    const known = await readAsk(host, key);
    if (known && (known.doneAt === undefined || now - known.doneAt < ASK_AGAIN_MS)) return false;
    await host.kv.put(key, JSON.stringify({ v: 1, ask, askedAt: now } satisfies AskRecord));
    return true;
  } catch {
    return false;
  }
}

/** What asking for a Scene list's Scenes did within the Viewer's request. */
export interface FoundScenesAsked {
  /** Scenes were kept into the list: a page that ended it before may not end it now. */
  grew: boolean;
  /** The list is one ThePornDB Studio's or Performer's Scenes alone: ThePornDB's count of them, when known. */
  total: number | null;
}

/** StashFlow's GraphQL timeout: it gives up on an answer this long after sending the request. */
export const STASHFLOW_WAITS_MS = 15_000;
/** Ether's deadline for an adapter request, from when it took it: `X-Ether-Deadline` is that moment plus this. */
const ETHER_DEADLINE_MS = 30_000;
/** Kept back from StashFlow's 15 s: the rest of the answer, and its way back. */
const ANSWER_MARGIN_MS = 2_000;
/** Kept back from the answer's end for keeping the last page fetched (with StashDB's key, asking StashDB which it holds). */
export const KEEP_MS = 2_000;
/** How long one ThePornDB request a Viewer waits on may take. */
export const VIEWER_FETCH_MS = 4_000;
/** A Viewer's request that asked ThePornDB for pages is not repeated for the same pages this soon (the same words sent again, or another request still fetching them). */
export const TRY_AGAIN_MS = 10_000;

/**
 * When a Viewer's answer must be on its way: StashFlow's 15 s from when Ether took the request,
 * less a margin. Ether's deadline header (`X-Ether-Deadline`, RFC 3339) is 30 s after it took the
 * request, so time queued for a lane counts: on an adapter request Ether does not move the header
 * by a lane wait (only a resolve's, `wasm.go` `CallDetailed`). Its whole seconds put the moment up
 * to a second early, never late. Without the header, from `startedAt`.
 */
export function viewerAnswerBy(header: string | undefined, startedAt: number): number {
  const end = header ? Date.parse(header) : NaN;
  if (!Number.isFinite(end)) return startedAt + STASHFLOW_WAITS_MS - ANSWER_MARGIN_MS;
  const arrived = Math.min(startedAt, end - ETHER_DEADLINE_MS);
  return Math.min(end, arrived + STASHFLOW_WAITS_MS) - ANSWER_MARGIN_MS;
}

/**
 * A Scene list a Viewer asked for (FindScenes): its search's words, and the ThePornDB Studios and
 * Performers its criteria name. The ThePornDB pages the page asked reaches are asked of ThePornDB
 * at once, until `answerBy` (`viewerAnswerBy`), and what came is kept (`answerInRequest`); what could
 * not be is left for Background work (a search's on its first page only). Never throws.
 */
export async function askForFoundScenes(
  host: Host,
  filter: { q?: string | null; page?: number | null; per_page?: number | null },
  criteria: Record<string, unknown>,
  answerBy = viewerAnswerBy(undefined, Date.now()),
  now = Date.now(),
): Promise<FoundScenesAsked> {
  const q = typeof filter.q === "string" ? filter.q.trim() : "";
  const named = (key: "studios" | "performers") => idsOf(criteria[key]).filter((id) => sourceOfId(id) === "theporndb");
  const page = Math.max(1, filter.page ?? 1);
  const perPage = filter.per_page && filter.per_page > 0 ? filter.per_page : PER_PAGE;
  const asks: Ask[] = [
    ...(q !== "" ? [{ kind: "search", term: q } as const] : []),
    ...named("studios").map((id) => ({ kind: "studio", id }) as const),
    ...named("performers").map((id) => ({ kind: "performer", id }) as const),
  ];
  const sole = q === "" && asks.length === 1 && onlyCriterion(criteria) ? asks[0]! : null;
  const out: FoundScenesAsked = { grew: false, total: null };
  for (const ask of asks) {
    const answered = await answerInRequest(host, ask, { page, perPage }, answerBy, now);
    if (answered?.grew) out.grew = true;
    if (ask === sole && answered?.total !== undefined) out.total = answered.total;
    if (!answered && (page === 1 || ask.kind !== "search")) await askThePornDB(host, ask, now);
  }
  // A StashDB Studio's or Performer's list alone: its ThePornDB twin's, where ThePornDB clearly has
  // more. Counted as held: StashDB's Scenes and the extras kept, never ThePornDB's total.
  const stashList = q === "" && asks.length === 0 && onlyCriterion(criteria) ? soleStashDbList(criteria) : null;
  const twin = stashList ? await twinWorthFetching(host, stashList, answerBy, now) : null;
  if (twin) {
    const answered = await answerInRequest(host, twin, { page, perPage }, answerBy, now);
    if (answered?.grew) out.grew = true;
    if (!answered) await askThePornDB(host, twin, now);
  }
  return out;
}

/** The one StashDB Studio or Performer the criteria name (`onlyCriterion`), or null. */
function soleStashDbList(criteria: Record<string, unknown>): StashDbList | null {
  for (const key of ["studios", "performers"] as const) {
    const [id] = idsOf(criteria[key]);
    if (id && sourceOfId(id) === "stashdb") return { kind: key === "studios" ? "studio" : "performer", id };
  }
  return null;
}

/**
 * With both keys, a StashDB Studio's or Performer's ThePornDB twin as an ask, when ThePornDB clearly
 * has more of its Scenes (`stashdb-lists.ts`, `twinVerdict`: remembered a month, else asked within
 * this request, at its pace and by its deadline); null otherwise, or when it could not be asked.
 * Never throws.
 */
async function twinWorthFetching(host: Host, list: StashDbList, answerBy: number, now: number): Promise<Ask | null> {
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

/** Whether the criteria name nothing but one list of ids (`studios` or `performers`), as a Studio's or Performer's page asks. */
function onlyCriterion(criteria: Record<string, unknown>): boolean {
  const given = Object.entries(criteria).filter(([, v]) => v !== null && v !== undefined);
  if (given.length !== 1) return false;
  const [key, value] = given[0]!;
  const modifier = (value as { modifier?: unknown }).modifier;
  return (key === "studios" || key === "performers") && idsOf(value).length === 1 && (modifier === undefined || modifier === "INCLUDES" || modifier === "INCLUDES_ALL");
}

/** The page a Viewer asked for: its number and its size. */
interface PageAsked {
  page: number;
  perPage: number;
}

/** ThePornDB's pages of 25 that hold this many more Scenes. */
const pagesFor = (scenes: number) => Math.ceil(Math.max(0, scenes) / PER_PAGE);

/** The pages of 25 kept whole from the first, and the Scenes shown from them. */
function fetchedOf(record: AskRecord): { fetched: number; covered: number } {
  // A search Background work fetched holds its first page.
  const fetched = record.fetched ?? (record.ask.kind === "search" && record.doneAt !== undefined && !record.failed ? 1 : 0);
  return { fetched, covered: record.covered ?? fetched * PER_PAGE };
}

const lastPageOf = (record: AskRecord) => Math.min(LAST_PAGE, record.total === undefined ? LAST_PAGE : Math.max(1, Math.ceil(record.total / PER_PAGE)));

/** Whether ThePornDB's list is kept to its end (or its 10,000 cap). */
const endedOf = (record: AskRecord) => record.total !== undefined && fetchedOf(record).fetched >= lastPageOf(record);

/** Whether another Viewer's request is fetching this ask now (`AskRecord.fetching`). */
const fetchingByOther = (record: AskRecord, me: string) => record.fetching !== undefined && record.fetching.by !== me && record.fetching.until > Date.now();

/** How often a request waiting for another's pages reads the ask again. */
const FETCH_WAIT_STEP_MS = 200;

/** A token naming one request's claim, read back to tell it from another's (KV has no compare-and-set). */
const claimToken = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/**
 * Writes an ask's record changed from the one just read, so two of a Viewer's requests at once
 * (StashFlow's strip of 24 and grid of 30) each add to it: KV has no compare-and-set, and only a
 * write between this read and this write is lost.
 */
async function changeAsk(host: Host, key: string, fallback: AskRecord, change: (latest: AskRecord) => AskRecord): Promise<AskRecord> {
  const changed = change((await readAsk(host, key)) ?? fallback);
  await host.kv.put(key, JSON.stringify(changed));
  return changed;
}

/**
 * Waits, taking no turn of ThePornDB's pace, while another Viewer's request fetches this ask: it is
 * asked to reach `target` Scenes too (`fetching.wantTo`), and the ask is read again every
 * `FETCH_WAIT_STEP_MS` until its pages cover them, the list ends, that request is done or its time
 * is, or this one's is. Answers the ask as last read.
 */
async function waitForFetch(host: Host, key: string, base: AskRecord, target: number, answerBy: number): Promise<AskRecord> {
  let latest = await changeAsk(host, key, base, (l) => (l.fetching ? { ...l, fetching: { ...l.fetching, wantTo: Math.max(l.fetching.wantTo ?? 0, target) } } : l));
  while (latest.fetching && latest.fetching.until > Date.now() && fetchedOf(latest).covered < target && !endedOf(latest) && Date.now() + FETCH_WAIT_STEP_MS < answerBy) {
    await pause.idle(FETCH_WAIT_STEP_MS);
    latest = (await readAsk(host, key)) ?? latest;
  }
  return latest;
}

/**
 * Asks ThePornDB within a Viewer's request (the Owner's requirement of 2026-12-19), so every Scene
 * shown is held and opens and plays by its `tpdb-` id. A search in ThePornDB's order, a Studio's or
 * Performer's list newest first by release date: its pages of 25, each kept as it comes, until the
 * Scenes shown from them (`covered`: kept, or StashDB's in their place) reach the page asked's end,
 * the list ends, or the time does; so a page the keep left Scenes out of is followed by the next.
 * Answers what it did (`total`: ThePornDB's count of the list); null when it is no ask, no token
 * is saved, or the time is spent, and the caller leaves the ask for Background work. Never throws.
 *
 * **One request fetches a list at a time.** It claims the ask (`fetching`, read back) before
 * asking ThePornDB and writes each page kept as it goes; another request for the same list
 * meanwhile (StashFlow's strip of 24 and grid of 30, sent at once) asks it to reach its page too
 * and waits for those pages, taking no turn of the pace (`waitForFetch`), then answers from the
 * Catalogue, or fetches the rest itself when the first ended short and time is left. A request for
 * another list goes on at once. The pages kept and the count stay on the ask, so the same words or
 * page sent again ask nothing, and a page past ThePornDB's last is not asked; pages tried and not
 * got are tried again `TRY_AGAIN_MS` later. Each ThePornDB request goes ahead of Background work's
 * next (`getNow`, `VIEWER_AHEAD_MS`), else waits for its turn when it comes in time and no other
 * Viewer's request is waiting on the pace (`client.ts`); while ThePornDB cools down, or when it
 * fails or is slow, the Viewer gets what is held.
 *
 * **Held only:** a Studio's or Performer's first page that could not reach its end from ThePornDB,
 * with no other request fetching the list, answers with what is held, from wherever it came; its
 * later pages then fetch nothing (`heldOnly`), so no Scene newer than page 1's shows after it. The
 * mark goes when a later request's pages reach its page.
 */
async function answerInRequest(host: Host, given: Ask, asked: PageAsked, answerBy: number, now: number): Promise<{ grew: boolean; total?: number } | null> {
  try {
    const ask = normalised(given);
    const token = await readThePornDBKey(host);
    if (!ask || !token) return null;
    const key = keyOf(ask);
    const me = claimToken();
    const known = await readAsk(host, key);
    let base: AskRecord = known && (known.doneAt === undefined || now - known.doneAt < ASK_AGAIN_MS) ? known : { v: 1, ask, askedAt: now };
    const list = ask.kind !== "search";
    const first = list && asked.page === 1;
    const target = asked.page * asked.perPage;
    const keptBefore = base.kept ?? 0;
    const answered = (record: AskRecord) => ({ grew: (record.kept ?? 0) > keptBefore, ...(record.total === undefined || record.heldOnly ? {} : { total: record.total }) });
    if (list && asked.page > 1 && base.heldOnly && !fetchingByOther(base, me)) return answered(base);
    // Another request is fetching this list: its pages are waited for, taking no turn.
    if (fetchingByOther(base, me)) base = await waitForFetch(host, key, base, target, answerBy);
    const { fetched, covered } = fetchedOf(base);
    const want = Math.min(fetched + pagesFor(target - covered), lastPageOf(base));
    if (want <= fetched) return answered(first || base.heldOnly ? await changeAsk(host, key, base, (latest) => withoutHeldOnly(latest)) : base);
    if (fetchingByOther(base, me)) return answered(base);
    if (base.triedAt !== undefined && now - base.triedAt < TRY_AGAIN_MS && (base.triedNeed ?? 0) >= want) return answered(base);
    const fetchUntil = answerBy - KEEP_MS;
    if (fetchUntil - Date.now() < LEAST_FETCH_MS) {
      // A first page that cannot reach ThePornDB is answered with what is held: the list stays so.
      if (first) await changeAsk(host, key, base, (latest) => (fetchingByOther(latest, me) ? latest : { ...latest, heldOnly: true }));
      return null;
    }
    // Claimed before ThePornDB is asked, and read back: another request's claim written at the
    // same moment wins, and this one waits for its pages instead.
    await changeAsk(host, key, base, (latest) =>
      fetchingByOther(latest, me) ? latest : { ...(first ? withoutHeldOnly(latest) : latest), triedAt: now, triedNeed: Math.max(want, latest.triedNeed ?? 0), fetching: { by: me, until: answerBy, wantTo: target } },
    );
    const claimed = (await readAsk(host, key)) ?? base;
    if (claimed.fetching?.by !== me) return answered(await waitForFetch(host, key, claimed, target, answerBy));
    const got = await fetchAndKeep(host, thePornDBFor(host, token), ask, { from: fetched, want, target, covered }, fetchUntil, answerBy, now, {
      claim: (upTo) => changeAsk(host, key, base, (latest) => ({ ...latest, triedNeed: Math.max(upTo, latest.triedNeed ?? 0) })),
      wanted: async () => (await readAsk(host, key))?.fetching?.wantTo ?? 0,
      kept: (page, shown, written, total) =>
        changeAsk(host, key, base, (latest) => {
          const out: AskRecord = { ...latest, kept: (latest.kept ?? 0) + written, ...(total === undefined ? {} : { total }) };
          const at = fetchedOf(latest);
          // Pages follow on from the ones kept; one kept already is not counted twice.
          if (at.fetched === page - 1) Object.assign(out, { fetched: page, covered: at.covered + shown });
          return out;
        }),
    });
    await rememberThePornDBNumbers(host, got.numbers);
    const done = await changeAsk(host, key, base, (latest) => {
      const out: AskRecord = { ...latest };
      if (out.fetching?.by === me) delete out.fetching;
      const reached = fetchedOf(out).fetched >= got.want || endedOf(out);
      // A first page that could not reach its end: the list stays as held, unless another request is fetching it.
      if (first && !reached && !fetchingByOther(out, me)) out.heldOnly = true;
      else if (reached) delete out.heldOnly;
      return out;
    });
    // A search's `/scenes` is fetched; its JAV titles and movies, when kept, are Background work's.
    if (!list && got.pages > fetched && done.doneAt === undefined && done.lists === undefined) {
      const lists = (await listsKept(host)).filter((l) => l !== "scenes");
      await changeAsk(host, key, done, (latest) => (lists.length === 0 ? { ...latest, doneAt: now } : { ...latest, lists }));
    }
    return answered(done);
  } catch {
    return null;
  }
}

const withoutHeldOnly = (record: AskRecord): AskRecord => {
  const out = { ...record };
  delete out.heldOnly;
  return out;
};

/**
 * ThePornDB as a Viewer's request asks it, the one pace rule for every Viewer's request (a search,
 * a Scene list, the Studios, Performers and Tags tabs, `stash/theporndb-directory.ts`): each
 * request goes at once when the turns are at most `VIEWER_AHEAD_MS` ahead, else takes a later turn
 * and waits for it when it comes in time and no other Viewer's request is waiting on the pace
 * (`client.ts`, `VIEWER_WAIT_KEY`; each turn read back), each `VIEWER_FETCH_MS` at most, none sent
 * with less than `LEAST_FETCH_MS` left before `until`.
 */
export function viewerThePornDB(tpdb: ThePornDB, until: number): ThePornDB {
  const get = <T>(path: string, query?: Record<string, string | number>): Promise<T | null> => {
    if (until - Date.now() < LEAST_FETCH_MS) return Promise.reject(new ThePornDBError("unreachable", "The Viewer's time for ThePornDB ran out"));
    return tpdb.getNow<T>(path, query, { aheadMs: VIEWER_AHEAD_MS, deadline: until, timeoutMs: VIEWER_FETCH_MS });
  };
  return { ...tpdb, get, getNow: get };
}

/** Where a Viewer's request starts fetching an ask, and what it wants. */
interface Reach {
  /** The pages kept already. */
  from: number;
  /** The pages it means to have fetched; more when the keep leaves Scenes out, or another request waits for a later page. */
  want: number;
  /** The Scenes the page asked ends at, and those shown from the `from` pages. */
  target: number;
  covered: number;
}

/** What the fetch tells the ask as it goes. */
interface FetchHooks {
  /** More pages are about to be fetched, up to this one. */
  claim(upTo: number): Promise<unknown>;
  /** The Scenes a request waiting for this one's pages wants reached (`fetching.wantTo`). */
  wanted(): Promise<number>;
  /** A page was kept whole: its Scenes shown and written, and ThePornDB's count of the list. */
  kept(page: number, shown: number, written: number, total: number | undefined): Promise<unknown>;
}

/** What a Viewer's request fetched and kept. */
interface Fetched {
  /** The last page kept whole, in order after `from`, and the pages it meant to reach in the end. */
  pages: number;
  want: number;
  /** The site and Performer numbers the Scenes fetched name (`rememberThePornDBNumbers`). */
  numbers: [string, number][];
}

/**
 * ThePornDB's pages of an ask after `from` (a search's on `/scenes`, a Studio's or Performer's
 * newest first), each kept as it comes and told to the ask (`hooks.kept`), in order, until the
 * Scenes shown reach the target (its own page's end, or a later one another request waits for;
 * a page the keep left Scenes out of is followed by the next, claimed first), a page fails or is
 * not kept whole, the time runs out, or the list ends.
 */
async function fetchAndKeep(host: Host, tpdb: ThePornDB, ask: Ask, reach: Reach, fetchUntil: number, answerBy: number, now: number, hooks: FetchHooks): Promise<Fetched> {
  const lists = thePornDBListsFor(host, viewerThePornDB(tpdb, fetchUntil));
  const out: Fetched = { pages: reach.from, want: reach.want, numbers: [] };
  let shown = 0;
  try {
    let query: Record<string, string | number>;
    if (ask.kind === "search") query = { q: ask.term };
    else {
      const number = await lists.numberOf(ask.kind === "studio" ? "sites" : "performers", ask.id);
      if (number === null) {
        // No such Studio or Performer on ThePornDB: its list is empty.
        await hooks.kept(reach.from + 1, 0, 0, 0);
        return { ...out, pages: reach.from + 1 };
      }
      query = { ...(ask.kind === "studio" ? TPDB_QUERY.site(number) : TPDB_QUERY.performer(number)), ...TPDB_QUERY.newestReleased };
    }
    while (out.pages < out.want) {
      const got = await lists.scenes(query, out.pages + 1, PER_PAGE);
      out.numbers.push(...got.numbers);
      const kept = await keepInRequest(host, got.scenes, now, answerBy);
      if (!kept.whole) break;
      out.pages++;
      shown += kept.shown;
      await hooks.kept(out.pages, kept.shown, kept.written, got.count);
      if (got.scenes.length < PER_PAGE) break;
      const target = Math.max(reach.target, await hooks.wanted());
      const last = Math.min(LAST_PAGE, Math.max(1, Math.ceil(got.count / PER_PAGE)));
      if (out.pages === out.want && reach.covered + shown < target && out.pages < last) {
        out.want = Math.min(last, out.pages + pagesFor(target - reach.covered - shown));
        await hooks.claim(out.want);
      }
    }
  } catch {
    // Paced, cooling down, slow or failing: what came is kept, the rest asked again later.
  }
  return out;
}

/**
 * Keeps a page a Viewer's request fetched, as Background work would (`keepFetched`), StashDB's Scene
 * shown in place of one StashDB holds. With StashDB's key, each Studio's Scenes are kept in turn,
 * every StashDB request ending by `until` (`boundedBy`); `whole` false when some could not be.
 */
async function keepInRequest(host: Host, scenes: StashScene[], now: number, until: number): Promise<{ written: number; shown: number; whole: boolean }> {
  const out = { written: 0, shown: 0, whole: true };
  if (!(await stashDbBeside(host))) {
    const kept = await keepFetched(host, scenes, now);
    return { written: kept.written.length, shown: kept.written.length + kept.inPlace, whole: true };
  }
  const bounded = boundedBy(host, until);
  const byStudio = new Map<string, StashScene[]>();
  for (const s of scenes) byStudio.set(s.studio?.id ?? "", [...(byStudio.get(s.studio?.id ?? "") ?? []), s]);
  for (const group of byStudio.values()) {
    try {
      if (Date.now() >= until) throw new Error("The Viewer's time ran out");
      const kept = await keepFetched(bounded, group, now);
      out.written += kept.written.length;
      out.shown += kept.written.length + kept.inPlace;
    } catch {
      // StashDB slow or failing: the rest are Background work's.
      return { ...out, whole: false };
    }
  }
  return out;
}

/**
 * The host with every HTTP request ending by `until` (a StashDB request of a Viewer's keep): none
 * sent once it has passed, and each given at most the time left.
 */
function boundedBy(host: Host, until: number): Host {
  const http = host.http;
  const bound = (request: HostFetchRequest): HostFetchRequest => {
    const left = until - Date.now();
    if (left < 1) throw new Error("The Viewer's time ran out");
    return { ...request, timeoutMs: Math.min(request.timeoutMs ?? left, left) };
  };
  const view = Object.create(host) as Host;
  Object.defineProperty(view, "http", {
    value: { ...http, fetch: (r: HostFetchRequest) => http.fetch(bound(r)), fetchMany: (rs: HostFetchRequest[], o?: { concurrency?: number }) => http.fetchMany(rs.map(bound), o) },
  });
  return view;
}

/** Keeps fetched Scenes, StashDB's in place of those it holds; with StashDB's key removed, only those of a Studio StashDB was found not to hold (`key-removed.ts`). */
async function keepFetched(host: Host, scenes: StashScene[], now: number) {
  const fits = (await stashDbKeyRemoved(host)) ? await mayBeStashDbs(host, scenes) : new Set<string>();
  return keepThePornDBScenes(host, fits.size > 0 ? scenes.filter((s) => !fits.has(s.id)) : scenes, now, { inPlace: true });
}

/** The asks not fetched yet, oldest first, with their keys; fetched ones past a week are forgotten. */
async function openAsks(host: Host, now: number): Promise<{ key: string; record: AskRecord }[]> {
  const out: { key: string; record: AskRecord }[] = [];
  let keys: string[];
  try {
    keys = await host.kv.list(ASK_PREFIX);
  } catch {
    return [];
  }
  for (const key of keys) {
    const record = await readAsk(host, key);
    if (!record || (record.doneAt !== undefined && now - record.doneAt > FORGET_AFTER_MS)) await Promise.resolve(host.kv.delete(key)).catch(() => undefined);
    else if (record.doneAt === undefined) out.push({ key, record });
  }
  return out.sort((a, b) => a.record.askedAt - b.record.askedAt);
}

const count = (k: number, one: string) => `${n(k)} ${one}${k === 1 ? "" : "s"}`;

const what = (ask: Ask) => (ask.kind === "search" ? `the search “${ask.term}”` : ask.kind === "studio" ? "a Studio a Viewer opened" : "a Performer a Viewer opened");

/** One page of an ask, from the source over the list under way (`/scenes`, `/jav`, `/movies`). */
function pageOf(source: CatalogueSource, ask: Ask, page: number): Promise<ScenePage> {
  if (ask.kind === "search") return source.search(ask.term, PER_PAGE).then((scenes) => ({ count: 0, scenes }));
  return ask.kind === "studio" ? source.studioScenes(ask.id, page, PER_PAGE) : source.performerScenes(ask.id, page, PER_PAGE);
}

/**
 * One request's worth of an ask: the Scenes it fetched, the pages of its list still to fetch,
 * and the lists still to fetch (none: done). A search is one page a list; a Studio's or
 * Performer's list its newest `ON_DEMAND_SCENES`.
 */
async function fetchOnce(sourceOf: (list: ThePornDBList) => CatalogueSource, record: AskRecord, kept: ThePornDBList[]) {
  const { ask } = record;
  const todo = record.lists ?? kept;
  const [list = "scenes", ...later] = todo;
  const source = sourceOf(list);
  let scenes;
  let pages: number[] = [];
  if (record.pages === undefined) {
    const first = await pageOf(source, ask, 1);
    scenes = first.scenes;
    if (ask.kind !== "search") {
      for (let p = Math.ceil(first.count / PER_PAGE); p > 1 && (pages.length + 1) * PER_PAGE < ON_DEMAND_SCENES; p--) pages.push(p);
    }
  } else {
    const [page, ...rest] = record.pages;
    scenes = page === undefined ? [] : (await pageOf(source, ask, page)).scenes;
    pages = rest;
  }
  return pages.length > 0 ? { scenes, pages, lists: todo } : { scenes, pages: undefined, lists: later };
}

/** One step of the on-demand fetches: one ask's next request, its Scenes kept. */
export async function thePornDBStep(host: Host, now: number): Promise<TaskStep> {
  const key = await readThePornDBKey(host);
  const asks = await openAsks(host, now);
  const head = asks[0];
  if (!key || !head) return { done: true, progress: "Nothing asked of ThePornDB." };
  const tpdb = thePornDBFor(host, key);
  let fetched;
  try {
    fetched = await fetchOnce((list) => thePornDBSourceFor(host, tpdb, { list }), head.record, await listsKept(host));
  } catch (caught) {
    const later = refused(caught, `Fetching ${what(head.record.ask)} from ThePornDB`);
    if (later) return later;
    // An answer asking again would not change (a 4xx, a body it cannot read): this ask fails, the queue goes on.
    if (caught instanceof ThePornDBError && caught.failure === "bad_response") return failAsk(host, head, asks.length, caught.message, now);
    throw caught;
  }
  let kept;
  try {
    kept = await keepFetched(host, fetched.scenes, now);
  } catch (caught) {
    // StashDB could not say which of them it holds: nothing kept, asked again later.
    const later = refused(caught, `Fetching ${what(head.record.ask)} from ThePornDB`);
    if (later) return later;
    throw caught;
  }
  const record: AskRecord = { ...head.record, pages: fetched.pages, lists: fetched.lists, kept: (head.record.kept ?? 0) + kept.written.length };
  if (fetched.pages === undefined) delete record.pages;
  if (fetched.lists.length === 0) record.doneAt = now;
  await host.kv.put(head.key, JSON.stringify(record));
  const left = asks.length - (record.doneAt === undefined ? 0 : 1);
  if (left === 0) return { done: true, progress: `Kept ${count(record.kept ?? 0, "Scene")} from ThePornDB for ${what(record.ask)}.` };
  return { done: false, progress: `Kept ${count(record.kept ?? 0, "Scene")} from ThePornDB for ${what(record.ask)}; ${count(left, "ask")} to fetch.`, continueInMs: REQUEST_GAP_MS };
}

/** An ask that failed for good: noted as done with the reason, logged, and the queue goes on. */
async function failAsk(host: Host, head: { key: string; record: AskRecord }, open: number, why: string, now: number): Promise<TaskStep> {
  const record: AskRecord = { ...head.record, doneAt: now, failed: why.slice(0, 200) };
  delete record.pages;
  delete record.lists;
  await host.kv.put(head.key, JSON.stringify(record));
  const said = `Fetching ${what(record.ask)} from ThePornDB failed: ${record.failed}`;
  host.log?.(`theporndb-on-demand: ${said}`);
  const left = open - 1;
  if (left === 0) return { done: true, progress: `${said}.` };
  return { done: false, progress: `${said}; ${count(left, "ask")} to fetch.`, continueInMs: REQUEST_GAP_MS };
}

async function thePornDBWanted(host: Host, now: number) {
  if (!(await readThePornDBKey(host))) return null;
  return (await openAsks(host, now)).length > 0 ? FIRST : null;
}

/** The on-demand fetches as a task of Background work: level 1, as a Scene a Viewer opened. */
export const thePornDBTask: Task = {
  id: "theporndb-on-demand",
  name: "What Viewers look up on ThePornDB",
  sources: ["theporndb"],
  periodMs: 15 * 60_000,
  wanted: thePornDBWanted,
  step: (host, now) => thePornDBStep(host, now).catch(stopped("Fetching from ThePornDB")),
  // Nothing to run without an ask: a Viewer's search or opened page leaves one.
  runNow: async (host, now) => (await thePornDBWanted(host, now)) !== null,
};
