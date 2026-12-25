// Lookups' cases (`lookups/lookups.ts`), run against each adapter with the same Scenes, through
// StashFlow's FindScenes as a Viewer sends it: `test/lookups.test.ts` runs them for ThePornDB, and
// StashDB's adapter joins it there. An adapter's test builds its install and fake from
// `LOOKUP_WORLD` and says how StashFlow names the world's Studios and Performer.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { handle } from "../plugin.ts";
import type { MemoryHost } from "./memory-host.ts";
import { runBackgroundWork, STASH_GRAPHQL, stashGraphQL, withClock } from "./theporndb-install.ts";

/** The world's today: the lists' Scenes are dated before it, the upcoming ones after. */
export const LOOKUP_T0 = Date.parse("2026-12-18T10:00:00Z");

/** A Scene as each adapter's fake is built from. */
export interface LookupScene {
  /** A number unique in the world, for the fake's ids. */
  n: number;
  title: string;
  date: string;
  studio: "harbour" | "dawn";
  /** Whether the world's one Performer is in it. */
  withPerformer: boolean;
  /** Whether it carries the world's one Tag ("Rooftop": every Harbour Scene without the Performer). */
  withTag: boolean;
}

const dayBefore = (days: number) => new Date(Date.UTC(2026, 10, 30) - days * 86_400_000).toISOString().slice(0, 10);
const dayAfter = (days: number) => new Date(Date.UTC(2026, 11, 19) + days * 86_400_000).toISOString().slice(0, 10);
const two = (i: number) => String(i).padStart(2, "0");

/**
 * Harbour: 70 Scenes, "Harbour Nights 01" the newest, a day apart; the Performer in the odd ones,
 * the Tag on the even ones.
 * Dawn: 13 Scenes dated after today (the keep leaves them out) newest, then 40 before it.
 */
export const LOOKUP_WORLD: LookupScene[] = [
  ...Array.from({ length: 70 }, (_, i) => ({ n: 1 + i, title: `Harbour Nights ${two(i + 1)}`, date: dayBefore(i), studio: "harbour" as const, withPerformer: i % 2 === 0, withTag: i % 2 === 1 })),
  ...Array.from({ length: 13 }, (_, i) => ({ n: 101 + i, title: `Dawn Upcoming ${two(i + 1)}`, date: dayAfter(12 - i), studio: "dawn" as const, withPerformer: false, withTag: false })),
  ...Array.from({ length: 40 }, (_, i) => ({ n: 201 + i, title: `Dawn Past ${two(i + 1)}`, date: dayBefore(i), studio: "dawn" as const, withPerformer: false, withTag: false })),
];

export interface LookupUnderTest {
  w: { h: MemoryHost };
  /** StashFlow's ids of the world's two Studios, its Performer and its Tag. */
  ids: { harbour: string; dawn: string; performer: string; tag: string };
  /** Requests sent to the source so far. */
  requests(): number;
  /** The page numbers asked of the source's Scene lists so far, in order. */
  pagesAsked(): number[];
  /** The source slower than any Viewer waits (true), or as usual. */
  slow(on: boolean): void;
}

const SCENES = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { id title } } }";
type Found = { count: number; scenes: { id: string; title: string }[] };

async function findScenes(t: LookupUnderTest, filter: Record<string, unknown>, sceneFilter: Record<string, unknown> = {}): Promise<Found> {
  return (await stashGraphQL(t.w, "FindScenes", SCENES, { filter, scene_filter: sceneFilter })).findScenes as Found;
}

/** A FindScenes that reached Ether `agoMs` before now (Ether's deadline header, its 30 s from then in whole seconds). */
async function findScenesArrived(t: LookupUnderTest, agoMs: number, filter: Record<string, unknown>): Promise<Found> {
  const deadline = new Date(Math.floor((Date.now() - agoMs + 30_000) / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const body = JSON.stringify({ operationName: "FindScenes", query: SCENES, variables: { filter, scene_filter: {} } });
  const reply = await handle({ method: "POST", path: STASH_GRAPHQL, headers: { "X-Ether-Viewer": "12", "X-Ether-Deadline": deadline }, body }, t.w.h);
  return ((typeof reply.body === "string" ? JSON.parse(reply.body) : reply.body) as { data: { findScenes: Found } }).data.findScenes;
}

const titles = (found: Found) => found.scenes.map((s) => s.title);
const worldTitles = (studio: LookupScene["studio"], pick: (s: LookupScene) => boolean = () => true) =>
  LOOKUP_WORLD.filter((s) => s.studio === studio && pick(s))
    .sort((a, b) => b.date.localeCompare(a.date))
    .map((s) => s.title);
const pastTitles = (studio: LookupScene["studio"]) => worldTitles(studio, (s) => s.date < "2026-12-18");

/** StashFlow's Studio page, 30 a page newest first (its strip asks 24). */
const studioPage = (t: LookupUnderTest, studio: string, page: number, perPage = 30) =>
  findScenes(t, { page, per_page: perPage, sort: "date", direction: "DESC" }, { studios: { value: [studio], modifier: "INCLUDES", depth: 0 } });

/** A moment between a Viewer's scrolls. */
const scroll = () => mock.timers.setTime(Date.now() + 3_000);

/** The titles a Viewer sees scrolling a list from its first page until a page is not full. */
export async function scrolled(pageOf: (page: number) => Promise<string[]>, perPage: number): Promise<string[]> {
  const shown: string[] = [];
  for (let page = 1; ; page++) {
    const got = await pageOf(page);
    shown.push(...got);
    if (got.length < perPage) return shown;
    scroll();
  }
}

/** Ether ranks a text search itself, whatever the app's sort: here the Scene written last ranks first. */
export function latestFirst(h: MemoryHost): void {
  const kinds = h.kinds as unknown as { browse(kind: string, q: { query?: string; limit?: number }): { items: unknown[] } };
  const browse = kinds.browse;
  kinds.browse = (kind, q) => {
    if (!q.query) return browse(kind, q);
    const all = browse(kind, { ...q, limit: 1_000 });
    return { ...all, items: all.items.reverse().slice(0, q.limit) };
  };
}

export function lookupCases(name: string, setup: (world: LookupScene[]) => LookupUnderTest): void {
  describe(`Lookups on ${name}`, () => {
    it("answers a search with the Scenes the source finds, kept, and asks it nothing when the same words come again", withClock(LOOKUP_T0, async () => {
      const t = setup(LOOKUP_WORLD);
      const first = await findScenes(t, { q: "Harbour Nights", page: 1, per_page: 25 });
      assert.equal(first.scenes.length, 25, "a full page, from nothing held");
      assert.ok(titles(first).every((title) => title.startsWith("Harbour Nights")));
      const asked = t.requests();
      await findScenes(t, { q: "harbour  nights", page: 1, per_page: 25, sort: "title" });
      assert.equal(t.requests(), asked, "the same words asked once");
    }));

    it("scrolls a search with each Scene shown once and none left out, though what a page fetches comes ahead of what was shown", withClock(LOOKUP_T0, async () => {
      const t = setup(LOOKUP_WORLD);
      latestFirst(t.w.h);
      const search = async (page: number) => titles(await findScenes(t, { q: "Harbour Nights", page, per_page: 20, sort: "date", direction: "DESC" }));
      assert.deepEqual((await scrolled(search, 20)).sort(), worldTitles("harbour").sort(), "every Scene, each once");
      const asked = t.requests();
      const again = await search(1);
      assert.deepEqual(again, worldTitles("harbour").reverse().slice(0, 20), "opened again, the whole list in its order");
      assert.deepEqual(await search(2), worldTitles("harbour").reverse().slice(20, 40), "and on in its order");
      assert.deepEqual(await search(2), worldTitles("harbour").reverse().slice(20, 40), "a page asked twice is the same page");
      assert.equal(t.requests(), asked, "with no request more");
    }));

    it("scrolls a Studio's list newest first, each page fetched within its request, counted by the source", withClock(LOOKUP_T0, async () => {
      const t = setup(LOOKUP_WORLD);
      const shown: string[] = [];
      const first = await studioPage(t, t.ids.harbour, 1);
      assert.equal(first.count, 70, "the source's count of the Studio's Scenes, not what is held");
      shown.push(...titles(first));
      for (const n of [2, 3]) {
        scroll();
        shown.push(...titles(await studioPage(t, t.ids.harbour, n)));
      }
      assert.deepEqual(shown, worldTitles("harbour"), "newest first, none twice, none skipped");
      scroll();
      const asked = t.requests();
      assert.equal((await studioPage(t, t.ids.harbour, 4)).scenes.length, 0);
      assert.equal(t.requests(), asked, "past the source's last page, nothing is asked");
    }));

    it("answers a Performer's list newest first", withClock(LOOKUP_T0, async () => {
      const t = setup(LOOKUP_WORLD);
      const found = await findScenes(t, { page: 1, per_page: 30, sort: "date", direction: "DESC" }, { performers: { value: [t.ids.performer], modifier: "INCLUDES" } });
      assert.deepEqual(titles(found), worldTitles("harbour", (s) => s.withPerformer).slice(0, 30));
      assert.equal(found.count, 35);
    }));

    it("scrolls a Tag's list newest first, each page fetched within its request, counted by the source", withClock(LOOKUP_T0, async () => {
      const t = setup(LOOKUP_WORLD);
      // The Viewer reaches the Tag from a Scene of it: a search for its number keeps the oldest.
      await findScenes(t, { q: "70", page: 1, per_page: 25 });
      scroll();
      const tagPage = (page: number) => findScenes(t, { page, per_page: 30, sort: "date", direction: "DESC" }, { tags: { value: [t.ids.tag], modifier: "INCLUDES_ALL", depth: 0 } });
      const first = await tagPage(1);
      assert.equal(first.count, 35, "the source's count of the Tag's Scenes, not what is held");
      scroll();
      const second = await tagPage(2);
      assert.deepEqual([...titles(first), ...titles(second)], worldTitles("harbour", (s) => s.withTag), "newest first, none twice, none skipped");
    }));

    it("fetches on within the request until the page is covered when the keep leaves Scenes out", withClock(LOOKUP_T0, async () => {
      const t = setup(LOOKUP_WORLD);
      const first = await studioPage(t, t.ids.dawn, 1);
      assert.deepEqual(titles(first), pastTitles("dawn").slice(0, 30), "a full page of the newest kept, the upcoming left out");
      scroll();
      assert.deepEqual(titles(await studioPage(t, t.ids.dawn, 2)), pastTitles("dawn").slice(30, 60), "in order after page 1's last");
    }));

    it("keeps a list held-only when its first page could not reach the source, until it is opened again", withClock(LOOKUP_T0, async () => {
      const t = setup(LOOKUP_WORLD);
      // One of the Studio's Scenes held first: a search for its number alone (StashDB's search finds
      // a Scene by any one of the words) keeps the oldest but one.
      await findScenes(t, { q: "69", page: 1, per_page: 25 });
      scroll();
      t.slow(true);
      const first = await studioPage(t, t.ids.harbour, 1);
      assert.deepEqual(titles(first), ["Harbour Nights 69"], "what is held, at once");
      t.slow(false);
      mock.timers.setTime(Date.now() + 15_000);
      const asked = t.requests();
      const second = await studioPage(t, t.ids.harbour, 2);
      assert.deepEqual([second.scenes.length, second.count], [0, 1], "the held list goes on, counted as held");
      assert.equal(t.requests(), asked, "the source is not asked for Scenes newer than page 1's");
      mock.timers.setTime(Date.now() + 15_000);
      assert.equal(titles(await studioPage(t, t.ids.harbour, 1))[0], "Harbour Nights 01", "opened again, the newest");
    }));

    it("has one request fetch a list while another for it waits: StashFlow's strip and grid sent at once", withClock(LOOKUP_T0, async () => {
      const t = setup(LOOKUP_WORLD);
      const [strip, grid] = await Promise.all([studioPage(t, t.ids.harbour, 1, 24), studioPage(t, t.ids.harbour, 1, 30)]);
      assert.deepEqual(titles(strip), worldTitles("harbour").slice(0, 24), "the strip: the newest 24, in order");
      assert.deepEqual(titles(grid), worldTitles("harbour").slice(0, 30), "the grid: the newest 30, in order");
      const pages = t.pagesAsked();
      assert.equal(new Set(pages).size, pages.length, `no page asked twice (${pages.join(", ")})`);
    }));

    it("leaves a request that is out of time for Background work, answering with what is held", withClock(LOOKUP_T0, async () => {
      const t = setup(LOOKUP_WORLD);
      const start = Date.now();
      // Ether took the request 12 s ago (it waited for a lane): too late to ask the source.
      const found = await findScenesArrived(t, 12_000, { q: "Harbour Nights 07" });
      assert.deepEqual([found.count, t.requests(), Date.now()], [0, 0, start], "what is held, at once, the source not asked");
      await runBackgroundWork(t.w);
      assert.deepEqual(titles(await findScenes(t, { q: "Harbour Nights 07" })), ["Harbour Nights 07"], "Background work fetched it");
    }));
  });
}
