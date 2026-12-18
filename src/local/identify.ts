// File identification (spec: "File identification"; grilling decisions 11 and 22): which Scene of
// the Catalogue source (`catalogue/source.ts`) a probed, hashed Local file is, or none.
//
// StashDB takes no MD5. A Fingerprint match on the oshash or phash Ether gives (`fingerprint.ts`,
// ticket 18) comes first; a file it does not settle is matched by name (`identifyByName`):
// the same rule (f) a Release must pass (`releaseMatchesScene`).
// The filename is read first. When it matches nothing (unreadable, or no Scene passes rule (f)), it
// is read again with its folder names in front, nearest folder first: `clip.mp4`, then
// `24.03.15 Nomi Carter/clip.mp4`, then `BrazzersExxtra/24.03.15 Nomi Carter/clip.mp4`. The first
// read that names any Scene decides; a later, longer read never settles a doubt.
//
// A read is looked up by its date (`scenesOn`), with the Performers it names, else with the Studio
// the words before its date name (`studioScenesNamed`, #180). One with no date, or whose date names no Scene, is
// searched on StashDB by its words instead (`searchScenes`, one search per read; decision 23,
// ticket 26), each candidate held to rule (f) as an undated Release name: a Performer's full name and
// the title words. When the read has a date, a candidate StashDB dates must be within ±2 days of it,
// as rule (f) asks of a dated Release name (decision 24); one with no date is judged on its title.
//
// That read must name exactly one Scene, and the file's length must agree with the Scene's within
// about 5%, so a trailer, a preview or a misnamed file never lands on a Scene. Two Scenes named
// are never settled by length either: the file is left for a Local Scene.

import { sceneDuration } from "../catalogue/item.ts";
import { sceneFacts } from "../matching/facts.ts";
import { dateNear, isImageSet, releaseMatchesScene, scenesItNames } from "../matching/rule-f.ts";
import { isTagWord, leadNames, performersNamed } from "../playback/feed.ts";
import { squashFolded, studiosNamedBy } from "../matching/studio-word.ts";
import type { CatalogueSource } from "../catalogue/source.ts";
import { SCENES_ON_A_DATE, type StashScene } from "../stashdb/client.ts";

/** How far a Local file's length may be from its Scene's, as a share of the Scene's (decision 11). */
export const DURATION_AGREES = 0.05;

/** Whether a file of `fileSec` can be a Scene of `sceneSec` (an unknown Scene length never agrees). */
export function durationAgrees(fileSec: number, sceneSec: number | null): boolean {
  if (!sceneSec || sceneSec <= 0 || !(fileSec > 0)) return false;
  return Math.abs(fileSec - sceneSec) <= sceneSec * DURATION_AGREES;
}

/** The file's name without its folders or extension, as a release name reads. */
export function nameOf(path: string): string {
  const base = path.split("/").pop() ?? path;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

/** What a name says for looking Scenes up: the date and the words after it (Performers, then the title). */
export interface NameRead {
  /** `YYYY-MM-DD`. */
  date: string;
  words: string[];
}

/** A date in a file or folder name, year first: `24.03.15`, `2024-03-15`. */
const DATE = /(?:^|[ ._-])((?:20)?\d{2})[ ._-](0[1-9]|1[0-2])[ ._-](0[1-9]|[12]\d|3[01])(?=$|[ ._-])/;

/** The first year-first date in a name (`YYYY-MM-DD`), and where it starts and ends; null when none. */
export function dateIn(text: string): { date: string; start: number; end: number } | null {
  const m = DATE.exec(text);
  if (!m) return null;
  const [, y, mm, dd] = m;
  const date = `${y!.length === 2 ? `20${y}` : y}-${mm}-${dd}`;
  if (!Number.isFinite(Date.parse(`${date}T00:00:00Z`))) return null;
  return { date, start: m.index, end: m.index + m[0].length };
}

/**
 * Read a file name (or folders and filename joined) for the lookup: the first year-first date, and
 * the words after it up to the tech tail (`XXX`, `1080p`). Unlike a release name, anything may come
 * before the date (a Studio of several words, or nothing), and the parts may be set apart by
 * dashes; rule (f) checks the Studio afterwards. Null when there is no date or fewer than two words.
 */
export function readName(text: string): NameRead | null {
  const found = dateIn(text);
  if (!found) return null;
  const { date } = found;
  const words: string[] = [];
  for (const w of text.slice(found.end).split(/[ ._-]+/)) {
    if (!w) continue;
    if (isTagWord(w)) break;
    words.push(w);
  }
  return words.length >= 2 ? { date, words } : null;
}

/** The reads of a file to try in turn: its name, then with one more folder in front each time. */
export function readsOf(path: string): string[] {
  const parts = path.split("/").filter((p) => p !== "");
  const folders = parts.slice(0, -1);
  const reads = [nameOf(path)];
  for (let k = 1; k <= folders.length; k++) reads.push([...folders.slice(folders.length - k), nameOf(path)].join(" "));
  return reads.map((r) => r.replace(/_/g, " "));
}

/** Scenes one StashDB scene search reads, at most (the best first). */
export const SEARCHED_SCENES = 25;

/**
 * A read without its date, as an undated Release name: the words up to the tech tail (`XXX`,
 * `1080p`; a tech word before any other word is skipped, `[720p] Nomi Carter …`), space-joined.
 * Null when fewer than two words are left: one word names no Performer and title.
 */
export function undatedRead(text: string): string | null {
  const found = dateIn(text);
  const rest = found ? `${text.slice(0, found.start)} ${text.slice(found.end)}` : text;
  const words: string[] = [];
  for (const w of rest.split(/[\s._\-[\]()]+/)) {
    if (!w) continue;
    if (isTagWord(w)) {
      if (words.length > 0) break;
      continue;
    }
    words.push(w);
  }
  return words.length >= 2 ? words.join(" ") : null;
}

/** The StashDB Scenes one read names under rule (f): by its date first, else by a scene search. */
async function scenesNamed(source: CatalogueSource, text: string, performers: Map<string, string[]>): Promise<StashScene[]> {
  // An image set is refused on the whole read: the undated read below stops before its tech tail.
  if (isImageSet(text)) return [];
  const read = readName(text);
  if (read && source.scenesOn) {
    const performerIds = await performersNamed(source, leadNames(read.words), performers);
    if (performerIds.length > 0) {
      const scenes = await source.scenesOn(read.date, performerIds, SCENES_ON_A_DATE);
      // Of the day's Scenes the name Matches, not one it is another's of (`scenesItNames`).
      const named = scenesItNames(scenes.filter((s) => !s.deleted && releaseMatchesScene(sceneFacts(s), text)), sceneFacts, text);
      if (named.length > 0) return named;
    }
    // Its Performers named nobody StashDB knows by those words (a Studio that lists them by first
    // name: `Ftvgirls 23 06 03 Mindy Corin …`), but the words before its date name a Studio: that
    // Studio's Scenes within two days of the date, each held to rule (f) (#180).
    const byStudio = await studioScenesNamed(source, text, read.date, performers);
    if (byStudio.length > 0) return byStudio;
  }
  // No date, or its date names no Scene (decision 23): one search by the read's words, each
  // candidate held to rule (f) as an undated Release name (a Performer's full name and the title).
  // A dated read's date must agree with a dated candidate's within ±2 days (decision 24).
  const undated = undatedRead(text);
  if (!undated) return [];
  const dated = dateIn(text) !== null;
  const scenes = await source.search(undated, SEARCHED_SCENES);
  return scenes.filter((s) => {
    if (s.deleted) return false;
    const facts = sceneFacts(s);
    if (dated && facts.date && !dateNear(facts.date, text)) return false;
    return releaseMatchesScene(facts, undated);
  });
}

/** Scenes asked of StashDB for one Studio near one date (`studioScenesNear`): a Studio rarely releases more in five days. */
export const STUDIO_SCENES_NEAR = 25;
/** Words before a date read as one Studio, at most (`Brazzers Exxtra`, `Vixen Media Group`). */
const STUDIO_WORDS_MAX = 4;
/** Studios one phrase may name, at most: more is no one Studio (`studioScenesNear` reads few Scenes). */
const STUDIOS_NAMED_MAX = 3;

/**
 * The Scenes a dated read names through its Studio: the words just before its date (up to
 * `STUDIO_WORDS_MAX`, the tech words and a leading folder's words left out) that name a Studio by
 * name, alias or web address (`studiosNamedBy`), its Scenes dated within two days, each a Match
 * under rule (f) and not another's of the same shoot (`scenesItNames`).
 *
 * Within two days of `date`, the day the read gives year first, and of no other reading of its
 * digits: rule (f) takes `03 06 23` for 3 June 2023 as well, and StashDB answers a Studio's Scenes
 * from 2003 on with no end, so a Studio of few Scenes would answer with that one, twenty years
 * from the day asked. The Studio, a first name and a day are too little to read the day two ways.
 */
async function studioScenesNamed(source: CatalogueSource, text: string, date: string, memory: Map<string, string[]>): Promise<StashScene[]> {
  if (!source.studiosByWord || !source.studioScenesNear) return [];
  const found = dateIn(text);
  if (!found) return [];
  const words = text.slice(0, found.start).split(/[\s._\-[\]()]+/).filter((w) => w !== "" && !isTagWord(w));
  for (let n = Math.min(STUDIO_WORDS_MAX, words.length); n >= 1; n--) {
    const phrase = words.slice(words.length - n).join(" ");
    // Remembered for the scan beside the Performers (a folder's words repeat for each of its files).
    const key = `studio:${squashFolded(phrase)}`;
    let ids = memory.get(key);
    if (!ids) {
      ids = studiosNamedBy(await source.studiosByWord(phrase), phrase).slice(0, STUDIOS_NAMED_MAX).map((s) => s.id);
      memory.set(key, ids);
    }
    if (ids.length === 0) continue;
    const scenes = await source.studioScenesNear(date, ids, STUDIO_SCENES_NEAR);
    return scenesItNames(scenes.filter((s) => !s.deleted && dateNear(sceneFacts(s).date, date) && releaseMatchesScene(sceneFacts(s), text)), sceneFacts, text);
  }
  return [];
}

/**
 * The one StashDB Scene the file's name (or, when that names none, its name with its folders)
 * Matches and whose length agrees, or null. `performers` remembers Performer lookups by name
 * across a scan.
 */
export async function identifyByName(source: CatalogueSource, path: string, durationSec: number, performers: Map<string, string[]>): Promise<StashScene | null> {
  for (const text of readsOf(path)) {
    const named = await scenesNamed(source, text, performers);
    if (named.length === 0) continue;
    if (named.length !== 1) return null;
    const scene = named[0]!;
    return durationAgrees(durationSec, sceneDuration(scene)) ? scene : null;
  }
  return null;
}
