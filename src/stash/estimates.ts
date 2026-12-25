// How many Scenes a list holds: Ether's exact count where that is cheap, else an estimate from the
// Scene counts (`counts.ts`), which also says how the list is best read (`paging.ts`,
// `random-scenes.ts`).

import { changeStamp } from "../catalogue/scene-writes.ts";
import { ITEM_SHAPE } from "../catalogue/item.ts";
import { readState } from "../catalogue/state.ts";
import type { Host, KindBrowseQuery } from "../host.ts";
import { instanceMemory } from "../instance-memory.ts";
import { LOCAL_FILE_FIELD } from "../local/file-marks.ts";
import { asksOfHidden, hidingStamp } from "../local/hidden.ts";
import { agesCounted } from "./age-query.ts";
import { COUNTED_FIELDS, LENGTH_MAX, LENGTH_STEP, LOOK_FIELDS, parseSpan, type SceneCounts } from "./counts.ts";
import { exactKey, knownCount, rememberCount, viewerScope } from "./exact.ts";
import { browser } from "./scene-browse.ts";

/** A list estimated above this many Scenes is walked rather than browsed by its facets. */
export const WALK_FROM = 20_000;

/** A Performer's Scenes, at most, as far as choosing how to ask (the most in StashDB is about 3,000). */
const PERFORMER_SCENES = 3000;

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
   * What an exact count holds for (`exact.ts`): Ether's library size, the catalogue job's last
   * finished run and the last Scene written or removed (`changeStamp`). Absent for a library given by a caller (tests): counts are then not remembered.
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
  let changed = "?";
  try {
    changed = await changeStamp(host);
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
  const value = { scenes, shaped, stamp: `${scenes}|${finished}|${changed}` };
  heldLibraries(host).set(viewer, { at: Date.now(), value });
  return value;
}

/**
 * Whether Ether's total for the Viewer is still `lib`'s: one browse, as `libraryOf` asks it (its
 * own tally with no Rule; with one, a count Ether keeps for a minute). Asked only before a list's
 * count is kept as exact, or when a remembered page lost Scenes.
 */
export async function libraryHolds(host: Host, lib: Library): Promise<boolean> {
  try {
    const page = await browser(host)({ sort: "released:desc", limit: 1, total: "exact" });
    return page.total === undefined || page.total === lib.scenes;
  } catch {
    return true;
  }
}

/** Forgets the Viewer's held library: the next `libraryOf` asks Ether again. */
export function dropLibrary(host: Host) {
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
export function countKey(q: KindBrowseQuery, hiding: string): string {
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
export function releasedRanges(q: KindBrowseQuery): [number, number][] | null {
  const ranges = (q.facets?.released ?? []).flatMap((r) => {
    const m = RANGE.exec(r);
    return m ? [[Number(m[1]), Number(m[2])] as [number, number]] : [];
  });
  return ranges.length > 0 ? ranges : null;
}

const YEAR_S = (y: number) => Date.UTC(y, 0, 1) / 1000;

/** Scenes released in [lo, hi], from the per-year counts, a year's share by its days. */
export function scenesBetween(counts: SceneCounts, lo: number, hi: number, lib: Library = countsLibrary(counts)): number {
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
export const positiveTerms = (q: KindBrowseQuery): [string, string[]][] =>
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
