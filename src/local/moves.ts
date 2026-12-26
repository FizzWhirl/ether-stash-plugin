// Moves and copies (spec: "Behaviour contracts", Move pairing; grilling decision 6; ticket 09).
//
// A file's identity is its contents (`contentKey`: its oshash, else its MD5; #133); its path is only
// where it is now. So:
//
// - **A move is paired at once.** When a scan's listings are done, each new file the same size as
//   a file unlisted (this scan, or Missing from an earlier one) is probed there and then. Same size and
//   duration: it is taken for that file moved, before its contents are read, and before the run is judged, so a
//   renamed folder is not a loss. Once the run is healthy the file takes the unlisted one's place: its
//   Scene, the owner's edits (kept by Scene id, `details.ts`), Watch history (by Scene id too) and
//   remembered version carry on, and the Scene is never Missing in between.
// - **Its contents confirm it**, read as for any new file. Agreeing, the pairing stands.
//   Disagreeing, it is undone: the unlisted file is put back Missing as it was, and the new file is
//   identified on its own.
// - **A file with a Missing file's contents** is that file moved, however it was named or probed.
// - **A copy**, a file with another present Local file's contents, is a second Local file of the
//   same Scene, never a new Scene nor another Match by its name.

import type { readFilters } from "../catalogue/filters.ts";
import { isLocalSceneId } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import type { CatalogueSources } from "../catalogue/sources.ts";
import { faultCode } from "../words/model.ts";
import { scenesWithMissing } from "./leave.ts";
import { missingAgain } from "./missing.ts";
import { absolutePath } from "./roots.ts";
import { writeLocalScene } from "./scenes.ts";
import { writeSceneWithFile } from "./scene-with-file.ts";
import { contentKey, isSceneFile, LocalFileStore, type LocalFileRecord, type Probe } from "./store.ts";

/** Probed durations of one file read again agree to within this (seconds). */
const SAME_DURATION_SEC = 1;

type Filters = Awaited<ReturnType<typeof readFilters>>;

/** A listed file waiting for its probe and contents (the scan's queue entry). */
export interface MoveCandidate {
  root: string;
  path: string;
  size: number;
  mtime?: number;
  probe?: Probe;
  /** A Missing file listed again unchanged: restored, not probed or hashed again. */
  returned?: true;
  /** Probed while looking for a move. */
  looked?: true;
  /** Paired as this unlisted or Missing file moved. */
  from?: { root: string; path: string };
}

const placeKey = (root: string, path: string) => `${root}\u0000${path}`;

/** A file that can have moved: one of a Scene's, with its probe and contents read. */
const movable = (r: LocalFileRecord) => !!r.sceneId && !!contentKey(r) && !!r.probe && r.state !== "set-aside" && r.state !== "ignored" && (r.state !== "missing" || !!r.was);

/**
 * Probe the new files the same size as an unlisted or Missing one, within the call's time. True when
 * every such file is probed; "rate" when Ether's probe limit was reached (call again in a minute).
 */
export async function probeForMoves(host: Host, queue: MoveCandidate[], origins: LocalFileRecord[], known: Set<string>, inTime: () => boolean): Promise<true | false | "rate"> {
  const sizes = new Set(origins.filter(movable).map((r) => r.size));
  let probed = 0;
  for (const q of queue) {
    if (q.returned || q.probe || q.looked || known.has(placeKey(q.root, q.path)) || !sizes.has(q.size)) continue;
    if (probed > 0 && !inTime()) return false;
    probed++;
    try {
      const p = await host.media!.probe({ pattern: "file", path: absolutePath(q.root, q.path) });
      q.probe = { durationSec: p.durationSec ?? 0, ...("width" in p ? { width: p.width, height: p.height, container: p.container } : {}) };
    } catch (caught) {
      if (faultCode(caught) === "rate_limited") return "rate";
      // Not a video, or not there any more: the scan's own probe decides.
    }
    q.looked = true;
  }
  return true;
}

/**
 * Pair each probed new file with an unlisted or Missing file of the same size and duration, each one
 * once. A Missing Catalogue Scene's file pairs only when its source can be asked (`canFetch`: its
 * Scene is written again). Returns the places of the unlisted files paired.
 */
export function pairMoves(queue: MoveCandidate[], origins: LocalFileRecord[], known: Set<string>, canFetch: (sceneId: string) => boolean): Set<string> {
  const claimed = new Set<string>();
  for (const q of queue) {
    delete q.from;
    if (q.returned || !q.probe || known.has(placeKey(q.root, q.path))) continue;
    const o = origins.find(
      (r) =>
        movable(r) &&
        !claimed.has(placeKey(r.root, r.path)) &&
        r.size === q.size &&
        Math.abs(r.probe!.durationSec - q.probe!.durationSec) <= SAME_DURATION_SEC &&
        (r.state !== "missing" || isLocalSceneId(r.sceneId!) || canFetch(r.sceneId!)),
    );
    if (!o) continue;
    claimed.add(placeKey(o.root, o.path));
    q.from = { root: o.root, path: o.path };
  }
  return claimed;
}

/**
 * The file at `place` taking `origin`'s place: its Scene and fingerprints, and written to Ether when the
 * Scene was Missing or is a Local Scene. Null when its Catalogue Scene cannot be fetched. The caller
 * stores the record and removes the origin's.
 */
export async function movedRecord(
  host: Host,
  place: MoveCandidate,
  origin: LocalFileRecord,
  sources: CatalogueSources | null,
  filters: Filters,
  pairing: boolean,
): Promise<LocalFileRecord | null> {
  const state = origin.state === "missing" ? origin.was : origin.state;
  if ((state !== "identified" && state !== "unmatched") || !origin.sceneId) return null;
  const { pairedWith: _paired, ...plain } = origin;
  const { was: _was, missingSince: _since, missingAt: _at, ...rest } = plain;
  const moved: LocalFileRecord = {
    ...rest,
    root: place.root,
    path: place.path,
    size: place.size,
    probe: place.probe ?? origin.probe,
    state,
    ...(pairing ? { pairedWith: plain } : {}),
  };
  if (place.mtime !== undefined) moved.mtime = place.mtime;
  else delete moved.mtime;
  if (isLocalSceneId(origin.sceneId)) {
    await writeLocalScene(host, moved);
  } else if (origin.state === "missing") {
    // The Scene was written without this file's Available: write it again.
    if (!sources) return null;
    let scene;
    try {
      scene = await sources.scene(origin.sceneId);
    } catch {
      return null;
    }
    if (!scene || scene.deleted) return null;
    await writeSceneWithFile(host, scene, filters);
  }
  return moved;
}

/**
 * A pairing its contents disagree with: the file paired goes back to being Missing (keeping the time
 * it went Missing, when it was Missing before this scan) and this file's record goes, to be identified anew.
 */
export async function undoPairing(host: Host, paired: LocalFileRecord, now: number, healthyMs: number, sources: CatalogueSources | null): Promise<void> {
  const store = new LocalFileStore(host.kv);
  const origin = paired.pairedWith!;
  await store.remove(paired.root, paired.path);
  const missing: LocalFileRecord =
    origin.state === "missing" ? origin : { ...origin, state: "missing", was: origin.state as "identified" | "unmatched", missingSince: now, missingAt: healthyMs };
  await missingAgain(host, missing, await scenesWithMissing(host), { sources });
}

/** The recorded files by their contents (`contentKey`), read once and kept in step with the scan's writes. */
export class ByContent {
  private map: Map<string, LocalFileRecord[]> | null = null;
  private readonly store: LocalFileStore;
  constructor(store: LocalFileStore) {
    this.store = store;
  }

  private async load(): Promise<Map<string, LocalFileRecord[]>> {
    if (!this.map) {
      this.map = new Map();
      for (const r of await this.store.all()) this.add(r);
    }
    return this.map;
  }

  private add(r: LocalFileRecord): void {
    const key = contentKey(r);
    if (!key || !this.map) return;
    this.map.set(key, [...(this.map.get(key) ?? []).filter((x) => placeKey(x.root, x.path) !== placeKey(r.root, r.path)), r]);
  }

  /** Note a write (or, with `removed`, a removal) made since the index was read. */
  note(r: LocalFileRecord, removed = false): void {
    if (!this.map) return;
    for (const [key, list] of this.map) this.map.set(key, list.filter((x) => placeKey(x.root, x.path) !== placeKey(r.root, r.path)));
    if (!removed) this.add(r);
  }

  /**
   * Other files with these contents: an Ignored one makes it Ignored too (ticket 10); a Missing one
   * it is that file moved, else a present one it copies.
   */
  async twins(key: string, root: string, path: string): Promise<{ ignored?: LocalFileRecord; moved?: LocalFileRecord; copied?: LocalFileRecord }> {
    const others = ((await this.load()).get(key) ?? []).filter((r) => placeKey(r.root, r.path) !== placeKey(root, path));
    return {
      ignored: others.find((r) => r.state === "ignored"),
      moved: others.find((r) => r.state === "missing" && !!r.was && !!r.sceneId),
      copied: others.find((r) => isSceneFile(r) && !!r.sceneId),
    };
  }
}
