// A ThePornDB-only install for the tests, driven as Ether drives it: the token saved and no StashDB
// key, ThePornDB's fake answering over the host's HTTP, Ether's browse over what is kept, StashFlow's
// GraphQL as a Viewer asks it, and Background work called until it has nothing to step. The clock
// is `node:test`'s mocked `Date` (`withClock`), which the fake reads too.

import assert from "node:assert/strict";
import { mock } from "node:test";

import { KIND } from "../catalogue/kind.ts";
import { handle } from "../plugin.ts";
import { pause } from "../lookups/wait.ts";
import { THEPORNDB_KEY_SECRET } from "../theporndb/key.ts";
import { WORK_JOB } from "../work/job.ts";
import { etherBrowse } from "./ether-browse.ts";
import { FakeThePornDB } from "./fake-theporndb.ts";
import { httpOf, MemoryHost } from "./memory-host.ts";
import { thePornDBIndexFilled, workIdle } from "./work.ts";

export const STASH_GRAPHQL = "/ether/v1/frontend/stash/graphql";

/** A ThePornDB-only install over this fake, whose Scene index has nothing to ask of it (`thePornDBIndexFilled`). */
export function thePornDBInstall(tpdb = new FakeThePornDB(() => Date.now())) {
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  // Both Recent days 0, so a test sees only what it drives (left empty, they are 30).
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, recentDays: 0, theporndbRecentDays: 0 }) };
  (h as unknown as { http: unknown }).http = httpOf((request) => {
    if (/^https:\/\/(?:api\.)?theporndb\.net\//.test(request.url)) return tpdb.fetch(request);
    return { status: 404, headers: {}, body: "" };
  });
  void thePornDBIndexFilled(h);
  const kept = () => h.storedItems(KIND);
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(kept()).browse(kind, q);
  return { h, tpdb, kept };
}
export type ThePornDBInstall = ReturnType<typeof thePornDBInstall>;

/** One StashFlow request as Viewer `viewer`; its `data`, failing the test on an error. */
export async function stashGraphQL(w: { h: MemoryHost }, operationName: string, query: string, variables: Record<string, unknown> = {}, viewer = "12") {
  const reply = await handle({ method: "POST", path: STASH_GRAPHQL, headers: { "X-Ether-Viewer": viewer }, body: JSON.stringify({ operationName, query, variables }) }, w.h);
  const body = (typeof reply.body === "string" ? JSON.parse(reply.body) : reply.body) as { data?: Record<string, unknown>; errors?: { message: string }[] };
  assert.equal(body.errors, undefined, JSON.stringify(body.errors));
  return body.data!;
}

/** Background work's calls until it has nothing to step, or `calls` of them; the clock moves as each asks. */
export async function runBackgroundWork(w: { h: MemoryHost }, calls = 2_000): Promise<void> {
  let continuation: unknown;
  for (let i = 0; i < calls; i++) {
    const reply = (await handle({ method: "POST", path: WORK_JOB, body: continuation === undefined ? {} : { continuation } }, w.h)).body as unknown as Record<string, unknown>;
    if (reply.done === true || (await workIdle(w.h))) return;
    continuation = reply.continuation;
    mock.timers.setTime(Date.now() + Math.max(100, Number(reply.continueInMs ?? 0)));
  }
  if (calls === 2_000) throw new Error("Background work never ended");
}

/** A test run on the mocked clock, starting at `now`. */
export function withClock(now: number, test: () => Promise<void>): () => Promise<void> {
  return async () => {
    mock.timers.enable({ apis: ["Date"], now });
    // A ThePornDB request waiting for its turn moves the mocked clock, as time passes while it spins.
    const [spin, idle] = [pause.until, pause.idle];
    pause.until = (at) => mock.timers.setTime(Math.max(Date.now(), at));
    // A request waiting for another's pages lets the other run, then the time passes.
    pause.idle = async (ms) => {
      await new Promise((resolve) => setImmediate(resolve));
      mock.timers.setTime(Date.now() + ms);
    };
    try {
      await test();
    } finally {
      pause.until = spin;
      pause.idle = idle;
      mock.timers.reset();
    }
  };
}
