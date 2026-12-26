// What kept a ThePornDB Scene in the Catalogue keeps the StashDB Scene it was Merged into (#160): its
// lookup record, its Viewers' Watch history before they come back, its plays in Ether, its Pack file
// and its Favourites. The ThePornDB Scene is hidden for good, so the Rolling window taking the StashDB
// Scene would leave neither listed. Driven as Ether drives it, through `handle`.
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { KIND } from "../src/catalogue/kind.ts";
import { catalogueSources } from "../src/catalogue/sources.ts";
import type { HostFetchRequest, KindItemInput } from "../src/host.ts";
import { handle } from "../src/plugin.ts";
import { hiddenFromLists, isHiddenFromLists } from "../src/local/file-marks.ts";
import { removeLocalFile } from "../src/local/leave.ts";
import { LocalFileStore } from "../src/local/store.ts";
import { updatePackFileMatch } from "../src/playback/pack-match-record.ts";
import { dayOf, lookedUpOn, noteLookedUp } from "../src/scope/seen.ts";
import { removalTask } from "../src/scope/removal.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { EtherStores } from "../src/testing/ether-stores.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { keepThePornDBScenes } from "../src/theporndb/keep.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { mergeIntoStashDB, thePornDBMergeStep, thePornDBMergeTask } from "../src/theporndb/merge.ts";
import { mergedInto, noteMergedInto } from "../src/theporndb/merged.ts";
import { sceneFromThePornDB } from "../src/theporndb/source.ts";
import { endTurn, takeTurn } from "../src/theporndb/turns.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;
const days = (k: number) => mock.timers.setTime(Date.now() + k * DAY);

const site: TpdbSite = { uuid: tpdbUuid(40, 1), id: 40, parent_id: null, network_id: null, name: "Only Tests", url: "https://onlytests.com" };
const ada = { id: tpdbUuid(7, 2), _id: 7, name: "Ada Test", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };
/** Scene `n`'s day: one each, or two StashDB Scenes would Match each. */
const DATE = (n: number) => `2026-09-${10 + n}`;
const scene = (n: number, date = DATE(n)): TpdbScene => ({ ...tpdbScene(n, date, T0 - 30 * DAY), title: `Harbour ${n}`, site, performers: [{ id: tpdbUuid(1000 + n, 3), _id: 1000 + n, name: "Ada Test", parent: ada }], duration: 1800 });
const FROM = (n: number) => `tpdb-${tpdbUuid(n)}`;
const TO = (n: number) => `0193a6c2-6a4f-7c11-9e0a-${String(n).padStart(12, "0")}`;
const STUDIO = "5b0c2b1e-0000-4000-8000-0000000000bb";
const stashScene = (n: number, date = DATE(n)): StashScene => ({
  ...FakeStashDB.scene(n, T0 - 5 * DAY),
  id: TO(n),
  title: `Harbour ${n}`,
  release_date: date,
  duration: 1800,
  studio: { id: STUDIO, name: "Only Tests", parent: null },
  performers: [{ as: null, performer: { id: "sp-ada", name: "Ada Test", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }],
});

/** ThePornDB Scenes 1 and 2 of September held, StashDB on Last 30 days; `addStashDB` saves its key. */
async function install(settings: Record<string, unknown> = {}) {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.scenes = [scene(1), scene(2)];
  tpdb.sites = [site];
  tpdb.performers = [ada];
  const db = new FakeStashDB();
  db.scenes = [stashScene(1), stashScene(2)];
  db.details.studio = (s) => (s.id === STUDIO ? { urls: [{ url: "https://www.onlytests.com/" }] } : {});
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, stashdbScope: "recent", recentDays: 30, theporndbRecentDays: 0, ...settings }) };
  const stashdb = stashdbFetch(db);
  (h as unknown as { http: unknown }).http = httpOf((r: HostFetchRequest) => (r.url.startsWith("https://api.theporndb.net/") ? tpdb.fetch(r) : stashdb(r)));
  const ether = new EtherStores(h);
  Object.assign(h.kinds as unknown as Record<string, unknown>, { browse: (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q), state: ether.state, played: ether.played, rate: ether.rate, favorite: ether.favorite, favorites: ether.favorites, playlists: ether.playlists, playlist: ether.playlist, playlistUpdate: ether.playlistUpdate });
  await keepThePornDBScenes(h, tpdb.scenes.map(sceneFromThePornDB), Date.now());
  return { h, db, ether, addStashDB: () => h.secrets.set(API_KEY_SECRET, "key") };
}
type Install = Awaited<ReturnType<typeof install>>;

async function gql(w: Install, op: string, query: string, vars: Record<string, unknown>, viewer = "12") {
  w.ether.viewer = viewer;
  try {
    return await stashGraphQL(w, op, query, vars, viewer);
  } finally {
    w.ether.viewer = null;
  }
}
const play = (w: Install, id: string) => gql(w, "SceneAddPlay", "mutation SceneAddPlay($id: ID!) { sceneAddPlay(id: $id) { count } }", { id });
/** The StashDB Scenes the Catalogue holds. */
const heldStash = (w: Install) => w.h.storedItems(KIND).map((i) => i.id).filter((id) => !id.startsWith("tpdb-")).sort();
/** Background work on this many days running, from today. */
async function passes(w: Install, n: number) {
  for (let i = 0; i < n; i++) {
    if (i > 0) days(1);
    await runBackgroundWork(w, 400);
  }
}

/** Scenes 1 and 2 as a build that carried nothing Merged them: the StashDB Scene written, the redirect noted, the item hidden. */
async function mergedByAnEarlierBuild(w: Install) {
  for (const n of [1, 2]) {
    const item = w.h.storedItems(KIND).find((i) => i.id === FROM(n))!;
    await w.h.kinds.upsert(KIND, [{ id: TO(n), level: "scene", title: `Harbour ${n}`, released: Date.parse(DATE(n)) / 1000, hints: { date: DATE(n), stash: { studio: { id: STUDIO, name: "Only Tests" }, performers: [{ id: "sp-ada", name: "Ada Test" }] } } } as KindItemInput]);
    await noteMergedInto(w.h, FROM(n), TO(n));
    await w.h.kinds.upsert(KIND, [hiddenFromLists(item)]);
  }
}

describe("The Rolling window after a Merge", () => {
  it("a Merge carries the look-up record: the StashDB Scene stays as long as the ThePornDB Scene would have", withClock(T0, async () => {
    const w = await install();
    await noteLookedUp(w.h, [FROM(1), FROM(2)], T0 - 5 * DAY);
    await noteLookedUp(w.h, [TO(2)], T0 - 2 * DAY);
    w.addStashDB();
    await runBackgroundWork(w, 400);
    assert.deepEqual(heldStash(w), [TO(1), TO(2)], "both Merged");
    assert.equal(await lookedUpOn(w.h, TO(1)), dayOf(T0) - 5, "carried");
    assert.equal(await lookedUpOn(w.h, TO(2)), dayOf(T0) - 2, "its own is the later");
    days(1);
    await passes(w, 4);
    assert.deepEqual(heldStash(w), [TO(1), TO(2)]);
    days(30);
    await passes(w, 3);
    assert.deepEqual(heldStash(w), [], "left alone past the window");
  }));

  it("a Tag left out takes a StashDB Scene outside the Recent days, but not one whose Merged ThePornDB Scene was played (#167)", withClock(T0, async () => {
    const w = await install({ excludeTags: ["Left Out"] });
    await play(w, FROM(1));
    await mergedByAnEarlierBuild(w);
    await w.h.kinds.upsert(KIND, w.h.storedItems(KIND).filter((i) => !i.id.startsWith("tpdb-")).map((i) => ({ ...i, fields: { ...i.fields, tags: ["Left Out"] } })));
    await noteLookedUp(w.h, [TO(1), TO(2)], T0);
    w.addStashDB();
    for (let i = 0; i < 4; i++) {
      await passes(w, 1);
      await gql(w, "GetVersion", "query GetVersion { version { version } }", {});
      days(1);
    }
    assert.deepEqual(heldStash(w), [TO(1)]);
  }));

  it("the removal of a ThePornDB Scene noted out of date takes its note too", withClock(T0, async () => {
    const w = await install();
    const NOTED = "theporndb/merge/outdated";
    await w.h.kv.put(NOTED, JSON.stringify({ [FROM(1)]: 0, "tpdb-elsewhere": 0 }));
    await passes(w, 3);
    assert.ok(!w.h.storedItems(KIND).some((i) => i.id === FROM(1)), "removed");
    assert.deepEqual(JSON.parse((await w.h.kv.get(NOTED))!), { "tpdb-elsewhere": 0 });
  }));

  it("a Merge whose look-up record cannot be carried hides nothing, and is made on a later try", withClock(T0, async () => {
    const w = await install();
    await noteLookedUp(w.h, [FROM(1), FROM(2)], T0 - 5 * DAY);
    w.addStashDB();
    const get = w.h.kv.get.bind(w.h.kv);
    let failing = true;
    w.h.kv.get = (key: string) => {
      if (failing && key.startsWith("scope/seen/")) throw new Error("plugins: storage busy");
      return get(key);
    };
    await runBackgroundWork(w, 60);
    const hidden = () => w.h.storedItems(KIND).filter(isHiddenFromLists).map((i) => i.id).sort();
    assert.deepEqual(hidden(), []);
    failing = false;
    days(1);
    await runBackgroundWork(w, 400);
    assert.deepEqual(hidden(), [FROM(1), FROM(2)].sort());
    assert.equal(await lookedUpOn(w.h, TO(1)), dayOf(T0) - 5);
  }));

  it("a Scene an earlier build Merged is kept by the ThePornDB Scene's look-up record", withClock(T0, async () => {
    const w = await install();
    await noteLookedUp(w.h, [FROM(1)], T0 - DAY);
    w.addStashDB();
    await mergedByAnEarlierBuild(w);
    await passes(w, 4);
    assert.deepEqual(heldStash(w), [TO(1)], "Scene 2, never looked up, is gone");
    days(30);
    await passes(w, 3);
    assert.deepEqual(heldStash(w), [], "past the window");
  }));

  const touches: [string, (w: Install) => unknown][] = [
    ["played by a Viewer who has not come back", (w) => play(w, FROM(1))],
    ["played in Ether's own apps", (w) => handle({ method: "POST", path: "/ether/event", body: { events: [{ id: "e", name: "viewer.watch.watched", payload: { itemRef: `pk:community.fizzwhirl.adult-scenes:scene:${FROM(1)}` } }] } }, w.h)],
    ["starred in Ether", async (w) => (w.ether.set("40", FROM(1), { favorite: true }), gql(w, "GetVersion", "query GetVersion { version { version } }", {}, "40"))],
    ["in a Pack", (w) => updatePackFileMatch(w.h, "pack-1", { "0": [0.9, FROM(1)] })],
  ];
  for (const [what, touch] of touches) {
    it(`a StashDB Scene is never removed when a ThePornDB Scene Merged into it was ${what}`, withClock(T0, async () => {
      const w = await install();
      await touch(w);
      w.addStashDB();
      await mergedByAnEarlierBuild(w);
      // Past the week in which a Viewer's sweep holds the list back.
      days(10);
      await passes(w, 4);
      assert.deepEqual(heldStash(w), [TO(1)]);
    }));
  }

  it("a StashDB Scene is kept while a ThePornDB Performer of the Scene Merged into it is a Favourite", withClock(T0, async () => {
    const w = await install();
    await w.h.kv.put("favourites/12", JSON.stringify({ performer: [FROM(1).slice(0, 5) + ada.id], studio: [] }));
    w.addStashDB();
    await mergedByAnEarlierBuild(w);
    await passes(w, 4);
    assert.deepEqual(heldStash(w), [TO(1), TO(2)]);
    await w.h.kv.delete("favourites/12");
    await passes(w, 4);
    assert.deepEqual(heldStash(w), [], "no longer a Favourite's");
  }));

  it("a Scene already on the due list is not removed once a Merged id says it is Touched", withClock(T0, async () => {
    const w = await install();
    w.addStashDB();
    await mergedByAnEarlierBuild(w);
    await runBackgroundWork(w, 400);
    assert.deepEqual(heldStash(w), [TO(1), TO(2)], "both listed today");
    await handle({ method: "POST", path: "/ether/event", body: { events: [{ id: "e", name: "viewer.watch.watched", payload: { itemRef: `pk:community.fizzwhirl.adult-scenes:scene:${FROM(1)}` } }] } }, w.h);
    days(1);
    await runBackgroundWork(w, 400);
    assert.deepEqual(heldStash(w), [TO(1)]);
  }));

  it("a pass whose read of the redirects fails removes nothing", withClock(T0, async () => {
    const w = await install();
    await noteLookedUp(w.h, [FROM(1)], T0);
    w.addStashDB();
    await mergedByAnEarlierBuild(w);
    await runBackgroundWork(w, 400);
    const get = w.h.kv.get.bind(w.h.kv);
    let failing = true;
    w.h.kv.get = (key: string) => {
      if (failing && key.startsWith("theporndb/merge/into/")) throw new Error("plugins: storage busy");
      return get(key);
    };
    days(1);
    await runBackgroundWork(w, 60);
    assert.deepEqual(heldStash(w), [TO(1), TO(2)]);
    failing = false;
    days(1);
    await passes(w, 3);
    assert.deepEqual(heldStash(w), [TO(1)], "read again");
  }));

  it("damaged redirects stop no pass: the twins proposed say what was Merged", withClock(T0, async () => {
    const w = await install();
    await noteLookedUp(w.h, [11, 12, 1, 13, 14, 15].map(FROM), T0); // on a page of others
    w.addStashDB();
    await mergedByAnEarlierBuild(w);
    await w.h.kv.put("theporndb/merge/twins/0", JSON.stringify({ [TO(1)]: [FROM(1)], [TO(2)]: [FROM(2)] }));
    for (const key of await w.h.kv.list("theporndb/merge/into/")) await w.h.kv.put(key, "[1");
    await runBackgroundWork(w, 400);
    days(1);
    await passes(w, 3);
    assert.deepEqual(heldStash(w), [TO(1)], "the looked-up one kept, the other removed");
  }));

  it("damaged redirects are mended by the next Merge in their key, with what was Merged and nothing else", withClock(T0, async () => {
    const w = await install();
    await noteLookedUp(w.h, [FROM(1)], T0);
    w.addStashDB();
    await mergedByAnEarlierBuild(w);
    await keepThePornDBScenes(w.h, [scene(3), scene(4)].map(sceneFromThePornDB), Date.now());
    // 4 was proposed and never Merged: its item is not hidden.
    await w.h.kv.put("theporndb/merge/twins/0", JSON.stringify({ [TO(1)]: [FROM(1)], [TO(2)]: [FROM(2)], [TO(4)]: [FROM(4)] }));
    const keys = await w.h.kv.list("theporndb/merge/into/");
    for (const key of keys) await w.h.kv.put(key, "[1");
    assert.equal(await mergeIntoStashDB(w.h, FROM(3), stashScene(3, "2026-12-10"), Date.now()), true);
    assert.deepEqual(await w.h.kv.list("theporndb/merge/into/"), keys, "one key holds them all");
    assert.deepEqual(await mergedInto(w.h.kv, [1, 2, 3, 4].map(FROM)), new Map([1, 2, 3].map((n) => [FROM(n), TO(n)])));
    assert.equal(await w.h.kv.get(`damaged/${keys[0]}`), "[1");
  }));

  it("damaged redirects cost no Merged ThePornDB Scene its hidden item, with no StashDB key to Merge again", withClock(T0, async () => {
    const w = await install();
    await mergedByAnEarlierBuild(w);
    const twins = JSON.stringify({ [TO(1)]: [FROM(1)], [TO(2)]: [FROM(2)] });
    await w.h.kv.put("theporndb/merge/twins/0", twins);
    const damage = async () => {
      for (const key of await w.h.kv.list("theporndb/merge/into/")) await w.h.kv.put(key, "[1");
    };
    const hidden = () => w.h.storedItems(KIND).filter(isHiddenFromLists).map((i) => i.id).sort();
    await damage();
    await passes(w, 4);
    assert.deepEqual(hidden(), [FROM(1), FROM(2)].sort());
    assert.deepEqual(await mergedInto(w.h.kv, [FROM(1), FROM(2)]), new Map([[FROM(1), TO(1)], [FROM(2), TO(2)]]), "mended as a pass starts");
    // Nor when nothing can say what was Merged.
    await damage();
    await w.h.kv.delete("theporndb/merge/twins/0");
    days(1);
    await passes(w, 4);
    assert.deepEqual(hidden(), [FROM(1), FROM(2)].sort());
  }));

  it("a hidden StashDB Scene is judged as any other: only a Merge hides a Scene for good", withClock(T0, async () => {
    const w = await install();
    await mergedByAnEarlierBuild(w);
    const item = w.h.storedItems(KIND).find((i) => i.id === TO(1))!;
    await w.h.kinds.upsert(KIND, [hiddenFromLists(item)]);
    await passes(w, 4);
    assert.deepEqual(heldStash(w), [], "removed with the untouched one that is shown");
  }));

  it("Run now over damaged redirects keeps the proposals of what was Merged", withClock(T0, async () => {
    const w = await install();
    w.addStashDB();
    await mergedByAnEarlierBuild(w);
    await w.h.kv.put("theporndb/merge/twins/0", JSON.stringify({ [TO(1)]: [FROM(1)], [TO(2)]: [FROM(2)] }));
    for (const key of await w.h.kv.list("theporndb/merge/into/")) await w.h.kv.put(key, "[1");
    await thePornDBMergeTask.runNow!(w.h, Date.now());
    await thePornDBMergeStep(w.h, Date.now());
    assert.deepEqual(JSON.parse((await w.h.kv.get("theporndb/merge/twins/0"))!), { [TO(1)]: [FROM(1)], [TO(2)]: [FROM(2)] });
    assert.equal((await mergedInto(w.h.kv, [FROM(1), FROM(2)])).size, 2);
  }));

  it("the removal and a Merge never step beside each other", withClock(T0, async () => {
    const w = await install();
    w.addStashDB();
    await mergedByAnEarlierBuild(w);
    await runBackgroundWork(w, 400);
    days(1);
    assert.equal(await takeTurn(w.h, "merge", Date.now()), true);
    const waited = await removalTask.step(w.h, Date.now(), undefined);
    assert.equal(waited.done, false);
    assert.deepEqual(heldStash(w), [TO(1), TO(2)], "a Merge under way: nothing removed");
    await endTurn(w.h, "merge");
    assert.equal(await takeTurn(w.h, "removal", Date.now()), true);
    assert.match((await thePornDBMergeStep(w.h, Date.now())).progress ?? "", /waiting/);
    assert.equal(await takeTurn(w.h, "sync", Date.now()), true, "ThePornDB's sync waits for no removal");
    await endTurn(w.h, "sync");
    await endTurn(w.h, "removal");
    await passes(w, 1);
    assert.deepEqual(heldStash(w), []);
  }));

  it("where nothing was ever Merged, a pass reads no redirect: two listings, however many Scenes", withClock(T0, async () => {
    const w = await install();
    w.addStashDB();
    await w.h.kinds.upsert(KIND, Array.from({ length: 300 }, (_, k) => ({ id: TO(1000 + k), level: "scene", title: `Old ${k}`, released: Date.parse("2026-09-10") / 1000, hints: { date: "2026-09-10", stash: { studio: null, performers: [] } } }) as KindItemInput));
    for (const id of w.h.storedItems(KIND).map((i) => i.id).filter((i) => i.startsWith("tpdb-"))) await w.h.kinds.delete(KIND, [id]);
    let lists = 0;
    let reads = 0;
    const [list, get] = [w.h.kv.list.bind(w.h.kv), w.h.kv.get.bind(w.h.kv)];
    w.h.kv.list = (prefix?: string) => (prefix === "theporndb/merge/into/" && lists++, list(prefix));
    w.h.kv.get = (key: string) => (reads++, get(key));
    while (!(await removalTask.step(w.h, Date.now(), undefined)).done);
    assert.equal(lists, 2, "one to mend damaged keys as the pass starts, one to judge by");
    // The lookup records' 256 keys and the Local index's are read whatever was Merged.
    assert.ok(reads < 900, `${reads} reads`);
  }));
});

describe("A StashDB Scene from before the Scope's year whose last Local file goes", () => {
  const fromYear = { stashdbScope: "fromYear", importFromYear: 2026 };
  async function withAFile(settings: Record<string, unknown>) {
    const w = await install(settings);
    w.addStashDB();
    w.db.scenes = [stashScene(1, "2015-03-01"), stashScene(2, "2015-03-01")];
    const files = new LocalFileStore(w.h.kv);
    for (const n of [1, 2]) {
      await w.h.kinds.upsert(KIND, [{ id: TO(n), level: "scene", title: `Harbour ${n}`, released: Date.parse("2015-03-01") / 1000, hints: { date: "2015-03-01", stash: { studio: null, performers: [] } } } as KindItemInput]);
      await files.put({ root: "r", path: `${n}.mp4`, size: 1, state: "identified", seenAt: Date.now(), sceneId: TO(n), matchedBy: "fingerprint" });
    }
    const remove = async (n: number) => removeLocalFile(w.h, "r", `${n}.mp4`, { sources: catalogueSources({ stashdb: w.db as never }) });
    return { w, remove };
  }

  it("stays when a Viewer played it; one nobody Touched goes with the removal pass", withClock(T0, async () => {
    const { w, remove } = await withAFile(fromYear);
    await play(w, TO(1));
    await remove(1);
    await remove(2);
    assert.deepEqual(heldStash(w), [TO(1), TO(2)], "the date is the removal pass's to judge");
    days(10);
    await passes(w, 3);
    assert.deepEqual(heldStash(w), [TO(1)]);
  }));

  it("still goes at once for a Studio What to import leaves out", withClock(T0, async () => {
    const { w, remove } = await withAFile({ ...fromYear, excludeStudios: "Only Tests" });
    await remove(1);
    assert.deepEqual(heldStash(w), [TO(2)]);
  }));
});

describe("noting a Merge", () => {
  it("never writes a key back without the redirects it could not read", async () => {
    const h = new MemoryHost();
    const [a, b] = ["tpdb-3e000000-0000-4000-8000-000000000001", "tpdb-3e000000-0000-4000-8000-000000000002"];
    await noteMergedInto(h, a, TO(1));
    const get = h.kv.get.bind(h.kv);
    h.kv.get = () => { throw new Error("plugins: storage busy"); };
    await assert.rejects(noteMergedInto(h, b, TO(2)));
    h.kv.get = get;
    assert.deepEqual([...(await mergedInto(h.kv, [a, b]))], [[a, TO(1)]]);
  });
});
