// One filter of each kind a query can carry, through every route a list can take
// (`src/testing/every-route.ts`): a Tag left out, an Age in the Scene the tally holds, one it does
// not, and a gender left out; Ether's field sorts (the counts both ways, an age of one gender); the
// StashDB ID filter beside a filter on the Viewer's history; a Group sorted by that history; and StashFlow's filters of #141 and
// #123: the number of Performers and of Tags by each modifier, what a Scene is missing, its
// StashDB id and how many it has, and the Matched files Group.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { castScene, sameOnEveryRoute, sameOrderWalked, sceneLibrary, tagged, type LocalFiles } from "../src/testing/every-route.ts";
import { forgetCounts } from "../src/stash/counts.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";
import { walkFromForTest } from "../src/stash/paging.ts";
import { STASHDB_URL, type StashScene } from "../src/stashdb/client.ts";

/** 1,500 Scenes of a woman of 44, and among them the few each filter is after. */
const scenes = Array.from({ length: 1500 }, (_, i) => {
  if (i === 300) return castScene("Woman 20", ["FEMALE", 20]);
  if (i === 700) return castScene("Woman 22", ["FEMALE", 22]);
  if (i === 900) return castScene("Man 80", ["MALE", 80]);
  if (i === 1100) return castScene("Woman 44 and man 80", ["FEMALE", 44], ["MALE", 80]);
  return tagged(castScene(`Woman 44, ${i}`, ["FEMALE", 44]), "Usual");
});
const age = (modifier: string, value: number, value2?: number) => ({ performer_age: { modifier, value, ...(value2 === undefined ? {} : { value2 }) } });

describe("a filter lists the same Scenes on every route", () => {
  it("a Tag left out", async () => {
    await sameOnEveryRoute({ list: ["FEMALE"], scenes, filter: { tags: { modifier: "EXCLUDES", value: ["t-Usual"] } }, want: ["Woman 20", "Woman 22", "Man 80", "Woman 44 and man 80"] });
  });

  it("an Age in the Scene the tally holds (the Featured Performers')", async () => {
    await sameOnEveryRoute({ list: ["FEMALE"], scenes, filter: age("BETWEEN", 18, 29), want: ["Woman 20", "Woman 22"] });
  });

  it("an Age in the Scene the tally does not hold (another gender's, in a search)", async () => {
    await sameOnEveryRoute({ list: ["FEMALE"], scenes, q: "men over 50", want: ["Man 80", "Woman 44 and man 80"] });
  });

  it("a gender left out", async () => {
    await sameOnEveryRoute({ list: ["FEMALE"], scenes, q: "no women", want: ["Man 80"] });
  });
});

/** 1,200 Scenes of a woman of 44, and among them a few with no Featured Performer of known age. */
const unknown = Array.from({ length: 1200 }, (_, i) => {
  if (i === 200) return castScene("Woman unknown", ["FEMALE"]);
  if (i === 600) return castScene("Man 30", ["MALE", 30]);
  // Scenes of two women (most of the live library has more than one age): the ages' own counts
  // add up past the library.
  if (i % 2 === 1) return tagged(castScene(`Women 44 and 30, ${i}`, ["FEMALE", 44], ["FEMALE", 30]), "Usual");
  if (i === 1000) return castScene("Woman unknown, man 50", ["FEMALE"], ["MALE", 50]);
  if (i === 1100) return tagged(castScene("Woman 25", ["FEMALE", 25]), "Rare");
  if (i === 1150) return tagged(castScene("Woman unknown, rare", ["FEMALE"]), "Rare");
  return tagged(castScene(`Woman 44, ${i}`, ["FEMALE", 44]), "Usual");
});

describe("the age filter's is empty and is set list the same Scenes on every route", () => {
  it("is empty: no Featured Performer of known age", async () => {
    await sameOnEveryRoute({ list: ["FEMALE"], scenes: unknown, filter: age("IS_NULL", 0), want: ["Woman unknown", "Man 30", "Woman unknown, man 50", "Woman unknown, rare"] });
  });

  it("is empty is never counted by Ether (over 30 s on live): the tally counts it", async () => {
    // Every gender listed too: the Scenes of two women then count each woman's age.
    for (const [list, sort] of [[], ["FEMALE"]].flatMap((l) => [{}, { sort: "date", direction: "ASC" }].map((o) => [l, o] as const))) {
      forgetCounts();
      const { find, asked } = await sceneLibrary(list, unknown);
      const before = asked().length;
      const got = await find(age("IS_NULL", 0), { ...sort, per_page: 50 });
      assert.equal(got.count, list.length > 0 ? 4 : 2, JSON.stringify({ list, sort }));
      const counted = asked().slice(before).filter((q) => q.excludeFacets?.ages && q.total !== undefined && q.total !== "none");
      assert.deepEqual(counted, [], JSON.stringify({ list, sort }));
    }
  });

  it("is empty over many pages is counted from the ages' spans, not their counts added up", async () => {
    // 120 Scenes with no Performer; the rest of one age or two (most of the live library has two
    // or more, and the ages' own counts then add up past the library).
    const many = Array.from({ length: 1200 }, (_, i) => {
      if (i % 10 === 3) return castScene(`Nobody ${i}`);
      if (i % 2 === 1) return castScene(`Two ${i}`, ["FEMALE", 44], ["MALE", 30]);
      return castScene(`One ${i}`, ["FEMALE", 44]);
    });
    for (const sort of [{}, { sort: "date", direction: "ASC" }]) {
      forgetCounts();
      const { find } = await sceneLibrary([], many);
      assert.equal((await find(age("IS_NULL", 0), { ...sort, per_page: 3 })).count, 120, JSON.stringify(sort));
    }
  });

  it("is set, beside a rare Tag", async () => {
    await sameOnEveryRoute({ list: ["FEMALE"], scenes: unknown, filter: { ...age("NOT_NULL", 0), tags: { modifier: "INCLUDES", value: ["t-Rare"] } }, want: ["Woman 25"] });
  });
});

/** 1,200 Scenes with the Tag "Usual", and four without it, of other counts and ages. */
const counted = Array.from({ length: 1200 }, (_, i) => {
  if (i === 100) return tagged(castScene("One tag, woman 30", ["FEMALE", 30]), "A");
  if (i === 400) return tagged(castScene("Three tags, woman 25 and man 40", ["FEMALE", 25], ["MALE", 40]), "A", "B", "C");
  if (i === 800) return castScene("No tags, three women", ["FEMALE", 50], ["FEMALE", 21], ["FEMALE", 35]);
  if (i === 1000) return tagged(castScene("Two tags, man 60", ["MALE", 60]), "A", "B");
  return tagged(castScene(`Usual ${i}`, ["FEMALE", 44]), "Usual");
});

describe("a field sort lists the same Scenes, in the same order, on every route", () => {
  it("the Performer and Tag counts, most and fewest first, and the youngest woman's age", async () => {
    await sameOnEveryRoute({
      list: ["FEMALE"],
      scenes: counted,
      filter: { tags: { modifier: "EXCLUDES", value: ["t-Usual"] } },
      want: ["One tag, woman 30", "Three tags, woman 25 and man 40", "No tags, three women", "Two tags, man 60"],
      sorts: [
        { sort: "performer_count", direction: "DESC" },
        { sort: "performer_count", direction: "ASC" },
        { sort: "tag_count", direction: "DESC" },
        { sort: "tag_count", direction: "ASC" },
        { sort: "performer_age", direction: "ASC" },
      ],
    });
  });
});

/** 1,200 Scenes of one to three Performers and none to four Tags, a quarter of them men only; one in ten has "Rare". */
const dense = Array.from({ length: 1200 }, (_, i) => {
  const cast = Array.from({ length: 1 + (i % 3) }, (_, k): [string, number] => [i % 4 === 1 ? "MALE" : "FEMALE", 20 + ((i * 7 + k * 13) % 30)]);
  const tags = ["A", "B", "C", "D"].slice(0, i % 5);
  return tagged(castScene(`Dense ${i}`, ...cast), ...(i % 10 === 0 ? ["Rare", ...tags] : tags));
});

describe("a field sort walked lists in Ether's order, to the end", () => {
  const filter = { tags: { modifier: "EXCLUDES", value: ["t-Rare"] } };
  for (const sort of [{ sort: "performer_count", direction: "ASC" }, { sort: "tag_count", direction: "DESC" }, { sort: "performer_age", direction: "DESC" }]) {
    it(`${sort.sort} ${sort.direction.toLowerCase()}`, async () => {
      const order = await sameOrderWalked({ list: ["FEMALE"], scenes: dense, filter, sort });
      assert.equal(order.length, 1080);
    });
  }

  it("the Scenes with no woman's age come last, oldest first", async () => {
    const order = await sameOrderWalked({ list: ["FEMALE"], scenes: dense, filter, sort: { sort: "performer_age", direction: "DESC" } });
    const menOnly = new Set(dense.filter((_, i) => i % 4 === 1 && i % 10 !== 0).map((s) => s.title));
    assert.ok(order.slice(-menOnly.size).every((t) => menOnly.has(t)));
  });
});

/** 1,200 Scenes with the Tag "Usual", and among them six with "Rare"; their ids StashDB's UUIDs, as a history is kept for. */
const rare = Array.from({ length: 1200 }, (_, i) => ({
  ...tagged(castScene(i % 200 === 50 ? `Rare ${i}` : `Usual ${i}`, ["FEMALE", 44]), i % 200 === 50 ? "Rare" : "Usual"),
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
}));
const idOf = (title: string) => rare.find((s) => s.title === title)!.id;

describe("the StashDB ID filter beside a history filter lists the same Scenes on every route (#201)", () => {
  it("the Scene asked for, of the Scenes rated: not every one of them", async () => {
    await sameOnEveryRoute({
      list: [],
      scenes: rare,
      filter: { stash_id_endpoint: { stash_id: idOf("Rare 250"), modifier: "EQUALS" }, rating100: { value: 60, modifier: "GREATER_THAN" } },
      history: { rated: { [idOf("Rare 250")]: 80, [idOf("Rare 450")]: 100, [idOf("Usual 7")]: 80 } },
      want: ["Rare 250"],
    });
  });

  it("the Scene asked for, when it was never played: beside play count 0", async () => {
    await sameOnEveryRoute({
      list: [],
      scenes: rare,
      filter: { stash_id_endpoint: { stash_id: idOf("Rare 250"), modifier: "EQUALS" }, play_count: { value: 0, modifier: "EQUALS" } },
      history: { played: [idOf("Rare 450")] },
      want: ["Rare 250"],
    });
  });

  it("the unplayed Scenes but the one left out", async () => {
    await sameOnEveryRoute({
      list: [],
      scenes: rare,
      filter: { tags: { modifier: "INCLUDES", value: ["t-Rare"] }, stash_id_endpoint: { stash_id: idOf("Rare 250"), modifier: "NOT_EQUALS" }, play_count: { value: 0, modifier: "EQUALS" } },
      history: { played: [idOf("Rare 450")] },
      want: ["Rare 50", "Rare 650", "Rare 850", "Rare 1050"],
    });
  });

  it("the Scenes rated but the one left out", async () => {
    await sameOnEveryRoute({
      list: [],
      scenes: rare,
      filter: { stash_id_endpoint: { stash_id: idOf("Rare 250"), modifier: "NOT_EQUALS" }, rating100: { value: 60, modifier: "GREATER_THAN" } },
      history: { rated: { [idOf("Rare 250")]: 80, [idOf("Rare 450")]: 100, [idOf("Usual 7")]: 80, [idOf("Usual 8")]: 40 } },
      want: ["Rare 450", "Usual 7"],
    });
  });
});

/** StashDB's trending list kept, most trending first: the Trending Group's Scenes, in its order. */
const TRENDING = ["Usual 9", "Rare 250", "Usual 30", "Rare 450"];
const inTrending = { groups: { value: ["trending"], modifier: "INCLUDES" } };
const byHistory = [
  { sort: "play_count", direction: "DESC" },
  { sort: "rating", direction: "DESC" },
];

describe("a Group or Trending sorted by the Viewer's history lists the Group's Scenes alone (#216)", () => {
  // Rare 450 is played and rated in the Group; Usual 7, outside it, more often and higher.
  const someValued = { played: [idOf("Rare 450"), idOf("Usual 7"), idOf("Usual 7")], rated: { [idOf("Rare 450")]: 60, [idOf("Usual 7")]: 100 } };
  // Only Scenes outside the Group have a value.
  const noneValued = { played: [idOf("Usual 7")], rated: { [idOf("Usual 8")]: 80 } };

  for (const [name, asked] of [
    ["the Trending Group", { filter: inTrending }],
    ["the trending search", { q: "trending" }],
  ] as [string, { filter?: Record<string, unknown>; q?: string }][]) {
    it(`${name}: those with a value first, then the rest in the Group's order`, async () => {
      const orders = await sameOnEveryRoute({ list: [], scenes: rare, ...asked, trending: TRENDING, history: someValued, want: TRENDING, sorts: byHistory });
      for (const order of orders) assert.deepEqual(order, ["Rare 450", "Usual 9", "Rare 250", "Usual 30"]);
    });

    it(`${name}: none with a value, every Scene of it in the Group's order`, async () => {
      const orders = await sameOnEveryRoute({ list: [], scenes: rare, ...asked, trending: TRENDING, history: noneValued, want: TRENDING, sorts: byHistory });
      for (const order of orders) assert.deepEqual(order, TRENDING);
    });
  }
});

// -----------------------------------------------------------------------------------------------
// StashFlow's filters of #141 and #123 (#205)

type Count = { value: number; value2?: number; modifier: string };

/**
 * Each modifier a count takes that lists few Scenes, and which of the counts 0, 1, 3 and 5 it
 * lists (the usual Scene's is 2, which none of these lists).
 */
const FEW: [name: string, criterion: Count, lists: number[]][] = [
  ["is 0", { value: 0, modifier: "EQUALS" }, [0]],
  ["is 3", { value: 3, modifier: "EQUALS" }, [3]],
  ["is not 2", { value: 2, modifier: "NOT_EQUALS" }, [0, 1, 3, 5]],
  ["greater than 2", { value: 2, modifier: "GREATER_THAN" }, [3, 5]],
  ["less than 2, which 0 is", { value: 2, modifier: "LESS_THAN" }, [0, 1]],
  ["less than 1, which only 0 is", { value: 1, modifier: "LESS_THAN" }, [0]],
  ["between 0 and 1", { value: 0, value2: 1, modifier: "BETWEEN" }, [0, 1]],
  ["between 5 and 3, its ends the other way round", { value: 5, value2: 3, modifier: "BETWEEN" }, [3, 5]],
  ["not between 1 and 2", { value: 1, value2: 2, modifier: "NOT_BETWEEN" }, [0, 3, 5]],
];
/** The modifiers that list most Scenes, asked beside something rare: which of the rare Scenes' counts 0, 1 and 2 each lists. */
const MOST: [name: string, criterion: Count, lists: number[]][] = [
  ["is not 0", { value: 0, modifier: "NOT_EQUALS" }, [1, 2]],
  ["greater than 0", { value: 0, modifier: "GREATER_THAN" }, [1, 2]],
  ["not between 0 and 0", { value: 0, value2: 0, modifier: "NOT_BETWEEN" }, [1, 2]],
  ["not between 3 and 5", { value: 3, value2: 5, modifier: "NOT_BETWEEN" }, [0, 1, 2]],
  ["is set, as every Scene's is", { value: 0, modifier: "NOT_NULL" }, [0, 1, 2]],
];
const titlesOf = (byCount: Record<number, string[]>, counts: number[]) => counts.flatMap((n) => byCount[n]!);

const women = (n: number): [string, number][] => Array.from({ length: n }, () => ["FEMALE", 30]);

/** 1,200 Scenes of two Performers, and among them one of none, of one, of three and of five; a few have the Tag "Rare". */
const byCast = Array.from({ length: 1200 }, (_, i) => {
  if (i === 100) return tagged(castScene("No Performer"), "Rare");
  if (i === 300) return tagged(castScene("One Performer", ...women(1)), "Rare");
  if (i === 500) return castScene("Three Performers", ...women(3));
  if (i === 900) return castScene("Five Performers", ...women(5));
  if (i % 400 === 40) return tagged(castScene(`Two Performers, rare ${i}`, ...women(2)), "Rare");
  return tagged(castScene(`Two Performers ${i}`, ...women(2)), "Usual");
});
/** Local Scenes count as any other: one given no Performer, one given one. */
const localByCast: LocalFiles = { scenes: [{ title: "Local Scene, no Performer", tags: ["Rare"] }, { title: "Local Scene, one Performer", performers: ["Ann"] }] };
const CAST = { 0: ["No Performer", "Local Scene, no Performer"], 1: ["One Performer", "Local Scene, one Performer"], 3: ["Three Performers"], 5: ["Five Performers"] };
const CAST_RARE = { 0: ["No Performer", "Local Scene, no Performer"], 1: ["One Performer"], 2: ["Two Performers, rare 40", "Two Performers, rare 440", "Two Performers, rare 840"] };

describe("the number of Performers lists the same Scenes on every route (#141)", () => {
  for (const [name, performer_count, lists] of FEW) {
    it(name, async () => {
      await sameOnEveryRoute({ list: [], scenes: byCast, local: localByCast, filter: { performer_count }, want: titlesOf(CAST, lists) });
    });
  }
  for (const [name, performer_count, lists] of MOST) {
    it(`${name}, beside a rare Tag`, async () => {
      await sameOnEveryRoute({ list: [], scenes: byCast, local: localByCast, filter: { performer_count, tags: { modifier: "INCLUDES", value: ["t-Rare"] } }, want: titlesOf(CAST_RARE, lists) });
    });
  }
});

/** A Performer a few Scenes have, for a filter on the Tags to be asked beside. */
const RARE_PERFORMER = { as: null, performer: { id: "p-Rare Performer", name: "Rare Performer", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [], birth_date: null } };
const withRarePerformer = (s: StashScene): StashScene => ({ ...s, performers: [...s.performers, RARE_PERFORMER] }) as StashScene;
const lettered = (n: number) => ["A", "B", "C", "D", "E"].slice(0, n);

/** 1,200 Scenes of two Tags, and among them one of none, of one, of three and of five; a few have a rare Performer. */
const byTags = Array.from({ length: 1200 }, (_, i) => {
  if (i === 100) return withRarePerformer(castScene("No Tag", ...women(1)));
  if (i === 300) return withRarePerformer(tagged(castScene("One Tag", ...women(1)), ...lettered(1)));
  if (i === 500) return tagged(castScene("Three Tags", ...women(1)), ...lettered(3));
  if (i === 900) return tagged(castScene("Five Tags", ...women(1)), ...lettered(5));
  if (i % 400 === 40) return withRarePerformer(tagged(castScene(`Two Tags, rare ${i}`, ...women(1)), "Usual", "Other"));
  return tagged(castScene(`Two Tags ${i}`, ...women(1)), "Usual", "Other");
});
const localByTags: LocalFiles = { scenes: [{ title: "Local Scene, no Tag", performers: ["Rare Performer"] }, { title: "Local Scene, one Tag", tags: ["A"] }] };
const TAGS = { 0: ["No Tag", "Local Scene, no Tag"], 1: ["One Tag", "Local Scene, one Tag"], 3: ["Three Tags"], 5: ["Five Tags"] };
const TAGS_RARE = { 0: ["No Tag", "Local Scene, no Tag"], 1: ["One Tag"], 2: ["Two Tags, rare 40", "Two Tags, rare 440", "Two Tags, rare 840"] };

// Asked beside a Studio every Scene is of: a Tag every Scene has would be one more of each Scene's.
describe("the number of Tags lists the same Scenes on every route (#141)", () => {
  for (const [name, tag_count, lists] of FEW) {
    it(name, async () => {
      await sameOnEveryRoute({ list: [], scenes: byTags, local: localByTags, every: "studio", filter: { tag_count }, want: titlesOf(TAGS, lists) });
    });
  }
  for (const [name, tag_count, lists] of MOST) {
    it(`${name}, beside a rare Performer`, async () => {
      await sameOnEveryRoute({
        list: [],
        scenes: byTags,
        local: localByTags,
        every: "studio",
        filter: { tag_count, performers: { modifier: "INCLUDES", value: [RARE_PERFORMER.performer.id] } },
        want: titlesOf(TAGS_RARE, lists),
      });
    });
  }
});

/** 1,200 Scenes with a date, a production date, a Studio, a Performer and a Tag, and among them a few missing one of these, or all. */
const sparse = Array.from({ length: 1200 }, (_, i) => {
  const s = tagged(castScene(`Complete ${i}`, ...women(1)), i % 400 === 40 ? "Rare" : "Usual");
  const whole: StashScene = { ...s, production_date: s.release_date, studio: { id: "st-usual", name: "Usual Studio", parent: null } } as StashScene;
  if (i === 100) return { ...whole, title: "No date", release_date: null, production_date: null };
  // A Scene never released is dated by its production date (`sceneToItem`).
  if (i === 200) return { ...whole, title: "Produced, not released", release_date: null };
  if (i === 300) return { ...whole, title: "No production date", production_date: null };
  if (i === 500) return { ...whole, title: "No Studio", studio: null };
  if (i === 700) return { ...whole, title: "No Performer", performers: [] };
  if (i === 800) return { ...whole, title: "No Tag", tags: [] };
  if (i === 900) return { ...whole, title: "Only a title", release_date: null, production_date: null, studio: null, performers: [], tags: [] };
  return whole;
});

describe("what a Scene is missing lists the same Scenes on every route (#141)", () => {
  for (const [what, want] of [
    ["date", ["No date", "Only a title"]],
    ["production_date", ["No date", "No production date", "Only a title"]],
    ["studio", ["No Studio", "Only a title"]],
    ["performers", ["No Performer", "Only a title"]],
  ] as [string, string[]][]) {
    it(`no ${what.replace("_", " ")}${what === "date" ? ": not a Scene dated by its production date" : ""}`, async () => {
      await sameOnEveryRoute({ list: [], scenes: sparse, filter: { is_missing: what }, want });
    });
  }

  it("no tags, beside a Studio every Scene is of", async () => {
    await sameOnEveryRoute({ list: [], scenes: sparse, every: "studio", filter: { is_missing: "tags" }, want: ["No Tag", "Only a title"] });
  });

  for (const what of ["galleries", "group", "groups"]) {
    it(`no ${what}, as every Scene is: all of a rare Tag's Scenes`, async () => {
      await sameOnEveryRoute({ list: [], scenes: sparse, filter: { is_missing: what, tags: { modifier: "INCLUDES", value: ["t-Rare"] } }, want: ["Complete 40", "Complete 440", "Complete 840"] });
    });
  }
});

/** 1,200 Scenes with StashDB ids: six have the Tag "Rare", and every tenth has "Tenth" (120: a list by it is walked when the threshold is 100). */
const tenths = Array.from({ length: 1200 }, (_, i) => ({
  ...(i % 200 === 51 ? tagged(castScene(`Rare ${i}`, ["FEMALE", 44]), "Rare") : i % 10 === 0 ? tagged(castScene(`Tenth ${i}`, ["FEMALE", 44]), "Tenth") : castScene(`Usual ${i}`, ["FEMALE", 44])),
  id: `00000000-0000-4000-9000-${String(i).padStart(12, "0")}`,
}));
const tenthId = (title: string) => tenths.find((s) => s.title === title)!.id;
/** Beside them: three Local Scenes, one with each Tag; and three StashDB Scenes with a Local file. */
const A_LOCAL_MD5 = "a".repeat(32);
/** The id of the Local Scene with no Tag. */
const A_LOCAL_ID = `local-${A_LOCAL_MD5}`;
const LOCAL: LocalFiles = { scenes: [{ title: "Local Scene, rare", tags: ["Rare"] }, { title: "Local Scene, tenth", tags: ["Tenth"] }, { title: "Local Scene", md5: A_LOCAL_MD5 }], matched: ["Rare 251", "Tenth 100", "Usual 7"] };
const LOCAL_SCENES = ["Local Scene, rare", "Local Scene, tenth", "Local Scene"];
const RARE = [51, 251, 451, 651, 851, 1051].map((i) => `Rare ${i}`);
const TENTH = Array.from({ length: 120 }, (_, k) => `Tenth ${k * 10}`);
const TENTH_OR_LOCAL = new Set([...TENTH, "Local Scene, tenth"]);
const rareTag = { tags: { modifier: "INCLUDES", value: ["t-Rare"] } };
const tenthTag = { tags: { modifier: "INCLUDES", value: ["t-Tenth"] } };
const OTHER_BOX = "https://other.box/graphql";

/** The StashDB id criteria that list the Local Scenes, those that leave them out, and those every Scene passes. */
const NO_ID: [string, Record<string, unknown>][] = [
  ["the StashDB id is empty", { stash_id_endpoint: { modifier: "IS_NULL" } }],
  ["StashDB's own id is empty", { stash_id_endpoint: { endpoint: STASHDB_URL, modifier: "IS_NULL" } }],
  ["the StashDB id is not any id", { stash_id_endpoint: { stash_id: "", modifier: "NOT_EQUALS" } }],
  ["missing its StashDB id", { is_missing: "stash_id" }],
  ["the number of StashDB ids is 0", { stash_id_count: { value: 0, modifier: "EQUALS" } }],
  ["the number of StashDB ids is less than 1", { stash_id_count: { value: 1, modifier: "LESS_THAN" } }],
  ["the number of StashDB ids is not 1", { stash_id_count: { value: 1, modifier: "NOT_EQUALS" } }],
  ["the number of StashDB ids is between 0 and 0", { stash_id_count: { value: 0, value2: 0, modifier: "BETWEEN" } }],
  ["the number of StashDB ids is not between 1 and 5", { stash_id_count: { value: 1, value2: 5, modifier: "NOT_BETWEEN" } }],
];
const AN_ID: [string, Record<string, unknown>][] = [
  ["the StashDB id is set", { stash_id_endpoint: { modifier: "NOT_NULL" } }],
  ["StashDB's own id is set", { stash_id_endpoint: { endpoint: STASHDB_URL, modifier: "NOT_NULL" } }],
  ["the StashDB id is any id", { stash_id_endpoint: { stash_id: null, modifier: "EQUALS" } }],
  ["the number of StashDB ids is 1", { stash_id_count: { value: 1, modifier: "EQUALS" } }],
  ["the number of StashDB ids is greater than 0", { stash_id_count: { value: 0, modifier: "GREATER_THAN" } }],
  ["the number of StashDB ids is not 0", { stash_id_count: { value: 0, modifier: "NOT_EQUALS" } }],
  ["the number of StashDB ids is between 1 and 3", { stash_id_count: { value: 1, value2: 3, modifier: "BETWEEN" } }],
  ["the number of StashDB ids is not between 0 and 0", { stash_id_count: { value: 0, value2: 0, modifier: "NOT_BETWEEN" } }],
];
const EVERY_SCENE: [string, Record<string, unknown>][] = [
  ["the StashDB id is not a Local Scene's own id", { stash_id_endpoint: { stash_id: A_LOCAL_ID, modifier: "NOT_EQUALS" } }],
  ["another box's id is empty", { stash_id_endpoint: { endpoint: OTHER_BOX, modifier: "IS_NULL" } }],
  ["another box's id is not this one", { stash_id_endpoint: { endpoint: OTHER_BOX, stash_id: tenthId("Rare 251"), modifier: "NOT_EQUALS" } }],
  ["the number of StashDB ids is between 0 and 1", { stash_id_count: { value: 0, value2: 1, modifier: "BETWEEN" } }],
  ["the number of StashDB ids is less than 2", { stash_id_count: { value: 2, modifier: "LESS_THAN" } }],
  ["the number of StashDB ids is set", { stash_id_count: { value: 0, modifier: "NOT_NULL" } }],
];

describe("a Scene's StashDB id, one or none, lists the same Scenes on every route (#141)", () => {
  for (const [name, filter] of NO_ID) {
    it(`${name}: the Local Scenes`, async () => {
      await sameOnEveryRoute({ list: [], scenes: tenths, local: LOCAL, filter, want: LOCAL_SCENES });
    });
  }

  for (const [name, filter] of AN_ID) {
    it(`${name}: a rare Tag's Scenes but its Local Scene`, async () => {
      await sameOnEveryRoute({ list: [], scenes: tenths, local: LOCAL, filter: { ...filter, ...rareTag }, want: RARE });
    });
  }

  for (const [name, filter] of EVERY_SCENE) {
    it(`${name}, as every Scene's: all of a rare Tag's Scenes`, async () => {
      await sameOnEveryRoute({ list: [], scenes: tenths, local: LOCAL, filter: { ...filter, ...rareTag }, want: [...RARE, "Local Scene, rare"] });
    });
  }

  it("the StashDB id is this one: that Scene", async () => {
    await sameOnEveryRoute({ list: [], scenes: tenths, local: LOCAL, filter: { stash_id_endpoint: { stash_id: tenthId("Rare 251"), modifier: "EQUALS" } }, want: ["Rare 251"] });
  });

  it("the StashDB id is this one, of a rare Tag's Scenes: that Scene", async () => {
    await sameOnEveryRoute({ list: [], scenes: tenths, local: LOCAL, filter: { stash_id_endpoint: { stash_id: tenthId("Rare 251"), modifier: "EQUALS" }, ...rareTag }, want: ["Rare 251"] });
  });

  it("the StashDB id is not this one: a rare Tag's other Scenes, its Local Scene among them", async () => {
    await sameOnEveryRoute({
      list: [],
      scenes: tenths,
      local: LOCAL,
      filter: { stash_id_endpoint: { stash_id: tenthId("Rare 251"), modifier: "NOT_EQUALS" }, ...rareTag },
      want: [...RARE.filter((t) => t !== "Rare 251"), "Local Scene, rare"],
    });
  });
});

// Beside a Tag of many Scenes the add-on walks the library and leaves the Scenes out itself
// (`matcher`): too many Scenes for one page, so every page is read, on both routes.
describe("a StashDB id filter beside a Tag of many Scenes lists the same Scenes walked as from Ether (#141)", () => {
  const oldestFirst = { sort: "date", direction: "ASC" };
  for (const [name, filter] of AN_ID) {
    it(`${name}: the Tag's Scenes but its Local Scene`, async () => {
      const order = await sameOrderWalked({ list: [], scenes: tenths, local: LOCAL, filter: { ...filter, ...tenthTag }, sort: oldestFirst, perPage: 40 });
      assert.deepEqual([...order].sort(), [...TENTH].sort());
    });
  }

  it("the StashDB id is not this one: the Tag's other Scenes, its Local Scene among them", async () => {
    const order = await sameOrderWalked({ list: [], scenes: tenths, local: LOCAL, filter: { stash_id_endpoint: { stash_id: tenthId("Tenth 100"), modifier: "NOT_EQUALS" }, ...tenthTag }, sort: oldestFirst, perPage: 40 });
    assert.deepEqual([...order].sort(), [...TENTH.filter((t) => t !== "Tenth 100"), "Local Scene, tenth"].sort());
  });

  it("what every Scene passes: all the Tag's Scenes", async () => {
    for (const [, filter] of EVERY_SCENE) {
      const order = await sameOrderWalked({ list: [], scenes: tenths, local: LOCAL, filter: { ...filter, ...tenthTag }, sort: oldestFirst, perPage: 40 });
      assert.deepEqual([...order].sort(), [...TENTH, "Local Scene, tenth"].sort(), JSON.stringify(filter));
    }
  });

  it("in a random order too: no Local Scene, and not the Scene left out", async () => {
    for (const [filter, never] of [
      [{ stash_id_endpoint: { modifier: "NOT_NULL" } }, "Local Scene, tenth"],
      [{ stash_id_count: { value: 1, modifier: "EQUALS" } }, "Local Scene, tenth"],
      [{ stash_id_endpoint: { stash_id: tenthId("Tenth 100"), modifier: "NOT_EQUALS" } }, "Tenth 100"],
    ] as [Record<string, unknown>, string][]) {
      for (const sort of ["random_1", "random_7"]) {
        forgetCounts();
        walkFromForTest(100);
        const { find, asked } = await sceneLibrary([], tenths, undefined, LOCAL);
        const got = await find({ ...filter, ...tenthTag }, { sort, per_page: 40 });
        walkFromForTest(undefined);
        assert.ok(asked().some((b) => b.cursor && !b.facets && !b.excludeFacets), "read at random dates");
        assert.equal(got.titles.length, 40, JSON.stringify({ filter, sort }));
        assert.deepEqual(got.titles.filter((t) => t === never || !TENTH_OR_LOCAL.has(t)), [], JSON.stringify({ filter, sort }));
        // A walked list's count is the Scene counts' estimate (`walkCount`), which hold no Local
        // Scenes apart: the Tag's own 121, one over while its Local Scene is left out.
        assert.ok(got.count === 120 || got.count === 121, `${got.count} ${JSON.stringify({ filter, sort })}`);
      }
    }
  });
});

// A list by `localFile` or `localScene` "yes" is Ether's whatever is beside it: the Scene counts
// hold neither field, so such a list has no estimate to be walked on.
describe("the Matched files Group lists the same Scenes on every route (#123)", () => {
  it("the StashDB Scenes with a Local file, and no Local Scene", async () => {
    await sameOnEveryRoute({ list: [], scenes: tenths, local: LOCAL, filter: { local_matched: true }, want: ["Rare 251", "Tenth 100", "Usual 7"] });
  });

  it("those of a rare Tag", async () => {
    await sameOnEveryRoute({ list: [], scenes: tenths, local: LOCAL, filter: { local_matched: true, ...rareTag }, want: ["Rare 251"] });
  });

  it("those of a Tag of many Scenes", async () => {
    await sameOnEveryRoute({ list: [], scenes: tenths, local: LOCAL, filter: { local_matched: true, ...tenthTag }, want: ["Tenth 100"] });
  });
});

describe("a filter of #141 that no Scene can pass lists nothing, in every order", () => {
  for (const [name, filter] of [
    ["fewer than no Performers", { performer_count: { value: 0, modifier: "LESS_THAN" } }],
    ["the number of Tags is empty", { tag_count: { value: 0, modifier: "IS_NULL" } }],
    ["the StashDB id is a Local Scene's own id, which is no StashDB id", { stash_id_endpoint: { stash_id: A_LOCAL_ID, modifier: "EQUALS" } }],
    ["another box's id is set", { stash_id_endpoint: { endpoint: OTHER_BOX, modifier: "NOT_NULL" } }],
    ["another box's id is this one", { stash_id_endpoint: { endpoint: OTHER_BOX, stash_id: tenthId("Rare 251"), modifier: "EQUALS" } }],
    ["more than one StashDB id", { stash_id_count: { value: 1, modifier: "GREATER_THAN" } }],
    ["the number of StashDB ids is empty", { stash_id_count: { value: 0, modifier: "IS_NULL" } }],
  ] as [string, Record<string, unknown>][]) {
    it(name, async () => {
      forgetCounts();
      const { find } = await sceneLibrary([], tenths, undefined, LOCAL);
      for (const order of [{}, { sort: "date", direction: "ASC" }, { sort: "random_1" }, { sort: "performer_count", direction: "DESC" }]) {
        assert.deepEqual(await find(filter, order), { count: 0, titles: [] }, JSON.stringify(order));
      }
    });
  }
});
