// Choices for "Leave out scenes with these Tags" and "Leave out scenes from these Studios"
// (2026-11-25). Ether draws a plugin's `multiSelect` with `search: true` as chips and asks
// `/ether/options/{key}?q=…` as the owner types (ether#771); this answers from each Catalogue
// source the install has a key for, 20 at a time: StashDB by name and alias, ThePornDB by name.
// A chip's value is the name, as the filters and Test's check read it, so one name both sources
// hold is one choice, and each choice's hint names the sources it comes from (#14).
//
// ThePornDB is paced (one request every 3 s, `theporndb/client.ts`) and the Owner types faster:
// while it says wait, or cannot be reached, the ThePornDB names kept so far are offered instead
// (`keptThePornDBNamesHolding`). Without a key, or while a source is unreachable, it offers
// nothing (names already chosen stay as chips).

import type { Host } from "../host.ts";
import { SCOPE_SETTINGS } from "./filters.ts";
import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import type { StashDB } from "../stashdb/client.ts";
import type { ThePornDB, TpdbSite, TpdbTag } from "../theporndb/client.ts";
import { keptThePornDBNamesHolding } from "../theporndb/names.ts";
import { readThePornDBKey, thePornDBFor } from "../theporndb/key.ts";

export const OPTIONS_PATH = "/ether/options/";
/** At most this many choices an answer. */
export const MAX_OPTIONS = 20;

export interface Option {
  value: string;
  label: string;
  hint?: string;
}

/** A choice before its hint is written: the sources that hold the name, and what StashDB says of it. */
interface Found {
  name: string;
  sources: Set<"StashDB" | "ThePornDB">;
  detail?: string;
}

/** The choices for a settings field, or null when the field has none to search. */
export async function scopeOptions(host: Host, key: string, q: string, stashdb?: StashDB, theporndb?: ThePornDB | null): Promise<Option[] | null> {
  const kind = key === SCOPE_SETTINGS.noTags ? "tag" : key === SCOPE_SETTINGS.noStudios ? "studio" : null;
  if (!kind) return null;
  const text = q.trim();
  if (!text) return [];
  const apiKey = stashdb ? null : await readApiKey(host).catch(() => null);
  const db = stashdb ?? (apiKey ? stashdbFor(host, apiKey) : null);
  const tpdbKey = theporndb !== undefined ? null : await readThePornDBKey(host).catch(() => null);
  const tpdb = theporndb !== undefined ? theporndb : tpdbKey ? thePornDBFor(host, tpdbKey) : null;
  const found = new Map<string, Found>();
  const add = (name: string, source: "StashDB" | "ThePornDB", detail?: string) => {
    const known = found.get(name.toLowerCase());
    if (known) known.sources.add(source);
    else found.set(name.toLowerCase(), { name, sources: new Set([source]), ...(detail ? { detail } : {}) });
  };
  if (db) for (const o of await fromStashDB(db, kind, text)) add(o.name, "StashDB", o.detail);
  if (tpdb) for (const o of await fromThePornDB(host, tpdb, kind, text)) add(o.name, "ThePornDB", o.detail);
  const options = [...found.values()].map((f) => {
    const sources = [...f.sources].sort().join(" and ");
    return { value: f.name, label: f.name, hint: f.detail ? `${sources} · ${f.detail}` : sources };
  });
  return ranked(text, options).slice(0, MAX_OPTIONS);
}

/** StashDB's Tags or Studios by name and alias, the exact name too. Nothing when StashDB cannot be reached. */
async function fromStashDB(db: StashDB, kind: "tag" | "studio", text: string): Promise<{ name: string; detail?: string }[]> {
  const input = { page: 1, per_page: MAX_OPTIONS, sort: "NAME", direction: "ASC" as const, names: text };
  try {
    // The exact name too, which the search's first page can miss behind alias matches.
    if (kind === "tag") {
      const [{ tags }, [exact]] = await Promise.all([db.tags(input), db.tagsNamed([text]).catch(() => [null])]);
      const all = exact && !tags.some((t) => t.id === exact.id) ? [exact, ...tags] : tags;
      return all.map((t) => ({ name: t.name, ...(t.description ? { detail: t.description.slice(0, 120) } : {}) }));
    }
    const [{ studios }, [exact]] = await Promise.all([db.studios(input), db.studiosNamed([text]).catch(() => [null])]);
    const all = exact && !studios.some((s) => s.id === exact.id) ? [exact, ...studios] : studios;
    return all.map((s) => ({ name: s.name, detail: s.parent ? `Part of ${s.parent.name}` : "Its sub-studios are left out too" }));
  } catch {
    return [];
  }
}

/** ThePornDB's Tags or Studios by name, one request; the names kept so far when it cannot be asked now. */
async function fromThePornDB(host: Host, tpdb: ThePornDB, kind: "tag" | "studio", text: string): Promise<{ name: string; detail?: string }[]> {
  try {
    const answer = await tpdb.get<{ data?: (TpdbTag | TpdbSite)[] }>(kind === "tag" ? "/tags" : "/sites", { q: text, page: 1, per_page: MAX_OPTIONS });
    return (answer?.data ?? []).filter((x) => typeof x.name === "string" && x.name.trim() !== "").map((x) => {
      const parent = "parent" in x ? (x.parent ?? x.network) : null;
      return { name: x.name, ...(parent?.name ? { detail: `Part of ${parent.name}` } : {}) };
    });
  } catch {
    return (await keptThePornDBNamesHolding(host, kind, text, MAX_OPTIONS)).map((name) => ({ name }));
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
