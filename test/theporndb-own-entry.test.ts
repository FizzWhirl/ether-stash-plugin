// A Performer ThePornDB lists on a Scene with no shared Performer (#211): the site's own entry, whose gender
// decides what What to import keeps and whom the Performers screens list, as a shared Performer's does, for
// the days, a history and the lists; it never shows who somebody is by itself. Driven as Ether drives it, through
// `handle`, with the fakes answering over the host's HTTP and the clock mocked.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { NO_FILTERS } from "../src/catalogue/filters.ts";
import { ITEM_SHAPE, sceneToItem } from "../src/catalogue/item.ts";
import { STATE_KEY } from "../src/catalogue/job.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { emptyState } from "../src/catalogue/state.ts";
import type { HostFetchRequest } from "../src/host.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, thePornDBInstall, withClock, type ThePornDBInstall } from "../src/testing/theporndb-install.ts";
import { countThePornDBCatalogue } from "../src/theporndb/catalogue-counts.ts";
import type { TpdbPerformer, TpdbScene, TpdbScenePerformer, TpdbSite } from "../src/theporndb/client.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");

const solo: TpdbSite = { uuid: tpdbUuid(30300, 1), id: 30300, parent_id: null, network_id: null, name: "Solo Lounge", url: "https://sololounge.com" };
const rooftop = { id: 71, uuid: tpdbUuid(71, 4), name: "Rooftop" };

const profile = (n: number, name: string, gender: string | null): TpdbPerformer => ({ id: tpdbUuid(n, 2), _id: n, name, disambiguation: null, aliases: [], extras: { gender, birthday: null, birthday_type: null, links: [] } });
/** A site's own entry of a Performer, linked to a shared Performer or not. */
const entry = (n: number, name: string, extra: TpdbScenePerformer["extra"], parent: TpdbPerformer | null = null): TpdbScenePerformer => ({ id: tpdbUuid(n, 3), _id: n, name, extra, parent });

const cal = profile(1, "Cal Reed", "Male");
const linkedCal = entry(1001, "Cal Reed", { gender: "Male" }, cal);
const unlinkedBea = entry(1002, "Bea Moss", { gender: "Female", birthday: "1999-04-02" });

function scene(n: number, title: string, ...performers: TpdbScenePerformer[]): TpdbScene {
  const date = `2026-12-${String(n).padStart(2, "0")}`;
  return { ...tpdbScene(n, date, T0 - 86_400_000), title, created: `${date}T12:00:00.000000Z`, site: solo, performers, tags: [rooftop], duration: 1800 };
}

/** Each with Cal, and somebody the site's own entry says is a woman, or whose shared Performer does. */
const SCENES = [
  scene(10, "Harbour Light Unlinked", linkedCal, unlinkedBea),
  scene(11, "Harbour Light Empty Profile", linkedCal, entry(1003, "Dee Hart", { gender: "Female" }, profile(3, "Dee Hart", null))),
  scene(12, "Harbour Light Other Profile", linkedCal, entry(1004, "Eli Ward", { gender: "Female" }, profile(4, "Eli Ward", "Male"))),
  scene(13, "Harbour Light Main Profile", linkedCal, entry(1005, "Fay Lund", { gender: "Male" }, profile(5, "Fay Lund", "Female"))),
  scene(14, "Harbour Light No Gender", linkedCal, entry(1006, "Gil Snow", null)),
];

function install(settings: Record<string, unknown>, scenes = SCENES): ThePornDBInstall {
  const w = thePornDBInstall(new FakeThePornDB(() => Date.now()));
  w.tpdb.scenes = scenes;
  w.tpdb.sites = [solo];
  w.tpdb.tags = [rooftop];
  w.tpdb.performers = [cal, ...scenes.flatMap((s) => s.performers.flatMap((p) => (p.parent && p.parent !== cal ? [p.parent] : [])))];
  (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, recentDays: 0, theporndbRecentDays: 0, creatorSites: "true", ...settings }) };
  return w;
}
const titles = (w: ThePornDBInstall) => w.kept().map((i) => i.title).sort();

const LIST = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { id title } } }";
async function listed(w: ThePornDBInstall, filter: object, criteria: object = {}): Promise<string[]> {
  const data = await stashGraphQL(w, "FindScenes", LIST, { filter: { page: 1, per_page: 40, sort: "date", direction: "DESC", ...filter }, scene_filter: criteria });
  return (data.findScenes as { scenes: { title: string }[] }).scenes.map((s) => s.title).sort();
}
const favour = (w: ThePornDBInstall) =>
  stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id: `tpdb-${solo.uuid}`, favorite: true });

const WITH_A_WOMAN = ["Harbour Light Main Profile", "Harbour Light Unlinked"];

describe("a gender ThePornDB gives on a site's own entry", () => {
  const one = (id: string) => ({ value: [`tpdb-${id}`], modifier: "INCLUDES" });
  const ways: Record<string, { settings?: object; bring: (w: ThePornDBInstall) => Promise<string[]> }> = {
    "ThePornDB's days": { settings: { theporndbRecentDays: 10 }, bring: async (w) => (await runBackgroundWork(w), titles(w)) },
    "a Favourite Studio's history": { bring: async (w) => (await favour(w), await runBackgroundWork(w), titles(w)) },
    "a search": { bring: (w) => listed(w, { q: "Harbour Light" }) },
    "a Studio's list": { bring: (w) => listed(w, {}, { studios: { ...one(solo.uuid), depth: 0 } }) },
    "a Performer's list": { bring: (w) => listed(w, {}, { performers: one(cal.id) }) },
    "a Tag's list": { bring: async (w) => (await stashGraphQL(w, "FindTag", "query FindTag($id: ID!) { findTag(id: $id) { id name } }", { id: `tpdb-${rooftop.uuid}` }), listed(w, {}, { tags: { ...one(rooftop.uuid), depth: 0 } })) },
  };
  for (const [way, { settings, bring }] of Object.entries(ways)) {
    it(`counts for a Required gender when there is no shared Performer, whose gender wins else: ${way}`, withClock(T0, async () => {
      assert.deepEqual(await bring(install({ genderFemale: "required", ...settings })), WITH_A_WOMAN);
    }));
  }

  it("counts for a gender Left out alike", withClock(T0, async () => {
    const w = install({ genderMale: "excluded" }, [
      scene(10, "Unlinked Man", entry(1002, "Bea Moss", { gender: "Female" }), entry(1007, "Hal Voss", { gender: "Male" })),
      scene(11, "Unlinked Woman", entry(1002, "Bea Moss", { gender: "Female" })),
      scene(12, "Linked Woman", entry(1005, "Fay Lund", { gender: "Male" }, profile(5, "Fay Lund", "Female"))),
    ]);
    await favour(w);
    await runBackgroundWork(w);
    assert.deepEqual(titles(w), ["Linked Woman", "Unlinked Woman"]);
  }));

  it("lists them on the Performers screen when it lists that gender", withClock(T0, async () => {
    const w = install({ genderFemale: "required" });
    // ThePornDB's own list names shared Performers alone.
    w.tpdb.performers = [cal];
    await favour(w);
    await runBackgroundWork(w);
    await countThePornDBCatalogue(w.h, Date.now());
    const data = await stashGraphQL(w, "FindPerformers", "query FindPerformers($filter: FindFilterType) { findPerformers(filter: $filter) { count performers { id name gender } } }", { filter: { page: 1, per_page: 25 } });
    assert.deepEqual((data.findPerformers as { performers: { name: string; gender: string }[] }).performers.map((p) => [p.name, p.gender]), [["Bea Moss", "FEMALE"], ["Fay Lund", "FEMALE"]]);
  }));

  it("leaves their age unknown, whatever birthday the entry has: no age filter judges it", withClock(T0, async () => {
    const w = install({ genderFemale: "required", minAge: 60 }, [SCENES[0]!]);
    await favour(w);
    await runBackgroundWork(w);
    const [item] = w.kept();
    assert.equal(item?.title, "Harbour Light Unlinked", "27 by the entry's birthday, which is not read");
    assert.deepEqual([...(item.fields?.unknownAgeGenders as string[])].sort(), ["Female", "Male"]);
    assert.equal(item.fields?.youngestFemale, undefined);
  }));
});

describe("a site's own entry and StashDB's Performer of the same name", () => {
  const SISI = "5b0c2b1e-0000-4000-8000-00000000515e";
  const own = (n: number) => entry(n, "Sisi Rose", { gender: "Female", birthday: "1999-04-02" });

  /** ThePornDB's Scenes of a Favourite Studio, beside one StashDB Scene with StashDB's Sisi Rose. */
  async function besideStashDb(scenes: TpdbScene[], theirs: Partial<StashScene>): Promise<ThePornDBInstall> {
    const w = install({ genderFemale: "required" }, scenes);
    const db = new FakeStashDB();
    db.scenes = [{
      ...FakeStashDB.scene(1, T0 - 5 * 86_400_000),
      performers: [{ as: null, performer: { id: SISI, name: "Sisi Rose", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }],
      ...theirs,
    } as StashScene];
    db.details.performer = () => ({ birth_date: "1999-04-02" });
    w.h.secrets.set(API_KEY_SECRET, "key");
    const stashdb = stashdbFetch(db);
    (w.h as unknown as { http: unknown }).http = httpOf((r: HostFetchRequest) => (r.url.startsWith("https://api.theporndb.net/") ? w.tpdb.fetch(r) : stashdb(r)));
    await w.h.kinds!.upsert(KIND, db.scenes.map((s) => sceneToItem(s, false, NO_FILTERS)));
    await w.h.kv.put(STATE_KEY, JSON.stringify({ ...emptyState(), itemShape: ITEM_SHAPE }));
    await favour(w);
    await runBackgroundWork(w);
    return w;
  }
  const on = (w: ThePornDBInstall, id: string) => listed(w, {}, { performers: { value: [id], modifier: "INCLUDES" } });

  it("stay apart by name, gender and birthday, as do two sites' entries", withClock(T0, async () => {
    const w = await besideStashDb([scene(10, "Morning Light", own(1010)), scene(11, "Noon Light", own(1011))], {
      title: "Behind The Booty", release_date: "2026-12-05", studio: { id: "5b0c2b1e-0000-4000-8000-0000000000bb", name: "Only BBC", parent: null },
    });
    assert.deepEqual(titles(w), ["Behind The Booty", "Morning Light", "Noon Light"], "kept, and none Merged");
    assert.deepEqual(await on(w, SISI), ["Behind The Booty"]);
    assert.deepEqual(await on(w, `tpdb-${tpdbUuid(1010, 3)}`), ["Morning Light"]);
    assert.deepEqual(await on(w, `tpdb-${tpdbUuid(1011, 3)}`), ["Noon Light"]);
  }));

  it("are one once both sources hold a Scene of theirs, as with a shared Performer", withClock(T0, async () => {
    const w = await besideStashDb([scene(10, "Morning Light", own(1010)), scene(11, "Noon Light", own(1010))], {
      title: "Morning Light", release_date: "2026-12-10", studio: { id: "5b0c2b1e-0000-4000-8000-0000000000bb", name: "Solo Lounge", parent: null },
    });
    assert.deepEqual(await on(w, SISI), ["Morning Light", "Noon Light"], "the Scene ThePornDB alone has is StashDB's Performer's too");
  }));
});
