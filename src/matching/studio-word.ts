// A Studio as a file or release name writes it (#180): its name, an alias, or its web address,
// spaces and punctuation left out. `Ftvgirls` is FTV Girls (ftvgirls.com), `BrazzersExxtra` is
// Brazzers Exxtra. StashDB's Studio search is by substring, so `Ftvgirls` finds no "FTV Girls" by
// name: `StashDB.studiosByWord` asks by web address too, and this decides.

import { httpParts } from "../qs.ts";
import { fold } from "../stash/understand.ts";

/** What a Studio is known by: its name, aliases and web addresses. */
export interface StudioNames {
  name: string;
  aliases?: string[] | null;
  urls?: { url: string }[] | null;
}

/**
 * Text folded (`fold`: case, accents and punctuation taken off), then its spaces taken out:
 * `FTV Girls` and `Ftvgirls` compare, and so do `Café` and `cafe`. Unlike the ASCII squash of
 * release names (`rule-f.ts`, `in-pack.ts`, `tiebreak.ts`), which drops every other letter, a
 * letter of any script is kept, accents folded.
 */
export const squashFolded = (s: string): string => fold(s).replace(/[^\p{L}\p{N}]/gu, "");

/** Second labels of two-label public suffixes (`example.co.uk`, `example.com.au`). */
const SUFFIX_SECONDS = new Set(["co", "com", "net", "org", "ac", "gov", "edu"]);

/**
 * A site's own web address's name: `https://www.ftvgirls.com/` is `ftvgirls`. Null for a page on a
 * site (`brazzers.com/sites/view/…`, `onlyfans.com/<creator>`: a sub-Studio's or a platform's,
 * never the Studio's own site) or an unreadable address.
 */
export function siteName(url: string): string | null {
  // The guest has no `URL` (`qs.ts`); a bare `ftvgirls.com` reads as one too.
  const text = /^[a-z][a-z0-9+.-]*:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
  const host = (httpParts(text)?.hostname ?? "").replace(/^www\d*\./, "");
  const path = text.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "");
  if (!/^\/?(?:[?#].*)?$/.test(path)) return null;
  const labels = host.split(".");
  if (labels.length >= 3 && SUFFIX_SECONDS.has(labels[labels.length - 2]!)) labels.pop();
  return labels.length >= 2 && labels[labels.length - 2] !== "" ? labels[labels.length - 2]! : null;
}

/** Whether `text` is the Studio's name or an alias, squashed. */
export function studioNameIs(studio: StudioNames, text: string): boolean {
  const key = squashFolded(text);
  return key !== "" && [studio.name, ...(studio.aliases ?? [])].some((n) => squashFolded(n) === key);
}

/**
 * The Studios of `list` that `text` names, best first: by name or alias when any is, else by its
 * own site's address.
 */
export function studiosNamedBy<T extends StudioNames & { deleted?: boolean | null }>(list: T[], text: string): T[] {
  const live = list.filter((s) => !s.deleted);
  const byName = live.filter((s) => studioNameIs(s, text));
  return byName.length > 0 ? byName : live.filter((s) => studioNamedBy(s, text));
}

/**
 * Whether `text` names the Studio: its name or an alias, squashed, or (one word of at least five
 * letters, so a short word is never a site) its web address's site name.
 */
export function studioNamedBy(studio: StudioNames, text: string): boolean {
  if (studioNameIs(studio, text)) return true;
  const key = squashFolded(text);
  return key.length >= 5 && (studio.urls ?? []).some((u) => siteName(u.url) === key);
}
