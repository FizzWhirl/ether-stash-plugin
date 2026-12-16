// Scan now, the Local library page's button: Run now for the folder scan (background-work spec,
// "Run now"). It answers the Run now job, which Ether starts, or hands back when it runs.

import type { Toast } from "../actions.ts";
import type { Host } from "../host.ts";
import { runTaskNow } from "../work/job.ts";
import { pressRunNow, RUN_NOW_JOB } from "../work/routes.ts";
import { readScanState, scanRunning } from "./scan.ts";
import { localScanTask } from "./work-task.ts";

export async function scanNowAction(host: Host, now = Date.now()): Promise<{ job?: string; toast: Toast }> {
  // A scan under way: "is running", carried on by the Run now job (pressed without asking for a
  // second scan after it).
  if (scanRunning(await readScanState(host), now)) {
    await pressRunNow(host, localScanTask.id, now);
    return { job: RUN_NOW_JOB, toast: { text: `${localScanTask.name} is running`, kind: "info" } };
  }
  if (!(await runTaskNow(host, localScanTask.id, now))) return { toast: { text: "No folder picked. Pick folders for this add-on in Ether.", kind: "error" } };
  return { job: RUN_NOW_JOB, toast: { text: `${localScanTask.name} runs next`, kind: "info" } };
}
