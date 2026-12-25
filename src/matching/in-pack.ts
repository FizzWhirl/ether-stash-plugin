// Finding a Scene's file inside a pack (plan §5.4).
//
// A pack has already been chosen for naming one of the Scene's performers or its Studio, so its
// files need not name either: `Riley Reid PART 4 MegaPACK` holds `2011.09.07.Nubiles.Bigdildo.wmv`,
// `2013.Perfect Secretary 3 - New Recruit.sc1.mp4` and `HardX.Squirt.for.Me.Scene.01.…`. Rule (f)
// wants a performer first and takes a date within ±2 days with the Studio, which inside a pack is
// both too strict (no performer) and too loose (a pack holds one Studio's Scenes a day apart). So
// inside a pack a file is the Scene's when its numbers agree (`#07` is not `11`, `Scene 2` is not
// `sc3`), it is not an extra the Scene is not (`BTS`, `Interview`), and:
//
// 1. it carries the Scene's **exact date** and its Studio or title (a performer often has two or
//    three Scenes out the same day, so the date alone is not enough); or
// 2. a date **one day off**, the Studio, and no title of its own that is not the Scene's (a daily
//    Studio's next Scene is one day off: `ReidMyLips 2017.12.29 Santa's Cumming To Town` is not
//    `New Years Kiss` of the 30th); or
// 3. its **title** Matches: strongly (two of the title's telling words and 60% of them, or four
//    words or more written whole) with a date within 7 days, or the year ±1 (`2013.Perfect
//    Secretary 3`), or no date; or within 31 days with the Studio when the file's own words are
//    the title's (a DVD scene and its web release are dated apart), or within 400 days with the
//    Studio and an agreeing volume or scene number (`Angel Face 2` dated a year before StashDB's
//    `Angel Face #2`); or a title Match by rule (f)'s 60% with a date within 2 days.
//    Without a date or the Studio, half the file's own telling words must be the title's, and with
//    no year either the whole title must be there, a number word as its number (`Eat My Muffin and
//    Other Stories sc 2` for `Eat My Muffin: Part Two`; not `JamieYoung - Sweet And Naughty
//    SchoolGirls` for `Four Naughty Schoolgirls`).
//
// 4. in a Pack whose name carries the Scene's Studio whole (`studioNamedWhole`: a `BlackedRaw`
//    Pack is not Blacked's), it carries the Scene's **exact date** and no other video of the Pack
//    does (a Studio's Pack named by code and day, `GH-250124_4k.mp4`, 2026-12-01): ranked below a
//    file of the day with the Studio or title. A Performer's Pack never: she has Scenes of many
//    Studios on one day. A name that says it is an extra is still no
//    other Scene's; a name of a day alone is taken by an extra's Scene too, for its running time to
//    judge.
//
// A folder every file of the Pack sits in (a torrent's `Pack Name/`) names the Pack, not a file,
// and is not read: its Studio or a word of it would make every file of a day the Scene's.
//
// A site rip's squashed name is the Scene's too: a performer's whole name, then the title's own
// words run together with nothing left over (`nadiawhite_slaveorders3.mp4`, 2026-11-22). A part
// written as a word is a number (`Part Four` is not the file's `2`).
//
// Ties (one Scene in two files) go to the exact date, then the title, the Studio, the scene
// number, then the larger file. Measured on Riley Reid's 798 Scenes against 10 of her packs
// listed live, with 11 other performers' packs as a control (`scripts/measure-pack-matching.ts`,
// plan §5.4 has the numbers).

import { codeMatches, dateNear, datesIn, studioMatches, studioNamedWhole, titleMatches, type SceneFacts } from "./rule-f.ts";
import { movieVerdict } from "./movie.ts";
import { titleCode } from "./product-code.ts";

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w !== "");
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const DAY = 86_400_000;
const basename = (path: string) => path.split(/[\\/]/).pop() ?? path;
const withoutExtension = (name: string) => name.replace(/\.[a-z0-9]{2,4}$/i, "");

/** Words too common in titles and file names to tell Scenes apart. */
const GENERIC = new Set([
  "the", "and", "for", "with", "from", "her", "his", "you", "your", "she", "him", "are", "was", "this", "that", "into", "featuring",
  "scene", "part", "vol", "volume", "xxx", "parody", "episode", "com", "net",
  // Words half the files in a performer's pack carry (measured on Riley Reid's): two of them
  // together (`Big Black Cock`, `Step Daughter`) said nothing about which Scene it is.
  "big", "black", "cock", "cocks", "dick", "fuck", "fucked", "fucking", "fucks", "anal", "teen", "teens", "girl", "girls", "hot",
  "sex", "pussy", "first", "time", "threesome", "ass", "cum", "blowjob", "loves", "gets", "step", "wants", "sexy", "new", "lesbian",
]);

/** How far a DVD scene's date may be from its web release's, with the Studio, a strong title and agreeing numbers. */
export const DVD_GAP_DAYS = 400;

/** Words that make a Scene an extra of another: its behind-the-scenes, interview or bonus. */
export const EXTRA = /\b(?:bts|behind the scenes|interviews?|featurette|bonus)\b/i;

/** A year standing alone in a name (`2013.Perfect Secretary 3`). */
export function yearIn(name: string): number | null {
  const m = /(?:^|[^0-9])((?:19|20)\d{2})(?:[^0-9]|$)/.exec(name);
  return m ? +m[1]! : null;
}

function sceneDay(date: string | null): number | null {
  const m = date ? /^(\d{4})-(\d{2})-(\d{2})/.exec(date) : null;
  return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!) : null;
}

/** The days between the Scene's date and the nearest date in the name; null when either has none. */
export function dayGap(facts: SceneFacts, name: string): number | null {
  const scene = sceneDay(facts.date);
  const dates = datesIn(name);
  if (scene === null || dates.length === 0) return null;
  return Math.min(...dates.map((d) => Math.abs(d - scene) / DAY));
}

/** A scene number: `Scene #04`, `Scene.01`, `sc2`. */
function sceneNumber(text: string): number | null {
  const m = /(?:\bscene|\bsc)[ ._#-]*0*(\d{1,2})(?![0-9])/i.exec(text);
  return m ? +m[1]! : null;
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};

/** `Part Four` → `Part 4`: a part or volume written as a word is still a number. */
const numberWordsAsDigits = (title: string) =>
  title.replace(/\b(part|chapter|vol(?:ume)?|episode)([\s._-]+)(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/gi,
    (_m, word: string, space: string, n: string) => `${word}${space}${NUMBER_WORDS[n.toLowerCase()]}`);

/**
 * A title's volume: `#07`, `Volume 06`, `Stroke Suck And Tease 16 Scene 6`, `Girls in White 2012,
 * Part 3`, `Pretty Little Bitches Part Four` (not the file `Pretty Little Bitches 2`).
 */
function titleVolume(title: string, readWords = true): number | null {
  const rest = (readWords ? numberWordsAsDigits(title) : title).replace(/(?:\bscene|\bsc)[ ._#-]*\d{1,2}(?![0-9])/gi, " ").replace(/[\s!?.,:;)-]+$/, "");
  const m =
    /(?:#|\bvol(?:ume)?\.?\s*)0*(\d{1,3})(?![0-9])/i.exec(rest) ??
    /(?:^|[^0-9#])0*(\d{1,3})\s*(?:[,:-]\s*)?(?:\bpart\b|\bchapter\b|$)/i.exec(rest);
  return m ? +m[1]! : null;
}

/** The numbers standing alone in a file name, without its dates and scene number. */
function fileNumbers(name: string): Set<number> {
  const stripped = numberWordsAsDigits(withoutExtension(name))
    .toLowerCase()
    .replace(/(^|[^0-9])(\d{4}|\d{2})[ ._-](\d{2})[ ._-](\d{2,4})(?![0-9])/g, "$1 ")
    .replace(/(?:\bscene|\bsc)[ ._#-]*\d{1,2}(?![0-9])/g, " ");
  return new Set(stripped.split(/[^a-z0-9]+/).filter((w) => /^\d{1,3}$/.test(w)).map(Number));
}

/** -1 when the numbers say another Scene; otherwise how many agree (scene number, volume). */
export function numbersAgree(facts: SceneFacts, path: string): number {
  const name = basename(path);
  let agree = 0;
  const scene = [sceneNumber(facts.title), sceneNumber(name)];
  if (scene[0] !== null && scene[1] !== null) {
    if (scene[0] !== scene[1]) return -1;
    agree++;
  }
  const volume = titleVolume(facts.title);
  const numbers = fileNumbers(name);
  if (volume !== null && numbers.size > 0) {
    if (!numbers.has(volume)) return -1;
    // A part written as a word only rules files out: `Part One` agreeing with a file's `Part One`
    // is a web series' episode weeks from the next, not a DVD scene a year from its web release.
    if (titleVolume(facts.title, false) !== null) agree++;
  }
  return agree;
}

/** A text's telling words: three letters or more, not a number, a generic word or a performer's name. */
function tellingWords(facts: SceneFacts, text: string): string[] {
  const performer = new Set(facts.performers.flatMap(words));
  return [...new Set(words(text))].filter((w) => w.length >= 3 && !/^\d/.test(w) && !GENERIC.has(w) && !performer.has(w));
}

/** How many of the title's telling words the name has, of how many. */
export function titleFound(facts: SceneFacts, name: string): { found: number; wanted: number } {
  const wanted = tellingWords(facts, facts.title);
  const present = new Set(words(name));
  return { found: wanted.filter((w) => present.has(w)).length, wanted: wanted.length };
}

/**
 * The title Matches strongly: two of its telling words and 60% of them (an agreeing volume or
 * scene number counts as one), or four words or more written whole, performers aside
 * (`Yummy Big Black Cocks`, `wants it big in her hairy pussy`).
 */
export function titleStrong(facts: SceneFacts, path: string, agree = numbersAgree(facts, path)): boolean {
  const { found, wanted } = titleFound(facts, path);
  if (found > 0 && found + Math.min(agree, 1) >= 2 && found / wanted >= 0.6) return true;
  const performer = new Set(facts.performers.flatMap(words));
  const own = words(facts.title).filter((w) => !performer.has(w));
  return own.length >= 4 && squash(path).includes(own.join(""));
}

/** Every telling word of the title is in the name; a number word as its number too (`Part Two` in `sc 2`). */
function titleWhole(facts: SceneFacts, path: string): boolean {
  const present = new Set(words(path));
  return tellingWords(facts, facts.title).every((w) => present.has(w) || (NUMBER_WORDS[w] !== undefined && present.has(String(NUMBER_WORDS[w]))));
}

/** The file's own telling words, without the Studio's name, that are the title's: from 0 to 1. */
function titleCover(facts: SceneFacts, path: string): number {
  const own = tellingWords(facts, withoutExtension(basename(path))).filter((w) => !studioMatches(facts, w));
  if (own.length === 0) return 1;
  const title = new Set(words(facts.title));
  return own.filter((w) => title.has(w)).length / own.length;
}

/**
 * The title's own words run together, number and all, as a site rip writes them after the
 * performer: `Riley Reid POV Slave Orders 2` → `povslaveorders2` and `slaveorders2`. Empty when
 * too short to tell Scenes apart.
 */
function squashedTitles(facts: SceneFacts): string[] {
  const performer = new Set(facts.performers.flatMap(words));
  const own = words(facts.title).filter((w) => !performer.has(w));
  const keys = [own.join(""), own.filter((w) => w !== "pov").join("")];
  return [...new Set(keys)].filter((k) => k.replace(/\d/g, "").length >= 8);
}

/**
 * A site rip's squashed name: a performer's whole name, then the title's own words, run together
 * (MeanWorld's `nadiawhite_slaveorders3.mp4` for `Nadia White Slave Orders 3`). Nothing may be
 * left over but a `1` on a title without a number (`annaclaireclouds_slaveorders1.mp4` for `Anna
 * Claire Clouds POV Slave Orders`): `jessicaryan_slaveorders2.mp4` is not `Jessica Ryan POV Slave
 * Orders`, nor `crystalrush_slaveorders2.mp4` Crystal Lopez's.
 */
export function squashedNameMatches(facts: SceneFacts, path: string, keys = squashedTitles(facts)): boolean {
  if (keys.length === 0) return false;
  const stem = squash(withoutExtension(basename(path)));
  return facts.performers.some((name) => {
    const performer = squash(name);
    if (performer.length < 6 || !stem.startsWith(performer)) return false;
    const rest = stem.slice(performer.length);
    return keys.some((key) => rest === key || (!/\d$/.test(key) && rest === `${key}1`));
  });
}

/**
 * What the number in a site rip's squashed name says, by `squashedNameMatches`'s own test: 0 when
 * the name is not a squashed one (a performer's whole name, then the title's own words without
 * their number, then digits or nothing, then the end or a non-digit); otherwise 1 when the rule
 * takes that much of the name (`jessicaryan_slaveorders1` for `Jessica Ryan POV Slave Orders`,
 * `nadiawhite_slaveorders3` for `… Slave Orders 3`) and -1 when it does not
 * (`jessicaryan_slaveorders2`, `nadiawhite_slaveorders`). `numbersAgree` cannot see this number,
 * which is run into a word. The rule needs no such check, since it takes only the exact squashed
 * title; a check on a language model's pick does, since a model may name a near one.
 */
export function squashedNumberAgrees(facts: SceneFacts, path: string, keys = squashedTitles(facts)): -1 | 0 | 1 {
  if (keys.length === 0) return 0;
  const bases = [...new Set(keys.map((k) => k.replace(/\d+$/, "")))].filter((b) => b.length > 0);
  const stem = squash(withoutExtension(basename(path)));
  let verdict: -1 | 0 | 1 = 0;
  for (const name of facts.performers) {
    const performer = squash(name);
    if (performer.length < 6 || !stem.startsWith(performer)) continue;
    const rest = stem.slice(performer.length);
    for (const base of bases) {
      if (!rest.startsWith(base)) continue;
      const digits = /^\d*/.exec(rest.slice(base.length))![0];
      // The part `squashedNameMatches` would read, tested as it tests a whole name.
      const read = base + digits;
      if (keys.some((key) => read === key || (!/\d$/.test(key) && read === `${key}1`))) return 1;
      verdict = -1;
    }
  }
  return verdict;
}

/** A Pack as the in-pack rule reads it: its name (when known), and the paths of its video files. */
export interface PackSeen {
  name?: string;
  videos: string[];
}

/**
 * The folders every one of the Pack's videos sits in (`Pack Name/`, as a torrent lists them), as
 * a path prefix; empty when none, or when the Pack holds one video. Such a folder names the Pack, not a file: the Studio or a word
 * of the title in it is in every file's path, and would make each of them the Scene's.
 */
function sharedFolder(videos: string[]): string {
  // One video's folder may be its own Release's name (`Studio.25.01.24.Title/abc123.mp4`).
  if (videos.length < 2) return "";
  const dirs = videos.map((p) => p.split(/[\\/]/).slice(0, -1));
  let n = Math.min(...dirs.map((d) => d.length));
  for (let k = 0; k < n; k++) {
    if (dirs.some((d) => d[k] !== dirs[0]![k])) n = k;
  }
  // Each separator is one character, `/` or `\\`: the prefix is as long as its folders joined.
  return n === 0 ? "" : videos[0]!.slice(0, dirs[0]!.slice(0, n).join("/").length + 1);
}

/**
 * The Pack's only file of the Scene's exact day (its name, lowercased), when the Pack names the
 * Scene's Studio whole (`studioNamedWhole`: a Pack of `BlackedRaw` is not Blacked's; a Pack chosen
 * for a Performer holds her Scenes of many Studios, a day apart or the same day); else null. Two copies of one name are one file.
 */
function onlyFileOfTheDay(facts: SceneFacts, pack: PackSeen | undefined): string | null {
  if (!pack?.name || !studioNamedWhole(facts, pack.name)) return null;
  const names = new Set(pack.videos.map((p) => basename(p).toLowerCase()).filter((name) => dateNear(facts.date, name, 0)));
  return names.size === 1 ? [...names][0]! : null;
}

/**
 * The only-file-of-the-day case's score (8, and each agreeing number): below a file of the day
 * with the Studio or title in its own name. Its numbers must agree, and a file that says it is an
 * extra is no Scene's but an extra's; a file named by its day alone says nothing either way, so an
 * extra's Scene (`… (Interview Only)`) takes it, for its running time to judge.
 */
function dayAloneScore(facts: SceneFacts, path: string): number | null {
  const agree = numbersAgree(facts, path);
  if (agree < 0) return null;
  if (EXTRA.test(basename(path).replace(/[._]/g, " ")) && !EXTRA.test(facts.title)) return null;
  return 8 + agree;
}

/** A movie's file in a Pack: named whole (`movie.ts`), so as strong as a file of the exact day. */
const MOVIE_SCORE = 8;

/**
 * `packFileScore` for one Scene over many files (a pack holds up to 1,500): a file with none of the
 * title's words, no date within a day and no whole title cannot Match, and is passed over cheaply.
 * With the `pack` (its videos, and its name when known), each file is read without the folder all
 * of them share (`sharedFolder`), and a Pack naming the Scene's Studio also gives the Scene its
 * only file of the Scene's day (`onlyFileOfTheDay`).
 */
export function packMatcher(facts: SceneFacts, pack?: PackSeen): (path: string) => number | null {
  // A film's own file is named as its releases are; a scene of it, by Performer or day, is not it.
  if (facts.movie) return (path) => (movieVerdict(facts, basename(path).replace(/\.[a-z0-9]{2,4}$/i, "")).match ? MOVIE_SCORE : null);
  const onlyOfDay = onlyFileOfTheDay(facts, pack);
  const folder = pack ? sharedFolder(pack.videos) : "";
  const telling = new Set(tellingWords(facts, facts.title));
  const performer = new Set(facts.performers.flatMap(words));
  const whole = words(facts.title).filter((w) => !performer.has(w)).join("");
  const mayHaveCode = !!facts.code?.trim() || titleCode(facts.title) !== null;
  const squashed = squashedTitles(facts);
  // The ways a name writes the Scene's date or a day either side (as `dateNear` reads them).
  const day = sceneDay(facts.date);
  const forms: string[] = [];
  for (let offset = -1; day !== null && offset <= 1; offset++) {
    const d = new Date(day + offset * DAY);
    const [y, m, dd] = [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()].map((n) => String(n).padStart(2, "0"));
    const yy = y!.slice(2);
    forms.push(` ${yy} ${m} ${dd} `, ` ${y} ${m} ${dd} `, ` ${dd} ${m} ${yy} `, ` ${dd} ${m} ${y} `, ` ${yy}${m}${dd} `, ` ${y}${m}${dd} `);
  }
  return (fullPath) => {
    const path = folder !== "" && fullPath.startsWith(folder) ? fullPath.slice(folder.length) : fullPath;
    const own = words(path);
    const text = ` ${own.join(" ")} `;
    const possible =
      mayHaveCode ||
      own.some((w) => telling.has(w)) ||
      (whole.length > 0 && squash(path).includes(whole)) ||
      squashed.some((key) => squash(path).includes(key)) ||
      forms.some((form) => text.includes(form));
    const score = possible ? packFileScore(facts, path) : null;
    if (onlyOfDay === null || basename(path).toLowerCase() !== onlyOfDay) return score;
    const alone = dayAloneScore(facts, path);
    return alone === null ? score : Math.max(alone, score ?? alone);
  };
}

/**
 * Whether the Scene's title names one of its Performers but the file names none of them: a site
 * rip holds the same series for many performers, so `Riley Reid POV Slave Orders 2` must not take
 * `Charlie Valentine Slave Orders v2 4k.mp4` (it did, live 2026-11-22, and that video played). A
 * Performer written whole or squashed (`rileyreid_slaveorders2`) counts. The caller refuses only a
 * file that carries neither the Studio nor a date near the Scene's: a DVD rip named by date and
 * Studio (`2011.11.10.NewSensations.DigitalSin.Angel Face 2`) names no performer and is right.
 */
const FILLER = new Set(["pov", "xxx", "hd", "uhd", "sd", "scene", "vol", "part", "the", "and", "with", "web", "dl", "rip", "mp", "full", "new", "hot"]);

function namesOtherPerformer(facts: SceneFacts, path: string): boolean {
  const titleWords = words(facts.title);
  const title = ` ${titleWords.join(" ")} `;
  const named = facts.performers.some((p) => {
    const w = words(p).join(" ");
    return w.length > 0 && title.includes(` ${w} `);
  });
  if (!named) return false;
  const own = words(basename(path).replace(/\.[a-z0-9]{2,4}$/i, ""));
  const file = ` ${own.join(" ")} `;
  const fileSquashed = squash(basename(path));
  const hasPerformer = facts.performers.some((p) => {
    const w = words(p).join(" ");
    const s = squash(p);
    return (w.length > 0 && file.includes(` ${w} `)) || (s.length >= 6 && fileSquashed.includes(s));
  });
  if (hasPerformer) return false;
  // Someone else's name: two or more plain words straight before where the title starts in the
  // file, none of them the title's, the Studio's or a filler word. A date and a site name
  // (`2015.clips4sale.PrimalFetish.Switching Daddy's Vitamins`) are not a name.
  const performerWords = new Set(facts.performers.flatMap(words));
  const rest = new Set(titleWords.filter((w) => !performerWords.has(w) && w.length >= 3 && w !== "pov"));
  const at = own.findIndex((w) => rest.has(w));
  if (at < 2) return false;
  const studioWords = new Set([facts.studio ?? "", ...(facts.studioAliases ?? [])].flatMap(words));
  let run = 0;
  for (let k = at - 1; k >= 0; k--) {
    const w = own[k]!;
    if (!/^[a-z]{2,}$/.test(w) || titleWords.includes(w) || studioWords.has(w) || FILLER.has(w)) break;
    run++;
  }
  return run >= 2;
}

/**
 * How well a pack file fits the Scene, or null when it is not the Scene's. Higher is better: the
 * exact date (8), a strong title (4) or a rule (f) one (2), the Studio (2), each agreeing number (1).
 */
export function packFileScore(facts: SceneFacts, path: string): number | null {
  if (codeMatches(facts, path, true)) return 16;
  // A title naming its Performer, matched only on the rest of the title in a file named for
  // someone else: refused (`namesOtherPerformer`).
  if (namesOtherPerformer(facts, path) && !studioMatches(facts, path) && !dateNear(facts.date, path, 1)) return null;
  const agree = numbersAgree(facts, path);
  if (agree < 0) return null;
  if (EXTRA.test(facts.title) !== EXTRA.test(basename(path).replace(/[._]/g, " "))) return null;
  const exact = dateNear(facts.date, path, 0);
  const studio = studioMatches(facts, path);
  if (squashedNameMatches(facts, path)) return (exact ? 8 : 0) + 4 + (studio ? 2 : 0) + agree;
  const strong = titleStrong(facts, path, agree);
  const { found, wanted } = titleFound(facts, path);
  const title = strong || (found > 0 && found / wanted >= 0.6) || titleMatches(facts, path);
  const score = (exact ? 8 : 0) + (strong ? 4 : title ? 2 : 0) + (studio ? 2 : 0) + agree;

  if (exact) return studio || title ? score : null;
  const gap = dayGap(facts, path);
  if (gap !== null && gap <= 1 && studio && titleCover(facts, path) > 0) return score;
  if (gap !== null && gap <= 2 && title && found > 0) return score;
  if (!strong) return null;
  if (gap !== null) {
    if (gap <= 7 || (gap <= 31 && studio && titleCover(facts, path) >= 0.8)) return score;
    // A DVD scene and its web release a year apart (`2011.11.10.NewSensations.DigitalSin.Angel
    // Face 2` for StashDB's 2012-11-05 `Riley Reid - Angel Face #2`): the Studio, a strong title
    // and an agreeing volume or scene number (measured 2026-11-21: 5 more Scenes of 798, all right
    // by hand, none in other performers' packs).
    return gap <= DVD_GAP_DAYS && studio && agree > 0 && titleCover(facts, path) >= 0.5 ? score : null;
  }
  const year = yearIn(basename(path));
  const sceneYear = facts.date ? +facts.date.slice(0, 4) : null;
  if (!studio && year !== null && sceneYear !== null && Math.abs(year - sceneYear) > 1) return null;
  // Half the file's own words may be another's: a DVD rip names its distributor
  // (`2011.ElegantAngel.Teach Me 2`). With no year either, the title is all there is, so all of it
  // (live 2026-12-06: two of `Four Naughty Schoolgirls`' three words took `JamieYoung - Sweet And
  // Naughty SchoolGirls`).
  const cover = titleCover(facts, path);
  return studio || (cover >= 0.5 && (year !== null || titleWhole(facts, path))) ? score : null;
}
