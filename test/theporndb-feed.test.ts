// The recent-release feed on a ThePornDB-only install (#9; automatic Studios dropped, the Owner's
// decision 2026-12-19): the indexers' and Hint providers' Releases are Matched to ThePornDB Scenes
// and each Matched Scene alone is kept, never its Studio's whole history; a creator site's Scene is
// kept with its Release on "Only when looked up" (the default, #83) and "On", never on "Off".
// Driven as Ether drives it, through `handle`, with the ThePornDB fake answering over the host's
// HTTP and the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { PROVIDERS } from "../src/hints/providers.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { handle } from "../src/plugin.ts";
import { feedStep, readFeedState } from "../src/playback/feed.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { dayOf, lookedUpOn } from "../src/scope/seen.ts";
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
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, theporndbRecentDays: 0, ...settings }) };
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

/** The feed's own steps for this many minutes, the clock moving as each asks (half an hour once it is done). */
async function feedFor(w: Install, minutes: number): Promise<void> {
  const until = Date.now() + minutes * 60_000;
  while (Date.now() < until) {
    const step = await feedStep(w.h, Date.now());
    mock.timers.setTime(Math.min(until, Date.now() + (step.done ? 30 * 60_000 : Math.max(100, step.continueInMs ?? 0))));
  }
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


describe("the feed on a ThePornDB-only install", () => {
  it("keeps the Scenes its Releases Match, never a Studio's whole history, however many it Matches", withClock(async () => {
    const w = install();
    w.indexed.push(...bbc.map((s, k) => release("OnlyBBC", s, k + 1)), release("SoloLounge", soloScenes[0]!, 9));
    await backgroundWork(w);
    assert.deepEqual(w.kept(), ["Behind The Booty", "Late Checkout", "Morning Light", "Pool Party"], "the Matched Scenes alone");
    assert.deepEqual(await w.h.kv.list("theporndb/history/"), [], "no walk wanted");
  }));

  it("keeps no creator site's Scene on Off; a Studio inside a network is kept", withClock(async () => {
    const w = install({ creatorSites: "false" });
    // Two Studios named `ManyVids: <creator>` make ManyVids a platform, so its plainly named page is a creator's too.
    w.indexed.push(...creator2Scenes.map((s, k) => release("Manyvids", s, k + 30)), ...creatorScenes.map((s, k) => release("Manyvids", s, k + 1)), ...plainScenes.map((s, k) => release("SisisKinkyClips", s, k + 10)), ...bbc.map((s, k) => release("OnlyBBC", s, k + 20)));
    await backgroundWork(w);
    assert.deepEqual(w.kept(), ["Behind The Booty", "Late Checkout", "Pool Party"], "Only BBC's, and no creator site's");

    const keeps = install({ creatorSites: "true" });
    keeps.indexed.push(...creatorScenes.map((s, k) => release("Manyvids", s, k + 1)));
    await backgroundWork(keeps);
    assert.deepEqual(keeps.kept(), ["Custom Clip One", "Custom Clip Three", "Custom Clip Two"], "with the setting on, a creator site's are kept too");
  }));

  it("on Only when looked up, keeps a creator site's Scene a Release Matched, with its Release, and not its other Scene of the day", withClock(async () => {
    const w = install();
    const unmatched = scene("Another Clip Entirely", creatorScenes[1]!.date!, creator);
    w.tpdb.scenes.push(unmatched);
    w.indexed.push(release("Manyvids", creatorScenes[1]!, 1));
    await backgroundWork(w);
    assert.deepEqual(w.kept(), ["Custom Clip Two"]);
    assert.equal((await new ReleaseStore(w.h).get(`tpdb-${creatorScenes[1]!.id}`))?.releases.length, 1, "its Release is stored");
    assert.equal(await lookedUpOn(w.h, `tpdb-${creatorScenes[1]!.id}`), dayOf(T0), "noted looked up: the Rolling window starts now");
    assert.equal(await new ReleaseStore(w.h).get(`tpdb-${unmatched.id}`), null);
  }));

  it("on Only when looked up, keeps no creator site's Scene whose Matched Release is an incomplete NZB", withClock(async () => {
    const w = install();
    const { infoHash: _torrent, cached: _cached, ...named } = release("Manyvids", creatorScenes[1]!, 1);
    w.indexed.push({ ...named, nzbRef: "https://nzb/incomplete" });
    (w.h as unknown as { sources: unknown }).sources = {
      resolve: (q: { kind: string; candidate?: { nzbRef: string } }) =>
        q.kind === "usenet_check" ? { candidates: [{ nzbRef: q.candidate!.nzbRef, usenetCheck: { available: false, checked: 30, missing: 9 } }] } : { candidates: q.kind === "indexer_search" ? w.indexed : [] },
    };
    await backgroundWork(w);
    assert.deepEqual(w.kept(), [], "Matched, but nothing to play: not kept");
    assert.equal(await lookedUpOn(w.h, `tpdb-${creatorScenes[1]!.id}`), null, "nor noted looked up");
  }));

  it("makes a network a platform only when two of its Studios are named after it with a colon", withClock(async () => {
    const w = install();
    w.indexed.push(...lensScenes.map((s, k) => release(s.site!.name.replace(/\W/g, ""), s, k + 1)));
    await backgroundWork(w);
    assert.deepEqual(w.kept().filter((t) => t.startsWith("Lens")), ["Lens One", "Lens Three", "Lens Two"], "one `Lens House: Backstage` does not make Lens House a platform");
  }));

  it("keeps nothing What to import leaves out", withClock(async () => {
    const w = install({ excludeStudios: ["Only BBC"] });
    w.indexed.push(...bbc.map((s, k) => release("OnlyBBC", s, k + 1)));
    await backgroundWork(w);
    assert.deepEqual(w.kept(), []);
    const page = await statusPage(w.h);
    assert.ok(!page.spec.body.some((b) => (b as { title?: string }).title === "$t:statusCataloguePanel"), "nothing to list");
  }));

  it("Matches a release whose Performer's name two Performers share, though the pace lets one request through at a time", withClock(async () => {
    const w = install();
    // Another Sisi Rose, listed first, with a Scene of the same day.
    const namesake = { ...sisi, id: tpdbUuid(8, 2), _id: 8 };
    const theirs = { ...scene("Garden Walk", bbc[0]!.date!, garden), performers: [{ id: tpdbUuid(900, 3), _id: 900, name: "Sisi Rose", parent: namesake }] };
    w.tpdb.performers = [namesake, sisi];
    w.tpdb.scenes.push(theirs);
    w.indexed.push(release("OnlyBBC", bbc[0]!, 1), release("SoloLounge", soloScenes[0]!, 2));
    await backgroundWork(w);
    assert.deepEqual(w.kept(), ["Behind The Booty", "Morning Light"], "it, and the release behind it");
  }));

  /** The releases the feed still has to Match, waiting for a retry or not. */
  const waiting = async (w: Install) => {
    const s = await readFeedState(w.h);
    return [...s.queue, ...(s.putBack ?? [])].map((q) => q.title);
  };
  const badRelease = (n: string): Candidate => ({ title: `OnlyBBC 26 12 10 Broken ${n} Some Title XXX 1080p MP4-WRB`, infoHash: n.length.toString(16).repeat(40), seeders: 10, indexer: "x", cached: true });
  const HOUR = 60;

  it("does not let a release ThePornDB keeps answering badly hold the others or the run, and gives it up after a day", withClock(async () => {
    for (const status of [500, 422]) {
      const w = install();
      // ThePornDB fails for one Performer's name; the release naming them is first in the queue.
      w.tpdb.broken = (url) => (url.pathname === "/performers" && url.searchParams.get("q")?.startsWith("Broken") ? status : null);
      const bad = badRelease("Name");
      w.indexed.push(bad, ...bbc.map((s, k) => release("OnlyBBC", s, k + 1)));
      await feedFor(w, 2);
      assert.deepEqual(w.kept(), ["Behind The Booty", "Late Checkout", "Pool Party"], `the releases behind it (HTTP ${status})`);
      const s = await readFeedState(w.h);
      assert.deepEqual([s.queue.length, s.last?.matched, s.run], [0, 3, undefined], "the run has finished");

      const before = w.tpdb.received.length;
      await feedFor(w, 23 * HOUR);
      assert.deepEqual(await waiting(w), [bad.title], "still tried within the day");
      const retries = w.tpdb.received.length - before;
      assert.ok(retries >= 20 && retries <= 26, `${retries} retries in 23 hours: about one an hour`);
      assert.equal((await readFeedState(w.h)).last?.at !== undefined, true);
      w.indexed.push(release("SoloLounge", soloScenes[0]!, 9));
      await feedFor(w, 40);
      assert.ok(w.kept().includes("Morning Light"), "a later read's release is Matched meanwhile");
      await feedFor(w, 2 * HOUR);
      assert.deepEqual(await waiting(w), [], "given up");
    }
  }));

  it("loses no release while ThePornDB answers nobody for most of a day, and asks it little", withClock(async () => {
    for (const down of ["a 503", "no answer"]) {
      const w = install();
      w.indexed.push(...bbc.map((s, k) => release("OnlyBBC", s, k + 1)), ...["A", "Bb", "Ccc"].map((n) => badRelease(`N${n}`)));
      if (down === "a 503") w.tpdb.broken = () => 503;
      let failed = 0;
      if (down === "no answer") {
        const fetch = w.tpdb.fetch.bind(w.tpdb);
        w.tpdb.fetch = async (r) => { if (w.tpdb.down) failed++; return fetch(r); };
        w.tpdb.down = "context deadline exceeded";
      }
      await feedFor(w, 20 * HOUR);
      assert.deepEqual(w.kept(), []);
      assert.equal((await waiting(w)).length, 6);
      const asked = w.tpdb.received.length + failed;
      assert.ok(asked <= 25, `asked ${asked} times in 20 hours`);
      w.tpdb.broken = null;
      w.tpdb.down = null;
      await feedFor(w, 65);
      assert.deepEqual(w.kept(), ["Behind The Booty", "Late Checkout", "Pool Party"], down);
    }
  }));

  it("loses no release while ThePornDB answers Performers but no Scenes", withClock(async () => {
    const w = install();
    w.indexed.push(...bbc.map((s, k) => release("OnlyBBC", s, k + 1)));
    w.tpdb.broken = (url) => (url.pathname.startsWith("/scenes") ? 500 : null);
    for (let h = 0; h < 20; h++) {
      // Each hour brings a release of a new Performer, whose name ThePornDB answers.
      w.indexed.push({ title: `OnlyBBC 26 12 11 Other Person${"abcdefghijklmnopqrst"[h]} Some Title XXX 1080p MP4-WRB`, infoHash: (h + 100).toString(16).padStart(40, "0"), seeders: 1, indexer: "x", cached: true });
      await feedFor(w, HOUR);
    }
    assert.deepEqual(w.kept(), []);
    w.tpdb.broken = null;
    await feedFor(w, 65);
    assert.deepEqual(w.kept(), ["Behind The Booty", "Late Checkout", "Pool Party"]);
  }));

  it("Matches a Porn Tube entry whose Scene has two Performers", withClock(async () => {
    const tube = PROVIDERS.porntube.base;
    const both = { ...bbc[0]!, performers: [...bbc[0]!.performers, { id: tpdbUuid(901, 3), _id: 901, name: "Tessa Lane", parent: { ...sisi, id: tpdbUuid(9, 2), _id: 9, name: "Tessa Lane", aliases: [] } }] };
    const r = release("OnlyBBC", both, 1);
    const w = install({ hintProviders: true }, {
      [`${tube}/catalog/movie/tpdb_catalog.json`]: JSON.stringify({ metas: [{ id: `porndb:${both._id}` }] }),
      [`${tube}/stream/movie/porndb%3A${both._id}.json`]: JSON.stringify({ streams: [{ title: `720p\n${r.title}`, infoHash: r.infoHash }] }),
    });
    w.tpdb.scenes = w.tpdb.scenes.map((s) => (s.id === both.id ? both : s));
    await backgroundWork(w);
    assert.deepEqual(w.kept(), ["Behind The Booty"]);
  }));

  it("reads a Porn Tube entry's ThePornDB Scene by its number", withClock(async () => {
    const tube = PROVIDERS.porntube.base;
    const pages: Record<string, string> = {
      [`${tube}/catalog/movie/tpdb_catalog.json`]: JSON.stringify({ metas: bbc.map((s) => ({ id: `porndb:${s._id}` })) }),
    };
    bbc.forEach((s, k) => {
      const r = release("OnlyBBC", s, k + 1);
      pages[`${tube}/stream/movie/porndb%3A${s._id}.json`] = JSON.stringify({ streams: [{ title: `720p\n${r.title}`, infoHash: r.infoHash }] });
    });
    const on = install({ hintProviders: true }, pages);
    await backgroundWork(on);
    assert.deepEqual(on.kept(), ["Behind The Booty", "Late Checkout", "Pool Party"], "its Scenes, and not their Studio's history");
    assert.ok(on.tpdb.received.some((r) => new URL(r.url).pathname === `/scenes/${bbc[0]!._id}`), "the entry's Scene read by its number");
    assert.ok(!on.tpdb.received.some((r) => new URL(r.url).pathname === "/performers"), "no Performer looked up by name");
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
