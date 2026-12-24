// Lists by a Viewer's own history, at any length: every Scene counted and listed, in order, though
// Ether takes at most 256 ids a browse (`stash/by-ids.ts`). And the rest of what StashFlow asks a
// Viewer's lists for (#162): any Scene at random, the home counts, and a list too long to answer in time.

import assert from "node:assert/strict";
import { before, beforeEach, describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { KindItemInput, KindItemState } from "../src/host.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";
import { TRENDING_KEY } from "../src/catalogue/trending.ts";
import { HIDDEN_KEY } from "../src/local/hidden.ts";
import { playEventsDelivered } from "../src/scope/ether-touches.ts";
import { countLibrary, readCounts } from "../src/stash/counts.ts";
import { answer, type GraphQLOptions } from "../src/stash/graphql.ts";
import { findScenes, walkFromForTest } from "../src/stash/paging.ts";
import { PLUGIN_ID } from "../src/stash/stash-scene.ts";
import { ViewerState } from "../src/stash/viewer-state.ts";
import type { DirectoryQuery, StashScene } from "../src/stashdb/client.ts";
import { etherBrowse, type EtherBrowse } from "../src/testing/ether-browse.ts";
import { castScene, tagged } from "../src/testing/every-route.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const uuid = (i: number) => `${((i * 2654435761) >>> 0).toString(16).padStart(8, "0")}-0000-4000-8000-${String(i).padStart(12, "0")}`;
const DAY = 86_400_000;

/** 4,000 Scenes, one every other day back from 2026, a third of them "Third", every one "Every". */
const scenes: StashScene[] = Array.from({ length: 4000 }, (_, i) => {
  const s = tagged(castScene(`Scene ${i}`, ["FEMALE", 20 + (i % 30)]), "Every", ...(i % 3 === 0 ? ["Third"] : []));
  const date = new Date(Date.UTC(2026, 10, 20) - i * 2 * DAY).toISOString().slice(0, 10);
  return { ...s, id: uuid(i), release_date: date, duration: i % 7 === 0 ? null : 600 + ((i * 37) % 900) } as StashScene;
});

interface World {
  host: MemoryHost;
  ether: EtherBrowse;
  db: FakeStashDB;
  items: KindItemInput[];
  gql: (op: string, variables?: Record<string, unknown>, options?: GraphQLOptions & { query?: string }) => Promise<{ data?: any; errors?: { message: string }[] }>;
  list: (filter: Record<string, unknown>, criteria?: Record<string, unknown>) => Promise<{ count: number; titles: string[]; scenes: any[] }>;
  /** Every page of a list, and the count each gave. */
  all: (filter: Record<string, unknown>, criteria: Record<string, unknown>, perPage: number) => Promise<{ counts: Set<number>; titles: string[] }>;
}

async function world(library = scenes, change: (item: KindItemInput, i: number) => KindItemInput = (i) => i): Promise<World> {
  const items = library.map((s) => sceneToItem(s, false)).map(change);
  const host = new MemoryHost();
  await countLibrary(host, items);
  const ether = etherBrowse(items);
  (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: ether.browse };
  const db = new FakeStashDB();
  db.scenes = library;
  const gql: World["gql"] = async (operationName, variables = {}, { query, ...options } = {}) => (await answer(host, { operationName, variables, ...(query ? { query } : {}) }, { stashdb: db, viewer: "7", ...options })) as Awaited<ReturnType<World["gql"]>>;
  const list: World["list"] = async (filter, scene_filter = {}) => {
    const r = await gql("FindScenes", { filter, scene_filter });
    assert.equal(r.errors, undefined, r.errors?.[0]?.message);
    const found = r.data.findScenes;
    return { count: found.count, titles: found.scenes.map((s: { title: string }) => s.title), scenes: found.scenes };
  };
  const all: World["all"] = async (filter, criteria, perPage) => {
    const counts = new Set<number>();
    const titles: string[] = [];
    for (let page = 1; ; page++) {
      const got = await list({ ...filter, page, per_page: perPage }, criteria);
      counts.add(got.count);
      titles.push(...got.titles);
      if (got.titles.length < perPage) return { counts, titles };
    }
  };
  return { host, ether, db, items, gql, list, all };
}

/** The Viewer's records of these Scenes (by number), as their plays and ratings would leave them. */
async function did(host: MemoryHost, records: Record<number, Record<string, number>>, viewer = "7") {
  const groups: Record<string, Record<string, unknown>> = {};
  for (const [i, w] of Object.entries(records)) (groups[uuid(Number(i))[0]!] ??= {})[uuid(Number(i))] = w;
  for (const [hex, group] of Object.entries(groups)) await host.kv.put(`watch/${viewer}/${hex}`, JSON.stringify(group));
}

const title = (i: number) => `Scene ${i}`;
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i);
const played = { play_count: { value: 0, modifier: "GREATER_THAN" } };
const unplayed = { play_count: { value: 0, modifier: "EQUALS" } };
const third = { tags: { value: ["t-Third"], modifier: "INCLUDES" } };

describe("a list by a Viewer's history, past Ether's 256 ids a browse", () => {
  const PLAYED = 900;
  let w: World;
  before(async () => {
    w = await world();
    // Played from the oldest of them to the newest; every fifth more often; rated in five steps.
    await did(w.host, Object.fromEntries(upTo(PLAYED).map((i) => [i * 2, { plays: 1 + (i % 5), playedAt: 1_700_000_000_000 + i * 1000, rating: 20 * (1 + (i % 5)), o: i % 2, resume: 5 + i }])));
  });
  const numbers = upTo(PLAYED).map((i) => i * 2);

  it("lists and counts every Scene played, by the list's sort", async () => {
    for (const [filter, want] of [
      [{ sort: "date", direction: "DESC" }, numbers],
      [{ sort: "date", direction: "ASC" }, [...numbers].reverse()],
    ] as const) {
      const got = await w.all(filter, played, 200);
      assert.deepEqual(got.titles, want.map(title));
      assert.deepEqual([...got.counts], [PLAYED]);
    }
    const all = await w.list({ per_page: -1, sort: "date" }, { ...played, ...third });
    assert.deepEqual([all.count, all.titles], [300, numbers.filter((n) => n % 3 === 0).map(title)], "with a Tag");
  });

  it("sorts them as Ether sorts a shorter list", async () => {
    const few = await world();
    await did(few.host, Object.fromEntries(numbers.slice(0, 200).map((n) => [n, { plays: 1 }])));
    const both = await world();
    await did(both.host, Object.fromEntries(numbers.map((n) => [n, { plays: 1 }])));
    const kept = new Set(numbers.slice(0, 200).map(title));
    for (const sort of ["title", "duration", "tag_count", "performer_count", "performer_age"]) {
      for (const direction of ["ASC", "DESC"]) {
        const want = (await few.list({ sort, direction, per_page: 200 }, played)).titles;
        const got = await both.all({ sort, direction }, played, 300);
        assert.equal(new Set(got.titles).size, PLAYED);
        assert.deepEqual(got.titles.filter((t) => kept.has(t)), want, `${sort} ${direction}`);
      }
    }
  });

  it("lists the others, never played, on every route a list takes", async () => {
    const others = upTo(4000).filter((n) => n % 2 === 1 || n >= PLAYED * 2);
    for (const walkFrom of [100_000, 100]) {
      walkFromForTest(walkFrom);
      restartInstanceForTest(w.host);
      const newest = await w.all({ sort: "date" }, unplayed, 500);
      assert.deepEqual([newest.titles, [...newest.counts]], [others.map(title), [others.length]], `walk from ${walkFrom}`);
      const wanted = others.filter((n) => n % 3 === 0);
      const some = await w.all({ sort: "date", direction: "ASC" }, { ...unplayed, ...third }, 100);
      assert.deepEqual([some.titles, [...some.counts].at(-1)], [[...wanted].reverse().map(title), wanted.length], `a Tag, walk from ${walkFrom}`);
      const random = await w.list({ sort: "random_5", per_page: 100 }, { ...unplayed, ...third });
      assert.equal(random.titles.length, 100);
      assert.ok(random.titles.every((t) => wanted.includes(Number(t.slice(6)))));
      assert.equal(random.count, wanted.length);
      const typed = await w.list({ q: "Scene", per_page: 100 }, unplayed);
      assert.ok(typed.titles.every((t) => others.includes(Number(t.slice(6)))), "a search");
    }
    walkFromForTest(undefined);
  });

  it("lists the others in every sort's own order", async () => {
    const mine = new Set(numbers.map(title));
    for (const listGenders of [["FEMALE"], ["FEMALE", "MALE"]]) {
      (w.host as unknown as { settings: unknown }).settings = { get: () => ({ listGenders }) };
      for (const walkFrom of [100_000, 100]) {
        walkFromForTest(walkFrom);
        restartInstanceForTest(w.host);
        for (const [sort, direction] of [["performer_age", "ASC"], ["performer_age", "DESC"], ["tag_count", "DESC"], ["title", "ASC"], ["duration", "DESC"]] as const) {
          if (sort !== "performer_age" && listGenders.length > 1) continue;
          const what = `${sort} ${direction}, ${listGenders}, walk from ${walkFrom}`;
          const got = await w.all({ sort, direction }, unplayed, 900);
          assert.deepEqual(got.titles, (await w.all({ sort, direction }, {}, 1000)).titles.filter((t) => !mine.has(t)), what);
          assert.deepEqual([...got.counts], [4000 - PLAYED], what);
        }
      }
    }
    walkFromForTest(undefined);
    (w.host as unknown as { settings: unknown }).settings = { get: () => ({}) };
  });

  it("keeps the order of a sort by the history to its end, then lists the rest", async () => {
    const rated = await w.list({ sort: "rating", direction: "DESC", per_page: 1000 });
    assert.equal(rated.count, 4000);
    const ratings = rated.scenes.map((s) => s.rating100 ?? 0);
    assert.deepEqual(ratings, [...ratings].sort((a, b) => b - a));
    assert.equal(ratings.filter((r) => r > 0).length, PLAYED);
    const pages = await w.all({ sort: "last_played_at", direction: "DESC" }, {}, 700);
    const rest = upTo(4000).filter((n) => !numbers.includes(n));
    assert.deepEqual(pages.titles, [...[...numbers].reverse(), ...rest].map(title));
    assert.deepEqual([...pages.counts], [4000]);
    const only = await w.all({ sort: "last_played_at", direction: "ASC" }, played, 130);
    assert.deepEqual([only.titles, [...only.counts]], [numbers.map(title), [PLAYED]]);
  });

  it("shuffles them all, each once, the same for the same seed", async () => {
    const one = await w.all({ sort: "random_3" }, played, 250);
    assert.deepEqual([...one.titles].sort(), numbers.map(title).sort());
    assert.notDeepEqual(one.titles, numbers.map(title));
    assert.deepEqual((await w.all({ sort: "random_3" }, played, 250)).titles, one.titles);
  });

  it("is another Viewer's to themselves", async () => {
    const r = await w.gql("FindScenes", { filter: {}, scene_filter: played }, { viewer: "8" });
    assert.equal(r.data.findScenes.count, 0);
  });

  it("refuses a list it cannot read before the app gives up, and never shortens it", async () => {
    const r = await w.gql("FindScenes", { filter: {}, scene_filter: played }, { answerBy: Date.now() });
    assert.match(r.errors![0]!.message, /900 Scenes, too many to list/);
  });
});

describe("a list whose newest Scenes are all played", () => {
  const newestPlayed = (n: number) => Object.fromEntries(upTo(n).map((i) => [i, { plays: 1, playedAt: 1_700_000_000_000 + i }]));

  /** What `ask` gives when each browse takes `ms`, on a clock of its own. */
  async function slowly<T>(w: World, ms: number, ask: () => Promise<T>): Promise<{ got: T; took: number }> {
    const kinds = w.host.kinds as unknown as { browse: (...a: unknown[]) => unknown };
    const { browse } = kinds;
    const now = Date.now;
    let spent = 0;
    kinds.browse = (...a) => ((spent += ms), browse(...a));
    Date.now = () => now() + spent;
    try {
      return { got: await ask(), took: spent };
    } finally {
      kinds.browse = browse;
      Date.now = now;
    }
  }

  it("lists those never played in few browses, whichever way it is paged", async () => {
    const w = await world();
    await did(w.host, newestPlayed(1500));
    (w.host as unknown as { settings: unknown }).settings = { get: () => ({ listGenders: ["FEMALE", "MALE"] }) };
    for (const walkFrom of [100_000, 100]) {
      walkFromForTest(walkFrom);
      for (const [filter, criteria, most] of [
        [{ sort: "date", per_page: 1 }, unplayed, 12],
        [{ sort: "date", per_page: 40 }, unplayed, 12],
        [{ sort: "date", per_page: 40 }, { ...unplayed, ...third }, 14],
        [{ sort: "tag_count", per_page: 40 }, unplayed, 12],
        [{ sort: "performer_age", direction: "ASC", per_page: 40 }, unplayed, 16],
        [{ sort: "last_played_at", per_page: 40 }, {}, 20],
        [{ sort: "last_played_at", per_page: 40, page: 38 }, {}, 60],
        [{ sort: "random_4", per_page: 40 }, unplayed, 22],
      ] as const) {
        restartInstanceForTest(w.host);
        const before = w.ether.asked.length;
        const got = await w.list(filter, criteria);
        const what = `${JSON.stringify(filter)}, walk from ${walkFrom}: ${w.ether.asked.length - before} browses`;
        assert.equal(got.titles.length, filter.per_page, what);
        if (criteria === unplayed) assert.ok(got.titles.every((t) => Number(t.slice(6)) >= 1500), what);
        assert.ok(w.ether.asked.length - before <= most, what);
      }
    }
    walkFromForTest(undefined);
  });

  it("gives every page full, in order, each Scene once", async () => {
    const w = await world();
    await did(w.host, newestPlayed(1500));
    for (const walkFrom of [100_000, 100]) {
      walkFromForTest(walkFrom);
      for (const sort of ["date", "tag_count", "title", "duration"]) {
        restartInstanceForTest(w.host);
        const want = (await w.all({ sort, direction: "DESC" }, {}, 1000)).titles.filter((t) => Number(t.slice(6)) >= 1500);
        const got = await w.all({ sort, direction: "DESC" }, unplayed, 450);
        assert.deepEqual([got.titles, [...got.counts]], [want, [2500]], `${sort}, walk from ${walkFrom}`);
      }
      restartInstanceForTest(w.host);
      const few = await w.all({ sort: "date" }, { ...unplayed, ...third }, 70);
      assert.deepEqual(few.titles, upTo(4000).filter((i) => i >= 1500 && i % 3 === 0).map(title));
    }
    walkFromForTest(undefined);
  });

  it("gives a full page or says the list is too long, in the time there is", async () => {
    const w = await world();
    await did(w.host, newestPlayed(3900));
    for (const walkFrom of [100_000, 100]) {
      walkFromForTest(walkFrom);
      for (const [ms, left] of [[60, 13_000], [150, 5_000], [600, 13_000]] as const) {
        for (const [filter, criteria] of [
          [{ sort: "date", per_page: 25 }, unplayed],
          [{ sort: "date", per_page: 25, page: 2 }, { ...unplayed, ...third }],
          [{ sort: "performer_age", per_page: 25 }, unplayed],
          [{ sort: "random_4", per_page: 25 }, unplayed],
          [{ sort: "last_played_at", per_page: 25, page: 157 }, {}],
        ] as const) {
          restartInstanceForTest(w.host);
          const { got, took } = await slowly(w, ms, () => w.gql("FindScenes", { filter, scene_filter: criteria }, { answerBy: Date.now() + left }));
          const what = `${JSON.stringify(filter)}, ${ms} ms a browse, ${left} ms left, walk from ${walkFrom}, took ${took}`;
          assert.ok(took <= left, what);
          if (got.errors) assert.match(got.errors[0]!.message, /too many to list|longer to read in random order/, what);
          else {
            const { count, scenes: listed } = got.data.findScenes;
            const page = "page" in filter ? filter.page : 1;
            assert.equal(listed.length, Math.min(25, Math.max(0, count - (page - 1) * 25)), what);
            assert.ok(count > 0, what);
          }
          if (ms === 60) assert.equal(got.errors, undefined, what);
        }
      }
    }
    walkFromForTest(undefined);
  });
});

describe("lists beside a history, as cheap and as whole as without one", () => {
  const spread = (n: number) => Object.fromEntries(upTo(n).map((i) => [i * 3, { plays: 1, playedAt: 1_700_000_000_000 + i }]));

  it("random order reaches the whole library when a few Scenes are played", async () => {
    const library = Array.from({ length: 6000 }, (_, i) => ({ ...scenes[i % 4000]!, id: uuid(i), title: `Scene ${i}` }) as StashScene);
    const w = await world(library);
    for (const plays of [1, 20, 300]) {
      await did(w.host, spread(plays));
      const got = await w.list({ sort: "random_4", per_page: 40 }, unplayed);
      assert.deepEqual([got.count, got.titles.length], [6000 - plays, 40], `${plays} played`);
    }
    // A small library, nearly all played: the few others, each once.
    const small = await world(scenes.slice(0, 260));
    await did(small.host, Object.fromEntries(upTo(250).map((i) => [i, { plays: 1 }])));
    const few = await small.list({ sort: "random_4", per_page: 40 }, unplayed);
    assert.deepEqual([few.count, few.titles.sort()], [10, upTo(260).slice(250).map(title).sort()]);
  });

  it("a text search sorted by last played counts what its pages hold", async () => {
    const w = await world();
    await did(w.host, spread(1000));
    const got = await w.all({ q: "Scene", sort: "last_played_at" }, {}, 200);
    assert.ok(got.titles.length > 1000);
    assert.deepEqual([...got.counts], [got.titles.length]);
    // The newest played are those a search finds first: it still lists others after them.
    await did(w.host, Object.fromEntries(upTo(300).map((i) => [i, { plays: 1, playedAt: 1_700_000_000_000 + i }])));
    assert.ok((await w.list({ q: "Scene", sort: "last_played_at" })).count >= 1250);
  });

  it("a text search whose reachable Scenes are all played says so, not that there are none", async () => {
    const w = await world();
    // All but the ten a search finds last: Ether gives its first 1,000 only.
    await did(w.host, Object.fromEntries(upTo(3990).map((i) => [i, { plays: 1 }])));
    const r = await w.gql("FindScenes", { filter: { q: "Scene" }, scene_filter: unplayed });
    assert.match(r.errors?.[0]?.message ?? "", /too many to list/);
  });

  it("a text search shows the few not played among more matches than it can reach", async () => {
    const w = await world(scenes.map((s, i) => ({ ...s, title: i % 10 < 3 ? `Zed ${i}` : s.title }) as StashScene));
    await did(w.host, Object.fromEntries(upTo(3700).map((i) => [i, { plays: 1 }])));
    const got = await w.list({ q: "Zed", per_page: 100 }, unplayed);
    assert.deepEqual([got.count, got.titles.sort()], [90, upTo(4000).filter((i) => i >= 3700 && i % 10 < 3).map((i) => `Zed ${i}`).sort()]);
    const random = await w.list({ q: "Zed", per_page: 100, sort: "random_2" }, unplayed);
    assert.deepEqual([random.count, random.titles.length], [90, 90]);
  });

  it("200 and 256 Favourites beside a history take a few browses", async () => {
    const performerOf = (i: number) => ({ as: null, performer: { id: `p-${i % 400}`, name: `Performer ${i % 400}`, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } });
    const w = await world(scenes.map((s, i) => ({ ...s, performers: [performerOf(i)] }) as StashScene));
    const me = new ViewerState(w.host.kv, "7");
    const names = async (_kind: string, ids: string[]) => ids.map((id) => id.replace("p-", "Performer "));
    for (const [from, stars] of [[0, 200], [200, 256]] as const) {
      for (let i = from; i < stars; i++) await me.setFavourite("performer", `p-${i}`, true);
      for (const plays of [100, 1000]) {
        const mine = spread(plays);
        await did(w.host, mine);
        const starred = upTo(4000).filter((i) => i % 400 < stars);
        const seen = (i: number) => i in mine;
        for (const [filter, criteria, want] of [
          [{ sort: "date" }, unplayed, starred.filter((i) => !seen(i))],
          [{ sort: "date" }, played, starred.filter(seen)],
          [{ sort: "last_played_at" }, {}, [...starred.filter(seen).reverse(), ...starred.filter((i) => !seen(i))]],
        ] as const) {
          restartInstanceForTest(w.host);
          const before = w.ether.asked.length;
          const r = await w.gql("FindScenes", { filter: { ...filter, per_page: 40 }, scene_filter: { performer_favorite: true, ...criteria } }, { names });
          const what = `${stars} Favourites, ${plays} plays, ${JSON.stringify([filter, criteria])}: ${w.ether.asked.length - before} browses`;
          assert.equal(r.errors, undefined, `${what} ${r.errors?.[0]?.message}`);
          assert.deepEqual([r.data.findScenes.count, r.data.findScenes.scenes.map((s: { title: string }) => s.title)], [want.length, want.slice(0, 40).map(title)], what);
          assert.ok(w.ether.asked.length - before <= 14, what);
          const rows = w.ether.asked.slice(before).reduce((n, a) => n + (a.query.limit ?? 0), 0);
          assert.ok(rows <= plays * 3 + 500, `${what}, ${rows} rows asked: the history's, not every Favourite's Scenes`);
        }
      }
    }
  });
});

describe("Favourites that leave little of Ether's 256 values", () => {
  const cast = (i: number, birthdate: string | null, name = `Performer ${i % 400}`) => ({ as: null, performer: { id: `p-${i % 400}`, name, disambiguation: null, gender: "FEMALE", birthdate, deleted: false, merged_into_id: null, aliases: [] } });
  const names = async (_kind: string, ids: string[]) => ids.map((id) => id.replace("p-", "Performer "));
  const star = async (w: World, from: number, to: number) => {
    const me = new ViewerState(w.host.kv, "7");
    for (let i = from; i < to; i++) await me.setFavourite("performer", `p-${i}`, true);
  };
  const ask = async (w: World, filter: Record<string, unknown>, criteria: Record<string, unknown>) => {
    restartInstanceForTest(w.host);
    const r = await w.gql("FindScenes", { filter, scene_filter: { performer_favorite: true, ...criteria } }, { names });
    assert.equal(r.errors, undefined, `${JSON.stringify([filter, criteria])}: ${r.errors?.[0]?.message}`);
    return { count: r.data.findScenes.count as number, titles: r.data.findScenes.scenes.map((s: { title: string }) => s.title) as string[] };
  };

  it("sorted by age with two Featured genders: to the end, in one order", async () => {
    for (const dated of [true, false]) {
      // Dated: every fifth Performer's age is not known. Undated: nobody's, so the counts name no age.
      const w = await world(scenes.map((s, i) => ({ ...s, performers: [cast(i, dated && i % 5 ? `${1970 + (i % 30)}-01-01` : null)] }) as StashScene));
      (w.host as unknown as { settings: unknown }).settings = { get: () => ({ listGenders: ["FEMALE", "MALE"] }) };
      await did(w.host, Object.fromEntries(upTo(100).map((i) => [i, { plays: 1 }])));
      await star(w, 0, 200);
      const order = (await w.list({ sort: "performer_age", direction: "ASC", per_page: 1000, page: 1 })).titles;
      for (let page = 2; page <= 4; page++) order.push(...(await w.list({ sort: "performer_age", direction: "ASC", per_page: 1000, page })).titles);
      for (const [criteria, listed] of [[{}, () => true], [unplayed, (i: number) => i >= 100]] as const) {
        const want = order.filter((t) => Number(t.slice(6)) % 400 < 200 && listed(Number(t.slice(6))));
        const got: string[] = [];
        for (let page = 1; page <= Math.ceil(want.length / 500); page++) got.push(...(await ask(w, { sort: "performer_age", direction: "ASC", per_page: 500, page }, criteria)).titles);
        assert.deepEqual(got, want, `${dated ? "ages known" : "no age known"}, ${JSON.stringify(criteria)}`);
      }
    }
  });

  it("Trending lists every one of its Scenes that passes", async () => {
    const w = await world(scenes.map((s, i) => ({ ...s, performers: [cast(i, null)] }) as StashScene));
    await w.host.kv.put(TRENDING_KEY, JSON.stringify({ at: 1, tried: 1, ids: upTo(100).map(uuid) }));
    await did(w.host, Object.fromEntries([3, 7].map((i) => [i, { plays: 1, playedAt: 1_700_000_000_000 + i }])));
    for (const [from, to] of [[0, 200], [200, 256]] as const) {
      await star(w, from, to);
      const rest = upTo(100).filter((i) => i !== 3 && i !== 7);
      for (const [filter, criteria, want] of [
        [{ sort: "trending" }, {}, upTo(100)],
        [{ sort: "trending" }, unplayed, rest],
        [{ q: "trending", sort: "last_played_at" }, {}, [7, 3, ...rest]],
      ] as const) assert.deepEqual(await ask(w, { ...filter, per_page: 100 }, criteria), { count: want.length, titles: want.map(title) }, `${to} Favourites, ${JSON.stringify([filter, criteria])}`);
    }
  });

  it("finds a Performer however the name is written, as Ether does", async () => {
    const w = await world(scenes.map((s, i) => ({ ...s, performers: [cast(i, null, i % 2 ? `Performer ${i % 400}` : `performer  ${i % 400}`)] }) as StashScene), (item) => {
      const { performerIds: _, ...fields } = item.fields ?? {};
      return { ...item, fields };
    });
    await star(w, 0, 230);
    await did(w.host, Object.fromEntries(upTo(100).map((i) => [i, { plays: 1 }])));
    assert.equal((await ask(w, {}, played)).count, 100);
  });
});

describe("the Favourite Performers filter past Ether's 256 names", () => {
  let w: World;
  // 400 Performers, one a Scene and a second in every fourth: a Scene may have two Favourites.
  const performerOf = (i: number) => ({ as: null, performer: { id: `p-${i % 400}`, name: `Performer ${i % 400}`, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } });
  const favourite = (i: number) => i % 400 < 300 || (i % 4 === 0 && (i + 270) % 400 < 300);
  before(async () => {
    w = await world(scenes.map((s, i) => ({ ...s, performers: [performerOf(i), ...(i % 4 === 0 ? [performerOf(i + 270)] : [])] }) as StashScene));
    const me = new ViewerState(w.host.kv, "7");
    for (let i = 0; i < 300; i++) await me.setFavourite("performer", `p-${i}`, true);
    await did(w.host, Object.fromEntries(upTo(1000).map((i) => [i, { plays: 1, playedAt: 1_700_000_000_000 + i }])));
  });
  const starred = { performer_favorite: true };
  const names = async (_kind: string, ids: string[]) => ids.map((id) => id.replace(/^p-/, "Performer ").replace(/^t-/, ""));
  const all = async (filter: Record<string, unknown>, criteria: Record<string, unknown>) => {
    const titles: string[] = [];
    const counts = new Set<number>();
    for (let page = 1; ; page++) {
      const r = await w.gql("FindScenes", { filter: { ...filter, page, per_page: 500 }, scene_filter: criteria }, { names });
      assert.equal(r.errors, undefined, r.errors?.[0]?.message);
      titles.push(...r.data.findScenes.scenes.map((s: { title: string }) => s.title));
      counts.add(r.data.findScenes.count);
      if (r.data.findScenes.scenes.length < 500) return { titles, counts: [...counts] };
    }
  };

  it("lists each Scene once, counted, in order, beside other filters and the history", async () => {
    const mine = upTo(4000).filter(favourite);
    const cases: [string, Record<string, unknown>, Record<string, unknown>, number[]][] = [
      ["newest first", { sort: "date" }, starred, mine],
      ["oldest first", { sort: "date", direction: "ASC" }, starred, [...mine].reverse()],
      ["a Tag", { sort: "date" }, { ...starred, ...third }, mine.filter((i) => i % 3 === 0)],
      ["never played", { sort: "date" }, { ...starred, ...unplayed }, mine.filter((i) => i >= 1000)],
      ["played", { sort: "date" }, { ...starred, ...played }, mine.filter((i) => i < 1000)],
      ["by last played", { sort: "last_played_at" }, starred, [...mine.filter((i) => i < 1000).reverse(), ...mine.filter((i) => i >= 1000)]],
    ];
    for (const [what, filter, criteria, want] of cases) assert.deepEqual(await all(filter, criteria), { titles: want.map(title), counts: [want.length] }, what);
    const random = await all({ sort: "random_3" }, starred);
    assert.deepEqual([...random.titles].sort(), mine.map(title).sort());
  });

  it("says so when they are too many to read in time", async () => {
    restartInstanceForTest(w.host);
    const r = await w.gql("FindScenes", { filter: {}, scene_filter: starred }, { names, answerBy: Date.now() });
    assert.match(r.errors![0]!.message, /of the names picked, too many to list/);
  });
});

describe("plays and ratings made in Ether's own apps", () => {
  it("count in a Viewer's history lists and home counts", async () => {
    const w = await world();
    const states: Record<string, KindItemState> = {
      [uuid(1)]: { id: uuid(1), playCount: 3, lastPlayedAt: 1_700_000_000_000, favorite: false, rating: 9 },
      [uuid(2)]: { id: uuid(2), playCount: 5, lastPlayedAt: 1_700_000_001_000, favorite: false },
    };
    Object.assign(w.host.kinds as object, { state: async (_k: string, ids: string[]) => ids.flatMap((id) => (states[id] ? [states[id]] : [])), played: async () => undefined, rate: async () => undefined });
    await did(w.host, { 2: { plays: 1, o: 2 } });
    await playEventsDelivered(w.host, { events: [{ id: "e", name: "viewer.watch.watched", payload: { itemRef: `pk:${PLUGIN_ID}:scene:${uuid(1)}` } }] });
    assert.deepEqual((await w.list({ sort: "play_count", direction: "DESC" }, played)).titles, [title(2), title(1)]);
    assert.deepEqual((await w.list({}, { rating100: { value: 80, modifier: "GREATER_THAN" } })).titles, [title(1)]);
    const { stats } = (await w.gql("GetStats")).data;
    assert.deepEqual([stats.total_play_count, stats.scenes_played, stats.total_o_count], [8, 2, 2]);
  });
});

describe("a Scene at random", () => {
  it("is another one each time StashFlow's button asks", async () => {
    const w = await world();
    const seen = new Set<string>();
    for (let i = 0; i < 8; i++) seen.add((await w.list({ sort: "random", page: 1, per_page: 1 })).titles[0]!);
    assert.ok(seen.size > 4, `${seen.size} Scenes in 8 asks`);
  });

  it("comes from the whole of a filtered list past 1,000 Scenes, each once", async () => {
    const w = await world();
    const got = await w.all({ sort: "random_7" }, third, 300);
    assert.deepEqual([...got.titles].sort(), upTo(4000).filter((i) => i % 3 === 0).map(title).sort());
    assert.deepEqual([...got.counts], [got.titles.length]);
  });

  it("comes from all the dates of a longer one, counting what its pages hold", async () => {
    const w = await world();
    const every = { tags: { value: ["t-Every"], modifier: "INCLUDES" } };
    const orders = [];
    for (const seed of [7, 8, 9]) {
      const got = await w.all({ sort: `random_${seed}` }, every, 500);
      assert.equal(new Set(got.titles).size, got.titles.length, "no Scene twice");
      assert.deepEqual([...got.counts], [got.titles.length], "the count is what can be paged to");
      orders.push(...got.titles);
    }
    assert.ok(orders.some((t) => Number(t.slice(6)) > 3500), "the oldest too");
  });

  it("comes from the whole library while some Scene is hidden, and counts the others", async () => {
    const w = await world(scenes, (item, i) => (i < 5 ? { ...item, fields: { ...item.fields, localFile: "no" } } : item));
    await w.host.kv.put(HIDDEN_KEY, "x1");
    const titles: string[] = [];
    for (const seed of [1, 2, 3]) {
      const got = await w.list({ sort: `random_${seed}`, per_page: 100 });
      assert.deepEqual([got.count, got.titles.length], [3995, 100]);
      titles.push(...got.titles);
    }
    assert.ok(titles.some((t) => Number(t.slice(6)) > 2500), "not the newest alone");
    assert.ok(w.ether.asked.every((a) => (a.query.limit ?? 0) <= 100), "a page's rows, not a thousand");
    const either = { anyGroups: { tags: [["Third"]] }, excludeFacets: { localFile: ["no"] } };
    const some = await findScenes(w.host, either, 1, 40, { seed: 5, hiding: "x1", counts: await readCounts(w.host, ["tags", "year", "localFile"]) });
    assert.equal(some.count, (await findScenes(w.host, either, 1, 40, { hiding: "x1" })).count, "an any-of group is a filter");
    walkFromForTest(100);
    assert.equal((await w.list({ sort: "date", per_page: 100 })).count, 3995, "a walked list");
    walkFromForTest(undefined);
    assert.equal((await w.gql("GetStats")).data.stats.scene_count, 3995, "the home count");
  });
});

describe("the home counts", () => {
  let w: World;
  beforeEach(async () => {
    w = await world(scenes.slice(0, 100));
  });

  it("are the Viewer's own plays and O's, and their Groups", async () => {
    for (const [op, i] of [["SceneAddPlay", 1], ["SceneAddPlay", 1], ["SceneAddPlay", 2], ["SceneAddO", 2]] as const) await w.gql(op, { id: uuid(i) });
    const { stats } = (await w.gql("GetStats")).data;
    assert.deepEqual([stats.total_play_count, stats.scenes_played, stats.total_o_count], [3, 2, 1]);
    assert.equal(stats.group_count, (await w.gql("FindGroups", { filter: {} })).data.findGroups.count);
    const other = (await w.gql("GetStats", {}, { viewer: "8" })).data.stats;
    assert.deepEqual([other.total_play_count, other.scenes_played, other.total_o_count], [0, 0, 0]);
  });

  it("wait 3 s at most for StashDB's sizes", async () => {
    const waits: (number | undefined)[] = [];
    for (const list of ["performers", "studios", "tags"] as const) {
      const ask = w.db[list].bind(w.db) as (input: DirectoryQuery) => Promise<never>;
      w.db[list] = (input: DirectoryQuery, timeoutMs?: number) => (waits.push(timeoutMs), ask(input));
    }
    await w.gql("GetStats");
    assert.deepEqual(waits, [3000, 3000, 3000]);
  });

  it("read only what is asked", async () => {
    const reads: string[] = [];
    const get = w.host.kv.get.bind(w.host.kv);
    w.host.kv.get = (key: string) => (reads.push(key), get(key));
    const r = await w.gql("GetStats", {}, { query: "query GetStats { stats { ...S } } fragment S on StatsResultType { scene_count }" });
    assert.equal(r.data.stats.scene_count, 100);
    assert.deepEqual([w.db.directoryAsked.length, reads.filter((k) => k.startsWith("watch/"))], [0, []]);
  });

  it("ask StashDB for its sizes once a day, and use the old ones when it cannot be asked", async () => {
    const sizes = async () => {
      const r = await w.gql("GetStats");
      assert.equal(r.errors, undefined);
      return [r.data.stats.performer_count, r.data.stats.tag_count];
    };
    const first = await sizes();
    assert.ok(first[0] > 0);
    const asked = w.db.directoryAsked.length;
    assert.deepEqual(await sizes(), first);
    assert.equal(w.db.directoryAsked.length, asked, "kept");
    const kept = JSON.parse((await w.host.kv.get("stash/sizes"))!) as { at: number };
    await w.host.kv.put("stash/sizes", JSON.stringify({ ...kept, at: Date.now() - 2 * DAY }));
    w.db.performers = async () => Promise.reject(new Error("down"));
    assert.deepEqual(await sizes(), first, "the old ones");
    const down = w.db.directoryAsked.length;
    assert.deepEqual(await sizes(), first);
    assert.equal(w.db.directoryAsked.length, down, "not asked again at once");
    await w.host.kv.delete("stash/sizes");
    assert.deepEqual(await sizes(), [0, 0], "none kept: the Viewer's own counts still show");
    const none = w.db.directoryAsked.length;
    await sizes();
    assert.equal(w.db.directoryAsked.length, none, "nor waited for again at once");
  });
});
