// The search skips apply only to a Scene with a tier-1 Release (play-tiers spec, "Skips"; grilling
// notes decision 16; story 7): a cached torrent, a good NZB, or an NZB a pass couldn't reach. A
// Scene holding only a never-checked NZB still takes a new Release from the recent-release feed, is
// asked of the Hint provider, and is Prepared ahead, so it can become Available. Through the feed
// job and the prewarm job on the memory host.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { PROVIDERS } from "../src/hints/providers.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { feedStep } from "../src/playback/feed.ts";
import { prewarmStep, queueTrending } from "../src/playback/prewarm.ts";
import { readQueue } from "../src/playback/prewarm-queue.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashDB, StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const NOW = Date.parse("2026-11-24T12:00:00Z");
const DAY = 86_400_000;
const HASH = "a1".repeat(20);
/** An NZB stored for the Scene and never checked (the feed's, after the day's checks were spent). */
const NEVER: Candidate = { title: "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 1080p MP4-WRB", nzbRef: "https://nzb/never" };

const sceneOf = (id: string, title: string, date: string, performer: string, studio: string): StashScene =>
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
    studio: { id: `st-${studio}`, name: studio, parent: null },
    performers: [{ as: null, performer: { id: `p-${performer}`, name: performer, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
    tags: [],
    images: [],
  }) as unknown as StashScene;

const SCENE = sceneOf("a", "Corrupting Abstinence", "2026-11-17", "Nomi Carter", "Brazzers Exxtra");

/** A feed host: `feed` is the recent-release feed, `cached` the info hashes a debrid service holds, `fetch` the Hint providers. */
function feedHost(feed: Candidate[], cached: string[], fetch?: (r: HostFetchRequest) => unknown) {
  const host = new MemoryHost();
  host.kinds!.upsert(KIND, [sceneToItem(SCENE, false)]);
  host.secrets.set("stashdbApiKey", "k");
  const h = host as unknown as Record<string, unknown>;
  if (fetch) h.http = { fetch };
  else h.settings = { get: () => ({ hintProviders: false }) };
  h.sources = {
    resolve: (q: { kind: string; query?: string; infoHashes?: string[] }) => {
      if (q.kind === "debrid_check") return { candidates: (q.infoHashes ?? []).map((x) => ({ infoHash: x, cached: cached.includes(x) })) };
      return { candidates: q.kind === "indexer_search" && q.query === "" ? feed : [] };
    },
  };
  const db = {
    performers: async (input: { name: string }) => {
      const ps = SCENE.performers.map((p) => p.performer).filter((p) => p.name.toLowerCase() === input.name.toLowerCase());
      return { count: ps.length, performers: ps.map((p) => ({ ...p, aliases: [] })) };
    },
    scenesOn: async (date: string, ids: string[]) => [SCENE].filter((s) => s.release_date === date && s.performers.some((p) => ids.includes(p.performer.id))),
    scene: async (id: string) => (id === SCENE.id ? SCENE : null),
  } as unknown as StashDB;
  return { host, db };
}

async function runFeed(host: MemoryHost, db: StashDB) {
  for (let i = 0; i < 50; i++) if ((await feedStep(host, NOW, () => 0, db)).done) return;
  assert.fail("the feed job does not end");
}

const availability = (host: MemoryHost, id: string) => (host.storedItems(KIND).find((i) => i.id === id)?.fields as { availability?: string } | undefined)?.availability;
const storeNever = (host: MemoryHost, id: string) => new ReleaseStore(host).update(id, () => ({ releases: [NEVER], checkedAt: NOW - DAY }));

describe("a Scene holding only a never-checked NZB", () => {
  it("takes a cached torrent from the recent-release feed and becomes Available", async () => {
    const torrent: Candidate = { title: "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 2160p MP4-WRB", infoHash: HASH };
    const { host, db } = feedHost([torrent], [HASH]);
    await storeNever(host, SCENE.id);
    await runFeed(host, db);
    const kept = (await new ReleaseStore(host).get(SCENE.id))!.releases;
    assert.deepEqual(kept.map((c) => c.infoHash ?? c.nzbRef), [HASH, NEVER.nzbRef], "the torrent, and the NZB beside it");
    assert.equal(availability(host, SCENE.id), "yes");
  });

  it("is asked of the Hint provider (TPB's catalogue lists it)", async () => {
    const asked: string[] = [];
    const bodies: Record<string, string> = {
      [`${PROVIDERS.tpb.base}/catalog/Porn/stashdb_cat.json`]: `{"metas":[{"id":"stash:${SCENE.id}","name":"One"}]}`,
      [`${PROVIDERS.tpb.base}/stream/Porn/stash:${SCENE.id}.json`]: JSON.stringify({
        streams: [{ name: "Torrent 2160p", title: "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 2160p", infoHash: HASH }],
      }),
    };
    const fetch = (r: HostFetchRequest) => {
      asked.push(r.url);
      const body = bodies[r.url];
      return { status: body === undefined ? 404 : 200, headers: {}, body: body ?? "" };
    };
    const { host, db } = feedHost([], [HASH], fetch);
    await storeNever(host, SCENE.id);
    await runFeed(host, db);
    assert.ok(asked.includes(`${PROVIDERS.tpb.base}/stream/Porn/stash:${SCENE.id}.json`), "asked of TPB");
    assert.equal((await new ReleaseStore(host).get(SCENE.id))!.releases[0]!.infoHash, HASH);
    assert.equal(availability(host, SCENE.id), "yes");
  });

  it("is queued from Trending, and Prepared ahead: its job's search makes it Available", async () => {
    const target = { ...FakeStashDB.scene(1, NOW - DAY), ...SCENE, id: "a0000000-0000-4000-8000-00000000000a" } as StashScene;
    const db = new FakeStashDB();
    db.scenes = [target];
    const right = "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 2160p MP4-WRB";
    const host = new MemoryHost({ sources: { cached: [HASH], search: (q: string) => (/Nomi Carter|BrazzersExxtra|Corrupting/.test(q) ? [{ title: right, infoHash: HASH, seeders: 20, indexer: "x" }] : []) } });
    host.secrets.set("stashdbApiKey", "k");
    host.kinds!.upsert(KIND, db.scenes.map((s) => sceneToItem(s, false)));
    await host.kv.put("catalogue/trending", JSON.stringify({ at: NOW, tried: NOW, ids: [target.id] }));
    await storeNever(host, target.id);
    assert.equal(await queueTrending(host, NOW, db as unknown as StashDB), 1, "queued: it has no tier-1 Release");
    assert.deepEqual((await readQueue(host.kv)).ids, [target.id]);
    let now = NOW;
    for (let i = 0; i < 100; i++) {
      const step = await prewarmStep(host, now, () => (now += 4000));
      if (step.done) break;
      now += step.continueInMs ?? 1000;
    }
    assert.doesNotMatch(host.logs.join("\n"), /already has Releases/);
    assert.equal(availability(host, target.id), "yes");
  });
});
