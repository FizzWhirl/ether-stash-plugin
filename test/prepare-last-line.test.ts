// The prepare job's last line counts every Usenet Release it put aside, with why (2026-12-01): live,
// "Hop Snatch" checked a Pack read before, put it aside as incomplete, searched on, and the last
// line read only "1 Release found.", silent on the Pack.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { ReleaseFile } from "../src/host.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { MemoryHost, type FakeSourcesOptions } from "../src/testing/memory-host.ts";

const json = async (path: string) => JSON.parse(await readFile(new URL(`./fixtures/${path}`, import.meta.url), "utf8"));
const realScene = ((await json("stashdb-2026-11-19/query-scenes-page.json")).data.queryScenes.scenes as StashScene[])[0]!;
const sceneOf = (id: string, title: string, date: string, duration: number) =>
  sceneToItem(
    {
      ...realScene, id, title, release_date: date, code: null, duration,
      studio: { id: "s1", name: "Analized", parent: null },
      performers: [{ as: null, performer: { id: "p1", name: "Kate Kennedy", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
    },
    false,
  );
const first = sceneOf("c1000000-0000-4000-8000-000000000001", "Come Over And Open My Ass", "2020-04-02", 1800);
const second = sceneOf("c1000000-0000-4000-8000-000000000002", "Sloppy Seconds", "2020-09-15", 2400);

const FILES: ReleaseFile[] = [
  { index: 0, path: "Kate Kennedy Mega Pack/Analized.20.04.02.Kate.Kennedy.Come.Over.And.Open.My.Ass.1080p.mp4", size: 2e9 },
  { index: 1, path: "Kate Kennedy Mega Pack/Analized.20.09.15.Kate.Kennedy.Sloppy.Seconds.1080p.mp4", size: 2e9 },
];
const NZB = "https://indexer.example/getnzb/kate-kennedy-mega-pack";
const T = 1_800_000_000_000;
const facts = (durationSec: number) => ({ durationSec, container: "mp4", width: 1920, height: 1080, sizeBytes: 1_500_000_000 });

function setup() {
  const usenet: NonNullable<FakeSourcesOptions["usenet"]> = { bad: [], probe: { [`${NZB}#0`]: facts(1790) } };
  const result = { title: "Kate Kennedy Mega Pack 1", indexer: "x", indexerId: "7", nzbRef: NZB, size: 9e10 };
  const host = new MemoryHost({ sources: { search: (q) => (q === "Kate Kennedy pack" ? [result] : []), nzbFiles: { [NZB]: FILES }, usenet } });
  return { host, usenet };
}

/** Call the prepare job as Ether does until it is done; its last line. */
async function lastLine(host: MemoryHost, item: typeof first, start: number): Promise<string> {
  let now = start;
  for (let i = 0; i < 60; i++) {
    const answer = await prepare(host, { item }, now);
    if (answer.done) return host.logs.at(-1)!;
    now += answer.continueInMs ?? 1000;
  }
  throw new Error("the job never finished");
}

describe("the prepare job's last line counts a Pack read before that it put aside", () => {
  it("counts it as incomplete", async () => {
    const { host, usenet } = setup();
    await lastLine(host, first, T);
    usenet.bad!.push(NZB);
    const line = await lastLine(host, second, T + 600_000);
    assert.match(line, /1 Usenet release Ether found incomplete left out\./);
  });

  it("counts it as of the wrong length", async () => {
    const { host, usenet } = setup();
    await lastLine(host, first, T);
    usenet.probe![`${NZB}#1`] = facts(95);
    const line = await lastLine(host, second, T + 600_000);
    assert.match(line, /1 Usenet release of the wrong length left out\./);
    assert.doesNotMatch(line, /found incomplete/);
  });
});
