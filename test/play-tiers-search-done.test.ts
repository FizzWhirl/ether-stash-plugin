// The prepare job's search ends early only on a Release that starts at once (play-tiers grilling
// notes decision 27, after decision 16): an NZB never checked found by its first wave does not
// end it, so a later wave's cached torrent is still found and makes the Scene Available. Through
// `prepare` and `resolve` on the memory host.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { resolve } from "../src/playback/resolve.ts";
import { factsFromItem, FIRST_WAVE, searchQueries } from "../src/playback/search.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const realScenes = JSON.parse(
  await readFile(new URL("./fixtures/stashdb-2026-11-19/query-scenes-page.json", import.meta.url), "utf8"),
).data.queryScenes.scenes as StashScene[];

const T = 1_800_000_000_000;
const item = sceneToItem({
  ...realScenes[0]!, id: "a3f0c2d4-0000-4000-8000-000000000072", title: "Corrupting Abstinence", release_date: "2026-11-17", code: null, duration: 0,
  studio: { id: "s1", name: "Brazzers Exxtra", parent: null },
  performers: [{ as: null, performer: { id: "p1", name: "Nomi Carter", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
} as StashScene, false);
const name = (p: string) => `BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX ${p} MP4-WRB`;
const HASH = "c3".repeat(20);
const NZB = "https://nzb/first-wave";

describe("the prepare job's search", () => {
  it("goes on past a wave that found only an NZB never checked, and a later wave's cached torrent makes the Scene Available", async () => {
    const queries = searchQueries(factsFromItem(item));
    const [first, later] = [queries[0]!, queries[FIRST_WAVE]!];
    const host = new MemoryHost({
      sources: {
        cached: [HASH],
        search: (q) => (q === first ? [{ title: name("1080p"), nzbRef: NZB, indexer: "nzbgeek" }] : q === later ? [{ title: name("2160p"), infoHash: HASH, seeders: 9, indexer: "x" }] : []),
      },
    });
    host.kinds!.upsert(KIND, [item]);
    let now = T;
    for (let i = 0; i < 30; i++) {
      const step = await prepare(host, { item }, now);
      if (step.done) break;
      now += step.continueInMs ?? 1000;
    }
    const answer = (await resolve(host, { item }, now + 60_000)) as { sources?: Array<{ release: { infoHash?: string; nzbRef?: string } }> };
    assert.equal(answer.sources?.[0]?.release.infoHash, HASH, "the later wave's cached torrent, first");
    assert.equal((host.storedItems(KIND).find((i) => i.id === item.id)!.fields as { availability?: string }).availability, "yes");
  });
});

describe("a Play that has to search (play-tiers decision 28)", () => {
  it("is handed what the first wave finds at once; the job's later wave stores a cached torrent in the first tier for the next Play", async () => {
    const queries = searchQueries(factsFromItem(item));
    const [first, later] = [queries[0]!, queries[FIRST_WAVE]!];
    const host = new MemoryHost({
      sources: {
        cached: [HASH],
        search: (q) => (q === first ? [{ title: name("1080p"), nzbRef: NZB, indexer: "nzbgeek" }] : q === later ? [{ title: name("2160p"), infoHash: HASH, seeders: 9, indexer: "x" }] : []),
      },
    });
    host.kinds!.upsert(KIND, [item]);
    // Each look at the call's clock is 4 s on: one wave a call, as on a real Ether.
    let t = 0;
    const slow = () => (t += 4000);
    const step = await prepare(host, { item }, T, slow);
    assert.equal(step.done, false, "the job goes on");
    const now = (await resolve(host, { item }, T + 500)) as { pending?: boolean; sources?: Array<{ tier?: number; release: { infoHash?: string; nzbRef?: string } }> };
    assert.equal(now.pending, undefined, "no wait for the later waves");
    assert.deepEqual(now.sources!.map((s) => [s.release.nzbRef, Math.floor((s.tier ?? 0) / 100)]), [[NZB, 2]]);
    let at = T + 1000;
    for (let i = 0; i < 40; i++) {
      const next = await prepare(host, { item }, at, slow);
      if (next.done) break;
      at += next.continueInMs ?? 1000;
    }
    const after = (await resolve(host, { item }, at + 20 * 60_000)) as { sources?: Array<{ tier?: number; release: { infoHash?: string } }> };
    assert.deepEqual([after.sources![0]!.release.infoHash, Math.floor((after.sources![0]!.tier ?? 0) / 100)], [HASH, 1], "the later wave's cached torrent leads");
    assert.equal((host.storedItems(KIND).find((i) => i.id === item.id)!.fields as { availability?: string }).availability, "yes");
  });
});
