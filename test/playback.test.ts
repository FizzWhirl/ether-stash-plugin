// Pressing Play: the searches, rule (f) on the results, ranking, the pending job, the stored
// Releases, the 15-minute rule, and the Available flag. On the memory host with a fake indexer.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { catalogueStep } from "../src/catalogue/job.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { KIND } from "../src/catalogue/kind.ts";
import type { KindItemInput } from "../src/host.ts";
import { releaseMatchesScene } from "../src/matching/rule-f.ts";
import { failedReleaseKeys, NOTHING_FOUND_TTL_MS, PREPARE_JOB, resolve, RESOLUTION_MEMORY_MS, SEARCH_FAILED_TTL_MS } from "../src/playback/resolve.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { PackIndex } from "../src/playback/pack-index.ts";
import { PackStore } from "../src/playback/pack-store.ts";
import { PutAside } from "../src/playback/put-aside.ts";
import { cleanTitle, factsFromItem, findReleases, FIRST_WAVE, keptKey, rank, SEARCH_WAVE, searchQueries, withoutIndexerKey, type Candidate } from "../src/playback/search.ts";
import { bucketOf, ReleaseStore, startsNow } from "../src/playback/store.ts";
import { afterPass, asGood } from "../src/playback/readiness.ts";
import { handle } from "../src/plugin.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { fakeWith } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const realScene = (JSON.parse(
  await readFile(new URL("./fixtures/stashdb-2026-11-19/query-scenes-page.json", import.meta.url), "utf8"),
).data.queryScenes.scenes as StashScene[])[0]!;

/** A Scene like the real ones, with what rule (f) looks at set explicitly. */
const scene: StashScene = {
  ...realScene,
  id: "a3f0c2d4-0000-4000-8000-000000000001",
  title: "Corrupting Abstinence",
  release_date: "2026-11-17",
  code: null,
  studio: { id: "s1", name: "Brazzers Exxtra", parent: null },
  performers: [{ as: null, performer: { id: "p1", name: "Nomi Carter", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
};
const item = sceneToItem(scene, false);

const RIGHT = "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 2160p MP4-WRB";
const RIGHT_720 = "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 720p MP4-WRB";
const WRONG = "BrazzersExxtra 26 11 17 Someone Else Another Scene XXX 2160p";

/** A host whose Catalogue holds the Scene, with a fake indexer: each search returns `results(query)`; every call is recorded. */
function hostWithIndexer(results: (q: { kind: string; query?: string; infoHashes?: string[] }) => Candidate[] | Error) {
  const host = new MemoryHost();
  void host.kinds.upsert(KIND, [item]);
  const calls: { kind: string; query?: string; category?: string; infoHashes?: string[] }[] = [];
  (host as unknown as { sources: unknown }).sources = {
    resolve: (q: { kind: string; query?: string; category?: string; infoHashes?: string[] }) => {
      calls.push(q);
      const r = results(q);
      if (r instanceof Error) throw r;
      return { candidates: r };
    },
  };
  return { host, calls };
}

const torrent = (title: string, hash: string, extra: Partial<Candidate> = {}): Candidate => ({ title, infoHash: hash, seeders: 10, indexer: "x", ...extra });
/** A torrent a debrid service holds: one that can start now. */
const ready = (title: string, hash: string, extra: Partial<Candidate> = {}): Candidate => torrent(title, hash, { cached: true, ...extra });

describe("the searches for a Scene", () => {
  it("are code, Studio and date as releases write them, performer and date, performer and title, the title alone and with the Studio, performer and Studio", () => {
    const facts = factsFromItem(sceneToItem({ ...scene, code: "FSDSS-003" }));
    assert.deepEqual(searchQueries(facts), [
      "FSDSS-003",
      "BrazzersExxtra 26 11 17",
      "Nomi Carter 26 11 17",
      "Nomi Carter Corrupting Abstinence",
      "Corrupting Abstinence",
      "BrazzersExxtra Corrupting Abstinence",
      "Nomi Carter BrazzersExxtra",
    ]);
  });

  it("try each performer with the cleaned and the StashDB title, the featured ones first and the men after them", () => {
    const facts = { title: "Couples Seeking Teens #09 Scene 3", studio: null, date: null, performers: ["Mark Wood", "Zoey Holloway", "Riley Reid"], featured: ["Zoey Holloway", "Riley Reid"] };
    assert.deepEqual(searchQueries(facts), [
      "Zoey Holloway Couples Seeking Teens 9 Scene 3",
      "Zoey Holloway Couples Seeking Teens #09 Scene 3",
      "Riley Reid Couples Seeking Teens 9 Scene 3",
      "Riley Reid Couples Seeking Teens #09 Scene 3",
      "Mark Wood Couples Seeking Teens 9 Scene 3",
      "Mark Wood Couples Seeking Teens #09 Scene 3",
      "Couples Seeking Teens 9 Scene 3",
    ]);
  });

  it("try every performer with the title when no gender is known, and not a one-word title alone", () => {
    const facts = { title: "Scene", studio: null, date: null, performers: ["A One", "B Two"] };
    assert.deepEqual(searchQueries(facts), ["A One Scene", "B Two Scene"]);
  });

  it("skip a code rule (f) would not trust, and what the Scene lacks", () => {
    const facts = factsFromItem(sceneToItem({ ...scene, code: "259039", studio: null }));
    assert.deepEqual(searchQueries(facts), ["Nomi Carter 26 11 17", "Nomi Carter Corrupting Abstinence", "Corrupting Abstinence"]);
  });

  it("search the main performer with the date, and performers by their StashDB names only (aliases are for matching)", () => {
    const facts = {
      title: "Celebrates the Anniversary",
      studio: "Scoreland",
      date: "2022-09-03",
      performers: ["Demmy Blaze", "Demi Blaze", "Max Born"],
      credited: ["Demmy Blaze", "Max Born"],
      featured: ["Demmy Blaze"],
    };
    const queries = searchQueries(facts);
    assert.deepEqual(queries.slice(0, 2), ["Scoreland 22 09 03", "Demmy Blaze 22 09 03"]);
    assert.ok(!queries.some((q) => q.includes("Demi Blaze")), queries.join(" | "));
    assert.ok(queries.includes("Max Born Celebrates the Anniversary"));
    // Rule (f) still takes a release under the alias.
    assert.ok(releaseMatchesScene(facts, "Scoreland.22.09.03.Demi.Blaze.Celebrates.The.Anniversary.XXX.1080p"));
  });

  it("search the name the Scene credits the main performer under, when it differs, with the date", () => {
    const item = sceneToItem({
      ...scene,
      performers: [{ as: "Nomi Melone", performer: { ...scene.performers[0]!.performer } }, ...scene.performers.slice(1)],
    });
    const facts = factsFromItem(item);
    assert.deepEqual(facts.creditedAs, [["Nomi Carter", "Nomi Melone"]]);
    const queries = searchQueries(facts);
    assert.equal(queries[queries.indexOf("Nomi Carter 26 11 17") + 1], "Nomi Melone 26 11 17");
    // The same name in another case is no other name.
    const same = factsFromItem(sceneToItem({ ...scene, performers: [{ as: "nomi carter", performer: { ...scene.performers[0]!.performer } }] }));
    assert.deepEqual(same.creditedAs, []);
  });

  it("read the StashDB names apart from the aliases on the item Ether hands back", () => {
    const item = sceneToItem({
      ...scene,
      performers: [{ as: null, performer: { ...scene.performers[0]!.performer, aliases: ["Nomi Karter Jones"] } }],
    });
    const facts = factsFromItem(item);
    assert.deepEqual(facts.credited, ["Nomi Carter"]);
    assert.ok(facts.performers.includes("Nomi Karter Jones"));
    assert.ok(!searchQueries(facts).some((q) => q.includes("Karter")));
  });

  it("clean the title as releases write it: no performer names in it, no #, no leading zeros", () => {
    const facts = (title: string, performers: string[] = []) => ({ title, performers, studio: null, date: null });
    assert.equal(cleanTitle(facts("Riley Reid - Angel Face #2", ["Riley Reid"])), "Angel Face 2", "the name was searched twice");
    assert.equal(cleanTitle(facts("Kara's Sleep Trigger", ["Kara"])), "Sleep Trigger");
    assert.equal(cleanTitle(facts("Future Darkly: The White Room")), "Future Darkly The White Room");
    assert.equal(cleanTitle(facts("Couples Seeking Teens #09 Scene 3"), true), "Couples Seeking Teens 9");
    assert.equal(cleanTitle(facts("Honey Demon", ["Honey Demon"])), "", "nothing but a name");
    assert.equal(cleanTitle(facts("Rogan Hardy & Kiddo", ["Rogan Hardy", "Kiddo"])), "");
  });

  it("read rule (f)'s input back from the item the catalogue wrote", () => {
    const facts = factsFromItem(sceneToItem({ ...scene, code: "X-12345" }));
    assert.equal(facts.studio, "Brazzers Exxtra");
    assert.equal(facts.date, "2026-11-17");
    assert.deepEqual(facts.performers, ["Nomi Carter"]);
    assert.equal(facts.code, "X-12345");
  });
});

describe("ranking", () => {
  it("puts the quality-profile score first, then cached torrent, Usenet, torrent, then seeders", () => {
    const ranked = rank([
      { title: "a", infoHash: "1", seeders: 99 },
      { title: "b", nzbRef: "u" },
      { title: "c", infoHash: "2", cached: true },
      { title: "d", infoHash: "3", seeders: 100, score: 80 },
      { title: "e", infoHash: "4", score: 90 },
    ]);
    assert.deepEqual(ranked.map((c) => c.title), ["e", "d", "c", "b", "a"]);
  });
});

describe("finding Releases", () => {
  it("keeps only results that match the Scene by rule (f), searching the adult category", async () => {
    const { host, calls } = hostWithIndexer((q) => (q.kind === "indexer_search" ? [torrent(RIGHT, "AA"), torrent(WRONG, "BB")] : []));
    const { releases, searches } = await findReleases(host, factsFromItem(item));
    assert.deepEqual(releases.map((r) => r.infoHash), ["AA"]);
    assert.equal(searches, searchQueries(factsFromItem(item)).length, "one wave: the Scene's searches together");
    assert.ok(calls.filter((c) => c.kind === "indexer_search").every((c) => c.category === "adult"));
    assert.equal(calls[0]!.query, "BrazzersExxtra 26 11 17");
  });

  it("leaves out another Scene's release of the same day once the search is whole, whichever wave brought what", async () => {
    const facts = factsFromItem(item);
    const untitled = "BrazzersExxtra 26 11 17 Nomi Carter And Kay Lovely XXX 480p MP4-XXX";
    const titled = "BrazzersExxtra 26 11 17 Nomi Carter And Kay Lovely Corrupting Abstinence XXX 1080p MP4-P2P";
    const other = "BrazzersExxtra 26 11 17 Nomi Carter Pool Day XXX 2160p MP4-WRB";
    const [first, later] = [searchQueries(facts)[0]!, searchQueries(facts)[FIRST_WAVE]!];
    // Nothing plays now, so every wave is made: the first brings the Scene's release and two that
    // do not carry its title, a later one the release that says which of those is the Scene's too.
    const { host } = hostWithIndexer((q) => {
      if (q.kind !== "indexer_search") return [];
      if (q.query === first) return [torrent(RIGHT, "AA"), torrent(untitled, "BB"), torrent(other, "CC")];
      return q.query === later ? [torrent(titled, "DD")] : [];
    });
    const { releases } = await findReleases(host, facts);
    assert.deepEqual(releases.map((r) => r.infoHash).sort(), ["AA", "BB", "DD"]);
  });

  // Live 2026-12-01: XXXClub answers with Ether's torrent descriptor alone (`torrentRef`). Its
  // debrid cache is asked through `release_files` (Ether fetches the torrent through the indexer,
  // then asks debrid: `internal/plugins/adapters/kindresolver.go` at 9e06f652a); `debrid_check`
  // takes info hashes only.
  const REF = "r1:" + "ab".repeat(32);
  const byDescriptor = (cached: boolean) => (q: { kind: string; candidate?: Candidate }) =>
    q.kind === "indexer_search" ? [{ title: RIGHT, torrentRef: REF, seeders: 4, indexer: "XXXClub" }]
    // Ether leaves `cached: false` out (`omitempty`, `internal/core/kinditem.go` at 9e06f652a).
    : q.kind === "release_files" && q.candidate?.torrentRef === REF ? [{ ...q.candidate, infoHash: "ee".repeat(20), ...(cached ? { cached } : {}) }]
    : [];

  it("offers a matching torrent known by Ether's descriptor alone once debrid is found to hold it, by its descriptor", async () => {
    const { host } = hostWithIndexer(byDescriptor(true) as never);
    await prepare(host, { item }, 1_800_000_000_000);
    const answer = (await resolve(host, { item }, 1_800_000_001_000)) as { sources: { release: Record<string, unknown> }[] };
    assert.equal(answer.sources[0]?.release.torrentRef, REF);
    assert.equal(answer.sources[0]?.release.infoHash, undefined, "Ether opens it by the descriptor");
  });

  it("finds nothing that plays now in a torrent known by descriptor alone that debrid does not hold", async () => {
    const { host } = hostWithIndexer(byDescriptor(false) as never);
    await prepare(host, { item }, 1_800_000_000_000);
    assert.match(host.logs.at(-1)!, /No matching release that plays now/);
  });

  it("makes the searches a wave at a time, and stops after the wave that finds a release that starts at once", async () => {
    const facts = { title: "Couples Seeking Teens #09 Scene 3", studio: "Reality Junkies", date: "2012-05-14", performers: ["Mark Wood", "Zoey Holloway", "Riley Reid"], featured: ["Zoey Holloway", "Riley Reid"] };
    const release = "RealityJunkies 12 05 14 Zoey Holloway XXX 1080p";
    // A debrid service holds the torrent: it starts at once (play-tiers decision 27).
    const answers = (query: string) => (q: { kind: string; query?: string }) =>
      q.kind === "debrid_check" ? [{ infoHash: "AA", cached: true }] : q.kind === "indexer_search" && q.query === query ? [torrent(release, "AA")] : [];
    const { host, calls } = hostWithIndexer(answers("RealityJunkies 12 05 14"));
    const { releases, searches } = await findReleases(host, facts);
    assert.equal(releases.length, 1);
    assert.equal(searches, FIRST_WAVE, "found by the first, short wave: the next is not made");
    assert.deepEqual(calls.filter((c) => c.kind === "indexer_search").map((c) => c.query), searchQueries(facts).slice(0, FIRST_WAVE));
    // Found by a later search: the second wave is a full one, and the third is not made.
    const third = searchQueries(facts)[FIRST_WAVE]!;
    const later = hostWithIndexer(answers(third));
    assert.equal((await findReleases(later.host, facts)).searches, FIRST_WAVE + SEARCH_WAVE);
  });

  it("goes on past a wave that found only an NZB never checked (play-tiers decision 27)", async () => {
    const facts = { title: "Couples Seeking Teens #09 Scene 3", studio: "Reality Junkies", date: "2012-05-14", performers: ["Mark Wood", "Zoey Holloway", "Riley Reid"], featured: ["Zoey Holloway", "Riley Reid"] };
    const { host } = hostWithIndexer((q) => (q.kind === "indexer_search" && q.query === "RealityJunkies 12 05 14" ? [{ title: "RealityJunkies 12 05 14 Zoey Holloway XXX 1080p", nzbRef: "https://nzb/1" }] : []));
    const { releases, searches } = await findReleases(host, facts);
    assert.deepEqual(releases.map((r) => r.nzbRef), ["https://nzb/1"]);
    assert.equal(searches, searchQueries(facts).length);
  });

  it("goes on past a wave that found only torrents no debrid service holds", async () => {
    const facts = { title: "Couples Seeking Teens #09 Scene 3", studio: "Reality Junkies", date: "2012-05-14", performers: ["Mark Wood", "Zoey Holloway", "Riley Reid"], featured: ["Zoey Holloway", "Riley Reid"] };
    const { host, calls } = hostWithIndexer((q) =>
      q.kind === "indexer_search" && q.query === "RealityJunkies 12 05 14" ? [torrent("RealityJunkies 12 05 14 Zoey Holloway XXX 1080p", "AA")] : []);
    const { releases, searches } = await findReleases(host, facts);
    assert.deepEqual(releases.map((r) => r.infoHash), ["AA"]);
    assert.equal(searches, searchQueries(facts).length);
    assert.ok(calls.some((c) => c.kind === "debrid_check"));
  });

  it("fills the last wave's spare places with the pack searches, and hands back their answers", async () => {
    const { host, calls } = hostWithIndexer((q) => (q.kind === "indexer_search" && q.query === "Nomi Carter megapack" ? [{ title: "Nomi Carter MegaPACK", nzbRef: "https://nzb/p" }] : []));
    const own = searchQueries(factsFromItem(item));
    const { searches, alongside } = await findReleases(host, factsFromItem(item), new Set(), [], ["Nomi Carter megapack", "Nomi Carter pack", "BrazzersExxtra siterip"]);
    assert.ok(own.length > FIRST_WAVE);
    assert.equal(searches, SEARCH_WAVE, "the short first wave, then the rest with the pack searches in what a wave of six leaves");
    assert.deepEqual(calls.map((c) => c.query), [...own, "Nomi Carter megapack", "Nomi Carter pack", "BrazzersExxtra siterip"].slice(0, SEARCH_WAVE));
    assert.deepEqual(calls.slice(0, FIRST_WAVE).map((c) => c.query), own.slice(0, FIRST_WAVE), "none in the first wave");
    assert.deepEqual([...alongside.keys()], ["Nomi Carter megapack", "Nomi Carter pack", "BrazzersExxtra siterip"].slice(0, SEARCH_WAVE - own.length));
  });

  it("asks which matching torrents a debrid service holds, and ranks those first", async () => {
    const { host, calls } = hostWithIndexer((q) =>
      q.kind === "indexer_search" ? [torrent(RIGHT, "AA", { seeders: 50 }), torrent(RIGHT_720, "CC", { seeders: 1 })] : [{ infoHash: "cc", cached: true }]);
    const { releases } = await findReleases(host, factsFromItem(item));
    assert.deepEqual(releases.map((r) => r.infoHash), ["CC", "AA"]);
    assert.deepEqual(calls.find((c) => c.kind === "debrid_check")?.infoHashes, ["AA", "CC"]);
  });

  it("ranks without a debrid answer when the check fails", async () => {
    const { host } = hostWithIndexer((q) => (q.kind === "indexer_search" ? [torrent(RIGHT, "AA")] : new Error("no debrid service")));
    assert.equal((await findReleases(host, factsFromItem(item))).releases.length, 1);
  });

  it("skips Releases that failed before", async () => {
    const { host } = hostWithIndexer((q) => (q.kind === "indexer_search" ? [torrent(RIGHT, "AA"), torrent(RIGHT_720, "CC")] : []));
    const { releases } = await findReleases(host, factsFromItem(item), PutAside.none.add(torrent(RIGHT, "AA"), "failedToPlay", 0).at(0));
    assert.deepEqual(releases.map((r) => r.infoHash), ["CC"]);
  });
});

describe("pressing Play", () => {
  const T = 1_800_000_000_000;

  it("answers pending first, finds Releases in the job, then answers with them", async () => {
    const { host } = hostWithIndexer((q) => (q.kind === "indexer_search" ? [ready(RIGHT, "AA"), { title: RIGHT_720, nzbRef: "https://nzb/1" }] : []));
    assert.deepEqual(await resolve(host, { item }, T), { pending: true, retryInMs: 1000, job: PREPARE_JOB });

    const job = await prepare(host, { item }, T + 1000);
    assert.match(host.logs.at(-1)!, /Found 2 matching releases in 2 searches/, "the first, short wave found them");
    const written = host.storedItems(KIND).find((i) => i.id === item.id)!;
    assert.equal(written.fields!.availability, "yes", "the item is now Available");
    assert.equal(written.title, item.title, "and otherwise unchanged");

    const answer = (await resolve(host, { item }, T + 2000)) as { sources: { pattern: string; release: Record<string, unknown>; mime: string }[] };
    assert.equal(answer.sources.length, 2);
    assert.equal(answer.sources[0]!.pattern, "release");
    // Neither is scored, so the debrid-cached torrent ranks before Usenet.
    assert.equal(answer.sources[0]!.release.infoHash, "AA");
    assert.equal(answer.sources[0]!.mime, "video/mp4");
    assert.equal(answer.sources[1]!.release.nzbRef, "https://nzb/1");
  });

  it("stores the Scene's releases without another Scene's of the same day", async () => {
    const other = "BrazzersExxtra 26 11 17 Nomi Carter Pool Day XXX 2160p MP4-WRB";
    const { host } = hostWithIndexer((q) => (q.kind === "indexer_search" ? [ready(RIGHT, "AA"), ready(other, "CC")] : []));
    let job = await prepare(host, { item }, T);
    for (let t = T + 31_000; !job.done; t += 31_000) job = await prepare(host, { item }, t);
    const record = await new ReleaseStore(host).get(item.id);
    assert.deepEqual(record!.releases.map((r) => r.infoHash), ["AA"]);
  });

  it("starts Play on what the search found, in tiers, while the job still checks the NZBs (2026-11-26; ADR 0007)", async () => {
    // A cached torrent and NZBs whose checks wait on Ether's limit: Play must not wait for them.
    const nzbs = [1, 2, 3, 4, 5, 6].map((n) => ({ title: `${RIGHT_720} ${n}`, nzbRef: `https://nzb/${n}` }));
    const { host } = hostWithIndexer((q) => {
      if (q.kind === "indexer_search") return [ready(RIGHT, "AA"), ...nzbs];
      if (q.kind === "usenet_check") return new Error("plugins: rate_limited (429): usenet_check allowance {\"retryAfterSec\":30}");
      return [];
    });
    const job = await prepare(host, { item }, T);
    assert.equal(job.done, false, "still checking the NZBs");
    const record = await new ReleaseStore(host).get(item.id);
    assert.equal(record!.provisional, true);
    const answer = (await resolve(host, { item }, T + 1000)) as { sources: { release: Record<string, unknown> }[] };
    assert.deepEqual(answer.sources.map((x) => x.release.infoHash ?? x.release.nzbRef), ["AA", ...nzbs.slice(0, 4).map((c) => c.nzbRef)], "the cached torrent first, the unchecked NZBs after it");
    assert.equal(host.storedItems(KIND).find((i) => i.id === item.id)!.fields!.availability, "yes");

    // NZBs alone: each round's verdicts are written as they land: the good one first, the bad ones out.
    let checks = 0;
    const usenet = hostWithIndexer((q) => {
      if (q.kind === "indexer_search") return nzbs;
      if (q.kind === "usenet_check") {
        checks++;
        if (checks > 4) return new Error("plugins: rate_limited (429) {\"retryAfterSec\":30}");
        return [{ title: "x", usenetCheck: { available: checks === 2 } }] as unknown as Candidate[];
      }
      return [];
    });
    const first = await prepare(usenet.host, { item }, T);
    assert.equal(first.done, false);
    const early = (await resolve(usenet.host, { item }, T + 1000)) as { sources: { tier?: number; release: Record<string, unknown> }[] };
    assert.deepEqual(early.sources.map((x) => [x.release.nzbRef, Math.floor(x.tier! / 100)]), [["https://nzb/2", 1], ["https://nzb/5", 2], ["https://nzb/6", 2]], "the one Ether found complete first, those found incomplete out");

    // When the job ends, its full record replaces the early one, and the hand-over still counts.
    const store = new ReleaseStore(usenet.host);
    const handed = (await store.get(item.id))!.servedAt;
    assert.ok(handed !== undefined);
    checks = 0;
    let step = first;
    for (let t = T + 31_000; !step.done; t += 31_000) step = await prepare(usenet.host, { item }, t);
    const full = (await store.get(item.id))!;
    assert.equal(full.provisional, undefined);
    assert.equal(full.servedAt, handed);
  });

  it("hands over a torrent no debrid service holds last, for Ether to download when the owner allows (#708)", async () => {
    const { host } = hostWithIndexer((q) => (q.kind === "indexer_search" ? [torrent(RIGHT, "AA"), { title: RIGHT_720, nzbRef: "https://nzb/1" }] : []));
    const job = await prepare(host, { item }, T);
    assert.match(host.logs.at(-1)!, /Found 1 matching release in /);
    const record = await new ReleaseStore(host).get(item.id);
    assert.deepEqual(record!.releases.map((c) => c.nzbRef ?? c.infoHash), ["https://nzb/1", "AA"], "after what plays now, whatever its quality");
    const answer = (await resolve(host, { item }, T + 2000)) as { sources: { release: Record<string, unknown> }[] };
    assert.deepEqual(answer.sources.map((s) => s.release.nzbRef ?? s.release.infoHash), ["https://nzb/1", "AA"]);

    // Only such torrents: offered (Ether queues one or refuses), but the Scene is not Available.
    const only = hostWithIndexer((q) => (q.kind === "indexer_search" ? [torrent(RIGHT, "AA"), torrent(RIGHT_720, "BB"), torrent(`${RIGHT} REPACK`, "CC")] : []));
    assert.match((await prepare(only.host, { item }, T), only.host.logs.at(-1)!), /No matching release that plays now in .*; 2 torrents a debrid service could download/);
    assert.equal((only.host.storedItems("scene")[0]?.fields as { availability?: string } | undefined)?.availability ?? "no", "no");
    const soon = (await resolve(only.host, { item }, T + 1000)) as { sources: { release: Record<string, unknown> }[] };
    assert.equal(soon.sources.length, 2, "at most MAX_DOWNLOADABLE");

    // A record with nothing left at all: "no source" with the reason, then a new search.
    const old = hostWithIndexer(() => []);
    await new ReleaseStore(old.host).update(item.id, () => ({ releases: [], checkedAt: T }));
    assert.deepEqual(await resolve(old.host, { item }, T + NOTHING_FOUND_TTL_MS), { pending: true, retryInMs: 1000, job: PREPARE_JOB });
  });

  it("keeps no torrent nobody holds when the owner turned on Cached torrents only: Ether would refuse it", async () => {
    // Live 2026-11-30: two Slayed Scenes were offered such torrents and Ether refused them at once.
    const host = new MemoryHost({ sources: { search: () => [{ ...torrent(RIGHT, "AA") }, { ...torrent(RIGHT_720, "BB") }], cachedOnly: true } });
    await prepare(host, { item }, T);
    assert.match(host.logs.at(-1)!, /No matching release that plays now in /);
    assert.doesNotMatch(host.logs.at(-1)!, /could download/);
    assert.deepEqual((await new ReleaseStore(host).get(item.id))!.releases, []);
  });

  it("does not offer a stored torrent a debrid service has since dropped, while Cached torrents only is on", async () => {
    const host = new MemoryHost({ sources: { search: () => [], cached: [], cachedOnly: true } });
    const nzb = { title: RIGHT_720, nzbRef: "r1:" + "e".repeat(64), usenetOk: true, usenetCheckedAt: T };
    await new ReleaseStore(host).update(item.id, () => ({ releases: [{ ...ready(RIGHT, "aa") }, nzb], checkedAt: T, servedAt: T }));
    const later = T + 2 * 24 * 60 * 60 * 1000;
    const answer = (await resolve(host, { item }, later)) as { sources: { release: Record<string, unknown> }[] };
    assert.deepEqual(answer.sources.map((x) => x.release.nzbRef ?? x.release.infoHash), [nzb.nzbRef], "the NZB alone, not the dropped torrent");
  });

  it("treats a second request within 15 minutes as a failed play: drops those Releases and searches again without them", async () => {
    const { host } = hostWithIndexer((q) => (q.kind === "indexer_search" ? [ready(RIGHT, "AA"), ready(RIGHT_720, "CC")] : []));
    await prepare(host, { item }, T);
    await resolve(host, { item }, T + 1000); // handed AA and CC to Ether

    const again = await resolve(host, { item: { ...item, fields: { ...item.fields, availability: "yes" } } }, T + RESOLUTION_MEMORY_MS - 1);
    assert.deepEqual(again, { pending: true, retryInMs: 1000, job: PREPARE_JOB });
    assert.equal(host.storedItems(KIND).at(-1)!.fields!.availability, "no");

    const job = await prepare(host, { item }, T + RESOLUTION_MEMORY_MS);
    assert.match(host.logs.at(-1)!, /No matching release/, "AA and CC are not offered again");
  });

  it("answers from the stored Releases again once Ether's 15-minute memory has passed", async () => {
    const { host } = hostWithIndexer((q) => (q.kind === "indexer_search" ? [ready(RIGHT, "AA")] : []));
    await prepare(host, { item }, T);
    await resolve(host, { item }, T + 1000);
    const later = (await resolve(host, { item }, T + 1000 + RESOLUTION_MEMORY_MS)) as { sources: unknown[] };
    assert.equal(later.sources.length, 1);
  });

  it("answers 'no source' for an hour after a search found nothing, then searches again", async () => {
    const { host } = hostWithIndexer(() => [torrent(WRONG, "BB")]);
    await prepare(host, { item }, T);
    const soon = (await resolve(host, { item }, T + 1000)) as { sources: unknown[]; reasons: string[] };
    assert.deepEqual(soon.sources, []);
    assert.match(soon.reasons[0]!, /^Nothing to play for this Scene yet: .* Try again in 60 minutes\.$/);
    assert.deepEqual(await resolve(host, { item }, T + NOTHING_FOUND_TTL_MS + 1), { pending: true, retryInMs: 1000, job: PREPARE_JOB });
  });

  it("waits only two minutes after the indexers could not be searched", async () => {
    const { host } = hostWithIndexer(() => new Error("indexer timeout"));
    const job = await prepare(host, { item }, T);
    assert.match(host.logs.at(-1)!, /Could not search the indexers: indexer timeout/);
    const soon = (await resolve(host, { item }, T + 1000)) as { reasons: string[] };
    assert.match(soon.reasons[0]!, /could not be searched/);
    assert.ok("pending" in ((await resolve(host, { item }, T + SEARCH_FAILED_TTL_MS + 1)) as object));
  });

  it("goes through the router: resolve and the prepare job Ether names", async () => {
    const { host } = hostWithIndexer((q) => (q.kind === "indexer_search" ? [ready(RIGHT, "AA")] : []));
    const body = JSON.stringify({ libraryKey: "pk-x-scene", item });
    const first = await handle({ method: "POST", path: "/ether/v1/kinds/scene/resolve", body }, host);
    assert.equal((first.body as unknown as { job: string }).job, PREPARE_JOB, "resolve goes to Ether as an object");
    const job = await handle({ method: "POST", path: PREPARE_JOB, body: { libraryKey: "pk-x-scene", item } }, host);
    assert.equal(typeof job.body, "object", "a job's answer goes to Ether as an object");
    assert.equal((job.body as unknown as { done: boolean }).done, true);
    const second = await handle({ method: "POST", path: "/ether/v1/kinds/scene/resolve", body }, host);
    assert.equal((second.body as unknown as { sources: { release: { infoHash: string } }[] }).sources[0]!.release.infoHash, "AA");
  });
});

describe("a Play that finds nothing says why its results did not Match (docs/refusal-reasons/)", () => {
  const NO_PERFORMER = WRONG;
  const DATE_OFF = "Vixen 25 01 02 Nomi Carter Corrupting Abstinence XXX 1080p";
  const EXTRA = "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence BTS XXX 1080p";
  const NO_PERFORMER_2 = "BrazzersExxtra 26 11 17 Someone Else Third Scene XXX 1080p";
  const results = (q: { kind: string; query?: string }) =>
    q.kind === "indexer_search" && q.query === "BrazzersExxtra 26 11 17"
      ? [torrent(NO_PERFORMER, "a1".repeat(20)), torrent(DATE_OFF, "a2".repeat(20)), torrent(EXTRA, "a3".repeat(20)), torrent(NO_PERFORMER_2, "a4".repeat(20))]
      : [];

  it("counts the unmatched results by reason in the Scene's record, and gives each near name its reason", async () => {
    const { host } = hostWithIndexer(results);
    await prepare(host, { item }, 1_800_000_000_000);
    const miss = (await new ReleaseStore(host).get(item.id))!.miss!;
    assert.equal(miss.unmatched, 4);
    assert.deepEqual(miss.why, { "no performer": 2, "date off": 1, extra: 1 });
    assert.deepEqual(miss.near, [`no performer: ${NO_PERFORMER}`, `date off: ${DATE_OFF}`, `extra: ${EXTRA}`, `no performer: ${NO_PERFORMER_2}`]);
  });

  it("keeps the note about 1.2 KB with every reason and six long near names", async () => {
    const long = " Extended Directors Cut With Every Word Of The Long Title Spelled Out In Full Again And Again".repeat(3);
    const names = [
      `Nomi Carter MegaPACK${long}`,
      `BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence BTS${long}`,
      `BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX IMAGESET${long}`,
      `BrazzersExxtra 26 11 17 Someone Else${long}`,
      `Vixen 25 01 02 Nomi Carter Corrupting Abstinence${long}`,
      `Vixen 26 11 17 Nomi Carter Pool Day${long}`,
      `Nomi Carter Pool Day${long}`,
    ];
    const { host } = hostWithIndexer((q) => (q.kind === "indexer_search" && q.query === "BrazzersExxtra 26 11 17" ? names.map((n, i) => torrent(n, `b${i}`.repeat(20))) : []));
    await prepare(host, { item }, 1_800_000_000_000);
    const miss = (await new ReleaseStore(host).get(item.id))!.miss!;
    assert.deepEqual(Object.keys(miss.why!).sort(), ["date off", "extra", "image set", "no performer", "no studio or title", "pack", "title"]);
    assert.equal(miss.near?.length, 6);
    const bytes = Buffer.byteLength(JSON.stringify({ ...miss, packs: "p".repeat(300) }));
    assert.ok(bytes <= 1_250, `${bytes} bytes`);
  });

  it("names the commonest reasons in the Play's log line", async () => {
    const { host } = hostWithIndexer(results);
    await prepare(host, { item }, 1_800_000_000_000);
    assert.match(host.logs.at(-1)!, /No matching release that plays now .*\. 4 results did not Match \(no performer 2, date off 1, extra 1\)\./);
  });
});

describe("Ether naming the releases that failed (v0.3.16 client.exclude)", () => {
  const T = 1_800_000_000_000;
  const HASH_A = "aa".repeat(20);
  const HASH_C = "cc".repeat(20);
  const failedRequest = (exclude: string[]) => ({ item, client: { exclude } });

  it("reads Ether's release ids: info hash (with or without a chosen file), NZB URL, magnet", () => {
    const file = `:file:${"0f".repeat(32)}`;
    assert.deepEqual(
      failedReleaseKeys(failedRequest([`kind:${HASH_A.toUpperCase()}`, `kind:${HASH_C}${file}`, "kind:https://nzb/1", "kind:magnet:?xt=urn:btih:x", "kind:src:abc", 7 as unknown as string])),
      [`h:${HASH_A}`, `h:${HASH_C}`, "n:https://nzb/1", "m:magnet:?xt=urn:btih:x"],
    );
    assert.deepEqual(failedReleaseKeys({ item }), []);
  });

  it("reads a torrent opened by Ether's descriptor: the sha256 of the descriptor of a Release handed over", () => {
    const ref = "r1:" + "ab".repeat(32);
    const held: Candidate[] = [{ title: RIGHT, torrentRef: ref }];
    // `assignKindReleaseID` (kindresolver.go at 9e06f652a): `firstNonEmpty(rel.NZBRef, rel.TorrentRef)`, hashed.
    const namesNone = `kind:${"e0".repeat(32)}`;
    const sha = createHash("sha256").update(ref).digest("hex");
    assert.deepEqual(failedReleaseKeys(failedRequest([`kind:${sha}:file:${"0f".repeat(32)}`, namesNone]), held), [`t:${ref}`]);
  });

  it("drops exactly the failed releases and answers with the rest, without searching", async () => {
    const { host, calls } = hostWithIndexer((q) => (q.kind === "indexer_search" ? [ready(RIGHT, HASH_A), ready(RIGHT_720, HASH_C)] : []));
    await prepare(host, { item }, T);
    await resolve(host, { item }, T + 1000);
    const searches = calls.filter((c) => c.kind === "indexer_search").length;

    const answer = (await resolve(host, failedRequest([`kind:${HASH_A}`]), T + 2000)) as { sources: { release: { infoHash: string } }[] };
    assert.deepEqual(answer.sources.map((s) => s.release.infoHash), [HASH_C]);
    assert.equal(calls.filter((c) => c.kind === "indexer_search").length, searches, "no new search");
  });

  it("searches again without them when every stored release failed", async () => {
    const { host } = hostWithIndexer((q) => (q.kind === "indexer_search" ? [ready(RIGHT, HASH_A), ready(RIGHT_720, HASH_C)] : []));
    await prepare(host, { item }, T);
    await resolve(host, { item }, T + 1000);

    // As Ether sends it after the job: the item now Available.
    const availableItem = { ...item, fields: { ...item.fields, availability: "yes" } };
    const again = await resolve(host, { item: availableItem, client: { exclude: [`kind:${HASH_A}`, `kind:${HASH_C}`] } }, T + 2000);
    assert.deepEqual(again, { pending: true, retryInMs: 1000, job: PREPARE_JOB });
    assert.equal(host.storedItems(KIND).at(-1)!.fields!.availability, "no");
    const job = await prepare(host, failedRequest([`kind:${HASH_A}`, `kind:${HASH_C}`]), T + 3000);
    assert.match(host.logs.at(-1)!, /No matching release/, "the failed ones are not offered again");
  });
});

describe("the Release store", () => {
  it("groups Scenes into 256 storage keys and keeps records small", async () => {
    const host = new MemoryHost();
    const store = new ReleaseStore(host);
    await store.update("a3f0c2d4-x", () => ({ releases: [{ title: "t", infoHash: "AA", cached: true, magnet: "magnet:?xt=…", indexerId: "dropped" }], checkedAt: 1 }));
    await store.update("a3ffffff-y", () => ({ releases: [], checkedAt: 2 }));
    assert.deepEqual((await host.kv.list("releases/")).sort(), [bucketOf("a3f0c2d4-x"), bucketOf("a3ffffff-y")].sort());
    const record = await store.get("a3f0c2d4-x");
    assert.deepEqual(record!.releases, [{ title: "t", infoHash: "AA", cached: true }], "magnet and indexer id dropped");
    assert.deepEqual([...(await store.availability(["a3f0c2d4-x", "a3ffffff-y", "00000000-z"]))], ["a3f0c2d4-x"]);
  });

  it("spreads time-ordered ids over the keys by a hash of the whole id", () => {
    // StashDB's newer ids (UUIDv7) share their first digits: by those alone they all shared one key.
    const ids = Array.from({ length: 512 }, (_, i) => `01a2${i.toString(16).padStart(4, "0")}-0000-7000-8000-000000000000`);
    const keys = new Set(ids.map(bucketOf));
    assert.ok(keys.size > 200, `${keys.size} keys`);
    for (const k of keys) assert.match(k, /^releases\/[0-9a-f]{2}$/);
    assert.equal(bucketOf("01A2-X"), bucketOf("01a2-x"), "the same key whatever the case");
  });

  it("counts a Scene Available only when a Release starts at once", async () => {
    const host = new MemoryHost();
    const store = new ReleaseStore(host);
    const at = 1;
    await store.update("cached", () => ({ releases: [{ title: "t", infoHash: "AA", cached: true }], checkedAt: at }));
    await store.update("download", () => ({ releases: [{ title: "t", infoHash: "BB", cached: false }, { title: "u", infoHash: "CC" }], checkedAt: at }));
    await store.update("unchecked", () => ({ releases: [{ title: "t", nzbRef: "https://i.example/a.nzb" }], checkedAt: at }));
    await store.update("good", () => ({ releases: [{ title: "t", nzbRef: "https://i.example/b.nzb", usenetOk: true, usenetCheckedAt: at }], checkedAt: at }));
    await store.update("checked", () => ({ releases: [afterPass({ title: "t", nzbRef: "https://i.example/c.nzb" }, at)], checkedAt: at }));
    await store.update("bad", () => ({ releases: [{ title: "t", nzbRef: "https://i.example/d.nzb", usenetOk: false, usenetCheckedAt: at }], checkedAt: at }));
    const ids = ["cached", "download", "unchecked", "good", "checked", "bad", "none"];
    assert.deepEqual([...(await store.availability(ids))].sort(), ["cached", "checked", "good"]);
    assert.equal(startsNow(null), false);
  });
});

describe("indexer API keys in plugin storage", () => {
  const KEY = "s3cr3tk3y";
  const link = (id: string) => `https://api.indexer.example/api?t=get&id=${id}&apikey=${KEY}`;
  const T = 1_800_000_000_000;

  it("are taken out of an NZB link before it is hashed, the rest of the link kept", () => {
    assert.equal(withoutIndexerKey(link("X")), "https://api.indexer.example/api?t=get&id=X");
    assert.equal(withoutIndexerKey(`https://api.indexer.example/api?apikey=${KEY}&t=get&id=X`), "https://api.indexer.example/api?t=get&id=X");
    assert.equal(withoutIndexerKey(`https://i.example/getnzb/abc.nzb?i=12&r=${KEY}`), "https://i.example/getnzb/abc.nzb");
    assert.equal(keptKey(`n:${link("X")}`), keptKey(`n:${link("X").replace(KEY, "rotated")}`), "the same NZB whatever the key");
    assert.notEqual(keptKey(`n:${link("X")}`), keptKey(`n:${link("Y")}`));
    assert.match(keptKey(`n:${link("X")}`), /^n#[0-9a-f]{14}$/);
    assert.equal(keptKey(keptKey(`n:${link("X")}`)), keptKey(`n:${link("X")}`), "a kept key stays as it is");
    assert.equal(keptKey("h:aa"), "h:aa", "torrents are kept as they are");
  });

  it("are never kept for an NZB Ether reports failed, and a later search still skips it", async () => {
    const failedNzb: Candidate = { title: RIGHT, nzbRef: link("A") };
    const other: Candidate = { title: RIGHT_720, nzbRef: link("B") };
    const { host } = hostWithIndexer((q) => (q.kind === "indexer_search" ? [failedNzb, other] : []));
    await new ReleaseStore(host).update(item.id, () => ({ releases: [afterPass(failedNzb, T), afterPass(other, T)], checkedAt: T }));
    // As Ether names a failed NZB: `kind:` and its link (`releaseFromHint`).
    const answer = (await resolve(host, { item, client: { exclude: [`kind:${link("A")}`] } }, T + 1000)) as { sources: { release: { nzbRef: string } }[] };
    assert.deepEqual(answer.sources.map((s) => s.release.nzbRef), [link("B")]);
    const record = await new ReleaseStore(host).get(item.id);
    assert.equal(record!.putAside!.size, 1);
    assert.equal(record!.putAside!.has(failedNzb, T + 86_400_000), true, "for good");
    const kept = (await host.kv.get(bucketOf(item.id)))!;
    assert.equal(kept.split(KEY).length - 1, 1, "only in the Release still offered, whose link Ether needs to fetch it");
    const again = await findReleases(host, factsFromItem(item), record!.putAside!.at(T + 1000));
    assert.deepEqual(again.releases.map((c) => c.nzbRef), [link("B")]);
  });

  it("are never kept for a pack", async () => {
    const host = new MemoryHost();
    const packs = new PackStore(host);
    const files = [{ index: 0, path: "Studio.2020.01.01.mp4", size: 1 }];
    await packs.put(`n:${link("P")}`, files, T, { nzbRef: link("P") });
    assert.deepEqual(await packs.get(`n:${link("P")}`), files);
    const blob = (await new PackIndex(host).get(`n:${link("P")}`))!.b!;
    assert.ok(!new TextDecoder().decode((await host.cache.open(blob)) as Uint8Array).includes(KEY), "not in its durable blob");
    for (const key of await host.kv.list("pack-index/")) assert.ok(!(await host.kv.get(key))!.includes(KEY), key);
  });
});

describe("a Play on a revisit", () => {
  const T = 1_800_000_000_000;
  const MIN = 60_000;
  const DAY = 24 * 60 * MIN;
  const nzb: Candidate = { title: RIGHT, nzbRef: "https://i.example/getnzb/a.nzb", usenetOk: true, usenetCheckedAt: T };
  const uhd: Candidate = { title: RIGHT, infoHash: "aa".repeat(20), cached: true, score: 300 };
  const fhd: Candidate = { title: RIGHT_720, infoHash: "bb".repeat(20), cached: true, score: 200 };
  const hostCaching = (held: string[], asked: string[][]) => {
    const host = new MemoryHost();
    (host as unknown as { sources: unknown }).sources = {
      resolve: (q: { kind: string; infoHashes?: string[] }) => {
        if (q.kind !== "debrid_check") return { candidates: [] };
        asked.push(q.infoHashes ?? []);
        return { candidates: (q.infoHashes ?? []).map((h) => ({ infoHash: h, cached: held.includes(h) })) };
      },
    };
    return host;
  };

  it("asks the debrid service again after a day, and leaves out a torrent it has dropped", async () => {
    const asked: string[][] = [];
    const host = hostCaching([fhd.infoHash!], asked);
    await new ReleaseStore(host).update(item.id, () => ({ releases: [uhd, fhd, nzb], checkedAt: T, servedAt: T }));
    const answer = (await resolve(host, { item }, T + 3 * DAY)) as { sources: { release: { infoHash?: string; nzbRef?: string } }[] };
    assert.equal(asked.length, 1, "one debrid check");
    // The dropped torrent goes last, for Ether to download if the owner allows (#708).
    assert.deepEqual(answer.sources.map((s) => s.release.infoHash ?? s.release.nzbRef), [fhd.infoHash, nzb.nzbRef, uhd.infoHash]);
    const record = await new ReleaseStore(host).get(item.id);
    assert.equal(record!.releases.find((c) => c.infoHash === uhd.infoHash)!.cached, false);
    assert.equal(record!.cacheCheckedAt, T + 3 * DAY);
  });

  it("does not ask within a day, and trusts a checked NZB without a Usenet check", async () => {
    const asked: string[][] = [];
    const host = hostCaching([], asked);
    await new ReleaseStore(host).update(item.id, () => ({ releases: [uhd, nzb], checkedAt: T, servedAt: T }));
    const answer = (await resolve(host, { item }, T + 20 * MIN)) as { sources: unknown[]; pending?: boolean };
    assert.equal(asked.length, 0);
    assert.equal(answer.pending, undefined);
    assert.equal(answer.sources.length, 2);
  });

  it("hands an NZB never checked at once, after a cached torrent, with no job", async () => {
    const unchecked = { title: RIGHT, nzbRef: "https://i.example/getnzb/b.nzb" } as Candidate;
    const host = new MemoryHost();
    await new ReleaseStore(host).update(item.id, () => ({ releases: [unchecked], checkedAt: T }));
    const answer = (await resolve(host, { item }, T + MIN)) as { pending?: boolean; sources: unknown[] };
    assert.equal(answer.pending, undefined);
    assert.equal(answer.sources.length, 1);
    const both = new MemoryHost();
    await new ReleaseStore(both).update(item.id, () => ({ releases: [unchecked, uhd], checkedAt: T }));
    const quick = (await resolve(both, { item }, T + MIN)) as { sources: { release: { infoHash?: string; nzbRef?: string } }[] };
    assert.deepEqual(quick.sources.map((s) => s.release.infoHash ?? s.release.nzbRef), [uhd.infoHash, unchecked.nzbRef], "the cached torrent first");
  });
});

describe("a Play's write to the Scene's record keeps what was written while it ran (play-tiers ticket 14)", () => {
  // No caller writes a whole record it read earlier: resolve's writes work on the latest record, so
  // a verdict the prepare job wrote between resolve's read and its write is kept.
  const T = 1_800_000_000_000;
  const DAY = 24 * 60 * 60_000;
  const uhd: Candidate = { title: RIGHT, infoHash: "aa".repeat(20), cached: true, score: 300 };
  const fhd: Candidate = { title: RIGHT_720, infoHash: "bb".repeat(20), cached: true, score: 200 };
  const unchecked: Candidate = { title: RIGHT, nzbRef: "https://i.example/getnzb/c.nzb", score: 100 };

  /**
   * The job's verdict on `unchecked` (good), written by another call just after resolve read the
   * Scene's record: at resolve's next storage read of anything else.
   */
  function verdictAfterRead(host: MemoryHost) {
    const store = new ReleaseStore(host);
    const get = host.kv.get.bind(host.kv);
    let read = false;
    let written = false;
    host.kv.get = async (key: string) => {
      const value = await get(key);
      if (key === bucketOf(item.id)) read = true;
      else if (read && !written) {
        written = true;
        await store.update(item.id, (latest) => ({ ...latest, releases: latest.releases.map((c) => (c.nzbRef === unchecked.nzbRef ? asGood(c, T) : c)) }));
      }
      return value;
    };
  }

  const isGood = async (host: MemoryHost) => (await new ReleaseStore(host).get(item.id))!.releases.find((c) => c.nzbRef === unchecked.nzbRef)?.usenetOk === true;

  it("after Ether names failed Releases", async () => {
    const host = new MemoryHost();
    await new ReleaseStore(host).update(item.id, () => ({ releases: [{ ...uhd }, { ...fhd }, { ...unchecked }], checkedAt: T, servedAt: T }));
    verdictAfterRead(host);
    await resolve(host, { item, client: { exclude: [`kind:${uhd.infoHash}`] } }, T + 60_000);
    assert.ok(await isGood(host), "the job's verdict is kept");
  });

  it("after a revisit asks the debrid service again", async () => {
    const host = new MemoryHost();
    (host as unknown as { sources: unknown }).sources = {
      resolve: (q: { kind: string; infoHashes?: string[] }) => (q.kind === "debrid_check" ? (q.infoHashes ?? []).map((h) => ({ infoHash: h, cached: h === fhd.infoHash })) : []),
    };
    await new ReleaseStore(host).update(item.id, () => ({ releases: [{ ...uhd }, { ...fhd }, { ...unchecked }], checkedAt: T, servedAt: T }));
    verdictAfterRead(host);
    await resolve(host, { item }, T + 3 * DAY);
    assert.ok(await isGood(host), "the job's verdict is kept");
    const record = (await new ReleaseStore(host).get(item.id))!;
    assert.equal(record.releases.find((c) => c.infoHash === uhd.infoHash)?.cached, false, "the debrid service's answer is written");
  });
});

describe("the catalogue keeps the Available flag", () => {
  it("writes each Scene's Available state on every import and sync write", async () => {
    const host = new MemoryHost();
    host.secrets.set(API_KEY_SECRET, "key");
    const db = fakeWith(5);
    await new ReleaseStore(host).update("s2", () => ({ releases: [{ title: "t", infoHash: "AA", cached: true }], checkedAt: 1 }));
    // Only a torrent nobody holds: it waits for a download, so the Scene is not Available.
    await new ReleaseStore(host).update("s3", () => ({ releases: [{ title: "t", infoHash: "BB", cached: false }], checkedAt: 1 }));
    await catalogueStep(host, { stashdb: db });
    const flags = Object.fromEntries(host.storedItems(KIND).map((i: KindItemInput) => [i.id, i.fields!.availability]));
    assert.deepEqual(flags, { s0: "no", s1: "no", s2: "yes", s3: "no", s4: "no" });
  });
});
