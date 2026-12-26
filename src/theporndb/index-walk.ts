// ThePornDB's studio Scenes read into the Scene index (ADR-0010; docs/scene-index/spec.md, "Filling
// it"), once its list of sites says what to ask for (`index-studios.ts`).
//
// - **By rounds:** every list's first page, its newest 25, then every list's second, and so on, so
//   the newest Scenes of every Studio come first, and what is left out for want of room is the oldest.
// - **A request a step,** at ThePornDB's pace. Its place is one storage key, written once a step after
//   the page is in the index, so a step cut short reads its page again. The lists are kept 500 a key, this
//   round's and the next one's apart, so a page costs no write of them.
// - **A list past ThePornDB's 10,000** goes on by date from its oldest day reached, as a history does
//   (`history.ts`): that day's Scenes are read twice, and a list 10,000 of whose Scenes share a day goes on
//   from the day before.
// - **A page moves under the walk** between two rounds, hours apart. A Scene added is read by the changes
//   (`index-changes.ts`), and those it moves down are read twice; one deleted moves the rest up, and the first of
//   the next page is not read. The walk does not look for those: they are few, and
//   any change to one brings it in.
// - **Left out:** what a single creator puts out (`namedAfterItsPerformer`, `oneCreatorIn`), whatever "Creator sites" says,
//   JAV titles and movies, and a Scene Merged into StashDB's.

import { indexWalked } from "../catalogue/index-writes.ts";
import type { Host, KvService } from "../host.ts";
import type { StashPerformerRef, StashScene } from "../stashdb/client.ts";
import { readApiKey } from "../stashdb/key.ts";
import { LAST_PAGE, PER_PAGE, RESULT_CAP, ThePornDBError, type ThePornDB, type TpdbScene } from "./client.ts";
import { readList, writeList, type SceneList } from "./index-sites.ts";
import type { Rounds, ThePornDBIndex } from "./index-state.ts";
import { forgetPages, noteCreatorsOwn, sortStudios, type Walked } from "./index-studios.ts";
import { besides, leaveOutPage } from "./left-out.ts";
import { mergedInto } from "./merged.ts";
import { withStashDbPerformers } from "./performer-pairs.ts";
import { readPair } from "./performer-pair-store.ts";
import { namedAfterItsPerformer, oneCreatorIn } from "./single-creator.ts";
import { sceneFromThePornDB, TPDB_QUERY } from "./source.ts";
import { withStashDbTags } from "./tags.ts";

export const LISTS_PREFIX = "theporndb/index/lists/";
/** Lists kept in one key. */
const LISTS_A_KEY = 500;

const listsKey = (round: number, part: number) => `${LISTS_PREFIX}${round % 2}/${part}`;
const readPart = async (kv: KvService, round: number, part: number): Promise<string[]> => ((await kv.get(listsKey(round, part))) || "").split(" ").filter((l) => l !== "");

/** Deletes what the walk alone needed. */
export async function forgetWalk(kv: KvService): Promise<void> {
  await forgetPages(kv);
  for (const key of (await kv.list(LISTS_PREFIX)) ?? []) await kv.delete(key);
}

/** The first round begun, of the sites read. */
export async function firstRound(host: Host, _: ThePornDB, state: ThePornDBIndex): Promise<Walked> {
  const { lists, platforms } = await sortStudios(host, state);
  const parts = Math.ceil(lists.length / LISTS_A_KEY);
  for (let k = 0; k < parts; k++) await host.kv.put(listsKey(1, k), lists.slice(k * LISTS_A_KEY, (k + 1) * LISTS_A_KEY).join(" "));
  await forgetPages(host.kv);
  const { studios: __, ...rest } = state;
  const rounds: Rounds = { round: 1, part: 0, at: 0, parts, nextParts: 0, next: [], lists: lists.length, asked: 0, pages: 0, single: { asked: 0, pages: 0 } };
  return { state: { ...rest, platforms, rounds } };
}

interface ScenesPage {
  rows: TpdbScene[];
  last: number;
  total: number;
}

async function scenesPage(tpdb: ThePornDB, list: SceneList, page: number): Promise<ScenesPage> {
  const of = list.kind === "n" ? TPDB_QUERY.site(list.site) : TPDB_QUERY.siteAlone(list.site);
  const upTo = list.upTo ? TPDB_QUERY.releasedUpTo(list.upTo.date, list.upTo.operation) : {};
  const answer = await tpdb.get<{ data?: TpdbScene[]; meta?: { last_page?: number; total?: number } }>("/scenes", { ...of, ...upTo, ...TPDB_QUERY.newestReleased, page, per_page: PER_PAGE });
  if (!Array.isArray(answer?.data)) throw new ThePornDBError("bad_response", "ThePornDB answered /scenes without a list");
  return { rows: answer.data, last: Math.min(Number(answer.meta?.last_page) || page, LAST_PAGE), total: Number(answer.meta?.total) || 0 };
}

/** The list as the next round asks for it; null when this was its last page. */
function nextOf(list: SceneList, page: number, got: ScenesPage, round: number, since: string | undefined): string | null {
  const days = got.rows.flatMap((r) => (r.date ? [r.date] : []));
  if (got.rows.length === 0 || (since && days.some((d) => d < since))) return null;
  if (page < got.last) return writeList(list);
  if (page < LAST_PAGE || got.total < RESULT_CAP || days.length === 0) return null;
  const date = days.reduce((a, b) => (a < b ? a : b));
  // A whole pass on one day: that day has more than ThePornDB lists, and the walk goes on before it.
  return writeList({ ...list, from: round, upTo: { date, operation: list.upTo?.date === date ? "<" : "<=" } });
}

/** One page of the list whose turn it is. */
export async function roundPage(host: Host, tpdb: ThePornDB, state: ThePornDBIndex, now: number): Promise<Walked> {
  const r = state.rounds!;
  const lists = await readPart(host.kv, r.round, r.part);
  const text = lists[r.at];
  if (text === undefined) return { state: await turned(host, state, r, 0) };
  const list = readList(text);
  const page = r.round - list.from;
  let got: ScenesPage;
  let failed = false;
  try {
    got = await scenesPage(tpdb, list, page);
  } catch (caught) {
    const what = `the Scenes of its site number ${list.site}`;
    const again = { list: text, page };
    const left = await leaveOutPage(
      host,
      "index",
      { page: { id: `list/${text}/${page}`, what: `page ${page} of ${what}`, again }, whole: { id: `list/${text}`, what, again } },
      caught,
      now,
      async () => (await scenesPage(besides(tpdb), list, page + 1)).rows.length >= 0,
      async () => Array.isArray((await besides(tpdb).get<{ data?: unknown }>("/scenes", { page: 1 }))?.data),
    );
    if (left === null) throw caught;
    if (typeof left !== "string") return { step: left };
    failed = true;
    got = { rows: [], last: left === "page" ? page + 1 : page, total: 0 };
  }

  const scenes = got.rows.map(sceneFromThePornDB);
  const single = r.round === 1 && list.kind !== "n";
  const site = got.rows[0]?.site?.uuid;
  if (list.kind === "c" && page === 1 && site && (oneCreatorIn(got.rows) || scenes.every(namedAfterItsPerformer))) {
    await noteCreatorsOwn(host, site);
    return { state: await turned(host, state, { ...r, at: r.at + 1, asked: r.asked + 1, ...(single ? { single: { ...r.single, asked: r.single.asked + 1 } } : {}) }, lists.length) };
  }
  const read = await indexThePornDBScenes(host, scenes, now);
  const next = failed ? (page < got.last ? text : null) : nextOf(list, page, got, r.round, state.since);
  const pagesAfter = page === 1 && next !== null ? got.last - 1 : 0;
  const after: Rounds = {
    ...r,
    at: r.at + 1,
    asked: r.asked + 1,
    next: next === null ? r.next : [...r.next, next],
    pages: Math.max(0, r.pages - (page === 1 ? 0 : 1)) + pagesAfter,
    ...(single ? { single: { asked: r.single.asked + 1, pages: r.single.pages + pagesAfter } } : {}),
  };
  return { state: await turned(host, { ...state, read: state.read + read }, after, lists.length) };
}

/** The walk with this list done: what is due to be stored stored, and the next part or round begun, or the walk ended. `length`: how many lists this part has. */
async function turned(host: Host, state: ThePornDBIndex, given: Rounds, length: number): Promise<ThePornDBIndex> {
  let r = given;
  const partOver = r.at >= length;
  const roundOver = partOver && r.part + 1 >= r.parts;
  if (r.next.length >= LISTS_A_KEY || (roundOver && r.next.length > 0)) {
    await host.kv.put(listsKey(r.round + 1, r.nextParts), r.next.join(" "));
    // Every part but a round's last is full.
    r = { ...r, next: [], nextParts: r.nextParts + 1, going: r.nextParts * LISTS_A_KEY + r.next.length };
  }
  if (!partOver) return { ...state, rounds: r };
  if (!roundOver) return { ...state, rounds: { ...r, part: r.part + 1, at: 0 } };
  if (r.nextParts > 0) {
    const { going, ...rest } = r;
    return { ...state, rounds: { ...rest, round: r.round + 1, part: 0, at: 0, parts: r.nextParts, nextParts: 0, lists: going ?? 0, asked: 0 } };
  }
  await forgetWalk(host.kv);
  const { rounds: _, since: __, ...rest } = state;
  return { ...rest, walked: true };
}

/** A page left out before, asked for once more: its Scenes, as they are there now, put in the index. */
export async function pageAgain(host: Host, tpdb: ThePornDB, again: { list: string; page: number }, now: number): Promise<void> {
  await indexThePornDBScenes(host, (await scenesPage(tpdb, readList(again.list), again.page)).rows.map(sceneFromThePornDB), now);
}

/** Puts these ThePornDB Scenes in the index but those left out; how many it put. */
export async function indexThePornDBScenes(host: Host, scenes: StashScene[], now: number): Promise<number> {
  const studios = scenes.filter((s) => !s.sceneType && !namedAfterItsPerformer(s));
  const merged = await mergedInto(host.kv, studios.map((s) => s.id));
  const kept = studios.filter((s) => !merged.has(s.id.toLowerCase()));
  if (kept.length > 0) await indexWalked(host, "theporndb", await withKnownPairs(host, await withStashDbTags(host, kept, now)));
  return kept.length;
}

/** Performers already paired with StashDB's named as those are, as a Scene kept in Ether has them. No new pairing is looked for: that asks StashDB for each. */
export async function withKnownPairs(host: Host, scenes: StashScene[]): Promise<StashScene[]> {
  if (!(await readApiKey(host))) return scenes;
  const ids = [...new Set(scenes.flatMap((s) => s.performers.map(({ performer }) => performer.id)))];
  const pairs = await Promise.all(ids.map((id) => readPair(host.kv, id)));
  const twins = new Map<string, StashPerformerRef>(pairs.flatMap((pair, i) => (pair?.stashdb ? [[ids[i]!, pair.stashdb] as const] : [])));
  return scenes.map((s) => withStashDbPerformers(s, twins));
}
