// Pack file lists kept for good in durable blobs (`PackStore`, spec "Durable Pack store", ticket
// pack-favourites-match 01): every Pack listed, by a Play or by "Packs of Favourites", goes to a
// durable blob of its own and the Pack index points to it, so a Pack listed once is never listed
// again, whatever Ether's cache sweep drops. Packs used longest ago go only near the quota.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { ReleaseFile } from "../src/host.ts";
import { packFavouritesStep } from "../src/playback/pack-favourites.ts";
import { PackIndex } from "../src/playback/pack-index.ts";
import { isVideoFile } from "../src/playback/pack-rule.ts";
import { PackStore } from "../src/playback/pack-store.ts";
import { releaseKey } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { blobRef } from "../src/stash/images.ts";
import type { StashDB, StashScene } from "../src/stashdb/client.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { MemoryHost, type FakeSourcesOptions } from "../src/testing/memory-host.ts";

const json = async (path: string) => JSON.parse(await readFile(new URL(`./fixtures/${path}`, import.meta.url), "utf8"));
const files = (await json("packs-2026-11-21.json")) as Record<"torrent" | "nzb", ReleaseFile[]>;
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
const item = sceneToItem(sceneLike("b1000000-0000-4000-8000-000000000001", "Come Over And Open My Ass", "2020-04-02"), false);
const second = sceneToItem(sceneLike("b2000000-0000-4000-8000-000000000002", "All Natural Anal Loving Whore", "2021-04-12"), false);

const PACK = "1111111111111111111111111111111111111111";
const NZB = "https://indexer.example/getnzb/kate-kennedy-pack";
const T = 1_800_000_000_000;
const DAY = 86_400_000;
const torrentPack = { title: "Kate Kennedy Mega Pack", infoHash: PACK, seeders: 5, indexer: "x" };
const nzbPack = { title: "Kate Kennedy Mega Pack 1080p", nzbRef: NZB, indexerId: "7", seeders: 5, indexer: "x" };

function setup(options: Omit<FakeSourcesOptions, "calls"> = {}) {
  const calls: Array<Record<string, unknown>> = [];
  const host = new MemoryHost({ sources: { ...options, calls } });
  const of = (kind: string) => calls.filter((c) => c.kind === kind);
  // The Scene index keeps blobs too.
  const packs = new Set<string>();
  const { put, delete: drop } = host.cache;
  host.cache.put = async (...asked: Parameters<typeof put>) => {
    const kept = await put(...asked);
    if (asked[1] === "pack.json") packs.add(blobRef(kept)!);
    return kept;
  };
  host.cache.delete = (ref) => {
    packs.delete(ref);
    return drop(ref);
  };
  return { host, of, packs };
}
const packsOnly = (packs: Array<Record<string, unknown>>) => (query: string) => (query === "Kate Kennedy pack" ? packs : []);

describe("the durable Pack store", () => {
  it("lets a later Play of another Scene read a Pack a Play listed, after Ether's cache sweep, without listing it", async () => {
    const { host, of, packs } = setup({ search: packsOnly([torrentPack]), cached: [PACK], torrentFiles: { [PACK]: files.torrent } });
    await prepare(host, { item }, T);
    assert.equal(of("release_files").length, 1);
    // A write that reached the host without `{durable: true}` would be swept here.
    host.evictCache();
    await prepare(host, { item: second }, T + 1000);
    assert.equal(of("release_files").length, 1, "not listed again");
    assert.equal((await new ReleaseStore(host).get(second.id))!.releases[0]!.fileIndex, 1);
    assert.equal(packs.size, 1);
  });

  it("lets a Play read a Pack the favourites' job listed, without listing it", async () => {
    const { host, of } = setup({ search: (q) => (q === "Kate Kennedy megapack" ? [nzbPack] : []), nzbFiles: { [NZB]: files.nzb } });
    await host.kv.put("favourites/viewer-1", JSON.stringify({ studio: [], performer: ["p1"] }));
    const db = { names: async (kind: string) => (kind === "performer" ? ["Kate Kennedy"] : []) } as unknown as StashDB;
    let body: { continuation?: unknown } = {};
    let now = T;
    for (let i = 0; i < 20; i++) {
      const step = await packFavouritesStep(host, now, db, body);
      if (step.done) break;
      body = { continuation: step.continuation };
      now += step.continueInMs ?? 1000;
    }
    assert.equal(of("release_files").length, 1, "the job listed the Pack");
    host.evictCache();
    await prepare(host, { item }, now + 1000);
    assert.equal(of("release_files").length, 1, "the Play did not list it again");
    assert.equal((await new ReleaseStore(host).get(item.id))!.releases[0]!.nzbRef, NZB);
  });

  it("keeps a Pack bigger than one kv key: a 1,500-file SiteRip", async () => {
    const host = new MemoryHost();
    const big: ReleaseFile[] = Array.from({ length: 1500 }, (_, i) => ({ index: i, path: `WowGirls.SiteRip.PART.53/WowGirls.${String(19 + (i % 6)).padStart(2, "0")}.01.${String((i % 28) + 1).padStart(2, "0")}.A.Long.Title.For.Scene.Number.${i}.1080p.mp4`, size: 1e9 + i }));
    const key = releaseKey({ nzbRef: NZB });
    await new PackStore(host).put(key, big, T, { title: "WowGirls.SiteRip.PART.53.MegaPACK", nzbRef: NZB });
    assert.ok(JSON.stringify(big).length > 128 * 1024, "past one kv key");
    assert.deepEqual(await new PackStore(host).get(key), big);
    assert.equal((await new PackIndex(host).get(key))?.n, 1500);
  });

  it("keeps a Pack whose torrent left the debrid cache", async () => {
    const options = { search: packsOnly([torrentPack]), torrentFiles: { [PACK]: files.torrent } };
    const { host, packs } = setup({ ...options, cached: [PACK] });
    await prepare(host, { item }, T);
    // The debrid service no longer holds it when the second Scene is prepared, days later.
    (host as unknown as { sources: unknown }).sources = setup({ ...options, cached: [] }).host.sources;
    await prepare(host, { item: second }, T + 3 * DAY);
    assert.deepEqual(await new PackStore(host).get(releaseKey(torrentPack)), files.torrent.filter(isVideoFile), "still kept, whole");
    assert.equal(packs.size, 1);
  });

  it("keeps a Pack whose file Ether reports failed", async () => {
    const { host, of } = setup({ search: packsOnly([nzbPack]), nzbFiles: { [NZB]: files.nzb } });
    await prepare(host, { item }, T);
    const failed = { item, client: { exclude: [`kind:${NZB}`] } };
    await prepare(host, failed, T + 1000);
    assert.ok(await new PackStore(host).get(releaseKey(nzbPack)), "still kept");
    await prepare(host, { item: second }, T + 2000);
    assert.equal(of("release_files").length, 1);
  });

  it("keeps the days of a Pack Ether refuses to keep, and a favourite's later pass does not list it again", async () => {
    const { host, of } = setup({ search: (q) => (q === "Kate Kennedy megapack" ? [nzbPack] : []), nzbFiles: { [NZB]: files.nzb } });
    await host.kv.put("favourites/viewer-1", JSON.stringify({ studio: [], performer: ["p1"] }));
    // Ether refuses durable blobs (no permission, say).
    host.cache.put = async () => {
      throw new Error("plugins: durable storage not permitted");
    };
    const db = { names: async (kind: string) => (kind === "performer" ? ["Kate Kennedy"] : []) } as unknown as StashDB;
    const pass = async (from: number) => {
      let body: { continuation?: unknown } = {};
      let now = from;
      for (let i = 0; i < 20; i++) {
        const step = await packFavouritesStep(host, now, db, body);
        if (step.done) break;
        body = { continuation: step.continuation };
        now += step.continueInMs ?? 1000;
      }
    };
    await pass(T);
    assert.equal(of("release_files").length, 1);
    // Its days stay in the Pack index, for a Play's order of packs to list.
    const span = await new PackIndex(host).get(releaseKey(nzbPack));
    assert.ok(span && span.lo !== undefined && span.b === undefined);
    await pass(T + 8 * DAY);
    assert.equal(of("release_files").length, 1, "not listed again");
  });

  it("deletes the blob of a Pack whose index entry makes room for another Pack being marked used", async () => {
    const host = new MemoryHost();
    // Two Packs in one Pack index key (`pack-index/<hex>`, by an FNV-1a hash of the key).
    const bucketOf = (key: string) => {
      let h = 0x811c9dc5;
      for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193) >>> 0;
      return `pack-index/${(h % 16).toString(16)}`;
    };
    const a = { title: "Pack A", infoHash: "a".repeat(40) };
    const hashes = Array.from({ length: 64 }, (_, i) => i.toString(16).padStart(40, "b"));
    const b = { title: "", infoHash: hashes.find((h) => bucketOf(releaseKey({ infoHash: h })) === bucketOf(releaseKey(a)))! };
    const list = [{ index: 0, path: "Scene.mp4", size: 1 }];
    const store = new PackStore(host);
    const spanA = await store.put(releaseKey(a), list, T, a);
    // An entry with no mark of use: marking it used grows it.
    await new PackIndex(host).put(releaseKey(a), { ...spanA, u: undefined });
    // b's title fills the key to within a few bytes of its limit.
    const { PACK_INDEX_BUCKET_BYTES } = await import("../src/playback/pack-index.ts");
    await store.put(releaseKey(b), list, T + 1, { ...b, title: "x" });
    const size = (await host.kv.get(bucketOf(releaseKey(a))))!.length;
    await store.put(releaseKey(b), list, T + 1, { ...b, title: "x".repeat(1 + PACK_INDEX_BUCKET_BYTES - 5 - size) });
    assert.ok((await host.kv.get(bucketOf(releaseKey(a))))!.length <= PACK_INDEX_BUCKET_BYTES);
    await new PackStore(host).get(releaseKey(a), T + 2 * DAY);
    assert.equal(await new PackIndex(host).get(releaseKey(b)), null, "b's entry made room");
    assert.equal((await host.cache.usage({ durable: true })).files, (await new PackIndex(host).all()).length, "every blob has its index entry");
  });

  it("deletes the Packs used longest ago near the quota, and their Pack index entries", async () => {
    const host = new MemoryHost();
    host.durableQuotaFiles = 10;
    const store = new PackStore(host);
    const key = (i: number) => releaseKey({ infoHash: String(i).padStart(40, "a") });
    const put = (i: number, at: number) => store.put(key(i), [{ index: 0, path: `Pack.${i}.Scene.mp4`, size: 1 }], at, { title: `Pack ${i}`, infoHash: String(i).padStart(40, "a") });
    for (let i = 0; i < 9; i++) await put(i, T + i * DAY);
    // Pack 0, listed first, is used again since: Pack 1 is now the one used longest ago.
    assert.ok(await new PackStore(host).get(key(0), T + 20 * DAY));
    for (let i = 9; i < 12; i++) await put(i, T + 30 * DAY + i * DAY);
    const usage = await host.cache.usage({ durable: true });
    assert.ok(usage.files <= 9, `${usage.files} blobs`);
    const fresh = new PackStore(host);
    const index = new PackIndex(host);
    assert.ok(await fresh.get(key(0)), "used recently, kept");
    assert.equal(await fresh.get(key(1)), null, "used longest ago, deleted");
    assert.equal(await index.get(key(1)), null, "its Pack index entry with it");
    for (let i = 9; i < 12; i++) assert.ok(await fresh.get(key(i)), `Pack ${i}`);
    assert.equal((await index.all()).length, usage.files, "every index entry has its blob");
  });
});
