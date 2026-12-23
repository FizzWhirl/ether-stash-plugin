// Background work's searches ask no indexer (Ether v0.4.1 on): Ether answers them from the results it
// saved, each indexer it holds nothing from `skipped` (`internal/newznab/search_options.go` at
// v0.4.2-beta.10). What Prepared ahead does not find that way is still to be searched by a Play.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { LocalFileStore } from "../src/local/store.ts";
import { askForReleases, wouldAsk } from "../src/playback/asked.ts";
import { packSearch } from "../src/playback/pack-search-cache.ts";
import { prewarmStep } from "../src/playback/prewarm.ts";
import { queueItemsForPrewarm } from "../src/playback/prewarm-queue.ts";
import { NOTHING_FOUND_TTL_MS, prepare, resolve } from "../src/playback/resolve.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { readSetup } from "../src/status/setup.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost, type FakeSourcesOptions } from "../src/testing/memory-host.ts";

const T = Date.parse("2026-12-23T10:00:00Z");
const HASH = "a1".repeat(20);
const RIGHT = "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 2160p MP4-WRB";
const item = sceneToItem({
  ...FakeStashDB.scene(0, T),
  id: "a3f0c2d4-0000-4000-8000-000000000138",
  title: "Corrupting Abstinence",
  release_date: "2026-11-17",
  studio: { id: "s1", name: "Brazzers Exxtra", parent: null },
  performers: [{ as: null, performer: { id: "p1", name: "Nomi Carter", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
}, false);

/** An Ether whose indexer holds the Scene's Release, with `saved` of it kept; `world.play` is whether a Play asks. */
function ether(saved: Candidate[] = [], sources: FakeSourcesOptions = {}) {
  const host = new MemoryHost({ sources: { cached: [HASH], ...sources } });
  const world = { play: false, asked: [] as string[] };
  const others = host.sources!;
  (host as unknown as { sources: unknown }).sources = {
    resolve: (q: { kind: string; query?: string }) => {
      if (q.kind !== "indexer_search") return others.resolve(q as never);
      const row = { indexerId: "1", indexer: "Indexer 1", ms: 0 };
      if (!world.play) return { candidates: saved, indexers: [saved.length > 0 ? { ...row, status: "answered" } : { ...row, status: "skipped", reason: "This search only uses saved results." }] };
      world.asked.push(q.query ?? "");
      return { candidates: [{ title: RIGHT, infoHash: HASH, seeders: 20, indexer: "Indexer 1" }], indexers: [{ ...row, status: "answered" }] };
    },
  };
  host.kinds!.upsert(KIND, [item]);
  return { host, world, store: new ReleaseStore(host) };
}

/** A clock that lets each call take one slow step. */
const ticking = () => { let t = T; return () => (t += 4000); };

/** Prepared ahead for the Scene, to its end or for `calls` calls; answers the time after. */
async function prepareAhead(host: MemoryHost, calls = 100, scene = item): Promise<number> {
  assert.equal(await queueItemsForPrewarm(host.kv, [scene], T), 1);
  let now = T;
  for (let i = 0; i < calls; i++) {
    const step = await prewarmStep(host, now, ticking());
    now += step.continueInMs ?? 1000;
    if (step.done) break;
  }
  return now;
}

async function play(host: MemoryHost, from: number): Promise<unknown[]> {
  let now = from;
  const first = (await resolve(host, { item }, now)) as { pending?: boolean; sources?: unknown[] };
  if (!first.pending) return first.sources ?? [];
  for (let i = 0; i < 50; i++) {
    const step = await prepare(host, { item }, now, ticking());
    now += step.continueInMs ?? 1000;
    if (step.done) break;
  }
  return ((await resolve(host, { item }, now)) as { sources?: unknown[] }).sources ?? [];
}

describe("a Scene Prepared ahead found nothing for in Ether's saved results", () => {
  it("is searched on the indexers as soon as it is played", async () => {
    const { host, world } = ether();
    const now = await prepareAhead(host);
    world.play = true;
    assert.equal((await play(host, now)).length, 1);
    assert.ok(world.asked.length > 0);
  });

  it("is searched from the first search by a Play that starts while it is being prepared", async () => {
    const { host, world } = ether();
    const now = await prepareAhead(host, 2);
    assert.notEqual(await host.kv.get(`pack-runs/${item.id}`), null, "still being prepared");
    world.play = true;
    assert.equal((await play(host, now)).length, 1);
    assert.match(world.asked[0]!, /^BrazzersExxtra 26 11 17$/);
  });

  it("keeps what a Play's own search stored", async () => {
    const { host, store } = ether();
    const torrent = { title: RIGHT, infoHash: "b2".repeat(20), cached: false, indexer: "Indexer 1" };
    const searchedAt = T - 2 * NOTHING_FOUND_TTL_MS;
    await store.searched(item.id, { releases: [torrent], checkedAt: searchedAt, searchedAt });
    await prepareAhead(host);
    const record = await store.get(item.id);
    assert.deepEqual(record?.releases.map((c) => c.infoHash), [torrent.infoHash]);
    assert.equal(record?.searchedAt, searchedAt);
  });

  it("is not set-up's search that no indexer answered", async () => {
    const { host } = ether();
    await prepareAhead(host);
    assert.equal((await readSetup(host.kv)).indexerSearched, undefined);
  });
});

describe("a Scene Prepared ahead found a Release for in Ether's saved results", () => {
  it("plays at once, and does not count as searched", async () => {
    const { host, world, store } = ether([{ title: RIGHT, infoHash: HASH, seeders: 20, indexer: "Indexer 1" }]);
    const now = await prepareAhead(host);
    assert.equal((await store.get(item.id))?.searchedAt, undefined);
    world.play = true;
    assert.equal((await play(host, now)).length, 1);
    assert.deepEqual(world.asked, []);
  });
});

describe("a Scene Prepared ahead found only a torrent nobody holds for", () => {
  it("is searched on the indexers by a Play moments later", async () => {
    const { host, world } = ether([{ title: RIGHT, infoHash: "d4".repeat(20), seeders: 1, indexer: "Indexer 1" }]);
    const now = await prepareAhead(host);
    world.play = true;
    assert.equal(((await resolve(host, { item }, now)) as { pending?: boolean }).pending, true, "Ether searches when the torrent is refused");
    await prepare(host, { item }, now, ticking());
    assert.ok(world.asked.length > 0);
  });
});

describe("a Scene whose only Release Prepared ahead puts aside", () => {
  const NZB = { title: RIGHT, nzbRef: "https://indexer.example/getnzb/bad", indexer: "Indexer 1" };

  it("is searched by a Play at once when an NZB is incomplete, whether the feed or an earlier search found it", async () => {
    for (const searchedAt of [undefined, T - NOTHING_FOUND_TTL_MS - 1000]) {
      const { host, world, store } = ether([NZB], { usenet: { bad: [NZB.nzbRef] } });
      await store.searched(item.id, { releases: [NZB], checkedAt: T - 60_000, searchedAt });
      const now = await prepareAhead(host);
      assert.deepEqual((await store.get(item.id))?.releases, [], "put aside");
      world.play = true;
      assert.equal((await play(host, now)).length, 1, `searchedAt ${searchedAt}`);
      assert.ok(world.asked.length > 0);
    }
  });

  it("is searched by a Play at once when a saved torrent is another length", async () => {
    const other = "e5".repeat(20);
    const { host, world, store } = ether([{ title: RIGHT, infoHash: other, seeders: 2, indexer: "Indexer 1" }], { cached: [HASH, other] });
    (host as unknown as { media: unknown }).media = { probe: async () => ({ durationSec: 60 }) };
    const long = { ...item, fields: { ...item.fields, duration: 1800 } };
    const now = await prepareAhead(host, 100, long);
    assert.deepEqual((await store.get(item.id))?.releases, [], "put aside");
    world.play = true;
    assert.equal(((await resolve(host, { item: long }, now)) as { pending?: boolean }).pending, true);
  });
});

describe("a Scene with a Local file a Viewer opened, with nothing found", () => {
  it("is not looked for again within the hour", async () => {
    const { host } = ether();
    await new LocalFileStore(host.kv).put({ root: "/media", path: "a.mp4", size: 1, state: "identified", sceneId: item.id, seenAt: 1 });
    assert.equal(await askForReleases(host, item, T), true);
    let now = T;
    for (let i = 0; i < 100; i++) {
      const step = await prewarmStep(host, now, ticking());
      now += step.continueInMs ?? 1000;
      if (step.done) break;
    }
    assert.equal(await wouldAsk(host, item.id, now), false);
    assert.equal(await wouldAsk(host, item.id, now + NOTHING_FOUND_TTL_MS), true);
  });
});

describe("a Scene a real search found a Release for", () => {
  it("keeps it beside a lesser one from Ether's saved results", async () => {
    const { host, store } = ether([{ title: RIGHT, infoHash: "d4".repeat(20), seeders: 1, indexer: "Indexer 1" }]);
    const at = T - 2 * NOTHING_FOUND_TTL_MS;
    await store.searched(item.id, { releases: [{ title: RIGHT, nzbRef: "https://indexer.example/getnzb/kept", indexer: "Indexer 1" }], checkedAt: at, searchedAt: at });
    await prepareAhead(host);
    const record = await store.get(item.id);
    assert.ok(record?.releases.some((c) => c.nzbRef), "the NZB");
    assert.ok(record?.releases.some((c) => c.infoHash), "and the torrent");
  });
});

describe("a pack search made in the background", () => {
  it("is not kept for a Play, with or without results", async () => {
    for (const saved of [[], [{ title: "Nomi Carter Pack", infoHash: "c3".repeat(20) }]]) {
      const { host, world } = ether(saved);
      await packSearch(host, "Nomi Carter pack", T, { savedOnly: true });
      world.play = true;
      await packSearch(host, "Nomi Carter pack", T + 1000);
      assert.deepEqual(world.asked, ["Nomi Carter pack"]);
    }
  });
});
