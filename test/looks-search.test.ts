// Searching by the featured Performers' ages and looks (item shape 4) and StashDB's trending list:
// StashFlow's search words (`understand.ts`), Stash's `performer_age` and `performers_filter`
// criteria, and the "trending" word and preset (`scenes.ts`).

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { ITEM_SHAPE, sceneToItem } from "../src/catalogue/item.ts";
import { emptyState, STATE_KEY } from "../src/catalogue/job.ts";
import { countLibrary, forgetCounts } from "../src/stash/counts.ts";
import { TRENDING_KEY } from "../src/catalogue/trending.ts";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { answer } from "../src/stash/graphql.ts";
import { agesOf, understand, wordsOf } from "../src/stash/understand.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB, T0 } from "../src/testing/fake-stashdb.ts";
import { facetFilter, MemoryHost } from "../src/testing/memory-host.ts";

let n = 0;
type Looks = { gender?: string; birth?: string; hair?: string; ethnicity?: string; country?: string; start?: number };
function scene(title: string, date: string, tags: string[], ...cast: Looks[]): StashScene {
  const s = FakeStashDB.scene(++n, T0 - n * 60_000);
  s.title = title;
  s.release_date = date;
  s.tags = tags.map((name) => ({ id: `t-${name}`, name }));
  s.performers = cast.map((p, i) => ({
    as: null,
    performer: {
      id: `p-${n}-${i}`, name: `Performer ${n}-${i}`, disambiguation: null, gender: p.gender ?? "FEMALE", deleted: false, merged_into_id: null, aliases: [],
      birth_date: p.birth ?? null, hair_color: p.hair ?? null, ethnicity: p.ethnicity ?? null, country: p.country ?? null, career_start_year: p.start ?? null,
    },
  }));
  return s;
}

const young = scene("Young pair", "2024-06-01", ["Lesbian"], { birth: "2000-01-01", hair: "RED", country: "CZ" }, { birth: "1999-03-01", hair: "BLONDE" });
const mixed = scene("Mixed pair", "2024-06-01", ["Lesbian"], { birth: "2000-01-01", hair: "BLONDE", ethnicity: "ASIAN" }, { birth: "1980-01-01", hair: "BRUNETTE" });
const older = scene("Older pair", "2024-06-01", ["Lesbian"], { birth: "1980-01-01", hair: "RED", ethnicity: "LATIN" }, { gender: "MALE", birth: "2004-01-01" });
const teen = scene("First time", "2024-06-01", ["Solo"], { birth: "2005-09-01", hair: "BRUNETTE", start: 2024, ethnicity: "BLACK" });
const unknown = scene("No dates", "2024-06-01", ["Lesbian"], { hair: "RED" });
const scenes = [young, mixed, older, teen, unknown];
const women = { keep: [], drop: [], list: ["FEMALE"] };
const items = scenes.map((s) => sceneToItem(s, true, women));

const values = (item: KindItemInput, field: string): string[] => {
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? (x as { name: string }).name : String(x)));
};

/** A library fully written with item shape 4 and counted, unless `shape` says otherwise. */
async function library(trending?: string[], shape = ITEM_SHAPE) {
  const host = new MemoryHost();
  // The Performers screens list women, as the items were written.
  (host as unknown as { settings: unknown }).settings = { get: () => ({ listGenders: women.list }) };
  await host.kv.put(STATE_KEY, JSON.stringify({ ...emptyState(), itemShape: shape }));
  await countLibrary(host.kv, items);
  const browses: KindBrowseQuery[] = [];
  (host as unknown as Record<string, unknown>).kinds = {
    ...host.kinds,
    browse: (_kind: string, q: KindBrowseQuery) => {
      browses.push(q);
      let list = items.filter(facetFilter(q, values));
      if (q.query) list = list.filter((i) => q.query!.toLowerCase().split(" ").every((w) => i.title.toLowerCase().includes(w)));
      return { items: list.slice(0, q.limit ?? 200), total: list.length };
    },
  };
  if (trending) void host.kv.put(TRENDING_KEY, JSON.stringify({ at: T0, tried: T0, ids: trending }));
  return { host, browses };
}

type Result = { data?: Record<string, any>; errors?: { message: string }[] };
async function search(q: string, opts: { scene_filter?: Record<string, unknown>; trending?: string[]; sort?: string; shape?: number } = {}) {
  const { host, browses } = await library(opts.trending, opts.shape);
  const db = new FakeStashDB();
  db.scenes = scenes;
  const r = (await answer(host, { operationName: "FindScenes", variables: { filter: { q, per_page: 50, ...(opts.sort ? { sort: opts.sort } : {}) }, scene_filter: opts.scene_filter ?? {} } }, { stashdb: db })) as Result;
  // The last browse is the list; the reading's own comes first when it found nothing and the words as typed answered (`title-search.ts`).
  return { r, query: browses.at(-1), read: browses.find((b) => b.sort && (b.allFacets || b.facets)), titles: (r.data?.findScenes?.scenes ?? []).map((s: { title: string }) => s.title) as string[] };
}

beforeEach(() => {
  forgetCounts();
});

describe("ages in a search", () => {
  const ages = (q: string) => {
    const a = agesOf(wordsOf(q));
    return a ? [a.lo, a.hi] : null;
  };

  it("reads under, over, ranges, decades and teen, narrowing each other", () => {
    assert.deepEqual(ages("under 30"), [18, 29]);
    // A gender word beside the age makes it that gender's (docs/rules-ages/grilling-notes.md, 11; test/whose-age.test.ts).
    assert.deepEqual(agesOf(wordsOf("girls under 30"))!.whose, [{ gender: "FEMALE", lo: 18, hi: 29 }]);
    assert.deepEqual(ages("over 40"), [41, 120]);
    assert.deepEqual(ages("younger than 25"), [18, 24]);
    assert.deepEqual(ages("25 to 30 years old"), [25, 30]);
    assert.deepEqual(ages("20-25"), [20, 25]);
    assert.deepEqual(ages("22 year old"), [22, 22]);
    assert.deepEqual(ages("aged 22"), [22, 22]);
    assert.deepEqual(ages("in her 20s"), [20, 29]);
    assert.deepEqual(ages("teen"), [18, 19]);
    assert.deepEqual(ages("over 20 under 25"), [21, 24]);
  });

  it("reads at least, at most, or older, or younger, between, aged … to, and the symbols", () => {
    assert.deepEqual(ages("at least 25"), [25, 120]);
    assert.deepEqual(ages("at most 30"), [18, 30]);
    assert.deepEqual(ages("min 21"), [21, 120]);
    assert.deepEqual(ages("max 21"), [18, 21]);
    assert.deepEqual(ages("25 or older"), [25, 120]);
    assert.deepEqual(ages("30 or younger"), [18, 30]);
    assert.deepEqual(ages("25+"), [25, 120]);
    assert.deepEqual(ages("between 20 and 25"), [20, 25]);
    assert.deepEqual(ages("aged 20 to 25"), [20, 25]);
    assert.deepEqual(ages("<30"), [18, 29]);
    assert.deepEqual(ages("> 40"), [41, 120]);
    assert.deepEqual(ages("<=30"), [18, 30]);
    assert.deepEqual(ages(">= 25 lesbian"), [25, 120]);
    assert.deepEqual(ages("≤ 22"), [18, 22]);
    assert.deepEqual(ages("only 18 lesbian"), [18, 18]);
    assert.deepEqual(ages("just 19"), [19, 19]);
  });

  it("reads all, every, both and each as every featured Performer in range", () => {
    const every = (q: string) => {
      const a = agesOf(wordsOf(q));
      return a ? [a.lo, a.hi, a.every === true] : null;
    };
    assert.deepEqual(every("all 18 lesbian"), [18, 18, true]);
    // "only" and "just" say no one else: every featured Performer, the number before or after
    // (2026-11-25: "18 only lesbians" was the Tag Teen (18–22) and the word "only").
    assert.deepEqual(every("only 18 lesbian"), [18, 18, true]);
    assert.deepEqual(every("18 only lesbians"), [18, 18, true]);
    assert.deepEqual(every("19 just"), [19, 19, true]);
    assert.deepEqual(wordsOf("18 only lesbians").filter((_, i) => !agesOf(wordsOf("18 only lesbians"))!.used.has(i)).map((w) => w.key), ["lesbians"], "nothing left as text");
    assert.deepEqual(every("both under 25"), [18, 24, true]);
    assert.deepEqual(every("every performer over 30"), [31, 120, true]);
    assert.deepEqual(every("all performers 18"), [18, 18, true]);
    assert.deepEqual(every("all girls 18"), [18, 18, true], "a bare age: \"girls\" names no gender (test/whose-age.test.ts)");
    assert.deepEqual(every("each aged 20 to 25"), [20, 25, true]);
    assert.deepEqual(every("all 25+"), [25, 120, true]);
    // Every age a search reads is strict (2026-11-25, the owner's rule), with "all" or without.
    assert.deepEqual(every("under 25"), [18, 24, true]);
    assert.deepEqual(every("18 lesbians"), [18, 18, true], "a bare age is that age, not StashDB's Tag Teen (18–22)");
    assert.equal(every("all girls"), null, "no age, no reading");
  });

  it("reads a lone bare number from 18 to 59 as an age, and leaves other numbers alone", () => {
    assert.deepEqual(ages("21 jump street"), [21, 21], "an age; a title search still falls back to the words as typed");
    assert.deepEqual(ages("25 to 30"), [25, 30]);
    assert.equal(ages("69 position"), null, "past 59: a word StashDB may know");
    assert.equal(ages("brazzers 26 11 17"), null, "several bare numbers: a date, not ages");
    assert.equal(ages("younger sister"), null);
    assert.equal(ages("max born"), null, "a name, with no age after it");
    assert.equal(ages("between us"), null);
    assert.equal(ages("only fans"), null);
  });

  it("finds Scenes with every featured Performer in range, and drops the words", async () => {
    const { query, titles } = await search("lesbian scenes under 30");
    // Asked of the listed genders' youngest and oldest ages, as the app's Performer age filter is (`age-query.ts`): no range in `facets`, no total.
    assert.deepEqual(
      [query!.allFacets, query!.facets, query!.empty, query!.excludeFacets, query!.total],
      [{ tags: ["Lesbian"] }, undefined, { youngestFemale: false }, { youngestFemale: ["..17"], oldestFemale: ["30.."], unknownAgeGenders: ["Female"] }, "none"],
    );
    assert.equal(query!.query, undefined, "nothing left for text");
    assert.deepEqual(titles.sort(), ["Young pair"], "not the pair with a 24- and a 44-year-old; not the Scene without dates");
    const all = await search("over 40");
    assert.deepEqual(all.titles.sort(), ["Older pair"], "the man of 20 is not a featured Performer, and does not count either way");
    const every = await search("lesbian scenes with all under 30");
    assert.deepEqual(every.query!.excludeFacets, query!.excludeFacets, "\"all\" changes nothing: every age is every Featured Performer's");
    assert.deepEqual(every.titles, ["Young pair"], "not the pair with a 24- and a 44-year-old");
    assert.deepEqual((await search("both over 40")).titles, ["Older pair"], "the only featured Performer is 44; the man of 20 does not count");
    assert.deepEqual((await search("teen")).titles, ["First time"]);
    // "girls" beside the age: the women's youngest and oldest ages, whoever else is in the Scene.
    const girls = await search("lesbian scenes with girls under 30");
    assert.deepEqual([girls.query!.allFacets, girls.query!.facets, girls.query!.empty, girls.query!.excludeFacets], [{ tags: ["Lesbian"] }, undefined, { youngestFemale: false }, { youngestFemale: ["..17"], oldestFemale: ["30.."] }]);
    assert.equal(girls.query!.query, undefined, "nothing left for text");
    assert.deepEqual(girls.titles, ["Young pair"]);
    assert.deepEqual((await search("lesbian scenes with all girls under 30")).titles, ["Young pair"]);
  });
});

describe("StashFlow's Performer age filter", () => {
  it("answers is empty (no known age) and is set, instead of refusing them", async () => {
    const run = async (modifier: string) => {
      const { r, titles } = await search("", { scene_filter: { performer_age: { value: 0, modifier } } });
      assert.equal(r.errors, undefined, r.errors?.[0]?.message);
      return titles.sort();
    };
    assert.deepEqual(await run("IS_NULL"), ["No dates"]);
    assert.deepEqual(await run("NOT_NULL"), ["First time", "Mixed pair", "Older pair", "Young pair"]);
  });
});

describe("looks in a search", () => {
  it("reads hair, ethnicity, nationality and debut words as the featured Performers' fields", async () => {
    const red = await search("redhead lesbian");
    assert.deepEqual(red.query!.allFacets, { hair: ["Red"], tags: ["Lesbian"] });
    assert.deepEqual(red.titles.sort(), ["No dates", "Older pair", "Young pair"]);
    assert.deepEqual((await search("asian")).titles, ["Mixed pair"]);
    assert.deepEqual((await search("latina")).titles, ["Older pair"]);
    assert.deepEqual((await search("ebony debut")).titles, ["First time"]);
    assert.deepEqual((await search("czech")).titles, ["Young pair"]);
    assert.deepEqual((await search("blonde redhead under 30")).titles, ["Young pair"]);
  });

  it("reads ages and looks when StashDB cannot be asked", async () => {
    const meant = await understand("redhead under 30 pool", async () => {
      throw new Error("down");
    }, async (field, value) => field === "hair" && value === "Red");
    assert.deepEqual(meant, { performers: [], tags: [], studios: [], years: [], looks: [{ field: "hair", value: "Red" }], ages: { lo: 18, hi: 29, every: true }, text: "pool" });
  });

  it("reads look words as StashDB Tags until the catalogue is fully written with item shape 4", async () => {
    // Mid-rewrite (2026-11-21): only rewritten Scenes have `hair`, so "blonde" as a look found
    // 11,241 Scenes against the Tag's 46,787, and "brazzers blonde 2019" none.
    const mid = await search("redhead lesbian", { shape: ITEM_SHAPE - 1 });
    assert.equal(mid.read!.allFacets!.hair, undefined, "no look facet before the rewrite finishes");
    assert.deepEqual(mid.read!.allFacets!.tags, ["Lesbian"]);
    assert.equal(mid.query!.query, "redhead lesbian", "no Scene has the word redhead and the Tag: the words as typed answered");
    const ages = await search("lesbian under 30", { shape: ITEM_SHAPE - 1 });
    assert.deepEqual(ages.query!.empty, { youngestFemale: false }, "ages have no Tag to fall back to: still read");
    const meant = await understand("redhead", async () => new Map([["redhead", { tag: { name: "Redhead" }, performers: [], studios: [] }]]), async () => true, { looks: false });
    assert.deepEqual(meant!.tags, ["Redhead"]);
    assert.deepEqual(meant!.looks, []);
  });

  it("keeps a look word as before when no Scene here has it", async () => {
    const { query } = await search("auburn");
    assert.equal(query!.query, "auburn");
    assert.equal(query!.allFacets, undefined);
  });
});

describe("Stash's Performer criteria on Scenes", () => {
  it("answers performer_age as every featured Performer's age (the owner's choice over Stash's any one)", async () => {
    const { query, titles } = await search("", { scene_filter: { performer_age: { value: 40, modifier: "GREATER_THAN" } } });
    assert.deepEqual([query!.facets, query!.empty, query!.excludeFacets!.youngestFemale], [undefined, { youngestFemale: false }, ["..40"]], "the women's numbers are there, and none is 40 or under");
    // Mixed pair has a woman of 24 beside one of 44; Older pair's man of 20 is not featured.
    assert.deepEqual(titles.sort(), ["Older pair"]);
    const none = await search("", { scene_filter: { performer_age: { value: 10, modifier: "LESS_THAN" } } });
    assert.deepEqual(none.titles, []);
    const between = await search("", { scene_filter: { performer_age: { value: 18, value2: 19, modifier: "BETWEEN" } } });
    assert.deepEqual(between.titles, ["First time"]);
  });

  it("answers performers_filter's age, hair, ethnicity and country, and refuses the rest", async () => {
    const red = await search("", { scene_filter: { performers_filter: { hair_color: { value: "Red", modifier: "EQUALS" }, age: { value: 30, modifier: "LESS_THAN" } } } });
    assert.deepEqual([red.query!.facets, red.query!.excludeFacets], [{ hair: ["Red"] }, { youngestFemale: ["..17"], oldestFemale: ["30.."] }]);
    assert.deepEqual(red.titles, ["Young pair"]);
    const notRed = await search("", { scene_filter: { performers_filter: { hair_color: { value: "red", modifier: "NOT_EQUALS" } } } });
    assert.deepEqual(notRed.query!.excludeFacets, { hair: ["Red"] });
    assert.deepEqual((await search("", { scene_filter: { performers_filter: { country: { value: "CZ" } } } })).titles, ["Young pair"]);
    assert.deepEqual((await search("", { scene_filter: { performers_filter: { ethnicity: { value: "latin" } } } })).titles, ["Older pair"]);
    const refused = await search("", { scene_filter: { performers_filter: { tattoos: { value: "x", modifier: "INCLUDES" } } } });
    assert.match(refused.r.errors![0]!.message, /can't filter by performer tattoos/);
  });
});

describe("StashDB's trending Scenes in StashFlow", () => {
  it("lists them in StashDB's order for the word, with the rest of the search applied", async () => {
    const ids = [teen.id, older.id, young.id];
    const { query, titles } = await search("trending", { trending: ids });
    assert.deepEqual(query!.facets, { stashId: ids });
    assert.deepEqual(titles, ["First time", "Older pair", "Young pair"]);
    assert.deepEqual((await search("trending redhead", { trending: ids })).titles, ["Older pair", "Young pair"]);
    assert.deepEqual((await search("", { trending: ids, sort: "trending" })).titles, ["First time", "Older pair", "Young pair"]);
  });

  it("searches the word as text until a list is kept", async () => {
    const { query } = await search("trending");
    assert.equal(query!.query, "trending");
  });
});
