// ThePornDB's studio Scenes in the Scene index, as a task of Background work (ADR-0010, docs/scene-index/spec.md
// "Filling it"): the walk (`index-walk.ts`), days long at ThePornDB's pace, and once a day what ThePornDB
// changed (`index-changes.ts`). Nothing of either is written to Ether.
//
// - **Last at the pace.** The walk is a long queue (level 3) with a period of a day, so of those it is the
//   least overdue. Refused a turn it only waits (`WALK_WAITS_MS`), and does not say so to the job, which would
//   bring a task refused for long before all others. The day's changes keep lists right: level 2, and they
//   take turns as any other task.
// - **After StashDB's walk,** while that one is getting on: StashDB is the record, and the storage is its first. One
//   that stands still (its key rejected, no answer) is not waited for.
// - **It stops at the index's share of storage** (`hasRoom`). By rounds, what is not read is each Studio's
//   oldest. The day's changes go on. With room again, so does the walk.
// - **Off while ThePornDB's card is off or its token gone:** what was read stays, and the walk goes on from there.

import { NO_ROOM, hasRoom, stashDbWalking } from "../catalogue/index-task.ts";
import { reasonOf } from "../ether-error.ts";
import type { Host } from "../host.ts";
import { sceneIndex } from "../index/scene-index.ts";
import { n } from "../numbers.ts";
import { QUEUE, UPKEEP, type Level } from "../work/chooser.ts";
import { stopped, type Task, type TaskStep } from "../work/task.ts";
import { ThePornDBError, untilNextTurn, type ThePornDB } from "./client.ts";
import { CHANGES_EVERY_MS, changesDue, changesStep } from "./index-changes.ts";
import { changeThePornDBIndex, readThePornDBIndex, type ThePornDBIndex } from "./index-state.ts";
import { studiosPage, type Walked } from "./index-studios.ts";
import { firstRound, forgetWalk, roundPage } from "./index-walk.ts";
import { readThePornDBKey, thePornDBFor, thePornDBOn } from "./key.ts";
import { refused, thePornDBKeyRejected } from "./refusals.ts";

/** How long the walk waits when others take ThePornDB's turns. */
const WALK_WAITS_MS = 30_000;

const walkLeft = ({ walked, studios, rounds, owed }: ThePornDBIndex): boolean => !walked || studios !== undefined || rounds !== undefined || owed !== undefined;

const stand = (host: Host, why: string, wrong: boolean): Promise<void> => changeThePornDBIndex(host, (state) => ({ ...state, waits: { why, wrong } }));
const standForRoom = (host: Host): Promise<void> => stand(host, `${NO_ROOM}: the oldest are left out`, false);

/** ThePornDB can be asked: its token saved and its card on. */
const asksThePornDB = async (host: Host): Promise<boolean> => host.kinds !== undefined && (await readThePornDBKey(host)) !== null && (await thePornDBOn(host));

async function wanted(host: Host, now: number): Promise<Level | null> {
  if (!(await asksThePornDB(host))) return null;
  const state = await readThePornDBIndex(host);
  if (changesDue(state, now)) return UPKEEP;
  if (!walkLeft(state) || (await stashDbWalking(host))) return null;
  if (await hasRoom(host)) return QUEUE;
  if (!state.waits) await standForRoom(host);
  return null;
}

/** The state to go on from: the walk begun, or begun again for what a gap left out. */
async function underWay(host: Host, state: ThePornDBIndex, now: number): Promise<ThePornDBIndex> {
  if (state.studios || state.rounds) return state;
  await forgetWalk(host.kv);
  const studios = { page: 1, of: null };
  const { owed, ...rest } = state;
  if (state.walked) return { ...rest, studios, ...(owed ? { since: owed } : {}) };
  return { ...state, changedFrom: state.changedFrom ?? now, studios };
}

const progressOf = ({ studios, rounds, read, walked }: ThePornDBIndex): string =>
  studios ? `Reading ThePornDB's list of Studios: page ${n(studios.page)}${studios.of === null ? "" : ` of ${n(studios.of)}`}`
  : rounds ? `Reading ThePornDB's studio Scenes into the Scene index: ${n(read)} Scenes, round ${n(rounds.round)}, ${n(rounds.asked)} of ${n(rounds.lists)} lists`
  : walked ? "Every studio Scene of ThePornDB is in the Scene index"
  : "Reading ThePornDB's studio Scenes into the Scene index";

export async function thePornDBIndexStep(host: Host, now: number, options: { tpdb?: ThePornDB } = {}): Promise<TaskStep> {
  if (!(await asksThePornDB(host))) return { done: true, progress: "ThePornDB is not asked for Scenes." };
  const index = sceneIndex(host);
  if (await index.upkeep()) return { done: false, progress: "Tidying the Scene index", continueInMs: 0 };
  let state = await readThePornDBIndex(host);
  if (state.read > 0 && (await index.status()).rows.theporndb === 0) {
    // Lost from Ether's storage: read again from its source.
    await changeThePornDBIndex(host, () => ({ v: 1, read: 0, platforms: {} }));
    return { done: false, progress: "The Scene index is gone from Ether's storage: reading ThePornDB again", continueInMs: 0 };
  }
  const changes = changesDue(state, now);
  if (!changes) {
    if (!walkLeft(state) || (await stashDbWalking(host))) return { done: true, progress: "ThePornDB's Scenes in the Scene index are up to date." };
    if (!(await hasRoom(host))) {
      await standForRoom(host);
      return { done: true, progress: `ThePornDB's walk stands still: ${NO_ROOM}.` };
    }
    state = await underWay(host, state, now);
  }
  const doing = changes ? "Bringing ThePornDB's changes into the Scene index" : "Reading ThePornDB's studio Scenes into the Scene index";
  try {
    const tpdb = options.tpdb ?? thePornDBFor(host, (await readThePornDBKey(host))!);
    const walked: Walked = await (changes ? changesStep : state.studios?.read ? firstRound : state.studios ? studiosPage : roundPage)(host, tpdb, state, now);
    if ("step" in walked) return changes ? walked.step : lastInLine(walked.step);
    const { waits, ...next } = walked.state;
    // The changes go on while the walk stands still for want of room.
    const stays = changes && waits && !waits.wrong ? { waits } : {};
    await changeThePornDBIndex(host, (had) => ({ ...next, ...stays, ...(had.asked && !state.asked ? { asked: true as const } : {}) }));
    const over = changes ? !next.changes : !walkLeft(next);
    return { done: over, progress: over && changes ? "ThePornDB's changes are in the Scene index." : changes ? doing : progressOf(next), ...(over ? {} : { continueInMs: await untilNextTurn(host.kv) }) };
  } catch (caught) {
    const step = refused(caught, doing);
    if (step && !step.done) return changes ? step : lastInLine(step);
    if (!step && !(caught instanceof ThePornDBError)) throw caught;
    await stand(host, thePornDBKeyRejected(caught) ? "ThePornDB rejected the API token" : step ? "StashDB did not say how it names its Tags" : "ThePornDB did not answer; it is asked again every 15 minutes", true);
    return step ?? { done: true, failed: true, progress: `${doing} stopped, and carries on from here: ${reasonOf(caught)}` };
  }
}

/** The walk's own wait: long enough to leave ThePornDB's turns to the others, and not told to the job as refused. */
function lastInLine({ refused: put, ...step }: TaskStep): TaskStep {
  return put ? { ...step, continueInMs: Math.max(WALK_WAITS_MS, step.continueInMs ?? 0) } : step;
}

export const thePornDBIndexTask: Task = {
  id: "theporndb-index",
  name: "Scene index: ThePornDB",
  does: "Reads ThePornDB's studio Scenes, and each day's changes, for lists and searches",
  periodMs: CHANGES_EVERY_MS,
  sources: ["theporndb"],
  wanted,
  nextDueAt: async (host) => {
    const { changedFrom } = await readThePornDBIndex(host);
    return changedFrom === undefined ? null : changedFrom + CHANGES_EVERY_MS;
  },
  step: (host, now) => thePornDBIndexStep(host, now).catch(stopped("Reading ThePornDB into the Scene index")),
  runNow: async (host, now) => {
    if (!(await asksThePornDB(host))) return false;
    const state = await readThePornDBIndex(host);
    // The walk goes on by itself; the changes are asked for before they are due.
    if (state.changedFrom !== undefined) await changeThePornDBIndex(host, (had) => ({ ...had, asked: true }));
    return (await wanted(host, now)) !== null;
  },
};
