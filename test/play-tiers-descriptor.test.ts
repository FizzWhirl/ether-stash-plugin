// A torrent known only by Ether's descriptor (`torrentRef`, no info hash) that no debrid service
// holds is kept, in the third tier, like any torrent nobody holds (play-tiers spec, "Descriptor-only
// torrents"; grilling notes decision 15): the prepare job's end keeps it as the Favourites' Match
// already does, Play hands it after everything else, and it never makes a Scene Available. Ether
// opens it by fetching the torrent through the add-on (`resolveTorrent`), so it can download it
// (#708) or start the pending job (#853) as for a torrent with an info hash. Through `prepare` and
// `resolve` on the memory host, and `etherPlay` for what Ether does with the answer.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { resolve } from "../src/playback/resolve.ts";
import { sha256Hex } from "../src/playback/sha256.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { etherPlay } from "../src/testing/ether-play.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const realScenes = JSON.parse(
  await readFile(new URL("./fixtures/stashdb-2026-11-19/query-scenes-page.json", import.meta.url), "utf8"),
).data.queryScenes.scenes as StashScene[];

const T = 1_800_000_000_000;
const item = sceneToItem({
  ...realScenes[0]!, id: "a3f0c2d4-0000-4000-8000-000000000071", title: "Corrupting Abstinence", release_date: "2026-11-17", code: null, duration: 0,
  studio: { id: "s1", name: "Brazzers Exxtra", parent: null },
  performers: [{ as: null, performer: { id: "p1", name: "Nomi Carter", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
} as StashScene, false);
const name = (p: string) => `BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX ${p} MP4-WRB`;
const REF = "r1:" + "ab".repeat(32);
const DESCRIBED: Candidate = { title: name("2160p"), torrentRef: REF, seeders: 4, indexer: "XXXClub" };

interface Answer {
  sources?: Array<{ tier?: number; release: { torrentRef?: string; infoHash?: string; nzbRef?: string } }>;
  pending?: boolean;
  job?: string;
}

function hostWith(found: Candidate[]) {
  const host = new MemoryHost({
    sources: {
      search: () => found.map((c) => ({ ...c })) as unknown as Array<Record<string, unknown>>,
      // The torrent Ether fetches through the indexer: no debrid service holds it.
      descriptors: { [REF]: "ee".repeat(20) },
    },
  });
  host.kinds!.upsert(KIND, [item]);
  return host;
}

const handed = (a: Answer) => (a.sources ?? []).map((s) => [s.release.torrentRef ?? s.release.nzbRef ?? s.release.infoHash, Math.floor((s.tier ?? 0) / 100)]);
const availability = (host: MemoryHost) => (host.storedItems(KIND).find((i) => i.id === item.id)!.fields as { availability?: string }).availability;

async function prepareToEnd(host: MemoryHost, from: number): Promise<number> {
  let now = from;
  for (let i = 0; i < 30; i++) {
    const step = await prepare(host, { item }, now);
    if (step.done) return now;
    now += step.continueInMs ?? 1000;
  }
  assert.fail("the job does not end");
}

describe("a torrent known only by Ether's descriptor that no debrid service holds", () => {
  it("is kept by a search that finds only it, and handed in the third tier with pending; Ether downloads it", async () => {
    const host = hostWith([DESCRIBED]);
    const now = await prepareToEnd(host, T);
    const answer = (await resolve(host, { item }, now + 1000)) as Answer;
    assert.deepEqual(handed(answer), [[REF, 3]]);
    assert.equal(answer.pending, true, "only torrents nobody holds: the job searches afresh if none can be fetched (#853)");
    assert.equal(availability(host), "no", "it never makes the Scene Available");
    const outcome = etherPlay(answer, { cachedOnly: false });
    assert.equal("queued" in outcome && outcome.queued.release?.torrentRef, REF, "Cached torrents only off: Ether downloads it (#708)");
  });

  it("is handed after the Releases that play now", async () => {
    const NZB: Candidate = { title: name("1080p"), nzbRef: "https://nzb/one", indexer: "nzbgeek" };
    const host = hostWith([DESCRIBED, NZB]);
    const now = await prepareToEnd(host, T);
    const answer = (await resolve(host, { item }, now + 1000)) as Answer;
    // Ether cannot check here (no `usenet_check`): the NZB stays never checked, tier 2 (decision 33).
    assert.deepEqual(handed(answer), [[NZB.nzbRef, 2], [REF, 3]]);
  });

  it("stored by the Favourites' Match, is handed in the third tier", async () => {
    const host = hostWith([]);
    await new ReleaseStore(host).update(item.id, () => ({ releases: [{ ...DESCRIBED, cached: false }], checkedAt: T - 60_000 }));
    const answer = (await resolve(host, { item }, T)) as Answer;
    assert.deepEqual(handed(answer), [[REF, 3]]);
    assert.equal(answer.pending, true);
  });
});

describe("a torrent nobody holds that fails at open (play-tiers decision 32)", () => {
  // It failed for not being held, which its tier already says, and Ether remembers "not cached" 30
  // minutes: it is not put aside, so the search Ether starts keeps it again for a debrid service
  // to fetch later.

  /** Found by a search, handed alone with pending; under Cached torrents only it fails to open and Ether starts the job. */
  async function handedAndFailed() {
    const host = hostWith([DESCRIBED]);
    const searched = await prepareToEnd(host, T);
    const at = searched + 2 * 60_000;
    const answer = (await resolve(host, { item }, at)) as Answer;
    assert.deepEqual(handed(answer), [[REF, 3]]);
    assert.ok("job" in etherPlay(answer, { cachedOnly: true }), "every one failed as not cached: Ether starts the job");
    return { host, at };
  }

  /** The job Ether started, to its end, then a Play after Ether's memory of the last answer. */
  async function searchThenPlay(host: MemoryHost, from: number) {
    const now = await prepareToEnd(host, from);
    return handed((await resolve(host, { item }, now + 20 * 60_000)) as Answer);
  }

  it("is not put aside by Ether's call within its memory of the answer (the 15-minute rule)", async () => {
    const { host, at } = await handedAndFailed();
    assert.equal(((await resolve(host, { item }, at + 500)) as Answer).pending, true, "searched afresh");
    assert.deepEqual(await searchThenPlay(host, at + 1000), [[REF, 3]]);
  });

  it("is not put aside when Ether names it failed", async () => {
    const { host, at } = await handedAndFailed();
    // Ether names a torrent known by its descriptor alone by the sha256 of `torrentRef`.
    const retry = (await resolve(host, { item, client: { exclude: [`kind:${sha256Hex(REF)}`] } }, at + 500)) as Answer;
    assert.equal(retry.pending, true, "searched afresh");
    assert.deepEqual(await searchThenPlay(host, at + 1000), [[REF, 3]]);
  });
});
