// Several independent HTTP requests in as few host calls as Ether allows.
//
// Host calls are synchronous: `Promise.all` over `http.fetch` runs the requests one after another,
// each its own guest -> host round trip. `http.fetchMany` (Ether v0.3.18, ether#703) runs up to 64
// requests in parallel inside one call. Each request gets its own answer or its own error, in
// order, and an error is the one `http.fetch` throws.

import type { HostFetchManyResult, HostFetchRequest, HostFetchResponse, HttpService } from "./host.ts";

/** One request's outcome: the response (any status), or what `http.fetch` threw. */
export type Fetched = { response: HostFetchResponse; error?: undefined } | { response?: undefined; error: Error };

/** Ether's bounds on `http.fetchMany` (v0.3.18, `internal/plugins/host_fetch_many.go`). */
export const FETCH_MANY_MAX_REQUESTS = 64;
export const FETCH_MANY_CONCURRENCY = 8;
/** Fetches Ether runs at once per origin, across the server (`DefaultMaxFetchPerHost`). */
export const FETCH_PER_ORIGIN = 6;
/** `timeoutMs` as Ether clamps it per request: 30 s when unset, 60 s at most. */
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 60_000;
/**
 * The longest one `fetchMany` call is planned to take at worst. Ether ends the call after 2
 * minutes, failing every item, and a host call that times out costs the instance; so a batch is
 * cut where the slowest case (every request to its timeout, in waves of 6 per origin and 8 in
 * all) would pass this.
 */
const PLANNED_CALL_MS = 100_000;

/** A fault as `http.fetch` throws it: `__ETHER_FAULT__{code, message}`, with `code` on the error. */
export function faultError(fault: { code: string; message: string }): Error {
  return Object.assign(new Error(`__ETHER_FAULT__${JSON.stringify({ code: fault.code, message: fault.message })}`), { code: fault.code });
}

const asError = (caught: unknown): Error => (caught instanceof Error ? caught : new Error(String(caught)));

/** `scheme://host:port`, as Ether keys its per-origin cap; "" when unparseable. */
export function originOf(url: string): string {
  const m = /^\s*(https?):\/\/(?:[^@/?#]*@)?(\[[^\]]+\]|[^:/?#]+)(?::(\d+))?/i.exec(url);
  if (!m) return "";
  const scheme = m[1]!.toLowerCase();
  return `${scheme}://${m[2]!.toLowerCase().replace(/\.$/, "")}:${m[3] ?? (scheme === "https" ? "443" : "80")}`;
}

const timeoutOf = (r: HostFetchRequest) => Math.min(MAX_TIMEOUT_MS, r.timeoutMs && r.timeoutMs > 0 ? r.timeoutMs : DEFAULT_TIMEOUT_MS);

/** The requests split into `fetchMany` calls, in order: each within 64 and the planned worst time. */
export function batchesOf(requests: HostFetchRequest[]): HostFetchRequest[][] {
  const batches: HostFetchRequest[][] = [];
  let batch: HostFetchRequest[] = [];
  let perOrigin = new Map<string, number>();
  let busiest = 0;
  let slowest = 0;
  for (const request of requests) {
    const origin = originOf(request.url);
    const timeout = timeoutOf(request);
    if (batch.length > 0) {
      // The worst case with this request added: waves of 8 in all and of 6 per origin.
      const waves = Math.max(
        Math.ceil((batch.length + 1) / FETCH_MANY_CONCURRENCY),
        Math.ceil(Math.max(busiest, (perOrigin.get(origin) ?? 0) + 1) / FETCH_PER_ORIGIN),
      );
      if (batch.length >= FETCH_MANY_MAX_REQUESTS || waves * Math.max(slowest, timeout) > PLANNED_CALL_MS) {
        batches.push(batch);
        batch = [];
        perOrigin = new Map();
        busiest = 0;
        slowest = 0;
      }
    }
    batch.push(request);
    const n = (perOrigin.get(origin) ?? 0) + 1;
    perOrigin.set(origin, n);
    busiest = Math.max(busiest, n);
    slowest = Math.max(slowest, timeout);
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

async function one(http: HttpService, request: HostFetchRequest): Promise<Fetched> {
  try {
    return { response: await http.fetch(request) };
  } catch (caught) {
    return { error: asError(caught) };
  }
}

/**
 * Every request's outcome, in order, never throwing: one `http.fetchMany` call per batch of up to
 * 64. A single request is a plain `fetch`. Requests pass through as they are (headers, `timeoutMs`, body); Ether
 * caps each response at 10 MiB either way, and a `fetchMany` call at 10 MiB in all.
 */
export async function fetchAll(http: HttpService, requests: HostFetchRequest[]): Promise<Fetched[]> {
  const many = http.fetchMany;
  // One at a time when there is no `fetchMany` (a test host) or nothing to batch.
  if (requests.length < 2 || typeof many !== "function") {
    const out: Fetched[] = [];
    for (const request of requests) out.push(await one(http, request));
    return out;
  }
  const out: Fetched[] = [];
  for (const batch of batchesOf(requests)) {
    if (batch.length === 1) {
      out.push(await one(http, batch[0]!));
      continue;
    }
    let answers: HostFetchManyResult[] | null = null;
    let failed: Error | null = null;
    try {
      answers = await many.call(http, batch, { concurrency: FETCH_MANY_CONCURRENCY });
    } catch (caught) {
      // The whole call refused or timed out: every request in it failed with that error.
      failed = asError(caught);
    }
    batch.forEach((_, i) => {
      const answer = answers?.[i];
      if (failed || !answer) out.push({ error: failed ?? new Error("http.fetchMany gave no answer for this request") });
      else if (answer.error) out.push({ error: faultError(answer.error) });
      else out.push({ response: answer as HostFetchResponse });
    });
  }
  return out;
}

/** The items in groups of `size`, in order: what each request asks about. */
export const inGroups = <T>(items: T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/**
 * One question about each item, all to one site, `FETCH_PER_ORIGIN` at a time: more would wait
 * behind each other for Ether's slots, and many large answers would pass a `fetchMany` call's 10
 * MiB. `ask` must start its request before it awaits anything, on a client over `batchingFetch`.
 * After each group its answers go to `use`, one after another in order, so two may change one key.
 * The group a failure is in is finished, and it is the last: answers that failure, if any.
 */
export async function askTogether<T, R>(items: T[], ask: (item: T) => Promise<R>, use: (item: T, answer: R) => void | Promise<void>): Promise<{ failed?: { reason: unknown } }> {
  for (const group of inGroups(items, FETCH_PER_ORIGIN)) {
    const settled = await Promise.allSettled(group.map(ask));
    for (const [k, s] of settled.entries()) if (s.status === "fulfilled") await use(group[k]!, s.value);
    const failure = settled.find((s) => s.status === "rejected");
    if (failure) return { failed: { reason: failure.reason } };
  }
  return {};
}

/** What is asked about several a request: `size` of them, and `smaller` once such a request failed, as a large one may where a small one does not. */
export interface InGroups<T> {
  items: T[];
  size: number;
  smaller: number;
}

/** How one answer asks in groups, whatever it asks about. */
export interface Asking {
  /** The large requests failed: the others ask about fewer. */
  smaller?: true;
  /** Smaller ones were answered where the large failed: worth remembering. */
  smallerWorks?: true;
  /** The large ones are being tried: each is given no longer than leaves time for the smaller. */
  trying?: true;
}

/**
 * `askTogether` about each of these lists' items, several a request. When one fails, the items not answered are asked about
 * once more in `smaller` groups, and so is whatever else the same answer asks (`now`).
 */
export async function askInGroups<T, R>(lists: InGroups<T>[], now: Asking, ask: (group: T[]) => Promise<R>, use: (group: T[], answer: R) => void | Promise<void>): Promise<{ failed?: { reason: unknown } }> {
  const answered = new Set<T>();
  const inSize = (size: "size" | "smaller") =>
    askTogether(lists.flatMap((l) => inGroups(l.items.filter((i) => !answered.has(i)), l[size])), ask, async (group, answer) => {
      for (const item of group) answered.add(item);
      await use(group, answer);
    });
  if (now.smaller) return inSize("smaller");
  const isLarge = lists.some((l) => l.items.length > l.smaller);
  if (isLarge) now.trying = true;
  const first = await inSize("size").finally(() => delete now.trying);
  if (!first.failed) return first;
  now.smaller = true;
  const second = await inSize("smaller");
  if (isLarge && !second.failed) now.smallerWorks = true;
  return second;
}

/**
 * A `fetch` that gathers the requests made together and sends them as one `fetchAll`: those
 * started before the current job yields (the requests a `Promise.all` starts) go in one
 * `http.fetchMany` call. Each caller still gets its own response or error, as from `http.fetch`.
 */
export function batchingFetch(http: HttpService): (request: HostFetchRequest) => Promise<HostFetchResponse> {
  let waiting: { request: HostFetchRequest; resolve: (r: HostFetchResponse) => void; reject: (e: Error) => void }[] = [];
  const flush = async () => {
    const taken = waiting;
    waiting = [];
    const answers = await fetchAll(http, taken.map((w) => w.request)).catch((caught) => taken.map((): Fetched => ({ error: asError(caught) })));
    taken.forEach((w, i) => {
      const a = answers[i]!;
      if (a.error) w.reject(a.error);
      else w.resolve(a.response);
    });
  };
  return (request) =>
    new Promise<HostFetchResponse>((resolve, reject) => {
      if (waiting.length === 0) void Promise.resolve().then(flush);
      waiting.push({ request, resolve, reject });
    });
}

/** A request that goes with the next one sent (`takingAlong`). */
export interface TakenAlong {
  /** The HTTP whose next call takes it along. */
  http: HttpService;
  /** The `fetch` it is given to: a second request goes at once. */
  fetch: HttpService["fetch"];
  /** Resolves once it is given. */
  given: Promise<void>;
  /** Sends it alone when nothing took it. */
  send(): Promise<void>;
}

/** One request to one site that waits for the next call to another, and goes in the same `http.fetchMany`: their two waits are then one. */
export function takingAlong(http: HttpService): TakenAlong {
  let waiting: { request: HostFetchRequest; settle: (answer: Fetched) => void } | null = null;
  let isGiven = () => {};
  let first = true;
  const given = new Promise<void>((resolve) => (isGiven = resolve));
  const together = async (requests: HostFetchRequest[]): Promise<Fetched[]> => {
    const along = waiting;
    waiting = null;
    if (!along) return fetchAll(http, requests);
    const answers = await fetchAll(http, [...requests, along.request]);
    along.settle(answers.pop()!);
    return answers;
  };
  const response = (answer: Fetched): HostFetchResponse => {
    if (answer.error) throw answer.error;
    return answer.response;
  };
  return {
    given,
    http: {
      ...http,
      fetch: async (request) => (waiting ? response((await together([request]))[0]!) : http.fetch(request)),
      fetchMany: async (requests, options) => {
        if (!waiting) return http.fetchMany(requests, options);
        return (await together(requests)).map((a) => a.response ?? { error: { code: (a.error as { code?: string }).code ?? "fetch_failed", message: a.error!.message } }) as HostFetchManyResult[];
      },
    },
    // The one after it goes by itself: the calls to go with may be over.
    fetch: (request) => {
      if (!first) return http.fetch(request);
      first = false;
      return new Promise((resolve, reject) => {
        waiting = { request, settle: (answer) => (answer.error ? reject(answer.error) : resolve(answer.response)) };
        isGiven();
      });
    },
    send: async () => {
      if (waiting) await together([]);
    },
  };
}
