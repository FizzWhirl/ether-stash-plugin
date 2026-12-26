// ThePornDB's Scenes by id, many in one request: its GraphQL takes `findScene(id:)` under up to 100
// aliases (docs/scene-index/spec.md, "Measured"), where its REST API gives one a request. For what it
// changed each day (`index-changes.ts`), and for the Scenes of a page not held (`lookups/by-id.ts`).
//
// **A Scene kept from here is the one REST gives** (`source.ts`, `sceneFromThePornDB`), as the daily sync
// keeps it later from there. GraphQL says some of it otherwise (three Scenes read both ways, 2026-12-26):
// - its Studio has no parent, whatever it is under: `above` says it, from the directory of sites;
// - an unknown length is 0, and a time ends in +00:00;
// - of its addresses REST has the last;
// - its picture is REST's `background` whole, whose large one is a file beside it;
// - it does not give the site's own picture, REST's `image`: an item from here has no `backdrop` until the sync reads it.
//
// Only `/scenes` is behind it: a JAV title or a movie is not found.

import { thePornDbId } from "../catalogue/scene-id.ts";
import type { StashScene } from "../stashdb/client.ts";
import { ThePornDBError, type ThePornDB, type Waiting } from "./client.ts";
import { performerIdentity } from "./source.ts";

/** Scenes ThePornDB's GraphQL gives in one request. */
export const GRAPH_SCENES = 100;

type Urls = { url: string }[] | null;

/** A Scene as ThePornDB's GraphQL gives one: gender words and dates as StashDB spells them, ids its REST API's UUIDs, a Performer's the shared one's. Those after `tags` only when asked whole. */
export interface GraphScene {
  id: string;
  title: string | null;
  date: string | null;
  duration: number | null;
  created?: string | null;
  deleted?: boolean | null;
  studio: { id: string; name: string; urls?: Urls } | null;
  performers: { as: string | null; performer: { id: string; name: string; gender: string | null; birth_date: string | null; disambiguation?: string | null; images?: Urls; urls?: Urls } }[] | null;
  tags: { id: string; name: string }[] | null;
  details?: string | null;
  director?: string | null;
  updated?: string | null;
  urls?: Urls;
  images?: Urls;
  fingerprints?: { hash: string; algorithm: string; duration: number | null }[] | null;
}

/** What a row of the Scene index is made of. */
const ROW_FIELDS = "id title date duration created deleted studio { id name } performers { as performer { id name gender birth_date } } tags { id name }";
/** What an item is made of. */
const ITEM_FIELDS =
  "id title date duration created updated deleted details director urls { url } images { url } fingerprints { hash algorithm duration } studio { id name urls { url } } performers { as performer { id name gender birth_date disambiguation images { url } urls { url } } } tags { id name }";

const http = (url: string | undefined): url is string => url !== undefined && /^https?:\/\//i.test(url);

/** ThePornDB's large size of a Scene's background, as its REST API names it. */
const largeOf = (url: string): string => url.replace(/\/background\/([^/]+)\.[^./]+$/, "/background/c/$1-large.jpg");

/** A time as REST writes it. */
const timeOf = (time: string | null | undefined): string => time?.replace(/(?:\.\d+)?(?:Z|\+00:00)$/, ".000000Z") ?? "";

export function sceneFromGraph(s: GraphScene, above: { id: string; name: string } | null): StashScene {
  const url = s.urls?.at(-1)?.url;
  const image = s.images?.[0]?.url;
  const studioUrl = s.studio?.urls?.[0]?.url;
  const seen = new Set<string>();
  const performers = (s.performers ?? []).filter(({ performer: { id } }) => !seen.has(id) && seen.add(id));
  return {
    id: thePornDbId(s.id),
    title: s.title,
    details: s.details ?? null,
    release_date: s.date,
    production_date: null,
    duration: s.duration || null,
    fingerprints: (s.fingerprints ?? []).map(({ hash, algorithm, duration }) => ({ hash, algorithm: algorithm.toUpperCase(), duration: duration ?? 0, submissions: 1, reports: 0 })),
    code: null,
    director: s.director || null,
    deleted: false,
    created: timeOf(s.created),
    updated: timeOf(s.updated),
    urls: http(url) ? [{ url, site: { name: "Studio" } }] : [],
    studio: s.studio && { id: thePornDbId(s.studio.id), name: s.studio.name, parent: above && { id: thePornDbId(above.id), name: above.name }, ...(http(studioUrl) ? { url: studioUrl } : {}) },
    performers: performers.map(({ as, performer: p }) => {
      const picture = p.images?.[0]?.url;
      const identity = performerIdentity({ gender: null, birthday: p.birth_date, links: (p.urls ?? []).map((u) => u.url) });
      return {
        as: as && as !== p.name ? as : null,
        performer: {
          id: thePornDbId(p.id), name: p.name, disambiguation: p.disambiguation ?? null, gender: p.gender, deleted: false, merged_into_id: null, aliases: [], birth_date: p.birth_date,
          ...(http(picture) ? { images: [{ url: picture }] } : {}),
          ...(p.urls && (identity.birthday || identity.links.length > 0) ? { identity } : {}),
        },
      };
    }),
    tags: (s.tags ?? []).map((t) => ({ id: thePornDbId(t.id), name: t.name })),
    images: http(image) ? [{ url: largeOf(image), width: 1280, height: 720 }] : [],
  };
}

export interface ScenesById {
  found: GraphScene[];
  /** ThePornDB has them no more. */
  gone: string[];
  /** It had an error for these alone. */
  failed: string[];
}

/** These Scenes by UUID, `GRAPH_SCENES` at most, in one request. `whole`: with all an item is made of. `waiting`: someone waits for them (`ThePornDB.graphql`). */
export async function graphScenes(tpdb: ThePornDB, uuids: string[], { whole, waiting }: { whole?: true; waiting?: Waiting } = {}): Promise<ScenesById> {
  const asked = uuids.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (asked.length === 0) return { found: [], gone: [], failed: [] };
  const fields = whole ? ITEM_FIELDS : ROW_FIELDS;
  const { data, errors = [] } = await tpdb.graphql<GraphScene>(`{ ${asked.map((id, i) => `s${i}: findScene(id: "${id}") { ${fields} }`).join(" ")} }`, waiting);
  const failedOn = new Set(errors.map((e) => String(e.path?.[0] ?? "")));
  // An error that names no Scene is the whole request's.
  if (!data || failedOn.has("")) throw new ThePornDBError("bad_response", `ThePornDB's GraphQL answered an error: ${errors[0]?.message ?? "no data"}`);
  const out: ScenesById = { found: [], gone: [], failed: [] };
  asked.forEach((id, i) => {
    const scene = data[`s${i}`];
    if (failedOn.has(`s${i}`) || scene === undefined) out.failed.push(id);
    else if (scene === null || scene.deleted) out.gone.push(id);
    else out.found.push(scene);
  });
  return out;
}
