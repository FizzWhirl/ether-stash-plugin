// The browse double's own statement of Ether's facet rule (`src/testing/ether-facets.ts`, #205):
// each expectation is Ether's source read by hand (the functions the module's header names, at
// v0.4.1), and none is the add-on's model of the same rule (`src/stash/browse-match.ts`), which the
// last suite sets beside it.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { KindItemInput } from "../src/host.ts";
import { facetTest } from "../src/stash/browse-match.ts";
import type { EtherFacets } from "../src/testing/ether-facets.ts";
import { facetFilter } from "../src/testing/memory-host.ts";

const values = (item: KindItemInput, field: string): string[] => {
  if (field === "released") return item.released ? [String(item.released)] : [];
  if (field === "year") return item.year ? [String(item.year)] : [];
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? (x as { name: string }).name : String(x)));
};

const day = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / 1000;
const item = (id: string, fields: Record<string, unknown>, extra: Partial<KindItemInput> = {}) => ({ id, title: id, fields, ...extra }) as KindItemInput;

/** Four Scenes: one with everything, one with nothing, one whose numbers are all 0, one of 1969 written in lower case. */
const ITEMS = [
  item(
    "full",
    { performers: [{ id: "p1", name: "Riley Reid" }], tags: ["Anal", "18"], studio: "Brazzers", performerCount: 1, tagCount: 2, production: day(2024, 6, 1), guessed: ["1..3"] },
    { released: day(2024, 6, 1), year: 2024 },
  ),
  item("bare", { studio: "", tags: [] }),
  item("zeros", { performerCount: 0, tagCount: 0, production: 0, studio: "5" }, { released: 0, year: 0 }),
  item("old", { tagCount: 7, studio: "brazzers", performers: [{ id: "p2", name: "riley  reid" }] }, { released: -86400, year: 1969 }),
];
const listed = (q: EtherFacets) => ITEMS.filter(facetFilter(q, values)).map((i) => i.id);
const EVERY = ["full", "bare", "zeros", "old"];

describe("the browse double reads a facet as Ether does, by the field's declared type (#205)", () => {
  it("a text field by its text, to the letter: no other case, and a value written like a range is text too", () => {
    assert.deepEqual(listed({ facets: { studio: ["Brazzers"] } }), ["full"]);
    assert.deepEqual(listed({ facets: { studio: ["brazzers", "BRAZZERS"] } }), ["old"]);
    assert.deepEqual(listed({ facets: { studio: [" Brazzers ", ""] } }), ["full"], "a value is trimmed, a blank one dropped");
    assert.deepEqual(listed({ facets: { studio: ["1..9"] } }), [], "the Studio named 5 is in no range");
    assert.deepEqual(listed({ facets: { tags: ["10..20"] } }), [], "nor the Tag named 18");
    assert.deepEqual(listed({ facets: { guessed: ["1..3"] } }), ["full"], "the text 1..3 itself");
    assert.deepEqual(listed({ facets: { tags: ["18", "Nothing"] } }), ["full"], "any of a field's values");
  });

  it("a number field by a range, in each way Ether writes one, a stored 0 being a number like any other", () => {
    const counts: [string, string[]][] = [
      ["0..0", ["zeros"]],
      ["..3", ["full", "zeros"]],
      ["2..", ["full", "old"]],
      ["2..7", ["full", "old"]],
      [">2", ["old"]],
      [">=2", ["full", "old"]],
      ["<2", ["zeros"]],
      ["<=2", ["full", "zeros"]],
      [">2..", ["old"]],
      ["..<7", ["full", "zeros"]],
      [">0..<7", ["full"]],
      [" 1 .. 3 ", ["full"]],
      ["-5..-1", []],
    ];
    for (const [range, want] of counts) assert.deepEqual(listed({ facets: { tagCount: [range] } }), want, range);
  });

  it("a number field by a whole number however it is written, and by nothing else", () => {
    for (const two of ["2", "+2", "02"]) assert.deepEqual(listed({ facets: { tagCount: [two] } }), ["full"], two);
    assert.deepEqual(listed({ facets: { tagCount: ["0"] } }), ["zeros"]);
    assert.deepEqual(listed({ facets: { tagCount: ["0", "7"] } }), ["zeros", "old"]);
    for (const unread of ["many", "2.0", "5..3", "3..<3", "..", "1..x"]) {
      assert.deepEqual(listed({ facets: { tagCount: [unread] } }), [], `${unread} alone lists nothing`);
      assert.deepEqual(listed({ facets: { tagCount: [unread, "7"] } }), ["old"], `${unread} beside a number is passed over`);
      assert.deepEqual(listed({ excludeFacets: { tagCount: [unread] } }), EVERY, `${unread} alone leaves nothing out`);
    }
  });

  it("a date field by a year too, which a date of 0 is never in", () => {
    assert.deepEqual(listed({ facets: { production: ["2024"] } }), ["full"]);
    assert.deepEqual(listed({ facets: { production: ["1970"] } }), [], "the date 0 is 1 January 1970 and in no year");
    assert.deepEqual(listed({ facets: { production: ["0..0"] } }), ["zeros"], "but in a range that holds 0");
    assert.deepEqual(listed({ facets: { production: [`${day(2024, 1, 1)}..${day(2024, 12, 31)}`] } }), ["full"]);
    assert.deepEqual(listed({ facets: { tagCount: ["2024"] } }), [], "a year is a plain number on a field that is no date");
  });

  it("a people field by the person, whatever the name's case and spacing", () => {
    for (const name of ["Riley Reid", "riley reid", "RILEY   REID", " Riley\tReid "]) assert.deepEqual(listed({ facets: { performers: [name] } }), ["full", "old"], name);
    assert.deepEqual(listed({ facets: { performers: ["Riley"] } }), [], "not by a part of the name");
    assert.deepEqual(listed({ excludeFacets: { performers: ["riley reid"] } }), ["bare", "zeros"]);
  });

  it("the item's own date and year as numbers, an item without one being in no range", () => {
    assert.deepEqual(listed({ facets: { released: ["..0"] } }), ["old"], "a date before 1970, and no item without a date");
    assert.deepEqual(listed({ facets: { released: ["0..0"] } }), []);
    assert.deepEqual(listed({ facets: { released: ["0"] } }), ["bare", "zeros"], "only the plain 0 finds the items without one");
    assert.deepEqual(listed({ excludeFacets: { released: ["..0"] } }), ["full", "bare", "zeros"]);
    assert.deepEqual(listed({ facets: { released: ["2024"] } }), ["full"], "a year");
    assert.deepEqual(listed({ facets: { released: ["1.."] } }), ["full"]);
    assert.deepEqual(listed({ facets: { year: ["..2000"] } }), ["old"]);
    assert.deepEqual(listed({ facets: { year: ["2024", "1969"] } }), ["full", "old"]);
    assert.deepEqual(listed({ facets: { year: ["0"] } }), ["bare", "zeros"]);
    assert.deepEqual(listed({ facets: { year: ["soon"] } }), []);
  });

  it("allFacets by every value, and two values of a field that holds one by nothing", () => {
    assert.deepEqual(listed({ allFacets: { tags: ["Anal", "18"] } }), ["full"]);
    assert.deepEqual(listed({ allFacets: { tags: ["Anal", "19"] } }), []);
    assert.deepEqual(listed({ allFacets: { studio: ["Brazzers", "brazzers"] } }), []);
    assert.deepEqual(listed({ allFacets: { studio: ["Brazzers", " Brazzers"] } }), ["full"], "the same value twice is one");
    assert.deepEqual(listed({ allFacets: { tagCount: ["..3", "2.."] } }), ["full"]);
  });

  it("an any-of group of one field, across fields, and both written in one group", () => {
    assert.deepEqual(listed({ facets: { tagCount: ["..7"] }, anyGroups: [{ field: "studio", values: ["Brazzers", "5"] }] }), ["full", "zeros"]);
    assert.deepEqual(listed({ anyGroups: [{ any: [{ field: "studio", values: ["5"] }, { field: "tagCount", values: ["7"] }] }] }), ["zeros", "old"]);
    assert.deepEqual(listed({ anyGroups: [{ field: "studio", values: ["Brazzers"], any: [{ field: "tagCount", values: ["7"] }] }] }), ["full", "old"]);
    assert.deepEqual(listed({ anyGroups: [{ any: [{ field: "tagCount", values: ["many"] }, { field: "studio", values: ["5"] }] }] }), ["zeros"], "an alternative nothing reads is passed over");
    assert.deepEqual(listed({ anyGroups: [{ any: [{ field: "tagCount", values: ["many"] }, { field: "production", values: ["soon"] }] }] }), [], "unless none is left");
    assert.deepEqual(listed({ anyGroups: [{ field: "studio", values: [] }, { any: [] }] }), EVERY, "a group that asks nothing is no group");
  });

  it("empty: a text field's blank text is no value, a stored 0 is one, an item's date or year of 0 is none", () => {
    assert.deepEqual(listed({ empty: { studio: true } }), ["bare"]);
    assert.deepEqual(listed({ empty: { studio: false } }), ["full", "zeros", "old"]);
    assert.deepEqual(listed({ empty: { tagCount: true } }), ["bare"]);
    assert.deepEqual(listed({ empty: { production: false } }), ["full", "zeros"]);
    assert.deepEqual(listed({ empty: { performers: true } }), ["bare", "zeros"]);
    assert.deepEqual(listed({ empty: { released: true } }), ["bare", "zeros"]);
    assert.deepEqual(listed({ empty: { year: false } }), ["full", "old"]);
    assert.throws(() => listed({ empty: { nosuch: true } }), /unknown browse field "nosuch"/);
  });

  it("a field the kind does not declare holds nothing, and a declared one is asked whether indexed or not", () => {
    assert.deepEqual(listed({ facets: { nosuch: ["x"] } }), []);
    assert.deepEqual(listed({ facets: { nosuch: ["1..2"] } }), []);
    assert.deepEqual(listed({ excludeFacets: { nosuch: ["x"] } }), EVERY);
    // `aliases` (a Performer's) and `featured` are declared without `indexed`.
    const performer = item("p", { aliases: ["RR"], featured: [{ id: "p1", name: "Riley Reid" }] });
    assert.equal(facetFilter({ facets: { aliases: ["RR"] } }, values)(performer), true);
    assert.equal(facetFilter({ facets: { featured: ["riley reid"] } }, values)(performer), true);
  });

  it("fails past Ether's bounds: 256 values and 32 groups a browse", () => {
    const names = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `Tag ${from + i}`);
    assert.deepEqual(listed({ facets: { tags: names(200) }, excludeFacets: { tags: names(56, 200) } }), []);
    assert.throws(() => listed({ facets: { tags: names(200) }, excludeFacets: { tags: names(57, 200) } }), /facet values exceed 256 per query/);
    assert.throws(() => listed({ facets: { tags: names(200) }, anyGroups: [{ any: [{ field: "tags", values: names(57, 200) }] }] }), /facet values exceed 256 per query/);
    const groups = (n: number) => Array.from({ length: n }, () => ({ field: "tags", values: ["Anal"] }));
    assert.deepEqual(listed({ anyGroups: groups(32) }), ["full"]);
    assert.throws(() => listed({ anyGroups: groups(33) }), /anyGroups exceed 32 per query/);
  });

  it("refuses what it does not model, so no test passes on a guess", () => {
    const unmodelled: EtherFacets[] = [{ facets: { rating: ["5"] } }, { facets: { decade: ["1990s"] } }, { facets: { "production-decade": ["1990s"] } }, { facets: { released: ["1.5.."] } }, { facets: { performers: ["4000000000001"] } }, { empty: { summary: true } }];
    for (const q of unmodelled) {
      assert.throws(() => listed(q), /does not model/, JSON.stringify(q));
    }
  });
});

// A finding of #205, kept where a change to either side shows: the add-on's model, which reads the
// lists it walks itself, and Ether disagree on these. The add-on writes no number or text facet in
// these forms. A Performer by name it does ask (a search's words that name one; StashFlow's own
// criteria go by id), and there a list it walks leaves out a namesake written in another case,
// whom Ether lists as the same person.
describe("the add-on's own model of a browse reads these otherwise than Ether (#205)", () => {
  const ours = (q: EtherFacets) => ITEMS.filter(facetTest(q as Parameters<typeof facetTest>[0], values)).map((i) => i.id);
  const differs: [string, EtherFacets, { ether: string[]; addOn: string[] }][] = [
    ["a Performer's name in another case or spacing", { facets: { performers: ["Riley Reid"] } }, { ether: ["full", "old"], addOn: ["full"] }],
    ["a range asked of a text field", { facets: { tags: ["10..20"] } }, { ether: [], addOn: ["full"] }],
    ["a text that is written like a range", { facets: { guessed: ["1..3"] } }, { ether: ["full"], addOn: [] }],
    ["a range written with < or >", { facets: { tagCount: [">=2"] } }, { ether: ["full", "old"], addOn: [] }],
    ["a whole number written another way", { facets: { tagCount: ["02"] } }, { ether: ["full"], addOn: [] }],
    ["a year asked of a date", { facets: { released: ["2024"] } }, { ether: ["full"], addOn: [] }],
    ["the plain 0 asked of an item's date", { facets: { released: ["0"] } }, { ether: ["bare", "zeros"], addOn: [] }],
    ["a group written both ways at once", { anyGroups: [{ field: "studio", values: ["Brazzers"], any: [{ field: "tagCount", values: ["7"] }] }] }, { ether: ["full", "old"], addOn: ["old"] }],
  ];
  for (const [what, q, { ether, addOn }] of differs) {
    it(what, () => {
      assert.deepEqual(listed(q), ether, "as Ether lists it");
      assert.deepEqual(ours(q), addOn, "as the add-on's walk reads it");
    });
  }
});
