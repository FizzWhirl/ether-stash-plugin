// Prepared ahead for ThePornDB Favourites (#39): a new Scene of a Favourite ThePornDB Studio or
// Performer, found by ThePornDB's sync or the days of new ThePornDB Scenes, has its Releases looked
// for before anyone plays it, as a StashDB Favourite's new Scene is. A Scene a history walk brings
// is not new. Driven as Ether drives it, through `handle`, with the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { fakeSources } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbPerformer, TpdbScene, TpdbSite } from "../src/theporndb/client.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;
const HOUR = 3_600_000;

const site = (n: number, name: string): TpdbSite => ({ uuid: tpdbUuid(n, 1), id: n, parent_id: null, network_id: null, name, url: null });
const solo = site(30300, "Solo Lounge");
const meadow = site(30301, "Meadow Films");
const ada: TpdbPerformer = { id: tpdbUuid(1, 2), _id: 1, name: "Ada Lane", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };
const bea: TpdbPerformer = { id: tpdbUuid(2, 2), _id: 2, name: "Bea Moss", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };

let next = 1;
/** A Scene released `releasedDaysAgo` before now and added to ThePornDB `createdDaysAgo` before now. */
function scene(title: string, on: TpdbSite, who: TpdbPerformer, releasedDaysAgo: number, createdDaysAgo: number): TpdbScene {
  const n = next++;
  const now = Date.now();
  return {
    ...tpdbScene(n, new Date(now - releasedDaysAgo * DAY).toISOString().slice(0, 10), now - createdDaysAgo * DAY),
    title,
    created: new Date(now - createdDaysAgo * DAY).toISOString(),
    site: on,
    performers: [{ id: tpdbUuid(1000 + n, 3), _id: 1000 + n, name: who.name, parent: who }],
    duration: 1800,
  };
}

/** A ThePornDB-only install whose indexers record every search. */
function install(settings: Record<string, unknown> = {}) {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.sites = [solo, meadow];
  tpdb.performers = [ada, bea];
  const w = thePornDBInstall(tpdb);
  const calls: Record<string, unknown>[] = [];
  w.h.sources = fakeSources({ calls });
  (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, ...settings }) };
  /** Whether a Scene's Releases were looked for. */
  const searched = (title: string) => JSON.stringify(calls).includes(title);
  return { w, tpdb, searched };
}

const favourite = (w: Parameters<typeof stashGraphQL>[0], kind: "Studio" | "Performer", id: string) =>
  stashGraphQL(w, `Update${kind}Favorite`, `mutation Update${kind}Favorite($id: ID!, $favorite: Boolean!) { ${kind.toLowerCase()}Update(input: { id: $id, favorite: $favorite }) { id favorite } }`, { id, favorite: true });

describe("Prepared ahead for ThePornDB Favourites", () => {
  it("a Favourite Performer's new Scene, found by ThePornDB's sync, is prepared ahead; her walked history is not", withClock(T0, async () => {
    const { w, tpdb, searched } = install();
    tpdb.scenes = [scene("Old Times", solo, ada, 10, 10), scene("Other Woman", solo, bea, 1, 0)];
    await favourite(w, "Performer", `tpdb-${ada.id}`);
    await runBackgroundWork(w);
    assert.ok(w.kept().some((i) => i.title === "Old Times"), "her history is walked");
    assert.equal(searched("Old Times"), false, "a walked Scene is not new");

    mock.timers.setTime(Date.now() + 2 * HOUR);
    tpdb.scenes.push(scene("Fresh Start", meadow, ada, 1, 0));
    await runBackgroundWork(w);
    assert.ok(w.kept().some((i) => i.title === "Fresh Start"), "the sync keeps her new Scene");
    assert.ok(searched("Fresh Start"), "and looks for its Releases before anyone plays it");
    assert.equal(searched("Other Woman"), false, "no one's Favourite");
  }));

  it("a Favourite Studio's new Scene among the days of new ThePornDB Scenes is prepared ahead; another Studio's is not", withClock(T0, async () => {
    const { w, tpdb, searched } = install({ newReleaseDays: 2 });
    tpdb.scenes = [scene("Fresh Start", solo, bea, 1, 0), scene("Elsewhere", meadow, bea, 1, 0)];
    await favourite(w, "Studio", `tpdb-${solo.uuid}`);
    await runBackgroundWork(w);
    assert.ok(w.kept().some((i) => i.title === "Elsewhere"), "the day's Scenes are kept");
    assert.ok(searched("Fresh Start"));
    assert.equal(searched("Elsewhere"), false);
  }));
});
