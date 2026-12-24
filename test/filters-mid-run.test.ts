// What to import changed while a run walks StashDB, or between runs (#54, 2026-12-11). Pages
// already written keep the old choice and a widened import scope never reaches StashDB for the rest
// of the walk, so the run records the catalogue as built with a mixed choice, and the next sync
// walks every Scene with the current one. A walk that must remove what a narrower year, Tag or
// Studio choice leaves out asks StashDB without the scope, which would hide those Scenes; so does
// every sync's walk of changed Scenes.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { catalogueStep } from "../src/catalogue/job.ts";
import { readState } from "../src/catalogue/state.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { KIND } from "../src/catalogue/kind.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FULL_PAGE_SIZE } from "../src/stashdb/sync.ts";
import { FakeStashDB, iso, MIN, T0 } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const DAY = 24 * 60 * MIN;
const N = FULL_PAGE_SIZE * 3;

/** Three pages of Scenes (two with A left out), every other one tagged A, released a day apart. */
function library(): FakeStashDB {
  const db = new FakeStashDB();
  for (let i = 0; i < N; i++) {
    const tag = i % 2 === 0 ? "A" : "B";
    db.scenes.push({ ...FakeStashDB.scene(i, T0 - i * MIN), release_date: iso(T0 - (i + 1) * DAY).slice(0, 10), tags: [{ id: `t-${tag}`, name: tag }] } as StashScene);
  }
  return db;
}

function setup(settings: Record<string, unknown>) {
  const host = new MemoryHost();
  host.secrets.set(API_KEY_SECRET, "key");
  (host as unknown as { settings: { get(): unknown } }).settings = { get: () => settings };
  return host;
}

/** Runs the job to its end; `between(n)` runs after its n-th call (1-based), as an Owner's save would. */
async function run(host: MemoryHost, db: FakeStashDB, clock: { t: number }, between?: (n: number) => void) {
  for (let i = 1; i <= 500; i++) {
    const step = await catalogueStep(host, { stashdb: db, now: () => iso((clock.t += 1000)) });
    if (step.done || step.continueInMs === undefined) return;
    between?.(i);
  }
  throw new Error("did not finish");
}

const tagged = (host: MemoryHost, tag: string) => host.storedItems(KIND).filter((i) => Number(i.id.slice(1)) % 2 === (tag === "A" ? 0 : 1)).length;

describe("What to import changed during the first build", () => {
  it("narrowed: the next sync removes the Scenes the build's first page kept", async () => {
    const settings: Record<string, unknown> = {};
    const host = setup(settings);
    const db = library();
    const clock = { t: T0 };
    await run(host, db, clock, (n) => n === 1 && (settings.excludeTags = ["A"]));
    assert.ok(tagged(host, "A") > 0, "the first page was written before the change");

    clock.t += 2 * 60 * MIN;
    await run(host, db, clock);
    assert.equal(tagged(host, "A"), 0);
    assert.equal(tagged(host, "B"), N / 2);
  });

  it("widened: the next sync fetches the Scenes StashDB was told to leave out", async () => {
    const settings: Record<string, unknown> = { excludeTags: ["A"] };
    const host = setup(settings);
    const db = library();
    const clock = { t: T0 };
    await run(host, db, clock, (n) => n === 1 && delete settings.excludeTags);
    assert.ok(tagged(host, "A") < N / 2, "StashDB still left A out for the rest of the build");

    clock.t += 2 * 60 * MIN;
    await run(host, db, clock);
    assert.equal(host.storedItems(KIND).length, N);
  });

  it("changed and changed back: the next sync still walks every Scene", async () => {
    const settings: Record<string, unknown> = {};
    const host = setup(settings);
    const db = library();
    const clock = { t: T0 };
    await run(host, db, clock, (n) => {
      if (n === 1) settings.excludeTags = ["A"];
      if (n === 2) delete settings.excludeTags;
    });
    db.askedByDate = [];
    clock.t += 2 * 60 * MIN;
    await run(host, db, clock);
    assert.ok(db.askedByDate.length > 0, "a walk of every Scene");
    assert.equal(host.storedItems(KIND).length, N);
  });

  it("unchanged: the next sync walks only what changed", async () => {
    const host = setup({ excludeTags: ["A"] });
    const db = library();
    const clock = { t: T0 };
    await run(host, db, clock);
    db.askedByDate = [];
    clock.t += 2 * 60 * MIN;
    await run(host, db, clock);
    assert.deepEqual(db.askedByDate, []);
    assert.equal((await readState(host)).filterKey?.includes("scope="), true);
  });
});

describe("What to import changed between runs", () => {
  it("narrowed: the next sync removes the Scenes StashDB is now told to leave out", async () => {
    const settings: Record<string, unknown> = {};
    const host = setup(settings);
    const db = library();
    const clock = { t: T0 };
    await run(host, db, clock);
    assert.equal(tagged(host, "A"), N / 2);
    settings.excludeTags = ["A"];
    clock.t += 2 * 60 * MIN;
    await run(host, db, clock);
    assert.equal(tagged(host, "A"), 0);
    assert.equal(tagged(host, "B"), N / 2);
  });
});

describe("a listed Scene StashDB edits into a Tag left out", () => {
  it("is removed by the next hourly sync", async () => {
    const host = setup({ excludeTags: ["A"] });
    const db = library();
    const clock = { t: T0 };
    await run(host, db, clock);
    assert.ok(host.storedItems(KIND).some((i) => i.id === "s1"));
    clock.t += 2 * 60 * MIN;
    const s1 = db.scenes.find((s) => s.id === "s1")!;
    s1.tags = [{ id: "t-A", name: "A" }];
    s1.updated = iso(clock.t);
    await run(host, db, clock);
    assert.equal(host.storedItems(KIND).some((i) => i.id === "s1"), false);
  });
});

describe("What to import changed during an hourly sync", () => {
  it("narrowed: the next sync walks every Scene and removes what is now left out", async () => {
    const settings: Record<string, unknown> = {};
    const host = setup(settings);
    const db = library();
    const clock = { t: T0 };
    await run(host, db, clock);
    assert.equal(tagged(host, "A"), N / 2);

    // A sync: one Scene changed, and the choice narrowed while StashDB answers it.
    clock.t += 2 * 60 * MIN;
    db.scenes[1]!.updated = iso(clock.t);
    await run(host, db, clock, (n) => n === 1 && (settings.excludeTags = ["A"]));

    clock.t += 2 * 60 * MIN;
    await run(host, db, clock);
    assert.equal(tagged(host, "A"), 0);
    assert.equal(tagged(host, "B"), N / 2);
  });
});
