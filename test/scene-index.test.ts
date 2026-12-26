// The Scene index against Ether's browse as the double answers it (`src/testing/ether-browse.ts`):
// random Scenes and queries list the same ids in the same order with the same count. And what the
// index adds: genders listed as a list is asked, sources asked apart, What to import, random order,
// states that stay as they were.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { GENDER_VALUES, keepScene, NO_FILTERS } from "../src/catalogue/filters.ts";
import { ageAt, sceneDate, sceneToItem } from "../src/catalogue/item.ts";
import type { BrowseFacetAlt, KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { LISTED_FIELDS, sceneIndex, type IndexSource, type PageAsk, type SceneIndex, type SceneToIndex } from "../src/index/scene-index.ts";
import { rowOf } from "../src/index/row.ts";
import { sortTitle } from "../src/index/sort-title.ts";
import { twinKeys } from "../src/index/twins.ts";
import { whatToImport } from "../src/index/what-to-import.ts";
import { localSceneItem } from "../src/local/scenes.ts";
import type { LocalFileRecord } from "../src/local/store.ts";
import { etherShape, textMatches } from "../src/stash/browse-match.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { chance, importFrom, marksFrom, queryFrom, sceneMaker, type Chance } from "../src/testing/index-cases.ts";
import { addedAt, addedAtOf, MemoryHost } from "../src/testing/memory-host.ts";
import { titleSortKey } from "../src/testing/title-sort.ts";

/** A Scene as it was indexed: what Ether's item of it would be, with these genders listed. */
interface Kept { source: IndexSource; given: SceneToIndex; item: (list: string[]) => KindItemInput }

function kept(source: IndexSource, scene: StashScene, marks?: Record<string, unknown>): Kept {
  return {
    source,
    given: marks ? { scene, fields: marks } : scene,
    item: (list) => {
      const item = sceneToItem(scene, undefined, { ...NO_FILTERS, list });
      return addedAt(marks ? { ...item, fields: { ...item.fields, ...marks } } : item, Date.parse(scene.created) / 1000);
    },
  };
}
/** An item with these marks in place of its own. */
function remarked(item: KindItemInput, marks: Record<string, unknown>): KindItemInput {
  const { availability: _a, localFile: _f, localScene: _s, guessed: _g, ...fields } = item.fields ?? {};
  return addedAt({ ...item, fields: { ...fields, ...marks } }, addedAtOf(item));
}
const localScene = (n: number): Kept => {
  const id = `local-${String(n).padStart(32, "0")}`;
  const item = localSceneItem({ sceneId: id, path: `/v/Red Night ${n}.mp4`, seenAt: 1_600_000_000_000, probe: { durationSec: 90 * n } } as unknown as LocalFileRecord, {
    title: `Red Night ${n}`, performers: [{ id: "p-local", name: "Anna Lee" }], guessed: ["title"], ...(n % 2 ? { date: "2011-02-12" } : {}),
  } as Parameters<typeof localSceneItem>[1]);
  return { source: "held", given: item, item: () => addedAt(item, 1_600_000_000) };
};

/** Ether's answer over these items: its text search takes no sort, so with one asked the matches are browsed without the text. */
function etherAnswers(items: KindItemInput[], asked: KindBrowseQuery): { ids: string[]; count: number } {
  let q = asked;
  if (q.query && q.sort) {
    const { query, ...rest } = q;
    items = items.filter((i) => textMatches(query, i));
    q = rest;
  }
  const browse = etherBrowse(items);
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = browse.browse("scene", { ...etherShape(q), limit: 1000, total: "exact", ...(cursor ? { cursor } : {}) });
    ids.push(...page.items.map((i) => i.id));
    cursor = page.nextCursor;
  } while (cursor);
  return { ids, count: ids.length };
}

async function filled(rows: Kept[], batch = 200): Promise<{ host: MemoryHost; index: SceneIndex }> {
  const host = new MemoryHost();
  const index = sceneIndex(host);
  for (const source of ["stashdb", "theporndb", "held"] as const) {
    const theirs = rows.filter((r) => r.source === source);
    for (let i = 0; i < theirs.length; i += batch) await index.put(source, theirs.slice(i, i + batch).map((r) => r.given));
  }
  return { host, index };
}

const library = (seed: number, size: number): Kept[] => {
  const c = chance(seed);
  const scene = sceneMaker(seed + 1);
  const rows = new Map<string, Kept>();
  // Ether knows nothing of a Scene both sources have (`test/index-twins.test.ts`): none here.
  const keys = new Set<string>();
  while (rows.size < size) {
    const s = scene();
    const theirs = twinKeys(rowOf(s));
    if (theirs.some((k) => keys.has(k))) continue;
    for (const k of theirs) keys.add(k);
    rows.set(s.id, kept(s.id.startsWith("tpdb-") ? "theporndb" : c.odds(0.1) ? "held" : "stashdb", s, c.odds(0.2) ? marksFrom(c) : undefined));
  }
  for (let n = 1; n <= 6; n++) rows.set(`local ${n}`, localScene(n));
  return [...rows.values()];
};

const listedFrom = (c: Chance): string[] => c.one([[], ["FEMALE"], ["FEMALE", "TRANSGENDER_FEMALE"], ["MALE"], [...GENDER_VALUES]]);
const all = (ask: Partial<PageAsk>): PageAsk => ({ query: {}, offset: 0, limit: 10_000, ...ask });

/** The same Scenes in the same order with the same count, whole and a page of it. */
async function sameAsEther(index: SceneIndex, rows: Kept[], c: Chance, times: number): Promise<void> {
  const view = await index.at();
  for (let i = 0; i < times; i++) {
    const listed = listedFrom(c);
    const items = rows.map((r) => r.item(listed));
    const query = queryFrom(c, items);
    const want = etherAnswers(items, query);
    const about = JSON.stringify({ query, listed });
    const got = await view.page(all({ query, listed }));
    assert.deepEqual(got.ids.slice(0, 10), want.ids.slice(0, 10), about);
    assert.deepEqual(got, want, about);
    const [offset, limit] = [c.under(c.odds(0.5) ? 60 : want.count + 3), 1 + c.under(40)];
    assert.deepEqual(await view.page({ query, listed, offset, limit }), { ids: want.ids.slice(offset, offset + limit), count: want.count }, `${about} from ${offset}, ${limit}`);
  }
}

describe("the Scene index", () => {
  it("sorts titles by the key Ether makes of them", () => {
    const c = chance(5);
    const bits = ["The ", "a ", "An", " ", "É", "ß", "ﬁ", "007", "12", "Zed", "-", "“", "日本", "İ", "e\u0301", "\u200b", "!", "Ω\u0301", "the"];
    for (let i = 0; i < 3000; i++) {
      const title = Array.from({ length: 1 + c.under(6) }, () => c.one(bits)).join("");
      assert.equal(sortTitle(title), titleSortKey(title), JSON.stringify(title));
    }
  });

  for (const seed of [1, 2, 3]) {
    it(`answers random queries as Ether's browse does (${seed})`, async () => {
      const rows = library(seed, 400);
      const { index } = await filled(rows);
      await sameAsEther(index, rows, chance(seed + 100), 250);
    });
  }

  it("answers as Ether's browse does with thousands of Scenes, some in a large part and some in many small ones", async () => {
    const rows = library(4, 7000);
    const host = new MemoryHost();
    const index = sceneIndex(host);
    for (const [source, first] of [["stashdb", 4200], ["theporndb", 1500], ["held", 200]] as const) {
      const theirs = rows.filter((r) => r.source === source);
      await index.put(source, theirs.slice(0, first).map((r) => r.given));
      for (let i = first; i < theirs.length; i += 20) {
        await index.put(source, theirs.slice(i, i + 20).map((r) => r.given));
        if (i % 200 === 0) await index.upkeep();
      }
    }
    await sameAsEther(index, rows, chance(104), 50);
  });

  it("sorts by the youngest or oldest of the genders listed", async () => {
    const rows = library(9, 1500);
    const { index } = await filled(rows, 700);
    const view = await index.at();
    const c = chance(10);
    for (let i = 0; i < 60; i++) {
      const listed = listedFrom(c);
      const which = c.one(["youngest", "oldest"] as const);
      const desc = c.odds(0.5);
      const items = rows.map((r) => r.item(listed));
      const query = { ...queryFrom(c, items), sort: undefined };
      const passing = new Set(etherAnswers(items, query).ids);
      const ageOf = (item: KindItemInput, scene: SceneToIndex): number | undefined => {
        const performers = ("scene" in scene ? scene.scene : (scene as StashScene)).performers;
        if (!Array.isArray(performers) || !item.released && !(item.fields!.ages as string[] | undefined)?.length) return undefined;
        const ages = performers.filter(({ performer: p }) => listed.length === 0 || listed.includes(p.gender ?? "")).flatMap(({ performer: p }) => {
          const age = p.birth_date ? ageAt(p.birth_date, sceneDate("scene" in scene ? scene.scene : (scene as StashScene))!) : null;
          return age === null || age < 0 ? [] : [age];
        });
        return ages.length === 0 ? undefined : which === "youngest" ? Math.min(...ages) : Math.max(...ages);
      };
      const known = rows.map((r, at) => ({ item: items[at]!, age: ageOf(items[at]!, r.given) })).filter(({ item }) => passing.has(item.id));
      const cmp = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0);
      known.sort((a, b) => (a.age === undefined || b.age === undefined
        ? Number(a.age === undefined) - Number(b.age === undefined) || cmp(titleSortKey(a.item.title), titleSortKey(b.item.title)) || cmp(a.item.id, b.item.id)
        : (desc ? -1 : 1) * (a.age - b.age || cmp(a.item.id, b.item.id))));
      const want = known.map(({ item }) => item.id);
      const ask = { query: { ...query, sort: `field:${which}:${desc ? "desc" : "asc"}` }, listed };
      assert.deepEqual((await view.page(all(ask))).ids, want, JSON.stringify(ask));
      const offset = c.under(200);
      assert.deepEqual((await view.page({ ...ask, offset, limit: 25 })).ids, want.slice(offset, offset + 25));
    }
  });

  it("asks each source its own queries, any of them", async () => {
    const rows = library(7, 300);
    const { index } = await filled(rows);
    const view = await index.at();
    const c = chance(8);
    for (let i = 0; i < 60; i++) {
      const listed = listedFrom(c);
      const items = new Map(rows.map((r) => [r, r.item(listed)]));
      const query = queryFrom(c, [...items.values()]);
      const [a, b, d] = [0, 1, 2].map(() => ({ ...queryFrom(c, [...items.values()]), sort: undefined }));
      const passing = (r: Kept, any: KindBrowseQuery[]) => any.length === 0 || any.some((q) => etherAnswers([items.get(r)!], q).count === 1);
      const want = etherAnswers(rows.filter((r) => (r.source === "stashdb" && passing(r, [a!])) || (r.source === "theporndb" && passing(r, [b!, d!]))).map((r) => items.get(r)!), query);
      assert.deepEqual(await view.page(all({ query, listed, sources: { stashdb: [a!], theporndb: [b!, d!] } })), want);
    }
  });

  it("applies What to import as the list is asked: the Scenes the import would keep", async () => {
    const make = sceneMaker(21);
    const scenes = Array.from({ length: 500 }, () => make());
    const { index } = await filled(scenes.map((s) => kept("stashdb", s)));
    const view = await index.at();
    const c = chance(22);
    for (let i = 0; i < 120; i++) {
      const filters = importFrom(c);
      const want = scenes.filter((s) => keepScene(s, filters)).map((s) => s.id).sort();
      const got = await view.page(all({ sources: { stashdb: [whatToImport(filters)] } }));
      assert.deepEqual([...got.ids].sort(), [...new Set(want)], JSON.stringify(filters));
    }
  });

  it("counts a list's Scenes by groups of values", async () => {
    const rows = library(31, 300);
    const { index } = await filled(rows);
    const view = await index.at();
    const items = rows.map((r) => r.item(["FEMALE"]));
    const query: KindBrowseQuery = { excludeFacets: { tags: ["POV"] } };
    const ids = [...new Set(items.flatMap((i) => (i.fields!.performerIds ?? []) as string[]))];
    const groups: BrowseFacetAlt[][] = [
      ...ids.map((id) => [{ field: "performerIds", values: [id] }]),
      ...["Blonde", "Nothing", "Red Hair", "POV"].map((tag) => [{ field: "tags", values: [tag] }]),
      ...["Red Door", "Solo", "Lamp Group"].map((name) => ["studio", "network"].map((field) => ({ field, values: [name] }))),
      [{ field: "performerIds", values: ids.slice(0, 5) }, { field: "featured", values: ["Anna Lee"] }],
      [{ field: "ages", values: ["20", "30"] }],
      [{ field: "duration", values: ["600..1200"] }, { field: "released", values: ["2012"] }],
      [],
    ];
    const want = groups.map((any) => (any.length === 0 ? 0 : etherAnswers(items, { ...query, anyOf: [any] }).count));
    assert.deepEqual(await view.counts(groups, { query, listed: ["FEMALE"] }), want);
  });

  it("lists every value of a field its Scenes have, with how many", async () => {
    const rows = library(35, 300);
    const { index } = await filled(rows);
    const view = await index.at();
    const items = rows.map((r) => r.item([]));
    for (const query of [{}, { facets: { tags: ["Blonde"] } }] as KindBrowseQuery[]) {
      const listed = new Set(etherAnswers(items, query).ids);
      for (const field of LISTED_FIELDS) {
        const want = new Map<string, number>();
        for (const item of items) if (listed.has(item.id)) for (const v of new Set([(item.fields![field] ?? []) as string | string[]].flat())) want.set(v, (want.get(v) ?? 0) + 1);
        const { values, counts } = await view.values(field, { query });
        assert.deepEqual(new Map(values.map((v, i) => [v, counts[i]!])), new Map([...want]), field);
        assert.equal(values.length, want.size);
      }
    }
  });

  it("puts every Scene of a list in a random order once, the same for the same number", async () => {
    const rows = library(41, 300);
    const { index } = await filled(rows);
    const view = await index.at();
    const ask = { query: { facets: { genders: ["Female"] } } };
    const { ids, count } = await view.page(all(ask));
    const first = await view.page(all({ ...ask, random: 7 }));
    assert.equal(first.count, count);
    assert.deepEqual([...first.ids].sort(), [...ids].sort());
    assert.notDeepEqual(first.ids, (await view.page(all({ ...ask, random: 8 }))).ids);
    const pages: string[] = [];
    for (let offset = 0; offset < count + 20; offset += 20) pages.push(...(await view.page({ ...ask, offset, limit: 20, random: 7 })).ids);
    assert.deepEqual(pages, first.ids);
  });
});

describe("the Scene index as it changes", () => {
  it("replaces a row by its id, moves it to the source that put it last, and takes rows out", async () => {
    const rows = library(51, 250);
    const { index } = await filled(rows);
    const c = chance(52);
    const make = sceneMaker(53);
    const now = new Map(rows.map((r) => [("scene" in r.given ? r.given.scene : r.given).id, r]));
    for (let round = 0; round < 12; round++) {
      const ids = [...now.keys()];
      const [changed, gone] = [c.some(ids, 30), c.some(ids, 10)];
      const source = c.one(["stashdb", "theporndb", "held"] as const);
      const fresh = [...changed.map((id) => make(id)), ...Array.from({ length: c.under(8) }, () => make())].map((s) => kept(source, s));
      await index.put(source, fresh.map((r) => r.given));
      for (const r of fresh) {
        const { id } = r.given as StashScene;
        // A walk's row stays the walk's when a held Scene is written again.
        now.set(id, source === "held" ? { ...r, source: now.get(id)?.source ?? source } : r);
      }
      await index.remove([...gone, "nobody"]);
      for (const id of gone) now.delete(id);
      if (round % 3 === 2) for (let steps = 0; (await index.upkeep()) && steps < 50; ) steps++;
      await sameAsEther(index, [...now.values()], c, 12);
      const { rows: counted } = await index.status();
      const of = (s: IndexSource) => [...now.values()].filter((r) => r.source === s).length;
      assert.deepEqual(counted, { stashdb: of("stashdb"), theporndb: of("theporndb"), held: of("held") });
    }
  });

  it("answers the pages of one scroll from the state its mark names, whatever is written meanwhile", async () => {
    const rows = library(61, 200);
    const { host, index } = await filled(rows);
    const before = await index.at();
    const want = await before.page(all({ query: { sort: "released:desc" } }));
    const make = sceneMaker(63);
    await index.put("stashdb", Array.from({ length: 50 }, () => make()));
    await index.remove(want.ids.slice(0, 20));
    while (await index.upkeep());
    assert.deepEqual(await before.page(all({ query: { sort: "released:desc" } })), want);
    const again = await sceneIndex(host).at(before.mark);
    assert.equal(again.mark, before.mark);
    assert.deepEqual(await again.page(all({ query: { sort: "released:desc" } })), want);
    const now = await index.at();
    assert.notEqual(now.mark, before.mark);
    assert.equal((await now.page(all({}))).count, want.count + 30);
    assert.equal((await index.at("a mark no longer kept")).mark, now.mark);
  });

  it("changes the marks of rows it holds, and nothing else of them", async () => {
    const rows = library(65, 200);
    const { index } = await filled(rows);
    const c = chance(66);
    const now = new Map(rows.map((r) => [r.item([]).id, r]));
    for (let round = 0; round < 6; round++) {
      const marks = new Map(c.some([...now.keys()], 60).map((id) => [id, c.odds(0.3) ? {} : marksFrom(c)]));
      await index.mark(new Map([...marks, ["nobody", { availability: "yes" }]]));
      for (const [id, fields] of marks) {
        const was = now.get(id)!;
        now.set(id, { ...was, item: (list) => remarked(was.item(list), fields) });
      }
      if (round === 3) while (await index.upkeep());
      await sameAsEther(index, [...now.values()], c, 12);
    }
    const { rows: counted } = await index.status();
    assert.equal(counted.stashdb + counted.theporndb + counted.held, rows.length);
  });

  it("lists some thousand Scenes named by their ids, in any order", async () => {
    const rows = library(81, 3000);
    const { index } = await filled(rows, 500);
    const view = await index.at();
    const items = rows.map((r) => r.item([]));
    const ids = items.filter((_, i) => i % 2 === 0).map((i) => i.id);
    for (const sort of ["released:desc", "title", "field:tagCount:desc"]) {
      const query = { facets: { tags: ["Blonde", "Solo"] }, sort };
      const want = etherAnswers(items.filter((_, i) => i % 2 === 0), query);
      assert.deepEqual(await view.page(all({ query, sources: { stashdb: [{ facets: { stashId: ids } }], theporndb: [{ facets: { stashId: [...ids, "nobody"] } }], held: [{ facets: { stashId: ids } }] } })), want);
    }
  });

  it("leaves a walk's rows when Scenes only held are taken out", async () => {
    const make = sceneMaker(75);
    const [walked, looked, both] = [make(), make(), make()];
    const { index } = await filled([kept("stashdb", walked), kept("held", looked), kept("held", both)]);
    await index.put("stashdb", [both]);
    await index.put("held", [walked]);
    await index.remove([walked.id, looked.id, both.id], "held");
    assert.deepEqual((await index.status()).rows, { stashdb: 2, theporndb: 0, held: 0 });
    await index.remove([walked.id]);
    assert.deepEqual((await (await index.at()).page(all({}))).ids, [both.id]);
  });

  it("says what it holds of some ids", async () => {
    const { index } = await filled([]);
    const make = sceneMaker(71);
    const scene = { ...make(), release_date: "2012-02-11", duration: 1200 };
    await index.put("theporndb", [scene]);
    const known = await (await index.at()).known([scene.id, "nobody"]);
    assert.deepEqual([...known], [[scene.id, { source: "theporndb", released: Date.UTC(2012, 1, 11) / 1000, duration: 1200 }]]);
  });

  it("is empty before anything is put", async () => {
    const { index } = await filled([]);
    assert.deepEqual(await (await index.at()).page(all({ query: { sort: "released:desc" } })), { ids: [], count: 0 });
    assert.deepEqual((await index.status()).rows, { stashdb: 0, theporndb: 0, held: 0 });
    assert.equal(await index.upkeep(), false);
  });
});
