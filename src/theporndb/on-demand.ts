// On demand from ThePornDB (#7, ADR-0008 "On demand"): a Viewer's search in StashFlow, or a Studio or
// Performer they open, has its ThePornDB Scenes fetched and kept (`keep.ts`), so a Scene nobody
// imported yet can be found, opened and played.
//
// **The Viewer never waits on ThePornDB.** Its pace is one request every 3 s from the whole pool
// and a 429 cools it down for a minute to an hour (`client.ts`), so the adapter only leaves an
// ask here and answers with what is kept already; Background work fetches it (`thePornDBTask`,
// level 1, as a Scene a Viewer opened), and the Viewer's next look shows it. One key per ask
// (`theporndb/ask/<kind>/<id or the search's hash>`), written by any adapter call on any instance
// and stepped by the one job, so no two writers share a value.
//
// - **A search** is one request a list: ThePornDB's best 25 for the words, among its Scenes, and its
//   JAV titles and movies when the Owner keeps those (`jav-movies.ts`).
// - **A Studio or Performer** is read newest first, up to `ON_DEMAND_SCENES`: its first page says
//   how many there are, and the walk then goes from the last page back (the list is oldest created
//   first, `CatalogueSource.studioScenes`), from each list kept. Its whole history is the Favourites' (#8).
// - **Asked again** only a day after it was fetched (`ASK_AGAIN_MS`); a fetched ask is forgotten
//   after a week.
//
// Only while ThePornDB is the install's one Catalogue source: with a StashDB key too, ThePornDB
// fills only what StashDB lacks, which the both-keys tickets build (#14).

import { readApiKey } from "../catalogue/job.ts";
import { sourceOfId, THEPORNDB_PREFIX } from "../catalogue/scene-id.ts";
import { idsOf } from "../stash/criteria.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import type { Host } from "../host.ts";
import type { ScenePage } from "../stashdb/client.ts";
import { n } from "../numbers.ts";
import { sha256Hex } from "../playback/sha256.ts";
import { FIRST } from "../work/chooser.ts";
import { stopped, type Task, type TaskStep } from "../work/task.ts";
import { PER_PAGE, REQUEST_GAP_MS, ThePornDBError } from "./client.ts";
import { THEPORNDB_KEY_PLACE, readThePornDBKey, thePornDBFor } from "./key.ts";
import { keepThePornDBScenes } from "./keep.ts";
import { listsKept, type ThePornDBList } from "./jav-movies.ts";
import { kvIds, thePornDBLists, thePornDBSource, TPDB_QUERY, type ThePornDBLists } from "./source.ts";

export const ASK_PREFIX = "theporndb/ask/";
/** A Studio's or Performer's newest Scenes fetched when a Viewer opens it: ten requests at the pace. */
export const ON_DEMAND_SCENES = 250;
/** An ask fetched is not fetched again for a day. */
export const ASK_AGAIN_MS = 24 * 60 * 60_000;
/** A fetched ask is forgotten after a week. */
export const FORGET_AFTER_MS = 7 * 24 * 60 * 60_000;
/** The longest search kept as asked. */
const MAX_TERM = 200;

export type Ask = { kind: "search"; term: string } | { kind: "studio" | "performer"; id: string };

interface AskRecord {
  v: 1;
  ask: Ask;
  askedAt: number;
  /** The pages of the list under way still to fetch, in order; absent until its first page said how many there are. */
  pages?: number[];
  /**
   * The lists still to fetch it from, the one under way first (`/scenes`, then `/jav` and
   * `/movies` when the Owner keeps those, `jav-movies.ts`); absent until the first step, which
   * reads the switches.
   */
  lists?: ThePornDBList[];
  /** Scenes kept for it so far. */
  kept?: number;
  doneAt?: number;
}

const keyOf = (ask: Ask) =>
  ask.kind === "search" ? `${ASK_PREFIX}search/${sha256Hex(ask.term.toLowerCase()).slice(0, 32)}` : `${ASK_PREFIX}${ask.kind}/${ask.id.slice(THEPORNDB_PREFIX.length).toLowerCase()}`;

/** The ThePornDB token when ThePornDB is the install's one Catalogue source, else null. */
export async function thePornDBOnlyKey(host: Host): Promise<string | null> {
  const key = await readThePornDBKey(host);
  if (!key) return null;
  return (await readApiKey(host)) ? null : key;
}

async function readAsk(host: Host, key: string): Promise<AskRecord | null> {
  try {
    const raw = await host.kv.get(key);
    const parsed = raw ? (JSON.parse(raw) as AskRecord) : null;
    return parsed?.v === 1 && parsed.ask ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Leaves an ask for Background work: a search's words, or a ThePornDB Studio or Performer a Viewer
 * opened. Answers whether it was left; never throws, and never asks ThePornDB anything.
 */
export async function askThePornDB(host: Host, ask: Ask, now = Date.now()): Promise<boolean> {
  try {
    if (ask.kind === "search") {
      const term = ask.term.trim().replace(/\s+/g, " ");
      if (term === "" || term.length > MAX_TERM) return false;
      ask = { kind: "search", term };
    } else if (!ask.id.toLowerCase().startsWith(THEPORNDB_PREFIX)) return false;
    if (!(await thePornDBOnlyKey(host))) return false;
    const key = keyOf(ask);
    const known = await readAsk(host, key);
    if (known && (known.doneAt === undefined || now - known.doneAt < ASK_AGAIN_MS)) return false;
    await host.kv.put(key, JSON.stringify({ v: 1, ask, askedAt: now } satisfies AskRecord));
    return true;
  } catch {
    return false;
  }
}

/**
 * A Scene list a Viewer asked for (FindScenes): its search's words on its first page, and the
 * ThePornDB Studios and Performers its criteria name. Never throws, never waits on ThePornDB.
 */
export async function askForFoundScenes(host: Host, filter: { q?: string | null; page?: number | null }, criteria: Record<string, unknown>, now = Date.now()): Promise<void> {
  const q = typeof filter.q === "string" ? filter.q.trim() : "";
  const named = (key: "studios" | "performers") => idsOf(criteria[key]).filter((id) => sourceOfId(id) === "theporndb");
  const studios = named("studios");
  const performers = named("performers");
  if ((q === "" || (filter.page ?? 1) > 1) && studios.length === 0 && performers.length === 0) return;
  if (q !== "" && (filter.page ?? 1) <= 1) await askThePornDB(host, { kind: "search", term: q }, now);
  for (const id of studios) await askThePornDB(host, { kind: "studio", id }, now);
  for (const id of performers) await askThePornDB(host, { kind: "performer", id }, now);
}

/** The asks not fetched yet, oldest first, with their keys; fetched ones past a week are forgotten. */
async function openAsks(host: Host, now: number): Promise<{ key: string; record: AskRecord }[]> {
  const out: { key: string; record: AskRecord }[] = [];
  let keys: string[];
  try {
    keys = await host.kv.list(ASK_PREFIX);
  } catch {
    return [];
  }
  for (const key of keys) {
    const record = await readAsk(host, key);
    if (!record || (record.doneAt !== undefined && now - record.doneAt > FORGET_AFTER_MS)) await Promise.resolve(host.kv.delete(key)).catch(() => undefined);
    else if (record.doneAt === undefined) out.push({ key, record });
  }
  return out.sort((a, b) => a.record.askedAt - b.record.askedAt);
}

const count = (k: number, one: string) => `${n(k)} ${one}${k === 1 ? "" : "s"}`;

const what = (ask: Ask) => (ask.kind === "search" ? `the search “${ask.term}”` : ask.kind === "studio" ? "a Studio a Viewer opened" : "a Performer a Viewer opened");

/** One page of an ask's list: ThePornDB's Scenes through the source, its JAV titles and movies through their own lists. */
async function pageOf(source: CatalogueSource, lists: ThePornDBLists, list: ThePornDBList, ask: Ask, page: number): Promise<ScenePage> {
  if (list === "scenes") {
    if (ask.kind === "search") return { count: 0, scenes: await source.search(ask.term, PER_PAGE) };
    return ask.kind === "studio" ? source.studioScenes(ask.id, page, PER_PAGE) : source.performerScenes(ask.id, page, PER_PAGE);
  }
  if (ask.kind === "search") return lists.scenes({ q: ask.term }, 1, PER_PAGE, list);
  const n = await lists.numberOf(ask.kind === "studio" ? "sites" : "performers", ask.id);
  if (n === null) return { count: 0, scenes: [] };
  const filter = ask.kind === "studio" ? TPDB_QUERY.site(n) : TPDB_QUERY.performer(n);
  return lists.scenes({ ...filter, ...TPDB_QUERY.oldestCreated }, page, PER_PAGE, list);
}

/**
 * One request's worth of an ask: the Scenes it fetched, the pages of its list still to fetch,
 * and the lists still to fetch (none: done). A search is one page a list; a Studio's or
 * Performer's list its newest `ON_DEMAND_SCENES`.
 */
async function fetchOnce(source: CatalogueSource, lists: ThePornDBLists, record: AskRecord, kept: ThePornDBList[]) {
  const { ask } = record;
  const todo = record.lists ?? kept;
  const [list = "scenes", ...later] = todo;
  let scenes;
  let pages: number[] = [];
  if (record.pages === undefined) {
    const first = await pageOf(source, lists, list, ask, 1);
    scenes = first.scenes;
    if (ask.kind !== "search") {
      for (let p = Math.ceil(first.count / PER_PAGE); p > 1 && (pages.length + 1) * PER_PAGE < ON_DEMAND_SCENES; p--) pages.push(p);
    }
  } else {
    const [page, ...rest] = record.pages;
    scenes = page === undefined ? [] : (await pageOf(source, lists, list, ask, page)).scenes;
    pages = rest;
  }
  return pages.length > 0 ? { scenes, pages, lists: todo } : { scenes, pages: undefined, lists: later };
}

/** One step of the on-demand fetches: one ask's next request, its Scenes kept. */
export async function thePornDBStep(host: Host, now: number): Promise<TaskStep> {
  const key = await thePornDBOnlyKey(host);
  const asks = await openAsks(host, now);
  const head = asks[0];
  if (!key || !head) return { done: true, progress: "Nothing asked of ThePornDB." };
  const tpdb = thePornDBFor(host, key);
  const source = thePornDBSource(tpdb, kvIds(host.kv));
  let fetched;
  try {
    fetched = await fetchOnce(source, thePornDBLists(tpdb, kvIds(host.kv)), head.record, await listsKept(host));
  } catch (caught) {
    if (caught instanceof ThePornDBError && (caught.failure === "paced" || caught.failure === "cooling_down")) {
      const waiting = caught.failure === "cooling_down" ? "ThePornDB refused too many requests; waiting before asking again" : "waiting for ThePornDB's pace";
      return { done: false, progress: `Fetching ${what(head.record.ask)} from ThePornDB: ${waiting}.`, continueInMs: Math.max(REQUEST_GAP_MS, caught.retryInMs) };
    }
    if (caught instanceof ThePornDBError && caught.failure === "key_rejected") {
      return { done: true, failed: true, progress: `ThePornDB rejected the API token; check it on ${THEPORNDB_KEY_PLACE}.` };
    }
    throw caught;
  }
  const kept = await keepThePornDBScenes(host, fetched.scenes, now);
  const record: AskRecord = { ...head.record, pages: fetched.pages, lists: fetched.lists, kept: (head.record.kept ?? 0) + kept.written.length };
  if (fetched.pages === undefined) delete record.pages;
  if (fetched.lists.length === 0) record.doneAt = now;
  await host.kv.put(head.key, JSON.stringify(record));
  const left = asks.length - (record.doneAt === undefined ? 0 : 1);
  if (left === 0) return { done: true, progress: `Kept ${count(record.kept ?? 0, "Scene")} from ThePornDB for ${what(record.ask)}.` };
  return { done: false, progress: `Kept ${count(record.kept ?? 0, "Scene")} from ThePornDB for ${what(record.ask)}; ${count(left, "ask")} to fetch.`, continueInMs: REQUEST_GAP_MS };
}

async function thePornDBWanted(host: Host, now: number) {
  if (!(await thePornDBOnlyKey(host))) return null;
  return (await openAsks(host, now)).length > 0 ? FIRST : null;
}

/** The on-demand fetches as a task of Background work: level 1, as a Scene a Viewer opened. */
export const thePornDBTask: Task = {
  id: "theporndb-on-demand",
  name: "Scenes from ThePornDB",
  periodMs: 15 * 60_000,
  wanted: thePornDBWanted,
  step: (host, now) => thePornDBStep(host, now).catch(stopped("Fetching from ThePornDB")),
  // Nothing to run without an ask: a Viewer's search or opened page leaves one.
  runNow: async (host, now) => (await thePornDBWanted(host, now)) !== null,
};
