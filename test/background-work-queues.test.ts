// Background work, ticket 03: Prepared ahead, Favourites' Packs and Learned words run as tasks of
// the one job. Driven as Ether drives it (the schedule every 15 minutes, the job's calls each after
// the wait it answers), through `handle`, the clock mocked: what the add-on's log, the job's
// progress lines and Run now's toasts say.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it, mock } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { handle } from "../src/plugin.ts";
import { ASKED_PREFIX } from "../src/playback/asked.ts";
import { ITEM_PREFIX, queueItemsForPrewarm, readPrewarmState, STATE_KEY } from "../src/playback/prewarm-queue.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeAI } from "../src/testing/fake-ai.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { backgroundJob, httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { workIdle } from "../src/testing/work.ts";
import { SLICE_MS } from "../src/work/chooser.ts";
import { WORK_JOB, WORK_SCHEDULE } from "../src/work/job.ts";
import { RUN_NOW_JOB } from "../src/work/routes.ts";
import { recordMiss } from "../src/words/learned.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));

const S = 1000;
const MIN = 60 * S;
const HOUR = 60 * MIN;
const T0 = Date.parse("2026-12-06T00:00:00Z");
const ROOT = "/Volumes/media/scenes";

/** A Performer's StashDB id, by their name. */
const performerId = (name: string) => `5b0c2b1e-0000-4000-8000-${Buffer.from(name.slice(-6)).toString("hex").padStart(12, "0")}`;

const scene = (id: string, date: string, performer: string, title = `Scene ${id}`): StashScene =>
  ({
    id, title, release_date: date, production_date: null, duration: 1800, code: null, director: null, details: null, deleted: false,
    created: "2026-11-01T00:00:00Z", updated: "2026-11-01T00:00:00Z", urls: [],
    studio: { id: "st-1", name: "Brazzers Exxtra", parent: null },
    performers: [{ as: null, performer: { id: performerId(performer), name: performer, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }],
    tags: [], images: [],
  }) as unknown as StashScene;

/** `favourites` Performers starred, Ether's indexers (finding nothing), StashDB and one picked folder. */
function world(favourites = 0) {
  const db = new FakeStashDB();
  const performers = Array.from({ length: favourites }, (_, i) => `Star Number${i}`);
  performers.forEach((p, i) => db.scenes.push(scene(`s${i}`, "2026-11-03", p)));
  const h = new MemoryHost({ folders: { [ROOT]: { "cover.jpg": { size: 40_000, mtime: 7 } } }, sources: {} });
  h.secrets.set("stashdbApiKey", "k");
  const stashdb = stashdbFetch(db);
  (h as unknown as { http: unknown }).http = httpOf((request) => stashdb(request));
  const star = () => h.kv.put("favourites/12", JSON.stringify({ performer: performers.map(performerId), studio: [], tag: [] }));
  return { db, h, star, log: [] as { at: number; line: string }[], replies: [] as { at: number; progress: string }[] };
}
type World = ReturnType<typeof world>;

/** `count` Scenes waiting to be Prepared ahead. */
const queueScenes = (w: World, count: number, prefix = "q") =>
  queueItemsForPrewarm(w.h.kv, Array.from({ length: count }, (_, i) => sceneToItem(scene(`${prefix}${i}`, "2026-11-20", "Queued Star", `Queued scene ${prefix}${i}`), false)), Date.now(), count);

/** A Viewer opened a Scene with a Local file: its Releases are looked for in the background (`asked.ts`). */
const open = (w: World, id: string, title: string) =>
  w.h.kv.put(ASKED_PREFIX + id, JSON.stringify({ askedAt: Date.now(), item: sceneToItem(scene(id, "2026-11-25", "Opened Star", title), false) }));

const at = (ms: number) => mock.timers.setTime(ms);

async function post(w: World, path: string, body: unknown = {}): Promise<Record<string, unknown>> {
  const before = w.h.logs.length;
  const reply = (await handle({ method: "POST", path, body }, w.h)).body as Record<string, unknown>;
  for (const line of w.h.logs.slice(before)) w.log.push({ at: Date.now(), line });
  return reply;
}

/** The job's calls until its run ends, `until` passes, or `stop` says so. */
async function runJob(w: World, until = Infinity, stop: (progress: string) => boolean | Promise<boolean> = () => false): Promise<Record<string, unknown>> {
  let continuation: unknown;
  for (let i = 0; i < 20_000; i++) {
    const reply = await post(w, WORK_JOB, continuation === undefined ? {} : { continuation });
    w.replies.push({ at: Date.now(), progress: String(reply.progress) });
    if (reply.done === true || (until === Infinity && (await workIdle(w.h))) || (await stop(String(reply.progress)))) return reply;
    continuation = reply.continuation;
    at(Date.now() + Math.max(100, Number(reply.continueInMs ?? 0)));
    if (Date.now() >= until) return reply;
  }
  throw new Error("the job never ended");
}

async function ether(w: World, from: number, to: number): Promise<void> {
  at(from);
  let due = from;
  while (Date.now() < to) {
    at(Math.max(Date.now(), due));
    const started = Date.now();
    const answer = await post(w, WORK_SCHEDULE);
    if (answer.job === WORK_JOB) await runJob(w, to);
    due = started + 15 * MIN;
    if (Date.now() >= due) due = Date.now() + 5 * S;
  }
}

const linesOf = (w: World, name: string) => w.log.filter((l) => l.line.startsWith(`info: ${name}: `));

function withClock(test: () => Promise<void>): () => Promise<void> {
  return async () => {
    mock.timers.enable({ apis: ["Date"], now: T0 });
    try {
      await test();
    } finally {
      mock.timers.reset();
    }
  };
}

/** Each gap between runs, and the first run's time from `from`, at most `most`. */
function everyAtMost(times: number[], from: number, most: number, what: string): void {
  assert.ok(times.length > 0, `${what} ran`);
  [from, ...times].reduce((a, b) => {
    assert.ok(b - a <= most, `${what}: ${(b - a) / MIN} min between runs, more than ${most / MIN}`);
    return b;
  });
}

const runNow = (w: World, task: string) => post(w, "/ether/action/run-task", { params: { task } });

describe("the queues inside Background work", () => {
  it("lists their three schedules no more", () => {
    const calls = manifest.ether.schedule.map((s: { call: string }) => s.call);
    for (const gone of ["prewarm", "pack-favourites", "words"]) assert.ok(!calls.includes(`/ether/schedule/${gone}`), `${gone}'s schedule gone`);
    assert.deepEqual(calls, [WORK_SCHEDULE], "Background work's alone");
  });

  it("keeps every task at its period through a night of Scenes to prepare", withClock(async () => {
    const w = world(43);
    await w.star();
    await queueScenes(w, 12);
    await ether(w, T0, T0 + 3 * HOUR);
    // While the queues run the job never ends its run, so each upkeep task runs within a slice of
    // its period; once they are done a run ends, and the schedule's next call (up to 15 minutes on)
    // starts the next, as the schedules did before.
    const queuesEnd = Math.max(...[...linesOf(w, "Favourites' Packs"), ...linesOf(w, "Prepared ahead")].map((l) => l.at));
    assert.ok(queuesEnd >= T0 + 10 * MIN, `the queues kept the job going for 10 minutes and more, not ${(queuesEnd - T0) / MIN}`);
    const upkeep = [["Recent releases", 30], ["Recheck", 15], ["Local scan", 60]] as const;
    for (const [name, period] of upkeep) {
      const times = linesOf(w, name).map((l) => l.at);
      everyAtMost(times.filter((t) => t <= queuesEnd), T0, period * MIN + SLICE_MS, `${name}, beside the queues`);
      everyAtMost(times, T0, period * MIN + 15 * MIN + SLICE_MS, name);
    }
    const prepared = await readPrewarmState(w.h.kv);
    assert.equal(prepared.done.length, 12, "every Scene waiting was Prepared ahead");
    // Each queue's run closes with its tally, as its own job's did.
    assert.match(linesOf(w, "Prepared ahead").at(-1)?.line ?? "", /^info: Prepared ahead: Prepared \d+ Scenes? ahead/);
    assert.match(linesOf(w, "Favourites' Packs").at(-1)?.line ?? "", /^info: Favourites' Packs: /);
  }));

  it("steps a Scene a Viewer opened within one slice, while Favourites' Packs are in hand", withClock(async () => {
    const w = world(43);
    await w.star();
    await runJob(w, Infinity, (p) => p.startsWith("Favourites' Packs: "));
    at(Date.now() + 5 * S);
    const opened = Date.now();
    await open(w, "o1", "Opened scene");
    await runJob(w, opened + 10 * MIN, async () => (await readPrewarmState(w.h.kv)).done.includes("o1"));
    const looked = linesOf(w, "Prepared ahead").find((l) => l.line.includes("“Opened scene”"));
    assert.ok(looked, "the opened Scene was looked for");
    assert.ok(looked.at - opened <= SLICE_MS, `${(looked.at - opened) / S} s after it was opened`);
  }));

  it("takes a Scene a Viewer opened ahead of the Scene being Prepared ahead, then takes that one up again", withClock(async () => {
    const w = world();
    await queueScenes(w, 3);
    // q0 in hand, started (and counted against the day) a minute ago.
    const day = new Date(T0).toISOString().slice(0, 10);
    await w.h.kv.put(STATE_KEY, JSON.stringify({ version: 1, done: [], prewarmed: 0, nothing: 0, skipped: 0, current: { id: "q0", startedAt: T0 - MIN }, today: { day, started: 1 } }));
    await open(w, "o1", "Opened scene");
    await runJob(w);
    // Each Scene's outcome is in the job's line, the run's last in its closing log line.
    const said = [...w.replies.map((r) => r.progress), ...linesOf(w, "Prepared ahead").map((l) => l.line)];
    const order = said.map((line) => /“([^”]+)”/.exec(line)?.[1]).filter((t) => t !== undefined);
    assert.deepEqual(order, ["Opened scene", "Queued scene q0", "Queued scene q1", "Queued scene q2"]);
    const state = await readPrewarmState(w.h.kv);
    assert.equal(state.today?.started, 3, "the Scene set aside counted once against the day");
  }));

  it("keeps the opened Scene first through a wait for a Play", withClock(async () => {
    const w = world();
    await queueScenes(w, 1);
    const day = new Date(T0).toISOString().slice(0, 10);
    await w.h.kv.put(STATE_KEY, JSON.stringify({ version: 1, done: [], prewarmed: 0, nothing: 0, skipped: 0, current: { id: "q0", startedAt: T0 - MIN }, today: { day, started: 1 } }));
    await open(w, "o1", "Opened scene");
    // Another Viewer's Play is being prepared at the job's first call.
    await w.h.kv.put("pack-runs/played", JSON.stringify({ leads: [], queries: [], tried: [], touchedAt: Date.now() }));
    const first = await post(w, WORK_JOB, {});
    assert.match(String(first.progress), /Waiting while a Play is prepared/);
    await w.h.kv.delete("pack-runs/played");
    at(Date.now() + 20 * S);
    await runJob(w);
    const said = [...w.replies.map((r) => r.progress), ...linesOf(w, "Prepared ahead").map((l) => l.line)];
    const order = said.map((line) => /“([^”]+)”/.exec(line)?.[1]).filter((t) => t !== undefined);
    assert.deepEqual(order, ["Opened scene", "Queued scene q0"], "the opened Scene still first");
  }));

  it("does not count a Scene's time aside towards giving up on it", withClock(async () => {
    const w = world();
    await queueScenes(w, 1);
    await w.h.kv.put(`${ITEM_PREFIX}o1`, JSON.stringify({ queuedAt: T0, item: sceneToItem(scene("o1", "2026-11-25", "Opened Star", "Opened scene"), false) }));
    // q0 in hand 14 minutes before the opened Scene put it aside 5 minutes ago.
    const day = new Date(T0).toISOString().slice(0, 10);
    const aside = { id: "q0", startedAt: T0 - 19 * MIN, asideAt: T0 - 5 * MIN };
    await w.h.kv.put(STATE_KEY, JSON.stringify({ version: 1, done: [], prewarmed: 0, nothing: 0, skipped: 0, current: { id: "o1", startedAt: T0 - 5 * MIN, asked: true }, aside, today: { day, started: 1 } }));
    await runJob(w);
    const said = [...w.replies.map((r) => r.progress), ...linesOf(w, "Prepared ahead").map((l) => l.line)];
    assert.ok(said.some((line) => line.includes("“Queued scene q0”")), "q0 taken up again");
    assert.ok(!said.some((line) => /Gave up on “Queued scene q0”/.test(line)), "q0 not given up for the time it was aside");
  }));
});

describe("Run now on a queue", () => {
  it("Prepared ahead: runs next while a Scene waits, else nothing to do", withClock(async () => {
    const w = world();
    await runJob(w);
    at(T0 + 5 * MIN);
    assert.deepEqual((await runNow(w, "prepared-ahead")).toast, { text: "Prepared ahead has nothing to do now", kind: "info" });
    await queueScenes(w, 1);
    const pressed = await runNow(w, "prepared-ahead");
    assert.deepEqual(pressed.toast, { text: "Prepared ahead runs next", kind: "info" });
    assert.deepEqual(backgroundJob(pressed), { path: RUN_NOW_JOB, title: "Run now" });
    const first = await post(w, RUN_NOW_JOB, {});
    assert.match(String(first.progress), /^Prepared ahead: /);
  }));

  it("Favourites' Packs: runs next while a Favourite is due, else nothing to do", withClock(async () => {
    const w = world(2);
    assert.deepEqual((await runNow(w, "pack-favourites")).toast, { text: "Favourites' Packs has nothing to do now", kind: "info" });
    await w.star();
    const pressed = await runNow(w, "pack-favourites");
    assert.deepEqual(pressed.toast, { text: "Favourites' Packs runs next", kind: "info" });
    assert.equal(backgroundJob(pressed)?.path, RUN_NOW_JOB);
    const first = await post(w, RUN_NOW_JOB, {});
    assert.match(String(first.progress), /^Favourites' Packs: /);
  }));

  it("Learned words: runs next while searches wait for the language model, else nothing to do", withClock(async () => {
    const w = world();
    w.h.ai = new FakeAI([{ json: { answers: [] } }]);
    assert.deepEqual((await runNow(w, "words")).toast, { text: "Learned words has nothing to do now", kind: "info" });
    await recordMiss(w.h, "vixen stokings", ["stokings"], 0);
    const pressed = await runNow(w, "words");
    assert.deepEqual(pressed.toast, { text: "Learned words runs next", kind: "info" });
    assert.equal(backgroundJob(pressed)?.path, RUN_NOW_JOB);
    const first = await post(w, RUN_NOW_JOB, {});
    assert.match(String(first.progress), /^Learned words: /);
  }));

  it("Learned words: lifts the rest after the language model refused", withClock(async () => {
    const w = world();
    w.h.ai = new FakeAI([{ fail: "forbidden" }, { json: { answers: [] } }]);
    await recordMiss(w.h, "vixen stokings", ["stokings"], 0);
    await runJob(w);
    at(Date.now() + 20 * MIN);
    await runJob(w);
    assert.equal((w.h.ai as FakeAI).calls.length, 1, "resting after the refusal");
    assert.deepEqual((await runNow(w, "words")).toast, { text: "Learned words runs next", kind: "info" });
    const first = await post(w, RUN_NOW_JOB, {});
    assert.match(String(first.progress), /^Learned words: /);
    assert.equal((w.h.ai as FakeAI).calls.length, 2, "asked again");
  }));
});
