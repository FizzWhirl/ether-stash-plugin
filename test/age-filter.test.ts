// StashFlow's Performer age filter (Stash's `performer_age`, and `performers_filter`'s `age`):
// every Featured Performer with a known age is in range, worked out from each listed gender's
// youngest and oldest Age in the Scene, and asked of Ether as "has a value" with exclusions
// (docs/rules-ages/spec.md, "The app's Performer age filter").

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { ITEM_SHAPE, sceneToItem } from "../src/catalogue/item.ts";
import { STATE_KEY } from "../src/catalogue/job.ts";
import { emptyState } from "../src/catalogue/state.ts";
import type { EtherBrowseQuery, KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { countLibrary } from "../src/stash/counts.ts";
import { answer } from "../src/stash/graphql.ts";
import { walkFromForTest } from "../src/stash/paging.ts";
import { forEther, matcher, queryMatches } from "../src/stash/browse-match.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, T0 } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { planLists } from "../src/stash/scene-finder.ts";
import { sceneQuery } from "../src/stash/scenes.ts";

let n = 0;
/** A Scene of 2024-06-01 whose cast is given as gender and birth date (none: an unknown age). */
function scene(title: string, ...cast: [gender: string | null, birth?: string][]): StashScene {
  const s = FakeStashDB.scene(++n, T0 - n * 60_000);
  s.title = title;
  s.tags = [];
  s.release_date = "2024-06-01";
  s.performers = cast.map(([gender, birth], i) => ({
    as: null,
    performer: { id: `p-${n}-${i}`, name: `Performer ${n}-${i}`, disambiguation: null, gender, deleted: false, merged_into_id: null, aliases: [], birth_date: birth ?? null },
  })) as StashScene["performers"];
  return s;
}

const SCENES = [
  scene("Women 24 and 25", ["FEMALE", "2000-01-01"], ["FEMALE", "1999-03-01"]),
  scene("Women 24 and 44", ["FEMALE", "2000-01-01"], ["FEMALE", "1980-01-01"]),
  scene("Woman 44, man 20", ["FEMALE", "1980-01-01"], ["MALE", "2004-01-01"]),
  scene("Woman 18", ["FEMALE", "2005-09-01"]),
  scene("Woman unknown", ["FEMALE"]),
  scene("Man 45", ["MALE", "1979-01-01"]),
  scene("Woman 30, woman unknown", ["FEMALE", "1994-01-01"], ["FEMALE"]),
  scene("Women 17 and 22", ["FEMALE", "2007-01-01"], ["FEMALE", "2002-01-01"]),
];

type Result = { data?: Record<string, any>; errors?: { message: string }[] };

/** The same Scene with these Tags. */
const tagged = (s: StashScene, ...tags: string[]): StashScene => ({ ...s, tags: tags.map((name) => ({ id: `t-${name}`, name })) }) as StashScene;

/** A library whose Performers screens list these genders (none: everyone), written and counted with them listed. */
async function library(list: string[], scenes: StashScene[] = SCENES) {
  const items = scenes.map((s) => sceneToItem(s, true, { keep: [], drop: [], list }));
  const host = new MemoryHost();
  (host as unknown as { settings: unknown }).settings = { get: () => ({ listGenders: list }) };
  await host.kv.put(STATE_KEY, JSON.stringify({ ...emptyState(), itemShape: ITEM_SHAPE }));
  await countLibrary(host, items);
  const ether = etherBrowse(items);
  (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: ether.browse };
  const db = new FakeStashDB();
  db.scenes = scenes;
  const find = async (scene_filter: Record<string, unknown>, filter: Record<string, unknown> = {}) => {
    const r = (await answer(host, { operationName: "FindScenes", variables: { filter: { per_page: 50, ...filter }, scene_filter } }, { stashdb: db })) as Result;
    assert.equal(r.errors, undefined, r.errors?.[0]?.message);
    return { count: r.data!.findScenes.count as number, titles: (r.data!.findScenes.scenes as { title: string }[]).map((s) => s.title) };
  };
  const listed = async (scene_filter: Record<string, unknown>) => (await find(scene_filter)).titles.sort();
  return { find, listed, asked: () => ether.asked.map((a) => a.query as EtherBrowseQuery) };
}

const age = (modifier: string, value = 0, value2?: number) => ({ performer_age: { modifier, value, ...(value2 === undefined ? {} : { value2 }) } });

beforeEach(() => {
  walkFromForTest(undefined);
});

describe("StashFlow's Performer age filter, one listed gender", () => {
  it("lists the Scenes where every woman of known age is in range, whatever the men's ages", async () => {
    const { listed } = await library(["FEMALE"]);
    assert.deepEqual(await listed(age("LESS_THAN", 25)), ["Woman 18"]);
    assert.deepEqual(await listed(age("GREATER_THAN", 40)), ["Woman 44, man 20"]);
    assert.deepEqual(await listed(age("EQUALS", 18)), ["Woman 18"]);
    assert.deepEqual(await listed(age("BETWEEN", 24, 25)), ["Women 24 and 25"]);
    assert.deepEqual(await listed(age("BETWEEN", 18, 44)), ["Woman 18", "Woman 44, man 20", "Women 24 and 25", "Women 24 and 44"], "none under 18");
  });

  it("answers not between and not equals: no woman's age is one of those left out", async () => {
    const { listed } = await library(["FEMALE"]);
    assert.deepEqual(await listed(age("NOT_BETWEEN", 25, 43)), ["Woman 18", "Woman 44, man 20", "Women 24 and 44"]);
    assert.deepEqual(await listed(age("NOT_BETWEEN", 19, 30)), ["Woman 18", "Woman 44, man 20"], "a woman of 24 beside one of 44 keeps the Scene out");
    assert.deepEqual(await listed(age("NOT_EQUALS", 24)), ["Woman 18", "Woman 44, man 20"]);
  });

  it("lists nothing for a range no age can be in", async () => {
    const { listed } = await library(["FEMALE"]);
    assert.deepEqual(await listed(age("LESS_THAN", 10)), []);
  });

  it("answers is empty (no listed Performer of known age) and is set", async () => {
    const { listed } = await library(["FEMALE"]);
    assert.deepEqual(await listed(age("IS_NULL")), ["Man 45", "Woman unknown"]);
    assert.deepEqual(await listed(age("NOT_NULL")), ["Woman 18", "Woman 30, woman unknown", "Woman 44, man 20", "Women 17 and 22", "Women 24 and 25", "Women 24 and 44"]);
  });

  it("leaves out a Scene with a woman of unknown age, and a Performer filter's age does not", async () => {
    const { listed } = await library(["FEMALE"]);
    assert.deepEqual(await listed(age("EQUALS", 30)), []);
    assert.deepEqual(await listed({ performers_filter: { age: { modifier: "EQUALS", value: 30 } } }), ["Woman 30, woman unknown"]);
  });
});

describe("StashFlow's Performer age filter, two listed genders", () => {
  it("judges each listed gender present with known ages, and a Scene with only one of them on that one", async () => {
    const { listed } = await library(["FEMALE", "MALE"]);
    assert.deepEqual(await listed(age("GREATER_THAN", 40)), ["Man 45"], "the man of 20 keeps the woman of 44's Scene out");
    assert.deepEqual(await listed(age("BETWEEN", 18, 45)), ["Man 45", "Woman 18", "Woman 44, man 20", "Women 24 and 25", "Women 24 and 44"]);
    assert.deepEqual(await listed(age("NOT_BETWEEN", 21, 43)), ["Man 45", "Woman 18", "Woman 44, man 20"]);
  });

  it("answers is empty and is set over both", async () => {
    const { listed } = await library(["FEMALE", "MALE"]);
    assert.deepEqual(await listed(age("IS_NULL")), ["Woman unknown"]);
  });
});

describe("how the age filter is asked of Ether", () => {
  const ranges = (m?: Record<string, string[]>) => Object.values(m ?? {}).flat().filter((v) => v.includes(".."));

  for (const list of [["FEMALE"], ["FEMALE", "MALE"]]) {
    it(`asks no number range in facets and no exact total (${list.length} listed)`, async () => {
      const { find, asked } = await library(list);
      await find(age("BETWEEN", 18, 44));
      const lists = asked().filter((q) => q.excludeFacets);
      assert.ok(lists.length > 0, "the list was asked of Ether");
      for (const q of lists) {
        assert.deepEqual(ranges(q.facets), [], "no range in facets");
        assert.deepEqual(ranges(q.allFacets), []);
        assert.equal(q.total, "none");
        assert.ok(ranges(q.excludeFacets).length > 0, "the range is asked as exclusions");
      }
      assert.ok(asked().every((q) => q.total !== "exact" || (!q.facets && !q.excludeFacets && !q.empty && !q.anyGroups)), "an exact total only of the whole library");
    });
  }

  it("pages the list with a count that ends at what was listed", async () => {
    const { find } = await library(["FEMALE", "MALE"]);
    const want = ["Man 45", "Woman 18", "Woman 44, man 20", "Women 24 and 25", "Women 24 and 44"];
    const titles: string[] = [];
    let count = 0;
    for (let page = 1; page <= 5; page++) {
      const got = await find(age("BETWEEN", 18, 45), { page, per_page: 2 });
      titles.push(...got.titles);
      count = got.count;
      if (got.titles.length > 0) assert.ok(got.count >= titles.length, `page ${page} counts at least what it has shown`);
      if (titles.length < want.length) assert.ok(got.count > titles.length, `page ${page} says more follow`);
    }
    assert.deepEqual(titles.sort(), want);
    assert.equal(count, want.length);
  });
});

describe("the age filter beside the rest of a Scene list", () => {
  const want = ["Woman 18", "Woman 44, man 20", "Women 24 and 25", "Women 24 and 44"];

  it("lists the same Scenes with another criterion, oldest first, and in random order", async () => {
    const { find } = await library(["FEMALE"]);
    const between = age("BETWEEN", 18, 44);
    const available = await find({ ...between, organized: true });
    assert.deepEqual([available.titles.sort(), available.count], [want, want.length]);
    assert.deepEqual((await find(between, { sort: "date", direction: "ASC" })).titles.sort(), want);
    assert.deepEqual((await find(between, { sort: "random_7" })).titles.sort(), want);
  });

  it("lists and counts the same Scenes in random order when the library is large enough to walk", async () => {
    const many = [
      ...Array.from({ length: 36 }, (_, i) => scene(`Woman 44, ${i}`, ["FEMALE", "1980-01-01"])),
      scene("Woman 20", ["FEMALE", "2004-01-01"]),
      scene("Woman 25", ["FEMALE", "1999-01-01"]),
    ];
    // Spread over the months of 2024, as a library's Scenes are over its dates.
    many.forEach((s, i) => (s.release_date = `2024-${String(1 + (i % 12)).padStart(2, "0")}-15`));
    const { find } = await library(["FEMALE"], many);
    walkFromForTest(5);
    const young = age("BETWEEN", 18, 29);
    const newest = await find(young);
    assert.deepEqual([newest.titles.sort(), newest.count], [["Woman 20", "Woman 25"], 2]);
    const random = await find(young, { sort: "random_7" });
    assert.deepEqual([random.titles.sort(), random.count], [["Woman 20", "Woman 25"], 2]);
    // Beside a Tag on most of the library, which is walked: every page full, the count the tally's.
    const solo = await library(["FEMALE"], many.map((s) => tagged(s, "Solo")));
    walkFromForTest(5);
    const beside = await solo.find({ ...young, tags: { modifier: "INCLUDES", value: ["t-Solo"] } }, { sort: "random_7" });
    assert.deepEqual([beside.titles.sort(), beside.count], [["Woman 20", "Woman 25"], 2]);
  });

  it("lists what newest first lists, in random order, for an age the tally does not hold beside a large Tag", async () => {
    // Rare enough that a few rows read at random dates never meet it.
    const many = Array.from({ length: 3000 }, (_, i) => (i === 1500 ? scene("Man 60", ["MALE", "1940-01-01"]) : scene(`Woman 44, ${i}`, ["FEMALE", "1980-01-01"])));
    many.forEach((s, i) => (s.release_date = `${2000 + (i % 25)}-${String(1 + (i % 12)).padStart(2, "0")}-15`));
    const { find } = await library(["FEMALE"], many.map((s) => tagged(s, "Solo")));
    walkFromForTest(100);
    const solo = { tags: { modifier: "INCLUDES", value: ["t-Solo"] } };
    const newest = await find(solo, { q: "men over 50", per_page: 20 });
    assert.deepEqual(newest.titles, ["Man 60"]);
    for (const seed of [1, 2, 3, 7]) {
      const random = await find(solo, { q: "men over 50", per_page: 20, sort: `random_${seed}` });
      assert.deepEqual([random.titles, random.count], [newest.titles, newest.count], `random_${seed}`);
    }
  });

  it("tells whether a Scene just written is on a saved age filter's list", async () => {
    const list = ["FEMALE"];
    const plan = await sceneQuery({}, age("BETWEEN", 18, 44), { names: async () => [], featured: list });
    const on = SCENES.filter((s) => planLists(plan, sceneToItem(s, true, { keep: [], drop: [], list })));
    assert.deepEqual(on.map((s) => s.title).sort(), want);
  });
});

describe("Ether's browse double", () => {
  const items: KindItemInput[] = [
    { id: "a", level: "scene", title: "A", fields: { youngestFemale: 24, oldestFemale: 44 } },
    { id: "b", level: "scene", title: "B", fields: { youngestFemale: 19, oldestFemale: 19 } },
    { id: "c", level: "scene", title: "C", fields: { youngestMale: 30, oldestMale: 30 } },
  ];
  const ids = (q: EtherBrowseQuery) => etherBrowse(items).browse("scene", q).items.map((i) => i.id);

  it("answers \"has a value\" with number ranges left out, open on either side", () => {
    assert.deepEqual(ids({ empty: { youngestFemale: false }, excludeFacets: { youngestFemale: ["..20"] } }), ["a"]);
    assert.deepEqual(ids({ empty: { youngestFemale: false }, excludeFacets: { oldestFemale: ["40.."] } }), ["b"]);
    assert.deepEqual(ids({ empty: { youngestFemale: false }, excludeFacets: { youngestFemale: ["..18"], oldestFemale: ["45.."] } }), ["a", "b"]);
  });

  it("never matches a range to an item without the field: leaving one out keeps that item", () => {
    assert.deepEqual(ids({ excludeFacets: { youngestFemale: ["..30"] } }), ["c"]);
    assert.deepEqual(ids({ anyGroups: [{ any: [{ field: "youngestFemale", values: ["0.."] }, { field: "youngestMale", values: ["0.."] }] }], excludeFacets: { oldestFemale: ["40.."] } }), ["b", "c"]);
  });

  it("gives no total unless asked for an exact one", () => {
    const q: EtherBrowseQuery = { empty: { youngestFemale: false }, excludeFacets: { youngestFemale: ["..20"] } };
    assert.equal(etherBrowse(items).browse("scene", q).total, undefined);
    assert.equal(etherBrowse(items).browse("scene", { ...q, total: "exact" }).total, 1);
  });
});

describe("an Age in the Scene of 0", () => {
  // A birth date in the Scene's own year: StashDB's mistake, kept as recorded.
  const baby = [
    tagged(scene("Woman 0, man 34", ["FEMALE", "2024-01-01"], ["MALE", "1990-01-01"]), "Pool"),
    tagged(scene("Woman 24, man 34", ["FEMALE", "2000-01-01"], ["MALE", "1990-01-01"]), "Pool"),
    tagged(scene("Woman 30", ["FEMALE", "1994-01-01"]), "Pool"),
  ];

  for (const list of [["FEMALE"], ["FEMALE", "MALE"]]) {
    it(`keeps the Scene out of "between 18 and 44", asked of Ether and on a walked list (${list.length} listed)`, async () => {
      const ether = await library(list, baby);
      assert.deepEqual(await ether.listed(age("BETWEEN", 18, 44)), ["Woman 24, man 34", "Woman 30"]);
      // Beside a Tag of three Scenes, large here: the list is walked and the age applied in the plugin.
      walkFromForTest(2);
      const walked = await library(list, baby);
      const beside = { ...age("BETWEEN", 18, 44), tags: { value: ["t-Pool"], modifier: "INCLUDES_ALL" } };
      assert.deepEqual(await walked.listed(beside), ["Woman 24, man 34", "Woman 30"]);
      assert.deepEqual(walked.asked().filter((q) => Object.keys(q.excludeFacets ?? {}).some((f) => /^(youngest|oldest)/.test(f))), [], "walked, not asked of Ether");
    });
  }
});

describe("a number range, read alike by the walk, the saved-filter check and Ether's double", () => {
  const items: KindItemInput[] = [
    { id: "none", level: "scene", title: "none", fields: {} },
    { id: "zero", level: "scene", title: "zero", fields: { youngestFemale: 0, oldestFemale: 0 } },
    { id: "one", level: "scene", title: "one", fields: { youngestFemale: 1, oldestFemale: 1 } },
    { id: "young", level: "scene", title: "young", fields: { youngestFemale: 17, oldestFemale: 19 } },
    { id: "wide", level: "scene", title: "wide", fields: { youngestFemale: 24, oldestFemale: 44, youngestMale: 0, oldestMale: 60 } },
    { id: "men", level: "scene", title: "men", fields: { youngestMale: 30, oldestMale: 30 } },
    { id: "old", level: "scene", title: "old", fields: { youngestFemale: 121, oldestFemale: 174 } },
    { id: "text", level: "scene", title: "text", fields: { ages: ["0", "24"] } },
  ];
  // What Ether lists for each (read at 50d70b575 and checked on live, `src/stash/number-range.ts`).
  const cases: [string, KindBrowseQuery, string[]][] = [
    ["a range that holds 0 finds a stored 0", { facets: { youngestFemale: ["..17"] } }, ["zero", "one", "young"]],
    ["0 alone", { facets: { youngestFemale: ["0..0"] } }, ["zero"]],
    ["a range above 0 does not", { facets: { youngestFemale: ["1..20"] } }, ["one", "young"]],
    ["left out, a range that holds 0 leaves a stored 0 out and keeps an item without the field", { excludeFacets: { youngestFemale: ["..17"] } }, ["none", "wide", "men", "old", "text"]],
    ["an open top", { excludeFacets: { oldestFemale: ["45.."] } }, ["none", "zero", "one", "young", "wide", "men", "text"]],
    ["a stored 0 is a value", { empty: { youngestFemale: false } }, ["zero", "one", "young", "wide", "old"]],
    ["no value", { empty: { youngestFemale: true } }, ["none", "men", "text"]],
    ["any of two fields from 0", { anyOf: [[{ field: "youngestFemale", values: ["0.."] }, { field: "youngestMale", values: ["0.."] }]] }, ["zero", "one", "young", "wide", "men", "old"]],
    ["a range of a text field's numbers is no range of the field", { facets: { ages: ["0", "5.."] } }, ["text"]],
    ["the age filter's own shape", { empty: { youngestFemale: false }, excludeFacets: { youngestFemale: ["..17"], oldestFemale: ["45.."] } }, ["wide"]],
  ];

  for (const [name, query, want] of cases) {
    it(name, () => {
      const by = (lists: (item: KindItemInput) => boolean) => items.filter(lists).map((i) => i.id);
      assert.deepEqual(by(matcher(query)), want, "the walk");
      assert.deepEqual(by((i) => queryMatches(query, i)), want, "the saved-filter check");
      assert.deepEqual(etherBrowse(items).browse("scene", forEther({ ...query, sort: "added" })).items.map((i) => i.id).sort(), [...want].sort(), "Ether's double");
    });
  }
});

describe("an Age in the Scene above the oldest a filter can name", () => {
  // A birth date in 1850: StashDB's mistake, kept as recorded.
  const old = [
    tagged(scene("Woman 174", ["FEMALE", "1850-01-01"]), "Pool"),
    tagged(scene("Woman 44", ["FEMALE", "1980-01-01"]), "Pool"),
    tagged(scene("Woman 30, man 174", ["FEMALE", "1994-01-01"], ["MALE", "1850-01-01"]), "Pool"),
  ];

  for (const [list, want] of [[["FEMALE"], ["Woman 44"]], [["FEMALE", "MALE"], ["Woman 44"]]] as const) {
    it(`does not pass "over 40" or "not between 18 and 40" (${list.length} listed)`, async () => {
      const ether = await library([...list], old);
      assert.deepEqual(await ether.listed(age("GREATER_THAN", 40)), want);
      assert.deepEqual(await ether.listed(age("NOT_BETWEEN", 18, 40)), want);
      const paged = await ether.find(age("GREATER_THAN", 40), { per_page: 1 });
      assert.deepEqual([paged.titles, paged.count], [want, 1], "and the count ends at what was listed");
      walkFromForTest(2);
      const walked = await library([...list], old);
      assert.deepEqual(await walked.listed({ ...age("GREATER_THAN", 40), tags: { value: ["t-Pool"], modifier: "INCLUDES_ALL" } }), want);
    });
  }
});

describe("the age filter with a Tag beside it", () => {
  const leavesOut = (q: EtherBrowseQuery) => Object.values(q.excludeFacets ?? {}).some((v) => v.length > 0);
  const pool = SCENES.map((s) => (/Women 24 and 25|Woman 18|Man 45/.test(s.title ?? "") ? tagged(s, "Pool") : s));
  const beside = { ...age("BETWEEN", 18, 44), tags: { value: ["t-Pool"], modifier: "INCLUDES_ALL" } };
  const want = ["Woman 18", "Women 24 and 25"];

  // The Tag has three Scenes: small where a list is walked from 20, large where it is walked from 2.
  for (const [size, walkFrom] of [["small", 20], ["large", 2]] as const) {
    for (const list of [["FEMALE"], ["FEMALE", "MALE"]]) {
      it(`lists the same Scenes and asks Ether for no exact total, the Tag ${size} (${list.length} listed)`, async () => {
        walkFromForTest(walkFrom);
        const { find, asked } = await library(list, pool);
        const all = await find(beside);
        assert.deepEqual([all.titles.sort(), all.count], [want, want.length]);
        const first = await find(beside, { page: 1, per_page: 1 });
        const second = await find(beside, { page: 2, per_page: 1 });
        const third = await find(beside, { page: 3, per_page: 1 });
        assert.deepEqual([...first.titles, ...second.titles, ...third.titles].sort(), want);
        assert.equal(third.count, want.length, "past the end, the count is what was listed");
        for (const q of asked()) assert.ok(!(q.total === "exact" && (leavesOut(q) || q.empty || q.anyGroups)), `an exact total beside an age: ${JSON.stringify(q)}`);
        const withAge = asked().filter((q) => Object.keys(q.excludeFacets ?? {}).some((f) => /^(youngest|oldest)/.test(f)));
        if (size === "large") assert.deepEqual(withAge, [], "walked: the age is applied in the plugin");
        else assert.ok(withAge.length > 0 && withAge.every((q) => q.total === "none" && q.facets?.tags?.[0] === "Pool"), "Ether lists it, with no total");
      });
    }
  }
});

describe("the age filter with a Tag left out beside it", () => {
  it("counts from the tally alone: Ether is asked for no exact total", async () => {
    const pool = SCENES.map((s) => (/Women 24 and 25|Man 45/.test(s.title ?? "") ? tagged(s, "Pool") : s));
    const { find, asked } = await library(["FEMALE"], pool);
    const got = await find({ ...age("BETWEEN", 18, 44), tags: { value: ["t-Pool"], modifier: "EXCLUDES" } });
    assert.deepEqual(got.titles.sort(), ["Woman 18", "Woman 44, man 20", "Women 24 and 44"]);
    // (The library's own size, with nothing asked of it, is free from Ether's tally.)
    assert.deepEqual(asked().filter((q) => q.total === "exact" && (q.facets || q.allFacets || q.excludeFacets)), []);
  });
});

describe("a Performer StashDB gives no gender, where the Performers screens list everyone", () => {
  // Such a Performer is listed there (a Featured Performer), but has no gender's numbers to be in:
  // their Age in the Scene neither lists a Scene under the filter nor rules one out (spec, "Known").
  const cast = [
    scene("Woman 24, no gender 60", ["FEMALE", "2000-01-01"], [null, "1964-01-01"]),
    scene("No gender 24", [null, "2000-01-01"]),
    scene("Woman 60", ["FEMALE", "1964-01-01"]),
  ];

  it("lists a Scene by the ages of those with a gender alone", async () => {
    const { listed } = await library([], cast);
    assert.deepEqual(await listed(age("BETWEEN", 18, 30)), ["Woman 24, no gender 60"], "the one of 60 does not rule it out, the one of 24 alone does not list his");
    assert.deepEqual(await listed(age("GREATER_THAN", 50)), ["Woman 60"]);
    assert.deepEqual(await listed(age("NOT_NULL")), ["No gender 24", "Woman 24, no gender 60", "Woman 60"], "is set still counts them");
  });
});

describe("a list's remembered count", () => {
  it("is kept apart for the same list with an age, with another age, and without one", async () => {
    const { exactKey } = await import("../src/stash/exact.ts");
    const tag = { allFacets: { tags: ["Anal"] } };
    const over40 = { ...tag, ages: [{ genders: ["FEMALE"], lo: 41, hi: 120 }] };
    const noMenOver50 = { ...tag, ages: [{ genders: ["MALE"], lo: 51, hi: 120, not: true }] };
    assert.equal(new Set([exactKey(tag), exactKey(over40), exactKey(noMenOver50)]).size, 3);
  });
});

// "Is empty", "is set" and the age sort read the `ages` field: the Featured Performers' known ages.
describe("the age filter's is empty and is set, and the age sort, from the ages field", () => {
  it("lists the Scenes with and without a known age, the unknown last in the sort", async () => {
    const { listed, find } = await library(["FEMALE"]);
    assert.deepEqual(await listed(age("IS_NULL")), ["Man 45", "Woman unknown"]);
    assert.deepEqual(await listed(age("NOT_NULL")), ["Woman 18", "Woman 30, woman unknown", "Woman 44, man 20", "Women 17 and 22", "Women 24 and 25", "Women 24 and 44"]);
    const sorted = (await find({}, { sort: "performer_age", direction: "ASC" })).titles;
    assert.deepEqual(sorted.slice(-2).sort(), ["Man 45", "Woman unknown"], "no known age last");
  });

  it("lists a Scene whose only age is past 120 (a wrong date) once, in its own bucket", async () => {
    const wrong = scene("Woman 170", ["FEMALE", "1854-01-01"]);
    const { find } = await library([], [...SCENES, wrong]);
    const sorted = (await find({}, { sort: "performer_age", direction: "DESC" })).titles;
    assert.equal(sorted.filter((t) => t === "Woman 170").length, 1);
    assert.equal(sorted.length, SCENES.length + 1);
  });

  it("sorts by age in buckets when every gender is listed, the Scenes of no known age last", async () => {
    const { find } = await library([]);
    const sorted = (await find({}, { sort: "performer_age", direction: "ASC" })).titles;
    assert.equal(sorted.length, SCENES.length);
    assert.equal(sorted.at(-1), "Woman unknown");
  });
});
