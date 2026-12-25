// StashDB's Scope and the Recent days (ADR-0009; docs/stashdb-scopes/spec.md, "Scopes").
//
// - **The Scope** (`stashdbScope`, the StashDB tab, first): the whole of StashDB, from a year on
//   (`importFromYear`), or Last N days. **No default**: Ether stores a declared default with
//   the settings (`NonSecretSettings`, `internal/plugins/settings_public.go`, v0.4.1), which would
//   hide an unanswered choice. The schema declares `null` (#90): Ether then serves an unset Scope as
//   null, and stores null on a save, read as unset. The null keeps Ether's jump to a hidden setting
//   working: a field whose `visibleWhen` names an absent one leaves no pointer to it (`SchemaField`,
//   `web/src/pages/settings/SchemaForm.tsx`; `SettingFocus.tsx`, v0.4.1). With a
//   StashDB key and no Scope chosen, or "From a year on" with the year 0, nothing is built
//   (`catalogueWanted`), Build the Catalogue says which of the two is missing, and Needs attention
//   says the same (`stashdb-scope-unchosen`, `status/attention.ts`). A Scope cleared after a build is the same: the
//   sync stops, and the removal task keeps every StashDB Scene held.
// - **The Recent days** (`recentDays` for StashDB, `theporndbRecentDays` for ThePornDB): 0 to 365,
//   30 as installed (the schema's default, since Ether's drawer cannot leave a number empty, and
//   unset reads the same). StashDB on Last N days builds the Scenes dated within `recentDays`
//   (the Scope's date, `recentFrom`, rolling forward a day each day); ThePornDB walks
//   `theporndbRecentDays` always (`theporndb/widening.ts`). 0: no recent Scenes from that source.

import type { Host } from "../host.ts";
import { instanceMemory } from "../instance-memory.ts";
import { reasonOf } from "../ether-error.ts";

/** The StashDB tab setting choosing StashDB's Scope. */
export const SCOPE_SETTING = "stashdbScope";
/** The setting's values. */
export const SCOPE_KINDS = { whole: "whole", fromYear: "fromYear", recent: "recent" } as const;
/** "StashDB's days to import", for StashDB. */
export const RECENT_DAYS_SETTING = "recentDays";
/** "ThePornDB's days to import", for ThePornDB. */
export const THEPORNDB_RECENT_DAYS_SETTING = "theporndbRecentDays";
/** The Recent days while unset: the schema's default too (Ether's drawer cannot leave a number empty). */
export const DEFAULT_RECENT_DAYS = 30;
/** At most this many Recent days: a ThePornDB day is up to about 155 requests (ADR-0008: 3,860 Scenes on 2026-12-01). */
export const MOST_RECENT_DAYS = 365;

export type StashDbScope = { kind: "whole" } | { kind: "fromYear"; year: number } | { kind: "recent"; days: number };

/** The year of "From a year on" while unset: the schema's default too. */
export const DEFAULT_FROM_YEAR = 2020;
/** The years a save may choose (`yearRefused`). */
const YEARS = { least: 1900, most: 2100 } as const;

/**
 * Where Test and the messages send the Owner, to press Build the Catalogue above all: Ether's guided
 * set-up, which can be opened again at any time (`InstalledPluginDrawer.tsx`; its row reads Plugin
 * setup, or Continue setup while a step is open). Not the Status page:
 * Ether keeps plugin pages out of its menu (`upstream/contract.md`, "Plugin setup"). The StashDB tab
 * names it too (`stashdbStartImport`, `settings.schema.json`).
 */
export const SETUP_PLACE = "in the add-on's setup, on its Overview tab";

const year = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

const clampRecentDays = (days: number) => (Number.isFinite(days) && days >= 1 ? Math.min(Math.floor(days), MOST_RECENT_DAYS) : 0);

const recentDaysOf = (set: unknown): number => (set === undefined || set === null || set === "" ? DEFAULT_RECENT_DAYS : clampRecentDays(Number(set)));

/** The Recent days in settings for StashDB: the Owner's number, 0 for none; unset, 30. */
export const recentDaysIn = (settings: Record<string, unknown>): number => recentDaysOf(settings[RECENT_DAYS_SETTING]);

/** The Recent days in settings for ThePornDB: the Owner's number, 0 for none; unset, 30. */
export const thePornDBRecentDaysIn = (settings: Record<string, unknown>): number => recentDaysOf(settings[THEPORNDB_RECENT_DAYS_SETTING]);

/** The Scope the settings choose; null while none is chosen: unset, unknown, or "From a year on" with the year 0. */
export function scopeIn(settings: Record<string, unknown>): StashDbScope | null {
  const kind = settings[SCOPE_SETTING];
  if (kind === SCOPE_KINDS.whole) return { kind: "whole" };
  if (kind === SCOPE_KINDS.recent) return { kind: "recent", days: recentDaysIn(settings) };
  const from = kind === SCOPE_KINDS.fromYear ? year(settings.importFromYear ?? DEFAULT_FROM_YEAR) : 0;
  return from ? { kind: "fromYear", year: from } : null;
}

/** "From a year on" is chosen and the year is what is missing: the 0 Ether stored while that was its default. */
export const yearMissing = (settings: Record<string, unknown>): boolean => settings[SCOPE_SETTING] === SCOPE_KINDS.fromYear && scopeIn(settings) === null;

/** What Build the Catalogue, the wizard, the checklist and Needs attention say while no Scope is chosen; null once one is. */
export function scopeMissing(settings: Record<string, unknown>): string | null {
  if (scopeIn(settings) !== null) return null;
  return `${yearMissing(settings) ? "Set Released from (year)" : "Choose StashDB's Scope"} in the StashDB tab of settings, then press Build the Catalogue`;
}

/**
 * How long a first build of this Scope takes, to end with what it does meanwhile: a real install's
 * last 3 days took 6 s (2026-12-24), the whole of StashDB 8 hours (`build-timing.ts`). A Scope not
 * read counts as the whole.
 */
export function buildTime(scope: StashDbScope | null): string {
  if (scope?.kind === "fromYear") return `A build from ${scope.year} on can take hours`;
  if (scope?.kind === "recent") return `A build of the last ${scope.days === 1 ? "day" : `${scope.days} days`} takes minutes`;
  return "A full build takes hours";
}

/**
 * Why a save of these settings is refused, by field (`/ether/configure`): "From a year on" chosen
 * now, or its year changed, with a year no Scene has. Here and not a `min` in the schema: Ether
 * checks a declared bound on every save, a hidden field's too (`validateSettingsValues`,
 * `internal/plugins/settings_values.go`, v0.4.2-beta.10), so an install that stored the old default,
 * 0, could save nothing at all. The same settings delivered again are never refused: Ether would
 * set them aside as broken (`configureAccepted`, `install.go`).
 */
export async function yearRefused(host: Pick<Host, "settings">, incoming: Record<string, unknown>): Promise<Record<string, string>> {
  if (incoming[SCOPE_SETTING] !== SCOPE_KINDS.fromYear) return {};
  const set = year(incoming.importFromYear ?? DEFAULT_FROM_YEAR);
  if (set >= YEARS.least && set <= YEARS.most) return {};
  // Settings Ether cannot read refuse nothing.
  const before = await readSettings(host).catch(() => null);
  if (before === null || (before[SCOPE_SETTING] === SCOPE_KINDS.fromYear && year(before.importFromYear ?? DEFAULT_FROM_YEAR) === set)) return {};
  return { importFromYear: `Set a year from ${YEARS.least} to ${YEARS.most}.` };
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
 * year on, dated from its first day; Last N days, dated after `recentFrom` (none on 0 days).
 * A Scope that holds every Scene holds it whatever its date.
 */
export function inScopeByDate(scope: StashDbScope | null, dated: number | null, today: number): boolean {
  if (scopeHoldsAll(scope)) return true;
  if (dated === null) return false;
  if (scope.kind === "fromYear") return dated >= Date.UTC(scope.year, 0, 1) / 86_400_000;
  return scope.days > 0 && dated > today - scope.days;
}

/**
 * The add-on's settings. Throws when Ether cannot read them: taken as unset, a busy moment would
 * import what the Owner leaves out and drop what they keep. A step is tried again; what answers a
 * Viewer or draws a page says at its call what it goes by meanwhile.
 */
export async function readSettings(host: { settings?: { get(): Record<string, unknown> | Promise<Record<string, unknown>> } }): Promise<Record<string, unknown>> {
  try {
    return (lastRead(host as Host).settings = (await host.settings?.get()) ?? {});
  } catch (caught) {
    throw new Error(`Ether could not read the add-on's settings (${reasonOf(caught)}). Try again in a minute.`, { cause: caught });
  }
}

const lastRead = instanceMemory((): { settings: Record<string, unknown> | null } => ({ settings: null }));

/** The settings a Viewer's list goes by, which answers whatever else fails: while Ether cannot read them, those this instance read last; null when it never has. */
export const settingsForViewer = (host: Host): Promise<Record<string, unknown> | null> => readSettings(host).catch(() => lastRead(host).settings);

/** What the first build's press answers, and what the wizard and the Status page say until it moves. */
export const FIRST_BUILD_STARTS = "The StashDB build starts within 15 minutes";
/** The same of the first import with ThePornDB alone. */
export const NEW_SCENES_START = "The import from ThePornDB starts within 15 minutes";
/** With ThePornDB alone and "ThePornDB's days to import" at 0: Build's answer, and step 3's in the wizard and on Status. */
export const NO_NEW_DAYS = "ThePornDB's days to import is 0 in the ThePornDB tab: set it to import ThePornDB's newest Scenes";

/** What StashDB's Scope waits for the Owner to choose (`scopeMissing`), or null. Throws when Ether cannot read them. */
export async function stashDbScopeMissing(host: Pick<Host, "settings">): Promise<string | null> {
  return scopeMissing(await readSettings(host));
}

/** The Scope chosen (`scopeIn`); null too when the settings cannot be read. */
export const readStashDbScope = (host: Pick<Host, "settings">): Promise<StashDbScope | null> => readSettings(host).then(scopeIn, () => null);

/** Whether StashDB's Scope waits for the Owner (`stashDbScopeMissing`). */
export const stashDbScopeUnchosen = async (host: Pick<Host, "settings">): Promise<boolean> => (await stashDbScopeMissing(host)) !== null;

/** ThePornDB's Recent days, as the Owner set them (`thePornDBRecentDaysIn`). */
export async function readThePornDBRecentDays(host: Host): Promise<number> {
  return thePornDBRecentDaysIn(await readSettings(host));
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

/** How many days old an untouched StashDB Scene's date may be: the Rolling window, or StashDB's Recent days on Last N days. */
export const stashDbKeptByDateDays = (settings: Record<string, unknown>): number => {
  const scope = scopeIn(settings);
  return Math.max(rollingWindowIn(settings), scope?.kind === "recent" ? scope.days : 0);
};

/** How many days old an untouched ThePornDB Scene's date may be: the longer of the Rolling window and ThePornDB's Recent days. */
export const thePornDBKeptByDateDays = (settings: Record<string, unknown>): number => Math.max(rollingWindowIn(settings), thePornDBRecentDaysIn(settings));

/** `thePornDBKeptByDateDays` as the Owner set it. */
export async function readThePornDBKeptByDateDays(host: Host): Promise<number> {
  return thePornDBKeptByDateDays(await readSettings(host));
}

/** The Scope's date on Last N days: Scenes dated after it are within the days (`SceneScope.from`). */
export const recentFrom = (days: number, nowMs: number): string => new Date(nowMs - days * 86_400_000).toISOString().slice(0, 10);
