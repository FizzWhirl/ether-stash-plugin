// Scene pages that stay within the plugin's call limit on a large library (`src/stash/paging.ts`):
// large lists walked instead of counted by Ether, a year reached by a seek, undated Scenes last
// when oldest first, and a random order, against a browse that pages and counts as Ether v0.3.18
// does: a total only when it is free or asked `"exact"` (ether#682).

import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { STATE_KEY } from "../src/catalogue/job.ts";
import { countLibrary, flushTally, forgetCounts, readCounts, startTally, tallyItems, type SceneCounts } from "../src/stash/counts.ts";
import { estimateScenes } from "../src/stash/estimates.ts";
import { chooseWalk, findScenes } from "../src/stash/paging.ts";
import { randomSeed } from "../src/stash/random-scenes.ts";
import { seekCursor } from "../src/stash/scene-browse.ts";
import { answer } from "../src/stash/graphql.ts";
import { yearRange } from "../src/stash/understand.ts";
import { etherBrowse, type EtherBrowse } from "../src/testing/ether-browse.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";

const DAY = 86_400;
const START = Date.UTC(2000, 0, 1) / 1000;
const UNDATED = 20;

/** 2,000 Scenes: the first 20 undated, then one a day from 2000; a third "Big", 1% "Rare", 2% Available. */
const library: KindItemInput[] = Array.from({ length: 2000 }, (_, i) => {
  const released = i < UNDATED ? undefined : START + i * DAY;
  return {
    id: `s${String(i).padStart(4, "0")}`,
    level: "scene",
    title: `Scene ${i}`,
    ...(released ? { released, year: new Date(released * 1000).getUTCFullYear() } : {}),
    // A length for all but every seventh (unknown: Ether sorts it as 0).
    ...(i % 7 === 0 ? {} : { index: 600 + ((i * 37) % 500) }),
    fields: {
      tags: [...(i % 3 === 0 ? ["Big"] : []), ...(i % 100 === 0 ? ["Rare"] : [])],
      availability: i % 50 === 0 ? "yes" : "no",
      studio: `Studio ${i % 40}`,
    },
  };
});

const has = (tag: string) => (i: KindItemInput) => ((i.fields?.tags as string[]) ?? []).includes(tag);
const newest = (a: KindItemInput, b: KindItemInput) => (b.released ?? 0) - (a.released ?? 0) || (a.id < b.id ? -1 : 1);
const oldest = (a: KindItemInput, b: KindItemInput) => (a.released ?? 0) - (b.released ?? 0) || (a.id < b.id ? -1 : 1);
const ids = (list: KindItemInput[]) => list.map((i) => i.id);

async function setup(): Promise<{ host: MemoryHost; eb: EtherBrowse; counts: SceneCounts }> {
  const host = new MemoryHost();
  const eb = etherBrowse(library);
  (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: eb.browse };
  await countLibrary(host, library);
  return { host, eb, counts: (await readCounts(host))! };
}

/** The browses that listed Scenes: not the library's total (no facets, one row) asked to count. */
const listed = (eb: EtherBrowse) => eb.asked.filter((a) => a.query.limit !== 1);

/** Pages 1…n of a list, joined. */
async function pages(host: MemoryHost, q: KindBrowseQuery, n: number, perPage: number, options: Parameters<typeof findScenes>[4]) {
  const out: KindItemInput[] = [];
  let count = 0;
  for (let p = 1; p <= n; p++) {
    const r = await findScenes(host, q, p, perPage, options);
    out.push(...r.items);
    count = r.count;
  }
  return { items: out, count };
}


const largeLists = () =>
  describe("large lists", () => {
  it("walks a large Tag through browses Ether answers from its tally, never counting the Tag", async () => {
    const { host, eb, counts } = await setup();
    const q = { sort: "released:desc", allFacets: { tags: ["Big"] } };
    const { items, count } = await pages(host, q, 3, 25, { counts, walkFrom: 100 });
    assert.deepEqual(ids(items), ids(library.filter(has("Big")).sort(newest).slice(0, 75)), "the same Scenes, in the same order, as Ether's own browse");
    assert.equal(count, library.filter(has("Big")).length, "the count is the Scene counts' (exact here)");
    assert.ok(eb.asked.every((a) => a.counted === 0 && !a.query.allFacets), "no browse by the Tag: each costs Ether a count of all its Scenes");
    assert.ok(eb.asked.length <= 6, `at most two browses a page: a page ending mid-batch reads that batch again (${eb.asked.length})`);
  });

  it("still asks Ether for a small list, with its facets and Ether's exact count", async () => {
    const { host, eb, counts } = await setup();
    const r = await findScenes(host, { sort: "released:desc", allFacets: { tags: ["Rare"] } }, 1, 25, { counts, walkFrom: 100 });
    assert.equal(r.count, 20);
    assert.deepEqual(listed(eb)[0]!.query.allFacets, { tags: ["Rare"] });
  });

  it("walks Unorganized (not Available: nearly every Scene) without a facet", async () => {
    const { host, eb, counts } = await setup();
    const r = await findScenes(host, { sort: "released:desc", facets: { availability: ["no"] } }, 2, 40, { counts, walkFrom: 100 });
    assert.deepEqual(ids(r.items), ids(library.filter((i) => i.fields!.availability === "no").sort(newest).slice(40, 80)));
    assert.equal(r.count, 1960, "the library less Ether's exact count of the Available ones");
    const faceted = eb.asked.filter((a) => a.query.facets);
    assert.deepEqual(faceted.map((a) => [a.query.facets, a.query.limit, a.counted]), [[{ availability: ["yes"] }, 1, 40]], "only the small complement is counted by Ether");
  });

  it("hands Ether any-of groups as its own `anyGroups` (ether#767)", async () => {
    // "lesbian red head": a Tag of one family and a Tag of another, both in `tags` (2026-11-24).
    const { host, eb, counts } = await setup();
    const both = library.filter((i) => has("Big")(i) && has("Rare")(i)).sort(newest);
    const q = { sort: "released:desc", facets: { tags: ["Big"] }, anyGroups: { tags: [["Rare", "Nowhere"]] } };
    const one = await findScenes(host, q, 1, 4, { counts, walkFrom: 100 });
    const two = await findScenes(host, q, 2, 4, { counts, walkFrom: 100 });
    assert.deepEqual([...ids(one.items), ...ids(two.items)], ids(both.slice(0, 8)));
    assert.ok(eb.asked.some((a) => JSON.stringify((a.query as { anyGroups?: unknown }).anyGroups) === JSON.stringify([{ field: "tags", values: ["Rare", "Nowhere"] }])), "sent as Ether's list");
    assert.ok(Math.abs(one.count - both.length) <= 3, `counted: ${one.count} for ${both.length}`);
  });

  it("walks a broad length filter instead of handing it to Ether, counted from the Scenes by length", async () => {
    // Live, 2026-11-23: "longer than 30 minutes" (408,000 Scenes) went to Ether, which reads every
    // match before the first page: 39 s, past the 30 s call limit ("adapter unavailable").
    const timed = library.map((i, n) => ({ ...i, fields: { ...i.fields, duration: (n % 60) * 60 } }));
    const host = new MemoryHost();
    const eb = etherBrowse(timed);
    (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: eb.browse };
    await countLibrary(host, timed);
    const counts = (await readCounts(host))!;
    const longer = (i: KindItemInput) => (i.fields!.duration as number) >= 1801;
    const r = await findScenes(host, { sort: "released:desc", facets: { duration: ["1801..1000000000000000"] } }, 2, 40, { counts, walkFrom: 100 });
    assert.deepEqual(ids(r.items), ids(timed.filter(longer).sort(newest).slice(40, 80)));
    assert.ok(Math.abs(r.count - timed.filter(longer).length) <= 40, `estimated from the counts by length: ${r.count}`);
    assert.ok(eb.asked.every((a) => !a.query.facets?.duration), "Ether is never asked to filter by length");
    const short = await findScenes(host, { sort: "released:desc", facets: { duration: ["0..59"] } }, 1, 40, { counts, walkFrom: 100 });
    assert.ok(short.items.every((i) => (i.fields!.duration as number) <= 59), "a narrow one is Ether's");
  });

  it("starts a year's walk at its last day by a seek, reading only that year", async () => {
    const { host, eb, counts } = await setup();
    const q = { sort: "released:desc", facets: { released: [yearRange(2003)] }, allFacets: { tags: ["Big"] } };
    const { items } = await pages(host, q, 10, 50, { counts, walkFrom: 50 });
    const want = library.filter((i) => i.year === 2003 && has("Big")(i)).sort(newest);
    assert.deepEqual(ids(items), ids(want), "every Big Scene of 2003, newest first, then the end");
    assert.equal(listed(eb)[0]!.query.cursor, seekCursor(true, Date.UTC(2004, 0, 1) / 1000 - 1));
    const read = eb.asked.reduce((n, a) => n + Math.min(a.query.limit ?? 0, 400), 0);
    assert.ok(read < 1000, `read about one year of Scenes, not the library (${read})`);
  });

  it("estimates a list from the Scene counts: the fewest any facet allows", async () => {
    const { counts } = await setup();
    assert.equal(estimateScenes({ allFacets: { tags: ["Big", "Rare"] } }, counts), 20);
    assert.equal(estimateScenes({ facets: { tags: ["Big", "Rare"] } }, counts), 667 + 20);
    assert.equal(estimateScenes({ facets: { released: [yearRange(2001)] } }, counts), 365);
    assert.equal(estimateScenes({ allFacets: { tags: ["Big"], performers: ["Riley Reid"] } }, counts), 667, "a Performer is taken as at most 3,000 Scenes");
    assert.equal(estimateScenes({ facets: { duration: ["0..60"] } }, counts), null, "not counted: Ether answers");
    assert.equal(estimateScenes({ query: "pool" }, counts), null);
    // An age range asks every featured age known too (shape 10): that must not stop the estimate,
    // or a broad range goes to Ether, which probes every Scene of those ages (2026-11-27).
    assert.equal(estimateScenes({ allFacets: { tags: ["Big"], agesAll: ["yes"] } }, counts), 667);
    assert.equal(estimateScenes({ excludeFacets: { availability: ["yes"] } }, counts), 1960);
  });
});

const oldestFirst = () =>
  describe("oldest first", () => {
  it("lists undated Scenes last, not first (Ether's own order since v0.4.1-beta.4, #128)", async () => {
    const { host, counts } = await setup();
    const { items, count } = await pages(host, { sort: "released:asc" }, 5, 500, { counts });
    const dated = library.filter((i) => i.released).sort(oldest);
    const undated = library.filter((i) => !i.released).sort(oldest);
    assert.deepEqual(ids(items), ids([...dated, ...undated]));
    assert.equal(count, 2000);
  });

  it("lists Scenes of unknown length last when shortest first, and first to last by length", async () => {
    const { host, counts } = await setup();
    const shortest = (a: KindItemInput, b: KindItemInput) => (a.index ?? 0) - (b.index ?? 0) || (a.id < b.id ? -1 : 1);
    const { items, count } = await pages(host, { sort: "index:asc" }, 5, 500, { counts });
    assert.deepEqual(ids(items), ids([...library.filter((i) => i.index).sort(shortest), ...library.filter((i) => !i.index).sort(shortest)]));
    assert.equal(count, 2000);
    const rare = await pages(host, { sort: "index:asc", allFacets: { tags: ["Rare"] } }, 2, 15, { counts, walkFrom: 100 });
    assert.deepEqual(ids(rare.items), ids([...library.filter((i) => has("Rare")(i) && i.index).sort(shortest), ...library.filter((i) => has("Rare")(i) && !i.index).sort(shortest)]), "a list Ether filters");
    restartInstanceForTest(host);
    const longest = await pages(host, { sort: "index:desc" }, 5, 500, { counts });
    assert.deepEqual(ids(longest.items), ids([...library].sort((a, b) => (b.index ?? 0) - (a.index ?? 0) || (a.id < b.id ? -1 : 1))), "longest first is Ether's own order");
  });

  it("does so for a list Ether filters and for a walked one", async () => {
    const { host, counts } = await setup();
    const small = await pages(host, { sort: "released:asc", allFacets: { tags: ["Rare"] } }, 2, 15, { counts, walkFrom: 100 });
    assert.deepEqual(ids(small.items), ids([...library.filter((i) => has("Rare")(i) && i.released).sort(oldest), ...library.filter((i) => has("Rare")(i) && !i.released)]));
    restartInstanceForTest(host);
    const big = await pages(host, { sort: "released:asc", allFacets: { tags: ["Big"] } }, 14, 50, { counts, walkFrom: 100 });
    const want = [...library.filter((i) => has("Big")(i) && i.released).sort(oldest), ...library.filter((i) => has("Big")(i) && !i.released).sort(oldest)];
    assert.deepEqual(ids(big.items), ids(want));
  });

  it("pages as Ether does if Ether ever refuses the plugin's own cursors", async () => {
    const { host, eb, counts } = await setup();
    eb.refuseForeignCursors = true;
    const r = await findScenes(host, { sort: "released:asc" }, 1, 30, { counts });
    const dated = [...library.filter((i) => i.released).sort(oldest), ...library.filter((i) => !i.released).sort(oldest)];
    assert.deepEqual(ids(r.items), ids(dated.slice(0, 30)), "Ether's own order, undated last (v0.4.1-beta.4), rather than an error");
    const big = await findScenes(host, { sort: "released:desc", facets: { released: [yearRange(2003)] } }, 1, 10, { counts, walkFrom: 50 });
    assert.deepEqual(ids(big.items), ids(library.filter((i) => i.year === 2003).sort(newest).slice(0, 10)));
    assert.deepEqual(eb.asked.at(-1)!.query.facets, { released: [yearRange(2003)] }, "without a seek a year is not walked (every later year first): Ether answers");
  });
});

const randomOrder = () =>
  describe("random order", () => {
  it("reads Stash's seed, changes a plain random sort every hour, and each time for one Scene", () => {
    const list = { page: 1, perPage: 40 };
    const one = { page: 1, perPage: 1 };
    assert.equal(randomSeed("random_123", list), 123);
    assert.equal(randomSeed("random_123", one), 123);
    assert.equal(randomSeed("random", list, 7_200_000), 2);
    assert.equal(randomSeed("random", { page: 2, perPage: 1 }, 7_200_000), 2);
    assert.equal(new Set(Array.from({ length: 5 }, () => randomSeed("random", one, 7_200_000))).size, 5);
    assert.equal(randomSeed("date", one), null);
  });

  it("gives the same page for the same seed, another for another, from random dates", async () => {
    const { host, eb, counts } = await setup();
    const a = await findScenes(host, { sort: "released:desc" }, 1, 20, { counts, seed: 1 });
    const again = await findScenes(host, { sort: "released:desc" }, 1, 20, { counts, seed: 1 });
    const b = await findScenes(host, { sort: "released:desc" }, 1, 20, { counts, seed: 2 });
    const next = await findScenes(host, { sort: "released:desc" }, 2, 20, { counts, seed: 1 });
    assert.equal(a.items.length, 20);
    assert.deepEqual(ids(again.items), ids(a.items));
    assert.notDeepEqual(ids(b.items), ids(a.items));
    assert.notDeepEqual(ids(next.items), ids(a.items));
    assert.notDeepEqual(ids(a.items), ids(library.slice().sort(newest).slice(0, 20)), "not newest first");
    assert.equal(a.count, 2000);
    assert.ok(eb.asked.every((x) => x.counted === 0), "no facets: Ether counts nothing");
  });

  it("answers StashFlow's random sort, and its oldest-first date sort, through FindScenes", async () => {
    const { host } = await setup();
    const find = async (filter: Record<string, unknown>) =>
      ((await answer(host, { operationName: "FindScenes", variables: { filter: { per_page: 20, ...filter } } })) as { data: { findScenes: { scenes: { id: string }[] } } }).data.findScenes.scenes.map((s) => s.id);
    const random = await find({ sort: "random_5" });
    assert.deepEqual(await find({ sort: "random_5" }), random);
    assert.notDeepEqual(random, await find({ sort: "date", direction: "DESC" }), "was newest first (2026-11-21)");
    const oldestFirst = await find({ sort: "date", direction: "ASC" });
    assert.deepEqual(oldestFirst, ids(library.filter((i) => i.released).sort(oldest).slice(0, 20)), "undated Scenes are not first");
  });

  it("fills every random page when a few Scenes are decades older than the rest", async () => {
    // Live, 2026-11-23: pages of 40 came back with 31 or 10 Scenes. Jumps were spread evenly
    // between the oldest and newest dates, so most landed in sparse decades and found the same
    // few old Scenes again; four jumps then left the page short.
    const old = [1950, 1958, 1964, 1971, 1979].map((y, i) => {
      const released = Date.UTC(y, 5, 1) / 1000;
      return { id: `old${i}`, level: "scene", title: `Old ${i}`, released, year: y, fields: {} } as KindItemInput;
    });
    const skewed = [...old, ...library];
    const host = new MemoryHost();
    const eb = etherBrowse(skewed);
    (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: eb.browse };
    await countLibrary(host, skewed);
    const counts = (await readCounts(host))!;
    for (let seed = 1; seed <= 25; seed++) {
      const r = await findScenes(host, { sort: "released:desc" }, 1, 40, { counts, seed });
      assert.equal(new Set(ids(r.items)).size, 40, `seed ${seed}: a full page of different Scenes`);
    }
  });

  it("shuffles a small list whole, so its pages never repeat a Scene", async () => {
    const { host, counts } = await setup();
    const q = { sort: "released:desc", allFacets: { tags: ["Rare"] } };
    const one = await findScenes(host, q, 1, 8, { counts, seed: 9 });
    const two = await findScenes(host, q, 2, 8, { counts, seed: 9 });
    const three = await findScenes(host, q, 3, 8, { counts, seed: 9 });
    const all = [...ids(one.items), ...ids(two.items), ...ids(three.items)];
    assert.deepEqual([...all].sort(), ids(library.filter(has("Rare"))).sort());
    assert.notDeepEqual(all, ids(library.filter(has("Rare")).sort(newest)));
    assert.equal(one.count, 20);
  });
});

// ---------------------------------------------------------------------------------------------
// Counts that match what paging returns (live 2026-11-22: a tally begun 2.5% into the shape-4
// rewrite and scaled 39× to StashDB's total, while Ether held fewer Scenes and only rewritten
// ones had looks). Each case compares the count with the Scenes the list's pages return.

/**
 * 2,000 Scenes in Ether; StashDB says 2,600 (the walk's size). The first 500 are rewritten with
 * shape 4 (looks and ages); the tally began partway and counted Scenes 300–499 only.
 */
const rewriting: KindItemInput[] = Array.from({ length: 2000 }, (_, i) => {
  const released = START + i * DAY;
  const shaped = i < 500;
  return {
    id: `r${String(i).padStart(4, "0")}`,
    level: "scene",
    title: `Scene ${i}`,
    released,
    year: new Date(released * 1000).getUTCFullYear(),
    fields: {
      tags: [...(i % 4 === 0 ? ["Lesbian"] : []), ...(i % 5 === 0 ? ["Threesome"] : []), ...(i % 100 === 0 ? ["Rare"] : [])],
      availability: i % 50 === 0 ? "yes" : "no",
      // Studio "Solo": one Scene the tally saw, 31 it did not.
      studio: i === 310 || (i >= 1500 && i <= 1530) ? "Solo" : `Studio ${i % 40}`,
      ...(shaped ? { hair: i % 10 === 0 ? "Red" : "Brunette", ages: [i % 2 === 0 ? "22" : "35"] } : {}),
    },
  };
});

async function midRewrite(): Promise<{ host: MemoryHost; eb: EtherBrowse; counts: SceneCounts }> {
  const host = new MemoryHost();
  const eb = etherBrowse(rewriting);
  (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: eb.browse };
  await startTally(host.kv, false, 2600, "2026-11-21T10:57:43Z");
  await flushTally(host, "next", tallyItems(rewriting.slice(300, 500)), 2600);
  const state = { version: 1, scenesSince: null, editsSince: null, lastError: null, lastFinished: null, itemShape: 3, run: { kind: "sync", full: true, shape: 4, counts: { upserted: 500, deleted: 0, performerMoves: 0, refetches: 0 } } };
  await host.kv.put(STATE_KEY, JSON.stringify(state));
  forgetCounts(host);
  return { host, eb, counts: (await readCounts(host))! };
}

/** Every page of a list until one comes back short; the count each page reported. */
async function everyPage(host: MemoryHost, q: KindBrowseQuery, perPage: number, options: Parameters<typeof findScenes>[4]) {
  const items: KindItemInput[] = [];
  const counts: number[] = [];
  for (let p = 1; p < 200; p++) {
    const r = await findScenes(host, q, p, perPage, options);
    items.push(...r.items);
    counts.push(r.count);
    if (r.items.length < perPage) break;
  }
  return { items, counts, last: counts.at(-1)! };
}

const where = (test: (i: KindItemInput) => boolean) => rewriting.filter(test).length;
const tagsOf = (i: KindItemInput) => (i.fields!.tags as string[]) ?? [];

const countsMatch = () =>
  describe("counts match what paging returns", () => {
  it("counts the library as Ether does, not as StashDB's walk size", async () => {
    const { host, counts } = await midRewrite();
    assert.equal(counts.scenes, 2600, "the tally stands for StashDB's 2,600");
    const r = await findScenes(host, { sort: "released:desc" }, 1, 25, { counts, walkFrom: 50 });
    assert.equal(r.count, 2000, "Ether holds 2,000");
  });

  it("applies an exclusion to a walked count: all of A and B, plus A without B, is A", async () => {
    // Live: Lesbian excluding Threesome reported 72,081, Lesbian alone.
    const { host, counts } = await midRewrite();
    const opts = { counts, walkFrom: 50 };
    const a = await findScenes(host, { sort: "released:desc", facets: { tags: ["Lesbian"] } }, 1, 25, opts);
    const both = await findScenes(host, { sort: "released:desc", allFacets: { tags: ["Lesbian", "Threesome"] } }, 1, 25, opts);
    const without = await findScenes(host, { sort: "released:desc", facets: { tags: ["Lesbian"] }, excludeFacets: { tags: ["Threesome"] } }, 1, 25, opts);
    assert.equal(a.count, 500);
    assert.equal(both.count + without.count, a.count);
    assert.equal(without.count, where((i) => tagsOf(i).includes("Lesbian") && !tagsOf(i).includes("Threesome")), "400, as listed");
    const listed = await everyPage(host, { sort: "released:desc", facets: { tags: ["Lesbian"] }, excludeFacets: { tags: ["Threesome"] } }, 100, opts);
    assert.equal(listed.items.length, 400);
    assert.equal(listed.last, 400);
    // A small overlap is counted by Ether: exact.
    const rare = await findScenes(host, { sort: "released:desc", facets: { tags: ["Lesbian"] }, excludeFacets: { tags: ["Rare"] } }, 1, 25, opts);
    assert.equal(rare.count, where((i) => tagsOf(i).includes("Lesbian") && !tagsOf(i).includes("Rare")));
  });

  it("counts looks and ages among the Scenes rewritten so far, not the whole library", async () => {
    // Live: hair Red 44,472 for 8,078; performer_age < 25 668,655 for 41,177.
    const { host, counts } = await midRewrite();
    const red = where((i) => i.fields!.hair === "Red");
    const young = where((i) => ((i.fields!.ages as string[]) ?? []).some((a) => Number(a) < 25));
    assert.equal(counts.of("hair", "Red"), 260, "the old reading: 20 of 200 sampled, scaled to 2,600");
    // Small: Ether answers, exactly.
    const r = await everyPage(host, { sort: "released:desc", facets: { hair: ["Red"] } }, 25, { counts, walkFrom: 100 });
    assert.equal(r.items.length, red);
    assert.deepEqual(new Set(r.counts), new Set([red]));
    // Walked: the share of the 500 rewritten Scenes.
    restartInstanceForTest(host);
    const walked = await everyPage(host, { sort: "released:desc", facets: { hair: ["Red"] } }, 25, { counts, walkFrom: 20 });
    assert.equal(walked.counts[0], red);
    assert.equal(walked.items.length, red);
    const ages = ["18", "19", "20", "21", "22", "23", "24"];
    const y = await everyPage(host, { sort: "released:desc", facets: { ages } }, 100, { counts, walkFrom: 100 });
    assert.equal(y.counts[0], young, "walked: 250, not 1,300");
    assert.equal(y.items.length, young);
  });

  it("counts Unorganized as the library less the Available Scenes", async () => {
    // Live: organized false reported 1,131,106, the whole library.
    const { host, counts } = await midRewrite();
    const opts = { counts, walkFrom: 50 };
    const yes = await findScenes(host, { sort: "released:desc", facets: { availability: ["yes"] } }, 1, 25, opts);
    const no = await findScenes(host, { sort: "released:desc", facets: { availability: ["no"] } }, 1, 25, opts);
    const all = await findScenes(host, { sort: "released:desc" }, 1, 25, opts);
    assert.equal(yes.count, 40);
    assert.equal(no.count, 1960);
    assert.equal(yes.count + no.count, all.count);
  });

  it("reports Ether's exact count for a small list, whatever the scaled tally says", async () => {
    // Live: Studio 1111 Customs, 1 Scene sampled, showed 78 (scaled) and listed 327.
    const { host, counts } = await midRewrite();
    assert.equal(counts.of("studio", "Solo"), 13, "the old reading");
    const r = await everyPage(host, { sort: "released:desc", facets: { studio: ["Solo"] } }, 10, { counts });
    assert.equal(r.items.length, 32);
    assert.deepEqual(new Set(r.counts), new Set([32]));
    const big = await findScenes(host, { sort: "released:desc", allFacets: { tags: ["Lesbian"] } }, 1, 25, { counts });
    assert.equal(big.count, 500, "under WALK_FROM: Ether's own count");
  });

  it("asks Ether for a list too sparse to walk, with its exact count, and keeps it past the end", async () => {
    const { host, counts } = await midRewrite();
    // Scenes 0–19 have Lesbian; tags taken as independent of Studio 0 (every 40th: 50 Scenes) say
    // 500 × 50 / 2,000 = 12 Scenes (really 49). Walking 10 of them a page would read ~1,500 rows a
    // page; Ether reads the two values' 550 rows: Ether answers, exactly, from the first page.
    const q = { sort: "released:desc", facets: { studio: ["Studio 0"] }, allFacets: { tags: ["Lesbian"] } };
    const want = where((i) => i.fields!.studio === "Studio 0" && tagsOf(i).includes("Lesbian"));
    assert.equal(chooseWalk(13, 2000, 10), false);
    // The live searches the costs were measured on (2026-11-22, ~990k Scenes, 25 a page): Ether
    // for narrow lists of several facets, the walk for broad ones.
    const LIVE = 990_000;
    assert.equal(chooseWalk(6774, LIVE, 25), false, "redhead lesbian: Ether (0.5–1.6 s vs a walk's 2.3–2.7 s)");
    assert.equal(chooseWalk(3029, LIVE, 25), false, "stokings redhed: Ether (0.35–0.9 s vs 3.5–4.7 s)");
    assert.equal(chooseWalk(59794, LIVE, 25), true, "redhead: the walk (0.4 s vs Ether's 6.3 s)");
    assert.equal(chooseWalk(60830, LIVE, 25), true, "lesbian: the walk (0.6–1.4 s vs 7.9 s)");
    const r = await everyPage(host, q, 10, { counts, walkFrom: 20 });
    assert.deepEqual(new Set(r.counts), new Set([want]), "Ether's count on every page");
    assert.equal(r.items.length, want);
    assert.equal(r.last, want, "the end: what was listed");
    const past = await findScenes(host, q, r.counts.length + 3, 10, { counts, walkFrom: 20 });
    assert.deepEqual(past.items, []);
    assert.equal(past.count, want, "past the end, still what was listed");
  });
});

// ---------------------------------------------------------------------------------------------
// Age ranges (live 2026-11-22: "a Performer under 25" reported 398,108 of 430,908, "under 30"
// 557,720 of 669,493; each age's count taken as independent of the others gives 10–18% too few,
// since most Scenes have one featured Performer, so one age).

/** 3,000 Scenes with 0–4 featured Performers of 18–45, a fixed pseudo-random mix. */
const aged: KindItemInput[] = (() => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  return Array.from({ length: 3000 }, (_, i) => {
    const r = rnd();
    const k = r < 0.1 ? 0 : r < 0.75 ? 1 : r < 0.93 ? 2 : r < 0.98 ? 3 : 4;
    const ages = [...new Set(Array.from({ length: k }, () => String(18 + Math.floor(rnd() * rnd() * 28))))];
    const released = START + i * DAY;
    return { id: `a${String(i).padStart(4, "0")}`, level: "scene", title: `Scene ${i}`, released, year: new Date(released * 1000).getUTCFullYear(), fields: ages.length ? { ages } : {} };
  });
})();

const agesOf = (i: KindItemInput) => ((i.fields!.ages as string[]) ?? []).map(Number);
const range = (lo: number, hi: number) => Array.from({ length: hi - lo + 1 }, (_, k) => String(lo + k));

const ageRanges = () =>
  describe("age range counts", () => {
  async function agedHost() {
    const host = new MemoryHost();
    const eb = etherBrowse(aged);
    (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: eb.browse };
    await countLibrary(host, aged);
    return { host, counts: (await readCounts(host, ["ages"]))! };
  }

  it("counts a Scene with a Performer in the range once, however many are", async () => {
    const { host, counts } = await agedHost();
    for (const [lo, hi] of [[18, 24], [18, 29], [20, 22], [30, 45]] as const) {
      const want = aged.filter((i) => agesOf(i).some((a) => a >= lo && a <= hi)).length;
      const r = await everyPage(host, { sort: "released:desc", facets: { ages: range(lo, hi) } }, 1000, { counts, walkFrom: 50 });
      assert.equal(r.items.length, want, `${lo}–${hi} listed`);
      // Exact but for a Scene of 3+ ages whose youngest and oldest are both outside the range.
      const over = aged.filter((i) => {
        const a = agesOf(i);
        return a.length >= 3 && !a.some((x) => x >= lo && x <= hi) && Math.min(...a) < lo && Math.max(...a) > hi;
      }).length;
      assert.ok(r.counts[0]! >= want && r.counts[0]! <= want + over, `${lo}–${hi}: counted ${r.counts[0]}, listed ${want}`);
    }
  });

  it("counts every Performer in the range (\"girls under 30\") exactly", async () => {
    const { host, counts } = await agedHost();
    const q = { sort: "released:desc", facets: { ages: range(18, 29) }, excludeFacets: { ages: range(30, 99) } };
    const want = aged.filter((i) => agesOf(i).length > 0 && agesOf(i).every((a) => a < 30)).length;
    const r = await everyPage(host, q, 1000, { counts, walkFrom: 50 });
    assert.equal(r.items.length, want);
    assert.equal(r.counts[0], want);
  });

  it("falls back to each age's count for a tally counted before spans of ages", async () => {
    const { host } = await agedHost();
    await host.kv.delete("counts/live/agespan");
    forgetCounts(host);
    const counts = (await readCounts(host, ["ages"]))!;
    const r = await findScenes(host, { sort: "released:desc", facets: { ages: range(18, 24) } }, 1, 25, { counts, walkFrom: 50 });
    assert.ok(r.count > 0);
  });
});

largeLists();
oldestFirst();
randomOrder();
countsMatch();
ageRanges();
