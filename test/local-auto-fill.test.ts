// Auto fill and Guessed details (local library ticket 06): a Local Scene's details are filled in
// from its file name and folder names (Catalogue Studios and Performers, by name or alias, and a
// date) and from its probe (duration, resolution). Each filled detail is marked Guessed. Driven
// through the plugin as Ether sees it (MemoryHost, FakeStashDB, the folders fake).

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { localScanStep } from "../src/local/scan.ts";
import { answer } from "../src/stash/graphql.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { facetFilter, MemoryHost } from "../src/testing/memory-host.ts";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";

const ROOT = "/Volumes/media/own";
const MD5 = "9e107d9d372bb6826bd81d3542a419d6";
const LOCAL = `local-${MD5}`;

const performer = (id: string, name: string, aliases: string[] = []) => ({
  as: null,
  performer: { id, name, aliases, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null },
});

/**
 * A Catalogue Scene that no file here is: it only makes its Studio and Performers known to the
 * Catalogue (StashDB). Nomi Carter is also known as Naomi Carter.
 */
const catalogueScene = (): StashScene =>
  ({
    id: "11111111-1111-4111-8111-111111111111",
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
    studio: { id: "st-bx", name: "Brazzers Exxtra", parent: null },
    performers: [performer("p-nomi", "Nomi Carter", ["Naomi Carter"]), performer("p-kira", "Kira Noir")],
    tags: [],
    images: [],
  }) as unknown as StashScene;

const video = (durationSec = 1260, more: Partial<FakeFile> = {}): FakeFile => ({
  size: 700_000_000,
  mtime: 1_732_000_000,
  md5: MD5,
  video: { durationSec, width: 1280, height: 720 },
  ...more,
});

const values = (item: KindItemInput, field: string): string[] => {
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? (x as { name: string }).name : String(x)));
};

function setup(files: Record<string, FakeFile>) {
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

async function scan(ctx: ReturnType<typeof setup>) {
  for (let i = 0; i < 50; i++) if ((await localScanStep(ctx.host, { stashdb: ctx.db })).done) return;
  throw new Error("the scan did not finish");
}

const SCENE_QUERY = `query FindScene($id: ID) { findScene(id: $id) { id title date studio { id name } performers { id name }
  files { duration width height size } } }`;

/** The Local Scene as StashFlow shows it. */
async function shown(ctx: ReturnType<typeof setup>, id = LOCAL): Promise<Record<string, any>> {
  const r = (await answer(ctx.host, { operationName: "FindScene", query: SCENE_QUERY, variables: { id } }, { stashdb: ctx.db, viewer: "7", names: async () => [] })) as {
    data?: { findScene: Record<string, any> | null };
    errors?: unknown;
  };
  assert.equal(r.errors, undefined);
  const scene = r.data!.findScene!;
  const named = (x: { id: string; name: string } | null) => (x ? { id: x.id, name: x.name } : null);
  return { ...scene, studio: named(scene.studio), performers: (scene.performers as { id: string; name: string }[]).map(named) };
}

/** The Local Scene's Guessed details, as Ether's console shows the item's field. */
const guessed = (ctx: ReturnType<typeof setup>, id = LOCAL) => values(ctx.host.storedItems("scene").find((i) => i.id === id)!, "guessed");

describe("a Local Scene's file name", () => {
  it("fills in a known Studio, Performer and date, marked Guessed", async () => {
    const ctx = setup({ "Brazzers Exxtra - 2024-03-15 - Nomi Carter - Pool Day.mp4": video() });
    await scan(ctx);
    const scene = await shown(ctx);
    assert.deepEqual(
      { date: scene.date, studio: scene.studio, performers: scene.performers },
      { date: "2024-03-15", studio: { id: "st-bx", name: "Brazzers Exxtra" }, performers: [{ id: "p-nomi", name: "Nomi Carter" }] },
    );
    assert.deepEqual(guessed(ctx).sort(), ["Date", "Performers", "Studio", "Title"]);
  });

  it("reads a Performer's alias and a squashed Studio name", async () => {
    const ctx = setup({ "BrazzersExxtra.24.03.15.Naomi.Carter.And.Kira.Noir.XXX.1080p.mp4": video() });
    await scan(ctx);
    const scene = await shown(ctx);
    assert.deepEqual(
      { date: scene.date, studio: scene.studio, performers: scene.performers },
      {
        date: "2024-03-15",
        studio: { id: "st-bx", name: "Brazzers Exxtra" },
        performers: [{ id: "p-nomi", name: "Nomi Carter" }, { id: "p-kira", name: "Kira Noir" }],
      },
    );
  });
});

describe("Guessed marks", () => {
  it("survive a rescan of the changed file, which never guesses again", async () => {
    const ctx = setup({ "Brazzers Exxtra - 2024-03-15 - Nomi Carter - Pool Day.mp4": video() });
    await scan(ctx);
    // StashDB no longer knows the names, and the file changes: what was filled stays.
    ctx.db.scenes = [];
    ctx.host.fakeFolders.tree[ROOT]!["Brazzers Exxtra - 2024-03-15 - Nomi Carter - Pool Day.mp4"] = video(1260, { mtime: 1_732_100_000 });
    await scan(ctx);
    const scene = await shown(ctx);
    assert.deepEqual({ studio: scene.studio, performers: scene.performers }, { studio: { id: "st-bx", name: "Brazzers Exxtra" }, performers: [{ id: "p-nomi", name: "Nomi Carter" }] });
    assert.deepEqual(guessed(ctx).sort(), ["Date", "Performers", "Studio", "Title"]);
  });

  it("show in Ether's console as a filter on the Scene kind", async () => {
    const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
    const scene = manifest.ether.contributes.mediaKinds.find((k: { key: string }) => k.key === "scene");
    const field = scene.fields.find((f: { key: string }) => f.key === "guessed");
    assert.deepEqual({ type: field?.type, indexed: field?.indexed }, { type: "strings", indexed: true });
    assert.ok(scene.browse.facets.includes("guessed"));
    const ctx = setup({ "Brazzers Exxtra - 2024-03-15 - Pool Day.mp4": video() });
    await scan(ctx);
    const page = await ctx.host.kinds.browse!("scene", { facets: { guessed: ["Studio"] } });
    assert.deepEqual(page.items.map((i) => i.id), [LOCAL]);
  });
});

describe("a Local Scene's probe", () => {
  it("gives its duration and resolution, as StashFlow's file details show them", async () => {
    const ctx = setup({ "pool day.mkv": video(1260) });
    await scan(ctx);
    const { duration, width, height, size } = ((await shown(ctx)).files as Record<string, unknown>[])[0]!;
    assert.deepEqual({ duration, width, height, size }, { duration: 1260, width: 1280, height: 720, size: 700_000_000 });
  });
});

describe("names not in the Catalogue", () => {
  it("are never proposed: an unknown Studio and Performer leave the Scene with none", async () => {
    const ctx = setup({ "Sunny Studios - 2024-03-15 - Jane Nobody - Pool Day.mp4": video() });
    await scan(ctx);
    const scene = await shown(ctx);
    assert.deepEqual({ date: scene.date, studio: scene.studio, performers: scene.performers }, { date: "2024-03-15", studio: null, performers: [] });
    assert.deepEqual(guessed(ctx).sort(), ["Date", "Title"]);
  });

  it("nor is a Studio named in the title, after the date, or a Performer by a one-word alias", async () => {
    const ctx = setup({ "24.03.15 Naomi - Brazzers Exxtra Pool Day.mp4": video() });
    await scan(ctx);
    const scene = await shown(ctx);
    assert.deepEqual({ studio: scene.studio, performers: scene.performers }, { studio: null, performers: [] });
  });
});

describe("a one-word Performer name in a file name", () => {
  // Live trial 2026-11-27: "…Alex.Adams.Party.Girls.vs.Step.Dad.trailer" gave a Performer named
  // Party, because StashDB has one. A one-word name counts only where release names put a stage
  // name: first after the date, or after "and" (or "with", "x", …) following another Performer.
  const withOneWordNames = () => {
    const ctx = setup({});
    const s = catalogueScene();
    s.performers = [...s.performers, performer("p-alex", "Alex Adams"), performer("p-party", "Party"), performer("p-lexi", "Lexi")] as StashScene["performers"];
    ctx.db.scenes = [s];
    return ctx;
  };

  it("is not taken from the title", async () => {
    const ctx = withOneWordNames();
    ctx.host.fakeFolders.tree[ROOT] = { "FamilyTherapyXXX.24.01.15.Alex.Adams.Party.Girls.vs.Step.Dad.trailer.mp4": video() };
    await scan(ctx);
    assert.deepEqual((await shown(ctx)).performers, [{ id: "p-alex", name: "Alex Adams" }]);
  });

  it("counts right after the date, and after another Performer and a joining word", async () => {
    const ctx = withOneWordNames();
    ctx.host.fakeFolders.tree[ROOT] = { "Brazzers Exxtra.24.01.15.Lexi.Party.Time.mp4": video(), "other/Brazzers Exxtra.24.01.16.Kira.Noir.And.Lexi.Party.mp4": video(1260, { md5: "0".repeat(31) + "8" }) };
    await scan(ctx);
    assert.deepEqual((await shown(ctx)).performers, [{ id: "p-lexi", name: "Lexi" }]);
    assert.deepEqual((await shown(ctx, `local-${"0".repeat(31)}8`)).performers, [{ id: "p-kira", name: "Kira Noir" }, { id: "p-lexi", name: "Lexi" }]);
  });
});

describe("a Local Scene's folders", () => {
  it("fill in the Studio and Performer they are named after", async () => {
    const ctx = setup({ "Brazzers Exxtra/Kira Noir/pool day.mp4": video() });
    await scan(ctx);
    const scene = await shown(ctx);
    assert.deepEqual(
      { title: scene.title, date: scene.date, studio: scene.studio, performers: scene.performers },
      { title: "pool day", date: null, studio: { id: "st-bx", name: "Brazzers Exxtra" }, performers: [{ id: "p-kira", name: "Kira Noir" }] },
    );
    assert.deepEqual(guessed(ctx).sort(), ["Performers", "Studio", "Title"]);
  });

  it("are read whole: a folder that only holds a name fills nothing", async () => {
    const ctx = setup({ "Kira Noir best of/pool day.mp4": video() });
    await scan(ctx);
    assert.deepEqual((await shown(ctx)).performers, []);
  });
});
