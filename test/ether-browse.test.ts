// The shared browse double answers a field sort as Ether v0.3.28 does (ether#948,
// `pluginitems/browse_field_sort.go`, `plugins/host_kinds.go`, 9e06f652a).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";

const scene = (id: string, title: string, tagCount?: number): KindItemInput => ({
  id,
  level: "scene",
  title,
  released: 1_700_000_000,
  fields: { studio: "A", ...(tagCount === undefined ? {} : { tagCount }) },
});

// Two ties at 3, a stored 0, and two with no value (Local Scenes), titled out of id order.
const library = [scene("a", "Zed", 3), scene("b", "Mid", 0), scene("c", "Alpha", 3), scene("d", "Local two"), scene("e", "Top", 9), scene("f", "Local one")];

/** Every id a sort lists, a page of two at a time through `nextCursor`. */
function paged(q: KindBrowseQuery, items = library): string[] {
  const ether = etherBrowse(items);
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const page = ether.browse("scene", { ...q, limit: 2, ...(cursor ? { cursor } : {}) });
    ids.push(...page.items.map((i) => i.id));
    cursor = page.nextCursor;
  } while (cursor);
  return ids;
}

describe("a field sort in the browse double", () => {
  it("lists ascending by default: a stored 0 as a number, ties by ref, valueless last by title", () => {
    assert.deepEqual(paged({ sort: "field:tagCount" }), ["b", "a", "c", "e", "f", "d"]);
  });

  it("lists descending with `:desc` or `desc: true`, ties by ref the same way, valueless still last", () => {
    assert.deepEqual(paged({ sort: "field:tagCount:desc" }), ["e", "c", "a", "b", "f", "d"]);
    assert.deepEqual(paged({ sort: "field:tagCount", desc: true }), ["e", "c", "a", "b", "f", "d"]);
  });

  it("takes an explicit suffix over `desc`", () => {
    assert.deepEqual(paged({ sort: "field:tagCount:asc", desc: true }), ["b", "a", "c", "e", "f", "d"]);
  });

  it("keeps the browse's filters, and `empty: false` lists only the Scenes with a value", () => {
    assert.deepEqual(paged({ sort: "field:tagCount:desc", empty: { tagCount: false } }), ["e", "c", "a", "b"]);
  });

  it("refuses a field sort the kind does not declare, with Ether's validation message", () => {
    assert.throws(() => etherBrowse(library).browse("scene", { sort: "field:lengthMinutes" }), /must name a field sort declared in browse\.sorts/);
    assert.throws(() => etherBrowse(library).browse("scene", { sort: "field:nothing:desc" }), /must name a field sort declared in browse\.sorts/);
  });

  it("refuses a cursor written for the other direction", () => {
    const ether = etherBrowse(library);
    const { nextCursor } = ether.browse("scene", { sort: "field:tagCount", limit: 2 });
    assert.throws(() => ether.browse("scene", { sort: "field:tagCount:desc", limit: 2, cursor: nextCursor! }), /invalid cursor for sort/);
  });

  it("lists the valueless by Ether's sort title: articles dropped, accents folded, numbers in number order", () => {
    // `core.TitleSortKey` (9e06f652a): "émilie", "scene 0000000002", "scene 0000000010", "zebra".
    const titled = [scene("p", "The Zebra"), scene("q", "Scene 10"), scene("r", "Émilie"), scene("s", "Scene 2"), scene("t", "Mid", 1)];
    assert.deepEqual(paged({ sort: "field:tagCount" }, titled), ["t", "r", "s", "q", "p"]);
    assert.deepEqual(paged({ sort: "field:tagCount:desc" }, titled), ["t", "r", "s", "q", "p"]);
  });
});
