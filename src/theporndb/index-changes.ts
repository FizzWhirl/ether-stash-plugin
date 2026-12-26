// What ThePornDB changes, brought into the Scene index once a day (docs/scene-index/spec.md, "Filling
// it"): new Scenes, edits, deletions. `/changes/scenes` lists the ids, 100 a page, and GraphQL gives
// those 100 Scenes in one request (measured 2026-12-26: about 5,000 a day, so some 100 requests, five
// minutes at the pace).
//
// - **From the walk's start on,** and from each run's start for the next, a little before
//   (`OVERLAP_MS`): what changes while a run reads the list is read again.
// - **A Scene's Studio** has a name here and never a parent, so what it is under is read from the directory
//   made of the list of sites (`index-studios.ts`). A site not in it is asked for by itself, and its Scenes
//   fetched after.
// - **A creator's Scene** is dropped, and one of a site that became a creator's: by its name, a platform's and a
//   colon; by the directory; and by `namedAfterItsPerformer`.
// - **A request that fails** is asked again for half as many Scenes, down to one: ThePornDB may fail on
//   one of them every time. That one is left out, tried again a day later (`left-out.ts`), and the
//   others go on; so is a page of the walk left out before.
// - **A gap** ThePornDB no longer lists (it goes back two weeks, and lists 10,000 changes at most) is
//   caught up by the walk (`ThePornDBIndex.owed`): its sites and rounds again, each list only until its
//   Scenes were released before the gap. An older Scene edited or deleted in the gap stays as it was.

import { indexDropped } from "../catalogue/index-writes.ts";
import { thePornDbId } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import { plain } from "../matching/fold-name.ts";
import type { StashScene } from "../stashdb/client.ts";
import type { TaskStep } from "../work/task.ts";
import { CHANGES_PER_PAGE, PER_PAGE, ThePornDBError, type ThePornDB } from "./client.ts";
import { prefixOf } from "./index-sites.ts";
import type { ChangesRun, ThePornDBIndex } from "./index-state.ts";
import { learnSite, siteDirectory, type Walked } from "./index-studios.ts";
import { indexThePornDBScenes, pageAgain } from "./index-walk.ts";
import { besides, dueAgain, leaveOut, leftOut, noLongerLeftOut, type LeftOut } from "./left-out.ts";
import { namedAfterItsPerformer } from "./single-creator.ts";

const DAY_MS = 86_400_000;
export const CHANGES_EVERY_MS = DAY_MS;
const OVERLAP_MS = 10 * 60_000;
/** How far back ThePornDB is asked: it refuses more than two weeks. */
const FURTHEST_MS = 13 * DAY_MS;
/** After a gap, Scenes released up to this long before it are walked too: many are added some days after their date. */
const RELEASED_BEFORE_MS = 14 * DAY_MS;

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const earlier = (a: string | undefined, b: string): string => (a !== undefined && a < b ? a : b);

/** A Scene as ThePornDB's GraphQL gives one: gender words and dates as StashDB spells them, ids its REST API's UUIDs, a Performer's the shared one's. */
interface GraphScene {
  id: string;
  title: string | null;
  date: string | null;
  duration: number | null;
  created?: string | null;
  deleted?: boolean | null;
  studio: { id: string; name: string } | null;
  performers: { as: string | null; performer: { id: string; name: string; gender: string | null; birth_date: string | null } }[] | null;
  tags: { id: string; name: string }[] | null;
}
const FIELDS = "id title date duration created deleted studio { id name } performers { as performer { id name gender birth_date } } tags { id name }";

function sceneFromGraph(s: GraphScene, above: { id: string; name: string } | null): StashScene {
  return {
    id: thePornDbId(s.id),
    title: s.title,
    details: null,
    release_date: s.date,
    production_date: null,
    duration: s.duration,
    fingerprints: [],
    code: null,
    director: null,
    deleted: false,
    created: s.created ?? "",
    updated: "",
    urls: [],
    studio: s.studio && { id: thePornDbId(s.studio.id), name: s.studio.name, parent: above && { id: thePornDbId(above.id), name: above.name } },
    performers: (s.performers ?? []).map(({ as, performer: p }) => ({
      as: as && as !== p.name ? as : null,
      performer: { id: thePornDbId(p.id), name: p.name, disambiguation: null, gender: p.gender, deleted: false, merged_into_id: null, aliases: [], birth_date: p.birth_date },
    })),
    tags: (s.tags ?? []).map((t) => ({ id: thePornDbId(t.id), name: t.name })),
    images: [],
  };
}

interface Fetched {
  found: GraphScene[];
  /** ThePornDB has them no more. */
  gone: string[];
  /** It had an error for these alone. */
  failed: string[];
}

/** These Scenes by UUID, in one request. */
async function fetchScenes(tpdb: ThePornDB, uuids: string[], now = false): Promise<Fetched> {
  const asked = uuids.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (asked.length === 0) return { found: [], gone: [], failed: [] };
  const { data, errors = [] } = await tpdb.graphql<GraphScene>(`{ ${asked.map((id, i) => `s${i}: findScene(id: "${id}") { ${FIELDS} }`).join(" ")} }`, now);
  const failedOn = new Set(errors.map((e) => String(e.path?.[0] ?? "")));
  // An error that names no Scene is the whole request's.
  if (!data || failedOn.has("")) throw new ThePornDBError("bad_response", `ThePornDB's GraphQL answered an error: ${errors[0]?.message ?? "no data"}`);
  const out: Fetched = { found: [], gone: [], failed: [] };
  asked.forEach((id, i) => {
    const scene = data[`s${i}`];
    if (failedOn.has(`s${i}`) || scene === undefined) out.failed.push(id);
    else if (scene === null || scene.deleted) out.gone.push(id);
    else out.found.push(scene);
  });
  return out;
}

/** What is still to be asked before some Scenes can go in: their sites, and the Scenes. */
interface Unknown {
  sites: string[];
  ids: string[];
}

/** Puts these in the index, but those that left ThePornDB or are a creator's, which leave it. Answers those whose site the directory has not. */
async function bringIn(host: Host, state: ThePornDBIndex, { found, gone }: Fetched, now: number): Promise<Unknown> {
  const platformNames = new Set(Object.values(state.platforms).map((name) => plain(name)));
  const directory = siteDirectory(host);
  const [scenes, out]: [StashScene[], string[]] = [[], gone.map(thePornDbId)];
  const unknown: Unknown = { sites: [], ids: [] };
  for (const s of found) {
    const creatorsByName = !!s.studio && platformNames.has(prefixOf(s.studio.name) ?? "");
    const site = !s.studio ? null : creatorsByName ? "creators" : await directory(s.studio.id);
    if (site === undefined) {
      unknown.ids.push(s.id);
      if (!unknown.sites.includes(s.studio!.id)) unknown.sites.push(s.studio!.id);
      continue;
    }
    const scene = sceneFromGraph(s, site === "creators" ? null : site);
    if (site === "creators" || namedAfterItsPerformer(scene)) out.push(scene.id);
    else scenes.push(scene);
  }
  await indexDropped(host, out);
  await indexThePornDBScenes(host, scenes, now);
  return unknown;
}

export const changesDue = ({ studios, walked, changes, changedFrom, asked }: ThePornDBIndex, now: number): boolean =>
  // Not before the platforms are known: every creator's changed Scene would be let in.
  changedFrom !== undefined && (walked === true || !studios) && (changes !== undefined || asked === true || now - changedFrom >= CHANGES_EVERY_MS);

/** The state with a run of changes begun. */
function begun(state: ThePornDBIndex, now: number): ThePornDBIndex & { changes: ChangesRun } {
  const since = state.changedFrom! - OVERLAP_MS;
  const from = Math.max(since, now - FURTHEST_MS);
  const { asked: _, ...rest } = state;
  return {
    ...rest,
    ...(from > since ? { owed: earlier(state.owed, dayOf(since - RELEASED_BEFORE_MS)) } : {}),
    changes: { startedAt: now, from: new Date(from).toISOString(), page: 1, ids: [], size: CHANGES_PER_PAGE, sites: [], failed: [] },
  };
}

/** One request of a day's changes. */
export async function changesStep(host: Host, tpdb: ThePornDB, given: ThePornDBIndex, now: number): Promise<Walked> {
  const state = given.changes ? { ...given, changes: given.changes } : begun(given, now);
  const run = state.changes;
  const keep = (changes: ChangesRun, more: Partial<ThePornDBIndex> = {}): Walked => ({ state: { ...state, ...more, changes } });

  const due = dueAgain(await leftOut(host.kv, "index"), now).find((e) => e.again);
  if (due) return triedAgain(host, tpdb, state, due, now);

  const site = run.sites[0];
  if (site !== undefined) {
    const later = await learnSite(host, tpdb, site, state.platforms, now);
    return later ? { step: later } : keep({ ...run, sites: run.sites.slice(1) });
  }
  if (run.ids.length === 0 && run.page !== null) {
    const missed = { owed: earlier(state.owed, dayOf(Date.parse(run.from) - RELEASED_BEFORE_MS)) };
    let got: Awaited<ReturnType<ThePornDB["changes"]>>;
    try {
      got = await tpdb.changes("scenes", run.from, run.page);
    } catch (caught) {
      const page = run.page;
      const id = `changes/${run.from}/${page}`;
      const left = await leaveOut(host, "index", { id, what: `page ${page} of the changed Scenes` }, caught, now, async () => Array.isArray((await tpdb.getNow<{ data?: unknown }>("/changes/scenes", { from: run.from, page: page + 1 }))?.data));
      if (left === null) throw caught;
      if (left !== "out") return { step: left };
      // What it lists is caught up as a gap is.
      await noLongerLeftOut(host.kv, "index", id);
      return keep({ ...run, page: page + 1 }, missed);
    }
    const owed = got.capped ? missed : {};
    return keep({ ...run, ids: got.ids, page: got.more ? run.page + 1 : null }, owed);
  }
  if (run.ids.length === 0 && run.failed.length > 0) return keep({ ...run, ids: run.failed, failed: [], size: 1 });
  if (run.ids.length === 0) {
    const { changes: _, ...rest } = state;
    return { state: { ...rest, changedFrom: run.startedAt } };
  }

  const asked = run.ids.slice(0, run.size);
  const rest = run.ids.slice(asked.length);
  let got: Fetched;
  try {
    got = await fetchScenes(tpdb, asked);
    if (asked.length === 1 && got.failed.length > 0) throw new ThePornDBError("bad_response", "ThePornDB's GraphQL answered an error for this Scene");
  } catch (caught) {
    if (!(caught instanceof ThePornDBError) || (caught.failure !== "unreachable" && caught.failure !== "bad_response")) throw caught;
    if (asked.length > 1) return keep({ ...run, size: Math.floor(asked.length / 2) });
    const left = await sceneLeftOut(host, tpdb, asked[0]!, caught, now);
    if (left === null) throw caught;
    return left === "out" ? keep({ ...run, ids: rest }) : { step: left };
  }
  const unknown = await bringIn(host, state, got, now);
  return keep({ ...run, ids: [...unknown.ids, ...rest], sites: unknown.sites, failed: [...run.failed, ...got.failed], size: Math.min(CHANGES_PER_PAGE, run.size * 2) });
}

const sceneLeftOut = (host: Host, tpdb: ThePornDB, uuid: string, caught: unknown, now: number) =>
  leaveOut(host, "index", { id: `scene/${uuid}`, what: `the changed Scene ${uuid}`, again: { scene: uuid } }, caught, now, () => answersAnotherScene(tpdb, uuid, now));

/** Whether GraphQL answers for another Scene, one of `/scenes`' first page. */
async function answersAnotherScene(tpdb: ThePornDB, uuid: string, now: number): Promise<boolean> {
  const listed = (await tpdb.getNow<{ data?: { id: string }[] }>("/scenes", { page: 1, per_page: PER_PAGE }))?.data ?? [];
  const others = listed.map((s) => s.id).filter((id) => id.toLowerCase() !== uuid.toLowerCase());
  if (others.length === 0) return true;
  return (await fetchScenes(tpdb, [others[Math.floor(now / 60_000) % others.length]!], true)).failed.length === 0;
}

/** What was left out a day ago or longer, asked for once more. */
async function triedAgain(host: Host, tpdb: ThePornDB, state: ThePornDBIndex & { changes: ChangesRun }, { id, what, again }: LeftOut, now: number): Promise<Walked> {
  const { scene, list, page } = again as { scene?: string; list?: string; page?: number };
  let { changes } = state;
  try {
    if (scene !== undefined) {
      const got = await fetchScenes(tpdb, [scene]);
      if (got.failed.length > 0) throw new ThePornDBError("bad_response", "ThePornDB's GraphQL answered an error for this Scene");
      const unknown = await bringIn(host, state, got, now);
      changes = { ...changes, ids: [...unknown.ids, ...changes.ids], sites: [...changes.sites, ...unknown.sites] };
    } else await pageAgain(host, tpdb, { list: list!, page: page! }, now);
  } catch (caught) {
    const left = scene !== undefined
      ? await sceneLeftOut(host, tpdb, scene, caught, now)
      : await leaveOut(host, "index", { id, what, again: again! }, caught, now, async () => Array.isArray((await besides(tpdb).get<{ data?: unknown }>("/scenes", { page: 1 }))?.data));
    if (left === null) throw caught;
    return left === "out" ? { state } : { step: left };
  }
  await noLongerLeftOut(host.kv, "index", id);
  return { state: { ...state, changes } };
}
