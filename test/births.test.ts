// Performers' birth dates on a Scene's page (`src/stash/births.ts`), so StashFlow shows ages.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BIRTH_TTL_MS, birthDates } from "../src/stash/births.ts";
import type { StashDB } from "../src/stashdb/client.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

function db(births: Record<string, string | null>, failing: string[] = []) {
  const asked: string[] = [];
  return {
    asked,
    db: {
      performer: async (id: string) => {
        asked.push(id);
        if (failing.includes(id)) throw new Error("StashDB unreachable");
        return id in births ? { id, birth_date: births[id] } : null;
      },
    } as unknown as StashDB,
  };
}

describe("birth dates for a Scene's Performers", () => {
  it("are read from StashDB once a week, a failed lookup asked again", async () => {
    const host = new MemoryHost();
    const t = db({ a: "1998-04-02", b: null }, ["c"]);
    const got = await birthDates(host, t.db, "s-1", ["a", "b", "c"], 0);
    assert.deepEqual([...got], [["a", "1998-04-02"], ["b", null]]);
    await birthDates(host, t.db, "s-1", ["a", "b", "c"], 1000);
    assert.deepEqual(t.asked, ["a", "b", "c", "c"], "only the failed one again");
    await birthDates(host, t.db, "s-1", ["a"], BIRTH_TTL_MS + 1);
    assert.equal(t.asked.at(-1), "a", "after a week");
  });
});
