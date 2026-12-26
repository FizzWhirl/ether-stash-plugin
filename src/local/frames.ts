// Frames as pictures for Local Scenes (local library ticket 20, ether#857).
//
// A Local Scene with no image beside its video (`pictures.ts`) shows a frame from its best Local
// file, a third of the way in, 640 px wide. Ether's `folders.frame` runs only on background routes,
// so the folder scan takes the frames once its files are read (`takeFrames`), and the screenshot route
// serves the PNG from Ether's cache as a blob (`localFrame`). Ether allows 20 uncached frames a
// minute (and refuses `rate_limited` while its folder workers are busy): the job then waits a minute
// and goes on, so a large first scan takes its frames over several calls. Refused again straight
// after a wait (another plugin's hash jobs can hold Ether's two folder workers for hours), the run
// ends and leaves the rest to the next scan.
//
// Each frame is remembered against the file's size and modified time, with its ref or as failed.
// A failed frame leaves the placeholder card and is not asked for again until the file changes;
// one Ether could not take now (`unavailable`, `timeout`) is asked for at the next scan.
// A frame refused `forbidden` (the folder no longer picked) is not remembered.
//
// Kept in `local/frames/<hh>`, 256 keys by FNV-1a of the file's root and path, as the file records.

import type { Host } from "../host.ts";
import { LIBRARY_KEY, type Cached } from "../stash/images.ts";
import { faultCode } from "../words/model.ts";
import { bestFirst, cardStamp, imageBeside, localPicture } from "./pictures.ts";
import { foldersOf } from "./roots.ts";
import { fnvBucket, LocalFileStore, parse, type LocalFileRecord } from "./store.ts";

const FRAMES = "local/frames/";
export const FRAME_WIDTH = 640;
/** After Ether refuses a frame `rate_limited`: its limit is per minute. */
export const FRAME_WAIT_MS = 60_000;
/** Set while the scan waits after a refusal (`takeFrames`). */
const WAITED = "local/frames-waited";

interface FrameEntry {
  size: number;
  mtime?: number;
  ref?: string;
  failed?: true;
}
type FrameBucket = Record<string, FrameEntry>;

const fileKey = (r: { root: string; path: string }) => `${r.root}\u0000${r.path}`;
const bucketOf = (r: { root: string; path: string }) => FRAMES + fnvBucket(fileKey(r));
/** The entry still speaks for the file as it is now. */
const current = (entry: FrameEntry | undefined, file: LocalFileRecord) => !!entry && entry.size === file.size && (entry.mtime ?? 0) === (file.mtime ?? 0);

/** Where a frame is taken: a third of the way in. */
export const frameAt = (durationSec: number) => Math.max(0, Math.floor(durationSec / 3));

/** The frame of a Local Scene's best Local file, if the scan took one of the file as it is now. */
export async function localFrame(host: Host, sceneId: string): Promise<Cached | undefined> {
  const file = bestFirst(await new LocalFileStore(host.kv).forScene(sceneId).catch(() => []))[0];
  if (!file) return undefined;
  const entry = parse<FrameBucket>(await Promise.resolve(host.kv.get(bucketOf(file))).catch(() => null))[fileKey(file)];
  return current(entry, file) && entry!.ref ? [entry!.ref, "image/png"] : undefined;
}

/** What a Local Scene's picture is: `stamp` changes with it; `frame` is the frame's blob ref, when it is one. */
export interface ScenePicture {
  stamp: string;
  frame?: string;
}

/**
 * What a Local Scene's picture is now, for its link (`localPictureLink`): an image beside its video,
 * else its frame, else none (the card). StashFlow keeps a picture by its link, so the link must
 * change when a frame is taken or an image appears (#125).
 */
export async function scenePicture(host: Host, sceneId: string): Promise<ScenePicture | undefined> {
  const picture = await localPicture(host, sceneId).catch(() => null);
  if (picture) return { stamp: picture.id };
  const frame = await localFrame(host, sceneId).catch(() => undefined);
  return frame && { stamp: `f-${cardStamp(frame[0])}`, frame: frame[0] };
}

/**
 * Takes the frames Local Scenes still need, while `more()` allows (always attempting at least one).
 * `null`: none left to take; otherwise the job calls again after `wait` ms.
 */
export async function takeFrames(
  host: Host,
  more: () => boolean,
  taken: (file: LocalFileRecord) => Promise<void> = async () => {},
  options?: { after?: string; onCursor?: (sceneId: string) => void },
): Promise<{ wait: number } | null> {
  const folders = foldersOf(host);
  const all = await new LocalFileStore(host.kv).all();
  const setAside = new Set(all.filter((r) => r.state === "set-aside").map(fileKey));
  const byScene = new Map<string, LocalFileRecord[]>();
  for (const r of all) if (r.state === "unmatched" && r.sceneId) byScene.set(r.sceneId, [...(byScene.get(r.sceneId) ?? []), r]);
  const wanted = new Set([...byScene.values()].map((files) => fileKey(bestFirst(files)[0]!)));

  const buckets = new Map<string, FrameBucket>();
  const bucket = async (key: string) => {
    if (!buckets.has(key)) buckets.set(key, parse<FrameBucket>(await host.kv.get(key)));
    return buckets.get(key)!;
  };
  const remember = async (file: LocalFileRecord, entry: FrameEntry) => {
    const key = bucketOf(file);
    const b = await bucket(key);
    // Files no longer a Local Scene's best go as their bucket is written.
    for (const k of Object.keys(b)) if (!wanted.has(k)) delete b[k];
    b[fileKey(file)] = entry;
    await host.kv.put(key, JSON.stringify(b));
  };

  let waited = (await host.kv.get(WAITED)) !== null;
  let attempted = 0;
  for (const sceneId of [...byScene.keys()].sort()) {
    if (options?.after !== undefined && sceneId <= options.after) continue;
    const files = byScene.get(sceneId)!;
    const file = bestFirst(files)[0]!;
    if (await imageBeside(file, (root, path) => setAside.has(fileKey({ root, path })))) {
      options?.onCursor?.(sceneId);
      continue;
    }
    if (current((await bucket(bucketOf(file)))[fileKey(file)], file)) {
      options?.onCursor?.(sceneId);
      continue;
    }
    if (attempted > 0 && !more()) return { wait: 0 };
    attempted++;
    const stamp = { size: file.size, ...(file.mtime !== undefined ? { mtime: file.mtime } : {}) };
    try {
      const frame = await folders.frame(file.root, file.path, { atSec: frameAt(file.probe?.durationSec ?? 0), width: FRAME_WIDTH, libraryKey: LIBRARY_KEY });
      await remember(file, { ...stamp, ref: frame.ref });
      // Its Local Scene's picture link changes with it (`scenePicture`).
      await taken(file);
      if (waited) await host.kv.delete(WAITED);
      waited = false;
      options?.onCursor?.(sceneId);
    } catch (caught) {
      const code = faultCode(caught);
      if (code === "rate_limited") {
        // Refused again after a wait: Ether's workers stay busy. The next scan takes the rest.
        if (waited) {
          await host.kv.delete(WAITED);
          return null;
        }
        await host.kv.put(WAITED, "1");
        return { wait: FRAME_WAIT_MS };
      }
      if (code === "forbidden") {
        options?.onCursor?.(sceneId);
        continue;
      }
      // Ether could not take it now (no ffmpeg yet, or slow): the next scan asks again.
      if (code === "unavailable" || code === "timeout") return null;
      await remember(file, { ...stamp, failed: true });
      options?.onCursor?.(sceneId);
    }
  }
  return null;
}
