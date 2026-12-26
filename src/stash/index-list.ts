// A Scene list answered from the Scene index (docs/scene-index/spec.md, "A list"): any filter, search
// and sort the index knows, over every Scene it holds, whether Ether holds it or not. `scene-finder.ts`
// chooses between this and Ether's own browse, in `indexed`.
//
// - **Its question** (`questionOf`): the plan's queries as **parts**, one list after another, each with
//   its count. Most lists are one part; a sort by the Viewer's rating is the rated Scenes, then the rest.
//   What to import is asked of the rows as the list is (`rows-listed.ts`).
// - **A page** (`Reading.fill`) is the index's ids from a place on. Those Ether does not hold are fetched by
//   id and kept (`lookups/by-id.ts`), then all are read through the Viewer's own request, so a Rule hides
//   what it hides. One hidden, or gone at its source, is **passed over** and the page goes on until it is full.
// - **A scroll** (`Scroll`, one KV record a list) is what makes the pages one list: page 1 notes the state of
//   the index it was cut from (`mark`), the question and the count, and every later page asks the same of the same. A page
//   starts at its number times its size, and as many places on as were passed over before it: that number is
//   noted only where it changes, so a scroll is a few bytes a page. An app may ask for any page again.
// - **A source that is down or too slow** leaves its Scenes `owed`: the page goes on, at most `LOOK_ON`
//   places, for Scenes held, and the next pages show the owed ones first, once their source answers.
//   Page 1 shows what it has. A later page that is not full then is not found yet (`PageNotFoundYet`):
//   StashFlow ends a scroll at a short page, but asks one that failed again. Kodi pages by the count and gets it short.
// - **What the index may lack of the list** (`thePornDBBesideIndex`: ThePornDB's walk not finished, creator sites'
//   Scenes) is left to Background work by a first page the index fills. A page it does not fill asks ThePornDB and waits
//   (`filledLive`): page 1 is then cut from the index as it is after, and a later page goes on with what
//   came into the list since page 1 (`cameSince`), at its end, as a scroll shows no Scene twice nor passes one over.
//
// The Scenes of the page after are left for Background work to fetch ahead (`lookups/fetch-ahead.ts`).

import { readFilters, type CatalogueFilters } from "../catalogue/filters.ts";
import { heldSceneIds } from "../catalogue/held-item.ts";
import { markedHeld } from "../catalogue/index-held.ts";
import { sourceOfId } from "../catalogue/scene-id.ts";
import type { Host, KindBrowseQuery } from "../host.ts";
import { sceneIndex, type IndexSource, type IndexView } from "../index/scene-index.ts";
import { LOCAL_SCENE_FIELD } from "../local/scenes.ts";
import { fetchById, keepFetched } from "../lookups/by-id.ts";
import { fetchAhead } from "../lookups/fetch-ahead.ts";
import { thePornDBBesideIndex, type BesideIndex } from "../lookups/found-scenes.ts";
import { viewerAnswerBy, WRITE_MS, type Known, type SearchWords } from "../lookups/lookups.ts";
import { sha256Hex } from "../playback/sha256.ts";
import type { StashDB, StashScene } from "../stashdb/client.ts";
import { readJSON } from "../storage.ts";
import { forgetLacks } from "./directory.ts";
import { viewerScope } from "./exact.ts";
import { hasLocalScenes } from "./groups.ts";
import { PageNotFoundYet } from "./list-places.ts";
import { MAX_PER_PAGE } from "./paging.ts";
import { bothOf } from "./query-both.ts";
import { randomSeed } from "./random-scenes.ts";
import { heldOnlySources, ofAnySource, rowsListed } from "./rows-listed.ts";
import { heldScenes } from "./scene-browse.ts";
import type { FindFilter, ScenePlan } from "./scenes.ts";
import { countWhileAdding, isNewestFirst, mayWaitForFirst } from "./scroll.ts";
import { isoDate } from "./stash-scene.ts";
import { isTitleOf, mayBeTitle, MAX_TITLE_FIRST, type AnsweredBy, type Item } from "./title-search.ts";

const PREFIX = "stash/index-list/";
/** When each list was last begun: the longest ago go first. */
const LISTS = "stash/index-lists";
const MOST_LISTS = 64;
/** A list's scrolls kept: page 1 asked again while an app scrolls on begins another. */
const MOST_SCROLLS = 2;
/** Kept back from the answer's end for the Scenes' details and the record. */
const REST_MS = 1_500;
/** Places a page looks on for Scenes held while a source does not answer. */
const LOOK_ON = 1_000;
/** The longest list looked through for what came since page 1: past ThePornDB's 10,000 a list. */
const MOST_COMPARED = 20_000;
const AT_ONCE_COMPARED = 2_000;
/** Places read at once, past a page's first. */
const MOST_AT_ONCE = 200;
/** Scenes a search's words find best, looked at for the one whose title they are: the index keeps no titles. */
const TITLES_READ = 10;

/** One list of a question: set Scenes, or a query, `any` one of these asked of each row besides (`IndexAsk.sources`). */
type Part = { ids: string[] } | { query: KindBrowseQuery; any: KindBrowseQuery[]; count: number; random?: number };

interface Question {
  parts: Part[];
  /** The genders the Performers screens list. */
  listed: CatalogueFilters["list"];
  count: number;
  answeredBy: AnsweredBy;
  /** Sources whose Scenes not held cannot be fetched (`heldOnlySources`). */
  heldOnly: IndexSource[];
  /** A search listing the Scenes of the words as typed, so those a source finds by them come into it. */
  asTyped?: true;
}

/** Whose rows, and for which genders. */
type Rows = Pick<Question, "listed" | "heldOnly">;

interface Scroll extends Question {
  /** The state of the index its pages are cut from. */
  mark: string;
  /** The furthest page shown. */
  last: number;
  /** From a page on, how many places its start is past its number times its size. */
  shifts: [page: number, places: number][];
  /** Places passed whose source did not answer. */
  owed: string[];
}

export interface IndexedList {
  host: Host;
  filter: FindFilter;
  criteria: Record<string, unknown>;
  /** The list as `sceneQuery` plans it, with this sort and page; null when Ether answers it. */
  plan(view: IndexView, filter: FindFilter): Promise<ScenePlan | null>;
  /** The Scenes the Viewer touched. */
  touched(): Promise<string[]>;
  answerBy?: number;
  stashdb?: StashDB;
  /** The app takes a page that is not full for what it is (Kodi). */
  shortPages?: boolean;
  /** The search's words, for what ThePornDB finds by them. */
  words: SearchWords;
}

export interface IndexedPage {
  count: number;
  items: Item[];
  answeredBy: AnsweredBy;
}

/** A page of the list from the Scene index, or null when Ether answers it. */
export async function indexedPage(list: IndexedList): Promise<IndexedPage | null> {
  const { host, filter } = list;
  const page = Math.max(1, filter.page ?? 1);
  const perPage = filter.per_page || 25;
  const size = perPage < 0 ? MAX_PER_PAGE : Math.min(MAX_PER_PAGE, perPage);
  const key = keyOf(list);
  const scrolls = page === 1 ? [] : await scrollsOf(host, key);
  const begun = scrolls.find((s) => s.last >= page - 1) ?? scrolls[0];
  const view = await sceneIndex(host).at(begun?.mark);
  const reading = readingOf(list, view);
  // Paused for longer than its state is kept: the list as it is now, from the same place on.
  const question = begun && begun.mark === view.mark ? begun : await questionOf(list, reading, size);
  if (!question) return null;
  // One Scene alone is an app asking for any, or for the count.
  const beside = size > 1 ? await thePornDBBesideIndex(host, filter, list.criteria) : null;
  const scroll: Scroll = { mark: view.mark, ...bare(question), last: begun?.last ?? page, shifts: begun?.shifts ?? [], owed: begun?.owed ?? [] };
  const start = Math.max(0, (page - 1) * size + (scroll.shifts.filter(([from]) => from <= page).at(-1)?.[1] ?? 0));
  const cut: Cut = { question, reading, mark: view.mark, ...(await reading.fill(question, start, size, page > scroll.last ? scroll.owed : [])) };
  if (beside && page === 1 && (cut.items.length === size || cut.unfinished)) await beside.later();
  const live = beside && cut.items.length < size && !cut.unfinished ? await filledLive(list, beside, cut, page, size) : null;
  const { items, end, owed, unfinished, question: shown, mark, more } = live ?? { ...cut, more: undefined };
  if (page > 1 && unfinished && !list.shortPages) throw new PageNotFoundYet();
  // A page asked again changes nothing for those after it.
  if (page === 1 || !begun || page > begun.last) {
    const shift = end - page * size;
    const shifts = scroll.shifts.filter(([from]) => from <= page);
    if (shift !== (shifts.at(-1)?.[1] ?? 0)) shifts.push([page + 1, shift]);
    if (size > 1) await keepScroll(host, key, { ...scroll, ...bare(shown), mark, last: page, shifts, owed }, page === 1 ? undefined : begun);
  }
  if (page > 1 && items.length === size) await fetchAhead(host, key, await cut.reading.ids(shown, end, size));
  const { count, answeredBy } = shown;
  return { count: more ? countWhileAdding({ count, items, answeredBy }, more, page, size) : count, items, answeredBy };
}

const readingOf = (list: IndexedList, view: IndexView): Reading => new Reading(list, view, (list.answerBy ?? viewerAnswerBy(undefined, Date.now())) - REST_MS);

/** A question alone, of a scroll or not. */
const bare = ({ parts, listed, count, answeredBy, heldOnly, asTyped }: Question): Question => ({ parts, listed, count, answeredBy, heldOnly, ...(asTyped ? { asTyped } : {}) });

type Filled = Awaited<ReturnType<Reading["fill"]>>;
/** A page cut from the index, and what of. */
interface Cut extends Filled {
  question: Question;
  reading: Reading;
  mark: string;
}

/**
 * A page the index does not fill, once ThePornDB was asked: page 1 as the index now has it, a later one with what came since page 1
 * after the rest. `more`: how far ThePornDB is known, when it has more. Null when nothing changes.
 */
async function filledLive(list: IndexedList, beside: BesideIndex, cut: Cut, page: number, size: number): Promise<(Cut & { more?: Known }) | null> {
  const { host, filter, criteria } = list;
  const newest: FindFilter = { ...filter, sort: "date", direction: "DESC" };
  const newestFirst = isNewestFirst(filter, criteria);
  /** The list newest first as it is now. */
  const now = async () => {
    // The words may have been read before a Scene came which is the first with a name.
    forgetLacks(host);
    const reading = readingOf(list, await sceneIndex(host).at());
    return { reading, question: await questionOf({ ...list, filter: newest }, reading, size, false) };
  };
  const target = page * size;
  let asTyped = cut.question.asTyped === true;
  const listed = async () => {
    const { question } = await now();
    asTyped = question?.asTyped === true;
    return Math.min(question?.count ?? 0, target);
  };
  const grows = () => !filter.q?.trim() || asTyped;
  const asked = await beside.now(list.answerBy ?? viewerAnswerBy(undefined, Date.now()), {
    async days() {
      const { reading, question } = await now();
      const ids = question ? await reading.ids(question, target - size, size) : [];
      const known = await reading.view.known(ids);
      return ids.map((id) => isoDate(known.get(id)?.released || undefined) ?? "");
    },
    listed,
    short: async () => (await listed()) < target && grows(),
    newestFirst,
    words: list.words,
  });
  // It has nothing to say of this list.
  if (!asked.asked) return null;
  if (asked.grew) forgetLacks(host);
  const more = asked.alone && (asked.more || asked.unheard) ? asked : undefined;
  const view = await sceneIndex(host).at();
  const out: Cut & { more?: Known } = { ...cut, ...(more ? { more } : {}) };
  if (view.mark !== cut.mark) {
    const reading = readingOf(list, view);
    const question = await questionOf(list, reading, size);
    if (question && page === 1) Object.assign(out, { question, reading, mark: view.mark, ...(await reading.fill(question, 0, size, [])) });
    else if (question) {
      const came = await cameSince(cut, { question, reading });
      if (came.length > 0) {
        out.question = { ...cut.question, parts: [...cut.question.parts, { ids: came }], count: cut.question.count + came.length };
        const rest = await cut.reading.fill(out.question, cut.end, size - cut.items.length, []);
        Object.assign(out, { ...rest, items: [...cut.items, ...rest.items] });
      }
    }
  }
  // The app would take it for the list's last while ThePornDB gets further; one that gets nowhere leaves the list as it is.
  const goesOn = more && asked.moved && (grows() || asked.unreached);
  if (out.items.length < size && goesOn && !list.shortPages && (page > 1 || (asked.narrowed && (await mayWaitForFirst(host, filter, criteria))))) throw new PageNotFoundYet();
  return out;
}

/** The Scenes of the list as it is now that it had not when page 1 was cut, in its order; none of a list too long to compare. */
async function cameSince(then: Pick<Cut, "question" | "reading">, now: Pick<Cut, "question" | "reading">): Promise<string[]> {
  if (Math.max(then.question.count, now.question.count) > MOST_COMPARED) return [];
  const all = async ({ question, reading }: Pick<Cut, "question" | "reading">) => {
    const ids: string[] = [];
    for (let at = 0; at < question.count; at += AT_ONCE_COMPARED) ids.push(...(await reading.ids(question, at, AT_ONCE_COMPARED)));
    return ids;
  };
  const had = new Set(await all(then));
  return (await all(now)).filter((id) => !had.has(id));
}

const keyOf = ({ host, filter, criteria }: IndexedList): string => {
  const { page: _page, ...unpaged } = filter;
  return `${PREFIX}${sha256Hex(JSON.stringify([viewerScope(host), unpaged, criteria])).slice(0, 32)}`;
};

const scrollsOf = async (host: Host, key: string): Promise<Scroll[]> => (await readJSON<Scroll[]>(host.kv, key, (v) => Array.isArray(v)).catch(() => null)) ?? [];

/** The scroll in place of `before`, or as a list's newest. Best effort: a page not noted is asked by its number. */
async function keepScroll(host: Host, key: string, scroll: Scroll, before?: Scroll): Promise<void> {
  try {
    const kept = await scrollsOf(host, key);
    const at = before ? kept.findIndex((s) => s.mark === before.mark && s.last === before.last) : -1;
    const next = at < 0 ? [scroll, ...kept].slice(0, MOST_SCROLLS) : kept.map((s, i) => (i === at ? scroll : s));
    await host.kv.put(key, JSON.stringify(next));
    if (at >= 0) return;
    const lists = (await readJSON<Record<string, number>>(host.kv, LISTS, (v) => typeof v === "object" && !Array.isArray(v)).catch(() => null)) ?? {};
    const newest = Object.entries({ ...lists, [key]: Date.now() }).sort(([, a], [, b]) => b - a);
    for (const [old] of newest.slice(MOST_LISTS)) await host.kv.delete(old);
    await host.kv.put(LISTS, JSON.stringify(Object.fromEntries(newest.slice(0, MOST_LISTS))));
  } catch {
    // Storage refuses: the next page starts where its number says.
  }
}

/** The index read for one answer, and the Scenes looked at for it. */
class Reading {
  readonly list: IndexedList;
  readonly view: IndexView;
  readonly until: number;
  /** Those the Viewer may see, as Ether holds them. */
  private readonly seen = new Map<string, Item>();
  /** Those passed over: hidden from the Viewer, gone at their source, or refused by Ether. */
  private readonly passed = new Set<string>();
  /** As their source gave them, not kept yet. */
  private readonly fetched = new Map<string, StashScene>();
  /** Those a source did not answer, or there was no time to keep. */
  private readonly unanswered = new Set<string>();
  /** Sources that answered nothing they were asked for: they are not asked again for this answer. */
  private readonly silent = new Set<string>();
  /** The last stretch of a query read, which the next often begins in. */
  private stretch: { part: Part; from: number; ids: string[] } | null = null;

  constructor(list: IndexedList, view: IndexView, until: number) {
    this.list = list;
    this.view = view;
    this.until = until;
  }

  /** A query as a part, with its count; its first `size` ids are read with it. */
  async part(query: KindBrowseQuery, any: KindBrowseQuery[], { listed, heldOnly }: Rows, size: number, random?: number): Promise<Part & { count: number }> {
    const asked = { query, any, count: 0, ...(random === undefined ? {} : { random }) };
    const { ids, count } = await this.ask(asked, { listed, heldOnly }, 0, size);
    const part = { ...asked, count };
    this.stretch = { part, from: 0, ids };
    return part;
  }

  private ask({ query, any, random }: Exclude<Part, { ids: string[] }>, { listed, heldOnly }: Rows, offset: number, limit: number) {
    return this.view.page({ query, sources: ofAnySource(any, heldOnly), listed, offset, limit, ...(random === undefined ? {} : { random }) });
  }

  /** The ids of a question's list from a place on. */
  async ids({ parts, ...rows }: Question, offset: number, limit: number): Promise<string[]> {
    const out: string[] = [];
    let at = offset;
    for (const part of parts) {
      const count = "ids" in part ? part.ids.length : part.count;
      if (out.length < limit && at < count) out.push(...(await this.idsIn(part, rows, at, Math.min(limit - out.length, count - at))));
      at = Math.max(0, at - count);
    }
    return out;
  }

  private async idsIn(part: Part, rows: Rows, at: number, limit: number): Promise<string[]> {
    if ("ids" in part) return part.ids.slice(at, at + limit);
    const read = this.stretch;
    if (read?.part === part && at >= read.from && at + limit <= read.from + read.ids.length) return read.ids.slice(at - read.from, at - read.from + limit);
    // The page after is asked next, for Background work.
    const { ids } = await this.ask(part, rows, at, 2 * limit);
    this.stretch = { part, from: at, ids };
    return ids.slice(0, limit);
  }

  /** Reads those of these Ether holds, and fetches the others, in one round. */
  async look(ids: string[]): Promise<void> {
    const known = (id: string) => this.seen.has(id) || this.passed.has(id) || this.fetched.has(id) || this.unanswered.has(id);
    const unknown = [...new Set(ids)].filter((id) => !known(id));
    if (unknown.length === 0) return;
    const { host, stashdb } = this.list;
    for (const item of await heldScenes(host, unknown)) this.seen.set(item.id, item);
    const missing = unknown.filter((id) => !this.seen.has(id));
    if (missing.length === 0) return;
    const asleep = missing.filter((id) => this.silent.has(sourceOfId(id)));
    for (const id of asleep) this.unanswered.add(id);
    const askable = missing.filter((id) => !this.unanswered.has(id));
    if (askable.length === 0) return;
    // Held, yet not shown to this Viewer: a Rule hides it. Ether is asked of each the index has as held, or it could be lost.
    for (const id of await heldSceneIds(host, [...(await markedHeld(host, askable))])) this.passed.add(id);
    const wanted = askable.filter((id) => !this.passed.has(id));
    // No more than there is time to keep, after a request of a second.
    const room = Math.max(0, Math.floor((this.until - Date.now() - 1_000) / WRITE_MS));
    const asked = wanted.slice(0, room);
    const got = asked.length > 0 ? await fetchById(host, asked, this.until - asked.length * WRITE_MS, stashdb) : new Map<string, StashScene | null>();
    const answered = new Set([...got.keys()].map(sourceOfId));
    for (const id of wanted) {
      const scene = got.get(id);
      if (scene) this.fetched.set(id, scene);
      else if (scene === null) this.passed.add(id);
      else {
        this.unanswered.add(id);
        if (asked.length < wanted.length || !answered.has(sourceOfId(id))) this.silent.add(sourceOfId(id));
      }
    }
  }

  /** The title of a Scene looked at, as its item has it. */
  titleOf = (id: string): string => this.seen.get(id)?.title ?? this.fetched.get(id)?.title ?? "";

  /** Keeps those of these Scenes that were fetched, and reads them back as the Viewer. */
  private async keep(ids: string[]): Promise<void> {
    const mine = ids.filter((id) => this.fetched.has(id));
    if (mine.length === 0) return;
    const { host } = this.list;
    try {
      await keepFetched(host, mine.map((id) => this.fetched.get(id)!), Date.now());
      for (const item of await heldScenes(host, mine)) this.seen.set(item.id, item);
      for (const id of mine) if (!this.seen.has(id)) this.passed.add(id);
    } catch {
      // Ether writes nothing now: as if its source had not answered.
      for (const id of mine) this.unanswered.add(id);
    }
    for (const id of mine) this.fetched.delete(id);
  }

  /**
   * A page's Scenes from `start` on, those `owed` first; `end`, the place the next page begins at; and what is owed then.
   * `unfinished`: it is not full, and the list has more.
   */
  async fill(question: Question, start: number, size: number, owed: string[]): Promise<{ items: Item[]; end: number; owed: string[]; unfinished: boolean }> {
    const items: Item[] = [];
    const left: string[] = [];
    /** Takes what can be shown of these, in order, until the page is full; answers how many were gone through. */
    const take = async (ids: string[]): Promise<number> => {
      await this.look(ids);
      await this.keep(ids);
      let gone = 0;
      for (const id of ids) {
        if (items.length === size) break;
        gone++;
        const item = this.seen.get(id);
        if (item) items.push(item);
        else if (!this.passed.has(id)) left.push(id);
      }
      return gone;
    };
    const later = owed.slice(await take(owed.slice(0, size)));
    let end = start;
    let ended = false;
    let most = size - items.length;
    // What is held of the page is shown even when the time is out.
    while (items.length < size && !ended && (end === start || Date.now() < this.until) && !(left.length > 0 && end - start >= LOOK_ON)) {
      const ids = await this.ids(question, end, Math.min(most, Math.max(size, MOST_AT_ONCE)));
      ended = ids.length === 0;
      end += await take(ids);
      // As many as fill it when as many are passed over as so far.
      const need = size - items.length;
      most = Math.max(need, Math.min(2 * most, Math.ceil((need * (end - start)) / Math.max(1, items.length))));
    }
    const all = [...left, ...later];
    return { items, end, owed: all.slice(0, LOOK_ON), unfinished: items.length < size && (!ended || all.length > 0) };
  }
}

/** What a plan asks of the index, or null when Ether answers it. `titled`: the Scene whose title is typed is looked for, which may be fetched. */
async function questionOf(list: IndexedList, reading: Reading, size: number, titled = true): Promise<Question | null> {
  const plan = await list.plan(reading.view, list.filter);
  if (!plan) return null;
  const { host, filter } = list;
  const filters = await readFilters(host);
  const listed = filters.list;
  const rowsAsked: Rows = { listed, heldOnly: (await heldOnlySources(host)).filter((source) => source !== "stashdb" || !list.stashdb) };
  const any = await rowsListed(host, reading.view, filters, list.touched);
  const seed = randomSeed(filter.sort, { page: filter.page ?? 1, perPage: filter.per_page ?? 25 });
  const asked = (query: KindBrowseQuery, rows = any) => reading.part(query, rows, rowsAsked, size, seed ?? undefined);
  const question = (parts: Part[], answeredBy: AnsweredBy, asTyped = false): Question => ({ parts, ...rowsAsked, ...(asTyped ? { asTyped } : {}), answeredBy, count: parts.reduce((n, p) => n + ("ids" in p ? p.ids.length : p.count), 0) });

  if (plan.order && plan.rest) {
    // Those with a value of the Viewer's own first, in its order.
    const { ids } = await reading.view.page({ query: plan.query, sources: ofAnySource(any, rowsAsked.heldOnly), listed, offset: 0, limit: plan.order.length });
    const found = new Set(ids);
    return question([{ ids: plan.order.filter((id) => found.has(id)) }, await asked(plan.rest)], "read");
  }

  const { plain } = plan;
  if (!plain) {
    if (plan.empty) return question([], "read");
    if (seed === null && plan.query.sort === "index:asc") {
      // Shortest first: those of unknown length have 0 there, and come last.
      const lengths = (blank: boolean) => asked(bothOf(plan.query, { empty: { duration: blank } }));
      const known = await lengths(false);
      const unknown = await lengths(true);
      return question([known, unknown], "read");
    }
    return question([await asked(plan.byAge ? { ...plan.query, sort: plan.byAge === "youngest" ? "field:youngest:asc" : "field:oldest:desc" } : plan.query)], "read", Boolean(plan.query.query));
  }

  /** The reading's Scenes, with those of the words as typed when it may have missed some (`ScenePlan.typedToo`), else the words' alone; without the first ones. */
  const main = async (firsts: string[]): Promise<{ part: (Part & { count: number }) | null; by: AnsweredBy; asTyped: boolean }> => {
    const less = (q: KindBrowseQuery): KindBrowseQuery => (firsts.length > 0 ? bothOf(q, { excludeFacets: { stashId: firsts } }) : q);
    const read = plan.empty ? null : await asked(less(plan.query));
    if (read && read.count > 0) {
      if (!plan.typedToo || seed !== null || plain.empty) return { part: read, by: "read", asTyped: false };
      // One list in the order asked: a row passes when either query lists it.
      const { sort } = plan.query;
      return { part: await asked({ ...(sort ? { sort } : {}) }, [plan.query, plain.query].flatMap((q) => any.map((rows) => less(bothOf(q, rows))))), by: "read", asTyped: true };
    }
    return plain.empty ? { part: read, by: "read", asTyped: false } : { part: await asked(less(plain.query)), by: "typed", asTyped: true };
  };
  const found = await main([]);
  const firsts = titled && seed === null && !plain.empty && plain.query.query ? await firstOf(list, reading, plan, any, rowsAsked, async () => (found.part ? await reading.ids(question([found.part], found.by), 0, size) : [])) : [];
  if (firsts.length === 0) return question(found.part ? [found.part] : [], found.by, found.asTyped);
  const { part, asTyped } = await main(firsts);
  return question([{ ids: firsts }, ...(part ? [part] : [])], "title", asTyped);
}

/** The Scenes a search shows first: those whose title it is, then the Local Scenes with its words, which have few Tags for a reading to find them by (`title-search.ts`). */
async function firstOf({ host }: IndexedList, reading: Reading, plan: ScenePlan, any: KindBrowseQuery[], { listed, heldOnly }: Rows, page: () => Promise<string[]>): Promise<string[]> {
  // Best first, whatever the list's sort.
  const { sort: _sort, ...query } = plan.plain!.query;
  const best = async (q: KindBrowseQuery, limit: number) => (await reading.view.page({ query: q, sources: ofAnySource(any, heldOnly), listed, offset: 0, limit })).ids;
  const typed = plan.typed ?? "";
  const titled: string[] = [];
  if (mayBeTitle(typed, plan.leftText ?? false, plan.notTitle ?? false)) {
    const ids = await best(query, TITLES_READ);
    // The page's own Scenes are asked for in the same round.
    await reading.look([...ids, ...(await page())]);
    titled.push(...ids.filter((id) => isTitleOf(typed, reading.titleOf(id))));
  }
  const local = (await hasLocalScenes(host).catch(() => false)) ? await best(bothOf(query, { facets: { [LOCAL_SCENE_FIELD]: ["yes"] } }), MAX_TITLE_FIRST) : [];
  return [...new Set([...titled, ...local])].slice(0, MAX_TITLE_FIRST);
}
