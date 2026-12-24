// A random order of a large list (#174): paged to its end it holds every Scene once, wherever in
// the Catalogue's dates the Scenes are bunched, and a page costs about its own rows.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { KindItemInput } from "../src/host.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";
import { countLibrary, emptyTally, flushTally, promoteTally, readCounts, readPlaces, startTally, tallyItems } from "../src/stash/counts.ts";
import { answer } from "../src/stash/graphql.ts";
import { findScenes, walkFromForTest } from "../src/stash/paging.ts";
import { PLACES_MOST, readPlace } from "../src/stash/places.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { etherBrowse, type EtherBrowse } from "../src/testing/ether-browse.ts";
import { castScene, tagged } from "../src/testing/every-route.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const DAY = 86_400;
const T0 = Date.UTC(2026, 11, 25);
const NEWEST = Date.UTC(2026, 11, 20) / 1000;
const uuid = (i: number) => `${((i * 2654435761) >>> 0).toString(16).padStart(8, "0")}-0000-4000-8000-${String(i).padStart(12, "0")}`;
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i);

/** A Last 30 days Catalogue: nine in ten Scenes in its 30 days, the rest looked up, back to 2006, one in 200 with no date. */
const bunched = (n: number): KindItemInput[] =>
  upTo(n).map((i) => {
    const back = i % 10 === 9 ? 40 + ((i * 37) % 7300) : i % 30;
    const date = i % 200 === 99 ? null : new Date((NEWEST - back * DAY) * 1000).toISOString().slice(0, 10);
    return sceneToItem({ ...tagged(castScene(`Scene ${i}`, ["FEMALE", 25]), "Every", ...(i % 3 ? [] : ["Third"])), id: uuid(i), release_date: date } as StashScene, false);
  });

interface World {
  host: MemoryHost;
  ether: EtherBrowse;
  page: (sort: string, page: number, perPage: number, criteria?: Record<string, unknown>) => Promise<{ count: number; titles: string[] }>;
  all: (sort: string, perPage: number, criteria?: Record<string, unknown>) => Promise<{ counts: number[]; titles: string[] }>;
}

/** The library Ether holds now, and the one the Scene counts were taken from. */
async function world(items: KindItemInput[], counted = items, rule?: (item: KindItemInput) => boolean): Promise<World> {
  const host = new MemoryHost();
  await countLibrary(host, counted);
  const ether = etherBrowse(items);
  if (rule) ether.rule = rule;
  (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: ether.browse };
  const db = new FakeStashDB();
  db.scenes = [tagged(castScene("Tagged", ["FEMALE", 25]), "Every", "Third")];
  const page: World["page"] = async (sort, n, per_page, scene_filter = {}) => {
    const r = (await answer(host, { operationName: "FindScenes", variables: { filter: { sort, page: n, per_page }, scene_filter } }, { stashdb: db, viewer: "7" })) as { data?: any; errors?: { message: string }[] };
    assert.equal(r.errors, undefined, r.errors?.[0]?.message);
    return { count: r.data.findScenes.count, titles: r.data.findScenes.scenes.map((s: { title: string }) => s.title) };
  };
  const all: World["all"] = async (sort, perPage, criteria) => {
    const counts: number[] = [];
    const titles: string[] = [];
    for (let n = 1; n < 1000; n++) {
      const got = await page(sort, n, perPage, criteria);
      counts.push(got.count);
      titles.push(...got.titles);
      if (got.titles.length < perPage) return { counts, titles };
    }
    throw new Error("the list has no end");
  };
  return { host, ether, page, all };
}

const eachOnce = (titles: string[], want: KindItemInput[], what: string) => {
  assert.equal(new Set(titles).size, titles.length, `${what}: no Scene twice`);
  assert.deepEqual([...titles].sort(), want.map((i) => i.title).sort(), `${what}: every Scene`);
};
const TAG = (name: string) => ({ tags: { value: [`t-${name}`], modifier: "INCLUDES" } });
const never = { play_count: { value: 0, modifier: "EQUALS" } };
const plays = async (host: MemoryHost, played: number[]) => {
  const groups: Record<string, Record<string, unknown>> = {};
  for (const i of played) (groups[uuid(i)[0]!] ??= {})[uuid(i)] = { plays: 1 };
  for (const [hex, group] of Object.entries(groups)) await host.kv.put(`watch/7/${hex}`, JSON.stringify(group));
};

describe("a random order paged to its end", () => {
  it("holds every Scene once, however bunched the dates", async () => {
    for (const [n, perPage] of [[1135, 20], [4000, 200]] as const) {
      const items = bunched(n);
      const got = await (await world(items)).all("random_1234", perPage);
      eachOnce(got.titles, items, `${n} Scenes`);
      assert.deepEqual([...new Set(got.counts)], [n]);
    }
  });

  it("does so on whichever instance answers each page", async () => {
    const items = bunched(4000);
    const w = await world(items);
    const titles: string[] = [];
    for (let n = 1; n <= 20; n++) {
      restartInstanceForTest(w.host);
      titles.push(...(await w.page("random_5", n, 200)).titles);
    }
    eachOnce(titles, items, "a new instance a page");
  });

  it("does so when Scenes came and went since they were counted", async () => {
    const items = bunched(4000);
    const now = items.filter((_, i) => i % 13 !== 0);
    const w = await world(now, items.filter((_, i) => i % 7 !== 0));
    eachOnce((await w.all("random_8", 200)).titles, now, "a changed library");
  });

  it("does so for a broad filter, and beside a Viewer's own plays", async () => {
    const items = bunched(4000);
    const w = await world(items);
    eachOnce((await w.all("random_2", 400, TAG("Every"))).titles, items, "a Tag every Scene has");
    const played = upTo(1000).map((i) => i * 2);
    await plays(w.host, played);
    const left = items.filter((_, i) => i >= 2000 || i % 2 === 1);
    for (const walkFrom of [undefined, 100]) {
      walkFromForTest(walkFrom);
      restartInstanceForTest(w.host);
      const lists: [string, Record<string, unknown>, KindItemInput[]][] = [["never played", never, left], ["never played, a third of them", { ...never, ...TAG("Third") }, left.filter((i) => items.indexOf(i) % 3 === 0)]];
      for (const [what, criteria, want] of lists) {
        const got = await w.all("random_3", 200, criteria);
        eachOnce(got.titles, want, `${what}, walked from ${walkFrom}`);
        assert.equal(got.counts.at(-1), want.length, what);
      }
      walkFromForTest(undefined);
    }
  });
});

describe("a random order of a list the Scene counts cannot size", () => {
  const number = (i: KindItemInput) => Number(i.title.slice(6));
  it("holds every Scene of a range of dates, and of a number of Performers", async () => {
    const items = bunched(5000);
    const w = await world(items);
    const from = Date.UTC(2026, 10, 28) / 1000;
    const lists: [string, Record<string, unknown>, (i: KindItemInput) => boolean][] = [
      ["dates", { date: { value: "2026-11-28", modifier: "GREATER_THAN" } }, (i) => (i.released ?? 0) > from],
      ["dates of a Tag", { date: { value: "2026-11-21", modifier: "GREATER_THAN" }, ...TAG("Every") }, (i) => (i.released ?? 0) > from - 7 * DAY],
      ["Performers", { performer_count: { value: 1, modifier: "EQUALS" } }, () => true],
    ];
    for (const [what, criteria, passes] of lists) {
      const want = items.filter(passes);
      assert.ok(want.length > 3000, `${what}: ${want.length}`);
      const got = await w.all("random_9", 200, criteria);
      eachOnce(got.titles, want, what);
      assert.equal(got.counts.at(-1), want.length, what);
    }
  });

  it("holds every Scene a Rule leaves, in few browses", async () => {
    const items = bunched(12_000);
    const rules: [string, (i: KindItemInput) => boolean][] = [
      ["one in 40", (i) => number(i) % 40 === 0],
      ["the oldest", (i) => (i.released ?? 0) > 0 && (i.released ?? 0) < NEWEST - 3000 * DAY],
      ["two days", (i) => [NEWEST - 3 * DAY, NEWEST - 20 * DAY].includes(i.released ?? 0)],
    ];
    for (const [what, rule] of rules) {
      const w = await world(items, items, rule);
      w.ether.asked.length = 0;
      await w.page("random_4", 1, 40);
      assert.ok(w.ether.asked.length <= 25, `${what}: ${w.ether.asked.length} browses for a page`);
      eachOnce((await w.all("random_4", 40)).titles, items.filter(rule), what);
    }
  });

  it("is refused, never cut short, when it cannot be read in time", async () => {
    const w = await world(bunched(4000));
    const counts = await readCounts(w.host);
    await assert.rejects(findScenes(w.host, { sort: "released:desc" }, 1, 40, { counts, seed: 1, answerBy: Date.now() }), /random order/);
  });
});

describe("a random page", () => {
  it("is as likely to hold a Scene of any date", async () => {
    const items = bunched(6000);
    const w = await world(items);
    const old = new Set(items.filter((i) => (i.released ?? 0) < NEWEST - 35 * DAY).map((i) => i.title));
    const newest = new Set(items.filter((i) => (i.released ?? 0) > NEWEST - 3 * DAY).map((i) => i.title));
    let olds = 0;
    let news = 0;
    for (let seed = 0; seed < 100; seed++) {
      const { titles } = await w.page(`random_${seed}`, 1, 40);
      assert.equal(titles.length, 40);
      olds += titles.filter((t) => old.has(t)).length;
      news += titles.filter((t) => newest.has(t)).length;
    }
    for (const [what, seen, among] of [["looked up", olds, old.size], ["newest", news, newest.size]] as const) {
      const fair = (4000 * among) / 6000;
      assert.ok(seen > fair * 0.7 && seen < fair * 1.3, `${what}: ${seen} of about ${Math.round(fair)}`);
    }
  });

  it("is there when asked first, down to the last", async () => {
    const items = bunched(4010);
    const w = await world(items);
    for (let seed = 1; seed <= 12; seed++) {
      for (const [n, size] of [[100, 40], [101, 10], [102, 0]] as const) {
        restartInstanceForTest(w.host);
        const got = await w.page(`random_${seed}`, n, 40);
        assert.deepEqual([got.count, got.titles.length], [4010, size], `seed ${seed}, page ${n}`);
      }
    }
  });

  it("reads about its own rows, a page far down too", async () => {
    const w = await world(bunched(6000));
    for (const n of [1, 2, 90]) {
      restartInstanceForTest(w.host);
      w.ether.asked.length = 0;
      assert.equal((await w.page("random_6", n, 40)).titles.length, 40);
      const rows = w.ether.asked.reduce((sum, a) => sum + (a.query.limit ?? 0), 0);
      assert.ok(rows <= 200 && w.ether.asked.length <= 14, `page ${n}: ${rows} rows in ${w.ether.asked.length} browses`);
    }
  });
});

describe("the places a random order starts from", () => {
  it("stay few and even over the dates in a library of any size, counted in parts", async () => {
    const host = new MemoryHost();
    const n = 150_000;
    const item = (i: number): KindItemInput => ({ id: uuid(i), level: "scene", title: `${i}`, released: NEWEST - (i % 600) * DAY, fields: {} }) as KindItemInput;
    const puts: [string, string][] = [];
    const put = host.kv.put.bind(host.kv);
    host.kv.put = async (key, value) => {
      if (key.includes("places")) puts.push([key, value]);
      return put(key, value);
    };
    await startTally(host.kv, true, n, "2026-12-25T00:00:00Z");
    // A walk of 300 stores of its counts, two minutes apart.
    for (let at = 0; at < n; at += 500) await flushTally(host, "next", tallyItems(upTo(500).map((i) => item(at + i)), emptyTally(n)), n, undefined, T0 + (at / 500) * 120_000);
    await promoteTally(host, n, "2026-12-25T00:00:00Z");
    const places = (await readPlaces(host))!.places.map(readPlace);
    assert.ok(places.length <= PLACES_MOST && places.length > PLACES_MOST / 3, `${places.length}`);
    const recent = places.filter((p) => p.released > NEWEST - 60 * DAY).length / places.length;
    assert.ok(Math.abs(recent - 0.1) < 0.02, `a tenth of the Scenes: ${recent}`);
    const written = puts.reduce((sum, [, v]) => sum + v.length, 0);
    const kept = (await host.kv.get("counts/live/places"))!.length;
    assert.ok(written < 5 * kept, `written ${written} bytes to keep ${kept}`);
    assert.deepEqual(await host.kv.list("counts/next/"), []);
    puts.length = 0;
    await startTally(host.kv, true, n, "2026-12-25T01:00:00Z");
    await promoteTally(host, n, "2026-12-25T01:00:00Z", n, tallyItems(upTo(n).map(item), emptyTally(n)));
    assert.deepEqual(puts, [], "the same places are not written again");
    assert.deepEqual(places, [...places].sort((a, b) => b.released - a.released || (a.id < b.id ? -1 : 1)), "newest first");
  });
});
