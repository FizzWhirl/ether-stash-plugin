// One model of Ether's browse on an item (#159).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { etherShape, forEther, matcher, queryMatches } from "../src/stash/browse-match.ts";

const item = { title: "Red Door", year: 2024, fields: { tags: ["Kissing", "Outdoors"], studio: { name: "North" }, length: "300" } };

describe("one model of Ether's browse (#159)", () => {
  it("ANDs any, all, none, groups and empty, as Ether does", () => {
    assert.ok(matcher({ facets: { tags: ["Kissing", "Pool"] } })(item));
    assert.ok(!matcher({ allFacets: { tags: ["Kissing", "Pool"] } })(item));
    assert.ok(!matcher({ excludeFacets: { tags: ["Outdoors"] } })(item));
    assert.ok(matcher({ anyGroups: { tags: [["Pool", "Outdoors"], ["Kissing"]] } })(item));
    assert.ok(!matcher({ anyOf: [[{ field: "tags", values: ["Pool"] }, { field: "studio", values: ["South"] }]] })(item));
    assert.ok(matcher({ empty: { performers: true, tags: false } })(item));
    assert.ok(matcher({ facets: { length: ["200..400"], year: ["2024"] } })(item));
  });
  it("ignores blank values and empty groups", () => {
    assert.ok(matcher({ facets: { tags: [" "] }, anyGroups: { tags: [[]] }, anyOf: [[]] })(item));
  });
  it("tests the same query Ether is sent", () => {
    const q = { anyGroups: { tags: [["Kissing"]] }, anyOf: [[{ field: "studio", values: ["North"] }]] };
    assert.deepEqual(etherShape(q).anyGroups, [{ field: "tags", values: ["Kissing"] }, { any: [{ field: "studio", values: ["North"] }] }]);
    assert.deepEqual(forEther(q), etherShape(q));
  });
  it("reads the text too", () => {
    assert.ok(queryMatches({ query: "red nor" }, item));
    assert.ok(!queryMatches({ query: "red", excludeQuery: "door" }, item));
  });
});
