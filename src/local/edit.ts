// Editing Local Scenes (spec: "Editing"; grilling decisions 7, 8, 19): the owner corrects a Local
// Scene's details in Ether's console, the Local library page (`page.ts`). Edits are the owner's,
// the same for every Viewer, and only Local Scenes take them: a StashDB Scene's details are
// StashDB's.
//
// **One write for every editor** (`editLocalScene`): it lays the changed details over the stored
// ones (`details.ts`), clears the Guessed mark of each detail it was given (typed again unchanged,
// that confirms it), and upserts the Scene's item from its first Local file (`localSceneItem`; a
// hidden one, whose only file is Missing, stays hidden). The scan never guesses again over stored
// details, so an edit survives rescans, changed files, copies and moves (the Local Scene id is the
// first file's MD5). StashFlow's `SceneUpdate` (ticket 13) goes through the same write with
// Catalogue ids.
//
// **The console editor** works in two steps (ticket 22). Step one (`localEditPickAction`) is a
// Local Scene's Edit button on the page (#120), beside the Scene the Owner sees in the list, and
// remembers the Scene (`local/editing`) until another is picked or Close (`localEditCloseAction`)
// is pressed. Step two is that Scene's `ether.settingsForm`, filled with its stored details
// (`editorValues`, bound from the page's data). Ether 0.3.24's form starts from those values and posts the whole values object, so
// `localEditAction` saves only what differs from the stored details: a field missing, or equal to
// what is stored, is left alone (and stays Guessed); an emptied one (`""`, `[]`) clears it. Studio,
// Performers and Tags are search pickers (`pickers.ts`) whose values are JSON `{id, name}`, which
// Ether shows by the name, pre-filled or picked; a bare StashDB id is read too. Each new id is
// looked up in the Catalogue (StashDB) again; one it does not have is refused with a toast and
// nothing is saved. **Confirm** (`localConfirmAction`) clears every Guessed mark without changing
// a value. A remembered Scene that left the library (removed, folded) is refused and forgotten.

import { KEY_PLACE } from "../catalogue/integration.ts";
import { readApiKey, stashdbFor } from "../catalogue/job.ts";
import { isLocalSceneId, isStashDbId, isThePornDbId } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import type { StashDB } from "../stashdb/client.ts";
import { actionValues, type ActionResult } from "../actions.ts";
import type { Named } from "./auto-fill.ts";
import { GUESS_LABEL, LocalSceneDetailsStore, type Guess, type LocalSceneDetails } from "./details.ts";
import { writeLocalScene } from "./scenes.ts";
import { LocalFileStore } from "./store.ts";

export const LOCAL_EDIT_ACTION = "local-edit";
export const LOCAL_CONFIRM_ACTION = "local-confirm";
export const LOCAL_EDIT_PICK_ACTION = "local-edit-pick";
export const LOCAL_EDIT_CLOSE_ACTION = "local-edit-close";

/** The Local Scene the editor's second step shows: its id, as one KV value. */
const EDITING_KEY = "local/editing";

/**
 * A change to a Local Scene: each detail given replaces the stored one (`null` clears it), each
 * left out stays. Studio, Performers and Tags are Catalogue records, already resolved.
 */
export interface LocalSceneEdit {
  title?: string;
  date?: string | null;
  details?: string | null;
  studio?: Named | null;
  performers?: Named[];
  tags?: Named[];
}

export type EditOutcome = { ok: true; details: LocalSceneDetails } | { ok: false; reason: string };

const fail = (text: string): ActionResult => ({ toast: { text, kind: "error" }, refresh: false });

/** Why a Scene id cannot be edited, or null when it is a Local Scene's. */
function notEditable(id: string): string | null {
  if (isLocalSceneId(id)) return null;
  if (isStashDbId(id)) return "Scenes from StashDB cannot be edited: their details are StashDB's.";
  if (isThePornDbId(id)) return "Scenes from ThePornDB cannot be edited: their details are ThePornDB's.";
  return `No Local Scene has the id ${id}.`;
}

/** A `YYYY-MM-DD` that is a real day. */
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/**
 * Apply an edit to a Local Scene, the one write every editor goes through: the stored details
 * change, the edited details stop being Guessed, and the Scene's item is written again.
 * `confirm` also clears every other Guessed mark.
 */
export async function editLocalScene(host: Host, sceneId: string, edit: LocalSceneEdit, options: { confirm?: boolean } = {}): Promise<EditOutcome> {
  const refused = notEditable(sceneId);
  if (refused) return { ok: false, reason: refused };
  if (edit.title !== undefined && !edit.title.trim()) return { ok: false, reason: "A Local Scene needs a title." };
  if (edit.date && !isDate(edit.date)) return { ok: false, reason: `"${edit.date}" is not a date: type it as YYYY-MM-DD.` };
  const store = new LocalSceneDetailsStore(host.kv);
  const before = await store.get(sceneId);
  const files = new LocalFileStore(host.kv);
  const [file] = await files.forScene(sceneId);
  // A Local Scene whose only file is Missing is hidden but kept (ticket 08): it stays editable,
  // and stays hidden.
  const missing = file ? null : (await files.all()).find((r) => r.state === "missing" && r.sceneId === sceneId);
  if (!before || !(file || missing)) return { ok: false, reason: `No Local Scene has the id ${sceneId}.` };

  const next: LocalSceneDetails = { ...before, performers: [...before.performers] };
  const touched = new Set<Guess>();
  if (edit.title !== undefined) (next.title = edit.title.trim()), touched.add("title");
  if (edit.date !== undefined) {
    if (edit.date) next.date = edit.date;
    else delete next.date;
    touched.add("date");
  }
  if (edit.details !== undefined) {
    if (edit.details?.trim()) next.details = edit.details.trim();
    else delete next.details;
    touched.add("details");
  }
  if (edit.studio !== undefined) {
    if (edit.studio) next.studio = edit.studio;
    else delete next.studio;
    touched.add("studio");
  }
  if (edit.performers !== undefined) (next.performers = unique(edit.performers)), touched.add("performers");
  if (edit.tags !== undefined) {
    if (edit.tags.length > 0) next.tags = unique(edit.tags);
    else delete next.tags;
    touched.add("tags");
  }
  next.guessed = options.confirm ? [] : before.guessed.filter((g) => !touched.has(g));
  // StashFlow may cache a Scene by its `updated_at` (live trial 2026-11-27).
  next.editedAt = Date.now();

  await store.put(sceneId, next);
  await writeLocalScene(host, file ?? missing!, { details: next, hidden: !file });
  return { ok: true, details: next };
}

const unique = (list: Named[]) => [...new Map(list.map((x) => [x.id, x])).values()];

/** A form field's text: null when left empty. */
function text(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : v === undefined || v === null ? "" : String(v).trim();
  return s === "" ? null : s;
}

/** A `multiSelect` field's Catalogue ids, as Ether posts it (an array of `pickerValue`s); null for anything else. */
function entries(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const ids = v.map((s) => (typeof s === "string" ? idOf(s) : null));
  return ids.every((id): id is string => id !== null) ? ids : null;
}

/** An id that can be a Catalogue record's: never a Local Scene's, and nothing that is not an id. */
export const looksLikeId = (id: string) => /^[A-Za-z0-9-]{1,64}$/.test(id) && !isLocalSceneId(id);

/**
 * A Catalogue record as a picker's value: JSON with its id and name. Ether 0.3.24 shows a select's
 * or multiSelect's JSON value by its `name`, so a pre-filled one reads as the name, not the id.
 */
export const pickerValue = (x: Named) => JSON.stringify({ id: x.id, name: x.name });

/** The Catalogue id a picker posted (a `pickerValue`); null for anything else. */
function idOf(value: string): string | null {
  try {
    const id: unknown = (JSON.parse(value) as { id?: unknown })?.id;
    return typeof id === "string" && id !== "" ? id : null;
  } catch {
    return null;
  }
}

/** The Catalogue records a Local Scene's details name, and the editor form field that picks each (`pickers.ts`). */
export type CatalogueKind = "studio" | "performer" | "tag";
export const CATALOGUE_KINDS: Record<CatalogueKind, { field: "studio" | "performers" | "tags"; label: string }> = {
  studio: { field: "studio", label: "Studio" },
  performer: { field: "performers", label: "Performer" },
  tag: { field: "tags", label: "Tag" },
};

/** Each picked id as its Catalogue record, or the first id the Catalogue does not have. */
async function fromCatalogue(db: StashDB, kind: CatalogueKind, ids: string[]): Promise<{ ok: true; value: Named[] } | { ok: false; reason: string }> {
  const out: Named[] = [];
  for (const id of ids) {
    const found = !looksLikeId(id) ? null : kind === "studio" ? await db.studio(id) : kind === "performer" ? await db.performer(id) : await db.tag(id);
    if (!found) return { ok: false, reason: `No ${CATALOGUE_KINDS[kind].label} in the Catalogue has the id ${id}.` };
    out.push({ id: found.id, name: found.name });
  }
  return { ok: true, value: out };
}

async function stashdbOf(host: Host, given?: StashDB): Promise<StashDB | null> {
  if (given) return given;
  const key = await readApiKey(host);
  return key ? stashdbFor(host, key) : null;
}

/** The Local Scene the editor shows, or null. */
export async function editingScene(host: Host): Promise<string | null> {
  try {
    return (await host.kv.get(EDITING_KEY)) || null;
  } catch {
    return null;
  }
}

/** Forget the editor's Scene, if it is still this one. */
async function forget(host: Host, sceneId: string): Promise<void> {
  if ((await editingScene(host)) === sceneId) await host.kv.delete(EDITING_KEY);
}

/**
 * A Local Scene in the library now (a Local file, or a Missing one through the wait), with its
 * stored details; or why it is not one.
 */
async function localSceneNow(host: Host, id: string): Promise<{ ok: true; details: LocalSceneDetails } | { ok: false; reason: string }> {
  const refused = notEditable(id);
  if (refused) return { ok: false, reason: refused };
  const files = new LocalFileStore(host.kv);
  const [details, withFiles, withMissing] = await Promise.all([new LocalSceneDetailsStore(host.kv).get(id), files.scenesWithFiles([id]), files.scenesWithMissing([id])]);
  if (!details) return { ok: false, reason: `No Local Scene has the id ${id}.` };
  if (!withFiles.has(id) && !withMissing.has(id)) return { ok: false, reason: `"${details.title}" is no longer in the library: its files were removed, or StashDB or ThePornDB came to know it. Pick another Scene.` };
  return { ok: true, details };
}

/**
 * The Scene a form or button posted (`scene`), else the editor's, checked to be a Local Scene in
 * the library. One that is not is forgotten.
 */
async function sceneOf(host: Host, v: Record<string, unknown>): Promise<{ ok: true; id: string; details: LocalSceneDetails } | { ok: false; result: ActionResult }> {
  const id = text(v.scene) ?? (await editingScene(host));
  if (!id) return { ok: false, result: fail("Pick the Local Scene to change.") };
  const now = await localSceneNow(host, id);
  if (now.ok) return { ok: true, id, details: now.details };
  await forget(host, id);
  return { ok: false, result: { toast: { text: now.reason, kind: "error" }, refresh: true } };
}

/** The editor form's values for a Local Scene: its stored details, as the form shows them. */
export function editorValues(sceneId: string, d: LocalSceneDetails) {
  return {
    scene: sceneId,
    title: d.title,
    date: d.date ?? "",
    details: d.details ?? "",
    studio: d.studio ? pickerValue(d.studio) : "",
    performers: d.performers.map(pickerValue),
    tags: (d.tags ?? []).map(pickerValue),
  };
}

/** Step one (`/ether/action/local-edit-pick`): the Local Scene the editor shows next. */
export async function localEditPickAction(host: Host, body: unknown): Promise<ActionResult> {
  const id = text(actionValues(body).scene);
  if (!id) return fail("Pick the Local Scene to change.");
  const now = await localSceneNow(host, id);
  if (!now.ok) return fail(now.reason);
  await host.kv.put(EDITING_KEY, id);
  return { toast: { text: `Editing "${now.details.title}".`, kind: "info" }, refresh: true };
}

/** The editor's Close button (`/ether/action/local-edit-close`): the editor closes. */
export async function localEditCloseAction(host: Host): Promise<ActionResult> {
  await host.kv.delete(EDITING_KEY);
  return { toast: { text: "Editor closed.", kind: "info" }, refresh: true };
}

/** What an edit changed, for the toast. */
function changedList(edit: LocalSceneEdit): string {
  const names: string[] = [];
  if (edit.title !== undefined) names.push("title");
  if (edit.date !== undefined) names.push("date");
  if (edit.details !== undefined) names.push("details");
  if (edit.studio !== undefined) names.push("Studio");
  if (edit.performers !== undefined) names.push("Performers");
  if (edit.tags !== undefined) names.push("Tags");
  return names.join(", ");
}

const sameIds = (a: string[], b: Named[]) => a.length === b.length && a.every((id, i) => id === b[i]!.id);

/**
 * The Studio, Performers and Tags the form posted, compared with the stored ones: only those that
 * differ go into the edit (`""`/`[]` clears). Records already stored keep their stored names; the
 * others are looked up in StashDB. Only the pickers' own values (`pickerValue`) are taken.
 */
async function recordChanges(
  host: Host,
  v: Record<string, unknown>,
  before: LocalSceneDetails,
  stashdb: StashDB | undefined,
): Promise<{ ok: true; edit: Pick<LocalSceneEdit, "studio" | "performers" | "tags"> } | { ok: false; reason: string }> {
  const has = (key: string) => key in v;
  const unpicked = (what: string) => ({ ok: false as const, reason: `Nothing was saved. Pick ${what} from the search results.` });
  const studioText = has("studio") ? text(v.studio) : undefined;
  const studioId = studioText ? idOf(studioText) : studioText;
  if (studioText && !studioId) return unpicked("the Studio");
  const lists = { performer: has("performers") ? entries(v.performers) : undefined, tag: has("tags") ? entries(v.tags) : undefined };
  if (lists.performer === null) return unpicked("Performers");
  if (lists.tag === null) return unpicked("Tags");

  const stored = { performer: before.performers, tag: before.tags ?? [] };
  const studioChanged = studioId !== undefined && studioId !== (before.studio?.id ?? null);
  const changed = (kind: "performer" | "tag") => lists[kind] !== undefined && !sameIds(lists[kind]!, stored[kind]);
  const known = new Map([...before.performers, ...(before.tags ?? []), ...(before.studio ? [before.studio] : [])].map((x) => [x.id, x]));
  const newIds = [...(studioChanged && studioId ? [studioId] : []), ...(["performer", "tag"] as const).flatMap((k) => (changed(k) ? lists[k]! : []))].filter((id) => !known.has(id));
  const db = newIds.length > 0 ? await stashdbOf(host, stashdb) : null;
  if (newIds.length > 0 && !db) return { ok: false, reason: `Add your StashDB API key on ${KEY_PLACE} first: Studio, Performers and Tags are looked up there.` };
  const resolve = async (kind: CatalogueKind, ids: string[]) => {
    const out: Named[] = [];
    for (const id of ids) {
      const had = known.get(id);
      if (had) out.push(had);
      else {
        const r = await fromCatalogue(db!, kind, [id]);
        if (!r.ok) return r;
        out.push(r.value[0]!);
      }
    }
    return { ok: true as const, value: out };
  };

  const edit: Pick<LocalSceneEdit, "studio" | "performers" | "tags"> = {};
  if (studioChanged) {
    if (!studioId) edit.studio = null;
    else {
      const r = await resolve("studio", [studioId]);
      if (!r.ok) return { ok: false, reason: `Nothing was saved. ${r.reason}` };
      edit.studio = r.value[0]!;
    }
  }
  for (const kind of ["performer", "tag"] as const) {
    if (!changed(kind)) continue;
    const r = await resolve(kind, lists[kind]!);
    if (!r.ok) return { ok: false, reason: `Nothing was saved. ${r.reason}` };
    if (kind === "performer") edit.performers = r.value;
    else edit.tags = r.value;
  }
  return { ok: true, edit };
}

/**
 * Step two (`/ether/action/local-edit`, `{params: {values}}`): the pre-filled form of the Scene,
 * posted whole. Each field that differs from the stored detail is saved; missing or unchanged ones
 * are left alone, emptied ones cleared. A Local Scene needs a title.
 */
export async function localEditAction(host: Host, body: unknown, options: { stashdb?: StashDB } = {}): Promise<ActionResult> {
  const v = actionValues(body);
  const scene = await sceneOf(host, v);
  if (!scene.ok) return scene.result;
  const before = scene.details;
  const has = (key: string) => key in v;

  const edit: LocalSceneEdit = {};
  if (has("title")) {
    const title = text(v.title);
    if (!title) return fail("A Local Scene needs a title.");
    if (title !== before.title) edit.title = title;
  }
  for (const key of ["date", "details"] as const) {
    if (!has(key)) continue;
    const typed = text(v[key]);
    if (typed !== (before[key] ?? null)) edit[key] = typed;
  }

  const records = await recordChanges(host, v, before, options.stashdb);
  if (!records.ok) return fail(records.reason);
  Object.assign(edit, records.edit);
  if (Object.keys(edit).length === 0) return fail("Nothing to save: no detail differs from what is stored.");

  const out = await editLocalScene(host, scene.id, edit);
  if (!out.ok) return fail(`Nothing was saved. ${out.reason}`);
  return { toast: { text: `Saved the ${changedList(edit)} of "${out.details.title}".`, kind: "success" }, refresh: true };
}

/** Confirm (`/ether/action/local-confirm`, the editor's button): every Guessed detail confirmed as it is. */
export async function localConfirmAction(host: Host, body: unknown): Promise<ActionResult> {
  const scene = await sceneOf(host, actionValues(body));
  if (!scene.ok) return scene.result;
  const guessed = scene.details.guessed;
  const out = await editLocalScene(host, scene.id, {}, { confirm: true });
  if (!out.ok) return fail(out.reason);
  if (guessed.length === 0) return { toast: { text: `"${out.details.title}" had no Guessed details.`, kind: "info" }, refresh: false };
  return { toast: { text: `Confirmed the ${guessed.map((g) => GUESS_LABEL[g]).join(", ")} of "${out.details.title}".`, kind: "success" }, refresh: true };
}
