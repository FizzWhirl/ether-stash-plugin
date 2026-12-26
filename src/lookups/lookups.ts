// Lookups (ADR-0009, spec "Lookups: one module, two adapters"): a Viewer's search in StashFlow, or a
// Studio, Performer or Tag they open, has a Catalogue source's Scenes fetched and kept within their
// own request, so a Scene nobody imported yet can be found, opened and played. What is the same for
// every source is here; what differs is its adapter (`LookupAdapter`): its list pages (a search, a
// Studio's, a Performer's, a Tag's, newest first, with the source's total), its page size, its pace
// within a request and its keep. StashDB's is `stashdb/lookups.ts`, ThePornDB's `theporndb/on-demand.ts`;
// a FindScenes asks both, StashDB first (`found-scenes.ts`).
//
// **Within the Viewer's own request** (the Owner's requirement of 2026-12-19, "No one will search
// again"): a search, and a Studio's, Performer's or Tag's Scene list, ask the source at once for
// the pages the page asked reaches and not kept yet (`answerInRequest`): newest first by release date,
// a search too where the source can (`AskRecord.dated`), so a Viewer scrolling finds each next page. What
// comes is kept before the answer is read from the Catalogue, so every Scene shown is held and
// opens, shows its picture and plays. A Tag is asked only on its own page (the one Tag alone). A
// Studio's, Performer's or Tag's list alone counts the
// source's Scenes of them (`total`), and a page that ended it before it grew is read again
// (`listsGrew`, `stash/paging.ts`).
//
// - **The time:** StashFlow gives up on a GraphQL request 15 s after sending it
//   (`graphqlRequestTimeout`), Ether 30 s after taking it. Ether's `X-Ether-Deadline` says when it
//   took it, so time queued for a lane counts (`viewerAnswerBy`): the answer is due 13 s from then,
//   the source asked until 2 s before that (`KEEP_MS`). Each request of the source, and of StashDB
//   by a keep, ends by the answer's time (the adapter's pace, `boundedBy`). An ask beside another
//   source's list ends `BESIDE_EARLIER_MS` sooner when what is held fills the page.
// - **In order, the page full:** pages are fetched and kept one by one until the Scenes shown from
//   them (`covered`: kept, or StashDB's Scene in place of one StashDB holds) reach the page's end,
//   so a page the keep left Scenes out of is followed by the next.
// - **Newest first, a frontier for each source:** the release day down to which its Scenes of a search, or of a Studio's,
//   Performer's or Tag's list, are held without a gap (`frontierOf`), none once the list ends. A source is read
//   on only until the page asked is full of Scenes released since its frontier, whichever source they are of
//   (`Held.days`); a page past the first shows none released before the least far frontier
//   (`FoundScenesAsked.frontier`, `stash/scroll.ts`). Counting the source's own Scenes alone read six pages of
//   ThePornDB for one of StashFlow's, 13 to 16 s on live (2026-12-24, #149). A source that refuses, or gets nowhere,
//   leaves the scroll (`Held.out`): it is asked only once the others have no more for the page.
// - **One request fetches a list:** it claims the ask (`fetching`, read back) and writes each page
//   kept as it goes; another request for the same list meanwhile (StashFlow sends a Studio's strip
//   of 24 and its grid of 30 at once) asks it to reach its page too and waits for those pages,
//   taking no turn of the pace (`waitForFetch`), then answers from the Catalogue. A request for
//   another list goes on at once. Each waiting request holds its own lane, as any request does
//   until it answers; only the fetching one spends the source's requests.
// - **Asked once:** the pages kept and the source's count are kept on the ask (`changeAsk`: each
//   change from a fresh read), so the same words or page sent again (a sort changed, StashFlow
//   re-reading) ask nothing for a day (less when the Owner lets more in meanwhile, `widened.ts`), a page past the source's last asks nothing, and pages tried
//   and not got (`triedAt`, `triedNeed`) are tried again by a request `TRY_AGAIN_MS` after that answer, a later page of a
//   list newest first at once.
// - **A page kept in part** (StashDB asked about some of its Scenes alone, `theporndb/gap-fill.ts`)
//   says which are settled (`underWay`): the others are listed nowhere, and the next request, or
//   Background work, asks about those only. A Scene whose Performers alone are still to be asked
//   about is kept, listed and counted; Background work pairs them after the list (`unpaired`). A search is done once the pages asked for are kept whole.
// - **A large request that hangs** ends after `LARGE_ASK_MS`, so that a smaller one still fits the answer, and the smaller size is
//   used for a day (`SMALLER_KEY`).
// - **Background work** takes the list a Viewer scrolls now first (`byTurn`).
// - **Falling back:** paced, cooling down, out of time, failing, or StashDB not answering: the
//   Viewer gets what is held, nothing errors, and the ask is left for Background work
//   (`leaveForBackground`, each adapter's task stepping `openAsks`); their next look or page tries
//   again.
//
// One key per ask (`lookups/ask/<source>/<kind>/<id or the search's hash>`), written by any adapter
// call on any instance; at most `MAX_ASKS`, a fetched ask forgotten after a week, and past the cap
// the oldest done ask first (`openAsks`).

import { isKeyed, kvRecords } from "../kv-records.ts";
import { idsOf } from "../stash/criteria.ts";
import type { Host, HostFetchManyResult, HostFetchRequest } from "../host.ts";
import { sha256Hex } from "../playback/sha256.ts";
import { takingAlong, type Asking } from "../http-many.ts";
import { count } from "../numbers.ts";
import type { ScenePage, SearchedScene, StashDB, StashScene } from "../stashdb/client.ts";
import type { TaskStep } from "../work/task.ts";
import { LEAST_FETCH_MS, pause } from "./wait.ts";
import { widenedAt } from "./widened.ts";

export const ASK_PREFIX = "lookups/ask/";
/** What StashDB finds for a search, beside its ask (`stashdb/found.ts`). */
export const FOUND_PREFIX = "lookups/found/";
/** Asks kept at most, every source's together: past it the oldest done ask is forgotten first. */
export const MAX_ASKS = 1_000;
/** An ask fetched is not fetched again for a day. */
export const ASK_AGAIN_MS = 24 * 60 * 60_000;
/** A fetched ask is forgotten after a week. */
export const FORGET_AFTER_MS = 7 * 24 * 60 * 60_000;
/** Pages of a search in a row without a Scene that answers its words, after which no more are asked for: what does can lie past a page that has none. */
const DRY_PAGES = 3;
/** The longest search kept as asked. */
const MAX_TERM = 200;

export type Ask = { kind: "search"; term: string; within?: SearchWithin } | { kind: ListKind; id: string };

/** What of a filtered search's filter its source's Scenes are looked up by too (`LookupAdapter.within`): with this Tag, or longer than this (seconds). */
export interface SearchWithin {
  tag?: string;
  longerThan?: number;
}

/** A filter's Tag that every Scene must have, when the source `knows` it, and its least length; undefined for neither. */
export function searchWithin(criteria: Record<string, unknown>, knows: (tag: string) => boolean): SearchWithin | undefined {
  const { modifier = "INCLUDES" } = (criteria.tags ?? {}) as { modifier?: string };
  const ids = idsOf(criteria.tags);
  const tag = modifier === "INCLUDES_ALL" || (modifier === "INCLUDES" && ids.length === 1) ? ids.find(knows) : undefined;
  const length = (criteria.duration ?? {}) as { value?: unknown; modifier?: string };
  const longerThan = length.modifier === "GREATER_THAN" && typeof length.value === "number" ? length.value : undefined;
  if (tag === undefined && longerThan === undefined) return undefined;
  return { ...(tag !== undefined ? { tag } : {}), ...(longerThan !== undefined ? { longerThan } : {}) };
}

/**
 * A Studio's, Performer's or Tag's newest Scenes Background work fetches for a Viewer who could not
 * wait, every source alike, in whole pages of its own: ThePornDB's 10 of 25 (ten requests at its
 * pace), StashDB's 3 of 100. Its whole history is the Favourites' (`theporndb/history.ts`,
 * `stashdb/history.ts`).
 */
export const BACKGROUND_SCENES = 250;

/** What a lookup task's progress calls an ask. */
export const askNamed = (ask: Ask): string => (ask.kind === "search" ? `the search “${ask.term}”` : `a ${{ studio: "Studio", performer: "Performer", tag: "Tag" }[ask.kind]} a Viewer opened`);

/** A lookup task's step once its ask is written: what the ask kept from `source`, and how many asks are left. */
export function askStepEnd(source: string, record: AskRecord, left: number, continueInMs?: number): TaskStep {
  const said = `Kept ${count(record.kept ?? 0, "Scene")} from ${source} for ${askNamed(record.ask)}`;
  if (left === 0) return { done: true, progress: `${said}.` };
  return { done: false, progress: `${said}; ${count(left, "lookup")} left.`, ...(continueInMs !== undefined ? { continueInMs } : {}) };
}
/** A list of one Studio's, Performer's or Tag's Scenes. */
export type ListKind = "studio" | "performer" | "tag";

export interface AskRecord {
  v: 1;
  ask: Ask;
  askedAt: number;
  /** Background work: it is asked beside this list of another source's, and whether the source has more for it is still to be judged. */
  beside?: { kind: ListKind; id: string };
  /** Background work: the pages of the list under way still to fetch, in order; absent until its first page said how many there are. */
  pages?: number[];
  /** Background work: the source's lists still to fetch it from, the one under way first (the adapter's); absent until its first step. */
  lists?: string[];
  /** Scenes kept for it so far. */
  kept?: number;
  /** When a Viewer's request last asked the source for it (`answerInRequest`), and up to which page. */
  triedAt?: number;
  triedNeed?: number;
  /** How far down the list the page last tried for ends: a later page is tried for at once, as the first may have had no time left for this source. */
  triedTo?: number;
  /** The pages a Viewer's request kept, from the first (a search's in the source's order, a Studio's or Performer's newest first). */
  fetched?: number;
  /** The source's count of the list (within its cap), once a Viewer's request read a page of it. */
  total?: number;
  /** A list newest first: the release day (YYYY-MM-DD) down to which every Scene of the `fetched` pages is settled (`frontierOn`). */
  through?: string;
  /**
   * The page after `fetched`, read and not kept whole: StashDB could not be asked in time whether it
   * holds the rest, or the Viewer's page was full without them. The Scenes of it settled (kept, or left out for good),
   * so whoever goes on with it, a later request or Background work, asks only about the others; and
   * those shown so far, by the id shown, so one that two of them kept counts once (`withPage`).
   * `through`: as the record's, with what of this page is settled. `fullTo`: the Viewer's page ending at this many Scenes was full without the others; it is asked for again
   * once it is not (`answerInRequest`).
   */
  underWay?: { page: number; settled: string[]; shown: string[]; through?: string; fullTo?: number };
  /**
   * Scenes Background work keeps once more, the ask done or not (`isOpen`), by the page each is on,
   * and how often it has tried: those kept whose Performers StashDB could not be asked about, and
   * those a search's request left because they do not answer its words (`PageKept.later`).
   */
  unpaired?: UnpairedPage[];
  /** When Background work last could not go on with it as StashDB failed: the asks since then come first. */
  putOffAt?: number;
  /** The Scenes kept from the `fetched` pages (a Studio's or Performer's: what of the list newest first is held whole). */
  covered?: number;
  /** A search's: the Scenes of the `fetched` pages that do not answer its words, which `covered` leaves out. */
  passed?: number;
  /**
   * A search's: how far down the list was asked for and is settled, whatever `covered` says: its pages reach
   * there with `passed`, so asking again asks the source nothing, though the page is not full.
   */
  settledTo?: number;
  /** A search's last pages in a row that held no Scene that answers its words: after `DRY_PAGES` none is asked for, as those after them are further from the words. */
  dry?: number;
  /** A search of a source that answers best first (`LookupAdapter.bestFirst`), read by release date instead: its pages are known down to a day as any list's. */
  dated?: true;
  /** When a Viewer's request last asked for a page of it: the list scrolled now is Background work's first (`openAsks`). */
  wantedAt?: number;
  /**
   * The Viewer's request fetching it now, until its time ends: another request for the same list
   * waits for its pages, asking it to reach `wantTo` Scenes too (`waitForFetch`).
   */
  fetching?: { by: string; until: number; wantTo?: number };
  doneAt?: number;
  /** Why it failed for good (the source answered it with an error that asking again would not change); done then. */
  failed?: string;
}

/** The Scenes of a page still to be kept once more (`AskRecord.unpaired`). */
export interface UnpairedPage {
  page: number;
  ids: string[];
  tries: number;
  /** They are no longer on that page of the source's list: each is asked for by its id. */
  moved?: true;
}

/** Whether Background work has something to do for the ask. */
export const isOpen = (record: AskRecord): boolean => record.doneAt === undefined || (record.unpaired?.length ?? 0) > 0;

/** A page of a list as a Viewer's request read and kept it. */
export interface PageKept {
  /** The source's count of the list (within its cap). */
  count: number;
  /** The Scenes on the page as the source gave it. */
  scenes: number;
  /** `frontierOn` it. */
  through?: string;
  /** The ids of the Scenes written to the Catalogue, and of those shown from the page (written, or held in their place). */
  written: string[];
  shown: string[];
  /** False when some could not be kept in time, or were not needed yet: the page is not counted, and the fetch stops. */
  whole: boolean;
  /** The Scenes kept whose Performers could not be asked about (`AskRecord.unpaired`), by id. */
  unpaired?: string[];
  /** The Scenes of a search's page that do not answer its words, by id: not kept in the request, for Background work to keep. */
  later?: string[];
  /** How many Scenes of a search's page do not answer its words (`AskRecord.passed`). */
  passed?: number;
  /** No Scene of a search's page answers its words (`AskRecord.dry`). */
  dry?: true;
  /** `AskRecord.dated`: said by the first page, true too while it is still to be asked for by date. */
  dated?: boolean;
  /** The Scenes settled now of a page not whole (`AskRecord.underWay`), by id; and what stopped the rest. */
  settled?: string[];
  /** The pages after it, kept with it (`LookupReader.page`). */
  next?: PageKept[];
  /** Not whole as the Viewer's page, ending at this many Scenes, was full without the rest (`AskRecord.underWay`). */
  fullTo?: number;
  failure?: unknown;
}

/**
 * How far down its list, newest first, a page's Scenes are settled: the release day of the last of them with one, or
 * of the first not `settled`. Older Scenes may still be missing, and others of that very day.
 */
export function frontierOn(scenes: Pick<StashScene, "id" | "release_date">[], settled?: ReadonlySet<string>): { through?: string } {
  const open = settled ? scenes.findIndex((s) => !settled.has(s.id)) : -1;
  const through = (open >= 0 ? scenes.slice(0, open + 1) : scenes).flatMap((s) => s.release_date ?? []).at(-1);
  return through ? { through } : {};
}

/** The Viewer's page a request fills. */
export interface ViewersPage {
  /** The Scenes down the list it ends at. */
  to: number;
  /** How many the source's pages kept so far leave of it, however many are held from elsewhere: written at least. */
  need: number;
  /** How many it is short of with this many written: by what the Catalogue lists, or of a list newest first by the source's own order. */
  short(written: number): Promise<number>;
}

/** Of a list newest first, how many Scenes a Viewer's page lacks of those held that were released since a day (`AskRecord.through`); none given, all of it. `again`: as held now, after what was written since. */
export type Lacks = (through?: string, again?: boolean) => Promise<number>;

/** One ask's list as a Viewer's request reads it, until `fetchUntil`. */
export interface LookupReader {
  /**
   * The list's page `n` (of the adapter's `perPage`), kept, but for its Scenes `settled` before. Of a
   * search's, once the Viewer's page is full the rest may be left for later (`PageKept.fullTo`). Those of a list newest
   * first the Viewer's page surely `lacks` too may be read and kept with it (`PageKept.next`). Throws when the source
   * cannot answer in time.
   */
  page(n: number, settled?: ReadonlySet<string>, viewers?: ViewersPage, lacks?: Lacks): Promise<PageKept>;
  /** After the request's pages: what the adapter keeps of what it read. */
  finish(): Promise<void>;
}

/** A source as a Viewer's request asks it (its key read). */
export interface LookupConnection {
  /** `checks`: the answer's (`LookupAdapter.checksAnAnswer`), counted down as they are sent. `key`, `askedAt`, `dated`: the ask's. `words`: a search's. `ahead`: its first page, asked for already. */
  reader(ask: Ask, given: { key: string; askedAt: number; dated?: true; fetchUntil: number; answerBy: number; now: number; checks: RequestsLeft; words?: SearchWords; ahead?: Promise<SearchAhead> }): LookupReader;
  /** A search's lists Background work still fetches after the request kept its first page; none: the ask is done. */
  laterLists?(): Promise<string[]>;
}

/** The requests that may still be sent, shared by whoever sends them (`boundedBy`). */
export interface RequestsLeft extends Asking {
  left: number;
  /** One sent now is waited for until then, or `SLOW_ASK_MS`, whichever is later: a search given longer does not spend it on a source that hangs. */
  patientTo?: number;
}

/** A search's first page as its source answered it, and the numbers its Scenes name (`ThePornDBPage`). */
export interface SearchAhead extends ScenePage {
  numbers: [string, number][];
}

/** What differs between sources (ADR-0009): StashDB's is `stashdb/lookups.ts`, ThePornDB's `theporndb/on-demand.ts`. */
export interface LookupAdapter {
  /** The source's name in its asks' keys. */
  source: string;
  /** Scenes a page of the source's lists. */
  perPage: number;
  /** The last page the source answers (its result cap). */
  lastPage: number;
  /** Whether a Studio's, Performer's or Tag's id is the source's. */
  owns(id: string): boolean;
  /** Whether a Tag's id can be asked of the source when not its own (ThePornDB's: a StashDB Tag it pairs with, `besideList`); default `owns`. */
  asksTag?(id: string): boolean;
  /** A Studio's, Performer's or Tag's id as its ask's key names it. */
  keyId(id: string): string;
  /** The lists a search reads beside the source's Scenes, as the Owner has them switched on (ThePornDB's JAV titles and movies). */
  searchLists?(host: Host): Promise<string[]>;
  /** Its count of a search is known, though it holds Scenes that are not kept. */
  countsSearch?: true;
  /** It answers a search best first (but for `AskRecord.dated`): how many of its pages an answer reads, as where the next Scene stands by date nothing says. */
  bestFirst?: number;
  /** When a search's ask of the source must end, of an answer due at `answerBy`, and where its page would be `short` without it; default then. */
  searchBy?(host: Host, answerBy: number, short: boolean): Promise<number>;
  /** Asks for a search's first page, by date for a list `newest` first, at once, never waiting for a turn, over this host's HTTP (`besideTheFirst`). */
  searchAhead?(host: Host, search: { term: string; within?: SearchWithin }, newest: boolean, until: number): Promise<SearchAhead>;
  /** What of a search's filter the source's Scenes can be looked up by (`searchWithin`): such a search is an ask of its own, as its pages lack Scenes the words alone find; undefined for none. */
  within?(criteria: Record<string, unknown>): SearchWithin | undefined;
  /** The requests that check its Scenes with another source one answer may send, all its asks together; default no limit. */
  checksAnAnswer?: number;
  /** The source within a request; null when it cannot be asked (no key saved). */
  connect(host: Host): Promise<LookupConnection | null>;
  /**
   * The list of another source's one Studio, Performer or Tag, alone on a page: this source's ask
   * to fetch beside it, or null. What it keeps shows among the other's Scenes, counted as held.
   */
  besideList?(host: Host, list: { kind: ListKind; id: string }, answerBy: number, now: number): Promise<Ask | null>;
  /** As `besideList`, for Background work: asks nothing, and whether the ask is worth it is judged by its step (`AskRecord.beside`). */
  besideLater?(host: Host, list: { kind: ListKind; id: string }): Promise<Ask | null>;
}

/** An ask's key. A search's holds the source's lists read for it too: with one more switched on, the same words are asked again at once. */
async function keyOf(host: Host, adapter: LookupAdapter, ask: Ask): Promise<string> {
  if (ask.kind !== "search") return `${ASK_PREFIX}${adapter.source}/${ask.kind}/${adapter.keyId(ask.id)}`;
  const lists = (await adapter.searchLists?.(host)) ?? [];
  return `${ASK_PREFIX}${adapter.source}/search/${sha256Hex([ask.term.toLowerCase(), ...lists, ...(ask.within ? [JSON.stringify(ask.within)] : [])].join("\n")).slice(0, 32)}`;
}

const asksKept = kvRecords<AskRecord | null>((v) => v?.v === 1 && isKeyed(v.ask), () => null);
/** An ask, for a request: one that cannot be read is asked afresh, as a Viewer's answer never waits on it. */
const readAsk = (host: Host, key: string): Promise<AskRecord | null> => asksKept.read(host.kv, key).catch(() => null);

/** Writes an ask's record (Background work's step). */
export const writeAsk = (host: Host, key: string, record: AskRecord) => host.kv.put(key, JSON.stringify(record));

/** Whether an ask's record still says what the source has for it: fetched within the day, and under a choice of what to import that let in as much (`widened.ts`). */
const stands = async (host: Host, record: AskRecord, now: number): Promise<boolean> =>
  (record.doneAt === undefined || now - record.doneAt < ASK_AGAIN_MS) && record.askedAt > (await widenedAt(host));

/** An ask as it is kept: a search's words trimmed, one space apart; null when it is no ask of this source. */
function normalised(adapter: LookupAdapter, ask: Ask): Ask | null {
  if (ask.kind !== "search") return (ask.kind === "tag" && adapter.asksTag ? adapter.asksTag(ask.id) : adapter.owns(ask.id)) ? ask : null;
  const term = ask.term.trim().replace(/\s+/g, " ");
  return term === "" || term.length > MAX_TERM ? null : { kind: "search", term, ...(ask.within ? { within: ask.within } : {}) };
}

/**
 * Leaves an ask for Background work: a search's words, or a Studio or Performer a Viewer opened.
 * `beside`: `AskRecord.beside`. Answers whether it was left; never throws, and never asks the source anything.
 */
export async function leaveForBackground(host: Host, adapter: LookupAdapter, given: Ask, now = Date.now(), beside?: AskRecord["beside"]): Promise<boolean> {
  try {
    const ask = normalised(adapter, given);
    if (!ask) return false;
    if (!(await adapter.connect(host))) return false;
    const key = await keyOf(host, adapter, ask);
    const known = await readAsk(host, key);
    if (known && (await stands(host, known, now))) return false;
    await writeAsk(host, key, { v: 1, ask, askedAt: now, ...(beside ? { beside } : {}) });
    return true;
  } catch {
    return false;
  }
}

/**
 * The source's asks with something left to do (`isOpen`) that no Viewer's request is fetching now,
 * with their keys: the one a Viewer scrolls now first, then oldest first, one put off behind those asked before that. Fetched ones past a week are
 * forgotten, and past `MAX_ASKS` (every source's together) the oldest with nothing left to do, then the oldest.
 */
export async function openAsks(host: Host, adapter: LookupAdapter, now: number): Promise<{ key: string; record: AskRecord }[]> {
  let keys: string[];
  try {
    keys = await host.kv.list(ASK_PREFIX);
  } catch {
    return [];
  }
  const forget = (key: string) => Promise.resolve(host.kv.delete(key)).catch(() => undefined);
  const kept: { key: string; record: AskRecord }[] = [];
  for (const key of keys) {
    let record: AskRecord | null;
    try {
      record = await asksKept.read(host.kv, key);
    } catch {
      // Storage busy: the ask stays for the next step.
      continue;
    }
    if (!record || (record.doneAt !== undefined && now - record.doneAt > FORGET_AFTER_MS)) await forget(key);
    else kept.push({ key, record });
  }
  await forgetFound(host, new Set(kept.filter(({ record }) => record.doneAt === undefined || now - record.doneAt < ASK_AGAIN_MS).map(({ key }) => key)));
  if (kept.length > MAX_ASKS) {
    // Those with nothing left to do first, each by when it was fetched; then the open ones by when they were asked.
    const order = (r: AskRecord) => (isOpen(r) ? [1, r.askedAt] : [0, r.doneAt!]);
    kept.sort((a, b) => order(a.record)[0]! - order(b.record)[0]! || order(a.record)[1]! - order(b.record)[1]!);
    for (const { key } of kept.splice(0, kept.length - MAX_ASKS)) await forget(key);
  }
  const mine = `${ASK_PREFIX}${adapter.source}/`;
  return kept.filter(({ key, record }) => key.startsWith(mine) && isOpen(record) && !(record.fetching && record.fetching.until > now)).sort(byTurn(now));
}

const turnOf = (record: AskRecord) => record.putOffAt ?? record.askedAt;

/** Forgets what searches found whose ask is not among these any more (`FOUND_PREFIX`): one asked again is read again. */
async function forgetFound(host: Host, asks: ReadonlySet<string>): Promise<void> {
  const left = new Set([...asks].map((key) => key.split("/").pop()));
  try {
    for (const key of await host.kv.list(FOUND_PREFIX)) if (!left.has(key.slice(FOUND_PREFIX.length))) await host.kv.delete(key);
  } catch {
    // Storage busy: the next step's.
  }
}

/** How long after a page of it was asked for a list counts as scrolled now. */
const SCROLLED_MS = 10 * 60_000;
/** The lists Viewers scroll now, the last asked first; then the others by their turn. One put off since is no longer first. */
function byTurn(now: number) {
  const scrolled = ({ wantedAt = 0, putOffAt = 0 }: AskRecord) => (wantedAt > putOffAt && now - wantedAt < SCROLLED_MS ? wantedAt : 0);
  return (a: { record: AskRecord }, b: { record: AskRecord }) => scrolled(b.record) - scrolled(a.record) || turnOf(a.record) - turnOf(b.record);
}

/** How far a list is known from the sources that take part in it. */
export interface Known {
  /** A source's list goes on past what is fetched. */
  more?: true;
  /** A source got further down the list, or settled more of its next page. */
  moved?: true;
  /**
   * The list alone is one Studio's, Performer's or Tag's: the release day (YYYY-MM-DD) down to which every source that
   * answered for it is known without a gap, the least far of them; none, each to its end. A page newest first shows no
   * Scene released before it.
   */
  frontier?: string;
  /** A source asked for such a list never answered for it: how far it is known, nothing says. */
  unheard?: true;
  /** A source has more for a page past the first of such a list and was not read that far. */
  unreached?: true;
  /** A search: how many of the Scenes a source says it finds are for the list, by those read so far (`LookupAdapter.countsSearch`). */
  found?: number;
}

/** What one source did for a list (`lookUpFoundScenes`): whether it takes part from now on is the scroll's to say (`stash/scroll.ts`). */
export interface SourceAsked extends Known {
  source: string;
  /** It refused (`refuses`), or could not be asked, and got no further. */
  refused?: true;
  /** It got no further, and not as far as the page asked needs. */
  stalled?: true;
  /** It takes no part (`Held.out`), and was asked as the others had no more for the page. */
  last?: true;
}

/** How far a list is known from these sources together. */
export function knownFrom(sources: Known[]): Known {
  const out: Known = {};
  for (const s of sources) {
    for (const key of ["more", "moved", "unheard", "unreached"] as const) if (s[key]) out[key] = true;
    if (s.frontier !== undefined && !(out.frontier !== undefined && out.frontier >= s.frontier)) out.frontier = s.frontier;
    if (s.found !== undefined) out.found = (out.found ?? 0) + s.found;
  }
  return out;
}

/** What asking for a Scene list's Scenes did within the Viewer's request, and how far every source asked knows it (`Known`). */
export interface FoundScenesAsked extends Known {
  /** Scenes were kept into the list: a page that ended it before may not end it now. */
  grew: boolean;
  /**
   * The list is one Studio's, Performer's or Tag's Scenes alone, of a source looked up: its count of
   * them, when known, plus the Scenes another source's ask beside it kept (`besideList`: ThePornDB's
   * extras beside a StashDB Studio's, Performer's or Tag's list).
   */
  total: number | null;
  /** A source is asked for the list's Scenes, so it may grow as it is scrolled (`stash/scroll.ts`). */
  asked?: true;
  /** A source has the list and was not asked for it, its key taken off or itself failing: a scroll begun while it was goes on as one. */
  unasked?: true;
  /** What each source asked did. */
  sources?: SourceAsked[];
  /** The list is one Studio's, Performer's or Tag's alone, or a search's with no Studio or Performer beside it. A page of it past the first that is not full while there is `more` is not its last. */
  alone?: "list" | "search";
  /** Such a search has a filter no source answers (a duration, a Tag): its first page too is read on until it is full. */
  narrowed?: true;
}

/** StashFlow's GraphQL timeout: it gives up on an answer this long after sending the request. */
export const STASHFLOW_WAITS_MS = 15_000;
/** Ether's deadline for an adapter request, from when it took it: `X-Ether-Deadline` is that moment plus this. */
const ETHER_DEADLINE_MS = 30_000;
/** Kept back from StashFlow's 15 s: the rest of the answer, and its way back. */
const ANSWER_MARGIN_MS = 2_000;
/**
 * Kept back from the answer's end by an ask beside another source's list when the Scenes held fill
 * the page already, so a slow ThePornDB must not take it near StashFlow's 15 s (up to 16.3 s on live, #149).
 * As long as a search's (`SHORT_SEARCH_EARLIER_MS`): a Tag has forty of its Scenes a day, so a page takes two
 * of its pages and StashDB's checks, 7 s, and a first page without them leaves ThePornDB out of the whole list.
 */
export const BESIDE_EARLIER_MS = 2_000;
/** Kept back from the answer's end for keeping the last page fetched (with StashDB's key, asking StashDB which it holds). */
export const KEEP_MS = 2_000;
/** What Ether takes to write a Scene, about (measured 2026-12-25). */
export const WRITE_MS = 30;
/** A Viewer's request that asked the source for pages is not repeated for the same pages this soon (the same words sent again, or another request still fetching them). */
export const TRY_AGAIN_MS = 10_000;
/** The most a request of a search given longer waits once the time it had before is over (`RequestsLeft.patientTo`). */
const SLOW_ASK_MS = 3_000;
/** The longest a request that asks about many is waited for (`Asking.trying`): StashDB answers one in 0.3 to 1.8 s, and what is left is for asking about fewer. */
const LARGE_ASK_MS = 3_000;
/** Until when large requests are not tried, as they failed where smaller ones were answered. */
const SMALLER_KEY = "lookups/ask-smaller";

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

/** What the Catalogue holds of the list asked for, read as it is now. */
export interface Held {
  /**
   * The release days (YYYY-MM-DD, "" for none) of the Scenes the page asked would show were the list asked newest first,
   * in order (`stash/scroll.ts`, `pageDays`); with those that came further up since page 1 after them when `atEnd`.
   */
  days(atEnd?: boolean): Promise<string[]>;
  /** The sources that take no part any more as the list is scrolled (`stash/scroll.ts`). */
  out?(): Promise<string[]>;
  /** How many Scenes are listed to the end of the page asked, counted as the page lists them. */
  listed(): Promise<number>;
  /** Whether the page asked is not listed full, of a list that grows with every Scene a source finds for it. */
  short(): Promise<boolean>;
  /** The list is asked newest first. */
  newestFirst: boolean;
  words: SearchWords;
}

/** A search's words, as the answer reads them (`stash/search-words.ts`). */
export interface SearchWords {
  /**
   * Those of a source's Scenes that may answer them, by id: they hold every word, or a Tag it names, but
   * for words that name anything else; true for one Ether surely lists, its own text having every word as Ether matches them.
   * Every Scene when StashDB cannot say what the words name. `byName`: a word that names a Performer or a Studio
   * must be on the Scene too, by a name the source gives them: of StashDB's own, whose names those are.
   */
  answers(scenes: SearchedScene[], byName?: boolean): Promise<ReadonlyMap<string, boolean>>;
  /** What is still to be asked of StashDB to read them, for whoever asks it something else at the same moment (`batchingFetch`); null: nothing. */
  beside(): Promise<((db: StashDB) => Promise<unknown>) | null>;
}

/**
 * A Scene list a Viewer asked for (FindScenes): its search's words, the Studios and Performers
 * its criteria name, and a Tag alone, of each source looked up. The pages the page asked reaches are asked of each
 * source at once, until `answerBy` (`viewerAnswerBy`), and what came is kept (`answerInRequest`);
 * what could not be is left for Background work (a search's on its first page only). A list of one
 * Studio, Performer or Tag alone of no source here may have another source's ask beside it
 * (`besideList`), counted as held, read as far as the page asked reaches by date (`held.day`). A
 * search's page of which little is `held` waits longer for a source (`searchBy`).
 * Never throws.
 */
export async function lookUpFoundScenes(
  host: Host,
  adapters: LookupAdapter[],
  filter: { q?: string | null; page?: number | null; per_page?: number | null },
  criteria: Record<string, unknown>,
  answerBy = viewerAnswerBy(undefined, Date.now()),
  now = Date.now(),
  held?: Held,
): Promise<FoundScenesAsked> {
  const list = listAsked(filter, criteria);
  const { q, sole, given, narrowed } = list;
  const page = Math.max(1, filter.page ?? 1);
  const kodiAll = typeof filter.per_page === "number" && filter.per_page < 0;
  const alone = kodiAll ? undefined : sole ? "list" : q !== "" && (given.length === 0 || narrowed) ? "search" : undefined;
  const out: FoundScenesAsked = { grew: false, total: null, ...(alone ? { alone } : {}), ...(alone && narrowed ? { narrowed } : {}) };
  const sources: SourceAsked[] = [];
  let extras = 0;
  // One that takes no part any more is asked last, and only once the others have no more for the page.
  const last = new Set(alone && page > 1 ? await held?.out?.().catch(() => []) : []);
  const inTurn = last.size > 0 ? [...adapters].sort((a, b) => Number(last.has(a.source)) - Number(last.has(b.source))) : adapters;
  const together = q !== "" && page === 1 ? await besideTheFirst(host, adapters, (adapter) => searchOf(adapter, list), alone === "search" && held?.newestFirst === true, answerBy, now) : null;
  for (const [i, adapter] of inTurn.entries()) {
    if (i === 1) await together?.send();
    const perPage = filter.per_page && filter.per_page > 0 ? filter.per_page : adapter.perPage;
    const asks = asksOf(adapter, list);
    // The next source's list of it is asked beside this one, in what time this one leaves.
    const shared = sole !== null && page === 1 && held?.newestFirst === true && Boolean(adapters[i + 1]?.besideList && (await adapters[i + 1]!.connect(host).catch(() => null)));
    const others = knownFrom(sources.filter((s) => !last.has(s.source)));
    const turn = !last.has(adapter.source) ? undefined : others.more || others.unheard ? "over" : "last";
    const checks: RequestsLeft = { left: adapter.checksAnAnswer ?? Infinity, ...(adapter.checksAnAnswer && (await asksSmaller(host, now)) ? { smaller: true as const } : {}) };
    const answer: AnswerDue = { by: answerBy, ...(turn ? { turn } : {}), now, checks, ...(held ? { held } : {}), ...(alone ? { alone } : {}), ...(narrowed ? { narrowed } : {}), ...(shared ? { shared: true as const } : {}) };
    for (const ask of asks) {
      const search = ask.kind === "search" ? together : null;
      const asked = await answerInRequest(search && i === 0 ? search.host : host, adapter, ask, { page, perPage }, search && i === 1 ? { ...answer, ahead: search.ahead } : answer);
      noteFound(out, sources, adapter, asked, turn);
      if (!asked) out.unasked = true;
      const answered = asked?.late ? null : asked;
      if (sole && ask.kind !== "search" && answered?.total !== undefined) out.total = answered.total;
      if ((!answered && (page === 1 || ask.kind !== "search")) || (kodiAll && ask.kind !== "search" && answered?.total !== undefined && answered.total > perPage)) {
        await leaveForBackground(host, adapter, ask, now);
      }
    }
    // Another source's Studio, Performer or Tag alone: this source's ask beside it, never its total;
    // the Scenes it kept add to the other's count (spec "Counts": "plus the ThePornDB extras kept").
    const beside = sole && asks.length === 0 && adapter.besideList ? await adapter.besideList(host, sole, answerBy, now).catch(() => null) : null;
    if (beside) {
      const asked = await answerInRequest(host, adapter, beside, { page, perPage }, { ...answer, beside: true });
      noteFound(out, sources, adapter, asked, turn);
      const answered = asked?.late ? null : asked;
      if (answered) extras += answered.kept;
      if (!answered || (kodiAll && answered.total !== undefined && answered.total > perPage)) await leaveForBackground(host, adapter, beside, now);
    }
    if (checks.smallerWorks) await Promise.resolve(host.kv.put(SMALLER_KEY, String(now + ASK_AGAIN_MS))).catch(() => undefined);
  }
  if (out.total !== null) out.total += extras;
  return { ...out, ...knownFrom(sources), ...(sources.length > 0 ? { sources } : {}) };
}

/** A Scene list as the sources are asked for it. */
interface ListAsked {
  criteria: Record<string, unknown>;
  /** The search's words, "" for none. */
  q: string;
  /** The criteria given. */
  given: string[];
  /** It is one Studio's, Performer's or Tag's alone. */
  sole: { kind: ListKind; id: string } | null;
  /** `FoundScenesAsked.narrowed`. */
  narrowed?: true;
}

function listAsked(filter: { q?: string | null }, criteria: Record<string, unknown>): ListAsked {
  const q = typeof filter.q === "string" ? filter.q.trim() : "";
  const given = Object.keys(criteria).filter((key) => criteria[key] !== null && criteria[key] !== undefined);
  // A Studio's or Performer's Scenes are asked for beside a search within them; no source answers its other filters.
  const narrowed = q !== "" && given.length > 0 && !given.some((key) => (key === "studios" || key === "performers") && idsOf(criteria[key]).length > 0);
  return { criteria, q, given, sole: q === "" && onlyCriterion(criteria) ? soleList(criteria) : null, ...(narrowed ? { narrowed } : {}) };
}

function searchOf(adapter: LookupAdapter, { criteria, q, narrowed }: ListAsked): Extract<Ask, { kind: "search" }> {
  const within = narrowed ? adapter.within?.(criteria) : undefined;
  return { kind: "search", term: q, ...(within ? { within } : {}) };
}

/** What a list asks of a source: its search, and each of the source's Studios and Performers its criteria name. */
function asksOf(adapter: LookupAdapter, list: ListAsked): Ask[] {
  const named = (key: "studios" | "performers") => idsOf(list.criteria[key]).filter((id) => adapter.owns(id));
  return [
    ...(list.q !== "" ? [searchOf(adapter, list)] : []),
    ...named("studios").map((id) => ({ kind: "studio", id }) as const),
    ...named("performers").map((id) => ({ kind: "performer", id }) as const),
    // A Tag's page is the one Tag alone: a list of several Tags, or a Tag among other filters, asks nothing.
    ...(list.sole?.kind === "tag" && adapter.owns(list.sole.id) ? [list.sole] : []),
  ];
}

/** Leaves what `lookUpFoundScenes` would ask a source for a list's first page to Background work, for a page that is full without it. Asks the source nothing, and never throws. */
export async function leaveFoundScenes(host: Host, adapter: LookupAdapter, filter: { q?: string | null }, criteria: Record<string, unknown>, now = Date.now()): Promise<void> {
  const list = listAsked(filter, criteria);
  const asks = asksOf(adapter, list);
  for (const ask of asks) await leaveForBackground(host, adapter, ask, now);
  if (!list.sole || asks.length > 0) return;
  const beside = await adapter.besideLater?.(host, list.sole).catch(() => null);
  if (beside) await leaveForBackground(host, adapter, beside, now, list.sole);
}

/** Whether large requests of StashDB's failed within the day where smaller ones were answered (`Asking.smallerWorks`). */
const asksSmaller = async (host: Host, now: number): Promise<boolean> => Number(await Promise.resolve(host.kv.get(SMALLER_KEY)).catch(() => null)) > now;

/**
 * The second source's first page of a search neither was asked for today, sent in the same call as the first
 * source's (`takingAlong`): the first's is asked over `host`, and `send` sends the second's alone if that asked
 * nothing. Null when either is not asked now. Never throws.
 */
async function besideTheFirst(host: Host, [first, second]: LookupAdapter[], searchOf: (adapter: LookupAdapter) => Extract<Ask, { kind: "search" }>, newest: boolean, answerBy: number, now: number): Promise<{ host: Host; ahead: Promise<SearchAhead>; send(): Promise<void> } | null> {
  if (!first || !second?.searchAhead) return null;
  const isNew = async (adapter: LookupAdapter) => {
    const ask = normalised(adapter, searchOf(adapter));
    if (!ask || !(await adapter.connect(host))) return false;
    const known = await readAsk(host, await keyOf(host, adapter, ask));
    return !known || !(await stands(host, known, now));
  };
  try {
    if (!(await isNew(first)) || !(await isNew(second))) return null;
    const along = takingAlong(host.http);
    const ahead = second.searchAhead(withHttp(host, { ...host.http, fetch: along.fetch }), searchOf(second), newest, answerBy - KEEP_MS);
    // Refused before it was sent (its pace, a cooldown): it is asked for in its turn.
    const asked = await Promise.race([along.given.then(() => true), ahead.then(() => true, () => false)]);
    return asked ? { host: withHttp(host, along.http), ahead, send: along.send } : null;
  } catch {
    return null;
  }
}

/** The host with this HTTP. */
export function withHttp(host: Host, http: Host["http"]): Host {
  const view = Object.create(host) as Host;
  Object.defineProperty(view, "http", { value: http });
  return view;
}

/** Notes what one ask did; `asked` null: the source could not be asked. */
function noteFound(out: FoundScenesAsked, sources: SourceAsked[], { source }: LookupAdapter, asked: Answered | null, turn: AnswerDue["turn"]): void {
  if (!asked) return void sources.push({ source, refused: true });
  out.asked = true;
  if (asked.grew) out.grew = true;
  const { grew: _grew, kept: _kept, total: _total, late: _late, ...known } = asked;
  sources.push({ source, ...known, ...(turn === "last" ? { last: true } : {}) });
}

const LIST_KINDS = { studios: "studio", performers: "performer", tags: "tag" } as const;

/** The one Studio, Performer or Tag the criteria name (`onlyCriterion`), or null. */
function soleList(criteria: Record<string, unknown>): { kind: ListKind; id: string } | null {
  for (const key of ["studios", "performers", "tags"] as const) {
    const [id] = idsOf(criteria[key]);
    if (id) return { kind: LIST_KINDS[key], id };
  }
  return null;
}

/** Whether the criteria name nothing but one id (`studios`, `performers` or `tags`), as a Studio's, Performer's or Tag's page asks. */
function onlyCriterion(criteria: Record<string, unknown>): boolean {
  const given = Object.entries(criteria).filter(([, v]) => v !== null && v !== undefined);
  if (given.length !== 1) return false;
  const [key, value] = given[0]!;
  const modifier = (value as { modifier?: unknown }).modifier;
  return key in LIST_KINDS && idsOf(value).length === 1 && (modifier === undefined || modifier === "INCLUDES" || modifier === "INCLUDES_ALL");
}

/** The page a Viewer asked for: its number and its size. */
interface PageAsked {
  page: number;
  perPage: number;
}

/** The Viewer's answer the asks are for: when it is due, and the checks it may still send. */
interface AnswerDue {
  by: number;
  now: number;
  checks: RequestsLeft;
  held?: Held;
  /** `FoundScenesAsked.alone`. */
  alone?: "list" | "search";
  narrowed?: true;
  /** A first page newest first, whose time another source's list beside it needs too. */
  shared?: true;
  /** The ask is beside another source's list. */
  beside?: true;
  /** The source takes no part any more (`Held.out`): it is not asked, or as the "last", to fill what the others leave of the page. */
  turn?: "over" | "last";
  /** The first page of its search, asked for already (`besideTheFirst`). */
  ahead?: Promise<SearchAhead>;
}

/** The pages of the source's size that hold this many more Scenes. */
const pagesFor = (adapter: LookupAdapter, scenes: number) => Math.ceil(Math.max(0, scenes) / adapter.perPage);

/** The pages kept whole from the first, and the Scenes shown from them. */
function fetchedOf(adapter: LookupAdapter, record: AskRecord): { fetched: number; covered: number; passed: number } {
  // A search Background work fetched holds its first page.
  const fetched = record.fetched ?? (record.ask.kind === "search" && record.doneAt !== undefined && !record.failed ? 1 : 0);
  return { fetched, covered: record.covered ?? fetched * adapter.perPage, passed: record.passed ?? 0 };
}

/** Whether the pages fetched, or the next as far as it was needed (`underWay.fullTo`), reach this many Scenes of the list, or no more are asked for (`AskRecord.settledTo`). */
const reaches = (adapter: LookupAdapter, record: AskRecord, target: number) =>
  fetchedOf(adapter, record).covered >= target || (record.underWay?.fullTo ?? 0) >= target || (record.settledTo ?? 0) >= target;

const lastPageOf = (adapter: LookupAdapter, record: AskRecord) =>
  (record.dry ?? 0) >= DRY_PAGES ? fetchedOf(adapter, record).fetched : Math.min(adapter.lastPage, record.total === undefined ? adapter.lastPage : Math.max(1, Math.ceil(record.total / adapter.perPage)));

/** Whether the source's list is kept to its end (or its cap, or as far as it answers a search). */
const endedOf = (adapter: LookupAdapter, record: AskRecord) => record.total !== undefined && fetchedOf(adapter, record).fetched >= lastPageOf(adapter, record);

/** Whether another Viewer's request is fetching this ask now (`AskRecord.fetching`). */
const fetchingByOther = (record: AskRecord, me: string) => record.fetching !== undefined && record.fetching.by !== me && record.fetching.until > Date.now();

/** How far down a list newest first the source is known without a gap: every Scene released after that day, all of them when it is `""`; undefined when it never answered. */
const frontierOf = (adapter: LookupAdapter, record: AskRecord): string | undefined => (endedOf(adapter, record) ? "" : (record.underWay?.through ?? record.through));

/** No Scene is released after it. */
export const LAST_DAY = "9999-12-31";

/** How often a request waiting for another's pages reads the ask again. */
const FETCH_WAIT_STEP_MS = 200;

/** A token naming one request's claim, read back to tell it from another's (KV has no compare-and-set). */
const claimToken = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/**
 * Writes an ask's record changed from the one just read, so two of a Viewer's requests at once
 * (StashFlow's strip of 24 and grid of 30) each add to it: KV has no compare-and-set, and only a
 * write between this read and this write is lost.
 */
export async function changeAsk(host: Host, key: string, fallback: AskRecord, change: (latest: AskRecord) => AskRecord): Promise<AskRecord> {
  const changed = change((await readAsk(host, key)) ?? fallback);
  await writeAsk(host, key, changed);
  return changed;
}

/**
 * An ask's record with a page of its list kept: the page counted when whole, else what of it is
 * settled (`underWay`). Pages follow on from the ones kept, so one counted already is not again.
 * Background work and a Viewer's request may keep one page at once, each from what was settled when
 * it began: what the other wrote meanwhile is joined by id, so no Scene counts twice.
 */
export function withPage(adapter: LookupAdapter, given: AskRecord, page: number, got: PageKept): AskRecord {
  const again = [...(got.unpaired ?? []), ...(got.later ?? [])];
  const latest = again.length > 0 ? withUnpaired(given, page, again) : given;
  const at = fetchedOf(adapter, latest);
  if (at.fetched >= page) return { ...latest, total: got.count };
  const before = settledOf(latest, page);
  const out: AskRecord = { ...latest, kept: (latest.kept ?? 0) + joined(before.shown, got.written).length - before.shown.length, total: got.count };
  if (at.fetched !== page - 1) return out;
  if (got.dated) out.dated = true;
  else if (got.dated === false) delete out.dated;
  const shown = joined(before.shown, got.shown);
  if (!got.whole) return { ...out, underWay: { page, settled: joined(before.settled, got.settled ?? []), shown, ...(got.through ? { through: got.through } : {}), ...(got.fullTo ? { fullTo: got.fullTo } : {}) } };
  delete out.underWay;
  delete out.dry;
  return { ...out, fetched: page, covered: at.covered + shown.length, ...(got.passed ? { passed: at.passed + got.passed } : {}), ...(got.through ? { through: got.through } : {}), ...(got.dry ? { dry: (latest.dry ?? 0) + 1 } : {}) };
}

/** The record with these Scenes of the page to be kept once more too. */
function withUnpaired(record: AskRecord, page: number, ids: string[]): AskRecord {
  const known = record.unpaired?.find((u) => u.page === page);
  return { ...record, unpaired: [...(record.unpaired ?? []).filter((u) => u !== known), { page, ids: joined(known?.ids ?? [], ids), tries: known?.tries ?? 0 }] };
}

/** These ids and those, each once. */
const joined = (ids: string[], more: string[]): string[] => [...new Set([...ids, ...more])];

/** What of a page is settled already (`AskRecord.underWay`). */
export const settledOf = (record: AskRecord, page: number): { settled: string[]; shown: string[] } => (record.underWay?.page === page ? record.underWay : { settled: [], shown: [] });

/**
 * Waits, taking no turn of the source's pace, while another Viewer's request fetches this ask: it
 * is asked to reach `target` Scenes too (`fetching.wantTo`), and the ask is read again every
 * `FETCH_WAIT_STEP_MS` until its pages reach far enough (`isFar`), that request is done or its time
 * is, or this one's is. Answers the ask as last read.
 */
async function waitForFetch(host: Host, key: string, base: AskRecord, target: number, answerBy: number, isFar: (record: AskRecord) => Promise<boolean>): Promise<AskRecord> {
  let latest = await changeAsk(host, key, base, (l) => (l.fetching ? { ...l, fetching: { ...l.fetching, wantTo: Math.max(l.fetching.wantTo ?? 0, target) } } : l));
  while (latest.fetching && latest.fetching.until > Date.now() && !(await isFar(latest)) && Date.now() + FETCH_WAIT_STEP_MS < answerBy) {
    await pause.idle(FETCH_WAIT_STEP_MS);
    latest = (await readAsk(host, key)) ?? latest;
  }
  return latest;
}

/** What one ask did within a Viewer's request (`answerInRequest`). `frontier`: "" when its Scenes have no day. */
interface Answered extends Omit<SourceAsked, "source" | "last"> {
  grew: boolean;
  /** The Scenes written for the ask so far. */
  kept: number;
  /** The source's count of the list. */
  total?: number;
  /** The time was spent before the source was asked. */
  late?: true;
}

/** Whether a source's failure is a refusal (its key, a cooldown, an error it answers with), not a want of time. */
function refuses(caught: unknown): boolean {
  const { failure, status } = (caught ?? {}) as { failure?: string; status?: number };
  return status !== undefined || failure === "key_rejected" || failure === "cooling_down" || failure === "bad_response";
}

/**
 * Asks the source within a Viewer's request (the Owner's requirement of 2026-12-19), so every Scene
 * shown is held and opens and plays. A search in the source's order, a Studio's or Performer's list
 * newest first by release date: its pages, each kept as it comes, until the Scenes shown from them
 * (`covered`: kept, or StashDB's in their place) reach the page asked's end, the list ends, or the
 * time does; so a page the keep left Scenes out of is followed by the next. Answers what it did
 * (`Answered`); null when it is no ask or the source cannot be asked. Null or late, the caller
 * leaves the ask for Background work. Never throws.
 *
 * **One request fetches a list at a time.** It claims the ask (`fetching`, read back) before
 * asking the source and writes each page kept as it goes; another request for the same list
 * meanwhile (StashFlow's strip of 24 and grid of 30, sent at once) asks it to reach its page too
 * and waits for those pages, taking no turn of the pace (`waitForFetch`), then answers from the
 * Catalogue, or fetches the rest itself when the first ended short and time is left. A request for
 * another list goes on at once. The pages kept and the count stay on the ask, so the same words or
 * page sent again ask nothing, and a page past the source's last is not asked; pages tried and not
 * got are tried again `TRY_AGAIN_MS` later, or at once for a later page of a list newest first.
 *
 * **A list newest first is known down to a day** (`frontierOf`), and is read on until the page asked is full of Scenes
 * released since (`Held.days`), whatever they came from: so the answer shows none that one still to come belongs
 * before, and a page asks no source that is far enough down already. A first page shows what is held when a source does
 * not get there, and the next begins where the sources are (`stash/scroll.ts`).
 *
 * **A search's page waits longer** for the source (`searchBy`, `short`) while the Scenes held do not
 * fill it: StashFlow takes a page that is not full for the list's last, and StashDB, asked first, can
 * take all of ThePornDB's shorter time.
 *
 * **Only a search's Scenes that may answer its words are kept in the request** (`SearchWords.answers`), and
 * counted as covering the page: a source finds others too, which cost requests and writes and show
 * nowhere on the page. Those are Background work's (`PageKept.later`), and a page without any that
 * answers is the last asked for (`AskRecord.dry`).
 *
 * **A later page of a source's own list** (`alone`) is reached only once the Catalogue lists it full
 * (`Held.short`), or the source has no more: Scenes that count as covering a page may not be on it (another source's shown
 * already, those without a search's words, hidden ones), and the app would take the short page for the last.
 *
 * An ask `beside` another source's list ends `BESIDE_EARLIER_MS` sooner on a first page what is held fills.
 */
export async function answerInRequest(
  host: Host,
  adapter: LookupAdapter,
  given: Ask,
  asked: PageAsked,
  { by: dueBy, now, checks, held, alone, narrowed, shared, beside, turn, ahead }: AnswerDue,
): Promise<Answered | null> {
  try {
    const ask = normalised(adapter, given);
    const endBy = async (short: boolean) => (ask?.kind === "search" && adapter.searchBy ? adapter.searchBy(host, dueBy, short) : dueBy);
    let latestBy = await endBy(false);
    const source = ask ? await adapter.connect(host) : null;
    if (!ask || !source) return null;
    const key = await keyOf(host, adapter, ask);
    const me = claimToken();
    const known = await readAsk(host, key);
    let base: AskRecord = known && (await stands(host, known, now)) ? known : { v: 1, ask, askedAt: now };
    // Asked again after a day, or as more is let in: the record starts afresh, or its old `doneAt` would hide what this request leaves unread.
    if (known && base !== known) await writeAsk(host, key, base);
    const list = ask.kind !== "search";
    const first = asked.page === 1;
    const target = asked.page * asked.perPage;
    const keptBefore = base.kept ?? 0;
    const byDay = held && (list ? alone === "list" : alone === "search" && held.newestFirst) ? held : null;
    const fills = alone === "search" && held && !list && !byDay ? held : null;
    /** Its Scenes come best first: each is shown where it belongs once it is here, and one that belongs further up comes last. */
    const bestFirst = (record: AskRecord) => !list && adapter.bestFirst !== undefined && !record.dated;
    let days: string[] | null = null;
    // The last to be asked fills the page with whatever comes: its Scenes are shown out of their place.
    const atEnd = turn === "last";
    const lacks: Lacks = async (through = "", again = false) => {
      if (again) days = null;
      return asked.perPage - (days ??= await byDay!.days(atEnd)).filter((day) => atEnd || day >= through).length;
    };
    const answered = (record: AskRecord): Answered => {
      const { fetched, covered } = fetchedOf(adapter, record);
      // What to import, and the words, leave Scenes out as the source counts them: those to come are taken to be kept as those read were.
      const { settled, shown } = settledOf(record, fetched + 1);
      const [read, kept] = [fetched * adapter.perPage + settled.length, covered + shown.length];
      // Read longest first, the source's count is of the shorter ones too, until those are reached.
      const counted = ask.kind === "search" && adapter.countsSearch === true && record.total !== undefined && (ask.within?.longerThan === undefined || record.dated === true || endedOf(adapter, record));
      const found = counted ? Math.round(endedOf(adapter, record) ? covered : read > 0 ? Math.max(kept, (record.total! * kept) / read) : record.total!) : undefined;
      const out = { grew: (record.kept ?? 0) > keptBefore, kept: record.kept ?? 0, ...(found !== undefined ? { found } : {}) };
      if (record.total === undefined) return { ...out, ...(byDay ? { unheard: true as const } : {}) };
      if (endedOf(adapter, record)) return { ...out, total: record.total };
      return { ...out, total: record.total, more: true, ...(byDay && !bestFirst(record) ? { frontier: frontierOf(adapter, record) ?? LAST_DAY } : {}), ...(fills && !reaches(adapter, record, target) ? { unreached: true as const } : {}) };
    };
    // Full without the rest for the page it was asked for: this one may have other criteria, or Scenes left since.
    const noLongerFull = async (record: AskRecord): Promise<AskRecord> => {
      const { underWay } = record;
      if (!held || !underWay?.fullTo || underWay.fullTo < target || fetchedOf(adapter, record).covered >= target || (await held.listed().catch(() => target)) >= target) return record;
      return changeAsk(host, key, record, (latest) => (latest.underWay ? { ...latest, underWay: { page: latest.underWay.page, settled: latest.underWay.settled, shown: latest.underWay.shown } } : latest));
    };
    if (turn === "over") return answered(base);
    base = await noLongerFull(base);
    // The pages an answer begins from.
    const from = fetchedOf(adapter, base).fetched;
    /** This page, or a later one, was asked for before: full now, it is settled. */
    const triedBefore = (base.triedTo ?? 0) >= target;
    const isShort = async () => fills !== null && (await fills.short().catch(() => false));
    /** Whether the source is far enough down its list for the page asked. */
    const isFar = async (record: AskRecord): Promise<boolean> => {
      if (endedOf(adapter, record)) return true;
      if (!byDay) return reaches(adapter, record, target) && !(await isShort());
      if (bestFirst(record)) {
        const { fetched } = fetchedOf(adapter, record);
        return fetched >= from + adapter.bestFirst! || (triedBefore && fetched >= adapter.bestFirst! && (await lacks().catch(() => 0)) <= 0);
      }
      const frontier = frontierOf(adapter, record);
      return (atEnd || frontier !== undefined) && (await lacks(frontier).catch(() => 0)) <= 0;
    };
    /** The same of an ask another request fetches: what is held is read again as it gets further. */
    let read = "";
    const isFarFetched = (record: AskRecord): Promise<boolean> => {
      if (!byDay) return Promise.resolve(reaches(adapter, record, target) || endedOf(adapter, record));
      const now = `${record.fetched} ${record.underWay?.settled.length}`;
      if (now !== read) days = null;
      read = now;
      return isFar(record);
    };
    let far = await isFar(base);
    const wantOf = (record: AskRecord) => {
      const at = fetchedOf(adapter, record);
      if (far) return at.fetched;
      return Math.min(at.fetched + (byDay ? 1 : Math.max(1, pagesFor(adapter, target - at.covered))), lastPageOf(adapter, record));
    };
    // A later page of a scroll is asked again as it was not found: its source is tried again then, or two asks at once would leave it out of the scroll (`stash/scroll.ts`).
    const triedLately = (record: AskRecord) => !(byDay && !first) && record.triedAt !== undefined && now - record.triedAt < TRY_AGAIN_MS && (record.triedNeed ?? 0) >= wantOf(record) && !(byDay && (record.triedTo ?? target) < target);
    const soonest = latestBy;
    if (!list && held && wantOf(base) > fetchedOf(adapter, base).fetched && (fetchingByOther(base, me) || !triedLately(base))) {
      const longer = await endBy(true);
      // Newest first, a page full without the source may lack Scenes that belong on it, and they could not be shown in their place later.
      if (longer > latestBy && (byDay || (await held.listed().catch(() => Infinity)) < target)) latestBy = longer;
      if (latestBy > soonest) checks.patientTo = soonest;
    }
    // Another request is fetching this list: its pages are waited for, taking no turn.
    if (fetchingByOther(base, me)) {
      base = await noLongerFull(await waitForFetch(host, key, base, target, latestBy, isFarFetched));
      days = null;
      far = await isFar(base);
    }
    const fetchedBefore = fetchedOf(adapter, base).fetched;
    if (wantOf(base) <= fetchedBefore) return answered(base);
    // One that takes no part leaves time to read the list to its end.
    const answerBy = atEnd || (beside && first && byDay && (await lacks().catch(() => 1)) <= 0) ? latestBy - BESIDE_EARLIER_MS : latestBy;
    if (fetchingByOther(base, me)) return { ...answered(base), stalled: true };
    if (!atEnd && triedLately(base)) return answered(base);
    const fetchUntil = answerBy - KEEP_MS;
    // A page in hand already needs no time to be fetched.
    if ((ahead ? answerBy : fetchUntil) - Date.now() < LEAST_FETCH_MS) return { ...answered(base), stalled: true, late: true };
    const { fetched, covered } = fetchedOf(adapter, base);
    const want = wantOf(base);
    // Claimed before the source is asked, and read back: another request's claim written at the
    // same moment wins, and this one waits for its pages instead.
    await changeAsk(host, key, base, (latest) =>
      fetchingByOther(latest, me) ? latest : { ...latest, triedAt: now, wantedAt: now, triedNeed: Math.max(want, latest.triedNeed ?? 0), triedTo: target, fetching: { by: me, until: answerBy, wantTo: target } },
    );
    const claimed = (await readAsk(host, key)) ?? base;
    if (claimed.fetching?.by !== me) {
      const got = await waitForFetch(host, key, claimed, target, answerBy, isFarFetched);
      return { ...answered(got), ...(fetchedOf(adapter, got).fetched > fetched ? { moved: true as const } : {}) };
    }
    const reader = source.reader(ask, { key, askedAt: claimed.askedAt, ...(claimed.dated ? { dated: true as const } : {}), fetchUntil, answerBy, now, checks, ...(!list && held ? { words: held.words } : {}), ...(ahead ? { ahead } : {}) });
    const got = await fetchAndKeep(adapter, reader, { from: fetched, want, target, covered, underWay: settledOf(claimed, fetched + 1) }, {
      claim: (upTo) => changeAsk(host, key, base, (latest) => ({ ...latest, triedNeed: Math.max(upTo, latest.triedNeed ?? 0) })),
      wanted: async () => (await readAsk(host, key))?.fetching?.wantTo ?? 0,
      kept: (page, got) => {
        days = null;
        return changeAsk(host, key, base, (latest) => {
          // Past the pages the source's own count would take, those that do not answer are nobody's work.
          const { covered: shown, passed } = fetchedOf(adapter, latest);
          return withPage(adapter, latest, page, shown + passed >= target ? { ...got, later: [] } : got);
        });
      },
      ...(!list && held ? { listed: held.listed } : {}),
      inOrder: shared === true,
      isShort,
      ...(byDay ? { byDay: { lacks, isFar } } : {}),
      enough: async (took) => latestBy > soonest && (Date.now() + took > answerBy || (soonest - KEEP_MS - Date.now() < LEAST_FETCH_MS && (await held!.listed().catch(() => 0)) >= target)),
    });
    await reader.finish();
    const isFarNow = byDay ? await isFar((await readAsk(host, key)) ?? claimed) : false;
    const reachedBy = (record: AskRecord) => (byDay ? isFarNow : fetchedOf(adapter, record).fetched >= got.want || reaches(adapter, record, target)) || endedOf(adapter, record);
    let moved = false;
    const done = await changeAsk(host, key, base, (latest) => {
      const out: AskRecord = { ...latest };
      if (out.fetching?.by === me) delete out.fetching;
      const at = fetchedOf(adapter, out);
      if (!list && !fills && !byDay && !reaches(adapter, out, target) && !endedOf(adapter, out) && at.covered + at.passed >= target) {
        out.settledTo = Math.max(target, out.settledTo ?? 0);
        out.triedNeed = out.underWay?.page ?? at.fetched;
      }
      const reached = reachedBy(out);
      // Not got: tried again `TRY_AGAIN_MS` from now, as an answer can take longer than that. Got without
      // the rest of a page: the Viewer's next page asks for it at once.
      moved = at.fetched > fetched || (out.underWay?.settled.length ?? 0) > settledOf(claimed, fetched + 1).settled.length;
      // A page the source went on for is asked again as the Viewer scrolls on; a search's first page says no such thing.
      const behind = !reached && (byDay ?? (first && !narrowed ? null : fills)) !== null && moved;
      if (!reached && !behind) out.triedAt = Date.now();
      else if (out.underWay || behind) delete out.triedAt;
      // Done before, asked further now and not got or not kept whole: Background work's again, a search's other lists fetched already.
      if ((out.underWay || (!list && !reached)) && out.doneAt !== undefined) {
        delete out.doneAt;
        out.lists = [];
      }
      return out;
    });
    // A search's first list is fetched as far as asked; the source's others, if any, are Background work's.
    if (!list && got.pages > fetched && reachedBy(done) && !done.underWay && done.doneAt === undefined && done.lists === undefined) {
      const lists = (await source.laterLists?.()) ?? [];
      await changeAsk(host, key, done, (latest) => (lists.length === 0 ? { ...latest, doneAt: now } : { ...latest, lists }));
    }
    if (moved) return { ...answered(done), moved: true };
    return { ...answered(done), ...(refuses(got.failure) ? { refused: true as const } : {}), ...(endedOf(adapter, done) ? {} : { stalled: true as const }) };
  } catch {
    return null;
  }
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
  /** What of the first page to fetch is settled already. */
  underWay: { settled: string[]; shown: string[] };
}

/** What the fetch tells the ask as it goes. */
interface FetchHooks {
  /** More pages are about to be fetched, up to this one. */
  claim(upTo: number): Promise<unknown>;
  /** The Scenes a request waiting for this one's pages wants reached (`fetching.wantTo`). */
  wanted(): Promise<number>;
  /** A page was kept, whole or in part. */
  kept(page: number, got: PageKept): Promise<AskRecord>;
  /** A search's: how many Scenes are listed to the end of the page asked (`Held.listed`). */
  listed?(): Promise<number>;
  /** A first page whose time is shared (`AnswerDue.shared`): its Scenes are written in the source's order as far as it needs, as writing StashDB's hundred takes 3 s of what the other source has. */
  inOrder: boolean;
  /** Whether a page of a search is not listed full, whatever its pages cover. */
  isShort(): Promise<boolean>;
  /** A list newest first, read on until the ask `isFar` enough down it for the page. */
  byDay?: { lacks: Lacks; isFar(record: AskRecord): Promise<boolean> };
  /** Whether a search given longer ends here: the page asked is full, or another as long as the last (`took` ms) would end too late. */
  enough(took: number): Promise<boolean>;
}

/**
 * The source's pages of an ask after `from`, each kept as it comes and told to the ask
 * (`hooks.kept`), in order, until the Scenes shown reach the target (its own page's end, or a later
 * one another request waits for; a page the keep left Scenes out of is followed by the next,
 * claimed first) or a list newest first is read far enough down, a page fails or is not kept whole, the time runs out, or the list ends. Answers
 * the last page kept whole, the pages it meant to reach in the end, and what stopped it, when something did.
 */
async function fetchAndKeep(adapter: LookupAdapter, reader: LookupReader, reach: Reach, hooks: FetchHooks): Promise<{ pages: number; want: number; failure?: unknown }> {
  const out: { pages: number; want: number; failure?: unknown } = { pages: reach.from, want: reach.want };
  let shown = 0;
  try {
    while (out.pages < out.want) {
      const page = out.pages + 1;
      const before = page === reach.from + 1 ? reach.underWay : { settled: [], shown: [] };
      const to = Math.max(reach.target, await hooks.wanted());
      const need = to - reach.covered - shown - before.shown.length;
      const { listed } = hooks;
      const viewers = listed ? { to, need, short: async () => to - (await listed()) } : hooks.inOrder ? { to, need, short: async (written: number) => need - written } : undefined;
      const began = Date.now();
      const got = await reader.page(page, new Set(before.settled), viewers, hooks.byDay?.lacks);
      let record = await hooks.kept(page, got);
      out.failure = got.failure;
      if (!got.whole) break;
      out.pages = page;
      shown += joined(before.shown, got.shown).length;
      for (const after of got.next ?? []) {
        record = await hooks.kept(out.pages + 1, after);
        out.failure = after.failure;
        if (!after.whole) return out;
        out.pages++;
        shown += after.shown.length;
      }
      if (got.scenes < adapter.perPage) break;
      if ((record.dry ?? 0) >= DRY_PAGES) {
        out.want = out.pages;
        break;
      }
      if (hooks.byDay) {
        if (await hooks.byDay.isFar(record)) break;
        out.want = out.pages + 1;
        await hooks.claim(out.want);
        continue;
      }
      const target = Math.max(reach.target, await hooks.wanted());
      const last = Math.min(adapter.lastPage, Math.max(1, Math.ceil(got.count / adapter.perPage)));
      if (out.pages === out.want && out.pages < last && (reach.covered + shown < target || (await hooks.isShort()))) {
        out.want = Math.min(last, out.pages + Math.max(1, pagesFor(adapter, target - reach.covered - shown)));
        await hooks.claim(out.want);
      }
      if (out.pages < out.want && (await hooks.enough(Date.now() - began))) break;
    }
  } catch (caught) {
    // Paced, cooling down, slow or failing: what came is kept, the rest asked again later.
    out.failure = caught;
  }
  return out;
}

const requestsOf = new WeakMap<Host, RequestsLeft>();

/** The requests a host may still send for one answer (`boundedBy`); a host bounded by none has its own each time. */
export const requestsLeft = (host: Host): RequestsLeft => requestsOf.get(host) ?? { left: Infinity };

/**
 * The host with every HTTP request ending by `until` (a StashDB request of a Viewer's keep): none
 * sent once it has passed, and each given at most the time left. Of `requests` no more are sent than
 * are left, the count shared by every host given it; those past it fail unsent, each alone, so what the others of a round answered counts.
 */
export function boundedBy(host: Host, until: number, requests: RequestsLeft = { left: Infinity }): Host {
  const http = host.http;
  const spent = "The most requests one answer may send were sent";
  const send = (request: HostFetchRequest) => {
    const sent = bound(request);
    if (requests.left < 1) throw new Error(spent);
    requests.left--;
    return http.fetch(sent);
  };
  const sendMany = async (given: HostFetchRequest[], options?: { concurrency?: number }) => {
    const sent = given.map(bound).slice(0, requests.left);
    requests.left -= sent.length;
    const answers = sent.length > 0 ? await http.fetchMany(sent, options) : [];
    return [...answers, ...given.slice(sent.length).map(() => ({ error: { code: "limit", message: spent } }))] as HostFetchManyResult[];
  };
  const bound = (request: HostFetchRequest): HostFetchRequest => {
    const now = Date.now();
    const time = Math.min(until - now, requests.patientTo === undefined ? Infinity : Math.max(requests.patientTo - now, SLOW_ASK_MS), requests.trying ? LARGE_ASK_MS : Infinity);
    if (time < 1) throw new Error("The Viewer's time ran out");
    return { ...request, timeoutMs: Math.min(request.timeoutMs ?? time, time) };
  };
  const bounded = withHttp(host, { ...http, fetch: send, fetchMany: sendMany });
  requestsOf.set(bounded, requests);
  return bounded;
}
