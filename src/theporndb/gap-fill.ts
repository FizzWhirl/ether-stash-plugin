// Both keys (ADR-0008, spec "Both keys"; grilling notes 4): StashDB is the record, and ThePornDB
// fills only what StashDB lacks. Every keep of ThePornDB Scenes (`keep.ts`: a Favourite's or an
// automatic Studio's walk, the recent-release feed, a Viewer's search or opened page, the sync)
// asks here which of them StashDB holds, and leaves those out, so no Scene shows twice.
//
// - **The same Studio across sources** (`sameStudioAcrossSources`): the name (StashDB's or one of
//   its aliases, case and punctuation aside) and the site address (its host, `www.` aside) agree.
//   A ThePornDB Studio with no address pairs on the name alone (the Owner's decision, 2026-12-19),
//   with every StashDB Studio of that name, but only to leave Scenes out: a walk is never started
//   on the name alone (`thePornDBStudioOf` needs the address too). Such a Studio is never
//   imported automatically: nothing confirms StashDB does not hold it
//   (`StashDbHolds.notAutomatic`). One StashDB request a ThePornDB Studio (`studiosByWord` by its
//   name), remembered a week (`theporndb/pair/studio/<uuid>`).
// - **A StashDB Scene Matches a ThePornDB Scene** (`stashDbSceneMatches`) when it is the paired
//   Studio's, on the same release date, with a Performer in common by name or alias; when either
//   lists no Performers, by the same title instead. Only the paired Studio's Scenes are read
//   (`studioScenesFrom`), page by page from the oldest day not read yet until every day asked is
//   read whole, so a ThePornDB Studio StashDB does not hold costs no Scene request at all.
// - **Favouriting either covers both:** a Favourite ThePornDB Studio's walk keeps its gaps, and a
//   Favourite StashDB Studio has the same Studio found on ThePornDB (`thePornDBStudioOf`) and its
//   gaps walked too (`history.ts`).
// - **StashDB cannot be asked:** the error is thrown, and the caller keeps nothing this time (a
//   walk asks the page again): keeping it could show the Scene twice.
//
// Later tickets build on these two rules: Tags (#15), Performers (#16, `performer-pairs.ts`) and the Merge when StashDB's
// key comes later (#17).

import { KEY_PLACE } from "../catalogue/integration.ts";
import { readApiKey, stashdbFor } from "../catalogue/job.ts";
import { sourceOfId, thePornDbId, THEPORNDB_PREFIX } from "../catalogue/scene-id.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import type { Host } from "../host.ts";
import { httpParts } from "../qs.ts";
import { StashDBError, type StashScene, type StashStudioRef, type WordStudio } from "../stashdb/client.ts";
import { stashdbSource } from "../stashdb/source.ts";
import { readJSON } from "../storage.ts";
import type { TaskStep } from "../work/task.ts";
import { PER_PAGE, type ThePornDB, type TpdbSite } from "./client.ts";

/** A pairing (or its absence) is asked again after a week: StashDB may have added the Studio. */
export const PAIR_AGAIN_MS = 7 * 24 * 60 * 60_000;
/** StashDB Scenes read a request when looking for the ones some ThePornDB Scenes Match. */
const STASHDB_PAGE = 25;
/** How long a step that needed StashDB waits before asking again. */
export const STASHDB_RETRY_MS = 5 * 60_000;

/** A name with case, accents, spaces and punctuation aside: `Only-BBC` is `onlybbc`. */
export const plain = (s: string | null | undefined) =>
  (s ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** A web address's host, `www.` aside; null when it is not one. */
export function siteOf(url: string | null | undefined): string | null {
  const text = url?.trim() ?? "";
  if (!text) return null;
  const host = httpParts(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`)?.hostname ?? "";
  return host.replace(/^www\./, "") || null;
}

/**
 * Whether a ThePornDB Studio and a StashDB Studio are the same: the name (or a StashDB alias) and
 * the site address agree; the name alone when ThePornDB has no address for it, unless
 * `addressNeeded` (a walk is started on it: an unrelated Studio of the same name would bring its
 * whole history).
 */
export function sameStudioAcrossSources(tpdb: { name: string; url?: string | null }, stash: Pick<WordStudio, "name" | "aliases" | "urls" | "deleted">, addressNeeded = false): boolean {
  if (stash.deleted) return false;
  const name = plain(tpdb.name);
  if (!name || ![stash.name, ...(stash.aliases ?? [])].some((n) => plain(n) === name)) return false;
  const host = siteOf(tpdb.url);
  if (host === null) return !addressNeeded;
  return (stash.urls ?? []).some((u) => siteOf(u.url) === host);
}

/** Whether two titles are the same, case, accents, spaces and punctuation aside: words and numbers count ("Part 2" is not "Part 1"). */
export const sameTitle = (a: string | null | undefined, b: string | null | undefined): boolean => plain(a) !== "" && plain(a) === plain(b);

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
  return plain(tpdb.title) !== "" && plain(tpdb.title) === plain(stash.title);
}

/**
 * The ThePornDB Studio that is the same as this StashDB Studio (`sameStudioAcrossSources`), by its
 * `tpdb-` id, or null: a Favourite StashDB Studio's ThePornDB gaps are walked (`history.ts`). One
 * ThePornDB request, by the name; it may throw `paced` or `cooling_down`.
 */
export async function thePornDBStudioOf(tpdb: ThePornDB, stash: Pick<WordStudio, "name" | "aliases" | "urls">): Promise<string | null> {
  const answer = await tpdb.get<{ data?: TpdbSite[] }>("/sites", { q: stash.name, page: 1, per_page: PER_PAGE });
  const studio = (answer?.data ?? []).find((s) => !!s.uuid && sameStudioAcrossSources({ name: s.name, url: s.url }, stash, true));
  return studio ? thePornDbId(studio.uuid) : null;
}

interface Pair {
  v: 2;
  /** The StashDB Studios that are the same; several when ThePornDB has no address and StashDB has several of the name. */
  ids: string[];
  at: number;
}

const pairKey = (tpdbStudioId: string) => `theporndb/pair/studio/${tpdbStudioId.slice(THEPORNDB_PREFIX.length).toLowerCase()}`;

/**
 * The StashDB Studios a ThePornDB Studio is the same as (`sameStudioAcrossSources`), none when
 * none is: one when the address agrees, every one of the name when ThePornDB has no address.
 * Remembered a week; asks StashDB once a week a Studio, by its name.
 */
export async function stashDbStudiosOf(host: Host, stashdb: Pick<CatalogueSource, "studiosByWord">, studio: Pick<StashStudioRef, "id" | "name" | "url">, now: number): Promise<string[]> {
  if (sourceOfId(studio.id) !== "theporndb" || !stashdb.studiosByWord) return [];
  const key = pairKey(studio.id);
  const known = await readJSON<Pair>(host.kv, key, (v) => v?.v === 2 && Array.isArray(v.ids) && typeof v.at === "number");
  if (known && now - known.at < PAIR_AGAIN_MS) return known.ids;
  const found = await stashdb.studiosByWord(studio.name);
  const ids = found.filter((s) => sameStudioAcrossSources(studio, s)).map((s) => s.id);
  await Promise.resolve(host.kv.put(key, JSON.stringify({ v: 2, ids, at: now } satisfies Pair))).catch(() => undefined);
  return ids;
}

/** What StashDB holds of some ThePornDB Scenes. */
export interface StashDbHolds {
  /** The ThePornDB Scenes a StashDB Scene Matches, by id. */
  scenes: Set<string>;
  /** Every StashDB Scene that Matches each of them, by the ThePornDB Scene's id: a Merge needs exactly one (`merge.ts`). */
  matches: Map<string, StashScene[]>;
  /** The ThePornDB Studios (of these Scenes) StashDB holds too, by id, to StashDB's ids. */
  studios: Map<string, string[]>;
  /**
   * The ThePornDB Studios (of these Scenes) never imported automatically: those StashDB holds,
   * and, with a StashDB key, those with no address, which nothing confirms StashDB does not hold.
   */
  notAutomatic: Set<string>;
}

const heldNone = (): StashDbHolds => ({ scenes: new Set(), matches: new Map(), studios: new Map(), notAutomatic: new Set() });

/** StashDB's Catalogue source when the install has a StashDB key too; null otherwise. */
export async function stashDbBeside(host: Host): Promise<CatalogueSource | null> {
  const key = await readApiKey(host);
  return key ? stashdbSource(stashdbFor(host, key)) : null;
}

/**
 * Which of these ThePornDB Scenes StashDB holds, and which of their Studios: nothing without a
 * StashDB key. A paired Studio's StashDB Scenes are read in pages of `STASHDB_PAGE`, oldest first,
 * from the oldest day asked about not yet read: a pass ends once a page reaches past its first day
 * (that day, and every day before the last one read, are then whole) or the list ends, and the
 * next pass starts at the next day asked about not read whole. Throws when StashDB cannot be asked.
 */
export async function stashDbHolds(host: Host, scenes: StashScene[], now: number, stashdb?: CatalogueSource | null): Promise<StashDbHolds> {
  const out = heldNone();
  const source = stashdb === undefined ? await stashDbBeside(host) : stashdb;
  if (!source?.studioScenesFrom || scenes.length === 0) return out;
  const byStudio = new Map<string, StashScene[]>();
  const unpaired = new Set<string>();
  for (const s of scenes) {
    if (!s.studio || sourceOfId(s.studio.id) !== "theporndb" || unpaired.has(s.studio.id)) continue;
    if (!siteOf(s.studio.url)) out.notAutomatic.add(s.studio.id);
    if (!out.studios.has(s.studio.id)) {
      const paired = await stashDbStudiosOf(host, source, s.studio, now);
      if (paired.length === 0) {
        unpaired.add(s.studio.id);
        continue;
      }
      out.studios.set(s.studio.id, paired);
      out.notAutomatic.add(s.studio.id);
    }
    // Asked of each StashDB Studio it pairs with: any that holds it is enough.
    if (s.release_date) for (const id of out.studios.get(s.studio.id)!) byStudio.set(id, [...(byStudio.get(id) ?? []), s]);
  }
  for (const [id, ours] of byStudio) {
    const days = [...new Set(ours.map((s) => s.release_date!))].sort();
    let from = days[0];
    while (from !== undefined) {
      const read: StashScene[] = [];
      // The days before this one are read whole; null: every day from `from` on is.
      let readTo: string | null = null;
      for (let page = 1; ; page++) {
        const got = await source.studioScenesFrom(from, [id], page, STASHDB_PAGE);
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
      for (const s of ours) {
        const found = whole(s.release_date!) ? read.filter((t) => stashDbSceneMatches(s, t, id)) : [];
        if (found.length === 0) continue;
        out.scenes.add(s.id);
        const known = out.matches.get(s.id) ?? [];
        out.matches.set(s.id, [...known, ...found.filter((t) => !known.some((k) => k.id === t.id))]);
      }
      from = readTo === null ? undefined : days.find((d) => d >= readTo!);
    }
  }
  return out;
}

/**
 * A step that StashDB could not answer while it asked which ThePornDB Scenes StashDB holds, which
 * then keeps nothing: tried again in `STASHDB_RETRY_MS` when StashDB was unreachable (no answer, a
 * 5xx, a 429); failed with the reason when the failure lasts (the key rejected, a page too large,
 * an answer it cannot read), as the catalogue's own steps fail. Null for any other error.
 */
export function stashDbRefused(caught: unknown, doing: string): TaskStep | null {
  if (!(caught instanceof StashDBError)) return null;
  if (caught.failure === "unreachable") {
    return { done: false, progress: `${doing}: StashDB could not be asked whether it holds these Scenes (${caught.message.slice(0, 200)}); trying again later.`, continueInMs: STASHDB_RETRY_MS };
  }
  const why = caught.failure === "key_rejected" ? `StashDB rejected the API key; check it on ${KEY_PLACE}` : caught.message.slice(0, 200);
  return { done: true, failed: true, progress: `${doing}: nothing kept, since StashDB could not say which of these Scenes it holds. ${why}.` };
}
