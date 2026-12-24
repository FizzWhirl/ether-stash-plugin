// Favourites in a ThePornDB-only install (#8): a Viewer favouriting a ThePornDB Studio or Performer
// in StashFlow has their whole ThePornDB history walked into the Catalogue in Background work,
// newest first, at ThePornDB's pace; unfavouriting stops the walk and leaves what was kept.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { runBackgroundWork, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbPerformer, TpdbScene, TpdbSite } from "../src/theporndb/client.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;

const site = (n: number, name: string, network?: TpdbSite): TpdbSite => ({
  uuid: tpdbUuid(n, 1), id: n, parent_id: network?.id ?? null, network_id: network?.id ?? null, name, url: null,
  ...(network ? { network, parent: network } : {}),
});
const network = site(10, "Blue Network");
const harbour = site(11, "Harbour Studio", network);
const meadow = site(12, "Meadow Films");
const performer = (n: number, name: string): TpdbPerformer => ({ id: tpdbUuid(n, 2), _id: n, name, disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } });
const ada = performer(1, "Ada Lane");
const bea = performer(2, "Bea Moss");

/** Scene `n` on `on`, dated `daysAgo` before today, created the day after; with these Performers. */
function scene(n: number, on: TpdbSite, daysAgo: number, ...with_: TpdbPerformer[]): TpdbScene {
  const date = new Date(T0 - daysAgo * DAY).toISOString().slice(0, 10);
  return {
    ...tpdbScene(n, date, T0 - DAY),
    created: new Date(T0 - (daysAgo - 1) * DAY).toISOString(),
    site: on,
    performers: with_.map((p, i) => ({ id: tpdbUuid(1000 + n * 10 + i, 3), _id: 1000 + n * 10 + i, name: p.name, parent: p })),
  };
}

/** 60 Scenes of the network's studio over 60 days (three pages of 25), Ada in every tenth; 5 of Meadow's with Ada. */
function world() {
  const tpdb = new FakeThePornDB(() => Date.now());
  const harbours = Array.from({ length: 60 }, (_, i) => scene(i + 1, harbour, i + 1, ...(i % 10 === 0 ? [ada] : [bea])));
  const meadows = Array.from({ length: 5 }, (_, i) => scene(100 + i, meadow, 3 * i + 2, ada));
  tpdb.scenes = [...harbours, ...meadows];
  tpdb.sites = [network, harbour, meadow];
  tpdb.performers = [ada, bea];
  const w = thePornDBInstall(tpdb);
  // The walk's requests alone: a Favourite's Packs (#39) would take ThePornDB's turns as well.
  (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, theporndbRecentDays: 0, packFavourites: false }) };
  return { w, harbours, meadows };
}

const keptIds = (w: ReturnType<typeof thePornDBInstall>) => new Set(w.kept().map((i) => i.id));
const idOf = (s: TpdbScene) => `tpdb-${s.id}`;

async function favourite(w: ReturnType<typeof thePornDBInstall>, kind: "Studio" | "Performer", id: string, on = true, viewer = "12") {
  const data = await stashGraphQL(w, `Update${kind}Favorite`, `mutation Update${kind}Favorite($id: ID!, $favorite: Boolean!) { ${kind.toLowerCase()}Update(input: { id: $id, favorite: $favorite }) { id favorite } }`, { id, favorite: on }, viewer);
  return data[`${kind.toLowerCase()}Update`] as { id: string; favorite: boolean };
}

describe("Favourites in a ThePornDB-only install", () => {
  it("imports a Favourite Studio's whole history, newest first", withClock(T0, async () => {
    const { w, harbours, meadows } = world();
    assert.equal((await favourite(w, "Studio", `tpdb-${network.uuid}`)).favorite, true);

    // One request in (after New releases' read of the indexers, #9, and Recheck, #161), what is kept is the newest page.
    await runBackgroundWork(w, 4);
    assert.deepEqual([...keptIds(w)].sort(), harbours.slice(0, 25).map(idOf).sort(), "the newest 25 first");

    await runBackgroundWork(w);
    const all = keptIds(w);
    assert.ok(harbours.every((s) => all.has(idOf(s))), "every Scene of the network's studio");
    assert.ok(!meadows.some((s) => all.has(idOf(s))), "no other Studio's");
    assert.equal(w.tpdb.tooMany, 0, "never past ThePornDB's pace");
  }));

  it("imports a Favourite Performer's Scenes from every Studio", withClock(T0, async () => {
    const { w, harbours, meadows } = world();
    await favourite(w, "Performer", `tpdb-${ada.id}`);
    await runBackgroundWork(w);
    const ids = [...keptIds(w)].sort();
    const hers = [...harbours.filter((_, i) => i % 10 === 0), ...meadows].map(idOf).sort();
    assert.deepEqual(ids, hers);

    const listed = await stashGraphQL(w, "FindScenes", "query FindScenes($scene_filter: SceneFilterType) { findScenes(scene_filter: $scene_filter) { count } }", {
      scene_filter: { performers: { value: [`tpdb-${ada.id}`], modifier: "INCLUDES" } },
    });
    assert.equal((listed.findScenes as { count: number }).count, 11, "StashFlow lists them on her page");
  }));

  it("stops walking when unfavourited, and keeps what it kept", withClock(T0, async () => {
    const { w, harbours } = world();
    await favourite(w, "Studio", `tpdb-${network.uuid}`);
    // New releases' read of the indexers (#9) and Recheck (#161), then the walk's first page.
    await runBackgroundWork(w, 4);
    const before = keptIds(w);
    assert.equal(before.size, 25);

    await favourite(w, "Studio", `tpdb-${network.uuid}`, false);
    // The walk's pages; the sync's reads (#11: `/changes`, a held Scene by id) are not the walk's.
    const walked = () => w.tpdb.received.filter((r) => new URL(r.url).pathname === "/scenes").length;
    const asked = walked();
    await runBackgroundWork(w);
    assert.deepEqual(keptIds(w), before, "nothing more, nothing dropped");
    assert.ok(walked() - asked <= 1, "at most the request already under way");
  }));

  it("keeps walking while another Viewer still favours it", withClock(T0, async () => {
    const { w, harbours } = world();
    await favourite(w, "Studio", `tpdb-${network.uuid}`);
    await favourite(w, "Studio", `tpdb-${network.uuid}`, true, "13");
    await favourite(w, "Studio", `tpdb-${network.uuid}`, false);
    await runBackgroundWork(w);
    assert.equal(keptIds(w).size, harbours.length);
  }));

  it("walks past ThePornDB's 10,000-result cap by date", withClock(T0, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    // 10,030 Scenes, five a day, the oldest 30 beyond what one list reaches.
    tpdb.scenes = Array.from({ length: 10_030 }, (_, i) => scene(i + 1, harbour, 1 + Math.floor(i / 5)));
    tpdb.sites = [network, harbour];
    const w = thePornDBInstall(tpdb);
    await favourite(w, "Studio", `tpdb-${harbour.uuid}`);
    await runBackgroundWork(w, 20_000);
    assert.equal(keptIds(w).size, 10_030);
    assert.ok(w.tpdb.received.some((r) => /date_operation=%3C%3D/.test(r.url)), "a second pass from the oldest day reached");
  }));

  it("asks ThePornDB nothing for a StashDB Favourite", withClock(T0, async () => {
    const { w } = world();
    await favourite(w, "Studio", "00000000-0000-4000-8000-0000000000aa");
    await runBackgroundWork(w, 10);
    assert.equal(w.tpdb.received.length, 0);
  }));
});

