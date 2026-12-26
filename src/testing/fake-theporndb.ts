// An in-memory ThePornDB answering its REST API over the host's `fetch`, as it was measured from
// Ether on 2026-12-18 (ADR-0008): a Bearer token checked at `/auth/user`; lists of 25 a page at
// most (more is a 422) that stop at 10,000 results (a page past them is empty); `/changes/{type}`
// listing ids only, 100 a page; and Cloudflare's 429, with no Retry-After, once more than 25
// requests arrive within a minute. Shared by the tests; the shapes follow the recorded answers.
//
// The Scene list's filters (`site_id` with `site_operation`, `performer_id`, `orderBy`) are
// answered as ThePornDB answered them on 2026-12-18: an `orderBy` or `site_operation` outside its
// enums is a 422, a plain `site_id` is that site alone, `Site/Parent/Network` adds the sites under
// it, `former_created` is oldest created first, `recently_released` newest release date first, and
// `date` is compared by `date_operation` (=, >, >=, <, <=) (`theporndb/source.ts`, `TPDB_QUERY`).
// One item is found by its UUID or its number (`/scenes/<_id>`, as namer's `metadataapi.py` asks),
// in its own list only: a JAV title's UUID under `/scenes` is a 404, under `/jav` a 200 (2026-12-19).
// `/sites` gives 100 a page; `/changes` goes back two weeks and no further; and GraphQL answers `findScene`
// under aliases, with the token as `ApiKey` (2026-12-26).

import type { HostFetchRequest, HostFetchResponse } from "../host.ts";
import type { TpdbPerformer, TpdbScene, TpdbSite, TpdbTag } from "../theporndb/client.ts";

/** ThePornDB's `SearchOrderEnum` and `SearchSiteOperationEnum` (OpenAPI v3.25.19). */
const ORDERS = new Set(["duration_asc", "duration_desc", "former_created", "former_released", "former_updated", "most_relevant", "recently_created", "recently_released", "recently_updated"]);
/** `/performers`' own orders (measured 2026-12-23; by birth date it answers 422). */
const PERFORMER_ORDERS = new Set(["asc_name", "desc_name", "most_relevant", "recently_created", "recently_updated", "reverse_created", "reverse_updated"]);
const SITE_OPERATIONS = new Set(["Network", "Parent", "Site", "Site/Network", "Site/Parent", "Site/Parent/Network"]);
/** How `date` is compared (`date_operation`); without one, the day itself. */
const DATE_OPERATIONS: Record<string, (date: string, asked: string) => boolean> = {
  "=": (d, a) => d === a,
  ">": (d, a) => d > a,
  ">=": (d, a) => d >= a,
  "<": (d, a) => d < a,
  "<=": (d, a) => d <= a,
};

/** A Scene id the fake makes from a number: a UUID, as ThePornDB's are. */
export const tpdbUuid = (n: number, kind = 0): string => `00000000-0000-4000-8${kind.toString(16).padStart(3, "0")}-${n.toString(16).padStart(12, "0")}`;

/** A ThePornDB Scene dated `date`, last changed at `updatedMs`. */
export function tpdbScene(n: number, date: string, updatedMs = Date.UTC(2026, 11, 1)): TpdbScene {
  const at = new Date(updatedMs).toISOString().replace(/\.\d{3}Z$/, ".000000Z");
  return {
    id: tpdbUuid(n), _id: n, title: `Scene ${n}`, type: "Scene", description: null, date, duration: null,
    url: null, image: null, poster: null, created: at, last_updated: at, external_id: null, sku: null,
    site: null, performers: [], tags: [], hashes: [], directors: [],
  };
}

/** Every ThePornDB list stops at this many results. */
const RESULT_CAP = 10_000;
const MAX_PER_PAGE = 25;
const MAX_SITES_A_PAGE = 100;
const CHANGES_KEPT_MS = 14 * 86_400_000;
const BURST = 25;
const BURST_WINDOW_MS = 60_000;
const CHANGES_PER_PAGE = 100;

/** How many of these words a title has. */
const wordsIn = (title: string, words: string) => words.split(/\s+/).filter((w) => title.toLowerCase().split(/\s+/).includes(w)).length;

export class FakeThePornDB {
  static readonly TOKEN = "tpdb-token";
  static readonly USER = "Owner";

  scenes: TpdbScene[] = [];
  jav: TpdbScene[] = [];
  movies: TpdbScene[] = [];
  performers: TpdbPerformer[] = [];
  sites: TpdbSite[] = [];
  tags: TpdbTag[] = [];
  /** Every request answered or refused, in order, and when (the fake's clock). */
  readonly received: HostFetchRequest[] = [];
  readonly receivedAt: number[] = [];
  /** Requests refused with a 429. */
  tooMany = 0;
  /** Refuse every request with a 429, as Cloudflare does for a while after a burst. */
  refuseAll = false;
  /** Throw this, as Ether's `fetch` does when ThePornDB does not answer. */
  down: string | null = null;
  /** The status a request is refused with (a 500 for one search, say); null answers it as usual. */
  broken: ((url: URL) => number | null) | null = null;
  /** GraphQL answers an error for these Scenes, by UUID. */
  graphqlFailsOn = new Set<string>();
  /** GraphQL answers a 500 to a request for more Scenes than this. */
  graphqlMost = Infinity;
  /** GraphQL answers these Scenes, by UUID, as recorded. */
  graphqlSays = new Map<string, object>();
  /** How long ThePornDB takes to answer: a request whose `timeoutMs` is shorter throws, as Ether's `fetch` does. */
  slowMs = 0;
  /** `/scenes?q=` finds a Scene whose title has any one of the words, those with most of them first, rather than the words as typed. */
  anyWord = false;

  private readonly now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  async fetch(request: HostFetchRequest): Promise<HostFetchResponse> {
    if (this.down) throw new Error(this.down);
    const at = this.now();
    this.received.push(request);
    this.receivedAt.push(at);
    if (request.timeoutMs !== undefined && this.slowMs > request.timeoutMs) throw new Error("context deadline exceeded");
    const recent = this.receivedAt.filter((t) => t > at - BURST_WINDOW_MS).length;
    if (this.refuseAll || recent > BURST) {
      this.tooMany++;
      return { status: 429, headers: { "Content-Type": "text/html" }, body: "<html>Too Many Requests</html>" };
    }
    if (request.headers?.Authorization !== `Bearer ${FakeThePornDB.TOKEN}`) return answer(401, { message: "Unauthenticated." });

    const url = new URL(request.url);
    const q = url.searchParams;
    const path = url.pathname;
    const refusal = this.broken?.(url) ?? null;
    if (refusal !== null) return answer(refusal, { message: "Server Error" });
    if (url.host === "theporndb.net" && path === "/graphql") return this.graphql(request);
    if (path === "/auth/user") return answer(200, { data: { id: 1, name: FakeThePornDB.USER, roles: [], permissions: [] } });

    // Each list its own changes: a JAV title is in `/changes/jav`, not `/changes/scenes` (measured 2026-12-19).
    const changes = /^\/changes\/(scenes|jav|movies|performers)$/.exec(path);
    if (changes) {
      const from = Date.parse(q.get("from") ?? "");
      if (from < at - CHANGES_KEPT_MS) return answer(422, { message: "The from field must be a date after two weeks ago." });
      const all = this.list(changes[1]!) as { id: string; _id: number; last_updated?: string }[];
      const changed = all.filter((x) => !Number.isFinite(from) || Date.parse(x.last_updated ?? "") >= from);
      return answer(200, paged(changed.map((x) => ({ id: x._id, uuid: x.id })), Number(q.get("page") ?? 1), CHANGES_PER_PAGE));
    }

    const hash = /^\/(scenes|jav|movies)\/hash\/([^/]+)$/.exec(path);
    if (hash) {
      const found = (this.list(hash[1]!) as TpdbScene[]).filter((s) => s.hashes.some((h) => h.hash === hash[2]));
      return answer(200, { data: found });
    }

    const one = /^\/(scenes|jav|movies|performers|sites|tags)\/([^/]+)$/.exec(path);
    if (one) {
      const found = this.list(one[1]!).find((x) => String(x.id) === one[2] || ("uuid" in x && x.uuid === one[2]) || ("_id" in x && String(x._id) === one[2]));
      return found ? answer(200, { data: found }) : answer(404, { message: "Not found" });
    }

    const list = /^\/(scenes|jav|movies|performers|sites|tags)$/.exec(path);
    if (list) {
      const perPage = Number(q.get("per_page") ?? 15);
      const most = list[1] === "sites" ? MAX_SITES_A_PAGE : MAX_PER_PAGE;
      if (perPage > most) {
        const message = `The per page field must not be greater than ${most}.`;
        return answer(422, { message, errors: { per_page: [message] } });
      }
      const words = q.get("q")?.toLowerCase();
      const date = q.get("date");
      const site = q.get("site_id");
      const order = q.get("orderBy");
      if (order !== null && !(list[1] === "performers" ? PERFORMER_ORDERS : ORDERS).has(order)) return answer(422, { message: "The selected order by is invalid.", errors: { orderBy: ["The selected order by is invalid."] } });
      const operation = q.get("site_operation");
      if (operation !== null && !SITE_OPERATIONS.has(operation)) return answer(422, { message: "The selected site operation is invalid.", errors: { site_operation: ["The selected site operation is invalid."] } });
      // A plain site_id (or "Site") is that site alone; "Site/Parent/Network" adds the sites under it.
      const withChildren = operation === "Site/Parent/Network";
      const dateOperation = q.get("date_operation");
      if (dateOperation !== null && !DATE_OPERATIONS[dateOperation]) return answer(422, { message: "The selected date operation is invalid.", errors: { date_operation: ["The selected date operation is invalid."] } });
      const onDate = DATE_OPERATIONS[dateOperation ?? "="]!;
      const performer = q.get("performer_id");
      // A length is that length to the second, with no other way to compare it (measured 2026-12-26).
      const duration = q.get("duration");
      // `tags[<n>]=<name>` (a deepObject): Scenes of any of them, or of all with `tag_and` on. Only the numbers count.
      const tagNumbers = [...q.keys()].map((k) => /^tags\[(\d+)\]$/.exec(k)?.[1]).filter((n): n is string => n !== undefined);
      const allTags = q.get("tag_and") === "1" || q.get("tag_and") === "true";
      // `performer_genders[<word>]=1`: Scenes with a Performer of any of them, by the shared one's or the site's own (measured 2026-12-26).
      const genders = [...q.keys()].map((k) => /^performer_genders\[(.*)\]$/.exec(k)?.[1]).filter((g) => g !== undefined);
      if (genders.some((g) => g !== "Female" && g !== "Male")) return answer(422, { message: "validation.gender_keys", errors: { performer_genders: ["validation.gender_keys"] } });
      const all = this.list(list[1]!).filter((x) => {
        if (genders.length > 0 && "performers" in x && !(x as TpdbScene).performers.some((p) => genders.includes(p.parent?.extras?.gender ?? p.extra?.gender ?? ""))) return false;
        if (date && "date" in x && (x.date === null || !onDate(x.date, date))) return false;
        if (site && "site" in x) {
          const s = (x as TpdbScene).site;
          const ids = [s?.id, ...(withChildren ? [s?.parent_id, s?.network_id] : [])].map((n) => String(n ?? ""));
          if (!ids.includes(site)) return false;
        }
        if (duration && "duration" in x && String(x.duration) !== duration) return false;
        // The shared Performer's number (a Scene lists the site's own Performer, the shared one its `parent`).
        if (performer && "performers" in x && !(x as TpdbScene).performers.some((p) => String(p.parent?._id ?? p._id) === performer)) return false;
        if (tagNumbers.length > 0 && "tags" in x) {
          const has = (x as TpdbScene).tags.map((t) => String(t.id));
          if (!(allTags ? tagNumbers.every((n) => has.includes(n)) : tagNumbers.some((n) => has.includes(n)))) return false;
        }
        const names = "title" in x ? [x.title] : [(x as { name: string }).name, ...((x as { aliases?: string[] }).aliases ?? [])];
        // A product code asked of `/jav` is fuzzy (measured 2026-12-19: `SAVR-1242` answered 29 rows,
        // mostly the label's other titles): every title whose code starts with its first three letters.
        const fuzzy = list[1] === "jav" && words ? /^([a-z]{3})[a-z]{0,3}-?\d+$/.exec(words)?.[1] : undefined;
        if (fuzzy) return names.some((n) => n.toLowerCase().startsWith(fuzzy));
        if (words && this.anyWord && list[1] === "scenes") return wordsIn(names[0]!, words) > 0;
        return !words || names.some((n) => n.toLowerCase().includes(words));
      });
      if (words && this.anyWord && list[1] === "scenes") all.sort((a, b) => wordsIn((b as TpdbScene).title, words) - wordsIn((a as TpdbScene).title, words));
      if (order === "former_created") all.sort((a, b) => Date.parse((a as TpdbScene).created) - Date.parse((b as TpdbScene).created));
      // Newest release date first; a Scene with no date last.
      if (order === "recently_released") all.sort((a, b) => ((b as TpdbScene).date ?? "").localeCompare((a as TpdbScene).date ?? ""));
      // Longest first, one with no length last.
      if (order === "duration_desc") all.sort((a, b) => ((b as TpdbScene).duration ?? -1) - ((a as TpdbScene).duration ?? -1));
      if (order === "asc_name" || order === "desc_name") all.sort((a, b) => (order === "asc_name" ? 1 : -1) * (a as TpdbPerformer).name.localeCompare((b as TpdbPerformer).name));
      // The fake's Performers are in the order they were added.
      if (order === "recently_created" && list[1] === "performers") all.reverse();
      return answer(200, paged(all, Number(q.get("page") ?? 1), perPage, list[1] === "sites" ? Infinity : RESULT_CAP));
    }
    return answer(404, { message: "Not found" });
  }

  /** `{ s0: findScene(id: "…") { … } … }`: null for one it has not. */
  private graphql(request: HostFetchRequest): HostFetchResponse {
    if (request.headers?.ApiKey !== FakeThePornDB.TOKEN) return answer(200, { errors: [{ message: "Unauthenticated." }], data: null });
    const asked = [...(JSON.parse(String(request.body)) as { query: string }).query.matchAll(/(\w+): findScene\(id: "([^"]+)"\)/g)];
    if (asked.length > this.graphqlMost) return answer(500, { message: "Server Error" });
    const errors = asked.filter(([, , id]) => this.graphqlFailsOn.has(id!)).map(([, alias]) => ({ message: "Internal server error", path: [alias] }));
    const data = Object.fromEntries(asked.map(([, alias, id]) => [alias, this.graphqlFailsOn.has(id!) ? null : (this.graphqlSays.get(id!) ?? graphScene(this.scenes.find((s) => s.id === id)))]));
    return answer(200, { ...(errors.length > 0 ? { errors } : {}), data });
  }

  private list(kind: string): (TpdbScene | TpdbPerformer | TpdbSite | TpdbTag)[] {
    return { scenes: this.scenes, jav: this.jav, movies: this.movies, performers: this.performers, sites: this.sites, tags: this.tags }[kind] ?? [];
  }
}

const answer = (status: number, body: unknown): HostFetchResponse => ({ status, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const timeOf = (time: string) => time.replace(/(?:\.\d+)?Z$/, "+00:00");
const urlsOf = (...urls: (string | null | undefined)[]) => urls.flatMap((url) => (url ? [{ url }] : []));

/** A Scene as its GraphQL gives one: StashDB's words, never what its site is under, 0 for no length (measured 2026-12-26). */
function graphScene(s: TpdbScene | undefined) {
  if (!s) return null;
  return {
    id: s.id, title: s.title, date: s.date, duration: s.duration ?? 0, created: timeOf(s.created), updated: timeOf(s.last_updated), deleted: false,
    details: s.description, code: s.external_id, director: s.directors[0]?.name ?? null, urls: urlsOf(s.url), images: urlsOf(s.background?.full),
    fingerprints: s.hashes.map((h) => ({ hash: h.hash, algorithm: h.type, duration: h.duration ?? 0 })),
    studio: s.site && { id: s.site.uuid, name: s.site.name, urls: urlsOf(s.site.url), images: urlsOf(s.site.logo), parent: null },
    performers: s.performers.map((p) => {
      const shared: Partial<TpdbPerformer> & { id: string; name: string } = p.parent ?? p;
      const gender = (p.parent?.extras?.gender ?? p.extra?.gender)?.toUpperCase().replace(/[ -]/g, "_") ?? null;
      const links = Object.values((shared.extras?.links ?? {}) as Record<string, string>);
      return { as: p.name, performer: { id: shared.id, name: shared.name, disambiguation: shared.disambiguation ?? null, gender, birth_date: p.parent?.extras?.birthday ?? null, images: urlsOf(shared.image), urls: urlsOf(...links) } };
    }),
    tags: s.tags.map((t) => ({ id: t.uuid, name: t.name })),
  };
}

/** One page of a list as ThePornDB pages one (Laravel's `data`, `links`, `meta`), cut at 10,000 results. */
function paged<T>(all: T[], page: number, perPage: number, cap = RESULT_CAP) {
  const total = Math.min(all.length, cap);
  const start = (page - 1) * perPage;
  const data = all.slice(start, Math.min(start + perPage, total));
  return {
    data,
    links: {},
    meta: { current_page: page, from: data.length ? start + 1 : null, last_page: Math.max(1, Math.ceil(total / perPage)), per_page: perPage, to: data.length ? start + data.length : null, total },
  };
}
