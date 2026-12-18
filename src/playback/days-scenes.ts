// A search's releases held against the day's other Scenes, asked of the Catalogue source.
//
// A Studio's release of the Scene's day with its performer Matches whatever its title (rule (f)).
// When the Studio put out several Scenes with that performer that day, a search can bring back
// only the other Scenes' releases, and nothing in the results says so (`withoutOtherScenes` needs
// this Scene's own release beside them). StashDB knows the day's Scenes: one request, made only
// when no release carries the Scene's whole title and one may be another's (`mayBeAnothers`), and
// each release that another of the day's Scenes names by title is left out (`namesAnother`).
// StashDB not set up or not answering leaves the releases as they were.

import { readApiKey, stashdbFor } from "../catalogue/job.ts";
import type { Host, KindItemInput } from "../host.ts";
import { sceneFacts } from "../matching/facts.ts";
import { carriesWholeTitle, mayBeAnothers, namesAnother } from "../matching/rule-f.ts";
import { SCENES_ON_A_DATE, type StashDB } from "../stashdb/client.ts";
import { catalogueSources } from "../catalogue/sources.ts";
import { factsFromItem, performerIdsOf } from "./search.ts";

export async function withoutTheDaysOtherScenes<T extends { title?: string }>(host: Host, item: KindItemInput, found: T[], stashdb?: StashDB): Promise<T[]> {
  const facts = factsFromItem(item);
  const titles = found.flatMap((c) => (c.title === undefined ? [] : [c.title]));
  if (!facts.date || titles.some((t) => carriesWholeTitle(facts, t)) || !titles.some((t) => mayBeAnothers(facts, t))) return found;
  const performerIds = performerIdsOf(item);
  if (performerIds.length === 0) return found;
  try {
    const apiKey = stashdb ? null : await readApiKey(host);
    const db = stashdb ?? (apiKey ? stashdbFor(host, apiKey) : null);
    const source = catalogueSources({ stashdb: db }).stashdb;
    if (!source?.scenesOn) return found;
    const others = (await source.scenesOn(facts.date, performerIds, SCENES_ON_A_DATE)).filter((s) => !s.deleted && s.id !== item.id).map(sceneFacts);
    if (others.length === 0) return found;
    return found.filter((c) => c.title === undefined || !namesAnother(facts, others, c.title));
  } catch {
    return found;
  }
}
