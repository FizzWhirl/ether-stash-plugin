// Every task the Background work job runs, in the order the job reads their wants and the Status
// page lists them. A new kind of background work is a task added here, never a job of its own.

import { sceneIndexTask } from "../catalogue/index-task.ts";
import { lateScenesTask } from "../catalogue/late-task.ts";
import { catalogueTask } from "../catalogue/work-task.ts";
import { fetchAheadTask } from "../lookups/fetch-ahead.ts";
import { localScanTask } from "../local/work-task.ts";
import { packFavouritesTask, preparedAheadTask } from "../playback/queue-tasks.ts";
import { feedTask, recheckTask } from "../playback/work-tasks.ts";
import { removalTask } from "../scope/removal.ts";
import { stashDbHistoryTask } from "../stashdb/history.ts";
import { sceneCountsTask } from "../stash/recount-task.ts";
import { thePornDBHistoryTask } from "../theporndb/history.ts";
import { thePornDBIndexTask } from "../theporndb/index-task.ts";
import { thePornDBMergeTask } from "../theporndb/merge.ts";
import { thePornDBTask } from "../theporndb/on-demand.ts";
import { stashDbLookupTask } from "../stashdb/lookups.ts";
import { thePornDBSyncTask } from "../theporndb/sync.ts";
import { thePornDBWideningTask } from "../theporndb/widening.ts";
import { wordsTask } from "../words/work-task.ts";
import type { Task } from "./task.ts";

export const TASKS: readonly Task[] = [catalogueTask, sceneIndexTask, thePornDBIndexTask, thePornDBSyncTask, thePornDBMergeTask, thePornDBTask, stashDbLookupTask, fetchAheadTask, sceneCountsTask, feedTask, recheckTask, localScanTask, preparedAheadTask, packFavouritesTask, thePornDBWideningTask, thePornDBHistoryTask, stashDbHistoryTask, removalTask, wordsTask, lateScenesTask];
