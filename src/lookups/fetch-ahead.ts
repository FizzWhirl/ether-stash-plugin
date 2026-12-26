// The Scenes of the page after the one a Viewer scrolled to (`stash/index-list.ts`), fetched ahead by
// Background work, so that it answers from what is held.
//
// One small record: the latest page of each of the lists last scrolled, `MOST_PAGES` at most, each
// forgotten after `KEPT_MS`. A step fetches one, the latest first. Between pages the task stays under way
// `WATCHED_MS` longer, looking every `LOOK_EVERY_MS`: wants are read once a minute at most (`work/job.ts`),
// and a Viewer scrolls on sooner. A page a source does not answer is dropped: the Viewer's own request asks again.

import { markedHeld } from "../catalogue/index-held.ts";
import type { Host } from "../host.ts";
import { count } from "../numbers.ts";
import { readJSON } from "../storage.ts";
import { FIRST } from "../work/chooser.ts";
import { stopped, wantedAs, type Task, type TaskStep } from "../work/task.ts";
import { fetchById, keepFetched } from "./by-id.ts";

const AHEAD_KEY = "scene-index/ahead";
const MOST_PAGES = 8;
/** Scenes of a page fetched, at most: what one step writes in some seconds. */
const MOST_SCENES = 100;
const KEPT_MS = 10 * 60_000;
const WATCHED_MS = 2 * 60_000;
const LOOK_EVERY_MS = 3_000;
const FETCH_MS = 20_000;

/** The page after the last one shown of a list; `ids` empty once fetched. */
interface NextPage {
  list: string;
  ids: string[];
  at: number;
}

/** The pages noted lately, the latest first. */
const noted = async (host: Host, now: number): Promise<NextPage[]> => ((await readJSON<NextPage[]>(host.kv, AHEAD_KEY, (v) => Array.isArray(v))) ?? []).filter((p) => now - p.at < KEPT_MS);

/** Leaves a list's next page to Background work, in place of the one before it. Best effort. */
export async function fetchAhead(host: Host, list: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const now = Date.now();
  try {
    const others = (await noted(host, now)).filter((p) => p.list !== list);
    await host.kv.put(AHEAD_KEY, JSON.stringify([{ list, ids: ids.slice(0, MOST_SCENES), at: now }, ...others].slice(0, MOST_PAGES)));
  } catch {
    // The page fetches its Scenes itself.
  }
}

async function fetchAheadStep(host: Host, now: number): Promise<TaskStep> {
  const pages = await noted(host, now);
  const next = pages.find((p) => p.ids.length > 0);
  if (!next) {
    const scrolling = pages.some((p) => now - p.at < WATCHED_MS);
    return scrolling ? { done: false, progress: "Waiting for the next page.", continueInMs: LOOK_EVERY_MS } : { done: true, progress: "No page to fetch ahead." };
  }
  // One wrongly said to be held is fetched by the page itself.
  const held = await markedHeld(host, next.ids);
  const got = await fetchById(host, next.ids.filter((id) => !held.has(id)), now + FETCH_MS);
  const scenes = [...got.values()].filter((s) => s !== null);
  await keepFetched(host, scenes, now);
  // Read again: a Viewer may have scrolled on meanwhile.
  const later = await noted(host, now);
  await host.kv.put(AHEAD_KEY, JSON.stringify(later.map((p) => (p.list === next.list && p.at === next.at ? { ...p, ids: [] } : p))));
  return { done: false, progress: `Fetched ${count(scenes.length, "Scene")} of the next page.`, continueInMs: 0 };
}

const anyAhead = async (host: Host, now: number) => (await noted(host, now)).some((p) => p.ids.length > 0);

export const fetchAheadTask: Task = {
  id: "fetch-ahead",
  name: "The next page of lists",
  does: "Fetches the Scenes of the page a Viewer scrolls to next",
  sources: ["stashdb"],
  periodMs: 15 * 60_000,
  wanted: wantedAs(FIRST, anyAhead),
  step: (host, now) => fetchAheadStep(host, now).catch(stopped("Fetching the next page")),
  runNow: anyAhead,
};
