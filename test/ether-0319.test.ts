// What the add-on takes from Ether v0.3.19 (2026-11-24): the Scene's running time on Play's sources
// (#712), searches that answer with the fastest indexers (#733), Usenet checks from jobs within a
// daily allowance (#735), and a prewarmed Scene's first torrent probed for its running time.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { checkLength } from "../src/playback/length-check.ts";
import { EMPTY_TTL_MS, packSearch } from "../src/playback/pack-search-cache.ts";
import { lengthTolerance, resolve, toSource } from "../src/playback/resolve.ts";
import { FIRST_RESULTS, type Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { checkForScene } from "../src/playback/usenet.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const real = (JSON.parse(await readFile(new URL("./fixtures/stashdb-2026-11-19/query-scenes-page.json", import.meta.url), "utf8")).data.queryScenes.scenes as StashScene[])[0]!;
const NOW = 1_800_000_000_000;
const TORRENT: Candidate = { title: "Studio.26.01.01.Scene.1080p", infoHash: "a".repeat(40), cached: true };

function hostWith(answer: (q: Record<string, unknown>) => unknown) {
  const host = new MemoryHost();
  const calls: Record<string, unknown>[] = [];
  (host as unknown as { sources: unknown }).sources = { resolve: (q: Record<string, unknown>) => (calls.push(q), answer(q)) };
  return { host, calls };
}

describe("the Scene's running time on Play's sources (#712)", () => {
  it("asks Ether to refuse a file more than 2% off the Scene's length, at least 30 seconds", () => {
    assert.equal(lengthTolerance(1800), 36);
    assert.equal(lengthTolerance(300), 30);
    const s = toSource(TORRENT, 1800) as { durationSec?: number; durationToleranceSec?: number };
    assert.equal(s.durationSec, 1800);
    assert.equal(s.durationToleranceSec, 36);
    assert.equal((toSource(TORRENT) as { durationSec?: number }).durationSec, undefined, "unknown length: no check");
  });

  it("puts it on every source a Play is answered with", async () => {
    const { host } = hostWith(() => ({ candidates: [] }));
    const item = { ...sceneToItem({ ...real, duration: 1500 }, false), id: "s1" };
    await new ReleaseStore(host).update("s1", () => ({ releases: [TORRENT], checkedAt: NOW }));
    const answer = (await resolve(host, { item }, NOW + 1000)) as { sources: { durationSec?: number }[] };
    assert.equal(answer.sources[0]?.durationSec, 1500);
  });
});

describe("searches that answer with the fastest indexers (#733)", () => {
  it("asks a pack search for first results, and keeps an answer with indexers still pending only an hour", async () => {
    let pending = true;
    const { host, calls } = hostWith(() => ({ candidates: [{ title: "Studio SiteRip", infoHash: "b".repeat(40) }], ...(pending ? { pending: [{ indexerId: "x", indexer: "Slow" }] } : {}) }));
    await packSearch(host, "Studio siterip", NOW);
    assert.equal(calls[0]!.firstResults, FIRST_RESULTS.firstResults);
    assert.equal(calls[0]!.timeoutMs, FIRST_RESULTS.timeoutMs);
    await packSearch(host, "Studio siterip", NOW + EMPTY_TTL_MS - 1);
    assert.equal(calls.length, 1, "kept within the hour");
    pending = false;
    await packSearch(host, "Studio siterip", NOW + EMPTY_TTL_MS + 1);
    assert.equal(calls.length, 2, "asked again after it, every indexer having answered by now");
    await packSearch(host, "Studio siterip", NOW + EMPTY_TTL_MS + 3_600_000);
    assert.equal(calls.length, 2, "a complete answer is kept a day");
  });

  it("waits for every indexer when nobody is waiting (the favourites' job)", async () => {
    const { host, calls } = hostWith(() => ({ candidates: [] }));
    await packSearch(host, "Studio megapack", NOW, { complete: true });
    assert.equal(calls[0]!.firstResults, undefined);
  });
});

describe("Usenet checks from jobs (#735)", () => {
  const nzb: Candidate = { title: "x", nzbRef: "https://nzb/1" };
  it("reads the day's allowance being spent as 'cannot check now', the per-minute limit as a short wait", async () => {
    const daily = hostWith(() => {
      throw new Error('plugins: rate_limited (429) {"retryAfterSec":43200,"retryAt":"2026-11-25T00:00:00Z"}');
    });
    assert.equal((await checkForScene(daily.host, nzb, undefined)).outcome, "unavailable");
    const minute = hostWith(() => {
      throw new Error('plugins: rate_limited (429) {"retryAfterSec":40}');
    });
    assert.equal((await checkForScene(minute.host, nzb, undefined)).outcome, "limited");
  });
});

describe("a prewarmed Scene's first torrent probed for its running time", () => {
  const item = { ...sceneToItem({ ...real, duration: 1800 }, true), id: "s2" };
  const other: Candidate = { title: "Studio.26.01.01.Scene.720p", infoHash: "c".repeat(40), cached: true };

  async function probed(seconds: number, releases: Candidate[]) {
    const host = new MemoryHost();
    host.kinds!.upsert("scene", [item]);
    const asked: unknown[] = [];
    (host as unknown as { media: unknown }).media = { probe: async (source: unknown) => (asked.push(source), { durationSec: seconds }) };
    await new ReleaseStore(host).update("s2", () => ({ releases, checkedAt: NOW }));
    const result = await checkLength(host, item);
    return { host, result, asked, record: await new ReleaseStore(host).get("s2") };
  }

  it("keeps a torrent within the Scene's length", async () => {
    const { result, record, asked } = await probed(1790, [TORRENT]);
    assert.equal(result.verdict, "fits");
    assert.equal(record!.releases.length, 1);
    assert.equal((asked[0] as { release: { infoHash?: string } }).release.infoHash, TORRENT.infoHash, "probed as the source Play hands over");
  });

  it("puts aside a trailer-length file, and the Scene stays Available while another release plays", async () => {
    const { result, record } = await probed(95, [TORRENT, other]);
    assert.equal(result.verdict, "wrong");
    assert.deepEqual(record!.releases.map((r) => r.infoHash), [other.infoHash]);
    assert.equal(record!.putAside!.size, 1);
  });

  it("marks the Scene not Available when the wrong one was all it had", async () => {
    const { host } = await probed(95, [TORRENT]);
    const stored = host.storedItems("scene").find((i) => i.id === "s2");
    assert.notEqual((stored?.fields as { availability?: string }).availability, "yes");
  });

  it("keeps the file's facts from the probe, shown in the Scene's file details, and probes once more for them", async () => {
    const host = new MemoryHost();
    host.kinds!.upsert("scene", [item]);
    let probes = 0;
    (host as unknown as { media: unknown }).media = { probe: async () => (probes++, { durationSec: 1790, width: 1280, height: 720, sizeBytes: 900_000_000, container: "matroska,webm" }) };
    const { lengthKey } = await import("../src/playback/length-check.ts");
    // Checked before its facts were kept: probed again, once.
    await new ReleaseStore(host).update("s2", () => ({ releases: [{ ...TORRENT, title: "Studio Scene" }], checkedAt: NOW, lengthChecked: lengthKey(TORRENT) }));
    assert.equal((await checkLength(host, item)).verdict, "fits");
    assert.equal((await checkLength(host, item)).verdict, "fits");
    assert.equal(probes, 1);
    const kept = (await new ReleaseStore(host).get("s2"))!.releases[0]!;
    assert.deepEqual(kept.probe, { width: 1280, height: 720, sizeBytes: 900_000_000, container: "matroska,webm" });
    assert.equal(kept.resolution, 720, "its height places it for the away cap");
    const { withReleaseFile } = await import("../src/stash/stash-scene.ts");
    const file = withReleaseFile({ files: [{ path: "x", basename: "x", size: 0, height: 0, width: 0, format: "", duration: 1800, bit_rate: 0 }] }, kept).files[0]!;
    assert.deepEqual([file.width, file.height, file.size, file.format, file.bit_rate], [1280, 720, 900_000_000, "mkv", 4_000_000]);
  });

  it("changes nothing without a probe, or when the Scene's length is not known", async () => {
    const host = new MemoryHost();
    await new ReleaseStore(host).update("s2", () => ({ releases: [TORRENT], checkedAt: NOW }));
    assert.equal((await checkLength(host, item)).verdict, "unknown");
    assert.equal((await new ReleaseStore(host).get("s2"))!.releases.length, 1);
  });
});
