// The owner's browse probe (`status/browse-probe.ts`): one browse, timed, through the Stash adapter.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { stashRoute } from "../src/stash/routes.ts";
import { BROWSE_PROBE_PATH } from "../src/status/browse-probe.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const item = (id: string, index: number) => ({ id, level: "scene", title: `Scene ${id}`, released: 1_700_000_000, index, fields: { studio: "A", tagCount: index } });
const ask = async (host: MemoryHost, body: unknown) => JSON.parse((await stashRoute(host, { method: "POST", path: BROWSE_PROBE_PATH, body: JSON.stringify(body) })).body as string);

describe("the browse probe", () => {
  it("runs the browse it is given and answers its time, rows and the fields asked for", async () => {
    const host = new MemoryHost();
    (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: etherBrowse([item("a", 1), item("b", 2), item("c", 3)]).browse };
    const got = await ask(host, { query: { facets: { studio: ["A"] }, limit: 2 }, show: ["tagCount"] });
    assert.equal(typeof got.ms, "number");
    assert.equal(got.rows, 2);
    assert.equal(got.more, true);
    assert.deepEqual(Object.keys(got.first[0]), ["id", "title", "released", "index", "tagCount"]);
  });

  it("says what Ether refused, with the time it took", async () => {
    const host = new MemoryHost();
    (host as unknown as { kinds: unknown }).kinds = {
      browse: () => {
        throw new Error("validation: unknown field nope");
      },
    };
    const got = await ask(host, { query: { facets: { nope: ["x"] } } });
    assert.match(got.error, /unknown field nope/);
    assert.equal(got.rows, undefined);
  });
});
