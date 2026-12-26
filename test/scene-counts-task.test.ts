// The Scene counts taken from Ether where StashDB's sync does not take them (`stash/recount-task.ts`):
// with ThePornDB alone, and with both keys while StashDB brings nothing in. Through Background work,
// StashFlow's lists and the Status page.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { catalogueStep } from "../src/catalogue/job.ts";
import { deleteScenes, upsertScenes } from "../src/catalogue/scene-writes.ts";
import { STATE_KEY } from "../src/catalogue/state-key.ts";
import type { KindItemInput } from "../src/host.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { readMeta, recountStep, startTally } from "../src/stash/counts.ts";
import { sceneCountsTask } from "../src/stash/recount-task.ts";
import { availableAndSynced, statusPage } from "../src/status/page.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { httpOf } from "../src/testing/memory-host.ts";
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
    it(`the Status page goes on saying what the Catalogue holds now, ThePornDB's token ${theporndb ? "" : "not "}saved`, withClock(LOOKUP_T0, async () => {
      const w = await world(40, { stashdb: true, theporndb });
      await synced(w, LOOKUP_T0 - HOUR, { scenesInEther: 25 });
      const shown = async () => ((await statusPage(w.h)).data.catalogue as { key: string; value: string }[]).find((r) => r.key === "scenes")!.value;
      assert.equal(await shown(), "40", "not the last sync's 25");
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

describe("StashDB back after the task counted", () => {
  const COUNT = 1_500;
  /** StashDB's Catalogue of `COUNT` Scenes over HTTP, beside ThePornDB's token. */
  async function both() {
    const w = await world(200, { stashdb: true });
    set(w, { stashdbScope: "whole" });
    const db = new FakeStashDB();
    db.cap = 100;
    for (let i = 0; i < COUNT; i++) db.scenes.push(FakeStashDB.scene(i + 1, LOOKUP_T0 - 30 * 24 * HOUR + i * 1000));
    const step = async () => catalogueStep(w.h, { stashdb: db, now: () => new Date(Date.now()).toISOString() });
    return { ...w, db, step };
  }
  type Both = Awaited<ReturnType<typeof both>>;
  const walked = async (w: Both, until: () => Promise<boolean>) => {
    for (let i = 0; i < 200 && !(await until()); i++) {
      mock.timers.setTime(Date.now() + 1_000);
      await w.step();
    }
  };
  const run = async (w: Both) => (JSON.parse((await w.h.kv.get(STATE_KEY)) ?? "{}") as { run?: { counts: { upserted: number } } | null; lastFinished?: string }) ?? {};
  const upserted = async (w: Both) => (await run(w)).run?.counts.upserted ?? 0;
  const list = (w: Both) => async (cursor: string, limit: number) => w.h.kinds.items(KIND, cursor, Math.min(limit, 100));

  for (const whole of [false, true]) {
    it(`a build carried on past a recount ${whole ? "done" : "half done"} adds nothing to it`, withClock(LOOKUP_T0, async () => {
      const w = await both();
      await w.h.kv.put("catalogue/build", "yes");
      await walked(w, async () => (await upserted(w)) >= 600);
      set(w, { stashdbScope: "whole", "integration.stashdb.enabled": false });
      assert.equal(await wanted(w), true);
      if (whole) await count(w);
      else await recountStep(w.h, list(w), new Date().toISOString(), { budgetMs: 0, inEther: 800, fromNothing: true });
      set(w, { stashdbScope: "whole" });
      const from = await upserted(w);
      await walked(w, async () => (await run(w)).run === null);
      const meta = await readMeta(w.h.kv);
      // The build's own tally, of the Scenes it wrote from here on, stands for all it wrote.
      assert.deepEqual([meta?.live?.scenes, meta?.live?.fromStart], [COUNT - from, false]);
    }));
  }

  it("a sync carried on past a recount adds only what it brings from then on", withClock(LOOKUP_T0, async () => {
    const w = await both();
    await w.h.kv.put("catalogue/build", "yes");
    await walked(w, async () => (await run(w)).run === null && (await upserted(w)) === 0 && Boolean((await run(w)).lastFinished));
    await walked(w, async () => (await live(w))?.scenes === w.kept().length);
    for (let i = 0; i < 900; i++) w.db.scenes.push(FakeStashDB.scene(COUNT + i + 1, Date.now() + i * 1000));
    mock.timers.setTime(Date.now() + 2 * HOUR);
    await walked(w, async () => (await upserted(w)) >= 400);
    set(w, { stashdbScope: "whole", "integration.stashdb.enabled": false });
    assert.equal(await wanted(w), true);
    await count(w);
    assert.equal((await live(w))?.scenes, w.kept().length);
    set(w, { stashdbScope: "whole" });
    await walked(w, async () => (await run(w)).run === null);
    assert.equal(w.kept().length, 200 + COUNT + 900);
    assert.equal((await live(w))?.scenes, w.kept().length);
  }));

  it("a first build whose key StashDB always rejects leaves the counts to the task", withClock(LOOKUP_T0, async () => {
    const w = await both();
    await w.h.kv.put("catalogue/build", "yes");
    const { http } = w.h as unknown as { http: { fetch: ReturnType<typeof stashdbFetch> } };
    const tpdb = http.fetch.bind(http);
    (w.h as unknown as { http: unknown }).http = httpOf(async (request) => (request.url.startsWith("https://api.theporndb.net/") ? tpdb(request) : { status: 401, headers: {}, body: "" }));
    for (let hour = 0; hour < 6; hour++) {
      await runBackgroundWork(w);
      mock.timers.setTime(Date.now() + HOUR);
    }
    assert.equal((await live(w))?.scenes, w.kept().length);
  }));
});

describe("What a list remembers", () => {
  const LENGTH = { duration: { value: 60, modifier: "GREATER_THAN" } };
  const page1 = async (w: World) =>
    ((await stashGraphQL(w, "FindScenes", "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { title } } }", { filter: { page: 1, per_page: 10, sort: "date", direction: "DESC" }, scene_filter: LENGTH })).findScenes as { scenes: { title: string }[] }).scenes.map((s) => s.title);
  const newer = (n: number) => ({ ...scene(n), released: Date.UTC(2026, 11, 1 + (n % 20)) / 1000 });

  for (const stashdb of [false, true]) {
    it(`is let go when one Scene comes as another goes, ${stashdb ? "both keys saved" : "ThePornDB alone"}`, withClock(LOOKUP_T0, async () => {
      const w = await world(40, { stashdb });
      if (stashdb) await synced(w, LOOKUP_T0, { scenesInEther: 40 });
      await count(w);
      await page1(w);
      const swap = async (out: number, into: number) => {
        await deleteScenes(w.h, [id(out)]);
        await upsertScenes(w.h, [newer(into)]);
      };
      await swap(0, 101);
      mock.timers.setTime(Date.now() + 61_000);
      assert.ok((await page1(w)).includes(scene(101).title));
      // Another soon after shows once the five minutes both came in are over.
      await swap(1, 102);
      mock.timers.setTime(Date.now() + 6 * 60_000);
      assert.ok((await page1(w)).includes(scene(102).title));
    }));
  }

  it("costs one small write in five minutes, however many Scenes are written", withClock(LOOKUP_T0, async () => {
    const w = await world(40);
    let puts = 0;
    const put = w.h.kv.put.bind(w.h.kv);
    w.h.kv.put = async (key, value) => {
      // The Scene index's own are two a write.
      if (!key.startsWith("scene-index/")) puts++;
      return put(key, value);
    };
    for (let i = 0; i < 50; i++) await upsertScenes(w.h, [scene(i)]);
    assert.equal(puts, 1);
    mock.timers.setTime(Date.now() + 5 * 60_000);
    await upsertScenes(w.h, [scene(1)]);
    assert.equal(puts, 2);
  }));
});
