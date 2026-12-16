// A Hint provider's Releases kept when the prepare job ranks none (play-tiers decision 31): its
// torrents a debrid service does not hold (`hintReleases`) are used up only by a search that ranks
// them. A search that fails ranks nothing, and neither does a Play answered from a Pack read before,
// with no search; both keep them for the next search. Nor does a hand-over after a wave while the
// search goes on (decision 28): the waves still to come rank them with the rest.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { ReleaseFile } from "../src/host.ts";
import { resolve } from "../src/playback/resolve.ts";
import { factsFromItem, searchQueries, type Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const realScene = (JSON.parse(
  await readFile(new URL("./fixtures/stashdb-2026-11-19/query-scenes-page.json", import.meta.url), "utf8"),
).data.queryScenes.scenes as StashScene[])[0]!;
const sceneOf = (id: string, title: string, date: string) =>
  sceneToItem(
    {
      ...realScene,
      id,
      title,
      release_date: date,
      code: null,
      studio: { id: "s1", name: "Analized", parent: null },
      performers: [{ as: null, performer: { id: "p1", name: "Kate Kennedy", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
    },
    false,
  );
const T = 1_800_000_000_000;
const PACK = "1".padStart(40, "a");
const HINTED_NAME = "Analized 20 09 15 Kate Kennedy Sloppy Seconds XXX 720p";
const HINTED: Candidate = { title: HINTED_NAME, infoHash: "b".repeat(40), cached: false, indexer: "The Pirate Bay" };
const file = (index: number, name: string): ReleaseFile => ({ index, path: `Kate Kennedy Mega Pack/${name}`, size: 1e9 - index });
const RIP = [file(0, "Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.1080p.mp4"), file(1, "Analized.20.09.15.Kate.Kennedy.Sloppy.Seconds.1080p.mp4")];

/** The Hint provider's torrent nobody holds, waiting in the Scene's record for a search. */
async function seedHinted(host: MemoryHost, sceneId: string): Promise<void> {
  await new ReleaseStore(host).update(sceneId, (latest) => ({ ...latest, hintedAt: T - 60_000, hintNames: [HINTED_NAME], hintReleases: [{ ...HINTED }] }));
}

async function runToEnd(host: MemoryHost, item: ReturnType<typeof sceneOf>, start: number, clock?: () => number) {
  let now = start;
  for (let i = 0; i < 60; i++) {
    const step = await prepare(host, { item }, now, clock);
    if (step.done) return step;
    now += step.continueInMs ?? 1000;
  }
  throw new Error("the job never finished");
}

const hintsOf = async (host: MemoryHost, sceneId: string) => (await new ReleaseStore(host).get(sceneId))?.hintReleases?.map((c) => c.infoHash);

describe("a Hint provider's Releases kept when the prepare job ranks none (decision 31)", () => {
  it("are kept when the search fails", async () => {
    const host = new MemoryHost();
    (host as unknown as { sources: unknown }).sources = {
      resolve: () => {
        throw new Error("indexer timeout");
      },
    };
    const item = sceneOf("c1000000-0000-4000-8000-000000000002", "Sloppy Seconds", "2020-09-15");
    await seedHinted(host, item.id);
    const step = await runToEnd(host, item, T);
    assert.match(step.progress, /could not be searched/);
    assert.deepEqual(await hintsOf(host, item.id), [HINTED.infoHash]);
  });

  it("are kept when a Pack read before holds the Scene, with no search", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const result = { title: "Kate Kennedy Mega Pack 1", seeders: 5, indexer: "x", infoHash: PACK, size: 9e10 };
    const host = new MemoryHost({ sources: { search: (q) => (q === "Kate Kennedy pack" ? [result] : []), cached: [PACK], torrentFiles: { [PACK]: RIP }, calls } });
    const searches = () => calls.filter((c) => c.kind === "indexer_search").length;
    await runToEnd(host, sceneOf("c1000000-0000-4000-8000-000000000001", "Come Over And Open My Ass", "2020-04-02"), T);
    const before = searches();
    const seconds = sceneOf("c1000000-0000-4000-8000-000000000002", "Sloppy Seconds", "2020-09-15");
    await seedHinted(host, seconds.id);
    await runToEnd(host, seconds, T + 600_000);
    assert.equal(searches(), before, "no indexer search");
    const record = await new ReleaseStore(host).get(seconds.id);
    assert.equal(record?.releases[0]?.infoHash, PACK, "the Pack's file is handed over");
    assert.deepEqual(await hintsOf(host, seconds.id), [HINTED.infoHash]);
  });

  it("are kept by the hand-over after a wave while the search goes on, and ranked by the whole search", async () => {
    const item = sceneOf("c1000000-0000-4000-8000-000000000002", "Sloppy Seconds", "2020-09-15");
    const first = searchQueries(factsFromItem(item))[0]!;
    const NZB = "https://nzb/first-wave";
    const host = new MemoryHost({
      sources: { search: (q) => (q === first ? [{ title: "Analized 20 09 15 Kate Kennedy Sloppy Seconds XXX 1080p MP4-WRB", nzbRef: NZB, indexer: "nzbgeek" }] : []), cached: [], torrentFiles: {}, usenet: {} },
    });
    await seedHinted(host, item.id);
    // Each look at the call's clock is 4 s on: one wave a call, as on a real Ether.
    let t = 0;
    const slow = () => (t += 4000);
    const step = await prepare(host, { item }, T, slow);
    assert.equal(step.done, false, "the search goes on after its first wave");
    const tiers = (answer: unknown) => ((answer as { sources?: Array<{ tier?: number; release: { infoHash?: string; nzbRef?: string } }> }).sources ?? []).map((s) => [s.release.nzbRef ?? s.release.infoHash, Math.floor((s.tier ?? 0) / 100)]);
    // Handed over after the first wave: the hinted torrent once, last, though the record still keeps it for the search.
    assert.deepEqual(tiers(await resolve(host, { item }, T + 500)), [[NZB, 2], [HINTED.infoHash, 3]]);
    await runToEnd(host, item, T + 1000, slow);
    // The whole search ranked it with what it found: kept in the Scene's Releases, last.
    assert.deepEqual(tiers(await resolve(host, { item }, T + 20 * 60_000)), [[NZB, 1], [HINTED.infoHash, 3]]);
  });

  it("are used up when a search ranks them", async () => {
    const host = new MemoryHost({ sources: { search: () => [], cached: [], torrentFiles: {} } });
    const item = sceneOf("c1000000-0000-4000-8000-000000000002", "Sloppy Seconds", "2020-09-15");
    await seedHinted(host, item.id);
    await runToEnd(host, item, T);
    assert.equal(await hintsOf(host, item.id), undefined);
  });
});
