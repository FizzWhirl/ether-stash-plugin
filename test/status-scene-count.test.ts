// The Status page's "Scenes in Ether" (#211; "Scenes in the Catalogue" until #209). On live 2026-12-16 it read 41,577, the
// Scene counts' size from the build 16 hours before, while Ether's drawer said 41,675: a sync adds
// its new Scenes to the counts but the size they report stays the walk's, and Scenes removed or
// made by the folder scan are not followed at all. So the page asks Ether for its own count as it
// opens (#196: Scenes looked up between two syncs were missing from the last sync's), and the last
// finished sync's stands in when Ether does not answer. Driven through the catalogue job and the page, as Ether runs them.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { catalogueStep, type JobStep } from "../src/catalogue/job.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { statusPage } from "../src/status/page.ts";
import type { StashDB } from "../src/stashdb/client.ts";
import { FakeStashDB, fakeWith, iso, MIN, T0 } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { runBackgroundWork, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbSite } from "../src/theporndb/client.ts";
import { value } from "./status-helpers.ts";

function hostWith(): MemoryHost {
  const host = new MemoryHost();
  host.secrets.set(API_KEY_SECRET, "key");
  (host as unknown as { settings: { get(): unknown } }).settings = { get: () => ({ stashdbScope: "whole" }) };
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

const scenesRow = async (host: MemoryHost, now: number) => value((await statusPage(host, now)).data.catalogue, "scenes");

/** A Scene the folder scan wrote between two syncs: a Local Scene, which no sync counts. */
const localScene = { id: "local-9e107d9d372bb6826bd81d3542a419d6", level: "scene", playable: true, title: "Holiday at the Lake" };

describe("Scenes in Ether, on the Status page", () => {
  it("is Ether's own count when the last sync finished: what the sync added and what a scan made since the build", async () => {
    const host = hostWith();
    const clock = { t: T0 };
    const db = fakeWith(300);
    await runJob(host, db, clock);
    assert.equal(await scenesRow(host, clock.t), "300");

    clock.t += 120 * MIN;
    db.scenes.push(FakeStashDB.scene(300, clock.t - MIN), FakeStashDB.scene(301, clock.t - 2 * MIN));
    await host.kinds.upsert("scene", [localScene]);
    await runJob(host, db, clock);
    assert.equal(host.storedItems("scene").length, 303);
    assert.equal(await scenesRow(host, clock.t), "303");
  });

  it("counts the Scenes that came since the last sync", async () => {
    const host = hostWith();
    const clock = { t: T0 };
    await runJob(host, fakeWith(300), clock);
    await host.kinds.upsert("scene", [localScene]);
    assert.equal(await scenesRow(host, clock.t), "301");
  });

  it("asks Ether once a finished sync and once a page, for one item", async () => {
    const host = hostWith();
    const clock = { t: T0 };
    const db = fakeWith(300);
    await runJob(host, db, clock);
    const asked: number[] = [];
    const items = host.kinds.items.bind(host.kinds);
    (host.kinds as { items: typeof items }).items = (kind, cursor, limit) => (asked.push(limit), items(kind, cursor, limit));
    clock.t += 120 * MIN;
    await runJob(host, db, clock);
    assert.deepEqual(asked, [1]);
    await scenesRow(host, clock.t);
    assert.deepEqual(asked, [1, 1], "its total comes with one item, however many there are");
  });

  it("keeps the last count when Ether does not answer, and the sync still finishes", async () => {
    const host = hostWith();
    const clock = { t: T0 };
    const db = fakeWith(300);
    await runJob(host, db, clock);
    (host.kinds as { items: unknown }).items = () => {
      throw new Error("pluginitems: unavailable");
    };
    clock.t += 120 * MIN;
    db.scenes.push(FakeStashDB.scene(300, clock.t - MIN));
    const steps = await runJob(host, db, clock);
    assert.match(steps.at(-1)!.progress, /^Synced StashDB: \d+ Scenes updated/);
    assert.equal(await scenesRow(host, clock.t), "300");
  });
});

// A throwaway ThePornDB-only install, 2026-12-19: holding 112 Scenes, its page said "Scenes in
// Ether: None yet", "Scenes Available: None yet" and "Scenes are being counted". The Scene counts
// were only ever the StashDB build's; ThePornDB's keeps never reached them.
describe("Scenes in Ether and Scenes Available, on a ThePornDB-only install", () => {
  const T1 = Date.parse("2026-12-18T10:00:00Z");
  const DAY = 86_400_000;
  const site: TpdbSite = { uuid: tpdbUuid(5070, 1), id: 5070, parent_id: null, network_id: null, name: "Harbour Lights", url: null };
  const sceneOf = (i: number) => ({ ...tpdbScene(i, new Date(T1 - i * DAY).toISOString().slice(0, 10), T1 - DAY), site });
  const page = async (w: { h: MemoryHost }) => (await statusPage(w.h, Date.now())).data;

  it("follows the Scenes ThePornDB keeps", withClock(T1, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    tpdb.sites = [site];
    tpdb.scenes = Array.from({ length: 30 }, (_, i) => sceneOf(i + 1));
    const w = thePornDBInstall(tpdb);
    await stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id: `tpdb-${site.uuid}`, favorite: true });
    await runBackgroundWork(w);
    assert.equal(w.kept().length, 30);

    // Counted within the hour, by ThePornDB's sync.
    mock.timers.setTime(Date.now() + 61 * MIN);
    await runBackgroundWork(w);
    let data = await page(w);
    assert.equal(value(data.catalogue, "scenes"), "30");
    assert.equal(value(data.playing, "available"), "0");

    // A new Scene of the Studio (the hourly read of its newest page keeps it) and a Local Scene the
    // folder scan made: both counted by the next run.
    tpdb.scenes.push({ ...tpdbScene(31, new Date(Date.now()).toISOString().slice(0, 10), Date.now()), site });
    await w.h.kinds.upsert("scene", [{ ...localScene, fields: { availability: "yes" } }]);
    mock.timers.setTime(Date.now() + 61 * MIN);
    await runBackgroundWork(w);
    assert.equal(w.kept().length, 32);
    data = await page(w);
    assert.equal(value(data.catalogue, "scenes"), "32");
    assert.equal(value(data.playing, "available"), "1");
  }));
});
