// Automatic Studios (#9): on a ThePornDB-only install, the recent-release feed Matches the
// indexers' and Hint providers' Releases to ThePornDB Scenes, and a Studio with enough of them
// Matched within 30 days has its whole history imported; creator sites are left out unless the
// Owner keeps them. Driven as Ether drives it, through `handle`, with the ThePornDB fake answering
// over the host's HTTP and the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { PROVIDERS } from "../src/hints/providers.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { handle } from "../src/plugin.ts";
import type { Candidate } from "../src/playback/search.ts";
import { statusPage } from "../src/status/page.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { workIdle } from "../src/testing/work.ts";
import type { TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { WORK_JOB } from "../src/work/job.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");

const site = (n: number, name: string, network?: TpdbSite, parent = network): TpdbSite => ({
  uuid: tpdbUuid(n, 1), id: n, parent_id: parent?.id ?? null, network_id: network?.id ?? null, name, url: null,
  ...(network ? { network } : {}), ...(parent ? { parent } : {}),
});
const pervyPass = site(71731, "PervyPass");
const onlyBBC = site(30247, "Only BBC", pervyPass);
const solo = site(30300, "Solo Lounge");
const manyvids = site(500, "ManyVids");
const creator = site(501, "Manyvids: sisirose", manyvids);
const creator2 = site(503, "Manyvids: tessa", manyvids);
/** A creator's page the platform names plainly, under its network. */
const plainCreator = site(502, "Sisis Kinky Clips", manyvids);
/** A network with one Studio named after it with a colon, and a Studio named plainly. */
const lens = site(600, "Lens House");
const lensSeries = site(601, "Lens House: Backstage", lens);
const lensStudio = site(602, "Lens Studio", lens);
const garden = site(700, "Garden Girls");
const sisi = { id: tpdbUuid(7, 2), _id: 7, name: "SiSi Rose", disambiguation: null, aliases: ["Sisi"], extras: { gender: "Female", birthday: null } };

let next = 1;
function scene(title: string, date: string, on: TpdbSite): TpdbScene {
  const n = next++;
  return {
    ...tpdbScene(n, date, T0 - 86_400_000),
    title,
    created: `${date}T12:00:00.000000Z`,
    site: on,
    performers: [{ id: tpdbUuid(1000 + n, 3), _id: 1000 + n, name: "Sisi Rose", parent: sisi }],
    duration: 1800,
  };
}

const bbc = [scene("Behind The Booty", "2026-12-10", onlyBBC), scene("Pool Party", "2026-12-12", onlyBBC), scene("Late Checkout", "2026-12-14", onlyBBC)];
const bbcHistory = [scene("First Ever", "2024-03-01", onlyBBC), scene("Second Time", "2025-06-01", onlyBBC)];
const soloScenes = [scene("Morning Light", "2026-12-11", solo), scene("Years Ago", "2023-01-01", solo)];
const creatorScenes = [scene("Custom Clip One", "2026-12-09", creator), scene("Custom Clip Two", "2026-12-13", creator), scene("Custom Clip Three", "2026-12-15", creator)];
const creator2Scenes = [scene("Tessa Clip", "2026-12-05", creator2)];
const lensScenes = [scene("Backstage Pass", "2026-12-04", lensSeries), scene("Lens One", "2026-12-03", lensStudio), scene("Lens Two", "2026-12-02", lensStudio), scene("Lens Three", "2026-12-01", lensStudio)];
/** One Studio's two Scenes of one day with one Performer (as FTV Girls' of 2025-09-20). */
const gardenScenes = [scene("Unique Spreads", "2026-12-10", garden), scene("More Please", "2026-12-10", garden)];
const plainScenes = [scene("Kinky One", "2026-12-08", plainCreator), scene("Kinky Two", "2026-12-07", plainCreator), scene("Kinky Three", "2026-12-06", plainCreator)];

/** A release name as the indexers give one: Studio, date, Performer, title, tech tail. */
const release = (studio: string, s: TpdbScene, k: number): Candidate => {
  const [y, m, d] = s.date!.split("-");
  return { title: `${studio} ${y!.slice(2)} ${m} ${d} Sisi Rose ${s.title} XXX 1080p MP4-WRB`, infoHash: k.toString(16).padStart(40, "0"), seeders: 10, indexer: "x", cached: true };
};

/** A ThePornDB-only install: the token saved, no StashDB key, the indexers' recent releases as given. */
function install(settings: Record<string, unknown> = {}, hintPages: Record<string, string> = {}) {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.scenes = [...bbc, ...bbcHistory, ...soloScenes, ...creatorScenes, ...creator2Scenes, ...plainScenes, ...lensScenes, ...gardenScenes];
  tpdb.sites = [pervyPass, onlyBBC, solo, manyvids, creator, creator2, plainCreator, lens, lensSeries, lensStudio, garden];
  tpdb.performers = [sisi];
  const indexed: Candidate[] = [];
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, newReleaseDays: 0, ...settings }) };
  (h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => {
    if (request.url.startsWith("https://api.theporndb.net/")) return tpdb.fetch(request);
    const body = hintPages[request.url];
    return { status: body === undefined ? 404 : 200, headers: {}, body: body ?? "" };
  });
  (h as unknown as { sources: unknown }).sources = {
    resolve: (q: { kind: string }) => ({ candidates: q.kind === "indexer_search" ? indexed : [] }),
  };
  const kept = () => h.storedItems(KIND).map((i) => i.title).sort();
  return { h, tpdb, kept, indexed };
}
type Install = ReturnType<typeof install>;

/** Background work's calls until it has nothing to step. */
async function backgroundWork(w: Install): Promise<void> {
  let continuation: unknown;
  for (let i = 0; i < 1000; i++) {
    const reply = (await handle({ method: "POST", path: WORK_JOB, body: continuation === undefined ? {} : { continuation } }, w.h)).body as unknown as Record<string, unknown>;
    if (reply.done === true || (await workIdle(w.h))) return;
    continuation = reply.continuation;
    mock.timers.setTime(Date.now() + Math.max(100, Number(reply.continueInMs ?? 0)));
  }
  throw new Error("Background work never ended");
}

function withClock(test: () => Promise<void>): () => Promise<void> {
  return async () => {
    mock.timers.enable({ apis: ["Date"], now: T0 });
    try {
      await test();
    } finally {
      mock.timers.reset();
    }
  };
}

const automaticRow = async (w: Install) => (await statusPage(w.h)).data.catalogue.find((r) => r.key === "automatic")?.value;

describe("automatic Studios on a ThePornDB-only install", () => {
  it("imports the whole history of a Studio with 3 Matched Releases in 30 days, and not one with 1", withClock(async () => {
    const w = install();
    w.indexed.push(...bbc.map((s, k) => release("OnlyBBC", s, k + 1)), release("SoloLounge", soloScenes[0]!, 9));
    await backgroundWork(w);
    assert.deepEqual(w.kept(), ["Behind The Booty", "First Ever", "Late Checkout", "Morning Light", "Pool Party", "Second Time"], "Only BBC's whole history; Solo Lounge's Matched Scene alone");
    assert.equal(await automaticRow(w), "1: Only BBC");
    const page = await statusPage(w.h);
    assert.ok(page.spec.body.some((b) => (b as { title?: string }).title === "$t:statusCataloguePanel"), "the Catalogue panel lists them");
  }));

  it("counts each Scene once, and only within 30 days", withClock(async () => {
    const w = install();
    // Two Releases of one Scene, then a third Scene 31 days later.
    w.indexed.push(release("OnlyBBC", bbc[0]!, 1), { ...release("OnlyBBC", bbc[0]!, 2), title: release("OnlyBBC", bbc[0]!, 2).title!.replace("1080p", "2160p") }, release("OnlyBBC", bbc[1]!, 3));
    await backgroundWork(w);
    assert.equal(await automaticRow(w), undefined, "two Scenes so far");
    mock.timers.setTime(Date.now() + 31 * 86_400_000);
    // A Release dated in the last 60 days still: the third Scene's date moved with the clock.
    const later = scene("New Year Special", "2027-01-17", onlyBBC);
    w.tpdb.scenes.push(later);
    w.indexed.splice(0, w.indexed.length, release("OnlyBBC", later, 4));
    await backgroundWork(w);
    assert.ok(w.kept().includes("New Year Special"), "the third Scene was Matched");
    assert.equal(await automaticRow(w), undefined, "the first two were Matched more than 30 days before");
  }));

  it("never imports a creator site unless the Owner keeps them; a Studio inside a network is imported", withClock(async () => {
    const w = install();
    // Two Studios named `ManyVids: <creator>` make ManyVids a platform, so its plainly named page is a creator's too.
    w.indexed.push(...creator2Scenes.map((s, k) => release("Manyvids", s, k + 30)), ...creatorScenes.map((s, k) => release("Manyvids", s, k + 1)), ...plainScenes.map((s, k) => release("SisisKinkyClips", s, k + 10)), ...bbc.map((s, k) => release("OnlyBBC", s, k + 20)));
    await backgroundWork(w);
    assert.equal(await automaticRow(w), "1: Only BBC");
    assert.ok(!w.kept().some((t) => t.startsWith("Custom") || t.startsWith("Kinky") || t.startsWith("Tessa")), "no creator site's Scene is kept");

    const keeps = install({ creatorSites: true });
    keeps.indexed.push(...creatorScenes.map((s, k) => release("Manyvids", s, k + 1)));
    await backgroundWork(keeps);
    assert.equal(await automaticRow(keeps), "1: Manyvids: sisirose", "with the setting on, a creator site is imported too");
  }));

  it("makes a network a platform only when two of its Studios are named after it with a colon", withClock(async () => {
    const w = install();
    w.indexed.push(...lensScenes.map((s, k) => release(s.site!.name.replace(/\W/g, ""), s, k + 1)));
    await backgroundWork(w);
    assert.equal(await automaticRow(w), "1: Lens Studio", "one `Lens House: Backstage` does not make Lens House a platform");
  }));

  it("does not count a Scene What to import leaves out", withClock(async () => {
    const w = install({ excludeStudios: ["Only BBC"] });
    w.indexed.push(...bbc.map((s, k) => release("OnlyBBC", s, k + 1)));
    await backgroundWork(w);
    assert.equal(await automaticRow(w), undefined);
    assert.deepEqual(w.kept(), []);
    const page = await statusPage(w.h);
    assert.ok(!page.spec.body.some((b) => (b as { title?: string }).title === "$t:statusCataloguePanel"), "nothing to list");
  }));

  it("counts a Hint provider's Releases only while Hint providers are on, reading a Porn Tube entry's ThePornDB Scene by its number", withClock(async () => {
    const tube = PROVIDERS.porntube.base;
    const pages: Record<string, string> = {
      [`${tube}/catalog/movie/tpdb_catalog.json`]: JSON.stringify({ metas: bbc.map((s) => ({ id: `porndb:${s._id}` })) }),
    };
    bbc.forEach((s, k) => {
      const r = release("OnlyBBC", s, k + 1);
      pages[`${tube}/stream/movie/porndb%3A${s._id}.json`] = JSON.stringify({ streams: [{ title: `720p\n${r.title}`, infoHash: r.infoHash }] });
    });
    // Read while they are on, then turned off before ThePornDB could be asked about them.
    const settings: Record<string, unknown> = { hintProviders: true };
    const off = install(settings, pages);
    off.tpdb.refuseAll = true;
    await backgroundWork(off);
    settings.hintProviders = false;
    off.tpdb.refuseAll = false;
    mock.timers.setTime(Date.now() + 61 * 60_000);
    await backgroundWork(off);
    assert.equal(await automaticRow(off), undefined, "not counted once Hint providers are off");
    assert.ok(off.kept().length > 0, "their Releases were Matched all the same");

    const on = install({ hintProviders: true }, pages);
    await backgroundWork(on);
    assert.equal(await automaticRow(on), "1: Only BBC");
    assert.ok(on.tpdb.received.some((r) => new URL(r.url).pathname === `/scenes/${bbc[0]!._id}`), "the entry's Scene read by its number");
    assert.ok(!on.tpdb.received.some((r) => new URL(r.url).pathname === "/performers"), "no Performer looked up by name");
    assert.ok(on.kept().includes("First Ever"));
  }));
});

describe("a Porn Tube entry's ThePornDB number", () => {
  const tube = PROVIDERS.porntube.base;
  /** Porn Tube's catalogue with one entry, `id`, whose torrent is named `title`. */
  const entry = (id: string, title: string) => ({
    [`${tube}/catalog/movie/tpdb_catalog.json`]: JSON.stringify({ metas: [{ id }] }),
    [`${tube}/stream/movie/${encodeURIComponent(id)}.json`]: JSON.stringify({ streams: [{ title: `720p\n${title}`, infoHash: "cd".repeat(20) }] }),
  });
  const asked = (w: Install, path: string) => w.tpdb.received.some((r) => new URL(r.url).pathname === path);

  it("Matches the day's Scene the release names, not the numbered one beside it", withClock(async () => {
    const [unique, more] = gardenScenes;
    const w = install({ hintProviders: true }, entry(`porndb:${unique!._id}`, release("GardenGirls", more!, 1).title!));
    await backgroundWork(w);
    assert.deepEqual(w.kept(), ["More Please"]);
  }));

  it("falls back to the release's name when the numbered Scene is not the one it names", withClock(async () => {
    const w = install({ hintProviders: true }, entry(`porndb:${bbc[0]!._id}`, release("SoloLounge", soloScenes[0]!, 1).title!));
    await backgroundWork(w);
    assert.deepEqual(w.kept(), ["Morning Light"]);
  }));

  it("falls back to the release's name when ThePornDB no longer has the numbered Scene", withClock(async () => {
    const w = install({ hintProviders: true }, entry("porndb:999999", release("OnlyBBC", bbc[0]!, 1).title!));
    await backgroundWork(w);
    assert.ok(asked(w, "/scenes/999999"));
    assert.deepEqual(w.kept(), ["Behind The Booty"]);
  }));

  it("reads only a number of digits", withClock(async () => {
    const w = install({ hintProviders: true }, entry("porndb:0x1", release("OnlyBBC", bbc[0]!, 1).title!));
    await backgroundWork(w);
    assert.ok(!asked(w, "/scenes/1"), "0x1 is not ThePornDB's Scene 1");
    assert.deepEqual(w.kept(), ["Behind The Booty"], "found by its name");
  }));
});
