// What ThePornDB fails on every time is left out of a run while it answers for the rest, and an
// outage leaves nothing out (#167). The Merge, the sync, the histories and the Recent days, each
// driven as Ether drives it, both fakes answering over the host's HTTP, the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { diagnosticsPage } from "../src/status/diagnostics.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { EtherStores } from "../src/testing/ether-stores.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbPerformer, TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { keepThePornDBScenes } from "../src/theporndb/keep.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { sceneFromThePornDB } from "../src/theporndb/source.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const only: TpdbSite = { uuid: tpdbUuid(30247, 1), id: 30247, parent_id: null, network_id: null, name: "Harbour Studio", url: "https://harbour.example" };
const ada: TpdbPerformer = { id: tpdbUuid(7, 2), _id: 7, name: "Ada Lane", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };
const scene = (n: number, title: string, date: string): TpdbScene => ({
  // Changed long ago: the sync does not fetch it again.
  ...tpdbScene(n, date, T0 - 60 * DAY),
  title,
  site: only,
  performers: [{ id: tpdbUuid(1000 + n, 3), _id: 1000 + n, name: "Ada Lane", parent: ada }],
  duration: 1800,
});
const idOf = (s: TpdbScene) => `tpdb-${s.id}`;
const HARBOUR = "5b0c2b1e-0000-4000-8000-0000000000bb";
const stashId = (k: number) => `0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f${k}`;
/** StashDB's own of a ThePornDB Scene: the same title, day, Studio and Performer. */
const twinOf = (s: TpdbScene, k: number): StashScene => ({
  ...FakeStashDB.scene(k, T0 - 5 * DAY),
  id: stashId(k),
  title: s.title,
  release_date: s.date,
  duration: 1800,
  studio: { id: HARBOUR, name: "Harbour Studio", parent: null },
  performers: [{ as: null, performer: { id: "sp-ada", name: "Ada Lane", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }],
});

/** Both keys saved, these ThePornDB Scenes held, StashDB having those of `twins`. */
async function bothKeys(scenes: TpdbScene[], twins: StashScene[]) {
  const tpdb = new FakeThePornDB(() => Date.now());
  Object.assign(tpdb, { scenes, sites: [only], performers: [ada] });
  const db = new FakeStashDB();
  db.scenes = twins;
  db.details.studio = (s) => (s.id === HARBOUR ? { urls: [{ url: "https://harbour.example/" }] } : {});
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, stashdbScope: "whole", theporndbRecentDays: 0 }) };
  const stashdb = stashdbFetch(db);
  (h as unknown as { http: unknown }).http = httpOf((r: HostFetchRequest) => (r.url.startsWith("https://api.theporndb.net/") ? tpdb.fetch(r) : stashdb(r)));
  const { state, played, rate, favorite, playlists, playlist, playlistUpdate } = new EtherStores(h);
  Object.assign(h.kinds, { browse: (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q), state, played, rate, favorite, playlists, playlist, playlistUpdate });
  await keepThePornDBScenes(h, scenes.map(sceneFromThePornDB), Date.now());
  h.secrets.set(API_KEY_SECRET, "key");
  return { h, tpdb, db };
}

/** Background work for this long, resumed every half hour as its schedule does. */
async function work(w: { h: MemoryHost }, ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await runBackgroundWork(w);
    mock.timers.setTime(Date.now() + HOUR / 2);
  }
}

const mergedInto = async (w: { h: MemoryHost }, s: TpdbScene) =>
  ((await stashGraphQL(w, "FindScene", "query FindScene($id: ID) { findScene(id: $id) { id } }", { id: idOf(s) })).findScene as { id: string } | null)?.id;
const leftOutRow = async (w: { h: MemoryHost }) => (await diagnosticsPage(w.h, Date.now())).data.catalogue.find((r) => r.key === "left-out")?.value;
const asksOf = (tpdb: FakeThePornDB, path: string) => tpdb.received.filter((r) => new URL(r.url).pathname === path).length;

const first = scene(1, "Behind The Pier", "2026-12-10");
const second = scene(2, "Late Checkout", "2026-12-14");
/** ThePornDB fails on this Scene alone. */
const failsOn = (...scenes: TpdbScene[]) => (url: URL) => (scenes.some((s) => url.pathname === `/scenes/${s.id}`) ? 500 : null);

describe("A Scene ThePornDB fails on every time, in the Merge's run", () => {
  it("is left out after a few tries, and the others are Merged", withClock(T0, async () => {
    const w = await bothKeys([first, second], [twinOf(second, 62)]);
    w.tpdb.broken = failsOn(first);
    await work(w, 2 * HOUR);

    assert.equal(asksOf(w.tpdb, `/scenes/${first.id}`), 3, "tried three times");
    assert.equal(await mergedInto(w, second), stashId(62), "the Scene after it is Merged");
    assert.equal(await mergedInto(w, first), idOf(first), "and it is held as before");
    assert.match((await leftOutRow(w)) ?? "", /^1 left out, tried again within the hour or the next day.*"Behind The Pier"/);
  }));

  it("is asked for again by the next day's check, and Merged once ThePornDB answers", withClock(T0, async () => {
    const w = await bothKeys([first, second], [twinOf(first, 61), twinOf(second, 62)]);
    w.tpdb.broken = failsOn(first);
    await work(w, 2 * HOUR);
    assert.equal(await mergedInto(w, first), idOf(first));
    w.tpdb.broken = null;
    await work(w, 4 * DAY);
    assert.equal(await mergedInto(w, first), stashId(61));
    assert.equal(await leftOutRow(w), undefined, "nothing is left out any more");
  }));

  it("is not taken for one with no twin: a Scene of its day is not Merged beside it", withClock(T0, async () => {
    // Two held Scenes of one title and day, one of them unreadable: which is StashDB's cannot be told.
    const double = scene(3, "Late Checkout", "2026-12-14");
    const w = await bothKeys([second, double], [twinOf(second, 62)]);
    w.tpdb.broken = failsOn(second);
    await work(w, 5 * DAY);
    assert.equal(await mergedInto(w, double), idOf(double));
    assert.equal(await mergedInto(w, second), idOf(second));
  }));

  it("holds back a Scene of its title though its held date is another: ThePornDB may have moved it to the twin's day", withClock(T0, async () => {
    const [moved, other] = [scene(2, "Late Checkout", "2026-12-10"), scene(3, "Late Checkout", "2026-12-14")];
    const w = await bothKeys([moved, other], [twinOf(other, 62)]);
    w.tpdb.scenes = [{ ...moved, date: "2026-12-14" }, other];
    w.tpdb.broken = failsOn(moved);
    await work(w, 5 * DAY);
    assert.deepEqual([await mergedInto(w, moved), await mergedInto(w, other)], [idOf(moved), idOf(other)], "as when both are read");
  }));

  it("holds it back too when the Merge's run was over and the sync could not read the change", withClock(T0, async () => {
    const [moved, other] = [scene(2, "Late Checkout", "2026-12-10"), scene(3, "Late Checkout", "2026-12-14")];
    // StashDB has another Scene of the Studio, so the Studio is known on both.
    const w = await bothKeys([moved, other], [twinOf(scene(4, "Night Ferry", "2026-12-10"), 61)]);
    await work(w, 2 * HOUR);
    w.tpdb.scenes = [{ ...moved, date: "2026-12-14", last_updated: new Date(Date.now()).toISOString() }, other];
    w.tpdb.broken = failsOn(moved);
    await work(w, 2 * HOUR);
    w.db.scenes = [...w.db.scenes, twinOf(other, 62)];
    await work(w, 3 * DAY);
    assert.deepEqual([await mergedInto(w, moved), await mergedInto(w, other)], [idOf(moved), idOf(other)]);
  }));

  it("holds back its title alone when it has no day, and its day alone when its title is not known", withClock(T0, async () => {
    for (const unknown of [{ date: null as unknown as string }, { title: null as unknown as string }]) {
      const bad = { ...first, ...unknown };
      const w = await bothKeys([bad, second], [twinOf(second, 62)]);
      w.tpdb.broken = failsOn(bad);
      await work(w, 2 * HOUR);
      assert.equal(await mergedInto(w, second), stashId(62), JSON.stringify(unknown));
      assert.match((await leftOutRow(w)) ?? "", /^1 left out/);
    }
  }));

  it("holds back nothing once it has failed for 30 days", withClock(T0, async () => {
    const [moved, other] = [scene(2, "Late Checkout", "2026-12-10"), scene(3, "Late Checkout", "2026-12-14")];
    const w = await bothKeys([moved, other], [twinOf(other, 62)]);
    (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, stashdbScope: "whole", theporndbRecentDays: 0, keepUntouchedDays: 365 }) };
    w.tpdb.broken = failsOn(moved);
    await work(w, 2 * HOUR);
    const daysOn = async (k: number) => {
      for (let i = 0; i < k; i++) {
        mock.timers.setTime(Date.now() + DAY);
        await runBackgroundWork(w);
      }
    };
    await daysOn(28);
    assert.equal(await mergedInto(w, other), idOf(other));
    // Another Scene of the Studio kept meanwhile: it is known on both still.
    await keepThePornDBScenes(w.h, [sceneFromThePornDB(scene(9, "Night Ferry", dayOf(Date.now() - DAY)))], Date.now());
    await daysOn(5);
    assert.equal(await mergedInto(w, other), stashId(62));
  }));

  it("does not stop the daily check of the others when the token is rejected", withClock(T0, async () => {
    const w = await bothKeys([first, second], []);
    w.tpdb.broken = failsOn(first);
    await work(w, 2 * HOUR);
    const checkedAt = async () => (JSON.parse((await w.h.kv.get("theporndb/merge/pass"))!) as { checkedAt: number }).checkedAt;
    const before = await checkedAt();
    w.tpdb.broken = () => 401;
    await work(w, 3 * DAY);
    assert.ok((await checkedAt()) >= before + 2 * DAY);
  }));

  it("is left out with at most 99 others: past that the run waits, as for an outage", withClock(T0, async () => {
    const good = Array.from({ length: 25 }, (_, i) => scene(500 + i, `Quay ${i}`, "2026-12-01"));
    const bad = Array.from({ length: 102 }, (_, i) => scene(1 + i, `Pier ${i}`, "2026-12-02"));
    const w = await bothKeys([...good, ...bad], []);
    w.tpdb.broken = failsOn(...bad);
    await work(w, 14 * HOUR);
    assert.match((await leftOutRow(w)) ?? "", /^100 left out/);
    w.tpdb.broken = null;
    await work(w, 3 * DAY);
    assert.equal(await leftOutRow(w), undefined);
  }));

  it("is forgotten once it leaves the Catalogue", withClock(T0, async () => {
    const w = await bothKeys([second, scene(1, "Behind The Pier", "2026-11-02")], []);
    w.tpdb.broken = failsOn(first);
    await work(w, 2 * HOUR);
    assert.match((await leftOutRow(w)) ?? "", /^1 left out/);
    await work(w, 2 * DAY);
    assert.ok(!w.h.storedItems(KIND).some((i) => i.id === idOf(first)), "untouched past the Rolling window");
    assert.equal(await leftOutRow(w), undefined);
  }));

  it("is not left out while ThePornDB is down, however long", withClock(T0, async () => {
    const w = await bothKeys([first, second], [twinOf(first, 61), twinOf(second, 62)]);
    w.tpdb.broken = () => 500;
    await work(w, 12 * HOUR);
    assert.equal(await leftOutRow(w), undefined);
    w.tpdb.broken = null;
    await work(w, 2 * HOUR);
    assert.deepEqual([await mergedInto(w, first), await mergedInto(w, second)], [stashId(61), stashId(62)]);
  }));
});

const stamp = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, ".000000Z");

/** A ThePornDB-only install holding these, each long unchanged. */
async function holding(scenes: TpdbScene[]) {
  const w = thePornDBInstall();
  Object.assign(w.tpdb, { scenes, sites: [only], performers: [{ ...ada, last_updated: stamp(T0 - 60 * DAY) }] });
  await keepThePornDBScenes(w.h, scenes.map(sceneFromThePornDB), Date.now());
  const titleOf = (s: TpdbScene) => w.kept().find((i) => i.id === idOf(s))?.title;
  /** ThePornDB changes this Scene's title now. */
  const edit = (s: TpdbScene, title: string) => {
    const at = w.tpdb.scenes.findIndex((x) => x.id === s.id);
    w.tpdb.scenes[at] = { ...w.tpdb.scenes[at]!, title, last_updated: stamp(Date.now()) };
  };
  return { ...w, titleOf, edit };
}
type Holding = Awaited<ReturnType<typeof holding>>;
/** What `/changes/scenes` was asked for: since when, and the page. */
const changesAsked = (w: Holding) => w.tpdb.received.map((r) => new URL(r.url)).filter((u) => u.pathname === "/changes/scenes" && u.searchParams.get("page") !== null).map((u) => ({ from: Date.parse(u.searchParams.get("from")!), page: Number(u.searchParams.get("page")) }));

describe("What ThePornDB fails on every time, in the sync", () => {
  it("leaves out a changed Scene, refreshes the others, and tries it again by the next run", withClock(T0, async () => {
    const w = await holding([first, second]);
    await work(w, HOUR);
    w.edit(first, "Behind The Pier (new)");
    w.edit(second, "Late Checkout (new)");
    w.tpdb.broken = failsOn(first);
    await work(w, 2 * HOUR);
    assert.deepEqual([w.titleOf(first), w.titleOf(second)], ["Behind The Pier", "Late Checkout (new)"]);
    assert.match((await leftOutRow(w)) ?? "", /the changed Scene "Behind The Pier"/);

    await work(w, 3 * HOUR);
    w.tpdb.broken = null;
    await work(w, 2 * HOUR);
    assert.equal(w.titleOf(first), "Behind The Pier (new)", "no change listed since, and still not lost");
    assert.equal(await leftOutRow(w), undefined);
  }));

  it("reads a page of the changes it left out again by the next run", withClock(T0, async () => {
    const w = await holding([first, second]);
    await work(w, HOUR);
    w.edit(first, "Behind The Pier (new)");
    const askedPage = (url: URL) => url.pathname === "/changes/scenes" && url.searchParams.get("page") === "1";
    // The page the held Scene's change is on.
    w.tpdb.broken = (url) => (askedPage(url) && Date.parse(url.searchParams.get("from")!) <= T0 + 2 * HOUR ? 500 : null);
    await work(w, 3 * HOUR);
    assert.equal(w.titleOf(first), "Behind The Pier");
    w.tpdb.broken = null;
    await work(w, 2 * DAY);
    assert.equal(w.titleOf(first), "Behind The Pier (new)");
    assert.equal(await leftOutRow(w), undefined);
  }));

  it("reads a renamed Performer's other pages, and the one left out later", withClock(T0, async () => {
    const all = Array.from({ length: 60 }, (_, i) => ({ ...scene(i + 1, `Pier ${i + 1}`, "2026-10-01"), created: stamp(T0 - (100 - i) * DAY) }));
    const w = await holding(all);
    await work(w, HOUR);
    const renamed = { ...ada, name: "Ada Lane-Moss", last_updated: stamp(Date.now()) };
    w.tpdb.performers = [renamed];
    w.tpdb.scenes = all.map((s) => ({ ...s, performers: [{ ...s.performers[0]!, name: renamed.name, parent: renamed }] }));
    w.tpdb.broken = (url) => (url.pathname === "/scenes" && url.searchParams.get("performer_id") === "7" && url.searchParams.get("page") === "2" ? 500 : null);
    const renamedKept = () => w.kept().filter((i) => JSON.stringify(i.fields?.performers).includes("Lane-Moss")).length;
    await work(w, 2 * HOUR);
    assert.equal(renamedKept(), 35, "the first and third pages");
    w.tpdb.broken = null;
    await work(w, 2 * HOUR);
    assert.equal(renamedKept(), 60);
  }));

  it("waits while ThePornDB is down, nothing left out", withClock(T0, async () => {
    const w = await holding([first, second]);
    await work(w, HOUR);
    w.edit(first, "Behind The Pier (new)");
    w.tpdb.broken = () => 500;
    await work(w, 12 * HOUR);
    assert.equal(await leftOutRow(w), undefined);
    w.tpdb.broken = null;
    await work(w, 2 * HOUR);
    assert.equal(w.titleOf(first), "Behind The Pier (new)");
  }));
});

const syncState = async (w: Holding) => JSON.parse((await w.h.kv.get("theporndb/sync"))!) as { lastFinished: number };
const passedOverRow = async (w: Holding) => (await diagnosticsPage(w.h, Date.now())).data.catalogue.find((r) => r.key === "passed-over")?.value;

describe("A list of changes longer than ThePornDB lists (10,000)", () => {
  /** 10,050 Scenes changed a minute apart, listed the newest first: a held one of the Recent days is among the oldest, not listed. */
  async function changedMany() {
    const w = await holding([first]);
    (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, theporndbRecentDays: 30 }) };
    await work(w, HOUR);
    const many = Array.from({ length: 10_050 }, (_, i) => ({ ...tpdbScene(100 + i, "2026-01-01"), last_updated: stamp(T0 + 2 * HOUR + i * 60_000) }));
    many[20] = { ...first, title: "Behind The Pier (new)", last_updated: many[20]!.last_updated };
    w.tpdb.scenes = many.reverse();
    // The install was off while they changed.
    mock.timers.setTime(T0 + 2 * HOUR + 10_051 * 60_000);
    return w;
  }

  it("is read once more, then passed over: the Recent days are walked again, their held Scenes too, and Diagnostics says so", withClock(T0, async () => {
    const w = await changedMany();
    await work(w, HOUR);
    assert.equal(await passedOverRow(w), undefined, "read once more first");
    await work(w, 2 * DAY);
    const asked = changesAsked(w);
    assert.equal(asked.filter((a) => a.page === 100).length, 2, "its 100 pages twice, never again");
    assert.ok(asked.at(-1)!.from > Date.now() - 3 * HOUR, "the position moved on");
    assert.equal(w.titleOf(first), "Behind The Pier (new)", "a change passed over, of a Scene of the Recent days");
    assert.match((await passedOverRow(w)) ?? "", /10,000/);
  }));

  it("ends its run though ThePornDB fails on one of its Scenes every time", withClock(T0, async () => {
    const w = await changedMany();
    w.tpdb.broken = failsOn(w.tpdb.scenes[0]!, w.tpdb.scenes.at(-1)!);
    await work(w, DAY);
    assert.ok((await syncState(w)).lastFinished > Date.now() - 3 * HOUR);
    assert.ok(changesAsked(w).at(-1)!.from > Date.now() - 4 * HOUR);
  }));

  it("passes over a page ThePornDB fails on for more than a day", withClock(T0, async () => {
    const w = await holding([first]);
    await work(w, HOUR);
    const from = changesAsked(w).at(-1)!.from;
    // Every page 1 asked since then or before, whatever changed.
    w.tpdb.broken = (url) => (url.pathname === "/changes/scenes" && url.searchParams.get("page") === "1" && Date.parse(url.searchParams.get("from")!) <= T0 + 2 * HOUR ? 500 : null);
    await work(w, 12 * HOUR);
    assert.ok(changesAsked(w).at(-1)!.from >= from && changesAsked(w).at(-1)!.from <= T0 + 2 * HOUR, "read again by each run meanwhile");
    await work(w, DAY);
    assert.ok(changesAsked(w).at(-1)!.from > Date.now() - 4 * HOUR);
    assert.ok(await passedOverRow(w));
    assert.equal(await leftOutRow(w), undefined, "nothing asks for that page again");
  }));

  it("keeps its position while the whole list fails: nothing was read, and asking costs a request an hour", withClock(T0, async () => {
    const w = await holding([first]);
    await work(w, HOUR);
    w.edit(first, "Behind The Pier (new)");
    w.tpdb.broken = (url) => (url.pathname === "/changes/scenes" ? 500 : null);
    await work(w, 3 * DAY);
    assert.equal(await passedOverRow(w), undefined);
    assert.match((await leftOutRow(w)) ?? "", /the list of changed Scenes/);
    w.tpdb.broken = null;
    await work(w, 2 * HOUR);
    assert.equal(w.titleOf(first), "Behind The Pier (new)");
    assert.equal(await leftOutRow(w), undefined);
  }));
});

/** A Studio of 70 Scenes over 70 days, and another of 5: two histories, three pages and one. */
function twoStudios(settings: Record<string, unknown> = {}) {
  const other: TpdbSite = { ...only, uuid: tpdbUuid(12, 1), id: 12, name: "Meadow Films", url: null };
  const long = Array.from({ length: 70 }, (_, i) => scene(i + 1, `Pier ${i + 1}`, dayOf(T0 - (i + 40) * DAY)));
  const short = Array.from({ length: 5 }, (_, i) => ({ ...scene(100 + i, `Meadow ${i}`, dayOf(T0 - (i + 40) * DAY)), site: other }));
  const w = thePornDBInstall();
  Object.assign(w.tpdb, { scenes: [...long, ...short], sites: [only, other], performers: [ada] });
  (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, theporndbRecentDays: 0, packFavourites: false, ...settings }) };
  const favourite = (s: TpdbSite) => stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id } }", { id: `tpdb-${s.uuid}`, favorite: true });
  const held = (of: TpdbScene[]) => of.filter((s) => w.kept().some((i) => i.id === idOf(s))).length;
  return { ...w, other, long, short, favourite, held };
}
const pageOf = (url: URL, page: number) => url.pathname === "/scenes" && url.searchParams.get("page") === String(page);

describe("What ThePornDB fails on every time, in a Favourite's history", () => {
  it("leaves out a page and walks on, and reads it a day later", withClock(T0, async () => {
    const w = twoStudios();
    await w.favourite(only);
    w.tpdb.broken = (url) => (url.searchParams.get("site_id") === "30247" && url.searchParams.get("orderBy") === "recently_released" && pageOf(url, 2) ? 500 : null);
    await work(w, 3 * HOUR);
    assert.equal(w.held(w.long), 45, "the first and the last page");
    assert.match((await leftOutRow(w)) ?? "", /page 2 of Harbour Studio's history/);
    w.tpdb.broken = null;
    await work(w, 2 * DAY);
    assert.equal(w.held(w.long), 70);
    assert.equal(await leftOutRow(w), undefined);
  }));

  it("lets the other histories go on when the whole of one fails, and tries it again each day", withClock(T0, async () => {
    const w = twoStudios();
    await w.favourite(only);
    mock.timers.setTime(Date.now() + 1000);
    await w.favourite(w.other);
    w.tpdb.broken = (url) => (url.searchParams.get("site_id") === "30247" ? 500 : null);
    await work(w, 3 * HOUR);
    assert.deepEqual([w.held(w.long), w.held(w.short)], [0, 5]);
    w.tpdb.broken = null;
    await work(w, 2 * DAY);
    assert.equal(w.held(w.long), 70);
    assert.equal(await leftOutRow(w), undefined);
  }));

  it("waits while ThePornDB is down, nothing left out", withClock(T0, async () => {
    const w = twoStudios();
    await w.favourite(only);
    w.tpdb.broken = () => 500;
    await work(w, 12 * HOUR);
    assert.equal(await leftOutRow(w), undefined);
    w.tpdb.broken = null;
    await work(w, 2 * HOUR);
    assert.equal(w.held(w.long), 70);
  }));
});

describe("What ThePornDB fails on every time, in the Recent days", () => {
  /** Three days of 60 Scenes each. */
  function threeDays() {
    const w = thePornDBInstall();
    const days = [1, 2, 3].map((d) => Array.from({ length: 60 }, (_, i) => {
      // Someone else in each: a Studio of one Performer's alone would be a creator's own.
      const who = { ...ada, id: tpdbUuid(9000 + d * 100 + i, 2), _id: 9000 + d * 100 + i, name: `Person ${d} ${i}` };
      const s = scene(d * 100 + i, `Day ${d}, ${i}`, dayOf(T0 - d * DAY));
      return { ...s, performers: [{ ...s.performers[0]!, name: who.name, parent: who }] };
    }));
    Object.assign(w.tpdb, { scenes: days.flat(), sites: [only], performers: [ada] });
    (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, theporndbRecentDays: 3 }) };
    const held = () => days.map((d) => d.filter((s) => w.kept().some((i) => i.id === idOf(s))).length);
    return { ...w, held };
  }
  const dayAsked = (url: URL, daysAgo: number) => url.searchParams.get("date") === dayOf(T0 - daysAgo * DAY);

  it("leaves out a page of a day and walks on, and reads it a day later", withClock(T0, async () => {
    const w = threeDays();
    w.tpdb.broken = (url) => (dayAsked(url, 1) && pageOf(url, 1) ? 500 : null);
    await work(w, 3 * HOUR);
    assert.deepEqual(w.held(), [35, 60, 60]);
    assert.match((await leftOutRow(w)) ?? "", /page 1 of ThePornDB's releases of 2026-12-17/);
    w.tpdb.broken = null;
    await work(w, 2 * DAY);
    assert.deepEqual(w.held(), [60, 60, 60]);
    assert.equal(await leftOutRow(w), undefined);
  }));

  it("walks the other days when one day fails whole, and tries it again a day later", withClock(T0, async () => {
    const w = threeDays();
    w.tpdb.broken = (url) => (dayAsked(url, 1) ? 500 : null);
    await work(w, 3 * HOUR);
    assert.deepEqual(w.held(), [0, 60, 60]);
    w.tpdb.broken = null;
    await work(w, 2 * DAY);
    assert.deepEqual(w.held(), [60, 60, 60]);
    assert.equal(await leftOutRow(w), undefined);
  }));

  it("forgets what it left out of a day once the day is no longer imported", withClock(T0, async () => {
    const w = threeDays();
    w.tpdb.broken = (url) => (dayAsked(url, 3) && pageOf(url, 1) ? 500 : null);
    await work(w, 3 * HOUR);
    assert.match((await leftOutRow(w)) ?? "", /^1 left out/);
    for (let day = 0; day < 40; day++) {
      mock.timers.setTime(Date.now() + DAY);
      await runBackgroundWork(w);
    }
    assert.equal(await leftOutRow(w), undefined);
  }));
});

describe("A Studio's day StashDB fails on every time, as ThePornDB's Scenes are kept", () => {
  const meadow: TpdbSite = { ...only, uuid: tpdbUuid(30248, 1), id: 30248, name: "Meadow Films", url: "https://meadow.example" };
  /** StashDB fails on Harbour's Scenes of `day` alone, or on everything. */
  function failing(w: { h: MemoryHost }, day: string) {
    const fails = { how: "day" as "day" | "all" | "none" };
    const { http } = w.h;
    (w.h as unknown as { http: unknown }).http = httpOf(async (r: HostFetchRequest) => {
      const theDay = /StudioScenesOn/.test(r.body ?? "") && (r.body ?? "").includes(HARBOUR) && (r.body ?? "").includes(day);
      return new URL(r.url).hostname === "stashdb.org" && (fails.how === "all" || (fails.how === "day" && theDay)) ? { status: 500, headers: {}, body: "" } : ((await http!.fetch(r)) as never);
    });
    return fails;
  }
  const held = (w: { h: MemoryHost }) => w.h.storedItems(KIND).map((i) => i.title).sort();
  async function recentDays() {
    const w = await bothKeys([], [twinOf(second, 62)]);
    w.tpdb.scenes = [second, { ...scene(5, "Hay Day", "2026-12-14"), site: meadow }, { ...scene(6, "Barn Dance", "2026-12-12"), site: meadow }];
    w.tpdb.sites = [only, meadow];
    (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, stashdbScope: "whole", theporndbRecentDays: 7, creatorSites: "true" }) };
    return { ...w, fails: failing(w, "2026-12-14") };
  }

  it("holds no new release: the day's Scenes are imported after a few tries, and Merged once StashDB answers", withClock(T0, async () => {
    const w = await recentDays();
    await work(w, 3 * HOUR);
    assert.deepEqual(held(w), ["Barn Dance", "Hay Day", "Late Checkout"]);
    assert.match((await leftOutRow(w)) ?? "", /Late Checkout/);
    w.fails.how = "none";
    await work(w, 4 * DAY);
    assert.equal(await mergedInto(w, second), stashId(62));
    assert.equal(await leftOutRow(w), undefined);
  }));

  it("imports nothing while StashDB is down, however long", withClock(T0, async () => {
    const w = await recentDays();
    w.fails.how = "all";
    await work(w, 2 * DAY);
    assert.deepEqual(held(w), []);
    w.fails.how = "none";
    await work(w, 3 * HOUR);
    assert.ok(held(w).includes("Hay Day"));
    assert.ok(!w.h.storedItems(KIND).some((i) => i.id === idOf(second)), "StashDB's own");
  }));

  it("holds no change the sync brings: the others are kept again", withClock(T0, async () => {
    const other = { ...scene(5, "Hay Day", "2026-12-12"), site: meadow };
    const w = await bothKeys([second, other], []);
    w.tpdb.sites = [only, meadow];
    // StashDB knows Harbour Studio.
    w.db.scenes = [twinOf(scene(4, "Night Ferry", "2026-12-01"), 61)];
    await work(w, 2 * HOUR);
    failing(w, "2026-12-14");
    const changed = new Date(Date.now()).toISOString();
    w.tpdb.scenes = [{ ...second, title: "Late Checkout Again", last_updated: changed }, { ...other, title: "Hay Day Again", last_updated: changed }];
    await work(w, 6 * HOUR);
    assert.deepEqual(held(w), ["Hay Day Again", "Late Checkout Again"]);
  }));
});
