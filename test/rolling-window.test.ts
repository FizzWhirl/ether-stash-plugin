// The Rolling window (#67, spec docs/stashdb-scopes/spec.md, "The Rolling window and removal"): a
// Scene of a Catalogue source that nobody Touched, outside the Scope, not dated within the Rolling
// window or the Recent days and with no lookup record within the Rolling window, is removed by
// Background work's daily pass "Removing untouched Scenes". A Touched Scene is never removed.
// Driven as Ether drives it, through `handle`, on a ThePornDB-only install and with StashDB's key.
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { KIND } from "../src/catalogue/kind.ts";
import type { KindItemInput } from "../src/host.ts";
import { handle } from "../src/plugin.ts";
import { withLocalFile } from "../src/local/file-marks.ts";
import { LocalFileStore } from "../src/local/store.ts";
import { updatePackFileMatch } from "../src/playback/pack-match-record.ts";
import { DUE_PAGE, MOST_DUE_PAGES, readDueList, readDuePage, SWEEP_MS, SWEEP_PAGES } from "../src/scope/due.ts";
import { noteLookedUp } from "../src/scope/seen.ts";
import { EtherStores } from "../src/testing/ether-stores.ts";
import { tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { runBackgroundWork, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import { writePair } from "../src/theporndb/performer-pair-store.ts";
import { noteMergedInto } from "../src/theporndb/merged.ts";
import { noteStudioTwin } from "../src/theporndb/stashdb-lists.ts";
import { localSceneId } from "../src/catalogue/scene-id.ts";
import { catalogueStep } from "../src/catalogue/job.ts";
import { lateScenes, noteLate } from "../src/catalogue/late-scenes.ts";
import { removalTask, STATE_KEY } from "../src/scope/removal.ts";
import { statusPage } from "../src/status/page.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, iso, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import type { TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { keepThePornDBScenes } from "../src/theporndb/keep.ts";
import { sceneFromThePornDB } from "../src/theporndb/source.ts";

const T0 = Date.parse("2026-12-19T10:00:00Z");
const DAY = 86_400_000;
const site: TpdbSite = { uuid: tpdbUuid(40, 1), id: 40, parent_id: null, network_id: null, name: "Only Tests", url: "https://onlytests.com" };
const performer = { id: tpdbUuid(7, 2), _id: 7, name: "Ada Test", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };
const scene = (n: number, date: string): TpdbScene => ({ ...tpdbScene(n, date), site, performers: [{ id: tpdbUuid(1000 + n, 3), _id: 1000 + n, name: "Ada Test", parent: performer }] });
const otherSite: TpdbSite = { uuid: tpdbUuid(50, 1), id: 50, parent_id: null, network_id: null, name: "Other Tests", url: null };
/** A Scene of another Studio and Performer. */
const other = (n: number, date: string): TpdbScene => ({ ...tpdbScene(n, date), site: otherSite, performers: [{ id: tpdbUuid(2000 + n, 3), _id: 2000 + n, name: "Bea Other" }] as TpdbScene["performers"] });
const ID = (n: number) => `tpdb-${tpdbUuid(n)}`;
const days = (k: number) => mock.timers.setTime(Date.now() + k * DAY);

async function install(settings: Record<string, unknown> = {}, scenes: TpdbScene[] = [scene(1, "2026-12-10"), scene(2, "2019-05-01")]) {
  const w = thePornDBInstall();
  (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, theporndbRecentDays: 0, ...settings }) };
  const ether = new EtherStores(w.h);
  Object.assign(w.h.kinds as unknown as Record<string, unknown>, { state: ether.state, played: ether.played, rate: ether.rate, favorite: ether.favorite, favorites: ether.favorites, playlists: ether.playlists, playlist: ether.playlist, playlistUpdate: ether.playlistUpdate });
  await keepThePornDBScenes(w.h, scenes.map(sceneFromThePornDB), Date.now());
  return { ...w, ether };
}
type Install = Awaited<ReturnType<typeof install>>;
const held = (w: Install) => w.kept().map((i) => i.id).sort();
const item = (w: Install, id: string): KindItemInput => w.kept().find((i) => i.id === id)!;

/** A StashFlow request as Viewer `viewer`, Ether's stores answering for them. */
async function gql(w: Install, op: string, query: string, vars: Record<string, unknown>, viewer = "12") {
  w.ether.viewer = viewer;
  try {
    return await stashGraphQL(w, op, query, vars, viewer);
  } finally {
    w.ether.viewer = null;
  }
}
/** StashFlow's version check: a request that reads no Scene. */
const version = (w: Install, viewer: string) => gql(w, "GetVersion", "query GetVersion { version { version } }", {}, viewer);
const anyRequest = (w: Install, viewer: string) => gql(w, "FindScenes", "query FindScenes { findScenes { count } }", {}, viewer);
/**
 * Background work on two days running: a Scene past its last day goes only once a due list named it
 * a day before, for the Viewers' sweeps, so the first pass lists it and the second removes it.
 */
async function twoPasses(w: { h: MemoryHost }, calls = 400, visit?: () => Promise<unknown>) {
  await runBackgroundWork(w, calls);
  // A Viewer whose sweep ran within the week reads the list before its Scenes go.
  await visit?.();
  days(1);
  await runBackgroundWork(w, calls);
}
/** Every Scene the published due list names. */
async function dueIds(w: { h: MemoryHost }): Promise<string[]> {
  const list = await readDueList(w.h.kv);
  if (!list) return [];
  const pages = await Promise.all(list.lasts.map((_, n) => readDuePage(w.h.kv, list.gen, n)));
  return pages.flat().sort();
}
const event = (name: string, id: string) => ({ id: `e-${id}`, name, at: new Date().toISOString(), payload: { viewerId: 0, titleKey: "9005000000000001", state: "watched", itemRef: `pk:community.fizzwhirl.adult-scenes:scene:${id}` } });

describe("The Rolling window", () => {
  it(
    "a Scene removed while it waited to be saved again is not brought back",
    withClock(T0, async () => {
      const w = await install();
      await noteLate(w.h.kv, { written: [], late: [{ id: ID(2) }], untried: [] }, Date.now() + 3 * DAY);
      await twoPasses(w);
      assert.deepEqual(held(w), [ID(1)], "nobody touched Scene 2");
      assert.deepEqual(await lateScenes(w.h.kv), {});
      days(3);
      await runBackgroundWork(w);
      assert.ok(!held(w).includes(ID(2)));
    }),
  );

  it(
    "a looked-up Scene left alone past the Rolling window is removed; one dated or looked up within it stays",
    withClock(T0, async () => {
      const w = await install({ keepUntouchedDays: 10 });
      // Scene 2 (2019) was looked up today, on a page of others; Scene 1 is dated 9 days ago.
      await noteLookedUp(w.h, [11, 12, 2, 13, 14, 15].map(ID));
      await runBackgroundWork(w);
      assert.deepEqual(held(w), [ID(1), ID(2)].sort(), "both within the window");
      const rows = (await statusPage(w.h)).data.catalogue;
      assert.equal(rows.find((r) => r.key === "looked-up")?.value, "1 (counted just now)", "the Status page: Scene 2 looked up and kept");
      assert.equal(rows.find((r) => r.key === "scope"), undefined, "no StashDB key, no StashDB Scope");
      days(5);
      await noteLookedUp(w.h, [ID(2)]);
      await twoPasses(w);
      assert.deepEqual(held(w), [ID(2)], "Scene 1's date is past the window: due, then removed");
      days(8);
      await runBackgroundWork(w);
      assert.deepEqual(held(w), [ID(2)], "looked up 9 days ago");
      days(2);
      await runBackgroundWork(w);
      assert.deepEqual(held(w), [], "left alone past the window");
    }),
  );

  // Each touch is given to Scene 2 (dated 2019), looked up today; Scene 3, of another Studio and Performer, is looked up too and left alone.
  const parentSite: TpdbSite = { uuid: tpdbUuid(41, 1), id: 41, parent_id: null, network_id: null, name: "Tests Network", url: null };
  const subSite: TpdbSite = { uuid: tpdbUuid(42, 1), id: 42, parent_id: 41, network_id: null, name: "Tests Sub", url: null, parent: parentSite };
  const touches: [string, (w: Install) => unknown][] = [
    ["played in StashFlow", (w) => gql(w, "SceneAddPlay", "mutation SceneAddPlay($id: ID!) { sceneAddPlay(id: $id) { count } }", { id: ID(2) })],
    ["rated in StashFlow", (w) => gql(w, "SceneUpdate", "mutation SceneUpdate($input: SceneUpdateInput!) { sceneUpdate(input: $input) { id } }", { input: { id: ID(2), rating100: 60 } })],
    ["played in Ether's own apps", (w) => handle({ method: "POST", path: "/ether/event", body: { events: [event("viewer.watch.watched", ID(2))] } }, w.h)],
    ["starred in Ether", async (w) => (w.ether.set("40", ID(2), { favorite: true }), anyRequest(w, "40"))],
    ["in an Ether playlist", async (w) => (w.ether.addPlaylist("40", "Later", [ID(2)]), anyRequest(w, "40"))],
    ["with a Local file", (w) => w.h.kinds.upsert(KIND, [withLocalFile(item(w, ID(2)))])],
    ["with a Missing Local file still waiting", (w) => new LocalFileStore(w.h.kv).put({ root: "/media", path: "b.mp4", size: 1, state: "missing", was: "identified", sceneId: ID(2), seenAt: Date.now(), missingSince: Date.now() })],
    ["in a Pack", (w) => updatePackFileMatch(w.h, "pack-1", { "0": [0.9, ID(2)] })],
    ["of a Favourite Performer", (w) => w.h.kv.put("favourites/12", JSON.stringify({ performer: [`tpdb-${tpdbUuid(7, 2)}`], studio: [] }))],
    [
      "of a Favourite Performer paired with a StashDB Performer",
      async (w) => {
        const stash = "6a1f0c52-0000-4000-8000-00000000bb07";
        await writePair(w.h.kv, `tpdb-${tpdbUuid(7, 2)}`, { id: stash, name: "Ada Test", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } as never, Date.now());
        await w.h.kv.put("favourites/12", JSON.stringify({ performer: [`tpdb-${tpdbUuid(7, 2)}`], studio: [] }));
      },
    ],
    ["of a Favourite Studio", (w) => w.h.kv.put("favourites/12", JSON.stringify({ performer: [], studio: [`tpdb-${tpdbUuid(40, 1)}`] }))],
    [
      "of a Favourite parent Studio's sub-Studio",
      async (w) => {
        await keepThePornDBScenes(w.h, [sceneFromThePornDB({ ...scene(2, "2019-05-01"), site: subSite })], Date.now());
        await w.h.kv.put("favourites/12", JSON.stringify({ performer: [], studio: [`tpdb-${tpdbUuid(41, 1)}`] }));
      },
    ],
  ];
  for (const [what, touch] of touches) {
    it(
      `a Scene ${what} is never removed`,
      withClock(T0, async () => {
        const w = await install({ keepUntouchedDays: 10 }, [scene(2, "2019-05-01"), other(3, "2019-05-02")]);
        await noteLookedUp(w.h, [ID(2), ID(3)]);
        await touch(w);
        // At most 400 calls: a paired Performer's Favourite keeps Favourites' Packs asking for StashDB, which this install lacks.
        days(40);
        await twoPasses(w);
        assert.deepEqual(held(w), [ID(2)]);
        days(400);
        await twoPasses(w);
        assert.deepEqual(held(w), [ID(2)], "a year on");
      }),
    );
  }

  it(
    "a Scene rated in Ether is seen by the Viewer's sweep while it is due, the day before it would go, and kept",
    withClock(T0, async () => {
      const w = await install({ keepUntouchedDays: 10 }, [scene(2, "2019-05-01"), scene(3, "2019-05-02")]);
      await noteLookedUp(w.h, [ID(2), ID(3)]);
      days(9);
      await runBackgroundWork(w);
      assert.deepEqual(await dueIds(w), [ID(2), ID(3)].sort(), "both go the day after tomorrow");
      w.ether.set("40", ID(2), { rating: 8 });
      await anyRequest(w, "40");
      days(2);
      await runBackgroundWork(w);
      assert.deepEqual(held(w), [ID(2)]);
    }),
  );

  it(
    "a dropped Favourite's Scenes go at the next pass unless Touched otherwise or opened within the window",
    withClock(T0, async () => {
      const w = await install({ keepUntouchedDays: 10 }, [scene(1, "2019-01-01"), scene(2, "2019-01-02"), scene(3, "2019-01-03")]);
      const star = (on: boolean) => gql(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id } }", { id: `tpdb-${tpdbUuid(40, 1)}`, favorite: on });
      await star(true);
      await gql(w, "SceneAddPlay", "mutation SceneAddPlay($id: ID!) { sceneAddPlay(id: $id) { count } }", { id: ID(2) });
      days(30);
      await runBackgroundWork(w);
      assert.deepEqual(held(w), [1, 2, 3].map(ID).sort(), "a Favourite's");
      await noteLookedUp(w.h, [ID(3)]);
      await star(false);
      days(1);
      await twoPasses(w, 400, () => version(w, "12"));
      assert.deepEqual(held(w), [2, 3].map(ID).sort(), "played, opened within the window");
    }),
  );

  it(
    "a Local Scene and a Merged ThePornDB Scene are never removed",
    withClock(T0, async () => {
      const w = await install({ keepUntouchedDays: 10 }, [scene(1, "2019-01-01"), other(2, "2019-01-02")]);
      const local = localSceneId("0123456789abcdef0123456789abcdef");
      await w.h.kinds.upsert(KIND, [{ ...item(w, ID(2)), id: local }]);
      await noteMergedInto(w.h, ID(1), "6a1f0c52-0000-4000-8000-00000000cc01");
      days(30);
      await twoPasses(w);
      assert.deepEqual(held(w), [ID(1), local].sort());
    }),
  );

  // #88: Ether's drawer cannot leave a number empty, so the setting has a real default, 30.
  for (const [what, set] of [
    ["unset", {}],
    ["a 0 saved by an earlier build", { keepUntouchedDays: 0 }],
  ] as const) {
    it(
      `Keep untouched Scenes for ${what} is 30 days, whatever the Recent days`,
      withClock(T0, async () => {
        const w = await install({ theporndbRecentDays: 5, ...set }, [other(1, "2019-01-01")]);
        await noteLookedUp(w.h, [ID(1)]);
        days(20);
        await twoPasses(w);
        assert.deepEqual(held(w), [ID(1)], "looked up 21 days ago: within 30");
        days(10);
        await twoPasses(w);
        assert.deepEqual(held(w), [], "past 30 days");
      }),
    );
  }

  it(
    "an undated Scene never looked up goes at the second pass; Recent days keep a Scene by its date as long as they are longer than the window",
    withClock(T0, async () => {
      const w = await install({ keepUntouchedDays: 5, theporndbRecentDays: 20 }, [{ ...other(1, "2026-12-01"), date: null } as unknown as TpdbScene, other(2, "2026-12-05")]);
      await twoPasses(w);
      assert.deepEqual(held(w), [ID(2)], "dated 15 days ago, within the 20 Recent days");
      days(6);
      await twoPasses(w);
      assert.deepEqual(held(w), [], "22 days old");
    }),
  );

  it(
    "uses StashDB's recentDays for StashDB Scenes and theporndbRecentDays for ThePornDB Scenes",
    withClock(T0, async () => {
      const w = await install({ stashdbScope: "recent", keepUntouchedDays: 5, recentDays: 25, theporndbRecentDays: 5 }, [other(1, "2026-12-05")]);
      w.h.secrets.set(API_KEY_SECRET, "stash-key");
      const stashId = "6a1f0c52-0000-4000-8000-00000000aa01";
      await w.h.kinds.upsert(KIND, [{ id: stashId, level: "scene", title: "Stash 14d", released: Date.parse("2026-12-05T00:00:00Z") / 1000, hints: { date: "2026-12-05", stash: { studio: null, performers: [] } } }]);
      await twoPasses(w);
      assert.deepEqual(held(w), [stashId], "StashDB Scene kept by recentDays: 25; ThePornDB Scene removed past theporndbRecentDays: 5");
    }),
  );
});


describe("The Rolling window never removes a Touched Scene it cannot see (review of 8c4b1a9)", () => {
  /** Every read of a key starting with `prefix` fails while `on()` is true. */
  function failing(w: Install, prefix: string) {
    let on = true;
    const get = w.h.kv.get.bind(w.h.kv);
    w.h.kv.get = (key: string) => {
      if (on && key.startsWith(prefix)) throw new Error("plugins: storage busy");
      return get(key);
    };
    return () => (on = false);
  }

  it(
    "a Watch history read that fails stops the pass: a Scene played long ago stays",
    withClock(T0, async () => {
      const w = await install({ keepUntouchedDays: 10 }, [scene(2, "2019-05-01"), other(3, "2019-05-02")]);
      await noteLookedUp(w.h, [ID(2), ID(3)]);
      await gql(w, "SceneAddPlay", "mutation SceneAddPlay($id: ID!) { sceneAddPlay(id: $id) { count } }", { id: ID(2) });
      days(40);
      const stop = failing(w, "watch/");
      await runBackgroundWork(w, 400);
      assert.ok(held(w).includes(ID(2)), "kept while Watch history cannot be read");
      stop();
      days(1);
      await runBackgroundWork(w, 400);
      days(1);
      await runBackgroundWork(w, 400);
      assert.deepEqual(held(w), [ID(2)], "read again: played, kept; the other gone");
    }),
  );

  it(
    "a Merge record read that fails stops the pass: a Merged ThePornDB Scene stays",
    withClock(T0, async () => {
      const w = await install({ keepUntouchedDays: 10 }, [scene(1, "2019-01-01")]);
      await noteMergedInto(w.h, ID(1), "6a1f0c52-0000-4000-8000-00000000cc01");
      days(40);
      const stop = failing(w, "theporndb/merge/into/");
      await runBackgroundWork(w, 400);
      days(1);
      await runBackgroundWork(w, 400);
      stop();
      assert.deepEqual(held(w), [ID(1)]);
    }),
  );

  it(
    "a compilation whose hints were cut to fit keeps a Favourite Performer from the cut half",
    withClock(T0, async () => {
      const cast = Array.from({ length: 105 }, (_, k) => ({ id: tpdbUuid(3000 + k, 3), _id: 3000 + k, name: `Performer With A Rather Long Stage Name And Another Long Surname And A Middle Name Number ${k}`, parent: { id: tpdbUuid(4000 + k, 2), _id: 4000 + k, name: `Performer With A Rather Long Stage Name And Another Long Surname And A Middle Name Number ${k}`, disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } } }));
      const w = await install({ keepUntouchedDays: 10 }, [{ ...other(1, "2019-01-01"), performers: cast } as TpdbScene, other(2, "2019-01-02")]);
      const hinted = ((item(w, ID(1)).hints as { stash: { performers: { id: string }[] } }).stash.performers).map((p) => p.id);
      const favourite = `tpdb-${tpdbUuid(4100, 2)}`;
      assert.ok(hinted.length < 105 && !hinted.includes(favourite), "the hints were cut, the Favourite with them");
      await w.h.kv.put("favourites/12", JSON.stringify({ performer: [favourite], studio: [] }));
      days(40);
      await runBackgroundWork(w, 400);
      days(1);
      await runBackgroundWork(w, 400);
      assert.deepEqual(held(w), [ID(1)]);
    }),
  );

  it(
    "a Scene written before its parent Studio's id was in the hints is kept while any Studio is a Favourite; one of a Studio with no parent is not",
    withClock(T0, async () => {
      const parent: TpdbSite = { uuid: tpdbUuid(41, 1), id: 41, parent_id: null, network_id: null, name: "Tests Network", url: null };
      const sub: TpdbSite = { uuid: tpdbUuid(42, 1), id: 42, parent_id: 41, network_id: null, name: "Tests Sub", url: null, parent };
      const w = await install({ keepUntouchedDays: 10 }, [{ ...other(1, "2019-01-01"), site: sub }, other(2, "2019-01-02")]);
      // As written before #67: the Studio's parent named (`network`) but not its id.
      const old = item(w, ID(1));
      const stash = (old.hints as { stash: { studio: Record<string, unknown> } }).stash;
      const { parent: _id, ...studio } = stash.studio;
      assert.equal(old.fields?.network, "Tests Network");
      await w.h.kinds.upsert(KIND, [{ ...old, hints: { ...(old.hints as object), stash: { ...stash, studio } } }]);
      await w.h.kv.put("favourites/12", JSON.stringify({ performer: [], studio: [`tpdb-${tpdbUuid(41, 1)}`] }));
      days(40);
      await runBackgroundWork(w, 400);
      days(1);
      await runBackgroundWork(w, 400);
      assert.deepEqual(held(w), [ID(1)]);
    }),
  );

  it(
    "a Favourite StashDB Studio keeps its ThePornDB twin's Scenes while no twin walk is wanted",
    withClock(T0, async () => {
      const w = await install({ keepUntouchedDays: 10 }, [scene(2, "2019-05-01"), other(3, "2019-05-02")]);
      const stashStudio = "6a1f0c52-0000-4000-8000-00000000dd01";
      await noteStudioTwin(w.h.kv, stashStudio, `tpdb-${tpdbUuid(40, 1)}`);
      await w.h.kv.put("favourites/12", JSON.stringify({ performer: [], studio: [stashStudio] }));
      days(40);
      await runBackgroundWork(w, 400);
      days(1);
      await runBackgroundWork(w, 400);
      assert.deepEqual(held(w), [ID(2)]);
    }),
  );
});

describe("The due list, paged (#68)", () => {
  /** `count` more Scenes like Scene 2 (dated 2019, nobody touched them), written to Ether directly. */
  async function writeMany(w: Install, count: number, from = 100_000) {
    const base = item(w, ID(2));
    const ids = Array.from({ length: count }, (_, k) => ID(from + k));
    for (let i = 0; i < ids.length; i += 1_000) await w.h.kinds.upsert(KIND, ids.slice(i, i + 1_000).map((id) => ({ ...base, id })));
    return ids;
  }

  it(
    "more than 500 Scenes go in a day: 1,200 listed today are removed tomorrow",
    withClock(T0, async () => {
      const w = await install({ keepUntouchedDays: 10 }, [scene(2, "2019-05-01")]);
      await writeMany(w, 1_199);
      days(40);
      await runBackgroundWork(w, 400);
      assert.equal((await dueIds(w)).length, 1_200);
      days(1);
      await runBackgroundWork(w, 400);
      assert.deepEqual(held(w), []);
    }),
  );

  it(
    `the list holds ${(MOST_DUE_PAGES * DUE_PAGE).toLocaleString("en")} Scenes a day; those past it wait a day for a sweep`,
    withClock(T0, async () => {
      const w = await install({ keepUntouchedDays: 10 }, [scene(2, "2019-05-01")]);
      await writeMany(w, MOST_DUE_PAGES * DUE_PAGE + 9);
      days(40);
      await runBackgroundWork(w, 1_000);
      assert.equal((await dueIds(w)).length, MOST_DUE_PAGES * DUE_PAGE);
      days(1);
      await runBackgroundWork(w, 1_000);
      assert.equal(held(w).length, 10, "those listed go; the 10 left over wait");
      assert.equal((await dueIds(w)).length, 10);
      days(1);
      await runBackgroundWork(w, 1_000);
      assert.deepEqual(held(w), []);
    }),
  );

  it(
    `a Viewer's sweep reads at most ${SWEEP_PAGES} pages a request and pages through the list over their requests: a Scene rated in Ether on a later page is seen and kept`,
    withClock(T0, async () => {
      const w = await install({ keepUntouchedDays: 10 }, [scene(2, "2019-05-01")]);
      const ids = await writeMany(w, SWEEP_PAGES * DUE_PAGE + 100);
      days(40);
      await runBackgroundWork(w, 400);
      const rated = ids.at(-1)!;
      w.ether.set("40", rated, { rating: 8 });
      const calls: number[] = [];
      const state = w.ether.state;
      (w.h.kinds as unknown as Record<string, unknown>).state = (kind: string, asked: string[]) => (calls.push(asked.length), state(kind, asked));
      await version(w, "40");
      assert.deepEqual(calls, Array(SWEEP_PAGES).fill(DUE_PAGE), "the first request: its pages' worth");
      calls.length = 0;
      await version(w, "40");
      assert.deepEqual(calls, [101], "the next request: the rest");
      calls.length = 0;
      await version(w, "40");
      assert.deepEqual(calls, [], "read through: nothing more today");
      days(1);
      await runBackgroundWork(w, 400);
      assert.deepEqual(held(w), [rated]);
    }),
  );

  it(
    "a page a Viewer's sweeps did not reach waits: 5 requests on a 100-page list read 50 pages, and only those go",
    withClock(T0, async () => {
      const w = await install({ keepUntouchedDays: 10 }, [scene(2, "2019-05-01")]);
      await writeMany(w, MOST_DUE_PAGES * DUE_PAGE - 1);
      days(40);
      await runBackgroundWork(w, 1_000);
      const listed = await dueIds(w);
      assert.equal(listed.length, MOST_DUE_PAGES * DUE_PAGE);
      for (let k = 0; k < 5; k++) await version(w, "40");
      days(1);
      await runBackgroundWork(w, 1_000);
      assert.equal(held(w).length, MOST_DUE_PAGES * DUE_PAGE - 5 * SWEEP_PAGES * DUE_PAGE, "the 50 pages read went");
      assert.ok(held(w).includes(listed[60 * DUE_PAGE]!), "a Scene on page 60 waits");
    }),
  );

  it(
    `a request starts no state call it has no time left for: calls of 400 ms fit twice in the sweep's ${SWEEP_MS} ms`,
    withClock(T0, async () => {
      const w = await install({ keepUntouchedDays: 10 }, [scene(2, "2019-05-01")]);
      await writeMany(w, 4 * DUE_PAGE);
      days(40);
      await runBackgroundWork(w, 400);
      let calls = 0;
      const state = w.ether.state;
      (w.h.kinds as unknown as Record<string, unknown>).state = (kind: string, asked: string[]) => (calls++, mock.timers.setTime(Date.now() + 400), state(kind, asked));
      await version(w, "40");
      assert.equal(calls, 2);
    }),
  );

  it(
    "once a Viewer has read the whole list, a request reads one small key and calls no state",
    withClock(T0, async () => {
      const w = await install({ keepUntouchedDays: 10 }, [scene(2, "2019-05-01")]);
      await writeMany(w, 20);
      days(40);
      await runBackgroundWork(w, 400);
      await version(w, "40");
      const reads: string[] = [];
      let states = 0;
      const get = w.h.kv.get.bind(w.h.kv);
      w.h.kv.get = (key: string) => (key.startsWith("scope/") && reads.push(key), get(key));
      const state = w.ether.state;
      (w.h.kinds as unknown as Record<string, unknown>).state = (kind: string, asked: string[]) => (states++, state(kind, asked));
      await version(w, "40");
      assert.deepEqual([reads, states], [["scope/ether/40"], 0]);
    }),
  );

  it(
    "a due list that cannot be read removes nothing, and the pass's end writes a new one",
    withClock(T0, async () => {
      const w = await install({ keepUntouchedDays: 10 }, [scene(2, "2019-05-01"), other(3, "2019-05-02")]);
      days(40);
      await w.h.kv.put("scope/due", "{not json");
      await runBackgroundWork(w, 400);
      assert.equal(held(w).length, 2);
      assert.deepEqual(await dueIds(w), [ID(2), ID(3)].sort(), "written anew");
      days(1);
      await runBackgroundWork(w, 400);
      assert.deepEqual(held(w), []);
    }),
  );
});

// StashDB's side: the Catalogue built by its own job over the StashDB fake, as `stashdb-lookups.test.ts` does.
const HARBOUR = "5b0c2b1e-0000-4000-8000-0000000000a1";
const uuid = (k: number) => `5b0c2b1e-0000-4000-8000-${String(k).padStart(12, "0")}`;
const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** Harbour's Scene `k`, dated `daysAgo` before T0. */
const stashScene = (k: number, daysAgo: number, title = `Harbour ${k}`): StashScene => ({
  ...FakeStashDB.scene(k, T0 - 4000 * DAY),
  id: uuid(k),
  title,
  release_date: dateOf(T0 - daysAgo * DAY),
  duration: 1800,
  studio: { id: HARBOUR, name: "Harbour Pictures", parent: null },
});
/** 3 Scenes within 30 days, 2 from 2024, and one from 2015 nobody imports. */
const stashWorld = () => [stashScene(1, 2), stashScene(2, 7), stashScene(3, 12), stashScene(4, 700), stashScene(5, 720), stashScene(500, 4000, "Lighthouse Keepers")];

async function stashInstall(settings: Record<string, unknown>) {
  const db = new FakeStashDB();
  db.scenes = stashWorld();
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(API_KEY_SECRET, "key");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, ...settings }) };
  (h as unknown as { http: unknown }).http = httpOf(stashdbFetch(db));
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  let t = Date.now();
  for (let i = 0; i < 200; i++) {
    const step = await catalogueStep(h, { stashdb: db, now: () => iso((t += 1000)) });
    if (step.done || step.continueInMs === undefined) break;
  }
  const w = { h };
  return { w, db, held: () => h.storedItems(KIND).map((i) => i.id).sort() };
}
const search = async (w: { h: MemoryHost }, q: string) =>
  ((await stashGraphQL(w, "FindScenes", "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count scenes { id } } }", { filter: { q } })).findScenes as { scenes: { id: string }[] }).scenes.map((s) => s.id);

describe("The Rolling window on StashDB", () => {
  it(
    "Recent days only: a Scene older than the window goes, and a removed Scene is looked up again by a search",
    withClock(T0, async () => {
      const t = await stashInstall({ stashdbScope: "recent" });
      assert.deepEqual(t.held(), [uuid(1), uuid(2), uuid(3)], "the 30 Recent days built");
      assert.deepEqual(await search(t.w, "Lighthouse Keepers"), [uuid(500)]);
      days(19);
      await twoPasses(t.w);
      assert.deepEqual(t.held(), [uuid(1), uuid(2), uuid(500)], "Scene 3 is 32 days old; the search's within the window");
      days(11);
      await twoPasses(t.w);
      assert.deepEqual(t.held(), [], "32 days after the search, and the Recent days past");
      assert.deepEqual(await search(t.w, "Lighthouse Keepers"), [uuid(500)], "found again");
      assert.deepEqual(t.held(), [uuid(500)]);
    }),
  );

  it(
    "with both keys and no Scope chosen, removes an untouched ThePornDB Scene and keeps every StashDB one",
    withClock(T0, async () => {
      const w = await install({ keepUntouchedDays: 10, stashdbScope: null }, [other(1, "2019-01-01")]);
      w.h.secrets.set(API_KEY_SECRET, "stash-key");
      await w.h.kinds.upsert(KIND, [{ id: uuid(1), level: "scene", title: "StashDB, 2015", released: Date.parse("2015-01-01T00:00:00Z") / 1000, hints: { date: "2015-01-01", stash: { studio: null, performers: [] } } }]);
      await twoPasses(w);
      assert.deepEqual(held(w), [uuid(1)]);
    }),
  );

  it(
    "the whole of StashDB, with no ThePornDB Scenes, runs no pass",
    withClock(T0, async () => {
      const t = await stashInstall({ stashdbScope: "whole" });
      const before = t.held();
      assert.equal(before.length, 6);
      assert.equal(await removalTask.runNow(t.w.h, Date.now()), false, "Run now has nothing to do");
      days(400);
      await runBackgroundWork(t.w, 400);
      assert.deepEqual(t.held(), before);
      assert.equal(await t.w.h.kv.get(STATE_KEY), null, "no pass was made");
    }),
  );

  it(
    "From a year on: the year's Scenes never roll off; a Scene looked up from before the year goes after the window",
    withClock(T0, async () => {
      const t = await stashInstall({ stashdbScope: "fromYear", importFromYear: 2024 });
      assert.deepEqual(t.held(), [uuid(1), uuid(2), uuid(3), uuid(4), uuid(5)]);
      assert.deepEqual(await search(t.w, "Lighthouse Keepers"), [uuid(500)]);
      days(1);
      await runBackgroundWork(t.w, 400);
      assert.deepEqual(t.held(), [uuid(1), uuid(2), uuid(3), uuid(4), uuid(5), uuid(500)], "the first pass");
      days(400);
      await twoPasses(t.w);
      assert.deepEqual(t.held(), [uuid(1), uuid(2), uuid(3), uuid(4), uuid(5)], "the year's Scenes never roll off");
    }),
  );
});
