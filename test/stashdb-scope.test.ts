// StashDB's Scope (docs/stashdb-scopes/spec.md, "Scopes" and "Upgrade from v1"; ticket #60): the
// Owner chooses the whole of StashDB, from a year on, or Recent days only at set-up, with no
// default. With a StashDB key and no Scope chosen nothing is built, and the Owner is told so. A v1
// install that built keeps its Scope, read from its settings, and walks nothing again.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { handle } from "../src/plugin.ts";
import { catalogueStep, catalogueWanted, STATE_KEY } from "../src/catalogue/job.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB, iso, T0 } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const DAY = 86_400_000;
const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function install(settings: Record<string, unknown>, state?: unknown) {
  const host = new MemoryHost();
  host.secrets.set(API_KEY_SECRET, "key");
  let saved = { ...settings };
  (host as unknown as { settings: unknown }).settings = { get: () => saved };
  if (state !== undefined) void host.kv.put(STATE_KEY, JSON.stringify(state));
  return { host, set: (next: Record<string, unknown>) => (saved = { ...saved, ...next }) };
}

const post = async (h: MemoryHost, path: string) => (await handle({ method: "POST", path, body: JSON.stringify({ step: "build", fields: {} }) }, h)).body as unknown as { ok: boolean; detail: string };
const health = async (h: MemoryHost) => JSON.parse((await handle({ method: "GET", path: "/ether/health" }, h)).body as string) as { status: string; reason: string };

describe("a StashDB key with no Scope chosen", () => {
  for (const [what, settings] of [
    ["no Scope", {}],
    // The schema declares the Scope's default as null (#90), which Ether stores on a save.
    ["no Scope, as Ether stores it once saved", { stashdbScope: null }],
    ["From a year on with no year", { stashdbScope: "fromYear" }],
  ] as const) {
    it(`builds nothing, and the wizard and Needs attention say to choose: ${what}`, async () => {
      const { host } = install(settings);
      const pressed = await post(host, "/ether/action/setup-build");
      assert.equal(pressed.ok, false);
      assert.match(pressed.detail, /Choose StashDB's Scope/);
      assert.equal(await catalogueWanted(host, T0), null, "the build is not wanted");
      assert.match((await post(host, "/ether/v1/setup/build")).detail, /Choose StashDB's Scope/);
      const said = await health(host);
      assert.equal(said.status, "attention");
      assert.match(said.reason, /Choose StashDB's Scope/);
    });
  }

  it("builds once a Scope is chosen", async () => {
    const { host, set } = install({});
    set({ stashdbScope: "whole" });
    assert.equal((await post(host, "/ether/action/setup-build")).ok, true);
    assert.equal(await catalogueWanted(host, T0), "first");
    assert.equal((await health(host)).status, "ok");
  });
});

/** A Scene StashDB dates `daysAgo` before T0, last updated `updatedAgo` ms before T0. */
const dated = (n: number, daysAgo: number, updatedAgo = DAY * 400) => ({ ...FakeStashDB.scene(n, T0 - updatedAgo), release_date: dateOf(T0 - daysAgo * DAY) }) as StashScene;

async function runAll(host: MemoryHost, db: FakeStashDB, at: number) {
  let t = at;
  for (let i = 0; i < 200; i++) {
    const step = await catalogueStep(host, { stashdb: db, now: () => iso((t += 1000)) });
    if (step.done || step.continueInMs === undefined) return step;
  }
  throw new Error("did not finish");
}

describe("Recent days only", () => {
  it("builds the last 30 days' Scenes, newest first, and the next day's sync adds a Scene dated today", async () => {
    const db = new FakeStashDB();
    db.scenes = [dated(1, 1), dated(2, 12), dated(3, 29), dated(4, 31), dated(5, 400)];
    const { host } = install({ stashdbScope: "recent" });
    await runAll(host, db, T0);
    assert.deepEqual(db.scopesAsked[0], { from: dateOf(T0 - 30 * DAY) }, "StashDB is asked for the Scenes dated within the days");
    assert.ok(db.askedByDate.length > 0, "the build walks newest released first");
    assert.deepEqual(host.storedItems(KIND).map((i) => i.id).sort(), ["s1", "s2", "s3"]);

    // A day on: a Scene dated that day, and an old one edited, both changed since the build.
    const next = T0 + DAY;
    db.scenes.push({ ...FakeStashDB.scene(6, next - 60_000), release_date: dateOf(next) } as StashScene);
    db.scenes[4] = { ...db.scenes[4]!, updated: iso(next - 60_000) };
    assert.equal(await catalogueWanted(host, next), "sync", "the days moving on walk nothing again");
    await runAll(host, db, next);
    assert.deepEqual(host.storedItems(KIND).map((i) => i.id).sort(), ["s1", "s2", "s3", "s6"]);
    assert.equal(db.scopesAsked.length, 1, "the sync's changed Scenes are asked without the Scope's date (#62)");
  });

  it("writes no Scene outside the days from an edit's re-fetch, and writes the one within them", async () => {
    const db = new FakeStashDB();
    const tagged = (sc: StashScene) => ({ ...sc, tags: [{ id: "tag-1", name: "Old name" }] }) as StashScene;
    db.scenes = [tagged(dated(1, 1)), tagged(dated(2, 90))];
    const { host } = install({ stashdbScope: "recent" });
    await runAll(host, db, T0);
    const next = T0 + 2 * 3_600_000;
    db.scenes = db.scenes.map((sc) => ({ ...sc, tags: [{ id: "tag-1", name: "New name" }] }));
    db.editsBy["tag-renames"] = [{ id: "e1", operation: "MODIFY", closed: iso(next - 60_000), target: { id: "tag-1" }, merge_sources: [], details: { name: "New name" } }] as never;
    await runAll(host, db, next);
    const items = host.storedItems(KIND);
    assert.deepEqual(items.map((i) => i.id), ["s1"], "the Scene dated before the days is not written");
    assert.deepEqual(items[0]!.fields!.tags, ["New name"]);
  });

  it("takes the Owner's days, and with 0 builds no Scene", async () => {
    const db = new FakeStashDB();
    db.scenes = [dated(1, 1), dated(2, 12), dated(3, 29)];
    const week = install({ stashdbScope: "recent", recentDays: 7 });
    await runAll(week.host, db, T0);
    assert.deepEqual(week.host.storedItems(KIND).map((i) => i.id), ["s1"]);
    const none = install({ stashdbScope: "recent", recentDays: 0 });
    const step = await runAll(none.host, db, T0);
    assert.equal(step.done, true);
    assert.deepEqual(none.host.storedItems(KIND), []);
  });
});

describe("a v1 install, upgraded", () => {
  // What v1.0.0 stored for its catalogue's What to import (`filterKey`): the year alone, or nothing.
  const V1_KEYS = { 2020: 'keep=;drop=;scope={"y":2020,"m":0,"a":0,"b":0,"t":[],"s":[]}', 0: "" } as const;

  for (const [year, stored] of [[2020, undefined], [0, undefined], [2020, null]] as const) {
    it(`reads its Scope from its settings and walks nothing again: ${year ? "from a year on" : "the whole"}${stored === null ? ", its Scope saved as null" : ""}`, async () => {
      const db = new FakeStashDB();
      db.scenes = [dated(1, 1), dated(2, 900), dated(3, 3000)];
      // v1's settings: no Scope, the year as Ether stored it (its declared default 0).
      const { host } = install(stored === null ? { importFromYear: year, stashdbScope: null } : { importFromYear: year });
      // v1 built without a Scope: its build is under way or done.
      await host.kv.put("catalogue/build", "yes");
      assert.notEqual(await catalogueWanted(host, T0), null, "a v1 install that pressed Build is not asked to choose");
      await runAll(host, db, T0);
      const state = JSON.parse((await host.kv.get(STATE_KEY))!) as { filterKey?: string };
      assert.equal(state.filterKey ?? "", V1_KEYS[year], "the key v1 wrote");
      assert.deepEqual(host.storedItems(KIND).map((i) => i.id).sort(), year ? ["s1", "s2"] : ["s1", "s2", "s3"]);
      assert.equal(await catalogueWanted(host, T0 + 2 * 3_600_000), "sync", "a sync of changes, not a walk of every Scene");
      assert.equal((await health(host)).status, "ok");
    });
  }

  it("is asked when its build never started", async () => {
    const { host } = install({ importFromYear: 2020 });
    assert.equal(await catalogueWanted(host, T0), null);
  });
});
