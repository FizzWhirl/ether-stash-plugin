// The Scenes Ether did not write in time (`catalogue/late-writes`), so that one of them never holds the
// walk that brought it, nor is lost while Ether is only slow: the rest of its page is written, the walk
// goes on, and Background work fetches and writes it again on its own (`late-task.ts`), after an hour, 4
// and 12 more. Late each time, it is given up and named in the plugin's log. Written meanwhile, by
// whatever keep, it is forgotten with its tries (`write-scenes.ts`, `writeItems`).
//
// **A walk is held while Ether writes nothing at all**: a page of which nothing was written fails, to
// be asked for again, and no try counts, unless Ether writes another Scene then (`writesAnother`, `write-scenes.ts`). Two
// more things hold it: a full list, and an empty Catalogue, with no other Scene to write, for a day
// (`ALONE_MS`), after which the Scene is listed as any other.
//
// Read once a keep and written only when it changes, by jobs and requests that seldom meet: a change
// lost to another costs a Scene one more try, or one fewer.

import type { KvService } from "../host.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import type { ThePornDBList } from "../theporndb/jav-movies.ts";

const HOUR_MS = 60 * 60 * 1000;
/** How long after each late write the Scene is tried again; late after the last, it is given up. */
const TRY_AGAIN_MS = [HOUR_MS, 4 * HOUR_MS, 12 * HOUR_MS] as const;
/** The longest a page is held for a Scene when the Catalogue holds no other to tell a busy Ether by. */
export const ALONE_MS = 24 * HOUR_MS;
/** Scenes listed at most (~90 bytes each); a page that would pass it is held instead. */
const LATE_MOST = 200;
/** A note of a page held is dropped after this: nothing asked for the page again. */
const HELD_FOR_MS = 7 * 24 * HOUR_MS;

export interface LateScene {
  /** When it was first late (ms). */
  since: number;
  /** Tries of its own that were late. */
  tries: number;
  /** When it is tried again (ms); absent while the page that brought it is held. */
  due?: number;
  /** ThePornDB's list it is read from, when not its Scenes: no item held says it of a new one. */
  list?: ThePornDBList;
}
/** A Scene to list, and its list. */
export type ToList = { id: string } & Pick<LateScene, "list">;
export type LateScenes = Record<string, LateScene>;

const kept = kvRecords<LateScenes>(isKeyed, () => ({}), { dropEmpty: true });
const LATE_KEY = "catalogue/late-writes";

export const lateScenes = (kv: Pick<KvService, "get">): Promise<LateScenes> => kept.read(kv, LATE_KEY);

/** Forget these Scenes: written, no longer wanted, or removed from the Catalogue. */
export async function forgetLate(kv: KvService, ids: string[]): Promise<void> {
  await kept.change(kv, LATE_KEY, (had) => (ids.some((id) => had[id]) ? without(had, ids) : null));
}

const without = (had: LateScenes, ids: string[]): LateScenes => Object.fromEntries(Object.entries(had).filter(([id]) => !ids.includes(id)));

/** The Scenes to try again at `now`, the longest due first. */
export const dueScenes = (late: LateScenes, now: number): string[] =>
  Object.entries(late).filter(([, l]) => l.due !== undefined && l.due <= now).sort(([, a], [, b]) => a.due! - b.due!).map(([id]) => id);

/**
 * Note what one keep found: `written`, forgotten; `late`, listed, or, late at a try of its own, one try
 * further; `untried`, for want of time, due at once. Answers those given up. Throws, with nothing
 * noted, when the list has no room.
 */
export async function noteLate(kv: KvService, { written, late, untried }: { written: string[]; late: ToList[]; untried: ToList[] }, now: number): Promise<string[]> {
  const givenUp: string[] = [];
  await kept.change(kv, LATE_KEY, (had) => {
    const next = without(had, written);
    for (const { id, ...from } of late) {
      const was = next[id];
      if (was?.due === undefined) next[id] = { since: was?.since ?? now, tries: 0, due: now + TRY_AGAIN_MS[0], ...from };
      else if (was.due <= now) {
        const wait = TRY_AGAIN_MS[was.tries + 1];
        if (wait === undefined) {
          delete next[id];
          givenUp.push(id);
        } else next[id] = { ...was, tries: was.tries + 1, due: now + wait };
      }
    }
    for (const { id, ...from } of untried) if (next[id]?.due === undefined) next[id] = { since: now, tries: 0, due: now, ...from };
    if (Object.keys(next).length > LATE_MOST && Object.keys(next).length > Object.keys(had).length) throw new Error(`Ether was too slow to save more than ${LATE_MOST} Scenes, which wait to be saved again`);
    return next;
  });
  return givenUp;
}

/** Note that a page is held for this Scene, and put off a try of its own by an hour: no try is counted. */
export async function noteHeld(kv: KvService, id: string, now: number): Promise<void> {
  await kept.change(kv, LATE_KEY, (had) => {
    const was = had[id];
    if (was && (was.due === undefined || was.due > now)) return null;
    const lapsed = Object.keys(had).filter((x) => had[x]!.due === undefined && now - had[x]!.since > HELD_FOR_MS);
    return { ...without(had, lapsed), [id]: was ? { ...was, due: now + HOUR_MS } : { since: now, tries: 0 } };
  });
}
