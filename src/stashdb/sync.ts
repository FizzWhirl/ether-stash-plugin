// Walking StashDB for changes, one page per step, so an Ether continuation job can stop and
// resume between any two pages.
//
// Streams, each newest first, each walked until it reaches `since` (minus an overlap):
//
// | Stream              | Source (applied edits by `CLOSED_AT`) | Yields                                  |
// |---------------------|---------------------------------------|-----------------------------------------|
// | `scenes`            | `queryScenes`, `UPDATED_AT` DESC      | Scenes to upsert                        |
// | `scene-destroys`    | SCENE DESTROY                         | Scene ids to delete                     |
// | `performer-merges`  | PERFORMER MERGE                       | Performer id → survivor, and a re-fetch |
// | `tag-merges`        | TAG MERGE                             | A re-fetch of the surviving Tag         |
// | `studio-merges`     | STUDIO MERGE                          | A re-fetch of the surviving Studio      |
// | `*-renames`         | MODIFY of that type                   | A re-fetch, only if the name changed    |
//
// **Re-fetches exist because merges and renames do not touch the Scenes they affect** (measured:
// a Tag merged on 2026-09-24 left 3,401 Scenes with `updated` back to 2020; 8 of 9 renames
// checked did the same). A re-fetch is a `scenes` walk narrowed to some Tags, Performers or one
// Studio (`startRefetch`), from the top, whatever `since` is. `batchRefetches` folds a run's
// re-fetches into as few walks as possible: up to 100 Tags or Performers each.
// Measured over a week of edits: 220 targets, 6,066 Scenes.
//
// With `since: null` the `scenes` stream is the full import: every page to the end. Edit streams
// are never walked from `null` (Performer MODIFY alone is 142,000 edits); the import records the
// time it started and the edit streams begin there.
//
// **Why newest first.** StashDB pages by offset. Walking newest first, a Scene updated mid-walk
// moves to page 1, behind us, and later pages shift down by one: one Scene is seen twice, and the
// moved Scene is fetched by the next sync, because its new `updated` is after this walk's
// `newest`. Oldest first, the same update would shift pages *up* and skip an unrelated Scene
// that nothing brings back. A deletion mid-walk does shift pages up, so a full import can skip
// about one Scene per deletion (StashDB applied ~100 Scene DESTROYs in the month to 2026-11-19);
// the import compares its total with `count` and the periodic full pass repairs it.
//
// **A walk of every Scene goes newest released first** (`byDate`, 2026-12-11, as Ether fills its
// own catalogue most popular first): a first build lists the Scenes most likely wanted within its
// first hours, not old Scenes that were edited lately. An edit rarely changes a Scene's date, so
// it keeps its place; one that does may be skipped or seen twice, and is fetched by the next sync,
// which walks from when this walk started (the walk reports no `newest`). A new Scene comes in at
// the top, behind us, shifting later pages down: one Scene is seen twice, and the new one waits for
// the next sync. A deletion shifts pages up, as above.
//
// **Page size.** A full import asks for 2,000 Scenes a page (~4.2 MiB, measured), well under
// Ether's 10 MiB fetch cap; an incremental walk asks for 500. Two things can make a page
// smaller, and the walk adapts to both without losing its place:
//
// - **Ether refuses the page** (`too_large`, a page of unusually big Scenes): halve the size and
//   ask again from the same offset, down to 100.
// - **StashDB serves fewer than asked** (stash-box `main` caps at 100): a short page that is not
//   the end of the stream. StashDB then paged by its own size, so the walk adopts it and works
//   out where it really is. Re-reading a few items after the switch is harmless (upserts).
//
// The end of the stream is decided by StashDB's `count`, never by a short page alone.
//
// **`newest`** is the timestamp of the first item on page 1. The caller stores it as the next
// `since` only when the walk finishes, so an interrupted walk is repeated rather than lost.

import { StashDBError, type EditStream, type SceneFilter, type SceneScope, type StashDB, type StashEdit, type StashScene } from "./client.ts";
import { stashdbSource } from "./source.ts";

export type Stream = "scenes" | EditStream;

/** Margin for clock skew and for rows committed out of timestamp order. */
export const OVERLAP_MS = 10 * 60 * 1000;

/**
 * Page sizes: a full walk, an incremental walk, and the floor when halving. A full page is 1,500
 * Scenes since Performer portraits came in: their image lists take pages of 2,000 to 6.2–8.4 MiB
 * across the catalogue, too close to Ether's 10 MiB fetch cap; 1,500 tops out near 6.3 MiB
 * (measured on seven pages from 2020 to 2026, 2026-11-20). With the Performers' birth dates and
 * looks (item shape 4) three pages measured 5.4–5.7 MiB (2026-11-21); a page past the cap halves.
 */
export const FULL_PAGE_SIZE = 1500;
export const INCREMENTAL_PAGE_SIZE = 500;
export const MIN_PAGE_SIZE = 100;

export interface WalkCursor {
  stream: Stream;
  /** Items of the stream already walked past. */
  offset: number;
  /** The page size to ask for; shrinks if Ether or StashDB needs it to. */
  pageSize: number;
  /** Stop once items are older than this, less `OVERLAP_MS`. Null walks to the end. */
  since: string | null;
  /** The newest timestamp seen on page 1, once fetched. */
  newest: string | null;
  /** Only for `scenes`: walk one Tag's, Performer's or Studio's Scenes (a re-fetch). */
  filter?: SceneFilter;
  /** Only for `scenes`: the owner's import scope, filtered by StashDB (`SceneScope`). */
  scope?: SceneScope;
  /**
   * Only for a `scenes` walk of every Scene (`since: null`, no `filter`): newest released first
   * (`scenesByDate`), so a first build lists the Scenes most likely wanted first. Such a walk
   * reports no `newest`: the caller walks the next sync from when this walk started.
   */
  byDate?: true;
}

export interface Changes {
  upserts: StashScene[];
  deletes: string[];
  performerMerges: { from: string; to: string }[];
  /** Scene sets to walk again with `startRefetch`, batched within a step (`batchRefetches`). */
  refetch: SceneFilter[];
}

export interface WalkStep {
  changes: Changes;
  /** The cursor for the next step, or null when the walk is finished. */
  next: WalkCursor | null;
  newest: string | null;
  /** StashDB's total for the stream, or null when this step fetched nothing (page shrunk). */
  total: number | null;
}

export function startWalk(stream: Stream, since: string | null, pageSize?: number): WalkCursor {
  const size = pageSize ?? (since === null ? FULL_PAGE_SIZE : INCREMENTAL_PAGE_SIZE);
  return { stream, offset: 0, pageSize: size, since, newest: null };
}

/** Walk every Scene of some Tags or Performers, or of one Studio, after a merge or rename. */
export function startRefetch(filter: SceneFilter, pageSize = FULL_PAGE_SIZE): WalkCursor {
  return { stream: "scenes", offset: 0, pageSize, since: null, newest: null, filter };
}

/**
 * Milliseconds since the epoch for StashDB's timestamps (`2026-11-19T20:36:51.417714Z`).
 * Parsed by hand: QuickJS's `Date.parse` is not relied on for six fractional digits.
 */
export function isoMs(text: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})$/.exec(text);
  if (!m) throw new Error(`not a StashDB timestamp: ${text}`);
  const [, y, mo, d, h, mi, s, frac, zone] = m as unknown as string[];
  let ms = Date.UTC(+y!, +mo! - 1, +d!, +h!, +mi!, +s!, frac ? Math.floor(+`0.${frac}` * 1000) : 0);
  if (zone !== "Z") {
    const zm = /^([+-])(\d{2}):?(\d{2})$/.exec(zone!)!;
    const offset = (+zm[2]! * 60 + +zm[3]!) * 60_000;
    ms -= zm[1] === "+" ? offset : -offset;
  }
  return ms;
}

const none = (): Changes => ({ upserts: [], deletes: [], performerMerges: [], refetch: [] });

const renamed = (edit: StashEdit, ...fields: ("name" | "disambiguation" | "parent")[]) =>
  fields.some((f) => edit.details?.[f] != null);

/** What each edit stream makes of one applied edit with a target. */
const EDIT_RULES: Record<EditStream, (edit: StashEdit, target: string, out: Changes) => void> = {
  "scene-destroys": (_e, target, out) => {
    out.deletes.push(target);
  },
  "performer-merges": (edit, target, out) => {
    for (const source of edit.merge_sources) out.performerMerges.push({ from: source.id, to: target });
    out.refetch.push({ by: "performers", ids: [target] });
  },
  "tag-merges": (_e, target, out) => {
    out.refetch.push({ by: "tags", ids: [target] });
  },
  "studio-merges": (_e, target, out) => {
    out.refetch.push({ by: "parentStudio", id: target });
  },
  "performer-renames": (edit, target, out) => {
    if (renamed(edit, "name", "disambiguation")) out.refetch.push({ by: "performers", ids: [target] });
  },
  "tag-renames": (edit, target, out) => {
    if (renamed(edit, "name")) out.refetch.push({ by: "tags", ids: [target] });
  },
  "studio-renames": (edit, target, out) => {
    // A new parent changes what the Studio's Scenes show as their parent Studio.
    if (renamed(edit, "name", "parent")) out.refetch.push({ by: "parentStudio", id: target });
  },
};

/** Ids per batched re-fetch: keeps the GraphQL variables small. */
export const REFETCH_BATCH = 100;

/**
 * Fold re-fetches into as few walks as possible: Tags and Performers deduplicated and batched
 * up to `REFETCH_BATCH` ids a walk, Studios deduplicated one a walk. Use it across streams too,
 * since one sync's edit streams often name the same targets.
 */
export function batchRefetches(filters: SceneFilter[], batch = REFETCH_BATCH): SceneFilter[] {
  const ids = { tags: new Set<string>(), performers: new Set<string>() };
  const studios = new Set<string>();
  for (const f of filters) {
    if (f.by === "parentStudio") studios.add(f.id);
    else for (const id of f.ids) ids[f.by].add(id);
  }
  const out: SceneFilter[] = [];
  for (const by of ["tags", "performers"] as const) {
    const all = [...ids[by]];
    for (let i = 0; i < all.length; i += batch) out.push({ by, ids: all.slice(i, i + batch) });
  }
  for (const id of studios) out.push({ by: "parentStudio", id });
  return out;
}

interface Fetched {
  changes: Changes;
  stamps: (string | null)[];
  total: number;
}

async function fetchPage(db: StashDB, cursor: WalkCursor, page: number, floor: number | null): Promise<Fetched> {
  const changes = none();
  if (cursor.stream === "scenes") {
    const byDate = cursor.byDate && cursor.since === null && !cursor.filter;
    // A sync's changed Scenes are the Catalogue source's `changesSince`; a whole walk, by release
    // date or by update, and an edit's re-fetch by Tag, Performer or Studio are StashDB's own.
    const got = byDate
      ? await db.scenesByDate(page, cursor.pageSize, cursor.scope)
      : cursor.since !== null && !cursor.filter
        ? await stashdbSource(db).changesSince(cursor.since, page, cursor.pageSize, cursor.scope)
        : await db.scenesByUpdated(page, cursor.pageSize, cursor.filter, cursor.scope);
    changes.upserts = got.scenes.filter((s) => floor === null || isoMs(s.updated) >= floor);
    return { changes, stamps: got.scenes.map((s) => s.updated), total: got.count };
  }
  const got = await db.edits(cursor.stream, page, cursor.pageSize);
  // An applied edit always has `closed`; if one does not, keep it rather than stop early.
  const kept = got.edits.filter((e) => floor === null || e.closed === null || isoMs(e.closed) >= floor);
  const rule = EDIT_RULES[cursor.stream];
  for (const edit of kept) if (edit.target) rule(edit, edit.target.id, changes);
  changes.refetch = batchRefetches(changes.refetch);
  return { changes, stamps: got.edits.map((e) => e.closed), total: got.count };
}

export async function walkStep(db: StashDB, cursor: WalkCursor): Promise<WalkStep> {
  const floor = cursor.since === null ? null : isoMs(cursor.since) - OVERLAP_MS;
  const page = Math.floor(cursor.offset / cursor.pageSize) + 1;

  let got: Fetched;
  try {
    got = await fetchPage(db, cursor, page, floor);
  } catch (caught) {
    if (caught instanceof StashDBError && caught.failure === "too_large" && cursor.pageSize > MIN_PAGE_SIZE) {
      const smaller = Math.max(MIN_PAGE_SIZE, Math.floor(cursor.pageSize / 2));
      return { changes: none(), next: { ...cursor, pageSize: smaller }, newest: cursor.newest, total: null };
    }
    throw caught;
  }

  const fetched = got.stamps.length;
  let size = cursor.pageSize;
  let start = (page - 1) * size;
  if (fetched > 0 && fetched < size && start + fetched < got.total) {
    // A short page that is not the end: StashDB capped the page size and paged by its own.
    size = fetched;
    start = (page - 1) * size;
  }

  const newest = cursor.byDate ? null : (cursor.newest ?? (start === 0 ? got.stamps.find((s): s is string => s !== null) ?? null : null));
  const reachedSince = floor !== null && got.stamps.some((s) => s !== null && isoMs(s) < floor);
  const reachedEnd = fetched === 0 || start + fetched >= got.total;
  const next = reachedSince || reachedEnd
    ? null
    : { ...cursor, offset: Math.max(cursor.offset, start + fetched), pageSize: size, newest };
  return { changes: got.changes, next, newest, total: got.total };
}
