// A Scene's Local files that are numbered parts of it become a Local Scene each (#176). Some
// Studios release a Scene in Parts (`Sandy & Yana - Vacation Sex 01w.wmv` … `06w.wmv`), and StashDB
// holds each Part's fingerprint under the whole Scene, so every Part is a Fingerprint match for it.
// Versions of one Scene stay its versions; parts are split off so each shows and plays on its own:
//
// - **A part set** is the Scene's files in one folder, of one type, whose names differ only by a
//   trailing part number (`partNumber`), at least two, each number once.
// - **A part word or a letter after the number says parts** (`Part 2`, `cd1`, `01w`: `marked`),
//   whatever the lengths: StashDB's length for a Scene held in parts may be one part's, so files
//   each as long as "the Scene" can still be its parts.
// - **A bare number says parts only with the lengths' leave** (`Title-1`, `Title-2` are as often two
//   copies from a download made twice; #199): such a file as long as the Scene (within
//   `DURATION_AGREES`) or longer is a copy and stays the Scene's, and bare-numbered files that
//   together run longer than the Scene are cuts of it. The Scene's length is StashDB's own
//   `duration` only: the lengths of its fingerprints (`sceneDuration`) are its parts' where it has
//   parts. Where StashDB gives none, a bare number says nothing and such files stay the Scene's
//   versions, since a copy split off leaves the Scene without its file while parts left together
//   only play as versions.
// - **Each part's Local Scene** has the file's own id (`localSceneIdOf`: its MD5, else its oshash),
//   the Scene's details (not Guessed: StashDB's own) and the title `<title> (Part n of N)`, N the
//   highest number found. A part found later joins the set, and the other parts' titles follow
//   unless the owner edited them.
// - **The StashDB Scene keeps none of them** and stays a catalogue Scene (`localFileLeft`).
// - A split part's record names the Scene it came from (`partOf`), so reading it again keeps it its
//   own Local Scene (`claim.ts`) rather than folding it back.

import { mimeOf } from "./sources.ts";
import type { LocalSceneDetails, LocalSceneDetailsStore } from "./details.ts";
import { detailsOf } from "./deleted.ts";
import { DURATION_AGREES } from "./identify.ts";
import { writeLocalScene } from "./scenes.ts";
import { localSceneIdOf, type LocalFileRecord, type LocalFileStore } from "./store.ts";
import type { Host } from "../host.ts";
import { datesIn } from "../matching/rule-f.ts";
import type { StashScene } from "../stashdb/client.ts";

/**
 * A file name's part number: a trailing number of one or two digits after a separator or a part
 * word, with at most one letter after it (`Vacation Sex 06w`, `Title - Part 2`, `title.pt3`,
 * `title_cd1`), and the path without it. Null when the name ends in no such number: a resolution
 * (`Title 4k`, `60p`, but not after a part word: `Part 1p` is part 1) and the last field of a date (`Title - 2024-05-17`, `Studio.24.05.17`, as
 * `datesIn` reads them) are none. `marked`: a part word or a letter says so, not the number alone.
 */
export function partNumber(path: string): { stem: string; n: number; marked: boolean } | null {
  const slash = path.lastIndexOf("/");
  const name = path.slice(slash + 1).replace(/\.[^.]+$/, "");
  const m = /^(.*?)[\s._-]+(?:(part|pt|cd|disc|disk)[\s._-]*)?0*(\d{1,2})([a-z])?$/i.exec(name);
  if (!m || !m[1]!.trim()) return null;
  // A part word says what the number is: only a number without one can be a resolution.
  if (!m[2] && m[4] && RESOLUTION_LETTER.test(m[4])) return null;
  // Without its last number the name holds one date fewer: the number was that date's day.
  if (datesIn(name).length > datesIn(m[1]!).length) return null;
  return { stem: `${path.slice(0, slash + 1)}${m[1]!.trim().toLowerCase()}`, n: Number(m[3]), marked: !!(m[2] || m[4]) };
}

/** The letter that makes a number a resolution: `4k`, `60p`, `50i`. */
const RESOLUTION_LETTER = /^[kpi]$/i;

/** A file's place in its part set: its number, and the set's highest. */
export interface FilePart {
  n: number;
  of: number;
}

/**
 * The part sets among a Scene's files (above), each file in one with its place. `sceneSec` is the
 * Scene's own length on StashDB, null when it gives none: what a bare number needs to count.
 */
export function partSets(files: LocalFileRecord[], sceneSec: number | null): Map<LocalFileRecord, FilePart> {
  const whole = sceneSec && sceneSec > 0 ? sceneSec : null;
  const sets = new Map<string, { r: LocalFileRecord; n: number; sec: number; marked: boolean }[]>();
  for (const r of files) {
    const p = partNumber(r.path);
    if (!p) continue;
    const sec = r.probe?.durationSec ?? 0;
    // A bare number counts only for a file shorter than the Scene: one as long as it to within
    // `DURATION_AGREES`, or longer, is a copy, and with no lengths to tell by it may be either.
    if (!p.marked && !(whole && sec > 0 && sec < whole * (1 - DURATION_AGREES))) continue;
    const key = `${r.root}\u0000${p.stem}\u0000${mimeOf(r)}`;
    sets.set(key, [...(sets.get(key) ?? []), { r, n: p.n, sec, marked: p.marked }]);
  }
  const out = new Map<LocalFileRecord, FilePart>();
  for (const all of sets.values()) {
    // Bare-numbered files together longer than the Scene are cuts of it, not its parts.
    const bare = all.filter((m) => !m.marked).reduce((sum, m) => sum + m.sec, 0);
    const members = whole && bare > whole * (1 + DURATION_AGREES) ? all.filter((m) => m.marked) : all;
    const numbers = new Set(members.map((m) => m.n));
    if (members.length < 2 || numbers.size < members.length) continue;
    const of = Math.max(...numbers);
    for (const m of members) out.set(m.r, { n: m.n, of });
  }
  return out;
}

/** A part's title: the Scene's, and which part it is. */
export const partTitle = (title: string, part: FilePart): string => `${title} (Part ${part.n} of ${part.of})`;

export interface SplitContext {
  host: Host;
  store: LocalFileStore;
  detailsStore: LocalSceneDetailsStore;
  /** Store a file's record; the Scene it leaves follows the import's rules (`scan.ts`). */
  record: (next: LocalFileRecord) => Promise<void>;
  /** The scan's counts: `splitParts` counts each file split off. */
  counts: { splitParts?: number };
}

/** A Scene's Local file that may be one of its parts: one a Fingerprint match found. */
export const splittable = (r: LocalFileRecord): boolean => r.state === "identified" && r.matchedBy === "fingerprint";

/** The StashDB Scene a Local Scene's files were split from as a part, if they were. */
export async function partOfLocalScene(store: LocalFileStore, localId: string): Promise<string | undefined> {
  return (await store.forScene(localId)).find((r) => r.partOf)?.partOf;
}

/**
 * Split off `scene`'s part sets: its Local files a Fingerprint match found and the parts already
 * split from it, each part made (or kept) its own Local Scene with its title brought up to date.
 * Answers how many files left the Scene. A file with neither MD5 nor oshash cannot make a Local
 * Scene and stays.
 */
export async function splitParts(ctx: SplitContext, scene: StashScene): Promise<number> {
  // A name Match is a whole Scene's length: only a Fingerprint match can be a part of it.
  const own = (await ctx.store.forScene(scene.id)).filter(splittable);
  const split = await ctx.store.partsOf(scene.id);
  const sets = partSets([...own, ...split.filter((r) => !own.some((o) => o.root === r.root && o.path === r.path))], scene.duration);
  if (![...sets.keys()].some((r) => r.state === "identified")) return 0;
  let left = 0;
  for (const [r, part] of sets) {
    const id = r.state === "identified" ? localSceneIdOf(r) : r.sceneId;
    if (!id) continue;
    let next = r;
    if (r.state === "identified") {
      next = { ...r, state: "unmatched", sceneId: id, partOf: scene.id };
      delete next.matchedBy;
      delete next.matched;
      await ctx.record(next);
      left++;
      ctx.counts.splitParts = (ctx.counts.splitParts ?? 0) + 1;
    }
    const details = await partDetails(ctx.detailsStore, id, scene, part);
    await writeLocalScene(ctx.host, next, { details });
  }
  return left;
}

/** A part's details: the Scene's, none Guessed, under its part title; the owner's own title and other edits are kept. */
async function partDetails(store: LocalSceneDetailsStore, id: string, scene: StashScene, part: FilePart): Promise<LocalSceneDetails> {
  const had = await store.get(id);
  const base = scene.title?.trim() || "Untitled scene";
  const title = partTitle(base, part);
  // The title the split wrote, with another "of N", follows; one the owner wrote stays.
  const ours = had && had.title.startsWith(`${base} (Part `) && /\(Part \d+ of \d+\)$/.test(had.title);
  if (had && (had.title === title || !ours)) return had;
  const details: LocalSceneDetails = had ? { ...had, title } : { ...detailsOf(scene), title, guessed: [] };
  await store.put(id, details);
  return details;
}
