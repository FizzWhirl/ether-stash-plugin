// StashDB's adapter of Lookups (`lookups/lookups.ts`; ADR-0009, spec "Lookups: one module, two
// adapters"): on every StashDB Scope but the whole (from a year on included), a Viewer's search and
// a StashDB Studio's, Performer's or Tag's page have StashDB's Scenes fetched and kept within their request,
// so a Scene outside the Scope is found, opens and plays. On the whole of StashDB nothing is looked
// up (`connect` answers null): every Scene is held already.
//
// - **Its pages:** pages of 100 (one request covers four of StashFlow's pages): a search's
//   `searchScenes(term, page, per_page)` in StashDB's order, a Studio's (`parentStudio`, its child
//   Studios too), Performer's (`performers`) or Tag's (`tags`) `queryScenes` sorted `DATE` descending; StashDB's
//   `count` the list's.
// - **Its pace:** none (StashDB has no measured limit); each request ends by the answer's time
//   (`boundedBy`).
// - **Its keep:** the Catalogue's write of a StashDB Scene (`keepStashDbScenes`): What to import's
//   filters apply, the Scope's date does not (a Scene before the year or the Recent days is what a
//   lookup is for). Each Scene kept is noted looked up that day (`noteLookedUp`), restarting its
//   Rolling window, as ThePornDB's keep does.
//
// Background work ("What Viewers look up on StashDB", level 1, as ThePornDB's) fetches what a
// Viewer's request could not: a search's first page, a Studio's, Performer's or Tag's newest
// `BACKGROUND_PAGES` pages, one page a step. A fetched ask is asked again a day after.

import type { CatalogueFilters } from "../catalogue/filters.ts";
import { readFilters } from "../catalogue/filters.ts";
import { keepStashDbScenes, withoutScopeDate } from "../catalogue/keep-stashdb.ts";
import { scopeIn } from "../catalogue/scope.ts";
import { isStashDbId } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import { noteLookedUp } from "../scope/seen.ts";
import { boundedBy, openAsks, writeAsk, type Ask, type AskRecord, type LookupAdapter } from "../lookups/lookups.ts";
import { n } from "../numbers.ts";
import { FIRST } from "../work/chooser.ts";
import { stopped, type Task, type TaskStep } from "../work/task.ts";
import { StashDBError, type SceneFilter, type ScenePage, type StashDB, type StashScene } from "./client.ts";
import { readApiKey, stashdbFor } from "./key.ts";

/** Scenes a page of StashDB's lists. */
export const STASHDB_LOOKUP_PAGE = 100;
/** A Studio's, Performer's or Tag's newest pages Background work fetches for a Viewer who could not wait. */
export const BACKGROUND_PAGES = 3;
/** How long Background work waits for StashDB once it did not answer. */
const UNREACHABLE_RETRY_MS = 5 * 60_000;

/** Whether StashDB is looked up: a key saved and a Scope that is not the whole (nor unchosen). */
async function lookingUp(host: Host): Promise<string | null> {
  const key = await readApiKey(host);
  if (!key) return null;
  try {
    const scope = scopeIn(((await host.settings?.get()) ?? {}) as Record<string, unknown>);
    return scope && scope.kind !== "whole" ? key : null;
  } catch {
    return null;
  }
}

/** What to import's filters as a lookup keeps by them: the Scope's date left out. */
const lookupFilters = async (host: Host): Promise<CatalogueFilters> => withoutScopeDate(await readFilters(host));

/** Keeps a page of StashDB Scenes a lookup fetched, each kept noted looked up today (`scope/seen.ts`); answers the ids kept. */
async function keepLookedUp(host: Host, scenes: StashScene[], filters: CatalogueFilters, now: number): Promise<string[]> {
  const kept = await keepStashDbScenes(host, scenes, filters, now);
  await noteLookedUp(host, kept, now);
  return kept;
}

/** One page of an ask's list from StashDB. */
function pageOf(db: StashDB, ask: Ask, page: number): Promise<ScenePage> {
  if (ask.kind === "search") {
    if (!db.searchScenePage) throw new StashDBError("bad_response", "This StashDB client cannot page a search");
    return db.searchScenePage(ask.term, page, STASHDB_LOOKUP_PAGE);
  }
  const filter: SceneFilter = ask.kind === "studio" ? { by: "parentStudio", id: ask.id } : { by: ask.kind === "tag" ? "tags" : "performers", ids: [ask.id] };
  return db.scenesByDate(page, STASHDB_LOOKUP_PAGE, undefined, filter);
}

/** StashDB as Lookups asks it within a Viewer's request. */
export const stashDbLookups: LookupAdapter = {
  source: "stashdb",
  perPage: STASHDB_LOOKUP_PAGE,
  // StashDB states no result cap; this bounds a list at 100,000 Scenes.
  lastPage: 1_000,
  // A UUID: a Tag StashDB could not name has its name for an id (`stash/tag-ids.ts`), never asked.
  owns: (id) => isStashDbId(id),
  keyId: (id) => id.toLowerCase(),
  async connect(host) {
    const key = await lookingUp(host);
    if (!key) return null;
    return {
      reader: (ask, { fetchUntil, now }) => {
        const db = stashdbFor(boundedBy(host, fetchUntil), key);
        let filters: Promise<CatalogueFilters> | undefined;
        return {
          async page(page: number) {
            const got = await pageOf(db, ask, page);
            const kept = await keepLookedUp(host, got.scenes, await (filters ??= lookupFilters(host)), now);
            return { count: got.count, scenes: got.scenes.length, written: kept.length, shown: kept.length, whole: true };
          },
          finish: async () => undefined,
        };
      },
    };
  },
};

const count = (k: number, one: string) => `${n(k)} ${one}${k === 1 ? "" : "s"}`;

const what = (ask: Ask) => (ask.kind === "search" ? `the search “${ask.term}”` : `a ${{ studio: "Studio", performer: "Performer", tag: "Tag" }[ask.kind]} a Viewer opened`);

/** The pages of an ask Background work fetches: a search's first, a Studio's, Performer's or Tag's newest `BACKGROUND_PAGES`, to the list's end. */
function pagesWanted(record: AskRecord): number {
  const pages = record.ask.kind === "search" ? 1 : BACKGROUND_PAGES;
  return record.total === undefined ? pages : Math.min(pages, Math.ceil(record.total / STASHDB_LOOKUP_PAGE));
}

/** One step of StashDB's lookups as Background work: one ask's next page, its Scenes kept. */
export async function stashDbLookupStep(host: Host, now: number): Promise<TaskStep> {
  const key = await lookingUp(host);
  const asks = key ? await openAsks(host, stashDbLookups, now) : [];
  const head = asks[0];
  if (!key || !head) return { done: true, progress: "Nothing asked of StashDB." };
  const record: AskRecord = { ...head.record };
  const fetched = record.fetched ?? 0;
  if (fetched < pagesWanted(record)) {
    try {
      const got = await pageOf(stashdbFor(host, key), record.ask, fetched + 1);
      const kept = await keepLookedUp(host, got.scenes, await lookupFilters(host), now);
      Object.assign(record, { fetched: fetched + 1, covered: (record.covered ?? 0) + kept.length, kept: (record.kept ?? 0) + kept.length, total: got.count });
      delete record.heldOnly;
    } catch (caught) {
      if (!(caught instanceof StashDBError)) throw caught;
      const doing = `Fetching ${what(record.ask)} from StashDB`;
      if (caught.failure === "unreachable") return { done: false, progress: `${doing}: StashDB did not answer (${caught.message.slice(0, 200)}); trying again later.`, continueInMs: UNREACHABLE_RETRY_MS };
      if (caught.failure === "key_rejected") return { done: true, failed: true, progress: `${doing} stopped: StashDB rejected the API key.` };
      // An answer asking again would not change: this ask fails, the queue goes on.
      Object.assign(record, { failed: caught.message.slice(0, 200) });
      host.log?.(`stashdb-on-demand: ${doing} failed: ${record.failed}`);
    }
  }
  if (record.failed || (record.fetched ?? 0) >= pagesWanted(record)) record.doneAt = now;
  await writeAsk(host, head.key, record);
  const left = asks.length - (record.doneAt === undefined ? 0 : 1);
  const said = `Kept ${count(record.kept ?? 0, "Scene")} from StashDB for ${what(record.ask)}`;
  return left === 0 ? { done: true, progress: `${said}.` } : { done: false, progress: `${said}; ${count(left, "ask")} to fetch.` };
}

async function stashDbLookupWanted(host: Host, now: number) {
  if (!(await lookingUp(host))) return null;
  return (await openAsks(host, stashDbLookups, now)).length > 0 ? FIRST : null;
}

/** StashDB's lookups as a task of Background work: level 1, as a Scene a Viewer opened. */
export const stashDbLookupTask: Task = {
  id: "stashdb-on-demand",
  name: "What Viewers look up on StashDB",
  sources: ["stashdb"],
  periodMs: 15 * 60_000,
  wanted: stashDbLookupWanted,
  step: (host, now) => stashDbLookupStep(host, now).catch(stopped("Fetching from StashDB")),
  // Nothing to run without an ask: a Viewer's search or page leaves one.
  runNow: async (host, now) => (await stashDbLookupWanted(host, now)) !== null,
};
