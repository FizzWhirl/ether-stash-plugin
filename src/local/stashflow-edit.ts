// StashFlow's edits for Local Scenes (spec: "Stash adapter (extended)"; grilling decision 7).
//
// StashFlow 1.44.0's scene edit screen saves with `SceneUpdate` (`saveScrapedScene`, selecting
// only `id`): `id`, `organized: true`, the full `performer_ids` and `tag_ids` every time, and
// `title`, `details`, `date` (`YYYY-MM-DD`), `urls`, `studio_id` and `cover_image` only when set.
// So a detail it leaves out stays as it is (StashFlow cannot clear a title, details, date or
// Studio), while the Performers and Tags it sends replace the stored ones, `[]` clearing them.
// Its pickers search through `findStudios`, `findPerformers` and `findTags`, so the ids are the
// ones this adapter gave: Catalogue (StashDB) ids. An id the Catalogue does not have is refused
// and nothing is saved.
//
// The change goes through the console editor's write (`editLocalScene`, `edit.ts`), so it clears
// the same Guessed marks and survives rescans the same way. `organized` is not kept (it reads
// Available, which follows the files), nor are `urls` or `cover_image` (a Local Scene has neither:
// scraping is refused, and its picture comes from beside its file). StashDB Scenes never reach
// this: their `SceneUpdate` stays rating-only (`graphql.ts`).
//
// **Only the Viewer the Owner names may save** (#208). Ether tells the adapter which Viewer asks
// (`X-Ether-Viewer`, a number) and not whether they are the Owner (`outboundHeaders`,
// internal/plugins/frontendadapter/headers.go, v0.4.1), so the Owner names one in settings: a
// switch, off as installed, and under it Ether's Viewer picker (`kind: "viewer"`, saved as the
// Viewer's number: `toFieldDef`, web/src/pages/plugins/types.ts, and `normalizeSetting`,
// internal/plugins/settings_values.go, v0.4.1). The switch is there because the picker cannot be
// emptied once a Viewer is chosen (the drawer's select has no "none"), and a field hidden by
// `visibleWhen` keeps its value. Matched by the number, never the name: a Viewer can be renamed.
// Anyone else is told where the Owner edits. A rating is the Viewer's own and is not held to this
// (`graphql.ts`). The title and details StashFlow sends are held to a length: a Viewer's text is
// stored in the plugin's own storage and in Ether's item.

import { n } from "../numbers.ts";
import type { Host } from "../host.ts";
import { isSourceId } from "../catalogue/scene-id.ts";
import type { Named } from "./auto-fill.ts";
import { LocalSceneDetailsStore } from "./details.ts";
import { editLocalScene, looksLikeId, type LocalSceneEdit } from "./edit.ts";

/** The switch that lets one Viewer save a Local Scene's details from StashFlow, and who that is. */
export const LOCAL_EDIT_SETTING = "localEditInApp";
export const LOCAL_EDIT_VIEWER_SETTING = "localEditViewer";

/** What a Viewer who may not save is told: where the Owner edits, and how the Owner allows one Viewer. */
export const OWNER_EDITS =
  "Nothing was saved. The Owner edits a Local Scene's details on the plugin's Local library page in Ether. " +
  "The Owner can let one Viewer edit them here: Edit a Local Scene in StashFlow, under Local files in the plugin's settings.";

/** The longest title and details StashFlow may save, in characters. */
export const TITLE_MAX = 200;
export const DETAILS_MAX = 5000;

/**
 * Whether this Viewer (Ether's number for them, `viewerOf`) is the one the Owner named, with the
 * switch on. Settings that cannot be read allow nobody.
 */
export async function mayEditLocalScenes(host: Host, viewer: string | null | undefined): Promise<boolean> {
  if (!viewer) return false;
  try {
    const settings = (await host.settings?.get()) ?? {};
    if (settings[LOCAL_EDIT_SETTING] !== true) return false;
    const named = settings[LOCAL_EDIT_VIEWER_SETTING];
    // Ether saves the picker's choice as a number; a value typed over its API may be text.
    return (typeof named === "number" || typeof named === "string") && String(named).trim() === viewer;
  } catch {
    return false;
  }
}

/** Names for Catalogue ids of one kind; an id the Catalogue does not have is left out. */
export type CatalogueNames = (kind: "performer" | "studio" | "tag", ids: string[]) => Promise<string[]>;

/** Whether a `SceneUpdate` input asks for more than a rating (a StashFlow Save). */
export function editsDetails(input: Record<string, unknown>): boolean {
  return Object.keys(input).some((k) => k !== "id" && k !== "rating100");
}

export type SceneUpdateOutcome = { ok: true } | { ok: false; reason: string; code: "NOT_FOUND" | "BAD_REQUEST" | "READ_ONLY" };

const LABEL = { performer: "Performer", studio: "Studio", tag: "Tag" } as const;

/**
 * Each id with its Catalogue name, or the first id the Catalogue does not have. A Tag no source gives
 * an id has its name for one in StashFlow (`stash/tag-ids.ts`): one of the Scene's own (`stored`) is
 * kept as it is.
 */
async function named(names: CatalogueNames, kind: keyof typeof LABEL, ids: unknown, stored: Named[] = []): Promise<{ ok: true; value: Named[] } | { ok: false; reason: string }> {
  const list = Array.isArray(ids) ? ids.map(String) : ids === undefined || ids === null ? [] : [String(ids)];
  const out: Named[] = [];
  for (const id of list) {
    const own = isSourceId(id) ? undefined : stored.find((t) => t.name === id);
    if (own) {
      out.push(own);
      continue;
    }
    const [name] = looksLikeId(id) ? await names(kind, [id]) : [];
    if (!name) return { ok: false, reason: `No ${LABEL[kind]} in the Catalogue has the id ${id}.` };
    out.push({ id, name });
  }
  return { ok: true, value: out };
}

const textOf = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * Apply StashFlow's `SceneUpdate` to a Local Scene: the details it sends, with their Catalogue
 * ids resolved to names first, so an unknown id saves nothing.
 */
export async function localSceneUpdate(host: Host, sceneId: string, input: Record<string, unknown>, names: CatalogueNames): Promise<SceneUpdateOutcome> {
  const edit: LocalSceneEdit = {};
  const given = (k: string) => input[k] !== undefined && input[k] !== null;
  const title = textOf(input.title);
  const details = textOf(input.details);
  if (title.length > TITLE_MAX) return { ok: false, reason: `Nothing was saved. A title can be ${n(TITLE_MAX)} characters at most; this one is ${n(title.length)}.`, code: "BAD_REQUEST" };
  if (details.length > DETAILS_MAX) return { ok: false, reason: `Nothing was saved. Details can be ${n(DETAILS_MAX)} characters at most; these are ${n(details.length)}.`, code: "BAD_REQUEST" };
  // Empty text is what StashFlow never sends; read it, like a missing key, as "unchanged".
  if (title) edit.title = title;
  if (details) edit.details = details;
  if (textOf(input.date)) edit.date = textOf(input.date);
  if (textOf(input.studio_id)) {
    const r = await named(names, "studio", [textOf(input.studio_id)]);
    if (!r.ok) return { ok: false, reason: `Nothing was saved. ${r.reason}`, code: "NOT_FOUND" };
    edit.studio = r.value[0]!;
  }
  for (const [key, kind] of [["performer_ids", "performer"], ["tag_ids", "tag"]] as const) {
    if (!given(key)) continue;
    const stored = kind === "tag" ? (await new LocalSceneDetailsStore(host.kv).get(sceneId))?.tags : undefined;
    const r = await named(names, kind, input[key], stored);
    if (!r.ok) return { ok: false, reason: `Nothing was saved. ${r.reason}`, code: "NOT_FOUND" };
    if (kind === "performer") edit.performers = r.value;
    else edit.tags = r.value;
  }
  const out = await editLocalScene(host, sceneId, edit);
  if (!out.ok) return { ok: false, reason: `Nothing was saved. ${out.reason}`, code: /cannot be edited/.test(out.reason) ? "READ_ONLY" : /No Local Scene/.test(out.reason) ? "NOT_FOUND" : "BAD_REQUEST" };
  return { ok: true };
}
