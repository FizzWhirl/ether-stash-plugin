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
// `BACKGROUND_SCENES` in whole pages (3 of 100), one page a step. A fetched ask is asked again a day after.

import type { CatalogueFilters } from "../catalogue/filters.ts";
import { readFilters } from "../catalogue/filters.ts";
import { keepStashDbScenes, withoutScopeDate } from "../catalogue/keep-stashdb.ts";
import { readSettings, stashDbAllKept } from "../catalogue/scope.ts";
import { isStashDbId } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import { askTogether } from "../http-many.ts";
import { noteLookedUp } from "../scope/seen.ts";
import { noteNamesOf } from "../stash/known-names.ts";
import { askNamed, askStepEnd, BACKGROUND_SCENES, boundedBy, changeAsk, frontierOn, isOpen, leaveForBackground, openAsks, settledOf, writeAsk, WRITE_MS, type Ask, type AskRecord, type LookupAdapter, type UnpairedPage, type ViewersPage } from "../lookups/lookups.ts";
import { FIRST } from "../work/chooser.ts";
import { stopped, type Task, type TaskStep } from "../work/task.ts";
import { StashDBError, type SceneFilter, type ScenePage, type StashDB, type StashScene } from "./client.ts";
import { readApiKey, stashdbFor } from "./key.ts";

/** Scenes a page of StashDB's lists. */
export const STASHDB_LOOKUP_PAGE = 100;
/** A Studio's, Performer's or Tag's newest pages Background work fetches for a Viewer who could not wait (`BACKGROUND_SCENES`). */
const BACKGROUND_PAGES = Math.ceil(BACKGROUND_SCENES / STASHDB_LOOKUP_PAGE);
/** Scenes written at a time, at least, to fill a Viewer's page: each time the list is read again. */
const LEAST_WRITTEN = 10;
/** Scenes in a row at a search page's end that do not answer its words, after which no more are looked for: a page of ThePornDB's (`AskRecord.dry`). */
const DRY_AFTER = 25;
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
      reader: (ask, { fetchUntil, answerBy, now, words }) => {
        const db = stashdbFor(boundedBy(host, fetchUntil), key);
        let filters: Promise<CatalogueFilters> | undefined;
        return {
          async page(page: number, settled: ReadonlySet<string> = new Set(), viewers?: ViewersPage) {
            // What the words name is asked in the same moment, as one call: the answer reads them next.
            const beside = await words?.beside();
            const [got] = await Promise.all([pageOf(db, ask, page), beside?.(db)]);
            await noteNamesOf(host, got.scenes, now);
            const answering = words ? await words.answers(got.scenes) : null;
            const later = answering ? got.scenes.filter((s) => !answering.has(s.id)).map((s) => s.id) : [];
            const unwritten = got.scenes.filter((s) => !settled.has(s.id) && (answering?.has(s.id) ?? true));
            // Those Ether surely lists first.
            const todo = [...unwritten.filter((s) => answering?.get(s.id)), ...unwritten.filter((s) => !answering?.get(s.id))];
            const keepBy = await (filters ??= lookupFilters(host));
            const written: string[] = [];
            const done: string[] = [];
            // A full page takes Ether 3 s to write: once the Viewer's page
            // lists full, the others are left for the next page or Background work. Only the list says when it is:
            // a Scene that may answer the words need not be on it. So are those the answer's time is too short for.
            const short = () => viewers!.short(written.length).catch(() => Infinity);
            let most = !viewers ? Infinity : viewers.need > 0 ? viewers.need : await short();
            const inTime = () => Math.floor((answerBy - Date.now()) / WRITE_MS);
            while (todo.length > done.length && most > 0 && (done.length === 0 || inTime() >= LEAST_WRITTEN)) {
              const part = todo.slice(done.length, done.length + Math.max(Math.min(most, inTime()), LEAST_WRITTEN));
              written.push(...(await keepLookedUp(host, part, keepBy, now)));
              done.push(...part.map((s) => s.id));
              if (viewers && todo.length > done.length) most = await short();
            }
            if (todo.length > done.length) return { count: got.count, scenes: got.scenes.length, written, shown: written, whole: false, settled: done, ...frontierOn(got.scenes, new Set([...settled, ...done])), ...(most > 0 ? {} : { fullTo: viewers!.to }) };
            // Its search finds Scenes with any one of the words, those with more of them first: once its last ones in a row do not answer, those after them do not either.
            const dry = answering !== null && got.scenes.length > 0 && !got.scenes.slice(-DRY_AFTER).some((s) => answering.has(s.id));
            return { count: got.count, scenes: got.scenes.length, written, shown: written, whole: true, ...frontierOn(got.scenes), ...(later.length > 0 ? { later, passed: later.length } : {}), ...(dry ? { dry: true as const } : {}) };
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

/** Keeps the Scenes of a search's page its request left (`PageKept.later`), one no longer on that page asked for by its id. An answer asking again would not change leaves them out. */
async function keepRest(host: Host, apiKey: string, { key, record }: { key: string; record: AskRecord }, rest: UnpairedPage, open: number, now: number): Promise<TaskStep> {
  let kept: string[] = [];
  try {
    const db = stashdbFor(host, apiKey);
    const scenes = (await pageOf(db, record.ask, rest.page)).scenes.filter((s) => rest.ids.includes(s.id));
    const moved = rest.ids.filter((id) => !scenes.some((s) => s.id === id));
    const { failed } = await askTogether(moved, (id) => db.scene(id), (_id, s) => void (s && !s.deleted && scenes.push(s)));
    if (failed && putOff(record, failed.reason)) throw failed.reason;
    kept = await keepLookedUp(host, scenes, await lookupFilters(host), now);
  } catch (caught) {
    const put = putOff(record, caught);
    if (put) return put;
  }
  const done = await changeAsk(host, key, record, ({ unpaired = [], ...latest }) => {
    // A Viewer's request may have left more of the page meanwhile: they stay.
    const left = unpaired.map((u) => (u.page === rest.page ? { ...u, ids: u.ids.filter((id) => !rest.ids.includes(id)) } : u)).filter((u) => u.ids.length > 0);
    return { ...latest, kept: (latest.kept ?? 0) + kept.length, ...(left.length > 0 ? { unpaired: left } : {}) };
  });
  return askStepEnd("StashDB", done, open - (isOpen(done) ? 0 : 1));
}

/** One step of StashDB's lookups as Background work: one ask's next page, its Scenes kept. */
export async function stashDbLookupStep(host: Host, now: number): Promise<TaskStep> {
  const key = await lookingUp(host);
  const asks = key ? await openAsks(host, stashDbLookups, now) : [];
  const head = asks[0];
  if (!key || !head) return { done: true, progress: "Nothing asked of StashDB." };
  const record: AskRecord = { ...head.record };
  const fetched = record.fetched ?? 0;
  const [rest] = record.unpaired ?? [];
  if (record.doneAt !== undefined && rest) return keepRest(host, key, { key: head.key, record }, rest, asks.length, now);
  if (fetched < pagesWanted(record)) {
    try {
      const got = await pageOf(stashdbFor(host, key), record.ask, fetched + 1);
      const kept = await keepLookedUp(host, got.scenes, await lookupFilters(host), now);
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
