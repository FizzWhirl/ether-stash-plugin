// StashDB's Scope and the Recent days (ADR-0009; docs/stashdb-scopes/spec.md, "Scopes" and
// "Upgrade from v1").
//
// - **The Scope** (`stashdbScope`, the StashDB tab, first): the whole of StashDB, from a year on
//   (`importFromYear`), or Recent days only. **No default**: Ether stores a declared default with
//   the settings (`NonSecretSettings`, `internal/plugins/settings_public.go`, v0.4.1), which would
//   hide an unanswered choice. The schema declares `null` (#90): Ether then serves an unset Scope as
//   null, which Released from (year)'s `visibleWhen` can name (an absent field hides it), and
//   stores null on a save, read as unset. With a
//   StashDB key and no Scope chosen, or "From a year on" with no year, nothing is built
//   (`catalogueWanted`), Build the Catalogue says to choose, and Needs attention says the same
//   (`stashdb-scope-unchosen`, `status/attention.ts`).
// - **A v1 install** has no `stashdbScope`. One whose StashDB build has started (`catalogue/state`
//   holds a finished or a running run, the Owner pressed Build, or set-up noted a build started) reads as from a year on when
//   `importFromYear` is set, else the whole of StashDB, with nothing written. `readFilters` reads
//   an unset Scope the same way, so the `filterKey` of the inferred Scope equals the v1 one and
//   nothing is walked again. Only a fresh install, or one that never built, is asked.
// - **The Recent days** (`recentDays` for StashDB, `theporndbRecentDays` for ThePornDB): 0 to 365,
//   30 as installed (the schema's default, since Ether's drawer cannot leave a number empty, and
//   unset reads the same). StashDB on Recent days only builds the Scenes dated within `recentDays`
//   (the Scope's date, `recentFrom`, rolling forward a day each day); ThePornDB walks
//   `theporndbRecentDays` always (`theporndb/widening.ts`). Until the Owner saves settings after the
//   split (`RECENT_SPLIT_KEY`), ThePornDB falls back to `recentDays` when its key is unset or at
//   Ether's overlaid default (30). 0: no recent Scenes from that source.

import type { Host } from "../host.ts";
import { BUILD_KEY, readState } from "./job.ts";
import { readSetup } from "../status/setup.ts";

/** The What to import setting choosing StashDB's Scope. */
export const SCOPE_SETTING = "stashdbScope";
/** The setting's values. */
export const SCOPE_KINDS = { whole: "whole", fromYear: "fromYear", recent: "recent" } as const;
/** "Days of recent Scenes", for StashDB (and fallback for ThePornDB before settings are saved after splitting). */
export const RECENT_DAYS_SETTING = "recentDays";
/** "ThePornDB's days of recent Scenes", for ThePornDB. */
export const THEPORNDB_RECENT_DAYS_SETTING = "theporndbRecentDays";
/** Marks that settings have been saved since `recentDays` was split into two settings. */
export const RECENT_SPLIT_KEY = "scope/recent-split";
/** The Recent days while unset: the schema's default too (Ether's drawer cannot leave a number empty). */
export const DEFAULT_RECENT_DAYS = 30;
/** At most this many Recent days: a ThePornDB day is about 155 requests (ADR-0008: 3,860 Scenes on 2026-12-01). */
export const MOST_RECENT_DAYS = 365;

export type StashDbScope = { kind: "whole" } | { kind: "fromYear"; year: number } | { kind: "recent"; days: number };

/** What Build the Catalogue, the wizard and Needs attention say while no Scope is chosen. */
export const SCOPE_UNCHOSEN_TEXT =
  "Choose StashDB's Scope, first in the StashDB tab (the whole of StashDB, from a year on with its year, or Recent days only), then press Build the Catalogue";

const year = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

/** The Recent days in settings for StashDB: the Owner's number, 0 for none; unset, 30. */
export function recentDaysIn(settings: Record<string, unknown>): number {
  const set = settings[RECENT_DAYS_SETTING];
  if (set === undefined || set === null || set === "") return DEFAULT_RECENT_DAYS;
  const days = Number(set);
  return Number.isFinite(days) && days >= 1 ? Math.min(Math.floor(days), MOST_RECENT_DAYS) : 0;
}

/**
 * The Recent days in settings for ThePornDB: the Owner's number, 0 for none; unset, `recentDays`.
 * Before the Owner saves settings after splitting (`splitSaved` false), Ether overlays the schema
 * default (30) onto an unsaved `theporndbRecentDays`, so fall back to a saved `recentDays`.
 */
export function thePornDBRecentDaysIn(settings: Record<string, unknown>, splitSaved = true): number {
  const set = settings[THEPORNDB_RECENT_DAYS_SETTING];
  if (set === undefined || set === null || set === "") return recentDaysIn(settings);
  const days = Number(set);
  const old = settings[RECENT_DAYS_SETTING];
  const oldSet = old !== undefined && old !== null && old !== "";
  if (!splitSaved && days === DEFAULT_RECENT_DAYS && oldSet) return recentDaysIn(settings);
  return Number.isFinite(days) && days >= 1 ? Math.min(Math.floor(days), MOST_RECENT_DAYS) : 0;
}

/** Record that the Owner saved settings after `recentDays` was split into two fields. Never throws. */
export async function noteRecentDaysSplit(host: Pick<Host, "kv">): Promise<void> {
  try {
    await host.kv.put(RECENT_SPLIT_KEY, "1");
  } catch {
    // Storage failing: fallback continues until the next save.
  }
}

/**
 * The Scope the settings choose; an unset (or unknown) choice read as v1 read it: from a year on
 * when a year is set, else the whole. Null for "From a year on" with no year.
 */
export function scopeIn(settings: Record<string, unknown>): StashDbScope | null {
  const kind = settings[SCOPE_SETTING];
  if (kind === SCOPE_KINDS.whole) return { kind: "whole" };
  if (kind === SCOPE_KINDS.recent) return { kind: "recent", days: recentDaysIn(settings) };
  const from = year(settings.importFromYear);
  if (kind === SCOPE_KINDS.fromYear) return from ? { kind: "fromYear", year: from } : null;
  return from ? { kind: "fromYear", year: from } : { kind: "whole" };
}

/**
 * Whether StashDB's Scope `now` leaves out Scenes `before` kept, by its date: the whole (or none
 * chosen) to from a year or Recent days, a year to a later year or to Recent days, fewer Recent days.
 * The one copy of the rule: the removal task's pass at once (`scope/removal.ts`) and the walk a
 * narrowing does not make (`filters.ts` `onlyScopeDateNarrowed`) read it.
 */
export function scopeNarrowed(before: StashDbScope | null, now: StashDbScope | null): boolean {
  if (now === null || now.kind === "whole") return false;
  if (before === null || before.kind === "whole") return true;
  if (before.kind === "fromYear") return now.kind === "recent" || now.year > before.year;
  return now.kind === "recent" && now.days < before.days;
}

/** Whether this Scope holds every StashDB Scene: the whole of StashDB, or none chosen yet. The one copy of "StashDB is not whole". */
export const scopeHoldsAll = (scope: StashDbScope | null): scope is null | { kind: "whole" } => scope === null || scope.kind === "whole";

/** Whether every StashDB Scene is in the Scope the settings choose (`scopeHoldsAll`). */
export const stashDbAllKept = (settings: Record<string, unknown>): boolean => scopeHoldsAll(scopeIn(settings));

/**
 * Whether a StashDB Scene dated on UTC day `dated` (null: undated) is in the Scope by its date on
 * UTC day `today`, as the build reads the Scope's date (`recentFrom`, `catalogue/job.ts`): from a
 * year on, dated from its first day; Recent days only, dated after `recentFrom` (none on 0 days).
 * A Scope that holds every Scene holds it whatever its date.
 */
export function inScopeByDate(scope: StashDbScope | null, dated: number | null, today: number): boolean {
  if (scopeHoldsAll(scope)) return true;
  if (dated === null) return false;
  if (scope.kind === "fromYear") return dated >= Date.UTC(scope.year, 0, 1) / 86_400_000;
  return scope.days > 0 && dated > today - scope.days;
}

/** Whether the Owner made a choice: a known `stashdbScope`. */
const chosenIn = (settings: Record<string, unknown>) => Object.values(SCOPE_KINDS).includes(settings[SCOPE_SETTING] as never);

/** The add-on's settings, or null when Ether cannot read them. */
export async function readSettings(host: Pick<Host, "settings">): Promise<Record<string, unknown> | null> {
  try {
    return ((await host.settings?.get()) ?? {}) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Whether StashDB's build has started on this install: a run finished or under way, Build pressed,
 * or set-up's record of a build started (`status/setup.ts`), each written only once a Scope is chosen
 * from now on, and by every v1 install that built.
 */
async function buildStarted(host: Host): Promise<boolean> {
  const state = await readState(host);
  if (state.lastFinished !== null || state.run !== null) return true;
  if ((await host.kv.get(BUILD_KEY)) === "yes") return true;
  return (await readSetup(host.kv)).buildStarted !== undefined;
}

/**
 * Whether StashDB's Scope waits for the Owner: no choice on an install whose build never started,
 * or "From a year on" with no year. Unread settings wait for nothing (the Scope then reads as the
 * filters read it).
 */
export async function stashDbScopeUnchosen(host: Host): Promise<boolean> {
  const settings = await readSettings(host);
  if (!settings) return false;
  if (chosenIn(settings)) return scopeIn(settings) === null;
  return !(await buildStarted(host).catch(() => true));
}

/** StashDB's Recent days, as the Owner set them (`recentDaysIn`); unread settings: the default. */
export async function readRecentDays(host: Host): Promise<number> {
  return recentDaysIn((await readSettings(host)) ?? {});
}

/** ThePornDB's Recent days, as the Owner set them (`thePornDBRecentDaysIn`); unread settings: the default. */
export async function readThePornDBRecentDays(host: Host): Promise<number> {
  const settings = (await readSettings(host)) ?? {};
  const splitSaved = (await Promise.resolve(host.kv.get(RECENT_SPLIT_KEY)).catch(() => null)) !== null;
  return thePornDBRecentDaysIn(settings, splitSaved);
}

/** "Keep untouched Scenes for (days)": the Rolling window (`scope/removal.ts`). */
export const KEEP_UNTOUCHED_SETTING = "keepUntouchedDays";
/** At most this many days. */
export const MOST_KEEP_DAYS = 365;

/** The Rolling window while unset, or 0 (an earlier build's empty field, which Ether's drawer shows as 0). */
export const DEFAULT_KEEP_DAYS = 30;

/** The Rolling window in days: the Owner's number, 1 to 365; unset or 0, 30. */
export function rollingWindowIn(settings: Record<string, unknown>): number {
  const set = settings[KEEP_UNTOUCHED_SETTING];
  const days = set === undefined || set === null || set === "" ? NaN : Number(set);
  return Number.isFinite(days) && days >= 1 ? Math.min(Math.floor(days), MOST_KEEP_DAYS) : DEFAULT_KEEP_DAYS;
}

/**
 * How many days old an untouched Scene's date may be and still keep it: the longer of the Rolling
 * window and the source's Recent days (a shorter window would remove what the next walk brings back).
 */
export const keptByDateDays = (settings: Record<string, unknown>): number => Math.max(rollingWindowIn(settings), recentDaysIn(settings));

/** How many days old an untouched StashDB Scene's date may be: the Rolling window, or StashDB's Recent days on Recent days only. */
export const stashDbKeptByDateDays = (settings: Record<string, unknown>): number => {
  const scope = scopeIn(settings);
  return Math.max(rollingWindowIn(settings), scope?.kind === "recent" ? scope.days : 0);
};

/** How many days old an untouched ThePornDB Scene's date may be: the longer of the Rolling window and ThePornDB's Recent days. */
export const thePornDBKeptByDateDays = (settings: Record<string, unknown>, splitSaved = true): number =>
  Math.max(rollingWindowIn(settings), thePornDBRecentDaysIn(settings, splitSaved));

/** `keptByDateDays` as the Owner set it; unread settings: the defaults. */
export async function readKeptByDateDays(host: Host): Promise<number> {
  return keptByDateDays((await readSettings(host)) ?? {});
}

/** `thePornDBKeptByDateDays` as the Owner set it; unread settings: the defaults. */
export async function readThePornDBKeptByDateDays(host: Host): Promise<number> {
  const settings = (await readSettings(host)) ?? {};
  const splitSaved = (await Promise.resolve(host.kv.get(RECENT_SPLIT_KEY)).catch(() => null)) !== null;
  return thePornDBKeptByDateDays(settings, splitSaved);
}

/** The Scope's date on Recent days only: Scenes dated after it are within the days (`SceneScope.from`). */
export const recentFrom = (days: number, nowMs: number): string => new Date(nowMs - days * 86_400_000).toISOString().slice(0, 10);
