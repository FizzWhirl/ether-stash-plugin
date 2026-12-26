// ThePornDB's studio Scenes in the Scene index (#224; docs/scene-index/spec.md, "Filling it"): which
// Studios are asked for, the walk by rounds, the daily changes, and what the Status page says. Driven
// as Ether drives it, a step a call, over the ThePornDB fake at its pace.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { markedHeld } from "../src/catalogue/index-held.ts";
import { INDEX_STATE_KEY } from "../src/catalogue/index-state.ts";
import { KEPT_FOR_OTHERS } from "../src/catalogue/index-task.ts";
import { upsertScenes } from "../src/catalogue/scene-writes.ts";
import { sceneIndex } from "../src/index/scene-index.ts";
import { statusPage } from "../src/status/page.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import type { TpdbPerformer, TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { readList, siteRow, sortSites, type Above } from "../src/theporndb/index-sites.ts";
import { readThePornDBIndex, THEPORNDB_INDEX_KEY, thePornDBWalked, type ThePornDBIndex } from "../src/theporndb/index-state.ts";
import { thePornDBIndexStep, thePornDBIndexTask } from "../src/theporndb/index-task.ts";
import { sceneFromThePornDB } from "../src/theporndb/source.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import { QUEUE, UPKEEP } from "../src/work/chooser.ts";
import type { TaskStep } from "../src/work/task.ts";
import { sceneToItem } from "../src/catalogue/item.ts";

const T0 = Date.parse("2026-12-26T10:00:00Z");
const DAY = 86_400_000;
const dayOf = (daysAgo: number) => new Date(T0 - daysAgo * DAY).toISOString().slice(0, 10);

const site = (id: number, name: string, parent: TpdbSite | null = null, network: TpdbSite | null = null): TpdbSite => ({
  uuid: tpdbUuid(id, 1), id, name, url: null, parent_id: parent?.id ?? null, network_id: network?.id ?? null, parent, network,
});
const performer = (id: number, name: string): TpdbPerformer => ({ id: tpdbUuid(id, 2), _id: id, name, disambiguation: null, aliases: [], extras: { gender: "Female", birthday: "1995-05-05" } });
const cast = [1, 2, 3, 4, 5, 6].map((n) => performer(n, `Person ${"ABCDEF"[n - 1]}`));

let made = 0;
/** `many` Scenes of a site, a day apart from `daysAgo` on, each with another Performer unless one is named. */
const scenesOf = (on: TpdbSite, many: number, daysAgo = 1, by?: TpdbPerformer): TpdbScene[] =>
  Array.from({ length: many }, (_, i) => {
    const n = ++made;
    const p = by ?? cast[i % cast.length]!;
    return { ...tpdbScene(n, dayOf(daysAgo + i), T0 - 100 * DAY), site: on, duration: 1200, performers: [{ id: tpdbUuid(n, 3), _id: 100_000 + n, name: p.name, parent: p }], tags: [{ id: 5, uuid: tpdbUuid(5, 4), name: "Outdoor" }] };
  });

const network = site(1, "Harbour Network");
const north = site(2, "North Pier", null, network);
const south = site(3, "South Pier", network, network);
const series = site(20, "Lantern");
const lantern = [21, 22, 23, 24].map((id) => site(id, `Lantern: Chapter ${id}`, series, series));
const plainSeries = [25, 26, 27].map((id) => site(id, `Lamp ${id}`, series, series));
const platform = site(40, "ClipTown");
const pages = Array.from({ length: 12 }, (_, i) => site(41 + i, `Clip Town: Creator ${i}`, platform, platform));
const plainPage = site(60, "Ms Someone", null, platform);
const lone = site(70, "Quiet Studio");
const solo = site(71, "Not Her Name");
const herOwn = site(72, "Person B");

/** An install of ThePornDB alone, its index not begun. */
function world(sites: TpdbSite[], scenes: TpdbScene[]) {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.sites = [...sites];
  tpdb.scenes = scenes;
  const w = thePornDBInstall(tpdb);
  void w.h.kv.delete(THEPORNDB_INDEX_KEY);
  const step = async (): Promise<TaskStep> => {
    const s = await thePornDBIndexStep(w.h, Date.now());
    mock.timers.setTime(Date.now() + Math.max(100, s.continueInMs ?? 0));
    return s;
  };
  const run = async (until: () => boolean | Promise<boolean> = () => false): Promise<TaskStep> => {
    for (let i = 0; i < 3_000; i++) {
      const s = await step();
      if (s.done || (await until())) return s;
    }
    throw new Error("never ended");
  };
  return {
    ...w, step, run,
    rows: async () => (await sceneIndex(w.h).status()).rows,
    listed: async () => (await (await sceneIndex(w.h).at()).page({ query: { sort: "released:desc" }, offset: 0, limit: 100_000 })).ids,
    asked: () => tpdb.received.map((r) => new URL(r.url)).filter((u) => u.pathname === "/scenes" && u.searchParams.has("site_id")),
    graphs: () => tpdb.received.filter((r) => r.url.endsWith("/graphql")).map((r) => (String(r.body).match(/findScene/g) ?? []).length),
    says: async () => (await statusPage(w.h, Date.now())).data.catalogue.find((r) => r.key === "index"),
    state: () => readThePornDBIndex(w.h),
    later: (ms: number) => mock.timers.setTime(Date.now() + ms),
  };
}
type World = ReturnType<typeof world>;
const idOf = (s: TpdbScene) => `tpdb-${s.id}`;
const ids = (scenes: TpdbScene[]) => scenes.map(idOf).sort();
const edited = (s: TpdbScene, more: Partial<TpdbScene> = {}) => Object.assign(s, { last_updated: new Date(Date.now()).toISOString() }, more);
const everySite = [network, north, south, series, ...lantern, ...plainSeries, platform, ...pages, plainPage, lone, solo, herOwn];

describe("which of ThePornDB's sites are walked", () => {
  const sorted = (sites: TpdbSite[]) => {
    const above: Above = {};
    return sortSites(sites.map((s) => siteRow(s, above)));
  };
  const lists = (sites: TpdbSite[]) => sorted(sites).lists.map(readList).map((l) => [l.kind, l.site]);

  it("leaves out every site under a clip platform, and asks a studio's own series with a colon as one list with it", () => {
    const { platforms, leftOut } = sorted(everySite);
    assert.deepEqual(platforms, [platform.id.toString(36)]);
    assert.equal(leftOut, 14, "the platform, its 12 creators and the one plainly named");
    assert.deepEqual(lists(everySite), [["n", 20], ["n", 1], ["c", 70], ["c", 71], ["c", 72]], "the longer first, then the single ones");
  });

  it("asks one by one for the sites of a network that has a platform's under it, or by their parent", () => {
    const top = site(90, "Everything");
    const under = { ...platform, network_id: 90, network: top };
    const studio = site(91, "A Studio", null, top);
    const [parent, one, two] = [site(92, "B Studios", null, top), site(93, "B One", null, top), site(94, "B Two", null, top)];
    for (const child of [one, two]) Object.assign(child, { parent_id: 92, parent });
    assert.deepEqual(lists([top, under, ...pages, studio, parent, one, two]), [["n", 92], ["s", 90], ["s", 91]]);
  });
});

describe("ThePornDB's walk into the Scene index", () => {
  const all = () => {
    const kept = [...scenesOf(north, 30), ...scenesOf(south, 30), ...scenesOf(lantern[0]!, 3), ...scenesOf(plainSeries[0]!, 3), ...scenesOf(lone, 55, 40)];
    const creators = [...scenesOf(pages[0]!, 5), ...scenesOf(plainPage, 5), ...scenesOf(solo, 30, 1, cast[0]), ...scenesOf(herOwn, 2, 1, cast[1])];
    /** Of the network's and the lone Studio. */
    const some = kept.filter((s) => [north, south, lone].includes(s.site!));
    return { kept, creators, some };
  };

  it("reads every studio's Scenes and no creator's, writes none to Ether, and leaves a creator's own site out from its first page on", withClock(T0, async () => {
    const { kept, creators } = all();
    const w = world(everySite, [...creators, ...kept]);
    assert.equal(await thePornDBWalked(w.h), false);
    const s = await w.run();
    assert.match(s.progress, /^Every studio Scene of ThePornDB/);
    assert.deepEqual((await w.listed()).sort(), ids(kept));
    assert.equal(w.kept().length, 0);
    assert.equal(await thePornDBWalked(w.h), true);
    const askedOf = (n: number) => w.asked().filter((u) => u.searchParams.get("site_id") === String(n)).length;
    for (const creator of [platform, ...pages, plainPage]) assert.equal(askedOf(creator.id), 0, creator.name);
    assert.equal(askedOf(71), 1, "its first page only");
    assert.equal(askedOf(72), 1);
    assert.equal((await w.says())?.value, "All 121 studio Scenes of ThePornDB");
    assert.deepEqual([...new Set(((await w.h.kv.list("theporndb/index/")) as string[]).map((k) => k.split("/")[2]))].sort(), ["above", "sites", "state"], "what the walk alone needed is gone");
  }));

  it("asks every list for its first page, then every list for its second", withClock(T0, async () => {
    const { some: kept } = all();
    const w = world([network, north, south, lone], kept);
    await w.run();
    assert.deepEqual(w.asked().map((u) => [u.searchParams.get("site_id"), u.searchParams.get("page")].join(" p")), ["1 p1", "70 p1", "1 p2", "70 p2", "1 p3", "70 p3"]);
  }));

  it("keeps ThePornDB's pace, and steps aside while others take its turns", withClock(T0, async () => {
    const w = world([lone], scenesOf(lone, 200));
    await w.run();
    const at = w.tpdb.receivedAt;
    for (let i = 1; i < at.length; i++) assert.ok(at[i]! - at[i - 1]! >= 3_000, `${at[i]! - at[i - 1]!} ms`);

    const busy = world([lone], scenesOf(lone, 200));
    // The list of sites, then the lists made of it.
    await busy.step();
    await busy.step();
    await busy.h.kv.put("theporndb/pace", JSON.stringify({ v: 1, next: Date.now() + 2_000, until: 0, cooldownMs: 0 }));
    const s = await thePornDBIndexStep(busy.h, Date.now());
    assert.equal(s.refused, undefined);
    assert.equal(s.done, false);
    assert.ok(s.continueInMs! >= 30_000);
  }));

  it("resumes from the place in storage after an outage", withClock(T0, async () => {
    const { some: kept } = all();
    const w = world([network, north, south, lone], kept);
    await w.run(() => w.asked().length === 3);
    const before = await w.state();
    w.tpdb.down = "no route to host";
    const failed = await w.step();
    assert.equal(failed.failed, true);
    assert.match((await w.says())!.value, /ThePornDB did not answer; it is asked again every 15 minutes$/);
    assert.equal((await w.says())!.tone, "warning");
    assert.deepEqual({ ...(await w.state()), waits: undefined }, { ...before, waits: undefined }, "its place is kept");
    w.tpdb.down = null;
    w.later(60_000);
    const asked = w.asked().length;
    await w.run();
    assert.equal(w.asked().length - asked, 3, "no page read before is asked again");
    assert.deepEqual((await w.listed()).sort(), ids(kept));
  }));

  it("is read again when the index is gone from storage", withClock(T0, async () => {
    const { some: kept } = all();
    const w = world([network, north, south, lone], kept);
    await w.run();
    await sceneIndex(w.h).remove(ids(kept));
    // Found when the task runs next: by the day's changes at the latest.
    w.later(DAY);
    await w.run(async () => (await sceneIndex(w.h).status()).rows.theporndb > 0 && (await thePornDBWalked(w.h)) && !(await w.state()).changes);
    assert.deepEqual((await w.listed()).sort(), ids(kept));
  }));

  it("splits a list past 10,000 by date, a day with more than that too", withClock(T0, async () => {
    // Ten a day, but for the day that has 10,100 alone.
    const scenes = scenesOf(lone, 10_500).map((s, i) => ({ ...s, date: dayOf(i < 200 ? Math.floor(i / 10) : i < 10_300 ? 20 : 21 + Math.floor((i - 10_300) / 10)) }));
    const w = world([lone], scenes);
    await w.run();
    const bounds = [...new Set(w.asked().map((u) => `${u.searchParams.get("date_operation") ?? ""}${u.searchParams.get("date") ?? ""}`))];
    assert.deepEqual(bounds, ["", `<=${dayOf(20)}`, `<${dayOf(20)}`]);
    const held = new Set(await w.listed());
    const missed = scenes.filter((s) => !held.has(idOf(s)));
    assert.ok(missed.length <= 100 && missed.every((s) => s.date === dayOf(20)), "only of the day ThePornDB does not list whole");
  }));

  it("passes over a page ThePornDB fails on every time, and asks for it again the next day", withClock(T0, async () => {
    const scenes = scenesOf(lone, 60);
    const w = world([lone], scenes);
    w.tpdb.broken = (url) => (url.pathname === "/scenes" && url.searchParams.get("page") === "2" && url.searchParams.has("site_id") ? 500 : null);
    await w.run();
    assert.equal(await thePornDBWalked(w.h), true);
    assert.equal((await w.listed()).length, 35);
    w.tpdb.broken = null;
    w.later(DAY + 60_000);
    await w.run();
    assert.equal((await w.listed()).length, 60);
    assert.equal(await w.h.kv.get("theporndb/left-out/index"), null);
  }));

  it("takes over the row of a Scene held in Ether, and leaves one Merged into StashDB's out", withClock(T0, async () => {
    const scenes = scenesOf(lone, 3);
    const w = world([lone], scenes);
    const held = sceneFromThePornDB(scenes[0]!);
    await upsertScenes(w.h, [sceneToItem(held, true)], new Map([[held.id, held]]));
    assert.equal((await w.rows()).held, 1);
    await w.h.kv.put(`theporndb/merge/into/${scenes[1]!.id.slice(0, 2)}`, JSON.stringify({ [idOf(scenes[1]!)]: "a-stashdb-id" }));
    await w.run();
    assert.deepEqual(await w.rows(), { stashdb: 0, theporndb: 2, held: 0 });
    assert.deepEqual([...(await markedHeld(w.h, ids(scenes)))], [held.id], "still known as held");
  }));

  it("leaves the oldest out past its share of storage, says so, and goes on when there is room", withClock(T0, async () => {
    const { some: kept } = all();
    const w = world([network, north, south, lone], kept);
    await w.run(() => w.asked().length === 2);
    let quotaBytes = KEPT_FOR_OTHERS;
    Object.assign(w.h.cache!, { usage: async () => ({ quotaBytes, bytes: 0 }) });
    assert.equal(await thePornDBIndexTask.wanted(w.h, Date.now()), null);
    assert.equal((await w.says())!.value, "ThePornDB: 50 studio Scenes so far, the newest first. Ether's storage for the plugin has no room for more: the oldest are left out");
    assert.equal((await w.says())!.tone, "default");
    assert.equal(await thePornDBWalked(w.h), false);
    quotaBytes = 4 * KEPT_FOR_OTHERS;
    assert.equal(await thePornDBIndexTask.wanted(w.h, Date.now()), QUEUE);
    await w.run();
    assert.equal((await w.listed()).length, kept.length);
  }));

  it("waits for StashDB's walk, and is not wanted without a token or with its card off", withClock(T0, async () => {
    const w = world([lone], scenesOf(lone, 3));
    assert.equal(await thePornDBIndexTask.wanted(w.h, T0), QUEUE);
    assert.equal((await w.says())!.value, "ThePornDB: starts soon");
    w.h.secrets.set(API_KEY_SECRET, "key");
    assert.equal(await thePornDBIndexTask.wanted(w.h, T0), null);
    assert.match((await w.says())!.value, /ThePornDB: after StashDB's$/);
    // One that stands still is not waited for: a rejected key, no answer, no room.
    await w.h.kv.put(INDEX_STATE_KEY, JSON.stringify({ v: 1, held: "in", waits: "StashDB rejected the API key" }));
    assert.equal(await thePornDBIndexTask.wanted(w.h, T0), QUEUE);
    assert.equal((await thePornDBIndexStep(w.h, T0)).done, false);
    await w.h.kv.delete(THEPORNDB_INDEX_KEY);
    await w.h.kv.delete(INDEX_STATE_KEY);
    (w.h as unknown as { settings: unknown }).settings = { get: () => ({ "integration.stashdb.enabled": false }) };
    assert.equal(await thePornDBIndexTask.wanted(w.h, T0), QUEUE, "its card is off");
    (w.h as unknown as { settings: unknown }).settings = { get: () => ({}) };
    assert.equal(await thePornDBIndexTask.wanted(w.h, T0), null);
    await w.h.kv.put(INDEX_STATE_KEY, JSON.stringify({ v: 1, held: "in", stashdb: { since: "", cursor: null, tail: [], walked: 0, total: 0, caughtUp: true } }));
    assert.equal(await thePornDBIndexTask.wanted(w.h, T0), QUEUE);
    (w.h as unknown as { settings: unknown }).settings = { get: () => ({ "integration.theporndb.enabled": false }) };
    assert.equal(await thePornDBIndexTask.wanted(w.h, T0), null);
  }));

  it("says how far it is and about how long is left", withClock(T0, async () => {
    const lones = Array.from({ length: 120 }, (_, i) => site(200 + i, `Studio ${i}`));
    const w = world(lones, lones.flatMap((s) => scenesOf(s, 30)));
    await w.step();
    assert.equal((await w.says())!.value, "ThePornDB: reading its list of Studios, page 2 of 2");
    await w.step();
    await w.step();
    assert.equal((await w.says())!.value, "ThePornDB: 0 studio Scenes so far, the newest first");
    await w.run(() => w.asked().length === 60);
    // 60 first pages and 120 second ones, three seconds each.
    assert.equal((await w.says())!.value, "ThePornDB: 1,500 studio Scenes so far, the newest first, about 9 minutes left");
  }));
});

describe("ThePornDB's changes in the Scene index", () => {
  /** Walked, then a day later. */
  async function walked(scenes: TpdbScene[], sites = everySite): Promise<World> {
    const w = world(sites, scenes);
    await w.run();
    assert.equal(await thePornDBIndexTask.wanted(w.h, Date.now()), null);
    w.later(DAY);
    assert.equal(await thePornDBIndexTask.wanted(w.h, Date.now()), UPKEEP);
    return w;
  }

  it("brings in new, edited and deleted Scenes, 100 a request, and drops what became a creator's", withClock(T0, async () => {
    const scenes = scenesOf(lone, 6);
    // The one creator's own site is met by the walk.
    const theirOwn = scenesOf(solo, 30, 1, cast[0]);
    const w = await walked([...scenes, ...theirOwn]);
    const [renamed, moved, gone, same] = scenes as [TpdbScene, TpdbScene, TpdbScene, TpdbScene];
    edited(renamed, { title: "Another Title", date: dayOf(300) });
    edited(moved, { site: pages[3]! });
    const fresh = scenesOf(north, 240).map((s) => edited(s));
    const theirs = [...scenesOf(pages[1]!, 2), ...scenesOf(plainPage, 2), ...scenesOf(solo, 2), ...scenesOf(herOwn, 2, 1, cast[1])].map((s) => edited(s));
    w.tpdb.scenes.push(...fresh, ...theirs);
    // Deleted: ThePornDB lists its change, and has it no more.
    const list = w.tpdb.fetch.bind(w.tpdb);
    w.tpdb.scenes.splice(w.tpdb.scenes.indexOf(gone), 1);
    w.tpdb.fetch = async (r) => {
      const answer = await list(r);
      if (!r.url.includes("/changes/scenes") || !r.url.endsWith("page=1")) return answer;
      const body = JSON.parse(answer.body) as { data: unknown[] };
      return { ...answer, body: JSON.stringify({ ...body, data: [{ id: gone._id, uuid: gone.id }, ...body.data] }) };
    };
    const s = await w.run();
    assert.equal(s.progress, "ThePornDB's changes are in the Scene index.");
    assert.deepEqual((await w.listed()).sort(), ids([renamed, same, ...scenes.slice(4), ...fresh]));
    assert.equal((await w.listed()).at(-1), idOf(renamed), "by its new day");
    assert.deepEqual(w.graphs(), [100, 1, 100, 50], "a page of ids at a time (the first has the deleted one besides)");
    assert.equal(await thePornDBIndexTask.wanted(w.h, Date.now()), null);
  }));

  it("puts the same row for a changed Scene as the walk does", withClock(T0, async () => {
    const [one] = scenesOf(south, 1) as [TpdbScene];
    const w = world([network, north, south], [one]);
    await w.run();
    const ask = async (field: string, value: string) => (await (await sceneIndex(w.h).at()).page({ query: { facets: { [field]: [value] } }, offset: 0, limit: 5 })).count;
    const facets: [string, string][] = [["studio", "South Pier"], ["network", "Harbour Network"], ["performers", "Person A"], ["performerIds", idOf({ id: cast[0]!.id } as TpdbScene)], ["tags", "Outdoor"], ["genders", "Female"], ["duration", "1200"], ["ages", "31"]];
    const before = await Promise.all(facets.map(([f, v]) => ask(f, v)));
    assert.ok(before.filter((c) => c === 1).length >= 6, JSON.stringify(before));
    edited(one);
    w.later(DAY);
    edited(one);
    await w.run();
    assert.deepEqual(w.graphs(), [1]);
    assert.deepEqual(await Promise.all(facets.map(([f, v]) => ask(f, v))), before);
  }));

  it("asks once for a site added since the walk, and takes its Scenes with what it is under, or for a creator's", withClock(T0, async () => {
    const scenes = scenesOf(lone, 2);
    const w = await walked([...scenes]);
    const isle = site(400, "Island Films", null, site(401, "New Network"));
    const [pier, alone] = [site(402, "West Pier", network, network), site(403, "Another Studio")];
    const theirs = site(404, "Ms Newcomer", platform, platform);
    const added = [isle, pier, alone].flatMap((s) => scenesOf(s, 2).map((x) => edited(x)));
    w.tpdb.sites.push(isle, pier, alone, theirs);
    w.tpdb.scenes.push(...added, ...scenesOf(theirs, 2).map((s) => edited(s)));
    await w.run();
    const askedFor = () => w.tpdb.received.map((r) => new URL(r.url).pathname).filter((p) => p.startsWith("/sites/")).sort();
    assert.deepEqual(askedFor(), [isle, pier, alone, theirs].map((s) => `/sites/${s.uuid}`), "each by itself, once");
    assert.deepEqual((await w.listed()).sort(), ids([...scenes, ...added]));
    const under = async (name: string) => (await (await sceneIndex(w.h).at()).page({ query: { facets: { network: [name] } }, offset: 0, limit: 9 })).ids.sort();
    assert.deepEqual(await under("New Network"), ids(added.slice(0, 2)));
    assert.deepEqual(await under("Harbour Network"), ids(added.slice(2, 4)));

    const more = [isle, theirs].flatMap((s) => scenesOf(s, 1).map((x) => edited(x)));
    w.tpdb.scenes.push(...more);
    w.later(DAY);
    for (const s of more) edited(s);
    await w.run();
    assert.equal(askedFor().length, 4, "known from then on");
    assert.deepEqual(await under("New Network"), ids([...added.slice(0, 2), more[0]!]));
    assert.equal((await w.listed()).length, scenes.length + added.length + 1);
  }));

  it("takes a site ThePornDB has not, or fails on every time, as one under nobody", withClock(T0, async () => {
    const w = await walked(scenesOf(lone, 2));
    const [unlisted, failing] = [site(410, "Unlisted Studio"), site(411, "Failing Studio")];
    w.tpdb.sites.push(failing);
    w.tpdb.scenes.push(...[unlisted, failing].flatMap((s) => scenesOf(s, 1).map((x) => edited(x))));
    w.tpdb.broken = (url) => (url.pathname === `/sites/${failing.uuid}` ? 500 : null);
    await w.run();
    assert.equal((await w.listed()).length, 4);
    assert.equal(await w.h.kv.get("theporndb/left-out/index"), null);
  }));

  it("keeps a held creator's Scene as held", withClock(T0, async () => {
    const [scene] = scenesOf(lone, 2) as [TpdbScene, TpdbScene];
    const w = world(everySite, [scene]);
    const held = sceneFromThePornDB(scene);
    await upsertScenes(w.h, [sceneToItem(held, true)], new Map([[held.id, held]]));
    await w.run();
    assert.deepEqual(await w.rows(), { stashdb: 0, theporndb: 1, held: 0 });
    w.later(DAY);
    edited(scene, { site: pages[0]! });
    await w.run();
    assert.deepEqual(await w.rows(), { stashdb: 0, theporndb: 0, held: 1 });
  }));

  it("asks again for fewer Scenes when a request fails, and the next day for one that fails alone", withClock(T0, async () => {
    const scenes = scenesOf(lone, 2);
    const w = await walked([...scenes]);
    const fresh = scenesOf(lone, 60).map((s) => edited(s));
    w.tpdb.scenes.push(...fresh);
    w.tpdb.graphqlMost = 20;
    w.tpdb.graphqlFailsOn.add(fresh[7]!.id);
    await w.run();
    assert.deepEqual((await w.listed()).sort(), ids([...scenes, ...fresh.filter((s) => s !== fresh[7])]));
    assert.equal((await w.state()).changes, undefined, "the run is over without it");
    w.tpdb.graphqlFailsOn.clear();
    w.later(DAY + 60_000);
    await w.run();
    assert.equal((await w.listed()).length, 62);
    assert.equal(await w.h.kv.get("theporndb/left-out/index"), null);
  }));

  it("waits where it is while ThePornDB is down", withClock(T0, async () => {
    const w = await walked(scenesOf(lone, 2));
    const fresh = scenesOf(lone, 5).map((s) => edited(s));
    w.tpdb.scenes.push(...fresh);
    w.tpdb.down = "no route to host";
    for (let i = 0; i < 12; i++) {
      await w.step();
      w.later(15 * 60_000);
    }
    assert.equal(await w.h.kv.get("theporndb/left-out/index"), null, "nothing is left out");
    w.tpdb.down = null;
    await w.run();
    assert.equal((await w.listed()).length, 7);
  }));

  it("walks the first rounds again after a gap ThePornDB does not list, and lists go on being answered", withClock(T0, async () => {
    const old = scenesOf(lone, 120);
    const w = await walked([...old]);
    w.later(30 * DAY);
    // Added in the gap: dated from the day of the walk on, and a new Studio's.
    const added = site(300, "New Studio");
    w.tpdb.sites.push(added);
    const missed = [...scenesOf(lone, 30, -31), ...scenesOf(added, 3, -20)].map((s) => ({ ...s, last_updated: new Date(T0 + 5 * DAY).toISOString() }));
    w.tpdb.scenes.push(...missed);
    await w.run();
    assert.equal(await thePornDBIndexTask.wanted(w.h, Date.now()), QUEUE, "the walk is owed");
    assert.equal(await thePornDBWalked(w.h), true);
    const before = w.asked().length;
    await w.run();
    assert.deepEqual((await w.listed()).sort(), ids([...old, ...missed]));
    assert.equal(w.asked().length - before, 7, "two pages of Quiet Studio, as far as the gap, and one of each other list");
    assert.equal((await w.state()).owed, undefined);
    assert.equal(await thePornDBIndexTask.wanted(w.h, Date.now()), null);
  }));

  it("goes on during the walk once the platforms are known, and Run now asks for it at once", withClock(T0, async () => {
    const scenes = scenesOf(lone, 60);
    const w = world([lone, platform, ...pages], scenes);
    assert.equal(await thePornDBIndexTask.runNow(w.h, T0), true);
    await w.run(() => w.asked().length === 1);
    w.later(1000);
    const fresh = scenesOf(lone, 1, 300).map((s) => edited(s));
    w.tpdb.scenes.push(...fresh);
    assert.equal(await thePornDBIndexTask.wanted(w.h, Date.now()), QUEUE);
    await thePornDBIndexTask.runNow(w.h, Date.now());
    assert.equal(await thePornDBIndexTask.wanted(w.h, Date.now()), UPKEEP);
    await w.run();
    assert.ok((await w.listed()).includes(idOf(fresh[0]!)));
    assert.equal(await thePornDBIndexTask.wanted(w.h, Date.now()), QUEUE, "the walk goes on");
    await w.run();
    assert.equal((await w.listed()).length, 61);
  }));
});

describe("a Scene both sources have", () => {
  it("is listed once, as StashDB's", withClock(T0, async () => {
    const [scene] = scenesOf(lone, 1) as [TpdbScene];
    const w = world([lone], [scene]);
    const theirs: StashScene = { ...FakeStashDB.scene(1, T0), title: scene.title.toUpperCase(), release_date: scene.date, studio: { id: "s", name: "QuietStudio", parent: null }, performers: [{ as: null, performer: { ...sceneFromThePornDB(scene).performers[0]!.performer, id: "p" } }] };
    await w.run();
    assert.deepEqual(await w.listed(), [idOf(scene)]);
    await sceneIndex(w.h).put("stashdb", [theirs]);
    assert.deepEqual(await w.listed(), [theirs.id]);
  }));
});

describe("whether a list still asks ThePornDB itself", () => {
  it("does until every list was walked to its end", async () => {
    const h = new MemoryHost();
    assert.equal(await thePornDBWalked(h), false);
    const state: ThePornDBIndex = { v: 1, read: 4, platforms: {}, walked: true };
    await h.kv.put(THEPORNDB_INDEX_KEY, JSON.stringify(state));
    assert.equal(await thePornDBWalked(h), true);
  });
});
