// StashFlow's Scene search box read for names (`src/stash/understand.ts`, plan §7): Performers,
// Studios and Tags by longest match against StashDB, as Ether facets, the rest as text.

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { answer } from "../src/stash/graphql.ts";
import { fold, phrasesOf, understand, wordsOf, yearRange, type PhraseAnswer } from "../src/stash/understand.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB, T0 } from "../src/testing/fake-stashdb.ts";
import { facetFilter, MemoryHost, textKept } from "../src/testing/memory-host.ts";
import { countRecords, forgetCounts } from "../src/stash/counts.ts";

let n = 0;
function scene(title: string, performers: string[], tags: string[], studio: string | null, parent: string | null = null, date: string | null = null): StashScene {
  const s = FakeStashDB.scene(++n, T0 - n * 60_000);
  s.title = title;
  s.release_date = date;
  s.performers = performers.map((name) => ({
    as: null,
    performer: { id: `p-${name}`, name, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: name === "Riley Reid" ? ["Riley Reed", "Riley"] : [] },
  }));
  s.tags = tags.map((name) => ({ id: `t-${name}`, name }));
  s.studio = studio ? { id: `st-${studio}`, name: studio, parent: parent ? { id: `st-${parent}`, name: parent } : null } : null;
  return s;
}

const poolDay = scene("Pool day", ["Riley Reid", "Abella Danger"], ["Lesbian", "Threesome"], "Brazzers Exxtra", "Brazzers", "2019-05-01");
const blacked = scene("Night in", ["Riley Reid"], ["Lesbian"], "Blacked", "Vixen Media Group", "2021-02-03");
const brazzers = scene("Office hours", ["Riley Reid"], ["Threesome"], "Brazzers", null, "2020-07-08");
const cherry = scene("Sunset at the beach", ["Cherry Kiss"], ["Anal Sex", "Cherry"], "Private");
const gggg = scene("Three girls", ["Riley Reid"], ["Threesome (Lesbian)"], "Private");
const solo = scene("Alone", ["Cherry"], ["Solo"], null);
const scenes = [poolDay, blacked, brazzers, cherry, gggg, solo];
const items = scenes.map((s) => sceneToItem(s, true));

function stashdb() {
  const db = new FakeStashDB();
  db.scenes = scenes;
  db.tagAliases = { "Anal Sex": ["anal"], "Threesome (Lesbian)": ["Lesbian Threesome"], Lesbian: ["lesbians", "lesbo"] };
  db.extraTags = ["Sunset"]; // StashDB has the Tag; no Scene here carries it.
  return db;
}

const values = (item: KindItemInput, field: string): string[] => {
  if (field === "released") return item.released ? [String(item.released)] : [];
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? (x as { name: string }).name : String(x)));
};

/** A host whose `kinds.browse` filters like Ether's, and searches titles for the text. */
function library(counted = true, all: KindItemInput[] = items) {
  const host = new MemoryHost();
  // The catalogue job's Scene counts (`counts.ts`), which say whether the library has a name.
  if (counted) for (const [key, value] of countRecords(all)) host.kv.put(key, value);
  const browses: KindBrowseQuery[] = [];
  (host as unknown as Record<string, unknown>).kinds = {
    ...host.kinds,
    browse: (_kind: string, q: KindBrowseQuery) => {
      // The library's total (no facets, one row: Ether's own tally) is not a question about a name.
      const total = !q.facets && !q.allFacets && !q.excludeFacets && !q.query && q.limit === 1;
      if (!total) browses.push(q);
      let list = all.filter(facetFilter(q, values)).filter(textKept(q.excludeQuery));
      if (q.query) list = list.filter((i) => q.query!.toLowerCase().split(" ").every((w) => i.title.toLowerCase().includes(w)));
      return { items: list.slice(0, q.limit ?? 200), total: list.length };
    },
  };
  return { host, browses };
}

type Result = { data?: Record<string, any>; errors?: { message: string }[] };
async function search(q: string, opts: { db?: FakeStashDB; scene_filter?: Record<string, unknown>; names?: (k: string, ids: string[]) => Promise<string[]>; op?: string; counted?: boolean; scenes?: StashScene[]; on?: ReturnType<typeof library> } = {}) {
  const { host, browses: all } = opts.on ?? library(opts.counted ?? true, opts.scenes?.map((s) => sceneToItem(s, true)));
  const from = all.length;
  const db = opts.db ?? stashdb();
  const r = (await answer(host, { operationName: opts.op ?? "FindScenes", variables: { filter: { q, per_page: 50 }, scene_filter: opts.scene_filter ?? {} } }, {
    stashdb: db,
    ...(opts.names ? { names: opts.names } : {}),
  })) as Result;
  assert.equal(r.errors, undefined, JSON.stringify(r.errors));
  const list = (r.data!.findScenes ?? r.data!.findScenes) as { scenes: { title: string }[] };
  // The last browse is the list itself; earlier ones checked the library has the names.
  const browses = all.slice(from);
  return { query: browses.at(-1)!, titles: list.scenes.map((s) => s.title).sort(), browses, db };
}

beforeEach(() => {
  forgetCounts();
});

describe("searching Scenes by name", () => {
  it("reads `Riley Reid lesbian threesome` as Riley Reid AND a Lesbian Tag AND a Threesome Tag", async () => {
    const { query, titles } = await search("Riley Reid lesbian threesome");
    assert.deepEqual(query.allFacets, { performers: ["Riley Reid"] });
    // One Tag family is the any-of list for `tags`; the other is one of Ether's any-of groups (ether#767).
    const families = [query.facets?.tags, ...((query as { anyGroups?: { field: string; values: string[] }[] }).anyGroups ?? []).map((g) => g.values)];
    assert.equal(families.length, 2);
    assert.ok(families.some((f) => f?.includes("Lesbian")) && families.some((f) => f?.some((v) => v.startsWith("Threesome"))), JSON.stringify(families));
    assert.equal(query.query, undefined, "nothing is left for a text search");
    assert.deepEqual(titles, ["Pool day", "Three girls"], "Three girls has Threesome (Lesbian): both families");
  });

  it("splits a Tag alias whose words are Tags themselves (StashDB lists `Lesbian Threesome` under Threesome (Lesbian))", async () => {
    const meant = await understand("lesbian threesome", async (p) => (await stashdb().phrases(p)), async () => true);
    assert.deepEqual(meant?.tags, ["Lesbian", "Threesome"]);
  });

  it("keeps an alias whole when its words name other Tags: `red head` is red hair, `blow job` Blowjob", async () => {
    // Live, 2026-11-24: "red" alone is Professional Production and "head" Blowjob, "job" Work
    // Fantasies, so both were split and found 10,176 and 5,361 Scenes instead of 59,830 and 327,165.
    const db = new FakeStashDB();
    db.scenes = [scene("A", [], ["Professional Production", "Blowjob", "Red Hair", "Work Fantasies"], null)];
    db.tagAliases = { "Professional Production": ["red"], Blowjob: ["head", "blow", "blow job"], "Red Hair": ["red head", "redhead"], "Work Fantasies": ["job"] };
    const read = (q: string) => understand(q, async (p) => db.phrases(p), async () => true);
    assert.deepEqual((await read("red head"))?.tags, [], "not Professional Production and Blowjob");
    assert.deepEqual((await read("blow job"))?.tags, ["Blowjob"]);
    // A look in two words is the word they make: "red head" is "redhead" (red hair), as typed together.
    assert.deepEqual((await read("red head"))?.looks, [{ field: "hair", value: "Red" }]);
    assert.deepEqual((await read("red head"))?.looks, (await read("redhead"))?.looks);
    const noLooks = await understand("red head", async (p) => db.phrases(p), async () => true, { looks: false });
    assert.deepEqual(noLooks?.tags, ["Red Hair"], "before the looks are written, the Tag the alias names");
  });

  it("finds a searched Tag's similar Tags too: `lesbo` is Lesbian or any Tag named after it", async () => {
    const { query, titles } = await search("lesbo");
    assert.deepEqual(query.facets?.tags, ["Lesbian", "Threesome (Lesbian)"]);
    assert.equal(query.allFacets?.tags, undefined);
    assert.deepEqual(titles, ["Night in", "Pool day", "Three girls"], "Three girls has only Threesome (Lesbian)");
    const both = await search("lesbian threesome");
    assert.equal(both.query.allFacets?.tags, undefined);
    assert.deepEqual(both.titles, ["Pool day", "Three girls"], "two Tags: a Tag of each family on the Scene");
  });

  it("prefers a several-word Performer to a one-word Tag, and a one-word Tag to a Performer", async () => {
    const both = await search("cherry kiss anal");
    assert.deepEqual(both.query.allFacets, { performers: ["Cherry Kiss"], tags: ["Anal Sex"] }, "`anal` is StashDB's alias of Anal Sex");
    assert.deepEqual(both.titles, ["Sunset at the beach"]);
    const one = await search("cherry");
    assert.deepEqual(one.query.allFacets, { tags: ["Cherry"] }, "the Tag, not the Performer called Cherry");
  });

  it("finds a Studio, and a network through its sub-studios' Scenes and its own", async () => {
    const studio = await search("blacked");
    assert.deepEqual(studio.query.allFacets, { studio: ["Blacked"] });
    assert.deepEqual(studio.titles, ["Night in"]);
    const network = await search("brazzers riley reid");
    assert.deepEqual(network.query.allFacets, { performers: ["Riley Reid"] });
    // As Ether takes it: one group across both fields.
    assert.deepEqual((network.query as { anyGroups?: unknown }).anyGroups, [{ any: [{ field: "network", values: ["Brazzers"] }, { field: "studio", values: ["Brazzers"] }] }]);
    assert.deepEqual(network.titles, ["Office hours", "Pool day"], "Office hours is Brazzers' own Scene");
  });

  it("keeps words it does not recognise as text", async () => {
    const { query, titles } = await search("Riley Reid pool day");
    assert.deepEqual(query.allFacets, { performers: ["Riley Reid"] });
    assert.equal(query.query, "pool day");
    assert.deepEqual(titles, ["Pool day"]);
  });

  it("drops connecting words and filler once a name is recognised, and reads a year", async () => {
    const both = await search("Riley Reid and Abella Danger scenes");
    assert.deepEqual(both.query.allFacets, { performers: ["Riley Reid", "Abella Danger"] });
    assert.equal(both.query.query, undefined);
    const year = await search("riley reid 2019");
    assert.deepEqual(year.query.facets, { released: [yearRange(2019)] });
    assert.deepEqual(year.titles, ["Pool day"]);
  });

  it("searches as typed when nothing is recognised, a name has no Scene here, or StashDB cannot be asked", async () => {
    const plain = await search("sunset beach");
    assert.equal(plain.query.query, "sunset beach", "Sunset is a StashDB Tag, but no Scene here has it");
    assert.equal(plain.query.allFacets, undefined);
    assert.deepEqual(plain.titles, ["Sunset at the beach"]);
    const db = stashdb();
    db.phrasesFail = true;
    const down = await search("Riley Reid lesbian", { db });
    assert.equal(down.query.query, "Riley Reid lesbian");
    assert.equal(down.query.allFacets, undefined);
    assert.equal(down.browses.length, 1, "nothing else was asked of Ether");
  });

  it("tells whether the library has a Tag or Studio from the Scene counts, never a browse by it", async () => {
    // A browse by Big Tits cost Ether a 30 s count on the live library (2026-11-21): a 502.
    const counted = await search("blacked lesbian");
    assert.deepEqual(counted.query.allFacets, { studio: ["Blacked"] });
    assert.deepEqual(counted.query.facets?.tags, ["Lesbian", "Threesome (Lesbian)"], "the Tag or one named after it");
    assert.equal(counted.browses.length, 1, "only the list itself");
    // Not counted yet (a catalogue from before counts were kept): StashDB's names are taken as held.
    const fresh = await search("blacked lesbian", { counted: false });
    assert.ok(fresh.browses.every((b) => !b.facets?.tags && !b.facets?.studio || b === fresh.query), "no browse by a Tag or Studio to check it");
    // Performers are not counted (and never large): still asked of Ether.
    const riley = await search("Riley Reid");
    assert.deepEqual(riley.browses.slice(0, -1).map((b) => b.facets), [{ performers: ["Riley Reid"] }]);
  });

  it("keeps the search as typed when its names would pass Ether's 256 facet values", async () => {
    const ids = Array.from({ length: 255 }, (_, i) => `tag-${i}`);
    const names = async (_k: string, list: string[]) => list.map((id) => `name-of-${id}`);
    const { query } = await search("Riley Reid lesbian", { scene_filter: { tags: { value: ids, modifier: "INCLUDES" } }, names });
    assert.equal(query.query, "Riley Reid lesbian");
    assert.equal(query.allFacets, undefined);
    assert.equal(query.facets!.tags!.length, 255);
    const fits = await search("Riley Reid", { scene_filter: { tags: { value: ids, modifier: "INCLUDES" } }, names });
    // Read, it is Riley Reid in one of 255 Tags no Scene has: none, so the words as typed answered after it.
    assert.deepEqual(fits.browses.find((b) => b.allFacets)?.allFacets, { performers: ["Riley Reid"] }, "one more value still fits");
    assert.equal(fits.query.query, "Riley Reid");
  });

  it("asks StashDB once per phrase, then remembers", async () => {
    const db = stashdb();
    const on = library();
    const first = await search("Riley Reid lesbian threesome", { db, on });
    const again = await search("Riley Reid lesbian threesome", { db, on });
    assert.equal(db.phrasesAsked.length, 1, "one request for all the phrases, then none");
    assert.deepEqual(first.query.allFacets, { performers: ["Riley Reid"] });
    // The same instance: the page itself is remembered, read again by its Scenes' ids.
    assert.equal(again.browses.length, 1, "and Ether is not asked again whether the names have Scenes");
    assert.deepEqual(again.titles, ["Pool day", "Three girls"]);
  });

  it("leaves Kodi's search as it was", async () => {
    const { query } = await search("Riley Reid lesbian", { op: "findScenes" });
    assert.equal(query.query, "Riley Reid lesbian");
    assert.equal(query.allFacets, undefined);
  });
});

describe("phrases", () => {
  it("folds case, accents and punctuation", () => {
    assert.equal(fold("A.J. Applegate"), "aj applegate");
    assert.equal(fold("Mom's  Teaching Teens"), "moms teaching teens");
    assert.equal(fold("Girl/Girl"), "girl girl");
    assert.equal(fold("Mélanie"), "melanie");
  });

  it("looks up runs of up to four words, not ending on a connecting word, plus one-word singulars", () => {
    const keys = phrasesOf(wordsOf("Riley Reid and threesomes")).map((p) => p.key);
    assert.ok(keys.includes("riley reid and threesomes"));
    assert.ok(!keys.includes("riley reid and"), "a run never ends on a connecting word");
    assert.ok(!keys.includes("and"));
    assert.ok(keys.includes("threesome"), "a plural also tries its singular");
    assert.equal(phrasesOf(wordsOf("one two three four five six seven eight nine ten eleven")).filter((p) => p.key.includes("eleven")).length, 0, "words past the tenth stay text");
  });

  it("is a lookup failure's caller who decides; `understand` passes it on", async () => {
    await assert.rejects(understand("riley", async () => {
      throw new Error("down");
    }, async () => true));
    const nothing = await understand("zzz", async () => new Map<string, PhraseAnswer>(), async () => true);
    assert.equal(nothing, null);
  });
});

describe("reading StashDB's Tag aliases (2026-11-25)", () => {
  // StashDB files "Creampie Anal" under Anal Creampie; its words are Tags themselves, so the search
  // reads Creampie AND Anal Sex. A Scene tagged only Anal Creampie was then missed.
  const anal = [
    scene("Both", [], ["Creampie", "Anal Sex"], null),
    scene("Named", [], ["Anal Creampie"], null),
    scene("Creampie only", [], ["Creampie"], null),
    scene("Anal only", [], ["Anal Sex"], null),
  ];
  const analDb = () => {
    const db = new FakeStashDB();
    db.scenes = anal;
    db.tagAliases = { "Anal Sex": ["anal"], "Anal Creampie": ["Creampie Anal"] };
    return db;
  };

  it("keeps a split alias's own Tag beside each of its words' Tags", async () => {
    const meant = await understand("creampie anal", async (p) => analDb().phrases(p), async () => true);
    assert.deepEqual(meant?.tags, ["Creampie", "Anal Sex"]);
    assert.deepEqual(meant?.tagAlso, { Creampie: ["Anal Creampie"], "Anal Sex": ["Anal Creampie"] });
    const plain = await understand("creampie", async (p) => analDb().phrases(p), async () => true);
    assert.equal(plain?.tagAlso, undefined, "nothing split, nothing added");
  });

  it("finds the alias's Tag, or every word's Tag together", async () => {
    const { titles } = await search("creampie anal", { db: analDb(), scenes: anal });
    assert.deepEqual(titles, ["Both", "Named"]);
  });

  it("leaves the split Tag out when the library has none of it", async () => {
    const meant = await understand("creampie anal", async (p) => analDb().phrases(p), async (field, value) => !(field === "tags" && value === "Anal Creampie"));
    assert.equal(meant?.tagAlso, undefined);
  });

  it("reads a search typed exactly as an alias with punctuation: `Breasts (Large)`, `Sixty-Nine(69)`", async () => {
    const db = new FakeStashDB();
    db.scenes = [scene("A", [], ["Big Tits", "69", "Large"], null)];
    db.tagAliases = { "Big Tits": ["Breasts (Large)"], "69": ["Sixty-Nine(69)"] };
    const read = (q: string) => understand(q, async (p) => db.phrases(p), async () => true);
    assert.deepEqual((await read("Breasts (Large)"))?.tags, ["Big Tits"], "not the Tag Large");
    assert.deepEqual((await read("sixty-nine(69)"))?.tags, ["69"]);
    assert.deepEqual((await read("Breasts Large"))?.tags, ["Large"], "typed without the brackets, the words as before");
  });

  it("keeps a Performer or Studio the words name over the whole search's Tag", async () => {
    const db = new FakeStashDB();
    db.scenes = [scene("A", ["Riley Reid"], ["Big Tits"], null)];
    db.tagAliases = { "Big Tits": ["Riley Reid!"] };
    const meant = await understand("Riley Reid!", async (p) => db.phrases(p), async () => true);
    assert.deepEqual(meant?.performers, ["Riley Reid"]);
    assert.deepEqual(meant?.tags, []);
  });

  it("reads a Tag's alias that is also a Studio's name as the Tag only when the Tag has 100 times its Scenes", async () => {
    const db = new FakeStashDB();
    db.scenes = [scene("A", [], ["Creampie", "Casting"], "Cream pie"), scene("B", [], [], "Female Agent")];
    db.tagAliases = { Creampie: ["Cream Pie"], Casting: ["Female Agent"] };
    const sizes: Record<string, number> = { "tags:Creampie": 69881, "studio:Cream pie": 3, "tags:Casting": 6362, "studio:Female Agent": 409 };
    const size = async (field: string, value: string) => sizes[`${field}:${value}`] ?? 0;
    const read = (q: string, withSize = true) => understand(q, async (p) => db.phrases(p), async () => true, withSize ? { size } : {});
    assert.deepEqual((await read("cream pie"))?.tags, ["Creampie"]);
    assert.deepEqual((await read("cream pie"))?.studios, []);
    assert.deepEqual((await read("female agent"))?.studios.map((x) => x.name), ["Female Agent"], "15 times is not enough");
    assert.deepEqual((await read("cream pie", false))?.studios.map((x) => x.name), ["Cream pie"], "without counts, the Studio as before");
  });
});

