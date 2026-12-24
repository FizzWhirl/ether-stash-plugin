// Records kept for good (`src/kv-records.ts`): a read storage failed is never taken for an empty
// record, and a damaged one stops nobody for ever.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isKeyed, kvRecords } from "../src/kv-records.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const KEY = "test/record";
const counts = kvRecords<Record<string, number>>(isKeyed, () => ({}));

const holding = async (raw?: string) => {
  const { kv } = new MemoryHost();
  if (raw !== undefined) await kv.put(KEY, raw);
  return kv;
};

describe("a record kept for good", () => {
  it("absent reads as empty, and is written by the first change", async () => {
    const kv = await holding();
    assert.deepEqual(await counts.read(kv, KEY), {});
    await counts.change(kv, KEY, (had) => ({ ...had, a: 1 }));
    assert.equal(await kv.get(KEY), '{"a":1}');
  });

  it("a read storage failed throws, and a change after it writes nothing", async () => {
    const kv = await holding('{"a":1}');
    const get = kv.get.bind(kv);
    kv.get = () => { throw new Error("storage busy"); };
    await assert.rejects(async () => counts.read(kv, KEY), /storage busy/);
    await assert.rejects(counts.change(kv, KEY, (had) => ({ ...had, b: 2 })), /storage busy/);
    kv.get = get;
    assert.equal(await kv.get(KEY), '{"a":1}');
  });

  for (const [what, raw] of [["not JSON", '{"a":'], ["of another shape", "[1,2]"], ["null", "null"]] as const) {
    it(`damaged (${what}) reads as empty, told apart from absent, and the first change keeps a copy`, async () => {
      const kv = await holding(raw);
      assert.deepEqual(await counts.look(kv, KEY), { value: {}, held: "damaged" });
      await counts.change(kv, KEY, (had) => ({ ...had, b: 2 }));
      assert.equal(await kv.get(KEY), '{"b":2}');
      assert.equal(await kv.get(`damaged/${KEY}`), raw);
    });
  }

  it("a change that answers null writes nothing", async () => {
    const kv = await holding('{"a":1}');
    kv.put = () => { throw new Error("written"); };
    await counts.change(kv, KEY, () => null);
  });

  it("with dropEmpty, a record with nothing left in it keeps no key", async () => {
    const kv = await holding('["x"]');
    await kvRecords<string[]>(Array.isArray, () => [], { dropEmpty: true }).change(kv, KEY, () => []);
    assert.equal(await kv.get(KEY), null);
  });
});
