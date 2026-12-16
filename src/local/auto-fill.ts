// Auto fill (spec: "Local Scenes"; grilling decisions 8 and 19): a new Local Scene's Studio,
// Performers and date, read from its file name and its folder names. Only Catalogue records are
// proposed: a name counts only when StashDB has a Studio or Performer of exactly that name or
// alias, and a name it does not know is never made up. What is filled is Guessed (`details.ts`).
//
// **The file name** is read as a release name is: its first year-first date (`dateIn`) is the
// date; a Studio is looked for only before the date (where release names put it, so a title word
// is never taken for one), Performers anywhere, up to the tech tail (`XXX`, `1080p`). With no
// date, both are looked for anywhere. **Each folder name**, nearest first, is read whole: a folder
// named after a Studio or a Performer fills that detail, and a date in it fills the date when the
// file name had none. The file name wins: the first Studio and date found are kept, and every
// Performer found is added once.
//
// **Names by longest match**, as a search is read (`understand.ts`): runs of up to four words are
// looked up in one StashDB request (`phrases`). A run of several words is a Performer (by name or
// alias) before a Studio; a single word is a Studio before a Performer, and a Performer only by her
// own name, never an alias ("Riley" is an alias of many). Squashed names read too: `BrazzersExxtra`
// is Brazzers Exxtra. In a file name a one-word Performer counts only first after the date or after
// a joining word that follows another Performer (`Kira.Noir.And.Lexi`); anywhere else it is a title
// word ("Party" in `Alex.Adams.Party.Girls`, live trial 2026-11-27).

import type { StashDB } from "../stashdb/client.ts";
import { fold, type NamedCandidate, type Phrase, type PhraseAnswer } from "../stash/understand.ts";
import { isTagWord } from "../playback/feed.ts";
import { dateIn, nameOf } from "./identify.ts";
import { studiosNamedBy } from "../matching/studio-word.ts";

/** A Catalogue record a detail names: StashDB's id and name. */
export interface Named {
  id: string;
  name: string;
}

export interface Filled {
  /** `YYYY-MM-DD`. */
  date?: string;
  studio?: Named;
  performers: Named[];
}

/** How long StashDB may take to answer a file's names (a job, not a search: no one waits). */
const LOOKUP_TIMEOUT_MS = 10_000;
/** Words of one name looked at, at most. */
const MAX_WORDS = 12;
/** The longest run of words read as one name. */
const MAX_RUN = 4;
/** Words that join names and are never one ("Nomi Carter and Kira Noir"). */
const JOINERS = new Set(["and", "with", "feat", "ft", "featuring", "vs", "x", "the", "a", "an", "of", "in", "on", "by"]);

/** A name with its spaces taken out, so `BrazzersExxtra` and `Brazzers Exxtra` compare. */
const squash = (s: string) => fold(s).replace(/ /g, "");

/** The words of a name part, up to the tech tail. */
function wordsOf(text: string): string[] {
  const out: string[] = [];
  for (const w of text.split(/[\s._,&+()[\]-]+/)) {
    if (!w) continue;
    if (isTagWord(w)) break;
    out.push(w);
  }
  return out.slice(0, MAX_WORDS);
}

/** `BrazzersExxtra` as `Brazzers Exxtra`; null when the word has no inner capital. */
const camelSplit = (w: string) => {
  const split = w.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2");
  return split !== w ? split : null;
};

interface Run {
  /** Where it starts and how many words it takes. */
  at: number;
  n: number;
  /** The text asked of StashDB. */
  text: string;
  /** Several words (or one squashed word of several): aliases count, and a Performer comes first. */
  several: boolean;
}

/** The runs of one part's words, longest first at each place. */
function runsOf(words: string[]): Run[][] {
  return words.map((_, at) => {
    const out: Run[] = [];
    for (let n = Math.min(MAX_RUN, words.length - at); n >= 1; n--) {
      const run = words.slice(at, at + n);
      const first = fold(run[0]!);
      const last = fold(run[n - 1]!);
      if (first === "" || last === "" || JOINERS.has(first) || JOINERS.has(last) || /^\d+$/.test(first)) continue;
      if (n === 1) {
        const split = camelSplit(run[0]!);
        if (split) out.push({ at, n, text: split, several: true });
      }
      out.push({ at, n, text: run.join(" "), several: n > 1 });
    }
    return out;
  });
}

const live = (c: NamedCandidate): c is NamedCandidate & { id: string } => !c.deleted && typeof c.id === "string";

/** The candidate named exactly this (by its own name, or by an alias when allowed). */
function exact(list: NamedCandidate[], text: string, aliases: boolean): Named | null {
  const key = squash(text);
  const own = list.find((c) => live(c) && squash(c.name) === key);
  const found = own ?? (aliases ? list.find((c) => live(c) && (c.aliases ?? []).some((a) => squash(a) === key)) : undefined);
  return found && live(found) ? { id: found.id, name: found.name } : null;
}

/** The Studio named by this text: by name, alias or web address (`studiosNamedBy`, #180). */
function studioNamed(list: NamedCandidate[], text: string): Named | null {
  const found = studiosNamedBy(list.filter(live), text)[0];
  return found ? { id: found.id, name: found.name } : null;
}

type Meaning = { kind: "studio" | "performer"; named: Named };

function meaningOf(run: Run, answer: PhraseAnswer | undefined, want: { studio: boolean; performer: boolean }): Meaning | null {
  if (!answer) return null;
  const performer = () => (want.performer ? exact(answer.performers, run.text, run.several) : null);
  const studio = () => (want.studio ? studioNamed(answer.studios, run.text) : null);
  const order = run.several ? [["performer", performer], ["studio", studio]] as const : [["studio", studio], ["performer", performer]] as const;
  for (const [kind, find] of order) {
    const named = find();
    if (named) return { kind, named };
  }
  return null;
}

/** A part of the path to read, and what it may name. */
interface Part {
  words: string[];
  want: { studio: boolean; performer: boolean };
  /** A folder is read whole: all its words must be one name. */
  whole: boolean;
  /** The file name after its date, where a release name puts its Performers first. */
  afterDate?: boolean;
}

/** The parts of a path: the file name (before and after its date), then each folder, nearest first. */
function partsOf(path: string): { parts: Part[]; dates: string[] } {
  const parts: Part[] = [];
  const dates: string[] = [];
  const name = nameOf(path);
  const date = dateIn(name);
  if (date) {
    dates.push(date.date);
    parts.push({ words: wordsOf(name.slice(0, date.start)), want: { studio: true, performer: true }, whole: false });
    parts.push({ words: wordsOf(name.slice(date.end)), want: { studio: false, performer: true }, whole: false, afterDate: true });
  } else parts.push({ words: wordsOf(name), want: { studio: true, performer: true }, whole: false });
  const folders = path.split("/").filter((p) => p !== "").slice(0, -1).reverse();
  for (const folder of folders) {
    const d = dateIn(folder);
    if (d) dates.push(d.date);
    const rest = d ? `${folder.slice(0, d.start)} ${folder.slice(d.end)}` : folder;
    parts.push({ words: wordsOf(rest), want: { studio: true, performer: true }, whole: true });
  }
  return { parts, dates };
}

/**
 * What a Local file's path says of its Scene: a date, and the Catalogue Studio and Performers it
 * names. Throws when StashDB cannot be asked (the file is tried again next scan).
 */
export async function autoFill(db: StashDB, path: string): Promise<Filled> {
  const { parts, dates } = partsOf(path);
  const filled: Filled = { performers: [], ...(dates[0] ? { date: dates[0] } : {}) };
  if (!db.phrases) return filled;
  const runs = parts.map((p) => (p.whole ? (p.words.length > 0 ? [[{ at: 0, n: p.words.length, text: p.words.join(" "), several: p.words.length > 1 }]] : []) : runsOf(p.words)));
  // A folder of one squashed word (`BrazzersExxtra`) reads as its words too.
  parts.forEach((p, i) => {
    const split = p.whole && p.words.length === 1 ? camelSplit(p.words[0]!) : null;
    if (split) runs[i]![0]!.unshift({ at: 0, n: 1, text: split, several: true });
  });
  const phrases = new Map<string, Phrase>();
  for (const part of runs) for (const at of part) for (const r of at) phrases.set(fold(r.text), { key: fold(r.text), text: r.text });
  if (phrases.size === 0) return filled;
  const answers = await db.phrases([...phrases.values()], LOOKUP_TIMEOUT_MS, true);
  const add = (m: Meaning) => {
    if (m.kind === "studio") filled.studio ??= m.named;
    else if (!filled.performers.some((p) => p.id === m.named.id)) filled.performers.push(m.named);
  };
  parts.forEach((part, i) => {
    const byPlace = runs[i]!;
    /** Where the last Performer found in this part ends. */
    let performerEnd = -1;
    /**
     * A one-word Performer in a file name only where a release name puts a stage name: first after
     * the date, or after a joining word that follows another Performer ("Kira.Noir.And.Lexi").
     * Elsewhere it is a title word StashDB has a Performer for ("Alex.Adams.Party.Girls" gave
     * Party, live trial 2026-11-27).
     */
    const oneWordFits = (at: number) =>
      part.whole || (part.afterDate === true && at === 0) || (at >= 2 && JOINERS.has(fold(part.words[at - 1]!)) && performerEnd === at - 1);
    for (let at = 0; at < byPlace.length; ) {
      let took = 0;
      for (const run of byPlace[at] ?? []) {
        const m = meaningOf(run, answers.get(fold(run.text)), { studio: part.want.studio && !filled.studio, performer: part.want.performer });
        if (!m) continue;
        if (m.kind === "performer" && !run.several && !oneWordFits(at)) continue;
        if (m.kind === "performer") performerEnd = at + run.n;
        add(m);
        took = run.n;
        break;
      }
      at += took || 1;
    }
  });
  return filled;
}
