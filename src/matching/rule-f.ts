// Rule (f): does a release name belong to this Scene? (docs/research/release-matching.md)
//
// 1. A Performer's full name must appear in the release name.
// 2. If the release name contains a date: within ±2 days of the Scene's date, **and** the
//    Studio (allowing variants such as `Nubiles.net` / `Nubiles`) or the title must match.
// 3. If it contains no date: the title must match (60% of its words longer than 3 letters),
//    ignoring words that are only performer names.
//
// Before those three, a **scene code** settles it: a code with letters and digits, at least 5
// characters, from StashDB's `code` field or the start of the title (`MIDE-709: …`), appearing
// in the release name (`[FHD] MIDE-709 …`).
//
// Measured on 358 labelled release names: rule (f) alone found 88.5% of the right releases and
// none of the wrong ones; with the Studio's other names 89.1%, and with scene codes 89.9%, still
// none wrong. Steps 1–3 were ported line for line from `f_rule` in
// `docs/research/score-release-matching.py`, and the tests hold every number measured there.
// Since then the rule has been changed here and measured on harvests of real search results
// (docs/research/release-matching.md: `matchesRefined` 2026-11-21, here `refinedVerdict`; how a Studio's name is read,
// and compilations, 2026-11-28): measure a change on those fixtures before keeping it.

import { movieVerdict } from "./movie.ts";
import { nameCarriesCode, productCode, titleCode } from "./product-code.ts";

/** What rule (f) needs to know about a Scene. */
export interface SceneFacts {
  title: string;
  studio: string | null;
  /**
   * StashDB's release date: `YYYY-MM-DD`, or a year or month alone (`2000`, `2000-01`). A partial
   * date is near every day inside it but is no exact day (`dateNear`); a missing date is near none.
   */
  date: string | null;
  performers: string[];
  /**
   * Other names the Studio goes by (StashDB aliases, the parent Studio). Each is tried like the
   * Studio itself. Not part of the measured rule; empty keeps the measured behaviour.
   */
  studioAliases?: string[];
  /** StashDB's `code` for the Scene (a product code such as `FSDSS-003`, or a studio's own id). */
  code?: string | null;
  /**
   * The performers in the genders the owner's lists show (the item's `featured` field), usually
   * the women a pack is named after. Pack searches start with these (a Scene often lists its male
   * co-star first: `Stunt Cock, Riley Reid`). Not used by rule (f) itself.
   */
  featured?: string[];
  /** `[StashDB name, name the Scene credits them as]` where the two differ. Searched, not matched on (`performers` has them). */
  creditedAs?: [string, string][];
  /**
   * The performers' StashDB names alone, without the other names `performers` adds for matching
   * (aliases, performing-as names): the names searched (`searchQueries`, `packQueries`). Searching
   * the aliases too found no Scene more over 430 Scenes and took the places of searches that do
   * (docs/research/release-matching.md, "Search ideas from the naming study"). Absent: `performers`.
   * Not used by rule (f) itself.
   */
  credited?: string[];
  /**
   * A movie (Scene type Movie): its releases are named by title, volume and Studio, and read by
   * `movie.ts`, not rule (f). `timed`: its running time is known, so Play tells another film by it.
   */
  movie?: { timed: boolean };
}

/** Lowercase, letters and digits only: `Nubiles.net` → `nubilesnet`. */
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Lowercase words of letters and digits. */
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w !== "");

/**
 * A date written in a release name: `26 11 17`, `2026.11.17`, `26-11-17` (as one word: `compactDays`).
 * Four digits are a year of 19xx or 20xx, as `DATE_DMY` and `DATE_MDY` read them: `8426.12.05` is no date.
 */
const DATE_IN = /\b(\d{2}|(?:19|20)\d{2})[ ._-](0[1-9]|1[0-2])[ ._-](0[1-9]|[12]\d|3[01])\b/;

const pad = (n: number) => String(n).padStart(2, "0");

/** The first year four digits are read as (`dayRead`): StashDB holds vintage Scenes. */
export const FIRST_YEAR = 1900;
/**
 * The first year two digits are read as (`dayRead`). Two digits past next year are read as last
 * century's, but most written so are a date day first (`Rachel.Adjani….28.02.16`, 2016-02-28), so
 * from 1990 only.
 */
export const FIRST_SHORT_YEAR = 1990;

const lastReadYear = () => new Date().getUTCFullYear() + 1;

/**
 * The day (UTC ms) a date in a name stands for, or null when it is no calendar day of the years
 * read: four digits from `FIRST_YEAR`, two from `FIRST_SHORT_YEAR`, both to next year. Four
 * digits that are no year (a performer named `1160`, `8426.12.05`) give no day. Two-digit years
 * are this century's up to next year, else last century's (`98` is 1998).
 */
export function dayRead(yearDigits: string, month: number, day: number): number | null {
  const last = lastReadYear();
  const n = +yearDigits;
  const long = yearDigits.length === 4;
  const y = long ? n : n <= last % 100 ? 2000 + n : 1900 + n;
  if (y < (long ? FIRST_YEAR : FIRST_SHORT_YEAR) || y > last || month < 1 || month > 12) return null;
  const at = Date.UTC(y, month - 1, day);
  return new Date(at).getUTCDate() === day ? at : null;
}

/**
 * The days written as one word of six digits, year first (`GH-250124_4k.mp4`, YYMMDD), or of eight
 * (`20250124`, YYYYMMDD), as UTC ms, as `dayRead` reads them, so a resolution, a bitrate or an id
 * is not a date (`202513`, `000000`). Day or month first is never read: as one word it cannot be
 * told from year first (docs/compact-dates/spec.md).
 */
export function compactDays(release: string): number[] {
  const out: number[] = [];
  for (const w of words(release)) {
    const m = /^(\d{2}|\d{4})(\d{2})(\d{2})$/.exec(w);
    const at = m ? dayRead(m[1]!, +m[2]!, +m[3]!) : null;
    if (at !== null) out.push(at);
  }
  return out;
}

/** The days written in a name, any common order: `2011.09.07`, `21 02 01`, `(18.10.15)`, `26-11-2022`, `GH-250124` (`compactDays`). */
export function datesIn(name: string): number[] {
  const text = words(name).join(" ");
  const out: number[] = compactDays(name);
  // As `dayRead` reads them: `25.04.04.1160` (a performer named 1160) gives no 1160-04-04.
  const day = (year: string, m: string, d: string) => {
    const at = dayRead(year, +m, +d);
    if (at !== null) out.push(at);
  };
  for (const m of text.matchAll(/(?:^| )(\d{4}|\d{2}) (0[1-9]|1[0-2]) (0[1-9]|[12]\d|3[01])(?= |$)/g)) day(m[1]!, m[2]!, m[3]!);
  for (const m of text.matchAll(/(?:^| )(0[1-9]|[12]\d|3[01]) (0[1-9]|1[0-2]) (\d{4})(?= |$)/g)) day(m[3]!, m[2]!, m[1]!);
  return out;
}

/** The ways a release name writes one day, as space-joined words. */
function dateForms(y: number, m: number, d: number): string[] {
  const yy = pad(y % 100);
  // Month first with a four-digit year too (`FakeTaxi 01-23-2014 - E093 Tanya Lixx`, 2026-11-22).
  const forms = [`${yy} ${pad(m)} ${pad(d)}`, `${y} ${pad(m)} ${pad(d)}`, `${pad(d)} ${pad(m)} ${yy}`, `${pad(d)} ${pad(m)} ${y}`, `${pad(m)} ${pad(d)} ${y}`];
  // Year first as one word (`compactDays`), as `dayRead` reads its year.
  if (y >= FIRST_SHORT_YEAR) forms.push(`${yy}${pad(m)}${pad(d)}`);
  if (y >= FIRST_YEAR) forms.push(`${y}${pad(m)}${pad(d)}`);
  return forms;
}

/**
 * The release name carries a date within ±`days` of the Scene's. A Scene StashDB dates by year or
 * month alone (`2000`, `2000-01`) is near any day the name gives inside it, ±`days` (#184), but has
 * no day of its own: with `days` 0, the exact day that lets a caller pass over the title, it is
 * never near (#200).
 */
export function dateNear(sceneDate: string | null, release: string, days = 2): boolean {
  const partial = sceneDate ? /^(\d{4})(?:-(\d{2}))?$/.exec(sceneDate.trim()) : null;
  if (partial) {
    if (days === 0) return false;
    const y = +partial[1]!;
    const from = partial[2] ? Date.UTC(y, +partial[2] - 1, 1) : Date.UTC(y, 0, 1);
    const to = (partial[2] ? Date.UTC(y, +partial[2], 1) : Date.UTC(y + 1, 0, 1)) - 86_400_000;
    return datesIn(release).some((at) => at >= from - days * 86_400_000 && at <= to + days * 86_400_000);
  }
  const m = sceneDate ? /^(\d{4})-(\d{2})-(\d{2})/.exec(sceneDate) : null;
  if (!m) return false;
  const base = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!);
  // Whole words only: `2012 09 11` must not read as `12 09 11` (11 September 2012, not 12 Sept 2011).
  const text = ` ${words(release).join(" ")} `;
  for (let offset = -days; offset <= days; offset++) {
    const day = new Date(base + offset * 86_400_000);
    if (dateForms(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate()).some((form) => text.includes(` ${form} `))) {
      return true;
    }
  }
  return false;
}

/** The shortest Studio name trusted without its tail (`Wow (Network)` is not). */
const MIN_BARE_STUDIO = 4;

/** `name` with `cut` taken off, when at least `MIN_BARE_STUDIO` letters are left. */
const without = (name: string, cut: RegExp): string => {
  const shorter = name.replace(cut, "");
  return squash(shorter).length >= MIN_BARE_STUDIO ? shorter : name;
};

/**
 * A Studio name without the tails StashDB gives it and release names leave out:
 *
 * - a bracketed tail (`Adult Time (Network)`, `Insex (1997-2005)`: cut to ten letters with the
 *   tail they were `adulttimen` and `insex19972`, which no release name holds);
 * - what follows a colon (`Manyvids: Sweetie Fox`, a platform and its creator; `Mission:
 *   Asspossible`). Measured as a ManyVids rule on the labelled names and made a rule for any name
 *   on 2026-11-28: StashDB now files creators as Studios under the platform, which the parent
 *   alias matches, and its five colon Studios read the same or shorter.
 *
 * Each only while at least `MIN_BARE_STUDIO` letters are left.
 */
const withoutTail = (name: string): string => without(without(name, /\s*\([^()]*\)\s*$/), /:.*$/);

/**
 * The name a Studio's releases are led by: without its tail, and without a trailing
 * `Compilations` (`DFXtra Compilations` releases as `DFXtraOriginals…Compilation`, `Kink
 * Compilations` as `Kink…`).
 */
const releasedAs = (name: string): string => without(withoutTail(name), /\s*-?\s*\bcompilations\s*$/i);

/** One Studio name, loosely: as its releases are led (`releasedAs`), trailing `net`/`com`/`x` dropped, first 10 letters. */
function studioKey(name: string): string {
  const s = squash(releasedAs(name)).replace(/(net|com|x)$/, "");
  return s.slice(0, Math.min(s.length, 10));
}

/** The Scene's Studio and its other names (aliases, parent, sisters), the empty left out. */
const studioNames = (scene: SceneFacts): string[] => [scene.studio, ...(scene.studioAliases ?? [])].filter((n): n is string => !!n);

export function studioMatches(scene: SceneFacts, release: string): boolean {
  const text = squash(release);
  return studioNames(scene).some((name) => {
    const key = studioKey(name);
    return key !== "" && text.includes(key);
  });
}

/**
 * The ways a name may write one Studio name whole, squashed: as its releases are led
 * (`releasedAs`), with and without a trailing `net`/`com`, or an `x` that is a word of its own
 * (`Woodman Casting X` as `WoodmanCasting`; `HardX` is not `Hard`); a `+` written out
 * (`PORN+` as `PornPlus`); its leading whole words when they are as long as `studioKey`'s ten
 * letters (`David Nudes World` as `David-Nudes`); and its leading words with the rest's first
 * letters (`Karups Hometown Amateurs` as `KarupsHA`). None when the name is all a tail
 * (`思春期.com`).
 */
function wholeForms(name: string): string[] {
  const led = releasedAs(name);
  const s = squash(led);
  const parts = words(led);
  const cut = parts.at(-1) === "x" ? s.slice(0, -1) : s.replace(/(net|com)$/, "");
  if (cut === "") return [];
  const out = new Set([s, cut]);
  if (led.includes("+")) out.add(squash(led.replace(/\+/g, " plus ")));
  for (let k = 1; k < parts.length; k++) {
    const lead = parts.slice(0, k).join("");
    if (lead.length >= 10) out.add(lead);
    const rest = parts.slice(k);
    if (lead.length >= 4 && rest.length >= 2) out.add(lead + rest.map((w) => w[0]).join(""));
  }
  return [...out];
}

/**
 * Whether a Pack's name carries the Scene's Studio whole: one of its names (`wholeForms`) in the
 * name's letters and digits, with no letter just before it, and none just after it but a run-on
 * `com`/`net` (`YoungPorn.Net`, `BlackedCom`); a form shorter than `MIN_BARE_STUDIO` with no digit
 * either side either (`S1.Pack`, not the `S` of `S01`); and never just after an apostrophe. Containment (`studioMatches`) would read a
 * Pack of `BlackedRaw` as Blacked's and one of `GloryholeSwallow` as Dogfart's `GloryHole`. Measured
 * on live's 287 Pack names against its 10,737 Studios on 2026-12-01: every Pack a Studio search
 * found still carries its Studio.
 */
export function studioNamedWhole(scene: SceneFacts, name: string): boolean {
  const lower = name.toLowerCase();
  // The name's letters and digits run together, and where each of them stands in the name.
  const origin: number[] = [];
  let text = "";
  for (let i = 0; i < lower.length; i++) {
    if (/[a-z0-9]/.test(lower[i]!)) {
      origin.push(i);
      text += lower[i];
    }
  }
  const isLetter = (i: number) => /[a-z]/.test(lower[i] ?? "");
  const isLetterOrDigit = (i: number) => /[a-z0-9]/.test(lower[i] ?? "");
  return studioNames(scene).some((studio) =>
    wholeForms(studio).some((form) => {
      const joined = form.length >= MIN_BARE_STUDIO ? isLetter : isLetterOrDigit;
      // Whether the run of `length` letters from `from` ends where a word of the name ends.
      const endsWhole = (from: number, length: number) => !joined(origin[from + length - 1]! + 1);
      for (let i = text.indexOf(form); i >= 0; i = text.indexOf(form, i + 1)) {
        // After an apostrophe is a word's tail (the `s` of `Woodman's`); before one, the Studio's own (`Studio's`).
        if (joined(origin[i]! - 1) || /['’]/.test(lower[origin[i]! - 1] ?? "")) continue;
        const tail = /^(?:com|net)/.exec(text.slice(i + form.length))?.[0] ?? "";
        if (endsWhole(i, form.length) || (tail !== "" && endsWhole(i, form.length + tail.length))) return true;
      }
      return false;
    }),
  );
}

/** A Performer's full name appears, every word of it. */
export function performerMatches(scene: SceneFacts, release: string): boolean {
  const present = new Set(words(release));
  return scene.performers.some((name) => {
    const parts = words(name);
    return parts.length > 0 && parts.every((w) => present.has(w));
  });
}

/** 60% of the title's words longer than 3 letters, not counting performer names, appear. */
export function titleMatches(scene: SceneFacts, release: string): boolean {
  const performerWords = new Set(scene.performers.flatMap(words));
  const wanted = words(scene.title).filter((w) => w.length > 3 && !performerWords.has(w));
  if (wanted.length === 0) return false;
  const present = new Set(words(release));
  const found = wanted.filter((w) => present.has(w)).length;
  return found / wanted.length >= 0.6;
}

/** The shortest code trusted as an identity, and only with both letters and digits. */
export const MIN_CODE_LENGTH = 5;

function trustedCode(code: string | null | undefined): string[] | null {
  if (!code) return null;
  const joined = squash(code);
  if (joined.length < MIN_CODE_LENGTH || !/[a-z]/.test(joined) || !/\d/.test(joined)) return null;
  return words(code);
}

/**
 * The Scene's code appears in the release name as consecutive words (`MIDE-709`, `mide 709`) or
 * as one (`MIDE709`); a product code padded with any zeros, never a part of it or the whole of a
 * part (`product-code.ts`); a Pack's `file` numbered as a part is the whole's too. Studios' own numeric ids (`259039`) and slugs never qualify: release names
 * don't carry them, and a bare number is not an identity.
 */
export function codeMatches(scene: SceneFacts, release: string, file = false): boolean {
  const present = words(release);
  // StashDB's code, and a code-shaped start of the title (`MIDE-709: …`, `product-code.ts`).
  // ThePornDB's title says its code again, its number maybe split (`productCode`): the code is enough.
  const candidates = [scene.code, scene.code && productCode(null, scene.title) === scene.code ? null : titleCode(scene.title)];
  const aiNamed = scene.performers.some((n) => words(n).includes("ai"));
  return candidates.some((code) => {
    const parts = trustedCode(code);
    if (!parts || parts.length === 0) return false;
    const carried = nameCarriesCode(code!, release, { file, aiNamed });
    if (carried !== null) return carried;
    if (present.includes(parts.join(""))) return true;
    for (let i = 0; i + parts.length <= present.length; i++) {
      if (parts.every((w, j) => present[i + j] === w)) return true;
    }
    return false;
  });
}

/**
 * Why the Match rule refused a Release: the first step that refused it. Short words, for the
 * Scene's miss note and the Play's log line.
 */
export type Why = "pack" | "extra" | "image set" | "no performer" | "date off" | "no studio or title" | "title" | "part of a movie";

/** Results the Match rule refused, counted by `Why` (a Scene's miss note, a search's state). */
export type WhyCounts = Partial<Record<Why, number>>;

/** The Match rule's answer: a match, or the step that refused the Release. */
export type Verdict = { match: true } | { match: false; why: Why };

const MATCH: Verdict = { match: true };
const refused = (why: Why): Verdict => ({ match: false, why });

/**
 * The Match rule with its reason: never an image set; a movie by its own rule (`movie.ts`); else the scene-code shortcut, then rule (f)
 * as refined on 2026-11-21 (`refinedVerdict`; docs/research/release-matching.md, "Many more names").
 */
export function releaseVerdict(scene: SceneFacts, release: string): Verdict {
  if (isImageSet(release)) return refused("image set");
  if (scene.movie) return movieVerdict(scene, release);
  if (codeMatches(scene, release)) return MATCH;
  return refinedVerdict(scene, release);
}

/** What callers use: `releaseVerdict`'s yes or no. */
export function releaseMatchesScene(scene: SceneFacts, release: string): boolean {
  return releaseVerdict(scene, release).match;
}

/**
 * Rule (f)'s three steps alone, as measured before scene codes (kept for the tests' baselines): a
 * date written as one word (`compactDays`, 2026-12-01) does not make a name dated here, so the
 * baselines stay as measured.
 */
export function ruleF(scene: SceneFacts, release: string): boolean {
  if (!performerMatches(scene, release)) return false;
  if (DATE_IN.test(release)) {
    return dateNear(scene.date, release) && (studioMatches(scene, release) || titleMatches(scene, release));
  }
  return titleMatches(scene, release);
}

// ---- Refinements measured 2026-11-21 (docs/research/release-matching.md, "Many more names") ----
//
// Measured on 13,410 release names that 430 StashDB Scenes' searches returned (NZBGeek and TPB),
// with Riley Reid's 798 Scenes as decoys, and on the 358 labelled names. Rule (f) as it stood
// matched 33 of those names to two or more of her Scenes (pack names, `Part 1`, one-word titles such
// as `Solo` or `Live`, words of the tech tail such as `iPT.Team`); with the guards below 4 are left
// (each two StashDB Scenes of one shoot on one day). The additions find 6 more of the 430 Scenes
// and 2 more of the 358 names, still with none wrong.

/** Day first with a four-digit year: `[27.02.2018]`, `(15.06.2018)`. `dateNear` already reads it. */
const DATE_DMY = /\b(0[1-9]|[12]\d|3[01])[ ._-](0[1-9]|1[0-2])[ ._-]((?:19|20)\d{2})\b/;
/**
 * Month first with a four-digit year, as American sites write it: `FakeTaxi 01-23-2014 - E093 Tanya
 * Lixx` (seen 2026-11-22 in a random sample of 100 Scenes; read as no date before, so the release
 * needed the title). `dateNear` reads it too.
 */
const DATE_MDY = /\b(0[1-9]|1[0-2])[ ._-](0[1-9]|[12]\d|3[01])[ ._-]((?:19|20)\d{2})\b/;
/** A group's upload date in front of `WEBDL` (`27.02.2025 WEBDL Yurievij …`) is not the Scene's. */
const UPLOAD_DATE = /^\s*\d{2}[.]\d{2}[.]\d{4}\s+(?=WEBDL\b)/i;
/** A release holding many Scenes is never one Scene's release. */
const PACK_WORD = /\b(?:mega\s*packs?|packs?|site\s*rips?)\b/i;
/**
 * A Scene's photos posted under its own name (`…XXX.IMAGESET-FuGLi`), never a video: set-words
 * only, whole or split (`IMG_SET`, `Photo.Sets`). Bare `photos` or `image` are real titles' words.
 */
const IMAGE_SET_WORD = /(?:^|[^a-z0-9])(?:image|img|pic|photo)[ ._-]*sets?(?:[^a-z0-9]|$)/i;
/** A release name that says it is an image set: never a Scene, never a Pack of Scenes. */
export const isImageSet = (release: string): boolean => IMAGE_SET_WORD.test(release);
/** An extra of a Scene, never the Scene itself, and the other way round. */
const EXTRA_WORD = /\b(?:bts|behind the scenes|featurettes?|interviews?)\b/i;
/** Whether a title or a release name says it is an extra. */
export const isExtra = (name: string): boolean => EXTRA_WORD.test(name.replace(/[._-]/g, " "));
/** Where a release name's tech tail starts: `XXX`, a resolution, a codec, a container. */
const TECH_TAIL = /(?:^|[ ._[(-])(?:xxx|(?:2160|1080|720|480|360)p|xvid|4k|webrip|mp4|hevc|x26[45])(?:[ ._\])-]|$)/i;
/** Title words that say what kind of video it is, not which: alone they identify nothing. */
const FORMAT_WORDS = new Set([
  "part", "scene", "solo", "live", "this", "that", "with", "from", "your", "have", "video", "videos", "episode", "volume", "pack",
  "megapack", "siterip", "compilation", "collection", "complete", "onlyfans", "interview",
]);
/** Words too common in titles to tell Scenes apart (with `FORMAT_WORDS`): not counted in a strong title. */
const COMMON_WORDS = new Set([
  "the", "and", "for", "her", "his", "you", "she", "him", "are", "was", "into", "featuring", "vol", "xxx", "parody", "com", "net",
  "big", "black", "cock", "cocks", "dick", "fuck", "fucked", "fucking", "fucks", "anal", "teen", "teens", "girl", "girls", "hot", "sex",
  "pussy", "first", "time", "threesome", "ass", "cum", "blowjob", "loves", "gets", "step", "wants", "sexy", "new", "lesbian",
  "masturbation", "hardcore", "action", "toys", "amateur", "casting", "behind", "scenes", "bts", "show", "pov",
]);
/** Release-name words that are tags, not title. */
const TAG_WORDS = new Set(["xxx", "mp4", "hevc", "x264", "x265", "web", "webdl", "webrip", "internal", "repack", "and"]);

/** The release name before its tech tail (leading `[group]` tags kept). */
export function beforeTechTail(release: string): string {
  const lead = /^(?:\s*\[[^\]]*\])*/.exec(release)![0].length;
  const m = TECH_TAIL.exec(release.slice(lead));
  return m ? release.slice(0, lead + m.index) : release;
}

/** The release names a date in an order rule (f) reads, day-first with a four-digit year and one word (`compactDays`) included. */
export function hasDate(release: string): boolean {
  return DATE_IN.test(release) || DATE_DMY.test(release) || DATE_MDY.test(release) || compactDays(release).length > 0;
}

/** Small numbers standing alone (volume, part, scene), dates and tech tags aside. */
function numbersIn(text: string): number[] {
  const plain = text
    // An episode number is a number (`BukkakeFest.E02` for `Bukkake 2`, 2026-11-22).
    .replace(/\b(?:e|ep)(\d{1,3})\b/gi, " $1 ")
    .replace(/(\d)\.(\d)/g, "$1 $2")
    .replace(/\b(?:\d{2}|\d{4})[ ._-]\d{2}[ ._-]\d{2,4}\b/g, " ")
    .replace(/\b(?:2160|1080|720|480|360)p\b|\bx26[45]\b|\bh26[45]\b|\bmp4\b|\bvr180\b/gi, " ");
  return words(plain).filter((w) => /^\d{1,3}$/.test(w)).map(Number);
}

/** The title's numbers (`#04`, `Part 3`, `2.3`) are among the release's, when the release has any. */
export function numbersAgree(scene: SceneFacts, release: string): boolean {
  // A DVD's release names the film and its volume, rarely the scene: `Scene 2` counts only when
  // the release names a scene too.
  const sceneWord = /\b(?:scene|sc)[ ._#-]*\d/i;
  const title = sceneWord.test(release) ? scene.title : scene.title.replace(/\b(?:scene|sc)[ ._#-]*\d{1,2}\b/gi, " ");
  const wanted = numbersIn(title);
  const present = numbersIn(release);
  return wanted.length === 0 || present.length === 0 || wanted.every((n) => present.includes(n));
}

/** The title's telling words: 3+ letters, not common, not a number, not a performer's name. */
function tellingTitleWords(scene: SceneFacts): string[] {
  const performer = new Set(scene.performers.flatMap(words));
  return [...new Set(words(scene.title))].filter(
    (w) => w.length >= 3 && !/^\d/.test(w) && !COMMON_WORDS.has(w) && !FORMAT_WORDS.has(w) && !performer.has(w),
  );
}

/** A strong title: two telling words or more, three quarters of them, and the numbers agree. */
export function titleStrongly(scene: SceneFacts, release: string): boolean {
  const wanted = tellingTitleWords(scene);
  if (wanted.length < 2) return false;
  const present = new Set(words(beforeTechTail(release)));
  const found = wanted.filter((w) => present.has(w)).length;
  return found >= 2 && found / wanted.length >= 0.75 && numbersAgree(scene, release);
}

/**
 * Rule (f)'s title test for a release with no date, guarded: read before the tech tail (`iPT.Team`
 * is not the title `Team Riley Reid`); a format word alone (`Solo`, `Live`, `Part`) is no title;
 * with one title word found, most of the release's own words must be the title's (`A Perfect
 * Morning With Riley` is not `Perfect Mix!`); and the numbers agree (`Video Diary 5` is not `2.3`).
 */
export function undatedTitleMatches(scene: SceneFacts, release: string): boolean {
  const text = beforeTechTail(release);
  if (!titleMatches(scene, text) || !numbersAgree(scene, release)) return false;
  const performer = new Set(scene.performers.flatMap(words));
  const present = new Set(words(text));
  const found = new Set(words(scene.title).filter((w) => w.length > 3 && !performer.has(w) && present.has(w) && !FORMAT_WORDS.has(w)));
  if (found.size === 0) return false;
  if (found.size >= 2) return true;
  const title = new Set(words(scene.title));
  const own = words(text.replace(/\[[^\]]*\]|\([^)]*\)/g, " ")).filter(
    (w) => w.length >= 3 && !/^(?:e|ep)?\d+$/.test(w) && !performer.has(w) && !TAG_WORDS.has(w) && !studioMatches(scene, w),
  );
  return own.length === 0 || own.filter((w) => title.has(w)).length / own.length > 0.5;
}

/** A release name's words that are not its date, the Scene's performers or Studio, or the tech tail. */
function ownWords(scene: SceneFacts, release: string): string[] {
  const performer = new Set(scene.performers.flatMap(words));
  return words(beforeTechTail(release)).filter(
    (w) => w.length >= 3 && !/^\d+$/.test(w) && !performer.has(w) && !TAG_WORDS.has(w) && !studioMatches(scene, w),
  );
}

/**
 * The release has a title of its own that is not the Scene's: two or more words after the date,
 * performers and Studio, before the tech tail, none of them the title's
 * (`MetArtX.20.02.25.Elin.Flame.Study.Break.2` is not `Meet A New Day` of the 23rd).
 */
export function ownOtherTitle(scene: SceneFacts, release: string): boolean {
  const title = new Set(words(scene.title));
  const own = ownWords(scene, release);
  // A title written without its dots (`G.F.E.P.O.V.` as `Gfe.Pov`) is the title.
  const whole = squash(scene.title);
  return own.length >= 2 && !own.some((w) => title.has(w)) && !(whole.length >= 5 && squash(release).includes(whole));
}

/**
 * The share of the Scene's title a release name has: of the title's words (not its performers',
 * a tag, a bare number or one under three letters; not those in `besides`), the part found before
 * the name's tech tail. Null when the title has no such word.
 */
function titleShare(scene: SceneFacts, release: string, besides?: ReadonlySet<string>): number | null {
  const performer = new Set(scene.performers.flatMap(words));
  const wanted = [...new Set(words(scene.title))].filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !performer.has(w) && !TAG_WORDS.has(w) && !besides?.has(w));
  if (wanted.length === 0) return null;
  const present = new Set(words(beforeTechTail(release)));
  return wanted.filter((w) => present.has(w)).length / wanted.length;
}

/** The release's own words that the Scene's title does not have. */
function wordsBesideTitle(scene: SceneFacts, release: string): string[] {
  const title = new Set(words(scene.title));
  return ownWords(scene, release).filter((w) => !title.has(w));
}

/**
 * A dated release that may be another Scene's of the same day: it lacks part of the Scene's title,
 * has two or more words the title does not, and the Scene's code does not name it. Such a release
 * still Matches (StashDB words titles its own way); this only says the day's Scenes are worth
 * asking for (`namesAnother`).
 */
export function mayBeAnothers(scene: SceneFacts, raw: string): boolean {
  const release = raw.replace(UPLOAD_DATE, "");
  return hasDate(release) && !codeMatches(scene, release) && (titleShare(scene, release) ?? 0) < 1 && wordsBesideTitle(scene, release).length >= 2;
}

/** The release name has every word of the Scene's title (`titleShare`). */
export function carriesWholeTitle(scene: SceneFacts, raw: string): boolean {
  return titleShare(scene, raw.replace(UPLOAD_DATE, "")) === 1;
}

/** How much of the words only the other Scene's title has a release must carry to be that Scene's. */
const OTHER_TITLE_SHARE = 0.6;

/**
 * The release is another Scene's of the same day. `others` are the day's other Scenes with the
 * performer. The two titles are compared on the words each has and the other lacks, so a series
 * name they share (`Beautifully Flexible - Unique Spreads`, `Beautifully Flexible - More Please`)
 * decides nothing: the release is the other's when it Matches it, carries `OTHER_TITLE_SHARE` of
 * the words only the other's title has, and none of the words only this Scene's has. One word in
 * common with a longer title is not enough (`First.Anal` is not `Anal Creampie Threesome`), and a
 * release that carries neither title stays this Scene's.
 *
 * Where the day's Scenes are known, this judges one release on its own (the recent-release feed,
 * a Local file's name, a search that found only the other Scenes' releases), which
 * `withoutOtherScenes` cannot.
 */
export function namesAnother(scene: SceneFacts, others: SceneFacts[], raw: string): boolean {
  const release = raw.replace(UPLOAD_DATE, "");
  if (!hasDate(release) || codeMatches(scene, release)) return false;
  const mine = new Set(words(scene.title));
  return others.some((o) => {
    const theirs = titleShare(o, release, mine);
    if (theirs === null || theirs < OTHER_TITLE_SHARE) return false;
    return !titleShare(scene, release, new Set(words(o.title))) && releaseMatchesScene(o, raw);
  });
}

/**
 * Of the Scenes a name Matches, those it is not another's of (`namesAnother`, each judged against
 * the rest): the day's Scenes narrowed to the one the name carries the title of.
 */
export function scenesItNames<T>(matching: T[], factsOf: (scene: T) => SceneFacts, raw: string): T[] {
  const facts = matching.map(factsOf);
  return matching.filter((_, i) => !namesAnother(facts[i]!, facts.filter((_o, j) => j !== i), raw));
}

/**
 * A search's matching releases without another Scene's of the same day. A Studio's release of the
 * Scene's day with the Scene's performer Matches whatever its title, since release titles often
 * differ from StashDB's. But a Studio can put out several Scenes with one performer in a day (FTV
 * Girls, 2025-09-20: `Unique Spreads`, `More Please`, `White Princess`), and each of them Matches
 * all their releases. So the releases are read together: those with the largest share of the
 * Scene's title are the Scene's own, and a dated release with a smaller share is another Scene's,
 * and left out, when it has two or more words that neither the title nor the Scene's own releases
 * have. Words they share (a performer StashDB does not credit, a tag) do not count, so the same
 * release named without its title stays. Nothing is left out when no release carries any of the
 * title, nor a release the Scene's code names, nor an undated name (a pack's).
 *
 * It needs every release of the search before it: one read alone may be dropped that a later one
 * would have kept.
 */
export function withoutOtherScenes<T extends { title?: string }>(scene: SceneFacts, releases: T[]): T[] {
  const name = (r: T) => (r.title ?? "").replace(UPLOAD_DATE, "");
  const share = releases.map((r) => titleShare(scene, name(r)) ?? 0);
  const most = Math.max(0, ...share);
  if (most === 0) return releases;
  const own = new Set(releases.filter((_, i) => share[i] === most).flatMap((r) => words(name(r))));
  return releases.filter((r, i) => {
    if (share[i] === most || !hasDate(name(r)) || codeMatches(scene, name(r))) return true;
    return wordsBesideTitle(scene, name(r)).filter((w) => !own.has(w)).length < 2;
  });
}

/** A name cut off at TPB's 64 characters that ends in the start of the title (`… Erin Stone (Blow Out`). */
export function endsInTitleStart(scene: SceneFacts, release: string): boolean {
  const name = release.trim();
  if (name.length < 58 || name.length > 64) return false;
  const have = words(name);
  const title = words(scene.title);
  const performer = new Set(scene.performers.flatMap(words));
  for (let k = Math.min(title.length, have.length); k >= 1; k--) {
    const tail = have.slice(have.length - k);
    if (tail.every((w, i) => (i === k - 1 ? title[i]!.startsWith(w) : title[i] === w))) {
      return title.slice(0, k - 1).some((w) => w.length > 3 && !COMMON_WORDS.has(w) && !performer.has(w));
    }
  }
  return false;
}

/** A release led by a Studio's word and a year-first date: `TeamSkeetSelects.24.02.28.Compilation.XXX.1080p`. */
const STUDIO_DAY = /^[^a-z0-9]*([a-z0-9]+)[ ._-]+(\d{2}|\d{4})[ ._-](\d{2})[ ._-](\d{2})(?![0-9])(.*)$/i;
/** A Studio that posts nothing but compilations (`… Compilations`, `… Selects`). */
const COMPILATION_STUDIO = /\b(?:compilations?|selects)\s*$/i;
/** Words that say a Scene, or a release, is a compilation. */
const COMPILATION_TITLE = /\b(?:compilations?|best of)\b/i;

/**
 * Whether a release's leading word is this Studio's: its whole name as its releases are led
 * (`releasedAs`), alone or followed by another capitalised word (`DFXtraOriginals` for `DFXtra
 * Compilations`). Not the ten-letter key anywhere in the word: `TeamSkeetStepSiblings` is not
 * `TeamSkeet Selects`, nor `KinkyBites` `Kink Compilations`.
 */
function leadsWith(lead: string, studio: string): boolean {
  const name = squash(releasedAs(studio));
  if (name === "" || !lead.toLowerCase().startsWith(name)) return false;
  return lead.length === name.length || /[A-Z0-9]/.test(lead[name.length]!);
}

/**
 * A compilation names no performer, and often no title either (2026-11-28,
 * docs/research/release-matching.md: 12 of 28 `TeamSkeet Selects` and `MYLF Selects` Scenes were
 * found and refused for it). The Scene must be a compilation, by its Studio or its title; the
 * Scene's own Studio must lead the name (`leadsWith`; not its parent Studio's: every Scene under
 * it that day would qualify); and the day must be the Scene's exactly, read year first
 * (`MylfSelects.22.06.21`, 21 June 2022, read day-first is 22 June 2021, another compilation's
 * day: the one wrong match measured). Then one of:
 *
 * - the name says `Compilation` and nothing more (`DFXtraOriginals.25.07.24.Compilation.XXX`);
 * - the Studio posts nothing but compilations and the name is led by its whole name, whatever the
 *   title (`TeamSkeetSelects.21.07.25.Sapphic.MILFs` for `Sapphic Mylfs`): such a Studio posted
 *   one a day on all 97 of its days seen;
 * - the name's own words (before its tech tail) say it is a compilation and hold the title, tag
 *   words and all (`VRBangers.21.08.04.The.Best.Anal.Compilation`,
 *   `AussieFellatioQueens.22.01.02.Facial.Compilation.2021`): a Studio with other Scenes that day.
 */
function compilationMatches(scene: SceneFacts, release: string): boolean {
  const m = STUDIO_DAY.exec(release);
  if (!m || !scene.studio || !scene.date) return false;
  const [, lead, year, month, day, rest] = m as unknown as [string, string, string, string, string, string];
  const onlyCompilations = COMPILATION_STUDIO.test(withoutTail(scene.studio));
  if (!onlyCompilations && !COMPILATION_TITLE.test(scene.title)) return false;
  if (!leadsWith(lead, scene.studio)) return false;
  // `24` is the Scene's own century's 24: a two-digit year is compared as two digits.
  if (scene.date.slice(year.length === 2 ? 2 : 0, 10) !== `${year}-${month}-${day}`) return false;
  const tail = TECH_TAIL.exec(rest);
  const ownWords = (tail ? rest.slice(0, tail.index) : rest).replace(/[._-]+/g, " ");
  if (/^\s*compilation\s*$/i.test(ownWords)) return true;
  if (onlyCompilations && squash(lead) === squash(withoutTail(scene.studio))) return true;
  return COMPILATION_TITLE.test(ownWords) && titleMatches(scene, ownWords);
}

/**
 * Rule (f) refined (2026-11-21), with the step that refused. Never a pack, never an extra (BTS,
 * interview) for the Scene nor the Scene for its extra. Then rule (f)'s steps, a day-first date counting as a date and the
 * undated title test guarded (`undatedTitleMatches`); and four ways without them:
 *
 * - a compilation, which names no performer (`compilationMatches`, 2026-11-28);
 * - the Studio, a date within a day and a strong title, no performer needed
 *   (`MoneyTalks.13.05.07.Andreana.Back.Seat.Grinders` for a Scene crediting Esmi Lee;
 *   `WankItNow 22 07 15 Belle Ohara Sister Model` for Belle O'Hara);
 * - a performer, the Studio and a strong title, at any date (a Scene StashDB dates otherwise:
 *   `SapphicErotica.13.10.22.Yenny.And.Iwia.Intense.Oralists` for 2013-05-07);
 * - a performer and the Studio in a name cut off inside the title
 *   (`[RealSlutParty] Jennifer Lynn, Sasha Hall, Erin Stone (Blow Out`).
 */
function refinedVerdict(scene: SceneFacts, raw: string): Verdict {
  if (PACK_WORD.test(raw)) return refused("pack");
  const release = raw.replace(UPLOAD_DATE, "");
  if (isExtra(scene.title) !== isExtra(release)) return refused("extra");
  if (compilationMatches(scene, release)) return MATCH;
  const dated = hasDate(release);
  const performer = performerMatches(scene, release);
  const studio = studioMatches(scene, release);
  const dateIsNear = dated && dateNear(scene.date, release);
  if (performer) {
    const f = dated
      ? dateIsNear && (titleMatches(scene, release) || (studio && (dateNear(scene.date, release, 0) || !ownOtherTitle(scene, release))))
      : undatedTitleMatches(scene, release);
    if (f) return MATCH;
  }
  if (dated && studio && titleStrongly(scene, release) && (dateNear(scene.date, release, 1) || (performer && scene.date !== null))) return MATCH;
  if (!dated && performer && studio && endsInTitleStart(scene, release)) return MATCH;
  // None of the ways in: the main path's step that refused it. A Scene with no date has no date
  // to be near, so a dated name is `date off` for it.
  if (!performer) return refused("no performer");
  if (!dated) return refused("title");
  if (!dateIsNear) return refused("date off");
  // The Studio named, the date not exact, the name's own other title (`ownOtherTitle`).
  return refused(studio ? "title" : "no studio or title");
}
