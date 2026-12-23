// The in-Pack rule (plan §5.4): which Packs may hold a Scene (`isPackFor`: a pack word, and one of
// its performers or its Studio by name) and which of a Pack's video files is the Scene's
// (`ruleChoice`, `matchFile`, `fileScores`, scored by `matching/in-pack.ts`). The prepare job's pack
// steps (`pack-leads.ts`), Favourites' Packs (`pack-favourites.ts`, `pack-matching.ts`), the language
// model's tie-breaker (`pack-ai.ts`) and the next file after one of the wrong length (`verdict.ts`)
// all choose by it.

import type { ReleaseFile } from "../host.ts";
import { packMatcher } from "../matching/in-pack.ts";
import { isImageSet, performerMatches, studioMatches, titleMatches, type SceneFacts } from "../matching/rule-f.ts";

/** A release name that says it holds many Scenes. */
const PACK_NAME = /\b(?:mega\s*packs?|packs?|site\s*rips?|collections?|complete|compilations?)\b/i;
/** A video file's name, by its extension. */
export const VIDEO_FILE = /\.(?:mp4|m4v|mkv|avi|wmv|mov|webm|flv|mpe?g|ts)$/i;
const SAMPLE = /(?:^|[^a-z])(?:sample|trailer)(?:[^a-z]|$)/i;

const basename = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** A playable video file, not a sample, trailer, archive volume or PAR2. */
export const isVideoFile = (f: ReleaseFile) => VIDEO_FILE.test(f.path) && !SAMPLE.test(basename(f.path));

/** A name that says it holds many Scenes: a pack word, and no image-set word. */
export const isPackName = (name: string): boolean => PACK_NAME.test(name) && !isImageSet(name);

/** A pack that may hold this Scene: a pack name (`isPackName`), and one of its performers or its Studio. Never a movie's: such packs hold Scenes. */
export function isPackFor(facts: SceneFacts, name: string): boolean {
  return !facts.movie && isPackName(name) && (performerMatches(facts, name) || studioMatches(facts, name));
}

/**
 * The Scene's file in a pack's list, by the in-pack rule (`matching/in-pack.ts`): the pack was
 * chosen for naming the Scene's performer or Studio, so a file needs only its date with the Studio
 * or title, or a strong title. Best first: the exact date, the title, the Studio, agreeing scene
 * numbers, the file a hint pointed at, then the largest. `pointed` (a curated hint's file) is also
 * accepted on rule (f)'s title Match alone when no file Matches outright.
 */
export function matchFile(facts: SceneFacts, files: ReleaseFile[], pointed?: number, packName?: string): ReleaseFile | null {
  return ruleChoice(facts, files, pointed, packName).best;
}

/** What the in-pack rule makes of a pack: its pick (`matchFile`), and the files tied with it. */
export interface RuleChoice {
  best: ReleaseFile | null;
  /**
   * The files sharing the best score, best first, when they carry at least two different names
   * (only the larger size set them apart); empty when the pick is clear. Two copies of one name are
   * one Scene, not a tie.
   */
  tied: ReleaseFile[];
  /**
   * Every file the rule Matches, best first (`best` first, the files tied with it next, then by
   * rank): where the Pack's next file is taken from when one is the wrong length (`applyVerdict`).
   */
  ranked: ReleaseFile[];
}

/**
 * Each of a Pack's video files the in-pack rule Matches to the Scene, with its score (`packFileScore`:
 * the exact date, the title, the Studio, agreeing numbers; higher is stronger), in the Pack's order.
 * `videos` are the Pack's video files alone (`isVideoFile`), as a Pack's kept list holds them.
 */
export function fileScores(facts: SceneFacts, videos: ReleaseFile[], packName?: string): { f: ReleaseFile; score: number }[] {
  const scoreOf = packMatcher(facts, { name: packName, videos: videos.map((f) => f.path) });
  return videos.flatMap((f) => {
    const score = scoreOf(f.path);
    return score === null ? [] : [{ f, score }];
  });
}

/** A Scene's files of one Pack in the in-pack rule's order: the higher score first, then the larger. */
export const byScoreThenSize = (a: { score: number; f: { size: number } }, b: { score: number; f: { size: number } }): number => b.score - a.score || b.f.size - a.f.size;

/**
 * The in-pack rule's pick and its ties (`matchFile` is its `best`). `packName`, the Pack's name,
 * lets a Pack naming the Scene's Studio whole give the Scene its only file of the day (`packMatcher`).
 */
export function ruleChoice(facts: SceneFacts, files: ReleaseFile[], pointed?: number, packName?: string): RuleChoice {
  const videos = files.filter(isVideoFile);
  const scored = fileScores(facts, videos, packName).map(({ f, score }) => ({ f, score: score * 2 + (f.index === pointed ? 1 : 0) }));
  scored.sort(byScoreThenSize);
  const top = scored[0];
  if (top) {
    const tied = scored.filter((x) => x.score === top.score);
    const names = new Set(tied.map((x) => basename(x.f.path).toLowerCase()));
    return { best: top.f, tied: names.size > 1 ? tied.map((x) => x.f) : [], ranked: scored.map((x) => x.f) };
  }
  if (pointed === undefined) return { best: null, tied: [], ranked: [] };
  const hinted = videos.find((f) => f.index === pointed);
  const best = hinted && titleMatches(facts, hinted.path) ? hinted : null;
  return { best, tied: [], ranked: best ? [best] : [] };
}
