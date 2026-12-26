// Learned words (`learn.ts`) as a task of the Background work job (`work/job.ts`): a long queue
// (level 3), checked every 15 minutes. The waits between its questions and the language model's
// rate wait are the other tasks' time.

import { QUEUE } from "../work/chooser.ts";
import { fromJobStep, QUEUE_PERIOD_MS, stopped, wantedAs, type Task } from "../work/task.ts";
import { learnStep, runWordsNow, wordsWanted } from "./learn.ts";

export const wordsTask: Task = {
  id: "words",
  name: "Learned words",
  does: "Asks your language model about words that searches missed",
  periodMs: QUEUE_PERIOD_MS,
  wanted: wantedAs(QUEUE, wordsWanted),
  step: async (host, now, carried) => fromJobStep(await learnStep(host, carried === undefined ? {} : { continuation: carried }, undefined, now).catch(stopped("Learning"))),
  runNow: runWordsNow,
};
