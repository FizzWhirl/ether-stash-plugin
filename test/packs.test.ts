// Scenes held only inside packs (#644, Ether v0.3.17): when the Scene's own searches find nothing
// that plays now, the prepare job finds a pack, lists its files through `release_files`, matches
// the Scene's file by the in-pack rule and hands Ether the pack with that file chosen, listing a
// few packs per job call. On the memory host's fake sources, with file lists shaped like Ether's,
// the TPB addon's real MegaPack answers, and Riley Reid's packs as listed live.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { HostFetchManyResult, HostFetchRequest, HttpService, ReleaseFile } from "../src/host.ts";
import { TPB_SETTING } from "../src/hints/tpb.ts";
import { dayGap, packMatcher, squashedNameMatches } from "../src/matching/in-pack.ts";
import { titleMatches, type SceneFacts } from "../src/matching/rule-f.ts";
import { isPackFor, isVideoFile, matchFile } from "../src/playback/pack-rule.ts";
import { likelyArchived, MAX_LISTINGS_PER_CALL, MAX_PACK_LISTINGS, MAX_PACK_SEARCHES, orderLeads, PACK_CALL_BUDGET_MS, PACK_WINDOW_MS, packPart, packQueries, searchPacks, startPackSearch, emptyStats, packVideoName, tpbPackLeads, type PackLead } from "../src/playback/pack-leads.ts";
import { PACK_RUN_STALE_MS, PackRunStore } from "../src/playback/prepare.ts";
import { PackStore } from "../src/playback/pack-store.ts";
import { SLOW_STEP_BEFORE_MS } from "../src/playback/call-clock.ts";
import { PackIndex } from "../src/playback/pack-index.ts";
import { PACK_BUSY_MS, resolve, type PrepareStep } from "../src/playback/resolve.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { PutAside } from "../src/playback/put-aside.ts";
import { factsFromItem } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { MemoryHost, type FakeSourcesOptions } from "../src/testing/memory-host.ts";

const json = async (path: string) => JSON.parse(await readFile(new URL(`./fixtures/${path}`, import.meta.url), "utf8"));
const files = (await json("packs-2026-11-21.json")) as Record<"torrent" | "nzb" | "unrelated", ReleaseFile[]>;
const tpbCatalogue = await json("tpb-addon-2026-11-21/catalog-megapacks_all.json");
const tpbMeta = await json("tpb-addon-2026-11-21/meta-mp-kate-kennedy.json");
const tpbStream = await json("tpb-addon-2026-11-21/stream-mp-kate-kennedy-1-1.json");
const realScene = ((await json("stashdb-2026-11-19/query-scenes-page.json")).data.queryScenes.scenes as StashScene[])[0]!;

const sceneLike = (id: string, title: string, date: string): StashScene => ({
  ...realScene,
  id,
  title,
  release_date: date,
  code: null,
  studio: { id: "s1", name: "Analized", parent: null },
  performers: [{ as: null, performer: { id: "p1", name: "Kate Kennedy", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
});
/** The TPB addon's mp-kate-kennedy video 1. */
const item = sceneToItem(sceneLike("b1000000-0000-4000-8000-000000000001", "Come Over And Open My Ass", "2020-04-02"), false);
/** Video 2, in the same pack. */
const second = sceneToItem(sceneLike("b2000000-0000-4000-8000-000000000002", "All Natural Anal Loving Whore", "2021-04-12"), false);
const facts = factsFromItem(item);

const PACK = "1111111111111111111111111111111111111111";
const OTHER = "2222222222222222222222222222222222222222";
const TPB_PACK = "89abcdef0123456789abcdef0123456789abcdef";
const NZB = "https://indexer.example/getnzb/kate-kennedy-pack";
const T = 1_800_000_000_000;

/** A host whose indexers answer `search`, with every source query recorded. */
function setup(options: Omit<FakeSourcesOptions, "calls"> & { addon?: boolean } = {}) {
  const calls: Array<Record<string, unknown>> = [];
  const host = new MemoryHost({ sources: { ...options, calls } });
  const fetches: string[] = [];
  if (options.addon) {
    const h = host as unknown as Record<string, unknown>;
    h.settings = { get: () => ({ [TPB_SETTING]: true }) };
    h.http = {
      fetch: (request: HostFetchRequest) => {
        fetches.push(request.url);
        const body =
          request.url.endsWith("/catalog/Porn/megapacks_all.json") ? tpbCatalogue
          : request.url.endsWith("/meta/Porn/mp-kate-kennedy.json") ? tpbMeta
          : request.url.endsWith("/stream/Porn/mp-kate-kennedy:1:1.json") ? tpbStream
          : { streams: [], metas: [] };
        return { status: 200, headers: {}, body: JSON.stringify(body) };
      },
    };
  }
  const of = (kind: string) => calls.filter((c) => c.kind === kind);
  return { host, calls, of, fetches };
}

const packResult = (title: string, extra: Record<string, unknown>): Record<string, unknown> => ({ title, seeders: 5, indexer: "x", ...extra });
/** Indexers that hold nothing for the Scene itself, and these for a "Kate Kennedy pack" search. */
const packsOnly = (packs: Array<Record<string, unknown>>) => (query: string) => (query === "Kate Kennedy pack" ? packs : []);

type Source = { label: string; size?: number; release: Record<string, unknown> };

/** Call the prepare job the way Ether does, again after each `continueInMs`, until it is done. */
async function runJob(host: MemoryHost, scene: typeof item, start: number, clock?: () => number): Promise<PrepareStep[]> {
  const steps: PrepareStep[] = [];
  let now = start;
  for (let i = 0; i < 50; i++) {
    const step = await prepare(host, { item: scene }, now, clock);
    steps.push(step);
    if (step.done) return steps;
    now += step.continueInMs ?? 1000;
  }
  throw new Error("the job never finished");
}

describe("finding a Scene inside a pack", () => {
  it("lists a cached torrent pack and picks the Scene's file by its index and path", async () => {
    const { host, of } = setup({
      search: packsOnly([packResult("Kate Kennedy Mega Pack 1080p", { infoHash: PACK, size: 90e9 })]),
      cached: [PACK],
      torrentFiles: { [PACK]: files.torrent },
    });
    const job = await prepare(host, { item }, T);
    assert.match(host.logs.at(-1)!, /Found 1 matching release \(one inside a pack\)/);
    assert.deepEqual(of("release_files"), [{ kind: "release_files", infoHash: PACK }]);

    const answer = (await resolve(host, { item }, T + 1000)) as { sources: Source[] };
    const source = answer.sources[0]!;
    assert.equal(source.release.infoHash, PACK);
    assert.equal(source.release.fileIndex, 2);
    assert.equal(source.release.file, "Kate Kennedy Mega Pack/Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.1080p.mp4");
    assert.equal(source.label, "1080p · 1.7 GB · Debrid · pack", "labelled like the menu, by the file");
    assert.equal(source.size, 1825361100, "the file's size, not the pack's");
    assert.equal((source.release.candidate as Record<string, unknown>).file, undefined, "only the hint names the file");
  });

  // Live 2026-12-01: XXXClub's torrents come with Ether's descriptor alone (`torrentRef`, no info
  // hash or magnet). Ether v0.3.28 lists one by its candidate: it fetches the torrent through the
  // indexer, then asks debrid (`release_files`, `internal/plugins/adapters/kindresolver.go` at 9e06f652a).
  const REF = "r1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  /** Each search answers afresh, as Ether's JSON does. */
  const described = () => packResult("MegaPACK - Kate Kennedy 41 videos", { torrentRef: REF, indexer: "XXXClub", size: 90e9 });

  it("lists a torrent known by Ether's descriptor alone, and hands Ether the descriptor with the Scene's file", async () => {
    const { host, of } = setup({ search: (q: string) => packsOnly([described()])(q), descriptors: { [REF]: PACK }, cached: [PACK], torrentFiles: { [PACK]: files.torrent } });
    await prepare(host, { item }, T);
    assert.match(host.logs.at(-1)!, /Found 1 matching release \(one inside a pack\)/);
    assert.equal((of("release_files")[0]?.candidate as Record<string, unknown> | undefined)?.torrentRef, REF, "listed by its candidate");

    const answer = (await resolve(host, { item }, T + 1000)) as { sources: Source[] };
    const release = answer.sources[0]!.release;
    assert.equal(release.torrentRef, REF);
    assert.equal(release.infoHash, undefined, "Ether opens it by the descriptor");
    assert.equal(release.file, "Kate Kennedy Mega Pack/Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.1080p.mp4");
    assert.match(answer.sources[0]!.label, /Debrid · pack$/, "a torrent debrid holds");
  });

  it("says so when debrid does not hold a torrent known by descriptor alone, and plays nothing from it", async () => {
    const { host } = setup({ search: (q: string) => packsOnly([described()])(q), descriptors: { [REF]: PACK }, torrentFiles: { [PACK]: files.torrent } });
    await runJob(host, item, T);
    assert.match(host.logs.at(-1)!, /Packs: 1 found, 0 could play now \(1 not cached, 0 without a link\)/);
    const answer = (await resolve(host, { item }, T + 60_000)) as { sources?: Source[] };
    assert.equal(answer.sources?.length ?? 0, 0);
  });

  it("asks debrid again for a remembered torrent known by descriptor alone before a second Scene plays from it", async () => {
    const { host, of } = setup({ search: (q: string) => packsOnly([described()])(q), descriptors: { [REF]: PACK }, cached: [PACK], torrentFiles: { [PACK]: files.torrent } });
    await prepare(host, { item }, T);
    const before = of("release_files").length;
    await prepare(host, { item: second }, T + 1000);
    assert.match(host.logs.at(-1)!, /Found 1 matching release \(one inside a pack\)/);
    assert.equal(of("release_files").length, before + 1, "one ask of debrid, through the descriptor");
    const answer = (await resolve(host, { item: second }, T + 2000)) as { sources: Source[] };
    assert.equal(answer.sources[0]!.release.torrentRef, REF);
    assert.equal(answer.sources[0]!.release.file, "Kate Kennedy Mega Pack/Analized.21.04.12.Kate.Kennedy.All.Natural.Anal.Loving.Whore.1080p.mp4");
  });

  it("counts a pack put aside for the Scene as such, not as nothing", async () => {
    const { host } = setup({ search: packsOnly([packResult("Kate Kennedy Mega Pack 1080p", { infoHash: PACK, size: 90e9 })]), cached: [PACK], torrentFiles: { [PACK]: files.torrent } });
    // A Play of it failed before (Ether's `client.exclude`, kept in the Scene's record).
    await new ReleaseStore(host).update(item.id, () => ({ releases: [], checkedAt: 0, putAside: PutAside.none.add({ infoHash: PACK }, "failedToPlay", T - 60_000) }));
    await prepare(host, { item }, T);
    assert.match(host.logs.at(-1)!, /Packs: 1 found, 0 could play now \(0 not cached, 0 without a link, 1 put aside for this Scene\)/);
  });

  it("finds the Scene inside a pack of RAR sets, by the files Ether lists inside them, and names it to Ether", async () => {
    // Live 2026-11-30: `Kim.XXX.aka.Manga.GGG.MEGAPACK…NCR.par2` listed 657 archive parts and no videos.
    const rar = (index: number, set: string, members: { path: string; stored?: boolean }[]) => [
      { index, path: `${set}.part01.rar`, size: 5e7, members: members.map((m, i) => ({ index: i, path: m.path, size: 9e8 + i, ...(m.stored === false ? {} : { stored: true }) })) },
      { index: index + 1, path: `${set}.part02.rar`, size: 5e7 },
    ];
    const listing = [
      ...rar(0, "kk-a", [{ path: "Kate Kennedy Pack/Analized.21.04.12.Kate.Kennedy.All.Natural.Anal.Loving.Whore.1080p.mp4" }]),
      ...rar(2, "kk-b", [{ path: "Kate Kennedy Pack/Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.1080p.mp4" }]),
    ];
    const nzb = packResult("Kate.Kennedy.Mega.Pack.1080p", { nzbRef: NZB, indexerId: "7" });
    const { host } = setup({ search: packsOnly([nzb]), nzbFiles: { [NZB]: listing } });
    await prepare(host, { item }, T);
    assert.match(host.logs.at(-1)!, /Found 1 matching release \(one inside a pack\)/);
    const answer = (await resolve(host, { item }, T + 1000)) as { sources: Source[] };
    const release = answer.sources[0]!.release as Record<string, unknown>;
    assert.equal(release.fileIndex, 2, "the set's first volume");
    assert.equal(release.fileHint, "Kate Kennedy Pack/Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.1080p.mp4");
    assert.equal(release.file, undefined, "not a file of the NZB itself");
  });

  it("gives no running-time verdict on a file inside an RAR set: Ether's probe would read the set's volume", async () => {
    // Ether's `usenet_check` names the file by `fileIndex` alone (`usenetProbeSource`, 9e06f652a),
    // so its probe would read the first volume, not the Scene's file: a short read is no verdict.
    const listing = [
      { index: 0, path: "kk-b.part01.rar", size: 5e7, members: [{ index: 0, path: "Kate Kennedy Pack/Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.1080p.mp4", size: 9e8, stored: true }] },
      { index: 1, path: "kk-b.part02.rar", size: 5e7 },
    ];
    const nzb = packResult("Kate.Kennedy.Mega.Pack.1080p", { nzbRef: NZB, indexerId: "7" });
    const { host, of } = setup({ search: packsOnly([nzb]), nzbFiles: { [NZB]: listing }, usenet: { probe: { [NZB]: { durationSec: 40, container: "rar" } } } });
    await runJob(host, item, T);
    assert.ok(of("usenet_check").length > 0, "its articles are checked");
    assert.ok(of("usenet_check").every((c) => c.probe !== true), "no probe asked");
    const answer = (await resolve(host, { item }, T + 60_000)) as { sources: Source[] };
    assert.equal(answer.sources[0]?.release.nzbRef, NZB, "kept, not put aside as the wrong length");
  });

  it("leaves a compressed file inside a RAR set alone: Ether cannot stream it", async () => {
    const listing = [
      { index: 0, path: "kk.part01.rar", size: 5e7, members: [{ index: 0, path: "Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.1080p.mp4", size: 9e8 }] },
    ];
    const nzb = packResult("Kate.Kennedy.Mega.Pack.1080p", { nzbRef: NZB, indexerId: "7" });
    const { host } = setup({ search: packsOnly([nzb]), nzbFiles: { [NZB]: listing } });
    await prepare(host, { item }, T);
    assert.match(host.logs.at(-1)!, /No matching release.*\(0 videos, 1 archive parts\)/);
  });

  it("says when a pack could not be read, rather than counting it listed and empty", async () => {
    // Live 2026-11-30: NZBGeek's NZB for `Elen Million-PART 1 MegaPACK` timed out at 30 s.
    const nzb = packResult("Kate.Kennedy.Mega.Pack.1080p", { nzbRef: NZB, indexerId: "7" });
    const { host, of } = setup({ search: packsOnly([nzb]) });
    await prepare(host, { item }, T);
    assert.equal(of("release_files").length, 1);
    assert.match(host.logs.at(-1)!, /1 of at most 16 listed, 1 could not be read\./);
    assert.doesNotMatch(host.logs.at(-1)!, /0 videos/);
    // Nothing is remembered: the next Play reads it again.
    assert.equal(await new PackStore(host).get(`n:${NZB}`), null);
  });

  it("counts a listing that names no files as not read, and lists it again next time", async () => {
    const nzb = packResult("Kate.Kennedy.Mega.Pack.1080p", { nzbRef: NZB, indexerId: "7" });
    const { host } = setup({ search: packsOnly([nzb]), nzbFiles: { [NZB]: [] } });
    await prepare(host, { item }, T);
    assert.match(host.logs.at(-1)!, /1 of at most 16 listed, 1 could not be read\./);
    assert.equal(await new PackStore(host).get(`n:${NZB}`), null);
  });

  it("lists an NZB pack through its indexer and picks the file by NZB order", async () => {
    const nzb = packResult("Kate.Kennedy.Mega.Pack.1080p", { nzbRef: NZB, indexerId: "7" });
    const { host, of } = setup({ search: packsOnly([nzb]), nzbFiles: { [NZB]: files.nzb } });
    await prepare(host, { item }, T);
    const listing = of("release_files");
    assert.equal(listing.length, 1);
    assert.deepEqual(listing[0]!.candidate, nzb, "the candidate goes back as the search gave it");
    const answer = (await resolve(host, { item }, T + 1000)) as { sources: Source[] };
    assert.equal(answer.sources[0]!.release.nzbRef, NZB);
    assert.equal(answer.sources[0]!.release.fileIndex, 5);
    assert.equal(answer.sources[0]!.release.file, "Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.1080p.mp4");
  });

  it("skips a torrent pack no debrid service holds, without listing it", async () => {
    const { host, of } = setup({
      search: packsOnly([packResult("Kate Kennedy Mega Pack", { infoHash: PACK })]),
      torrentFiles: { [PACK]: files.torrent },
    });
    const job = await prepare(host, { item }, T);
    assert.match(host.logs.at(-1)!, /No matching release/);
    assert.equal(of("release_files").length, 0);
  });

  it("does not use a pack without the Scene's file, and remembers its list", async () => {
    const { host, of } = setup({
      search: packsOnly([packResult("Kate Kennedy Collection", { infoHash: OTHER })]),
      cached: [OTHER],
      torrentFiles: { [OTHER]: files.unrelated },
    });
    assert.match((await prepare(host, { item }, T), host.logs.at(-1)!), /No matching release/);
    assert.equal(of("release_files").length, 1);
    await prepare(host, { item }, T + 2 * 60 * 60 * 1000);
    assert.equal(of("release_files").length, 1, "the second job matched against the remembered list");
  });

  it("keeps to the caps on pack searches, listings per call and listings per Scene", async () => {
    const many = Array.from({ length: 20 }, (_, i) =>
      packResult(`Kate Kennedy Pack Vol ${i + 1}`, { infoHash: (i + 10).toString(16).padStart(40, "a") }));
    const { host, of } = setup({
      search: (query) => (/ (mega)?pack$| siterip$/.test(query) ? many : []),
      cached: many.map((p) => p.infoHash as string),
      torrentFiles: Object.fromEntries(many.map((p) => [p.infoHash as string, files.unrelated])),
    });
    const steps = await runJob(host, item, T);
    const listings = of("release_files").length;
    assert.equal(listings, MAX_PACK_LISTINGS, "16 listings for the Scene, though 20 packs were found");
    assert.equal(steps.length, MAX_PACK_LISTINGS / MAX_LISTINGS_PER_CALL, "two new listings per call");
    assert.ok(steps.slice(0, -1).every((s) => !s.done && s.continueInMs !== undefined));
    assert.match(host.logs.at(-1)!, /No matching release.* 16 listed/);
    const packSearches = of("indexer_search").filter((c) => / (mega)?pack$| siterip$/.test(c.query as string));
    assert.ok(packSearches.length <= MAX_PACK_SEARCHES);
    assert.equal(await new PackRunStore(host).get(item.id), null, "the finished run is cleared");
  });

  it("matches a second Scene from the same pack without listing it again", async () => {
    const { host, of } = setup({
      search: packsOnly([packResult("Kate Kennedy Mega Pack", { infoHash: PACK })]),
      cached: [PACK],
      torrentFiles: { [PACK]: files.torrent },
    });
    await prepare(host, { item }, T);
    await prepare(host, { item: second }, T + 1000);
    assert.equal(of("release_files").length, 1);
    const record = await new ReleaseStore(host).get(second.id);
    assert.equal(record!.releases[0]!.fileIndex, 1);
  });

  it("does not offer a pack again once Ether reports its file failed", async () => {
    const { host } = setup({
      search: packsOnly([packResult("Kate Kennedy Mega Pack", { infoHash: PACK })]),
      cached: [PACK],
      torrentFiles: { [PACK]: files.torrent },
    });
    await prepare(host, { item }, T);
    const failed = { item, client: { exclude: [`kind:${PACK}:file:${"ab".repeat(32)}`] } };
    assert.equal(((await resolve(host, failed, T + 1000)) as { pending?: boolean }).pending, true);
    assert.match((await prepare(host, failed, T + 2000), host.logs.at(-1)!), /No matching release/);
  });

  it("is not tried when the Scene's own search found a release that plays now", async () => {
    const own = "Analized 20 04 02 Kate Kennedy Come Over And Open My Ass XXX 1080p";
    const { host, of } = setup({
      search: (query) => (query === "Analized 20 04 02" ? [packResult(own, { infoHash: OTHER })] : []),
      cached: [OTHER, PACK],
    });
    await prepare(host, { item }, T);
    assert.equal(of("release_files").length, 0);
    assert.ok(!of("indexer_search").some((c) => (c.query as string).endsWith(" pack")));
  });

  it("is tried when the Scene's own search found only an NZB never checked (play-tiers decision 27)", async () => {
    const own = "Analized 20 04 02 Kate Kennedy Come Over And Open My Ass XXX 1080p";
    const { host, of } = setup({
      search: (query) =>
        query === "Analized 20 04 02" ? [packResult(own, { nzbRef: "https://indexer.example/getnzb/own" })]
        : query === "Kate Kennedy pack" ? [packResult("Kate Kennedy Mega Pack 1080p", { infoHash: PACK, size: 90e9 })]
        : [],
      cached: [PACK],
      torrentFiles: { [PACK]: files.torrent },
    });
    await runJob(host, item, T);
    assert.deepEqual(of("release_files"), [{ kind: "release_files", infoHash: PACK }], "the pack is listed");
    const answer = (await resolve(host, { item }, T + 60_000)) as { sources: Source[] };
    assert.equal(answer.sources[0]!.release.infoHash, PACK, "its cached file is handed first");
  });

  it("uses the TPB addon's MegaPack before searching the indexers for packs", async () => {
    const { host, of, fetches } = setup({ addon: true, cached: [TPB_PACK], torrentFiles: { [TPB_PACK]: files.torrent } });
    const job = await prepare(host, { item }, T);
    assert.match(host.logs.at(-1)!, /inside a pack/);
    assert.ok(fetches.some((u) => u.endsWith("/meta/Porn/mp-kate-kennedy.json")));
    assert.ok(!of("indexer_search").some((c) => (c.query as string).endsWith(" pack")), "no indexer pack search needed");
    const record = await new ReleaseStore(host).get(item.id);
    assert.equal(record!.releases[0]!.infoHash, TPB_PACK);
    assert.equal(record!.releases[0]!.fileIndex, 2);
    assert.equal(record!.releases[0]!.title, "Kate Kennedy Mega Pack");
  });

  it("skips the TPB MegaPack when no debrid service holds it", async () => {
    const { host, of } = setup({ addon: true, torrentFiles: { [TPB_PACK]: files.torrent } });
    assert.match((await prepare(host, { item }, T), host.logs.at(-1)!), /No matching release/);
    assert.equal(of("release_files").length, 0);
  });

  it("searches the indexers' packs only once the TPB MegaPack turned out not to hold the Scene", async () => {
    const { host, of } = setup({
      addon: true,
      search: packsOnly([packResult("Kate Kennedy Mega Pack 1080p", { infoHash: PACK, size: 90e9 })]),
      cached: [TPB_PACK, PACK],
      torrentFiles: { [TPB_PACK]: files.unrelated, [PACK]: files.torrent },
    });
    const job = await prepare(host, { item }, T);
    assert.match(host.logs.at(-1)!, /inside a pack/);
    assert.deepEqual(of("release_files").map((c) => c.infoHash), [TPB_PACK, PACK], "the curated pack first, then the indexer's");
    assert.ok(of("indexer_search").some((c) => c.query === "Kate Kennedy pack"));
    assert.equal((await new ReleaseStore(host).get(item.id))!.releases[0]!.infoHash, PACK);
  });
});

describe("pack names and files", () => {
  it("knows a pack named for the Scene's performer or Studio", () => {
    assert.ok(isPackFor(facts, "Kate Kennedy Mega Pack"));
    assert.ok(isPackFor(facts, "Kate.Kennedy.MegaPack.1080p"));
    assert.ok(isPackFor(facts, "Analized SiteRip 2020"));
    assert.ok(!isPackFor(facts, "Kate Kennedy Come Over And Open My Ass 1080p"), "no pack word");
    assert.ok(!isPackFor(facts, "Someone Else Mega Pack"), "not hers");
  });

  it("never takes a pack of image sets for a Pack (search harvest 2026-11-21)", () => {
    const eve: SceneFacts = { title: "Beauty and the beachball", studio: "Eve Angel Official", date: "2010-02-20", performers: ["Eve Angel"] };
    assert.ok(isPackFor(eve, "Eve.Angel.AMKingdom.XXX.Pack.HULK"), "the same name without the set-word is a Pack");
    assert.ok(!isPackFor(eve, "Eve.Angel.AMKingdom.XXX.Imageset.Pack.HULK"));
    assert.ok(!isPackFor(facts, "Kate Kennedy Photo Sets Mega Pack"));
  });

  it("searches a performer's packs, then the Studio's site rips and mega packs", () => {
    assert.deepEqual(packQueries(facts), ["Kate Kennedy megapack", "Kate Kennedy pack", "Analized siterip"].concat(facts.performers.slice(1).flatMap((n: string) => [`${n} megapack`, `${n} pack`])).slice(0, MAX_PACK_SEARCHES - 1).concat("Analized megapack"));
  });

  it("picks the Scene's own file, never a sample or a near date", () => {
    assert.equal(matchFile(facts, files.torrent)?.index, 2);
    const nearDate = { ...facts, date: "2020-04-03" };
    assert.equal(matchFile(nearDate, files.torrent)?.index, 2, "±2 days still Matches");
    assert.equal(matchFile(facts, files.unrelated), null);
  });

  it("reads a MegaPack video the way rule (f) reads a release name", () => {
    const video = tpbMeta.meta.videos[0];
    assert.equal(packVideoName(video), "Analized 2020-04-02 Kate Kennedy: Come Over And Open My Ass");
  });
});

// ---- Riley Reid's packs, as listed live on 2026-11-21 ----------------------------------------------

interface RileyFixture {
  packs: { name: string; kind: string; files: [number, string, number][] }[];
  controls: { name: string; kind: string; files: [number, string, number][] }[];
  scenes: SceneFacts[];
}
const riley = (await json("riley-reid-packs-2026-11-21.json")) as RileyFixture;
const listOf = (pack: RileyFixture["packs"][number]): ReleaseFile[] => pack.files.map(([index, path, size]) => ({ index, path, size }));
const rileyPack = (n: number) => listOf(riley.packs[n - 1]!);
const scene = (title: string, date?: string) => {
  const found = riley.scenes.find((s) => s.title === title && (date === undefined || s.date === date));
  if (!found) throw new Error(`no Scene ${title}`);
  return found;
};
const base = (f: ReleaseFile | null) => (f ? f.path.split("/").pop() : null);

describe("the in-pack rule on Riley Reid's packs", () => {
  /** Every Scene against every video in a set of packs, a file held by two packs counted once. */
  function measure(packs: RileyFixture["packs"]) {
    const byName = new Map<string, ReleaseFile>();
    for (const pack of packs) for (const f of listOf(pack)) if (isVideoFile(f)) byName.set(f.path.split("/").pop()!.toLowerCase(), f);
    const videos = [...byName.values()];
    let unique = 0;
    let ambiguous = 0;
    const wrong: string[] = [];
    for (const facts of riley.scenes) {
      const score = packMatcher(facts);
      const hits = videos.filter((f) => score(f.path) !== null);
      if (hits.length === 0) continue;
      if (hits.length === 1) unique++;
      else ambiguous++;
      const chosen = matchFile(facts, hits)!;
      const gap = dayGap(facts, chosen.path);
      if (gap !== null && gap > 1 && !titleMatches(facts, chosen.path)) wrong.push(facts.title);
    }
    return { matched: unique + ambiguous, unique, ambiguous, wrong };
  }

  it("matches 406 of her 798 Scenes, 391 to a single file, as measured", () => {
    // Before (rule (f) with the pack's name as the folder, exact date or title): 403 matched,
    // 359 to one file, and 65 in other performers' packs. Hand-checked: a sample of 60 matches
    // and all 58 not on the exact date were right; the ones below are DVD scenes whose web
    // release is dated 4-63 days from StashDB's, their volume number agreeing. 2026-11-21: a DVD
    // date up to 400 days off with the Studio, a strong title and an agreeing number added 5
    // (401 -> 406), all right by hand (`Angel Face 2` a year before `Angel Face #2`), none in others' packs.
    const got = measure(riley.packs);
    assert.deepEqual({ ...got, wrong: undefined }, { matched: 406, unique: 391, ambiguous: 15, wrong: undefined });
    assert.deepEqual(got.wrong.sort(), [
      "Cuties 3 - Scene 1",
      "Father Figure Volume 02 Scene 1",
      "Filthy Family Volume 07 Scene 1",
      "The Masseuse #05 Scene 1",
      "The Masseuse Vol 03 Scene 3",
      "The New Stepmother #13 Scene 2",
    ]);
  });

  it("finds a DVD scene dated a year before its web release, and not the next volume", () => {
    const facts: SceneFacts = { title: "Riley Reid - Angel Face #2", studio: "New Sensations", date: "2012-11-05", performers: ["Riley Reid"] };
    const files = [
      { index: 0, path: "Riley Reid 01/2011.11.10.NewSensations.DigitalSin.Angel Face 3.avi", size: 2 },
      { index: 1, path: "Riley Reid 01/2011.11.10.NewSensations.DigitalSin.Angel Face 2.avi", size: 1 },
    ];
    assert.equal(matchFile(facts, files)?.index, 1);
    assert.equal(matchFile(facts, files.slice(0, 1)), null);
  });

  it("finds almost nothing of hers in other performers' packs", () => {
    // `Teach me 2 (Club 59) (with Riley Reid)` is hers; `Sloppy Head 4` is the right film, another scene.
    assert.equal(measure(riley.controls).matched, 2);
  });

  it("takes a file named by date and Studio alone, never the Studio's Scene two days on", () => {
    const part = rileyPack(10);
    assert.equal(base(matchFile(scene("Bigdildo"), part)), "2011.09.07.Nubiles.Bigdildo.wmv");
    // `2011.09.09.Nubiles.Dressupfun.wmv` is in the same pack, two days from this one.
    assert.equal(matchFile(scene("Oilybodyrub"), part.filter((f) => !/Oilybodyrub/i.test(f.path))), null);
    assert.equal(base(matchFile(scene("Amateur Allure Introduces Riley Reid Sucking, Fucking and Swallowing"), rileyPack(4))), "2011.09.09.AmateurAllure.mov");
  });

  it("does not take a daily Studio's Scene of the day before, with a title of its own", () => {
    const part = rileyPack(6).filter((f) => !/New Years Kiss/.test(f.path));
    assert.ok(part.some((f) => /2017\.12\.29\.ReidMyLips\.Santa/.test(f.path)));
    assert.equal(matchFile(scene("New Years Kiss"), part), null);
    assert.equal(base(matchFile(scene("New Years Kiss"), rileyPack(6))), "2017.12.30.ReidMyLips.New Years Kiss.mp4");
  });

  it("reads dates in any order and scene numbers", () => {
    const abbie = { title: "Watch Me Squirt", date: "2021-02-01", studio: "Abbie Maley", performers: ["Abbie Maley", "Riley Reid"] };
    assert.equal(base(matchFile(abbie, rileyPack(3))), "AbbieMaley - 2021 02 01 Abbie Maley and Riley Reid Watch Me Squirt .mp4");
    const secretary = rileyPack(1);
    assert.equal(base(matchFile(scene("The Perfect Secretary 3: New Recruit Scene 1"), secretary)), "2013.Perfect Secretary 3 - New Recruit.sc1.mp4");
    assert.equal(base(matchFile(scene("The Perfect Secretary 3 New Recruit Scene 6"), secretary)), "2013.Perfect Secretary 3 - New Recruit.sc6.mp4");
    // Scenes 1, 3 and 5 of `Babysitter 6` are in the pack, not scene 4.
    assert.equal(matchFile(scene("The Babysitter Volume 06 Scene 4"), rileyPack(4)), null);
    const fds = { title: "Japanese Rae Lil Black hot for cock", date: "2018-10-15", studio: "Fake Driving School", performers: ["Rae Lil Black"] };
    assert.match(base(matchFile(fds, listOf(riley.controls[1]!))) ?? "", /\(18\.10\.15\)/);
    const bracketed = [{ index: 0, path: "Kenzie Reeves [2018-03-31] Exxxtra Small.mp4", size: 1 }];
    assert.equal(matchFile({ title: "Tiny Teen", date: "2018-03-31", studio: "Exxxtra Small", performers: ["Kenzie Reeves"] }, bracketed)?.index, 0);
  });

  it("does not hand a behind-the-scenes Scene the main Scene's file", () => {
    const pixies = scene("BTS-Penis Pixies");
    assert.equal(matchFile(pixies, rileyPack(1).concat(rileyPack(9), rileyPack(10))), null);
  });

  it("breaks a tie by the exact date over a title from another day", () => {
    const tushy = [
      { index: 0, path: "2015.09.21.Tushy.Being Riley Chapter 3.mp4", size: 3e9 },
      { index: 1, path: "2015.10.02.Tushy.Being Riley Final Chapter.mp4", size: 2e9 },
    ];
    assert.equal(matchFile(scene("Being Riley Final Chapter"), tushy)?.index, 1);
  });
});

// ---- Listing packs across job calls ---------------------------------------------------------------

const rileyItem = (id: string, facts: SceneFacts) =>
  sceneToItem(
    {
      ...realScene,
      id,
      title: facts.title,
      release_date: facts.date,
      code: null,
      studio: { id: "s2", name: facts.studio!, parent: null },
      performers: facts.performers.map((name, i) => ({
        as: null,
        performer: { id: `p${i}`, name, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null },
      })),
    },
    false,
  );

describe("listing a performer's packs across job calls", () => {
  const allure = rileyItem("c1000000-0000-4000-8000-000000000001", scene("Amateur Allure Introduces Riley Reid Sucking, Fucking and Swallowing"));
  const nzb = (name: string) => `https://indexer.example/getnzb/${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  // What `Riley Reid megapack` found on NZBGeek, the file lists standing in for parts 1–4.
  const parts = [
    { title: "Riley Reid PART 1 MegaPACK", files: rileyPack(1), size: 100e9 },
    { title: "Riley Reid PART 2 MegaPACK", files: rileyPack(6), size: 160e9 },
    { title: "Riley Reid PART 3 MegaPACK", files: rileyPack(9), size: 120e9 },
    { title: "Riley Reid PART 4 MegaPACK", files: rileyPack(4), size: 260e9 },
  ];
  const rar = { title: "Riley.Reid.Part1.Pack.XXX-U4A", files: [{ index: 0, path: "u4a-rrp1.part01.rar", size: 5e9 }], size: 50e9 };
  const results = [rar, ...parts].reverse().map((p) => packResult(p.title, { nzbRef: nzb(p.title), size: p.size }));
  const options = () => ({
    search: (query: string) => (query === "Riley Reid megapack" ? results : []),
    nzbFiles: Object.fromEntries([rar, ...parts].map((p) => [nzb(p.title), p.files])),
  });

  it("lists two packs a call, answers pending meanwhile, and stores the pack when found", async () => {
    const { host, of } = setup(options());
    const first = await prepare(host, { item: allure }, T);
    assert.equal(first.done, false);
    assert.equal(first.continueInMs, 1000);
    assert.match(first.progress, /Looking inside packs.* 2 of at most 16 listed .* 3 left to list/);
    assert.deepEqual(of("release_files").map((c) => (c.candidate as { title: string }).title), ["Riley Reid PART 1 MegaPACK", "Riley Reid PART 2 MegaPACK"]);

    const meanwhile = (await resolve(host, { item: allure }, T + 500)) as { pending?: boolean; job?: string };
    assert.equal(meanwhile.pending, true, "Play keeps waiting while the job lists packs");
    assert.equal(meanwhile.job, "/ether/job/prepare");
    assert.equal(await new ReleaseStore(host).get(allure.id), null, "nothing stored until the job ends");

    const second = await prepare(host, { item: allure }, T + 1000);
    assert.equal(second.done, true);
    assert.match(host.logs.at(-1)!, /Found 1 matching release \(one inside a pack\).* 4 of at most 16 listed/);
    assert.equal(of("release_files").length, 4, "the RAR set was never listed");
    const answer = (await resolve(host, { item: allure }, T + 2000)) as { sources: Source[] };
    assert.equal(answer.sources[0]!.release.nzbRef, nzb("Riley Reid PART 4 MegaPACK"));
    assert.equal(answer.sources[0]!.release.file, "2011.09.09.AmateurAllure.mov");
    assert.equal(await new PackRunStore(host).get(allure.id), null);
  });

  it("takes one slow step a call once the call has run 3 s: a wave of searches, an NZB listing, the Usenet checks", async () => {
    const { host, of, calls } = setup(options());
    let t = 0;
    // Every look at the clock is 6 s later, so each call takes its first slow step and no other.
    const perCall: string[][] = [];
    const steps: PrepareStep[] = [];
    for (let now = T; steps.length < 20 && !steps.at(-1)?.done; now += 1000) {
      const before = calls.length;
      steps.push(await prepare(host, { item: allure }, now, () => (t += 6000)));
      perCall.push(calls.slice(before).map((c) => String(c.kind)));
    }
    assert.ok(SLOW_STEP_BEFORE_MS < 6000 && PACK_CALL_BUDGET_MS < 12_000);
    assert.equal(steps.at(-1)!.done, true);
    assert.equal(of("release_files").length, 4);
    for (const kinds of perCall) {
      const waves = kinds.filter((k) => k === "indexer_search").length > 0 ? 1 : 0;
      const slow = waves + kinds.filter((k) => k === "release_files").length;
      assert.ok(slow <= 1, `one slow step a call: ${kinds.join(", ")}`);
    }
    // Two waves of the Scene's own searches, four NZB listings, and the call that ends the job.
    assert.equal(steps.length, 8, "the short first wave is a step of its own");
    assert.match(steps[0]!.progress, /Searching the indexers for this Scene: 2 searches made, \d+ to go/);
  });

  it("matches packs listed before first, for free", async () => {
    const { host, of } = setup(options());
    await new PackStore(host).put(`n:${nzb("Riley Reid PART 4 MegaPACK")}`, rileyPack(4), T - 1000, { title: "Riley Reid PART 4 MegaPACK", nzbRef: nzb("Riley Reid PART 4 MegaPACK") });
    const steps = await runJob(host, allure, T);
    assert.equal(steps.length, 1);
    assert.match(host.logs.at(-1)!, /inside a pack/);
    assert.equal(of("release_files").length, 0);
  });

  it("lets a second job for the same Play wait while the first lists", async () => {
    const { host, of } = setup(options());
    // The first call is held at its first listing, while the second comes.
    const sources = host.sources!;
    let listing!: () => void;
    const listed = new Promise<void>((done) => (listing = done));
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    host.sources = {
      resolve: async (q) => {
        if (q.kind === "release_files" && of("release_files").length === 0) {
          listing();
          await held;
        }
        return sources.resolve(q);
      },
    };
    const first = prepare(host, { item: allure }, T);
    await listed;
    const waiting = await prepare(host, { item: allure }, T + 1000);
    release();
    await first;
    assert.equal(waiting.done, false);
    assert.match(waiting.progress, /Another call/);
    assert.equal(of("release_files").length, 2, "nothing listed twice");
  });

  it("does not search again for a repeat job just after one ended", async () => {
    const { host, calls } = setup(options());
    await runJob(host, allure, T);
    const before = calls.length;
    const repeat = await prepare(host, { item: allure }, T + 30_000);
    assert.equal(repeat.done, true);
    assert.match(repeat.progress, /: (\d+ Releases? found|nothing to play yet(?:\. A Play an hour or more from now searches again)?)\.$/);
    assert.match(host.logs.at(-1)!, /Searched just now\./);
    assert.equal(calls.length, before);
  });

  it("starts again a run no call has touched for 10 minutes", async () => {
    const { host, of } = setup(options());
    await prepare(host, { item: allure }, T);
    assert.ok(await new PackRunStore(host).active(allure.id, T + 1000));
    assert.ok(!(await new PackRunStore(host).active(allure.id, T + PACK_RUN_STALE_MS)));
    const steps = await runJob(host, allure, T + PACK_RUN_STALE_MS);
    assert.equal(steps.at(-1)!.done, true);
    // The fresh run matched the two parts listed before for free, then listed parts 3 and 4.
    assert.equal(of("release_files").length, 4);
  });
});

describe("the order packs are listed in", () => {
  const lead = (title: string, extra: Partial<PackLead["candidate"]> = {}): PackLead => ({ candidate: { title, nzbRef: `n/${title}`, ...extra } });
  it("curated first, then videos before RAR sets, debrid before Usenet, a series part by part, then the largest", () => {
    const order = orderLeads([
      lead("Riley.Reid.Part1.Pack.XXX-U4A", { size: 300e9 }),
      lead("Riley Reid OnlyFans SiteRip", { size: 50e9 }),
      lead("Riley.Reid.The.Iconic.Collection", { size: 90e9 }),
      lead("Riley Reid PART 2 MegaPACK", { size: 100e9 }),
      lead("Riley Reid PART 1 MegaPACK", { size: 200e9 }),
      lead("Riley Reid Mega Pack 1080p", { infoHash: "a".repeat(40), cached: true, nzbRef: undefined }),
      lead("Riley Reid Mega Pack", { infoHash: "b".repeat(40), cached: true, indexer: "TPB 4K Porn", nzbRef: undefined }),
    ]).map((l) => l.candidate.title);
    assert.deepEqual(order, [
      "Riley Reid Mega Pack",
      "Riley Reid Mega Pack 1080p",
      "Riley Reid PART 1 MegaPACK",
      "Riley Reid PART 2 MegaPACK",
      "Riley.Reid.The.Iconic.Collection",
      "Riley Reid OnlyFans SiteRip",
      "Riley.Reid.Part1.Pack.XXX-U4A",
    ]);
  });
  it("knows a scene group's RAR set and a series part", () => {
    assert.ok(likelyArchived("Riley.Reid.Part1.Pack.XXX-U4A"));
    assert.ok(!likelyArchived("Riley Reid PART 4 MegaPACK"));
    assert.ok(!likelyArchived("Riley.Reid.The.Iconic.Collection"));
    assert.deepEqual(packPart("Riley Reid PART 4 MegaPACK"), { series: "rileyreidmegapack", part: 4 });
    assert.equal(packPart("Riley Reid OnlyFans SiteRip"), null);
  });
});

describe("pack searches start with the featured performer", () => {
  it("searches Riley Reid's packs, not her male co-star's, when he is listed first", () => {
    const facts = { performers: ["Stunt Cock", "Riley Reid"], featured: ["Riley Reid"], studio: "Manojob", date: "2011-08-19", title: "The Riley Reid Show" } as Parameters<typeof packQueries>[0];
    assert.deepEqual(packQueries(facts), ["Riley Reid megapack", "Riley Reid pack", "Manojob siterip", "Stunt Cock megapack", "Stunt Cock pack", "Manojob megapack"]);
  });
  it("searches every performer: the main one, the Studio, the other women, then the men", () => {
    const facts = { performers: ["Mark Wood", "Zoey Holloway", "Riley Reid"], featured: ["Zoey Holloway", "Riley Reid"], studio: "Couples Seeking Teens", date: "2012-05-14", title: "Couples Seeking Teens #09 Scene 3" } as Parameters<typeof packQueries>[0];
    assert.deepEqual(packQueries(facts), [
      "Zoey Holloway megapack", "Zoey Holloway pack", "CouplesSeekingTeens siterip",
      "Riley Reid megapack", "Riley Reid pack",
      "Mark Wood megapack", "Mark Wood pack", "CouplesSeekingTeens megapack",
    ]);
  });
});

describe("pack searches made with the Scene's own", () => {
  const scene = { performers: ["Mark Wood", "Riley Reid"], featured: ["Riley Reid"], studio: "Couples Seeking Teens", date: "2012-05-14", title: "Couples Seeking Teens 9 Scene 3" } as Parameters<typeof packQueries>[0];

  it("are not made again: their packs are taken as found, and the next wave starts after them", async () => {
    const { host, calls } = setup({ search: () => [] });
    const answered = new Map<string, unknown>([["Riley Reid megapack", { candidates: [packResult("Riley Reid PART 1 MegaPACK", { nzbRef: "https://nzb/p1", size: 9 })] }]]);
    const { found, state } = await startPackSearch(host, scene, new Set(), T, null, answered);
    assert.equal(found, null);
    assert.deepEqual(state.leads.map((l) => l.candidate.title), ["Riley Reid PART 1 MegaPACK"]);
    assert.equal(calls.filter((c) => c.kind === "indexer_search").length, 0, "the pack to list comes before more searches");
    assert.deepEqual(state.queries, packQueries(scene).slice(1));
  });

  // Live 2026-12-01: the `gloryholeswallow megapack` search answered 14 XXXClub torrents carrying
  // only `torrentRef` (no info hash, no magnet); `releaseKey` was "" for them, so they were dropped
  // before counting: the Play said "33 found … 0 without a link" with 14 more packs found.
  it("keep a torrent found by its descriptor alone to list, counted as such", async () => {
    const { host } = setup({ search: () => [] });
    const answered = new Map<string, unknown>([["Riley Reid megapack", { candidates: [packResult("MegaPACK - Riley Reid 41 videos 2012", { torrentRef: "r1:0123456789abcdef", size: 9e10 })] }]]);
    const { state } = await startPackSearch(host, scene, new Set(), T, null, answered);
    assert.equal(state.stats.seen, 1, "the torrent is a pack found");
    assert.equal(state.stats.unchecked, 1, "whose debrid cache is asked when it is listed");
    assert.deepEqual(state.leads.map((l) => l.candidate.title), ["MegaPACK - Riley Reid 41 videos 2012"]);
  });

  it("count a pack with no link once, however many searches find it", async () => {
    // One search answered with the Scene's own, another made after it: two looks at the packs found.
    const linkless = () => packResult("Riley Reid PART 2 MegaPACK", { size: 9 });
    const { host } = setup({ search: (q) => (q === "Riley Reid pack" ? [linkless()] : []) });
    const answered = new Map<string, unknown>([["Riley Reid megapack", { candidates: [linkless()] }]]);
    const { state } = await startPackSearch(host, scene, new Set(), T, null, answered);
    assert.equal(state.stats.seen, 1);
    assert.equal(state.stats.noLink, 1);
  });

  it("are made a wave at a time", async () => {
    const { host, calls } = setup({ search: () => [] });
    const { found, state } = await startPackSearch(host, scene, new Set(), T, null);
    assert.equal(found, null);
    assert.equal(state.searches, packQueries(scene).length);
    assert.deepEqual(calls.filter((c) => c.kind === "indexer_search").map((c) => c.query), packQueries(scene));
  });

});

// ---- The 2026-11-22 end-to-end run: 8 of 20 Plays found packs but no file -------------------------

interface Run22Fixture {
  packs: Record<string, { note: string; files: [number, string, number][] }>;
  scenes: Record<string, SceneFacts>;
}
const run22 = (await json("packs-2026-11-22.json")) as Run22Fixture;
const pack22 = (name: string): ReleaseFile[] => run22.packs[name]!.files.map(([index, path, size]) => ({ index, path, size }));
const scene22 = (id: string) => {
  const found = run22.scenes[id];
  if (!found) throw new Error(`no Scene ${id}`);
  return found;
};
const meanBitches = () => [1, 2, 3, 4].flatMap((n) => pack22(`meanbitches-${n}`));

describe("the Scenes the 2026-11-22 run did not find inside packs", () => {
  it("are not in the packs that were looked inside: Riley Reid's three", () => {
    const hers = riley.packs.flatMap(listOf);
    for (const title of ["Tight Babe Spreading It", "Anything for Step-Daddy Part 2"]) {
      assert.equal(matchFile(scene(title), hers), null, title);
    }
    assert.ok(!hers.some((f) => /spreading it|step-?daddy part 2|cherry ?spot/i.test(f.path)), "by hand too: no such file in her ten packs");
    // `Riley Reid POV Slave Orders 2`: the Mean Bitches site rip's parts listed (a to n) stop before r.
    const slaveOrders = scene22("a699b61c-b6d9-400b-ae3a-477774130722");
    assert.equal(matchFile(slaveOrders, meanBitches()), null);
    assert.ok(!meanBitches().some((f) => /riley/i.test(f.path)));
  });

  it("finds a site rip's squashed names: performer, then the title run together", () => {
    const slaveOrders = scene22("a699b61c-b6d9-400b-ae3a-477774130722");
    // Riley Reid's file as the site rip names every other performer's.
    assert.ok(squashedNameMatches(slaveOrders, "rileyreid_slaveorders2.mp4"));
    const withHers = [...meanBitches(), { index: 999, path: "rileyreid_slaveorders2.mp4", size: 1 }];
    assert.equal(matchFile(slaveOrders, withHers)?.path, "rileyreid_slaveorders2.mp4");
    assert.ok(!squashedNameMatches(slaveOrders, "rileyreid_slaveorders.mp4"), "Slave Orders 1 is not 2");
    assert.ok(!squashedNameMatches(slaveOrders, "rileyreid_slaveorders3.mp4"));
    assert.equal(base(matchFile(scene22("055a2b91-987e-48b3-8102-168c9c2570c2"), meanBitches())), "nadiawhite_slaveorders3.mp4");
    assert.equal(base(matchFile(scene22("9ee0357e-1ef2-4947-90bd-4b6ee6930757"), meanBitches())), "annaclaireclouds_slaveorders1.mp4");
    assert.equal(base(matchFile(scene22("847705b1-0231-4ecb-828b-c7a9728e5213"), meanBitches())), "katdior_facesitting.mp4");
  });

  it("never takes a squashed name whose number or performer is not the Scene's", () => {
    // StashDB's `Jessica Ryan POV Slave Orders` has no number; the rip's `jessicaryan_slaveorders2` may be another.
    assert.equal(matchFile(scene22("dbe42981-f270-4c0a-8925-fb26a09b8505"), meanBitches()), null);
    // `Crystal Lopez POV Slave Orders 2` is not Crystal Rush's; `Alexa Nova POV Slave Orders` is not `alexanova_slaveorders2`.
    assert.equal(matchFile(scene22("48c070e4-7c3d-417e-a49a-6b0e00a25e58"), meanBitches()), null);
    assert.equal(matchFile(scene22("dca2ec51-6968-424a-9507-ff94e6ba6556"), meanBitches()), null);
  });

  it("reads a part written as a word: Part Four is not the file's 2", () => {
    const pack = pack22("jenna-sativa");
    const four = scene22("daa19bb9-350b-4346-bb7a-c7451f01cbb3");
    assert.match(base(matchFile(four, pack))!, /Pretty Little Bitches 4 \(2015\)/);
    assert.match(base(matchFile(scene22("8c08c19c-5112-4ae9-85b9-02b5de72cfdb"), pack))!, /Pretty Little Bitches 2 \(2015\)/);
    assert.equal(matchFile(four, pack.filter((f) => !/Bitches 4/.test(f.path))), null, "Part Four never gets Part 2's file");
    // A file writing its part as a word too, beside a number of its own (a year, a list index).
    const friends: SceneFacts = { title: "More Than Friends: Part One", studio: "Web Young", date: "2015-10-02", performers: ["Kenna James", "Abella Danger"] };
    const two = { ...friends, title: "More Than Friends: Part Two", date: "2015-10-16" };
    const rip = [
      { index: 0, path: "[15]GirlsWay.More Than Friends - Part One.2015-10-02.mp4", size: 2 },
      { index: 1, path: "[15]GirlsWay.More Than Friends - Part Two.2015-10-16.mp4", size: 1 },
      { index: 2, path: "wkd_more_than_friends_scene_4_1080p_6000.mp4", size: 3 },
    ];
    assert.equal(matchFile(friends, rip)?.index, 0);
    assert.equal(matchFile(two, rip)?.index, 1);
    assert.equal(matchFile(two, rip.slice(2)), null, "a part is not the DVD's scene 4");
    // A part as a word agreeing is no DVD-to-web match a year off: another series' Part One is not this one's.
    const hubby: SceneFacts = { title: "Don't Tell Hubby: Part One", studio: "Girlsway", date: "2016-05-09", performers: ["August Ames", "Abella Danger"] };
    assert.equal(matchFile(hubby, [{ index: 0, path: "[15]GirlsWay.Don't Tell Daddy - Part One.2015-12-25.mp4", size: 1 }]), null);
    const story: SceneFacts = { title: "A Girlsway Girl Story: Part One", studio: "Girlsway", date: "2016-04-18", performers: ["Jenna Sativa", "April O'Neil"] };
    assert.equal(matchFile(story, [{ index: 0, path: "2016.06.03.GirlsWay.Missing - Part One.mp4", size: 1 }]), null);
  });

  it("cannot find a file whose name Ether cut to its last word", () => {
    // Ether 0.3.17 reads an unquoted NZB subject's name as its last word (`NameFromSubject`'s
    // bare-name fallback): `[GothCharlotte] - 2021 - CS001 - … [Anal, DP, Facial].mp4` lists as
    // `Facial].mp4`. CS002–CS004 kept their names and are found by their code; CS001 is not.
    const sartre = pack22("charlotte-sartre");
    for (const id of ["19b6249e-be2d-4f6e-8fbd-77e6f391c51a", "7b4a2e31-b2d8-4ed1-8a02-8004c0141674", "b507999d-2829-46e7-b052-96625037929d"]) {
      const code = scene22(id).code!;
      assert.match(base(matchFile(scene22(id), sartre))!, new RegExp(` ${code} `), code);
    }
    assert.equal(matchFile(scene22("957228db-59bf-40ea-9adf-34f91015ca67"), sartre), null);
    assert.ok(sartre.filter((f) => /^\[?[A-Za-z]+\]\.mp4$/.test(f.path)).length > 60, "most of the pack's names are lost");
    // `Study My Squirt` may be one of the `Squirt.mp4`s, but one word cannot say which.
    assert.equal(matchFile(scene22("00322ccd-e9de-4e48-8373-3a10711acf95"), pack22("anna-claire-clouds")), null);
  });

  it("does not guess among a site rip's files named only by model: Alyssa R's `im_alyssa_r4vid1`", () => {
    assert.equal(matchFile(scene22("994bbc65-be92-4fd6-9a23-b3666b729e6a"), pack22("abby-winters-alyssa")), null);
    // Nor Scarlet Red's Amateur Allure Scene in her pack of DVD scenes.
    assert.equal(matchFile(scene22("3104b6b7-c035-4ac3-81d2-5af2728fb56e"), pack22("scarlet-red")), null);
  });
});

describe("a prepare job's time looking inside packs", () => {
  const nzb = (name: string) => `https://indexer.example/getnzb/${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;

  /** Call the job again `step` ms after each call, until it is done. */
  async function runEvery(host: MemoryHost, step: number) {
    const steps: PrepareStep[] = [];
    for (let now = T; steps.length < 40 && !steps.at(-1)?.done; now += step) steps.push(await prepare(host, { item }, now));
    return steps;
  }

  it(`starts no new listing once the job has run ${PACK_WINDOW_MS / 1000} s, and says so`, async () => {
    const titles = Array.from({ length: 10 }, (_, i) => `Kate Kennedy Mega Pack ${String.fromCharCode(65 + i)}`);
    const { host, of } = setup({
      search: packsOnly(titles.map((t) => packResult(t, { nzbRef: nzb(t) }))),
      nzbFiles: Object.fromEntries(titles.map((t) => [nzb(t), files.unrelated])),
    });
    // A call every 10 s: the Scene's own searches, then two listings a call until the window closes.
    const steps = await runEvery(host, 10_000);
    const last = steps.at(-1)!;
    assert.equal(last.done, true);
    const listed = of("release_files").length;
    assert.ok(listed > 0 && listed < 10, `listed ${listed}`);
    // The searches' call, then the window's own calls (it opens when the searches end), then the last.
    assert.ok(steps.length <= PACK_WINDOW_MS / 10_000 + 2, `${steps.length} calls`);
    assert.match(host.logs.at(-1)!, new RegExp(`No matching release.* Stopped looking after ${PACK_WINDOW_MS / 1000} s with ${10 - listed} packs not listed\\.`));
    assert.equal(await new PackRunStore(host).get(item.id), null);
  });

  it(`gives the packs their own ${PACK_WINDOW_MS / 1000} s, however long the Scene's own searches took`, async () => {
    // Live 2026-11-30: a GermanGooGirls SiteRip NZB was found 21 s into the job, and no listing fit in what was left.
    const pack = packResult("Analized.SiteRip.PART.01.MegaPACK", { nzbRef: NZB, indexerId: "7" });
    const { host, of } = setup({ search: packsOnly([pack]), nzbFiles: { [NZB]: files.nzb } });
    // Each call's clock runs 3 s a reading, so a call takes one slow step: the Scene's own
    // searches at T and T + 15 s, the packs from T + 30 s.
    const steps: PrepareStep[] = [];
    for (let now = T; steps.length < 40 && !steps.at(-1)?.done; now += 15_000) {
      let t = 0;
      steps.push(await prepare(host, { item }, now, () => (t += 3000)));
    }
    assert.ok(steps.length >= 3, `${steps.length} calls`);
    assert.equal(of("release_files").length, 1, "the pack is listed");
    assert.match(host.logs.at(-1)!, /Found 1 matching release \(one inside a pack\)/);
    const answer = (await resolve(host, { item }, T + steps.length * 15_000)) as { sources: Source[] };
    assert.equal(answer.sources[0]!.release.nzbRef, NZB);
  });

  it("ends with how long the job ran, from when, and how long each wave of searches took, found or not", async () => {
    // Live 2026-11-30: a Play's last line said nothing of its time, so its 64 s had to be pieced together.
    const { host } = setup({ search: () => [] });
    const steps: PrepareStep[] = [];
    for (let now = T; steps.length < 40 && !steps.at(-1)?.done; now += 15_000) {
      let t = 0;
      steps.push(await prepare(host, { item }, now, () => (t += 3000)));
    }
    const last = host.logs.at(-1)!;
    assert.match(last, /No matching release/);
    assert.match(last, / Each round of searches took [\d.]+ s(, [\d.]+ s)*\./);
    const ran = (steps.length - 1) * 15;
    assert.match(last, new RegExp(` Ran ${ran} s from ${new Date(T).toISOString().slice(11, 19)}Z\\.`));
  });

  it("lists no more parts of a series once one part held only archives", async () => {
    const titles = [1, 2, 3, 4].map((n) => `Kate Kennedy SiteRip Part ${n}`);
    const rars = Array.from({ length: 30 }, (_, i) => ({ index: i, path: `kk.siterip.part${String(i + 1).padStart(2, "0")}.rar`, size: 1e9 }));
    const { host, of } = setup({
      search: packsOnly(titles.map((t) => packResult(t, { nzbRef: nzb(t) }))),
      nzbFiles: Object.fromEntries(titles.map((t) => [nzb(t), rars])),
    });
    const steps = await runJob(host, item, T);
    assert.equal(of("release_files").length, 1);
    assert.match(host.logs.at(-1)!, /1 of at most 16 listed \(0 videos, 30 archive parts\)\. 3 parts of a series not listed: another part held only archives\./);
  });

  it("says when the packs found were listed before and looked inside", async () => {
    const { host, of } = setup({
      search: packsOnly([packResult("Kate Kennedy Collection", { infoHash: OTHER })]),
      cached: [OTHER],
      torrentFiles: { [OTHER]: files.unrelated },
    });
    await new PackStore(host).put(`h:${OTHER}`, files.unrelated, T - 1000, { infoHash: OTHER });
    const steps = await runJob(host, item, T);
    assert.equal(of("release_files").length, 0);
    assert.match(host.logs.at(-1)!, /Packs: 1 found, 1 could play now \(0 not cached, 0 without a link\), 1 listed before and looked inside, 0 of at most 16 listed\./);
  });
});

describe("reading the TPB addon's MegaPacks", () => {
  // A second curated pack, named after the Scene's Studio, whose video list holds the Scene too
  // (the same video as Kate Kennedy's pack, so both point at one stream).
  const catalogue = { metas: [...tpbCatalogue.metas, { id: "mp-analized", name: "Analized Mega Pack" }] };
  const answer = (url: string) =>
    url.endsWith("/catalog/Porn/megapacks_all.json") ? catalogue
    : url.endsWith("/meta/Porn/mp-kate-kennedy.json") || url.endsWith("/meta/Porn/mp-analized.json") ? tpbMeta
    : url.endsWith("/stream/Porn/mp-kate-kennedy:1:1.json") ? tpbStream
    : null;

  /** A host answering as the addon, with or without `fetchMany` (Ether v0.3.18), counting host calls. */
  function addonHost(many: boolean, failing = "") {
    const host = new MemoryHost();
    const calls: string[] = [];
    const one = (r: HostFetchRequest) => {
      if (failing && r.url.includes(failing)) throw new Error('__ETHER_FAULT__{"code":"timeout","message":"host call timed out"}');
      const body = answer(r.url);
      return body ? { status: 200, headers: {}, body: JSON.stringify(body) } : { status: 404, headers: {}, body: "" };
    };
    const http = {
      fetch: (r: HostFetchRequest) => {
        calls.push("fetch");
        return one(r);
      },
    } as HttpService;
    if (many) {
      http.fetchMany = (rs) => {
        calls.push(`fetchMany×${rs.length}`);
        return rs.map((r): HostFetchManyResult => {
          try {
            return one(r);
          } catch {
            return { error: { code: "timeout", message: "host call timed out" } };
          }
        });
      };
    }
    (host as unknown as { http: HttpService }).http = http;
    return { host, calls };
  }

  it("reads both packs' video lists in one host call and both streams in another", async () => {
    const many = addonHost(true);
    const a = await tpbPackLeads(many.host, "https://tpb.example", facts, T);
    assert.deepEqual(a.map((l) => l.candidate.title), ["Kate Kennedy Mega Pack", "Analized Mega Pack"]);
    // The catalogue, then per pack its list and its video's stream: 3 round trips.
    assert.deepEqual(many.calls, ["fetch", "fetchMany×2", "fetchMany×2"]);
  });

  it("still takes the pack the addon answered for when another pack's list fails", async () => {
    const many = addonHost(true, "mp-analized");
    const a = await tpbPackLeads(many.host, "https://tpb.example", facts, T);
    assert.deepEqual(a.map((l) => l.candidate.title), ["Kate Kennedy Mega Pack"]);
    assert.deepEqual(many.calls, ["fetch", "fetchMany×2", "fetch"]);
  });
});

describe("a file named for another performer (live 2026-11-22)", () => {
  it("is refused for a Scene whose title names its own performer, and the right files still match", async () => {
    const { matchFile } = await import("../src/playback/pack-rule.ts");
    const facts = { title: "Riley Reid POV Slave Orders 2", date: "2014-12-05", studio: "Mean Bitches", studioAliases: ["Mean Bitches"], performers: ["Riley Reid"], code: null } as never;
    assert.equal(matchFile(facts, [{ index: 6, path: "Charlie Valentine Slave Orders v2 4k.mp4", size: 1 }]), null);
    assert.equal(matchFile(facts, [{ index: 2, path: "rileyreid_slaveorders2.mp4", size: 1 }])?.index, 2);
    const vitamins = { title: "Riley Reid - Switching Step-Daddy's Vitamins", date: "2015-08-15", studio: "Primal's Taboo Family Relations", performers: ["Riley Reid"], code: null } as never;
    assert.equal(matchFile(vitamins, [{ index: 0, path: "2015.clips4sale.PrimalFetish.Switching Daddy's Vitamins.mp4", size: 1 }])?.index, 0, "a date and a site are not a name");
  });
});

describe("a file with no date and no year (live 2026-12-06)", () => {
  // `Four Naughty Schoolgirls` took `JamieYoung - Sweet And Naughty SchoolGirls.mp4` from a Performer's Pack:
  // two of the title's three telling words, and half the file's own words, with nothing else to go on.
  const facts = { title: "Four Naughty Schoolgirls", date: "2026-08-15", studio: "PornCornVR", performers: ["Lola Myluv", "Marilyn Sugar", "Lady Dee", "Victoria Pure"], code: null } as never;

  it("is the Scene's only with the whole title", () => {
    assert.equal(matchFile(facts, [{ index: 0, path: "JamieYoung - Sweet And Naughty SchoolGirls.mp4", size: 1 }]), null);
    assert.equal(matchFile(facts, [{ index: 3, path: "Sweet Naughty Schoolgirls.mp4", size: 1 }]), null);
    assert.equal(matchFile(facts, [{ index: 4, path: "4 Naughty Schoolgirls.mp4", size: 1 }])?.index, 4, "a number word as its number");
    assert.equal(matchFile(facts, [{ index: 1, path: "Marilyn Sugar - Four Naughty Schoolgirls.mp4", size: 1 }])?.index, 1);
    assert.equal(matchFile(facts, [{ index: 2, path: "VRPorn - Four Naughty Schoolgirls.mp4", size: 1 }])?.index, 2, "another Studio's name before the whole title");
  });

  it("may carry words of its own after the whole title: a DVD's longer title, its part as a number", () => {
    const muffin = { title: "Eat My Muffin: Part Two", date: "2014-11-08", studio: "Mommy's Girl", performers: ["Bailey Bae", "Tanya Tate", "Scarlet Red"], code: null } as never;
    const files = [
      { index: 15, path: "Eat My Muffin and Other Stories sc 1.mp4", size: 1 },
      { index: 16, path: "Eat My Muffin and Other Stories sc 2.mp4", size: 1 },
    ];
    assert.equal(matchFile(muffin, files)?.index, 16);
  });

  it("with a year needs only half: a DVD rip names its distributor", () => {
    const teach = { title: "Teach Me 2 - Scene 4", date: "2011-12-23", studio: "Club 59", performers: ["Riley Reid"], code: null } as never;
    assert.equal(matchFile(teach, [{ index: 5, path: "2011.ElegantAngel.Teach Me 2.mp4", size: 1 }])?.index, 5);
  });
});
