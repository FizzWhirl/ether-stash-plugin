// Both keys (#16, spec "Both keys"; grilling notes 8): a ThePornDB Performer is a StashDB Performer
// only when surely the same person, since a wrong pairing puts someone else's Scenes on a
// Performer's page and a missed one only shows a person twice.
//
// - **A StashDB link decides alone** (the coordinator's decision, measured 2026-12-19: ThePornDB's
//   `links` often hold `https://stashdb.org/performers/<uuid>`): the Performer it names is asked by
//   id and paired with no name check, unless StashDB has none or deleted them (one it merged away,
//   which `findPerformer` answers as itself, deleted, with `merged_into_id`, is the one it was
//   merged into); then the rule below decides.
// - **The rule** (`samePerformerAcrossSources`): a name or alias they share (case, accents and
//   punctuation aside, word breaks kept: `Ann Abel` is not `Anna Bel`), plus one more fact: the
//   same whole birthday, a web address both list (`sameLink`), or a Scene both sources hold
//   (`gap-fill.ts`'s Match) naming them. Two whole birthdays that differ refuse it whatever else
//   agrees, and so does a fact that fits two StashDB Performers of the name: a disambiguation tells
//   them apart, and nothing here can.
// - **When it is asked:** as ThePornDB Scenes are kept (`keep.ts`). A Scene StashDB holds pairs the
//   Performers both name, with no request; a Performer ThePornDB gives a birthday or an address is
//   looked up on StashDB once (by their StashDB link's id, else by StashDB's search for their name,
//   `performersByName`, kept only when a name or alias is theirs), and asked again a week later
//   when nothing paired. A Performer with
//   neither is paired only by a Scene both hold. ThePornDB's birthday counts only when
//   `birthday_type` is null (`source.ts`).
// - **A pairing is kept for good** (`performer-pair-store.ts`). ThePornDB Scenes kept after it name
//   the StashDB Performer (`withStashDbPerformers`), so a Viewer sees one person; either id's Scene
//   list asks for both (`performerTwins`), which covers the Scenes kept before; ThePornDB's id
//   opens the StashDB Performer; a Viewer's Favourite or rating of ThePornDB's reads as StashDB's
//   (`stash/viewer-state.ts`); and the sync (`sync.ts`, `pairsUpkeep`) follows a StashDB merge of
//   a paired Performer, weekly, and walks the ThePornDB history of a Favourite StashDB Performer's
//   twins.

import { sourceOfId } from "../catalogue/scene-id.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import type { Host } from "../host.ts";
import { askInGroups } from "../http-many.ts";
import { PERFORMERS_BY_ID } from "../stashdb/client.ts";
import { httpParts } from "../qs.ts";
import { requestsLeft } from "../lookups/lookups.ts";
import { StashDBError, type NamedPerformer, type StashPerformerRef, type StashScene } from "../stashdb/client.ts";
import { personName } from "../matching/fold-name.ts";
import { ensureTwin, readPair, writePair, type PerformerPair } from "./performer-pair-store.ts";

/** A ThePornDB Performer nothing paired is asked again after a week: StashDB may have added them. */
export const PERFORMER_ASK_AGAIN_MS = 7 * 24 * 60 * 60_000;
/** Performers asked of StashDB a request: by their link's id, and by name, a search each of up to 13 KB. */
const BY_ID_A_REQUEST = { size: PERFORMERS_BY_ID, smaller: 13 };
const BY_NAME_A_REQUEST = { size: 20, smaller: 6 };

/** What a ThePornDB Performer is known by, and the facts that can show who they are. */
export interface ThePornDBPerformerFacts {
  name: string;
  aliases: string[];
  /** A whole, exact birthday, `YYYY-MM-DD`, or null. */
  birthday: string | null;
  links: string[];
}

/** A StashDB Performer as the rule reads one. */
export type StashDbPerformerFacts = Pick<NamedPerformer, "id" | "name" | "disambiguation" | "aliases" | "birth_date" | "urls" | "deleted">;


const lower = (id: string) => id.toLowerCase();

/** A whole date (`YYYY-MM-DD`); StashDB's year or month alone is null. */
const wholeDay = (date: string | null | undefined) => (date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null);

/**
 * A web address as compared: its host (`www.` aside), path (no trailing slash) and query, any
 * case, without the scheme or a `#`. Null for a bare site (no path): a site is anyone's.
 */
function linkOf(url: string): string | null {
  const text = url.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  const host = httpParts(withScheme)?.hostname.replace(/^www\./, "");
  const rest = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^?#]*)(\?[^#]*)?/i.exec(withScheme);
  const path = (rest?.[1] ?? "").replace(/\/+$/, "");
  if (!host || path === "") return null;
  return `${host}${path}${rest?.[2] ?? ""}`.toLowerCase();
}

/** Whether the two list a web address in common (the whole address, its query too). */
export function sameLink(theirs: string[], ours: { url: string }[] | null | undefined): boolean {
  const links = new Set(theirs.map(linkOf).filter((l): l is string => l !== null));
  return (ours ?? []).some((u) => {
    const l = linkOf(u.url);
    return l !== null && links.has(l);
  });
}

/**
 * The StashDB Performer of these that a ThePornDB Performer surely is, or null: one known by a
 * name or alias of theirs, with the same whole birthday or a web address in common, or, when
 * `inSharedScene` (the candidates are the Performers of a Scene both sources hold), by the name
 * alone. Whole birthdays that differ refuse; so do two candidates that fit.
 */
export function samePerformerAcrossSources<T extends StashDbPerformerFacts>(tpdb: ThePornDBPerformerFacts, candidates: T[], inSharedScene = false): T | null {
  const names = new Set([tpdb.name, ...tpdb.aliases].map(personName).filter((n) => n !== ""));
  const fits = candidates.filter((c) => {
    if (c.deleted || ![c.name, ...(c.aliases ?? [])].some((n) => names.has(personName(n)))) return false;
    const born = wholeDay(c.birth_date);
    if (tpdb.birthday && born && tpdb.birthday !== born) return false;
    return inSharedScene || (tpdb.birthday !== null && born === tpdb.birthday) || sameLink(tpdb.links, c.urls);
  });
  return fits.length === 1 ? fits[0]! : null;
}

/** StashDB's Performer as a Scene names them. */
export const refOf = (p: StashDbPerformerFacts & Partial<Pick<NamedPerformer, "gender" | "images">>): StashPerformerRef => ({
  id: p.id,
  name: p.name,
  disambiguation: p.disambiguation ?? null,
  gender: p.gender ?? null,
  deleted: false,
  merged_into_id: null,
  aliases: p.aliases ?? [],
  birth_date: p.birth_date ?? null,
  ...(p.images?.[0]?.url ? { images: [{ url: p.images[0].url }] } : {}),
});

const factsOf = (p: StashPerformerRef): ThePornDBPerformerFacts => ({ name: p.name, aliases: p.aliases ?? [], birthday: p.identity?.birthday ?? null, links: p.identity?.links ?? [] });

/**
 * The StashDB Performer alive under this id: itself, or the one StashDB merged it into
 * (`findPerformer` is a plain read: a merged one is answered deleted, naming `merged_into_id`).
 * Null when StashDB has neither, or deleted it.
 */
export async function aliveStashDbPerformer(stashdb: Pick<CatalogueSource, "performersById">, id: string): Promise<NamedPerformer | null> {
  if (!stashdb.performersById) return null;
  const [found] = await stashdb.performersById([id]);
  if (found && !found.deleted) return found;
  if (!found?.merged_into_id) return null;
  const [survivor] = await stashdb.performersById([found.merged_into_id]);
  return survivor && !survivor.deleted ? survivor : null;
}

/**
 * The StashDB Performer each ThePornDB Performer of these Scenes surely is, by `tpdb-` id.
 * `held` is the StashDB Scene each of the Scenes kept with them surely is (one of
 * `StashDbHolds.matches`): each pairs the Performers both name. Asks StashDB for a Performer not paired yet who has a birthday or a web
 * address, once a week, `BY_ID_A_REQUEST` or `BY_NAME_A_REQUEST` a request and several requests at once (`askInGroups`).
 * When StashDB is out of reach on the way, `unasked` names the Performers left for a later keep, and
 * `failure` says why; one it answers with an error that lasts is not named, as asking again would not help.
 */
export async function stashDbPerformersOf(host: Host, stashdb: Pick<CatalogueSource, "performersByName" | "performersById">, scenes: StashScene[], held: Map<string, StashScene>, now: number): Promise<{ twins: Map<string, StashPerformerRef>; unasked: Set<string>; failure?: unknown }> {
  const out = new Map<string, StashPerformerRef>();
  const decided = new Map<string, PerformerPair | null>();
  const pairOf = async (id: string) => {
    if (!decided.has(id)) decided.set(id, await readPair(host.kv, id).catch(() => null));
    return decided.get(id)!;
  };
  const pair = async (id: string, ref: StashPerformerRef | null) => {
    decided.set(id, { v: 1, at: now, stashdb: ref });
    await writePair(host.kv, id, ref, now).catch(() => undefined);
  };

  // A Scene both hold: its Performers by name, with no request. A pairing made already stays, and
  // a Performer with a StashDB link is the one it names (below).
  for (const [sceneId, twin] of held) {
    const ours = scenes.find((s) => s.id === sceneId);
    const theirs = twin.performers.map(({ as, performer }) => ({ ...performer, birth_date: performer.birth_date ?? null, aliases: [...(performer.aliases ?? []), ...(as ? [as] : [])] }));
    for (const { performer } of ours?.performers ?? []) {
      if (sourceOfId(performer.id) !== "theporndb" || performer.identity?.stashdb || (await pairOf(performer.id))?.stashdb) continue;
      const same = samePerformerAcrossSources(factsOf(performer), theirs, true);
      if (same) await pair(performer.id, refOf(same));
    }
  }

  const asked = new Set<string>();
  const toAsk: StashPerformerRef[] = [];
  for (const s of scenes) {
    for (const { performer } of s.performers) {
      if (sourceOfId(performer.id) !== "theporndb" || asked.has(performer.id)) continue;
      asked.add(performer.id);
      const earlier = await pairOf(performer.id);
      if (earlier?.stashdb) {
        out.set(performer.id, earlier.stashdb);
        // StashDB's side of it, written again if a write at the same time lost it (`performer-pair-store.ts`).
        await ensureTwin(host.kv, earlier.stashdb.id, performer.id).catch(() => undefined);
        continue;
      }
      const facts = factsOf(performer);
      if ((earlier && now - earlier.at < PERFORMER_ASK_AGAIN_MS) || (!facts.birthday && facts.links.length === 0)) continue;
      toAsk.push(performer);
    }
  }
  const byLink = async (group: StashPerformerRef[]) => {
    const read = async (ids: string[]) => new Map(((await stashdb.performersById?.(ids)) ?? []).flatMap((p) => (p ? [[lower(p.id), p] as const] : [])));
    const found = await read(group.map((p) => p.identity!.stashdb!));
    // Whom StashDB merged the merged ones into, asked together.
    const into = [...found.values()].flatMap((p) => (p.deleted && p.merged_into_id ? [p.merged_into_id] : []));
    const survivors = into.length > 0 ? await read(into) : new Map<string, NamedPerformer>();
    return Promise.all(group.map(async (p) => {
      const named = found.get(lower(p.identity!.stashdb!));
      // Deleted or merged: whom StashDB merged them into, else by name.
      const linked = named?.deleted ? survivors.get(lower(named.merged_into_id ?? "")) : named;
      return linked && !linked.deleted ? refOf(linked) : ((await byName([p]))[0] ?? null);
    }));
  };
  const byName = async (group: StashPerformerRef[]) => {
    const found = (await stashdb.performersByName?.(group.map((p) => p.name))) ?? [];
    return group.map((p, i) => samePerformerAcrossSources(factsOf(p), found[i] ?? [])).map((same) => (same ? refOf(same) : null));
  };
  const [linked, named] = [toAsk.filter((p) => p.identity?.stashdb), toAsk.filter((p) => !p.identity?.stashdb)];
  const ask = async (group: StashPerformerRef[]) => (group[0]!.identity?.stashdb ? byLink(group) : byName(group));
  const unasked = new Set(toAsk.map((p) => p.id));
  const { failed } = await askInGroups([{ items: linked, ...BY_ID_A_REQUEST }, { items: named, ...BY_NAME_A_REQUEST }], requestsLeft(host), ask, async (group, found) => {
    for (const [i, performer] of group.entries()) {
      unasked.delete(performer.id);
      // Another keep may have paired them meanwhile: "none" never takes its place.
      const ref = found[i] ?? (await readPair(host.kv, performer.id).catch(() => null))?.stashdb ?? null;
      await pair(performer.id, ref);
      if (ref) out.set(performer.id, ref);
    }
  });
  if (failed && !(failed.reason instanceof StashDBError)) throw failed.reason;
  const outOfReach = failed?.reason instanceof StashDBError && failed.reason.failure === "unreachable";
  return outOfReach ? { twins: out, unasked, failure: failed.reason } : { twins: out, unasked: new Set() };
}

/** The Scene naming StashDB's Performer for each ThePornDB Performer paired with one (`stashDbPerformersOf`), credited as ThePornDB names them. */
export function withStashDbPerformers(scene: StashScene, twins: Map<string, StashPerformerRef>): StashScene {
  if (!scene.performers.some(({ performer }) => twins.has(performer.id))) return scene;
  const seen = new Set<string>();
  const performers = scene.performers.flatMap(({ as, performer }) => {
    const twin = twins.get(performer.id);
    const named = twin ? { as: as ?? (personName(performer.name) !== personName(twin.name) ? performer.name : null), performer: twin } : { as, performer };
    if (seen.has(named.performer.id)) return [];
    seen.add(named.performer.id);
    return [named];
  });
  return { ...scene, performers };
}
