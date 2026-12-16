// A request's arguments read under Stash's own names (`src/stash/arguments.ts`): a variable is one
// the client sent, never something every object has (#207: `$__proto__` handed the filter code the
// object all objects inherit from, `$constructor` a function).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { withArguments } from "../src/stash/arguments.ts";

const find = (filter: string, sceneFilter: string) => `query Q { findScenes(filter: $${filter}, scene_filter: $${sceneFilter}) { count } }`;

describe("a request's arguments", () => {
  it("are read by the root field's own names, whatever the client called its variables", () => {
    const vars = { f: { q: "beach" }, s: { organized: true } };
    assert.deepEqual(withArguments(find("f", "s"), "Q", vars), { ...vars, filter: { q: "beach" }, scene_filter: { organized: true } });
  });

  it("take a variable the client did not send as not given: $__proto__, $constructor, $toString", () => {
    for (const name of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      const read = withArguments(find(name, "s"), "Q", { s: { organized: true } });
      assert.deepEqual(Object.keys(read), ["s", "scene_filter"], `$${name}`);
      assert.equal(Object.hasOwn(read, "filter"), false, `$${name}`);
    }
    const inline = withArguments("query Q { findScenes(filter: {q: $constructor, tags: [$__proto__]}) { count } }", "Q", {});
    assert.deepEqual(inline.filter, { q: null, tags: [null] });
  });

  it("still read a variable the client did send under such a name", () => {
    const vars = JSON.parse('{"__proto__": {"q": "beach"}, "constructor": {"organized": true}}') as Record<string, unknown>;
    const read = withArguments(find("__proto__", "constructor"), "Q", vars);
    assert.deepEqual(read.filter, { q: "beach" });
    assert.deepEqual(read.scene_filter, { organized: true });
  });
});
