// Recent releases matched to Scenes without searching (`src/playback/feed.ts`).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { KindItemInput } from "../src/host.ts";
import { FEED_EVERY_MS, feedStep, feedWanted, leadNames, readFeedState, sceneName } from "../src/playback/feed.ts";
import { resolve } from "../src/playback/resolve.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashDB, StashScene } from "../src/stashdb/client.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { scanLocalFile } from "./local-file.ts";

const NOW = Date.parse("2026-11-23T12:00:00Z");
const DAY = 86_400_000;

const sceneOf = (id: string, title: string, date: string, performer: string, studio = "Brazzers Exxtra"): StashScene =>
  ({
    id,
    title,
    release_date: date,
    production_date: null,
    duration: 1800,
    code: null,
    director: null,
    details: null,
    deleted: false,
    created: "2026-11-01T00:00:00Z",
    updated: "2026-11-01T00:00:00Z",
    urls: [],
    studio: { id: "s1", name: studio, parent: null },
    performers: [{ as: null, performer: { id: `p-${performer}`, name: performer, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
    tags: [],
    images: [],
  }) as unknown as StashScene;

function setup(feed: Candidate[], cached: string[] = [], more: StashScene[] = []) {
  const host = new MemoryHost();
  const scenes = [
    sceneOf("a", "Corrupting Abstinence", "2026-11-17", "Nomi Carter"),
    sceneOf("b", "Another One", "2026-11-10", "Nomi Carter"),
    sceneOf("c", "Poolside", "2026-11-19", "Simon Kitty", "Evil Angel"),
    ...more,
  ];
  host.kinds!.upsert("scene", scenes.map((s) => sceneToItem(s, false)));
  const calls: string[] = [];
  const db = {
    performers: async (input: { name: string }) => {
      calls.push(`performers ${input.name}`);
      const ps = scenes.flatMap((s) => s.performers.map((p) => p.performer)).filter((p) => p.name.toLowerCase().includes(input.name.toLowerCase()));
      return { count: ps.length, performers: [...new Map(ps.map((p) => [p.id, { ...p, aliases: [] }])).values()] };
    },
    scenesOn: async (date: string, ids: string[]) => {
      calls.push(`scenesOn ${date}`);
      return scenes.filter((s) => s.release_date === date && s.performers.some((p) => ids.includes(p.performer.id)));
    },
    // No file is known by its fingerprints here: the local scan's name Match finds it.
    scenesByFingerprints: async (files: unknown[]) => files.map(() => []),
  } as unknown as StashDB;
  const asked: { kind: string; query?: string }[] = [];
  (host as unknown as { sources: unknown }).sources = {
    resolve: (q: { kind: string; query?: string; infoHashes?: string[] }) => {
      asked.push(q);
      if (q.kind === "debrid_check") return { candidates: (q.infoHashes ?? []).map((h) => ({ infoHash: h, cached: cached.includes(h) })) };
      return { candidates: q.kind === "indexer_search" && q.query === "" ? feed : [] };
    },
  };
  host.secrets.set("stashdbApiKey", "k");
  return { host, asked, calls, db, item: (id: string) => host.storedItems("scene").find((i) => i.id === id)! as KindItemInput };
}

async function runAll(host: MemoryHost, db: StashDB, now = NOW) {
  for (let i = 0; i < 50; i++) {
    const step = await feedStep(host, now, () => 0, db);
    if (step.done) return step;
  }
  throw new Error("feed job did not finish");
}

describe("a scene release's name", () => {
  it("gives the Studio, the date and the words up to the first tag", () => {
    assert.deepEqual(sceneName("BrazzersExxtra.26.11.17.Nomi.Carter.Corrupting.Abstinence.XXX.2160p.MP4-WRB", NOW), {
      studio: "BrazzersExxtra",
      date: "2026-11-17",
      words: ["Nomi", "Carter", "Corrupting", "Abstinence"],
    });
    assert.equal(sceneName("Some Movie 2024 1080p WEB-DL", NOW), null, "no date");
    assert.equal(sceneName("Brazzers 25 01 02 Old One XXX", NOW), null, "older than the window");
    assert.deepEqual(leadNames(["Nomi", "Carter", "Corrupting"]), ["Nomi Carter", "Nomi Carter Corrupting"]);
  });
});

describe("the recent-release feed", () => {
  it("reads the feed once, matches a release to its Scene, and stores it so Play needs no search", async () => {
    const right: Candidate = { title: "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 2160p MP4-WRB", infoHash: "AA", seeders: 9 };
    const wrongDay: Candidate = { title: "BrazzersExxtra 26 11 18 Nomi Carter Corrupting Abstinence XXX 1080p MP4-WRB", infoHash: "BB" };
    const notScene: Candidate = { title: "Some Show S01E02 1080p WEB-DL", infoHash: "CC" };
    const { host, asked, item, db, calls } = setup([right, wrongDay, notScene], ["AA"]);
    assert.equal(await feedWanted(host, NOW), true);
    const done = await runAll(host, db);
    assert.equal(done.progress, "3 new Releases read, 1 Matched to a Scene, 1 Scene ready to play.");
    assert.deepEqual(host.logs, ["info: Recent releases: Read 3 recent releases, 3 new, 2 named after a Scene's date; 1 matched a Scene, 1 stored for Play, 1 ready now."]);
    assert.equal(asked.filter((q) => q.kind === "indexer_search").length, 1, "one feed read, no searches");
    assert.equal(calls.filter((c) => c === "performers Nomi Carter").length, 1, "a performer looked up once a run");
    const record = await new ReleaseStore(host).get("a");
    assert.deepEqual(record!.releases.map((c) => c.infoHash), ["AA"]);
    assert.equal((item("a").fields as { availability?: string }).availability, "yes");
    // Play answers at once from the stored release.
    const answer = (await resolve(host, { item: item("a") }, NOW + 1000)) as { sources: { release: { infoHash?: string } }[] };
    assert.deepEqual(answer.sources.map((s) => s.release.infoHash), ["AA"]);
    // Not due again for 30 minutes, and a release read before is not looked at again.
    assert.equal(await feedWanted(host, NOW + 60_000), false);
    assert.equal(await feedWanted(host, NOW + FEED_EVERY_MS), true);
    const again = await runAll(host, db, NOW + FEED_EVERY_MS);
    assert.equal(again.progress, "Nothing new.", "every count is 0");
    assert.match(host.logs.at(-1)!, /3 recent releases, 0 new/);
    assert.equal(host.logs.length, 2, "one log line a job run");
    assert.equal((await readFeedState(host)).last?.fresh, 0);
  });

  it("stores a release for the Scene whose title it carries when a Studio put out several with the performer that day", async () => {
    // The day's Scenes come newest first: the first that Matches is not always the release's.
    const day = [sceneOf("d1", "Garden Party - Slow Morning", "2026-11-18", "Nomi Carter"), sceneOf("d2", "Garden Party - Late Swim", "2026-11-18", "Nomi Carter")];
    const swim: Candidate = { title: "BrazzersExxtra 26 11 18 Nomi Carter Late Swim XXX 2160p MP4-WRB", infoHash: "DD" };
    const { host, db } = setup([swim], ["DD"], day);
    await feedWanted(host, NOW);
    await runAll(host, db);
    const store = new ReleaseStore(host);
    assert.deepEqual((await store.get("d2"))?.releases.map((c) => c.infoHash), ["DD"]);
    assert.equal((await store.get("d1")) ?? null, null, "not the other Scene of that day");
  });

  it("stores an NZB to be checked at Play, and a torrent nobody holds for Ether to download, without marking either Available", async () => {
    const nzb: Candidate = { title: "EvilAngel.26.11.19.Simon.Kitty.Poolside.XXX.1080p.MP4-WRB", nzbRef: "https://nzb/1" };
    const uncached: Candidate = { title: "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 1080p MP4-WRB", infoHash: "DD" };
    const { host, item, db } = setup([nzb, uncached]);
    const done = await runAll(host, db);
    assert.match(host.logs.at(-1)!, /2 matched a Scene, 2 stored for Play, 0 ready now/);
    assert.deepEqual((await new ReleaseStore(host).get("c"))!.releases.map((c) => c.nzbRef), ["https://nzb/1"]);
    assert.deepEqual((await new ReleaseStore(host).get("a"))!.releases.map((c) => c.infoHash), ["DD"]);
    assert.notEqual((item("a").fields as { availability?: string }).availability, "yes");
    assert.notEqual((item("c").fields as { availability?: string }).availability, "yes");
  });

  it("stores a torrent known only by Ether's descriptor that no debrid service holds, for Play's third tier, without marking it Available (play-tiers decision 26)", async () => {
    const ref = "r1:" + "ab".repeat(32);
    const described: Candidate = { title: "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 2160p MP4-WRB", torrentRef: ref, seeders: 4 };
    const { host, item, db } = setup([described]);
    const sources = (host as unknown as { sources: { resolve: (q: Record<string, unknown>) => unknown } }).sources;
    const base = sources.resolve;
    // Ether lists the torrent's files: no debrid service holds it.
    sources.resolve = (q) => (q.kind === "release_files" ? { candidates: [{ ...(q.candidate as object), cached: false }] } : base(q));
    await runAll(host, db);
    assert.match(host.logs.at(-1)!, /1 matched a Scene, 1 stored for Play, 0 ready now/);
    assert.notEqual((item("a").fields as { availability?: string }).availability, "yes");
    const answer = (await resolve(host, { item: item("a") }, NOW + 1000)) as { pending?: boolean; sources?: { tier?: number; release: { torrentRef?: string } }[] };
    assert.deepEqual(answer.sources!.map((s) => [s.release.torrentRef, Math.floor((s.tier ?? 0) / 100)]), [[ref, 3]]);
    assert.equal(answer.pending, true, "only torrents nobody holds (#853)");
  });

  it("checks an NZB on Usenet in the background (Ether v0.3.19), keeps a complete one Available and drops an incomplete one", async () => {
    const good: Candidate = { title: "EvilAngel.26.11.19.Simon.Kitty.Poolside.XXX.1080p.MP4-WRB", nzbRef: "https://nzb/good" };
    const bad: Candidate = { title: "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 1080p MP4-WRB", nzbRef: "https://nzb/bad" };
    const { host, item, db } = setup([good, bad]);
    const sources = (host as unknown as { sources: { resolve: (q: Record<string, unknown>) => unknown } }).sources;
    const base = sources.resolve;
    const checked: string[] = [];
    sources.resolve = (q) => {
      if (q.kind !== "usenet_check") return base(q);
      const url = (q.candidate as { nzbRef: string }).nzbRef;
      checked.push(url);
      return { candidates: [{ nzbRef: url, usenetCheck: { available: url.endsWith("good"), checked: 30, missing: url.endsWith("good") ? 0 : 9 } }] };
    };
    const done = await runAll(host, db);
    assert.deepEqual(checked.sort(), ["https://nzb/bad", "https://nzb/good"]);
    assert.match(host.logs.at(-1)!, /2 matched a Scene, 1 stored for Play, 1 ready now/);
    assert.equal((item("c").fields as { availability?: string }).availability, "yes");
    assert.deepEqual((await new ReleaseStore(host).get("a"))?.releases ?? [], [], "an incomplete NZB is not kept");
  });

  it("puts aside for good a one-file NZB it finds incomplete: the next search does not store it (play-tiers decision 18)", async () => {
    const bad: Candidate = { title: "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 1080p MP4-WRB", nzbRef: "https://nzb/bad" };
    const { host, item, db } = setup([bad]);
    const sources = (host as unknown as { sources: { resolve: (q: Record<string, unknown>) => unknown } }).sources;
    const base = sources.resolve;
    const checked: string[] = [];
    sources.resolve = (q) => {
      if (q.kind === "usenet_check") {
        checked.push((q.candidate as { nzbRef: string }).nzbRef);
        return { candidates: [{ nzbRef: "https://nzb/bad", usenetCheck: { available: false, checked: 30, missing: 9 } }] };
      }
      // A Play's search finds the same NZB.
      if (q.kind === "indexer_search" && q.query !== "") return { candidates: [bad] };
      return base(q);
    };
    await runAll(host, db);
    assert.equal((await new ReleaseStore(host).get("a"))?.putAside?.has(bad, NOW + 365 * DAY), true, "put aside for good");
    for (let i = 0; i < 30; i++) if ((await prepare(host, { item: item("a") }, NOW + DAY + i * 1000)).done) break;
    assert.deepEqual(checked, ["https://nzb/bad"], "never checked again");
    assert.deepEqual((await new ReleaseStore(host).get("a"))!.releases, [], "and not stored");
  });

  it("reads an NZB's running time with its check (#926): one of the wrong length is put aside, one of the right length keeps its facts", async () => {
    const trailer: Candidate = { title: "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 2160p MP4-WRB", nzbRef: "https://nzb/trailer" };
    const right: Candidate = { title: "EvilAngel.26.11.19.Simon.Kitty.Poolside.XXX.1080p.MP4-WRB", nzbRef: "https://nzb/right" };
    const { host, item, db } = setup([trailer, right]);
    const sources = (host as unknown as { sources: { resolve: (q: Record<string, unknown>) => unknown } }).sources;
    const base = sources.resolve;
    const probes: unknown[] = [];
    // Both Scenes run 1800 s.
    const read: Record<string, object> = { "https://nzb/trailer": { durationSec: 95, height: 2160 }, "https://nzb/right": { durationSec: 1790, height: 1080, container: "mp4" } };
    sources.resolve = (q) => {
      if (q.kind !== "usenet_check") return base(q);
      probes.push(q.probe);
      const url = (q.candidate as { nzbRef: string }).nzbRef;
      return { candidates: [{ nzbRef: url, usenetCheck: { available: true, checked: 30, missing: 0, ...(q.probe ? { probe: read[url] } : {}) } }] };
    };
    await runAll(host, db);
    assert.deepEqual(probes, [true, true], "each check asks for the running time");
    const store = new ReleaseStore(host);
    const a = await store.get("a");
    assert.deepEqual(a?.releases ?? [], [], "the trailer is not stored for Play");
    assert.ok(a?.putAside?.size === 1, "and is remembered, so it is never offered again");
    assert.notEqual((item("a").fields as { availability?: string }).availability, "yes");
    const c = await store.get("c");
    assert.deepEqual(c!.releases.map((r) => [r.nzbRef, r.probe?.height, r.resolution]), [["https://nzb/right", 1080, 1080]]);
    assert.equal((item("c").fields as { availability?: string }).availability, "yes");
  });

  it("stops asking once Ether says the day's background checks are spent", async () => {
    const one: Candidate = { title: "EvilAngel.26.11.19.Simon.Kitty.Poolside.XXX.1080p.MP4-WRB", nzbRef: "https://nzb/1" };
    const two: Candidate = { title: "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 1080p MP4-WRB", nzbRef: "https://nzb/2" };
    const { host, db } = setup([one, two]);
    const sources = (host as unknown as { sources: { resolve: (q: Record<string, unknown>) => unknown } }).sources;
    const base = sources.resolve;
    let asked = 0;
    sources.resolve = (q) => {
      if (q.kind !== "usenet_check") return base(q);
      asked++;
      throw new Error('plugins: rate_limited (429): background usenet_check allowance spent {"retryAfterSec":43200}');
    };
    const done = await runAll(host, db);
    assert.equal(asked, 1, "one refusal, then none asked this run");
    assert.match(host.logs.at(-1)!, /2 stored for Play, 0 ready now/, "both kept for Play's check");
  });

  it("leaves a Scene that already has something that plays now as it is", async () => {
    const right: Candidate = { title: "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 2160p MP4-WRB", infoHash: "AA" };
    const { host, db } = setup([right], ["AA"]);
    await new ReleaseStore(host).update("a", () => ({ releases: [{ title: "x", nzbRef: "https://nzb/9", usenetOk: true, usenetCheckedAt: NOW - DAY }], checkedAt: NOW - DAY }));
    const done = await runAll(host, db);
    assert.match(host.logs.at(-1)!, /1 matched a Scene, 0 stored/);
    assert.deepEqual((await new ReleaseStore(host).get("a"))!.releases.map((c) => c.nzbRef), ["https://nzb/9"]);
  });
  it("stores an NZB after a Play's search as never checked: it does not count as starting, and the next Play hands it over at once in the second tier (play-tiers decision 9, ADR 0007)", async () => {
    const nzb: Candidate = { title: "EvilAngel.26.11.19.Simon.Kitty.Poolside.XXX.1080p.MP4-WRB", nzbRef: "https://nzb/after" };
    const { host, item, db } = setup([nzb]);
    const sources = (host as unknown as { sources: { resolve: (q: Record<string, unknown>) => unknown } }).sources;
    const base = sources.resolve;
    // Ether's background checks are spent: the feed stores the NZB unchecked.
    sources.resolve = (q) => {
      if (q.kind === "usenet_check") throw new Error('plugins: rate_limited (429): background usenet_check allowance spent {"retryAfterSec":43200}');
      return base(q);
    };
    // A Play a day before searched the Scene and found nothing: its job ran to the end.
    for (let i = 0; i < 50; i++) {
      const step = await prepare(host, { item: item("c") }, NOW - DAY);
      if (step.done) break;
    }
    await runAll(host, db);
    const store = new ReleaseStore(host);
    assert.deepEqual((await store.get("c"))!.releases.map((c) => c.nzbRef), ["https://nzb/after"]);
    assert.deepEqual([...(await store.availability(["c"]))], [], "never checked: it does not start at once");
    const answer = (await resolve(host, { item: item("c") }, NOW + 1000)) as { pending?: boolean; sources?: { tier?: number; release: { nzbRef?: string } }[] };
    assert.equal(answer.pending, undefined, "no wait for a check");
    assert.deepEqual(answer.sources!.map((s) => [s.release.nzbRef, s.tier]), [["https://nzb/after", 200]]);
  });

  it("keeps a Scene's Local-file mark when a release it matches makes it Available (local library, ticket 05)", async () => {
    const right: Candidate = { title: "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 2160p MP4-WRB", infoHash: "AA" };
    const { host, db, item } = setup([right], ["AA"]);
    await scanLocalFile(host, db, "BrazzersExxtra.26.11.17.Nomi.Carter.Corrupting.Abstinence.XXX.1080p.mp4", 1795, NOW);
    assert.equal((item("a").fields as Record<string, unknown>).localFile, "yes", "the scan found it");
    const done = await runAll(host, db);
    assert.match(host.logs.at(-1)!, /1 ready now/);
    const fields = item("a").fields as Record<string, unknown>;
    assert.equal(fields.availability, "yes");
    assert.equal(fields.localFile, "yes");
  });
});
