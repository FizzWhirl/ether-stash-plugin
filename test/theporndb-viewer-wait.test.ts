// ThePornDB answers within the Viewer's own request (the Owner's requirement of 2026-12-19, "No one
// will search again"): a search in StashFlow, or a ThePornDB Studio's or Performer's page, asks
// ThePornDB at once within a short budget, keeps what it finds and answers with it; deeper pages
// and anything ThePornDB could not answer in time are left to Background work as before. Driven as
// Ether drives it, through `handle`, with the ThePornDB fake answering over the host's HTTP.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { handle } from "../src/plugin.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { httpOf } from "../src/testing/memory-host.ts";
import { PACE_KEY, VIEWER_WAIT_KEY } from "../src/theporndb/client.ts";
import { kvIds, NUMBERS_A_KEY } from "../src/theporndb/source.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { runBackgroundWork, STASH_GRAPHQL, stashGraphQL, thePornDBInstall, withClock, type ThePornDBInstall } from "../src/testing/theporndb-install.ts";
import type { TpdbScene, TpdbSite } from "../src/theporndb/client.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");

const site = (n: number, name: string, network?: TpdbSite): TpdbSite => ({
  uuid: tpdbUuid(n, 1), id: n, parent_id: network?.id ?? null, network_id: network?.id ?? null, name, url: null,
  ...(network ? { network, parent: network } : {}),
});
const pervyPass = site(71731, "PervyPass");
const onlyBBC = site(30247, "Only BBC", pervyPass);
const manyvids = site(500, "ManyVids");
const creator = site(501, "Manyvids: sisirose", manyvids);
const sisi = { id: tpdbUuid(7, 2), _id: 7, name: "SiSi Rose", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };

function scene(n: number, title: string, date: string, on: TpdbSite): TpdbScene {
  return {
    ...tpdbScene(n, date, T0 - 86_400_000),
    title,
    created: `${date}T12:00:00.000000Z`,
    site: on,
    performers: [{ id: tpdbUuid(100 + n, 3), _id: 100 + n, name: "Sisi Rose", parent: sisi }],
    poster: `https://thumb.theporndb.net/p${n}.jpg`,
    duration: 1800,
  };
}

const booty = scene(1, "Behind The Booty", "2026-12-10", onlyBBC);
const clip = scene(2, "Behind The Booty Custom Clip", "2026-12-10", creator);

function install(): ThePornDBInstall {
  const w = thePornDBInstall();
  w.tpdb.scenes = [booty, clip];
  w.tpdb.sites = [pervyPass, onlyBBC, manyvids, creator];
  w.tpdb.performers = [sisi];
  // Creator sites Off, so the creator site's Scene a search finds is left out (#83: by default a search keeps it).
  (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, theporndbRecentDays: 0, creatorSites: "false" }) };
  return w;
}

const SCENES = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { id title } } }";
async function findScenes(w: ThePornDBInstall, filter: Record<string, unknown>, sceneFilter: Record<string, unknown> = {}) {
  return (await stashGraphQL(w, "FindScenes", SCENES, { filter, scene_filter: sceneFilter })).findScenes as { count: number; scenes: { id: string; title: string }[] };
}
const titles = (found: { scenes: { title: string }[] }) => found.scenes.map((s) => s.title);

describe("ThePornDB within the Viewer's request", () => {
  it("answers a search with what ThePornDB finds, kept, so it opens and plays by the same id", withClock(T0, async () => {
    const w = install();
    const found = await findScenes(w, { q: "Behind The Booty" });
    assert.deepEqual(titles(found), ["Behind The Booty"], "the creator site's Scene left out, as when kept");
    assert.equal(w.tpdb.received.length, 1, "one request");
    const id = found.scenes[0]!.id;
    assert.equal(id, `tpdb-${booty.id}`);

    const opened = (await stashGraphQL(w, "FindScene", "query FindScene($id: ID!) { findScene(id: $id) { id title sceneStreams { url } } }", { id })).findScene as { id: string; sceneStreams: { url: string }[] } | null;
    assert.equal(opened?.id, id, "the Scene page opens");
    assert.match(opened!.sceneStreams[0]!.url, /^\/stash\/\.ether-media\//, "with its stream, Ether's ticket for the kept item");
    const picture = await handle({ method: "GET", path: `/ether/v1/frontend/stash/scene/${id}/screenshot`, headers: { "X-Ether-Viewer": "12" } }, w.h);
    assert.deepEqual((picture as unknown as { art?: unknown }).art, { itemRef: `pk:community.fizzwhirl.adult-scenes:scene:${id}`, role: "poster" }, "its picture is the kept item's");

    await runBackgroundWork(w);
    assert.equal(w.tpdb.received.filter((r) => r.url.includes("q=")).length, 1, "Background work does not search it again");
  }));

  it("asks ThePornDB once for the same search, however often StashFlow sends it", withClock(T0, async () => {
    const w = install();
    await findScenes(w, { q: "Behind The Booty" });
    await findScenes(w, { q: "behind  the booty", sort: "title" });
    mock.timers.setTime(Date.now() + 60 * 60_000);
    assert.deepEqual(titles(await findScenes(w, { q: "Behind The Booty", sort: "date", direction: "DESC" })), ["Behind The Booty"]);
    assert.equal(w.tpdb.received.length, 1);
  }));

  it("answers with what is held when ThePornDB is slower than the budget, and Background work fetches it", withClock(T0, async () => {
    const w = install();
    w.tpdb.slowMs = 10_000;
    assert.equal((await findScenes(w, { q: "Behind The Booty" })).count, 0, "nothing held yet, and no error");
    assert.equal(w.tpdb.received[0]?.timeoutMs, 4_000, "the request waited 4 s at most");
    await findScenes(w, { q: "Behind The Booty" });
    assert.equal(w.tpdb.received.length, 1, "not tried again in the Viewer's request");
    w.tpdb.slowMs = 0;
    await runBackgroundWork(w);
    assert.deepEqual(titles(await findScenes(w, { q: "Behind The Booty" })), ["Behind The Booty"]);
  }));

  it("answers with what is held while ThePornDB is cooling down, asking it nothing", withClock(T0, async () => {
    const w = install();
    w.tpdb.refuseAll = true;
    await runBackgroundWork(w, 1);
    await findScenes(w, { q: "Other Words" });
    const refused = w.tpdb.received.length;
    assert.equal((await findScenes(w, { q: "Behind The Booty" })).count, 0);
    assert.equal(w.tpdb.received.length, refused, "the cooldown holds the Viewer's request too");
    w.tpdb.refuseAll = false;
    mock.timers.setTime(Date.now() + 61 * 60_000);
    await runBackgroundWork(w);
    assert.deepEqual(titles(await findScenes(w, { q: "Behind The Booty" })), ["Behind The Booty"]);
  }));

  it("answers a Studio's page with its newest Scenes", withClock(T0, async () => {
    const w = install();
    const many = Array.from({ length: 40 }, (_, i) => scene(200 + i, `Episode ${String(i + 1).padStart(2, "0")}`, new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10), onlyBBC));
    w.tpdb.scenes.push(...many);
    const studio = { studios: { value: [`tpdb-${onlyBBC.uuid}`], modifier: "INCLUDES", depth: 0 } };
    const first = await findScenes(w, { page: 1, per_page: 25, sort: "date", direction: "DESC" }, studio);
    assert.equal(first.scenes.length, 25);
    assert.deepEqual(titles(first).slice(0, 2), ["Behind The Booty", "Episode 40"], "the newest 25, at once");
    assert.equal(w.tpdb.received.length, 2, "the site's number and its newest page");
  }));

  it("scrolls a Studio's page right after opening it: each page fetched within its request, the count ThePornDB's", withClock(T0, async () => {
    const w = install();
    const many = Array.from({ length: 70 }, (_, i) => scene(300 + i, `Episode ${String(i + 1).padStart(2, "0")}`, new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10), onlyBBC));
    w.tpdb.scenes.push(...many);
    const studio = { studios: { value: [`tpdb-${onlyBBC.uuid}`], modifier: "INCLUDES", depth: 0 } };
    // StashFlow's Studio page: 30 a page, newest first, the next page as the Viewer scrolls.
    const page = (n: number) => findScenes(w, { page: n, per_page: 30, sort: "date", direction: "DESC" }, studio);
    const first = await page(1);
    assert.equal(first.scenes.length, 30);
    assert.equal(first.count, 71, "ThePornDB's count of the Studio's Scenes, not what is held");
    mock.timers.setTime(Date.now() + 3_000);
    const second = await page(2);
    assert.deepEqual([second.scenes.length, second.scenes[0]?.title], [30, "Episode 41"], "the next 30, though Background work has not run");
    mock.timers.setTime(Date.now() + 3_000);
    const third = await page(3);
    assert.deepEqual(titles(third).slice(-2), ["Episode 02", "Episode 01"]);
    assert.equal(third.scenes.length, 11, "the list's real end");
    mock.timers.setTime(Date.now() + 3_000);
    const asked = w.tpdb.received.length;
    assert.equal((await page(4)).scenes.length, 0);
    assert.equal(w.tpdb.received.length, asked, "past ThePornDB's last page, nothing is asked");
  }));

  it("opens a Studio right after searches used the pace: page 1 waits for its turn, and the pages scroll in order", withClock(T0, async () => {
    const w = install();
    const day = (i: number) => new Date(Date.UTC(2026, 10, 30) - i * 86_400_000).toISOString().slice(0, 10);
    // 100 Scenes, newest first; the 12 oldest are a Performer's, and a search keeps them first.
    const all = Array.from({ length: 100 }, (_, i) => scene(600 + i, i >= 88 ? `Riley Old ${i}` : `Show ${i}`, day(i), onlyBBC));
    w.tpdb.scenes.push(...all);
    await findScenes(w, { q: "Riley Old", page: 1, per_page: 40 });
    await findScenes(w, { q: "Other Words", page: 1, per_page: 40 });
    await findScenes(w, { q: "More Words", page: 1, per_page: 40 });
    const studio = { studios: { value: [`tpdb-${onlyBBC.uuid}`], modifier: "INCLUDES", depth: 0 } };
    const page = (n: number) => findScenes(w, { page: n, per_page: 30, sort: "date", direction: "DESC" }, studio);
    const shown: { id: string; title: string }[] = [];
    const first = await page(1);
    assert.equal(first.scenes.length, 30, "a full page, though the pace was taken");
    assert.equal(first.count, 101);
    shown.push(...first.scenes);
    for (const n of [2, 3, 4]) {
      mock.timers.setTime(Date.now() + 3_000);
      shown.push(...(await page(n)).scenes);
    }
    const expected = [booty, ...all].map((s) => `tpdb-${s.id}`);
    assert.deepEqual(shown.map((s) => s.id), expected.slice(0, shown.length), "newest first, none twice, none skipped");
    assert.equal(shown.length, 101);
  }));

  it("answers a first page that could not reach ThePornDB with what is held, and goes on with all it has once it can", withClock(T0, async () => {
    const w = install();
    const day = (i: number) => new Date(Date.UTC(2026, 10, 30) - i * 86_400_000).toISOString().slice(0, 10);
    const all = Array.from({ length: 100 }, (_, i) => scene(700 + i, i >= 60 ? `Riley Old ${i}` : `Show ${i}`, day(i), onlyBBC));
    w.tpdb.scenes.push(...all);
    await findScenes(w, { q: "Riley Old", page: 1, per_page: 40 });
    mock.timers.setTime(Date.now() + 3_000);
    await findScenes(w, { q: "Riley Old", page: 2, per_page: 40 });
    w.tpdb.slowMs = 60_000;
    const studio = { studios: { value: [`tpdb-${onlyBBC.uuid}`], modifier: "INCLUDES", depth: 0 } };
    const page = (n: number) => findScenes(w, { page: n, per_page: 30, sort: "date", direction: "DESC" }, studio);
    const first = await page(1);
    assert.equal(first.scenes[0]?.title, "Riley Old 60", "what is held");
    w.tpdb.slowMs = 0;
    mock.timers.setTime(Date.now() + 15_000);
    const rest: string[] = [];
    for (let n = 2; rest.length === (n - 2) * 30; n++, mock.timers.setTime(Date.now() + 15_000)) rest.push(...titles(await page(n)));
    const newest = [...w.tpdb.scenes].filter((s) => s.site?.uuid === onlyBBC.uuid).sort((a, b) => (a.date! < b.date! ? 1 : -1)).map((s) => s.title);
    assert.deepEqual(rest, newest.filter((title) => !titles(first).includes(title)), "the others, newest first, each once");
    mock.timers.setTime(Date.now() + 15_000);
    assert.equal((await page(1)).scenes[0]?.title, "Behind The Booty", "opened again, the newest");
  }));

  it("scrolls by ThePornDB's own page size too: a page that ended the list grows when the next is fetched", withClock(T0, async () => {
    const w = install();
    w.tpdb.scenes.push(...Array.from({ length: 40 }, (_, i) => scene(400 + i, `Part ${String(i + 1).padStart(2, "0")}`, new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10), onlyBBC)));
    const studio = { studios: { value: [`tpdb-${onlyBBC.uuid}`], modifier: "INCLUDES", depth: 0 } };
    const page = (n: number) => findScenes(w, { page: n, per_page: 25, sort: "date", direction: "DESC" }, studio);
    assert.equal((await page(1)).scenes.length, 25);
    mock.timers.setTime(Date.now() + 3_000);
    assert.equal((await page(2)).scenes.length, 16);
  }));

  it("pages a search the same way", withClock(T0, async () => {
    const w = install();
    w.tpdb.scenes.push(...Array.from({ length: 30 }, (_, i) => scene(500 + i, `Harbour Nights ${String(i + 1).padStart(2, "0")}`, "2026-11-01", onlyBBC)));
    const page = (n: number) => findScenes(w, { q: "Harbour Nights", page: n, per_page: 25 });
    assert.equal((await page(1)).scenes.length, 25);
    mock.timers.setTime(Date.now() + 3_000);
    assert.equal((await page(2)).scenes.length, 5);
  }));

  it("opens a Studio's or Performer's page a kept Scene named without looking up their ThePornDB number", withClock(T0, async () => {
    const w = install();
    await findScenes(w, { q: "Behind The Booty" });
    const asked = w.tpdb.received.length;
    await findScenes(w, { page: 1, per_page: 25, sort: "date", direction: "DESC" }, { studios: { value: [`tpdb-${onlyBBC.uuid}`], modifier: "INCLUDES", depth: 0 } });
    mock.timers.setTime(Date.now() + 3_000);
    await findScenes(w, { page: 1, per_page: 25 }, { performers: { value: [`tpdb-${sisi.id}`], modifier: "INCLUDES" } });
    const paths = w.tpdb.received.slice(asked).map((r) => new URL(r.url).pathname);
    assert.deepEqual(paths, ["/scenes", "/scenes"], "each page straight away, no /sites/ or /performers/ look-up");
  }));

  it("answers a Performer's page with their newest Scenes", withClock(T0, async () => {
    const w = install();
    const performer = { performers: { value: [`tpdb-${sisi.id}`], modifier: "INCLUDES" } };
    assert.deepEqual(titles(await findScenes(w, { page: 1 }, performer)), ["Behind The Booty"]);
  }));
});

/** StashFlow's Studio page as it asks: 30 a page, newest first. */
const studioPage = (w: ThePornDBInstall, n: number, perPage = 30) =>
  findScenes(w, { page: n, per_page: perPage, sort: "date", direction: "DESC" }, { studios: { value: [`tpdb-${onlyBBC.uuid}`], modifier: "INCLUDES", depth: 0 } });

/** A FindScenes sent with Ether's deadline header: the request reached Ether `agoMs` before now (its 30 s from then, in whole seconds). */
async function findScenesArrived(w: ThePornDBInstall, agoMs: number, filter: Record<string, unknown>, sceneFilter: Record<string, unknown> = {}) {
  const deadline = new Date(Math.floor((Date.now() - agoMs + 30_000) / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
  const body = JSON.stringify({ operationName: "FindScenes", query: SCENES, variables: { filter, scene_filter: sceneFilter } });
  const reply = await handle({ method: "POST", path: STASH_GRAPHQL, headers: { "X-Ether-Viewer": "12", "X-Ether-Deadline": deadline }, body }, w.h);
  const parsed = (typeof reply.body === "string" ? JSON.parse(reply.body) : reply.body) as { data: { findScenes: { count: number; scenes: { id: string; title: string }[] } } };
  return parsed.data.findScenes;
}

describe("ThePornDB within the Viewer's request: its time, the pool's lanes and the pages", () => {
  it("counts the time the request spent before reaching the plugin: StashFlow's 15 s run from when Ether took it", withClock(T0, async () => {
    const w = install();
    const start = Date.now();
    // Ether took the request 12 s ago (it waited for a lane): too late to ask ThePornDB.
    const found = await findScenesArrived(w, 12_000, { q: "Behind The Booty" });
    assert.equal(found.count, 0, "what is held, at once");
    assert.equal(w.tpdb.received.length, 0, "ThePornDB is not asked");
    assert.equal(Date.now(), start);
    await runBackgroundWork(w);
    assert.deepEqual(titles(await findScenes(w, { q: "Behind The Booty" })), ["Behind The Booty"], "Background work fetched it");
  }));

  it("waits for a turn only until StashFlow's 15 s from when Ether took the request", withClock(T0, async () => {
    const w = install();
    // The pace's next turn is 10 s away, 4 s past what a Viewer may go ahead; the request reached Ether 9 s ago, so a wait would end past its time.
    await w.h.kv.put(PACE_KEY, JSON.stringify({ v: 1, next: Date.now() + 10_000, until: 0, cooldownMs: 0 }));
    const start = Date.now();
    await findScenesArrived(w, 9_000, { q: "Behind The Booty" });
    assert.equal(w.tpdb.received.length, 0);
    assert.equal(Date.now(), start, "no wait");
    // Taken just now, the same wait fits.
    await findScenesArrived(w, 0, { q: "Other Words" });
    assert.equal(w.tpdb.received.length, 1);
    assert.equal(Date.now(), start + 4_000, "it waited for its turn");
  }));

  it("answers at once with what is held while another Viewer's request waits for the pace", withClock(T0, async () => {
    const w = install();
    await w.h.kv.put(PACE_KEY, JSON.stringify({ v: 1, next: Date.now() + 8_000, until: 0, cooldownMs: 0 }));
    await w.h.kv.put(VIEWER_WAIT_KEY, JSON.stringify({ by: "another", until: Date.now() + 2_000 }));
    const start = Date.now();
    assert.equal((await findScenes(w, { q: "Behind The Booty" })).count, 0);
    assert.equal(Date.now(), start, "no wait: one lane at most spins on the pace");
    assert.equal(w.tpdb.received.length, 0);
  }));

  it("fetches the next page within the request when the keep left Scenes of a page out", withClock(T0, async () => {
    const w = install();
    const day = (i: number) => new Date(Date.UTC(2026, 11, 31) - i * 86_400_000).toISOString().slice(0, 10);
    // The 13 newest are dated after today: left out, as the Owner does not list upcoming Scenes.
    w.tpdb.scenes.push(...Array.from({ length: 80 }, (_, i) => scene(800 + i, `Ep ${String(i).padStart(2, "0")}`, day(i), onlyBBC)));
    const first = await studioPage(w, 1);
    assert.equal(first.scenes.length, 30, "a full page, though the first 25 kept only 12");
    const pages = w.tpdb.received.map((r) => new URL(r.url).searchParams.get("page")).filter(Boolean);
    assert.deepEqual(pages, ["1", "2"]);
    mock.timers.setTime(Date.now() + 6_000);
    const second = await studioPage(w, 2);
    assert.equal(second.scenes.length, 30);
    assert.deepEqual(second.scenes.map((s) => s.title).slice(0, 1), ["Ep 42"], "in order after page 1's last");
  }));

  it("keeps two first pages asked at once together: neither undoes the other's, and page 1 is fetched once", withClock(T0, async () => {
    const w = install();
    const day = (i: number) => new Date(Date.UTC(2026, 10, 30) - i * 86_400_000).toISOString().slice(0, 10);
    w.tpdb.scenes.push(...Array.from({ length: 80 }, (_, i) => scene(900 + i, `Day ${String(i).padStart(2, "0")}`, day(i), onlyBBC)));
    // StashFlow's preview strip (24) and grid (30) ask at once: the grid arrives while the strip's page 1 is on its way.
    const plain = w.h.http.fetch.bind(w.h.http);
    let grid: Promise<unknown> | null = null;
    (w.h as unknown as { http: unknown }).http = httpOf(async (request: HostFetchRequest) => {
      if (!grid && new URL(request.url).searchParams.get("page") === "1") grid = studioPage(w, 1, 30);
      return plain(request);
    });
    const strip = await studioPage(w, 1, 24);
    const second = (await (grid as Promise<unknown> | null)) as { scenes: unknown[] };
    assert.equal(strip.scenes.length, 24);
    assert.ok(second.scenes.length > 0);
    const pages = w.tpdb.received.map((r) => new URL(r.url).searchParams.get("page")).filter(Boolean);
    assert.equal(pages.filter((p) => p === "1").length, 1, "page 1 is asked once");
    // Scrolling on: the pages both kept count, so nothing is asked twice and the order holds.
    mock.timers.setTime(Date.now() + 6_000);
    const next = await studioPage(w, 2, 30);
    assert.deepEqual([next.scenes.length, next.scenes[0]?.title], [30, "Day 29"]);
    const all = w.tpdb.received.map((r) => new URL(r.url).searchParams.get("page")).filter(Boolean);
    assert.equal(new Set(all).size, all.length, "no page asked twice");
  }));

  it("opens a Studio as StashFlow does: the strip and the grid at once, then the grid's next pages, newest first throughout", withClock(T0, async () => {
    const w = install();
    const day = (i: number) => new Date(Date.UTC(2026, 11, 14) - i * 86_400_000).toISOString().slice(0, 10);
    // 120 Scenes, newest first; the 10 oldest are a Performer's, and searches kept them first and took the pace.
    const all = Array.from({ length: 120 }, (_, i) => scene(1000 + i, i >= 110 ? `Riley Old ${i}` : `Show ${i}`, day(i), onlyBBC));
    w.tpdb.scenes.push(...all);
    await findScenes(w, { q: "Riley Old", page: 1, per_page: 40 });
    await findScenes(w, { q: "Other Words", page: 1, per_page: 40 });
    await findScenes(w, { q: "More Words", page: 1, per_page: 40 });
    const newest = [...all.slice(0, 4), booty, ...all.slice(4)].map((s) => s.title);
    // The strip (24 a page) and the grid (30 a page) sent at the same moment.
    const [strip, grid] = await Promise.all([studioPage(w, 1, 24), studioPage(w, 1, 30)]);
    assert.deepEqual(titles(strip), newest.slice(0, 24), "the strip: the newest 24, in order");
    assert.deepEqual(titles(grid), newest.slice(0, 30), "the grid: the newest 30, in order");
    assert.equal(grid.count, 121);
    for (const n of [2, 3]) {
      mock.timers.setTime(Date.now() + 3_000);
      const page = await studioPage(w, n, 30);
      assert.deepEqual(titles(page), newest.slice((n - 1) * 30, n * 30), `grid page ${n}: the next 30, in order`);
    }
    const pages = w.tpdb.received.filter((r) => new URL(r.url).searchParams.has("site_id")).map((r) => new URL(r.url).searchParams.get("page"));
    assert.equal(new Set(pages).size, pages.length, `no page of the Studio asked twice (${pages.join(", ")})`);
  }));

  it("answers a page of another list at once while a Studio is being fetched", withClock(T0, async () => {
    const w = install();
    w.tpdb.scenes.push(...Array.from({ length: 60 }, (_, i) => scene(1200 + i, `Show ${i}`, "2026-11-01", onlyBBC)));
    const [studio, search] = await Promise.all([studioPage(w, 1, 30), findScenes(w, { q: "Behind The Booty" })]);
    assert.equal(studio.scenes.length, 30);
    assert.deepEqual(titles(search), ["Behind The Booty"]);
  }));

  it("stores ThePornDB numbers from a Viewer's request alone, never from Background work", withClock(T0, async () => {
    const numbers = (w: ThePornDBInstall) => (w.h.kv.list("theporndb/n/") as string[]).length;
    const w = install();
    await stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id: `tpdb-${onlyBBC.uuid}`, favorite: true });
    await runBackgroundWork(w);
    assert.ok(numbers(w) <= 1, "at most the Favourite's own look-up");
    const viewers = install();
    await findScenes(viewers, { q: "Behind The Booty" });
    assert.ok(numbers(viewers) > 1, "the search's Scenes' sites and Performers");
  }));

  it("holds at most NUMBERS_A_KEY numbers a storage key, the oldest dropped", async () => {
    const w = install();
    const ids = kvIds(w.h.kv);
    // Every number into one key: keys that share an FNV bucket are found by trying.
    const { fnvBucket } = await import("../src/local/store.ts");
    const same = Array.from({ length: 80_000 }, (_, i) => `sites/u${i}`).filter((k) => fnvBucket(k) === fnvBucket("sites/u0")).slice(0, NUMBERS_A_KEY + 20);
    for (const [i, k] of same.entries()) await ids.put(k, i);
    const held = JSON.parse((await w.h.kv.get(`theporndb/n/${fnvBucket("sites/u0")}`))!) as Record<string, number>;
    assert.equal(Object.keys(held).length, NUMBERS_A_KEY);
    assert.equal(await ids.get(same[0]!), undefined, "the oldest dropped");
    assert.equal(await ids.get(same.at(-1)!), NUMBERS_A_KEY + 19);
  });
});
