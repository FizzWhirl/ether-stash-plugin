// A Studio's Pack that names its files by date, through the prepare job (docs/compact-dates/spec.md):
// live 2026-12-01, "Jan. 22, 2025 (Interview Only)" of Gloryhole Swallow was in Part 15 of the
// Studio's 2025 Pack as `GH-250124_4k.mp4`, and was never found. The Pack's only file of the
// Scene's day is now Matched, and its running time decides.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { ReleaseFile } from "../src/host.ts";
import type { PrepareStep } from "../src/playback/resolve.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { MemoryHost, type FakeSourcesOptions } from "../src/testing/memory-host.ts";

const json = async (path: string) => JSON.parse(await readFile(new URL(`./fixtures/${path}`, import.meta.url), "utf8"));
const realScene = ((await json("stashdb-2026-11-19/query-scenes-page.json")).data.queryScenes.scenes as StashScene[])[0]!;

const interview = sceneToItem(
  {
    ...realScene,
    id: "019c88d9-e65f-7d2e-af3e-155a0f684ef1",
    title: "Jan. 22, 2025 (Interview Only)",
    release_date: "2025-01-24",
    code: null,
    duration: 1007,
    studio: { id: "s1", name: "Gloryhole Swallow", parent: null },
    performers: [{ as: null, performer: { id: "p1", name: "Jane Doe", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
  },
  false,
);

const PACK = "GloryholeSwallow.SiteRip.PART.15.2025.4k.2160p.MegaPACK";
const FILES: ReleaseFile[] = ["GH-250103_4k.mp4", "GH-250110_4k.mp4", "GH-250124_4k.mp4", "GH-250131_4k.mp4"].map((name, index) => ({ index, path: name, size: 10e9 }));
const NZB = "https://indexer.example/getnzb/gloryhole-swallow-part-15";
const T = 1_800_000_000_000;
const facts = (durationSec: number) => ({ durationSec, container: "mp4", width: 3840, height: 2160, sizeBytes: 10e9 });

function host(probe: NonNullable<FakeSourcesOptions["usenet"]>["probe"]) {
  const calls: Array<Record<string, unknown>> = [];
  const search = (query: string) => (/siterip|megapack/i.test(query) ? [{ title: PACK, indexer: "x", indexerId: "7", nzbRef: NZB }] : []);
  const h = new MemoryHost({ sources: { calls, search, nzbFiles: { [NZB]: FILES }, usenet: { probe } } });
  const probed = () => calls.filter((c) => c.kind === "usenet_check").map((c) => (c.candidate as { fileIndex?: number }).fileIndex);
  return { host: h, probed };
}

async function runJob(h: MemoryHost): Promise<PrepareStep[]> {
  const steps: PrepareStep[] = [];
  let now = T;
  while (!steps.at(-1)?.done) {
    if (steps.length > 40) throw new Error("the job never finished");
    steps.push(await prepare(h, { item: interview }, now));
    now += steps.at(-1)!.continueInMs ?? 1000;
  }
  return steps;
}

const availability = (h: MemoryHost) => (h.storedItems("scene").find((i) => i.id === interview.id)?.fields as { availability?: string } | undefined)?.availability;

describe("a Studio's Pack that names its files by date (prepare job)", () => {
  it("probes the Pack's only file of the Scene's day, and puts it aside when it is the full Scene's length", async () => {
    const { host: h, probed } = host({ [`${NZB}#2`]: facts(2400) });
    await h.kinds!.upsert("scene", [interview]);
    await runJob(h);
    assert.deepEqual(probed(), [2], "the file of the 24th, and no other");
    assert.deepEqual((await new ReleaseStore(h).get(interview.id))!.releases, []);
    assert.equal(availability(h), "no");
    assert.match(h.logs.at(-1)!, /wrong length/);
  });

  it("keeps it, and the Scene is Available, when its running time is the Scene's", async () => {
    const { host: h, probed } = host({ [`${NZB}#2`]: facts(1007) });
    await h.kinds!.upsert("scene", [interview]);
    await runJob(h);
    assert.deepEqual(probed(), [2]);
    const releases = (await new ReleaseStore(h).get(interview.id))!.releases;
    assert.deepEqual(releases.map((r) => [r.nzbRef, r.fileIndex]), [[NZB, 2]]);
    assert.equal(availability(h), "yes");
  });
});
