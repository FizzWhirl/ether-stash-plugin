// Scenes StashDB dates after today are kept back until their release date (`catalogue/upcoming.ts`),
// unless the Owner lists them ("List Scenes before their release date"); and a walk of every Scene
// goes newest released first (`stashdb/sync.ts`, `byDate`), 2026-12-11, both after how Ether keeps
// its own film catalogue.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { catalogueStep, type JobStep } from "../src/catalogue/job.ts";
import { readState } from "../src/catalogue/state.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { isUpcoming, SHOW_UPCOMING_SETTING, UPCOMING_KEY } from "../src/catalogue/upcoming.ts";
import type { StashDB } from "../src/stashdb/client.ts";
import { FULL_PAGE_SIZE } from "../src/stashdb/sync.ts";
import { FakeStashDB, iso, MIN, T0 } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const DAY = 24 * 60 * MIN;
const day = (ms: number) => iso(ms).slice(0, 10);

function hostWith(settings: Record<string, unknown> = {}): MemoryHost {
  const host = new MemoryHost();
  host.secrets.set(API_KEY_SECRET, "key");
  (host as unknown as { settings: { get(): unknown } }).settings = { get: () => settings };
  return host;
}

async function runJob(host: MemoryHost, db: StashDB, clock: { t: number }): Promise<JobStep[]> {
  const steps: JobStep[] = [];
  for (let i = 0; i < 1_000; i++) {
    const step = await catalogueStep(host, { stashdb: db, now: () => iso((clock.t += 1000)) });
    steps.push(step);
    if (step.done || step.continueInMs === undefined) return steps;
  }
  throw new Error("job did not finish");
}

/** Released Scenes, plus one dated three days after T0. */
function library(): FakeStashDB {
  const db = new FakeStashDB();
  for (let i = 0; i < 5; i++) db.scenes.push({ ...FakeStashDB.scene(i, T0 - i * MIN), release_date: day(T0 - (i + 1) * DAY) });
  db.scenes.push({ ...FakeStashDB.scene(9, T0 - 10 * MIN), release_date: day(T0 + 3 * DAY) });
  return db;
}

const ids = (host: MemoryHost) => new Set(host.storedItems(KIND).map((i) => i.id));
const kept = (host: MemoryHost) => Object.keys(JSON.parse((host.kv.get(UPCOMING_KEY) as string | null) ?? "{}"));

describe("a Scene dated after today", () => {
  it("is after today by its date as written, a partial date included", () => {
    const today = "2026-12-11";
    assert.equal(isUpcoming({ release_date: "2026-12-12" }, today), true);
    assert.equal(isUpcoming({ release_date: "2026-12-11" }, today), false);
    assert.equal(isUpcoming({ release_date: "2027" }, today), true);
    assert.equal(isUpcoming({ release_date: "2026-12" }, today), false, "this month");
    assert.equal(isUpcoming({ release_date: "2026" }, today), false, "this year");
    assert.equal(isUpcoming({ release_date: null }, today), false, "undated");
  });

  it("is kept back by the import, and listed by the first sync on or after its date", async () => {
    const host = hostWith();
    const db = library();
    const clock = { t: T0 };
    await runJob(host, db, clock);
    assert.equal(ids(host).has("s9"), false);
    assert.equal(ids(host).size, 5);
    assert.deepEqual(kept(host), ["s9"]);

    clock.t += DAY;
    await runJob(host, db, clock);
    assert.equal(ids(host).has("s9"), false, "a day later: still to come");

    clock.t += 2 * DAY;
    await runJob(host, db, clock);
    assert.equal(ids(host).has("s9"), true, "on its date");
    assert.deepEqual(kept(host), []);
    assert.equal(host.kv.get(UPCOMING_KEY), null, "nothing kept: no key");
  });

  it("is listed at once when the Owner lists Scenes before their release date", async () => {
    const host = hostWith({ [SHOW_UPCOMING_SETTING]: true });
    await runJob(host, library(), { t: T0 });
    assert.equal(ids(host).has("s9"), true);
    assert.deepEqual(kept(host), []);
  });

  it("kept back, is listed by the next sync once the Owner turns the setting on", async () => {
    const settings: Record<string, unknown> = {};
    const host = hostWith(settings);
    const db = library();
    const clock = { t: T0 };
    await runJob(host, db, clock);
    assert.equal(ids(host).has("s9"), false);
    settings[SHOW_UPCOMING_SETTING] = true;
    clock.t += 2 * 60 * MIN;
    await runJob(host, db, clock);
    assert.equal(ids(host).has("s9"), true);
  });

  it("is taken out of the library when an edit moves a listed Scene's date past today", async () => {
    const host = hostWith();
    const db = library();
    const clock = { t: T0 };
    await runJob(host, db, clock);
    assert.equal(ids(host).has("s0"), true);
    clock.t += 2 * 60 * MIN;
    const s0 = db.scenes.find((s) => s.id === "s0")!;
    s0.release_date = day(clock.t + 5 * DAY);
    s0.updated = iso(clock.t);
    await runJob(host, db, clock);
    assert.equal(ids(host).has("s0"), false);
    assert.ok(kept(host).includes("s0"));
  });

  it("leaves the kept list when StashDB deletes it, and is never listed", async () => {
    const host = hostWith();
    const db = library();
    const clock = { t: T0 };
    await runJob(host, db, clock);
    clock.t += 2 * 60 * MIN;
    // StashDB's deletion: the Scene leaves its lists, and the next sync's destroy walk names it.
    db.scenes = db.scenes.filter((s) => s.id !== "s9");
    db.editsBy["scene-destroys"] = [{ id: "e1", operation: "DESTROY", closed: iso(clock.t), target: { id: "s9" }, merge_sources: [] }];
    await runJob(host, db, clock);
    assert.deepEqual(kept(host), []);
    clock.t += 5 * DAY;
    await runJob(host, db, clock);
    assert.equal(ids(host).has("s9"), false);
  });
});

describe("a kept Scene whose date has come", () => {
  /** Ether refuses the next write, once (as on PostgreSQL about once an hour, 2026-11-24). */
  function refuseNextWrite(host: MemoryHost): void {
    const kinds = host.kinds as unknown as { upsert: (kind: string, items: unknown[]) => unknown };
    const upsert = kinds.upsert.bind(host.kinds);
    kinds.upsert = (kind, items) => {
      kinds.upsert = upsert;
      throw new Error("plugins: kinds.upsert: canceling statement due to lock timeout");
    };
  }

  it("is listed by the retry when Ether refuses the write that lists it", async () => {
    const host = hostWith();
    const db = library();
    const clock = { t: T0 };
    await runJob(host, db, clock);
    assert.deepEqual(kept(host), ["s9"]);

    clock.t += 3 * DAY;
    refuseNextWrite(host);
    const steps = await runJob(host, db, clock);
    assert.ok(steps.some((s) => /Ether refused a write; trying again/.test(s.progress)), "the write was refused once");
    assert.equal(ids(host).has("s9"), true, "listed by the retry");
    assert.deepEqual(kept(host), []);
  });

  it("is written again, never lost, when the job stops after Ether took the write and before the kept list is stored", async () => {
    const host = hostWith();
    const db = library();
    const clock = { t: T0 };
    await runJob(host, db, clock);

    clock.t += 3 * DAY;
    // The call ends at the store of the kept list (empty now, so its key is deleted), nothing saved after it.
    const kv = host.kv as unknown as { delete: (key: string) => unknown };
    const del = kv.delete.bind(host.kv);
    kv.delete = (key) => {
      if (key !== UPCOMING_KEY) return del(key);
      kv.delete = del;
      throw new Error("stopped here");
    };
    await assert.rejects(runJob(host, db, clock), /stopped here/);
    assert.equal(ids(host).has("s9"), true, "Ether took the write");
    assert.deepEqual(kept(host), ["s9"], "still kept: the call did not finish");

    await runJob(host, db, clock);
    assert.equal(host.storedItems(KIND).filter((i) => i.id === "s9").length, 1, "listed once");
    assert.equal(ids(host).size, 6);
    assert.deepEqual(kept(host), []);
  });

  for (const [what, message] of [
    ["Ether cannot write within its deadline, even alone", "plugins: kinds.upsert: context deadline exceeded"],
    ["Ether refuses as an item", 'pluginitems: kind item "s9": statement timeout'],
  ] as const) {
    it(`stays kept when it is the one Scene ${what}, tried once by the sync, and listed by the next`, async () => {
      const host = hostWith();
      const db = library();
      const clock = { t: T0 };
      await runJob(host, db, clock);
      assert.deepEqual(kept(host), ["s9"]);

      clock.t += 3 * DAY;
      // Two pages of new Scenes: the second page's step does not try s9 again.
      for (let i = 0; i < FULL_PAGE_SIZE + 2; i++) db.scenes.push({ ...FakeStashDB.scene(100 + i, clock.t - i), release_date: day(T0) });
      // Ether fails every write that holds s9, and takes the others.
      const kinds = host.kinds as unknown as { upsert: (kind: string, items: { id: string }[]) => unknown };
      const upsert = kinds.upsert.bind(host.kinds);
      let tried = 0;
      kinds.upsert = (kind, items) => {
        if (items.some((item) => item.id === "s9")) {
          tried++;
          throw new Error(message);
        }
        return upsert(kind, items);
      };
      const steps = await runJob(host, db, clock);
      assert.equal(steps.at(-1)?.done, true, "the sync finished");
      assert.equal(ids(host).has(`s${100 + FULL_PAGE_SIZE + 1}`), true, "the second page is written");
      assert.ok(tried <= 2, `s9 tried ${tried} times: in one step only, as a batch then alone`);
      assert.equal(ids(host).has("s100"), true, "the page's other Scenes are written");
      assert.equal(ids(host).has("s9"), false);
      assert.deepEqual(kept(host), ["s9"], "still kept");

      kinds.upsert = upsert;
      clock.t += 2 * 60 * MIN;
      await runJob(host, db, clock);
      assert.equal(ids(host).has("s9"), true, "listed by the next sync");
      assert.deepEqual(kept(host), []);
    });
  }

  /**
   * An import under a limit of 3 keeps s9 back; after its date `newer` later releases arrive and
   * the limit is raised to as many, so the walk of every Scene that follows has room for them alone.
   */
  async function leftNoRoom(newer: number): Promise<{ host: MemoryHost; db: FakeStashDB; clock: { t: number } }> {
    const settings: Record<string, unknown> = { importLimit: 3 };
    const host = hostWith(settings);
    const db = library();
    const clock = { t: T0 };
    await runJob(host, db, clock);
    assert.deepEqual(kept(host), ["s9"]);

    clock.t += 5 * DAY;
    for (let i = 0; i < newer; i++) db.scenes.push({ ...FakeStashDB.scene(100 + i, clock.t), release_date: day(T0 + 4 * DAY) });
    settings.importLimit = newer;
    await runJob(host, db, clock);
    assert.equal(ids(host).has("s100"), true, "the walk of every Scene ran");
    assert.equal(ids(host).has("s9"), false, "no room under the limit");
    return { host, db, clock };
  }

  for (const [where, newer] of [["on a later page", FULL_PAGE_SIZE], ["on the walk's own page", 4]] as const) {
    it(`stays kept when the import limit leaves it no room (${where}), and is listed by the next sync`, async () => {
      const { host, db, clock } = await leftNoRoom(newer);
      assert.deepEqual(kept(host), ["s9"]);
      clock.t += 2 * 60 * MIN;
      await runJob(host, db, clock);
      assert.equal(ids(host).has("s9"), true, "listed by the next sync");
      assert.deepEqual(kept(host), []);
    });
  }
});

describe("a walk of every Scene", () => {
  it("goes newest released first, so a first build's first page holds the newest Scenes", async () => {
    const host = hostWith();
    const db = new FakeStashDB();
    const n = FULL_PAGE_SIZE * 2;
    // Updated order and release order disagree: the most recently edited are the oldest releases.
    for (let i = 0; i < n; i++) db.scenes.push({ ...FakeStashDB.scene(i, T0 - i * MIN), release_date: day(T0 - (n - i) * DAY) });
    await catalogueStep(host, { stashdb: db, now: () => iso(T0) });
    const first = ids(host);
    assert.equal(first.size, FULL_PAGE_SIZE);
    assert.ok(first.has(`s${n - 1}`) && !first.has("s0"), "the newest releases, not the latest edits");
    await runJob(host, db, { t: T0 + 1000 });
    assert.equal(ids(host).size, n);
    assert.equal((await readState(host)).scenesSince, iso(T0), "the next sync walks from when the import began");
  });
});
