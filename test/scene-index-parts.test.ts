// How the Scene index keeps its parts: a stop at any point leaves the last whole state, what left is
// deleted once no page can ask for it, and a Scene both sources have is settled whatever the order.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { rowOf } from "../src/index/row.ts";
import { MARK_KEPT_MS, sceneIndex, type SceneIndex } from "../src/index/scene-index.ts";
import { DATES, NUMBERS, PEOPLE, TEXTS } from "../src/index/terms.ts";
import { twinsNotListed } from "../src/index/twins.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";
import { pause } from "../src/lookups/wait.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { chance, marksFrom, sceneMaker } from "../src/testing/index-cases.ts";
import { MANIFEST } from "../src/testing/manifest.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const idle = pause.idle;
beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 1) });
  // Whoever waits for another's turn lets the clock run.
  pause.idle = async (ms) => mock.timers.tick(ms);
});
afterEach(() => {
  mock.timers.reset();
  pause.idle = idle;
});

const EVERY = { query: { sort: "released:desc" }, offset: 0, limit: 10_000 };
const listed = async (index: SceneIndex) => (await (await index.at()).page(EVERY)).ids;
const tidied = async (index: SceneIndex) => {
  for (let steps = 0; await index.upkeep(); steps++) assert.ok(steps < 200, "upkeep comes to an end");
};

/** The host stops at its `at`th write (put or delete, of a record or a blob), before it or just after. */
function stopping(host: MemoryHost, at: number, after: boolean): { writes: () => number; mend: () => void } {
  let writes = 0;
  const undo: (() => void)[] = [];
  for (const [owner, name] of [[host.kv, "put"], [host.kv, "delete"], [host.cache, "put"], [host.cache, "delete"]] as unknown as [Record<string, (...a: unknown[]) => unknown>, string][]) {
    const real = owner[name]!;
    owner[name] = async (...args) => {
      writes++;
      if (writes > at || (writes === at && !after)) throw new Error("stopped");
      const done = await real.apply(owner, args);
      if (writes === at) throw new Error("stopped");
      return done;
    };
    undo.push(() => (owner[name] = real));
  }
  return { writes: () => writes, mend: () => undo.forEach((u) => u()) };
}

describe("the Scene index's parts", () => {
  /** An index with parts to merge, some of their rows gone or marked. */
  async function lived(): Promise<{ host: MemoryHost; index: SceneIndex; make: () => StashScene }> {
    const host = new MemoryHost();
    const index = sceneIndex(host);
    const make = sceneMaker(5);
    const c = chance(6);
    const all: StashScene[] = [];
    for (let i = 0; i < 34; i++) {
      const own = Array.from({ length: 6 }, make);
      all.push(...own);
      await index.put(i % 4 === 0 ? "held" : "stashdb", own);
      if (i % 5 === 4) await index.remove(c.some(all, 3).map((s) => s.id));
      if (i % 7 === 6) await index.mark(new Map(c.some(all, 4).map((s) => [s.id, marksFrom(c)])));
    }
    return { host, index, make };
  }
  const steps: [name: string, step: (index: SceneIndex, more: StashScene[], had: string[]) => Promise<unknown>][] = [
    ["a put", (index, more, had) => index.put("theporndb", [...more, { ...more[0]!, id: had[0]! }])],
    ["a mark", (index, _, had) => index.mark(new Map(had.slice(0, 5).map((id) => [id, { availability: "yes", localFile: "yes" }])))],
    ["a removal", (index, _, had) => index.remove(had.slice(0, 5))],
    ["a merge", (index) => index.upkeep()],
    ["deleting what left", async (index) => {
      await tidied(index);
      mock.timers.tick(MARK_KEPT_MS + 10 * 60_000);
      await index.upkeep();
    }],
  ];
  for (const [name, step] of steps) {
    it(`leaves the last whole state when ${name} stops at any point`, async () => {
      let whole: string[][] | undefined;
      for (const after of [false, true]) {
        // Blobs are deleted one by one: a few of those stops will do.
        for (let at = 1; ; at += at < 12 ? 1 : 7) {
          const { host, index, make } = await lived();
          const more = [make(), make(), make()];
          const [had, marked] = [await listed(index), async (i: SceneIndex) => (await (await i.at()).page({ ...EVERY, query: { ...EVERY.query, facets: { availability: ["yes"] } } })).ids];
          const before = [had, await marked(index)];
          const stop = stopping(host, at, after);
          const failed = await step(index, more, had).then(() => false, () => true);
          stop.mend();
          restartInstanceForTest(host);
          const again = sceneIndex(host);
          const now = [await listed(again), await marked(again)];
          if (!failed) {
            assert.ok(at > 2, "it wrote");
            break;
          }
          // What the same change makes of an index that did not stop.
          whole ??= await lived().then(async (other) => {
            await step(other.index, more, had);
            return [await listed(other.index), await marked(other.index)];
          });
          assert.ok([JSON.stringify(before), JSON.stringify(whole)].includes(JSON.stringify(now)), `${name}, write ${at}, ${after ? "after" : "before"} it`);
          // Whoever comes next goes on from there, and nothing is left behind but a blob the stop itself left.
          await step(again, more, had);
          await tidied(again);
          mock.timers.tick(MARK_KEPT_MS + 10 * 60_000);
          await tidied(again);
          assert.deepEqual([await listed(again), await marked(again)], whole);
          const [{ files, bytes }, { bytes: named }] = [await host.cache.usage({ durable: true }), await again.status()];
          const lost = bytes - named - 8 * files;
          assert.ok(lost < 60_000, `${lost} bytes nobody names`);
        }
      }
    });
  }

  it("deletes what left once no page can ask for it", async () => {
    const { host, index } = await lived();
    const { mark } = await index.at();
    const had = await listed(index);
    await tidied(index);
    const kept = await index.status();
    assert.deepEqual((await (await index.at(mark)).page(EVERY)).ids, had);
    mock.timers.tick(MARK_KEPT_MS + 10 * 60_000);
    assert.notEqual((await index.at(mark)).mark, mark);
    await tidied(index);
    const { bytes } = await index.status();
    assert.ok(bytes < kept.bytes / 2, `${bytes} of ${kept.bytes}`);
    assert.equal((await host.cache.usage({ durable: true })).bytes, bytes + 8 * (await host.cache.usage({ durable: true })).files);
    assert.deepEqual(await listed(index), had);
  });

  it("takes what is put, marked and removed while a merge is under way", async () => {
    const { host, index, make } = await lived();
    const had = await listed(index);
    const fresh = make();
    // Between two blobs of the merge another request changes rows it has read.
    const put = host.cache.put.bind(host.cache);
    let once = true;
    host.cache.put = async (...args) => {
      if (once) {
        once = false;
        await index.put("stashdb", [fresh, { ...fresh, id: had[0]! }]);
        await index.remove([had[1]!, had[2]!]);
        await index.mark(new Map([[had[3]!, { availability: "yes", localFile: "yes" }]]));
      }
      return put(...args);
    };
    await index.upkeep();
    host.cache.put = put;
    const ids = await listed(index);
    assert.deepEqual([...ids].sort(), [...had.filter((id) => id !== had[1] && id !== had[2]), fresh.id].sort());
    const files = await (await index.at()).page({ ...EVERY, query: { facets: { localFile: ["yes"], availability: ["yes"], stashId: [had[3]!] } } });
    assert.deepEqual(files.ids, [had[3]]);
    await tidied(index);
    assert.deepEqual(await listed(index), ids);
  });

  it("lists a Scene both sources have as the rule says, whatever is put, marked, removed or merged", async () => {
    const host = new MemoryHost();
    const index = sceneIndex(host);
    const make = sceneMaker(91);
    const c = chance(92);
    const now = new Map<string, { scene: StashScene; marks: Record<string, unknown> }>();
    const stash = Array.from({ length: 60 }, () => ({ ...make(), title: c.one(["Red Door", "Night"]), release_date: c.one(["2020-01-01", "2020-01-02"]) }));
    for (let round = 0; round < 60; round++) {
      const batch = c.some(stash, 5).map((s) => (c.odds(0.5) ? s : { ...s, id: `tpdb-${s.id.replace(/^tpdb-/, "")}` }));
      const marks = c.odds(0.3) ? marksFrom(c) : {};
      await index.put(c.one(["stashdb", "theporndb", "held"]), batch.map((scene) => ({ scene, fields: marks })));
      for (const scene of batch) now.set(scene.id, { scene, marks });
      const ids = ["nobody", ...now.keys()];
      const [removed, marked] = [c.some(ids, 2), c.some(ids, 3)];
      await index.remove(removed);
      for (const id of removed) now.delete(id);
      const fields = marksFrom(c);
      await index.mark(new Map(marked.map((id) => [id, fields])));
      for (const id of marked) if (now.has(id)) now.set(id, { ...now.get(id)!, marks: fields });
      if (round % 3 === 0) await index.upkeep();
      const rows = [...now.values()].map(({ scene, marks: m }) => rowOf({ scene, fields: m }));
      const not = twinsNotListed(rows);
      assert.deepEqual((await listed(index)).sort(), rows.map((r) => r.id).filter((id) => !not.has(id)).sort());
      assert.equal(Object.values((await index.status()).rows).reduce((a, b) => a + b), rows.length);
    }
  });

  it("knows each of the kind's fields for what it is", () => {
    const own = new Set(["sceneType", "unknownAgeGenders", "bornAfter", "youngestNoGender", "oldestNoGender", "held"]);
    const fields = MANIFEST.ether.contributes.mediaKinds.find((k) => k.key === "scene")!.fields as { key: string; type: string }[];
    const typeOf = (key: string) => (DATES.has(key) ? "date" : NUMBERS.has(key) ? "int" : PEOPLE.has(key) ? "people" : TEXTS.has(key) ? "text" : "none");
    for (const { key, type } of fields) assert.equal(typeOf(key), ["int", "date", "people"].includes(type) ? type : "text", key);
    const known = new Set(fields.map((f) => f.key));
    for (const key of [...NUMBERS, ...TEXTS, ...PEOPLE]) assert.ok(known.has(key) || own.has(key), key);
  });
});
