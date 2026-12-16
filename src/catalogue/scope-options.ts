// Choices for "Leave out scenes with these Tags" and "Leave out scenes from these Studios"
// (2026-11-25). Ether draws a plugin's `multiSelect` with `search: true` as chips and asks
// `/ether/options/{key}?q=…` as the owner types (ether#771); this answers from StashDB by name
// and alias, 20 at a time. A chip's value is the name, as the filters and Test's check read it.
// Without a saved key, or while StashDB is unreachable, there are no choices (names already
// chosen stay as chips).

import type { Host } from "../host.ts";
import { SCOPE_SETTINGS } from "./filters.ts";
import { readApiKey, stashdbFor } from "./job.ts";
import type { StashDB } from "../stashdb/client.ts";

export const OPTIONS_PATH = "/ether/options/";
/** At most this many choices an answer. */
export const MAX_OPTIONS = 20;

export interface Option {
  value: string;
  label: string;
  hint?: string;
}

/** The choices for a settings field, or null when the field has none to search. */
export async function scopeOptions(host: Host, key: string, q: string, stashdb?: StashDB): Promise<Option[] | null> {
  const kind = key === SCOPE_SETTINGS.noTags ? "tag" : key === SCOPE_SETTINGS.noStudios ? "studio" : null;
  if (!kind) return null;
  const text = q.trim();
  if (!text) return [];
  const apiKey = stashdb ? null : await readApiKey(host);
  const db = stashdb ?? (apiKey ? stashdbFor(host, apiKey) : null);
  if (!db) return [];
  const input = { page: 1, per_page: MAX_OPTIONS, sort: "NAME", direction: "ASC" as const, names: text };
  try {
    // The exact name too, which the search's first page can miss behind alias matches.
    if (kind === "tag") {
      const [{ tags }, [exact]] = await Promise.all([db.tags(input), db.tagsNamed([text]).catch(() => [null])]);
      const all = exact && !tags.some((t) => t.id === exact.id) ? [exact, ...tags] : tags;
      return ranked(text, all.map((t) => ({ value: t.name, label: t.name, ...(t.description ? { hint: t.description.slice(0, 120) } : {}) }))).slice(0, MAX_OPTIONS);
    }
    const [{ studios }, [exact]] = await Promise.all([db.studios(input), db.studiosNamed([text]).catch(() => [null])]);
    const all = exact && !studios.some((s) => s.id === exact.id) ? [exact, ...studios] : studios;
    return ranked(text, all.map((s) => ({ value: s.name, label: s.name, ...(s.parent ? { hint: `Part of ${s.parent.name}` } : { hint: "Its sub-studios are left out too" }) }))).slice(0, MAX_OPTIONS);
  } catch {
    return [];
  }
}

/**
 * The name typed first, then names starting with it, then names holding it, then the rest, by label
 * (matched by an alias): StashDB answers by name, so "brazzers" listed eight sub-studios that
 * have it as an alias before Brazzers itself (live, 2026-11-25).
 */
export function ranked(text: string, options: Option[]): Option[] {
  const q = text.toLowerCase();
  const rank = (o: Option) => {
    const name = o.label.toLowerCase();
    return name === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 : 3;
  };
  return options.map((o, i) => ({ o, i })).sort((a, b) => rank(a.o) - rank(b.o) || a.i - b.i).map(({ o }) => o);
}
