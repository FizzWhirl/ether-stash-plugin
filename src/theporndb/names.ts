// ThePornDB's Studio, Performer and Tag names by id (`keep.ts`): StashFlow asks for a Scene list by
// a Studio's or Performer's id and the adapter filters Scenes by name (`stash/scenes.ts`); StashDB
// answers its own ids' names, and ThePornDB's are remembered here as their Scenes are kept, so a
// Viewer's list never waits on ThePornDB. A module of its own, so the Local library's writes
// (`local/scenes.ts`) and the directory read them without the keep's imports.

import { THEPORNDB_PREFIX, thePornDBUuidOf } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import type { StashScene } from "../stashdb/client.ts";
import type { ThePornDB } from "./client.ts";

export type NameKind = "studio" | "performer" | "tag";

/** ThePornDB names grouped by the UUID's first two hex digits, one key a group (`theporndb/names/studio/3e`). */
const namesKey = (kind: NameKind, id: string) => `theporndb/names/${kind}/${thePornDBUuidOf(id).slice(0, 2)}`;

const namesKept = kvRecords<Record<string, string>>(isKeyed, () => ({}));
/** A key's names for a list, which answers with those it can read. */
const readGroup = (host: Host, key: string): Promise<Record<string, string>> => namesKept.read(host.kv, key).catch(() => ({}));

/** The names of these ThePornDB ids that kept Scenes named, in order; an unknown id is left out. */
export async function thePornDBNames(host: Host, kind: NameKind, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const groups = new Map<string, Record<string, string>>();
  for (const id of ids) {
    const key = namesKey(kind, id);
    if (!groups.has(key)) groups.set(key, await readGroup(host, key));
    const name = groups.get(key)![id.toLowerCase()];
    if (name) out.set(id, name);
  }
  return out;
}

/**
 * A ThePornDB Studio's or Performer's name from ThePornDB's own record of it (a request, at its
 * pace, which throws as the client does): for one no kept Scene has named yet. Undefined when
 * ThePornDB does not know the id or gives no name.
 */
export async function askThePornDBName(tpdb: ThePornDB, kind: "studio" | "performer", id: string): Promise<string | undefined> {
  const found = await tpdb.get<{ data?: { name?: unknown } }>(`/${kind === "studio" ? "sites" : "performers"}/${thePornDBUuidOf(id)}`);
  const name = found?.data?.name;
  return typeof name === "string" && name.trim() ? name.trim() : undefined;
}

/**
 * The ThePornDB names kept so far that hold `text` (any case), at most `max`: What to import's
 * pickers offer them when ThePornDB cannot be asked (`catalogue/scope-options.ts`). Reads every
 * group of the kind, at most 256 small keys.
 */
export async function keptThePornDBNamesHolding(host: Host, kind: NameKind, text: string, max: number): Promise<string[]> {
  const q = text.trim().toLowerCase();
  const out = new Set<string>();
  if (!q) return [];
  let keys: string[];
  try {
    keys = await host.kv.list(`theporndb/names/${kind}/`);
  } catch {
    return [];
  }
  for (const key of keys.sort()) {
    for (const name of Object.values(await readGroup(host, key))) if (name.toLowerCase().includes(q)) out.add(name);
    if (out.size >= max) break;
  }
  return [...out].slice(0, max);
}

/** Remember the ThePornDB Studio, Performer and Tag names these Scenes give (StashDB ids are skipped). */
export async function rememberNames(host: Host, scenes: StashScene[]): Promise<void> {
  const named: [NameKind, string, string][] = [];
  for (const s of scenes) {
    if (s.studio) named.push(["studio", s.studio.id, s.studio.name]);
    if (s.studio?.parent) named.push(["studio", s.studio.parent.id, s.studio.parent.name]);
    for (const { performer } of s.performers) named.push(["performer", performer.id, performer.name]);
    for (const t of s.tags) named.push(["tag", t.id, t.name]);
  }
  await rememberThePornDBNames(host, named);
}

/**
 * Remember ThePornDB names by id (StashDB ids are skipped): a Studio, Performer or Tag a Viewer
 * opened, read from ThePornDB (`stash/theporndb-directory.ts`), so its Scene list finds its Scenes
 * by name before any kept Scene named it.
 */
export async function rememberThePornDBNames(host: Host, named: [NameKind, string, string][]): Promise<void> {
  const given = new Map<string, Record<string, string>>();
  for (const [kind, id, name] of named) {
    if (!id.toLowerCase().startsWith(THEPORNDB_PREFIX)) continue;
    const key = namesKey(kind, id);
    given.set(key, { ...given.get(key), [id.toLowerCase()]: name });
  }
  for (const [key, names] of given) {
    try {
      await namesKept.change(host.kv, key, (had) => (Object.entries(names).every(([id, name]) => had[id] === name) ? null : { ...had, ...names }));
    } catch {
      // Storage full or busy: nothing written, and the names come again with the next keep.
    }
  }
}
