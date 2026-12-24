// Both keys (ADR-0008, spec "Both keys"; grilling notes 4): StashDB is the record, and ThePornDB
// fills only what StashDB lacks. Every keep of ThePornDB Scenes (`keep.ts`: a Favourite's walk, the recent-release feed, a Viewer's search or opened page, the sync)
// asks here which of them StashDB holds, and leaves those out, so no Scene shows twice.
//
// - **The same Studio across sources** is `studio-pairs.ts`'s rule, asked once a week a Studio.
// - **A StashDB Scene Matches a ThePornDB Scene** (`stashDbSceneMatches`) when it is the paired
//   Studio's, on the same release date, with a Performer in common by name or alias; when either
//   lists no Performers, by the same title instead. Only the paired Studio's Scenes are read
//   (`studioScenesFrom`), page by page from the oldest day not read yet until every day asked is
//   read whole, so a ThePornDB Studio StashDB does not hold costs no Scene request at all.
// - **A Studio of the same name at another address** (`nameOnly`, #154) may be another Studio, so
//   only a Scene surely the same counts: Performers named on both sides, one in common, and the
//   title the same too (`surelySame`). Its other Scenes are kept.
// - **Favouriting either covers both:** a Favourite ThePornDB Studio's walk keeps its gaps, and a
//   Favourite StashDB Studio has the same Studio found on ThePornDB (`thePornDBStudioOf`) and its
//   gaps walked too (`history.ts`).
// - **StashDB cannot be asked:** the error is thrown, and the caller keeps nothing this time (a
//   walk asks the page again, `refusals.ts`): keeping it could show the Scene twice. A Viewer's
//   request (`partly`) keeps what StashDB answered for and leaves out the rest (`unchecked`).
//
// Later tickets build on these two rules: Tags (#15), Performers (#16, `performer-pairs.ts`) and the Merge when StashDB's
// key comes later (#17).

import { sourceOfId } from "../catalogue/scene-id.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import type { Host } from "../host.ts";
import { askTogether } from "../http-many.ts";
import { plain, sameTitle } from "../matching/fold-name.ts";
import type { StashScene } from "../stashdb/client.ts";
import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import { stashdbSource } from "../stashdb/source.ts";
import { freshStashDbStudios, stashDbStudiosOf, type StudioPairing } from "./studio-pairs.ts";

/** StashDB Scenes read a request when looking for the ones some ThePornDB Scenes Match. */
const STASHDB_PAGE = 25;

/** A Scene's Performers by every name they go by in it (name, aliases, credited as). */
const performerNames = (s: StashScene) =>
  new Set(s.performers.flatMap(({ as, performer }) => [performer.name, ...(performer.aliases ?? []), ...(as ? [as] : [])]).map(plain).filter((n) => n !== ""));

/**
 * Whether this StashDB Scene is the same as this ThePornDB Scene: of the StashDB Studio the
 * ThePornDB Studio pairs with (`stashStudioId`), released the same day, with a Performer in common;
 * when either lists no Performers, with the same title.
 */
export function stashDbSceneMatches(tpdb: StashScene, stash: StashScene, stashStudioId: string): boolean {
  if (stash.deleted || stash.studio?.id !== stashStudioId) return false;
  if (!tpdb.release_date || tpdb.release_date !== stash.release_date) return false;
  const ours = performerNames(tpdb);
  const theirs = performerNames(stash);
  if (ours.size > 0 && theirs.size > 0) return [...ours].some((n) => theirs.has(n));
  return sameTitle(tpdb.title, stash.title);
}

/** A Match that also has the same title, with Performers named on both sides: the same Scene even when only the Studios' names agree. */
const surelySame = (tpdb: StashScene, match: StashScene): boolean => tpdb.performers.length > 0 && match.performers.length > 0 && sameTitle(tpdb.title, match.title);

/** What StashDB holds of some ThePornDB Scenes. */
export interface StashDbHolds {
  /** The ThePornDB Scenes a StashDB Scene Matches, by id; of a Studio paired `nameOnly`, those with one surely the same (`surelySame`). */
  scenes: Set<string>;
  /** Every StashDB Scene that Matches each of them, by the ThePornDB Scene's id: a Merge needs exactly one (`merge.ts`). */
  matches: Map<string, StashScene[]>;
  /** The ThePornDB Studios (of these Scenes) StashDB holds too, by id, to StashDB's ids. */
  studios: Map<string, string[]>;
  /** With `partly`: the ThePornDB Scenes StashDB could not be asked about, by id; none of them is in `scenes` or `matches`. */
  unchecked: Set<string>;
}

const heldNone = (): StashDbHolds => ({ scenes: new Set(), matches: new Map(), studios: new Map(), unchecked: new Set() });

/** StashDB's Catalogue source when the install has a StashDB key too; null otherwise. */
export async function stashDbBeside(host: Host): Promise<CatalogueSource | null> {
  const key = await readApiKey(host);
  return key ? stashdbSource(stashdbFor(host, key)) : null;
}

/** How `stashDbHolds` asks: the first two for Scenes read back from the Catalogue rather than from ThePornDB. */
export interface HowAsked {
  /**
   * Only Studios paired within the week (`freshStashDbStudios`), never paired again: such a Scene
   * has no Studio address to pair it by. A Studio whose pairing is older counts as unpaired.
   */
  freshPairingsOnly?: true;
  /** Which StashDB Scenes are counted as Matches, in place of `stashDbSceneMatches`; a Studio paired `nameOnly` is then not held to `surelySame`, which is the caller's to ask. */
  countsAsMatch?: (tpdb: StashScene, stash: StashScene, stashStudioId: string) => boolean;
  /** When StashDB fails on the way, answer what it said and name the rest (`StashDbHolds.unchecked`), rather than throw. */
  partly?: true;
}

/** The ThePornDB Studios of these Scenes paired within the week (`freshStashDbStudios`), by id. */
async function freshPairings(host: Host, scenes: StashScene[], now: number): Promise<Map<string, StudioPairing>> {
  const out = new Map<string, StudioPairing>();
  for (const id of new Set(scenes.map((s) => s.studio!.id))) {
    const fresh = await freshStashDbStudios(host, id, now);
    if (fresh) out.set(id, fresh);
  }
  return out;
}

/** The StashDB Scenes of the Studio `stashStudioId` that Match each of these ThePornDB Scenes, by the ThePornDB Scene's id (`stashDbHolds` says how the days are read). */
async function matchesOf(studioScenesFrom: NonNullable<CatalogueSource["studioScenesFrom"]>, stashStudioId: string, asked: StashScene[], matches: typeof stashDbSceneMatches): Promise<Map<string, StashScene[]>> {
  const out = new Map<string, StashScene[]>();
  const days = [...new Set(asked.map((s) => s.release_date!))].sort();
  let from = days[0];
  while (from !== undefined) {
    const read: StashScene[] = [];
    // The days before this one are read whole; null: every day from `from` on is.
    let readTo: string | null = null;
    for (let page = 1; ; page++) {
      const got = await studioScenesFrom(from, [stashStudioId], page, STASHDB_PAGE);
      read.push(...got.scenes);
      const last = got.scenes.at(-1)?.release_date ?? null;
      if (got.scenes.length < STASHDB_PAGE || page * STASHDB_PAGE >= got.count) break;
      if (last !== null && last > from) {
        readTo = last;
        break;
      }
    }
    const start = from;
    const whole = (d: string) => d >= start && (readTo === null || d < readTo);
    for (const s of asked) {
      const found = whole(s.release_date!) ? read.filter((t) => matches(s, t, stashStudioId)) : [];
      if (found.length > 0) out.set(s.id, found);
    }
    from = readTo === null ? undefined : days.find((d) => d >= readTo!);
  }
  return out;
}

/**
 * Which of these ThePornDB Scenes StashDB holds, and which of their Studios: nothing without a
 * StashDB key. The Studios are asked several at once (`askTogether`), then their Scenes. A paired Studio's StashDB Scenes are read in pages of `STASHDB_PAGE`, oldest first,
 * from the oldest day asked about not yet read: a pass ends once a page reaches past its first day
 * (that day, and every day before the last one read, are then whole) or the list ends, and the
 * next pass starts at the next day asked about not read whole. Throws when StashDB cannot be asked, unless `partly`.
 */
export async function stashDbHolds(host: Host, scenes: StashScene[], now: number, stashdb?: CatalogueSource | null, asked: HowAsked = {}): Promise<StashDbHolds> {
  const matches = asked.countsAsMatch ?? stashDbSceneMatches;
  const out = heldNone();
  const source = stashdb === undefined ? await stashDbBeside(host) : stashdb;
  if (!source?.studioScenesFrom || scenes.length === 0) return out;
  const ours = scenes.filter((s) => s.studio && sourceOfId(s.studio.id) === "theporndb");
  const { pairings, failed: unpaired } = asked.freshPairingsOnly ? { pairings: await freshPairings(host, ours, now), failed: undefined } : await stashDbStudiosOf(host, source, ours.map((s) => s.studio!), now);
  // Asked of each StashDB Studio it pairs with: any that holds it is enough.
  const byStudio = new Map<string, StashScene[]>();
  for (const s of ours) {
    const pairing = pairings.get(s.studio!.id);
    if (!pairing && unpaired) out.unchecked.add(s.id);
    const ids = pairing?.ids ?? [];
    if (ids.length > 0) out.studios.set(s.studio!.id, ids);
    if (s.release_date) for (const id of ids) byStudio.set(id, [...(byStudio.get(id) ?? []), s]);
  }
  const unread = new Map(byStudio);
  const { failed } = await askTogether([...byStudio], ([stashStudioId, theirs]) => matchesOf(source.studioScenesFrom!, stashStudioId, theirs, matches), ([stashStudioId], matched) => {
    unread.delete(stashStudioId);
    for (const [id, found] of matched) {
      out.scenes.add(id);
      const known = out.matches.get(id) ?? [];
      out.matches.set(id, [...known, ...found.filter((t) => !known.some((k) => k.id === t.id))]);
    }
  });
  const failure = unpaired ?? failed;
  if (failure && !asked.partly) throw failure.reason;
  for (const s of [...unread.values()].flat()) out.unchecked.add(s.id);
  // One Match found says nothing of the Studios of its name not read.
  for (const id of out.unchecked) {
    out.scenes.delete(id);
    out.matches.delete(id);
  }
  // Read of every Studio of the name first, so a Match in another of them still counts against a Merge.
  if (!asked.countsAsMatch) {
    for (const [id, found] of [...out.matches]) {
      const s = scenes.find((each) => each.id === id)!;
      if (!pairings.get(s.studio!.id)?.nameOnly || found.some((t) => surelySame(s, t))) continue;
      out.scenes.delete(id);
      out.matches.delete(id);
    }
  }
  return out;
}

/**
 * The StashDB Scene a ThePornDB Scene surely is, or null: exactly one Matches it (`matches`, from
 * `stashDbHolds`), both name Performers (so one is in common), and its title is the same.
 */
export function strictTwin(scene: StashScene, matches: StashScene[] | undefined): StashScene | null {
  const twins = [...new Map((matches ?? []).map((t) => [t.id, t])).values()];
  const twin = twins.length === 1 ? twins[0]! : null;
  return twin && surelySame(scene, twin) ? twin : null;
}
