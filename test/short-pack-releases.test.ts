// A Scene's Pack Release kept as a short reference (spec "Short Pack Releases", ticket
// pack-favourites-match 02): the Pack's key, the chosen file's index and the checks' verdicts;
// the Pack's name, info hash or NZB reference and indexer are read from its durable blob when the
// Release is used. So the Release store's 32 MiB fits about three times the Scenes with a Pack
// Release before any is dropped.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { KIND } from "../src/catalogue/kind.ts";
import type { ReleaseFile } from "../src/host.ts";
import { checkLength } from "../src/playback/length-check.ts";
import { PackIndex } from "../src/playback/pack-index.ts";
import { PackStore } from "../src/playback/pack-store.ts";
import { RECHECK_EVERY_MS, RECHECK_KEY, recheckStep } from "../src/playback/recheck.ts";
import { PREPARE_JOB, resolve } from "../src/playback/resolve.ts";
import { PutAside } from "../src/playback/put-aside.ts";
import { releaseKey, type Candidate } from "../src/playback/search.ts";
import { bucketOf, ReleaseStore } from "../src/playback/store.ts";
import { storedReleases } from "../src/stash/stash-scene.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const json = async (path: string) => JSON.parse(await readFile(new URL(`./fixtures/${path}`, import.meta.url), "utf8"));
const files = (await json("packs-2026-11-21.json")) as Record<"torrent" | "nzb", ReleaseFile[]>;
const realScene = ((await json("stashdb-2026-11-19/query-scenes-page.json")).data.queryScenes.scenes as StashScene[])[0]!;

const sceneLike = (id: string, title: string, date: string, duration: number): StashScene => ({
  ...realScene,
  id,
  title,
  release_date: date,
  code: null,
  duration,
  studio: { id: "s1", name: "Analized", parent: null },
  performers: [{ as: null, performer: { id: "p1", name: "Kate Kennedy", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
});
const item = sceneToItem(sceneLike("d1000000-0000-4000-8000-000000000001", "Come Over And Open My Ass", "2020-04-02", 1800), false);

const HASH = "5555555555555555555555555555555555555555";
const T = 1_800_000_000_000;
const torrentPack = { title: "Kate Kennedy Mega Pack", infoHash: HASH, seeders: 5, indexer: "x" };

/** The Scene's Releases as the Release store's kv key holds them. */
const rawReleases = async (host: MemoryHost, id: string) => (JSON.parse((await host.kv.get(bucketOf(id)))!) as Record<string, { releases: Record<string, unknown>[] }>)[id]!.releases;

/** A Play of the Scene has prepared it from a debrid-cached torrent Pack. */
async function prepared(probe?: (fileIndex: number) => number) {
  const calls: Array<Record<string, unknown>> = [];
  const host = new MemoryHost({ sources: { calls, search: (q) => (q === "Kate Kennedy pack" ? [torrentPack] : []), cached: [HASH], torrentFiles: { [HASH]: files.torrent } } });
  if (probe) (host as unknown as { media: unknown }).media = { probe: async (s: { release?: { fileIndex?: number } }) => ({ durationSec: probe(s.release?.fileIndex ?? -1), height: 1080, container: "mp4" }) };
  await prepare(host, { item }, T);
  return { host, listings: () => calls.filter((c) => c.kind === "release_files").length };
}

type Source = { release: { infoHash?: string; file?: string; fileIndex?: number } };

describe("a Pack Release stored as a short reference", () => {
  it("is played from the reference, the Pack's details read from its blob, with that file chosen", async () => {
    const { host } = await prepared();
    const [kept] = await rawReleases(host, item.id);
    assert.equal(kept!.title, undefined, "no name kept in the Scene's record");
    assert.equal(kept!.infoHash, undefined, "no info hash kept in the Scene's record");
    const answer = (await resolve(host, { item }, T + 60_000)) as { sources: Source[] };
    assert.deepEqual(
      answer.sources.map((s) => [s.release.infoHash, s.release.fileIndex, s.release.file]),
      [[HASH, 2, "Kate Kennedy Mega Pack/Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.1080p.mp4"]],
    );
  });

  it("measures about 100 bytes in the Release store", async () => {
    const { host } = await prepared();
    const [kept] = await rawReleases(host, item.id);
    const full = (await new ReleaseStore(host).get(item.id))!.releases[0]!;
    assert.ok(JSON.stringify(kept).length <= 110, `${JSON.stringify(kept).length} bytes: ${JSON.stringify(kept)}`);
    assert.ok(JSON.stringify(full).length >= 3 * JSON.stringify(kept).length, `the Release in full: ${JSON.stringify(full).length} bytes`);
  });

  it("keeps a put-aside Pack file put aside, and still offers the Pack's other file", async () => {
    const host = new MemoryHost();
    const pack = { ...torrentPack, size: 9e9 };
    await new PackStore(host).put(releaseKey(pack), files.torrent, T, pack);
    const [a, b] = [files.torrent[1]!, files.torrent[2]!].map((f): Candidate => ({ ...pack, cached: true, fileIndex: f.index, file: f.path, fileSize: f.size }));
    await new ReleaseStore(host).update(item.id, () => ({ releases: [a!, b!], checkedAt: T, putAside: PutAside.none.add(a!, "wrongLength", T) }));
    assert.ok((await rawReleases(host, item.id)).every((r) => r.title === undefined), "both kept short");
    assert.deepEqual((await storedReleases(host, item.id)).map((c) => c.fileIndex), [2]);
    // Read and written again (as a Play's hand-over does), the file stays put aside.
    const store = new ReleaseStore(host);
    await store.update(item.id, (r) => ({ ...r, servedAt: T + 1000 }));
    assert.deepEqual((await storedReleases(host, item.id)).map((c) => c.fileIndex), [2]);
  });

  it("is dropped when its Pack's blob is gone, and the Scene is searched again when next played", async () => {
    const { host, listings } = await prepared();
    const span = (await new PackIndex(host).get(releaseKey(torrentPack)))!;
    await host.cache.delete(span.b!);
    assert.deepEqual((await new ReleaseStore(host).get(item.id))!.releases, []);
    const answer = (await resolve(host, { item }, T + 60_000)) as { pending?: boolean; job?: string };
    assert.deepEqual([answer.pending, answer.job], [true, PREPARE_JOB], "a search, not “nothing found”");
    await prepare(host, { item }, T + 120_000);
    assert.equal(listings(), 2, "the Pack listed again");
    assert.equal((await new ReleaseStore(host).get(item.id))!.releases[0]!.fileIndex, 2);
  });

  it("is read and written short by the length check, the next file taking a wrong one's place", async () => {
    // Two untitled files of the Scene's day (Same-day Scenes): the larger, picked, is 30 minutes
    // long; the other is the Scene's 40.
    const sameDay: ReleaseFile[] = [
      { index: 0, path: "Kate Kennedy Pack/Analized.20.04.02.Kate.Kennedy.XXX.1080p.mp4", size: 2e9 },
      { index: 1, path: "Kate Kennedy Pack/Analized.20.04.02.Kate.Kennedy.XXX.720p.part2.mp4", size: 1e9 },
    ];
    const longer = sceneToItem(sceneLike(item.id, "Hungry For More", "2020-04-02", 2400), false);
    const host = new MemoryHost();
    (host as unknown as { media: unknown }).media = { probe: async (s: { release?: { fileIndex?: number } }) => ({ durationSec: s.release?.fileIndex === 0 ? 1800 : 2400, height: 720 }) };
    await new PackStore(host).put(releaseKey(torrentPack), sameDay, T, torrentPack);
    const picked: Candidate = { ...torrentPack, cached: true, fileIndex: 0, file: sameDay[0]!.path, fileSize: 2e9 };
    await new ReleaseStore(host).update(item.id, () => ({ releases: [picked], checkedAt: T }));
    assert.equal((await checkLength(host, longer)).verdict, "wrong");
    const record = (await new ReleaseStore(host).get(item.id))!;
    const other: Candidate = { ...picked, fileIndex: 1, file: sameDay[1]!.path };
    assert.deepEqual([record.putAside?.size, record.putAside?.has(picked, T + 86_400_000), record.putAside?.has(other, T + 86_400_000)], [1, true, false], "the wrong file put aside alone, for good");
    assert.deepEqual(record.releases.map((r) => [r.infoHash, r.fileIndex, r.cached, r.probe?.height]), [[HASH, 1, true, 720]]);
    const [kept] = await rawReleases(host, item.id);
    assert.equal(kept!.infoHash, undefined, `kept short: ${JSON.stringify(kept)}`);
  });

  it("keeps the length check's verdict through the short form: a file checked once is not probed again", async () => {
    let probes = 0;
    const { host } = await prepared(() => (probes++, 1800));
    assert.equal((await checkLength(host, item)).verdict, "fits");
    assert.equal((await checkLength(host, item)).verdict, "fits");
    assert.equal(probes, 1);
    assert.equal((await new ReleaseStore(host).get(item.id))!.releases[0]!.probe?.height, 1080);
    assert.equal((await rawReleases(host, item.id))[0]!.infoHash, undefined);
  });

  it("is read and written short by Recheck: a torrent the debrid service dropped is kept as not held", async () => {
    const { host } = await prepared();
    const db = new FakeStashDB();
    const scene = { ...FakeStashDB.scene(1, T), id: item.id, duration: 1800 };
    db.scenes = [scene];
    (host as unknown as { sources: unknown }).sources = {
      resolve: (q: { infoHashes?: string[] }) => ({ candidates: (q.infoHashes ?? []).map((h) => ({ infoHash: h, cached: false })) }),
    };
    const store = new ReleaseStore(host);
    await store.update(item.id, (r) => ({ ...r, checkedAt: T - RECHECK_EVERY_MS }));
    host.kinds!.upsert(KIND, [sceneToItem(scene, true)]);
    const key = parseInt(bucketOf(item.id).slice("releases/".length), 16);
    await host.kv.put(RECHECK_KEY, JSON.stringify({ v: 1, since: T - RECHECK_EVERY_MS, next: key, freshSeen: T, unmark: [], lastAt: 0, cycle: { checked: 0, dropped: 0, probed: 0, wrong: 0, unmarked: 0, startedAt: T } }));
    await recheckStep(host, T + 1000, db);
    const [kept] = await rawReleases(host, item.id);
    assert.equal(kept!.infoHash, undefined, `kept short: ${JSON.stringify(kept)}`);
    const release = (await new ReleaseStore(host).get(item.id))!.releases[0]!;
    assert.deepEqual([release.infoHash, release.fileIndex, release.cached], [HASH, 2, false]);
  });
});
