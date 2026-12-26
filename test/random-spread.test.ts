// A random order of a large list (#174): paged to its end it holds every Scene once, wherever in
// the Catalogue's dates the Scenes are bunched, and a page costs about its own rows.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { KindItemInput } from "../src/host.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";
import { countLibrary, emptyTally, flushTally, needsRecount, promoteTally, readCounts, readPlaces, recountStep, startTally, tallyItems } from "../src/stash/counts.ts";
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

/** A share of the way from 0 to 1 by a number, as if by chance. */
const chance = (i: number, of = 0) => {
  let h = Math.imul(i + 1, 0x9e3779b1) ^ Math.imul(of + 7, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 2 ** 32;
};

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

  it("does so while Scenes are looked up or played", async () => {
    // Cut anew for the count they have by page 11, the stretches of either would be shorter.
    for (const perPage of [57, 100]) {
      const items = bunched(4400);
      const held = items.slice(0, 4000);
      const w = await world(held, items.slice(0, 4000));
      const titles: string[] = [];
      for (let n = 1; n <= Math.ceil(4400 / perPage); n++) {
        titles.push(...(await w.page("random_7", n, perPage)).titles);
        if (n === 10) held.push(...items.slice(4000));
        if (n === 10) restartInstanceForTest(w.host);
      }
      assert.equal(new Set(titles).size, titles.length, `pages of ${perPage}: no Scene twice`);
      const missed = items.slice(0, 4000).filter((i) => !titles.includes(i.title));
      assert.equal(missed.length, 0, `pages of ${perPage}: ${missed.length} missed`);

      const played = [4300, 4301];
      const v = await world(items);
      const seen: string[] = [];
      for (let n = 1; n <= 30; n++) {
        if (n === 11) for (let i = 0; i < 400; i++) played.push(i);
        await plays(v.host, played);
        if (n === 11) restartInstanceForTest(v.host);
        seen.push(...(await v.page("random_7", n, perPage, never)).titles);
      }
      assert.ok(seen.length - new Set(seen).size <= perPage, `pages of ${perPage}, 400 played: ${seen.length - new Set(seen).size} twice`);
    }
  });

  it("goes on with the Scenes that came once those there were are shown, a recount or none meanwhile", async () => {
    const items = bunched(4400);
    for (const [criteria, recounted] of [[{}, false], [never, false], [{}, true]] as const) {
      const held = items.slice(0, 4000);
      const w = await world(held, items.slice(0, 4000));
      await plays(w.host, [5000]);
      const titles: string[] = [];
      for (let n = 1; n <= 44; n++) {
        if (n === (recounted ? 21 : 41)) {
          held.push(...items.slice(4000));
          if (recounted) await countLibrary(w.host, held, new Date(T0).toISOString());
          restartInstanceForTest(w.host);
        }
        const got = await w.page("random_5", n, 100, criteria);
        assert.equal(got.titles.length, 100, `page ${n}`);
        titles.push(...got.titles);
        if (n > 40) assert.equal(got.count, 4400);
      }
      eachOnce(titles, items, recounted ? "recounted" : "come at the end");
    }
  });

  it("costs the same to its last page in an unchanged library as before", async () => {
    const w = await world(bunched(4000));
    for (let n = 1; n <= 39; n++) await w.page("random_5", n, 100);
    w.ether.asked.length = 0;
    await w.page("random_5", 40, 100);
    const last = w.ether.asked.length;
    await w.page("random_5", 41, 100);
    assert.ok(last <= 8 && w.ether.asked.length - last <= 2, `${last}, then ${w.ether.asked.length - last}`);
  });

  it("does so in a library of 3,317, all of it and never played, counted by this version or by the one before", async () => {
    const items = bunched(3317);
    for (const counted of ["now", "before"]) {
      const w = await world(items);
      if (counted === "before") {
        const meta = JSON.parse((await w.host.kv.get("counts/meta"))!);
        delete meta.live.places;
        meta.live.v = 4;
        await w.host.kv.put("counts/meta", JSON.stringify(meta));
        await w.host.kv.delete("counts/live/places");
        assert.ok(needsRecount(meta, T0), "counted again at the next chance");
      }
      await plays(w.host, upTo(17));
      for (const [criteria, want] of [[{}, items], [never, items.slice(17)]] as const) {
        const got = await w.all("random_1234", 40, criteria);
        if (counted === "now") eachOnce(got.titles, want, `${want.length} Scenes`);
        else assert.deepEqual([new Set(got.titles).size, got.titles.length, [...new Set(got.counts)]], [3000, 3000, [3000]], "3,000 of them until then, each once, and counted so");
      }
    }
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

  it("holds every Scene of a list just past 3,000", async () => {
    // Libraries of which a trial of 80 Scenes says less than 3,000.
    for (const from of [6, 8, 12, 15]) {
      const items = bunched(9000).map((item, i) => (chance(i, from) < 0.36 ? { ...item, fields: { ...item.fields, performerCount: 2 } } : item));
      const two = items.filter((i) => i.fields?.performerCount === 2);
      assert.ok(two.length > 3100);
      const got = await (await world(items)).page("random_9", 1, 40, { performer_count: { value: 2, modifier: "EQUALS" } });
      assert.equal(got.count, two.length, `library ${from}`);
    }
  });

  it("holds every Scene of a list with an age the counts do not hold", async () => {
    // One in six, of men, whose ages are not counted: 1,500, more than the 1,000 read of an uncounted list.
    const items = upTo(9000).map((i) => sceneToItem({ ...castScene(`Scene ${i}`, ["MALE", chance(i) < 1 / 6 ? 40 : 25]), id: uuid(i) } as StashScene, false));
    const w = await world(items);
    const counts = await readCounts(w.host);
    const seen: string[] = [];
    for (let n = 1; n <= 9; n++) {
      const query = { sort: "released:desc", ages: [{ genders: ["MALE"], lo: 40, hi: 40 }] };
      seen.push(...(await findScenes(w.host, query, n, 200, { counts, seed: 3, featured: ["FEMALE"] })).items.map((i) => i.title));
    }
    eachOnce(seen, items.filter((_, i) => chance(i) < 1 / 6), "men of 40");
  });

  it("asks Ether once for a count it does not give, whatever the Viewer's Rules leave", async () => {
    const items = bunched(9000).map((item, i) => (chance(i) < 0.4 ? { ...item, fields: { ...item.fields, performerCount: 2 } } : item));
    const two = { performer_count: { value: 2, modifier: "EQUALS" } };
    // Over 3,000 is many here: the filter would have Ether read 3,600 rows, whatever a Rule leaves of them.
    for (const [walkFrom, rule, most] of [[20_000, undefined, 1], [3000, (i: KindItemInput) => Number(i.title.slice(6)) % 4 === 0, 0]] as const) {
      const w = await world(items, items, rule);
      const kinds = (w.host as unknown as { kinds: { browse: EtherBrowse["browse"] } }).kinds;
      const real = kinds.browse;
      let asked = 0;
      kinds.browse = (kind, q) => {
        if (q.total === "exact" && Object.keys(q.facets ?? {}).length > 0) {
          asked++;
          throw new Error("canceling statement due to statement timeout");
        }
        return real(kind, q);
      };
      walkFromForTest(walkFrom);
      try {
        const titles: string[] = [];
        for (let n = 1; n <= 6; n++) {
          restartInstanceForTest(w.host);
          titles.push(...(await w.page("random_9", n, 40, two)).titles);
        }
        assert.equal(new Set(titles).size, 240);
      } finally {
        walkFromForTest(undefined);
      }
      assert.equal(asked, most, `many from ${walkFrom}`);
    }
  });

  it("goes on where it was refused, when asked again", async () => {
    // One Tag's 600 Scenes are the newest: most lots of stretches hold none.
    const items = bunched(9000).sort((a, b) => (b.released ?? 0) - (a.released ?? 0)).map((item, i) => ({ ...item, fields: { ...item.fields, tags: i < 600 ? ["Rare"] : ["Every"] } }));
    const w = await world(items);
    const counts = await readCounts(w.host);
    const query = { facets: { tags: ["Rare"] }, sort: "released:desc" };
    const whole = (await findScenes(w.host, query, 1, 100, { counts, seed: 1, walkFrom: 500 })).items.map((i) => i.id);
    const again = await world(items);
    let left = 0;
    const real = (again.host as unknown as { kinds: { browse: (k: string, q: unknown) => unknown } }).kinds.browse;
    const now = Date.now;
    let clock = now();
    (again.host as unknown as { kinds: { browse: unknown } }).kinds.browse = (k: string, q: unknown) => {
      clock += 1000;
      return real(k, q);
    };
    Date.now = () => clock;
    try {
      let got: string[] | null = null;
      for (; !got && left < 12; left++) {
        restartInstanceForTest(again.host);
        got = await findScenes(again.host, query, 1, 100, { counts, seed: 1, walkFrom: 500, answerBy: clock + 12_000 }).then(
          (r) => r.items.map((i) => i.id),
          (e: Error) => {
            assert.match(e.message, /random order/);
            return null;
          },
        );
      }
      assert.ok(left > 1, "refused at first");
      assert.deepEqual(got, whole, "the page it would have been");
    } finally {
      Date.now = now;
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
  it("of what a Viewer has not played reads no more for the whole library having been read first", async () => {
    const items = bunched(4000);
    const reads = async (first: boolean) => {
      const w = await world(items);
      if (first) await w.page("random_6", 1, 40);
      await plays(w.host, upTo(3700));
      const before = w.ether.asked.length;
      for (let n = 1; n <= 3; n++) await w.page("random_6", n, 40, never);
      return w.ether.asked.length - before;
    };
    assert.ok((await reads(true)) <= (await reads(false)));
  });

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
  it("are counted again when the last of them were lost as the counts went into use", async () => {
    const items = bunched(3100);
    const w = await world(items);
    const before = { ...(await readCounts(w.host))! };
    const meta = JSON.parse((await w.host.kv.get("counts/meta"))!);
    meta.live.v = 4;
    await w.host.kv.put("counts/meta", JSON.stringify(meta));
    const list = async (cursor: string, limit: number) => {
      const rest = [...items].sort((a, b) => (a.id < b.id ? -1 : 1)).filter((i) => i.id > cursor);
      const page = rest.slice(0, limit);
      return { items: page, total: items.length, ...(rest.length > limit ? { nextCursor: page.at(-1)!.id } : {}) };
    };
    const at = (n: number) => new Date(T0 + n * 60_000).toISOString();
    for (const lost of [1, 5, 14, 16]) {
      // The host stops at one of the writes that put the counts into use.
      const put = w.host.kv.put.bind(w.host.kv);
      let writes = 0;
      w.host.kv.put = async (key, value) => {
        if ((key.startsWith("counts/live/") || (key === "counts/meta" && !JSON.parse(value).next)) && ++writes === lost) throw new Error("stopped");
        return put(key, value);
      };
      const stale = JSON.parse((await w.host.kv.get("counts/meta"))!);
      stale.live.v = 4;
      await put("counts/meta", JSON.stringify(stale));
      await recountStep(w.host, list, at(lost * 10)).catch(() => null);
      w.host.kv.put = put;
      for (let n = 1; n < 6 && needsRecount(JSON.parse((await w.host.kv.get("counts/meta"))!), T0 + (lost * 10 + n) * 60_000); n++) await recountStep(w.host, list, at(lost * 10 + n));
      restartInstanceForTest(w.host);
      assert.equal((await readPlaces(w.host))?.places.length, 3100, `stopped at write ${lost}`);
      const now = (await readCounts(w.host))!;
      assert.deepEqual([now.scenes, now.of("tags", "Third")], [before.scenes, before.of("tags", "Third")], `stopped at write ${lost}`);
    }
  });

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
