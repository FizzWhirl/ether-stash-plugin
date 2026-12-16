// The Status page's "Scenes in Ether" (#211; "Scenes in the Catalogue" until #209). On live 2026-12-16 it read 41,577, the
// Scene counts' size from the build 16 hours before, while Ether's drawer said 41,675: a sync adds
// its new Scenes to the counts but the size they report stays the walk's, and Scenes removed or
// made by the folder scan are not followed at all. So each finished sync asks Ether for its own
// count. Driven through the catalogue job and the page, as Ether runs them.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { API_KEY_SECRET, catalogueStep, type JobStep } from "../src/catalogue/job.ts";
import { forgetCounts } from "../src/stash/counts.ts";
import { statusPage } from "../src/status/page.ts";
import type { StashDB } from "../src/stashdb/client.ts";
import { FakeStashDB, fakeWith, iso, MIN, T0 } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { value } from "./status-helpers.ts";

function hostWith(): MemoryHost {
  forgetCounts();
  const host = new MemoryHost();
  host.secrets.set(API_KEY_SECRET, "key");
  (host as unknown as { settings: { get(): unknown } }).settings = { get: () => ({}) };
  return host;
}

async function runJob(host: MemoryHost, db: StashDB, clock: { t: number }): Promise<JobStep[]> {
  const steps: JobStep[] = [];
  for (let i = 0; i < 1_000; i++) {
    const step = await catalogueStep(host, { stashdb: db, now: () => iso((clock.t += 1000)) });
    steps.push(step);
    if (step.done || step.continueInMs === undefined) return steps;
  }
  throw new Error("job did not finish");
}

const scenesRow = async (host: MemoryHost, now: number) => value((await statusPage(host, now)).data.catalogue, "scenes");

/** A Scene the folder scan wrote between two syncs: a Local Scene, which no sync counts. */
const localScene = { id: "local-9e107d9d372bb6826bd81d3542a419d6", level: "scene", playable: true, title: "Holiday at the Lake" };

describe("Scenes in Ether, on the Status page", () => {
  it("is Ether's own count when the last sync finished: what the sync added and what a scan made since the build", async () => {
    const host = hostWith();
    const clock = { t: T0 };
    const db = fakeWith(300);
    await runJob(host, db, clock);
    assert.equal(await scenesRow(host, clock.t), "300");

    clock.t += 120 * MIN;
    db.scenes.push(FakeStashDB.scene(300, clock.t - MIN), FakeStashDB.scene(301, clock.t - 2 * MIN));
    await host.kinds.upsert("scene", [localScene]);
    await runJob(host, db, clock);
    assert.equal(host.storedItems("scene").length, 303);
    assert.equal(await scenesRow(host, clock.t), "303");
  });

  it("asks Ether once a finished sync, for one item, and never from the page", async () => {
    const host = hostWith();
    const clock = { t: T0 };
    const db = fakeWith(300);
    await runJob(host, db, clock);
    const asked: number[] = [];
    const items = host.kinds.items.bind(host.kinds);
    (host.kinds as { items: typeof items }).items = (kind, cursor, limit) => (asked.push(limit), items(kind, cursor, limit));
    clock.t += 120 * MIN;
    await runJob(host, db, clock);
    assert.deepEqual(asked, [1]);
    await scenesRow(host, clock.t);
    assert.deepEqual(asked, [1], "the page reads what the sync kept");
  });

  it("keeps the last count when Ether does not answer, and the sync still finishes", async () => {
    const host = hostWith();
    const clock = { t: T0 };
    const db = fakeWith(300);
    await runJob(host, db, clock);
    (host.kinds as { items: unknown }).items = () => {
      throw new Error("pluginitems: unavailable");
    };
    clock.t += 120 * MIN;
    db.scenes.push(FakeStashDB.scene(300, clock.t - MIN));
    const steps = await runJob(host, db, clock);
    assert.match(steps.at(-1)!.progress, /^Synced StashDB: \d+ Scenes updated/);
    assert.equal(await scenesRow(host, clock.t), "300");
  });
});
