// StashDB's Performers as an Ether kind of their own (2026-11-25).
//
// StashFlow's Performers screen was StashDB's `queryPerformers`, which sorts by name, birth and
// death date, Scene count, career start, debut, last Scene, popularity and creation only, and
// accepts and ignores height, cup, band, waist and hip size, breast type, career years, tattoos,
// piercings, hair and eye colour and aliases (measured one by one: 70,441 Performers whatever the
// value). As items here every one of those is an indexed field Ether filters (named apart from the
// Scene fields where they would clash: `pHair`, `pEyes`, `pCountry`, `pEthnicity`, `pBreasts`,
// `pStashId`, since Ether looks a field up by name across kinds), and the item's own
// columns sort: `title` the name, `released` the birth date, `year` the career start, `rating` the
// height in metres (Ether does not range-check an item's rating; the kind is adapter-only, so no
// Ether app shows it as one) and `index` StashDB's Scene count.
//
// **What is imported:** the genders the Performers screens list (`readFilters`: the Owner's pick,
// else the Required genders, else everyone), the same ones the screen lists. A change of that list
// imports again from the start.
//
// **The task** (Performers update, a task of Background work, `performers-task.ts`): opt-in via
// `importPerformers` (off by default, available only on The whole of StashDB). When on, the import walks
// StashDB oldest first (`CREATED_AT`, so Performers added meanwhile come at the end, not between
// pages), `PAGE` a call, one StashDB request a second (`continueInMs`: the guest has no timers), writing each page; afterwards each run
// walks StashDB's most recently changed first (`UPDATED_AT`) back to the last one it saw, rewriting
// those. StashDB's lists leave out deleted and merged Performers, so a sync does not see them go.
// They stay as items, but have no Scene in the library (StashDB moves a merged one's Scenes to the
// Performer kept), so the full check hides them (`performer-presence.ts`). Until 2026-11-27 a full
// import ran monthly for them, but it rewrote every Performer and deleted none (the owner chose to
// drop it).

import { KEY_PLACE } from "./integration.ts";
import { plural } from "../actions.ts";
import { countsSentence, endJobRun, logJobRun } from "../job-reply.ts";
import type { Host, KindItemInput } from "../host.ts";
import type { StashDB, StashPerformer } from "../stashdb/client.ts";
import { countryName } from "./countries.ts";
import { readFilters, type CatalogueFilters } from "./filters.ts";
import { BREAST_TYPES, readable, releasedAt } from "./item.ts";
import { readState, REQUEST_GAP_MS } from "./job.ts";
import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import { readSettings, SCOPE_SETTING, stashDbAllKept } from "./scope.ts";
import { n } from "../numbers.ts";
import { errorText, fullCheckDue, noteHidden, PRESENCE_FIELD, presenceOf, presenceStep, ranOutOfTime, readHidden, UNHIDE_TRIES, unhideStep, unhideWaiting, type PresenceState } from "./performer-presence.ts";
import { addCall, type BuildTiming } from "./build-timing.ts";

export const PERFORMER_KIND = "performer";
export const PERFORMERS_STATE_KEY = "performers/state";
/** Opt-in setting controlling whether StashDB's Performers are imported into the `performer` kind. */
export const IMPORT_PERFORMERS_SETTING = "importPerformers";
/** Whether `importPerformers` is enabled on this Scope (off by default, whole Scope only). */
export const importPerformersIn = (settings: Record<string, unknown> | null): boolean =>
  settings?.[IMPORT_PERFORMERS_SETTING] === true && settings[SCOPE_SETTING] !== "fromYear" && settings[SCOPE_SETTING] !== "recent" && stashDbAllKept(settings);
/** Whether `importPerformers` is enabled on this host. */
export const readImportPerformers = async (host: Host): Promise<boolean> => importPerformersIn(await readSettings(host));
/** StashDB Performers a request. */
export const PAGE = 100;
/** A sync runs at most this often. */
export const SYNC_EVERY_MS = 50 * 60_000;

export interface PerformersState {
  v: 1;
  /** `import` until the first walk ends, then `sync`. */
  phase: "import" | "sync";
  /** The next StashDB page of the import. */
  page: number;
  /** The genders imported, as a key: a change imports again. */
  listKey: string;
  startedAt: number;
  /** When the last import finished; absent until one has. */
  importedAt?: number;
  /** The newest StashDB `updated` written (ms); a sync walks back to it. */
  syncedTo: number;
  lastRunAt: number;
  /** Performers written by the current import, or the last sync. */
  written: number;
  /** StashDB's total for the import, for progress. */
  total?: number;
  lastError?: string;
  /** A sync walk under way: the next StashDB page, and the newest `updated` seen so far. */
  syncPage?: number;
  syncNewest?: number;
  /** Performers shown again so far by the run under way, for its closing line. */
  unhideShown?: number;
  /**
   * The second walk, by name, after the import: StashDB created thousands of Performers in one
   * instant (5,867 share 2020-04-07T11:25:44.204405Z), and a page of a tie comes back in no fixed
   * order, so the walk by creation missed 7,056 of 70,489 (2026-11-26). The next page by name, and
   * when that walk finished.
   */
  fillPage?: number;
  filledAt?: number;
  /** Tries of the current page whose writes ran out of time (`STUCK_TRIES`). */
  stuck?: number;
  /** The daily check against the library (`performer-presence.ts`): under way, and when it last finished. */
  presence?: PresenceState;
  presenceAt?: number;
  /** Every call's phases summed through the import and the walk by name; kept as `lastImport` when that walk ends. */
  spent?: BuildTiming;
  /** Where the last import (with its walk by name) spent its time (Diagnostics). */
  lastImport?: BuildTiming;
}

const listKeyOf = (f: CatalogueFilters) => [...f.list].sort().join(",");
const fresh = (f: CatalogueFilters, now: number): PerformersState => ({ v: 1, phase: "import", page: 1, listKey: listKeyOf(f), startedAt: now, syncedTo: 0, lastRunAt: 0, written: 0 });

export async function readPerformersState(host: Host): Promise<PerformersState | null> {
  try {
    const raw = await host.kv.get(PERFORMERS_STATE_KEY);
    const s = raw ? (JSON.parse(raw) as PerformersState) : null;
    return s && s.v === 1 ? s : null;
  } catch {
    return null;
  }
}

/** Whether the Performers screen can be answered from the catalogue: opt-in is on and an import has finished for the genders shown. */
export async function performersReady(host: Host): Promise<boolean> {
  if (!(await readImportPerformers(host))) return false;
  const s = await readPerformersState(host);
  if (!s?.importedAt) return false;
  const f = await readFilters(host).catch(() => null);
  return !!f && s.listKey === listKeyOf(f);
}

const isoMs = (v: string | undefined) => (v ? Date.parse(v) || 0 : 0);
const words = (list: { location: string }[] | null) => [...new Set((list ?? []).map((m) => m.location.trim().toLowerCase()).filter(Boolean))];

/**
 * A StashDB Performer as an item of the `performer` kind. `hidden`: the Performers with no Scene
 * in the library (`performer-presence.ts`), marked so.
 */
export function performerToItem(p: StashPerformer, hidden: Set<string> | null = null): KindItemInput & { rating?: number } {
  const fields: Record<string, unknown> = { pStashId: p.id };
  const put = (k: string, v: unknown) => {
    if (v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0)) fields[k] = v;
  };
  put("gender", p.gender ? readable(p.gender) : null);
  put("pCountry", p.country?.trim() ? countryName(p.country.trim()) : null);
  put("pEthnicity", p.ethnicity ? readable(p.ethnicity) : null);
  put("pHair", p.hair_color ? readable(p.hair_color) : null);
  put("pEyes", p.eye_color ? readable(p.eye_color) : null);
  put("heightCm", p.height && p.height > 0 ? p.height : null);
  put("cup", p.cup_size?.trim().toUpperCase() || null);
  put("band", p.band_size && p.band_size > 0 ? p.band_size : null);
  put("waist", p.waist_size && p.waist_size > 0 ? p.waist_size : null);
  put("hip", p.hip_size && p.hip_size > 0 ? p.hip_size : null);
  put("pBreasts", p.breast_type ? BREAST_TYPES[p.breast_type] : null);
  put("careerStart", p.career_start_year ?? null);
  put("careerEnd", p.career_end_year ?? null);
  put("birthYear", p.birth_date ? Number(p.birth_date.slice(0, 4)) || null : null);
  put("birthdate", releasedAt(p.birth_date));
  put("deathdate", releasedAt(p.death_date));
  put("tattooed", (p.tattoos ?? []).length > 0 ? "yes" : "no");
  put("tattoos", words(p.tattoos));
  put("pierced", (p.piercings ?? []).length > 0 ? "yes" : "no");
  put("piercings", words(p.piercings));
  put("aliases", [...new Set(p.aliases.map((a) => a.trim()).filter(Boolean))].slice(0, 40));
  put("disambiguation", p.disambiguation?.trim() || null);
  put("sceneCount", p.scene_count);
  put(PRESENCE_FIELD, presenceOf(p.id, p.scene_count, hidden));
  const born = releasedAt(p.birth_date);
  return {
    id: p.id,
    level: PERFORMER_KIND,
    playable: false,
    title: p.name,
    ...(p.disambiguation?.trim() ? { summary: p.disambiguation.trim() } : {}),
    ...(born !== undefined ? { released: born } : {}),
    ...(p.career_start_year ? { year: p.career_start_year } : {}),
    ...(p.height && p.height > 0 ? { rating: p.height / 100 } : {}),
    index: p.scene_count,
    fields,
    // Everything the Performers screen shows, so a page is built without asking StashDB
    // (`stash/performer-catalogue.ts`): a couple of images and links, not all of them.
    hints: { performer: compactPerformer(p) },
  };
}

/** A Performer as kept in its item's hints: StashDB's shape, its lists cut short. */
export function compactPerformer(p: StashPerformer): StashPerformer {
  const { studios: _s, ...rest } = p;
  return { ...rest, urls: p.urls.slice(0, 3), images: p.images.slice(0, 2), aliases: p.aliases.slice(0, 40), tattoos: p.tattoos?.slice(0, 12) ?? null, piercings: p.piercings?.slice(0, 12) ?? null };
}

/** Whether a Performer of this gender is imported. */
const imported = (f: CatalogueFilters) => (p: StashPerformer) => f.list.length === 0 || (!!p.gender && f.list.includes(p.gender));

/** Whether Performers can be imported here: opt-in enabled, kinds available, and StashDB key saved. */
const importable = async (host: Host) => !!host.kinds && (await readImportPerformers(host)) && (await readApiKey(host)) !== null;

/** Wanted while an import or walk is under way, the full check or a showing again is due, or a sync is. */
export async function performersWanted(host: Host, now = Date.now()): Promise<boolean> {
  if (!(await importable(host))) return false;
  const s = await readPerformersState(host);
  const f = await readFilters(host);
  if (!s || s.phase === "import" || !s.filledAt || s.syncPage || s.listKey !== listKeyOf(f)) return true;
  if (await presenceDue(host, s, now)) return true;
  if (s.importedAt && (await unhideWaiting(host))) return true;
  return now - s.lastRunAt >= SYNC_EVERY_MS;
}

/** When the next sync falls due; null when opt-in is off, before the import, or without the StashDB key. */
export async function performersDueAt(host: Host): Promise<number | null> {
  if (!(await importable(host))) return null;
  const s = await readPerformersState(host);
  return s ? s.lastRunAt + SYNC_EVERY_MS : null;
}

/** Run now: the last sync forgotten, so one is due at once; false when opt-in is off or without the StashDB key. */
export async function runPerformersNow(host: Host): Promise<boolean> {
  if (!(await importable(host))) return false;
  const s = await readPerformersState(host);
  if (s) await host.kv.put(PERFORMERS_STATE_KEY, JSON.stringify({ ...s, lastRunAt: 0 }));
  return true;
}

/** The full check against the library is due (`fullCheckDue`), once an import and its fill have finished, on the whole of StashDB only. */
async function presenceDue(host: Host, s: PerformersState, now: number): Promise<boolean> {
  if (!s.importedAt || !s.filledAt || s.syncPage) return false;
  // On a non-whole Scope most Performers have no held Scene yet; hiding them would hide StashDB's directory.
  const settings = await readSettings(host);
  if (settings && !stashDbAllKept(settings)) return false;
  const catalogue = await readState(host).catch(() => null);
  return fullCheckDue(s.presence, s.presenceAt, catalogue?.fullFinished, now);
}

export interface PerformersStep {
  done: boolean;
  progress: string;
  continueInMs?: number;
}

/**
 * Performers a `kinds.upsert`. A write that removes a field value makes Ether look for the newest
 * item still holding it, across every kind using that field name (the Scenes' `eyes`, `hair`…):
 * 4–14 s a value, so a page of 100 ran past the 30 s a host call has (2026-11-26).
 */
export const WRITE_CHUNK = 10;
/** A page whose writes run out of time is tried this many times, then passed over. */
export const STUCK_TRIES = 5;
/** And again after this long. */
export const STUCK_WAIT_MS = 30_000;

/** One page's phases, measured as they end (`BuildTiming`): StashDB, the items, Ether's writes. */
function startTimer() {
  const t0 = Date.now();
  let fetched = t0;
  let built = t0;
  let wrote = t0;
  return {
    fetched: () => void (fetched = Date.now()),
    built: () => void (built = Date.now()),
    wrote: () => void (wrote = Date.now()),
    add: (spent: BuildTiming | undefined, items: number) =>
      addCall(spent, { fetchMs: fetched - t0, buildMs: built - fetched, writeMs: wrote - built, totalMs: Date.now() - t0, items }, t0),
  };
}

/** One call of the import or sync; a write that runs out of time is tried again later (`STUCK_TRIES`). */
export async function performersStep(host: Host, now = Date.now(), stashdb?: StashDB, gapMs = REQUEST_GAP_MS): Promise<PerformersStep> {
  if (!(await readImportPerformers(host))) return { done: true, progress: "Importing StashDB's Performers is off (available on The whole of StashDB)." };
  try {
    const step = await performersPage(host, now, stashdb, gapMs);
    const s = await readPerformersState(host);
    if (s?.stuck) await host.kv.put(PERFORMERS_STATE_KEY, JSON.stringify({ ...s, stuck: undefined }));
    return step;
  } catch (caught) {
    const message = errorText(caught);
    const s = await readPerformersState(host);
    if (!s || !ranOutOfTime(caught)) throw caught;
    const stuck = (s.stuck ?? 0) + 1;
    if (stuck < STUCK_TRIES) {
      await host.kv.put(PERFORMERS_STATE_KEY, JSON.stringify({ ...s, stuck }));
      return { done: false, progress: `Writing Performers took too long (try ${stuck} of ${STUCK_TRIES}); trying again shortly.`, continueInMs: STUCK_WAIT_MS };
    }
    // Only a page of the import, the walk by name or the sync is passed over; a write of the full
    // check ends the run, and the check carries on at the next.
    const paging = s.phase === "import" || !s.filledAt || s.syncPage !== undefined;
    if (!paging) {
      await host.kv.put(PERFORMERS_STATE_KEY, JSON.stringify({ ...s, stuck: undefined }));
      return endJobRun(host, "Performers", "Stopped: writing Performers kept running out of time; tried again later.", `Stopped: writing Performers ran out of time ${STUCK_TRIES} times (${message}).`);
    }
    // Passed over: the page's Performers come again when StashDB next changes them.
    const next = s.phase === "import" ? { page: s.page + 1 } : !s.filledAt ? { fillPage: (s.fillPage ?? 1) + 1 } : { syncPage: (s.syncPage ?? 1) + 1 };
    await host.kv.put(PERFORMERS_STATE_KEY, JSON.stringify({ ...s, ...next, stuck: undefined }));
    return { done: false, progress: `Passed over a page of Performers whose writes kept running out of time.`, continueInMs: gapMs };
  }
}

async function performersPage(host: Host, now: number, stashdb: StashDB | undefined, gapMs: number): Promise<PerformersStep> {
  const key = stashdb ? null : await readApiKey(host);
  const db = stashdb ?? (key ? stashdbFor(host, key) : null);
  if (!db) return { done: true, progress: `Importing Performers needs the StashDB key on ${KEY_PLACE}.` };
  const f = await readFilters(host);
  let s = (await readPerformersState(host)) ?? fresh(f, now);
  // New genders: from the start, keeping what is there.
  if (s.listKey !== listKeyOf(f)) s = { ...fresh(f, now), syncedTo: s.syncedTo, ...(s.lastImport ? { lastImport: s.lastImport } : {}) };
  const keep = imported(f);
  const gender = f.list.length === 1 ? f.list[0] : undefined;
  const kinds = host.kinds;
  if (!kinds) return { done: true, progress: "Importing Performers needs the performer kind in the manifest." };
  const save = () => host.kv.put(PERFORMERS_STATE_KEY, JSON.stringify(s));
  /** The run's last answer: the Owner's sentence, and the detail as the run's one log line. */
  const end = (sentence: string, detail: string): PerformersStep => endJobRun(host, "Performers", sentence, detail);
  const hidden = await readHidden(host);
  const toItem = (p: StashPerformer) => performerToItem(p, hidden);
  const write = async (items: KindItemInput[]) => {
    for (let i = 0; i < items.length; i += WRITE_CHUNK) await kinds.upsert(PERFORMER_KIND, items.slice(i, i + WRITE_CHUNK));
    // Written hidden (no Scenes on StashDB): a Scene of theirs arriving later shows them again.
    await noteHidden(host, items.filter((i) => (i.fields as Record<string, unknown>)[PRESENCE_FIELD] === "no").map((i) => i.id));
  };
  /** One page of the walk by creation or by name, oldest or A first: fetched, built and written, each phase timed. */
  const timedPage = async (page: number, sort: "CREATED_AT" | "NAME") => {
    const timed = startTimer();
    const r = await db.performers({ page, per_page: PAGE, sort, direction: "ASC", ...(gender ? { gender } : {}) });
    timed.fetched();
    const items = r.performers.filter(keep).map(toItem);
    timed.built();
    await write(items);
    timed.wrote();
    s.spent = timed.add(s.spent, items.length);
    s.syncedTo = Math.max(s.syncedTo, ...r.performers.map((p) => isoMs(p.updated)));
    return { r, items };
  };

  if (s.phase === "import") {
    const { r, items } = await timedPage(s.page, "CREATED_AT");
    s.total = r.count;
    s.written += items.length;
    s.page++;
    if (r.performers.length < PAGE) {
      s = { ...s, phase: "sync", importedAt: now, lastRunAt: now, filledAt: undefined, fillPage: undefined };
      await save();
      return { done: false, continueInMs: gapMs, progress: `Imported ${n(s.written)} Performers from StashDB.` };
    }
    await save();
    return { done: false, progress: `Importing Performers: ${n(s.written)} of about ${n(s.total ?? 0)}.`, continueInMs: gapMs };
  }

  // The walk by name, for those the walk by creation missed in a tie.
  if (!s.filledAt) {
    const page = s.fillPage ?? 1;
    const { r } = await timedPage(page, "NAME");
    if (r.performers.length < PAGE) {
      s = { ...s, fillPage: undefined, filledAt: now, lastImport: s.spent ? { ...s.spent, finishedAt: Date.now() } : s.lastImport, spent: undefined };
      await save();
      const checked = (page - 1) * PAGE + r.performers.length;
      return end(countsSentence([[checked, `${plural(checked, "Performer", "Performers")} checked again by name`]]), `Performers checked again by name: ${checked} on StashDB.`);
    }
    s.fillPage = page + 1;
    await save();
    return { done: false, progress: `Checking Performers again by name: ${n(page * PAGE)} of about ${n(r.count)}.`, continueInMs: gapMs };
  }

  // Hidden Performers a new Scene names, shown again a few a call.
  if (!s.syncPage && !s.presence && (await unhideWaiting(host))) {
    const { shown, left, passedOver } = await unhideStep(host, db, PERFORMER_KIND, (p) => performerToItem(p));
    for (const { id, why } of passedOver) logJobRun(host, "Performers", `Left ${id} hidden: showing them again failed ${UNHIDE_TRIES} times (${why}).`);
    const total = (s.unhideShown ?? 0) + shown;
    s = { ...s, unhideShown: left > 0 ? total : undefined };
    await save();
    return left > 0 ? { done: false, progress: `Showing Performers with new Scenes: ${total} shown, ${left} to go.`, continueInMs: gapMs } : end(countsSentence([[total, `${plural(total, "Performer", "Performers")} with new Scenes shown again`]]), `Showed ${total} Performer${total === 1 ? "" : "s"} with new Scenes in the library.`);
  }

  // The full check against the library, between syncs.
  if (await presenceDue(host, s, now)) {
    const step = await presenceStep(host, PERFORMER_KIND, s.presence ?? null, now);
    s = step.state ? { ...s, presence: step.state } : { ...s, presence: undefined, presenceAt: now };
    await save();
    if (step.state) return { done: false, progress: step.progress, continueInMs: gapMs };
    // A check that could not be made says why itself; a finished one says what it changed.
    if (step.marked === undefined) return { done: true, progress: step.progress };
    return end(countsSentence([[step.marked, `${plural(step.marked, "Performer", "Performers")} shown or hidden to match the Scenes in the Catalogue`]]), step.progress);
  }

  // Sync: the most recently changed first, a page a call, back to the last one written. Only a
  // walk that reaches it moves the mark; until then the walk carries on from `syncPage`.
  // Saved before the first page, so a write of page 1 that keeps running out of time is passed
  // over like any other page, and the run's start counts.
  if (!s.syncPage) {
    s = { ...s, syncPage: 1, syncNewest: s.syncedTo, lastRunAt: now, written: 0 };
    await save();
  }
  const r = await db.performers({ page: s.syncPage!, per_page: PAGE, sort: "UPDATED_AT", direction: "DESC", ...(gender ? { gender } : {}) });
  const changed = r.performers.filter((p) => isoMs(p.updated) > s.syncedTo);
  const items = changed.filter(keep).map(toItem);
  await write(items);
  s.written += items.length;
  s.syncNewest = Math.max(s.syncNewest ?? s.syncedTo, ...changed.map((p) => isoMs(p.updated)));
  const reached = changed.length < r.performers.length || r.performers.length < PAGE;
  if (!reached) {
    s.syncPage! += 1;
    await save();
    return { done: false, progress: `Syncing Performers: ${s.written} changed so far.`, continueInMs: gapMs };
  }
  const written = s.written;
  s = { ...s, syncedTo: s.syncNewest!, syncPage: undefined, syncNewest: undefined };
  await save();
  return end(countsSentence([[written, `${plural(written, "Performer", "Performers")} updated from StashDB`]]), `Performers up to date: ${written} changed on StashDB since the last run.`);
}
