// The catalogue job on the memory host: mapping real Scenes, the first import, a capped import,
// resuming, a sync with deletions, merges and renames, and StashDB trouble.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { filterKey, filtersOfKey, keepScene, keepsAllOf, NO_FILTERS, type CatalogueFilters } from "../src/catalogue/filters.ts";
import { fitSummary, ITEM_SHAPE, MAX_HINT_BYTES, MAX_SUMMARY_CHARS, utf8Length, performerPeople, releasedAt, sceneToItem } from "../src/catalogue/item.ts";
import { isItemRejection } from "../src/catalogue/write-scenes.ts";
import { catalogueStep, limitRaised, MAX_RETRIES, REQUEST_GAP_MS, UPSERT_BATCH, nextBatch, WRITE_TARGET_MS, STATE_KEY, TALLY_FLUSH_CALLS, BUILD_KEY, catalogueWanted, type JobStep } from "../src/catalogue/job.ts";
import { readState } from "../src/catalogue/state.ts";
import { ADAPTER_ONLY, asJobHost } from "../src/job-host.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { n } from "../src/numbers.ts";
import { catalogueTask } from "../src/catalogue/work-task.ts";
import { forgetCounts, needsRecount, readCounts, readMeta, RECOUNT_TRIES, recountCursor, recountGaveUp, recountStep, startTally, TALLY_VERSION } from "../src/stash/counts.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { readTrending } from "../src/catalogue/trending.ts";
import type { Host, KindItemInput } from "../src/host.ts";
import { handle, health, START_PATH } from "../src/plugin.ts";
import { WORK_JOB, WORK_SCHEDULE } from "../src/work/job.ts";
import { diagnosticsPage } from "../src/status/diagnostics.ts";
import { clipBytes, fitJobReply, JOB_TEXT_MAX_BYTES } from "../src/job-reply.ts";
import { StashDBError, type StashDB, type StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB, fakeWith, iso, MIN, T0 } from "../src/testing/fake-stashdb.ts";
import { MemoryHost, httpOf } from "../src/testing/memory-host.ts";
import { hiddenFromLists } from "../src/local/file-marks.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
const realScenes = JSON.parse(
  await readFile(new URL("./fixtures/stashdb-2026-11-19/query-scenes-page.json", import.meta.url), "utf8"),
).data.queryScenes.scenes as StashScene[];

function hostWith(settings: Record<string, unknown> = {}): MemoryHost {
  const host = new MemoryHost();
  host.secrets.set(API_KEY_SECRET, "key");
  (host as unknown as { settings: { get(): unknown } }).settings = { get: () => ({ stashdbScope: "whole", ...settings }) };
  return host;
}

/** Run the job to the end, as Ether would, collecting every step. */
async function runJob(host: Host, db: StashDB, clock = { t: T0 }): Promise<JobStep[]> {
  const steps: JobStep[] = [];
  for (let i = 0; i < 10_000; i++) {
    const step = await catalogueStep(host, { stashdb: db, now: () => iso((clock.t += 1000)) });
    steps.push(step);
    if (step.done || step.continueInMs === undefined) return steps;
  }
  throw new Error("job did not finish");
}

describe("a StashDB Scene as an Ether item", () => {
  it("gives each Performer once, with the first of their StashDB images as a portrait", () => {
    const performer = (id: string, name: string, images?: { url: string }[]) => ({
      as: null,
      performer: { id, name, disambiguation: null, gender: null, deleted: false, merged_into_id: null, ...(images ? { images } : {}) },
    });
    const scene = {
      ...realScenes[0]!,
      performers: [
        performer("p1", "Nomi Carter", [{ url: "https://stashdb.org/images/a" }, { url: "https://stashdb.org/images/b" }]),
        performer("p2", "Anna", []),
        performer("p3", "Anna", [{ url: "https://stashdb.org/images/c" }]),
        performer("p4", "No Image"),
      ],
    } as StashScene;
    assert.deepEqual(performerPeople(scene), [
      { name: "Nomi Carter", thumb: "https://stashdb.org/images/a" },
      { name: "Anna", thumb: "https://stashdb.org/images/c" },
      { name: "No Image" },
    ]);
  });

  it("maps real Scenes: id, title, fields, poster link, date", () => {
    for (const scene of realScenes) {
      const item = sceneToItem(scene);
      assert.equal(item.id, scene.id);
      assert.match(item.id, /^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/, "Ether's external-id rule");
      assert.equal(item.level, "scene");
      assert.equal(item.playable, true);
      assert.equal(item.title, scene.title);
      assert.equal(item.fields!.studio, scene.studio!.name);
      // A people field: names (these recorded responses predate portraits).
      assert.deepEqual(item.fields!.performers, scene.performers.map((p) => ({ name: p.performer.name })));
      assert.deepEqual(item.fields!.tags, [...new Set(scene.tags.map((t) => t.name))]);
      assert.equal(item.art![0]!.role, "poster");
      assert.equal(item.art![0]!.url, scene.images[0]!.url, "a link to StashDB's image, not a copy");
      assert.equal(item.year, Number(scene.release_date!.slice(0, 4)));
      assert.equal(item.etag, scene.updated);
      assert.equal("availability" in item.fields!, false, "Phase 2 owns availability");
    }
  });

  it("leaves out what a Scene does not have", () => {
    const bare = { ...realScenes[0]!, title: null, code: null, studio: null, duration: null, release_date: null, production_date: null, images: [], details: null };
    const item = sceneToItem(bare);
    assert.equal(item.title, "Untitled scene");
    assert.equal(item.fields!.studio, undefined);
    assert.equal(item.fields!.duration, undefined);
    assert.equal(item.art, undefined);
    assert.equal(item.year, undefined);
  });

  it("formats counts without relying on the locale (QuickJS ignores it)", () => {
    assert.equal(n(0), "0");
    assert.equal(n(999), "999");
    assert.equal(n(2000), "2,000");
    assert.equal(n(1130430), "1,130,430");
  });

  it("reads partial StashDB dates", () => {
    assert.equal(releasedAt("2023-10-01"), Date.UTC(2023, 9, 1) / 1000);
    assert.equal(releasedAt("2023-10"), Date.UTC(2023, 9, 1) / 1000);
    assert.equal(releasedAt("2023"), Date.UTC(2023, 0, 1) / 1000);
    assert.equal(releasedAt("soon"), undefined);
  });
});

describe("fields for the owner's library Rules", () => {
  it("adds performer genders and the network, from a recorded StashDB page, and no sites", () => {
    const [onlyAll, povr, reptyle] = realScenes as [StashScene, StashScene, StashScene];
    assert.deepEqual(sceneToItem(onlyAll).fields!.network, "Only All Sites");
    assert.equal(sceneToItem(povr).fields!.sites, undefined);
    const r = sceneToItem(reptyle).fields!;
    assert.deepEqual([...(r.genders as string[])].sort(), ["Female", "Male"]);
    assert.equal(r.sites, undefined, "no sites (item shape 9): Rules by Studio use `studio` and `network`");
  });

  it("declares every field a Rule can use as indexed", () => {
    const fields = manifest.ether.contributes.mediaKinds[0].fields as { key: string; indexed?: boolean }[];
    for (const key of ["studio", "performers", "tags", "duration", "genders", "network"]) {
      assert.equal(fields.find((f) => f.key === key)?.indexed, true, key);
    }
  });
});

describe("the first import", () => {
  it("does nothing without an API key, and says why", async () => {
    const host = new MemoryHost();
    const step = await catalogueStep(host);
    assert.equal(step.done, true);
    assert.match(step.progress, /API key/);
    assert.equal(host.calls.upserts, 0);
  });

  it("imports every Scene, in writes of UPSERT_BATCH, one StashDB request per call", async () => {
    const host = hostWith();
    const db = fakeWith(4500);
    const steps = await runJob(host, db);
    assert.equal(host.storedItems(KIND).length, 4500);
    assert.equal(db.asked.length, 3, "pages of 1,500");
    assert.equal(steps.length, 3);
    assert.ok(steps.slice(0, -1).every((s) => s.continueInMs === REQUEST_GAP_MS));
    assert.match(steps[0]!.progress, /Importing StashDB: 1,500 of 4,500 Scenes/);
    assert.match(steps.at(-1)!.progress, /Imported 4,500 Scenes/);
    assert.equal(host.calls.upserts, 4500 / UPSERT_BATCH, "1,500 per page in writes of UPSERT_BATCH");

    const state = await readState(host);
    assert.equal(state.run, null);
    // The walk went newest released first, so the next sync walks from when the import began.
    assert.equal(state.scenesSince, state.editsSince, "the import's start");
    assert.ok(state.scenesSince! > iso(T0));
    assert.deepEqual(db.askedByDate.map(([page]) => page), [1, 2, 3], "by release date");
    assert.ok(state.editsSince, "edits are followed from when the import began");
  });

  it("stops at the owner's limit, keeping the newest Scenes", async () => {
    const host = hostWith({ importLimit: 2500 });
    const db = fakeWith(4500);
    await runJob(host, db);
    const ids = new Set(host.storedItems(KIND).map((i) => i.id));
    assert.equal(ids.size, 2500);
    assert.ok(ids.has("s0") && ids.has("s2499") && !ids.has("s2500"));
  });

  it("resumes where it stopped, from plugin storage", async () => {
    const host = hostWith();
    const db = fakeWith(4500);
    // One call, then the job ends (deadline, restart or cancel).
    await catalogueStep(host, { stashdb: db });
    assert.equal(host.storedItems(KIND).length, 1500);
    db.asked = [];
    await runJob(host, db);
    assert.equal(host.storedItems(KIND).length, 4500);
    assert.deepEqual(db.asked.map(([page]) => page), [2, 3], "no page fetched twice");
  });
});

describe("a write Ether refuses", () => {
  it("is tried again from the same page after a pause, counting every Scene once", async () => {
    // 2026-11-24, on PostgreSQL: about once an hour a write failed, the job ended with HTTP 500 and
    // waited for the next hourly sync.
    const host = hostWith();
    const db = fakeWith(4500);
    const kinds = host.kinds as unknown as { upsert: (kind: string, items: unknown[]) => unknown };
    const upsert = kinds.upsert.bind(host.kinds);
    let calls = 0;
    kinds.upsert = (kind, items) => {
      if (++calls === 2) throw new Error("plugins: kinds.upsert: canceling statement due to lock timeout");
      return upsert(kind, items);
    };
    const steps = await runJob(host, db);
    const refused = steps.find((s) => /Ether refused a write/.test(s.progress));
    assert.match(refused!.progress, /trying again in 15 s \(plugins: kinds.upsert: canceling statement due to lock timeout\)/);
    assert.equal(refused!.continueInMs, 15_000);
    assert.match(steps.at(-1)!.progress, /Imported 4,500 Scenes/);
    assert.equal(host.storedItems(KIND).length, 4500);
    const state = await readState(host);
    assert.equal(state.lastError, null, "cleared once StashDB and Ether answered again");
  });
});

describe("a write that runs out of time", () => {
  it("is tried again smaller, so one slow batch does not hold the build", async () => {
    // 2026-11-24, on PostgreSQL: the same 100 items exceeded Ether's 30 s host-call deadline 44
    // times in a row, each retry resending them unchanged.
    const host = hostWith();
    const db = fakeWith(300);
    const kinds = host.kinds as unknown as { upsert: (kind: string, items: unknown[]) => unknown };
    const upsert = kinds.upsert.bind(host.kinds);
    const sizes: number[] = [];
    kinds.upsert = (kind, items) => {
      sizes.push(items.length);
      if (items.length > 25) throw new Error('__ETHER_FAULT__{"code":"timeout","message":"host call kinds.upsert exceeded its 30 s deadline"}');
      return upsert(kind, items);
    };
    const steps = await runJob(host, db);
    assert.match(steps.at(-1)!.progress, /Imported 300 Scenes/);
    assert.equal(host.storedItems(KIND).length, 300);
    assert.deepEqual(sizes.slice(0, 2), [100, 25], "a quarter of the batch after the timeout");
  });
});

describe("a Scene Ether cannot write in time even alone", () => {
  it("is skipped and its id kept, so the walk goes on", async () => {
    const host = hostWith();
    const db = fakeWith(300);
    const kinds = host.kinds as unknown as { upsert: (kind: string, items: { id: string }[]) => unknown };
    const upsert = kinds.upsert.bind(host.kinds);
    const slow = db.scenes[7]!.id;
    kinds.upsert = (kind, items) => {
      if (items.some((i) => i.id === slow)) throw new Error('__ETHER_FAULT__{"code":"timeout","message":"host call kinds.upsert exceeded its 30 s deadline"}');
      return upsert(kind, items);
    };
    const steps = await runJob(host, db);
    assert.match(steps.at(-1)!.progress, /Imported 300 Scenes/);
    assert.equal(host.storedItems(KIND).length, 299);
    assert.equal(host.storedItems(KIND).some((i) => i.id === slow), false);
  });
});

describe("rewriting every Scene when the item fields change", () => {
  it("walks all Scenes again, within the import limit, once, then syncs as usual", async () => {
    const host = hostWith({ importLimit: 200 });
    const db = fakeWith(300);
    const clock = { t: T0 };
    await runJob(host, db, clock);
    // As an install from before ITEM_SHAPE 2 left it.
    const state = JSON.parse((await host.kv.get(STATE_KEY))!);
    delete state.itemShape;
    await host.kv.put(STATE_KEY, JSON.stringify(state));
    db.asked = [];
    const steps = await runJob(host, db, clock);
    assert.match(steps.at(-1)!.progress ?? "", /Synced StashDB: 200 Scenes updated/, "every kept Scene rewritten, not only changed ones");
    assert.equal(db.asked.filter(([page]) => page === 1).length >= 1, true, "walked from the start");
    assert.equal(JSON.parse((await host.kv.get(STATE_KEY))!).itemShape, ITEM_SHAPE);
    assert.equal(host.storedItems(KIND).length, 200, "the limit still holds");
    db.asked = [];
    const next = await runJob(host, db, clock);
    const updated = Number(/Synced StashDB: (\d+) Scenes updated/.exec(next.at(-1)!.progress ?? "")?.[1]);
    assert.ok(updated < 200, `only once: the next run is a normal sync (${updated} recent Scenes)`);
  });
});

describe("a new item shape while a rewrite is under way", () => {
  /** An install mid-way through a full rewrite with the previous item shape. */
  async function midRewrite() {
    const host = hostWith();
    const db = fakeWith(4500);
    const clock = { t: T0 };
    await runJob(host, db, clock);
    const state = JSON.parse((await host.kv.get(STATE_KEY))!);
    state.itemShape = 2;
    await host.kv.put(STATE_KEY, JSON.stringify(state));
    // Two of three pages rewritten, by a run writing the previous shape.
    await catalogueStep(host, { stashdb: db, now: () => iso((clock.t += 1000)) });
    await catalogueStep(host, { stashdb: db, now: () => iso((clock.t += 1000)) });
    const mid = JSON.parse((await host.kv.get(STATE_KEY))!);
    assert.equal(mid.run.full, true);
    assert.equal(mid.run.cursor.offset, 3000);
    mid.run.shape = ITEM_SHAPE - 1;
    await host.kv.put(STATE_KEY, JSON.stringify(mid));
    return { host, db, clock };
  }

  it("walks every Scene again from the start, once, and loses none", async () => {
    const { host, db, clock } = await midRewrite();
    const written = new Set<string>();
    const kinds = host.kinds!;
    const upsert = kinds.upsert.bind(kinds);
    (host as unknown as { kinds: unknown }).kinds = { ...kinds, upsert: (kind: string, items: KindItemInput[]) => (items.forEach((i) => written.add(i.id)), upsert(kind, items)) };
    db.asked = [];
    const steps = await runJob(host, db, clock);
    assert.deepEqual(db.asked.slice(0, 3).map(([page]) => page), [1, 2, 3], "from page 1, not page 3");
    assert.match(steps[0]!.progress, /Checking every StashDB Scene again: 1,500 of 4,500/);
    assert.equal(written.size, 4500, "every Scene written with the new shape");
    assert.equal(JSON.parse((await host.kv.get(STATE_KEY))!).itemShape, ITEM_SHAPE);
    db.asked = [];
    const next = await runJob(host, db, clock);
    assert.ok(Number(/(\d+) Scenes updated/.exec(next.at(-1)!.progress)?.[1]) < 4500, "the next run is a normal sync");
  });

  it("finishes a run past its Scene walk as it is, and rewrites on the next run", async () => {
    const { host, db, clock } = await midRewrite();
    const state = JSON.parse((await host.kv.get(STATE_KEY))!);
    state.run.tasks = state.run.tasks.slice(1);
    state.run.cursor = null;
    await host.kv.put(STATE_KEY, JSON.stringify(state));
    await runJob(host, db, clock);
    assert.equal(JSON.parse((await host.kv.get(STATE_KEY))!).itemShape, ITEM_SHAPE - 1, "written with the previous shape");
    const next = await runJob(host, db, clock);
    assert.match(next.at(-1)!.progress, /Synced StashDB: 4,500 Scenes updated/, "so every Scene is rewritten next");
    assert.equal(JSON.parse((await host.kv.get(STATE_KEY))!).itemShape, ITEM_SHAPE);
  });
});

describe("StashDB's trending Scenes", () => {
  class TrendingDB extends FakeStashDB {
    trendingAsked = 0;
    failTrending = false;
    async trending(limit: number) {
      this.trendingAsked++;
      if (this.failTrending) throw new StashDBError("unreachable", "down");
      return this.scenes.slice(0, Math.min(limit, 3)).map((s) => s.id);
    }
  }
  const trendingDB = () => {
    const db = new TrendingDB();
    db.scenes = fakeWith(10).scenes;
    return db;
  };

  it("are fetched once a day in a call of their own, and kept in order", async () => {
    const host = hostWith();
    const db = trendingDB();
    const clock = { t: T0 };
    const steps = await runJob(host, db, clock);
    assert.match(steps[0]!.progress, /Fetched StashDB's 3 trending Scenes/);
    assert.equal(steps[0]!.continueInMs, REQUEST_GAP_MS);
    assert.match(steps.at(-1)!.progress, /Imported 10 Scenes/);
    assert.deepEqual((await readTrending(host.kv)).ids, ["s0", "s1", "s2"]);
    await runJob(host, db, clock);
    assert.equal(db.trendingAsked, 1, "not again the same day");
    clock.t += 25 * 3600_000;
    restartInstanceForTest(host);
    await runJob(host, db, clock);
    assert.equal(db.trendingAsked, 2, "again a day later");
  });

  it("never stop the catalogue when StashDB fails them, and are tried again within the hour", async () => {
    const host = hostWith();
    const db = trendingDB();
    db.failTrending = true;
    const clock = { t: T0 };
    const steps = await runJob(host, db, clock);
    assert.match(steps[0]!.progress, /could not be fetched/);
    assert.match(steps.at(-1)!.progress, /Imported 10 Scenes/);
    assert.equal(db.trendingAsked, 1);
    await runJob(host, db, clock);
    assert.equal(db.trendingAsked, 1, "not every call");
  });
});

describe("Scenes Ether would refuse", () => {
  it("trims the hints of a Scene with a huge cast to fit under 16 KiB, keeping every Performer in the field", () => {
    const db = fakeWith(1);
    db.scenes[0]!.performers = Array.from({ length: 105 }, (_, i) => ({
      as: null,
      performer: {
        id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, name: `Performer Number ${i}`, disambiguation: null,
        gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [`Alias One ${i}`, `Alias Two ${i}`],
        images: [{ url: `https://stashdb.org/images/00000000-0000-4000-8000-${String(i).padStart(12, "0")}` }],
      },
    }));
    const item = sceneToItem(db.scenes[0]!);
    assert.ok(utf8Length(JSON.stringify(item.hints)) <= MAX_HINT_BYTES);
    assert.equal((item.fields!.performers as unknown[]).length, 105);
    const small = sceneToItem(realScenes[0]!);
    assert.deepEqual((small.hints as { performerNames: string[] }).performerNames.length > 0, true, "ordinary Scenes are untouched");
  });

  it("cuts a summary over Ether's 20,000 characters, and leaves others alone", () => {
    const long = "word ".repeat(6000).trim();
    const cut = fitSummary(long);
    assert.ok([...cut].length <= MAX_SUMMARY_CHARS);
    assert.ok(cut.endsWith("word…"));
    assert.equal(fitSummary("short"), "short");
  });

  it("skips an item Ether refuses instead of stopping the import", async () => {
    const host = hostWith();
    const db = fakeWith(50);
    const kinds = host.kinds!;
    const upsert = kinds.upsert.bind(kinds);
    (host as unknown as { kinds: unknown }).kinds = {
      ...kinds,
      upsert: (kind: string, items: KindItemInput[]) => {
        if (items.some((i) => i.id === "s7")) throw new Error('plugins: kind item "s7": hints are larger than 16 KiB');
        return upsert(kind, items);
      },
    };
    const steps = await runJob(host, db);
    assert.match(steps.at(-1)!.progress ?? "", /Imported/);
    assert.equal(host.storedItems(KIND).length, 49);
  });

  it("recognises the refusal when Ether wraps it as JSON", () => {
    const wrapped = `__ETHER_FAULT__${JSON.stringify({ code: "x", message: 'plugins: kind item "s7": summary is longer than 20000 characters' })}`;
    assert.ok(isItemRejection(new Error(wrapped)));
    assert.ok(!isItemRejection(new Error("StashDB answered HTTP 502")));
    // A database error inside one item's write, as Ether names it since #768.
    const pg = '__ETHER_FAULT__{"code":"host_error","message":"pluginitems: kind item \\"s7\\": ERROR: value too long (SQLSTATE 22001)"}';
    assert.ok(isItemRejection(new Error(pg)));
  });
});

describe("raising the import limit", () => {
  it("walks every Scene again to add the rest, once", async () => {
    const settings: Record<string, unknown> = { importLimit: 100 };
    const host = hostWith(settings);
    const db = fakeWith(300);
    const clock = { t: T0 };
    await runJob(host, db, clock);
    assert.equal(host.storedItems(KIND).length, 100);
    settings.importLimit = 0;
    await runJob(host, db, clock);
    assert.equal(host.storedItems(KIND).length, 300, "0 means everything");
    db.asked = [];
    await runJob(host, db, clock);
    assert.deepEqual(db.asked.filter(([page]) => page > 1), [], "then back to syncing changes only: one page per walk");
  });

  it("does not count lowering it, or an old catalogue without a record", () => {
    assert.equal(limitRaised(undefined, 0), false);
    assert.equal(limitRaised(0, 100), false);
    assert.equal(limitRaised(100, 50), false);
    assert.equal(limitRaised(100, 200), true);
    assert.equal(limitRaised(100, 0), true);
  });
});

describe("the owner's gender filters", () => {
  const performer = (id: string, gender: string | null) => ({
    as: null,
    performer: { id, name: `P ${id}`, disambiguation: null, gender, deleted: false, merged_into_id: null },
  });
  const cast = (db: FakeStashDB, i: number, genders: (string | null)[]) => {
    db.scenes[i]!.performers = genders.map((g, j) => performer(`${i}-${j}`, g));
  };
  /** Scenes 0–4: woman and man; woman alone; trans woman and man; men only; nobody listed. */
  function castOf(db: FakeStashDB) {
    cast(db, 0, ["FEMALE", "MALE"]);
    cast(db, 1, ["FEMALE"]);
    cast(db, 2, ["TRANSGENDER_FEMALE", "MALE"]);
    cast(db, 3, ["MALE", "MALE"]);
    cast(db, 4, []);
  }
  const ids = (host: MemoryHost) => host.storedItems(KIND).map((i) => i.id).sort();

  it("keeps Scenes with a woman, never a trans performer, and none with no gender listed", () => {
    const f = { keep: ["FEMALE"], drop: ["TRANSGENDER_FEMALE", "TRANSGENDER_MALE"], list: [] };
    const db = fakeWith(5);
    castOf(db);
    assert.deepEqual(db.scenes.map((sc) => keepScene(sc, f)), [true, true, false, false, false]);
    assert.ok(db.scenes.every((sc) => keepScene(sc, NO_FILTERS)), "no filters: everything");
  });

  it("imports only matching Scenes, and a later change removes those that stop matching", async () => {
    const settings: Record<string, unknown> = { genderTransFemale: "excluded" };
    const host = hostWith(settings);
    const db = fakeWith(5);
    castOf(db);
    const clock = { t: T0 };
    await runJob(host, db, clock);
    assert.deepEqual(ids(host), ["s0", "s1", "s3"]);
    settings.genderFemale = "required";
    const steps = await runJob(host, db, clock);
    assert.deepEqual(ids(host), ["s0", "s1"], "the men-only Scene is removed on the next run");
    assert.match(steps.at(-1)!.progress ?? "", /Synced StashDB/);
  });

  /** Counts `kinds.delete` calls, which scan Ether's whole item table on v0.3.16. */
  function countDeletes(host: MemoryHost) {
    const kinds = host.kinds!;
    const del = kinds.delete.bind(kinds);
    const seen = { calls: 0 };
    (host as unknown as { kinds: unknown }).kinds = {
      ...kinds,
      delete: (kind: string, ids: string[]) => {
        seen.calls++;
        return del(kind, ids);
      },
    };
    return seen;
  }

  it("sends no removals on a filtered first import, since nothing skipped was ever written", async () => {
    const host = hostWith({ genderFemale: "required", genderTransFemale: "excluded" });
    const deletes = countDeletes(host);
    const db = fakeWith(5);
    castOf(db);
    await runJob(host, db);
    assert.deepEqual(ids(host), ["s0", "s1"]);
    assert.equal(deletes.calls, 0);
  });

  it("sends no removals when filters loosen, and still removes when they tighten", async () => {
    const settings: Record<string, unknown> = { genderFemale: "required", genderTransFemale: "excluded", genderMale: "excluded" };
    const host = hostWith(settings);
    const db = fakeWith(5);
    castOf(db);
    const clock = { t: T0 };
    await runJob(host, db, clock);
    assert.deepEqual(ids(host), ["s1"]);
    const deletes = countDeletes(host);
    settings.genderMale = "allowed"; // looser: the whole walk adds s0 and removes nothing
    await runJob(host, db, clock);
    assert.deepEqual(ids(host), ["s0", "s1"]);
    assert.equal(deletes.calls, 0);
    settings.genderMale = "excluded"; // tighter again: s0 must go
    await runJob(host, db, clock);
    assert.deepEqual(ids(host), ["s1"]);
  });

  it("knows which filter changes can leave a Scene that must go", () => {
    const f = (keep: string[], drop: string[]): CatalogueFilters => ({ keep, drop, list: [] });
    const t = (before: CatalogueFilters, now: CatalogueFilters) => keepsAllOf(before, now);
    assert.ok(t(f(["FEMALE"], ["MALE", "INTERSEX"]), f(["FEMALE"], ["MALE"])), "dropping fewer");
    assert.ok(t(f(["FEMALE"], []), f(["FEMALE", "NON_BINARY"], [])), "keeping more");
    assert.ok(t(f(["FEMALE"], []), NO_FILTERS), "no filters now");
    assert.ok(!t(NO_FILTERS, f([], ["MALE"])), "no filters before");
    assert.ok(!t(f(["FEMALE"], []), f(["FEMALE"], ["MALE"])), "dropping more");
    assert.ok(!t(f(["FEMALE", "MALE"], []), f(["FEMALE"], [])), "keeping fewer");
    assert.ok(!t(f([], ["MALE"]), f(["FEMALE"], ["MALE"])), "a keep rule added");
    const k = f(["FEMALE"], ["TRANSGENDER_FEMALE", "TRANSGENDER_MALE"]);
    assert.deepEqual(filtersOfKey(filterKey(k)), k);
    assert.deepEqual(filtersOfKey(""), NO_FILTERS);
  });

  it("leaves hidden genders out of the Performers tab's field, but not out of the Scene", () => {
    const db = fakeWith(1);
    cast(db, 0, ["FEMALE", "MALE"]);
    const item = sceneToItem(db.scenes[0]!, false, { keep: [], drop: [], list: ["FEMALE"] });
    assert.deepEqual((item.fields!.featured as { name: string }[]).map((p) => p.name), ["P 0-0"]);
    assert.deepEqual((item.fields!.performers as { name: string }[]).map((p) => p.name), ["P 0-0", "P 0-1"]);
  });
});

describe("a sync after the import", () => {
  async function imported() {
    const host = hostWith();
    const db = fakeWith(300);
    db.scenes.forEach((s, i) => {
      if (i % 10 === 0) s.tags = [{ id: "tag-1", name: "Old name" }];
    });
    const clock = { t: T0 };
    await runJob(host, db, clock);
    return { host, db, clock };
  }

  it("updates changed Scenes, removes deleted ones and re-fetches renamed Tags' Scenes", async () => {
    const { host, db, clock } = await imported();
    const after = clock.t + 60 * MIN;

    // A Scene changed, one was deleted, and Tag "tag-1" was renamed without touching its Scenes.
    db.scenes[5]!.title = "Better title";
    db.scenes[5]!.updated = iso(after);
    db.scenes = db.scenes.filter((s) => s.id !== "s7");
    db.editsBy["scene-destroys"] = [{ id: "e1", operation: "DESTROY", closed: iso(after), target: { id: "s7" }, merge_sources: [] }];
    db.scenes.forEach((s) => s.tags.forEach((t) => (t.name = "New name")));
    db.editsBy["tag-renames"] = [{ id: "e2", operation: "MODIFY", closed: iso(after), target: { id: "tag-1" }, merge_sources: [], details: { name: "New name" } }];

    db.asked = [];
    clock.t = after + 10 * MIN;
    const steps = await runJob(host, db, clock);
    const items = new Map(host.storedItems(KIND).map((i) => [i.id, i]));
    assert.equal(items.get("s5")!.title, "Better title");
    assert.equal(items.has("s7"), false);
    assert.deepEqual(items.get("s290")!.fields!.tags, ["New name"], "a Scene untouched since the import is re-fetched");
    assert.equal(items.size, 299);
    assert.match(steps.at(-1)!.progress, /Synced StashDB/);
    // Scenes walk + 7 edit streams + 1 batched re-fetch, each one request.
    assert.equal(steps.length, 9);
    const state = await readState(host);
    assert.equal(state.scenesSince, iso(after));
  });

  it("re-fetches the surviving Tag after a merge, once even if several edits name it", async () => {
    const { host, db, clock } = await imported();
    const after = clock.t + 60 * MIN;
    const merge = (id: string) => ({ id, operation: "MERGE" as const, closed: iso(after), target: { id: "tag-1" }, merge_sources: [{ id: `old-${id}` }] });
    db.editsBy["tag-merges"] = [merge("m1"), merge("m2")];
    db.asked = [];
    clock.t = after + MIN;
    await runJob(host, db, clock);
    const refetchPages = db.asked.length - 8;
    assert.equal(refetchPages, 1);
  });
});

describe("StashDB trouble", () => {
  class Down implements StashDB {
    calls = 0;
    readonly failure: "unreachable" | "key_rejected" | "bad_response";
    readonly message: string | undefined;
    constructor(failure: "unreachable" | "key_rejected" | "bad_response", message?: string) {
      this.failure = failure;
      this.message = message;
    }
    async check(): Promise<never> {
      throw new StashDBError(this.failure, "down");
    }
    async scenesByUpdated(): Promise<never> {
      this.calls++;
      throw new StashDBError(this.failure, this.message ?? (this.failure === "unreachable" ? "connect timeout" : "StashDB rejected the API key"));
    }
    async scenesByDate(): Promise<never> {
      return this.scenesByUpdated();
    }
    async scenesByCreated(): Promise<never> {
      throw new StashDBError(this.failure, "down");
    }
    async edits(): Promise<never> {
      throw new StashDBError(this.failure, "down");
    }
    async names(): Promise<never> {
      throw new StashDBError(this.failure, "down");
    }
    async scene(): Promise<never> {
      throw new StashDBError(this.failure, "down");
    }
    performers = this.scene;
    studios = this.scene;
    studioImages = this.scene;
    studiosNamed = this.scene;
    tagsNamed = this.scene;
    scenesByFingerprints = this.scene;
    searchScenes = this.scene;
    tags = this.scene;
    performer = this.scene;
    studio = this.scene;
    tag = this.scene;
  }

  it("retries an unreachable StashDB with growing pauses, then stops without failing", async () => {
    const host = hostWith();
    const db = new Down("unreachable");
    const steps = await runJob(host, db);
    const waits = steps.flatMap((s) => (s.continueInMs ? [s.continueInMs] : []));
    assert.deepEqual(waits, [15_000, 30_000, 60_000, 120_000, 240_000].slice(0, MAX_RETRIES));
    assert.equal(steps.at(-1)!.done, true);
    assert.match(steps.at(-1)!.progress, /next scheduled sync/);
    const state = await readState(host);
    assert.ok(state.run, "the run is kept for the schedule");
    assert.equal(state.lastError!.failure, "unreachable");
  });

  it("keeps every job answer within Ether's 1,024-byte progress limit, however long StashDB's error", async () => {
    // Seen 2026-11-22: Ether ended the full rewrite at 943,635 Scenes with "job progress exceeds 1024 bytes".
    const host = hostWith();
    const db = new Down("bad_response", `HTTP 502: ${"<html>gateway é 😀 ".repeat(200)}`);
    const steps = (await runJob(host, db)).map(fitJobReply);
    for (const s of steps) assert.ok(utf8Length(s.progress) <= JOB_TEXT_MAX_BYTES, `progress is ${utf8Length(s.progress)} bytes`);
    assert.match(steps[0]!.progress, /^StashDB answered badly; trying again in 15 s \(HTTP 502: .*…$/s);
    assert.equal(steps.at(-1)!.done, true);
  });

  it("retries a garbled answer the same way, since one bad page is usually passing", async () => {
    // Seen 2026-11-21: HTTP 200 with a body that is not JSON stopped the full import at 273,000.
    const host = hostWith();
    const db = new Down("bad_response");
    const steps = await runJob(host, db);
    assert.equal(db.calls, MAX_RETRIES + 1);
    assert.match(steps[0]!.progress, /StashDB answered badly; trying again in 15 s/);
    assert.equal(steps.at(-1)!.done, true);
    assert.ok((await readState(host)).run, "the run is kept for the schedule");
  });

  it("forgets the last failure once StashDB answers again, mid-run", async () => {
    const host = hostWith();
    const db = fakeWith(4500);
    // The import walks newest released first.
    const real = db.scenesByDate.bind(db);
    let failed = false;
    db.scenesByDate = (async (...args: Parameters<typeof real>) => {
      if (!failed) {
        failed = true;
        throw new StashDBError("unreachable", "connect timeout");
      }
      return real(...args);
    }) as typeof db.scenesByDate;
    await catalogueStep(host, { stashdb: db, now: () => iso(T0) });
    assert.equal((await readState(host)).lastError!.failure, "unreachable");
    const step = await catalogueStep(host, { stashdb: db, now: () => iso(T0 + 1000) });
    assert.ok(!step.done, "the import carries on");
    assert.equal((await readState(host)).lastError, null);
  });

  it("stops at once on a rejected key, and says so", async () => {
    const host = hostWith();
    const db = new Down("key_rejected");
    const steps = await runJob(host, db);
    assert.equal(steps.length, 1);
    assert.match(steps[0]!.progress, /rejected the API key/);
    assert.equal(db.calls, 1);
  });

  it("carries on from the same page once StashDB is back", async () => {
    const host = hostWith();
    const db = fakeWith(4500);
    await catalogueStep(host, { stashdb: db });
    await catalogueStep(host, { stashdb: new Down("unreachable") });
    db.asked = [];
    await runJob(host, db);
    assert.equal(host.storedItems(KIND).length, 4500);
    assert.equal(db.asked[0]![0], 2);
  });
});

describe("routes", () => {
  it("the schedule starts the first build only once a key is saved and the owner asked for it", async () => {
    // Ether reads `{job}` from the body with a plain json.Unmarshal: it must leave as an object.
    const bare = await handle({ method: "POST", path: WORK_SCHEDULE }, new MemoryHost());
    assert.equal(typeof bare.body, "object");
    assert.deepEqual(bare.body, {});
    const host = hostWith();
    // With the key saved, upkeep (New releases, the recheck) is wanted, but not the catalogue.
    assert.equal(await catalogueTask.wanted(host, Date.now()), null, "a saved key alone builds nothing: What to import comes first");
    const asked = await handle({ method: "POST", path: START_PATH }, host);
    assert.equal(typeof asked.body, "object");
    assert.deepEqual(asked.body, { toast: { text: "The StashDB build starts within 15 minutes", kind: "info" }, refresh: true }, "the build button starts no job: Background work's schedule takes the build");
    assert.notEqual(await catalogueTask.wanted(host, Date.now()), null, "and the schedule carries on from then");
  });

  it("the schedule syncs a catalogue that is already built, with no button", async () => {
    const host = hostWith();
    await host.kv.put(STATE_KEY, JSON.stringify({ version: 1, scenesSince: null, editsSince: null, run: null, lastError: null, lastFinished: "2026-11-20T00:00:00Z" }));
    assert.notEqual(await catalogueTask.wanted(host, Date.now()), null);
  });

  it("the Test button reports a working key through the host's fetch", async () => {
    const host = hostWith();
    const sent: Record<string, string>[] = [];
    (host as unknown as { http: Host["http"] }).http = httpOf(
      (request) => {
        sent.push(request.headers ?? {});
        return { status: 200, headers: {}, body: JSON.stringify({ data: { version: { version: "v0.10.3" }, me: { name: "x", roles: ["READ"] } } }) };
      }
    );
    const res = await handle({ method: "POST", path: "/ether/test" }, host);
    const body = res.body as unknown as { ok: boolean; message: string };
    assert.equal(body.ok, true);
    // The message is the set-up checklist's verdict (test/test-verdict.test.ts).
    assert.match(body.message, /^Next is Choose what to import, in the plugin's setup, on its Overview tab\./);
    assert.equal(sent[0]!.ApiKey, "key");
  });

  it("the Test button fails, as a 200, on a rejected key", async () => {
    const host = hostWith();
    (host as unknown as { http: Host["http"] }).http = httpOf(() => ({ status: 401, headers: {}, body: "" }));
    const res = await handle({ method: "POST", path: "/ether/test" }, host);
    assert.equal(res.status, 200);
    assert.match((res.body as unknown as { message: string }).message, /rejected the API key/);
  });
});

describe("write size", () => {
  it("shrinks a write that held Ether's write slot too long, to about the target", () => {
    assert.equal(nextBatch(100, WRITE_TARGET_MS * 4), 25);
    assert.equal(nextBatch(100, 280_000), 1, "a cold 4 m 40 s write drops to one item");
    assert.equal(nextBatch(1, 60_000), 1);
  });
  it("grows back when writes are quick, up to UPSERT_BATCH", () => {
    assert.equal(nextBatch(1, 100), 2);
    assert.equal(nextBatch(40, 100), 50);
    assert.equal(nextBatch(UPSERT_BATCH, 10), UPSERT_BATCH);
  });
  it("keeps the size when a write is near the target", () => {
    assert.equal(nextBatch(60, WRITE_TARGET_MS), 60);
  });
});

describe("Scene counts kept by the catalogue job (src/stash/counts.ts)", () => {
  /** 1,500 Scenes a third tagged Big, served 100 a page, so the tally is stored mid-walk. */
  function tagged() {
    const db = fakeWith(1500);
    db.cap = 100;
    db.scenes.forEach((s, i) => {
      if (i % 3 === 0) s.tags = [{ id: "t-big", name: "Big" }];
    });
    return db;
  }
  const step = (host: Host, db: StashDB, clock: { t: number }) => catalogueStep(host, { stashdb: db, now: () => iso((clock.t += 1000)) });

  it("are kept per instance: read again after a restart or forgetCounts, never another instance's", async () => {
    const meta = JSON.stringify({ version: 1, live: { scenes: 10, expected: 10, fromStart: true, at: "x", coverage: 1 } });
    const big = async (h: MemoryHost, n?: number) => {
      if (n !== undefined) await h.kv.put("counts/live/tags", JSON.stringify({ Big: n }));
      return (await readCounts(h, ["tags"]))!.of("tags", "Big");
    };
    const host = new MemoryHost();
    const other = new MemoryHost();
    await host.kv.put("counts/meta", meta);
    await other.kv.put("counts/meta", meta);
    assert.equal(await big(host, 3), 3);
    assert.equal(await big(host, 4), 3, "kept: the same tally in use");
    assert.equal(await big(other, 7), 7);
    assert.equal(await big(host), 3, "another instance's read is its own");
    restartInstanceForTest(host);
    assert.equal(await big(host), 4);
    assert.equal(await big(host, 5), 4);
    forgetCounts(host);
    assert.equal(await big(host), 5);
  });

  it("counts every Scene an import writes: scaled while it runs, exact once the walk ends", async () => {
    const host = hostWith();
    const db = tagged();
    const clock = { t: T0 };
    for (let i = 0; i < TALLY_FLUSH_CALLS; i++) await step(host, db, clock);
    const mid = (await readCounts(host))!;
    assert.ok(mid, "stored after TALLY_FLUSH_CALLS calls");
    assert.equal(mid.coverage, 1000 / 1500);
    assert.equal(mid.scenes, 1500, "StashDB's count of the walk");
    assert.ok(Math.abs(mid.of("tags", "Big") - 500) <= 2, `1,000 Scenes counted, scaled to the walk (${mid.of("tags", "Big")})`);
    await runJob(host, db, clock);
    const done = (await readCounts(host))!;
    assert.equal(done.coverage, 1);
    assert.equal(done.of("tags", "Big"), 500);
    assert.equal(done.of("availability", "no"), 1500);
    assert.equal(done.of("tags", "Nothing"), 0);
    assert.deepEqual(await host.kv.list("counts/next/"), [], "the walk's tally replaced the one in use");
  });

  it("adds the Scenes a sync finds new, not the ones it finds changed", async () => {
    const host = hostWith();
    const db = tagged();
    const clock = { t: T0 };
    await runJob(host, db, clock);
    const after = clock.t + 60 * MIN;
    for (const n of [9001, 9002]) db.scenes.push({ ...FakeStashDB.scene(n, after), tags: [{ id: "t-big", name: "Big" }] });
    db.scenes[0]!.updated = iso(after);
    db.scenes[0]!.title = "Changed";
    clock.t = after + 10 * MIN;
    await runJob(host, db, clock);
    assert.equal((await readCounts(host))!.of("tags", "Big"), 502);
  });

  it("walks a catalogue counted before counts were kept once, then syncs as usual", async () => {
    const host = hostWith();
    const db = tagged();
    const clock = { t: T0 };
    await runJob(host, db, clock);
    for (const key of await host.kv.list("counts/")) await host.kv.delete(key);
    clock.t += 60 * MIN;
    await step(host, db, clock);
    assert.equal((await readState(host)).run!.full, true, "a full walk, to count every Scene");
    await runJob(host, db, clock);
    assert.equal((await readCounts(host))!.of("tags", "Big"), 500);
    clock.t += 60 * MIN;
    await step(host, db, clock);
    assert.notEqual((await readState(host)).run?.full, true);
  });

  it("scales a tally begun partway through a walk (the plugin updated mid-rewrite)", async () => {
    const host = hostWith();
    const db = tagged();
    const clock = { t: T0 };
    for (let i = 0; i < 6; i++) await step(host, db, clock);
    // As if the counting code arrived now: no tally kept so far.
    for (const key of await host.kv.list("counts/")) await host.kv.delete(key);
    const state = await readState(host);
    delete state.run!.tally;
    await host.kv.put(STATE_KEY, JSON.stringify(state));
    await runJob(host, db, clock);
    const counts = (await readCounts(host))!;
    assert.equal(counts.coverage, 900 / 1500, "the last 900 of 1,500 Scenes were counted");
    assert.ok(Math.abs(counts.of("tags", "Big") - 500) <= 2, `scaled up to the walk (${counts.of("tags", "Big")})`);
  });

  /** A catalogue whose tally began 600 Scenes into the walk: 600 Big Scenes, not spread evenly. */
  async function scaledTally() {
    const host = hostWith();
    const db = tagged();
    db.scenes.forEach((s, i) => (s.tags = i >= 900 ? [{ id: "t-big", name: "Big" }] : []));
    const clock = { t: T0 };
    for (let i = 0; i < 6; i++) await step(host, db, clock);
    for (const key of await host.kv.list("counts/")) await host.kv.delete(key);
    const state = await readState(host);
    delete state.run!.tally;
    await host.kv.put(STATE_KEY, JSON.stringify(state));
    await runJob(host, db, clock);
    forgetCounts(host);
    return { host, db, clock };
  }

  it("counts a scaled tally again from Ether's items between runs, never browsing, before the next sync", async () => {
    // Live 2026-11-22: a tally begun at Scene 91,300 of 989,996 and scaled had Red hair 2.8% low,
    // because the Scenes it missed (the walk's first) were not like the rest.
    const { host, db, clock } = await scaledTally();
    const scaled = (await readCounts(host))!;
    assert.equal(scaled.coverage, 900 / 1500);
    assert.equal(scaled.of("tags", "Big"), 1000, "600 of the 900 counted, scaled: far from 600");
    // A browse a job may not use (Ether refuses it there): the recount must not need it.
    const eb = etherBrowse(host.storedItems(KIND));
    (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: eb.browse };

    clock.t += 60 * MIN;
    // Each finished run has asked Ether for one item, for its count of the Scenes (`countInEther`).
    const before = host.calls.items;
    const recount = await step(host, db, clock);
    assert.match(recount.progress, /Counted the Catalogue's 1,500 Scenes again from Ether/);
    assert.equal(recount.continueInMs, REQUEST_GAP_MS);
    assert.equal((await readState(host)).run, null, "no run began meanwhile");
    assert.equal(eb.asked.length, 0, "no browse");
    assert.equal(host.calls.items - before, 2, "1,500 items, 1,000 a page");
    forgetCounts(host);
    const exact = (await readCounts(host))!;
    assert.equal(exact.coverage, 1);
    assert.equal(exact.scenes, 1500);
    assert.equal(exact.of("tags", "Big"), 600);
    assert.deepEqual(await host.kv.list("counts/next/"), []);
    // Then syncs as usual, and recounts no more.
    await step(host, db, clock);
    assert.ok((await readState(host)).run, "the sync began");
    await runJob(host, db, clock);
    await step(host, db, clock);
    assert.equal(host.calls.items - before, 3, "the finished sync's one item, and no page of a recount");
  });

  it("refuses kinds.browse and kinds.visible inside the job, as Ether does", async () => {
    const host = hostWith();
    const eb = etherBrowse([]);
    (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: eb.browse, visible: () => [] };
    const job = asJobHost(host);
    assert.throws(() => job.kinds!.browse!(KIND, {}), new RegExp(`kinds.browse ${ADAPTER_ONLY}`));
    assert.throws(() => job.kinds!.visible!(KIND, []), /kinds.visible requires an authenticated frontend adapter viewer/);
    assert.equal(typeof job.kinds!.items, "function", "kinds.items stays: a catalog provider may list its items");
    assert.equal(job.kv, host.kv);
  });

  it("begins again a recount recorded by the browse of 2026-11-22, which never counted a page", async () => {
    const { host, db, clock } = await scaledTally();
    const meta = (await readMeta(host.kv))!;
    // As live: `next` {scenes: 0, recount: {cursor: ""}} with no method, left by the failed browse.
    meta.next = { scenes: 0, expected: null, fromStart: true, at: iso(clock.t), v: TALLY_VERSION, recount: { cursor: "eyJzIjoicmVsZWFzZWQifQ" } };
    await host.kv.put("counts/meta", JSON.stringify(meta));
    await host.kv.put("counts/next/tags", JSON.stringify({ Big: 7 }));
    clock.t += 60 * MIN;
    const r = await step(host, db, clock);
    assert.match(r.progress, /Counted the Catalogue's 1,500 Scenes again/);
    forgetCounts(host);
    assert.equal((await readCounts(host))!.of("tags", "Big"), 600, "the stale next was cleared first");
  });

  it("drops a next tally left without its walk, so a recount can start", async () => {
    // Live 2026-11-23: a full run was removed, its `next` tally ({scenes: 0}, no recount) stayed,
    // and no recount (here: for a tally of an older version) ever began behind it.
    const { host, db, clock } = await scaledTally();
    const meta = (await readMeta(host.kv))!;
    meta.next = { scenes: 0, expected: null, fromStart: true, at: iso(clock.t), v: TALLY_VERSION };
    await host.kv.put("counts/meta", JSON.stringify(meta));
    await host.kv.put("counts/next/tags", JSON.stringify({ Big: 7 }));
    assert.equal((await readState(host)).run, null);
    clock.t += 60 * MIN;
    const r = await step(host, db, clock);
    assert.match(r.progress, /Counted the Catalogue's 1,500 Scenes again/);
    forgetCounts(host);
    assert.equal((await readCounts(host))!.of("tags", "Big"), 600);
  });

  it("says why a recount failed, lets the sync run while it waits, and counts the sync's new Scenes once", async () => {
    const { host, db, clock } = await scaledTally();
    const kinds = host.kinds;
    let fail = false;
    (host as unknown as Record<string, unknown>).kinds = {
      ...kinds,
      items: (kind: string, cursor: string, limit: number) => {
        if (fail) throw new Error("database is locked");
        return kinds.items!(kind, cursor, limit);
      },
    };
    // One page counted, in one call (a budget of one page).
    const first = await recountStep(host, async (c, l) => host.kinds.items!(KIND, c, l), iso((clock.t += 60 * MIN)), { budgetMs: 0 });
    assert.deepEqual([first!.counted, first!.done], [1000, false]);
    const cursor = recountCursor(await readMeta(host.kv))!;

    fail = true;
    const failed = await step(host, db, clock);
    assert.match(failed.progress, /Recounting the Catalogue's Scenes from Ether failed at 1,000 of 1,500: database is locked; trying again in 15 min/);
    assert.equal((await readMeta(host.kv))!.next!.recount!.failures, 1);
    // The sync runs meanwhile; two new Scenes, one before the recount's cursor and one after it.
    const after = clock.t + 5 * MIN;
    const early = { ...FakeStashDB.scene(9001, after), tags: [{ id: "t-big", name: "Big" }] };
    const late = { ...FakeStashDB.scene(9002, after), tags: [{ id: "t-big", name: "Big" }] };
    early.id = "0" + cursor.slice(1);
    late.id = "~" + cursor.slice(1);
    db.scenes.push(early, late);
    clock.t = after + MIN;
    const sync = await step(host, db, clock);
    assert.doesNotMatch(sync.progress, /Recount/, "waiting: the sync goes ahead");
    assert.ok((await readState(host)).run);
    await runJob(host, db, clock);

    fail = false;
    clock.t += 20 * MIN;
    const resumed = await step(host, db, clock);
    assert.match(resumed.progress, /Counted the Catalogue's 1,502 Scenes again from Ether/);
    forgetCounts(host);
    const counts = (await readCounts(host))!;
    assert.equal(counts.of("tags", "Big"), 602, "each new Scene once: the early one from the sync, the late one read by the recount");
    assert.equal(counts.scenes, 1502);
    assert.equal((await health(host)).status, "ok");
  });

  it("gives up after RECOUNT_TRIES failures, and says so on Diagnostics, not in health", async () => {
    const { host, db, clock } = await scaledTally();
    (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, items: () => { throw new Error("kinds.items: unavailable"); } };
    const said: string[] = [];
    for (let i = 0; i < RECOUNT_TRIES; i++) {
      clock.t += 24 * 60 * MIN;
      said.push((await step(host, db, clock)).progress);
      await runJob(host, db, clock);
    }
    assert.equal(said.filter((p) => /Recounting the Catalogue's Scenes from Ether failed/.test(p)).length, RECOUNT_TRIES);
    assert.match(said.at(-1)!, /trying again in a day; the counts stay as they are until then/);
    const meta = await readMeta(host.kv);
    assert.equal(needsRecount(meta, T0), false);
    assert.equal(recountGaveUp(meta), "kinds.items: unavailable");
    // Not something the Owner can fix, so a row on Diagnostics and never a reason for attention.
    const counts = (await diagnosticsPage(host)).data.catalogue.find((r) => r.key === "counts")!;
    assert.equal(counts.value, "Recounting from Ether failed; trying again within a day (kinds.items: unavailable)");
    assert.equal(counts.tone, "warning");
    assert.equal((await health(host)).status, "ok");
    clock.t += 12 * 60 * MIN;
    assert.doesNotMatch((await step(host, db, clock)).progress, /Recount/);
    await runJob(host, db, clock);
    clock.t += 24 * 60 * MIN;
    assert.match((await step(host, db, clock)).progress, /failed .*trying again in 15 min/, "begun again a day on");
  });

  it("leaves a catalogue due a walk of every Scene to that walk's own count", async () => {
    const { host, db, clock } = await scaledTally();
    const state = await readState(host);
    state.itemShape = ITEM_SHAPE - 1;
    await host.kv.put(STATE_KEY, JSON.stringify(state));
    clock.t += 60 * MIN;
    const before = host.calls.items;
    await step(host, db, clock);
    assert.equal((await readState(host)).run!.full, true);
    assert.equal(host.calls.items, before);
    assert.equal((await readMeta(host.kv))!.next!.recount, undefined, "the walk counts afresh");
  });
});

// Live, 2026-12-24 (#147): 1 Scenes Available said beside 125 in Ether, and every Studio only ThePornDB has left out.
describe("the Scene counts beside Scenes no StashDB walk writes", () => {
  const theirs = (i: number): KindItemInput =>
    ({ level: "scene", id: `tpdb-${String(i).padStart(4, "0")}`, title: `Theirs ${i}`, fields: { studio: "Meadow Films", availability: i < 7 ? "yes" : "no" } });

  async function built(theirsHeld: number) {
    const host = hostWith();
    const db = new FakeStashDB();
    db.scenes = Array.from({ length: 50 }, (_, i) => FakeStashDB.scene(i, T0 - i * MIN));
    await host.kinds.upsert(KIND, Array.from({ length: theirsHeld }, (_, i) => theirs(i)));
    await host.kv.put(BUILD_KEY, "yes");
    const clock = { t: T0 };
    await runJob(host, db, clock);
    return { host, db, clock };
  }

  it("count them as soon as a build ends, without a sync, and say so once", async () => {
    const { host, db, clock } = await built(20);
    assert.equal((await readCounts(host))!.of("studio", "Meadow Films"), 0, "the walk alone");
    assert.equal(await catalogueWanted(host, clock.t), "recount");
    const recount = await catalogueStep(host, { stashdb: db, now: () => iso((clock.t += 1000)) });
    assert.match(recount.progress, /Counted the Catalogue's 70 Scenes again from Ether/);
    assert.equal(recount.done, true);
    assert.equal((await readState(host)).run, null, "no sync began");
    const counts = (await readCounts(host))!;
    assert.deepEqual([counts.scenes, counts.of("studio", "Meadow Films"), counts.of("availability", "yes")], [70, 20, 7]);
    assert.equal(await catalogueWanted(host, clock.t), null, "nothing owed until the hour");
  });

  it("leave out one Merged into StashDB's, which is not a difference to recount for", async () => {
    const { host, db, clock } = await built(20);
    await host.kinds.upsert(KIND, [hiddenFromLists(theirs(0))]);
    await catalogueStep(host, { stashdb: db, now: () => iso((clock.t += 1000)) });
    const counts = (await readCounts(host))!;
    assert.deepEqual([counts.scenes, counts.of("availability", "yes")], [69, 6]);
    assert.equal(needsRecount(await readMeta(host.kv), clock.t, 70), false);
  });

  it("are recounted hourly in a small library, and in a large one only once it has changed by over 1%", () => {
    const meta = (inEther: number | undefined, scenes = inEther!) => ({ version: 1 as const, live: { scenes, expected: scenes, fromStart: true, at: iso(T0), coverage: 1, v: TALLY_VERSION, ...(inEther !== undefined ? { inEther } : {}) } });
    const hour = T0 + 60 * MIN;
    assert.equal(needsRecount(meta(9_000), T0 + MIN, 9_500), false, "within the hour");
    assert.equal(needsRecount(meta(9_000), hour, 9_000), true);
    assert.equal(needsRecount(meta(1_000_000), hour, 1_009_000), false);
    assert.equal(needsRecount(meta(1_000_000), hour, 1_011_000), true);
    assert.equal(needsRecount(meta(undefined, 1_000_000), T0 + MIN, 1_000_000), false, "a walk's tally of every Scene");
    assert.equal(needsRecount(meta(undefined, 1_000_000), T0 + MIN, 1_000_150), true, "a walk's that missed some, at once");
    assert.equal(needsRecount(meta(1_000_000), T0 + 8 * 24 * 60 * MIN, 1_000_000), true, "weekly: as many came as went");
  });
});

describe("recounting the Scene counts from Ether (src/stash/counts.ts)", () => {
  const items: KindItemInput[] = Array.from({ length: 2500 }, (_, i) => ({
    id: `s${String(i).padStart(4, "0")}`,
    level: "scene",
    title: `Scene ${i}`,
    released: 1_000_000 + i,
    fields: { tags: i % 2 === 0 ? ["Even"] : [], ...(i % 5 === 0 ? { ages: ["20", "41"] } : {}) },
  }));
  function listing() {
    const host = new MemoryHost();
    host.kinds.upsert(KIND, items);
    return { host, list: async (cursor: string, limit: number) => host.kinds.items!(KIND, cursor, limit) };
  }

  it("pages the items over several calls, resuming where it stopped, then replaces the tally in use", async () => {
    const { host, list } = listing();
    // A tally in use counted before `agespan`, from the start: still recounted (TALLY_VERSION).
    await host.kv.put("counts/meta", JSON.stringify({ version: 1, live: { scenes: 10, expected: 10, fromStart: true, at: "x", coverage: 1 } }));
    assert.equal(needsRecount(await readMeta(host.kv), T0), true);
    const calls = [];
    for (let i = 0; i < 5; i++) {
      const r = await recountStep(host, list, "2026-11-22T00:00:00Z", { budgetMs: 0 });
      calls.push(r);
      if (r?.done) break;
    }
    assert.deepEqual(calls.map((r) => r && [r.counted, r.total, r.done]), [[1000, 2500, false], [2000, 2500, false], [2500, 2500, true]]);
    const meta = (await readMeta(host.kv))!;
    assert.equal(meta.next, undefined);
    assert.deepEqual([meta.live!.scenes, meta.live!.coverage, meta.live!.fromStart, meta.live!.v], [2500, 1, true, TALLY_VERSION]);
    forgetCounts(host);
    const counts = (await readCounts(host, ["tags", "ages"]))!;
    assert.equal(counts.of("tags", "Even"), 1250);
    assert.equal(counts.of("agespan", "20-41"), 500);
    assert.equal(needsRecount(meta, T0), false);
    assert.equal(await recountStep(host, list, "later"), null);
  });

  it("gives way to a walk that starts counting afresh", async () => {
    const { host, list } = listing();
    await host.kv.put("counts/meta", JSON.stringify({ version: 1, live: { scenes: 10, expected: 20, fromStart: false, at: "x", coverage: 0.5 } }));
    await recountStep(host, list, "2026-11-22T00:00:00Z", { budgetMs: 0 });
    await startTally(host.kv, true, 3000, "t2");
    assert.equal(needsRecount(await readMeta(host.kv), T0), false, "the walk's tally will replace the estimate");
    assert.equal(await recountStep(host, list, "2026-11-22T00:01:00Z", { budgetMs: 0 }), null);
    assert.equal((await readMeta(host.kv))!.next!.expected, 3000);
  });
});

describe("job answer limit", () => {
  it("cuts text to the byte limit without splitting a character, and leaves short text alone", () => {
    assert.equal(clipBytes("short"), "short");
    const exact = "a".repeat(JOB_TEXT_MAX_BYTES);
    assert.equal(clipBytes(exact), exact);
    for (const unit of ["a", "é", "€", "😀"]) {
      const cut = clipBytes(unit.repeat(2000));
      assert.ok(utf8Length(cut) <= JOB_TEXT_MAX_BYTES);
      assert.ok(cut.endsWith("…"));
      assert.ok(!cut.includes("�"));
      assert.equal([...cut.slice(0, -1)].every((ch) => ch === unit), true);
    }
    assert.deepEqual(fitJobReply({ progress: "ok", continueInMs: 1000 }), { progress: "ok", continueInMs: 1000 });
  });
});

describe("removals over Ether's 1,000-item limit", () => {
  it("are sent in batches Ether takes when a tighter filter leaves a whole page out", async () => {
    const settings: Record<string, unknown> = {};
    const host = hostWith(settings);
    const db = fakeWith(2500);
    db.scenes.forEach((s, i) => (s.performers = [{ as: null, performer: { id: `p${i}`, name: `P ${i}`, disambiguation: null, gender: "MALE", deleted: false, merged_into_id: null } }]));
    const clock = { t: T0 };
    await runJob(host, db, clock);
    assert.equal(host.storedItems(KIND).length, 2500);
    settings.genderMale = "excluded";
    const steps = await runJob(host, db, clock);
    assert.match(steps.at(-1)!.progress, /Synced StashDB/);
    assert.equal(host.storedItems(KIND).length, 0);
  });
});
