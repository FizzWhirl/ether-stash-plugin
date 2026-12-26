// A narrow ThePornDB client: its REST API (`api.theporndb.net`), paced, for the ThePornDB
// Catalogue source. ThePornDB's GraphQL endpoint is not stash-box's schema, so the StashDB client
// cannot be pointed at it (ADR-0008); it is asked for one thing, many Scenes by id in one request
// (`graphql`, `scenes-by-id.ts`), at the same pace.
//
// What ThePornDB does, measured from Ether on 2026-12-18 (v0.4.1, the Owner's token; ADR-0008):
//
// - **Auth** is `Authorization: Bearer <token>`; `/auth/user` names the token's account. Ether
//   gets through Cloudflare with a User-Agent of its own (`curl`'s got a 403).
// - **Paging:** 25 a page at most (26 is a 422), and every list stops at 10,000 results (page 401
//   of 25 is empty). One `date` stays far under that (3,860 Scenes on 2026-12-01), so lists are
//   walked a day at a time.
// - **Rate:** about 25 requests in a burst, then Cloudflare's 429 with no `Retry-After`; one every
//   3 s (20 a minute) never met one.
//
// So every request is paced, at most one each `REQUEST_GAP_MS` from the whole pool, and a 429
// starts a cooldown (60 s, doubling to an hour, until a request succeeds). Both live in one KV
// value (`PACE_KEY`), since Ether runs up to four instances of the plugin over one storage and a
// request lands on any of them. KV has no compare-and-set, so two instances reading the value at
// the same moment can both take one slot: a pair at most per slot, far under the burst.
//
// Someone waiting on the answer (an Owner's picker, a Viewer's list or search, `getNow`) takes the pool's
// next turn at once, the turns after it moving a gap later: an Owner's up to four turns ahead, a
// Viewer's up to two (`VIEWER_AHEAD_MS`), so the pace over a minute stays within the burst. A
// Viewer's request with a `deadline` takes a later turn and waits for it (`pause`, a spin: no
// timers, no host call that waits) when it comes in time.
//
// Otherwise the client never waits: a request whose turn has not come throws a
// `ThePornDBError` ("paced" or "cooling_down") saying how long to wait, and a job comes back then
// (`continueInMs`), and one that had its turn comes back at the next (`untilNextTurn`).

import type { HostFetchRequest, HttpService, KvService } from "../host.ts";
import { encodeComponent } from "../qs.ts";
import { LEAST_FETCH_MS, pause } from "../lookups/wait.ts";

export const THEPORNDB_API = "https://api.theporndb.net";
/** Its GraphQL, which takes the token as `ApiKey` (measured 2026-12-26). */
export const THEPORNDB_GRAPHQL = "https://theporndb.net/graphql";
/** Names the plugin to ThePornDB, as the measured requests did. */
export const USER_AGENT = "Ether plugin (adult-scenes)";
/** ThePornDB serves no more a page. */
export const PER_PAGE = 25;
/** Every ThePornDB list stops here. */
export const RESULT_CAP = 10_000;
/** The last page of 25 within the cap. */
export const LAST_PAGE = RESULT_CAP / PER_PAGE;
/** One request every 3 s from the whole pool: 20 a minute, which never met a 429. */
export const REQUEST_GAP_MS = 3_000;
export const FIRST_COOLDOWN_MS = 60_000;
export const LONGEST_COOLDOWN_MS = 60 * 60_000;
/** How far ahead an Owner's request (`getNow`, `check`) may push the pool's turns: four requests' gaps. */
export const MOST_BORROWED_MS = 4 * REQUEST_GAP_MS;
/**
 * How far ahead a Viewer's request (`getNow` with `aheadMs`) may push them: two gaps, so with the
 * pool's own one every 3 s no minute holds more than 23 requests, under the burst of about 25.
 */
export const VIEWER_AHEAD_MS = 2 * REQUEST_GAP_MS;
/** The pace and cooldown every instance reads. */
export const PACE_KEY = "theporndb/pace";
/** The Viewer's request now waiting on the pace, if any (`takeTurn`): one at a time, so waits never fill the pool's lanes. */
export const VIEWER_WAIT_KEY = "theporndb/viewer-wait";
/** When the pace last refused a request (ms): another than the one that has the turn is waiting (`untilNextTurn`). */
export const REFUSED_KEY = "theporndb/pace-refused";
/** What a task leaves the others: after its turn while the pace refuses them, and after its step. More than a call of the job takes to start. */
const YIELD_MS = 1_000;
/** Ids `/changes/{type}` lists a page. */
export const CHANGES_PER_PAGE = 100;

/** A Scene, JAV title or movie as ThePornDB lists one (the fields the plugin reads). */
export interface TpdbScene {
  /** A UUID. */
  id: string;
  _id: number;
  title: string;
  /** "Scene", "JAV" or "Movie". */
  type: string;
  description: string | null;
  /** YYYY-MM-DD. */
  date: string | null;
  /** Seconds. */
  duration: number | null;
  url: string | null;
  image: string | null;
  poster: string | null;
  /** ThePornDB's landscape picture of it, at its sizes (`full`, `large`, …). */
  background?: { full?: string | null; large?: string | null; medium?: string | null; small?: string | null } | null;
  created: string;
  last_updated: string;
  external_id: string | null;
  sku: string | null;
  site: TpdbSite | null;
  performers: TpdbScenePerformer[];
  tags: TpdbTag[];
  hashes: { hash: string; type: string; duration?: number | null }[];
  directors: { id: number; name: string }[];
}

/** A site (a Studio); `network` and `parent` are sites too. */
export interface TpdbSite {
  uuid: string;
  id: number;
  parent_id: number | null;
  network_id: number | null;
  name: string;
  short_name?: string | null;
  url: string | null;
  logo?: string | null;
  network?: TpdbSite | null;
  parent?: TpdbSite | null;
}

export interface TpdbTag {
  id: number;
  uuid: string;
  name: string;
}

/** A Performer as a Scene lists them: the site's own Performer, `parent` the shared one. */
export interface TpdbScenePerformer {
  id: string;
  _id: number;
  name: string;
  image?: string | null;
  /**
   * The site's own record of them, which is all there is of one without a `parent` (2026-12-26). Its
   * gender is read then (`performerGender`), its `birthday` never: unlike a shared Performer's it has no
   * `birthday_type` to say it is not exact (ThePornDB's `PerformerExtraDataObject`), a wrong one would
   * leave a Scene out by Youngest and Oldest age where an unknown one is not judged, and with the name
   * it would pair them with a StashDB Performer (`performer-pairs.ts`).
   */
  extra?: { gender?: string | null; birthday?: string | null } | null;
  parent?: TpdbPerformer | null;
}

export interface TpdbPerformer {
  id: string;
  _id: number;
  name: string;
  disambiguation: string | null;
  aliases?: string[];
  image?: string | null;
  last_updated?: string;
  /**
   * Measured 2026-12-19 on `/scenes?q=` and `/scenes/<uuid>` (a Scene's `performers[].parent`
   * carries them too): `birthday` `YYYY-MM-DD`; `birthday_type` null in every sample (a value is
   * taken to mean the birthday is not exact); `links` a map from a site's label to one address
   * (`{"IAFD": "https://www.iafd.com/…", "StashDB": "https://stashdb.org/performers/<uuid>"}`), an
   * empty list when there are none.
   */
  extras?: { gender?: string | null; birthday?: string | null; birthday_type?: string | null; links?: Record<string, string> | unknown[] | null };
}

/** One page of a list, and whether to ask for the next. */
export interface TpdbPage<T> {
  items: T[];
  /** A later page within the list and the cap. */
  more: boolean;
  /** The list holds more than ThePornDB lists (10,000): the rest cannot be asked for. */
  capped: boolean;
}

export type ThePornDBFailure = "key_rejected" | "unreachable" | "bad_response" | "paced" | "cooling_down";

export class ThePornDBError extends Error {
  readonly failure: ThePornDBFailure;
  readonly status: number | undefined;
  /** For "paced" and "cooling_down": how long until a request may go. */
  readonly retryInMs: number;
  /** For the same two: the client took a turn of the pace before this refusal (a step of several requests). */
  hadTurn = false;
  constructor(failure: ThePornDBFailure, message: string, status?: number, retryInMs = 0) {
    super(message);
    this.name = "ThePornDBError";
    this.failure = failure;
    this.status = status;
    this.retryInMs = retryInMs;
  }
}

export interface ThePornDBOptions {
  fetch: HttpService["fetch"];
  /** The install's storage, where the pool's pace and cooldown are kept. */
  kv: KvService;
  apiKey: string;
  now?: () => number;
  /** Waits this long (default `pause`). */
  wait?: (ms: number) => void;
}

export interface ThePornDB {
  /** Test: the token's account, or `key_rejected`. `aheadMs`: how far ahead of the pool's turns it may go, as `getNow`'s. */
  check(aheadMs?: number): Promise<{ name: string }>;
  /** One page of the Scenes, JAV titles or movies dated `date` (YYYY-MM-DD). */
  scenesOn(kind: "scenes" | "jav" | "movies", date: string, page: number): Promise<TpdbPage<TpdbScene>>;
  /** One page of the ids (UUIDs) of the Scenes, JAV titles, movies or Performers changed since `from` (RFC 3339). */
  changes(type: "scenes" | "jav" | "movies" | "performers", from: string, page: number): Promise<{ ids: string[]; more: boolean; capped: boolean }>;
  /** One paced GET of a path (`/scenes/<id>`), its JSON answer whole; null for a 404. */
  get<T>(path: string, query?: Record<string, string | number>): Promise<T | null>;
  /**
   * As `get`, for someone waiting on the answer (an Owner's settings picker, a Viewer's list or search): it
   * goes at once, unless ThePornDB is cooling down, by taking the pool's next turn, so the requests
   * after it wait a gap longer and the pace over a minute stays the same. `paced` only when the
   * turns are already `aheadMs` ahead (default `MOST_BORROWED_MS`), and with a `deadline` only when
   * the next turn comes too late for it (one in time is taken and waited for); `timeoutMs` bounds
   * the request (Ether's `http.fetch`), past which it is `unreachable`.
   */
  getNow<T>(path: string, query?: Record<string, string | number>, waiting?: Waiting): Promise<T | null>;
  /** One paced GraphQL query, its answer whole: a field ThePornDB fails on is null, with an error naming its alias. `waiting`: at once, as `getNow`. */
  graphql<T>(query: string, waiting?: Waiting): Promise<GraphQLAnswer<T>>;
}

export interface GraphQLAnswer<T> {
  data?: Record<string, T | null> | null;
  errors?: { message?: string; path?: (string | number)[] }[];
}

/** How a request someone waits on may go (`getNow`). */
export interface Waiting {
  /** How far ahead of the pool's turns it may go. */
  aheadMs?: number;
  /** How long Ether's fetch may take. */
  timeoutMs?: number;
  /**
   * When the answer is needed by: a turn further ahead than `aheadMs` is waited for (taken first,
   * so no other request has it) while `LEAST_FETCH_MS` is left after it, and the fetch is given the
   * time left, or `timeoutMs` if shorter. Past that, `paced`.
   */
  deadline?: number;
}

interface Pace {
  v: 1;
  /** When the next request may go. */
  next: number;
  /** A cooldown after a 429 runs until then. */
  until: number;
  /** The cooldown the last 429 started; 0 once a request succeeds. */
  cooldownMs: number;
  /** Who took the last turn, read back to find two requests that took the same one. */
  by?: string;
}

const NO_PACE: Pace = { v: 1, next: 0, until: 0, cooldownMs: 0 };

/** A token naming one request's write, read back to tell it from another's (KV has no compare-and-set). */
const token = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

const coolingDown = (ms: number) => new ThePornDBError("cooling_down", "ThePornDB refused too many requests; waiting before asking again", 429, ms);
const paced = (ms: number, why = "ThePornDB's pace: the next request is not due yet") => new ThePornDBError("paced", why, undefined, ms);

async function readPace(kv: KvService): Promise<Pace> {
  try {
    const raw = await kv.get(PACE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<Pace>) : null;
    if (parsed?.v !== 1) return NO_PACE;
    return { v: 1, next: Number(parsed.next) || 0, until: Number(parsed.until) || 0, cooldownMs: Number(parsed.cooldownMs) || 0, ...(typeof parsed.by === "string" ? { by: parsed.by } : {}) };
  } catch {
    return NO_PACE;
  }
}

/**
 * How long a step that asked ThePornDB something waits before its next: until the turn after its own,
 * which its request booked as it began. A whole gap from the step's end would leave a turn in four
 * unused (about 15 requests a minute, not 20, over 161 steps on live, 2026-12-25). While the pace refuses
 * others (`REFUSED_KEY`) it comes `YIELD_MS` after the turn: they come back as it starts, and at the same
 * moment the task in hand would take every one (`work/chooser.ts`, rule 4). Never sooner than `YIELD_MS`
 * from now: with steps longer than a gap the turn is always there, and a task always ready leaves
 * those of a lower level no step at all.
 */
export async function untilNextTurn(kv: KvService): Promise<number> {
  const [{ next, until }, refused] = await Promise.all([readPace(kv), Promise.resolve(kv.get(REFUSED_KEY)).catch(() => null)]);
  const at = Date.now();
  const contested = at - (Number(refused) || 0) < 2 * REQUEST_GAP_MS;
  return Math.max(YIELD_MS, Math.max(next, until) - at + (contested ? YIELD_MS : 0));
}

const writePace = (kv: KvService, pace: Pace) => kv.put(PACE_KEY, JSON.stringify(pace));

const ONE_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function createThePornDB(options: ThePornDBOptions): ThePornDB {
  const now = options.now ?? Date.now;
  const wait = options.wait ?? ((ms: number) => pause.until(now() + ms));
  const { kv } = options;
  /** Whether this client took a turn of the pace already. */
  let hadTurn = false;

  /**
   * Takes the pool's next turn, or throws how long until there is one. `borrow`: takes it now if
   * the turns are no further ahead (`getNow`); `deadline`: a later turn is taken and waited for, if
   * it comes `LEAST_FETCH_MS` before then and no other Viewer's request is waiting
   * (`VIEWER_WAIT_KEY`). KV has no compare-and-set: each turn taken is read back, and when another
   * request wrote the same turn after it, this one is `paced`. Two requests can still share a turn
   * when each reads its own write back before the other writes (a few milliseconds apart).
   */
  async function takeTurn(borrow = 0, deadline?: number): Promise<void> {
    const pace = await readPace(kv);
    const at = now();
    if (pace.until > at) throw coolingDown(pace.until - at);
    const ahead = pace.next - at;
    const delay = ahead - borrow;
    if (delay > 0 && (deadline === undefined || at + delay > deadline - LEAST_FETCH_MS)) throw paced(ahead);
    const me = token();
    if (delay > 0 && !(await markWaiting(me, at + delay))) throw paced(ahead, "Another Viewer's request is waiting for ThePornDB's pace");
    const next = (delay > 0 ? pace.next : Math.max(pace.next, at)) + REQUEST_GAP_MS;
    await writePace(kv, { ...pace, next, by: me });
    const back = await readPace(kv);
    if (back.by !== me && back.next === next) {
      if (delay > 0) await unmarkWaiting(me);
      throw paced(REQUEST_GAP_MS, "Another request took the same turn of ThePornDB's pace");
    }
    if (delay <= 0) return;
    wait(delay);
    await unmarkWaiting(me);
    // A cooldown another instance started meanwhile holds this request too.
    const after = await readPace(kv);
    if (after.until > now()) throw coolingDown(after.until - now());
  }

  /** Marks this request as the one Viewer's request waiting on the pace; false when another is. */
  async function markWaiting(me: string, until: number): Promise<boolean> {
    const held = await readWaiter();
    if (held && held.until > now()) return false;
    await kv.put(VIEWER_WAIT_KEY, JSON.stringify({ by: me, until }));
    return (await readWaiter())?.by === me;
  }

  async function unmarkWaiting(me: string): Promise<void> {
    if ((await readWaiter())?.by === me) await Promise.resolve(kv.delete(VIEWER_WAIT_KEY)).catch(() => undefined);
  }

  async function readWaiter(): Promise<{ by: string; until: number } | null> {
    try {
      const raw = await kv.get(VIEWER_WAIT_KEY);
      const parsed = raw ? (JSON.parse(raw) as { by?: unknown; until?: unknown }) : null;
      return parsed && typeof parsed.by === "string" ? { by: parsed.by, until: Number(parsed.until) || 0 } : null;
    } catch {
      return null;
    }
  }

  async function startCooldown(): Promise<never> {
    const pace = await readPace(kv);
    const at = now();
    // Another instance may have started this cooldown already: it is not doubled again.
    if (pace.until > at) throw coolingDown(pace.until - at);
    const cooldownMs = pace.cooldownMs > 0 ? Math.min(pace.cooldownMs * 2, LONGEST_COOLDOWN_MS) : FIRST_COOLDOWN_MS;
    await writePace(kv, { ...pace, until: at + cooldownMs, cooldownMs });
    throw coolingDown(cooldownMs);
  }

  function call<T>(path: string, query: Record<string, string | number> = {}, borrow = 0, waiting: Waiting = {}): Promise<T | null> {
    const search = Object.entries(query).map(([k, v]) => `${encodeComponent(k)}=${encodeComponent(String(v))}`).join("&");
    return ask({ method: "GET", url: `${THEPORNDB_API}${path}${search ? `?${search}` : ""}` }, borrow, waiting);
  }

  async function ask<T>(request: Pick<HostFetchRequest, "method" | "url" | "headers" | "body">, borrow: number, waiting: Waiting = {}): Promise<T | null> {
    try {
      await takeTurn(borrow, waiting.deadline);
    } catch (caught) {
      if (caught instanceof ThePornDBError) {
        caught.hadTurn = hadTurn;
        if (caught.failure === "paced") await Promise.resolve(kv.put(REFUSED_KEY, String(now()))).catch(() => undefined);
      }
      throw caught;
    }
    hadTurn = true;
    const left = waiting.deadline !== undefined ? Math.max(1, waiting.deadline - now()) : undefined;
    const timeoutMs = left !== undefined && waiting.timeoutMs !== undefined ? Math.min(left, waiting.timeoutMs) : (left ?? waiting.timeoutMs);
    let response;
    try {
      response = await options.fetch({
        ...request,
        headers: { Accept: "application/json", Authorization: `Bearer ${options.apiKey}`, "User-Agent": USER_AGENT, ...request.headers },
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      });
    } catch (caught) {
      throw new ThePornDBError("unreachable", `ThePornDB unreachable: ${caught instanceof Error ? caught.message : String(caught)}`);
    }
    const { status } = response;
    if (status === 429) return startCooldown();
    if (status === 401) throw new ThePornDBError("key_rejected", "ThePornDB rejected the API token", status);
    if (status === 404) return null;
    if (status === 403 || status >= 500) throw new ThePornDBError("unreachable", `ThePornDB answered HTTP ${status}`, status);
    if (status !== 200) throw new ThePornDBError("bad_response", `ThePornDB answered HTTP ${status}`, status);
    let parsed: T;
    try {
      parsed = JSON.parse(response.body) as T;
    } catch {
      throw new ThePornDBError("bad_response", "ThePornDB answered with a body that is not JSON", status);
    }
    const pace = await readPace(kv);
    if (pace.cooldownMs > 0) await writePace(kv, { ...pace, cooldownMs: 0 });
    return parsed;
  }

  /**
   * A list's page, with Laravel's `meta` read for whether to go on. `/changes` takes no page size
   * (it serves 100); the other lists are asked for 25, their most.
   */
  async function listPage<T>(path: string, query: Record<string, string | number>, page: number, perPage: number): Promise<TpdbPage<T>> {
    const size: Record<string, number> = perPage === PER_PAGE ? { per_page: perPage } : {};
    const answer = await call<{ data?: T[]; meta?: { last_page?: number; total?: number } }>(path, { ...query, page, ...size });
    if (!answer || !Array.isArray(answer.data)) throw new ThePornDBError("bad_response", `ThePornDB answered ${path} without a list`);
    const lastPage = Math.min(Number(answer.meta?.last_page) || page, Math.floor(RESULT_CAP / perPage));
    return { items: answer.data, more: page < lastPage && answer.data.length > 0, capped: Number(answer.meta?.total) >= RESULT_CAP };
  }

  return {
    async check(aheadMs = 0) {
      const answer = await call<{ data?: { name?: unknown } }>("/auth/user", {}, aheadMs);
      const name = answer?.data?.name;
      if (typeof name !== "string") throw new ThePornDBError("bad_response", "ThePornDB answered /auth/user without an account");
      return { name };
    },

    async scenesOn(kind, date, page) {
      if (!ONE_DAY.test(date)) throw new Error(`ThePornDB lists are walked a day at a time, not by "${date}"`);
      if (page > LAST_PAGE) return { items: [], more: false, capped: true };
      return listPage<TpdbScene>(`/${kind}`, { date }, page, PER_PAGE);
    },

    async changes(type, from, page) {
      const answer = await listPage<{ uuid?: unknown }>(`/changes/${type}`, { from }, page, CHANGES_PER_PAGE);
      return { ids: answer.items.map((x) => x.uuid).filter((id): id is string => typeof id === "string"), more: answer.more, capped: answer.capped };
    },

    get: (path, query) => call(path, query),
    getNow: (path, query, waiting = {}) => call(path, query, waiting.aheadMs ?? MOST_BORROWED_MS, waiting),
    async graphql<T>(query: string, waiting?: Waiting) {
      const request = { method: "POST", url: THEPORNDB_GRAPHQL, headers: { ApiKey: options.apiKey, "Content-Type": "application/json" }, body: JSON.stringify({ query }) };
      const answer = await ask<GraphQLAnswer<T>>(request, waiting ? (waiting.aheadMs ?? MOST_BORROWED_MS) : 0, waiting);
      if (!answer) throw new ThePornDBError("unreachable", "ThePornDB has no GraphQL where it was", 404);
      return answer;
    },
  };
}
