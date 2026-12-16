// Play tiers, decision 30 (Owner, 2026-12-03): every path that can change whether a Scene starts
// calls `settle` (the recent-release feed, Play's revisit, a retry after Ether names failed
// Releases, the running-time probe), and Recheck settles every Scene it has seen Available, not
// only those whose Releases start at once. Each left a Scene Available with nothing that starts.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { feedStep } from "../src/playback/feed.ts";
import { checkLength } from "../src/playback/length-check.ts";
import { RECHECK_EVERY_MS, RECHECK_KEY, recheckStep } from "../src/playback/recheck.ts";
import { REVISIT_CHECK_MS, resolve } from "../src/playback/resolve.ts";
import type { Candidate } from "../src/playback/search.ts";
import { bucketOf, ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { fakeSources, MemoryHost } from "../src/testing/memory-host.ts";

const NOW = Date.parse("2026-11-23T12:00:00Z");
const HASH = "a".repeat(40);
const CACHED: Candidate = { title: "BrazzersExxtra.26.11.17.Nomi.Carter.Corrupting.Abstinence.XXX.1080p", infoHash: HASH, cached: true, score: 10, resolution: 1080 };
const NEVER_CHECKED: Candidate = { title: "BrazzersExxtra.26.11.17.Nomi.Carter.Corrupting.Abstinence.XXX.1080p.nzb", nzbRef: "https://nzb.example/1", score: 5, resolution: 1080 };

const NOMI = { id: "p-nomi", name: "Nomi Carter", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] };

function setUp(cached: string[] = []) {
  const host = new MemoryHost();
  const db = new FakeStashDB();
  const scene: StashScene = {
    ...FakeStashDB.scene(1, NOW),
    title: "Corrupting Abstinence",
    release_date: "2026-11-17",
    duration: 1800,
    studio: { id: "st", name: "Brazzers Exxtra", parent: null },
    performers: [{ as: null, performer: NOMI }],
  } as StashScene;
  db.scenes = [scene];
  const calls: Record<string, unknown>[] = [];
  host.sources = fakeSources({ cached, calls });
  host.secrets.set("stashdbApiKey", "k");
  // Marked Available: it held a Release that started at once.
  host.kinds!.upsert(KIND, [sceneToItem(scene, true)]);
  return { host, db, scene, calls, item: () => host.storedItems(KIND).find((i) => i.id === scene.id)! };
}

const availability = (host: MemoryHost, id: string) => (host.storedItems(KIND).find((i) => i.id === id)?.fields as { availability?: string } | undefined)?.availability;

describe("a Scene left with nothing that starts at once is no longer Available", () => {
  it("after the recent-release feed's cached torrent is ranked out of the record it writes", async () => {
    const { host, db, scene } = setUp([HASH.replace(/a/g, "c")]);
    host.kinds!.upsert(KIND, [sceneToItem(scene, false)]);
    // Five never-checked NZBs that score above the feed's cached 480p torrent.
    const nzbs = [1, 2, 3, 4, 5].map((n) => ({ ...NEVER_CHECKED, nzbRef: `https://nzb.example/${n}`, score: 20, resolution: 2160 }));
    await new ReleaseStore(host).update(scene.id, () => ({ releases: nzbs, checkedAt: NOW - 1000 }));
    const feed = { title: "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 480p MP4-WRB", infoHash: "c".repeat(40) };
    host.sources = fakeSources({ cached: ["c".repeat(40)], search: (q) => (q === "" ? [feed] : []) });
    for (let i = 0; i < 20 && !(await feedStep(host, NOW, () => 0, db)).done; i++);
    const record = await new ReleaseStore(host).get(scene.id);
    assert.equal(record?.releases.some((c) => c.infoHash === "c".repeat(40)), false, "ranked out by the five NZBs");
    assert.equal(availability(host, scene.id), "no");
  });

  it("after Play's revisit finds its torrent no longer held", async () => {
    const { host, scene, item } = setUp([]);
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...CACHED }], checkedAt: NOW - REVISIT_CHECK_MS - 1 }));
    const answer = (await resolve(host, { item: item() }, NOW)) as { sources: { release: { infoHash?: string } }[] };
    assert.deepEqual(answer.sources.map((s) => s.release.infoHash), [HASH], "handed over in the last tier");
    assert.equal(availability(host, scene.id), "no");
  });

  it("after a retry drops the failed Releases and nothing left starts at once", async () => {
    const { host, scene, item } = setUp([HASH]);
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...CACHED }, { ...NEVER_CHECKED }], checkedAt: NOW - 1000, servedAt: NOW - 1000 }));
    const answer = (await resolve(host, { item: item(), client: { exclude: [`kind:${HASH}`] } }, NOW)) as { sources: { release: { nzbRef?: string } }[] };
    assert.deepEqual(answer.sources.map((s) => s.release.nzbRef), [NEVER_CHECKED.nzbRef], "the never-checked NZB handed over");
    assert.equal(availability(host, scene.id), "no");
  });

  it("after the running-time probe puts aside its torrent and only a never-checked NZB is left", async () => {
    const { host, scene, item } = setUp([HASH]);
    (host as unknown as { media: unknown }).media = { probe: async () => ({ durationSec: 600 }) };
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...CACHED }, { ...NEVER_CHECKED }], checkedAt: NOW - 1000 }));
    assert.equal((await checkLength(host, item(), NOW)).verdict, "wrong");
    assert.deepEqual((await new ReleaseStore(host).get(scene.id))?.releases.map((c) => c.nzbRef), [NEVER_CHECKED.nzbRef]);
    assert.equal(availability(host, scene.id), "no");
  });
});

describe("Recheck settles a Scene it has seen Available", () => {
  /** Start Recheck's cycle at the Scene's key, so the call reads it. */
  const startAt = (host: MemoryHost, id: string, now: number) =>
    host.kv.put(
      RECHECK_KEY,
      JSON.stringify({ v: 1, since: now - RECHECK_EVERY_MS, next: parseInt(bucketOf(id).slice("releases/".length), 16), freshSeen: now, unmark: [], lastAt: 0, cycle: { checked: 0, dropped: 0, probed: 0, wrong: 0, unmarked: 0, startedAt: now } }),
    );

  it("writes it not Available once its Releases no longer start at once, and then leaves it be", async () => {
    const { host, db, scene } = setUp([]);
    // Rechecked a week ago while it started at once; since left with only a never-checked NZB.
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...NEVER_CHECKED }], checkedAt: NOW - 2 * RECHECK_EVERY_MS, recheckedAt: NOW - RECHECK_EVERY_MS - 1 }));
    await startAt(host, scene.id, NOW);
    await recheckStep(host, NOW, db);
    assert.equal(availability(host, scene.id), "no");
    // A week on, it is not settled again: nothing of it is written.
    const writes = host.calls.upserts;
    await startAt(host, scene.id, NOW + RECHECK_EVERY_MS + 1);
    await recheckStep(host, NOW + RECHECK_EVERY_MS + 1, db);
    assert.equal(host.calls.upserts, writes);
  });
});
