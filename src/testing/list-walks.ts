// Lists walked as StashFlow scrolls them, to their end, over random worlds of both sources (#208): each source's
// Scenes as dense in time as it likes, slow rounds, a source refusing now and then, Background work between the
// pages or stopped midway, a Viewer who waits or does not. What a walk must hold is `faultsOf`.

import { KIND } from "../catalogue/kind.ts";
import { handle } from "../plugin.ts";
import type { StashScene } from "../stashdb/client.ts";
import { before, later, listedOn, ROOFTOP, studioId, T0, type Listed, type World } from "./both-sources.ts";
import { tpdbUuid } from "./fake-theporndb.ts";
import { REAL_COSTS } from "./real-costs.ts";
import { runBackgroundWork, STASH_GRAPHQL, withClock } from "./theporndb-install.ts";

/** `sorted`: a Tag's by title; `phrase`: a search whose words are a Tag's name; `narrowed`: one with a filter no source answers. */
export const WALKS = ["studio", "tag", "sorted", "search", "phrase", "narrowed"] as const;
export type WalkKind = (typeof WALKS)[number];

export interface Row {
  id: string;
  title: string;
  date: string;
}
export interface Page {
  count: number;
  scenes: Row[];
  /** The error's, when it is one. */
  code?: string;
  took: number;
  stashdb: number;
  theporndb: number;
}

const SCENES = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { id title date } } }";
export const PAGE_SIZE = 40;

/** A page as StashFlow asks for it, and what it cost. */
export async function askPage(w: World, page: number, filter: object, criteria: object = {}): Promise<Page> {
  w.asked = {};
  const start = Date.now();
  const variables = { filter: { page, per_page: PAGE_SIZE, sort: "date", direction: "DESC", ...filter }, scene_filter: criteria };
  const reply = await handle({ method: "POST", path: STASH_GRAPHQL, headers: { "X-Ether-Viewer": "12" }, body: JSON.stringify({ operationName: "FindScenes", query: SCENES, variables }) }, w.h);
  const body = (typeof reply.body === "string" ? JSON.parse(reply.body) : reply.body) as { data?: { findScenes: Page }; errors?: { extensions?: { code: string } }[] };
  const { ThePornDB: theporndb = 0, ...stashdb } = w.asked;
  const got = { count: 0, scenes: [], ...body.data?.findScenes, ...(body.errors ? { code: body.errors[0]!.extensions?.code ?? "?" } : {}), took: Date.now() - start, theporndb, stashdb: Object.values(stashdb).reduce((a, b) => a + b, 0) };
  if (process.env.WALK_PAGES) console.log(`p${page}: ${got.took} ms, ${got.scenes.length} of ${got.count} ${got.code ?? ""}, ${got.scenes.filter((s) => s.id.startsWith("tpdb-")).length} ThePornDB's, ThePornDB ${theporndb}, StashDB ${got.stashdb} ${JSON.stringify(stashdb)} ${got.scenes[0]?.date} ${got.scenes.at(-1)?.date}`);
  return got;
}

/** What Ether's text search gives at most. */
const MOST_FOUND = 1_000;
/** Pages walked at most. */
const MOST_PAGES = 30;
/** Asks of one page in a row that kept no Scene more and were not found yet, after which it never comes; of sources that refuse now and then, each time they get further without one, more. */
const NEVER = 5;
const NEVER_NOW_AND_THEN = 12;
/** Times a Viewer opens a list again whose first page is short as its sources are slow. */
const OPENED_AGAIN = 5;

export interface Walk {
  /** What is wrong with it; none: nothing. */
  faults: string[];
  pages: Page[];
  notYet: number;
  opened: number;
  /** A source's Scenes were not all on it, which refused or was slow: it was opened again. */
  parted: boolean;
  /** The second page began above the first one's end, its sources slow. */
  wentBack: boolean;
  /** What of the world it was, for a fault's report. */
  said: string;
}

function randomOf(seed: number): () => number {
  let s = seed * 7919 + 17;
  const next = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let i = 0; i < 5; i++) next();
  return next;
}

/** A name of letters alone that is no other's. */
function nameOf(i: number): string {
  let name = "";
  for (let n = i + 702; n > 0; n = Math.floor(n / 26)) name = String.fromCharCode(97 + (n % 26)) + name;
  return `Zed ${name}`;
}

/** Each Scene with a Performer of its own, the same on both sources. */
function ownPerformers(w: World): void {
  const numbers = new Map<string, number>();
  const numberOf = (title: string) => numbers.get(title) ?? (numbers.set(title, numbers.size), numbers.size - 1);
  for (const s of w.db.scenes) {
    const k = numberOf(s.title!);
    s.performers = [{ as: null, performer: { ...s.performers[0]!.performer, id: `6a0c2b1e-0000-4000-8000-${String(700_000 + k).padStart(12, "0")}`, name: nameOf(k) } }];
  }
  for (const s of w.tpdb.scenes) {
    const k = numberOf(s.title);
    const [p] = s.performers;
    s.performers = [{ ...p!, id: tpdbUuid(800_000 + k, 3), _id: 800_000 + k, name: nameOf(k), parent: { ...p!.parent!, id: tpdbUuid(900_000 + k, 2), _id: 900_000 + k, name: nameOf(k) } }];
  }
}

const WORDS = "Harbour Light";
const LONG = { duration: { value: 1_000, modifier: "GREATER_THAN" } };
const TAGGED = { tags: { value: [ROOFTOP.id], modifier: "INCLUDES_ALL", depth: 0 } };

/** One source answering nothing for long: from before the page `from` is asked, to before the page `until`. */
export interface Outage {
  source: "stashdb" | "theporndb";
  from: number;
  until: number;
}
export const OUTAGES: Outage[] = (["theporndb", "stashdb"] as const).flatMap((source) => [[1, Infinity], [2, Infinity], [4, Infinity], [2, 5]].map(([from, until]) => ({ source, from: from!, until: until! })));

/** The list of this kind in the world of this seed, scrolled until a page is not full. */
export async function walked(kind: WalkKind, seed: number, outage?: Outage): Promise<Walk> {
  let out: Walk | undefined;
  await withClock(T0, async () => void (out = await walk(kind, seed, outage)))();
  return out!;
}

/** How a source is down: it never answers, or with an error. */
export const DOWN = ["time", 401, 429, 503] as const;

/** Takes a source down until it is `up`. */
export function goesDown(w: World, source: Outage["source"], how: (typeof DOWN)[number]): void {
  if (source === "stashdb") Object.assign(w, how === "time" ? { stashdbMs: 60_000 } : { down: true, refusal: how });
  else if (how === "time") w.theporndbMs = 60_000;
  else if (how === 429) w.tpdb.refuseAll = true;
  else w.tpdb.broken = () => how;
}

/** Both answer, in this time. */
export function up(w: World, stashdbMs: number = REAL_COSTS.roundMs, theporndbMs: number = REAL_COSTS.thePornDbMs): void {
  Object.assign(w, { down: false, stashdbMs, theporndbMs });
  Object.assign(w.tpdb, { down: null, refuseAll: false, broken: null });
}

async function walk(kind: WalkKind, seed: number, outage?: Outage): Promise<Walk> {
  const random = randomOf(seed);
  const pick = <T>(of: T[]): T => of[Math.floor(random() * of.length)]!;
  const upTo = (n: number) => Math.floor(random() * n);
  const searched = kind === "search" || kind === "phrase" || kind === "narrowed";
  const scenes: Listed[] = [];
  /** `n` Scenes, about `rate` a day back from a day of these. */
  const dense = (rate: number, n: number, scene: (i: number, date: string) => Listed) => {
    let day = upTo(3);
    for (let i = 0; i < n; i++) {
      scenes.push(scene(i, before(day)));
      while (random() > rate / (rate + 1)) day++;
    }
  };
  const rates = [0.3, 1, 3, 12, 40];
  const words = searched ? `${WORDS} ` : "";
  const byTag = kind === "narrowed" && random() < 0.5;
  const ofTag = kind === "phrase" ? random() : 0;
  // As ThePornDB's are: most Scenes of a Tag's page of a Studio no page had before.
  const studios = kind === "studio" ? 9 : pick([9, 900]);
  const listed = () => ({ studio: 2 + upTo(studios), tagged: byTag ? random() < 0.5 : kind === "phrase" ? random() < ofTag : !searched && kind !== "studio", ...(kind === "studio" ? { parent: 1 } : {}) });
  if (kind === "studio") {
    scenes.push({ title: "Own first", date: "2013-01-01", on: "stashdb", studio: 1 });
    dense(0.1, upTo(40), (i, date) => ({ title: `Own ${i}`, date, on: "stashdb", studio: 1 }));
  }
  dense(pick(rates), upTo(700), (i, date) => ({ title: `${words}Stash ${i}`, date, on: kind !== "studio" && random() < 0.2 ? "both" : "stashdb", ...listed() }));
  if (kind !== "studio") dense(pick(rates), upTo(500), (i, date) => ({ title: `${words}Porn ${i}`, date, on: "theporndb", ...listed() }));
  // The first has the Tag asked for: StashDB knows it in every world.
  if (searched) dense(2, 400, (i, date) => ({ title: `Harbour ${i}`, date, on: "stashdb", studio: 1_001 + (i % 9), tagged: byTag && i === 0 }));
  const w = listedOn(scenes);
  ownPerformers(w);
  if (kind === "phrase") w.db.tagAliases = { [ROOFTOP.name]: [WORDS] };
  const short = new Set(kind === "narrowed" && !byTag ? scenes.filter(() => random() < 0.6).map((s) => s.title) : []);
  for (const s of [...w.db.scenes, ...w.tpdb.scenes]) if (short.has(s.title!)) s.duration = 600;
  /** Those only StashDB has that stand past what is read of its answer. */
  const past = searched ? foundByAnyWord(w, pick([0, 1, 3]), random) : new Set<string>();

  const background = pick(["none", "none", "some", "after the first"]);
  const slow = pick([false, false, true]);
  const refuses = pick([false, false, true]);
  if (slow) Object.assign(w, { stashdbMs: 1_200, searchMs: 4_000 });
  const filter = searched ? { q: WORDS } : kind === "sorted" ? { sort: "title", direction: "ASC" } : {};
  const criteria = kind === "studio" ? { studios: { value: [studioId(1)], modifier: "INCLUDES", depth: null } } : kind === "search" || kind === "phrase" ? {} : kind === "narrowed" && !byTag ? LONG : TAGGED;

  const faults: string[] = [];
  let notYet = 0;
  let opened = 0;
  const { stashdbMs, theporndbMs } = w;
  const how = pick([...DOWN]);
  /** Between two asks: `trouble` as the world has it, or none. */
  const between = async (page: number, trouble: boolean) => {
    later(pick([500, 3_000, 12_000]));
    up(w, stashdbMs, theporndbMs);
    if (trouble && outage && page >= outage.from && page < outage.until) goesDown(w, outage.source, how);
    if (trouble && !outage && refuses && random() < 0.3) {
      if (random() < 0.5) w.down = true;
      else w.tpdb.down = "no answer";
    }
    if (background === "some" && random() < 0.5) await runBackgroundWork(w, 1 + upTo(5));
  };
  const scroll = async (trouble: boolean): Promise<{ pages: Page[]; ended: boolean; held: Set<string> }> => {
    const pages: Page[] = [];
    const shown = new Set<string>();
    let inARow = 0;
    let ended = false;
    let held = new Set<string>();
    await between(1, trouble);
    for (let page = 1; page <= MOST_PAGES && !ended; ) {
      const got = await askPage(w, page, filter, criteria);
      held = new Set(w.h.storedItems(KIND).map((i) => i.title));
      // With nothing kept yet, StashDB alone can say what the Tag or Studio asked for is.
      if (got.code === "INTERNAL" && page === 1 && (w.down || w.stashdbMs > stashdbMs) && held.size === 0) break;
      if (got.took > 13_000) faults.push(`page ${page} took ${got.took} ms`);
      const again = !got.code && page > 1 && random() < 0.1 ? await askPage(w, page, filter, criteria) : null;
      if (again && again.scenes.map((s) => s.id).join() !== got.scenes.map((s) => s.id).join() && got.scenes.length === PAGE_SIZE) faults.push(`page ${page} is another asked again`);
      if (got.code) {
        if (got.code !== "PAGE_NOT_FOUND_YET") faults.push(`page ${page}: ${got.code}`);
        notYet++;
        inARow = held.size > shown.size ? 0 : inARow + 1;
        for (const title of held) shown.add(title);
        if (page === 1 && ++firstNotYet > 1) faults.push("page 1 not found yet twice");
        if (inARow > (refuses && !outage ? NEVER_NOW_AND_THEN : NEVER)) {
          faults.push(`page ${page} never comes`);
          break;
        }
        await between(page, trouble);
        continue;
      }
      inARow = 0;
      // The app takes it for the whole list: a Viewer who misses some opens it again.
      if (page === 1 && got.scenes.length < PAGE_SIZE && openedAgain < OPENED_AGAIN) {
        openedAgain++;
        opened++;
        later(12_000);
        await between(page, trouble);
        continue;
      }
      pages.push(again ?? got);
      ended = got.scenes.length < PAGE_SIZE;
      page++;
      await between(page, trouble);
      if (background === "after the first" && page === 2 && !refuses && !outage) await runBackgroundWork(w, 60);
    }
    return { pages, ended, held };
  };
  let firstNotYet = 0;
  let openedAgain = 0;
  const want = scenes.filter((s) => (s.on === "both" || !past.has(s.title)) && s.title.startsWith(words) && !short.has(s.title) && (!byTag || s.tagged));
  /** The list's faults when every source had its say. */
  const inFull = ({ pages, ended }: { pages: Page[]; ended: boolean }) => {
    // A first page whose sources took all its time shows what is held though one did not get as far, and the next begins where the sources are.
    const wentBack = (slow || searched) && pages.length > 1 && pages[1]!.scenes[0] !== undefined && pages[1]!.scenes[0].date > (pages[0]!.scenes.at(-1)?.date ?? "9");
    return { wentBack, faults: faultsOf(pages, want, ended, { ...(wentBack ? { back: PAGE_SIZE } : {}), inOrder: kind !== "sorted", most: searched ? MOST_FOUND : Infinity, late: searched }) };
  };
  const got = await scroll(true);
  let { faults: wrong, wentBack } = inFull(got);
  // A source that refused, or was slow for long, may have none of its Scenes on it: the others' are, and what is held; opened again, all.
  const parted = wrong.length > 0 && (refuses || slow || outage !== undefined);
  if (parted) {
    faults.push(...withoutSome(got, want, outage?.source === "theporndb" && !slow, past));
    later(10 * 60_000);
    openedAgain = 0;
    ({ faults: wrong, wentBack } = inFull(await scroll(false)));
    wrong = wrong.map((fault) => `opened again: ${fault}`);
  }
  faults.push(...wrong);
  return { faults, pages: got.pages, notYet, opened, parted, wentBack: wentBack && kind !== "sorted", said: `${kind} ${seed}: ${got.pages.length} pages of ${want.length} Scenes, Background work ${background}${slow ? ", slow" : ""}${outage ? `, ${outage.source} down (${how}) from page ${outage.from} to ${outage.until}` : refuses ? ", refusing" : ""}` };
}

/** What is wrong with a list a source took no part in to its end: a Scene twice, one held that it did not show, and with StashDB `up` all along one of its Scenes missing, but for those `past` what is read of its answer. */
function withoutSome({ pages, ended, held }: { pages: Page[]; ended: boolean; held: Set<string> }, want: Listed[], isUp: boolean, past: ReadonlySet<string>): string[] {
  const rows = pages.flatMap((p) => p.scenes);
  if (rows.length >= MOST_FOUND) return [];
  const titles = new Set(rows.map((r) => r.title));
  const out: string[] = [];
  const say = (n: number, what: string) => void (n > 0 && out.push(`${n} ${what}`));
  say(rows.length - titles.size, "twice");
  if (!ended) return out;
  say(want.filter((s) => held.has(s.title) && !titles.has(s.title)).length, "held and passed over");
  if (isUp) say(want.filter((s) => s.on !== "theporndb" && !past.has(s.title) && !titles.has(s.title)).length, "of StashDB's passed over");
  return out;
}

/** StashDB's search as it answers: those with both words shuffled, `among` others after each, then the others; the titles past the `MOST_FOUND` first. ThePornDB's finds any word too. */
function foundByAnyWord(w: World, among: number, random: () => number): Set<string> {
  w.tpdb.anyWord = true;
  const right = w.db.scenes.filter((s) => s.title!.startsWith(WORDS)).map((s) => [random(), s] as const).sort(([a], [b]) => a - b);
  const others = w.db.scenes.filter((s) => !s.title!.startsWith(WORDS));
  const found: StashScene[] = [];
  for (const [, s] of right) found.push(s, ...others.splice(0, among));
  found.push(...others);
  w.db.searchScenePage = async (_term, page, size) => ({ count: found.length, scenes: found.slice((page - 1) * size, page * size) });
  return new Set(found.slice(MOST_FOUND).map((s) => s.title!));
}

/**
 * What is wrong with a list as its pages showed it: a Scene twice, one out of its order (`back`: the one row that may be
 * newer than the row before it; `late`: Scenes of ThePornDB's that a page of its best had after the Viewer was past
 * them come last, once those only StashDB has are all shown), one not of the list, one passed over (all of them once it `ended`, but for more than
 * `most`), or at its end a count that is not its Scenes'.
 */
function faultsOf(pages: Page[], want: Listed[], ended: boolean, { inOrder, most, back, late }: { inOrder: boolean; most: number; back?: number | undefined; late: boolean }): string[] {
  const rows = pages.flatMap((p) => p.scenes);
  const titles = new Set(rows.map((r) => r.title));
  const wanted = new Set(want.map((s) => s.title));
  const out: string[] = [];
  const say = (n: number, what: string) => void (n > 0 && out.push(`${n} ${what}`));
  say(rows.length - titles.size, "twice");
  const ofBoth = new Set(want.filter((s) => s.on !== "stashdb").map((s) => s.title));
  const lastOfStashDB = rows.map((r) => ofBoth.has(r.title)).lastIndexOf(false);
  if (inOrder) say(rows.filter((r, i) => i > 0 && i !== back && !(late && i > lastOfStashDB) && r.date > rows[i - 1]!.date).length, "out of order");
  say(rows.filter((r) => !wanted.has(r.title)).length, "not of the list");
  const last = rows.at(-1)?.date ?? "9";
  if (rows.length < most) say(want.filter((s) => !titles.has(s.title) && (ended || (inOrder && s.date > last))).length, "passed over");
  if (ended && pages.at(-1)!.count !== rows.length) out.push(`counted ${pages.at(-1)!.count} of ${rows.length}`);
  return out;
}
