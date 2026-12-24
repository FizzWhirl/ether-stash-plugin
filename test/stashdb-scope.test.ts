// StashDB's Scope (docs/stashdb-scopes/spec.md, "Scopes"; tickets #60, #113): the Owner chooses the
// whole of StashDB, from a year on, or Recent days only at set-up, with no default. With a StashDB
// key and no Scope chosen, before a build or after one, nothing is built or synced, and the Owner is
// told so.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { handle } from "../src/plugin.ts";
import { catalogueStep, catalogueWanted, STATE_KEY } from "../src/catalogue/job.ts";
import { STATUS_KEY } from "../src/catalogue/integration.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { removalTask } from "../src/scope/removal.ts";
import { STATUS_PAGE, type StatusPage } from "../src/status/page.ts";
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
    ["no Scope, a year saved", { importFromYear: 2020 }],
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

  // The year's default was 0 before it was 2020, and Ether stored it with any save.
  it("says the year is what is missing when \"From a year on\" is chosen and the stored year is 0", async () => {
    const YEAR = "Set Released from (year) in the StashDB tab of settings, then press Build the Catalogue";
    const { host, set } = install({ stashdbScope: "fromYear", importFromYear: 0 });
    assert.equal((await post(host, "/ether/action/setup-build")).detail, `${YEAR}.`);
    assert.equal((await post(host, "/ether/v1/setup/build")).detail, `${YEAR}.`);
    assert.equal(await catalogueWanted(host, T0), null, "the build is not wanted");
    assert.match((await health(host)).reason, /Set Released from \(year\) in the StashDB tab/);
    assert.doesNotMatch((await health(host)).reason, /Choose StashDB's Scope/);
    const page = (await handle({ method: "GET", path: STATUS_PAGE }, host)).body as unknown as StatusPage;
    assert.equal(page.data.setup.find((r) => r.key === "import")?.value, `${YEAR}. A smaller Scope later removes untouched Scenes.`);
    set({ importFromYear: 2024 });
    assert.equal((await post(host, "/ether/action/setup-build")).ok, true);
    assert.equal(await catalogueWanted(host, T0), "first");
  });

  it("shows a finished install whose year is 0 what its Scope waits for", async () => {
    const { host } = install({ stashdbScope: "fromYear", importFromYear: 0 }, { version: 1, scenesSince: "2026-11-22T10:00:00Z", editsSince: null, run: null, lastFinished: "2026-11-22T10:00:00Z", lastError: null });
    await host.kv.put("setup/progress", JSON.stringify({ v: 1, buildStarted: 1, buildFinished: 1 }));
    const page = (await handle({ method: "GET", path: STATUS_PAGE }, host)).body as unknown as StatusPage;
    assert.equal(page.data.catalogue.find((r) => r.key === "scope")?.value, "From a year on, with no year set: nothing is built until it is");
  });

  it("builds from 2020 when \"From a year on\" is chosen and no year was ever saved, as the settings show it", async () => {
    const { host } = install({ stashdbScope: "fromYear" });
    assert.equal((await post(host, "/ether/action/setup-build")).ok, true);
    assert.equal(await catalogueWanted(host, T0), "first");
  });

  describe("a save", () => {
    const save = async (host: MemoryHost, values: Record<string, unknown>) =>
      ((await handle({ method: "POST", path: "/ether/configure", body: values }, host)).body as unknown as { errors: Record<string, string> }).errors;
    const REFUSED = { importFromYear: "Set a year from 1900 to 2100." };

    it("choosing \"From a year on\" is refused with a year no Scene has, at the year", async () => {
      const { host } = install({ stashdbScope: "whole", importFromYear: 0 });
      assert.deepEqual(await save(host, { stashdbScope: "fromYear", importFromYear: 0 }), REFUSED);
      assert.deepEqual(await save(host, { stashdbScope: "fromYear", importFromYear: 20 }), REFUSED);
      assert.deepEqual(await save(host, { stashdbScope: "fromYear", importFromYear: 1999 }), {});
    });

    it("of anything else goes through with the 0 an earlier build stored, so the other settings can still be changed", async () => {
      const { host } = install({ stashdbScope: "fromYear", importFromYear: 0, minMinutes: 0 });
      assert.deepEqual(await save(host, { stashdbScope: "fromYear", importFromYear: 0, minMinutes: 5 }), {});
      assert.deepEqual(await save(host, { stashdbScope: "whole", importFromYear: 0 }), {});
      assert.deepEqual(await save(host, { stashdbScope: "fromYear", importFromYear: 12 }), REFUSED);
    });
  });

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

describe("the Catalogue's key for each Scope", () => {
  // What `catalogue/state` holds of What to import (`filterKey`): an equal key is what keeps a sync from walking every Scene.
  for (const [what, settings, key, held] of [
    ["from a year on", { stashdbScope: "fromYear", importFromYear: 2020 }, 'keep=;drop=;scope={"y":2020,"m":0,"a":0,"b":0,"t":[],"s":[]}', ["s1", "s2"]],
    ["the whole", { stashdbScope: "whole", importFromYear: 2020 }, "", ["s1", "s2", "s3"]],
  ] as const) {
    it(`${what}: builds its Scenes, then syncs changes and walks nothing again`, async () => {
      const db = new FakeStashDB();
      db.scenes = [dated(1, 1), dated(2, 900), dated(3, 3000)];
      const { host } = install(settings);
      await runAll(host, db, T0);
      const state = JSON.parse((await host.kv.get(STATE_KEY))!) as { filterKey?: string };
      assert.equal(state.filterKey ?? "", key);
      assert.deepEqual(host.storedItems(KIND).map((i) => i.id).sort(), held);
      assert.equal(await catalogueWanted(host, T0 + 2 * 3_600_000), "sync", "a sync of changes, not a walk of every Scene");
      assert.equal((await health(host)).status, "ok");
    });
  }
});

describe("a Scope cleared after a build", () => {
  const catalogueRow = async (h: MemoryHost, key: string) => ((await handle({ method: "GET", path: STATUS_PAGE }, h)).body as unknown as StatusPage).data.catalogue.find((r) => r.key === key)?.value;

  for (const [what, cleared] of [
    ["cleared", { stashdbScope: null }],
    ["cleared with a year still saved", { stashdbScope: null, importFromYear: 2020 }],
    ["unknown", { stashdbScope: "all" }],
  ] as const) {
    it(`${what}: syncs, looks up and removes nothing, and the Owner is told to choose`, async () => {
      const db = new FakeStashDB();
      db.scenes = [dated(1, 1), dated(2, 900)];
      const { host, set } = install({ stashdbScope: "whole" });
      await runAll(host, db, T0);
      const later = T0 + 2 * 3_600_000;
      assert.equal(await catalogueWanted(host, later), "sync");

      set(cleared);
      assert.equal(await catalogueWanted(host, later), null, "no sync");
      assert.equal((await post(host, "/ether/action/setup-build")).ok, false);
      assert.equal(await removalTask.runNow(host, later), false, "no removal pass");
      assert.deepEqual(host.storedItems(KIND).map((i) => i.id).sort(), ["s1", "s2"]);
      const page = await health(host);
      assert.deepEqual([page.status, /Choose StashDB's Scope/.test(page.reason)], ["attention", true]);
      assert.equal(await catalogueRow(host, "scope"), "Not chosen: nothing is built until it is");
      assert.equal(await catalogueRow(host, "next"), "Waits for StashDB's Scope");

      set({ stashdbScope: "whole" });
      assert.equal(await catalogueWanted(host, later), "sync", "chosen again, it goes on where it was");
    });
  }

  it("in the middle of a build: the build waits, StashDB's card stops saying it is loading, and choosing again carries on", async () => {
    const db = new FakeStashDB();
    db.scenes = [dated(1, 1), dated(2, 2), dated(3, 3)];
    db.cap = 1; // a page a Scene, so the build takes several steps
    const { host, set } = install({ stashdbScope: "whole" });
    await host.kv.put("catalogue/build", "yes");
    await catalogueStep(host, { stashdb: db, now: () => iso(T0) });
    const card = async () => (JSON.parse((await host.kv.get(STATUS_KEY))!) as { health: string }).health;
    assert.equal(await card(), "loading");
    set({ stashdbScope: null });
    assert.equal(await catalogueWanted(host, T0), null);
    assert.equal(await card(), "ok");
    set({ stashdbScope: "whole" });
    assert.equal(await catalogueWanted(host, T0), "first");
  });
});
