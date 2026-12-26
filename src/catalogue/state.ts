// The catalogue's stored state (`STATE_KEY`): the run under way, and what the last one finished with.
// Apart from the job that steps it (`job.ts`), so StashFlow's lists, the Status page and
// Diagnostics read it without the import's own imports.

import type { Host } from "../host.ts";
import type { SceneFilter, SceneScope } from "../stashdb/client.ts";
import type { Stream, WalkCursor } from "../stashdb/sync.ts";
import type { Tally } from "../stash/counts.ts";
import type { BuildTiming } from "./build-timing.ts";
import { STATE_KEY } from "./state-key.ts";

export type Task = { walk: Stream } | { refetch: SceneFilter };

export interface Run {
  kind: "import" | "sync";
  startedAt: string;
  /**
   * The owner's import scope as StashDB filters it (`filters.ts`, 2026-11-24), the Tag and Studio
   * names turned into ids once, when the Scene walk starts.
   */
  scope?: SceneScope;
  /** In order; the head is in progress. */
  tasks: Task[];
  cursor: WalkCursor | null;
  /** From the Scene walk, the next run's `scenesSince`. */
  newestScene: string | null;
  /** StashDB's Scene count, from the Scene walk. */
  sceneTotal: number | null;
  counts: {
    upserted: number;
    deleted: number;
    performerMoves: number;
    refetches: number;
    skipped?: number;
    /** Scenes Ether could not write within its deadline, even alone (`tooSlow`). */
    tooSlow?: number;
    rejected?: number;
    /** New Scenes (from favourites and saved filters) queued for the prewarm job this run (at most `PREWARM_PER_SYNC`). */
    queued?: number;
  };
  retries: number;
  /**
   * A sync that walks every Scene, not only changed ones, because the item shape changed
   * (`ITEM_SHAPE`). The import limit applies as on an import.
   */
  full?: boolean;
  /** A sync the Scene index follows too: from when StashDB's changes are walked for it (`index-state.ts`). */
  indexSince?: string;
  /**
   * The `filterKey` this run started with. A walk of every Scene removes the Scenes the filters
   * skip only when an earlier write may have kept them (`mustPrune`).
   */
  writtenWith?: string;
  /**
   * What to import changed during this run (#54): its pages were written with more than one
   * choice, and a widened import scope never reached StashDB. `finish` then records the catalogue
   * as `MIXED_FILTER_KEY`, so the next sync walks every Scene with the current choice.
   */
  mixed?: true;
  /** Items per write now (`nextBatch`); absent until the first write. */
  batch?: number;
  /** Scenes skipped because writing one alone outran Ether's deadline (newest last, at most 100). */
  tooSlow?: string[];
  /** After a write timed out: `batch` does not grow past this until the walk reaches the next page. */
  batchCap?: number;
  /** Scenes kept back whose date has come that this run could not write: left to the next run (`upcoming.ts`). */
  leftKept?: string[];
  /** The `ITEM_SHAPE` this run writes; the catalogue counts as rewritten with it when the run finishes (`finish`). */
  shape: number;
  /**
   * Scene counts not yet stored (`src/stash/counts.ts`): into `next` while this run walks every
   * Scene, into `live` for a sync's new Scenes. Kept with the cursor, so a call that fails to
   * save counts nothing twice; stored every `TALLY_FLUSH_CALLS` calls and when the walk ends.
   */
  /** `live`, `next`: which stored tallies it adds to (`GenMeta.at`), as another counted since is not to be added to. */
  tally?: { gen: "next" | "live"; delta: Tally; calls: number; behind?: Tally; live?: string; next?: string };
  /** The last call's phases in ms (shown in the progress message). */
  timing?: { fetchMs: number; availabilityMs: number; buildMs: number; writeMs: number; writes: number; applyMs: number };
  /** Every call's phases summed while this run walks every Scene; kept as `CatalogueState.lastBuild` when it ends. */
  spent?: BuildTiming;
}

export interface CatalogueState {
  version: 1;
  /** Walk Scenes updated since this. Null until the first import finishes. */
  scenesSince: string | null;
  /** The `ITEM_SHAPE` the catalogue was last fully written with; absent means 1. */
  itemShape?: number;
  /** The owner's gender filters the catalogue was last fully walked with (`filterKey`); absent means none. */
  filterKey?: string;
  /**
   * The import limit the catalogue was last fully walked with (0: everything). Raising the
   * setting (or setting 0) makes the next run walk every Scene again to add the rest. Absent until
   * a run sets it: taken as the current setting.
   */
  importLimit?: number;
  /** Walk edits closed since this: the time the last finished run started. */
  editsSince: string | null;
  run: Run | null;
  /** `since`: the first of the failures with no success between. */
  lastError: { failure: string; message: string; at: string; since?: string } | null;
  lastFinished: string | null;
  /** When the last walk of every Scene (an import or a full sync) finished: the Performers' check runs again after one. */
  fullFinished?: string;
  /** The `filterKey` it was written with: the Status page shows its Scenes as the Scope's while that stands. */
  fullFilterKey?: string;
  /** Where the last walk of every Scene spent its time (Diagnostics). */
  lastBuild?: BuildTiming;
  /** Ether's own count of the plugin's Scenes when the last run finished (`countInEther`): the Status page's. */
  scenesInEther?: number;
}

export function emptyState(): CatalogueState {
  return { version: 1, scenesSince: null, editsSince: null, run: null, lastError: null, lastFinished: null };
}

export async function readState(host: Host): Promise<CatalogueState> {
  const raw = await host.kv.get(STATE_KEY);
  if (!raw) return emptyState();
  try {
    const parsed = JSON.parse(raw) as CatalogueState;
    return parsed.version === 1 ? parsed : emptyState();
  } catch {
    return emptyState();
  }
}
