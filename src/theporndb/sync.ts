// ThePornDB's sync (#11, ADR-0008 "Sync"): the ThePornDB Scenes the Catalogue holds stay current.
// ThePornDB has no edit streams: `/changes/{scenes,performers}?from=` lists the ids (UUIDs) changed
// since a time, 100 a page, and each one the Catalogue holds is fetched again. Nothing else is
// fetched, so a day of ThePornDB's changes (2,866 Scenes and 112 Performers measured on one day)
// costs a request a page plus one per held item.
//
// - **Held:** a Scene is held when the Catalogue has its `tpdb-` item (`heldThePornDBScenes`, by
//   Ether's keyset read of the add-on's own items: a job has no read by id); a Performer when a kept
//   Scene named them (`thePornDBNames`). Held Scenes are kept again through `keepThePornDBScenes`,
//   so the Owner's What to import still applies. A Scene ThePornDB no longer serves (404) stays.
// - **A Performer renamed** has the held Scenes crediting them kept again from their Scene list
//   (oldest created first, a page a request), which writes the new name into each item and into
//   the names by id StashFlow reads. Other changes to a Performer (a picture, a biography) are not
//   on any item, so they cost one request and nothing more.
// - **Wanted:** `/changes` names no Studio, so a new Scene of a Studio or Performer whose whole
//   history is wanted (a Favourite, `history.ts`) is not told apart there; instead each run reads
//   each wanted history's newest page (25 Scenes, a request each; and of its JAV titles and its
//   movies while the Owner keeps those, `jav-movies.ts`) and keeps it. Only while ThePornDB
//   is the install's one source, as the walks themselves.
// - **A walk** reads the Scenes' changes (and the JAV titles' and movies', `/changes/jav` and
//   `/changes/movies`, while the Owner keeps them; each fetched again from its own list, as
//   ThePornDB answers a JAV title by id only there), then the Performers', then the wanted histories, from the time the last finished run
//   started less `OVERLAP_MS`; an interrupted run resumes where it stopped (`theporndb/sync`).
//   The first run looks back `FIRST_LOOKBACK_MS`: on-demand asks fetch again after a day anyway.
// - **It stops** while no ThePornDB token is saved or ThePornDB's card is turned off
//   (`integration.theporndb.enabled`, which Ether forces off without a token), and while the
//   Catalogue has never held a ThePornDB Scene (`HELD_KEY`). Nothing is deleted: the Scenes stay as last synced, and the
//   Status page says so (`thePornDBSyncRow`).
// - **Paced:** one request a step; `paced` / `cooling_down` come back after `retryInMs`.

import { KIND } from "../catalogue/kind.ts";
import { THEPORNDB_PREFIX, thePornDbId } from "../catalogue/scene-id.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import type { Host } from "../host.ts";
import { n } from "../numbers.ts";
import { row, relative, type Row } from "../status/view.ts";
import { FIRST } from "../work/chooser.ts";
import { stopped, type Task, type TaskStep } from "../work/task.ts";
import { PER_PAGE, REQUEST_GAP_MS, ThePornDBError, type ThePornDB, type TpdbPerformer } from "./client.ts";
import { wantedHistories, type HistoryOf } from "./history.ts";
import { listsKept, type ThePornDBList } from "./jav-movies.ts";
import { holdsThePornDBScenes, keepThePornDBScenes, thePornDBNames } from "./keep.ts";
import { THEPORNDB_INTEGRATION_KEY, THEPORNDB_KEY_PLACE, readThePornDBKey, thePornDBFor } from "./key.ts";
import { thePornDBOnlyKey } from "./on-demand.ts";
import { kvIds, thePornDBLists, thePornDBSceneIn, thePornDBSource, TPDB_QUERY } from "./source.ts";

export const SYNC_STATE_KEY = "theporndb/sync";
/** How often it syncs. */
export const THEPORNDB_SYNC_PERIOD_MS = 60 * 60_000;
/** Margin for clock skew and for changes listed out of order. */
export const OVERLAP_MS = 10 * 60_000;
/** The first run's look back. */
export const FIRST_LOOKBACK_MS = 24 * 60 * 60_000;
/** ThePornDB's card's on/off switch; Ether forces it off while no token is saved. */
export const THEPORNDB_ENABLED_SETTING = `integration.${THEPORNDB_INTEGRATION_KEY}.enabled`;
/** What ThePornDB's card shows: `{lastSync, health}` (`catalogue/integration.ts` explains the card). */
export const THEPORNDB_STATUS_KEY = `integration.${THEPORNDB_INTEGRATION_KEY}.status`;

type Stream = "scenes" | "jav" | "movies" | "performers" | "wanted";

const STREAM_WORDS: Record<Stream, string> = { scenes: "Scenes", jav: "JAV titles", movies: "Movies", performers: "Performers", wanted: "Wanted histories" };

/** The `/changes` streams read, in order: Scenes, the JAV titles and movies the Owner keeps (`jav-movies.ts`), Performers. */
const changeStreams = (kept: readonly ThePornDBList[]): Stream[] => [...kept, "performers"];

interface Run {
  startedAt: number;
  /** RFC 3339: the changes asked for are since then. */
  from: string;
  stream: Stream;
  /** The next `/changes` page of the stream. */
  page: number;
  more: boolean;
  /** Held ids (UUIDs) of the page read, still to fetch again. */
  pending: string[];
  /** A renamed Performer's Scene list being read (its add-on id), and the next page. */
  renamed?: { id: string; page: number };
  /** For the `wanted` stream: the wanted histories still to read the newest page of, each list kept a read (absent: `/scenes`). */
  wanted?: (HistoryOf & { list?: ThePornDBList })[];
  /** Scenes kept again this run. */
  refreshed: number;
}

interface SyncState {
  v: 1;
  /** When the last finished run started: the next run's changes are since then. */
  syncedFrom?: number;
  lastFinished?: number;
  lastError?: string;
  run?: Run;
}

export async function readThePornDBSync(host: Host): Promise<SyncState> {
  try {
    const raw = await host.kv.get(SYNC_STATE_KEY);
    const parsed = raw ? (JSON.parse(raw) as SyncState) : null;
    return parsed?.v === 1 ? parsed : { v: 1 };
  } catch {
    return { v: 1 };
  }
}

const writeState = (host: Host, state: SyncState) => host.kv.put(SYNC_STATE_KEY, JSON.stringify(state));

/** Whether ThePornDB's card is on. Ether always sends the setting; a host without it (a test's) is on. */
export async function thePornDBOn(host: Host): Promise<boolean> {
  try {
    return (await host.settings?.get())?.[THEPORNDB_ENABLED_SETTING] !== false;
  } catch {
    return true;
  }
}

/**
 * Which of these ThePornDB Scene UUIDs the Catalogue holds. One keyset read each, from just before
 * the id (its id less the last character), so the id is the first item read unless another id
 * shares all but its last character.
 */
export async function heldThePornDBScenes(host: Host, uuids: string[]): Promise<string[]> {
  const kinds = host.kinds;
  if (!kinds) return [];
  const out: string[] = [];
  for (const uuid of uuids) {
    const id = thePornDbId(uuid);
    const prefix = id.slice(0, -1);
    let cursor = prefix;
    for (let i = 0; i < 16; i++) {
      const first = (await kinds.items(KIND, cursor, 1)).items[0]?.id;
      if (first === id) out.push(uuid);
      if (first === undefined || first === id || !first.startsWith(prefix) || first > id) break;
      cursor = first;
    }
  }
  return out;
}

async function publishCard(host: Host, health: "loading" | "ok" | "error", lastSync: number | undefined): Promise<void> {
  try {
    await host.kv.put(THEPORNDB_STATUS_KEY, JSON.stringify({ ...(lastSync !== undefined && lastSync <= Date.now() ? { lastSync: new Date(lastSync).toISOString() } : {}), health }));
  } catch {
    // The next run writes it again.
  }
}

const count = (k: number, one: string) => `${n(k)} ${one}${k === 1 ? "" : "s"}`;

/** The token when this source may sync now: saved, its card on, and something held. */
async function syncKey(host: Host): Promise<string | null> {
  const key = await readThePornDBKey(host);
  if (!key || !(await thePornDBOn(host)) || !(await holdsThePornDBScenes(host))) return null;
  return key;
}

/** One request's worth of the run. Answers the run, or null when it finished. */
async function advance(host: Host, tpdb: ThePornDB, source: CatalogueSource, run: Run, now: number): Promise<Run | null> {
  if (run.renamed) {
    const { id, page } = run.renamed;
    const got = await source.performerScenes(id, page, PER_PAGE);
    const held = new Set(await heldThePornDBScenes(host, got.scenes.map((s) => s.id.slice(THEPORNDB_PREFIX.length))));
    const kept = await keepThePornDBScenes(host, got.scenes.filter((s) => held.has(s.id.slice(THEPORNDB_PREFIX.length))), now);
    const more = got.scenes.length > 0 && page * PER_PAGE < got.count;
    return { ...run, refreshed: run.refreshed + kept.written.length, renamed: more ? { id, page: page + 1 } : undefined };
  }
  const [next, ...rest] = run.pending;
  if (next !== undefined) {
    if (run.stream === "scenes" || run.stream === "jav" || run.stream === "movies") {
      // From its own list: ThePornDB answers a JAV title or movie by id nowhere else.
      const scene = await thePornDBSceneIn(tpdb, run.stream, next);
      const kept = scene ? await keepThePornDBScenes(host, [scene], now) : { written: [] };
      return { ...run, pending: rest, refreshed: run.refreshed + kept.written.length };
    }
    const id = thePornDbId(next);
    const found = await tpdb.get<{ data?: TpdbPerformer }>(`/performers/${next}`);
    const name = found?.data?.name;
    const known = (await thePornDBNames(host, "performer", [id])).get(id);
    return { ...run, pending: rest, ...(name && name !== known ? { renamed: { id, page: 1 } } : {}) };
  }
  if (run.more && run.stream !== "wanted") {
    const got = await tpdb.changes(run.stream, run.from, run.page);
    const pending = run.stream !== "performers" ? await heldThePornDBScenes(host, got.ids) : [...(await thePornDBNames(host, "performer", got.ids.map(thePornDbId))).keys()].map((id) => id.slice(THEPORNDB_PREFIX.length));
    return { ...run, page: run.page + 1, more: got.more && got.ids.length > 0, pending };
  }
  if (run.stream === "wanted") {
    const [of, ...left] = run.wanted ?? [];
    if (!of) return null;
    const lists = thePornDBLists(tpdb, kvIds(host.kv));
    const number = await lists.numberOf(of.kind === "studio" ? "sites" : "performers", of.id);
    const filter = number === null ? null : of.kind === "studio" ? TPDB_QUERY.site(number) : TPDB_QUERY.performer(number);
    const got = filter === null ? { scenes: [] } : await lists.scenes({ ...filter, ...TPDB_QUERY.newestReleased }, 1, PER_PAGE, of.list);
    const kept = await keepThePornDBScenes(host, got.scenes, now);
    return { ...run, wanted: left, refreshed: run.refreshed + kept.written.length };
  }
  const kept = await listsKept(host);
  const streams = changeStreams(kept);
  // A list switched off during the run: on to the Performers.
  const at = streams.indexOf(run.stream);
  const after = at === -1 ? "performers" : streams[at + 1];
  if (run.stream !== "performers" && after) return { ...run, stream: after, page: 1, more: true, pending: [] };
  // Wanted histories are walked only while ThePornDB is the install's one source (`history.ts`).
  const wanted = (await thePornDBOnlyKey(host)) ? (await wantedHistories(host)).flatMap((of) => kept.map((list) => ({ ...of, list }))) : [];
  return wanted.length > 0 ? { ...run, stream: "wanted", more: false, pending: [], wanted } : null;
}

/** One step of the sync. */
export async function thePornDBSyncStep(host: Host, now: number): Promise<TaskStep> {
  const key = await syncKey(host);
  const state = await readThePornDBSync(host);
  if (!key) return { done: true, progress: "ThePornDB is not synced: nothing to sync, or no token, or its card is off." };
  let run: Run = state.run ?? {
    startedAt: now,
    from: new Date((state.syncedFrom ?? now - FIRST_LOOKBACK_MS) - OVERLAP_MS).toISOString(),
    stream: "scenes",
    page: 1,
    more: true,
    pending: [],
    refreshed: 0,
  };
  if (!state.run) await publishCard(host, "loading", state.lastFinished);
  const tpdb = thePornDBFor(host, key);
  let next: Run | null;
  try {
    next = await advance(host, tpdb, thePornDBSource(tpdb, kvIds(host.kv)), run, now);
  } catch (caught) {
    if (caught instanceof ThePornDBError && (caught.failure === "paced" || caught.failure === "cooling_down")) {
      await writeState(host, { ...state, run });
      const waiting = caught.failure === "cooling_down" ? "ThePornDB refused too many requests; waiting before asking again" : "waiting for ThePornDB's pace";
      return { done: false, progress: `Syncing ThePornDB: ${waiting}.`, continueInMs: Math.max(REQUEST_GAP_MS, caught.retryInMs) };
    }
    const why = caught instanceof ThePornDBError && caught.failure === "key_rejected" ? `ThePornDB rejected the API token; check it on ${THEPORNDB_KEY_PLACE}` : caught instanceof Error ? caught.message : String(caught);
    await writeState(host, { ...state, run, lastError: why });
    await publishCard(host, "error", state.lastFinished);
    return { done: true, failed: true, progress: `Syncing ThePornDB stopped: ${why}.` };
  }
  if (next) {
    run = next;
    await writeState(host, { ...state, run });
    return { done: false, progress: `Syncing ThePornDB: ${run.stream === "wanted" ? `newest Scenes of wanted histories, ${n(run.wanted?.length ?? 0)} to read` : `${STREAM_WORDS[run.stream]} changed, page ${n(Math.max(1, run.page - 1))}`}; ${count(run.refreshed, "Scene")} kept again.`, continueInMs: REQUEST_GAP_MS };
  }
  const finished: SyncState = { v: 1, syncedFrom: run.startedAt, lastFinished: now };
  await writeState(host, finished);
  await publishCard(host, "ok", now);
  return { done: true, progress: `Synced ThePornDB: ${count(run.refreshed, "Scene")} kept again.` };
}

async function thePornDBSyncWanted(host: Host, now: number) {
  if (!(await syncKey(host))) return null;
  const state = await readThePornDBSync(host);
  const due = state.run !== undefined || state.lastFinished === undefined || state.lastFinished + THEPORNDB_SYNC_PERIOD_MS <= now;
  return due ? FIRST : null;
}

/** ThePornDB's sync as a task of Background work: level 1, as the Catalogue's sync. */
export const thePornDBSyncTask: Task = {
  id: "theporndb-sync",
  name: "ThePornDB sync",
  periodMs: THEPORNDB_SYNC_PERIOD_MS,
  wanted: thePornDBSyncWanted,
  nextDueAt: async (host) => {
    const state = await readThePornDBSync(host);
    return state.lastFinished === undefined ? null : state.lastFinished + THEPORNDB_SYNC_PERIOD_MS;
  },
  step: (host, now) => thePornDBSyncStep(host, now).catch(stopped("Syncing ThePornDB")),
  runNow: async (host) => {
    if (!(await syncKey(host))) return false;
    const state = await readThePornDBSync(host);
    if (!state.run) await writeState(host, { ...state, lastFinished: undefined });
    return true;
  },
};

/**
 * The Status page's line on ThePornDB's sync, once the Catalogue holds a ThePornDB Scene: when it
 * last synced, or that it no longer syncs and why. Null when nothing is held. Two KV reads at most,
 * the token's presence and the settings; never Ether's items.
 */
export async function thePornDBSyncRow(host: Host, now: number): Promise<Row | null> {
  if (!(await holdsThePornDBScenes(host))) return null;
  const stays = "Its Scenes stay in the Catalogue as last synced.";
  if (!(await readThePornDBKey(host))) return row("theporndb", "ThePornDB", `Not synced: no ThePornDB API token is saved. ${stays} Save one on ${THEPORNDB_KEY_PLACE} to sync them again.`, "warning");
  if (!(await thePornDBOn(host))) return row("theporndb", "ThePornDB", `Not synced: ThePornDB is turned off on ${THEPORNDB_KEY_PLACE}. ${stays}`, "warning");
  const state = await readThePornDBSync(host);
  if (state.lastError) return row("theporndb", "ThePornDB", `The last sync stopped: ${state.lastError}. It is tried again within the hour.`, "warning");
  if (state.lastFinished === undefined) return row("theporndb", "ThePornDB", "The first sync runs within the hour; it syncs every hour", "muted");
  return row("theporndb", "ThePornDB", `Synced ${relative(state.lastFinished, now)}; it syncs every hour`);
}
