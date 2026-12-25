// The Scene counts taken from Ether where StashDB's sync does not take them (`stash/recount-task.ts`):
// with ThePornDB alone, and with both keys while StashDB brings nothing in. Through Background work,
// StashFlow's lists and the Status page.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { STATE_KEY } from "../src/catalogue/state-key.ts";
import type { KindItemInput } from "../src/host.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { readMeta, startTally } from "../src/stash/counts.ts";
import { sceneCountsTask } from "../src/stash/recount-task.ts";
import { availableAndSynced, statusPage } from "../src/status/page.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { LOOKUP_T0 } from "../src/testing/lookup-cases.ts";
import { runBackgroundWork, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";

const HOUR = 3_600_000;
const id = (n: number) => `tpdb-5b0c2b1e-0000-4000-8000-${String(n).padStart(12, "0")}`;
const scene = (n: number): KindItemInput => ({ level: "scene", id: id(n), title: `Scene ${String(n).padStart(5, "0")}`, released: Date.UTC(2026, 10, 1 + (n % 28)) / 1000, year: 2026, fields: { stashId: id(n), availability: n % 10 === 0 ? "yes" : "no", studio: "Harbour", duration: 1200 } });
const upTo = (n: number, from = 0) => Array.from({ length: n }, (_, i) => scene(from + i));
type World = ReturnType<typeof thePornDBInstall>;

const set = (w: World, settings: object) => Object.assign(w.h, { settings: { get: () => settings } });

async function world(held: number, keys: { stashdb?: boolean; theporndb?: boolean } = {}): Promise<World> {
  const w = thePornDBInstall();
  await w.h.kinds.upsert(KIND, upTo(held));
  if (keys.stashdb) {
    w.h.secrets.set(API_KEY_SECRET, "key");
    set(w, { stashdbScope: "recent" });
  }
  if (keys.theporndb === false) w.h.secrets.delete(THEPORNDB_KEY_SECRET);
  return w;
}
const live = async (w: World) => (await readMeta(w.h.kv))?.live;
/** StashDB's Catalogue as a sync finished at `lastFinished` left it. */
const synced = (w: World, lastFinished: number, more: object = {}) =>
  w.h.kv.put(STATE_KEY, JSON.stringify({ version: 1, scenesSince: "2026-12-01T00:00:00Z", editsSince: null, run: null, lastError: null, lastFinished: new Date(lastFinished).toISOString(), ...more }));
const wanted = async (w: World) => (await sceneCountsTask.wanted(w.h, Date.now())) !== null;

/** Its steps to the end of one run. */
async function count(w: World): Promise<void> {
  while (!(await sceneCountsTask.step(w.h, Date.now(), undefined)).done);
}

describe("With ThePornDB alone", () => {
  it("Background work counts the Scenes, and again an hour on", withClock(LOOKUP_T0, async () => {
    const w = await world(40);
    await runBackgroundWork(w);
    assert.equal((await live(w))?.scenes, w.kept().length);
    await w.h.kinds.upsert(KIND, upTo(5, 40));
    assert.equal(await wanted(w), false, "not due yet");
    mock.timers.setTime(Date.now() + HOUR);
    await runBackgroundWork(w);
    assert.equal((await live(w))?.scenes, w.kept().length);
  }));

  it("counts at once a Catalogue that has doubled", withClock(LOOKUP_T0, async () => {
    const w = await world(40);
    await count(w);
    await w.h.kinds.upsert(KIND, upTo(39, 40));
    assert.equal(await wanted(w), false);
    await w.h.kinds.upsert(KIND, upTo(1, 79));
    assert.equal(await wanted(w), true);
    await count(w);
    assert.equal((await live(w))?.scenes, 80);
    assert.equal(await wanted(w), false);
  }));

  it("a random order holds each of more than 3,000 Scenes once", withClock(LOOKUP_T0, async () => {
    const w = await world(3_400);
    await count(w);
    const titles: string[] = [];
    for (let page = 1; ; page++) {
      const { scenes } = (await stashGraphQL(w, "FindScenes", "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count scenes { title } } }", { filter: { page, per_page: 100, sort: "random_11" } })).findScenes as { scenes: { title: string }[] };
      titles.push(...scenes.map((s) => s.title));
      if (scenes.length < 100) break;
    }
    assert.equal(titles.length, 3_400);
    assert.equal(new Set(titles).size, 3_400);
  }));

  it("counts nothing while no Scene is held", withClock(LOOKUP_T0, async () => {
    assert.equal(await wanted(await world(0)), false);
  }));

  it("counts though a StashDB build stopped partway through its own count", withClock(LOOKUP_T0, async () => {
    const w = await world(40);
    await startTally(w.h.kv, true, 1_000_000, new Date(LOOKUP_T0).toISOString());
    assert.equal(await wanted(w), true);
    await count(w);
    assert.equal((await live(w))?.scenes, 40);
  }));

  it("waits after a failure, as StashDB's recount does", withClock(LOOKUP_T0, async () => {
    const w = await world(40);
    const { items } = w.h.kinds;
    w.h.kinds.items = async (kind, cursor, limit) => {
      if (limit !== 1) throw new Error("Ether is busy");
      return items.call(w.h.kinds, kind, cursor, limit);
    };
    const step = await sceneCountsTask.step(w.h, Date.now(), undefined);
    assert.deepEqual([step.done, step.failed], [true, true]);
    assert.equal(await wanted(w), false);
    w.h.kinds.items = items;
    mock.timers.setTime(Date.now() + 16 * 60_000);
    assert.equal(await wanted(w), true);
    await count(w);
    assert.equal((await live(w))?.scenes, 40);
  }));

  it("the Status page has Ether's own count, those Available, and the task", withClock(LOOKUP_T0, async () => {
    const w = await world(40);
    await runBackgroundWork(w);
    await w.h.kinds.upsert(KIND, upTo(5, 40));
    const { data } = await statusPage(w.h);
    const text = (rows: unknown, key: string) => (rows as { key: string; text?: string; value?: string }[]).find((r) => r.key === key);
    assert.match(JSON.stringify(text(data.catalogue, "scenes")), new RegExp(`"${w.kept().length}"`));
    assert.match(JSON.stringify(text(data.playing, "available")), /"4"/);
    assert.match(JSON.stringify(data), /Scene counts/);
  }));
});

describe("With StashDB's key removed", () => {
  for (const theporndb of [true, false]) {
    it(`the Status page says what the Catalogue holds now, ThePornDB's token ${theporndb ? "" : "not "}saved`, withClock(LOOKUP_T0, async () => {
      const w = await world(40, { stashdb: true, theporndb });
      await synced(w, LOOKUP_T0 - HOUR, { scenesInEther: 25 });
      const shown = async () => ((await statusPage(w.h)).data.catalogue as { key: string; value: string }[]).find((r) => r.key === "scenes")!.value;
      assert.equal(await shown(), "25", "its last sync's while its key is saved");
      w.h.secrets.delete(API_KEY_SECRET);
      assert.equal(await shown(), "40");
      await w.h.kinds.upsert(KIND, upTo(5, 40));
      assert.equal(await shown(), "45");
    }));
  }

  it("Test's share is of what the Catalogue holds now", () => {
    const state = { version: 1, scenesSince: null, editsSince: null, run: null, lastError: null, lastFinished: new Date(LOOKUP_T0).toISOString(), scenesInEther: 25 } as const;
    assert.equal(availableAndSynced(state, null, LOOKUP_T0, undefined, { inEther: 40, available: 4 }).share, "4 of 40");
  });
});

describe("With both keys", () => {
  it("StashDB's sync recounts, and the task does not", withClock(LOOKUP_T0, async () => {
    const w = await world(40, { stashdb: true });
    await synced(w, LOOKUP_T0, { scenesInEther: 40 });
    assert.equal(await wanted(w), false);
    assert.equal(await sceneCountsTask.runNow(w.h, Date.now()), false);
    assert.doesNotMatch(JSON.stringify((await statusPage(w.h)).data), /"scene-counts"/);
  }));

  for (const [what, make] of [
    ["is not built", async () => undefined],
    ["has its card off", async (w) => {
      await synced(w, LOOKUP_T0);
      set(w, { stashdbScope: "recent", "integration.stashdb.enabled": false });
    }],
    ["has no Scope", async (w) => {
      await synced(w, LOOKUP_T0);
      set(w, {});
    }],
    ["has failed for three hours", (w) => synced(w, LOOKUP_T0 - 3 * HOUR, { lastError: { failure: "key_rejected", message: "no", at: new Date(LOOKUP_T0).toISOString() } })],
  ] as [string, (w: World) => Promise<void>][]) {
    it(`the task counts while StashDB ${what}, once`, withClock(LOOKUP_T0, async () => {
      const w = await world(40, { stashdb: true });
      await make(w);
      assert.equal(await wanted(w), true);
      await count(w);
      assert.equal((await live(w))?.scenes, 40);
      assert.equal(await wanted(w), false);
    }));
  }
});

it("with no key saved nothing is counted", withClock(LOOKUP_T0, async () => {
  const w = await world(40, { theporndb: false });
  assert.equal(await wanted(w), false);
}));
