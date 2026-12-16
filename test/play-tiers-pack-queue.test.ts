// The Pack check queue holds only Pack files whose check could make a Scene Available (play-tiers
// spec, "Pack check queue"; grilling notes decision 13): an extra version of an Available Scene is
// stored never checked and gets no check, Play hands it in the second tier; a Scene that leaves
// Available has its never-checked Pack files checked; a check that cannot be made ends, its file
// *couldn't be checked* (tier 1). Through the "Packs of Favourites" job, its last line, and `resolve`.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import type { ReleaseFile } from "../src/host.ts";
import { packFavouritesWanted, packFavouritesStep } from "../src/playback/pack-favourites.ts";
import { resolve } from "../src/playback/resolve.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const T = Date.UTC(2027, 0, 10, 6, 0, 0);
const STUDIO = "a1000000-0000-4000-8000-000000000001";
const NZB = "https://nzb.example/pack-1";
const HASH = "5".repeat(40);
const studio = { id: STUDIO, name: "WowGirls", parent: null };

let n = 0;
function scene(title: string, date: string): StashScene {
  n++;
  return { ...FakeStashDB.scene(n, T - n * 1000), id: `f${String(n).padStart(7, "0")}-0000-4000-8000-000000000000`, title, release_date: date, studio, duration: 1800 };
}

const nameOf = (s: StashScene) => `WowGirls.${s.release_date!.slice(2).replace(/-/g, ".")}.${s.title!.replace(/ /g, ".")}.mp4`;

/** A Studio Favourite with one NZB Pack holding a file of each Scene; `available` play from a cached torrent of their own. */
async function setup(scenes: StashScene[], available: StashScene[] = []) {
  const calls: Array<Record<string, unknown>> = [];
  const clock = { now: T };
  const packFiles: ReleaseFile[] = scenes.map((s, index) => ({ index, path: nameOf(s), size: 1e9 + index }));
  const probe: Record<string, { durationSec: number }> = {};
  for (const f of packFiles) probe[`${NZB}#${f.index}`] = { durationSec: 1800 };
  const host = new MemoryHost({
    sources: {
      calls,
      search: (q: string) => (q === "WowGirls siterip" ? [{ title: "WowGirls.2023.SiteRip.XXX.MegaPACK", nzbRef: NZB, indexer: "x" }] : []),
      nzbFiles: { [NZB]: packFiles },
      usenet: { probe, daily: { perDay: 20, now: () => clock.now } },
    },
  });
  host.kv.put("favourites/viewer-1", JSON.stringify({ studio: [STUDIO], performer: [] }));
  const db = new FakeStashDB();
  db.scenes = scenes;
  for (const s of scenes) host.kinds!.upsert(KIND, [sceneToItem(s, false)]);
  for (const s of available) {
    const own: Candidate = { title: `WowGirls.${s.release_date}.1080p`, infoHash: HASH, cached: true };
    // Searched just now: no revisit asks the debrid service again at Play.
    await new ReleaseStore(host).update(s.id, () => ({ releases: [own], checkedAt: T }));
    host.kinds!.upsert(KIND, [sceneToItem(s, true)]);
  }
  const checkedFiles = () => calls.filter((c) => c.kind === "usenet_check").map((c) => (c.candidate as Candidate).fileIndex);
  return { host, db, clock, checkedFiles };
}

/** One job run as Ether drives it; its last line. */
async function run(host: MemoryHost, db: FakeStashDB, clock: { now: number }): Promise<string> {
  let body: { continuation?: unknown } = {};
  for (let i = 0; i < 500; i++) {
    const step = await packFavouritesStep(host, clock.now, db, body);
    if (step.done) return step.progress;
    body = { continuation: step.continuation };
    clock.now += step.continueInMs ?? 1000;
  }
  assert.fail("the run does not end");
}

const availability = (host: MemoryHost, id: string) => (host.storedItems(KIND).find((i) => i.id === id)?.fields as { availability?: string } | undefined)?.availability;
const itemOf = (host: MemoryHost, id: string) => host.storedItems(KIND).find((i) => i.id === id)!;

interface Answer {
  pending?: boolean;
  sources?: Array<{ tier?: number; release: { nzbRef?: string; infoHash?: string; fileIndex?: number } }>;
}

describe("the Pack check queue", () => {
  it("gives a Pack file Matched to an Available Scene no check, and counts none waiting", async () => {
    const extra = scene("Sunny Smile", "2023-05-01");
    const fresh = scene("Garden Party", "2023-06-12");
    const { host, db, clock, checkedFiles } = await setup([extra, fresh], [extra]);
    const last = await run(host, db, clock);
    assert.deepEqual(checkedFiles(), [1], "the Scene not Available alone");
    assert.equal(last, "1 pack listed for 1 favourite, 1 Scene made Available, 1 version added.", "no check waiting");
    // Play hands the extra version in the second tier, after the cached torrent.
    const answer = (await resolve(host, { item: itemOf(host, extra.id) }, clock.now)) as Answer;
    assert.deepEqual(answer.sources!.map((s) => (s.release.nzbRef ? `nzb#${s.release.fileIndex}` : "torrent")), ["torrent", "nzb#0"]);
    assert.ok(answer.sources![1]!.tier! >= 200 && answer.sources![1]!.tier! < 300, "tier 2");
  });

  it("checks a Scene's never-checked Pack file once the Scene leaves Available", async () => {
    const lost = scene("Sunny Smile", "2023-05-01");
    const { host, db, clock, checkedFiles } = await setup([lost], [lost]);
    await run(host, db, clock);
    assert.deepEqual(checkedFiles(), []);
    // The torrent left the debrid cache: the Scene no longer starts at once.
    const store = new ReleaseStore(host);
    const record = (await store.get(lost.id))!;
    await store.update(lost.id, () => ({ ...record, releases: record.releases.filter((r) => !r.infoHash) }));
    clock.now = Date.UTC(2027, 0, 11, 0, 5);
    assert.equal(await packFavouritesWanted(host, clock.now), true);
    await run(host, db, clock);
    assert.deepEqual(checkedFiles(), [0]);
    assert.equal(availability(host, lost.id), "yes", "made Available by its own check");
  });

  it("ends a check that cannot be made, its file couldn't be checked: the Scene is Available and Play hands it in tier 1", async () => {
    const a = scene("Morning Light", "2023-05-01");
    const { host, db, clock, checkedFiles } = await setup([a]);
    host.sources = {
      resolve: ((real) => (q: Parameters<typeof real>[0]) => {
        if (q.kind !== "usenet_check") return real(q);
        real(q);
        throw new Error("indexer: could not fetch NZB");
      })(host.sources!.resolve),
    };
    const last = await run(host, db, clock);
    assert.deepEqual(checkedFiles(), [0, 0, 0], "asked three times");
    assert.doesNotMatch(last, /waiting/, "it left the queue");
    assert.equal(availability(host, a.id), "yes");
    const answer = (await resolve(host, { item: itemOf(host, a.id) }, clock.now)) as Answer;
    assert.equal(answer.pending, undefined);
    assert.deepEqual(answer.sources!.map((s) => s.release.fileIndex), [0]);
    assert.ok(answer.sources![0]!.tier! < 200, "tier 1");
    clock.now = Date.UTC(2027, 0, 11, 0, 5);
    assert.equal(await packFavouritesWanted(host, clock.now), false, "not asked again the next day");
  });
});
