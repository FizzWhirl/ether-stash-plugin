// Does a release name belong to this movie? A movie (a whole film as one long Scene, ThePornDB's
// `/movies`) is released by its title, volume, Studio and year, with no Performer
// (`<Title> 34 [<Studio>] (2026) HD 720p`, `<Title>.16.XXX.DVDRip.x264-GROUP`), so rule (f), which
// wants a Performer first, does not read it: `releaseVerdict` asks here instead.
//
// The name must be the movie's and nothing else, every word of it accounted for:
//
// 1. It starts with the title, whole and in order, after any bracketed tag or the Studio. A
//    Performer in front (`<Performer> - <Title> 13`) names one scene of the film.
// 2. No other number follows: the volume is part of the title (`16` is not `15`), a title with no
//    volume is not volume 15, and `<Title> 18 12 24 <Performer>` is a site's dated Scene.
// 3. What is left, the tech tail too, is the Studio, years, tags, the release group and a poster's
//    short bracketed tag. A word of its own is another film's longer title, another Studio's film of
//    the same name, or a scene of this one.
// 4. A title of one word, or with no volume, says too little alone: the Studio must be named, or
//    (two words or more) the year be near. A year far from the movie's is another film of that
//    name, but for a volume the Studio is named with: ThePornDB dates some by a later sale. Two
//    Studios have volumes of one title too (`Young & Beautiful 5`), so a volume with neither
//    Studio nor year is taken only when Play can tell the films apart by their running time.
//
// The film cut into its scenes (`Split Scenes`, a disc, one scene) is never the movie: no one of
// its files is the film.
//
// Measured on 2026-12-23 on the results of 11 movies' title searches
// (docs/research/release-matching.md, "Movies").

import { isExtra, studioNamedWhole, type SceneFacts, type Verdict, type Why } from "./rule-f.ts";

/** Part of a film: its scenes one file each, one disc of it, one scene of it, its trailer. */
const PART_OF_MOVIE = /\b(?:split(?: ?scenes?)?|trailers?|samples?|(?:scenes?|sc|episode|ep|s|cd|dis[ck]|part)[ -]*\d{1,2}|dvd[ -]*[1-4])\b/i;
/** Many films, or a film among others. */
const MANY_MOVIES = /\b(?:mega\s*packs?|packs?|site\s*rips?|collections?)\b/i;
/** A word of the tech tail: resolution, source, codec, container. */
const TECH_WORD = /^(?:xxx|\d{3,4}p|\d+bit|\d+fps|4k|[uf]hd|fullhd|ultrahd|hdr|web|dl|webdl|webrip|hdrip|vod|dvd[r59]?|dvdrip|bdrip|brrip|blu|ray|bluray|rip|xvid|divx|hevc|avc|[xh]26[45]|aac|ac3|mp[34]|m4v|mkv|avi|wmv|mov)$/;
/** Other words that say nothing of which film. */
const TAGS = new Set([
  "hd", "sd", "full", "movie", "film", "new", "internal", "repack", "proper", "remastered", "uncut",
  "english", "german", "french", "italian", "spanish", "dutch", "portuguese", "russian", "czech", "japanese", "subbed", "dubbed",
]);
/** A release group at a name's end (`…x264-CiCXXX`, `…XviD-iPT.Team-Obfuscated`), after a tech word and with no space. */
const GROUP = /(?<=[a-z0-9])-(?!dl\b|ray\b|rip\b)[a-z0-9][^\s-]*(?:-[^\s-]+)*\s*$/i;
/** A poster's tag in brackets, before the title or after the tech tail (`[XC]`, `[BDWC]`): capitals alone, as a Studio or Performer is not written. */
const POSTER_TAG = /^\[[A-Z]{2,4}\]$/;
/** A sequel's number in Roman figures (`II`). Not `I`, `V` or `X`, which are words of titles too. */
const ROMAN: Record<string, string> = { ii: "2", iii: "3", iv: "4", vi: "6", vii: "7", viii: "8", ix: "9" };
/** Words written or left out: `Vol. 13` and `13`, `Young & Beautiful` and `Young and Beautiful`. */
const UNWRITTEN = new Set(["vol", "volume", "and"]);
/** How far a movie's year may be from the release's: a shop lists a film a year or two after it came out. */
const YEARS_APART = 2;

/** A name's words as titles are compared: no accents or apostrophes, no `Vol.`, `&` or `#`, numbers without leading zeros. */
const titleWords = (text: string): string[] =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f'’]/g, "")
    .toLowerCase()
    .replace(/\b([xh])[ .]?(26[45])\b/g, "$1$2")
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== "" && !UNWRITTEN.has(w))
    .map((w) => ROMAN[w] ?? (isNumber(w) ? w.replace(/^0+(?=\d)/, "") : w));

const isNumber = (w: string) => /^\d+$/.test(w);
const isYear = (w: string) => /^(?:19|20)\d{2}$/.test(w);

/** A movie's title as its releases are searched for: its words alone, `Vol.` and signs left out. */
export const movieTitle = (scene: SceneFacts): string => titleWords(scene.title).join(" ");

const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * What follows the title in a name that starts with it, and whether the Studio stood before it
 * (`Blacked.<Title>`, `JulesJordan.<Title>`); null when the name starts with anything else.
 */
function afterTitle(title: string[], scene: SceneFacts, name: string): { rest: string; studio: boolean } | null {
  // Each word's place in the name, so what follows is read with its brackets.
  const found = [...name.matchAll(/[\p{L}\p{N}'’]+/gu)].flatMap((m) => titleWords(m[0]).map((w) => ({ w, from: m.index, end: m.index + m[0].length })));
  const studios = [scene.studio, ...(scene.studioAliases ?? [])].flatMap((n) => (n ? [squash(n)] : []));
  for (let at = 0; at + title.length <= found.length; at++) {
    const front = name.slice(0, found[at]!.from);
    if (at > 0 && !studios.some((s) => s.startsWith(squash(front)))) return null;
    if (!title.every((w, i) => found[at + i]!.w === w)) continue;
    if (at > 0 && !studioNamedWhole(scene, front)) return null;
    return { rest: name.slice(found[at + title.length - 1]!.end), studio: at > 0 };
  }
  return null;
}

/** Whether a release is this movie, or the step above that refused it. */
export function movieVerdict(scene: SceneFacts, release: string): Verdict {
  const refused = (why: Why): Verdict => ({ match: false, why });
  const title = titleWords(scene.title);
  if (title.length === 0) return refused("title");
  if (isExtra(release) !== isExtra(scene.title)) return refused("extra");
  const studioWords = new Set([scene.studio, ...(scene.studioAliases ?? [])].flatMap((n) => (n ? titleWords(n) : [])));
  const names = (text: string) => studioNamedWhole(scene, text);
  // A bracket may name a director beside the Studio, but not one of the movie's Performers (a scene
  // of it) nor a number (another volume).
  const performers = scene.performers.map((p) => titleWords(p).join(" ")).filter((p) => p !== "");
  const ofStudio = (bracket: string) => {
    const said = titleWords(bracket);
    const text = ` ${said.join(" ")} `;
    return names(bracket) && said.every((w) => !isNumber(w) || isYear(w) || studioWords.has(w)) && !performers.some((p) => text.includes(` ${p} `));
  };

  const lead = /^(?:\s*\[[^\]]*\])*/.exec(release)![0];
  if (PART_OF_MOVIE.test(lead)) return refused("part of a movie");
  if (MANY_MOVIES.test(lead)) return refused("pack");
  if (!(lead.match(/\[[^\]]*\]/g) ?? []).every((b) => POSTER_TAG.test(b) || ofStudio(b))) return refused("title");
  const after = afterTitle(title, scene, release.slice(lead.length));
  if (after === null) return refused("title");
  const { rest } = after;
  const spaced = rest.replace(/[._]/g, " ");
  if (PART_OF_MOVIE.test(spaced)) return refused("part of a movie");
  if (MANY_MOVIES.test(spaced)) return refused("pack");

  // Every word after the title is accounted for, each bracket read on its own.
  let inTail = false;
  const parts = [...rest.matchAll(/[([][^)\]]*[)\]]?|[^([]+/g)].map(([part]) => part);
  for (const part of parts) {
    const bracket = /^[([]/.test(part);
    if (bracket && (ofStudio(part) || (inTail && POSTER_TAG.test(part)))) continue;
    const own = titleWords(part);
    const tech = own.some((w) => TECH_WORD.test(w));
    const said = tech ? titleWords(part.replace(GROUP, "")) : own;
    if (!said.every((w) => isYear(w) || TECH_WORD.test(w) || TAGS.has(w) || studioWords.has(w))) return refused("title");
    inTail ||= tech;
  }

  const years = titleWords(rest).filter(isYear).map(Number);
  const year = scene.date ? +scene.date.slice(0, 4) : null;
  const yearNear = year !== null && years.some((y) => Math.abs(y - year) <= YEARS_APART);
  const volume = isNumber(title.at(-1)!) && title.length > 1;
  const studio = after.studio || names(lead) || names(rest);
  if (studio && volume) return { match: true };
  if (years.length > 0 && year !== null && !yearNear) return refused("date off");
  if (studio) return { match: true };
  return title.filter((w) => !isNumber(w)).length >= 2 && (yearNear || (volume && scene.movie?.timed)) ? { match: true } : refused("no studio or title");
}
