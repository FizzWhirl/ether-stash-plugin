// Which of ThePornDB's sites its walk asks for Scenes, and as which lists, and what is kept of each site
// (ADR-0010; docs/scene-index/spec.md, "Filling it"). Pure: `index-studios.ts` reads the list of sites and
// keeps it, 1,000 a key, until every one is known.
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

import { plain } from "../matching/fold-name.ts";
import type { TpdbSite } from "./client.ts";

/** Sites named after it that make a parent or network a clip platform, when they are most of its sites. */
export const PLATFORM_SITES = 10;

/** Parents and networks by ThePornDB number (base 36): their UUID and name. */
export type Above = Record<string, [uuid: string, name: string]>;

/** What tells a site by its UUID in fewer bytes: its last 48 bits, which are random. */
const siteId = (uuid: string): string => uuid.slice(-12).toLowerCase();

/** Whose name a site has before a colon, plain: `ManyVids: <creator>`. Null without one. */
export function prefixOf(name: string): string | null {
  const colon = name.indexOf(":");
  return colon > 0 ? plain(name.slice(0, colon)) || null : null;
}

/** The numbers of a site's parent and network, 0 for none or itself; those that say their name are added to `above`. */
function upOf(site: TpdbSite, above: Above): [parent: number, network: number] {
  const number = (id: number | null, up: TpdbSite | null | undefined): number => {
    const n = Number(id ?? up?.id ?? 0) || 0;
    if (n === site.id) return 0;
    if (n !== 0 && up?.uuid) above[n.toString(36)] ??= [up.uuid.toLowerCase(), up.name];
    return n;
  };
  return [number(site.parent_id, site.parent), number(site.network_id, site.network)];
}

/**
 * A site as it is kept until all are read: `<number>.<parent>.<network>.<named after>.<siteId>`, the
 * numbers in base 36 and 0 for none. Its parent and network are added to `above`.
 */
export function siteRow(site: TpdbSite, above: Above): string {
  const prefix = prefixOf(site.name);
  const ups = upOf(site, above);
  const after = prefix === null ? 0 : (ups.find((n) => n !== 0 && plain(above[n.toString(36)]?.[1]) === prefix) ?? 0);
  return `${[site.id, ...ups, after].map((x) => x.toString(36)).join(".")}.${siteId(site.uuid)}`;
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
  /** The lists to walk, those of most sites first, then the single sites. */
  lists: string[];
  /** The clip platforms, by number in base 36. */
  platforms: string[];
  /** How many sites are creators'. */
  leftOut: number;
}

/** What to walk of all these sites (`siteRow`); `own`: creators' own found out before (`siteId`). For all 108,000 of ThePornDB's 2.3 s in Ether's QuickJS, within 64 MiB, and `filedSites` 0.9 s (measured 2026-12-26, made-up rows). */
export function sortSites(rows: readonly string[], own: ReadonlySet<string> = new Set()): SitesSorted {
  const seen = new Set<string>();
  const sites: string[][] = [];
  const under = new Map<string, number>();
  const after = new Map<string, number>();
  const add = (to: Map<string, number>, key: string) => to.set(key, (to.get(key) ?? 0) + 1);
  for (const row of rows) {
    const site = row.split(".");
    // A page read twice, or the list moved by a new site.
    if (seen.has(site[0]!)) continue;
    seen.add(site[0]!);
    sites.push(site);
    const [, parent, network, namedAfter] = site as [string, string, string, string];
    if (network !== "0") add(under, network);
    if (parent !== "0" && parent !== network) add(under, parent);
    if (namedAfter !== "0") add(after, namedAfter);
  }
  const platforms = new Set([...after.keys()].filter((id) => after.get(id)! >= PLATFORM_SITES && after.get(id)! > under.get(id)! / 2));

  const withCreators = new Set<string>(platforms);
  const studios: string[][] = [];
  for (const site of sites) {
    const [id, parent, network, , uuid] = site as [string, string, string, string, string];
    const alone = parent === "0" && network === "0" && !under.has(id);
    if (!platforms.has(id) && !platforms.has(parent) && !platforms.has(network) && !(alone && own.has(uuid))) studios.push(site);
    else for (const up of [parent, network]) if (up !== "0") withCreators.add(up);
  }
  const whole = new Map<string, number>();
  const single: string[] = [];
  const isWhole = (id: string) => id !== "0" && under.has(id) && !withCreators.has(id);
  for (const [id, parent, network] of studios as [string, string, string][]) {
    // The network first: it is the longer list.
    const root = isWhole(network) ? network : isWhole(parent) ? parent : isWhole(id) ? id : null;
    if (root !== null) add(whole, root);
    else single.push(`${parent === "0" && network === "0" && !under.has(id) ? "c" : "s"}${id}`);
  }
  return { lists: [...[...whole].sort(([, a], [, b]) => b - a).map(([id]) => `n${id}`), ...single], platforms: [...platforms], leftOut: sites.length - studios.length };
}

// The directory of sites, kept once the lists are made: ThePornDB's changes give a site's id and name
// and nothing of what it is under (`index-changes.ts`). In `SITE_KEYS` texts by `siteId`, each
// ` <siteId>.<what is known> …`: the number of its parent, else of its network; nothing, under nobody; or `CREATORS`.
// A creator's site named after its platform is not in it: the name says so, and they are most of all sites.

export const SITE_KEYS = 64;
export const siteKeyOf = (uuid: string): number => parseInt(uuid.slice(-2), 16) % SITE_KEYS;
/** A creator's site: under a platform; or one's own, by its first page. */
export const CREATORS = "!";
export const CREATORS_OWN = "?";

/** The directory of these sites, a text a key. */
export function filedSites(rows: readonly string[], platforms: readonly string[], own: ReadonlySet<string>): string[] {
  const isPlatform = new Set(platforms);
  const out = Array.from({ length: SITE_KEYS }, (): string[] => []);
  for (const row of rows) {
    const [id, parent, network, after, uuid] = row.split(".") as [string, string, string, string, string];
    if (isPlatform.has(after)) continue;
    const up = parent !== "0" ? parent : network !== "0" ? network : "";
    const known = isPlatform.has(id) || isPlatform.has(parent) || isPlatform.has(network) ? CREATORS : up === "" && own.has(uuid) ? CREATORS_OWN : up;
    out[siteKeyOf(uuid)]!.push(`${uuid}.${known}`);
  }
  return out.map((sites) => (sites.length === 0 ? "" : ` ${sites.join(" ")} `));
}

/** What one key's text knows of a site; undefined when it is not there. */
export function siteIn(text: string, uuid: string): string | undefined {
  const at = text.indexOf(` ${siteId(uuid)}.`);
  return at < 0 ? undefined : text.slice(at + 14, text.indexOf(" ", at + 14));
}

/** The text with this known of the site. */
export function withSite(text: string, uuid: string, known: string): string {
  const had = siteIn(text, uuid);
  const entry = ` ${siteId(uuid)}.`;
  return had === undefined ? `${text.trimEnd()}${entry}${known} ` : text.replace(`${entry}${had} `, `${entry}${known} `);
}

/** The creators' own sites a key's text has (`CREATORS_OWN`). */
export const ownIn = (text: string): string[] => [...text.matchAll(/ ([0-9a-f]{12})\.\?/g)].map((m) => m[1]!);

/** What is known of a site ThePornDB gave by itself. Its parent or network is added to `above`. */
export function knownOf(site: TpdbSite, above: Above, isPlatform: (uuid: string) => boolean): string {
  const ups = upOf(site, above).filter((n) => n !== 0).map((n) => n.toString(36));
  if (isPlatform(site.uuid.toLowerCase()) || ups.some((n) => above[n] && isPlatform(above[n][0]))) return CREATORS;
  return ups[0] ?? "";
}
