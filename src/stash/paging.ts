// Pages of Scenes from Ether that stay within the plugin's 30 s call limit on a library of a
// million Scenes (plan §7, "Large lists"; decided 2026-11-21).
//
// **What Ether makes cheap and what it does not** (`pluginitems/browse.go`, v0.3.17, measured on
// the live 886,527-Scene library through a 105 GB write-ahead log):
//
// - A browse with **no facets** reads its total from Ether's tally (instant) and its page from
//   the sort's index: cheap at any depth.
// - A browse **by field values** fetches every matching row twice, once for its exact total and
//   once to sort the page: the Tag Big Tits (182,457 Scenes) took 30–35 s for each. Cost grows
//   with the matches, about 0.16 ms a Scene warm and far more cold.
// - A **keyset cursor** is a seek in the sort's index, whatever it points at.
// - A browse gives its total only when it is free (no facets, or a count Ether holds) unless it
//   asks `total: "exact"` (ether#682). So every browse here says what it needs: `"exact"` where the count is reported
//   (`exactCount`, a list Ether answers, the library's size), `"none"` where only items matter.
//
// So a list Ether would answer slowly is **walked**: pages of the whole library, newest first (or
// as sorted), with no facets, the filter applied here to each item's fields. A list is walked
// when the Scene counts (`counts.ts`) put it above `WALK_FROM` Scenes and at least
// `WALK_MIN_SHARE` of the Scenes walked; smaller lists, and the unfiltered library, go to Ether
// with its exact total. A walk's count is an estimate from the counts' shares (`walkCount`, "Counts"
// below), exact once the walk reaches the end.
//
// **Seeking.** Ether's cursors are its keyset in base64 JSON (`browseCursor`, v0.3.17). The
// plugin writes one itself to start a walk at a date (a year's Scenes, newest first, without
// walking the years after it), to put undated Scenes last when sorting oldest first and Scenes of
// unknown length last when sorting shortest first (Ether sorts both as 0), and to start a random
// page at places of the library (`places.ts`). If Ether ever refuses such a cursor,
// the plugin stops writing them and pages as Ether does.

import { ITEM_SHAPE } from "../catalogue/item.ts";
import { readState } from "../catalogue/state.ts";
import { KIND } from "../catalogue/kind.ts";
import type { BrowseTotal, EtherBrowseQuery, Host, KindBrowseQuery, KindItemInput, KindPage } from "../host.ts";
import { forEther, matcher, valuesSent } from "./browse-match.ts";
import { instanceMemory } from "../instance-memory.ts";
import { agesCounted, asksAge, countsKnowAge, rangesAsExclusions, writeAges } from "./age-query.ts";
import { COUNTED_FIELDS, LENGTH_MAX, LENGTH_STEP, LOOK_FIELDS, parseSpan, readCounts, readPlaces, type LibraryPlaces, type SceneCounts } from "./counts.ts";
import { fnv1a } from "../local/store.ts";
import { LOCAL_FILE_FIELD } from "../local/file-marks.ts";
import { asksOfHidden, hidingStamp } from "../local/hidden.ts";
import { inTime, ListTooLong } from "./criteria.ts";
import { exactKey, knownCount, rememberCount, saveExact, viewerScope } from "./exact.ts";
import { fieldSortColumn, parseFieldSort } from "./field-sort.ts";
import { readPlace } from "./places.ts";
import { placesWithin, stretchesOf } from "./stretches.ts";
import { forget, keep, recall, type Mode, type Position, type Remembered } from "./positions.ts";

type Item = KindItemInput & { unavailable?: unknown };

/** The most Scenes one page may hold; Stash's `per_page: -1` ("all") is capped here too. */
export const MAX_PER_PAGE = 1000;

/**
 * Ether's bound on facet values in one browse, across `facets`, `allFacets` and `excludeFacets`
 * (`MaxBrowseFacetValues`, `pluginitems/limits.go`, v0.3.17); past it the browse fails.
 */
export const MAX_FACET_VALUES = 256;

/** Ether's largest browse page (`MaxBrowseLimit`, `pluginitems/limits.go`). */
export const MAX_BROWSE = 1000;

/** A list estimated above this many Scenes is walked rather than browsed by its facets. */
export const WALK_FROM = 20_000;

/** …and only when at least this share of the Scenes walked matches (else a page walks too far). */
export const WALK_MIN_SHARE = 0.02;

/** A Performer's Scenes, at most, as far as choosing how to ask (the most in StashDB is about 3,000). */
const PERFORMER_SCENES = 3000;

// ---------------------------------------------------------------------------------------------
// Ether's cursors

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Base64url without padding (Go's `RawURLEncoding`) of an ASCII string; QuickJS may lack `btoa`. */
export function base64url(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i += 3) {
    const a = s.charCodeAt(i);
    const b = i + 1 < s.length ? s.charCodeAt(i + 1) : NaN;
    const c = i + 2 < s.length ? s.charCodeAt(i + 2) : NaN;
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | (Number.isNaN(b) ? 0 : b >> 4)];
    if (!Number.isNaN(b)) out += B64[((b & 15) << 2) | (Number.isNaN(c) ? 0 : c >> 6)];
    if (!Number.isNaN(c)) out += B64[c & 63];
  }
  return out;
}

/**
 * An Ether cursor that starts a `released` browse at a date: descending, the Scenes released at
 * or before `value`; ascending, those at or after it. `after` breaks ties by item ref: " " keeps
 * every Scene of that date, "~" none of them. `column` is Ether's own name for the sort's column
 * (`normalizeSortField`): `idx` for a browse sorted by `index`, a Scene's length; `added_at` (in seconds) by `added`.
 */
export function seekCursor(desc: boolean, value: number, after = " ", column: "released" | "idx" | "added_at" = "released"): string {
  return base64url(JSON.stringify({ s: column, ...(desc ? { d: true } : {}), iv: value, r: after }));
}

/**
 * What an instance has learned of Ether's cursors: whether Ether takes the plugin's own (false
 * after it refused one, then never again), and its item refs before the Scene id
 * (`pk:<plugin>:<kind>:`), read from a cursor Ether wrote.
 */
const cursors = instanceMemory(() => ({ seeking: true, refPrefix: null as string | null }));

const refusedCursor = (caught: unknown) => /cursor/i.test(caught instanceof Error ? caught.message : String(caught));

// ---------------------------------------------------------------------------------------------
// Matching facets here, as Ether does: `browse-match.ts`

const RANGE = /^(-?\d+)\.\.(-?\d+)$/;

/** `etherOnly` of a query as the counts know it (`agesCounted`). */
const uncounted = (q: KindBrowseQuery): boolean =>
  Boolean(q.query || q.excludeQuery || Object.keys(q.empty ?? {}).length > 0 || (q.anyOf ?? []).some((g) => g.length > 0));

/**
 * Whether only Ether can answer a query: a text search, text to leave out, a field asked empty or
 * set, or an any-of across fields. Such a list is never walked here or estimated from the counts.
 * An age asked of the Performers' numbers is not one: what is beside it is estimated
 * (`agesCounted`), and `matcher` reads the numbers.
 */
export const etherOnly = (q: KindBrowseQuery): boolean => uncounted(agesCounted(q));


// ---------------------------------------------------------------------------------------------
// Estimates and counts
//
// **Counts match what paging returns** (decided 2026-11-22, plan §7 "Counts"): StashFlow pages
// by `count`, so a count too high gives empty pages and one too low stops early. The tally only
// *routes* a list (Ether or walk); the count reported is:
//
// - **Ether's exact total** for a list Ether answers (estimated at most `WALK_FROM`) and for the
//   library itself (a browse with no facets reads Ether's own tally, so it is never walked).
// - For a **walked** list, an estimate from the tally's *shares* (its sample, unscaled) times the
//   Scenes they stand for: the library (Ether's total) for Tags, Studios, networks, years and
//   Available; for the looks and ages only the Scenes written with item shape 4 so far
//   (`Library.shaped`) while a rewrite runs. Values asked together are taken as independent;
//   an excluded value takes away its overlap (Ether's exact count when that is cheap); "not
//   Available" is the library less Ether's exact count of Available Scenes.
// - Once a walk reaches the list's end, what it listed; a page past the end is empty and says so.
//   An end far below the estimate (`END_CHECK_BELOW`) is Ether's count of the list instead.
//
// **A Rule changes the library without a word to the plugin** (live 2026-12-01: an Owner Rule left
// 167,427 of 993,703 Scenes; for its first minute an instance still held 993,703, and a date list
// walked then kept 16,120 as its count, which came back when the Rule was removed and Ether's total
// was 993,703 again). So the library is held per Viewer, and before a list's count is kept as
// exact (a walk's end far below its estimate, or a page Ether finished), and when a remembered
// page's Scenes are no longer all there, Ether's total is asked again (`libraryHolds`): if it is
// not the stamp's, the list is forgotten under that stamp and answered afresh under the library
// as it is (`LibraryChanged`). In the minute after a Rule change a list may still count the old
// size while it is walked; an end it meets far below that size is not kept under the old stamp.

/** The Scenes the tally's shares stand for. */
export interface Library {
  /** Scenes in the library: Ether's total for a browse with no facets. */
  scenes: number;
  /** Scenes that carry the look fields (`LOOK_FIELDS`): all, except while a rewrite to shape 4 runs. */
  shaped: number;
  /**
   * What an exact count holds for (`exact.ts`): Ether's library size and the catalogue job's last
   * finished run. Absent for a library given by a caller (tests): counts are then not remembered.
   */
  stamp?: string;
}

const LIBRARY_TTL_MS = 60_000;
/** A library as an instance holds it for a Viewer, and since when. */
type HeldLibrary = { at: number; value: Library };
/** The held libraries of this request's instance (`libraryOf`), per Viewer (Ether's total is what that Viewer's Rules leave). */
const heldLibraries = instanceMemory(() => new Map<string, HeldLibrary>());

/**
 * The library for these counts: Ether's total (cheap: its own tally), and how many Scenes have
 * the look fields (from the catalogue job's state). Remembered per instance and Viewer for a
 * minute: keyed by the `kinds` service, which is the same object for every request an instance
 * answers (the host object is new each request, `etherHost`), so a search does not pay a browse
 * and a state read for it on every page (2026-11-22, test/search-cost.test.ts). Per Viewer,
 * because Ether's total is what the Viewer's Rules leave (`appendVisibilityForViewer`,
 * internal/pluginitems/visibility.go). Nothing tells a plugin a Rule changed: a page that shows
 * the library is not the one held drops it at once (`LibraryChanged`).
 */
export async function libraryOf(host: Host, counts: SceneCounts | null | undefined): Promise<Library> {
  const viewer = viewerScope(host);
  const held = heldLibraries(host).get(viewer);
  if (held && Date.now() - held.at < LIBRARY_TTL_MS) return held.value;
  let scenes = counts?.scenes ?? 0;
  try {
    // "exact": with no facets Ether reads it from its tally (free), and from v0.3.18 (ether#682)
    // an unasked total may be left out.
    const page = await browser(host)({ sort: "released:desc", limit: 1, total: "exact" });
    if (typeof page.total === "number") scenes = page.total;
  } catch {
    // Ether unreachable: the tally's own size.
  }
  let shaped = scenes;
  let finished = "?";
  try {
    const state = await readState(host);
    finished = state.lastFinished ?? "";
    if ((state.itemShape ?? 0) >= ITEM_SHAPE) shaped = scenes;
    // A rewrite to shape 4 under way: the Scenes it has written so far have the looks.
    else if (state.run && state.run.shape >= ITEM_SHAPE) shaped = Math.min(scenes, state.run.counts.upserted);
    // A catalogue written with an older shape, and no rewrite: none has them.
    else if (state.itemShape !== undefined || state.run) shaped = 0;
  } catch {
    // Unknown: as if every Scene had them.
  }
  const value = { scenes, shaped, stamp: `${scenes}|${finished}` };
  heldLibraries(host).set(viewer, { at: Date.now(), value });
  return value;
}

/**
 * Whether Ether's total for the Viewer is still `lib`'s: one browse, as `libraryOf` asks it (its
 * own tally with no Rule; with one, a count Ether keeps for a minute). Asked only before a list's
 * count is kept as exact, or when a remembered page lost Scenes.
 */
async function libraryHolds(host: Host, lib: Library): Promise<boolean> {
  try {
    const page = await browser(host)({ sort: "released:desc", limit: 1, total: "exact" });
    return page.total === undefined || page.total === lib.scenes;
  } catch {
    return true;
  }
}

/** Forgets the Viewer's held library: the next `libraryOf` asks Ether again. */
function dropLibrary(host: Host) {
  heldLibraries(host).delete(viewerScope(host));
}

/** A library as the counts alone tell it (tests, and callers without a host). */
const countsLibrary = (counts: SceneCounts): Library => ({ scenes: counts.scenes, shaped: counts.scenes });

/**
 * Scenes with one value: the counts themselves when a whole walk was counted, else the sample's
 * share times the Scenes it stands for (the library, or for a look only the Scenes with looks).
 */
export function valueEstimate(counts: SceneCounts, lib: Library, field: string, value: string): number {
  const look = LOOK_FIELDS.has(field);
  if (counts.coverage >= 1 && (!look || lib.shaped >= lib.scenes)) return counts.of(field, value);
  return Math.round(counts.share(field, value) * (look ? lib.shaped : lib.scenes));
}

/**
 * Ether's exact count of a query's facets, remembered while the library is unchanged, per viewer,
 * across answers and instances (`exact.ts`). Asked only of a query estimated at most `WALK_FROM`
 * (Ether counts only its matches, but a host call is synchronous: they add up). Null when Ether
 * fails.
 */
export async function exactCount(host: Host, q: KindBrowseQuery): Promise<number | null> {
  const key = countKey(q, asksOfHidden(q) ? await hidingStamp(host.kv) : "");
  const stamp = (await libraryOf(host, null)).stamp;
  if (stamp) {
    const known = await knownCount(host, stamp, key);
    if (known.n !== undefined) return known.n;
  }
  try {
    const page = await browser(host)({
      ...(q.facets ? { facets: q.facets } : {}),
      ...(q.allFacets ? { allFacets: q.allFacets } : {}),
      ...(q.excludeFacets ? { excludeFacets: q.excludeFacets } : {}),
      ...(q.anyGroups ? { anyGroups: q.anyGroups } : {}),
      ...(q.anyOf ? { anyOf: q.anyOf } : {}),
      ...(q.empty ? { empty: q.empty } : {}),
      ...(q.excludeQuery ? { excludeQuery: q.excludeQuery } : {}),
      // The ages asked travel on the query and are written out for Ether on the way (`forEther`).
      ...(q.ages ? { ages: q.ages } : {}),
      limit: 1,
      // The count is the point: from v0.3.18 (ether#682) Ether leaves out a total not asked for.
      total: "exact",
    });
    const n = page.total ?? page.items.length;
    if (stamp) await rememberCount(host, stamp, key, n);
    return n;
  } catch {
    return null;
  }
}

/**
 * Scenes with a featured Performer of one of the ages `any` and none of the ages `none`, from the
 * tally's spans of ages (`counts.ts`, "Age ranges"). Exact for a Scene with one or two ages (97%
 * of the live library); one with more is taken to have an age of `any` when one lies between its
 * youngest and oldest, and its middle ages are not checked against `none`. Null when the tally
 * has no spans (counted before them).
 */
export function agesCount(counts: SceneCounts, lib: Library, any: string[], none: string[] = []): number | null {
  const spans = counts.keys("agespan");
  if (spans.length === 0) return null;
  const want = new Set(any.map(Number));
  const wanted = [...want];
  const not = new Set(none.map(Number));
  let n = 0;
  for (const key of spans) {
    const span = parseSpan(key);
    if (!span) continue;
    const [lo, hi] = span;
    if (not.has(lo) || not.has(hi)) continue;
    if (!want.has(lo) && !want.has(hi) && !wanted.some((a) => a > lo && a < hi)) continue;
    n += valueEstimate(counts, lib, "agespan", key);
  }
  return n;
}

/**
 * The key a count of `q` is remembered by (under the library's stamp): its facets, and what is
 * hidden when `q` names the hidden items (ticket 27's stamp, which a list's remembered pages are
 * checked against too). A count taken while other items were hidden is then never read again.
 */
function countKey(q: KindBrowseQuery, hiding: string): string {
  return hiding && asksOfHidden(q) ? `${exactKey(q)}|${hiding}` : exactKey(q);
}

/** The Scenes the Viewer's lists show with no filter: Ether's total (its own tally) less the hidden ones, few and counted by their mark. */
export async function visibleScenes(host: Host): Promise<number> {
  const all = await browser(host)({ sort: "released:desc", limit: 1, total: "exact" });
  const hidden = (await hidingStamp(host.kv)) ? await exactCount(host, { facets: { [LOCAL_FILE_FIELD]: ["no"] } }) : 0;
  return Math.max(0, (all.total ?? all.items.length) - (hidden ?? 0));
}

/** A remembered count of a query (`exact.ts`): `n` exact, else `guess` from before the library changed. */
export async function rememberedCount(host: Host, q: KindBrowseQuery, lib: Library): Promise<{ n?: number; guess?: number }> {
  return lib.stamp ? knownCount(host, lib.stamp, exactKey(q)) : {};
}

/** The released ranges a query asks for (any of them), as [lo, hi] seconds; null when it asks none. */
function releasedRanges(q: KindBrowseQuery): [number, number][] | null {
  const ranges = (q.facets?.released ?? []).flatMap((r) => {
    const m = RANGE.exec(r);
    return m ? [[Number(m[1]), Number(m[2])] as [number, number]] : [];
  });
  return ranges.length > 0 ? ranges : null;
}

const YEAR_S = (y: number) => Date.UTC(y, 0, 1) / 1000;

/** Scenes released in [lo, hi], from the per-year counts, a year's share by its days. */
function scenesBetween(counts: SceneCounts, lo: number, hi: number, lib: Library = countsLibrary(counts)): number {
  let n = 0;
  const first = Math.max(1900, new Date(Math.max(lo, YEAR_S(1900)) * 1000).getUTCFullYear());
  const last = Math.min(2100, new Date(Math.min(hi, YEAR_S(2101) - 1) * 1000).getUTCFullYear());
  for (let y = first; y <= last; y++) {
    const from = Math.max(lo, YEAR_S(y));
    const to = Math.min(hi, YEAR_S(y + 1) - 1);
    if (to < from) continue;
    n += (valueEstimate(counts, lib, "year", String(y)) * (to - from + 1)) / (YEAR_S(y + 1) - YEAR_S(y));
  }
  return Math.round(n);
}

/** One field's values asked (any of them): at most `upper` Scenes (their sum), likely `likely` (their union). */
interface Term {
  upper: number;
  likely: number;
}

/** Scenes these values of one field match (any of them), or null when it cannot be told. */
function fieldEstimate(counts: SceneCounts, lib: Library, field: string, values: string[]): Term | null {
  switch (field) {
    case "stashId":
      return { upper: values.length, likely: values.length };
    case "performers":
    case "featured":
      return { upper: values.length * PERFORMER_SCENES, likely: values.length * PERFORMER_SCENES };
    case "released": {
      let n = 0;
      for (const v of values) {
        const m = RANGE.exec(v);
        if (!m) return null;
        n += scenesBetween(counts, Number(m[1]), Number(m[2]), lib);
      }
      return { upper: n, likely: n };
    }
    case "duration": {
      // From the Scenes counted by length (`length`, steps of `LENGTH_STEP` seconds), a step
      // partly inside the range counted in part.
      const steps = counts.keys("length").map(Number).filter((s) => Number.isFinite(s));
      if (steps.length === 0) return null;
      let n = 0;
      for (const v of values) {
        const m = RANGE.exec(v);
        if (!m) return null;
        const lo = Number(m[1]);
        const hi = Number(m[2]);
        for (const s of steps) {
          const end = s >= LENGTH_MAX ? Infinity : s + LENGTH_STEP - 1;
          const inside = Math.min(hi, end) - Math.max(lo, s) + 1;
          if (inside <= 0) continue;
          const part = end === Infinity ? (hi >= s ? 1 : 0) : Math.min(1, inside / LENGTH_STEP);
          n += valueEstimate(counts, lib, "length", String(s)) * part;
        }
      }
      const total = Math.round(n);
      return { upper: total, likely: total };
    }
    case "agesAll": {
      // No field of a Scene: how `agesCounted` writes "no Featured Performer's age is unknown" for
      // the estimate. It narrows nothing: the ages asked beside it are their own term, which
      // already holds only Scenes with an age known. Estimated all the same, so the list is not
      // sent to Ether ("age 18–19" probed 72,000 Scenes one by one there and passed the 30 s limit).
      return { upper: lib.scenes, likely: lib.scenes };
    }
    default: {
      if (!(COUNTED_FIELDS as readonly string[]).includes(field)) return null;
      const each = values.map((v) => valueEstimate(counts, lib, field, v));
      const upper = each.reduce((n, e) => n + e, 0);
      if (field === "ages" && each.length > 1) {
        const spans = agesCount(counts, lib, values);
        if (spans !== null) return { upper, likely: Math.min(upper, spans) };
      }
      const base = LOOK_FIELDS.has(field) ? lib.shaped : lib.scenes;
      if (each.length <= 1 || base <= 0) return { upper, likely: upper };
      // Several values of one field (a Scene's Performers of several ages): their union.
      const none = each.reduce((p, e) => p * (1 - Math.min(1, e / base)), 1);
      return { upper, likely: Math.min(upper, Math.round(base * (1 - none))) };
    }
  }
}

/** A query's facets as terms: each `facets` field (any of its values), each `allFacets` value. */
const positiveTerms = (q: KindBrowseQuery): [string, string[]][] =>
  [
    ...Object.entries(q.facets ?? {}).map(([f, v]) => [f, v] as [string, string[]]),
    ...Object.entries(q.allFacets ?? {}).flatMap(([f, vs]) => vs.map((v) => [f, [v]] as [string, string[]])),
    ...Object.entries(q.anyGroups ?? {}).flatMap(([f, gs]) => gs.map((g) => [f, g] as [string, string[]])),
  ].filter(([, v]) => v.length > 0);

/**
 * How many Scenes a query matches at most, from the Scene counts: the fewest any one of its
 * facets allows. Null when it cannot be told (no counts, a text search, a facet not counted).
 * It routes a list (Ether or walk); `walkCount` is what a walked list reports.
 */
export function estimateScenes(asked: KindBrowseQuery, counts: SceneCounts | null | undefined, lib?: Library): number | null {
  const q = agesCounted(asked);
  if (!counts || uncounted(q)) return null;
  const library = lib ?? countsLibrary(counts);
  let est = library.scenes;
  const positive = positiveTerms(q);
  for (const [field, values] of positive) {
    const e = fieldEstimate(counts, library, field, values);
    if (e === null) return null;
    est = Math.min(est, e.upper);
  }
  // Ages left out bound the list beside any other term, by the Scenes certain to have one: the
  // age filter's "is empty" leaves out every age, and beside a Tag every Scene has it must still
  // be the few Scenes it is, or a random order reads the whole library for
  // them. Not by the ages' own counts added up: a Scene of two ages is in two of them (live,
  // 2026-12-09: the sum passed the library, and "is empty" was estimated as none).
  const noAges = (q.excludeFacets?.ages ?? []).filter((v) => v.trim() !== "");
  const certain = noAges.length > 0 ? spansWithAge(counts, library, noAges) : null;
  if (positive.length === 0) {
    for (const [field, values] of Object.entries(q.excludeFacets ?? {})) {
      if (field === "ages" && certain !== null) continue;
      const e = fieldEstimate(counts, library, field, values);
      if (e !== null && field !== "performers" && field !== "featured") est = Math.max(0, est - e.upper);
    }
  }
  if (certain !== null) est = Math.min(est, Math.max(0, library.scenes - certain));
  return est;
}

/**
 * Scenes certain to have a featured Performer of one of `ages`: their youngest or oldest is one
 * (the tally's spans, `agesCount`); a middle age is not known, so not counted. Null with no spans.
 */
function spansWithAge(counts: SceneCounts, lib: Library, ages: string[]): number | null {
  const spans = counts.keys("agespan");
  if (spans.length === 0) return null;
  const set = new Set(ages.map(Number));
  let n = 0;
  for (const key of spans) {
    const span = parseSpan(key);
    if (span && (set.has(span[0]) || set.has(span[1]))) n += valueEstimate(counts, lib, "agespan", key);
  }
  return n;
}

/**
 * Excluded values whose overlap one count asks Ether for, at most ("girls under 30" excludes
 * some 70 ages): the rest are estimated.
 */
const MAX_EXACT_OVERLAPS = 3;

/** Fields every Scene has exactly one value of: "this one" is the library less "the other". */
const BINARY: Record<string, [string, string]> = { availability: ["yes", "no"], debuts: ["yes", "no"] };

/**
 * The count a walked list reports (see above): its terms' likely sizes multiplied as shares of
 * the library, less each excluded value's overlap, never above the routing bound. `exact`
 * answers a query Ether counts cheaply (estimated at most `walkFrom`).
 */
export async function walkCount(query: KindBrowseQuery, counts: SceneCounts, lib: Library, exact: (q: KindBrowseQuery) => Promise<number | null>, walkFrom = WALK_FROM): Promise<number> {
  const q = agesCounted(query);
  const N = lib.scenes;
  const upper = estimateScenes(q, counts, lib) ?? N;
  if (N <= 0) return upper;
  // Ages asked, and ages excluded, as one term from the spans of ages when they were counted: a
  // Scene's ages are not independent of each other ("girls under 30" excludes the other ages).
  const anyAges = (q.facets?.ages ?? []).filter((v) => v.trim() !== "");
  const noAges = (q.excludeFacets?.ages ?? []).filter((v) => v.trim() !== "");
  const aged = anyAges.length > 0 || noAges.length > 0 || q.facets?.agesAll !== undefined;
  let ages: number | null = null;
  // (One age alone: its own count is exact.)
  if (!q.allFacets?.ages && (anyAges.length > 1 || noAges.length > 0)) {
    if (anyAges.length > 0) ages = agesCount(counts, lib, anyAges, noAges);
    else {
      const hit = agesCount(counts, lib, noAges);
      ages = hit === null ? null : Math.max(0, N - hit);
    }
  }
  const term = async (field: string, values: string[]): Promise<Term> => {
    const e = fieldEstimate(counts, lib, field, values) ?? { upper: N, likely: N };
    const pair = BINARY[field];
    if (pair && values.length === 1 && pair.includes(values[0]!)) {
      const other = pair[0] === values[0] ? pair[1] : pair[0];
      const o = fieldEstimate(counts, lib, field, [other])!;
      const n = o.upper <= walkFrom ? await exact({ facets: { [field]: [other] } }) : null;
      return { upper: e.upper, likely: Math.max(0, N - (n ?? o.likely)) };
    }
    if (field === "ages" && ages !== null) return { upper: e.upper, likely: Math.min(e.upper, ages) };
    return e;
  };
  // The positive terms as shares of the library, multiplied (taken as independent). The same
  // arithmetic, in the same order, as an excluded value's overlap below, so "A and B" plus
  // "A without B" is "A".
  let x = N;
  let bound = N;
  let looks = false;
  for (const [field, values] of positiveTerms(q)) {
    const e = await term(field, values);
    x = (x * Math.min(N, e.likely)) / N;
    bound = Math.min(bound, e.upper);
    looks ||= LOOK_FIELDS.has(field);
  }
  if (ages !== null && anyAges.length === 0) {
    x = (x * Math.min(N, ages)) / N;
    looks = true;
  }
  const base = Math.round(x);
  let count = base;
  let asked = 0;
  for (const [field, values] of Object.entries(q.excludeFacets ?? {})) {
    if (field === "ages" && ages !== null) continue;
    // Scenes left out by id (a title put first): their overlap is the caller's (`excludedHits`).
    if (field === "stashId") continue;
    // The hidden Scenes are not in the tally: Ether counts them (few, by their mark), but not beside
    // an age, which it counts too slowly.
    if (field === LOCAL_FILE_FIELD) {
      if (!aged) count -= (await exact({ ...(q.facets ? { facets: q.facets } : {}), ...(q.anyGroups ? { anyGroups: q.anyGroups } : {}), allFacets: { ...q.allFacets, [field]: values } })) ?? 0;
      continue;
    }
    // Among a list that asks for a look, a look's share is of the Scenes that have looks.
    const of = LOOK_FIELDS.has(field) && looks && lib.shaped > 0 ? lib.shaped : N;
    const rest: number[] = [];
    for (const value of values) {
      const e = fieldEstimate(counts, lib, field, [value]);
      if (e === null) continue;
      // Not beside an age: `agesAll` is no field of a Scene for Ether to count, and the tally's
      // spans of ages estimate the overlap.
      if (!aged && Math.min(bound, e.upper) <= walkFrom && asked++ < MAX_EXACT_OVERLAPS) {
        // Small enough for Ether to count the overlap exactly.
        const all = { ...(q.allFacets ?? {}) };
        all[field] = [...(all[field] ?? []), value];
        const n = await exact({ ...(q.facets ? { facets: q.facets } : {}), allFacets: all });
        if (n !== null) {
          count -= n;
          continue;
        }
      }
      rest.push(Math.min(of, e.likely));
    }
    // One value: the same arithmetic as "all of" both, so the two add up. Several: together (a
    // Scene with two of them is taken away once).
    if (rest.length === 1) count -= Math.round((base * rest[0]!) / of);
    else if (rest.length > 1) count -= Math.round(base * (1 - rest.reduce((p, e) => p * (1 - e / of), 1)));
  }
  return Math.max(0, Math.min(count, upper));
}

// ---------------------------------------------------------------------------------------------
// Paging
//
// **Every page is full until the list ends** (live 2026-11-22: "stokings redhed" counted 2,582
// and gave 18 Scenes on page 2, "petit brunete outdoors" counted 89 and gave none, and StashFlow
// stops at a short page). A walk read at most 6,000 rows a call and answered with what it had;
// now it reads on until the page is full or the list ends, within `MAX_WALK_ROWS` and
// `WALK_BUDGET_MS` (only an estimate wrong many times over reaches them). A list too sparse to walk
// is answered by Ether instead (`chooseWalk`), with its exact count. Where each page starts is
// shared by every instance (`positions.ts`), so page N costs one page of rows on any instance.

/** A way to page one list. */
interface Paging {
  /** The browse each batch asks, without cursor and limit. */
  base: KindBrowseQuery;
  /** Items of a batch the list keeps (all, when Ether filtered). */
  keep: (item: Item) => boolean;
  /** Batch size. */
  batch: number;
  /** Where the first page starts. */
  start: () => Position;
  /** True for the first item past the list's end in this order (a walk past its dates). */
  pastEnd: (item: Item, phase: 1 | 2) => boolean;
  /** Oldest first with undated last (shortest first with unknown lengths last): after the dated ones run out, list the undated from the top. */
  undatedLast: boolean;
  /** The count, when Ether's total is not the list's. */
  count?: number;
  /** Date order, newest first (else oldest): a page may end on a cursor written after its last Scene. */
  dated?: boolean;
  desc?: boolean;
  /** A walk: rows one call reads before Ether finishes the page (`finish`). */
  maxRows?: number;
  /** A walk: the list's own browse (its facets), to finish a page the walk could not fill cheaply. */
  finish?: KindBrowseQuery;
  /** Scenes left out here, more than one browse can leave out (`LeftOut`); `keep` leaves them out too. */
  leftOut?: LeftOut;
  /** When the answer is due: a list with Scenes left out is read on until its page is full, and refused past this. */
  answerBy?: number;
}

/**
 * Scenes a list leaves out by id, more than Ether's bound of facet values lets it leave out itself:
 * those a Viewer's history does not pass ("never played", after a thousand plays). They are dropped
 * from each page here and taken off Ether's count of the list.
 */
export interface LeftOut {
  ids: ReadonlySet<string>;
  /** How many of them the list would hold (`countAmong`, `by-ids.ts`). */
  hits: number;
  /** Names the set in a list's key (`leftOutOf`). */
  key: string;
}

/** Ether's count of a list without the Scenes left out here. */
export const lessLeftOut = <T extends number | null | undefined>(n: T, leftOut: LeftOut | undefined): T => (typeof n === "number" ? (Math.max(0, n - (leftOut?.hits ?? 0)) as T) : n);

const listsWith = (leftOut: LeftOut | undefined) => (item: Item) => !leftOut?.ids.has(item.id);

export const leftOutOf = (ids: string[], hits: number): LeftOut => ({ ids: new Set(ids), hits, key: `${ids.length}:${fnv1a([...ids].sort().join()).toString(36)}` });

/** Rows one call walks for a page, at most, before answering with what it found. */
export const MAX_WALK_ROWS = 30_000;
/** …and milliseconds (host calls are synchronous: a call is the sum of its browses). */
const WALK_BUDGET_MS = 8_000;

/**
 * The costs the choice uses, measured live 2026-11-22 (Ether 0.3.17, ~990k Scenes) by forcing each
 * way on the same searches, every page a fresh request:
 *   - a walk costs ~0.37 ms a row read, and reads ~`limit / share` rows a page: "redhead lesbian"
 *     (0.7% of the library) 2.3–2.7 s a page, "stokings redhed" (0.3%) 3.5–4.7 s, "redhead"
 *     alone (6%) 0.4 s;
 *   - Ether's facet browse costs about what it sorts, the list's own Scenes, not the rows of each
 *     facet value: "redhead lesbian" (6,774 Scenes) 1.6 s then 0.5 s, "stokings redhed" (3,029)
 *     0.9 s then 0.35 s, but "redhead" (59,794) 6.3 s and "lesbian" (60,830) 7.9 s on page 1.
 * So Ether answers narrow lists made of several facets, and the walk broad ones. (Walked counts
 * are also estimates until the walk ends: Ether's are exact, 6,774 where the walk said 3,674.)
 */
const WALK_READ_MS = 0.37;
const ETHER_BASE_MS = 300;
const ETHER_MATCH_MS = 0.12;

/** What Ether's browse of a list of about `count` Scenes costs on its first page (ms). */
const etherMs = (count: number) => ETHER_BASE_MS + Math.max(0, count) * ETHER_MATCH_MS;

/** The walk threshold for lists asked without `PageOptions.walkFrom` (tests of a small library). */
let testWalkFrom: number | undefined;
export function walkFromForTest(n: number | undefined) {
  testWalkFrom = n;
}

type Browse = (q: KindBrowseQuery) => Promise<KindPage>;

export function browser(host: Host): Browse {
  const browse = host.kinds?.browse;
  // Ether refuses `kinds.browse` outside a viewer's request (in a job).
  if (!browse) throw new Error("kinds.browse is unavailable here: only a viewer's request may browse");
  return (q) => Promise.resolve(browse.call(host.kinds, KIND, forEther(q)));
}

const B64_INDEX = new Map([...B64].map((c, i) => [c, i]));

/** Decodes base64url (ASCII content; QuickJS may lack `atob`). */
export function unbase64url(s: string): string {
  let out = "";
  let bits = 0;
  let acc = 0;
  for (const c of s) {
    const v = B64_INDEX.get(c);
    if (v === undefined) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((acc >> bits) & 0xff);
    }
  }
  return out;
}

/** Learns Ether's item ref prefix from a cursor it wrote after `last`. */
function learnRefPrefix(host: Host, cursor: string | undefined, last: Item | undefined) {
  const known = cursors(host);
  if (known.refPrefix !== null || !cursor || !last) return;
  try {
    const r = (JSON.parse(unbase64url(cursor)) as { r?: unknown }).r;
    if (typeof r === "string" && r.endsWith(":" + last.id) && r.startsWith("pk:")) known.refPrefix = r.slice(0, r.length - last.id.length);
  } catch {
    // Not Ether's encoding: pages carry on by skips.
  }
}

/**
 * Where a page ends: right after its last Scene (a cursor of its date and ref, so the next page
 * reads no row of this one again) when the list is in date order and Ether's ref is known, else
 * the batch's cursor and how many of its matches were taken.
 */
function after(host: Host, p: Paging, at: Position, last: Item, taken: number): Position {
  const { refPrefix, seeking } = cursors(host);
  if (p.dated && refPrefix !== null && seeking) return { cursor: seekCursor(p.desc ?? true, last.released ?? 0, refPrefix + last.id), skip: 0, phase: at.phase };
  return { ...at, skip: at.skip + taken };
}

/**
 * One page from a position: batches from Ether, the list's items kept, until the page is full,
 * the list ends, or `MAX_WALK_ROWS` / `WALK_BUDGET_MS` were spent. With Scenes left out here
 * (`leftOut`) those may be the next thousands of the list (the newest Scenes, played), so after a
 * batch that did not fill the page a larger one is read, and only the answer's own time ends
 * it: a short page would be taken for the list's end (`ListTooLong`). Returns the page, the next
 * page's position (null at the end) and Ether's total, asked of the dated batches as `want` says
 * (ether#682).
 */
async function collect(host: Host, browse: Browse, p: Paging, from: Position, limit: number, want: BrowseTotal): Promise<{ items: Item[]; next: Position | null; total: number | undefined; finished?: number }> {
  const items: Item[] = [];
  let at = from;
  let read = 0;
  const until = Date.now() + WALK_BUDGET_MS;
  const maxRows = Math.min(p.maxRows ?? MAX_WALK_ROWS, MAX_WALK_ROWS);
  let total: number | undefined;
  let finished: number | undefined;
  const { leftOut } = p;
  const listed = listsWith(leftOut);
  const answerBy = p.answerBy ?? until;
  let { batch } = p;
  for (;;) {
    if (leftOut) inTime(answerBy, leftOut.ids.size);
    if (p.finish && at.phase === 1 && at.skip === 0 && items.length < limit && (read >= maxRows || Date.now() > until)) {
      // The walk has cost what Ether would: Ether lists the rest of the page from here, by the
      // list's facets (its matches after this cursor are the walk's), and counts the list.
      const need = limit - items.length;
      const f = await browse({ ...p.finish, limit: leftOut ? MAX_BROWSE : need, ...(at.cursor ? { cursor: at.cursor } : {}), total: "exact" });
      const got = f.items.filter((i) => !p.pastEnd(i, 1));
      const usable = got.filter(listed);
      items.push(...usable.slice(0, need));
      finished = lessLeftOut(f.total, leftOut);
      if (usable.length > need) return { items, next: after(host, p, at, items.at(-1)!, need), total, finished };
      if (got.length === f.items.length && f.nextCursor) {
        at = { cursor: f.nextCursor, skip: 0, phase: 1 };
        // Scenes left out here leave room: Ether is asked on for it.
        if (items.length < limit) continue;
        return { items, next: at, total, finished };
      }
      if (!p.undatedLast) return { items, next: null, total, finished };
      // Oldest first: the undated Scenes (few) are walked after the dated ones.
      at = { cursor: "", skip: 0, phase: 2 };
      if (items.length >= limit) return { items, next: at, total, finished };
      continue;
    }
    const page = await browse({ ...p.base, limit: batch, ...(at.cursor ? { cursor: at.cursor } : {}), total: at.phase === 1 && total === undefined ? want : "none" });
    if (at.phase === 1 && page.total !== undefined && want !== "none") total = lessLeftOut(page.total, leftOut);
    if (leftOut) batch = Math.min(MAX_BROWSE, Math.max(100, batch * 5));
    learnRefPrefix(host, page.nextCursor, page.items.at(-1));
    read += page.items.length;
    let ended = !page.nextCursor;
    const kept: Item[] = [];
    for (const item of page.items) {
      if (p.pastEnd(item, at.phase)) {
        ended = true;
        break;
      }
      if (p.keep(item)) kept.push(item);
    }
    const usable = kept.slice(at.skip);
    const take = Math.min(limit - items.length, usable.length);
    items.push(...usable.slice(0, take));
    if (take < usable.length) return { items, next: after(host, p, at, items.at(-1)!, take), total };
    if (ended) {
      if (at.phase === 1 && p.undatedLast) {
        at = { cursor: "", skip: 0, phase: 2 };
        if (items.length >= limit) return { items, next: at, total };
        continue;
      }
      return { items, next: null, total };
    }
    // A batch smaller than the one that wrote the position may hold fewer than it skips.
    at = { cursor: page.nextCursor!, skip: Math.max(0, at.skip - kept.length), phase: at.phase };
    if (items.length >= limit) return { items, next: at, total };
    if (!leftOut && !(p.finish && at.phase === 1) && (read >= maxRows || Date.now() > until)) return { items, next: at, total };
  }
}

/**
 * A page's Scenes again, from their ids: a browse of those ids (cheap: Ether reads only them), one
 * for each 256 of them, Ether's bound (a page holds up to 1,000: #36).
 */
async function byIds(browse: Browse, ids: string[], sort: string | undefined): Promise<Item[] | null> {
  const out = await present(browse, ids, sort);
  // A Scene gone (removed, or hidden by a Rule since): read the page again.
  return out.length === ids.length ? out : null;
}

/** Those of these Scenes the Viewer can see now, in the order given. */
export const heldScenes = (host: Host, ids: string[]): Promise<Item[]> => present(browser(host), ids, undefined);

async function present(browse: Browse, ids: string[], sort: string | undefined): Promise<Item[]> {
  const byId = new Map<string, Item>();
  for (let at = 0; at < ids.length; at += MAX_FACET_VALUES) {
    const part = ids.slice(at, at + MAX_FACET_VALUES);
    const got = await browse({ facets: { stashId: part }, ...(sort ? { sort } : {}), limit: part.length, total: "none" });
    for (const i of got.items) byId.set(i.id, i);
  }
  return ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
}

/** Where `scenesCame` starts for the Scenes Ether added from this moment (seconds) on. */
export const cameAfter = (seconds: number): string => seekCursor(false, seconds, " ", "added_at");

/** What came to a list after a moment, a stretch of it. */
export interface CameSince {
  items: Item[];
  /** Where the next stretch starts, and when what is there was added (seconds); null at the end. */
  next: { cursor: string; at: number } | null;
}

/**
 * The next `limit` Scenes of a list that Ether added after a moment (`cameAfter`, then `next`), first
 * to last. Ether reads them within the list's own filter (its keyset is one more condition beside the
 * facets, `Browse`, `pluginitems/browse.go`, v0.4.2-beta.10), so what else a sync adds costs nothing;
 * a Scene written again keeps its time (`upsert_chunk.go`).
 */
export async function scenesCame(host: Host, query: KindBrowseQuery, after: string, limit: number, without: string[] = []): Promise<CameSince> {
  const page = await browser(host)({ ...query, sort: "added:asc", cursor: after, limit, total: "none" });
  const out = new Set(without);
  const cursor = page.nextCursor;
  const next = cursor ? { cursor, at: (JSON.parse(unbase64url(cursor)) as { iv?: number }).iv ?? 0 } : null;
  return { items: page.items.filter((i) => !out.has(i.id)), next };
}

/**
 * A page showed that the library is not the one its stamp names: a remembered page's Scenes are no
 * longer all there, or a walk's end is not where Ether's count puts it. Most often a Rule the
 * owner just saved or removed (Ether gives the plugin no word of it), within the minute an
 * instance holds the library for (`libraryOf`).
 */
class LibraryChanged extends Error {
  constructor() {
    super("the library changed under a remembered list");
  }
}

/**
 * A walk's end this far below its estimate is checked with Ether's count of the list before it is
 * kept as the count: one `total: "exact"` browse, once per list and library.
 */
const END_CHECK_BELOW = 0.5;

/** Requests that kept Scenes into the lists they read (`listsGrew`); the host object is per request. */
const grown = new WeakSet<object>();

/**
 * Says whether this request kept Scenes into the lists it reads (a ThePornDB Studio's next page,
 * fetched within the request, `lookups/lookups.ts`): a remembered end before the page asked
 * is then read again, as is a remembered page. Without it, a page past a list's end asks nothing.
 */
export function listsGrew(host: Host, grew: boolean): void {
  if (grew) grown.add(host);
  else grown.delete(host);
}

/**
 * The page asked, from the nearest remembered position (this instance's, or another's in KV).
 * `holds` is asked before a count far below the estimate, or Ether's, is kept as exact, and when a
 * remembered page lost Scenes: it
 * throws `LibraryChanged` when the library is not the stamp's.
 */
async function pageOf(host: Host, browse: Browse, list: string, stamp: string, p: Paging, page: number, limit: number, mode: Mode, holds: () => Promise<void>): Promise<{ count: number; items: Item[]; ether: boolean }> {
  const r: Remembered = (await recall(host, list, stamp, page)) ?? { stamp, known: [], total: 0, pages: new Map() };
  // No library stamp (a list with no facets, or no Scene counts): Ether's own cursors hold whatever
  // the library does, and its count is asked again with every page; a page is never served from
  // its remembered ids (a new Scene would not show).
  if (!stamp) r.pages = new Map();
  if (r.mode !== "plain" || mode !== "walk") r.mode = mode;
  if (p.count !== undefined && r.est === undefined) r.est = p.count;
  const known = r.known;
  known[0] = p.start();
  // The list grew in this request: the page that ended it is read again, and its count asked again.
  const end = known.indexOf(null);
  if (grown.has(host) && end > 0 && end < page) {
    known.length = end;
    r.pages = new Map();
    r.exact = false;
    r.ether = false;
  }
  let changed = false;
  let result: Item[] | null = null;
  const seen = r.pages.get(page);
  if (seen && (known[page] !== undefined || seen.length < limit)) {
    result = await byIds(browse, seen, p.base.sort);
    // A Scene removed reads the page again; a Rule changed reads the library again.
    if (result === null) await holds();
  }
  if (result === null) {
    let start = Math.max(1, page);
    while (start > 1 && known[start - 1] === undefined) start--;
    result = [];
    for (let at = start; at <= page; at++) {
      const from = known[at - 1];
      if (from === null || from === undefined) {
        result = [];
        break;
      }
      // Ether's total (ether#682, v0.3.18): a walk reports its own count, so none; a list Ether
      // answers reports Ether's, asked exact until one is held, then only if it is free (a filtered
      // count Ether keeps across pages): the one held stands otherwise.
      const want: BrowseTotal = p.count !== undefined ? "none" : r.ether && stamp ? "cheap" : "exact";
      const got = await collect(host, browse, p, from, limit, want);
      if (got.finished !== undefined) {
        // Ether finished the page: the list is Ether's from now on, with its exact count.
        await holds();
        r.total = got.finished;
        r.exact = true;
        r.ether = true;
        r.mode = "plain";
        changed = true;
      }
      if (got.total !== undefined && p.count === undefined && (got.total !== r.total || !r.ether)) {
        r.total = got.total;
        r.ether = true;
        changed = true;
      }
      if (known[at] !== got.next) changed = true;
      known[at] = got.next;
      result = got.items;
      // The end reached: the count is what was listed, from now on (a later page is empty). Far
      // below the estimate (a library held from before a Rule hid Scenes is one way), the library
      // is checked first, and Ether counts the list: with the library confirmed, its count is the
      // list's, and differs from what was listed only when earlier pages were walked in another
      // library (a Rule saved and removed between).
      if (got.next === null && p.count !== undefined && !r.exact) {
        const listed = (at - 1) * limit + got.items.length;
        r.total = listed;
        if (listed < (r.est ?? p.count) * END_CHECK_BELOW) {
          await holds();
          if (p.finish) {
            const { sort: _s, cursor: _c, ...facets } = p.finish;
            const all = (await browse({ ...facets, limit: 1, total: "exact" })).total;
            const n = lessLeftOut(all, p.leftOut);
            if (n !== undefined && n !== listed) r.ether = true;
            r.total = n ?? listed;
          }
        }
        r.exact = true;
        changed = true;
      }
    }
    if (result.length > 0 && !r.pages.has(page)) {
      r.pages.set(page, result.map((i) => i.id));
      changed = true;
    }
  }
  let total = r.total;
  if (r.exact && r.ether) {
    // Ether's count (a page Ether finished): exact whatever the walk estimated.
  } else if (p.count !== undefined && !r.exact) {
    // A walk's estimate, never less than what has been shown plus one more page while the walk
    // goes on (StashFlow asks for the next page only while the count says there is one).
    total = Math.max(r.est ?? p.count, (page - 1) * limit + result.length + (known[page] ? 1 : 0));
  } else if (p.count === undefined && result.length > 0) total = Math.max(total, (page - 1) * limit + result.length);
  await keep(host, list, r, changed);
  return { count: total, items: result, ether: Boolean(r.ether) && (p.count === undefined || r.mode === "plain") };
}

/** The sort a query asks: the column (a field sort whole, `field:tagCount`) and whether newest (or Z, or most) first. */
function sortParts(q: KindBrowseQuery): { col: string; desc: boolean } {
  const field = parseFieldSort(q.sort);
  if (field) return { col: fieldSortColumn(field.key), desc: field.desc };
  const [col, dir] = (q.sort ?? "released:desc").split(":");
  return { col: col || "released", desc: dir === "desc" };
}

/** What `findScenes` may use besides the query. */
export interface PageOptions {
  /** The Scene counts, to tell a list Ether would answer slowly (`counts.ts`); absent, Ether answers all. */
  counts?: SceneCounts | null;
  /** A random order with this seed (Stash's `random_<seed>`). */
  seed?: number | null;
  /** The size above which a list is walked (`WALK_FROM`; tests use a small library). */
  walkFrom?: number;
  /** The library the counts stand for; read from Ether and the catalogue state when absent. */
  library?: Library;
  /**
   * The genders the Performers screens list (StashDB's words; every gender when they list all):
   * the Scene counts hold their ages, so they count a list whose age is theirs (`countsKnowAge`).
   * Absent: no age is counted from them.
   */
  featured?: string[];
  /**
   * The stamp of which items are hidden (`local/hidden.ts`, ticket 27): part of what a list's
   * remembered pages are checked against, so a Scene hidden or shown again is in the next list.
   */
  hiding?: string;
  /** Scenes left out beyond what the query itself can leave out. */
  leftOut?: LeftOut;
  /** When the answer is due (`Paging.answerBy`). */
  answerBy?: number;
  /**
   * The scroll the page belongs to (`scroll.ts`): its places hold for as long as it lasts, though the
   * library grows as a source is asked, so a page starts where the one before it ended.
   */
  scroll?: string;
  /** The library was just read again after a page showed it changed (`LibraryChanged`): not again. */
  settled?: boolean;
}

/**
 * One page of a Stash Scene list, with Stash's 1-based page and total count: from Ether's browse
 * of the query when that is cheap, else walked (above). Oldest first lists undated Scenes last.
 */
export async function findScenes(host: Host, query: KindBrowseQuery, page: number, perPage: number, options: PageOptions = {}): Promise<{ count: number; items: Item[] }> {
  const out = await sceneList(host, query, page, perPage, options);
  // A list Ether counted: its count is what a Tag's or Studio's row shows (`directory.ts`), so it
  // is remembered, free, for the next Tags page.
  if (out.ether && out.lib?.stamp && !query.query && !query.excludeQuery && !query.level && !options.leftOut && !options.scroll) await rememberCount(host, out.lib.stamp, countKey(query, options.hiding ?? ""), out.count);
  await saveExact(host);
  return { count: out.count, items: out.items };
}


/**
 * Whether walking a list costs less than asking Ether for it: a walked page reads about
 * `limit / share` rows (at most the rows in scope); Ether reads every Scene of each facet value.
 */
export function chooseWalk(count: number, scope: number, limit: number): boolean {
  const share = count / Math.max(1, scope, count);
  const walkRows = share > 0 ? Math.min(scope, limit / share) : scope;
  return walkRows * WALK_READ_MS <= etherMs(count);
}

/** Excluded Scene ids (a title put first, `title-search.ts`) that the rest of a walked list would hold. */
async function excludedHits(browse: Browse, query: KindBrowseQuery): Promise<number> {
  const ids = query.excludeFacets?.stashId ?? [];
  if (ids.length === 0) return 0;
  const rest = { ...query, excludeFacets: { ...query.excludeFacets } };
  delete rest.excludeFacets.stashId;
  const keep = matcher(rest);
  const got = await browse({ facets: { stashId: ids }, limit: ids.length, total: "none" });
  return got.items.filter(keep).length;
}

async function sceneList(host: Host, query: KindBrowseQuery, page: number, perPage: number, options: PageOptions): Promise<{ count: number; items: Item[]; ether?: boolean; lib?: Library }> {
  const browse = browser(host);
  const limit = Math.max(1, Math.min(MAX_PER_PAGE, perPage < 0 ? MAX_PER_PAGE : perPage || 25));
  const walkFrom = options.walkFrom ?? testWalkFrom ?? WALK_FROM;
  const counts = options.counts;
  // A list with no facets is Ether's cheapest: its total from Ether's tally, its page by index.
  const aged = asksAge(query);
  const filtered = aged || positiveTerms(query).length > 0 || Object.values(query.excludeFacets ?? {}).some((v) => v.length > 0);
  const lib = counts && filtered && !query.query ? (options.library ?? (await libraryOf(host, counts))) : undefined;
  if (options.seed !== undefined && options.seed !== null) {
    const random = await randomPage(host, browse, query, page, limit, options.seed, counts, lib, walkFrom, options);
    if (random) return random;
    // No random order to be had in time: the page the list has newest first, its Scenes shuffled.
    const newest = await sceneList(host, { ...query, sort: "released:desc" }, page, perPage, { ...options, seed: null });
    return { count: newest.count, items: shuffle(newest.items, seeded((options.seed ^ Math.imul(page, 0x9e3779b1)) >>> 0)) };
  }
  if (query.query) return { ...(await textPage(browse, query, page, limit, aged, options)), ether: false };
  // Positions are shared between instances while the library is unchanged (a list with no facets
  // keeps only Ether's own cursors, which need no stamp: its count comes free with every page).
  const stamp = lib ? `${options.scroll ? `scroll ${options.scroll}` : (lib.stamp ?? "given")}${options.hiding ? `|${options.hiding}` : ""}` : "";
  const { col, desc } = sortParts(query);
  const ranges = releasedRanges(query);
  const { seeking } = cursors(host);
  // The query as the Scene counts know it: an age that is not the Featured Performers' narrows no estimate.
  const counted = agesCounted(query, options.featured);
  const est = lib ? estimateScenes(counted, counts, lib) : null;
  const library = lib?.scenes ?? 0;
  // A walk sorted by date reads only the dates asked for.
  const seekRange = seeking && col === "released" && ranges !== null && Boolean(lib);
  const scope = seekRange ? Math.max(1, scenesBetween(counts!, Math.min(...ranges!.map((r) => r[0])), Math.max(...ranges!.map((r) => r[1])), lib)) : library;
  // Dates in date order without a seek would walk every later year first: Ether answers instead.
  const unseekable = col === "released" && ranges !== null && !seekRange;
  // Ether sorts a Scene of unknown length as 0, so shortest first would open on them (7,700 in the
  // live library, 2026-11-29). Undated Scenes it lists last itself, either way (v0.4.1-beta.4,
  // ether 1ec271e9e): a cursor past the zeros there now reads nothing (#128).
  const undatedLast = seeking && col === "index" && !desc && !ranges;
  const pastZeros = () => seekCursor(false, 0, "~", "idx");
  const known = (item: Item) => Boolean(col === "index" ? item.index : item.released);
  // A list's remembered positions are those of the way it is paged: one that begins past the zeros
  // must not take up positions kept from before it did (a length sort's, until 2026-11-29).
  // And a date list oldest first, kept as empty before Ether listed undated Scenes last (#128, #130).
  const { leftOut, answerBy } = options;
  const kept = listsWith(leftOut);
  const list = JSON.stringify({ query, limit, seeking, ...(leftOut ? { leftOut: leftOut.key } : {}), ...(col === "index" && undatedLast ? { pastZeros: true } : {}), ...(col === "released" && !desc ? { undatedLast: "ether" } : {}) });
  // Whether the library is still the one this list's stamp names (no stamp, nothing is kept by it;
  // just read again, it is).
  const holds = async () => {
    if (lib?.stamp && !options.settled && !(await libraryHolds(host, lib))) throw new LibraryChanged();
  };
  const run = async (p: Paging, mode: Mode): Promise<{ count: number; items: Item[]; ether?: boolean; lib?: Library }> => {
    try {
      return { ...(await pageOf(host, browse, list, stamp, { ...p, ...(leftOut ? { leftOut } : {}), ...(answerBy !== undefined ? { answerBy } : {}) }, page, limit, mode, holds)), lib };
    } catch (caught) {
      if (caught instanceof LibraryChanged) {
        // Read the Viewer's library again, and walk the list afresh under it.
        await forget(host, list, stamp);
        dropLibrary(host);
        return sceneList(host, query, page, perPage, { ...options, library: undefined, settled: true });
      }
      if (!cursors(host).seeking || !refusedCursor(caught) || mode === "plain") throw caught;
      // Ether refused a cursor the plugin wrote: page as Ether does from now on.
      cursors(host).seeking = false;
      return sceneList(host, query, page, perPage, options);
    }
  };
  // A list that asks an age of the Performers' numbers (`age-query.ts`, whose header has the live
  // timings of 2026-11-30). Ether took over 30 s to count one, so it is never asked for its total:
  // the count is the tally's, as a walked list's is, when the tally knows the age (the Featured
  // Performers'); else what has been shown and one more while more follow. With nothing beside the
  // age Ether lists it in well under a second. With a Tag, Performer or Studio beside it Ether
  // lists a small one in up to a few seconds and a large one not in 30 s: so it is routed by the
  // tally of what is beside the age alone, and above `walkFrom` always walked, the age applied here.
  const ownCount = async (): Promise<number> => {
    const rest = counted.excludeFacets?.stashId ? { ...counted, excludeFacets: Object.fromEntries(Object.entries(counted.excludeFacets).filter(([f]) => f !== "stashId")) } : counted;
    return lessLeftOut(Math.max(0, (await walkCount(rest, counts!, lib!, (q) => exactCount(host, q), walkFrom)) - (await excludedHits(browse, query))), leftOut);
  };
  const beside = aged && lib ? estimateScenes(agesCounted(query), counts, lib) : null;
  // Ages left out (the age filter's "is empty" leaves out every one): Ether lists them in well
  // under a second with no total, and took over 30 s to count them (live, 2026-12-09), so such a
  // list is counted as a walked one is, from the tally, and never finished by Ether.
  const ownTotal = aged || (query.excludeFacets?.ages ?? []).some((v) => v.trim() !== "");
  const walkable = !unseekable && library > 0;
  let count: number | undefined;
  let walk: boolean;
  if (aged) {
    walk = walkable && positiveTerms(query).length > 0 && beside !== null && beside > walkFrom;
    count = est !== null && lib && countsKnowAge(query, options.featured) ? await ownCount() : 0;
  } else {
    walk = walkable && est !== null && est > walkFrom && est / Math.max(scope, est) >= WALK_MIN_SHARE;
    if (walk) {
      // How this list was paged before (any instance), else its estimate and the cheaper way.
      const before = await recall(host, list, stamp, page);
      if (before?.mode === "walk" && before.est !== undefined) count = before.est;
      else if (before?.mode === "plain" || before?.mode === "undated-last") walk = false;
      else {
        count = await ownCount();
        walk = chooseWalk(count, scope, limit);
      }
    }
    if (ownTotal && count === undefined) count = est !== null && lib ? await ownCount() : 0;
  }
  if (walk) {
    const lo = seekRange ? Math.min(...ranges!.map((r) => r[0])) : 0;
    const hi = seekRange ? Math.max(...ranges!.map((r) => r[1])) : 0;
    const passes = matcher(query);
    const keep = (item: Item) => kept(item) && passes(item);
    // Batches sized by the routing bound (the fewest any one facet allows). Sizing them by the
    // list's own, smaller share instead (fewer, larger browses: up to 1,000 rows) was tried on
    // 2026-11-22 and measured live at ~3 s a page for "redhead lesbian" and "stokings redhed",
    // against ~0.4–1.2 s before: a large browse costs more inside Ether and in the guest (every item
    // read is parsed, and #699 keeps its strings) than the extra trips it saves.
    const bound = aged ? beside! : est!;
    const share = bound / Math.max(scope, bound);
    const batch = Math.min(MAX_BROWSE, Math.max(limit, Math.ceil((limit / share) * 1.25)));
    return run(
      {
        base: { sort: query.sort },
        keep,
        batch,
        start: () => ({ cursor: seekRange ? seekCursor(desc, desc ? hi : lo) : undatedLast ? pastZeros() : "", skip: 0, phase: 1 }),
        pastEnd: (item, phase) => {
          if (phase === 2) return known(item);
          if (!seekRange) return false;
          const r = item.released ?? 0;
          // Undated Scenes come after every dated one, either way (v0.4.1-beta.4).
          return desc ? r < lo : r > hi || r === 0;
        },
        undatedLast,
        count,
        dated: col === "released",
        desc,
        // Walk until the page has cost what Ether's browse of the list would, then let Ether finish
        // it. Not a list with an age: Ether's browse of it is the slow one, and counts it slower.
        ...(ownTotal ? {} : { maxRows: Math.max(4 * batch, Math.ceil(etherMs(count ?? est ?? library) / WALK_READ_MS)), finish: query }),
      },
      "walk",
    );
  }
  if (undatedLast) {
    return run(
      {
        base: query,
        keep: kept,
        batch: limit,
        start: () => ({ cursor: pastZeros(), skip: 0, phase: 1 }),
        pastEnd: (item, phase) => phase === 2 && known(item),
        undatedLast: true,
        ...(ownTotal ? { count } : {}),
        dated: false,
        desc: false,
      },
      "undated-last",
    );
  }
  return run({ base: query, keep: kept, batch: limit, start: () => ({ cursor: "", skip: 0, phase: 1 }), pastEnd: () => false, undatedLast: false, ...(ownTotal ? { count } : {}), dated: col === "released", desc }, "plain");
}

/** How many Scenes left out here a text search can leave out itself. */
export const textRoom = (query: KindBrowseQuery): number => Math.max(0, MAX_FACET_VALUES - valuesSent(query));

/**
 * What a text search can reach of a list with Scenes left out here. When its 1,000 rows are full,
 * each one left out costs a Scene that would be listed: as many of those as fit are left out by
 * Ether in a second search, which then finds as many more. Only ids seen to match go there: any
 * other takes a value and gives nothing.
 */
async function textRows(browse: Browse, query: KindBrowseQuery, leftOut: LeftOut, answerBy?: number): Promise<Item[]> {
  const rows = async (q: KindBrowseQuery) => {
    inTime(answerBy, leftOut.ids.size);
    return (await browse({ ...q, limit: MAX_BROWSE, total: "none" })).items;
  };
  let found = await rows(query);
  const dropped = found.filter((i) => leftOut.ids.has(i.id)).slice(0, textRoom(query)).map((i) => i.id);
  if (found.length >= MAX_BROWSE && dropped.length > 0) found = await rows({ ...query, excludeFacets: { ...query.excludeFacets, stashId: [...(query.excludeFacets?.stashId ?? []), ...dropped] } });
  return found.filter(listsWith(leftOut));
}

/**
 * A page of a text search. Ether answers one with no cursor (v0.3.17: `Search` takes a limit of
 * at most 1,000 and no cursor), in its own order (title matches first, then relevance; ties by
 * item ref), so page p is the first p pages of one browse, cut: Scenes past the first 1,000
 * cannot be reached, and the count says so (it was Ether's whole total, with page 2 empty).
 *
 * With an age asked of the Performers' numbers (`aged`) Ether is asked for no total, as no list
 * with an age is: the count is what was read, which is one more than shown while more follow. On
 * live (2026-11-30, header of `age-query.ts`) such a search took 0.7 to 1.4 s, 6.7 s at worst.
 *
 * With Scenes left out here (`leftOut`) every Scene that can be reached is read, then those dropped.
 */
async function textPage(browse: Browse, query: KindBrowseQuery, page: number, limit: number, aged: boolean, { leftOut, answerBy }: PageOptions): Promise<{ count: number; items: Item[] }> {
  const start = (Math.max(1, page) - 1) * limit;
  const want = Math.min(MAX_BROWSE, start + limit);
  if (leftOut) {
    const all = await textRows(browse, query, leftOut, answerBy);
    return { count: all.length, items: all.slice(start, start + limit) };
  }
  if (start >= MAX_BROWSE) return { count: MAX_BROWSE, items: [] };
  if (aged) {
    // One row more than the page, to say whether more follow.
    const got = await browse({ ...query, limit: Math.min(MAX_BROWSE, want + 1), total: "none" });
    return { count: got.items.length, items: got.items.slice(start, start + limit) };
  }
  const got = await browse({ ...query, limit: want, total: "exact" });
  const all = got.items;
  const reachable = all.length < want ? all.length : Math.min(got.total ?? MAX_BROWSE, MAX_BROWSE);
  return { count: Math.max(reachable, all.length), items: all.slice(start, start + limit) };
}

// ---------------------------------------------------------------------------------------------
// Random order

/** A small seeded generator (mulberry32). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(list: T[], random: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** These ids in a random order of the seed's in which each one's place beside the others stays as more come: for a list that grows as it is scrolled (`scroll.ts`). */
export function drawn(ids: string[], seed: number): string[] {
  const at = new Map(ids.map((id) => [id, seeded((fnv1a(id) ^ seed) >>> 0)()]));
  return [...ids].sort((a, b) => at.get(a)! - at.get(b)! || (a < b ? -1 : 1));
}

/**
 * The seed of a Stash random sort: `random_123` → 123. Plain `random` has one for each hour, so an
 * app that pages through it meets the same order; but a first page of one Scene is an app asking for
 * any Scene (StashFlow's Random Scene button, which asks up to three times for one that is not the
 * Scene open), so each such ask has a seed of its own.
 */
export function randomSeed(sort: string | null | undefined, page: { page: number; perPage: number }, now = Date.now()): number | null {
  if (!sort || !/^random(_\d+)?$/.test(sort)) return null;
  const m = /^random_(\d+)$/.exec(sort);
  if (m) return Number(m[1]) % 2 ** 32;
  return page.page <= 1 && page.perPage === 1 ? Math.floor(Math.random() * 2 ** 32) : Math.floor(now / 3_600_000);
}

/**
 * A list this small is shuffled whole; of a larger one that is not walked, as many Scenes are
 * drawn from all its dates. About 1.5 s to read on live (2026-12-25: 1,000 rows took 0.48 s), once
 * an instance (`shuffles`).
 */
export const SHUFFLE_ALL_UPTO = 3000;
/** The stretches of a larger list those Scenes are drawn from, each from a random place. */
const DRAWS = 4;

/** The Scenes a random order shuffles, by id, as an instance read them: the whole list, or (`seed`) those drawn for one order. */
interface Shuffled {
  at: number;
  ids: string[];
  seed?: number;
}
/** Lists held for their random pages, at most, and for how long: a page asks only its own Scenes then. */
const SHUFFLES = 8;
const SHUFFLE_TTL_MS = 5 * 60_000;
const shuffles = instanceMemory(() => new Map<string, Shuffled>());

/**
 * The Scenes a random order of this list shuffles: all of them up to `SHUFFLE_ALL_UPTO`, else that
 * many drawn from `DRAWS` places of the library (`places.ts`), each stretch going on from the newest
 * when it meets the list's end, so that no date is left to chance less than another. Of a text search those of the first 1,000, which is all
 * Ether gives (`textPage`); of a list with an age the newest 1,000, as Ether is asked no total of one.
 * Scenes left out here are read past, not counted among them.
 */
async function toShuffle(host: Host, browse: Browse, base: KindBrowseQuery, seed: number, aged: boolean, { leftOut, answerBy }: PageOptions): Promise<{ items: Item[]; drawn: boolean }> {
  const listed = listsWith(leftOut);
  const page = async (q: KindBrowseQuery): Promise<KindPage> => {
    if (leftOut) inTime(answerBy, leftOut.ids.size);
    const got = await browse({ ...base, ...q });
    return { ...got, items: got.items.filter(listed) };
  };
  if (base.query && leftOut) return { items: await textRows(browse, base, leftOut, answerBy), drawn: false };
  const first = await page({ limit: MAX_BROWSE, total: aged ? "none" : "exact" });
  const rest = async (cursor: string | undefined, most: number): Promise<Item[]> => {
    const out: Item[] = [];
    while (cursor && out.length < most) {
      const got = await page({ limit: leftOut ? MAX_BROWSE : Math.min(MAX_BROWSE, most - out.length), cursor, total: "none" });
      out.push(...got.items);
      cursor = got.nextCursor;
    }
    return out.slice(0, most);
  };
  const newest = async (most: number) => ({ items: [...first.items, ...(await rest(first.nextCursor, most - first.items.length))], drawn: false });
  if (base.query || !first.nextCursor) return { items: first.items, drawn: false };
  if (aged) return newest(MAX_BROWSE);
  if ((lessLeftOut(first.total, leftOut) ?? 0) <= SHUFFLE_ALL_UPTO || !cursors(host).seeking) return newest(SHUFFLE_ALL_UPTO);
  const spread = await placesToRead(host, browse);
  if (!spread) return newest(SHUFFLE_ALL_UPTO);
  const random = seeded(seed);
  const found = new Map<string, Item>();
  const each = SHUFFLE_ALL_UPTO / DRAWS;
  try {
    for (let i = 0; i < DRAWS; i++) {
      const at = readPlace(spread.places[Math.floor(random() * spread.places.length)]!);
      const stretch = await rest(spread.cursor(at.released, at.id), each);
      if (stretch.length < each) stretch.push(...first.items.slice(0, each - stretch.length));
      for (const item of stretch) found.set(item.id, item);
    }
  } catch (caught) {
    if (!refusedCursor(caught)) throw caught;
    cursors(host).seeking = false;
    return newest(SHUFFLE_ALL_UPTO);
  }
  return { items: [...found.values()], drawn: true };
}

/**
 * A page of a list's Scenes read once and shuffled: every page of one seed is a slice of the same
 * order, and the count is what can be paged. A list scrolled while it grows (`options.scroll`) keeps
 * the order of what it held (`drawn`), and is read again for a page that reaches the end of what was read.
 */
async function shuffledPage(host: Host, browse: Browse, base: KindBrowseQuery, page: number, limit: number, seed: number, aged: boolean, stamp: string, options: PageOptions): Promise<{ count: number; items: Item[] }> {
  const start = (Math.max(1, page) - 1) * limit;
  const grows = options.scroll !== undefined;
  const slice = (ids: string[]) => (grows ? drawn(ids, seed) : shuffle(ids, seeded(seed))).slice(start, start + limit);
  const held = shuffles(host);
  const key = JSON.stringify([viewerScope(host), base, stamp, options.leftOut?.key ?? ""]);
  const mine = held.get(key);
  if (mine && Date.now() - mine.at < SHUFFLE_TTL_MS && (mine.seed === undefined || mine.seed === seed) && (!grows || start + limit < mine.ids.length)) {
    const items = await byIds(browse, slice(mine.ids), base.sort);
    // One gone since: the list is read again.
    if (items) return { count: mine.ids.length, items };
  }
  const { items: all, drawn: ofSeed } = await toShuffle(host, browse, base, seed, aged, options);
  held.delete(key);
  if (held.size >= SHUFFLES) held.delete(held.keys().next().value!);
  const byId = new Map(all.map((i) => [i.id, i]));
  const ids = all.map((i) => i.id);
  held.set(key, { at: Date.now(), ids, ...(ofSeed ? { seed } : {}) });
  return { count: all.length, items: slice(ids).map((id) => byId.get(id)!) };
}

/**
 * Whether all a query asks is that Scenes be left out by mark or id (the hidden ones,
 * `local/hidden.ts`; those a Viewer played, for "never played"): the library but for those, not a
 * filtered list.
 */
const onlyLeavesOut = (q: KindBrowseQuery): boolean =>
  Object.entries(q.excludeFacets ?? {}).every(([field, values]) => field === "stashId" || (field === LOCAL_FILE_FIELD && values.join() === "no")) &&
  Object.keys(q.facets ?? {}).length + Object.keys(q.allFacets ?? {}).length === 0;

/** The library's places, and the cursors that start at one; null when it has none, or Ether takes no cursor written here. */
interface Spread extends LibraryPlaces {
  cursor: (released: number, id?: string) => string;
}
async function placesToRead(host: Host, browse: Browse): Promise<Spread | null> {
  const known = cursors(host);
  if (!known.seeking) return null;
  const held = await readPlaces(host).catch(() => null);
  if (!held) return null;
  if (known.refPrefix === null) {
    const one = await browse({ sort: "released:desc", limit: 1, total: "none" });
    learnRefPrefix(host, one.nextCursor, one.items.at(-1));
  }
  const prefix = known.refPrefix;
  if (prefix === null) return null;
  return { ...held, cursor: (released, id) => seekCursor(true, released, id === undefined ? " " : prefix + id) };
}

/**
 * Where a share is tried, and how many Scenes at each: some 0.1 s, once a list. A list by age has only
 * this to go by, as Ether is asked no total of one: 0.7 s.
 */
const TRIES = 8;
const TRIES_AGED = 64;
const TRY_ROWS = 10;

/**
 * The share of these places' Scenes that `passes` keeps, for a filter the Scene counts say nothing
 * of (a number of Performers): what it keeps of a few Scenes at places evenly apart. Remembered with
 * the list, whatever the seed, so that every page of it is read the same way.
 */
async function triedShare(host: Host, browse: Browse, spread: Spread, places: string[], list: string, stamp: string, tries: number, passes: (item: Item) => boolean): Promise<number> {
  const r: Remembered = (await recall(host, list, stamp, 1)) ?? { stamp, known: [], total: 0, pages: new Map() };
  if (r.share !== undefined) return r.share;
  let read = 0;
  let kept = 0;
  for (let i = 0; i < tries; i++) {
    const at = readPlace(places[Math.floor(((i + 0.5) * places.length) / tries)]!);
    const { items } = await browse({ sort: "released:desc", limit: TRY_ROWS, cursor: spread.cursor(at.released, at.id), total: "none" });
    read += items.length;
    kept += items.filter(passes).length;
  }
  r.share = read > 0 ? kept / read : 0;
  await keep(host, list, r, true);
  return r.share;
}

/**
 * Ether's count of a list, asked once while the library is unchanged: null when Ether failed to give
 * it. In a library of `many` Scenes that is noted before it is asked, as a count past the time an
 * answer has ends the whole answer.
 */
async function countOnce(host: Host, query: KindBrowseQuery, lib: Library, hiding: string, many: boolean): Promise<number | null> {
  const list = JSON.stringify({ uncounted: query });
  const stamp = `${lib.stamp ?? ""}|${hiding}`;
  const known = lib.stamp ? (await knownCount(host, lib.stamp, countKey(query, hiding))).n : undefined;
  if (known !== undefined) return known;
  if (await recall(host, list, stamp, 1)) return null;
  const note = () => keep(host, list, { stamp, known: [], total: 0, pages: new Map() }, true);
  if (many) await note();
  const n = await exactCount(host, query);
  if (n === null && !many) await note();
  if (n !== null && many) await forget(host, list, stamp);
  return n;
}

/** The stretches shuffled together, and the fewest Scenes one is made of. */
const STRETCHES = 4;
const STRETCH_LEAST = 10;
/** Stretches are cut for this much of a page: with a few Scenes of them left out, most pages still need no more than one lot. */
const STRETCH_FOR = 1.1;
/**
 * The least share of the library, or of its dates, a list read this way keeps: one Scene in 50 as the
 * user guide says, and somewhat less since how many Scenes a range of dates holds is told by its places.
 */
const SPREAD_MIN_SHARE = 1 / 60;
/** A page this many past the last one remembered is read from about where it starts, not through those between. */
const READ_THROUGH = 3;

/** Orders of stretches an instance holds, by seed and number: of 32,768 one takes about 0.2 s to make. */
const ORDERS = 4;
const orders = instanceMemory(() => new Map<string, number[]>());
function orderOf(host: Host, seed: number, count: number): number[] {
  const held = orders(host);
  const key = `${seed}|${count}`;
  const order = held.get(key) ?? shuffle(Array.from({ length: count }, (_, i) => i), seeded(seed));
  held.delete(key);
  if (held.size >= ORDERS) held.delete(held.keys().next().value!);
  held.set(key, order);
  return order;
}

/** A list as `spreadPage` reads it. */
interface SpreadList {
  /** Its places: the library's, or those of its dates. */
  places: string[];
  dates: [number, number] | undefined;
  /** Scenes the Viewer sees from one of them to the next, and the share of those the list keeps. */
  apart: number;
  share: number;
  keeps: (item: Item) => boolean;
  /** Its count, as estimated. */
  count: number;
  /** What its pages are remembered by; with Scenes left out by id, as those played are from "never played", also the list by any such ids, and by none. */
  key: string;
  without?: { some: string; none: string };
  stamp: string;
}

/**
 * A page of a random order of the library, or of a list that keeps a good share of it. Its places
 * cut it into stretches (`stretches.ts`), about as long as gives a page from `STRETCHES` of them.
 * The seed puts the stretches in order; they are read whole, a lot of `STRETCHES` at a time, and
 * those shuffled together. So every Scene comes once, and a page reads about its own rows whatever
 * the library's size. Where a page ends is remembered (`Position`), as are the ids its lot has
 * left, since what is left out, or came since the places were taken, makes some stretches shorter
 * or longer than others. A page asked before those above it starts as far down the lots as it is
 * down the list (`Position.about`). One read to its end is counted by that. A page there is no time
 * to fill is refused (`ListTooLong`), never short; what was read of it is kept, for when it is asked
 * again (`Remembered.sofar`). The stretches stay as they were cut for the list's first page, though
 * its count, by which they are cut, changes: Scenes are looked up and played while it is scrolled.
 */
async function spreadPage(host: Host, browse: Browse, spread: Spread, of: SpreadList, page: number, limit: number, seed: number, answerBy: number | undefined): Promise<{ count: number; items: Item[] }> {
  const { places, dates, apart, share, keeps, count, key, without, stamp } = of;
  const blank = (): Remembered => ({ stamp, known: [], total: count, pages: new Map() });
  const r: Remembered = (await recall(host, key, stamp, page)) ?? blank();
  if (r.step === undefined) {
    const fit = Math.max(1, Math.round(Math.max(STRETCH_LEAST, (limit * STRETCH_FOR) / STRETCHES / share) / apart));
    // Scrolled on after a play: as the list was cut before it. A list just begun is cut anew when much more, or less, is left out now.
    let was = without && (await recall(host, without.some, stamp, 1))?.step;
    if (without && page > 1) was ??= (await recall(host, without.none, stamp, 1))?.step;
    r.step = was !== undefined && (page > 1 || (fit < was * 2 && was < fit * 2)) ? was : fit;
    if (without && r.step !== was) await keep(host, without.some, { ...blank(), step: r.step }, true);
  }
  const { known, step } = r;
  // A stretch's length and how much that varies: not at all where the Viewer sees a Scene at every place.
  const batch = Math.min(MAX_BROWSE, Math.ceil(step * apart + Math.sqrt(step * apart * Math.abs(apart - 1))) + 2);
  const inTimeBrowse: Browse = (q) => {
    inTime(answerBy, count, "random");
    return browse(q);
  };
  const stretches = stretchesOf({ places, dates, step, batch, cursor: spread.cursor, browse: inTimeBrowse });
  const order = orderOf(host, seed, stretches.count);
  const lots = Math.ceil(order.length / STRETCHES);
  const lot = async (n: number): Promise<Item[]> => {
    const together: Item[] = [];
    for (const s of order.slice(n * STRETCHES, (n + 1) * STRETCHES)) together.push(...(await stretches.read(s)).filter(keeps));
    return shuffle(together, seeded((seed ^ Math.imul(n + 1, 0x9e3779b1)) >>> 0));
  };

  if (r.est !== count) {
    // Scenes came or went since: the end may be elsewhere.
    r.est = count;
    r.exact = false;
    while (known.at(-1) === null) known.pop();
  }
  known[0] = { cursor: "0", skip: 0, phase: 1 };
  const total = () => (r.exact ? r.total : count);

  let from = page;
  while (known[from - 1] === undefined) from--;
  let at = known[from - 1] ?? null;
  let items: Item[] = [];
  if (at && page - from > READ_THROUGH) {
    const start = (page - 1) * limit;
    if (start >= total()) return { count: total(), items: [] };
    from = page;
    if (r.sofar?.page === page) at = r.sofar.at;
    else {
      const down = (start / total()) * lots;
      const n = Math.floor(down);
      const scenes = await lot(n);
      const skip = Math.floor(scenes.length * (down - n));
      at = { cursor: String(n), skip, phase: 1, about: true };
      r.pages.set(page, scenes.slice(skip).map((i) => i.id));
    }
  }
  /** What a page refused for time had found, and where it goes on. */
  const resumed = async (start: Position): Promise<{ items: Item[]; read: number; up: number | undefined } | null> => {
    const so = r.sofar;
    if (so?.page !== from || so.at.cursor !== start.cursor || so.at.skip !== start.skip) return null;
    const found = await byIds(inTimeBrowse, so.ids, "released:desc");
    // One gone since: from the start.
    return found && { items: found, read: so.read, up: so.up };
  };
  for (; at && from <= page; from++) {
    const start: Position = at;
    const before = await resumed(start);
    items = before?.items ?? [];
    let read = before?.read ?? Number(at.cursor);
    let up = before?.up ?? Number(start.cursor);
    let skip = before ? 0 : at.skip;
    /** Reads on, or keeps what was read when there is no time to. */
    const orKeep = async <T>(reading: Promise<T>): Promise<T> => {
      try {
        return await reading;
      } catch (caught) {
        if (caught instanceof ListTooLong && (read > Number(start.cursor) || up < Number(start.cursor))) {
          r.sofar = { page: from, at: start, read, ...(up < Number(start.cursor) ? { up } : {}), ids: items.map((i) => i.id) };
          await keep(host, key, r, true);
        }
        throw caught;
      }
    };
    while (items.length < limit && read < lots) {
      // What the page above left of this lot, by id; read again when one is gone.
      let ids: string[] | undefined = items.length === 0 && skip > 0 ? r.pages.get(from) : undefined;
      let taken = ids ? await orKeep(byIds(inTimeBrowse, ids.slice(0, limit), "released:desc")) : null;
      if (!ids || !taken) {
        const rest = (await orKeep(lot(read))).slice(skip);
        taken = rest.slice(0, limit - items.length);
        ids = rest.map((i) => i.id);
      }
      items.push(...taken);
      if (taken.length < ids.length) {
        skip += taken.length;
        r.pages.set(from + 1, ids.slice(taken.length));
      } else {
        read++;
        skip = 0;
      }
    }
    if (start.about) {
      // The end where the count says it is; come sooner, the page is the list's last Scenes.
      const want = Math.min(limit, Math.max(0, total() - (from - 1) * limit));
      for (; read >= lots && up >= 0 && items.length < want; up--) {
        const scenes = await orKeep(lot(up));
        items.unshift(...(up === Number(start.cursor) ? scenes.slice(0, start.skip) : scenes).slice(-(want - items.length)));
      }
      items = items.slice(0, want);
    }
    at = read < lots ? { cursor: String(read), skip, phase: 1, ...(start.about ? { about: true as const } : {}) } : null;
    // Only a page read through from the first says where the list ends.
    if (at || !start.about) known[from] = at;
    if (!at && !start.about) {
      r.total = (from - 1) * limit + items.length;
      r.exact = true;
    }
  }
  if (from <= page) items = [];
  delete r.sofar;
  await keep(host, key, r, true);
  const shown = (page - 1) * limit + items.length;
  return { count: r.exact ? r.total : Math.max(count, items.length > 0 ? shown + (at ? 1 : 0) : 0), items };
}

/**
 * A page in random order, the same for the same seed and page. The library, and a list that keeps
 * `SPREAD_MIN_SHARE` of it, or of the dates it asks, by `spreadPage`; any other is read once and
 * shuffled (`shuffledPage`). Neither repeats a Scene on a later page. Null for a list with an age
 * that neither way answers in time, which the caller pages newest first.
 */
async function randomPage(
  host: Host,
  browse: Browse,
  query: KindBrowseQuery,
  page: number,
  limit: number,
  seed: number,
  counts: SceneCounts | null | undefined,
  lib: Library | undefined,
  walkFrom: number,
  options: PageOptions,
): Promise<{ count: number; items: Item[] } | null> {
  const { answerBy, featured, hiding, leftOut } = options;
  const base: KindBrowseQuery = { ...query, sort: "released:desc" };
  const aged = asksAge(query);
  // The query as the Scene counts know it: an age that is the Featured Performers' is estimated
  // and counted from the tally, as any facet is; another's narrows no estimate, so its share is not known.
  const counted = agesCounted(query, featured);
  const tallied = !aged || countsKnowAge(query, featured);
  const filtered = aged || Object.keys(query.anyGroups ?? {}).length > 0 || !onlyLeavesOut(query);
  const least = Math.min(walkFrom, SHUFFLE_ALL_UPTO);
  const stamp = `${lib?.stamp ?? ""}|${hiding ?? ""}`;
  // Few enough to be read whole, as far as the counts tell: a range of dates they know by the year alone.
  const upper = lib && tallied ? estimateScenes({ ...counted, facets: { ...counted.facets, released: [] } }, counts, lib) : null;
  const few = filtered && upper !== null && (upper <= least || upper / lib!.scenes < SPREAD_MIN_SHARE);
  const spread = etherOnly(query) || few || (filtered && !lib) ? null : await placesToRead(host, browse);
  /** Sized by a trial: Ether is asked no total of it, here or as it is shuffled. */
  let guessed = false;
  if (spread) {
    const visible = filtered ? lib!.scenes : await visibleScenes(host);
    const ranges = releasedRanges(query);
    const dates: [number, number] | undefined = ranges ? [Math.min(...ranges.map((r) => r[0])), Math.max(...ranges.map((r) => r[1]))] : undefined;
    const places = dates ? placesWithin(spread.places, dates) : spread.places;
    const apart = visible / spread.places.length;
    const among = places.length * apart;
    const passes = matcher(query);
    const near = `${hiding ?? ""}|${spread.stamp}`;
    const tried = async (tries: number) => among * (await triedShare(host, browse, spread, places, JSON.stringify({ tried: query }), near, tries, passes));
    let all = visible;
    let leastShare = SPREAD_MIN_SHARE;
    if (filtered && among > 0) {
      if (upper !== null && !ranges) all = await walkCount(counted, counts!, lib!, (q) => exactCount(host, q), walkFrom);
      else if (aged) {
        // A trial may say half of what a list keeps, seldom less. A small list goes this way too: read whole it would be cut at its newest 1,000 (`toShuffle`).
        all = Math.round(await tried(TRIES_AGED));
        guessed = true;
      } else {
        // Counted by Ether unless it reads too many rows for it, those a Rule hides among them: a trial
        // cannot tell 3,000 Scenes from 4,000, nor one in 50 from one in 80.
        const many = counts!.scenes > walkFrom;
        const tooMany = many && ((await tried(TRIES)) / among) * counts!.scenes > walkFrom;
        const n = tooMany ? null : await countOnce(host, query, lib!, hiding ?? "", many);
        all = n ?? Math.round(await tried(TRIES));
        guessed = n === null;
      }
      if (guessed) leastShare /= 2;
      // Few enough to be read whole.
      else if (all <= least) all = 0;
    }
    const count = lessLeftOut(Math.max(0, all - (await excludedHits(browse, query))), leftOut);
    const share = among > 0 ? Math.min(1, count / among) : 0;
    if (all > 0 && share >= leastShare) {
      const listed = listsWith(leftOut);
      const { stashId = [], ...excludeFacets } = query.excludeFacets ?? {};
      const none = JSON.stringify({ random: seed, query: { ...query, excludeFacets }, limit });
      const some = stashId.length > 0 || leftOut !== undefined;
      const key = some ? JSON.stringify({ random: seed, query, limit, leftOut: leftOut?.key }) : none;
      const of: SpreadList = { places, dates, apart, share, keeps: (item) => listed(item) && passes(item), count, key, ...(some ? { without: { none, some: `${none}|some` } } : {}), stamp: near };
      try {
        return await spreadPage(host, browse, spread, of, page, limit, seed, answerBy);
      } catch (caught) {
        if (!refusedCursor(caught)) throw caught;
        cursors(host).seeking = false;
      }
    }
  }
  // An age beside a Tag, Performer or Studio of many Scenes is one Ether does not list in time
  // (`sceneList`): the list's own page.
  if (aged && lib && positiveTerms(query).length > 0 && (estimateScenes(agesCounted(query), counts, lib) ?? 0) > walkFrom) return null;
  return shuffledPage(host, browse, base, page, limit, seed, aged || guessed, stamp, options);
}

/**
 * A page of Scenes in the order a plan gives (`ScenePlan.order`), few enough for one browse (by
 * `stashId`: at most 256 less the filter's other facet values; more go by `pageAmong`): Ether
 * returns them, the rest of the filter applied, and they are put back in that order here.
 */
export async function findScenesInOrder(host: Host, query: KindBrowseQuery, order: string[], page: number, perPage: number): Promise<{ count: number; items: Item[] }> {
  const browse = browser(host);
  const result = await browse({ ...query, limit: MAX_PER_PAGE, total: "none" });
  const byId = new Map(result.items.map((i) => [i.id, i]));
  const all = order.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  const limit = Math.max(1, Math.min(MAX_PER_PAGE, perPage < 0 ? MAX_PER_PAGE : perPage || 25));
  const start = (Math.max(1, page) - 1) * limit;
  return { count: all.length, items: all.slice(start, start + limit) };
}
