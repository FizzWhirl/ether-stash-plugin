// Prewarming: preparing new Scenes from Viewers' favourite Performers and Studios before anyone
// presses Play, so the Play answers at once from stored Releases.
//
// "Prepared" means exactly what a Play's preparation leaves (`prepare.ts`): the Hint provider asked,
// the results Ether saved searched (packs too, as Play looks in them), every NZB to be kept checked on
// Usenet, torrents checked against the debrid cache, the ranked Releases stored and the Scene marked
// Available. Nothing is downloaded or started ahead: Ether only checks the debrid cache and never
// leaves a torrent downloading for a plugin. **No language-model questions**: the prepare machinery
// runs on a host without `ai`, so the pack tie-breaker is never asked (a Play may still ask later).
// **No indexer is asked** (`SearchState.savedOnly`): Ether answers Background work's searches from the
// results it saved, so a Scene with nothing found is not one searched, and a Play searches it at once.
//
// **Queue** (`prewarm-queue.ts`): the catalogue job queues new Scenes as it syncs them.
// **A task of Background work** (`queue-tasks.ts`, `work/job.ts`): wanted when any Scene waits or a
// retry is due (`preparedAheadWanted`); first of all while a Scene a Viewer opened waits.
// **Retries**: a Scene that finishes with nothing to play yet (its releases often reach the indexers
// days after StashDB adds it) is tried again 12 h, 24 h and 72 h after its first try, then dropped
// (`PREWARM_RETRY_AFTER_MS`). New Scenes go before due retries; both count toward the day's limit.
// A retry skips the search when the Scene has Releases by then (a Play found them).
//
// **One Scene at a time, one slow step per call.** Each call drives `prepareCall()` once for the Scene
// in hand, with the request a Play's job would get (`{item}`); `prepareCall()` already takes at most
// one slow step per call (a wave of searches, a pack listing, a round of Usenet checks) and keeps
// its run in `pack-runs/<scene id>`, which a Play of the same Scene meanwhile replaces with its own.
// Calls are spaced (`PREWARM_STEP_MS`, and `PREWARM_SCENE_GAP_MS` between Scenes), and while any
// Play's preparation is going the task waits (`PREWARM_YIELD_MS`): Ether's 20
// Usenet checks a minute and the indexers' NZB downloads are the owner's, shared with every Play. Each wait is time Background
// work gives its other tasks.
// **A Scene a Viewer opened** goes ahead of the Scene in hand, which is set aside (`aside`) and
// taken up again where it was once the opened one is done.

import { playsNow, startsAtOnce } from "./readiness.ts";
import { asJobHost } from "../catalogue/job.ts";
import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import { n } from "../numbers.ts";
import { keepScene, readFilters } from "../catalogue/filters.ts";
import { sceneToItem } from "../catalogue/item.ts";
import { readTrending } from "../catalogue/trending.ts";
import type { StashDB } from "../stashdb/client.ts";
import { catalogueSources } from "../catalogue/sources.ts";
import type { Host } from "../host.ts";
import { PackRunStore } from "./prepare.ts";
import { prepareCall } from "./prepare.ts";
import { checkLength } from "./length-check.ts";
import { clipBytes, endJobRun } from "../job-reply.ts";
import {
  dayIsFull,
  dueRetries,
  emptyPrewarmState,
  ITEM_PREFIX,
  PREWARM_DONE_MAX,
  PREWARM_RETRIES_MAX,
  PREWARM_RETRY_AFTER_MS,
  PREWARM_PER_DAY,
  preparesAhead,
  readPrewarmState,
  readQueue,
  readQueued,
  STATE_KEY,
  queueItemsForPrewarm,
  utcDay,
  waiting,
  type PreparedCurrent,
  type PrewarmState,
} from "./prewarm-queue.ts";
import { fromHint, NOTHING_FOUND_TTL_MS } from "./resolve.ts";
import { ReleaseStore } from "./store.ts";
import { ASKED_PREFIX, askedScenes } from "./asked.ts";
import { LocalFileStore } from "../local/store.ts";

/** Between two calls for the same Scene: longer than a Play's job waits (`PACK_CONTINUE_MS`). */
export const PREWARM_STEP_MS = 3000;
/** Between one Scene and the next. */
export const PREWARM_SCENE_GAP_MS = 15_000;
/** While a Play's preparation is going, ask again after this long. */
export const PREWARM_YIELD_MS = 20_000;
/** A Scene not finished after this long is given up on (its Releases are found at Play). */
export const PREWARM_SCENE_MAX_MS = 15 * 60 * 1000;
/** At most this many other Scenes' runs are read to see whether a Play is being prepared. */
const PLAY_RUNS_READ = 8;

/** What one call answers Ether with (`runActionJob`). */
export interface PrewarmStep {
  done: boolean;
  progress: string;
  continueInMs?: number;
}

/**
 * Whether there is work: "opened" while a Scene a Viewer opened or played waits (searched whatever
 * the day's limit), "waiting" while a new Scene waits or a retry is due and today's limit leaves
 * room, else null. Queues the day's trending Scenes first.
 */
export async function preparedAheadWanted(host: Host, now = Date.now(), stashdb?: StashDB): Promise<"opened" | "waiting" | null> {
  const on = await preparesAhead(host);
  if (on) await queueTrending(host, now, stashdb).catch(() => 0);
  const state = await readPrewarmState(host.kv);
  if (!on) await dropUnasked(host, state);
  // A Viewer opened or played a Scene with a Local file (`asked.ts`).
  if (state.current?.asked || (await askedScenes(host)).length > 0) return "opened";
  if (!on) return null;
  const queue = await readQueue(host.kv);
  if (waiting(queue, state).length === 0 && dueRetries(state, now).length === 0) return null;
  if (dayIsFull(state, now)) return null;
  return "waiting";
}

/**
 * Preparing ahead was switched off part-way through a Scene no Viewer opened: it is let go, still
 * queued for when it is switched on, and its run with it, which others would take for a Play's.
 */
async function dropUnasked(host: Host, state: PrewarmState): Promise<void> {
  const dropped = [state.current, state.aside].filter((s) => s !== undefined && !s.asked) as PreparedCurrent[];
  if (dropped.length === 0) return;
  if (!state.current?.asked) delete state.current;
  delete state.aside;
  const runs = new PackRunStore(host);
  for (const { id } of dropped) if ((await runs.get(id))?.savedOnly) await runs.delete(id);
  await host.kv.put(STATE_KEY, JSON.stringify(state));
}

/** The top of StashDB's trending list queued for prewarming once a UTC day: the Trending Group's head. */
export const TRENDING_PREWARM = 10;
export const TRENDING_DAY_KEY = "prewarm/trending-day";

/**
 * Once a UTC day, queue the first `TRENDING_PREWARM` trending Scenes that are not ready yet
 * (2026-11-23). A job cannot list Groups (Ether refuses `kinds.browse` there), so their items come
 * from StashDB, as the catalogue writes them; the other Groups are queued as StashFlow lists them
 * (`queueItemsForPrewarm`, `graphql.ts`). Answers how many were queued.
 */
export async function queueTrending(host: Host, now: number, stashdb?: StashDB): Promise<number> {
  const day = utcDay(now);
  if ((await host.kv.get(TRENDING_DAY_KEY)) === day) return 0;
  const { ids } = await readTrending(host.kv);
  if (ids.length === 0) return 0;
  const key = stashdb ? null : await readApiKey(host);
  const db = stashdb ?? (key ? stashdbFor(host, key) : null);
  if (!db) return 0;
  await host.kv.put(TRENDING_DAY_KEY, day);
  const store = new ReleaseStore(host);
  const locals = new LocalFileStore(host.kv);
  const filters = await readFilters(host);
  const [queue, state] = await Promise.all([readQueue(host.kv), readPrewarmState(host.kv)]);
  const known = new Set([...queue.ids, ...state.done, ...(state.retries ?? []).map((r) => r.id)]);
  const items = [];
  for (const id of ids.filter((i) => !known.has(i)).slice(0, TRENDING_PREWARM * 2)) {
    if (items.length >= TRENDING_PREWARM) break;
    // Only a Scene with a tier-1 Release is not prepared ahead (play-tiers decision 16).
    if ((await store.get(id))?.releases.some(startsAtOnce)) continue;
    // Its Local file plays; its Releases are searched when a Viewer opens it (`asked.ts`).
    if ((await locals.forScene(id).catch(() => [])).length > 0) continue;
    const scene = await catalogueSources({ stashdb: db }).scene(id).catch(() => null);
    if (!scene || scene.deleted || !keepScene(scene, filters)) continue;
    items.push(sceneToItem(scene, false, filters));
  }
  return queueItemsForPrewarm(host.kv, items, now, TRENDING_PREWARM);
}

/** The host the prepare machinery gets: a job's (no browse) and without the language model. */
function withoutModel(host: Host): Host {
  const job = Object.create(asJobHost(host)) as Host;
  Object.defineProperty(job, "ai", { value: undefined });
  return job;
}

/** Whether a Play's preparation is going for a Scene other than those in `except`. */
export async function playBeingPrepared(host: Host, except: readonly string[], now: number): Promise<boolean> {
  const runs = new PackRunStore(host);
  const ids = (await host.kv.list("pack-runs/")).map((k) => k.slice("pack-runs/".length)).filter((id) => !except.includes(id));
  for (const id of ids.slice(0, PLAY_RUNS_READ)) if (await runs.active(id, now)) return true;
  return false;
}

/** "11 h", "40 min": how long until `at`. */
function until(at: number, now: number): string {
  const ms = Math.max(0, at - now);
  return ms >= 60 * 60 * 1000 ? `${Math.ceil(ms / (60 * 60 * 1000))} h` : `${Math.max(1, Math.ceil(ms / 60_000))} min`;
}

const describe = (s: PrewarmState, left: number, now: number) => {
  const retries = s.retries ?? [];
  const due = retries.filter((r) => r.dueAt <= now).length;
  const later = retries.filter((r) => r.dueAt > now);
  const next = later.length > 0 ? Math.min(...later.map((r) => r.dueAt)) : 0;
  const retrying = [
    ...(due > 0 ? [`${n(due)} to retry now`] : []),
    ...(later.length > 0 ? [`${n(later.length)} to retry later (next in ${until(next, now)})`] : []),
  ];
  return `Prepared ${n(s.prewarmed)} ${s.prewarmed === 1 ? "Scene" : "Scenes"} ahead from favourites and Groups (${n(s.nothing)} with nothing to play yet, ${n(s.skipped)} skipped); ${[`${n(left)} waiting`, ...retrying].join(", ")}.`;
};

/** The job's name in the add-on's log. */
const LOG_NAME = "Prepared ahead";

/** The Owner's sentence at the end of a run: how many Scenes were prepared ahead so far, and how many wait. */
const sentenceOf = (s: PrewarmState, left: number) => `Prepared ${n(s.prewarmed)} new ${s.prewarmed === 1 ? "Scene" : "Scenes"} ahead; ${n(left)} waiting.`;

/** Keep at most `PREWARM_RETRIES_MAX` retries, dropping the oldest first tries; their items go too. */
async function boundRetries(kv: Host["kv"], state: PrewarmState): Promise<void> {
  const retries = state.retries ?? [];
  if (retries.length <= PREWARM_RETRIES_MAX) return;
  const sorted = [...retries].sort((a, b) => a.firstAt - b.firstAt);
  const dropped = sorted.slice(0, retries.length - PREWARM_RETRIES_MAX);
  const gone = new Set(dropped.map((r) => r.id));
  state.retries = retries.filter((r) => !gone.has(r.id));
  for (const r of dropped) await kv.delete(ITEM_PREFIX + r.id);
}

/**
 * One step of Prepared ahead. New (never tried) Scenes go first, then retries that are due. `now`
 * is the call's time; `clock` times the call itself (handed to `prepareCall()`, which starts a slow
 * step only early in a call).
 */
export async function prewarmStep(given: Host, now = Date.now(), clock: () => number = Date.now): Promise<PrewarmStep> {
  const host = withoutModel(given);
  const kv = host.kv;
  const state = await readPrewarmState(kv).catch(() => emptyPrewarmState());
  // Switched off: only Scenes a Viewer opened are worked on (`preparesAhead`).
  const on = await preparesAhead(given);
  if (!on) await dropUnasked(host, state);
  const left = on ? waiting(await readQueue(kv), state) : [];
  const due = on ? dueRetries(state, now).map((r) => r.id).filter((id) => !left.includes(id)) : [];
  const retryOf = (id: string) => (state.retries ?? []).find((r) => r.id === id);
  let inHand = state.current && (state.current.asked || left.includes(state.current.id) || retryOf(state.current.id)) ? state.current.id : undefined;
  // Scenes a Viewer opened or played go first (`asked.ts`): someone is looking at them now. A Scene
  // in hand that no Viewer opened is set aside, its run kept, and taken up again after.
  const asked = inHand === undefined || !state.current?.asked ? (await askedScenes(host))[0] : undefined;
  if (asked) {
    if (inHand !== undefined && state.current) {
      state.aside = { ...state.current, asideAt: now };
      inHand = undefined;
    }
    await kv.put(ITEM_PREFIX + asked.item.id, JSON.stringify({ queuedAt: asked.askedAt, item: asked.item }));
  }
  /**
   * The state saved, and the opened Scene's mark taken with it: a call that answers before this
   * (a Play being prepared) leaves both as they were, so the next call takes the Scene again.
   */
  const save = async () => {
    await kv.put(STATE_KEY, JSON.stringify(state));
    if (asked) await kv.delete(ASKED_PREFIX + asked.item.id);
  };
  const id = inHand ?? asked?.item.id ?? left[0] ?? due[0];
  /** A Viewer asked for this Scene's Releases: no day's limit, no Local-file skip, no retries. */
  const isAsked = asked !== undefined || (inHand !== undefined && state.current?.asked === true);
  const reply = (r: PrewarmStep): PrewarmStep => ({ ...r, progress: clipBytes(r.progress) });
  /** The run's last answer: the Owner's sentence, and the detail as the run's one log line. */
  const end = (sentence: string, detail: string): PrewarmStep => endJobRun(given, LOG_NAME, sentence, detail);
  if (id === undefined) {
    if (state.current) {
      delete state.current;
      await kv.put(STATE_KEY, JSON.stringify(state));
    }
    return end(sentenceOf(state, 0), describe(state, 0, now));
  }
  /** Scenes still to try in this run after the one in hand: new ones and due retries. */
  const rest = () => left.filter((x) => x !== id).length + due.filter((x) => x !== id).length;
  const retry = retryOf(id);
  const retryNumber = !isAsked && retry && !left.includes(id) ? retry.retried + 1 : undefined;
  // A new Scene or retry would pass today's limit: the rest wait for tomorrow (its want is gone too).
  if (!isAsked && inHand !== id && dayIsFull(state, now)) {
    return end(`${sentenceOf(state, left.length)} Today's limit of ${PREWARM_PER_DAY} is reached.`, `${describe(state, left.length, now)} Today's limit of ${PREWARM_PER_DAY} Scenes is reached; the rest wait for tomorrow.`);
  }
  if (await playBeingPrepared(host, [id, ...(state.aside ? [state.aside.id] : [])], now)) {
    return reply({ done: false, progress: `${describe(state, left.length, now)} Waiting while a Play is prepared.`, continueInMs: PREWARM_YIELD_MS });
  }

  /**
   * Finish with this Scene and save. Counts are per Scene: a retry's outcome replaces the "nothing"
   * its first try counted. A first try with nothing schedules the retries and keeps the item.
   */
  const finish = async (outcome: "prewarmed" | "nothing" | "skipped", said: string): Promise<PrewarmStep> => {
    const firstAt = state.current?.id === id ? state.current.startedAt : now;
    delete state.current;
    // The Scene set aside for an opened one is taken up again where it was; its time aside does
    // not count towards giving up on it.
    if (state.aside && state.aside.id !== id) {
      const { asideAt, ...aside } = state.aside;
      state.current = { ...aside, startedAt: aside.startedAt + Math.max(0, now - (asideAt ?? now)) };
    }
    delete state.aside;
    let again: number | undefined;
    if (isAsked && outcome === "nothing") {
      const lately = Object.entries(state.askedNothing ?? {}).filter(([, at]) => now - at < NOTHING_FOUND_TTL_MS);
      state.askedNothing = { ...Object.fromEntries(lately), [id]: now };
    }
    if (retryNumber === undefined) {
      state[outcome]++;
      state.done = [...state.done.filter((d) => d !== id), id].slice(-PREWARM_DONE_MAX);
      if (outcome === "nothing" && !isAsked) again = firstAt + PREWARM_RETRY_AFTER_MS[0]!;
      if (again !== undefined) {
        state.retries = [...(state.retries ?? []).filter((r) => r.id !== id), { id, firstAt, retried: 0, dueAt: again }];
        await boundRetries(kv, state);
      }
    } else {
      const entry = retry!;
      if (outcome !== "nothing") {
        state.nothing = Math.max(0, state.nothing - 1);
        state[outcome]++;
      }
      const after = PREWARM_RETRY_AFTER_MS[retryNumber];
      if (outcome === "nothing" && after !== undefined) {
        again = entry.firstAt + after;
        state.retries = (state.retries ?? []).map((r) => (r.id === id ? { ...r, retried: retryNumber, dueAt: again! } : r));
      } else {
        state.retries = (state.retries ?? []).filter((r) => r.id !== id);
      }
    }
    if (again === undefined) await kv.delete(ITEM_PREFIX + id);
    await save();
    const after = again !== undefined ? ` Will try again in ${until(again, now)}.` : retryNumber !== undefined && outcome === "nothing" ? " No more retries." : "";
    const others = rest();
    const waits = left.filter((x) => x !== id).length;
    const progress = `${describe(state, waits, now)} ${said}${after}`;
    return others > 0 ? reply({ done: false, progress, continueInMs: PREWARM_SCENE_GAP_MS }) : end(sentenceOf(state, waits), progress);
  };

  const queued = await readQueued(kv, id);
  if (!queued) return finish("skipped", "A queued Scene was no longer stored.");
  const item = queued.item;
  const title = `“${item.title}”${retryNumber !== undefined ? ` (retry ${retryNumber})` : ""}`;
  const onRetry = retryNumber !== undefined ? ` on retry ${retryNumber}` : "";
  const store = new ReleaseStore(host);
  const runs = new PackRunStore(host);

  if (inHand !== id) {
    // The ahead-of-time search leaves a Scene with a Local file alone: its file plays, and its
    // Releases are searched when a Viewer opens it (local library ticket 11).
    if (!isAsked && (await new LocalFileStore(kv).forScene(id).catch(() => [])).length > 0) return finish("skipped", `${title} has a Local file.`);
    // A new Scene or retry: anything already known about it, then the Hint provider (as a Play asks it first).
    const record = await store.get(id);
    // Only a tier-1 Release skips it (play-tiers decision 16): a Scene holding only never-checked
    // NZBs or torrents nobody holds is prepared, and its job's checks may make it Available.
    if (record && record.releases.some(startsAtOnce)) {
      return finish("skipped", retryNumber !== undefined ? `${title} has Releases now (a Play found them).` : `${title} already has Releases.`);
    }
    // A retry searches again whatever the record says: its first try's search was hours ago. Only a
    // search counts (`searchedAt`), not the feed's new Release (play-tiers decision 29).
    if (retryNumber === undefined && record?.searchedAt !== undefined && now - record.searchedAt < NOTHING_FOUND_TTL_MS) return finish("skipped", `${title} was searched lately.`);
    state.current = { id, startedAt: now, ...(retryNumber !== undefined ? { retry: retryNumber } : {}), ...(isAsked ? { asked: true } : {}) };
    const day = utcDay(now);
    if (!isAsked) state.today = { day, started: (state.today?.day === day ? state.today.started : 0) + 1 };
    await save();
    // A quick call (about 0.1 s); the search below is the call's one slow step.
    if (!(await runs.get(id))) {
      const hinted = await fromHint(host, item, record, now, false).catch(() => null);
      if (hinted) return finish("prewarmed", `${title}: the Hint provider's torrent is held by a debrid service${onRetry}.`);
    }
  }
  if (now - state.current!.startedAt > PREWARM_SCENE_MAX_MS) {
    await runs.delete(id);
    return finish("skipped", `Gave up on ${title} after ${PREWARM_SCENE_MAX_MS / 60_000} minutes.`);
  }

  const step = await prepareCall(host, { item }, now, clock, true);
  if (!step.done) {
    return reply({ done: false, progress: `${describe(state, left.length, now)} ${title}: ${step.progress}`, continueInMs: Math.max(PREWARM_STEP_MS, step.continueInMs ?? 0) });
  }
  // The first ready torrent's running time, read from the file (`length-check.ts`).
  const length = await checkLength(host, item);
  const wrongLength = length.verdict === "wrong" ? ` Its first torrent ran ${Math.round((length.seconds ?? 0) / 60)} min, not the Scene's: put aside.` : "";
  const record = await store.get(id);
  const ready = (record?.releases ?? []).some(playsNow);
  return finish(ready ? "prewarmed" : "nothing", `${title}: ${step.detail ?? step.progress}${wrongLength}${ready ? onRetry : ""}`);
}
