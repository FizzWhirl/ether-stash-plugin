// What to import widened on a ThePornDB-only install (#167): a Tag, a Studio or a type wanted again
// brings the older Scenes that have it, of a Favourite's history and of the Recent days walked
// already. A choice narrowed walks nothing again.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { runBackgroundWork, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbPerformer, TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { outdatedScenes } from "../src/theporndb/outdated.ts";
import { walkDaysAgain, WINDOW_KEY } from "../src/theporndb/widening.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const site = (n: number, name: string): TpdbSite => ({ uuid: tpdbUuid(n, 1), id: n, parent_id: null, network_id: null, name, url: null });
const harbour = site(11, "Harbour Studio");
const meadow = site(12, "Meadow Films");

/** Scene `n` of `on`, `daysAgo` old, someone else in each, with these Tags. */
function scene(n: number, on: TpdbSite, daysAgo: number, tags: string[] = [], type = "Scene"): TpdbScene {
  const who: TpdbPerformer = { id: tpdbUuid(n, 2), _id: n, name: `Person ${n}`, disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };
  return {
    ...tpdbScene(n, dayOf(T0 - daysAgo * DAY), T0 - 90 * DAY),
    type,
    site: on,
    performers: [{ id: tpdbUuid(1000 + n, 3), _id: 1000 + n, name: who.name, parent: who }],
    tags: tags.map((name) => ({ id: 1, uuid: tpdbUuid(1, 4), name }) as unknown as TpdbScene["tags"][number]),
  };
}
const idOf = (s: TpdbScene) => `tpdb-${s.id}`;

function world(settings: Record<string, unknown>) {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.sites = [harbour, meadow];
  const w = thePornDBInstall(tpdb);
  let saved: Record<string, unknown> = { hintProviders: false, theporndbRecentDays: 0, packFavourites: false, ...settings };
  (w.h as unknown as { settings: unknown }).settings = { get: () => saved };
  return {
    ...w,
    holds: (s: TpdbScene) => w.kept().some((i) => i.id === idOf(s)),
    /** The Owner saves What to import with these changes; Background work a day later. */
    save: async (changes: Record<string, unknown>) => {
      saved = { ...saved, ...changes };
      mock.timers.setTime(Date.now() + DAY);
      await runBackgroundWork(w);
    },
    /** The pages of this list asked from here on. */
    asked: (path: string, from = 0) => tpdb.received.slice(from).map((r) => new URL(r.url)).filter((u) => u.pathname === path),
  };
}
const favourite = (w: ReturnType<typeof world>, s: TpdbSite) =>
  stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id } }", { id: `tpdb-${s.uuid}`, favorite: true });

describe("a Favourite's history on ThePornDB, once What to import is widened", () => {
  it("brings the older Scenes of a Tag wanted again, once", withClock(T0, async () => {
    const w = world({ excludeTags: ["Parody"] });
    const all = Array.from({ length: 60 }, (_, i) => scene(i + 1, harbour, 100 + i, i === 50 ? ["Parody"] : []));
    w.tpdb.scenes = all;
    await favourite(w, harbour);
    await runBackgroundWork(w);
    assert.deepEqual(all.filter((s) => !w.holds(s)), [all[50]]);
    await w.save({ excludeTags: [] });
    assert.ok(w.holds(all[50]!));
    const from = w.tpdb.received.length;
    await w.save({ excludeTags: ["Outdoor"] });
    assert.deepEqual(w.asked("/scenes", from).filter((u) => u.searchParams.get("page") === "2"), [], "a Tag left out walks nothing again");
  }));

  it("brings the JAV titles added while they were off", withClock(T0, async () => {
    const w = world({ jav: true });
    const [had, added] = [scene(1, harbour, 100, [], "JAV"), scene(2, harbour, 90, [], "JAV")];
    // Newer ones fill the list's newest page, which the sync reads by the hour.
    const newer = Array.from({ length: 30 }, (_, i) => scene(10 + i, harbour, 10 + i, [], "JAV"));
    w.tpdb.jav = [had];
    await favourite(w, harbour);
    await runBackgroundWork(w);
    assert.ok(w.holds(had));
    await w.save({ jav: false });
    w.tpdb.jav = [...newer, added, had];
    await w.save({});
    assert.ok(!w.holds(added));
    await w.save({ jav: true });
    assert.ok(w.holds(added));
  }));
});

describe("ThePornDB's Recent days, once What to import is widened", () => {
  it("brings the days walked already their Scenes of a Studio wanted again, once", withClock(T0, async () => {
    const w = world({ theporndbRecentDays: 5, excludeStudios: ["Meadow Films"] });
    const [mine, theirs] = [scene(1, harbour, 3), scene(2, meadow, 3)];
    w.tpdb.scenes = [mine, theirs];
    await runBackgroundWork(w);
    assert.deepEqual([w.holds(mine), w.holds(theirs)], [true, false]);
    await w.save({ excludeStudios: [] });
    assert.ok(w.holds(theirs));
    const from = w.tpdb.received.length;
    await w.save({ excludeStudios: ["Someone Else"] });
    assert.deepEqual(w.asked("/scenes", from).map((u) => u.searchParams.get("date")).filter((d) => d === dayOf(T0 - 2 * DAY)), []);
  }));

  it("reads only the list of a type switched on", withClock(T0, async () => {
    const w = world({ theporndbRecentDays: 5 });
    const title = scene(1, harbour, 3, [], "JAV");
    w.tpdb.jav = [title];
    await runBackgroundWork(w);
    const from = w.tpdb.received.length;
    await w.save({ jav: true });
    assert.ok(w.holds(title));
    const days = (path: string) => w.asked(path, from).map((u) => u.searchParams.get("date")).filter((d) => d === dayOf(T0 - 3 * DAY)).length;
    assert.deepEqual([days("/jav"), days("/scenes")], [1, 0]);
  }));

  it("loses no request to walk the days again made while a step of theirs is under way", withClock(T0, async () => {
    const w = world({ theporndbRecentDays: 5 });
    const mine = scene(1, harbour, 3);
    w.tpdb.scenes = [mine];
    await runBackgroundWork(w);
    // A new day to walk; the sync passes changes over while its page is asked for.
    mock.timers.setTime(Date.now() + DAY);
    w.tpdb.scenes = [{ ...mine, title: "Changed since" }];
    let asked = false;
    const fetch = w.tpdb.fetch.bind(w.tpdb);
    w.tpdb.fetch = async (r) => {
      if (!asked && new URL(r.url).searchParams.get("date") === dayOf(T0)) {
        asked = true;
        await walkDaysAgain(w.h, ["scenes"]);
      }
      return fetch(r);
    };
    await runBackgroundWork(w);
    assert.ok(asked);
    assert.equal(w.kept().find((i) => i.id === idOf(mine))?.title, "Changed since");
  }));

  it("notes a held Scene a day walked again finds under another Studio, for the Merge", withClock(T0, async () => {
    const w = world({ theporndbRecentDays: 30 });
    const mine = scene(1, harbour, 3);
    w.tpdb.scenes = [mine];
    await runBackgroundWork(w);
    // Moved, and not in the list of changes: the day is walked again at 7 days old.
    w.tpdb.scenes = [{ ...mine, site: meadow }];
    mock.timers.setTime(Date.now() + 5 * DAY);
    await runBackgroundWork(w);
    assert.deepEqual(Object.keys(await outdatedScenes(w.h.kv)), [idOf(mine)]);
  }));

  it("walks nothing again on an install whose days were walked before their choices were noted", withClock(T0, async () => {
    const w = world({ theporndbRecentDays: 5 });
    w.tpdb.scenes = [scene(1, harbour, 3)];
    await runBackgroundWork(w);
    const { with: _with, ...before } = JSON.parse((await w.h.kv.get(WINDOW_KEY))!) as Record<string, unknown>;
    await w.h.kv.put(WINDOW_KEY, JSON.stringify(before));
    const from = w.tpdb.received.length;
    await runBackgroundWork(w);
    assert.deepEqual(w.asked("/scenes", from), []);
    // Noted then: the next widening counts.
    await w.save({ excludeTags: ["Parody"] });
    const again = w.tpdb.received.length;
    await w.save({ excludeTags: [] });
    assert.ok(w.asked("/scenes", again).some((u) => u.searchParams.get("date") === dayOf(T0 - 3 * DAY)));
  }));
});
