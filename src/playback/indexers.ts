// Indexers left out of this plugin's searches (2026-11-27).
//
// Ether searches every indexer the owner has enabled. Since v0.3.19 (#733) a plugin's
// `indexer_search` may leave some out (`skipIndexers`, by indexer id or name, at most 256) and
// may list them (`sources.resolve({kind: "indexers"})`: id, name and kind, never keys or URLs).
// The setting is a `multiSelect` without fixed options: Ether asks `/ether/options/skipIndexers`
// for the choices when the settings open, so each chip shows the indexer's name. A chip's value
// is the indexer's id, which stays the same when the owner renames it. Every search the plugin
// makes (Play's, the pack search's, the recent-release feed's) leaves the chosen ones out; Ether's
// own searches for its movies and series are unaffected.

import { readSettings } from "../catalogue/scope.ts";
import type { Host } from "../host.ts";
import type { Option } from "../catalogue/scope-options.ts";

export const SKIP_INDEXERS_SETTING = "skipIndexers";
/** Ether's limit on `skipIndexers` entries (`MaxSourceIndexerFilters`). */
export const MAX_SKIPPED = 256;

/** The indexers the owner left out, as saved (an array, or one comma-separated string). Throws when they cannot be read: the search is tried again, never sent to one left out. */
export async function skippedIndexers(host: Host): Promise<string[]> {
  const raw = (await readSettings(host))[SKIP_INDEXERS_SETTING];
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [];
  return [...new Set(list.map((v) => String(v).trim()).filter(Boolean))].slice(0, MAX_SKIPPED);
}

/** An `indexer_search` query with the owner's left-out indexers added. */
export async function withSkipped<Q extends Record<string, unknown>>(host: Host, query: Q): Promise<Q & { skipIndexers?: string[] }> {
  const skip = await skippedIndexers(host);
  return skip.length > 0 ? { ...query, skipIndexers: skip } : query;
}

/** One of the owner's enabled indexers as Ether lists them: never a URL or key. */
export interface ListedIndexer {
  indexerId?: string;
  /** The row's name, else its id, else its URL's host (`Client.Name`, `internal/newznab/client.go`). */
  indexer?: string;
  kind?: string;
  lastError?: string;
}

/** The owner's enabled indexers (`sources.resolve({kind: "indexers"})`); null when Ether did not list them. */
export async function listedIndexers(host: Host): Promise<ListedIndexer[] | null> {
  try {
    const answer = (await host.sources?.resolve({ kind: "indexers" })) as { indexers?: ListedIndexer[] } | undefined;
    return answer?.indexers ?? null;
  } catch {
    return null;
  }
}

/** The owner's enabled indexers as choices; a left-out one Ether no longer lists keeps its chip. */
export async function indexerOptions(host: Host): Promise<Option[]> {
  const listed = (await listedIndexers(host)) ?? [];
  const options: Option[] = listed
    .filter((i) => i.indexerId)
    .map((i) => ({ value: i.indexerId!, label: i.indexer || i.indexerId!, ...(i.kind ? { hint: KIND_NAMES[i.kind] ?? i.kind } : {}) }));
  const known = new Set(options.map((o) => o.value));
  for (const id of await skippedIndexers(host).catch(() => [])) {
    if (!known.has(id)) options.push({ value: id, label: id, hint: "Not among Ether's enabled indexers now" });
  }
  return options;
}

const KIND_NAMES: Record<string, string> = { newznab: "Usenet (Newznab)", torznab: "Torrents (Torznab)", builtin: "Built-in site", stremio: "Stremio addon", zilean: "Zilean", addon: "Addon" };
