// A Studio's and a Tag's other names, and every link of a Studio, as StashDB has them: StashFlow
// v1.46.0 shows them on the Studio and Tag pages (`aliases`, `urls`; #59).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { HostFetchRequest } from "../src/host.ts";
import { toStashStudio, toStashTag } from "../src/stash/directory.ts";
import { createStashDB, type StashStudio, type StashTag } from "../src/stashdb/client.ts";

const studio: StashStudio = {
  id: "st", name: "Studio", aliases: ["Studio Two", "S2"], urls: [{ url: "https://a.example" }, { url: "https://b.example" }],
  images: [], parent: null, performers: { count: 0 },
};
const tag: StashTag = { id: "t", name: "Tag", description: null, aliases: ["Other name"] };

describe("Studio and Tag names", () => {
  it("answers a Studio's aliases and every link, the first still as `url`", () => {
    const s = toStashStudio(studio, 1);
    assert.deepEqual(s.aliases, ["Studio Two", "S2"]);
    assert.deepEqual(s.urls, ["https://a.example", "https://b.example"]);
    assert.equal(s.url, "https://a.example");
  });

  it("answers a Tag's aliases", () => {
    assert.deepEqual(toStashTag(tag, 1).aliases, ["Other name"]);
  });

  it("answers none, not null, when StashDB gave none (Stash's `[String!]!`)", () => {
    const { aliases: _s, ...bareStudio } = studio;
    const { aliases: _t, ...bareTag } = tag;
    assert.deepEqual(toStashStudio(bareStudio, 1).aliases, []);
    assert.deepEqual(toStashTag(bareTag, 1).aliases, []);
  });

  it("asks StashDB for them on every Studio and Tag query", async () => {
    const queries: string[] = [];
    const fetch = (request: HostFetchRequest) => {
      const { query } = JSON.parse(request.body ?? "{}");
      queries.push(query);
      const data = /queryStudios/.test(query) ? { queryStudios: { count: 0, studios: [] } }
        : /queryTags/.test(query) ? { queryTags: { count: 0, tags: [] } }
        : /findStudio/.test(query) ? { findStudio: null } : { findTag: null };
      return { status: 200, headers: {}, body: JSON.stringify({ data }) };
    };
    const db = createStashDB({ fetch, apiKey: "k" });
    const input = { page: 1, per_page: 1, sort: "NAME", direction: "ASC" } as never;
    await db.studios(input);
    await db.tags(input);
    await db.studio("5b0c2b1e-0000-4000-8000-000000000001");
    await db.tag("5b0c2b1e-0000-4000-8000-000000000002");
    assert.equal(queries.length, 4);
    for (const q of queries) assert.match(q, /\baliases\b/, q);
  });
});
