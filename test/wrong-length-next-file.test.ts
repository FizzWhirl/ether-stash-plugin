// A Pack's file found the wrong length puts aside that file for the Scene, and the Pack's next
// file the in-pack rule Matches is checked instead (2026-12-01): the rule is loose (date with Studio
// or title), so a wrong pick is most often a Same-day Scene, whose right file is in the same Pack.
// Only when no Matching file of the Pack fits is the whole Pack put aside for the Scene.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { ReleaseFile } from "../src/host.ts";
import { checkLength } from "../src/playback/length-check.ts";
import { resolve, type PrepareStep } from "../src/playback/resolve.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { MemoryHost, type FakeSourcesOptions } from "../src/testing/memory-host.ts";

const json = async (path: string) => JSON.parse(await readFile(new URL(`./fixtures/${path}`, import.meta.url), "utf8"));
const realScene = ((await json("stashdb-2026-11-19/query-scenes-page.json")).data.queryScenes.scenes as StashScene[])[0]!;

const sceneLike = (id: string, title: string, duration: number): StashScene => ({
  ...realScene,
  id,
  title,
  release_date: "2020-04-02",
  code: null,
  duration,
  studio: { id: "s1", name: "Analized", parent: null },
  performers: [{ as: null, performer: { id: "p1", name: "Kate Kennedy", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
});
/** Two Same-day Scenes: one Studio, one Performer, one day, different lengths. */
const first = sceneToItem(sceneLike("c1000000-0000-4000-8000-000000000001", "Come Over And Open My Ass", 1800), false);
const second = sceneToItem(sceneLike("c2000000-0000-4000-8000-000000000002", "Hungry For More", 2400), false);

/** A Pack whose two files of that day carry no title: the in-pack rule ties them, the larger first. */
const FILES: ReleaseFile[] = [
  { index: 0, path: "Kate Kennedy Pack/Analized.20.04.02.Kate.Kennedy.XXX.1080p.mp4", size: 2e9 },
  { index: 1, path: "Kate Kennedy Pack/Analized.20.04.02.Kate.Kennedy.XXX.720p.part2.mp4", size: 1e9 },
  { index: 2, path: "Kate Kennedy Pack/Analized.21.04.12.Kate.Kennedy.All.Natural.Anal.Loving.Whore.1080p.mp4", size: 2e9 },
];
const NZB = "https://indexer.example/getnzb/kate-kennedy-pack";
const HASH = "3333333333333333333333333333333333333333";
const T = 1_800_000_000_000;
const facts = (durationSec: number) => ({ durationSec, container: "mp4", width: 1920, height: 1080, sizeBytes: 1_500_000_000 });

const packOnly = (pack: Record<string, unknown>) => (query: string) => (query === "Kate Kennedy pack" ? [{ title: "Kate.Kennedy.Mega.Pack.1080p", indexer: "x", indexerId: "7", seeders: 5, ...pack }] : []);

function nzbHost(probe: NonNullable<FakeSourcesOptions["usenet"]>["probe"]) {
  const calls: Array<Record<string, unknown>> = [];
  const host = new MemoryHost({ sources: { calls, search: packOnly({ nzbRef: NZB }), nzbFiles: { [NZB]: FILES }, usenet: { probe } } });
  const probed = () => calls.filter((c) => c.kind === "usenet_check").map((c) => (c.candidate as { fileIndex?: number }).fileIndex);
  return { host, probed };
}

/** Call the prepare job as Ether does until it is done. */
async function runJob(host: MemoryHost, item: typeof first, start = T): Promise<PrepareStep[]> {
  const steps: PrepareStep[] = [];
  let now = start;
  while (!steps.at(-1)?.done) {
    if (steps.length > 40) throw new Error("the job never finished");
    steps.push(await prepare(host, { item }, now));
    now += steps.at(-1)!.continueInMs ?? 1000;
  }
  return steps;
}

type Source = { release: { fileIndex?: number; nzbRef?: string; infoHash?: string } };
const offered = async (host: MemoryHost, item: typeof first, now: number) => ((await resolve(host, { item }, now)) as { sources?: Source[] }).sources ?? [];
const availability = (host: MemoryHost, id: string) => (host.storedItems("scene").find((i) => i.id === id)?.fields as { availability?: string } | undefined)?.availability;

describe("a Usenet Pack's file of the wrong length (prepare job)", () => {
  it("puts aside that file and checks the Pack's next Matching file in the same job", async () => {
    // The pick (the larger file) is the other Scene of the day.
    const { host, probed } = nzbHost({ [`${NZB}#0`]: facts(1800), [`${NZB}#1`]: facts(2400) });
    await runJob(host, second);
    assert.deepEqual(probed(), [0, 1], "one more check, of the next file");
    const sources = await offered(host, second, T + 120_000);
    assert.deepEqual(sources.map((s) => [s.release.nzbRef, s.release.fileIndex]), [[NZB, 1]]);
    assert.equal((await new ReleaseStore(host).get(second.id))!.releases[0]!.probe?.height, 1080, "the right file keeps its facts");
    assert.match(host.logs.at(-1)!, /1 Usenet release of the wrong length left out\./);
  });

  it("skips the file put aside when searched again, and still offers the Pack's other file", async () => {
    const { host, probed } = nzbHost({ [`${NZB}#0`]: facts(1800), [`${NZB}#1`]: facts(2400) });
    await runJob(host, second);
    const store = new ReleaseStore(host);
    await store.update(second.id, (r) => ({ ...r, checkedAt: 0 }));
    const before = probed().length;
    await runJob(host, second, T + 3_600_000);
    assert.ok(!probed().slice(before).includes(0), "the file put aside is not checked again");
    assert.deepEqual((await offered(host, second, T + 3_700_000)).map((s) => s.release.fileIndex), [1]);
  });

  it("leaves each Same-day Scene of one Pack on its own file", async () => {
    const { host } = nzbHost({ [`${NZB}#0`]: facts(1800), [`${NZB}#1`]: facts(2400) });
    await runJob(host, first);
    await runJob(host, second, T + 60_000);
    assert.deepEqual((await offered(host, first, T + 120_000)).map((s) => s.release.fileIndex), [0]);
    assert.deepEqual((await offered(host, second, T + 120_000)).map((s) => s.release.fileIndex), [1]);
  });

  it("puts the whole Pack aside when none of its Matching files fits, and the Scene is not Available", async () => {
    const { host, probed } = nzbHost({ [`${NZB}#0`]: facts(95), [`${NZB}#1`]: facts(60) });
    const available = { ...second, fields: { ...second.fields, availability: "yes" } };
    await host.kinds!.upsert("scene", [available]);
    await runJob(host, available);
    assert.deepEqual(probed(), [0, 1], "the one file of another day is never tried");
    assert.deepEqual((await new ReleaseStore(host).get(second.id))!.releases, []);
    assert.equal(availability(host, second.id), "no");
    assert.match(host.logs.at(-1)!, /2 Usenet releases of the wrong length left out\./);

    // Searched again: the Pack is not listed or checked for this Scene again.
    const store = new ReleaseStore(host);
    await store.update(second.id, (r) => ({ ...r, checkedAt: 0 }));
    const before = probed().length;
    await runJob(host, second, T + 3_600_000);
    assert.equal(probed().length, before);
  });
});

describe("a torrent Pack's file of the wrong length (the check before Play)", () => {
  it("puts aside that file and probes the Pack's next Matching file", async () => {
    const host = new MemoryHost({ sources: { search: packOnly({ infoHash: HASH }), cached: [HASH], torrentFiles: { [HASH]: FILES } } });
    await runJob(host, second);
    const probes: number[] = [];
    const lengths: Record<number, number> = { 0: 1800, 1: 2400 };
    (host as unknown as { media: unknown }).media = {
      probe: async (source: Source) => {
        probes.push(source.release.fileIndex!);
        return facts(lengths[source.release.fileIndex!]!);
      },
    };
    const result = await checkLength(host, second);
    assert.equal(result.verdict, "wrong");
    assert.deepEqual(probes, [0, 1]);
    assert.deepEqual((await offered(host, second, T + 120_000)).map((s) => [s.release.infoHash, s.release.fileIndex]), [[HASH, 1]]);
    assert.equal((await checkLength(host, second)).verdict, "fits", "the right file is remembered as checked");
    assert.deepEqual(probes, [0, 1]);
  });

  it("puts the whole Pack aside when no Matching file fits", async () => {
    const host = new MemoryHost({ sources: { search: packOnly({ infoHash: HASH }), cached: [HASH], torrentFiles: { [HASH]: FILES } } });
    await runJob(host, second);
    (host as unknown as { media: unknown }).media = { probe: async () => facts(95) };
    assert.equal((await checkLength(host, second)).verdict, "wrong");
    assert.deepEqual((await new ReleaseStore(host).get(second.id))!.releases, []);
    const store = new ReleaseStore(host);
    await store.update(second.id, (r) => ({ ...r, checkedAt: 0 }));
    await runJob(host, second, T + 3_600_000);
    assert.deepEqual((await store.get(second.id))!.releases, [], "the Pack is not offered again");
  });
});
