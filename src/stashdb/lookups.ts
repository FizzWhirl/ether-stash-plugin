// StashDB's adapter of Lookups (`lookups/lookups.ts`; ADR-0009, spec "Lookups: one module, two
// adapters"): on every StashDB Scope but the whole (from a year on included), a Viewer's search and
// a StashDB Studio's, Performer's or Tag's page have StashDB's Scenes fetched and kept within their request,
// so a Scene outside the Scope is found, opens and plays. On the whole of StashDB nothing is looked
// up (`connect` answers null): every Scene is held already.
//
// - **Its pages:** pages of 100 (one request covers four of StashFlow's pages): a search's what StashDB finds
//   for it, newest first (`found.ts`), its Scenes asked for by id, only as many as the Viewer's page needs; a Studio's (`parentStudio`, its child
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
// Viewer's request could not: a search's pages as far as asked, a Studio's, Performer's or Tag's newest
// `BACKGROUND_SCENES` in whole pages (3 of 100), one page a step. A fetched ask is asked again a day after.

import type { CatalogueFilters } from "../catalogue/filters.ts";
import { readFilters } from "../catalogue/filters.ts";
import { keepStashDbScenes, withoutScopeDate } from "../catalogue/keep-stashdb.ts";
import { readSettings, stashDbAllKept } from "../catalogue/scope.ts";
import { isStashDbId } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import { askTogether, inGroups } from "../http-many.ts";
import { noteLookedUp } from "../scope/seen.ts";
import { noteNamesOf } from "../stash/known-names.ts";
import { readingOf } from "../stash/search-words.ts";
import { askNamed, askStepEnd, BACKGROUND_SCENES, boundedBy, changeAsk, frontierOn, isOpen, LAST_DAY, leaveForBackground, openAsks, searchWithin, settledOf, withPage, writeAsk, WRITE_MS, type Ask, type AskRecord, type Lacks, type LookupAdapter, type PageKept, type SearchWords, type ViewersPage } from "../lookups/lookups.ts";
import { FIRST } from "../work/chooser.ts";
import { stopped, type Task, type TaskStep } from "../work/task.ts";
import { SCENES_BY_ID, StashDBError, type SceneFilter, type ScenePage, type StashDB, type StashScene } from "./client.ts";
import { foundFor, type FoundAsk } from "./found.ts";
import { readApiKey, stashdbFor } from "./key.ts";

/** Scenes a page of StashDB's lists. */
export const STASHDB_LOOKUP_PAGE = 100;
/** A Studio's, Performer's or Tag's newest pages Background work fetches for a Viewer who could not wait (`BACKGROUND_SCENES`). */
const BACKGROUND_PAGES = Math.ceil(BACKGROUND_SCENES / STASHDB_LOOKUP_PAGE);
/** Scenes written at a time, at least, to fill a Viewer's page: each time the list is read again. */
const LEAST_WRITTEN = 10;
/** How long Background work waits for StashDB once it did not answer. */
const UNREACHABLE_RETRY_MS = 5 * 60_000;

/** Whether StashDB is looked up: a key saved and a Scope that is not the whole (nor unchosen). */
async function lookingUp(host: Host): Promise<string | null> {
  const key = await readApiKey(host);
  if (!key) return null;
  const settings = await readSettings(host);
  return !stashDbAllKept(settings) ? key : null;
}

/** What to import's filters as a lookup keeps by them: the Scope's date left out. */
const lookupFilters = async (host: Host): Promise<CatalogueFilters> => withoutScopeDate(await readFilters(host));

/** Keeps a page of StashDB Scenes a lookup fetched, each kept noted looked up today (`scope/seen.ts`); answers the ids kept. */
async function keepLookedUp(host: Host, scenes: StashScene[], filters: CatalogueFilters, now: number): Promise<string[]> {
  const kept = await keepStashDbScenes(host, scenes, filters, now);
  await noteLookedUp(host, kept, now);
  return kept;
}

type ListAsk = Exclude<Ask, { kind: "search" }>;

/** One page of a Studio's, Performer's or Tag's list from StashDB. */
function pageOf(db: StashDB, ask: ListAsk, page: number): Promise<ScenePage> {
  const filter: SceneFilter = ask.kind === "studio" ? { by: "parentStudio", id: ask.id } : { by: ask.kind === "tag" ? "tags" : "performers", ids: [ask.id] };
  return db.scenesByDate(page, STASHDB_LOOKUP_PAGE, undefined, filter);
}

/** What a page of a search is kept with: over which host and client, and how many Scenes there is time left to write. */
interface Keeping {
  host: Host;
  db: StashDB;
  keep(scenes: StashScene[]): Promise<string[]>;
  inTime(): number;
  now: number;
}

/** Of what a search found, newest first (`found.ts`), the page's Scenes asked for by id and kept, as many as the Viewer's page needs of them. */
async function searchPage({ host, db, keep, inTime, now }: Keeping, search: FoundAsk, words: SearchWords, page: number, settled: ReadonlySet<string> = new Set(), viewers?: ViewersPage, lacks?: Lacks): Promise<PageKept> {
  const found = await foundFor(host, db, search, words);
  const scenes = found.scenes.slice((page - 1) * STASHDB_LOOKUP_PAGE, page * STASHDB_LOOKUP_PAGE).map(([id, date]) => ({ id, release_date: date || null }));
  const todo = scenes.filter((s) => !settled.has(s.id));
  const written: string[] = [];
  let done = 0;
  // Read in part, others may be newer than any of these: no day is known yet.
  const through = (upTo: number) => (found.whole ? frontierOn(scenes, new Set([...settled, ...todo.slice(0, upTo).map((s) => s.id)])).through : LAST_DAY);
  /** How many more the Viewer's page needs, were each of them listed; `again`: by what is listed now. */
  const wanted = async (again: boolean): Promise<number> => {
    if (!lacks) return !viewers ? Infinity : !again && viewers.need > 0 ? viewers.need : viewers.short(written.length).catch(() => Infinity);
    let more = 0;
    while (done + more < todo.length && (await lacks(through(done + more), again && more === 0)) > more) more++;
    return more;
  };
  let failure: unknown;
  let most = await wanted(false);
  for (let asked = 0; done < todo.length && most > 0 && (done === 0 || inTime() >= LEAST_WRITTEN); ) {
    // Of those written before, fewer are listed than are needed: a filter leaves some out, so more are asked for each time.
    asked = Math.min(Math.max(most, 2 * asked, LEAST_WRITTEN), Math.max(inTime(), LEAST_WRITTEN));
    const part = todo.slice(done, done + asked);
    const got: StashScene[] = [];
    const { failed } = await askTogether(inGroups(part.map((s) => s.id), SCENES_BY_ID), (ids) => scenesById(db, ids), (_ids, whole) => void got.push(...whole.filter((s): s is StashScene => s !== null && !s.deleted)));
    if (failed) {
      failure = failed.reason;
      break;
    }
    await noteNamesOf(host, got, now);
    written.push(...(await keep(got)));
    done += part.length;
    if (done < todo.length) most = await wanted(true);
  }
  if (failure && done === 0) throw failure;
  const kept = { count: found.scenes.length, scenes: scenes.length, written, shown: written, ...(failure ? { failure } : {}) };
  if (found.whole && done === todo.length) return { ...kept, whole: true, ...frontierOn(scenes) };
  const day = found.whole ? through(done) : undefined;
  return { ...kept, whole: false, settled: todo.slice(0, done).map((s) => s.id), ...(day ? { through: day } : {}), ...(most <= 0 && viewers && !lacks ? { fullTo: viewers.to } : {}) };
}

async function scenesById(db: StashDB, ids: string[]): Promise<(StashScene | null)[]> {
  if (!db.scenesById) throw new StashDBError("bad_response", "This StashDB client cannot read Scenes by id");
  return db.scenesById(ids);
}

/** A search's words for whoever reads it with no Viewer's answer to share them with. */
const wordsOf = (host: Host, term: string, db: StashDB): SearchWords => readingOf(host, term, db, true).words;

/** StashDB as Lookups asks it within a Viewer's request. */
export const stashDbLookups: LookupAdapter = {
  source: "stashdb",
  perPage: STASHDB_LOOKUP_PAGE,
  // StashDB states no result cap; this bounds a list at 100,000 Scenes.
  lastPage: 1_000,
  // What it finds is read to its end (`found.ts`).
  countsSearch: true,
  within: (criteria) => searchWithin(criteria, isStashDbId),
  // A UUID: a Tag StashDB could not name has its name for an id (`stash/tag-ids.ts`), never asked.
  owns: (id) => isStashDbId(id),
  keyId: (id) => id.toLowerCase(),
  async connect(host) {
    const key = await lookingUp(host);
    if (!key) return null;
    return {
      reader: (ask, { fetchUntil, answerBy, now, words, key: askKey, askedAt }) => {
        const db = stashdbFor(boundedBy(host, fetchUntil), key);
        let filters: Promise<CatalogueFilters> | undefined;
        const keep = async (scenes: StashScene[]) => keepLookedUp(host, scenes, await (filters ??= lookupFilters(host)), now);
        /** Scenes there is time left to write. */
        const inTime = () => Math.floor((answerBy - Date.now()) / WRITE_MS);
        if (ask.kind === "search") {
          const search = { key: askKey, term: ask.term, within: ask.within, askedAt };
          return { page: (page, settled, viewers, lacks) => searchPage({ host, db, keep, inTime, now }, search, words ?? wordsOf(host, ask.term, db), page, settled, viewers, lacks), finish: async () => undefined };
        }
        return {
          async page(page: number, settled: ReadonlySet<string> = new Set(), viewers?: ViewersPage) {
            const got = await pageOf(db, ask, page);
            await noteNamesOf(host, got.scenes, now);
            const todo = got.scenes.filter((s) => !settled.has(s.id));
            const written: string[] = [];
            const done: string[] = [];
            // A full page takes Ether 3 s to write: once the Viewer's page
            // lists full, the others are left for the next page or Background work, as are those the answer's time is too short for.
            const short = () => viewers!.short(written.length).catch(() => Infinity);
            let most = !viewers ? Infinity : viewers.need > 0 ? viewers.need : await short();
            while (todo.length > done.length && most > 0 && (done.length === 0 || inTime() >= LEAST_WRITTEN)) {
              const part = todo.slice(done.length, done.length + Math.max(Math.min(most, inTime()), LEAST_WRITTEN));
              written.push(...(await keep(part)));
              done.push(...part.map((s) => s.id));
              if (viewers && todo.length > done.length) most = await short();
            }
            const kept = { count: got.count, scenes: got.scenes.length, written, shown: written };
            if (todo.length > done.length) return { ...kept, whole: false, settled: done, ...frontierOn(got.scenes, new Set([...settled, ...done])), ...(most > 0 ? {} : { fullTo: viewers!.to }) };
            return { ...kept, whole: true, ...frontierOn(got.scenes) };
          },
          finish: async () => undefined,
        };
      },
    };
  },
};

/** The pages of an ask Background work fetches: a search's as far as a Viewer asked, a Studio's, Performer's or Tag's newest `BACKGROUND_PAGES`, to the list's end. */
function pagesWanted(record: AskRecord): number {
  const pages = record.ask.kind === "search" ? (record.triedNeed ?? 1) : BACKGROUND_PAGES;
  return record.total === undefined ? pages : Math.min(pages, Math.ceil(record.total / STASHDB_LOOKUP_PAGE));
}

/** Leaves a StashDB lookup ask for Background work when a key is saved and the Scope is not the whole. */
export async function askStashDb(host: Host, ask: Ask, now = Date.now()): Promise<boolean> {
  if (!(await lookingUp(host))) return false;
  return leaveForBackground(host, stashDbLookups, ask, now);
}

/** What a step answers when StashDB cannot be asked now, or refuses the key; null when asking again would not change its answer. Any other error is thrown on. */
function putOff(record: AskRecord, caught: unknown): TaskStep | null {
  if (!(caught instanceof StashDBError)) throw caught;
  const doing = `Fetching ${askNamed(record.ask)} from StashDB`;
  if (caught.failure === "unreachable") return { done: false, progress: `${doing}: StashDB did not answer (${caught.message.slice(0, 200)}); trying again later.`, continueInMs: UNREACHABLE_RETRY_MS };
  if (caught.failure === "key_rejected") return { done: true, failed: true, progress: `${doing} stopped: StashDB rejected the API key.` };
  return null;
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
      const db = stashdbFor(host, key);
      const filters = await lookupFilters(host);
      if (record.ask.kind === "search") {
        const search = { key: head.key, term: record.ask.term, within: record.ask.within, askedAt: record.askedAt };
        const keeping: Keeping = { host, db, keep: (scenes) => keepLookedUp(host, scenes, filters, now), inTime: () => Infinity, now };
        const got = await searchPage(keeping, search, wordsOf(host, record.ask.term, db), fetched + 1, new Set(settledOf(record, fetched + 1).settled));
        const latest = await changeAsk(host, head.key, record, (r) => {
          const out = withPage(stashDbLookups, r, fetched + 1, got);
          return (out.fetched ?? 0) >= pagesWanted(out) ? { ...out, doneAt: now } : out;
        });
        // StashDB failed on the way: it is gone on with later.
        return askStepEnd("StashDB", latest, asks.length - (isOpen(latest) ? 0 : 1), got.whole ? undefined : UNREACHABLE_RETRY_MS);
      }
      const got = await pageOf(db, record.ask, fetched + 1);
      const kept = await keepLookedUp(host, got.scenes, filters, now);
      const before = settledOf(record, fetched + 1).shown;
      Object.assign(record, { fetched: fetched + 1, covered: (record.covered ?? 0) + kept.length, kept: (record.kept ?? 0) + kept.filter((id) => !before.includes(id)).length, total: got.count, ...frontierOn(got.scenes) });
      delete record.underWay;
    } catch (caught) {
      const put = putOff(record, caught);
      if (put) return put;
      // An answer asking again would not change: this ask fails, the queue goes on.
      Object.assign(record, { failed: (caught as StashDBError).message.slice(0, 200) });
      host.log?.(`stashdb-lookups: Fetching ${askNamed(record.ask)} from StashDB failed: ${record.failed}`);
    }
  }
  if (record.failed || (record.fetched ?? 0) >= pagesWanted(record)) record.doneAt = now;
  await writeAsk(host, head.key, record);
  return askStepEnd("StashDB", record, asks.length - (record.doneAt === undefined ? 0 : 1));
}

async function stashDbLookupWanted(host: Host, now: number) {
  if (!(await lookingUp(host))) return null;
  return (await openAsks(host, stashDbLookups, now)).length > 0 ? FIRST : null;
}

/** StashDB's lookups as a task of Background work: level 1, as a Scene a Viewer opened. */
export const stashDbLookupTask: Task = {
  id: "stashdb-lookups",
  name: "What Viewers look up on StashDB",
  does: "Fetches the rest of what a Viewer searched for or opened",
  sources: ["stashdb"],
  periodMs: 15 * 60_000,
  wanted: stashDbLookupWanted,
  step: (host, now) => stashDbLookupStep(host, now).catch(stopped("Fetching from StashDB")),
  // Nothing to run without an ask: a Viewer's search or page leaves one.
  runNow: async (host, now) => (await stashDbLookupWanted(host, now)) !== null,
};
