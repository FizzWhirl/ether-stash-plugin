// ThePornDB's list of sites read for its walk into the Scene index, a page a request, and what is kept of
// it from then on: the lists to walk (`index-walk.ts`), and a directory that says what each site is
// under, or that it is a creator's (`index-sites.ts`). ThePornDB's changes need that: GraphQL gives a Scene's site with no
// parent, whatever it is under (measured 2026-12-26). A site added since is asked for by itself, once (`learnSite`).

import type { Host, KvService } from "../host.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import { ThePornDBError, type ThePornDB, type TpdbSite } from "./client.ts";
import { CREATORS, CREATORS_OWN, filedSites, knownOf, ownIn, SITE_KEYS, siteIn, siteKeyOf, siteRow, sortSites, withSite, type Above } from "./index-sites.ts";
import type { ThePornDBIndex } from "./index-state.ts";
import { besides, leaveOut, noLongerLeftOut } from "./left-out.ts";
import type { TaskStep } from "../work/task.ts";

const STUDIOS_PREFIX = "theporndb/index/studios/";
const ABOVE_KEY = "theporndb/index/above";
const siteKey = (k: number) => `theporndb/index/sites/${k}`;

/** Sites a page: ThePornDB's most for that list (1,000 is a 422; measured 2026-12-26). */
const SITES_A_PAGE = 100;
/** Pages of sites kept in one key. */
const PAGES_A_KEY = 10;

/** Ten pages of sites as they are read: their rows (`siteRow`), and the parents and networks they name. */
interface Pages {
  rows: string[];
  above: Above;
}
const pagesKept = kvRecords<Pages>((v) => Array.isArray(v.rows) && isKeyed(v.above), () => ({ rows: [], above: {} }));
const aboveKept = kvRecords<Above>(isKeyed, () => ({}));

/** What one request brought: the state to keep, or the step to answer when nothing moved. */
export type Walked = { state: ThePornDBIndex } | { step: TaskStep };

export async function forgetPages(kv: KvService): Promise<void> {
  for (const key of (await kv.list(STUDIOS_PREFIX)) ?? []) await kv.delete(key);
}

/** One page of ThePornDB's sites. */
export async function studiosPage(host: Host, tpdb: ThePornDB, state: ThePornDBIndex, now: number): Promise<Walked> {
  const { page, of } = state.studios!;
  const ask = async (p: number, by = tpdb) => {
    const answer = await by.get<{ data?: TpdbSite[]; meta?: { last_page?: number } }>("/sites", { page: p, per_page: SITES_A_PAGE });
    if (!Array.isArray(answer?.data)) throw new ThePornDBError("bad_response", "ThePornDB answered /sites without a list");
    return { sites: answer.data, last: Number(answer.meta?.last_page) || p };
  };
  let got: { sites: TpdbSite[]; last: number };
  try {
    got = await ask(page);
  } catch (caught) {
    const left = await leaveOut(host, "index", { id: `sites/${page}`, what: `page ${page} of its list of sites` }, caught, now, async () => (await ask(page + 1, besides(tpdb))).sites.length >= 0);
    if (left === null) throw caught;
    if (left !== "out") return { step: left };
    got = { sites: [], last: of ?? page + 1 };
  }
  await pagesKept.change(host.kv, `${STUDIOS_PREFIX}${Math.floor((page - 1) / PAGES_A_KEY)}`, (had) => {
    const { rows, above } = (page - 1) % PAGES_A_KEY === 0 ? { rows: [], above: {} } : had;
    return { rows: [...rows, ...got.sites.map((s) => siteRow(s, above))], above };
  });
  return { state: { ...state, studios: page < got.last ? { page: page + 1, of: got.last } : { page, of: got.last, read: true } } };
}

/** Every site read: files them in the directory, and answers the platforms, by UUID, and the lists to walk. */
export async function sortStudios(host: Host, { studios }: ThePornDBIndex): Promise<{ lists: string[]; platforms: Record<string, string> }> {
  const { kv } = host;
  const rows: string[] = [];
  const above: Above = {};
  for (let k = 0; k * PAGES_A_KEY < studios!.page; k++) {
    const part = await pagesKept.read(kv, `${STUDIOS_PREFIX}${k}`);
    for (const row of part.rows) rows.push(row);
    Object.assign(above, part.above);
  }
  const own = new Set<string>();
  for (let k = 0; k < SITE_KEYS; k++) for (const id of ownIn((await kv.get(siteKey(k))) ?? "")) own.add(id);
  const { lists, platforms } = sortSites(rows, own);
  await kv.put(ABOVE_KEY, JSON.stringify(above));
  for (const [k, text] of filedSites(rows, platforms, own).entries()) await kv.put(siteKey(k), text);
  await noLongerLeftOut(kv, "index", (id) => id.startsWith("sites/"));
  return { lists, platforms: Object.fromEntries(platforms.flatMap((id) => (above[id] ? [above[id]] : []))) };
}

/** What a site is under, `"creators"`, or undefined for one not in the directory. */
export type SiteKnown = { id: string; name: string } | "creators" | null | undefined;

/** Looks sites up in the directory by UUID, each key and the names read once. */
export function siteDirectory(host: Host): (uuid: string) => Promise<SiteKnown> {
  const texts = new Map<number, string>();
  let above: Above | undefined;
  return async (uuid) => {
    const k = siteKeyOf(uuid);
    if (!texts.has(k)) texts.set(k, (await host.kv.get(siteKey(k))) ?? "");
    const known = siteIn(texts.get(k)!, uuid);
    if (known === undefined) return undefined;
    if (known === CREATORS || known === CREATORS_OWN) return "creators";
    if (known === "") return null;
    const up = (above ??= await aboveKept.read(host.kv, ABOVE_KEY))[known];
    return up ? { id: up[0], name: up[1] } : null;
  };
}

async function noteSite(kv: KvService, uuid: string, known: string): Promise<void> {
  const key = siteKey(siteKeyOf(uuid));
  await kv.put(key, withSite((await kv.get(key)) ?? "", uuid, known));
}

/** A site's first page showed it to be a creator's own. */
export const noteCreatorsOwn = (host: Host, uuid: string): Promise<void> => noteSite(host.kv, uuid, CREATORS_OWN);

/** Asks ThePornDB for a site not in the directory, and adds it. One it has not, or fails on every time, is noted as under nobody. Answers the step to answer when it is to be tried again. */
export async function learnSite(host: Host, tpdb: ThePornDB, uuid: string, platforms: Record<string, string>, now: number): Promise<TaskStep | null> {
  let site: TpdbSite | undefined;
  try {
    site = (await tpdb.get<{ data?: TpdbSite }>(`/sites/${uuid}`))?.data;
  } catch (caught) {
    const id = `site/${uuid}`;
    const left = await leaveOut(host, "index", { id, what: `the site ${uuid}` }, caught, now, async () => Array.isArray((await besides(tpdb).get<{ data?: unknown }>("/sites", { page: 1 }))?.data));
    if (left === null) throw caught;
    if (left !== "out") return left;
    await noLongerLeftOut(host.kv, "index", id);
  }
  const above: Above = {};
  const known = site?.uuid ? knownOf(site, above, (id) => platforms[id] !== undefined) : "";
  if (known in above) await aboveKept.change(host.kv, ABOVE_KEY, (had) => (had[known] ? null : { ...had, ...above }));
  await noteSite(host.kv, uuid, known);
  return null;
}
