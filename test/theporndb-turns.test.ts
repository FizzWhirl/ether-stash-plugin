// ThePornDB's pace shared among Background work's tasks (#116): a request takes most of a second, so
// the task that made the last one is always ready a little after the pace's next turn comes. Driven
// through `workStep` with tasks that ask ThePornDB's fake at every step, the clock mocked and moved
// by each request, as on live.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { FakeThePornDB } from "../src/testing/fake-theporndb.ts";
import { httpOf } from "../src/testing/memory-host.ts";
import { thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import { REQUEST_GAP_MS } from "../src/theporndb/client.ts";
import { thePornDBFor } from "../src/theporndb/key.ts";
import { refused } from "../src/theporndb/refusals.ts";
import { FIRST, QUEUE, UPKEEP, type Level } from "../src/work/chooser.ts";
import { workStep } from "../src/work/job.ts";
import type { Task } from "../src/work/task.ts";

const T0 = Date.parse("2026-12-23T10:00:00Z");
const MIN = 60_000;
/** What a request to ThePornDB took on live. */
const REQUEST_MS = 700;

/** An install whose requests to ThePornDB take `REQUEST_MS` of the clock. */
function slowInstall() {
  const w = thePornDBInstall();
  (w.h as unknown as { http: unknown }).http = httpOf((request) => {
    mock.timers.setTime(Date.now() + REQUEST_MS);
    return w.tpdb.fetch(request);
  });
  return w;
}

/**
 * A task always wanted that asks ThePornDB `requests` things a step, its answers counted in
 * `answered`; `nextInMs`: how soon it asks to be stepped again after one.
 */
function asking(id: string, level: Level, answered: Map<string, number>, { requests = 1, nextInMs = REQUEST_GAP_MS } = {}): Task {
  return {
    id,
    name: id,
    does: "",
    periodMs: 30 * MIN,
    wanted: async () => level,
    runNow: async () => true,
    step: async (host) => {
      try {
        const tpdb = thePornDBFor(host, FakeThePornDB.TOKEN);
        for (let i = 0; i < requests; i++) {
          await tpdb.get("/sites/1");
          answered.set(id, (answered.get(id) ?? 0) + 1);
        }
      } catch (caught) {
        const later = refused(caught, id);
        if (later) return later;
        throw caught;
      }
      return { done: false, progress: "asked", continueInMs: nextInMs };
    },
  };
}

/** Background work stepping `tasks` for `ms`, each call after the wait the last answered. */
async function run(w: ReturnType<typeof slowInstall>, tasks: Task[], ms: number): Promise<void> {
  let continuation: unknown;
  while (Date.now() - T0 < ms) {
    const reply = await workStep(w.h, continuation === undefined ? {} : { continuation }, Date.now, tasks);
    continuation = reply.continuation;
    mock.timers.setTime(Date.now() + Math.max(100, reply.continueInMs ?? 0));
  }
}

const shares = (answered: Map<string, number>) => JSON.stringify(Object.fromEntries(answered));

describe("Background work's tasks sharing ThePornDB's pace", () => {
  it("gives the sync and New releases turns while a long first import runs", withClock(T0, async () => {
    const w = slowInstall();
    const answered = new Map<string, number>();
    await run(w, [asking("import", FIRST, answered), asking("sync", FIRST, answered)], 5 * MIN);
    for (const id of ["import", "sync"]) assert.ok((answered.get(id) ?? 0) >= 35, `${id} had its half of about 100 turns: ${shares(answered)}`);

    const w2 = slowInstall();
    mock.timers.setTime(T0);
    answered.clear();
    await run(w2, [asking("import", FIRST, answered), asking("feed", UPKEEP, answered, { nextInMs: 1000 })], 5 * MIN);
    for (const id of ["import", "feed"]) assert.ok((answered.get(id) ?? 0) >= 35, `${id} had its half of about 100 turns: ${shares(answered)}`);
  }));

  it("takes turns among three tasks of one level, the pace still used in full", withClock(T0, async () => {
    const w = slowInstall();
    const answered = new Map<string, number>();
    await run(w, ["a", "b", "c"].map((id) => asking(id, UPKEEP, answered)), 5 * MIN);
    for (const id of ["a", "b", "c"]) assert.ok((answered.get(id) ?? 0) >= 25, `${id} had its third of about 100 turns: ${shares(answered)}`);
    assert.ok([...answered.values()].reduce((x, y) => x + y) >= 90, `no turn left unused: ${shares(answered)}`);
  }));

  it("a task refused after one answer, at its step's second request, has had its turn", withClock(T0, async () => {
    const w = slowInstall();
    const answered = new Map<string, number>();
    await run(w, [asking("greedy", UPKEEP, answered, { requests: 2 }), asking("b", UPKEEP, answered), asking("c", UPKEEP, answered)], 5 * MIN);
    for (const id of ["greedy", "b", "c"]) assert.ok((answered.get(id) ?? 0) >= 25, `${id} had its third of about 100 turns: ${shares(answered)}`);
  }));

  it("a long queue gets turns while two others of a higher level ask", withClock(T0, async () => {
    const w = slowInstall();
    const answered = new Map<string, number>();
    await run(w, [asking("import", FIRST, answered), asking("feed", UPKEEP, answered), asking("histories", QUEUE, answered)], 3 * 60 * MIN);
    assert.ok((answered.get("histories") ?? 0) >= 100, `the queue, promoted after two periods, is not left out: ${shares(answered)}`);
  }));

  it("lower levels get turns while two level-1 tasks take turns between them", withClock(T0, async () => {
    const w = slowInstall();
    const answered = new Map<string, number>();
    await run(w, [asking("import", FIRST, answered), asking("lookups", FIRST, answered), asking("feed", UPKEEP, answered), asking("histories", QUEUE, answered)], 60 * MIN);
    for (const id of ["feed", "histories"]) assert.ok((answered.get(id) ?? 0) >= 20, `${id} had a turn every few minutes: ${shares(answered)}`);
    for (const id of ["import", "lookups"]) assert.ok((answered.get(id) ?? 0) >= 400, `${id} still has most turns: ${shares(answered)}`);
  }));

  it("with StashDB too: its first build keeps its speed, and ThePornDB's tasks each get turns between its requests", withClock(T0, async () => {
    const w = slowInstall();
    const answered = new Map<string, number>();
    let built = 0;
    // The first build as Background work steps it: a page of StashDB's each second, level 1.
    const build: Task = {
      id: "catalogue", name: "StashDB sync", does: "", periodMs: 60 * MIN, wanted: async () => FIRST, runNow: async () => true,
      step: async () => (built++, mock.timers.setTime(Date.now() + 400), { done: false, progress: "a page kept", continueInMs: 1000 }),
    };
    await run(w, [build, asking("sync", FIRST, answered), asking("feed", UPKEEP, answered), asking("new-scenes", QUEUE, answered)], 60 * MIN);
    for (const id of ["sync", "feed", "new-scenes"]) assert.ok((answered.get(id) ?? 0) >= 20, `${id} had turns: ${shares(answered)}`);
    assert.ok(built >= 1_900, `the build is held up by a request a turn at most, of about 2,570 pages an hour alone: ${built}`);
  }));

  it("a task that never pauses does not keep the feed from its turns", withClock(T0, async () => {
    const w = slowInstall();
    const answered = new Map<string, number>();
    const busy: Task = {
      id: "words", name: "words", does: "", periodMs: 15 * MIN, wanted: async () => QUEUE, runNow: async () => true,
      step: async () => (mock.timers.setTime(Date.now() + 5000), { done: false, progress: "counted", continueInMs: 0 }),
    };
    await run(w, [busy, asking("import", FIRST, answered), asking("feed", UPKEEP, answered)], 60 * MIN);
    assert.ok((answered.get("feed") ?? 0) >= 8, `the feed had turns: ${shares(answered)}`);
  }));
});
