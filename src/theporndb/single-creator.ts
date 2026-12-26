// A single creator's own Studio on ThePornDB: a creator site that ThePornDB lists as a Studio of
// its own, told apart by structure alone (no Studio is named here; the Owner's decision of
// 2026-12-20, #83). Measured on 2026-11-18's whole day (docs/stashdb-scopes/spec.md, "Creator
// sites"): about 18–33% of the Scenes the colon test (`keep.ts`, `isCreatorSite`) leaves as
// studios' are a single creator's, and none of those sampled Matched a Release on the Owner's
// indexers.
//
// - **Rule A** (free, each Scene): the Studio's name, case, spaces and punctuation aside, is the
//   name, an alias or the credited name of one of the Scene's Performers (`Lelu Love`, `Sara Jay`).
// - **Rule B** (one request a Studio, kept about 90 days): a Studio with no parent and no network
//   whose newest 25 Scenes have one Performer in 80% of them or more (`Grande Ricardo`, Ricardo
//   Grande in 25 of 25). Only parentless Studios: on Studios with a parent it caught POV studios
//   whose producer is in every Scene (Hardcore Holiday, TSPOV). Read only for the Recent days'
//   walk (`widening.ts`), never within a Viewer's request: a Studio the walk meets unread is queued
//   (`queueStudioReads`) and read by the walk's next step (`readNextStudio`), and counts as a
//   studio until then. Every keep reads the verdicts kept (`singleCreatorStudios`), so "Off" leaves
//   such a Studio out of a lookup too once it is read.

import type { Host } from "../host.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import { fnvBucket } from "../local/store.ts";
import { plain } from "../matching/fold-name.ts";
import type { StashScene } from "../stashdb/client.ts";
import { PER_PAGE, type ThePornDB, type TpdbScene, type TpdbSite } from "./client.ts";

/** Rule A: the Scene's Studio is named after one of its Performers. */
export function namedAfterItsPerformer(scene: StashScene): boolean {
  const studio = plain(scene.studio?.name);
  if (!studio) return false;
  return scene.performers.some(({ as, performer }) => [performer.name, ...(performer.aliases ?? []), as].some((name) => plain(name) === studio));
}

/** A Studio with no parent and no network, by object or by number (`underAnother`): the only kind rule B judges. */
export const parentless = (studio: StashScene["studio"]): boolean => !!studio && !studio.parent && !studio.network && !studio.underAnother;

/** Rule B: one Performer in this share of a Studio's newest Scenes or more. */
export const ONE_PERFORMER_SHARE = 0.8;
/** Fewer Scenes than this cannot show one Performer in nearly all: such a Studio is a studio, read again sooner. */
export const FEWEST_SCENES = 4;
/** How long a Studio's verdict is kept, in days: a Studio changes slowly. */
export const VERDICT_DAYS = 90;
/** A Studio read with fewer than `FEWEST_SCENES` Scenes is read again after this many days. */
export const FEW_SCENES_DAYS = 14;

/** Where the verdicts are kept: 16 keys by the Studio's id. */
export const VERDICTS_PREFIX = "theporndb/solo/";
/** The Studios waiting to be read, with their ThePornDB numbers. */
export const STUDIO_READS_KEY = "theporndb/solo-reads";
/** Verdicts a key holds at most, the oldest dropped: 16 keys of 300 at about 70 bytes, some 340 KB. */
export const VERDICTS_A_KEY = 300;
/** Studios waiting at most: the walk meets a few new ones a day once the first weeks are read. */
export const MOST_WAITING = 100;

/** A Studio's verdict: a single creator's own or not, the day it was read, and how many Scenes it had. */
interface Verdict {
  c: boolean;
  d: string;
  n: number;
}
type Verdicts = Record<string, Verdict>;
/** A Studio to read: its `tpdb-` id and its ThePornDB number. */
type Waiting = [string, number];

const DAY_MS = 86_400_000;
const keyOf = (id: string) => `${VERDICTS_PREFIX}${fnvBucket(id.toLowerCase())[0]}`;
/** Strict: a verdict that could not be read would let in the Scenes of a creator the Owner leaves out. */
const verdictsKept = kvRecords<Verdicts>(isKeyed, () => ({}));
const readVerdicts = (host: Host, key: string): Promise<Verdicts> => verdictsKept.read(host.kv, key);
const fresh = (v: Verdict | undefined, now: number): v is Verdict => !!v && now - Date.parse(v.d) < (v.n < FEWEST_SCENES ? FEW_SCENES_DAYS : VERDICT_DAYS) * DAY_MS;

/** Verdicts of these Scenes' parentless Studios still kept, by `tpdb-` id: true for a single creator's own. */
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

/** The `tpdb-` ids of these Scenes' Studios that rule B found to be a single creator's own (verdicts kept; no request). */
export async function singleCreatorStudios(host: Host, scenes: StashScene[], now: number): Promise<Set<string>> {
  return new Set([...(await verdictsOf(host, scenes, now))].filter(([, creator]) => creator).map(([id]) => id));
}

/**
 * Queues rule B's read of the parentless Studios of these Scenes that have no verdict kept, with
 * their numbers from the rows they came in (`rows`, ThePornDB's own), so the read asks no look-up
 * first. A Scene with no Performer says nothing of its Studio. At most `MOST_WAITING` wait. Never
 * throws.
 */
export async function queueStudioReads(host: Host, scenes: StashScene[], rows: TpdbSite[], now: number): Promise<void> {
  try {
    const judged = await verdictsOf(host, scenes, now);
    const numbers = new Map<string, number>(rows.map((s) => [`tpdb-${s.uuid.toLowerCase()}`, s.id]));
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
    if (changed) await host.kv.put(STUDIO_READS_KEY, JSON.stringify(waiting));
  } catch {
    // Storage full or busy: queued again when the walk meets the Studio next.
  }
}

const waitingKept = kvRecords<Waiting[]>(Array.isArray, () => [], { dropEmpty: true });
const readWaiting = async (host: Host): Promise<Waiting[]> =>
  (await waitingKept.read(host.kv, STUDIO_READS_KEY)).filter((w) => Array.isArray(w) && typeof w[0] === "string" && Number.isSafeInteger(w[1]));

/** Takes a Studio off the waiting list. */
async function unqueue(host: Host, id: string): Promise<void> {
  await waitingKept.change(host.kv, STUDIO_READS_KEY, (had) => had.filter((w) => w?.[0] !== id));
}

/** Empties the waiting list (creator sites kept everywhere: no Studio needs a verdict). */
export async function forgetStudioReads(host: Host): Promise<void> {
  if ((await readWaiting(host)).length > 0) await host.kv.delete(STUDIO_READS_KEY);
}

/** Rule B's verdict from a Studio's newest Scenes: whether one Performer is in `ONE_PERFORMER_SHARE` of them. */
export function oneCreatorIn(scenes: TpdbScene[]): boolean {
  if (scenes.length < FEWEST_SCENES) return false;
  const counts = new Map<string, number>();
  for (const s of scenes) for (const id of new Set((s.performers ?? []).map((p) => p.parent?.id ?? p.id))) counts.set(id, (counts.get(id) ?? 0) + 1);
  return Math.max(0, ...counts.values()) >= ONE_PERFORMER_SHARE * scenes.length;
}

/**
 * Reads the next Studio waiting (one request of ThePornDB's paced `get`, which throws `paced` or
 * `cooling_down` when its turn has not come, or `key_rejected`: the Studio stays waiting) and keeps
 * its verdict. Any other failure (ThePornDB unreachable, an answer it cannot read) takes the Studio
 * off the list with no verdict, so the walk goes on and queues it again when it meets it next, and
 * throws. Answers the Studio's id when one was read, null when none waits.
 */
export async function readNextStudio(host: Host, tpdb: ThePornDB, now: number, mayWait: (caught: unknown) => boolean): Promise<string | null> {
  const first = (await readWaiting(host))[0];
  if (!first) return null;
  const [id, n] = first;
  let answer;
  try {
    answer = await tpdb.get<{ data?: TpdbScene[] }>("/scenes", { site_id: n, orderBy: "recently_released", page: 1, per_page: PER_PAGE });
  } catch (caught) {
    if (!mayWait(caught)) await unqueue(host, id);
    throw caught;
  }
  const scenes = Array.isArray(answer?.data) ? answer.data : [];
  const key = keyOf(id);
  const held = await readVerdicts(host, key);
  delete held[id];
  held[id] = { c: oneCreatorIn(scenes), d: new Date(now).toISOString().slice(0, 10), n: scenes.length };
  // The oldest read dropped first past the key's bound.
  const kept = Object.entries(held).sort(([, a], [, b]) => a.d.localeCompare(b.d)).slice(-VERDICTS_A_KEY);
  await verdictsKept.change(host.kv, key, () => Object.fromEntries(kept));
  await unqueue(host, id);
  return id;
}
