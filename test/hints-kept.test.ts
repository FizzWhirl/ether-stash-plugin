// A Hint provider's Releases kept through resolve's record rebuilds (play-tiers ticket 13, grilling
// notes decision 5): the Hint provider's torrents a debrid service does not hold (`hintReleases`)
// wait for a search to rank them, and a Play that rebuilds the record (every Release failed, the
// 15-minute rule, a hinted torrent that plays) keeps them for that search.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { TPB_SETTING } from "../src/hints/tpb.ts";
import { PREPARE_JOB, resolve } from "../src/playback/resolve.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const realScene = (JSON.parse(
  await readFile(new URL("./fixtures/stashdb-2026-11-19/query-scenes-page.json", import.meta.url), "utf8"),
).data.queryScenes.scenes as StashScene[])[0]!;

/** The Scene the TPB addon's answers of 2026-11-20 are for (`hints.test.ts`). */
const scene: StashScene = {
  ...realScene,
  id: "01a1f270-7001-747d-b4a7-9cb63fd5d9ab",
  title: "Passionate Poolside BJ & Fuck",
  release_date: "2026-11-19",
  code: null,
  studio: { id: "s1", name: "Evil Angel", parent: null },
  performers: [{ as: null, performer: { id: "p1", name: "Simon Kitty", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
};
const item = sceneToItem(scene, false);
const T = 1_800_000_000_000;

/** The hinted torrent a debrid service holds, and the one it does not. */
const HELD = "0123456789abcdef0123456789abcdef01234567";
const NOT_HELD = "b2b252ffdd501fff87c405b35b87f76f2c58e6ad";
const HELD_NAME = "EvilAngel 26 11 19 Simon Kitty XXX 1080p MP4-WRB [XC]";
const NOT_HELD_NAME = "EvilAngel 26 11 19 Simon Kitty XXX 720p MP4-WRB [XC]";
const ADDON = JSON.stringify({
  streams: [
    { name: "🧲 Torrent 1080p", description: HELD_NAME, infoHash: HELD },
    { name: "🧲 Torrent 720p", description: NOT_HELD_NAME, infoHash: NOT_HELD },
  ],
});
/** An NZB the indexers find for the Scene, never checked. */
const NZB: Candidate = { title: "EvilAngel 26 11 19 Simon Kitty XXX 1080p MP4-WRB", nzbRef: "https://nzb/1", indexer: "NZBGeek" };

function setup() {
  const host = new MemoryHost();
  const h = host as unknown as Record<string, unknown>;
  h.settings = { get: () => ({ [TPB_SETTING]: true }) };
  h.http = {
    fetch: (request: HostFetchRequest) => ({ status: 200, headers: {}, body: request.url.endsWith("/manifest.json") ? '{"id":"com.stremio.tpbporn"}' : ADDON }),
  };
  h.sources = {
    resolve: (q: { kind: string; infoHashes?: string[] }) =>
      q.kind === "debrid_check" ? { candidates: (q.infoHashes ?? []).map((infoHash) => ({ infoHash, cached: infoHash === HELD })) } : { candidates: [] },
  };
  return host;
}

type Answer = { sources?: { release: { infoHash?: string } }[] };
const handedHashes = (answer: unknown) => ((answer as Answer).sources ?? []).map((s) => s.release.infoHash);

/** A record the Hint provider was asked for a minute ago: a never-checked NZB handed over, and its torrent nobody holds waiting. */
async function seedHinted(host: MemoryHost, servedAt?: number): Promise<void> {
  await new ReleaseStore(host).update(scene.id, () => ({
    releases: [{ ...NZB }],
    checkedAt: T - 3600_000,
    hintedAt: T - 60_000,
    hintNames: [NOT_HELD_NAME],
    hintReleases: [{ title: NOT_HELD_NAME, infoHash: NOT_HELD, cached: false, indexer: "The Pirate Bay" }],
    ...(servedAt !== undefined ? { servedAt } : {}),
  }));
}

describe("a Hint provider's Releases kept through a Play's rebuild of the record", () => {
  it("are ranked by the next search after every Release handed over failed", async () => {
    const host = setup();
    await seedHinted(host);
    const failed = await resolve(host, { item, client: { exclude: ["kind:https://nzb/1"] } }, T);
    assert.deepEqual(failed, { pending: true, retryInMs: 1000, job: PREPARE_JOB }, "nothing left: searched again");
    await prepare(host, { item }, T + 1000);
    assert.deepEqual(handedHashes(await resolve(host, { item }, T + 2000)), [NOT_HELD]);
  });

  it("are ranked by the next search after the 15-minute rule", async () => {
    const host = setup();
    await seedHinted(host, T - 60_000);
    assert.deepEqual(await resolve(host, { item }, T), { pending: true, retryInMs: 1000, job: PREPARE_JOB }, "asked again within 15 minutes: it failed");
    await prepare(host, { item }, T + 1000);
    assert.deepEqual(handedHashes(await resolve(host, { item }, T + 2000)), [NOT_HELD]);
  });

  it("are ranked by the next search after a hinted torrent a debrid service holds was handed over", async () => {
    const host = setup();
    assert.deepEqual(handedHashes(await resolve(host, { item }, T)), [HELD], "the held one at once, with no search");
    assert.deepEqual(await resolve(host, { item }, T + 60_000), { pending: true, retryInMs: 1000, job: PREPARE_JOB }, "asked again within 15 minutes: it failed");
    await prepare(host, { item }, T + 61_000);
    assert.deepEqual(handedHashes(await resolve(host, { item }, T + 62_000)), [NOT_HELD]);
  });

  it("are used up by the search that ranks them", async () => {
    const host = setup();
    await seedHinted(host, T - 60_000);
    await resolve(host, { item }, T);
    await prepare(host, { item }, T + 1000);
    assert.equal((await new ReleaseStore(host).get(scene.id))!.hintReleases, undefined);
  });
});
