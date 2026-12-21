// Where a whole build's time goes (`src/catalogue/build-timing.ts`), kept for Diagnostics: the
// numbers that say whether building the Catalogue once, elsewhere, and downloading it would save
// much (2026-12-11).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { addCall, duration, timingLine } from "../src/catalogue/build-timing.ts";
import { catalogueStep, readState, type JobStep } from "../src/catalogue/job.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { PAGE, performersStep, readPerformersState } from "../src/catalogue/performers.ts";
import { diagnosticsPage } from "../src/status/diagnostics.ts";
import type { StashDB, StashPerformer } from "../src/stashdb/client.ts";
import { fakeWith, iso, T0 } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const MIN = 60_000;

function hostWith(settings: Record<string, unknown> = {}): MemoryHost {
  const host = new MemoryHost();
  host.secrets.set(API_KEY_SECRET, "key");
  (host as unknown as { settings: { get(): unknown } }).settings = { get: () => settings };
  return host;
}

async function runJob(host: MemoryHost, db: StashDB, clock = { t: T0 }): Promise<JobStep[]> {
  const steps: JobStep[] = [];
  for (let i = 0; i < 1_000; i++) {
    const step = await catalogueStep(host, { stashdb: db, now: () => iso((clock.t += 1000)) });
    steps.push(step);
    if (step.done || step.continueInMs === undefined) return steps;
  }
  throw new Error("job did not finish");
}

describe("a build's time, phase by phase", () => {
  it("sums each call's phases, and puts a call's unmeasured rest under other", () => {
    let t = addCall(undefined, { fetchMs: 2000, buildMs: 500, writeMs: 6000, totalMs: 9000, items: 1500 }, 1_000);
    t = addCall(t, { fetchMs: 3000, buildMs: 500, writeMs: 4000, totalMs: 7500, items: 1000 }, 99_999);
    assert.deepEqual(t, { startedAt: 1_000, items: 2500, calls: 2, fetchMs: 5000, buildMs: 1000, writeMs: 10_000, otherMs: 500 });
  });

  it("reads as the build's whole time, then each phase, the time between calls last", () => {
    const t = { startedAt: 0, finishedAt: 8 * 60 * MIN + 5 * MIN, items: 992_813, calls: 662, fetchMs: 31 * MIN, buildMs: 12 * MIN, writeMs: 362 * MIN, otherMs: 10 * MIN };
    assert.equal(timingLine(t, "Scenes"), "8 h 5 min for 992,813 Scenes in 662 calls: StashDB 31 min, items 12 min, Ether's writes 6 h 2 min, other 10 min, between calls 1 h 10 min");
    assert.equal(duration(40_000), "40 s");
  });

  it("separates thousands on Ether's runtime, whose toLocaleString ignores the locale", (context) => {
    // QuickJS prints "41577" for `(41577).toLocaleString("en")` (measured on Ether v0.3.15); Node
    // prints "41,577", so the line is read here as Ether's runtime would make it.
    context.mock.method(Number.prototype, "toLocaleString", function (this: number) {
      return String(this);
    });
    const t = { startedAt: 0, finishedAt: 62 * MIN, items: 41_577, calls: 1_204, fetchMs: 5 * MIN, buildMs: 2 * MIN, writeMs: 40 * MIN, otherMs: 1 * MIN };
    assert.equal(timingLine(t, "Scenes"), "1 h 2 min for 41,577 Scenes in 1,204 calls: StashDB 5 min, items 2 min, Ether's writes 40 min, other 1 min, between calls 14 min");
  });
});

describe("the Catalogue's last full build", () => {
  it("is kept when an import finishes: every Scene, every call, and its phases", async () => {
    const host = hostWith();
    const steps = await runJob(host, fakeWith(4500));
    const build = (await readState(host))!.lastBuild!;
    assert.equal(build.items, 4500);
    assert.equal(build.calls, steps.length);
    assert.ok(build.finishedAt! >= build.startedAt);
    for (const phase of [build.fetchMs, build.buildMs, build.writeMs, build.otherMs]) assert.ok(phase >= 0);
    assert.equal((await readState(host))!.run, null);
  });

  it("is not replaced by an hourly sync, which walks only what changed", async () => {
    const host = hostWith();
    const clock = { t: T0 };
    const db = fakeWith(300);
    await runJob(host, db, clock);
    const first = (await readState(host))!.lastBuild;
    clock.t += 2 * 60 * MIN;
    await runJob(host, db, clock);
    assert.deepEqual((await readState(host))!.lastBuild, first);
  });

  it("shows on Diagnostics, under Catalogue", async () => {
    const host = hostWith();
    await runJob(host, fakeWith(300));
    const d = (await diagnosticsPage(host)).data;
    const row = d.catalogue.find((r) => r.key === "build");
    assert.match(row!.value, /^\d+ (s|min) for 300 Scenes in 1 call: StashDB .*, between calls .*; finished /);
    assert.equal(d.catalogue.find((r) => r.key === "performerImport"), undefined, "no Performers import yet");
  });
});

describe("the last Performers import", () => {
  it("is kept once the walk by name after the import ends, and shows on Diagnostics", async () => {
    const host = hostWith({ listGenders: ["FEMALE"], importPerformers: true });
    const all = Array.from({ length: PAGE + 5 }, (_, i) => ({ id: `p${i}`, name: `Performer ${i}`, gender: "FEMALE", aliases: [], urls: [], images: [], scene_count: 1, created: new Date(T0 + i).toISOString(), updated: new Date(T0 + i).toISOString() }) as unknown as StashPerformer);
    const db = {
      performers: async (q: { page: number; per_page: number }) => ({ count: all.length, performers: all.slice((q.page - 1) * q.per_page, q.page * q.per_page) }),
    } as unknown as StashDB;
    let step;
    do step = await performersStep(host, T0, db, 0);
    while (!step.done);
    const s = (await readPerformersState(host))!;
    assert.equal(s.lastImport!.items, 2 * all.length, "the import, then the walk by name");
    assert.equal(s.lastImport!.calls, 4);
    assert.equal(s.spent, undefined);
    const row = (await diagnosticsPage(host)).data.catalogue.find((r) => r.key === "performerImport");
    assert.match(row!.value, / for 210 Performers in 4 calls: StashDB /);
  });
});
