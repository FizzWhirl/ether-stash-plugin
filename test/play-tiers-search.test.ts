// A Play that has to search hands over as soon as the search is in, then keeps checking (ADR 0007;
// play-tiers spec, "A Play that searches"; grilling notes decision 17): the prepare job writes the
// search's Releases at once, the waiting `resolve` hands them over in tiers, and the same job checks
// the top NZBs within Ether's 20 a minute, writing each verdict as it lands. Through `resolve` and
// `prepare` on the memory host with a fake indexer.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { resolve, type PrepareStep } from "../src/playback/resolve.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { CheckLedger, USENET_CHECKS_KEPT_PER_MINUTE } from "../src/playback/usenet.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { etherPlay } from "../src/testing/ether-play.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { MemoryHost, type FakeSourcesOptions } from "../src/testing/memory-host.ts";

const realScenes = JSON.parse(
  await readFile(new URL("./fixtures/stashdb-2026-11-19/query-scenes-page.json", import.meta.url), "utf8"),
).data.queryScenes.scenes as StashScene[];

const T = 1_800_000_000_000;
const item = sceneToItem({
  ...realScenes[0]!, id: "a3f0c2d4-0000-4000-8000-000000000051", title: "Corrupting Abstinence", release_date: "2026-11-17", code: null, duration: 0,
  studio: { id: "s1", name: "Brazzers Exxtra", parent: null },
  performers: [{ as: null, performer: { id: "p1", name: "Nomi Carter", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
} as StashScene, false);
const name = (p: string) => `BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX ${p} MP4-WRB`;
const BEST: Candidate = { title: name("2160p"), nzbRef: "https://nzb/best", indexer: "nzbgeek", score: 10 };
const NEXT: Candidate = { title: name("1080p"), nzbRef: "https://nzb/next", indexer: "nzbgeek", score: 5 };

interface Source {
  tier?: number;
  release: { nzbRef?: string };
}
interface Answer {
  sources?: Source[];
  pending?: boolean;
}

function hostWith(found: Candidate[], usenet: NonNullable<FakeSourcesOptions["usenet"]> = {}, debrid: Pick<FakeSourcesOptions, "cached" | "cachedOnly"> = {}) {
  const calls: Array<Record<string, unknown>> = [];
  const search = () => found.map((c) => ({ ...c })) as unknown as Array<Record<string, unknown>>;
  const host = new MemoryHost({ sources: { calls, search, usenet, ...debrid } });
  host.kinds!.upsert(KIND, [item]);
  return { host, calls };
}

const play = async (host: MemoryHost, now: number) => (await resolve(host, { item }, now)) as Answer;
const handed = (a: Answer) => (a.sources ?? []).map((s) => [s.release.nzbRef, Math.floor((s.tier ?? 0) / 100)]);
const availability = (host: MemoryHost) => (host.storedItems(KIND).find((i) => i.id === item.id)!.fields as { availability?: string }).availability;
/** Room for one more Usenet check this minute (Ether's 20 a minute, as the add-on counts it). */
const roomForOne = (host: MemoryHost) => new CheckLedger(host.kv).record(T - 10_000, USENET_CHECKS_KEPT_PER_MINUTE - 1);

describe("a Play that has to search", () => {
  it("is handed the search's NZBs before any check finishes, never checked, in the second tier", async () => {
    const { host } = hostWith([BEST, NEXT]);
    assert.equal((await play(host, T)).pending, true, "nothing stored: the search runs");
    // The moment the job asks its first Usenet check, the Play asking again is answered.
    let atFirstCheck: Answer | undefined;
    const sources = (host as unknown as { sources: { resolve: (q: Record<string, unknown>) => unknown } }).sources;
    const base = sources.resolve.bind(sources);
    sources.resolve = async (q) => {
      if (q.kind === "usenet_check" && !atFirstCheck) atFirstCheck = await play(host, T + 1000);
      return base(q);
    };
    await prepare(host, { item }, T + 1000);
    assert.equal(atFirstCheck?.pending, undefined, "not waiting for the check");
    assert.deepEqual(handed(atFirstCheck!), [[BEST.nzbRef, 2], [NEXT.nzbRef, 2]]);
  });

  it("lifts a good NZB into the first tier and makes the Scene Available as its check lands, the rest still handed", async () => {
    const { host, calls } = hostWith([BEST, NEXT]);
    await roomForOne(host);
    const step = await prepare(host, { item }, T);
    assert.equal(step.done, false, "waiting for Ether's minute for the next check");
    assert.equal(calls.filter((c) => c.kind === "usenet_check").length, 1, "within the 20 a minute: one check");
    assert.equal(availability(host), "yes", "Available on the good verdict, before the job ends");
    assert.deepEqual(handed(await play(host, T + 1000)), [[BEST.nzbRef, 1], [NEXT.nzbRef, 2]]);
  });

  it("puts aside an NZB its check finds incomplete after the hand-over: the next Play is not handed it", async () => {
    const { host } = hostWith([BEST, NEXT], { bad: [BEST.nzbRef!] });
    await roomForOne(host);
    const step = await prepare(host, { item }, T);
    assert.equal(step.done, false);
    assert.deepEqual(handed(await play(host, T + 1000)), [[NEXT.nzbRef, 2]]);
    assert.notEqual(availability(host), "yes", "nothing checked good yet");
    // The job ends: the rest is checked, and the bad one stays out.
    let now = T + 61_000;
    for (let i = 0; i < 20; i++) {
      const s: PrepareStep = await prepare(host, { item }, now);
      if (s.done) break;
      now += s.continueInMs ?? 1000;
    }
    const record = await new ReleaseStore(host).get(item.id);
    assert.deepEqual(record!.releases.map((c) => c.nzbRef), [NEXT.nzbRef]);
    assert.equal(availability(host), "yes");
  });
});

describe("a check's verdicts, written to the stored record as they land (play-tiers decision 19)", () => {
  it("hand a Play during a running check the NZB the job has just found good, in tier 1, though the record is one the job did not write", async () => {
    // The record as the recent-release feed left it: the NZB never checked, nothing handed over yet.
    // Prepared ahead's job searches it again and checks; its hand-over leaves such a record alone.
    const { host, calls } = hostWith([BEST, NEXT]);
    await new ReleaseStore(host).update(item.id, () => ({ releases: [{ ...BEST }], checkedAt: T - 86_400_000 }));
    await roomForOne(host);
    const step = await prepare(host, { item }, T);
    assert.equal(step.done, false, "waiting for Ether's minute for the next check");
    assert.equal(calls.filter((c) => c.kind === "usenet_check").length, 1);
    assert.deepEqual(handed(await play(host, T + 1000))[0], [BEST.nzbRef, 1]);
    assert.equal(availability(host), "yes", "Available on the good verdict, before the job ends");
  });

  it("put aside an NZB found incomplete in that record at once", async () => {
    const { host } = hostWith([BEST, NEXT], { bad: [BEST.nzbRef!] });
    await new ReleaseStore(host).update(item.id, () => ({ releases: [{ ...BEST }, { ...NEXT }], checkedAt: T - 86_400_000 }));
    await roomForOne(host);
    assert.equal((await prepare(host, { item }, T)).done, false);
    assert.deepEqual(handed(await play(host, T + 1000)), [[NEXT.nzbRef, 2]]);
  });
});

describe("a Scene stored with only torrents nobody holds (#853)", () => {
  const UNCACHED: Candidate = { title: name("2160p"), infoHash: "aa".repeat(20), seeders: 10, indexer: "x" };
  const NOW_HELD: Candidate = { title: name("1080p"), infoHash: "bb".repeat(20), seeders: 5, indexer: "x" };
  const searches = (calls: Array<Record<string, unknown>>) => calls.filter((c) => c.kind === "indexer_search").length;

  async function storedUncached(cachedOnly: boolean) {
    const { host, calls } = hostWith([NOW_HELD], {}, { cached: [NOW_HELD.infoHash!], cachedOnly });
    // Searched ten minutes ago, when only the uncached torrent was found and kept.
    await new ReleaseStore(host).update(item.id, () => ({ releases: [UNCACHED], checkedAt: T - 10 * 60_000 }));
    return { host, calls };
  }

  it("is answered with them and pending: under Cached torrents only none opens, the job searches afresh, and a torrent now held plays", async () => {
    const { host, calls } = await storedUncached(true);
    const answer = (await resolve(host, { item }, T)) as Answer & { job?: string };
    assert.deepEqual(handed(answer), [[undefined, 3]]);
    assert.equal(answer.pending, true);
    const outcome = etherPlay(answer, { cached: [NOW_HELD.infoHash!], cachedOnly: true });
    assert.ok("job" in outcome, "Ether starts the pending job when every source failed as not cached");
    let now = T + 1000;
    for (let i = 0; i < 30; i++) {
      const s: PrepareStep = await prepare(host, { item }, now);
      if (s.done) break;
      now += s.continueInMs ?? 1000;
    }
    assert.ok(searches(calls) > 0, "searched again, though the last search was ten minutes ago");
    const again = etherPlay(await resolve(host, { item }, now + 1000), { cached: [NOW_HELD.infoHash!], cachedOnly: true });
    assert.equal("plays" in again && again.plays.release?.infoHash, NOW_HELD.infoHash);
  });

  it("with Cached torrents only off, has Ether download one, and searches nothing", async () => {
    const { host, calls } = await storedUncached(false);
    const outcome = etherPlay(await resolve(host, { item }, T), { cached: [NOW_HELD.infoHash!], cachedOnly: false });
    assert.equal("queued" in outcome && outcome.queued.release?.infoHash, UNCACHED.infoHash);
    assert.equal(searches(calls), 0);
  });
});
