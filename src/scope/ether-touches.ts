// What Viewers do with Scenes in Ether's own apps, as far as Ether lets an add-on learn of it (spec
// docs/stashdb-scopes/spec.md, "How the add-on learns of each touch"). Read at Ether v0.4.1:
//
// - **Plays and resume points: events.** `viewer.watch.watched` and `viewer.watch.progress` carry
//   the item's `itemRef` (`pk:<add-on>:scene:<id>`) to the add-on that owns it, and to no other
//   (`enrichViewerWatchEvent`, `internal/app/plugin_watch.go`; `fanOutEvent`,
//   `internal/plugins/events.go`). Ether sends no add-on the events it produced itself
//   (`r.ID == producer`), so StashFlow's plays come from Watch history alone. Kept for good in
//   `scope/played/<hex>` (16 keys by a hash of the id, ~40 bytes a Scene).
// - **Stars, playlist entries and ratings: no event an add-on can use.** No event names a favourite
//   or a playlist; `viewer.rating.submitted` carries Ether's rating key, which no host call turns
//   back into the add-on's item. Ether's viewer state is read only inside that Viewer's adapter
//   request (`viewerStateFor`, `internal/plugins/host_viewer_state.go`). So once a day per Viewer,
//   on their first StashFlow or Kodi request, after its answer is built: their Ether favourites
//   (`kinds.favorites`) and playlists (`kinds.playlists`) of this kind, one call each, kept in
//   `scope/ether/<viewer>`. A call that fails leaves that part as the last sweep found it. And their
//   state of the Scenes the removal task holds as due (`due.ts`: pages of 500, one `kinds.state`
//   each), paged through over their requests, a few pages a request, until the list is read.
//   The sweep cannot run after the reply instead: Ether retires a hosted instance whose call ends
//   with promise jobs still queued (`finishJSCall`, `internal/plugins/wasm/js.go`).
//
// A deleted item's Ether state never comes back, even when the same id is written again: Ether keys
// it by the item's rating key, a sequence number a re-written id never gets back
// (`allocateSeqRangeTx`, `internal/pluginitems/store.go`; measured on a throwaway Ether 2026-12-19,
// #66). So a Scene's Ether touches must be read before it is removed, which the sweep of the due
// Scenes is for.

import type { Host, KvService } from "../host.ts";
import { KIND } from "../catalogue/kind.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import { PLUGIN_ID } from "../stash/stash-scene.ts";
import { APP_SERVED, noteSetup } from "../status/setup.ts";
import { readThrough, sweepDuePages, type DueList, type DueRead } from "./due.ts";
import { fnv1a } from "../local/store.ts";
import { dayOf } from "./seen.ts";

/** One of 16 keys by an FNV-1a hash of the whole id: StashDB's time-ordered ids share their first digits. */
const playedKey = (id: string) => `scope/played/${(fnv1a(id.toLowerCase()) & 0xf).toString(16)}`;
const etherKey = (viewer: string) => `scope/ether/${viewer}`;
const PLAY_EVENTS = new Set(["viewer.watch.watched", "viewer.watch.progress"]);

/** One Viewer's Ether touches, from their last sweep. */
interface EtherTouches {
  /** The UTC day of the sweep. */
  day: number;
  /** Starred in Ether. */
  starred: string[];
  /** In one of their playlists. */
  listed: string[];
  /** Played or rated in Ether, of the Scenes due when they were swept. Never undone here: a play stays a play. */
  touched: string[];
  /** How far their sweeps have read the due list. */
  due?: DueRead;
}

const isList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const playedKept = kvRecords<string[]>(isList, () => []);
/** A Viewer's touches; null for one never swept. A damaged record is swept afresh on their next request. */
const sweepsKept = kvRecords<EtherTouches | null>((v) => isKeyed(v) && typeof v?.day === "number", () => null);

/**
 * An event delivery's Scene ids played or marked watched in Ether's apps; `playback`: one was a Play,
 * not a mark, an import or another add-on's (`source`, `internal/app/plugin_watch.go`, v0.4.2-beta.10).
 */
function playedInEvents(events: { name?: unknown; payload?: unknown }[]): { playback: boolean; ids: string[] } {
  // Not a constant of the file: `stash-scene.ts` may not have run yet when this one loads.
  const sceneRef = `pk:${PLUGIN_ID}:${KIND}:`;
  const ids: string[] = [];
  let playback = false;
  for (const e of events) {
    if (typeof e?.name !== "string" || !PLAY_EVENTS.has(e.name)) continue;
    let payload = e.payload;
    if (typeof payload === "string") {
      try {
        payload = JSON.parse(payload) as unknown;
      } catch {
        continue;
      }
    }
    const { itemRef: ref, source } = (payload ?? {}) as { itemRef?: unknown; source?: unknown };
    // An event without the add-on's `itemRef` (a film, another add-on's item) is acked and ignored.
    if (typeof ref === "string" && ref.startsWith(sceneRef) && ref.length > sceneRef.length) {
      ids.push(ref.slice(sceneRef.length));
      playback ||= source === "playback";
    }
  }
  return { playback, ids };
}

/** Keeps these Scenes as played in Ether's apps, for good. Throws when storage refuses, so Ether delivers the events again. */
export async function notePlayedInEther(kv: KvService, ids: string[]): Promise<void> {
  const byKey = new Map<string, string[]>();
  for (const id of ids) byKey.set(playedKey(id), [...(byKey.get(playedKey(id)) ?? []), id]);
  for (const [key, group] of byKey) {
    await playedKept.change(kv, key, (had) => {
      const all = new Set([...had, ...group]);
      return all.size > had.length ? [...all] : null;
    });
  }
}

/** Every Scene played in Ether's apps (events) or found touched by a Viewer's sweep. Throws when storage fails, so nothing is removed for want of a touch. */
export async function etherTouchedScenes(kv: KvService): Promise<Set<string>> {
  const out = new Set<string>();
  for (const key of await kv.list("scope/played/")) for (const id of await playedKept.read(kv, key)) out.add(id);
  for (const key of await kv.list("scope/ether/")) {
    const v = await sweepsKept.read(kv, key);
    for (const id of [...(v?.starred ?? []), ...(v?.listed ?? []), ...(v?.touched ?? [])]) out.add(id);
  }
  return out;
}

/** The Scenes this Viewer may have played or rated in Ether's own apps: those any Viewer played (events name none), and those their sweeps found. */
export async function etherTouchedBy(kv: KvService, viewer: string): Promise<string[]> {
  const played = await Promise.all((await kv.list("scope/played/")).map((key) => playedKept.read(kv, key)));
  const swept = await sweepsKept.read(kv, etherKey(viewer));
  return [...new Set([...played.flat(), ...(swept?.starred ?? []), ...(swept?.listed ?? []), ...(swept?.touched ?? [])])];
}

/** A Viewer whose sweep ran within this many days must have read a due page before it goes. */
export const ACTIVE_DAYS = 7;

/**
 * How many of the list's pages, from the first, every Viewer whose sweep ran within `ACTIVE_DAYS`
 * has read (`Infinity` with none): a page past them waits, so no Scene goes before each recent
 * Viewer's state of it was read. Storage failing throws.
 */
export async function pagesSweptByAll(kv: Pick<KvService, "get" | "list">, list: DueList, today: number): Promise<number> {
  let least = Infinity;
  for (const key of (await kv.list("scope/ether/")) ?? []) {
    const rec = await sweepsKept.read(kv, key);
    if (!rec || rec.day < today - ACTIVE_DAYS) continue;
    least = Math.min(least, rec.due?.gen === list.gen ? rec.due.pages : 0);
  }
  return least;
}

/**
 * This Viewer's sweep of their Ether state, inside their adapter request (Ether's viewer state is
 * read nowhere else): their stars and playlists once a UTC day, and the due list's pages from where
 * their last request left it (`sweepDuePages`: a bounded few a request). Skipped when the answer's
 * time has passed, or Ether has no viewer-state calls. Never throws: a Viewer's answer never waits
 * on it failing.
 */
export async function sweepEtherState(host: Host, viewer: string, answerBy: number, now = Date.now()): Promise<void> {
  try {
    const kinds = host.kinds;
    if (!kinds?.favorites || !kinds.playlists || !kinds.state || Date.now() >= answerBy) return;
    const day = dayOf(now);
    const last = await sweepsKept.read(host.kv, etherKey(viewer));
    // Swept today and read through: one read, as a request cost before the list was paged. A list
    // published later today is read tomorrow; its pages wait for it (`pagesSweptByAll`).
    if (last?.day === day && readThrough(last.due)) return;
    const read = async <T>(call: () => T | Promise<T>): Promise<T | null> => {
      try {
        return await call();
      } catch {
        return null;
      }
    };
    const daily = last?.day !== day;
    const favourites = daily ? await read(() => kinds.favorites!.call(kinds, KIND, { limit: 1000 })) : null;
    const lists = daily ? await read(() => kinds.playlists!.call(kinds, KIND)) : null;
    const swept = await sweepDuePages(host, last?.due, answerBy, async (ids) => await kinds.state!.call(kinds, KIND, ids));
    const sameRead = swept.read?.gen === last?.due?.gen && swept.read?.pages === last?.due?.pages;
    if (!daily && sameRead && swept.touched.length === 0) return;
    await sweepsKept.change(host.kv, etherKey(viewer), (had) => ({
      day,
      starred: favourites ? favourites.map((f) => f.id) : (had?.starred ?? []),
      listed: lists ? [...new Set(lists.flatMap((l) => l.items ?? []))] : (had?.listed ?? []),
      touched: [...new Set([...(had?.touched ?? []), ...swept.touched])],
      ...(swept.read ? { due: swept.read } : {}),
    }));
  } catch {
    // Storage full or failing: the next request sweeps again.
  }
}

/**
 * Ether's watch events (`POST /ether/event`, `{events: [{id, name, payload}]}`): the Scenes played
 * in Ether's apps are kept, and a Play there does set-up's last two steps: Vela signs in to Ether,
 * never to the add-on, so its first Play is also the first the add-on hears of it. Every event is acknowledged (`{ack}`), or none when they cannot be kept,
 * so Ether delivers them again.
 */
export async function playEventsDelivered(host: Host, body: Record<string, unknown>): Promise<{ ack: string[] }> {
  const events = Array.isArray(body.events) ? (body.events as { id?: unknown; name?: unknown; payload?: unknown }[]) : [];
  const ids = events.map((e) => e?.id).filter((id): id is string => typeof id === "string");
  const played = playedInEvents(events);
  if (played.ids.length > 0) {
    try {
      await notePlayedInEther(host.kv, played.ids);
    } catch {
      return { ack: [] };
    }
  }
  if (played.playback) {
    await noteSetup(host, APP_SERVED);
    await noteSetup(host, "scenePlayed");
  }
  return { ack: ids };
}
