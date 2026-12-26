// Which of ThePornDB's sites its walk asks for Scenes, and as which lists (ADR-0010; docs/scene-index/spec.md,
// "Filling it"). Pure: `index-walk.ts` reads the list of sites and keeps it, 1,000 a key, until every
// one is known.
//
// - **A clip platform** is told by structure alone, as `keep.ts` tells one, but with every site known: a
//   parent or network at least `PLATFORM_SITES` sites are named after with a colon, and more than half of all
//   its sites. So a studio with a few series named after it is none (of 5,500 sites sampled on 2026-12-26, four
//   parents had 99.9% or more of their sites named so, in the hundreds, and one studio 4 of 8). Every site under
//   a platform is a creator's, however it is named, and is never asked for its Scenes.
// - **Lists:** the sites under a network are asked for as one list (`site_operation`), which saves
//   the last, part-filled page of each: about 33,000 of the 43,000 sites that are no creator's are under a network. A network
//   with a creator's site under it is never asked for whole: its sites go by their parent, under the same
//   rule, else one by one.
// - **A site under nobody and with nobody under it** may be a single creator's own, which its first
//   page says (`single-creator.ts`): `ListKind` "c".

import { fnv1a } from "../local/store.ts";
import { plain } from "../matching/fold-name.ts";
import type { TpdbSite } from "./client.ts";

/** Sites named after it that make a parent or network a clip platform, when they are most of its sites. */
export const PLATFORM_SITES = 10;

/** Sites others are named after with a colon, by ThePornDB number. */
export type Named = Record<string, { uuid: string | null; name: string }>;

/** What tells a site by its UUID in a few bytes: 32 bits, one in 100,000 told wrongly among 40,000 creators'. */
export const siteHash = (uuid: string): string => fnv1a(uuid.toLowerCase()).toString(36);

/** Whose name a site has before a colon, plain: `ManyVids: <creator>`. Null without one. */
export function prefixOf(name: string): string | null {
  const colon = name.indexOf(":");
  return colon > 0 ? plain(name.slice(0, colon)) || null : null;
}

const above = (site: TpdbSite): [number, TpdbSite | null | undefined][] =>
  ([[site.parent_id, site.parent], [site.network_id, site.network]] as const).map(([id, up]) => [Number(id ?? up?.id ?? 0) || 0, up]);

/**
 * A site as it is kept until all are read: `<number>.<parent>.<network>.<named after>.<siteHash>`, the
 * numbers in base 36 and 0 for none; the hash only of one not named after another. Whom it is
 * named after is added to `named`.
 */
export function siteRow(site: TpdbSite, named: Named): string {
  const prefix = prefixOf(site.name);
  const ups = above(site).map(([id, up]) => [id === site.id ? 0 : id, up] as const);
  const after = prefix === null ? undefined : ups.find(([id, up]) => id !== 0 && up && plain(up.name) === prefix);
  if (after) named[after[0]] ??= { uuid: after[1]!.uuid?.toLowerCase() ?? null, name: after[1]!.name };
  return `${[site.id, ups[0]![0], ups[1]![0], after?.[0] ?? 0].map((x) => x.toString(36)).join(".")}.${after ? "" : siteHash(site.uuid)}`;
}

/** "n": a site and all under it. "s": one site alone. "c": one that may be a single creator's own. */
export type ListKind = "n" | "s" | "c";

/** A list of the walk, as it is kept: its kind and site; past ThePornDB's 10,000, the round its pages count from and the days asked. */
export interface SceneList {
  kind: ListKind;
  site: number;
  /** Its page in a round is the round less this. */
  from: number;
  upTo?: { date: string; operation: "<=" | "<" };
}
export const writeList = ({ kind, site, from, upTo }: SceneList): string => `${kind}${site.toString(36)}${upTo ? `,${from},${upTo.operation},${upTo.date}` : ""}`;
export function readList(text: string): SceneList {
  const [name, from, operation, date] = text.split(",") as [string, string?, string?, string?];
  return { kind: name[0] as ListKind, site: parseInt(name.slice(1), 36), from: Number(from ?? 0), ...(date ? { upTo: { date, operation: operation as "<=" | "<" } } : {}) };
}

export interface SitesSorted {
  /** The lists to walk, those of most sites first, then the single sites, the newest first. */
  lists: string[];
  /** The clip platforms, by UUID. */
  platforms: Record<string, string>;
  /** Creators' sites whose names do not say so (`siteHash`). */
  creators: string[];
  /** How many sites are creators'. */
  leftOut: number;
}

/** What to walk of all these sites (`siteRow`); `known`: creators' own found out before. */
export function sortSites(rows: Iterable<string>, named: Named, known: ReadonlySet<string> = new Set()): SitesSorted {
  const sites = new Map<number, { up: number[]; hash: string }>();
  const under = new Map<number, number>();
  const after = new Map<number, number>();
  const add = (to: Map<number, number>, key: number) => to.set(key, (to.get(key) ?? 0) + 1);
  for (const row of rows) {
    const [id, parent, network, namedAfter] = row.split(".").slice(0, 4).map((x) => parseInt(x, 36)) as [number, number, number, number];
    // A page read twice, or the list moved by a new site.
    if (sites.has(id)) continue;
    // The network first: it is the longer list.
    const up = [...new Set([network, parent])].filter((x) => x !== 0);
    sites.set(id, { up, hash: row.slice(row.lastIndexOf(".") + 1) });
    for (const x of up) add(under, x);
    if (namedAfter) add(after, namedAfter);
  }
  const isPlatform = (id: number) => (after.get(id) ?? 0) >= PLATFORM_SITES && after.get(id)! > under.get(id)! / 2;
  const platforms = new Set([...after.keys()].filter(isPlatform));

  const creators: string[] = [];
  const withCreators = new Set<number>(platforms);
  let leftOut = 0;
  const isCreators = new Set<number>();
  for (const [id, { up, hash }] of sites) {
    const own = up.length === 0 && !under.has(id) && known.has(hash);
    if (!own && !platforms.has(id) && !up.some((x) => platforms.has(x))) continue;
    isCreators.add(id);
    leftOut++;
    if (hash) creators.push(hash);
    for (const x of up) withCreators.add(x);
  }
  const whole = new Map<number, number>();
  const single: string[] = [];
  const newestFirst = [...sites].filter(([id]) => !isCreators.has(id)).sort(([a], [b]) => b - a);
  for (const [id, { up }] of newestFirst) {
    const root = [...up, id].find((x) => under.has(x) && !withCreators.has(x));
    if (root !== undefined) add(whole, root);
    else single.push(writeList({ kind: up.length === 0 && !under.has(id) ? "c" : "s", site: id, from: 0 }));
  }
  return {
    lists: [...[...whole].sort(([, a], [, b]) => b - a).map(([site]) => writeList({ kind: "n", site, from: 0 })), ...single],
    platforms: Object.fromEntries([...platforms].flatMap((id) => (named[id]?.uuid ? [[named[id]!.uuid!, named[id]!.name]] : []))),
    creators,
    leftOut,
  };
}
