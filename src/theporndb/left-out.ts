// What ThePornDB fails on every time (a 500 for one Scene) is left out of a run, so the rest of the
// run goes on: a held Scene of the Merge's run, a changed Scene or page of the sync, a page of a
// history or of a day of the Recent days, a page or a changed Scene of the Scene index's walk.
//
// - **Never an outage.** A try counts only when ThePornDB answers another request of the same kind
//   just after it (`another`). When that fails too, ThePornDB is down: the step fails as any other
//   does, the walk waits where it is and nothing is left out, however long it lasts.
// - **After `TRIES` tries**, `RETRY_MS` apart, it is left out: noted here, on Diagnostics, and tried
//   again once by the next run (the sync's next hour; a day later for the rest). It stays noted
//   until ThePornDB answers for it.
// - **StashDB too** (`STASHDB_FAILING`, `stashdb-failing.ts`): it is asked for the Scenes of each
//   ThePornDB Scene's Studio and day, and one such list may fail every time as well.
// - **Bounded:** at most `MOST` a task, a Studio StashDB fails on counting once however many of its
//   Scenes are left out (`Asked.group`), and `MOST_KEPT` in all. Past that, the walk waits as for an outage.
// - **Kept in storage**, a key a task (`theporndb/left-out/<task>`), so a restart loses no count.
//   What a left-out Scene may have been is the task's to mind: the Merge takes none for "no twin".

import type { Host, KvService } from "../host.ts";
import { thePornDbId } from "../catalogue/scene-id.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import type { TaskStep } from "../work/task.ts";
import { StashDBError } from "../stashdb/client.ts";
import { PER_PAGE, ThePornDBError, type ThePornDB } from "./client.ts";
import { thePornDBRefused } from "./refusals.ts";

export const LEFT_OUT_PREFIX = "theporndb/left-out/";
/** The tasks that leave something out. */
export type LeavesOut = "merge" | "sync" | "history" | "window" | "index";
/** How often it is tried, with ThePornDB answering otherwise, before it is left out. */
export const TRIES = 3;
export const RETRY_MS = 60_000;
/** What one task leaves out at most, those of one `group` counted once; and how many it notes in all. */
export const MOST = 100;
const MOST_KEPT = 1000;
const DAY_MS = 86_400_000;

/** What a task asked ThePornDB for: its id within the task, and how the Owner reads it. */
export interface Asked {
  id: string;
  what: string;
  /** What it failed for, when others fail for the same. */
  group?: string;
  /** What the task needs to try it again. */
  again?: Record<string, unknown>;
}

export interface LeftOut extends Asked {
  tries: number;
  /** When it was last tried. */
  at: number;
  /** When it first failed, with no answer for it since. */
  since: number;
  why: string;
  /** Left out; absent while it is still being tried. */
  out?: true;
}

type Kept = Record<string, Omit<LeftOut, "id">>;
const kept = kvRecords<Kept>(isKeyed, () => ({}), { dropEmpty: true });
const keyOf = (task: LeavesOut) => `${LEFT_OUT_PREFIX}${task}`;

/** What this task has left out and ThePornDB has not answered for since, the longest untried first. */
export async function leftOut(kv: Pick<KvService, "get">, task: LeavesOut): Promise<LeftOut[]> {
  const all = Object.entries(await kept.read(kv, keyOf(task))).map(([id, e]) => ({ ...e, id }));
  return all.filter((e) => e.out).sort((a, b) => a.at - b.at);
}

/** The ids of those tried within the last day: the histories and the Recent days leave them be until then. */
export const resting = (all: LeftOut[], now: number): Set<string> => new Set(all.filter((e) => now - e.at < DAY_MS).map((e) => e.id));

/** Those last tried a day ago or more. */
export const dueAgain = (all: LeftOut[], now: number): LeftOut[] => all.filter((e) => now - e.at >= DAY_MS);

/** ThePornDB answered for this one (or for those the test names), or nothing wants it any more. */
export async function noLongerLeftOut(kv: KvService, task: LeavesOut, which: string | ((id: string) => boolean)): Promise<void> {
  const gone = typeof which === "string" ? (id: string) => id === which : which;
  await kept.change(kv, keyOf(task), (had) => {
    const rest = Object.entries(had).filter(([id]) => !gone(id));
    return rest.length === Object.keys(had).length ? null : Object.fromEntries(rest);
  });
}

/** These Scenes left the Catalogue: nothing asks ThePornDB for them again. */
export async function goneFromCatalogue(kv: KvService, ids: string[]): Promise<void> {
  const gone = new Set(ids.map((id) => id.toLowerCase()));
  await noLongerLeftOut(kv, "merge", (id) => gone.has(id.toLowerCase()));
  // The sync's are a stream and a UUID.
  await noLongerLeftOut(kv, "sync", (id) => gone.has(thePornDbId(id.slice(id.indexOf("/") + 1))));
}

/** A left-out one is tried further from here (`again`), its day of rest left as it is. */
export async function tryFurther(kv: KvService, task: LeavesOut, id: string, again: Record<string, unknown>): Promise<void> {
  await kept.change(kv, keyOf(task), (had) => (had[id] ? { ...had, [id]: { ...had[id], again } } : null));
}

/**
 * ThePornDB failed (`caught`) on `asked`. Answers "out" when the task goes on without it, the step
 * to answer when it is tried again, or null when the failure is not its own (ThePornDB down, or an
 * error that is not ThePornDB's): the caller throws it on, as for any failure. `another` asks
 * ThePornDB for something else of the same kind, and answers whether it had an answer. `Failing`: the
 * source is StashDB instead (`stashdb-failing.ts`).
 */
export async function leaveOut(host: Host, task: LeavesOut, asked: Asked, caught: unknown, now: number, another: () => Promise<boolean>, { source, failedOnIt }: Failing = THEPORNDB_FAILING): Promise<"out" | TaskStep | null> {
  if (!failedOnIt(caught)) return null;
  try {
    if (!(await another())) return null;
  } catch (other) {
    if (failedOnIt(other)) return null;
    // Its turn of the pace has not come, or the token was rejected: nothing is known of ThePornDB yet.
    const later = thePornDBRefused(other, `ThePornDB failed on ${asked.what}`);
    if (later) return later;
    throw other;
  }
  let answer: "out" | TaskStep | null = null;
  await kept.change(host.kv, keyOf(task), (all) => {
    // Tries given up on (their run started afresh) are forgotten after a day.
    const had = Object.fromEntries(Object.entries(all).filter(([, e]) => e.out || now - e.at < DAY_MS));
    const before = had[asked.id];
    const tries = (before?.tries ?? 0) + 1;
    const out = before?.out === true || tries >= TRIES;
    if (out && !before?.out) {
      const others = Object.entries(had).filter(([, e]) => e.out);
      const groups = new Set(others.map(([id, e]) => e.group ?? id));
      if (others.length >= MOST_KEPT || (groups.size >= MOST && !groups.has(asked.group ?? asked.id))) return null;
    }
    const why = caught.message.slice(0, 200);
    answer = out ? "out" : { done: false, progress: `${source} failed on ${asked.what}; trying it again.`, continueInMs: RETRY_MS };
    return { ...had, [asked.id]: { what: asked.what, ...(asked.group ? { group: asked.group } : {}), ...(asked.again ? { again: asked.again } : {}), tries, at: now, since: before?.since ?? now, why, ...(out ? { out: true as const } : {}) } };
  });
  return answer;
}

/**
 * `leaveOut` for a page of a list: "page" when the page after it has an answer, so the walk goes on
 * there; "whole" when it has none either but ThePornDB answers `another` list, so the walk goes on
 * to its next list.
 */
export async function leaveOutPage(host: Host, task: LeavesOut, at: { page: Asked; whole: Asked }, caught: unknown, now: number, pageAfter: () => Promise<boolean>, another: () => Promise<boolean>): Promise<"page" | "whole" | TaskStep | null> {
  const page = await leaveOut(host, task, at.page, caught, now, pageAfter);
  if (page !== null) return page === "out" ? "page" : page;
  const whole = await leaveOut(host, task, at.whole, caught, now, another);
  return whole === "out" ? "whole" : whole;
}

/** ThePornDB, its requests borrowing the pace's next turns (`getNow`): for asking beside a request that failed. */
export const besides = (tpdb: ThePornDB): ThePornDB => ({ ...tpdb, get: (path, query) => tpdb.getNow(path, query) });

/** ThePornDB gave no answer, or one that cannot be read: its failure on what was asked, or an outage. */
const failedOnIt = (caught: unknown): caught is ThePornDBError => caught instanceof ThePornDBError && (caught.failure === "unreachable" || caught.failure === "bad_response");

/** Whose failure is counted (`leaveOut`), and which errors are its. */
export interface Failing {
  source: string;
  failedOnIt: (caught: unknown) => caught is Error;
}
const THEPORNDB_FAILING: Failing = { source: "ThePornDB", failedOnIt };
/** StashDB failed on what was asked, or is down; not a rejected key. */
export const STASHDB_FAILING: Failing = { source: "StashDB", failedOnIt: (caught): caught is StashDBError => caught instanceof StashDBError && caught.failure !== "key_rejected" };

/**
 * Whether ThePornDB answers for another item of this list by its UUID than `id`: one of the list's
 * first page, a different one as time passes (`now`), since it may fail on that one every time too.
 */
export async function answersAnother(tpdb: ThePornDB, list: "scenes" | "jav" | "movies" | "performers", id: string, now: number): Promise<boolean> {
  const found = await tpdb.getNow<{ data?: { id?: unknown }[] }>(`/${list}`, { page: 1, per_page: PER_PAGE });
  const others = (found?.data ?? []).map((x) => String(x.id)).filter((x) => x.toLowerCase() !== id.toLowerCase());
  return found !== null && (others.length === 0 || (await tpdb.getNow(`/${list}/${others[Math.floor(now / RETRY_MS) % others.length]}`)) !== null);
}

/** Whether ThePornDB answers this list at all, asked for its first page with these filters. */
export async function answersList(tpdb: ThePornDB, path: string, query: Record<string, string | number> = {}): Promise<boolean> {
  return Array.isArray((await tpdb.getNow<{ data?: unknown }>(path, { page: 1, ...query }))?.data);
}

/** What every task has left out, for Diagnostics: only the keys that are there are read. */
export async function everythingLeftOut(kv: Pick<KvService, "get">, keys: string[]): Promise<LeftOut[]> {
  const tasks = keys.filter((k) => k.startsWith(LEFT_OUT_PREFIX)).map((k) => k.slice(LEFT_OUT_PREFIX.length) as LeavesOut);
  return (await Promise.all(tasks.map((t) => leftOut(kv, t)))).flat();
}
