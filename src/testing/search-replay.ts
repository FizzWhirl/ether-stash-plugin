// Replaying search orders over recorded indexer answers (docs/research/release-matching.md,
// "Search order, replayed"). For tests and `scripts/replay-search-orders.ts` only: never bundled.
//
// A recorded Scene holds every search any order might make, each with the release names it
// returned (only those that Match the Scene, or packs that may hold it, are kept) and, for the
// Scenes searched one at a time, what the search cost. An order is a list of waves of searches
// (one search per wave is one at a time; a wave runs its searches together). Replaying it stops at
// the first wave after which a matching release **plays now** (an NZB, or a torrent the debrid
// service holds), or a pack known to hold the Scene was found; the time is each wave's slowest
// search, a debrid check after a wave that found torrents, and a pack's listing.

import type { ReleaseFile } from "../host.ts";
import type { SceneFacts } from "../matching/rule-f.ts";
import { isPackFor, matchFile } from "../playback/pack-rule.ts";

/** One release an indexer answered: its name, size, Usenet or torrent, and whether debrid holds it. */
export interface ReplayResult {
  title: string;
  size: number;
  usenet: boolean;
  cached: boolean;
}

export interface ReplaySearch {
  /** What the search cost, when it was measured alone and not answered from a cache. */
  ms?: number;
  /** Made only by the second pass, for this idea of the naming study. */
  idea?: string;
  results: ReplayResult[];
}

export interface ReplayScene {
  set: string;
  facts: SceneFacts;
  /** Keyed by `queryKey`. */
  searches: Record<string, ReplaySearch>;
}

/** A performer's packs whose files were listed: a pack lead naming her is a hit when they hold the Scene. */
export interface ListedPacks {
  performer: string;
  files: ReleaseFile[];
}

export interface Costs {
  /** A search not measured (or answered from a cache): the typical uncached search. */
  searchMs: number;
  /** Asking the debrid service which torrents it holds. */
  debridMs: number;
  /** Listing a pack's files (an NZB grab). */
  listingMs: number;
  /**
   * How much each further search in a wave slows it (0: a wave costs its slowest search; 1: as
   * slow as running them one at a time). The recording cannot measure it; see the sensitivity rows.
   */
  contention?: number;
}

/** A search in an order: a whole-release search, or (`pack: true`) a search for packs. */
export interface Step {
  query: string;
  pack?: boolean;
  /** One of the Scene's own searches (`findReleases`), as opposed to the pack job's. */
  own?: boolean;
}

/** An order: waves of searches, each wave run together. */
export type Order = (facts: SceneFacts) => Step[][];

/** Searches that are the same to an indexer are the same here: lowercase words, `'s`, `&` and dots aside. */
export function queryKey(query: string): string {
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 || /\d/.test(w))
    .join(" ");
}

const playsNow = (r: ReplayResult) => r.usenet || r.cached;

/** Whether a performer's listed packs hold the Scene (by the in-pack rule), remembered: it reads up to 1,600 files. */
const held = new WeakMap<SceneFacts, Map<ListedPacks, boolean>>();
function holds(facts: SceneFacts, packs: ListedPacks): boolean {
  let known = held.get(facts);
  if (!known) held.set(facts, (known = new Map()));
  if (!known.has(packs)) known.set(packs, matchFile(facts, packs.files) !== null);
  return known.get(packs)!;
}

/** `matches`, remembered per Scene and name: an order comparison asks the same question many times. */
export function remembered(matches: (facts: SceneFacts, name: string) => boolean): (facts: SceneFacts, name: string) => boolean {
  const answers = new WeakMap<SceneFacts, Map<string, boolean>>();
  return (facts, name) => {
    let known = answers.get(facts);
    if (!known) answers.set(facts, (known = new Map()));
    if (!known.has(name)) known.set(name, matches(facts, name));
    return known.get(name)!;
  };
}

export interface Outcome {
  /** Milliseconds to a release that plays now, or null when the order found none. */
  ms: number | null;
  searches: number;
  /** Found through a pack known to hold the Scene. */
  viaPack: boolean;
  /** A pack that may hold the Scene was found but its files are unknown (not counted as found). */
  packLead: boolean;
  /** Searches the recording does not have (counted as finding nothing). */
  unrecorded: number;
}

export function replay(
  scene: ReplayScene,
  order: Order,
  matches: (facts: SceneFacts, name: string) => boolean,
  costs: Costs,
  listed: ListedPacks[] = [],
  /**
   * The own searches stop at the first that finds any match, playable or not (`findReleases`
   * before 2026-11-21); the rest of the order (packs) still runs when nothing plays.
   */
  ownStopsOnAnyMatch = false,
): Outcome {
  const facts = scene.facts;
  let ms = 0;
  let searches = 0;
  let unrecorded = 0;
  let packLead = false;
  const done = new Set<string>();
  let ownOver = false;
  for (const wave of order(facts)) {
    const fresh = wave.filter((s) => !done.has(`${s.pack ? "p" : "r"}:${queryKey(s.query)}`) && !(ownOver && s.own));
    if (fresh.length === 0) continue;
    let slowest = 0;
    let torrents = false;
    let playable = false;
    let packHit = false;
    let matched = false;
    for (const step of fresh) {
      done.add(`${step.pack ? "p" : "r"}:${queryKey(step.query)}`);
      searches++;
      const recorded = scene.searches[queryKey(step.query)];
      if (!recorded) unrecorded++;
      slowest = Math.max(slowest, recorded?.ms ?? costs.searchMs);
      for (const r of recorded?.results ?? []) {
        if (step.pack) {
          if (!isPackFor(facts, r.title) || !(r.usenet || r.cached)) continue;
          const holding = listed.filter((p) => r.title.toLowerCase().includes(p.performer.toLowerCase()));
          if (holding.some((p) => holds(facts, p))) packHit = true;
          else packLead = true;
        } else if (matches(facts, r.title)) {
          matched = true;
          if (!r.usenet) torrents = true;
          if (playsNow(r)) playable = true;
        }
      }
    }
    ms += slowest * (1 + (costs.contention ?? 0) * (fresh.length - 1)) + (torrents ? costs.debridMs : 0);
    if (playable) return { ms, searches, viaPack: false, packLead, unrecorded };
    if (packHit) return { ms: ms + costs.listingMs, searches, viaPack: true, packLead, unrecorded };
    if (ownStopsOnAnyMatch && matched && fresh.every((s) => s.own)) ownOver = true;
  }
  return { ms: null, searches, viaPack: false, packLead, unrecorded };
}

export interface Score {
  scenes: number;
  /** Share of all Scenes with a release that plays within `windowMs` (Ether's Play retry window). */
  inWindow: number;
  /** Median and 90th percentile time to a playable release, over the Scenes found. */
  medianMs: number;
  p90Ms: number;
  /** Share of all Scenes found at all. */
  found: number;
  /** Mean searches per Scene. */
  searches: number;
  /** Scenes where only an unlisted pack was found. */
  packLeads: number;
  viaPack: number;
  unrecorded: number;
}

export const PLAY_WINDOW_MS = 25_000;

export function score(outcomes: Outcome[], windowMs = PLAY_WINDOW_MS): Score {
  const times = outcomes.flatMap((o) => (o.ms === null ? [] : [o.ms])).sort((a, b) => a - b);
  const at = (q: number) => (times.length === 0 ? Infinity : times[Math.min(times.length - 1, Math.floor(q * times.length))]!);
  return {
    scenes: outcomes.length,
    inWindow: times.filter((t) => t <= windowMs).length / outcomes.length,
    medianMs: at(0.5),
    p90Ms: at(0.9),
    found: times.length / outcomes.length,
    searches: outcomes.reduce((n, o) => n + o.searches, 0) / outcomes.length,
    packLeads: outcomes.filter((o) => o.ms === null && o.packLead).length,
    viaPack: outcomes.filter((o) => o.viaPack).length,
    unrecorded: outcomes.reduce((n, o) => n + o.unrecorded, 0),
  };
}

/** Speed first: more Scenes within the window, then a lower median, then more found. Negative when `a` is better. */
export function compareScores(a: Score, b: Score): number {
  const close = (x: number, y: number) => Math.abs(x - y) < 1e-9;
  if (!close(a.inWindow, b.inWindow)) return b.inWindow - a.inWindow;
  if (a.medianMs !== b.medianMs) return a.medianMs - b.medianMs;
  if (!close(a.found, b.found)) return b.found - a.found;
  return a.p90Ms - b.p90Ms;
}

/** The recorded harvest as `test/fixtures/search-harvest-2026-11-21.json` stores it. */
export interface HarvestFixture {
  costs: Costs;
  names: string[];
  scenes: {
    set: string;
    label?: string;
    facts: SceneFacts;
    /** `idea`: a search only the second pass made (the naming study's ideas), by idea. */
    searches: Record<string, { ms?: number; idea?: string; r: [number, number, number, number][] }>;
  }[];
}

export function replayScenes(fixture: HarvestFixture): ReplayScene[] {
  return fixture.scenes.map((s) => ({
    set: s.set,
    facts: s.facts,
    searches: Object.fromEntries(
      Object.entries(s.searches).map(([key, v]) => [
        key,
        {
          ...(v.ms !== undefined ? { ms: v.ms } : {}),
          ...(v.idea !== undefined ? { idea: v.idea } : {}),
          results: v.r.map(([name, size, usenet, cached]) => ({ title: fixture.names[name]!, size, usenet: usenet === 1, cached: cached === 1 })),
        },
      ]),
    ),
  }));
}

/**
 * How much parallel searches slow each other is not in the recording (its parallel Scenes ran many
 * at once, so their times say nothing about a wave of a few). An order is scored at each of these.
 */
export const CONTENTIONS = [0, 0.25, 0.5, 1];

export interface RobustScore {
  /** `inWindow` at each of `CONTENTIONS`, and their mean. */
  inWindow: number[];
  meanInWindow: number;
  /** The full score with waves costing their slowest search (no contention). */
  free: Score;
}

export function robustScore(
  scenes: ReplayScene[],
  order: Order,
  matches: (facts: SceneFacts, name: string) => boolean,
  costs: Costs,
  listed: ListedPacks[] = [],
  ownStopsOnAnyMatch = false,
): RobustScore {
  const at = (contention: number) => score(scenes.map((s) => replay(s, order, matches, { ...costs, contention }, listed, ownStopsOnAnyMatch)));
  const scores = CONTENTIONS.map(at);
  const inWindow = scores.map((s) => s.inWindow);
  return { inWindow, meanInWindow: inWindow.reduce((a, b) => a + b, 0) / inWindow.length, free: scores[0]! };
}

/**
 * Speed first: the mean share within the Play window over `CONTENTIONS`, then (no contention) the
 * median and 90th percentile time, then the share found. Negative when `a` is better.
 */
export function compareRobust(a: RobustScore, b: RobustScore): number {
  if (Math.abs(a.meanInWindow - b.meanInWindow) > 1e-9) return b.meanInWindow - a.meanInWindow;
  if (a.free.medianMs !== b.free.medianMs) return a.free.medianMs - b.free.medianMs;
  if (a.free.p90Ms !== b.free.p90Ms) return a.free.p90Ms - b.free.p90Ms;
  return b.free.found - a.free.found;
}

/** Riley Reid's packs listed live (`test/fixtures/riley-reid-packs-2026-11-21.json`) as `ListedPacks`. */
export function rileyListedPacks(fixture: { packs: { files: [number, string, number][] }[] }): ListedPacks[] {
  return [{ performer: "Riley Reid", files: fixture.packs.flatMap((p) => p.files.map(([index, path, size]) => ({ index, path, size }))) }];
}
