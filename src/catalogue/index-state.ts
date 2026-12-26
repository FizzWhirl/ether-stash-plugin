// How far the Scene index is filled (ADR-0010): what is held in Ether put in, StashDB's walk, and since
// when the sync keeps StashDB's Scenes in step. Apart from the task that fills it (`index-task.ts`), so
// a list can ask whether the index answers it without the task's imports.

import type { Host } from "../host.ts";
import { kvRecords } from "../kv-records.ts";
import { readApiKey } from "../stashdb/key.ts";
import type { WalkCursor } from "../stashdb/sync.ts";
import { stashdbOn } from "./integration.ts";

export const INDEX_STATE_KEY = "scene-index/filled";

/** StashDB's walk. Not begun: no such record. */
export interface StashDbWalk {
  /**
   * Everything StashDB changed before this (ISO) is in the index once the walk's pages are: the
   * walk's start, then the start of each sync that read StashDB's changes from then on (`job.ts`).
   */
  since: string;
  /** The next page; null once every page is in. */
  cursor: WalkCursor | null;
  /** The last ids of the page before, looked for in the next (`index-task.ts`). */
  tail: string[];
  /** Scenes read so far, and StashDB's count of them. */
  walked: number;
  total: number | null;
  /** A sync has brought in what changed while the walk ran: nothing is missed from here on. */
  caughtUp?: true;
}

export interface IndexState {
  v: 1;
  /** The Scenes held in Ether, put in once: the last id read, or all of them. */
  held: { after: string } | "in";
  stashdb?: StashDbWalk;
  /** Why the walk stands still, as the Status page says it; absent while it goes on. */
  waits?: string;
}

export const indexStates = kvRecords<IndexState>((v) => v.v === 1, () => ({ v: 1, held: { after: "" } }));
export const readIndexState = (host: Host): Promise<IndexState> => indexStates.read(host.kv, INDEX_STATE_KEY);

/**
 * Whether lists may be answered from the Scene index: every Scene held is in it, and all of StashDB,
 * what changed there during the walk too. Once so it stays so, through an outage or a key removed.
 * Without StashDB (no key saved, or its card off, and never walked) what is held is enough. One
 * storage read once it is so; false when storage fails.
 */
export async function indexAnswersLists(host: Host): Promise<boolean> {
  try {
    const { held, stashdb } = await readIndexState(host);
    if (held !== "in") return false;
    if (stashdb) return stashdb.caughtUp === true;
    return (await readApiKey(host)) === null || !(await stashdbOn(host));
  } catch {
    return false;
  }
}
