// Both keys (ADR-0008, spec "Both keys"; grilling notes 4): which StashDB Studio a ThePornDB Studio
// is, the first half of the gap fill (`gap-fill.ts` reads only the paired Studio's StashDB Scenes).
//
// - **The same Studio across sources** (`sameStudioAcrossSources`): the name (StashDB's or one of
//   its aliases, case and punctuation aside) and the site address (its host, `www.` aside) agree.
//   A ThePornDB Studio with no address pairs on the name alone (the Owner's decision, 2026-12-19),
//   with every StashDB Studio of that name, but only to leave Scenes out: a walk is never started
//   on the name alone (`thePornDBStudioOf` needs the address too).
// - **The name at another address** (#154): when no Studio agrees on both, every one of the name
//   pairs `nameOnly`, and `gap-fill.ts` then takes only a Scene that is surely the same. ThePornDB
//   often gives a site its network's address, so on live (2026-12-24) 255 Scenes showed twice.
// - **A StashDB name with its web ending** (`Nubiles.net`, ThePornDB's `Nubiles`) is the same name, only
//   when StashDB has none that is the name itself (`ofTheName`): some sites are two Studios, `X` and
//   `X.net`. When ThePornDB has no address, it pairs `nameOnly` too: nothing says which of the two it is.
// - **Asked of StashDB once a week a Studio, `STUDIOS_A_REQUEST` in one request** (`studiosLike`). StashDB's Studio
//   search is a substring of the name alone (`name:`), or of the name, aliases and parent's name
//   (`names:`), with punctuation and spaces counting, so the name is sent as a `LIKE` pattern its
//   words apart (`Team Skeet` finds `TeamSkeet`) and its letters apart, and the site's root
//   addresses are asked too; this rule decides among what comes back. StashDB's whole Studio list
//   (as `tags.ts` keeps its Tags) was not read: its size could not be measured without a key, and
//   kept it would take megabytes of the add-on's storage.
// - **Kept in 256 keys** (`theporndb/pair/studio/<hh>`, by FNV-1a of the UUID), never one a
//   Studio: Ether refuses every write of an add-on past 10,000 keys (`storage.ts`). A key is read,
//   changed and written, so two keeps writing one key at once can lose one's pairing; it is then
//   asked again by the next keep of that Studio.

import { sourceOfId, thePornDbId, thePornDBUuidOf } from "../catalogue/scene-id.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import type { Host } from "../host.ts";
import { askInGroups } from "../http-many.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import { requestsLeft } from "../lookups/lookups.ts";
import { fnvBucket } from "../local/store.ts";
import { plain, withoutWebEnding } from "../matching/fold-name.ts";
import { httpParts } from "../qs.ts";
import type { StashStudioRef, WordStudio } from "../stashdb/client.ts";
import { PER_PAGE, type ThePornDB, type TpdbSite } from "./client.ts";
import { noteStudioTwin } from "./stashdb-lists.ts";

/** A pairing (or its absence) is asked again after a week: StashDB may have added the Studio. */
export const PAIR_AGAIN_MS = 7 * 24 * 60 * 60_000;

/**
 * Studios one request asks StashDB about (`studiosLike`, up to 11 queries a Studio). ThePornDB's 50 newest Scenes of a Tag are of
 * 35 to 40 Studios, most new on each page (2026-12-26, #208): five a request they were eight requests, in two rounds.
 */
const STUDIOS_A_REQUEST = { size: 40, smaller: 8 };

/** A web address's host, `www.` aside; null when it is not one. */
export function siteOf(url: string | null | undefined): string | null {
  const text = url?.trim() ?? "";
  if (!text) return null;
  const host = httpParts(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`)?.hostname ?? "";
  return host.replace(/^www\./, "") || null;
}

/** Whether a StashDB Studio goes by this ThePornDB Studio's name (its own or an alias, case and punctuation aside), or with `webEnding`, by it and a web ending. */
function sameStudioName(tpdb: { name: string }, stash: Pick<WordStudio, "name" | "aliases" | "deleted">, webEnding = false): boolean {
  const name = plain(tpdb.name);
  return !stash.deleted && name !== "" && [stash.name, ...(stash.aliases ?? [])].some((n) => plain(webEnding ? withoutWebEnding(n) : n) === name);
}

/** Those of the exact name (`sameStudioName`), or when there is none, those of it but for a web ending (`webEnding`). */
function ofTheName<T>(found: T[], same: (one: T, webEnding: boolean) => boolean): { named: T[]; webEnding: boolean } {
  const exact = found.filter((one) => same(one, false));
  return exact.length > 0 ? { named: exact, webEnding: false } : { named: found.filter((one) => same(one, true)), webEnding: true };
}

/** Whether the site addresses agree; false when ThePornDB has none. */
function sameAddress(tpdb: { url?: string | null }, stash: Pick<WordStudio, "urls">): boolean {
  const host = siteOf(tpdb.url);
  return host !== null && (stash.urls ?? []).some((u) => siteOf(u.url) === host);
}

/**
 * Whether a ThePornDB Studio and a StashDB Studio are the same: the name (or a StashDB alias) and
 * the site address agree; the name alone when ThePornDB has no address for it. The exact name: one
 * with a web ending is the same only where no other has it (`ofTheName`).
 */
export function sameStudioAcrossSources(tpdb: { name: string; url?: string | null }, stash: Pick<WordStudio, "name" | "aliases" | "urls" | "deleted">): boolean {
  return sameStudioName(tpdb, stash) && (siteOf(tpdb.url) === null || sameAddress(tpdb, stash));
}

/**
 * The ThePornDB Studio that is the same as this StashDB Studio, by its `tpdb-` id, or null: a
 * Favourite StashDB Studio's ThePornDB gaps are walked (`history.ts`), so its address must agree too
 * (an unrelated Studio of the same name would bring its whole history). One
 * ThePornDB request, by the name; it may throw `paced` or `cooling_down`.
 */
export async function thePornDBStudioOf(tpdb: ThePornDB, stash: Pick<WordStudio, "name" | "aliases" | "urls">): Promise<string | null> {
  const answer = await tpdb.get<{ data?: TpdbSite[] }>("/sites", { q: stash.name, page: 1, per_page: PER_PAGE });
  const { named } = ofTheName((answer?.data ?? []).filter((s) => !!s.uuid), (s, webEnding) => sameStudioName(s, stash, webEnding));
  const studio = named.find((s) => sameAddress(s, stash));
  return studio ? thePornDbId(studio.uuid) : null;
}

/** The StashDB Studios a ThePornDB Studio pairs with. */
export interface StudioPairing {
  /** Several when StashDB has several of the name; none when it holds no such Studio. */
  ids: string[];
  /** They share the name, at another address, or but for a web ending with no address to go by: only a Scene surely the same is held (`stashDbHolds`). */
  nameOnly: boolean;
}

interface Pair extends StudioPairing {
  at: number;
}

/** The pairings' keys: `theporndb/pair/studio/<hh>`. */
export const STUDIO_PAIR_PREFIX = "theporndb/pair/studio/";
const pairKey = (tpdbStudioId: string) => STUDIO_PAIR_PREFIX + fnvBucket(thePornDBUuidOf(tpdbStudioId));
const pairsKept = kvRecords<Record<string, Pair>>(isKeyed, () => ({}));
const fitsPair = (p: Pair | undefined): p is Pair => !!p && Array.isArray(p.ids) && typeof p.nameOnly === "boolean" && typeof p.at === "number";

/**
 * The StashDB Studios each of these ThePornDB Studios is the same as (`sameStudioAcrossSources`),
 * by its id: one when the address agrees, every one of the name when ThePornDB has no address.
 * When none is, those of the name at another address (`nameOnly`). Remembered a week; asks StashDB
 * once a week a Studio (`studiosLike`, `STUDIOS_A_REQUEST` a request, several at once), and again for one found to
 * have none before `noneSince` (`freshStashDbStudios`). When StashDB cannot be
 * asked, `failed` says why, and the Studios not asked are not among the pairings.
 */
export async function stashDbStudiosOf(host: Host, stashdb: Pick<CatalogueSource, "studiosLike">, studios: Pick<StashStudioRef, "id" | "name" | "url">[], now: number, noneSince?: number): Promise<{ pairings: Map<string, StudioPairing>; failed?: { reason: unknown } }> {
  const pairings = new Map<string, StudioPairing>();
  const toAsk: typeof studios = [];
  const seen = new Set<string>();
  for (const studio of studios) {
    if (seen.has(studio.id)) continue;
    seen.add(studio.id);
    if (sourceOfId(studio.id) !== "theporndb" || !stashdb.studiosLike) continue;
    const known = await freshStashDbStudios(host, studio.id, now, noneSince);
    if (known) pairings.set(studio.id, known);
    else toAsk.push(studio);
  }
  // Its further pages are read while none is of the exact name: one with a web ending does not end it.
  const ask = (group: typeof toAsk) => stashdb.studiosLike!(group.map((studio) => ({ name: studio.name, url: studio.url ?? null, fits: (s) => sameStudioAcrossSources(studio, s) })));
  const pair = async (studio: (typeof toAsk)[number], found: WordStudio[]) => {
    const { named, webEnding } = ofTheName(found, (s, ending) => sameStudioName(studio, s, ending));
    const agreeing = named.filter((s) => sameAddress(studio, s));
    // With no address at ThePornDB, the exact name is enough.
    const same = agreeing.length === 0 && !webEnding && siteOf(studio.url) === null ? named : agreeing;
    const pairing: StudioPairing = { ids: (same.length > 0 ? same : named).map((s) => s.id), nameOnly: same.length === 0 && named.length > 0 };
    // Surely the same (the address agrees too): a StashDB Studio's list may fetch it (`stashdb-lists.ts`).
    for (const s of agreeing) await noteStudioTwin(host.kv, s.id, studio.id);
    // Read again just before the write: another Studio of this key may have been paired meanwhile.
    // Storage full or busy: nothing written, and StashDB is asked again next time.
    await pairsKept.change(host.kv, pairKey(studio.id), (had) => ({ ...had, [thePornDBUuidOf(studio.id)]: { ...pairing, at: now } })).catch(() => undefined);
    pairings.set(studio.id, pairing);
  };
  const { failed } = await askInGroups([{ items: toAsk, ...STUDIOS_A_REQUEST }], requestsLeft(host), ask, async (group, found) => {
    for (const [i, studio] of group.entries()) await pair(studio, found[i]!);
  });
  return { pairings, ...(failed ? { failed } : {}) };
}

/**
 * The StashDB Studios a ThePornDB Studio was paired with within `PAIR_AGAIN_MS`, as fresh as
 * `stashDbStudiosOf` takes a pairing; null when it never was or that is older. Asks StashDB nothing.
 * With `noneSince`, none found before then counts as never asked. Throws when storage fails: a Merge
 * must not go by the other pairings alone.
 */
export async function freshStashDbStudios(host: Host, tpdbStudioId: string, now: number, noneSince = 0): Promise<StudioPairing | null> {
  const known = (await pairsKept.read(host.kv, pairKey(tpdbStudioId)))[thePornDBUuidOf(tpdbStudioId)];
  return fitsPair(known) && now - known.at < PAIR_AGAIN_MS && (known.ids.length > 0 || known.at >= noneSince) ? known : null;
}

/**
 * The StashDB Studios a ThePornDB Studio was last paired with, however long ago (none: StashDB
 * holds no such Studio); null when it never was. Asks StashDB nothing (`key-removed.ts`).
 */
export async function rememberedStashDbStudios(host: Host, tpdbStudioId: string): Promise<string[] | null> {
  const known = (await pairsKept.read(host.kv, pairKey(tpdbStudioId)))[thePornDBUuidOf(tpdbStudioId)];
  return fitsPair(known) ? known.ids : null;
}
