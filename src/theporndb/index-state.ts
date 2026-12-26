// How far ThePornDB's part of the Scene index is (ADR-0010): the list of Studios read, the walk by
// rounds, and since when its changes are in. Apart from the task that fills it (`index-task.ts`), so a
// list can ask whether the walk has finished without the task's imports.

import type { Host } from "../host.ts";
import { sceneIndex } from "../index/scene-index.ts";
import { kvRecords } from "../kv-records.ts";
import { n, span } from "../numbers.ts";
import { REQUEST_GAP_MS } from "./client.ts";

export const THEPORNDB_INDEX_KEY = "theporndb/index/state";

/** ThePornDB's list of Studios being read, a page a request (`index-sites.ts`). */
export interface ReadingStudios {
  /** The next page, and how many there are once the first is read. */
  page: number;
  of: number | null;
  /** Studios that others are named after with a colon, by ThePornDB number: they may be clip platforms. */
  named: Record<string, { uuid: string | null; name: string }>;
}

/** The walk by rounds (`index-walk.ts`): each round asks every list still going for its next page. */
export interface Rounds {
  /** From 1. */
  round: number;
  /** Where in this round's lists it is: which stored part of them, and the place in it. */
  part: number;
  at: number;
  /** The stored parts of this round's lists, and of the next one's so far. */
  parts: number;
  nextParts: number;
  /** The next round's lists not stored yet. */
  next: string[];
  /** How many of the next round's are stored. */
  going?: number;
  /** Creators' own Studios found and not stored yet (`siteHash`). */
  found: string[];
  /** This round's lists, and those of them asked. */
  lists: number;
  asked: number;
  /** Pages known to be left of the lists asked, this round's too. */
  pages: number;
  /** The single Studios' lists asked in the first round, and the further pages those had: what the rest are taken to have. */
  single: { asked: number; pages: number };
}

/** ThePornDB's changes being read (`index-changes.ts`). */
export interface ChangesRun {
  startedAt: number;
  from: string;
  /** The next page of changed ids; null when there is none. */
  page: number | null;
  /** Changed Scenes still to fetch (UUIDs). */
  ids: string[];
  /** How many of them a request asks for: fewer after one that failed. */
  size: number;
  /** Those ThePornDB had an error for among others: asked for one by one at the run's end. */
  failed: string[];
}

export interface ThePornDBIndex {
  v: 1;
  /** Under way: the first of these there is. Neither: walked, or not begun (`changedFrom` absent). */
  studios?: ReadingStudios;
  rounds?: Rounds;
  /** Every list was walked to its end once. */
  walked?: true;
  /** Scenes put in the index by the walk, with those read twice. */
  read: number;
  /** The walk under way is one after a gap: Scenes released before this day are not asked for. */
  since?: string;
  /** Changes were missed: Scenes released since this day are to be walked once more. */
  owed?: string;
  /** The clip platforms, by ThePornDB UUID (`index-sites.ts`): what a changed Scene's Studio is judged by. */
  platforms: Record<string, string>;
  /** Everything ThePornDB changed before this (ms) is in the index, or `owed`. Absent: nothing was begun. */
  changedFrom?: number;
  changes?: ChangesRun;
  /** The Owner pressed Run now: ThePornDB's changes are due. */
  asked?: true;
  /** Why it stands still, as the Status page says it, and whether something is wrong; absent while it goes on. */
  waits?: { why: string; wrong: boolean };
}

const thePornDBIndexes = kvRecords<ThePornDBIndex>((v) => v.v === 1, () => ({ v: 1, read: 0, platforms: {} }));
export const changeThePornDBIndex = (host: Host, to: (state: ThePornDBIndex) => ThePornDBIndex): Promise<void> => thePornDBIndexes.change(host.kv, THEPORNDB_INDEX_KEY, to);
export const readThePornDBIndex = (host: Host): Promise<ThePornDBIndex> => thePornDBIndexes.read(host.kv, THEPORNDB_INDEX_KEY);

/**
 * Whether the Scene index has every studio Scene of ThePornDB, so that a list need not ask ThePornDB
 * itself for those. Once so it stays so, through a gap being caught up, an outage or a token removed.
 * False while the walk goes on, when it stopped for want of room, and when storage fails. One storage read.
 */
export async function thePornDBWalked(host: Host): Promise<boolean> {
  return (await readThePornDBIndex(host).catch(() => null))?.walked === true;
}

/** Requests of ThePornDB the walk still needs, about; null while too little is known. */
export function requestsLeft({ rounds, since }: Pick<ThePornDBIndex, "rounds" | "since">): number | null {
  if (!rounds) return null;
  const toAsk = rounds.lists - rounds.asked;
  // After a gap most lists end at their first page.
  if (since) return toAsk + rounds.next.length;
  if (rounds.round > 1 || toAsk === 0) return Math.max(rounds.pages, toAsk);
  const { asked, pages } = rounds.single;
  return asked < 50 ? null : Math.round(rounds.pages + toAsk * (1 + pages / asked));
}

/** How far ThePornDB's part is, for the Status page: one line, and whether something is wrong. `afterStashDb`: whether StashDB's walk is not over yet, asked only before this one began. */
export async function thePornDBIndexProgress(host: Host, afterStashDb: () => Promise<boolean>): Promise<{ text: string; stands: boolean }> {
  const state = await readThePornDBIndex(host);
  if (state.changedFrom === undefined) return { text: `ThePornDB: ${(await afterStashDb()) ? "after StashDB's" : "starts soon"}`, stands: false };
  const waits = state.waits ? `. ${state.waits.why}` : "";
  const stands = state.waits?.wrong === true;
  if (state.studios && !state.walked) {
    const { page, of } = state.studios;
    return { text: `ThePornDB: reading its list of Studios, page ${n(page)}${of === null ? "" : ` of ${n(of)}`}${waits}`, stands };
  }
  const scenes = n((await sceneIndex(host).status()).rows.theporndb);
  const left = requestsLeft(state);
  const time = left === null || state.waits ? "" : `, about ${span(left * REQUEST_GAP_MS)} left`;
  if (!state.walked) return { text: `ThePornDB: ${scenes} studio Scenes so far, the newest first${time}${waits}`, stands };
  const catching = state.studios || state.rounds ? `, catching up on what it missed${time}` : "";
  return { text: `All ${scenes} studio Scenes of ThePornDB${catching}${waits}`, stands };
}
