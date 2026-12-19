// One creator's own site that ThePornDB lists as a site of its own, told apart by structure alone
// (no site is named here; the Owner's decision of 2026-12-20, #83). Measured on 2026-11-18's whole
// day (docs/stashdb-scopes/spec.md, "Creator sites"): about 18–33% of the Scenes the colon test
// (`keep.ts`, `isCreatorSite`) leaves as studios' are a single creator's, and none of those sampled
// Matched a Release on the Owner's indexers.
//
// - **Rule A** (free, each Scene): the site's name, case, spaces and punctuation aside, is the name,
//   an alias or the credited name of one of the Scene's Performers (`Lelu Love`, `Sara Jay`).
// - **Rule B** (one request a site, kept about 90 days): a site with no parent and no network
//   whose newest 25 Scenes have one Performer in 80% of them or more (`Grande Ricardo`, Ricardo
//   Grande in 25 of 25). Only parentless sites: on sites with a parent it caught POV studios whose
//   producer is in every Scene (Hardcore Holiday, TSPOV). Read only for the walk of the Recent days
//   (`widening.ts`), never within a Viewer's request: a site the walk meets unread is queued
//   (`queueSiteReads`) and read by the walk's next step (`readNextSite`), and counts as a studio
//   until then. Every keep reads the verdicts kept (`singleCreatorSites`), so "Off" leaves such a
//   site out of a lookup too once it is read.

import type { Host } from "../host.ts";
import { fnvBucket } from "../local/store.ts";
import { plain } from "../matching/fold-name.ts";
import type { StashScene } from "../stashdb/client.ts";
import { readJSON } from "../storage.ts";
import { PER_PAGE, type ThePornDB, type TpdbScene, type TpdbSite } from "./client.ts";

/** Rule A: the Scene's Studio is named after one of its Performers. */
export function namedAfterItsPerformer(scene: StashScene): boolean {
  const studio = plain(scene.studio?.name);
  if (!studio) return false;
  return scene.performers.some(({ as, performer }) => [performer.name, ...(performer.aliases ?? []), as].some((name) => plain(name) === studio));
}

/** A Studio with no parent and no network: the only kind rule B judges. */
export const parentless = (studio: StashScene["studio"]): boolean => !!studio && !studio.parent && !studio.network;

/** Rule B: one Performer in this share of a site's newest Scenes or more. */
export const ONE_PERFORMER_SHARE = 0.8;
/** Fewer Scenes than this cannot show one Performer in nearly all: such a site is a studio, read again sooner. */
export const FEWEST_SCENES = 4;
/** How long a site's verdict is kept, in days: a site changes slowly. */
export const VERDICT_DAYS = 90;
/** A site read with fewer than `FEWEST_SCENES` Scenes is read again after this many days. */
export const FEW_SCENES_DAYS = 14;

/** Where the verdicts are kept: 16 keys by the site's id. */
export const VERDICTS_PREFIX = "theporndb/solo/";
/** The sites waiting to be read, with their ThePornDB numbers. */
export const SITE_READS_KEY = "theporndb/solo-reads";
/** Verdicts a key holds at most, the oldest dropped: 16 keys of 300 at about 70 bytes, some 340 KB. */
export const VERDICTS_A_KEY = 300;
/** Sites waiting at most: the walk meets a few new ones a day once the first weeks are read. */
export const MOST_WAITING = 100;

/** A site's verdict: one creator's site or not, the day it was read, and how many Scenes it had. */
interface Verdict {
  c: boolean;
  d: string;
  n: number;
}
type Verdicts = Record<string, Verdict>;
/** A site to read: its `tpdb-` id and its ThePornDB number. */
type Waiting = [string, number];

const DAY_MS = 86_400_000;
const keyOf = (id: string) => `${VERDICTS_PREFIX}${fnvBucket(id.toLowerCase())[0]}`;
const readVerdicts = async (host: Host, key: string): Promise<Verdicts> => (await readJSON<Verdicts>(host.kv, key, (v) => typeof v === "object" && !Array.isArray(v))) ?? {};
const fresh = (v: Verdict | undefined, now: number): v is Verdict => !!v && now - Date.parse(v.d) < (v.n < FEWEST_SCENES ? FEW_SCENES_DAYS : VERDICT_DAYS) * DAY_MS;

/** Verdicts of these Scenes' parentless Studios still kept, by `tpdb-` id: true for a creator's own site. */
async function verdictsOf(host: Host, scenes: StashScene[], now: number): Promise<Map<string, boolean>> {
  const ids = [...new Set(scenes.filter((s) => parentless(s.studio)).map((s) => s.studio!.id.toLowerCase()))];
  const out = new Map<string, boolean>();
  const byKey = new Map<string, string[]>();
  for (const id of ids) byKey.set(keyOf(id), [...(byKey.get(keyOf(id)) ?? []), id]);
  for (const [key, inKey] of byKey) {
    const held = await readVerdicts(host, key);
    for (const id of inKey) if (fresh(held[id], now)) out.set(id, held[id]!.c);
  }
  return out;
}

/** The `tpdb-` ids of these Scenes' Studios that rule B found to be one creator's own site (verdicts kept; no request). */
export async function singleCreatorSites(host: Host, scenes: StashScene[], now: number): Promise<Set<string>> {
  return new Set([...(await verdictsOf(host, scenes, now))].filter(([, creator]) => creator).map(([id]) => id));
}

/**
 * Queues rule B's read of the parentless sites of these Scenes that have none kept, with their
 * numbers from the rows they came in (`sites`, ThePornDB's own), so the read asks no look-up first.
 * A Scene with no Performer says nothing of its site. At most `MOST_WAITING` wait. Never throws.
 */
export async function queueSiteReads(host: Host, scenes: StashScene[], sites: TpdbSite[], now: number): Promise<void> {
  try {
    const judged = await verdictsOf(host, scenes, now);
    const numbers = new Map<string, number>(sites.map((s) => [`tpdb-${s.uuid.toLowerCase()}`, s.id]));
    const wanted = scenes.filter((s) => parentless(s.studio) && s.performers.length > 0 && !judged.has(s.studio!.id.toLowerCase()));
    if (wanted.length === 0) return;
    const waiting = await readWaiting(host);
    let changed = false;
    for (const s of wanted) {
      const id = s.studio!.id.toLowerCase();
      const n = numbers.get(id);
      if (n === undefined || waiting.length >= MOST_WAITING || waiting.some(([w]) => w === id)) continue;
      waiting.push([id, n]);
      changed = true;
    }
    if (changed) await host.kv.put(SITE_READS_KEY, JSON.stringify(waiting));
  } catch {
    // Storage full or busy: queued again when the walk meets the site next.
  }
}

const readWaiting = async (host: Host): Promise<Waiting[]> =>
  ((await readJSON<Waiting[]>(host.kv, SITE_READS_KEY, Array.isArray)) ?? []).filter((w) => Array.isArray(w) && typeof w[0] === "string" && Number.isSafeInteger(w[1]));

/** Rule B's verdict from a site's newest Scenes: whether one Performer is in `ONE_PERFORMER_SHARE` of them. */
export function oneCreatorIn(scenes: TpdbScene[]): boolean {
  if (scenes.length < FEWEST_SCENES) return false;
  const counts = new Map<string, number>();
  for (const s of scenes) for (const id of new Set((s.performers ?? []).map((p) => p.parent?.id ?? p.id))) counts.set(id, (counts.get(id) ?? 0) + 1);
  return Math.max(0, ...counts.values()) >= ONE_PERFORMER_SHARE * scenes.length;
}

/**
 * Reads the next site waiting (one request of ThePornDB's paced `get`, which throws `paced` or
 * `cooling_down` when its turn has not come: the site stays waiting) and keeps its verdict.
 * Answers the site's id when one was read, null when none waits.
 */
export async function readNextSite(host: Host, tpdb: ThePornDB, now: number): Promise<string | null> {
  const waiting = await readWaiting(host);
  const first = waiting[0];
  if (!first) return null;
  const [id, n] = first;
  const answer = await tpdb.get<{ data?: TpdbScene[] }>("/scenes", { site_id: n, orderBy: "recently_released", page: 1, per_page: PER_PAGE });
  const scenes = Array.isArray(answer?.data) ? answer.data : [];
  const key = keyOf(id);
  const held = await readVerdicts(host, key);
  delete held[id];
  held[id] = { c: oneCreatorIn(scenes), d: new Date(now).toISOString().slice(0, 10), n: scenes.length };
  // The oldest read dropped first past the key's bound.
  const kept = Object.entries(held).sort(([, a], [, b]) => a.d.localeCompare(b.d)).slice(-VERDICTS_A_KEY);
  await host.kv.put(key, JSON.stringify(Object.fromEntries(kept)));
  const left = (await readWaiting(host)).filter(([w]) => w !== id);
  if (left.length === 0) await host.kv.delete(SITE_READS_KEY);
  else await host.kv.put(SITE_READS_KEY, JSON.stringify(left));
  return id;
}
