// The console editor for Local Scenes (local library ticket 12): the Local library page lists
// Local Scenes, and its forms edit one (picked by its Edit button; title, date and details as text; Studio,
// Performers and Tags from search pickers, ticket 21) or confirm its Guessed details. Driven through the
// plugin as Ether sees it (MemoryHost, FakeStashDB, the folders fake): the form's post, the toast
// it answers, the page, and the Scene as StashFlow and Ether show it.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { LOCAL_CONFIRM_ACTION, LOCAL_EDIT_ACTION, LOCAL_EDIT_CLOSE_ACTION, LOCAL_EDIT_PICK_ACTION, localConfirmAction, localEditAction } from "../src/local/edit.ts";
import { localRemoveAction } from "../src/local/ignored.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import type { Option } from "../src/catalogue/scope-options.ts";
import { LOCAL_LIBRARY_PAGE, LOCAL_LIBRARY_SPEC, localLibraryPage } from "../src/local/page.ts";
import { localScanStep } from "../src/local/scan.ts";
import { handle } from "../src/plugin.ts";
import { answer } from "../src/stash/graphql.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { facetFilter, httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { checkSpecStrings, validatePluginSpec } from "./viewspec.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
const en: Record<string, string> = manifest.ether.strings.en;

const ROOT = "/Volumes/media/own";
const MD5 = "9e107d9d372bb6826bd81d3542a419d6";
const LOCAL = `local-${MD5}`;
const FILE = "Brazzers Exxtra - 2024-03-15 - Nomi Carter - Pool Day.mp4";
const STASHDB_SCENE = "11111111-1111-4111-8111-111111111111";

const performer = (id: string, name: string, aliases: string[] = []) => ({
  as: null,
  performer: { id, name, aliases, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null },
});

/** A Catalogue Scene (StashDB's) that makes its Studio, Performers and Tags known. */
const catalogueScene = (): StashScene =>
  ({
    id: STASHDB_SCENE,
    title: "Garden Party",
    release_date: "2023-01-01",
    production_date: null,
    duration: 1800,
    code: null,
    director: null,
    details: null,
    deleted: false,
    created: "2026-11-01T00:00:00Z",
    updated: "2026-11-01T00:00:00Z",
    urls: [],
    studio: { id: "5b0c2b1e-0000-4000-8000-000000000004", name: "Brazzers Exxtra", parent: null },
    performers: [performer("5b0c2b1e-0000-4000-8000-000000000003", "Nomi Carter", ["Naomi Carter"]), performer("5b0c2b1e-0000-4000-8000-000000000001", "Kira Noir")],
    tags: [
      { id: "5b0c2b1e-0000-4000-8000-000000000008", name: "Pool" },
      { id: "5b0c2b1e-0000-4000-8000-000000000007", name: "Outdoors" },
    ],
    images: [],
  }) as unknown as StashScene;

const video = (more: Partial<FakeFile> = {}): FakeFile => ({
  size: 700_000_000,
  mtime: 1_732_000_000,
  md5: MD5,
  video: { durationSec: 1260, width: 1280, height: 720 },
  ...more,
});

const values = (item: KindItemInput, field: string): string[] => {
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? (x as { name: string }).name : String(x)));
};

function setup(files: Record<string, FakeFile> = { "Brazzers Exxtra - 2024-03-15 - Nomi Carter - Pool Day.mp4": video() }) {
  const host = new MemoryHost({ folders: { [ROOT]: files } });
  const h = host as unknown as Record<string, unknown>;
  h.settings = { get: () => ({}) };
  h.kinds = {
    ...host.kinds,
    browse: (_kind: string, q: KindBrowseQuery) => {
      const list = host.storedItems("scene").filter(facetFilter(q, values));
      return { items: list.slice(0, q.limit ?? 200), total: list.length };
    },
  };
  h.frontend = { streamURL: (ref: string) => ({ url: `/stash/.ether-media/ticket-for-${ref.split(":").at(-1)}` }) };
  const db = new FakeStashDB();
  db.scenes = [catalogueScene()];
  return { host, db };
}
type Ctx = ReturnType<typeof setup>;

async function scan(ctx: Ctx) {
  for (let i = 0; i < 50; i++) if ((await localScanStep(ctx.host, { stashdb: ctx.db })).done) return;
  throw new Error("the scan did not finish");
}

/** The editor form's post, as Ether's page form sends it. */
const edit = (ctx: Ctx, values: Record<string, unknown>) => localEditAction(ctx.host, { params: { values } }, { stashdb: ctx.db });
const confirm = (ctx: Ctx, scene: string) => localConfirmAction(ctx.host, { params: { values: { scene } } });

const SCENE_QUERY = `query FindScene($id: ID) { findScene(id: $id) { id title date details studio { id name } performers { id name }
  tags { name } } }`;

/** The Scene as StashFlow shows it. */
async function shown(ctx: Ctx, id = LOCAL): Promise<Record<string, any>> {
  const r = (await answer(ctx.host, { operationName: "FindScene", query: SCENE_QUERY, variables: { id } }, { stashdb: ctx.db, viewer: "7", names: async () => [] })) as {
    data?: { findScene: Record<string, any> | null };
    errors?: unknown;
  };
  assert.equal(r.errors, undefined);
  const scene = r.data!.findScene!;
  const named = (x: { id: string; name: string } | null) => (x ? { id: x.id, name: x.name } : null);
  return {
    ...scene,
    studio: named(scene.studio),
    performers: (scene.performers as { id: string; name: string }[]).map(named),
    tags: (scene.tags as { name: string }[]).map((t) => t.name),
  };
}

const item = (ctx: Ctx, id = LOCAL) => ctx.host.storedItems("scene").find((i) => i.id === id)!;
const guessed = (ctx: Ctx, id = LOCAL) => values(item(ctx, id), "guessed");

describe("saving an edit", () => {
  it("updates the Local Scene's title, date and details in StashFlow and Ether", async () => {
    const ctx = setup();
    await scan(ctx);
    const r = await edit(ctx, { scene: LOCAL, title: "Pool Day at Noon", date: "2024-03-16", details: "Shot in the garden." });
    assert.equal(r.toast.kind, "success");
    assert.equal(r.refresh, true);
    const scene = await shown(ctx);
    assert.deepEqual({ title: scene.title, date: scene.date, details: scene.details }, { title: "Pool Day at Noon", date: "2024-03-16", details: "Shot in the garden." });
    assert.equal(item(ctx).title, "Pool Day at Noon");
  });
});

/**
 * A picker's choices, as Ether asks `/ether/options/{key}?q=` while the owner types; the add-on
 * asks StashDB with the saved key, over the host's fetch.
 */
async function choices(ctx: Ctx, key: string, q: string): Promise<Option[] | null> {
  ctx.host.secrets.set(API_KEY_SECRET, "key");
  (ctx.host as unknown as { http: unknown }).http = httpOf(stashdbFetch(ctx.db));
  const r = await handle({ method: "GET", path: `/ether/options/${key}`, query: { q } }, ctx.host);
  return r.status === 200 ? (r.body as unknown as Option[]) : null;
}
const picked = (list: { value: string; label: string }[] | null) => (list ?? []).map(({ value, label }) => ({ value, label }));
/** A Catalogue record as a picker's value: JSON with its name, which Ether shows as the name. */
const rec = (id: string, name: string) => JSON.stringify({ id, name });

describe("the pickers", () => {
  it("list Catalogue Studios, Performers and Tags by name, each by its StashDB id and name, and no None", async () => {
    const ctx = setup();
    assert.deepEqual(picked(await choices(ctx, "studio", "brazz")), [{ value: rec("5b0c2b1e-0000-4000-8000-000000000004", "Brazzers Exxtra"), label: "Brazzers Exxtra" }]);
    assert.deepEqual(picked(await choices(ctx, "performers", "kira")), [{ value: rec("5b0c2b1e-0000-4000-8000-000000000001", "Kira Noir"), label: "Kira Noir" }]);
    assert.deepEqual(picked(await choices(ctx, "tags", "pool")), [{ value: rec("5b0c2b1e-0000-4000-8000-000000000008", "Pool"), label: "Pool" }]);
  });

  it("list nothing from the Catalogue that does not match", async () => {
    const ctx = setup();
    assert.deepEqual(picked(await choices(ctx, "studio", "zzz")), []);
  });
});

type Answer = { toast: { text: string; kind: string }; refresh?: boolean };
/** A page form's or button's post, through the plugin as Ether sends it. */
async function post(ctx: Ctx, action: string, values: Record<string, unknown>): Promise<Answer> {
  ctx.host.secrets.set(API_KEY_SECRET, "key");
  (ctx.host as unknown as { http: unknown }).http = httpOf(stashdbFetch(ctx.db));
  return (await handle({ method: "POST", path: `/ether/action/${action}`, body: { params: { values } } }, ctx.host)).body as unknown as Answer;
}
const pick = (ctx: Ctx, scene: string) => post(ctx, LOCAL_EDIT_PICK_ACTION, { scene });

/** The editor's second step as the page draws it, or null before a Scene is picked. */
async function form(ctx: Ctx) {
  const [f] = (await localLibraryPage(ctx.host)).data.editing;
  return f ?? null;
}
/** What the owner sees in a field: text as it is, a picked record by its name (Ether shows a JSON value's `name`). */
const seen = (v: unknown): unknown => (Array.isArray(v) ? v.map(seen) : typeof v === "string" && v.startsWith("{") ? (JSON.parse(v) as { name: string }).name : v);
const seenForm = async (ctx: Ctx) => {
  const f = await form(ctx);
  return f && Object.fromEntries(Object.entries(f.values).filter(([k]) => k !== "scene").map(([k, v]) => [k, seen(v)]));
};
/** Save the pre-filled form with some fields changed: Ether posts the whole values object. */
async function save(ctx: Ctx, changes: Record<string, unknown>): Promise<Answer> {
  const f = await form(ctx);
  assert.ok(f, "no Scene is picked");
  return post(ctx, LOCAL_EDIT_ACTION, { ...f.values, ...changes });
}

describe("picking the Scene first", () => {
  it("is each Local Scene's Edit button: it posts the row's id, and Close closes the editor", async () => {
    const ctx = setup();
    await scan(ctx);
    const page = await localLibraryPage(ctx.host);
    const scenes = JSON.stringify(page.spec.body);
    assert.match(scenes, /"action":"local-edit-pick","params":\{"scene":\{"\$":"id"\}\}/);
    // As Ether posts a row's button: its params, not a form's values.
    const r = (await handle({ method: "POST", path: `/ether/action/${LOCAL_EDIT_PICK_ACTION}`, body: { params: { scene: LOCAL } } }, ctx.host)).body as unknown as Answer;
    assert.equal(r.toast.kind, "info", r.toast.text);
    assert.ok(await form(ctx));
    await handle({ method: "POST", path: `/ether/action/${LOCAL_EDIT_CLOSE_ACTION}`, body: { params: { scene: LOCAL } } }, ctx.host);
    assert.equal(await form(ctx), null);
  });

  it("shows no form before a Scene is picked", async () => {
    const ctx = setup();
    await scan(ctx);
    assert.equal(await form(ctx), null);
  });

  it("shows the picked Scene's form filled with its current details, names and not ids", async () => {
    const ctx = setup();
    await scan(ctx);
    const r = await pick(ctx, LOCAL);
    assert.equal(r.toast.kind, "info", r.toast.text);
    assert.equal(r.refresh, true);
    assert.deepEqual(await seenForm(ctx), {
      title: "Brazzers Exxtra - 2024-03-15 - Nomi Carter - Pool Day",
      date: "2024-03-15",
      details: "",
      studio: "Brazzers Exxtra",
      performers: ["Nomi Carter"],
      tags: [],
    });
    assert.match((await localLibraryPage(ctx.host)).data.editNote, /Brazzers Exxtra - 2024-03-15 - Nomi Carter - Pool Day/);
  });

  it("refuses a StashDB Scene or an id no Local Scene has", async () => {
    const ctx = setup();
    await scan(ctx);
    assert.match((await pick(ctx, STASHDB_SCENE)).toast.text, /Scenes from StashDB cannot be edited/);
    assert.match((await pick(ctx, `local-${"b".repeat(32)}`)).toast.text, /No Local Scene has the id/);
    assert.equal(await form(ctx), null);
  });

  it("saves nothing when the form is sent unchanged, and keeps the Guessed marks", async () => {
    const ctx = setup();
    await scan(ctx);
    await pick(ctx, LOCAL);
    const r = await save(ctx, {});
    assert.equal(r.toast.kind, "error");
    assert.match(r.toast.text, /Nothing to save/);
    assert.deepEqual(guessed(ctx), ["Title", "Date", "Studio", "Performers"]);
  });

  it("saves a changed field, and leaves the untouched ones and their Guessed marks as they are", async () => {
    const ctx = setup();
    await scan(ctx);
    await pick(ctx, LOCAL);
    const r = await save(ctx, { title: "Pool Day at Noon", tags: [rec("5b0c2b1e-0000-4000-8000-000000000008", "Pool")] });
    assert.equal(r.toast.kind, "success", r.toast.text);
    assert.match(r.toast.text, /Saved the title, Tags of "Pool Day at Noon"/);
    const scene = await shown(ctx);
    assert.deepEqual(
      { title: scene.title, date: scene.date, studio: scene.studio, performers: scene.performers, tags: scene.tags },
      { title: "Pool Day at Noon", date: "2024-03-15", studio: { id: "5b0c2b1e-0000-4000-8000-000000000004", name: "Brazzers Exxtra" }, performers: [{ id: "5b0c2b1e-0000-4000-8000-000000000003", name: "Nomi Carter" }], tags: ["Pool"] },
    );
    assert.deepEqual(guessed(ctx), ["Date", "Studio", "Performers"]);
    assert.deepEqual(await seenForm(ctx), { title: "Pool Day at Noon", date: "2024-03-15", details: "", studio: "Brazzers Exxtra", performers: ["Nomi Carter"], tags: ["Pool"] });
  });

  it("clears an emptied field, and refuses an emptied title", async () => {
    const ctx = setup();
    await scan(ctx);
    await pick(ctx, LOCAL);
    assert.equal((await save(ctx, { details: "Shot in the garden." })).toast.kind, "success");
    const r = await save(ctx, { date: "", details: "", studio: "", performers: [] });
    assert.equal(r.toast.kind, "success", r.toast.text);
    const scene = await shown(ctx);
    assert.deepEqual({ date: scene.date, details: scene.details, studio: scene.studio, performers: scene.performers }, { date: null, details: null, studio: null, performers: [] });
    assert.deepEqual(guessed(ctx), ["Title"]);
    assert.match((await save(ctx, { title: "" })).toast.text, /needs a title/);
  });

  it("adds a Performer picked from the search to the ones already there", async () => {
    const ctx = setup();
    await scan(ctx);
    await pick(ctx, LOCAL);
    const added = picked(await choices(ctx, "performers", "kira"))[0]!.value;
    const f = (await form(ctx))!;
    assert.equal((await save(ctx, { performers: [...(f.values.performers as string[]), added] })).toast.kind, "success");
    assert.deepEqual((await shown(ctx)).performers, [
      { id: "5b0c2b1e-0000-4000-8000-000000000003", name: "Nomi Carter" },
      { id: "5b0c2b1e-0000-4000-8000-000000000001", name: "Kira Noir" },
    ]);
  });

  it("confirms the picked Scene's Guessed details with its button", async () => {
    const ctx = setup();
    await scan(ctx);
    await pick(ctx, LOCAL);
    const f = (await form(ctx))!;
    const r = await post(ctx, LOCAL_CONFIRM_ACTION, { scene: f.scene });
    assert.equal(r.toast.kind, "success", r.toast.text);
    assert.deepEqual(guessed(ctx), []);
  });

  it("refuses a Scene no longer in the library with a toast, and forgets it", async () => {
    const ctx = setup();
    await scan(ctx);
    await pick(ctx, LOCAL);
    const values = (await form(ctx))!.values;
    assert.equal((await localRemoveAction(ctx.host, { params: { values: { file: LOCAL } } }, { stashdb: ctx.db })).toast.kind, "success");
    assert.equal(await form(ctx), null);
    for (const r of [await post(ctx, LOCAL_EDIT_ACTION, { ...values, title: "Too late" }), await post(ctx, LOCAL_CONFIRM_ACTION, { scene: LOCAL })]) {
      assert.equal(r.toast.kind, "error");
      assert.match(r.toast.text, /no longer in the library/);
    }
    assert.deepEqual((await localLibraryPage(ctx.host)).data.editing, [], "no editor on the page");
  });
});

describe("Studio, Performers and Tags", () => {
  it("are saved as the picked Catalogue records, and StashFlow links them", async () => {
    const ctx = setup({ "untitled clip.mp4": video() });
    await scan(ctx);
    const r = await edit(ctx, { scene: LOCAL, studio: rec("5b0c2b1e-0000-4000-8000-000000000004", "Brazzers Exxtra"), performers: [rec("5b0c2b1e-0000-4000-8000-000000000001", "Kira Noir"), rec("5b0c2b1e-0000-4000-8000-000000000003", "Nomi Carter")], tags: [rec("5b0c2b1e-0000-4000-8000-000000000008", "Pool"), rec("5b0c2b1e-0000-4000-8000-000000000007", "Outdoors")] });
    assert.equal(r.toast.kind, "success", r.toast.text);
    const scene = await shown(ctx);
    assert.deepEqual(scene.studio, { id: "5b0c2b1e-0000-4000-8000-000000000004", name: "Brazzers Exxtra" });
    assert.deepEqual(scene.performers, [
      { id: "5b0c2b1e-0000-4000-8000-000000000001", name: "Kira Noir" },
      { id: "5b0c2b1e-0000-4000-8000-000000000003", name: "Nomi Carter" },
    ]);
    assert.deepEqual(scene.tags, ["Pool", "Outdoors"]);
    assert.deepEqual(values(item(ctx), "studio"), ["Brazzers Exxtra"]);
  });

  it("refuse an id the Catalogue does not have, and save nothing", async () => {
    const ctx = setup();
    await scan(ctx);
    const before = await shown(ctx);
    for (const more of [{ studio: rec("5b0c2b1e-0000-4000-8000-000000000005", "Nope") }, { performers: [rec("5b0c2b1e-0000-4000-8000-000000000001", "Kira Noir"), rec("5b0c2b1e-0000-4000-8000-000000000002", "Nobody")] }, { tags: [rec("5b0c2b1e-0000-4000-8000-000000000008", "Pool"), rec("5b0c2b1e-0000-4000-8000-000000000006", "Nope")] }]) {
      const r = await edit(ctx, { scene: LOCAL, title: "New title", ...more });
      assert.equal(r.toast.kind, "error");
      assert.match(r.toast.text, /Nothing was saved\. No (Studio|Performer|Tag) in the Catalogue has the id/);
    }
    assert.deepEqual(await shown(ctx), before);
  });

  it("refuse anything but a picked search result: a bare id, a typed name, a single string", async () => {
    const ctx = setup();
    await scan(ctx);
    const before = await shown(ctx);
    for (const more of [{ studio: "5b0c2b1e-0000-4000-8000-000000000004" }, { studio: "Brazzers Exxtra" }, { performers: ["5b0c2b1e-0000-4000-8000-000000000001"] }, { tags: rec("5b0c2b1e-0000-4000-8000-000000000008", "Pool") }]) {
      const r = await edit(ctx, { scene: LOCAL, title: "New title", ...more });
      assert.equal(r.toast.kind, "error", JSON.stringify(more));
      assert.match(r.toast.text, /Nothing was saved\. Pick (the Studio|Performers|Tags) from the search results/);
    }
    assert.deepEqual(await shown(ctx), before);
  });

  it("can be cleared by emptying the field", async () => {
    const ctx = setup();
    await scan(ctx);
    assert.equal((await edit(ctx, { scene: LOCAL, studio: "", performers: [] })).toast.kind, "success");
    const scene = await shown(ctx);
    assert.equal(scene.studio, null);
    assert.deepEqual(scene.performers, []);
  });
});

describe("Guessed marks", () => {
  it("are cleared for each edited detail, and kept for the others", async () => {
    const ctx = setup();
    await scan(ctx);
    assert.deepEqual(guessed(ctx), ["Title", "Date", "Studio", "Performers"]);
    await edit(ctx, { scene: LOCAL, title: "Pool Day", performers: [rec("5b0c2b1e-0000-4000-8000-000000000001", "Kira Noir")] });
    assert.deepEqual(guessed(ctx), ["Date", "Studio"]);
  });

  it("are all cleared by Confirm, without changing a value", async () => {
    const ctx = setup();
    await scan(ctx);
    const before = await shown(ctx);
    const r = await confirm(ctx, LOCAL);
    assert.equal(r.toast.kind, "success");
    assert.match(r.toast.text, /Confirmed the Title, Date, Studio, Performers/);
    assert.deepEqual(guessed(ctx), []);
    // Only its updated_at moves: a Confirm is an edit.
    assert.deepEqual({ ...(await shown(ctx)), updated_at: undefined }, { ...before, updated_at: undefined });
  });
});

describe("Scenes from StashDB", () => {
  it("cannot be edited or confirmed", async () => {
    const ctx = setup();
    await scan(ctx);
    for (const r of [await edit(ctx, { scene: STASHDB_SCENE, title: "Mine now" }), await confirm(ctx, STASHDB_SCENE)]) {
      assert.equal(r.toast.kind, "error");
      assert.match(r.toast.text, /Scenes from StashDB cannot be edited/);
    }
  });
});

describe("edits", () => {
  it("survive a rescan of the changed file", async () => {
    const ctx = setup();
    await scan(ctx);
    await edit(ctx, { scene: LOCAL, title: "My title", tags: [rec("5b0c2b1e-0000-4000-8000-000000000008", "Pool")], details: "Mine." });
    ctx.host.fakeFolders!.tree[ROOT]![FILE] = video({ mtime: 1_732_100_000 });
    await scan(ctx);
    const scene = await shown(ctx);
    assert.deepEqual({ title: scene.title, tags: scene.tags, details: scene.details }, { title: "My title", tags: ["Pool"], details: "Mine." });
    assert.deepEqual(guessed(ctx), ["Date", "Studio", "Performers"]);
  });

  it("survive a move: the same file under another name keeps them", async () => {
    const ctx = setup();
    await scan(ctx);
    await edit(ctx, { scene: LOCAL, title: "My title" });
    delete ctx.host.fakeFolders!.tree[ROOT]![FILE];
    ctx.host.fakeFolders!.tree[ROOT]!["sorted/pool.mp4"] = video();
    await scan(ctx);
    assert.equal((await shown(ctx)).title, "My title");
  });

  it("are saved on a hidden Local Scene, whose only file is Missing, which stays hidden", async () => {
    // Ten other files, so one going is under the 10% a scan may lose (ticket 08).
    const others = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`other ${i}.mp4`, video({ md5: i.toString(16).padStart(32, "a") })]));
    const ctx = setup({ [FILE]: video(), ...others });
    await scan(ctx);
    delete ctx.host.fakeFolders!.tree[ROOT]![FILE];
    await scan(ctx);
    assert.deepEqual(values(item(ctx), "localFile"), ["no"]);
    assert.equal((await edit(ctx, { scene: LOCAL, title: "Kept for later" })).toast.kind, "success");
    assert.equal(item(ctx).title, "Kept for later");
    assert.deepEqual(values(item(ctx), "localFile"), ["no"]);
  });

  it("are the same for every Viewer", async () => {
    const ctx = setup();
    await scan(ctx);
    await edit(ctx, { scene: LOCAL, title: "My title" });
    const r = (await answer(ctx.host, { operationName: "FindScene", query: SCENE_QUERY, variables: { id: LOCAL } }, { stashdb: ctx.db, viewer: "8", names: async () => [] })) as {
      data: { findScene: { title: string } };
    };
    assert.equal(r.data.findScene.title, "My title");
  });
});

describe("the form", () => {
  it("refuses a date that is not YYYY-MM-DD, an empty edit and an unknown Scene", async () => {
    const ctx = setup();
    await scan(ctx);
    assert.match((await edit(ctx, { scene: LOCAL, date: "15.03.2024" })).toast.text, /not a date/);
    assert.match((await edit(ctx, { scene: LOCAL })).toast.text, /Nothing to save/);
    assert.match((await edit(ctx, { scene: "No such scene", title: "x" })).toast.text, /No Local Scene has the id/);
    assert.match((await edit(ctx, { title: "x" })).toast.text, /Pick the Local Scene/);
  });

  it("is posted to the actions through the plugin", async () => {
    const ctx = setup();
    await scan(ctx);
    const r = await handle({ method: "POST", path: `/ether/action/${LOCAL_CONFIRM_ACTION}`, body: { params: { values: { scene: LOCAL } } } }, ctx.host);
    assert.equal((r.body as unknown as { toast: { kind: string } }).toast.kind, "success");
    const e = await handle({ method: "POST", path: `/ether/action/${LOCAL_EDIT_ACTION}`, body: { params: { values: { scene: LOCAL, title: "Via Ether" } } } }, ctx.host);
    assert.equal((e.body as unknown as { toast: { kind: string } }).toast.kind, "success");
    assert.equal(item(ctx).title, "Via Ether");
  });
});

describe("the Local library page", () => {
  it("passes Ether's page checks with the editor on it", () => {
    assert.deepEqual(validatePluginSpec(JSON.parse(JSON.stringify(LOCAL_LIBRARY_SPEC))), []);
    assert.deepEqual(checkSpecStrings(LOCAL_LIBRARY_SPEC, en), []);
    const spec = JSON.stringify(LOCAL_LIBRARY_SPEC);
    for (const action of [LOCAL_EDIT_PICK_ACTION, LOCAL_EDIT_ACTION, LOCAL_CONFIRM_ACTION, LOCAL_EDIT_CLOSE_ACTION]) assert.ok(spec.includes(`"action":"${action}"`), action);
    const all = (blocks: any[]): any[] => blocks.flatMap((b: any) => [b, ...all(b.blocks ?? [])]);
    const forms = all(JSON.parse(spec).body).filter((b: any) => b.widget === "ether.settingsForm" && b.props.action !== "local-file");
    const fields = forms.flatMap((b: any) => b.props.groups.flatMap((g: any) => g.fields)).filter((f: any) => f.search === true);
    assert.deepEqual(
      fields.map((f: any) => [f.key, f.kind]),
      [["studio", "select"], ["performers", "multiSelect"], ["tags", "multiSelect"]],
    );
  });

  it("lists Local Scenes with their id, details and Guessed marks", async () => {
    const ctx = setup();
    await scan(ctx);
    await edit(ctx, { scene: LOCAL, tags: [rec("5b0c2b1e-0000-4000-8000-000000000008", "Pool")], title: "Pool Day" });
    const page = await localLibraryPage(ctx.host);
    const rows = page.data.scenes;
    assert.equal(rows.length, 1);
    const { id, title, date, studio, performers, tags, guessed } = rows[0]!;
    assert.deepEqual(
      { id, title, date, studio, performers, tags, guessed },
      { id: LOCAL, title: "Pool Day", date: "2024-03-15", studio: "Brazzers Exxtra", performers: "Nomi Carter", tags: "Pool", guessed: "Date, Studio, Performers" },
    );
    assert.equal(typeof (await handle({ method: "GET", path: LOCAL_LIBRARY_PAGE }, ctx.host)).body, "object");
  });
});
