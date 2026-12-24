// The folder scan (`scan.ts`) as a task of the Background work job (`work/job.ts`): regular upkeep
// (level 2). Its period is the Owner's interval (`scanMinutes`, hourly by default), read with its want.

import { UPKEEP } from "../work/chooser.ts";
import { stopped, wantedAs, type Task } from "../work/task.ts";
import { askForScan, LOCAL_SCAN_MINUTES, LOCAL_SCAN_TASK_ID, LOCAL_SCAN_TASK_NAME, localScanDueAt, localScanStep, localScanWanted, scanMinutes } from "./scan.ts";

export const localScanTask: Task = {
  id: LOCAL_SCAN_TASK_ID,
  name: LOCAL_SCAN_TASK_NAME,
  does: "Reads your folders for new and missing files",
  periodMs: LOCAL_SCAN_MINUTES * 60_000,
  ownerPeriodMs: async (host) => (await scanMinutes(host)) * 60_000,
  wanted: wantedAs(UPKEEP, localScanWanted),
  nextDueAt: localScanDueAt,
  step: (host) => localScanStep(host).catch(stopped("Scanning the local library")),
  runNow: askForScan,
};
