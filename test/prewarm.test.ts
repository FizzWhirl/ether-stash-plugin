// Prewarming new Scenes from favourite Performers and Studios: the catalogue sync queues them, the
// schedule starts the job, the job prepares one Scene at a time, and a Play then answers at once.
// On the memory host with a fake StashDB, fake indexers and debrid, and a fake language model that
// must never be asked.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { catalogueStep, type JobStep } from "../src/catalogue/job.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { KIND } from "../src/catalogue/kind.ts";
import type { Host, KindItemInput } from "../src/host.ts";
import { ASKED_PREFIX } from "../src/playback/asked.ts";
import { PREWARM_SCENE_GAP_MS, PREWARM_YIELD_MS, preparedAheadWanted, prewarmStep, type PrewarmStep } from "../src/playback/prewarm.ts";
import {
  ITEM_PREFIX,
  PREWARM_RETRIES_MAX,
  PREWARM_RETRY_AFTER_MS,
  QUEUE_KEY,
  PREWARM_PER_DAY,
  PREWARM_PER_SYNC,
  STATE_KEY,
  utcDay,
  PREWARM_QUEUE_MAX,
  queueForPrewarm,
  readPrewarmState,
  readQueue,
  readQueued,
  releasedLately,
} from "../src/playback/prewarm-queue.ts";
import { prepare, resolve } from "../src/playback/resolve.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { allFavourites, ViewerState } from "../src/stash/viewer-state.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeAI } from "../src/testing/fake-ai.ts";
import { FakeStashDB, fakeWith, iso, MIN, T0 } from "../src/testing/fake-stashdb.ts";
import { MemoryHost, type FakeSourcesOptions } from "../src/testing/memory-host.ts";

const DAY = 24 * 60 * MIN;

const performer = (id: string, name: string) => ({ as: null, performer: { id, name, disambiguation: null, gender: null, deleted: false, merged_into_id: null } });

/** A new Scene in StashDB, created (and updated) at `at`. */
function newScene(id: string, at: number, extra: Partial<StashScene> = {}): StashScene {
  return { ...FakeStashDB.scene(0, at), id, title: `Scene ${id}`, ...extra };
}

/** Scene A: Nomi Carter (a favourite Performer), released two days before T0. */
const sceneA = (at: number) => newScene("a0000000-0000-4000-8000-00000000000a", at, {
  title: "Corrupting Abstinence",
  release_date: "2026-11-17",
  studio: { id: "st-brazzers", name: "Brazzers Exxtra", parent: null },
  performers: [performer("p-nomi", "Nomi Carter")],
});
/** Scene B: from Vixen (a favourite Studio), released a week before T0. */
const sceneB = (at: number) => newScene("b0000000-0000-4000-8000-00000000000b", at, {
  title: "Golden Hour",
  release_date: "2026-11-12",
  studio: { id: "st-vixen", name: "Vixen", parent: null },
  performers: [performer("p-lily", "Lily Larimar")],
});
const RIGHT_A = "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 2160p MP4-WRB";
const RIGHT_B = "Vixen 26 11 12 Lily Larimar Golden Hour XXX 2160p MP4-WRB";
const NZB_B = "https://indexer.example/getnzb/b";

/** Two Viewers: one likes Nomi Carter, the other Vixen. */
async function favourites(host: Host): Promise<void> {
  await new ViewerState(host.kv, "1").setFavourite("performer", "p-nomi", true);
  await new ViewerState(host.kv, "2").setFavourite("studio", "st-vixen", true);
  await new ViewerState(host.kv, "2").setFavourite("tag", "t-ignored", true);
}

function libraryHost(sources: FakeSourcesOptions = {}): MemoryHost {
  const host = new MemoryHost({ sources });
  host.secrets.set(API_KEY_SECRET, "key");
  return host;
}

/** Run the catalogue job to the end, as Ether would. */
async function runCatalogue(host: Host, db: FakeStashDB, clock: { t: number }): Promise<JobStep[]> {
  const steps: JobStep[] = [];
  for (let i = 0; i < 1000; i++) {
    const step = await catalogueStep(host, { stashdb: db, now: () => iso((clock.t += 1000)) });
    steps.push(step);
    if (step.done || step.continueInMs === undefined) return steps;
  }
  throw new Error("catalogue job did not finish");
}

/** Import a small catalogue at T0, then add `fresh` Scenes and sync. */
async function importThenSync(host: Host, fresh: (at: number) => StashScene[], before?: (db: FakeStashDB) => Promise<void> | void) {
  const db = fakeWith(3);
  const clock = { t: T0 };
  await runCatalogue(host, db, clock);
  const at = clock.t + 10 * MIN;
  db.scenes.push(...fresh(at));
  await before?.(db);
  clock.t = at + MIN;
  return { db, steps: await runCatalogue(host, db, clock), now: clock.t };
}

/** A call clock that moves 4 s each time it is read: one slow step per call, as in Ether. */
function ticking(start: number) {
  let t = start;
  return () => (t += 4000);
}

/** Run the prewarm job to the end; each call's searches recorded apart. */
async function runPrewarm(host: Host, calls: Array<Record<string, unknown>>, start: number) {
  const steps: { step: PrewarmStep; queries: string[] }[] = [];
  let now = start;
  for (let i = 0; i < 200; i++) {
    const before = calls.length;
    const step = await prewarmStep(host, now, ticking(now));
    const queries = calls.slice(before).filter((c) => c.kind === "indexer_search").map((c) => String(c.query));
    steps.push({ step, queries });
    if (step.done) return steps;
    now += step.continueInMs ?? 1000;
  }
  throw new Error("prewarm job did not finish");
}

describe("favourites for prewarming", () => {
  it("are every Viewer's favourite Performers and Studios together, without tags", async () => {
    const host = new MemoryHost();
    await favourites(host);
    await new ViewerState(host.kv, "3").setFavourite("performer", "p-other", true);
    await host.kv.put("favourites/4", "not json");
    const all = await allFavourites(host.kv);
    assert.deepEqual([...all.performer].sort(), ["p-nomi", "p-other"]);
    assert.deepEqual([...all.studio], ["st-vixen"]);
  });

  it("count a Scene released within 90 days, never one undated or older", () => {
    const now = T0;
    assert.equal(releasedLately(undefined, now), false);
    assert.equal(releasedLately((now - 10 * DAY) / 1000, now), true);
    assert.equal(releasedLately((now - 91 * DAY) / 1000, now), false);
    assert.equal(releasedLately((now + 30 * DAY) / 1000, now), false, "not released yet");
  });
});

describe("the catalogue sync queues new Scenes from favourites", () => {
  it("queues only Scenes new in this sync, released lately, by a favourite Performer or Studio", async () => {
    const host = libraryHost();
    await favourites(host);
    const { steps } = await importThenSync(host, (at) => [
      sceneA(at),
      sceneB(at),
      newScene("c-old-release", at, { release_date: "2025-01-01", performers: [performer("p-nomi", "Nomi Carter")] }),
      newScene("d-undated", at, { performers: [performer("p-nomi", "Nomi Carter")] }),
      newScene("e-not-favourite", at, { release_date: "2026-11-15", performers: [performer("p-x", "Someone Else")] }),
    ], (db) => {
      // An old Scene updated now (not new) with a favourite Performer: an update, not queued.
      const old = db.scenes.find((s) => s.id === "s1")!;
      Object.assign(old, { updated: iso(T0 + 20 * MIN), release_date: "2026-11-16", performers: [performer("p-nomi", "Nomi Carter")] });
    });
    const queue = await readQueue(host.kv);
    assert.deepEqual([...queue.ids].sort(), [sceneA(0).id, sceneB(0).id].sort());
    const stored = await readQueued(host.kv, sceneA(0).id);
    assert.equal(stored?.item.title, "Corrupting Abstinence", "the item as written to Ether");
    assert.match(steps.at(-1)!.progress, /2 new from favourites and saved filters queued to prepare/);
  });

  it("queues nothing on the first import, and nothing without favourites", async () => {
    const host = libraryHost();
    const db = fakeWith(0);
    db.scenes.push(sceneA(T0));
    await favourites(host);
    await runCatalogue(host, db, { t: T0 });
    assert.deepEqual((await readQueue(host.kv)).ids, [], "an import makes every Scene new");

    const bare = libraryHost();
    await importThenSync(bare, (at) => [sceneA(at)]);
    assert.deepEqual((await readQueue(bare.kv)).ids, []);
  });

  it(`queues at most ${PREWARM_PER_SYNC} in one sync`, async () => {
    const host = libraryHost();
    await favourites(host);
    await importThenSync(host, (at) =>
      Array.from({ length: PREWARM_PER_SYNC + 5 }, (_, i) => newScene(`n${String(i).padStart(3, "0")}`, at + i, { release_date: "2026-11-10", performers: [performer("p-nomi", "Nomi Carter")] })));
    assert.equal((await readQueue(host.kv)).ids.length, PREWARM_PER_SYNC);
  });

  it(`keeps at most ${PREWARM_QUEUE_MAX} waiting, dropping the oldest`, async () => {
    const host = new MemoryHost();
    await favourites(host);
    const now = T0;
    const written = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => {
        const scene = newScene(`q${String(from + i).padStart(4, "0")}`, now, { release_date: "2026-11-10", performers: [performer("p-nomi", "Nomi Carter")] });
        return { scene, item: sceneToItem(scene, false), isNew: true };
      });
    assert.equal(await queueForPrewarm(host.kv, written(0, 150), 1000, now), 150);
    assert.equal(await queueForPrewarm(host.kv, written(150, 60), 1000, now), 60);
    const ids = (await readQueue(host.kv)).ids;
    assert.equal(ids.length, PREWARM_QUEUE_MAX);
    assert.equal(ids[0], "q0010", "the ten oldest dropped");
    assert.equal(await host.kv.get(`${ITEM_PREFIX}q0000`), null, "with their stored items");
    assert.notEqual(await host.kv.get(`${ITEM_PREFIX}q0209`), null);
  });

  it("skips a Scene that already has stored Releases (it is written Available)", async () => {
    const host = libraryHost();
    await favourites(host);
    await new ReleaseStore(host).update(sceneA(0).id, () => ({ releases: [{ title: RIGHT_A, infoHash: "aa".repeat(20), cached: true }], checkedAt: 1 }));
    await importThenSync(host, (at) => [sceneA(at), sceneB(at)]);
    assert.deepEqual((await readQueue(host.kv)).ids, [sceneB(0).id]);
  });
});

describe("Prepared ahead's want", () => {
  it("is there only while a Scene waits", async () => {
    const host = libraryHost();
    assert.equal(await preparedAheadWanted(host), null);
    await favourites(host);
    await importThenSync(host, (at) => [sceneA(at)]);
    assert.equal(await preparedAheadWanted(host), "waiting");
    // Once the task has finished with it, nothing waits (its retry, if any, is hours away).
    let step: PrewarmStep;
    do step = await prewarmStep(host, Date.now(), ticking(T0)); while (!step.done);
    assert.equal(await preparedAheadWanted(host), null);
  });
});

describe("the prewarm daily limit", () => {
  it("starts no new Scene once today's limit is reached, and the schedule stays quiet until tomorrow", async () => {
    const host = libraryHost();
    await favourites(host);
    await importThenSync(host, (at) => [sceneA(at)]);
    const now = T0 + DAY;
    await host.kv.put(STATE_KEY, JSON.stringify({ version: 1, done: [], prewarmed: 0, nothing: 0, skipped: 0, today: { day: utcDay(now), started: PREWARM_PER_DAY } }));
    const step = await prewarmStep(host, now, ticking(T0));
    assert.equal(step.done, true);
    assert.equal(step.progress, `Prepared 0 new Scenes ahead; 1 waiting. Today's limit of ${PREWARM_PER_DAY} is reached.`);
    assert.match(host.logs.at(-1)!, new RegExp(`^info: Prepared ahead: .*limit of ${PREWARM_PER_DAY} Scenes is reached`));
    // The next UTC day starts afresh.
    const next = await prewarmStep(host, now + DAY, ticking(T0));
    assert.doesNotMatch(next.progress, /limit of/);
    const state = await readPrewarmState(host.kv);
    assert.equal(state.today?.day, utcDay(now + DAY));
    assert.equal(state.today?.started, 1);
  });
});

describe("Prepare new Scenes ahead, switched off", () => {
  it("queues no new Scene, and leaves those queued before alone", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const host = libraryHost({ calls, search: () => [] });
    await favourites(host);
    const { db, now } = await importThenSync(host, (at) => [sceneA(at)]);
    (host as unknown as { settings: unknown }).settings = { get: () => ({ prepareAhead: false }) };
    db.scenes.push(sceneB(now + MIN));
    await runCatalogue(host, db, { t: now + 2 * MIN });
    assert.deepEqual((await readQueue(host.kv)).ids, [sceneA(0).id], "B is not queued");
    assert.equal(await preparedAheadWanted(host, now), null);
    const before = calls.length;
    assert.equal((await prewarmStep(host, now, ticking(now))).done, true);
    assert.equal(calls.length, before, "A is not searched");
  });

  it("still looks for a Scene with a Local file that a Viewer opened, and nothing after it", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const host = libraryHost({ calls, search: () => [] });
    await favourites(host);
    const { now } = await importThenSync(host, (at) => [sceneA(at)]);
    (host as unknown as { settings: unknown }).settings = { get: () => ({ prepareAhead: false }) };
    await host.kv.put(`${ASKED_PREFIX}${sceneB(0).id}`, JSON.stringify({ askedAt: now, item: sceneToItem(sceneB(now), false) }));
    assert.equal(await preparedAheadWanted(host, now), "opened");
    const steps = await runPrewarm(host, calls, now);
    const queries = steps.flatMap((s) => s.queries);
    assert.ok(queries.some((q) => /Vixen/.test(q)));
    assert.ok(!queries.some((q) => /Brazzers/.test(q)));
  });

  it("lets a Scene in hand go, so an opened one waits for nothing, and prepares it once switched on again", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const host = libraryHost({ calls, search: () => [] });
    await favourites(host);
    const { now } = await importThenSync(host, (at) => [sceneA(at)]);
    let on = true;
    (host as unknown as { settings: unknown }).settings = { get: () => ({ prepareAhead: on }) };
    await prewarmStep(host, now, ticking(now));
    assert.equal((await readPrewarmState(host.kv)).current?.id, sceneA(0).id, "A is in hand");
    on = false;
    await host.kv.put(`${ASKED_PREFIX}${sceneB(0).id}`, JSON.stringify({ askedAt: now, item: sceneToItem(sceneB(now), false) }));
    const off = await runPrewarm(host, calls, now + 5000);
    assert.ok(off.every(({ step }) => !/Waiting while a Play/.test(step.progress)));
    on = true;
    const later = await runPrewarm(host, calls, now + DAY);
    assert.ok(later.flatMap((s) => s.queries).some((q) => /Brazzers/.test(q)), "A is looked for");
    assert.doesNotMatch(later.map((s) => s.step.progress).join(), /Gave up/);
  });
});

describe("the prewarm job", () => {
  /** Indexers that hold A as a debrid-cached torrent and B as an NZB with good articles. */
  function prepared() {
    const calls: Array<Record<string, unknown>> = [];
    const hashA = "a1".repeat(20);
    const host = libraryHost({
      calls,
      cached: [hashA],
      usenet: {},
      search: (q) => [
        ...(/Nomi Carter|BrazzersExxtra|Corrupting/.test(q) ? [{ title: RIGHT_A, infoHash: hashA, seeders: 20, indexer: "x" }] : []),
        ...(/Lily Larimar|Vixen|Golden Hour/.test(q) ? [{ title: RIGHT_B, nzbRef: NZB_B, indexer: "y" }] : []),
      ],
    });
    const ai = new FakeAI();
    host.ai = ai;
    return { host, calls, ai };
  }

  it("prepares one Scene per call, stores its Releases and marks it Available, without asking the model", async () => {
    const { host, calls, ai } = prepared();
    await favourites(host);
    const { now } = await importThenSync(host, (at) => [sceneA(at), sceneB(at)]);
    const steps = await runPrewarm(host, calls, now);
    // Each call searched for at most one Scene.
    for (const { queries } of steps) {
      const a = queries.some((q) => /Nomi Carter|BrazzersExxtra|Corrupting/.test(q));
      const b = queries.some((q) => /Lily Larimar|Vixen|Golden Hour/.test(q));
      assert.ok(!(a && b), `one Scene per call: ${queries.join(" | ")}`);
    }
    assert.ok(steps.some(({ step }) => step.continueInMs === PREWARM_SCENE_GAP_MS), "a pause between Scenes");
    assert.ok(calls.some((c) => c.kind === "usenet_check"), "B's NZB checked on Usenet");
    assert.ok(calls.some((c) => c.kind === "debrid_check"), "A's torrent checked against the debrid cache");

    const store = new ReleaseStore(host);
    for (const scene of [sceneA(0), sceneB(0)]) {
      const record = await store.get(scene.id);
      assert.ok(record && record.releases.length > 0, `${scene.id} has Releases`);
      const item = host.storedItems(KIND).find((i: KindItemInput) => i.id === scene.id)!;
      assert.equal(item.fields!.availability, "yes");
      assert.equal(item.title, scene.title, "the whole item written back, not a stub");
      assert.ok(item.hints, "hints kept");
    }
    const state = await readPrewarmState(host.kv);
    assert.equal(state.prewarmed, 2);
    assert.equal(steps.at(-1)!.step.progress, "Prepared 2 new Scenes ahead; 0 waiting.");
    assert.equal(host.logs.length, 1, "one log line a job run, whatever the Scenes it prepared");
    assert.match(host.logs[0]!, /^info: Prepared ahead: Prepared 2 Scenes ahead from favourites and Groups .*0 waiting\. .*Found 1 matching release in \d+ search/);
    assert.ok(steps.every(({ step }) => !/prewarm/i.test(step.progress)), "the word is never shown");
    assert.ok(steps.every(({ step }) => Buffer.byteLength(step.progress) <= 1024));
    assert.equal(await host.kv.get(`${ITEM_PREFIX}${sceneA(0).id}`), null, "the queued item is dropped when done");
    assert.equal(ai.calls.length, 0, "no language-model questions");
  });

  it("leaves Plays to answer at once from what it stored", async () => {
    const { host, calls } = prepared();
    await favourites(host);
    const { now } = await importThenSync(host, (at) => [sceneA(at), sceneB(at)]);
    await runPrewarm(host, calls, now);
    const searched = calls.length;
    for (const scene of [sceneA(0), sceneB(0)]) {
      const item = host.storedItems(KIND).find((i: KindItemInput) => i.id === scene.id)!;
      const answer = (await resolve(host, { item }, now + DAY)) as { sources?: unknown[]; pending?: boolean };
      assert.equal(answer.pending, undefined, `${scene.id} is not pending`);
      assert.ok((answer.sources ?? []).length > 0, `${scene.id} has sources at once`);
    }
    assert.equal(calls.length, searched, "no search at Play");
  });

  it("skips a Scene that has Releases by the time its turn comes, without searching", async () => {
    const { host, calls } = prepared();
    await favourites(host);
    const { now } = await importThenSync(host, (at) => [sceneA(at)]);
    await new ReleaseStore(host).update(sceneA(0).id, () => ({ releases: [{ title: RIGHT_A, infoHash: "a1".repeat(20), cached: true }], checkedAt: now }));
    const steps = await runPrewarm(host, calls, now);
    assert.equal(steps.length, 1);
    assert.equal(steps[0]!.step.progress, "Prepared 0 new Scenes ahead; 0 waiting.");
    assert.match(host.logs.at(-1)!, /already has Releases/);
    assert.equal(calls.filter((c) => c.kind === "indexer_search").length, 0);
    assert.equal((await readPrewarmState(host.kv)).skipped, 1);
  });

  it("waits while a Play is being prepared for another Scene", async () => {
    const { host, calls } = prepared();
    await favourites(host);
    const { now } = await importThenSync(host, (at) => [sceneA(at)]);
    // A Play of another Scene: its job's first call makes one wave of searches and carries on later.
    const play = await prepare(host, { item: sceneToItem(sceneB(0), false) }, now, ticking(now));
    assert.equal(play.done, false);
    const before = calls.length;
    const step = await prewarmStep(host, now, ticking(now));
    assert.equal(step.done, false);
    assert.equal(step.continueInMs, PREWARM_YIELD_MS);
    assert.equal(calls.length, before);
  });

  it("ends a run with nothing waiting in the Owner's sentence and one log line", async () => {
    const { host } = prepared();
    assert.deepEqual(await prewarmStep(host), { done: true, progress: "Prepared 0 new Scenes ahead; 0 waiting." });
    assert.deepEqual(host.logs, ["info: Prepared ahead: Prepared 0 Scenes ahead from favourites and Groups (0 with nothing to play yet, 0 skipped); 0 waiting."]);
  });
});

describe("prewarm retries of Scenes with nothing to play yet", () => {
  const HOUR = 60 * MIN;
  const START = T0 + DAY;
  const A = sceneA(0).id;
  const isA = (q: string) => /Nomi Carter|BrazzersExxtra|Corrupting/.test(q);
  const isB = (q: string) => /Lily Larimar|Vixen|Golden Hour/.test(q);

  /** Indexers that hold nothing until `answer.found`, then A as a debrid-cached torrent. */
  function lateRelease() {
    const calls: Array<Record<string, unknown>> = [];
    const hashA = "a1".repeat(20);
    const answer = { found: false };
    const host = libraryHost({
      calls,
      cached: [hashA],
      usenet: {},
      search: (q) => (answer.found && isA(q) ? [{ title: RIGHT_A, infoHash: hashA, seeders: 20, indexer: "x" }] : []),
    });
    return { host, calls, answer };
  }

  /** Queue Scenes as the catalogue would (the queue and their items). */
  async function queue(host: Host, scenes: StashScene[]) {
    await host.kv.put(QUEUE_KEY, JSON.stringify({ version: 1, ids: scenes.map((s) => s.id) }));
    for (const s of scenes) await host.kv.put(ITEM_PREFIX + s.id, JSON.stringify({ queuedAt: START, item: sceneToItem(s, false) }));
  }

  const searched = (steps: { queries: string[] }[]) => steps.flatMap((s) => s.queries);

  it("schedules retries 12 h, 24 h and 72 h after the first try, runs each when due, then drops the Scene", async () => {
    const { host, calls } = lateRelease();
    await queue(host, [sceneA(0)]);
    const first = await runPrewarm(host, calls, START);
    assert.ok(searched(first).some(isA), "the first try searched");
    let state = await readPrewarmState(host.kv);
    assert.equal(state.nothing, 1);
    assert.deepEqual(state.retries, [{ id: A, firstAt: START, retried: 0, dueAt: START + PREWARM_RETRY_AFTER_MS[0]! }]);
    assert.equal(PREWARM_RETRY_AFTER_MS[0], 12 * HOUR);
    assert.notEqual(await host.kv.get(ITEM_PREFIX + A), null, "the item is kept for the retries");
    assert.equal(first.at(-1)!.step.progress, "Prepared 0 new Scenes ahead; 0 waiting.");
    assert.match(host.logs.at(-1)!, /0 waiting, 1 to retry later \(next in 12 h\)\. .*Will try again in 12 h\./);

    for (const [i, after] of [12, 24, 72].entries()) {
      const at = START + after * HOUR;
      // Not due a minute before: the schedule stays quiet and the job searches nothing.
      assert.equal(await preparedAheadWanted(host, at - MIN), null);
      const early = await runPrewarm(host, calls, at - MIN);
      assert.equal(early.length, 1);
      assert.deepEqual(searched(early), []);
      // Due: the schedule starts the job, and the retry searches again (past the hour's "nothing found").
      assert.equal(await preparedAheadWanted(host, at), "waiting");
      const steps = await runPrewarm(host, calls, at);
      assert.ok(searched(steps).some(isA), `retry ${i + 1} searched`);
      assert.match(host.logs.at(-1)!, new RegExp(`\\(retry ${i + 1}\\)`));
      assert.ok(steps.every(({ step }) => Buffer.byteLength(step.progress) <= 1024));
      state = await readPrewarmState(host.kv);
      if (i < 2) {
        assert.deepEqual(state.retries, [{ id: A, firstAt: START, retried: i + 1, dueAt: START + PREWARM_RETRY_AFTER_MS[i + 1]! }]);
      }
    }
    assert.deepEqual(state.retries, [], "dropped after the third retry");
    assert.equal(await host.kv.get(ITEM_PREFIX + A), null, "with its item");
    assert.equal(state.nothing, 1, "counted once, as one Scene");
    assert.equal(await preparedAheadWanted(host, START + 100 * DAY), null);
  });

  it("a due retry can find what the first try could not, and counts it as prewarmed", async () => {
    const { host, calls, answer } = lateRelease();
    await host.kinds.upsert(KIND, [sceneToItem(sceneA(0), false)]);
    await queue(host, [sceneA(0)]);
    await runPrewarm(host, calls, START);
    answer.found = true;
    const steps = await runPrewarm(host, calls, START + 12 * HOUR);
    assert.equal(steps.at(-1)!.step.progress, "Prepared 1 new Scene ahead; 0 waiting.");
    assert.match(host.logs.at(-1)!, /on retry 1/);
    const state = await readPrewarmState(host.kv);
    assert.equal(state.prewarmed, 1);
    assert.equal(state.nothing, 0, "no longer counted as nothing");
    assert.deepEqual(state.retries, []);
    assert.equal(await host.kv.get(ITEM_PREFIX + A), null);
    const item = host.storedItems(KIND).find((i: KindItemInput) => i.id === A)!;
    assert.equal(item.fields!.availability, "yes");
    assert.equal(item.title, "Corrupting Abstinence", "the whole item written back");
  });

  it("skips a retry without searching when a Play has found Releases meanwhile", async () => {
    const { host, calls } = lateRelease();
    await queue(host, [sceneA(0)]);
    await runPrewarm(host, calls, START);
    await new ReleaseStore(host).update(A, () => ({ releases: [{ title: RIGHT_A, infoHash: "a1".repeat(20), cached: true }], checkedAt: START + 5 * HOUR }));
    const steps = await runPrewarm(host, calls, START + 12 * HOUR);
    assert.equal(steps.length, 1);
    assert.deepEqual(searched(steps), []);
    assert.match(host.logs.at(-1)!, /has Releases now \(a Play found them\)/);
    const state = await readPrewarmState(host.kv);
    assert.deepEqual(state.retries, []);
    assert.equal(state.skipped, 1);
    assert.equal(state.nothing, 0);
    assert.equal(await host.kv.get(ITEM_PREFIX + A), null);
  });

  it("takes new Scenes before due retries", async () => {
    const { host, calls } = lateRelease();
    await queue(host, [sceneA(0)]);
    await runPrewarm(host, calls, START);
    await queue(host, [sceneA(0), sceneB(0)]); // the catalogue queued B; A is finished
    const steps = await runPrewarm(host, calls, START + 13 * HOUR);
    const order = steps.flatMap(({ queries }) => queries.map((q) => (isA(q) ? "A" : isB(q) ? "B" : "?")));
    const firstA = order.indexOf("A");
    assert.ok(order.indexOf("B") >= 0 && firstA > order.lastIndexOf("B"), `B first, then A's retry: ${order.join("")}`);
    assert.match(steps[0]!.step.progress, /1 waiting, 1 to retry now/);
  });

  it("counts retries toward the day's limit", async () => {
    const { host, calls } = lateRelease();
    await queue(host, [sceneA(0)]);
    await runPrewarm(host, calls, START);
    const at = START + 12 * HOUR;
    const state = await readPrewarmState(host.kv);
    await host.kv.put(STATE_KEY, JSON.stringify({ ...state, today: { day: utcDay(at), started: PREWARM_PER_DAY } }));
    assert.equal(await preparedAheadWanted(host, at), null, "quiet while the day is full");
    const steps = await runPrewarm(host, calls, at);
    assert.deepEqual(searched(steps), []);
    assert.match(steps[0]!.step.progress, /limit of .* is reached/);
    // The next day the retry runs, and counts as one of that day's Scenes.
    const next = at + DAY;
    assert.equal(await preparedAheadWanted(host, next), "waiting");
    await runPrewarm(host, calls, next);
    const after = await readPrewarmState(host.kv);
    assert.deepEqual(after.today, { day: utcDay(next), started: 1 });
    assert.equal(after.retries?.[0]?.retried, 1);
  });

  it(`keeps at most ${PREWARM_RETRIES_MAX} retries, dropping the oldest with their items`, async () => {
    const { host, calls } = lateRelease();
    const old = Array.from({ length: PREWARM_RETRIES_MAX }, (_, i) => ({ id: `r${String(i).padStart(4, "0")}`, firstAt: START - DAY + i, retried: 0, dueAt: START + 100 * DAY }));
    for (const r of old) await host.kv.put(ITEM_PREFIX + r.id, JSON.stringify({ queuedAt: START, item: { id: r.id, title: r.id } }));
    await host.kv.put(STATE_KEY, JSON.stringify({ version: 1, done: [], prewarmed: 0, nothing: 0, skipped: 0, retries: old }));
    await queue(host, [sceneA(0)]);
    const steps = await runPrewarm(host, calls, START);
    const state = await readPrewarmState(host.kv);
    assert.equal(state.retries?.length, PREWARM_RETRIES_MAX);
    assert.ok(!state.retries!.some((r) => r.id === "r0000"), "the oldest dropped");
    assert.ok(state.retries!.some((r) => r.id === A));
    assert.equal(await host.kv.get(ITEM_PREFIX + "r0000"), null, "with its item");
    assert.notEqual(await host.kv.get(ITEM_PREFIX + "r0001"), null);
    assert.ok(steps.every(({ step }) => Buffer.byteLength(step.progress) <= 1024));
  });

  it("the catalogue keeps a retrying Scene's stored item current", async () => {
    const host = new MemoryHost();
    const scene = newScene(A, START, { release_date: "2026-11-17", title: "Renamed" });
    await host.kv.put(ITEM_PREFIX + A, JSON.stringify({ queuedAt: START, item: sceneToItem(sceneA(0), false) }));
    await host.kv.put(STATE_KEY, JSON.stringify({ version: 1, done: [A], prewarmed: 0, nothing: 1, skipped: 0, retries: [{ id: A, firstAt: START, retried: 0, dueAt: START + 12 * HOUR }] }));
    await queueForPrewarm(host.kv, [{ scene, item: sceneToItem(scene, false), isNew: false }], 30, START + HOUR);
    assert.equal((await readQueued(host.kv, A))?.item.title, "Renamed");
  });
});
