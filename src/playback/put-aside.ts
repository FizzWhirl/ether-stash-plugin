// What a Scene has Put aside (play-tiers spec, "PutAside"; grilling notes decision 7): a Release,
// or one file of a Pack, the Scene no longer offers. Callers give the Release and why; this module
// alone decides what that covers and for how long, keys it, lapses it and caps it.
//
// | Reason (`PutAsideReason`) | A Pack's file                                         | A one-file Release        |
// |---------------------------|-------------------------------------------------------|---------------------------|
// | `incomplete`              | that file, for good · inside an archive set, 30 min   | whole Release, for good   |
// | `failedToPlay`            | NZB: as `incomplete` · torrent: whole, for good       | for good                  |
// | `mayHaveFailed`           | NZB: that file, 30 min · torrent: whole, for good     | for good                  |
// | `failedNotHeld`           | —                                                     | whole NZB, 30 min [1]     |
// | `wrongLength`             | that file, for good                                   | whole Release, for good   |
// | `noFileLeft`              | whole Pack for this Scene, for good                   | —                         |
// | `notFound`                | that file, 30 min [2]                                 | —                         |
//
// [1] An NZB Ether failed that the Scene holds no Release of (it may be a Pack's); anything else it
// failed is put aside whole, for good.
// [2] A file Ether cannot find by the name its check gives, though it checks another file of its
// Pack (`askFile`, decisions 44 and 45): Play names it the same way. After 30 minutes, Ether's
// bad verdict's time, it is searched and checked afresh.
//
// **A Pack's NZB file is judged alone** (Ether v0.3.29, #1025, play-tiers decisions 34–37): its
// check names it (`usenet.ts`) and Ether records a playback failure against the file played, so a
// file found incomplete or failed is put aside for good, as a one-file Release. Not one inside an
// archive set: its check is the whole volume set's, which may hold other Scenes' files, so 30
// minutes, Ether's memory of a bad verdict (`BAD_VERDICT_KEPT_MS`); then it may be checked again.
// Nor a file Ether may not have meant (`mayHaveFailed`): Ether's id names the file only by a hash of
// its own target encoding, which the plugin does not rebuild, so where the Scene holds or put aside
// more files of the failed NZB than Ether named, or Ether only asked again without naming any,
// each is put aside for 30 minutes (play-tiers decision 37). A torrent is not judged per file.
//
// **Keys.** A Release is kept by its `keptKey`: an NZB as a hash of its link without the indexer's
// API key, never the link itself (`withoutIndexerKey`); a Pack's file as its Pack's `keptKey` with a
// hash of the file's path (files inside one archive set share an index, not a path). One put aside
// for a while carries when it lapses (`<key>@<until>`). This is the stored form of the record's list
// (`excluded` in the Release store's JSON), and only this module builds or reads it.
//
// **The cap:** at most `MAX_PUT_ASIDE` (20) entries a Scene: four searches' worth, so a Scene that
// fails often keeps less put aside than its Releases take (50 entries take about 2.2 KB). An `add`
// past it drops those lapsed first, then the oldest; a record is stored with its newest 20 (`stored`).

import { isUsenet } from "./readiness.ts";
import { hashText, keptKey, keptKeyOf, type Candidate } from "./search.ts";

/** Why a Release is put aside (the table above). */
export type PutAsideReason = "incomplete" | "failedToPlay" | "mayHaveFailed" | "failedNotHeld" | "wrongLength" | "noFileLeft" | "notFound";

/**
 * How long Ether keeps a bad verdict, a playback failure included, for every plugin and Scene
 * (`UsenetVerdictNegativeTTL`, `internal/resolver/usenet_verdict.go` at b6a22ac22).
 */
export const BAD_VERDICT_KEPT_MS = 30 * 60 * 1000;

/** At most this many entries are kept a Scene. */
const MAX_PUT_ASIDE = 20;

/** One entry: its key, and when it lapses (absent: for good). */
interface Entry {
  key: string;
  until?: number;
}

/** A Release's identity down to its file, as kept: a Pack's file is its Pack's `keptKey` with a hash of its path. */
const fileKeyOf = (c: Candidate) => (c.file ? `${keptKeyOf(c)}|${hashText(c.file)}` : keptKeyOf(c));

/** An entry as stored. */
const textOf = (e: Entry) => (e.until === undefined ? e.key : `${e.key}@${e.until}`);

/**
 * A stored entry read back, its key through `keptKey`: a raw NZB link carries the indexer's API
 * key, so one is never kept as it is.
 */
function entryOf(text: string): Entry {
  const at = /@(\d+)$/.exec(text);
  return at ? { key: keptKey(text.slice(0, at.index)), until: Number(at[1]) } : { key: keptKey(text) };
}

const lapsed = (e: Entry, now: number) => e.until !== undefined && e.until <= now;

/** What is put aside at one moment (`PutAside.at`): asked of many Releases at once. */
export interface Aside {
  has(release: Candidate): boolean;
}

/** Nothing put aside. */
export const NOTHING_ASIDE: Aside = { has: () => false };

/** What a Scene has put aside: never changed in place (`add`, `merge` answer a new one). */
export class PutAside {
  private readonly entries: readonly Entry[];

  private constructor(entries: readonly Entry[]) {
    this.entries = entries;
  }

  /** Nothing put aside. */
  static readonly none = new PutAside([]);

  /** A list as stored (`stored`); anything unreadable is nothing. */
  static of(stored: unknown): PutAside {
    if (!Array.isArray(stored)) return PutAside.none;
    const entries: Entry[] = [];
    for (const item of stored) if (typeof item === "string") entries.push(entryOf(item));
    return new PutAside(dedupe(entries));
  }

  /** Whether this Release (a whole Release, or a Pack's file) is put aside at `now`. */
  has(release: Candidate, now: number): boolean {
    return this.at(now).has(release);
  }

  /** What is put aside at `now`. */
  at(now: number): Aside {
    const keys = new Set(this.entries.filter((e) => !lapsed(e, now)).map((e) => e.key));
    if (keys.size === 0) return NOTHING_ASIDE;
    return { has: (c) => keys.has(keptKeyOf(c)) || (!!c.file && keys.has(fileKeyOf(c))) };
  }

  /**
   * Whether the whole of `release` is put aside at `now` until a time (not for good): the plugin
   * already holds a verdict on it that lapses, such as an NZB its indexer could not fetch for now.
   */
  hasForAWhile(release: Candidate, now: number): boolean {
    const key = keptKeyOf(release);
    return this.entries.some((e) => e.key === key && e.until !== undefined && !lapsed(e, now));
  }

  /** Whether a file of `release`'s Pack other than `release` itself is put aside at `now`. */
  hasOtherFileOf(release: Candidate, now: number): boolean {
    const pack = `${keptKeyOf(release)}|`;
    const own = fileKeyOf(release);
    return this.entries.some((e) => !lapsed(e, now) && e.key.startsWith(pack) && e.key !== own);
  }

  /** This and `release` put aside at `now` for `reason` (the table above). */
  add(release: Candidate, reason: PutAsideReason, now: number): PutAside {
    const entry = entryFor(release, reason, now);
    if (this.entries.some((e) => textOf(e) === textOf(entry))) return this;
    return new PutAside([...this.entries, entry]).capped(now);
  }

  /** This and what `other` puts aside (capped when stored). */
  merge(other: PutAside): PutAside {
    const seen = new Set(this.entries.map(textOf));
    const more = other.entries.filter((e) => !seen.has(textOf(e)));
    return more.length === 0 ? this : new PutAside([...this.entries, ...more]);
  }

  /** Less what has lapsed by `now`: what a record keeps when it is written after a Play or a check. */
  current(now: number): PutAside {
    const left = this.entries.filter((e) => !lapsed(e, now));
    return left.length === this.entries.length ? this : new PutAside(left);
  }

  /** How many entries there are, lapsed ones included. */
  get size(): number {
    return this.entries.length;
  }


  /** Whether both hold the same entries, in any order (lapsed ones too). */
  sameAs(other: PutAside): boolean {
    const texts = (p: PutAside) => p.entries.map(textOf).sort().join(" ");
    return texts(this) === texts(other);
  }

  /** The record's stored form: the newest `MAX_PUT_ASIDE`, no indexer key. */
  stored(): string[] {
    return this.entries.slice(-MAX_PUT_ASIDE).map(textOf);
  }


  /** At most `MAX_PUT_ASIDE`: those lapsed by `now` dropped first, then the oldest. */
  private capped(now: number): PutAside {
    if (this.entries.length <= MAX_PUT_ASIDE) return this;
    let entries = this.entries;
    const over = entries.length - MAX_PUT_ASIDE;
    const gone = entries.filter((e) => lapsed(e, now)).slice(0, over);
    if (gone.length > 0) entries = entries.filter((e) => !gone.includes(e));
    return new PutAside(entries.slice(-MAX_PUT_ASIDE));
  }
}

/** Each entry once, the first kept. */
function dedupe(entries: Entry[]): Entry[] {
  const seen = new Set<string>();
  return entries.filter((e) => {
    const text = textOf(e);
    if (seen.has(text)) return false;
    seen.add(text);
    return true;
  });
}

/** The entry `reason` puts aside for `c` at `now` (the table above). */
function entryFor(c: Candidate, reason: PutAsideReason, now: number): Entry {
  const usenet = isUsenet(c);
  const forAWhile = now + BAD_VERDICT_KEPT_MS;
  switch (reason) {
    case "incomplete":
      return c.file ? { key: fileKeyOf(c), ...(c.insideArchive ? { until: forAWhile } : {}) } : { key: keptKeyOf(c) };
    case "failedToPlay":
      return usenet ? entryFor(c, "incomplete", now) : { key: keptKeyOf(c) };
    case "mayHaveFailed":
      return usenet && c.file ? { key: fileKeyOf(c), until: forAWhile } : entryFor(c, "failedToPlay", now);
    case "failedNotHeld":
      return usenet ? { key: keptKeyOf(c), until: forAWhile } : { key: keptKeyOf(c) };
    case "wrongLength":
      return { key: fileKeyOf(c) };
    case "noFileLeft":
      return { key: keptKeyOf(c) };
    case "notFound":
      return { key: fileKeyOf(c), until: forAWhile };
  }
}
