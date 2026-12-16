// Favourites' NZB Packs checked on Usenet within the day's allowance (pack-favourites-match ticket
// 04, `src/playback/pack-favourites.ts`, `src/playback/pack-checks.ts`): a Scene Matched in an NZB
// Pack is stored unchecked and becomes Available once a Usenet check with a probe finds its own file
// complete and of the Scene's length; the day's background checks go to the feed first, then to
// Scenes not yet Available, newest first. An extra version is never checked (play-tiers ticket 06).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import type { ReleaseFile } from "../src/host.ts";
import { FEED_STATE_KEY } from "../src/playback/feed.ts";
import { packFavouritesWanted, packFavouritesStep } from "../src/playback/pack-favourites.ts";
import { sourceIdOf } from "../src/playback/choice.ts";
import { resolve } from "../src/playback/resolve.ts";
import { prepare } from "../src/testing/job-clock.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const T = Date.UTC(2027, 0, 10, 6, 0, 0);
const DAY = 86_400_000;
const STUDIO = "a1000000-0000-4000-8000-000000000001";
const NZB = "https://nzb.example/pack-1";
const HASH = "5".repeat(40);
const studio = { id: STUDIO, name: "WowGirls", parent: null };

let n = 0;
function scene(title: string, date: string, opts: Partial<StashScene> = {}): StashScene {
  n++;
  return { ...FakeStashDB.scene(n, T - n * 1000), id: `d${String(n).padStart(7, "0")}-0000-4000-8000-000000000000`, title, release_date: date, studio, duration: 1800, ...opts };
}

const files = (...paths: string[]): ReleaseFile[] => paths.map((path, index) => ({ index, path, size: 1e9 + index }));
const nameOf = (s: StashScene) => `WowGirls.${s.release_date!.slice(2).replace(/-/g, ".")}.${s.title!.replace(/ /g, ".")}.mp4`;

interface Setup {
  packFiles: ReleaseFile[];
  scenes: StashScene[];
  /** Running times a probe reads, by file index; any other file reads the Scene's 1800 s. */
  lengths?: Record<number, number>;
  bad?: boolean;
  perDay?: number;
  /** Files whose running time a probe cannot read (Ether's `probeError`). */
  unprobed?: number[];
  /** Files a probe reads without a running time (no `durationSec`). */
  noLength?: number[];
  /** Files Ether finds no such file for: their check answers "not available yet". */
  unfindable?: number[];
  /** Usenet set up but not serving: every check answers "not available yet". */
  off?: boolean;
}

function setup(opts: Setup) {
  const calls: Array<Record<string, unknown>> = [];
  const clock = { now: T };
  const pack = { title: "WowGirls.2023.SiteRip.XXX.MegaPACK", nzbRef: NZB, indexer: "x" };
  const probe: Record<string, { durationSec?: number; width?: number }> = {};
  for (const f of opts.packFiles) {
    if (opts.unprobed?.includes(f.index)) continue;
    probe[`${NZB}#${f.index}`] = opts.noLength?.includes(f.index) ? { width: 1920 } : { durationSec: opts.lengths?.[f.index] ?? 1800 };
  }
  const host = new MemoryHost({
    sources: {
      calls,
      search: (q: string) => (q === "WowGirls siterip" ? [pack] : []),
      nzbFiles: { [NZB]: opts.packFiles },
      usenet: { probe, ...(opts.bad ? { bad: [NZB] } : {}), fail: (opts.unfindable ?? []).map((i) => `${NZB}#${i}`), off: opts.off, daily: { perDay: opts.perDay ?? 20, now: () => clock.now } },
    },
  });
  host.kv.put("favourites/viewer-1", JSON.stringify({ studio: [STUDIO], performer: [] }));
  const db = new FakeStashDB();
  db.scenes = opts.scenes;
  for (const s of opts.scenes) host.kinds!.upsert(KIND, [sceneToItem(s, false)]);
  const checks = () => calls.filter((c) => c.kind === "usenet_check");
  const checkedFiles = () => checks().map((c) => (c.candidate as Candidate).fileIndex);
  return { host, db, clock, calls, checks, checkedFiles, pack };
}

/** One job run as Ether drives it; `clock.now` moves with each call's wait. */
async function run(host: MemoryHost, db: FakeStashDB, clock: { now: number }) {
  const steps = [];
  let body: { continuation?: unknown } = {};
  for (let i = 0; i < 500; i++) {
    const step = await packFavouritesStep(host, clock.now, db, body);
    steps.push(step);
    if (step.done) return steps;
    body = { continuation: step.continuation };
    clock.now += step.continueInMs ?? 1000;
  }
  assert.fail("the run does not end");
}

const availability = (host: MemoryHost, id: string) => (host.storedItems(KIND).find((i) => i.id === id)?.fields as { availability?: string } | undefined)?.availability;
const releasesOf = async (host: MemoryHost, id: string) => (await new ReleaseStore(host).get(id))?.releases ?? [];

describe("favourites' NZB Packs checked on Usenet", () => {
  it("makes a Scene Available once a probed check finds its own file complete and of its length", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const b = scene("Garden Party", "2023-06-12");
    const { host, db, clock, checks } = setup({ scenes: [a, b], packFiles: files(nameOf(a), nameOf(b)) });
    const steps = await run(host, db, clock);
    assert.equal(availability(host, a.id), "yes");
    assert.equal(availability(host, b.id), "yes");
    const asked = checks().map((c) => ({ probe: c.probe, fileIndex: (c.candidate as Candidate).fileIndex }));
    assert.deepEqual(asked.sort((x, y) => x.fileIndex! - y.fileIndex!), [{ probe: true, fileIndex: 0 }, { probe: true, fileIndex: 1 }], "one check a file, each naming it");
    const [r] = await releasesOf(host, a.id);
    assert.equal(r?.file, nameOf(a));
    assert.equal(r?.usenetOk, true);
    assert.match(steps.at(-1)!.progress, /2 Scenes made Available/);
  });

  it("puts aside a wrong-length file alone and checks the Pack's next Matching file for the Scene", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, clock, checkedFiles } = setup({
      scenes: [a],
      // The larger file goes first; it is a trailer.
      packFiles: files("WowGirls.23.05.01.Sunny.Smile.720p.mp4", "WowGirls.23.05.01.Sunny.Smile.2160p.mp4"),
      lengths: { 1: 120 },
    });
    await run(host, db, clock);
    assert.deepEqual(checkedFiles(), [1, 0]);
    const record = await new ReleaseStore(host).get(a.id);
    assert.deepEqual(record!.releases.map((r) => r.file), ["WowGirls.23.05.01.Sunny.Smile.720p.mp4"]);
    assert.equal(record!.putAside?.size, 1, "the trailer alone put aside");
    assert.equal(availability(host, a.id), "yes");
  });

  it("leaves a Scene as it was when its file's articles are missing, that file put aside for good (decision 35)", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, clock, checks } = setup({ scenes: [a], packFiles: files(nameOf(a)), bad: true });
    await run(host, db, clock);
    assert.equal(checks().length, 1);
    assert.equal(availability(host, a.id), "no");
    assert.deepEqual(await releasesOf(host, a.id), []);
    const record = await new ReleaseStore(host).get(a.id);
    const kept = { title: "WowGirls.2023.SiteRip.XXX.MegaPACK", nzbRef: NZB, file: nameOf(a), fileIndex: 0 } as Candidate;
    assert.equal(record!.putAside!.has(kept, clock.now), true, "that file put aside now");
    assert.equal(record!.putAside!.has(kept, clock.now + 31 * 60_000), true, "and after Ether's bad verdict lapses");
  });

  it("puts aside a file Ether cannot find for 30 minutes and goes on to the next Scene; today's checks are not spent", async () => {
    const a = scene("Sunny Smile", "2023-06-12");
    const b = scene("Garden Party", "2023-05-01");
    const { host, db, clock, checks, checkedFiles } = setup({ scenes: [a, b], packFiles: files(nameOf(a), nameOf(b)), unfindable: [0] });
    const steps = await run(host, db, clock);
    assert.equal(checks().some((c) => (c.candidate as Candidate).fileIndex === undefined), false, "never the whole NZB");
    assert.ok(checkedFiles().includes(1), "the next Scene's file checked");
    assert.equal(availability(host, b.id), "yes");
    assert.deepEqual(checkedFiles().filter((i) => i === 0), [0], "that file asked once");
    assert.notEqual(availability(host, a.id), "yes");
    const record = await new ReleaseStore(host).get(a.id);
    const kept = { title: "WowGirls.2023.SiteRip.XXX.MegaPACK", nzbRef: NZB, file: nameOf(a), fileIndex: 0 } as Candidate;
    assert.equal(record!.putAside!.has(kept, clock.now), true, "that file put aside for 30 minutes (decision 44)");
    assert.equal(record!.putAside!.has(kept, clock.now + 31 * 60_000), false);
    assert.ok(steps.some((st) => /is not a file Ether finds in its NZB/.test(st.progress)), "said as it is, not as incomplete");
  });

  it("waits for the next UTC day when Usenet is not serving: one file and another of its Pack asked, no more", async () => {
    const a = scene("Sunny Smile", "2023-06-12");
    const b = scene("Garden Party", "2023-05-01");
    const { host, db, clock, checks } = setup({ scenes: [a, b], packFiles: files(nameOf(a), nameOf(b)), off: true });
    await run(host, db, clock);
    assert.deepEqual(checks().map((c) => (c.candidate as Candidate).fileIndex ?? "whole"), [0, 1]);
    assert.equal(availability(host, b.id), "no");
  });

  it("checks Scenes not yet Available, newest first, and never an extra version; the rest wait for the next UTC day", async () => {
    const a1 = scene("First Light", "2023-01-01");
    const n2 = scene("Second Wind", "2023-03-01");
    const v3 = scene("Third Time", "2023-02-01");
    const v4 = scene("Fourth Wall", "2023-04-01");
    const n5 = scene("Fifth Gear", "2023-05-01");
    const all = [a1, n2, v3, v4, n5];
    const { host, db, clock, checkedFiles } = setup({ scenes: all, packFiles: files(...all.map(nameOf)), perDay: 2 });
    for (const v of [v3, v4]) {
      const own: Candidate = { title: `WowGirls.${v.release_date}.1080p`, infoHash: HASH, cached: true };
      await new ReleaseStore(host).update(v.id, () => ({ releases: [own], checkedAt: T - DAY }));
      host.kinds!.upsert(KIND, [sceneToItem(v, true)]);
    }
    await run(host, db, clock);
    // The third is the one Ether refused: the day's two were spent.
    assert.deepEqual(checkedFiles(), [4, 1, 0]);
    for (const s of [n5, n2]) assert.equal(availability(host, s.id), "yes", s.title!);
    assert.equal(availability(host, a1.id), "no");

    assert.equal(await packFavouritesWanted(host, clock.now + 60_000), false, "nothing more today");
    clock.now = Date.UTC(2027, 0, 11, 0, 5);
    assert.equal(await packFavouritesWanted(host, clock.now), true, "the next UTC day");
    await run(host, db, clock);
    assert.deepEqual(checkedFiles(), [4, 1, 0, 0], "the rest in the same order");
    assert.equal(availability(host, a1.id), "yes");
    const extra = (await releasesOf(host, v4.id)).find((r) => r.nzbRef);
    assert.equal(extra?.file, nameOf(v4), "an extra version is stored, never checked (play-tiers decision 13)");
    assert.equal(extra?.usenetOk, undefined);
  });

  it("leaves the day's checks to the feed while it has releases waiting", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, clock, checks } = setup({ scenes: [a], packFiles: files(nameOf(a)) });
    await host.kv.put(FEED_STATE_KEY, JSON.stringify({ v: 1, seen: [], queue: [{ title: "Studio.27.01.09.Some.One.XXX", nzbRef: "https://nzb.example/feed" }], polledAt: clock.now }));
    await run(host, db, clock);
    assert.equal(checks().length, 0);
    assert.equal(availability(host, a.id), "no");
    await host.kv.put(FEED_STATE_KEY, JSON.stringify({ v: 1, seen: [], queue: [], polledAt: clock.now }));
    assert.equal(await packFavouritesWanted(host, clock.now), true);
    await run(host, db, clock);
    assert.equal(checks().length, 1);
    assert.equal(availability(host, a.id), "yes");
  });

  it("offers an unchecked extra version at Play, which checks it if picked", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, clock } = setup({ scenes: [a], packFiles: files(nameOf(a)), perDay: 0 });
    const own: Candidate = { title: "WowGirls.23.05.01.Sunny.Smile.1080p", infoHash: HASH, cached: true };
    await new ReleaseStore(host).update(a.id, () => ({ releases: [own], checkedAt: T - DAY }));
    host.kinds!.upsert(KIND, [sceneToItem(a, true)]);
    await run(host, db, clock);
    const extra = (await releasesOf(host, a.id)).find((r) => r.nzbRef)!;
    assert.equal(extra?.usenetOk, undefined, "unchecked: the day's checks were spent");
    const item = host.storedItems(KIND).find((i) => i.id === a.id)!;
    const answer = (await resolve(host, { item, source: sourceIdOf(extra) }, clock.now)) as { sources: Array<{ release?: { nzbRef?: string; fileIndex?: number } }> };
    assert.equal(answer.sources.length, 1, "the picked version alone, for Ether to check as it opens it");
    assert.equal(answer.sources[0]!.release?.fileIndex, 0);
  });

  it("hands a whole-Scene Play an unchecked extra version at once, after the cached torrent, with no check (ADR 0007)", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, clock, checks } = setup({ scenes: [a], packFiles: files(nameOf(a)), perDay: 0 });
    const own: Candidate = { title: "WowGirls.23.05.01.Sunny.Smile.1080p", infoHash: HASH, cached: true };
    // Searched just now (no revisit asks the debrid service again).
    await new ReleaseStore(host).update(a.id, () => ({ releases: [own], checkedAt: T }));
    host.kinds!.upsert(KIND, [sceneToItem(a, true)]);
    await run(host, db, clock);
    assert.equal(checks().length, 0, "an extra version gets no background check");
    const item = host.storedItems(KIND).find((i) => i.id === a.id)!;
    const answer = (await resolve(host, { item }, clock.now)) as { pending?: boolean; sources: Array<{ tier?: number; release?: { nzbRef?: string; infoHash?: string; fileIndex?: number } }> };
    assert.equal(answer.pending, undefined);
    assert.deepEqual(answer.sources.map((s) => (s.release?.nzbRef ? "nzb" : "torrent")), ["torrent", "nzb"], "the unchecked Pack file after the torrent");
    assert.equal(answer.sources[1]!.release?.fileIndex, 0);
    assert.notEqual(answer.sources[0]!.tier, answer.sources[1]!.tier, "Ether may not put it first");
    assert.equal(checks().length, 0, "no check at Play");
  });

  it("hands Ether a Pack file never checked, in a Scene with no cached torrent, at once (ADR 0007)", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    // No check can be made today.
    const { host, db, clock } = setup({ scenes: [a], packFiles: files(nameOf(a)), perDay: 0 });
    await run(host, db, clock);
    const itemOf = () => host.storedItems(KIND).find((i) => i.id === a.id)!;
    const answer = (await resolve(host, { item: itemOf() }, clock.now)) as { pending?: boolean; sources?: Array<{ release?: { nzbRef?: string; fileIndex?: number } }> };
    assert.equal(answer.pending, undefined, "no wait for a check");
    assert.deepEqual(answer.sources?.map((s) => s.release?.fileIndex), [0], "the Pack file, for Ether to open");
  });

  it("gives each Scene its own file inside an archive set, though the set's files share one index, and leaves it to Play", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const b = scene("Garden Party", "2023-06-12");
    const set: ReleaseFile = {
      index: 0,
      path: "WowGirls.SiteRip.part01.rar",
      size: 5e9,
      members: [
        { path: nameOf(a), size: 2e9, stored: true },
        { path: nameOf(b), size: 1e9, stored: true },
      ],
    } as ReleaseFile;
    const { host, db, clock, checks } = setup({ scenes: [a, b], packFiles: [set] });
    await run(host, db, clock);
    assert.equal((await releasesOf(host, a.id))[0]?.file, nameOf(a));
    assert.equal((await releasesOf(host, b.id))[0]?.file, nameOf(b));
    // A probe cannot name a file inside an archive set, and the article check is the whole NZB's:
    // no background check could say the file is the Scene's, so Play decides.
    assert.equal(checks().length, 0, "no background check");
    assert.equal(availability(host, a.id), "no");
    assert.equal(availability(host, b.id), "no");
    assert.equal((await releasesOf(host, a.id))[0]?.usenetOk, undefined, "stored unchecked");
  });
  it("leaves a Scene's record as it was before the Match when its file is incomplete or the Pack is put aside", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const b = scene("Garden Party", "2023-06-12");
    // b's file is a trailer, and the Pack has no other file of b's.
    const { host, db, clock } = setup({ scenes: [a, b], packFiles: files(nameOf(a), nameOf(b)), lengths: { 1: 120 } });
    const searchedBefore = { releases: [], checkedAt: T - 3 * DAY };
    await new ReleaseStore(host).update(a.id, () => searchedBefore);
    host.sources = { resolve: ((real) => (q: Parameters<typeof real>[0]) => (q.kind === "usenet_check" && (q.candidate as Candidate).fileIndex === 0 ? { candidates: [{ nzbRef: NZB, usenetCheck: { available: false, checked: 32, missing: 9 } }] } : real(q)))(host.sources!.resolve) };
    await run(host, db, clock);
    const ra = await new ReleaseStore(host).get(a.id);
    assert.deepEqual({ releases: ra!.releases, checkedAt: ra!.checkedAt }, searchedBefore, "incomplete: as before");
    const rb = await new ReleaseStore(host).get(b.id);
    assert.deepEqual(rb?.releases ?? [], []);
    assert.equal(rb?.checkedAt ?? 0, 0, "put aside: never searched, as before");
    // So a Play searches, rather than answering that nothing was found.
    const item = host.storedItems(KIND).find((i) => i.id === b.id)!;
    const answer = (await resolve(host, { item }, clock.now)) as { pending?: boolean };
    assert.equal(answer.pending, true);
  });

  it("decides a check's place by whether its Scene is Available when it is picked", async () => {
    const older = scene("Older One", "2023-01-01");
    const newer = scene("Newer One", "2023-03-01");
    const lost = scene("Lost One", "2023-05-01");
    const all = [older, newer, lost];
    const { host, db, clock, checkedFiles } = setup({ scenes: all, packFiles: files(...all.map(nameOf)) });
    const torrent = (s: StashScene): Candidate => ({ title: `WowGirls.${s.release_date}.1080p`, infoHash: HASH, cached: true });
    await new ReleaseStore(host).update(lost.id, () => ({ releases: [torrent(lost)], checkedAt: T - DAY }));
    host.kinds!.upsert(KIND, [sceneToItem(lost, true)]);
    // The feed holds the day's checks until the Matching is done.
    await host.kv.put(FEED_STATE_KEY, JSON.stringify({ v: 1, seen: [], queue: [{ title: "x", nzbRef: "https://nzb.example/feed" }], polledAt: clock.now }));
    await run(host, db, clock);
    assert.deepEqual(checkedFiles(), []);
    // Since queued: newer became Available another way, and lost's torrent left the debrid cache.
    const store = new ReleaseStore(host);
    await store.update(newer.id, (r) => ({ ...r, releases: [torrent(newer), ...r.releases] }));
    await store.update(lost.id, (r) => ({ ...r, releases: r.releases.filter((r) => !r.infoHash) }));
    await host.kv.put(FEED_STATE_KEY, JSON.stringify({ v: 1, seen: [], queue: [], polledAt: clock.now }));
    await run(host, db, clock);
    assert.deepEqual(checkedFiles(), [2, 0], "not Available now, newest first; the one Available now is held, never checked");
  });

  it("never counts an extra version's unchecked file as starting, though a Play once checked the Scene's NZBs", async () => {
    const older = scene("Older One", "2023-01-01");
    const middle = scene("Middle One", "2023-03-01");
    const lost = scene("Lost One", "2023-05-01");
    const all = [older, middle, lost];
    const { host, db, clock, checkedFiles } = setup({ scenes: all, packFiles: files(...all.map(nameOf)), perDay: 1 });
    // A Play's job finished for lost; it is Available on a torrent.
    const torrent: Candidate = { title: "WowGirls.2023-05-01.1080p", infoHash: HASH, cached: true };
    await new ReleaseStore(host).update(lost.id, () => ({ releases: [torrent], checkedAt: T - DAY }));
    host.kinds!.upsert(KIND, [sceneToItem(lost, true)]);
    await run(host, db, clock);
    // The second is the one Ether refused: the day's one was spent.
    assert.deepEqual(checkedFiles(), [1, 0]);
    // The torrent left the debrid cache: lost's Pack file, never checked, does not start now.
    const store = new ReleaseStore(host);
    const record = (await store.get(lost.id))!;
    await store.update(lost.id, () => ({ ...record, releases: record.releases.filter((r) => !r.infoHash) }));
    clock.now = Date.UTC(2027, 0, 11, 0, 5);
    await run(host, db, clock);
    assert.deepEqual(checkedFiles(), [1, 0, 2, 0], "lost's check goes ahead of older's, newest first");
    assert.equal(availability(host, lost.id), "yes", "made Available by its own check");
  });

  it("leaves a file whose running time a probe cannot read unchecked, for Play", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, clock, checks } = setup({ scenes: [a], packFiles: files(nameOf(a)), unprobed: [0] });
    await run(host, db, clock);
    assert.equal(checks().length, 1);
    assert.equal(availability(host, a.id), "no");
    assert.equal((await releasesOf(host, a.id))[0]?.usenetOk, undefined);
  });
  it("leaves a file whose probe reads no running time unchecked, for Play", async () => {
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, clock, checks } = setup({ scenes: [a], packFiles: files(nameOf(a)), noLength: [0] });
    await run(host, db, clock);
    assert.equal(checks().length, 1);
    assert.equal(availability(host, a.id), "no");
    assert.equal((await releasesOf(host, a.id))[0]?.usenetOk, undefined);
  });
  it("leaves a file unchecked, for Play, when StashDB gives its Scene no running time", async () => {
    const a = scene("Sunny Smile", "2023-05-01", { duration: undefined });
    const { host, db, clock, checks } = setup({ scenes: [a], packFiles: files(nameOf(a)) });
    await run(host, db, clock);
    assert.equal(checks().length, 1);
    assert.equal(availability(host, a.id), "no");
    assert.equal((await releasesOf(host, a.id))[0]?.usenetOk, undefined);
  });
  it("takes a file from a Scene that lost it before that file's check waiting is asked, so the Scene is never made Available by it", async () => {
    // Alone, b Matches the file by its day and the Studio; a, gained later, by its title too.
    const b = scene("Morning Light", "2023-05-01");
    const a = scene("Sunny Smile", "2023-05-01");
    const { host, db, clock, checkedFiles } = setup({ scenes: [b], packFiles: files(nameOf(a)) });
    const feed = (queue: unknown[]) => host.kv.put(FEED_STATE_KEY, JSON.stringify({ v: 1, seen: [], queue, polledAt: clock.now }));
    // The feed holds the day's checks: b's file waits.
    await feed([{ title: "x", nzbRef: "https://nzb.example/feed" }]);
    await run(host, db, clock);
    assert.deepEqual(checkedFiles(), []);
    db.scenes.push(a);
    host.kinds!.upsert(KIND, [sceneToItem(a, false)]);
    const madeAvailable: string[] = [];
    const kinds = host.kinds!;
    const upsert = kinds.upsert.bind(kinds);
    kinds.upsert = (async (kind: string, items: { id: string; fields?: { availability?: string } }[]) => {
      for (const i of items) if (i.fields?.availability === "yes") madeAvailable.push(i.id);
      return upsert(kind, items as never);
    }) as typeof kinds.upsert;
    clock.now += 8 * DAY;
    // The next pass weighs a against b; the feed's releases are Matched in the meantime.
    let body: { continuation?: unknown } = {};
    for (let i = 0; i < 500; i++) {
      const step = await packFavouritesStep(host, clock.now, db, body);
      body = { continuation: step.continuation };
      clock.now += step.continueInMs ?? 1000;
      if (/new Scenes against/.test(step.progress)) break;
    }
    await feed([]);
    await run(host, db, clock);
    assert.ok(!madeAvailable.includes(b.id), "b never made Available by a file it lost");
    assert.deepEqual(await releasesOf(host, b.id), []);
    assert.equal(availability(host, b.id), "no");
    assert.equal(availability(host, a.id), "yes");
  });
  it("at Play, after a wrong length, takes none of the Pack's files the Match gave another Scene", async () => {
    // b's file: a Matches it by the day and the Studio, b by its title too.
    const a = scene("Sunny Smile", "2023-05-01");
    const b = scene("Morning Light", "2023-05-01");
    const { host, db, clock } = setup({ scenes: [a, b], packFiles: files(nameOf(a), nameOf(b)), lengths: { 0: 120 } });
    // The feed holds the day's checks: the Matched files are left for Play.
    await host.kv.put(FEED_STATE_KEY, JSON.stringify({ v: 1, seen: [], queue: [{ title: "x", nzbRef: "https://nzb.example/feed" }], polledAt: clock.now }));
    await run(host, db, clock);
    assert.equal((await releasesOf(host, a.id))[0]?.file, nameOf(a));
    const item = host.storedItems(KIND).find((i) => i.id === a.id)!;
    for (let i = 0; i < 50; i++) {
      const step = await prepare(host, { item }, clock.now);
      if (step.done) break;
      clock.now += step.continueInMs ?? 1000;
    }
    assert.ok(!(await releasesOf(host, a.id)).some((r) => r.file === nameOf(b)), "not b's file");
    assert.equal((await releasesOf(host, b.id))[0]?.file, nameOf(b), "b keeps its own");
  });
});
