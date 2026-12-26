// The Stash adapter's first slice: connection, Scene lists and details, streams and images, on
// the memory host with a fake `kinds.browse` that filters and pages like Ether's.

import type { DirectoryQuery } from "../src/stashdb/client.ts";
import { SVG_CLEANER_VERSION } from "../src/stash/svg-clean.ts";
import assert from "node:assert/strict";
import { TAG_IDS_KEY } from "../src/stash/tag-ids.ts";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { AGE_FIELDS, sceneToItem } from "../src/catalogue/item.ts";
import { KIND } from "../src/catalogue/kind.ts";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { handle, withoutBodyWhenBlob } from "../src/plugin.ts";
import { dateRanges, passes, rangesOf, UnsupportedFilter } from "../src/stash/criteria.ts";
import { sceneQuery, type NameLookup, type ScenePlan } from "../src/stash/scenes.ts";
import type { Watched } from "../src/stash/viewer-state.ts";
import { toStashStudio } from "../src/stash/directory.ts";
import { answer, operationOf, STASH_VERSION } from "../src/stash/graphql.ts";
import { DocumentError, fillSelection, operationIn, readDocument, type Selection } from "../src/stash/selection.ts";
import { ABSTRACT_TYPES, ENUM_TYPES, OBJECT_TYPES } from "../src/stash/schema.generated.ts";
import { LIBRARY_KEY, stashRoute } from "../src/stash/routes.ts";
import { STASHDB_URL, type StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { countRecords, forgetCounts } from "../src/stash/counts.ts";
import { facetFilter, MemoryHost, textKept } from "../src/testing/memory-host.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { shownInMenu } from "../src/testing/stashflow-streams.ts";
import { LOCAL_SCENE_FIELD } from "../src/local/scenes.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";

const realScenes = JSON.parse(
  await readFile(new URL("./fixtures/stashdb-2026-11-19/query-scenes-page.json", import.meta.url), "utf8"),
).data.queryScenes.scenes as StashScene[];
/**
 * The StashFlow contract the adapter is checked against: the pinned release's fixture, or the one
 * `scripts/client-check.sh` extracted from a newer release (`STASHFLOW_CONTRACT`).
 */
const stashflowPin = (await readFile(new URL("../.github/stashflow-release", import.meta.url), "utf8")).trim();
const contractPath = process.env.STASHFLOW_CONTRACT ?? new URL(`./fixtures/stashflow-${stashflowPin}-contract.json`, import.meta.url);
const contract = JSON.parse(await readFile(contractPath, "utf8")) as {
  operations: { name: string; kind: string }[];
};

/** The items a real import writes, from the recorded StashDB page. */
const items = realScenes.map((s) => sceneToItem(s, false));

const facetValues = (item: KindItemInput, field: string): string[] => {
  const v = (item.fields ?? {})[field];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return list.map((x) => (typeof x === "object" && x !== null ? (x as { name: string }).name : String(x)));
};

/**
 * A host whose `kinds.browse` filters by facets (any, all and none of, as Ether's) and title words,
 * sorts, and pages by offset cursors; its totals as `ether` gives them (v0.3.18: only when free or
 * asked `"exact"`, ether#682).
 */
function hostWithLibrary(all: KindItemInput[] = items) {
  const host = new MemoryHost();
  // The catalogue job's Scene counts, as a finished walk leaves them (`counts.ts`).
  for (const [key, value] of countRecords(all)) host.kv.put(key, value);
  const browses: KindBrowseQuery[] = [];
  const ether = etherBrowse(all);
  const streamed: string[] = [];
  const cached: string[] = [];
  const h = host as unknown as Record<string, unknown>;
  h.kinds = {
    ...host.kinds,
    // Ether's own browse, as the paging tests have it (`src/testing/ether-browse.ts`).
    browse: (kind: string, q: KindBrowseQuery) => {
      assert.equal(kind, KIND);
      browses.push(q);
      return ether.browse(kind, q);
    },
  };
  h.frontend = { streamURL: (ref: string) => (streamed.push(ref), { url: `/stash/.ether-media/ticket-for-${ref.split(":").at(-1)}` }) };
  h.http = {
    ...host.http,
    fetch: (req: { url: string; timeoutMs?: number }) => {
      assert.ok(req.url.startsWith("https://stashdb.org/images/"));
      assert.equal(req.timeoutMs, 5000, "a slow image gives up before Ether's 30 s call limit");
      cached.push(req.url);
      return { status: 200, headers: { "Content-Type": "image/png" }, body: "", bodyBase64: "iVBORw0KGgo=" };
    },
  };
  return { host, browses, streamed, cached };
}

const gql = async (host: MemoryHost, operationName: string, variables: Record<string, unknown> = {}, names?: (k: string, ids: string[]) => Promise<string[]>) =>
  (await answer(host, { operationName, variables }, names ? { names } : {})) as { data?: Record<string, any>; errors?: { message: string; extensions?: { code?: string } }[] };

describe("the connection test", () => {
  it("answers GetVersion with the Stash version StashFlow was checked against", async () => {
    const { host } = hostWithLibrary();
    const r = await gql(host, "GetVersion");
    assert.equal(r.data!.version.version, STASH_VERSION);
  });

  it("names the root type, as StashFlow's client selects it on every operation", async () => {
    const { host } = hostWithLibrary();
    const q = await answer(host, { operationName: null, query: "query GetVersion { version { version __typename } __typename }" });
    assert.equal((q.data as { __typename: string }).__typename, "Query");
    const m = await answer(host, { query: "mutation SceneAddO($id: ID!) { sceneAddO(id: $id) { count } }", variables: { id: "x" } });
    assert.ok(m.errors || (m.data as { __typename: string }).__typename === "Mutation");
  });

  it("names the operation from the document when operationName is absent", () => {
    assert.equal(operationOf({ query: "query FindScenes($filter: FindFilterType) { findScenes { count } }" }), "FindScenes");
  });
});

describe("Scene lists", () => {
  it("answers FindScenes from Ether's browse, with the count and every field StashFlow selects", async () => {
    const { host, browses } = hostWithLibrary();
    const r = await gql(host, "FindScenes", { filter: { page: 1, per_page: 3, sort: "date", direction: "DESC" } });
    const { count, scenes } = r.data!.findScenes;
    assert.equal(count, items.length);
    assert.equal(scenes.length, 3);
    assert.deepEqual(browses[0], { sort: "released:desc", limit: 3, total: "exact" }, "the direction is in the sort name: Ether's desc flag reverses the default");
    const real = realScenes[0]!;
    const s = scenes[0];
    assert.equal(s.id, real.id);
    assert.equal(s.title, real.title);
    assert.equal(s.date, real.release_date);
    assert.equal(s.studio.id, real.studio!.id);
    assert.deepEqual(s.performers.map((p: { id: string }) => p.id), [...new Set(real.performers.map((p) => p.performer.id))]);
    assert.deepEqual(s.tags.map((t: { name: string }) => t.name), real.tags.map((t) => t.name));
    assert.equal(s.paths.stream, `/stash/scene/${real.id}/stream.video`, "not Available: StashFlow does not open it ahead of time");
    assert.match(s.paths.screenshot, /^https:\/\/stashdb\.org\/images\/[0-9a-f-]{36}\?size=600$/, "loaded straight from StashDB, at a width it resizes to");
    assert.equal(s.files.length, 1, "StashFlow reads the duration from the first file");
    assert.deepEqual([s.play_count, s.o_counter, s.resume_time], [0, 0, null]);
  });

  it("pages forward with Ether's cursors, without re-reading earlier pages", async () => {
    const { host, browses } = hostWithLibrary();
    const filter = { per_page: 1, sort: "title", direction: "ASC" };
    const pages = [];
    for (const page of [1, 2, 3, 4]) pages.push(await gql(host, "FindScenes", { filter: { ...filter, page } }));
    assert.equal(browses.length, 4, "each page starts from the last one's cursor; past the end asks only the count");
    assert.deepEqual([browses[3]!.limit, browses[3]!.cursor], [1, undefined]);
    assert.equal(browses[0]!.cursor, undefined);
    assert.ok(browses[1]!.cursor && browses[2]!.cursor && browses[1]!.cursor !== browses[2]!.cursor, "Ether's own cursor from the page before, each time");
    const titles = [...items].map((i) => i.title).sort((a, b) => a.localeCompare(b));
    assert.deepEqual(pages.flatMap((p) => p.data!.findScenes.scenes).map((s: { title: string }) => s.title), titles);
    assert.equal(pages[3]!.data!.findScenes.count, 3, "a page past the end still has the count");
  });

  it("filters by Performer, Studio and Tag ids through their names, and searches", async () => {
    const { host, browses } = hostWithLibrary();
    const real = realScenes[0]!;
    const performer = real.performers[0]!.performer;
    const names = async (kind: string, ids: string[]) => (kind === "performer" && ids[0] === performer.id ? [performer.name] : []);
    const r = await gql(host, "FindScenes", { filter: { q: real.title!.slice(0, 6) }, scene_filter: { performers: { value: [performer.id], modifier: "INCLUDES" } } }, names);
    assert.deepEqual(browses[0]!.facets, { performers: [performer.name] });
    assert.equal(browses[0]!.query, real.title!.slice(0, 6));
    assert.ok(r.data!.findScenes.scenes.some((s: { id: string }) => s.id === real.id));
  });
});

describe("one Scene", () => {
  // #98: Ether prepares a play per ticket, so StashFlow re-reading a Scene for one Play must get
  // the ticket it already has, or Ether searches again and starts a second play.
  it("hands a Viewer the same ticket for a minute, then a fresh one, and another Viewer their own", async () => {
    const { host, streamed } = hostWithLibrary();
    let n = 0;
    (host as unknown as Record<string, unknown>).frontend = { streamURL: (ref: string) => (streamed.push(ref), { url: `/stash/.ether-media/t${++n}` }) };
    const id = realScenes[0]!.id;
    const link = async (viewer: string | null, at: number, op = "FindScene") => {
      const r = (await answer(host, { operationName: op, variables: { id } }, { viewer, now: () => at })) as { data: { findScene: { sceneStreams: { url: string }[] } } };
      return r.data.findScene.sceneStreams[0]!.url;
    };
    const t0 = 1_000_000;
    const first = await link("7", t0);
    assert.equal(await link("7", t0 + 20_000), first, "a retry gets the ticket already minted");
    assert.equal(await link("7", t0 + 30_000, "SceneStreams"), first, "so does the player's stream list");
    assert.notEqual(await link("8", t0 + 30_000), first, "another Viewer gets their own");
    const later = await link("7", t0 + 61_000);
    assert.notEqual(later, first, "past a minute, a fresh ticket: Ether's lasts two from its minting");
    assert.notEqual(await link(null, t0 + 62_000), await link(null, t0 + 62_000), "no Viewer, nothing kept");
    const kept = JSON.parse((await host.kv.get("tickets/7"))!);
    assert.deepEqual(Object.values(kept).map((t) => (t as { url: string }).url), [later], "only the fresh ones are kept");
  });

  it("is read back by its StashDB id", async () => {
    const { host, browses } = hostWithLibrary();
    const id = realScenes[1]!.id;
    const r = await gql(host, "FindScene", { id });
    assert.equal(r.data!.findScene.id, id);
    assert.equal(r.data!.findScene.paths.stream, `/stash/.ether-media/ticket-for-${id}`);
    assert.deepEqual(browses[0], { facets: { stashId: [id] }, limit: 1, total: "none" }, "one Scene needs no count");
  });

  it("is null when unknown or hidden from this viewer", async () => {
    const { host } = hostWithLibrary();
    assert.equal((await gql(host, "FindScene", { id: "00000000-0000-4000-8000-000000000000" })).data!.findScene, null);
  });

  it("offers one stream, through the adapter", async () => {
    const { host } = hostWithLibrary();
    const id = realScenes[0]!.id;
    const r = await gql(host, "SceneStreamsForPlayer", { id });
    // An Ether ticket: a video player may not send the credential header.
    assert.equal(r.data!.sceneStreams[0].url, `/stash/.ether-media/ticket-for-${id}`);
    assert.equal(shownInMenu(r.data!.findScene.sceneStreams as { url: string }[]).length, 1);
  });
});

describe("a Performer's Studios", () => {
  it("read as the page's details, most Scenes first", async () => {
    const { studiosText } = await import("../src/stash/directory.ts");
    assert.equal(studiosText([{ studio: { id: "a", name: "Vixen" }, scene_count: 12 }, { studio: { id: "b", name: "Brazzers" }, scene_count: 42 }]), "Studios: Brazzers (42), Vixen (12)");
    assert.equal(studiosText([]), null);
    assert.equal(studiosText(undefined), null);
  });
});

describe("Performers, Studios and Tags", () => {
  const db = new FakeStashDB();
  db.scenes = realScenes;
  const real = realScenes[0]!;
  const dir = (host: MemoryHost, op: string, variables: Record<string, unknown> = {}) =>
    answer(host, { operationName: op, variables }, { stashdb: db }) as Promise<{ data?: Record<string, any>; errors?: { message: string }[] }>;

  it("gives each Scene its Studio's logo, on a card and on its page, reading each Studio once", async () => {
    const { host } = hostWithLibrary();
    restartInstanceForTest(host);
    const withLogo = realScenes.find((sc) => sc.studio)!;
    const studio = withLogo.studio!;
    const asked: string[] = [];
    const read = db.studioImages.bind(db);
    db.studioImages = async (ids: string[]) => {
      asked.push(...ids);
      return (await read(ids)).map((st) => (st && st.id === studio.id ? { ...st, images: [{ url: "https://stashdb.org/images/aaaaaaaa-0000-4000-8000-000000000001", width: 400 }] } : st));
    };
    const list = await dir(host, "FindScenes", { filter: { per_page: 50 } });
    const card = list.data!.findScenes.scenes.find((sc: { id: string }) => sc.id === withLogo.id);
    assert.match(card.studio.image_path, /aaaaaaaa-0000-4000-8000-000000000001/);
    const page = await dir(host, "FindScene", { id: withLogo.id });
    assert.equal(page.data!.findScene.studio.image_path, card.studio.image_path);
    assert.equal(asked.filter((id) => id === studio.id).length, 1, "remembered for the page");
    db.studioImages = read;
  });

  it("sorts Performers as StashDB can, leaving out unknown birth dates, and refuses a sort it cannot (2026-11-25)", async () => {
    const { host } = hostWithLibrary();
    const asked: Record<string, unknown>[] = [];
    const performers = db.performers.bind(db);
    db.performers = async (input) => (asked.push(input), performers(input));
    await dir(host, "FindPerformers", { filter: { sort: "birthdate", direction: "DESC", per_page: 5 } });
    assert.deepEqual([asked.at(-1)!.sort, asked.at(-1)!.direction, asked.at(-1)!.birthdate], ["BIRTHDATE", "DESC", { value: "1900-01-01", modifier: "GREATER_THAN" }]);
    await dir(host, "FindPerformers", { filter: { sort: "career_start", direction: "DESC", per_page: 5 } });
    assert.equal(asked.at(-1)!.sort, "CAREER_START_YEAR");
    await dir(host, "FindPerformers", { filter: { sort: "latest_scene", direction: "DESC", per_page: 5 } });
    assert.equal(asked.at(-1)!.sort, "LAST_SCENE");
    await dir(host, "FindPerformers", { filter: { sort: "rating", direction: "DESC", per_page: 5 } });
    assert.equal(asked.at(-1)!.sort, "POPULARITY", "nothing rated: most popular first, as before");
    const height = await dir(host, "FindPerformers", { filter: { sort: "height", direction: "DESC", per_page: 5 } });
    db.performers = performers;
    assert.equal(height.errors![0]!.message, "This server can't sort Performers by height (StashDB has no such sort).");
  });

  it("refuses Performers by career length, as Stash v0.32.1 does (no such sort), in either direction", async () => {
    const { host } = hostWithLibrary();
    const asked: Record<string, unknown>[] = [];
    const performers = db.performers.bind(db);
    db.performers = async (input) => (asked.push(input), performers(input));
    for (const direction of ["ASC", "DESC"]) {
      const r = await dir(host, "FindPerformers", { filter: { sort: "career_length", direction, per_page: 5 } });
      assert.equal(r.errors?.[0]?.message, "This server can't sort Performers by career length (StashDB has no such sort).", direction);
      assert.equal(r.data?.findPerformers ?? null, null);
    }
    db.performers = performers;
    assert.deepEqual(asked, [], "StashDB is not asked");
  });

  it("refuses hair and eye colour on StashDB's Performer list, which ignores them, and names a value StashDB lacks (2026-11-25)", async () => {
    const { host } = hostWithLibrary();
    const hair = await dir(host, "FindPerformers", { filter: { per_page: 5 }, performer_filter: { hair_color: { value: "Black", modifier: "EQUALS" } } });
    assert.match(hair.errors![0]!.message, /hair colour \(StashDB does not filter/);
    const eye = await dir(host, "FindPerformers", { filter: { per_page: 5 }, performer_filter: { eye_color: { value: "Blue", modifier: "EQUALS" } } });
    assert.match(eye.errors![0]!.message, /eye colour/);
    const performers = db.performers.bind(db);
    db.performers = async () => {
      throw new Error("StashDB: DARK_BLONDE is not a valid EthnicityFilterEnum");
    };
    const bad = await dir(host, "FindPerformers", { filter: { per_page: 5 }, performer_filter: { ethnicity: { value: "dark blonde", modifier: "EQUALS" } } });
    db.performers = performers;
    assert.match(bad.errors![0]!.message, /"dark blonde" as an ethnicity \(StashDB has no such value\)/);
  });

  it("answers the Performers and Tags asked for by id, in that order, leaving out one StashDB does not have", async () => {
    // StashFlow's pickers read the ones already chosen so (`entity_picker.dart`, v1.48).
    const { host } = hostWithLibrary();
    const [a, b] = [...new Map(realScenes.flatMap((s) => s.performers.map((p) => [p.performer.id, p.performer.name] as const)))].slice(0, 2).reverse() as [[string, string], [string, string]];
    const performers = (await dir(host, "FindPerformers", { filter: { direction: "DESC" }, ids: [a[0], "00000000-0000-4000-8000-000000000000", b[0]] })).data!.findPerformers;
    assert.deepEqual([performers.count, performers.performers.map((p: { name: string }) => p.name)], [2, [a[1], b[1]]]);
    const tag = realScenes[0]!.tags[1]!;
    const tags = (await dir(host, "FindTags", { filter: { direction: "ASC" }, ids: [tag.id] })).data!.findTags;
    assert.deepEqual([tags.count, tags.tags.map((t: { name: string }) => t.name)], [1, [tag.name]]);
    const all = (await dir(host, "FindTags", { filter: { per_page: 5 }, ids: [] })).data!.findTags;
    assert.ok(all.count > 1, "an empty list of ids asks for the ordinary page, as Stash does");
    // The picker keeps only what it finds by the id it asked for.
    const byName = (await dir(host, "FindTags", { filter: {}, ids: [tag.name] })).data!.findTags;
    assert.deepEqual(byName.tags.map((t: { id: string; name: string }) => [t.id, t.name]), [[tag.name, tag.name]], "a Tag asked for by its bare name keeps it as its id");
  });

  it("lists Performers from StashDB with StashDB's Scene counts, asking Ether nothing per row", async () => {
    const { host, browses } = hostWithLibrary();
    const r = await dir(host, "FindPerformers", { filter: { page: 1, per_page: 2, sort: "name", direction: "ASC", q: "" } });
    const { count, performers } = r.data!.findPerformers;
    const all = new Set(realScenes.flatMap((s) => s.performers.map((p) => p.performer.id)));
    assert.equal(count, all.size);
    assert.equal(performers.length, 2);
    const p = performers[0];
    assert.equal(p.__typename, "Performer");
    assert.equal(browses.length, 0, "no browse per row: each one costs Ether a full count (30 s for a large Tag)");
    const expected = items.filter((i) => facetValues(i, "performers").includes(p.name)).length;
    assert.equal(p.scene_count, expected);
    assert.ok(Array.isArray(p.alias_list) && Array.isArray(p.tags) && p.favorite === false);
  });

  it("links the first image Flutter can draw, skipping SVG logos", () => {
    const svg = { url: "https://stashdb.org/images/11111111-1111-4111-8111-111111111111", width: -1 };
    const png = { url: "https://stashdb.org/images/22222222-2222-4222-8222-222222222222", width: 300 };
    const studio = { id: "33333333-3333-4333-8333-333333333333", name: "S", urls: [], images: [svg, png], parent: null, performers: { count: 4 } };
    assert.equal(toStashStudio(studio, 1).image_path, "https://stashdb.org/images/22222222-2222-4222-8222-222222222222");
    assert.equal(toStashStudio({ ...studio, images: [svg] }, 1).image_path, `/stash/studio/${studio.id}/logo?i=11111111-1111-4111-8111-111111111111&v=${SVG_CLEANER_VERSION}`, "an SVG-only logo, converted by Ether (logos.test.ts)");
    assert.equal(toStashStudio({ ...studio, images: [] }, 1).image_path, null);
  });

  it("asks StashDB in its own terms: names search, sorts it has, a random page of the most popular for random", async () => {
    const { host } = hostWithLibrary();
    await dir(host, "FindPerformers", { filter: { q: " riley ", sort: "scenes_count", direction: "DESC", per_page: -1 } });
    await dir(host, "FindPerformers", { filter: { sort: "random_123" }, performer_filter: { gender: { value: "FEMALE", modifier: "EQUALS" } } });
    await dir(host, "FindStudios", { filter: { sort: "scenes_count" }, studio_filter: { parents: { value: ["p1"], modifier: "INCLUDES" } } });
    const asked = db.directoryAsked.slice(-4);
    assert.deepEqual(asked[0], { page: 1, per_page: 200, sort: "SCENE_COUNT", direction: "DESC", names: "riley" });
    // Random: the list's size (one row), then one page of the most popular at random (2026-11-23).
    assert.deepEqual(asked[1], { page: 1, per_page: 1, sort: "POPULARITY", direction: "DESC", gender: "FEMALE" });
    assert.deepEqual({ ...asked[2], page: 1 }, { page: 1, per_page: 25, sort: "POPULARITY", direction: "DESC", gender: "FEMALE" });
    // StashDB cannot sort Studios by Scene count: every one it lists is read and sorted here (#155).
    assert.deepEqual(asked[3], { page: 1, per_page: 100, sort: "NAME", direction: "ASC", parent: { value: ["p1"], modifier: "INCLUDES" } });
  });

  it("sorts Studios by Scene count under a criterion, and refuses it plainly over a list too long to sort here (#155)", async () => {
    // Each Studio's first Scene copied: the first Studio's three more times, the second's once.
    const firsts = [...new Map(realScenes.filter((sc) => sc.studio).map((sc) => [sc.studio!.id, sc] as const)).values()];
    const copies = [0, 0, 0, 1].map((i, n) => ({ ...firsts[i]!, id: `00000000-0000-4000-8000-00000000000${n}` }));
    const { host } = hostWithLibrary([...realScenes, ...copies].map((sc) => sceneToItem(sc, false)));
    const counted = (r: { data?: Record<string, any> }) => r.data!.findStudios.studios.map((x: { scene_count: number }) => x.scene_count);
    const desc = counted(await dir(host, "FindStudios", { filter: { sort: "scenes_count", direction: "DESC", per_page: -1 }, studio_filter: { parents: { value: ["p1"], modifier: "INCLUDES" } } }));
    assert.ok(desc.length > 2 && desc.some((n: number) => n !== desc[0]), JSON.stringify(desc));
    assert.deepEqual(desc, [...desc].sort((a: number, b: number) => b - a));
    const asc = counted(await dir(host, "FindStudios", { filter: { sort: "scenes_count", direction: "ASC", per_page: -1 }, studio_filter: { parents: { value: ["p1"], modifier: "INCLUDES" } } }));
    assert.deepEqual(asc, [...desc].reverse());
    const many = new FakeStashDB();
    many.studios = async () => ({ count: 501, studios: [] });
    const r = (await answer(host, { operationName: "FindStudios", variables: { filter: { sort: "scenes_count" }, studio_filter: { parents: { value: ["p1"], modifier: "INCLUDES" } } } }, { stashdb: many })) as { errors?: { message: string }[] };
    assert.match(r.errors![0]!.message, /can't sort by number of scenes with a filter or search matching more than 500 Studios/);
  });

  it("opens one Performer, Studio and Tag by StashDB id, and null for an unknown one", async () => {
    const { host } = hostWithLibrary();
    const performer = real.performers[0]!.performer;
    const p = (await dir(host, "FindPerformer", { id: performer.id })).data!.findPerformer;
    assert.equal(p.name, performer.name);
    const s = (await dir(host, "FindStudio", { id: real.studio!.id })).data!.findStudio;
    assert.equal(s.name, real.studio!.name);
    assert.equal(s.scene_count, items.filter((i) => facetValues(i, "studio").includes(real.studio!.name)).length);
    assert.ok(Array.isArray(s.child_studios));
    if (real.studio!.parent) assert.equal(s.parent_studio.id, real.studio!.parent.id);
    const t = (await dir(host, "FindTag", { id: real.tags[0]!.id })).data!.findTag;
    assert.equal(t.name, real.tags[0]!.name);
    assert.equal((await dir(host, "FindTag", { id: "00000000-0000-4000-8000-000000000000" })).data!.findTag, null);
  });

  it("counts Tags and Studios from the catalogue's tally, with no browse per row", async () => {
    const { host, browses } = hostWithLibrary();
    const tags = (await dir(host, "FindTags", { filter: { per_page: 50 } })).data!.findTags.tags as { name: string; scene_count: number }[];
    const studios = (await dir(host, "FindStudios", { filter: { per_page: 50 } })).data!.findStudios.studios as { name: string; scene_count: number }[];
    assert.ok(tags.length > 0 && studios.length > 0);
    for (const t of tags) assert.equal(t.scene_count, items.filter((i) => facetValues(i, "tags").includes(t.name)).length, t.name);
    for (const s of studios) assert.equal(s.scene_count, items.filter((i) => facetValues(i, "studio").includes(s.name)).length, s.name);
    assert.equal(browses.length, 0, "each browse by a Tag cost Ether a full count: 26–30 s a Tags page live (2026-11-21)");
  });

  it("sorts Studios and Tags by Scene count from the tally, most first or fewest first, across pages", async () => {
    // StashDB sorts Studios and Tags only by name or date: a Scene-count sort came back by name.
    // Studio i has i+1 Scenes (1..7); Tag j is on every Scene whose number is a multiple of j+1.
    const studios = Array.from({ length: 7 }, (_, i) => ({ id: `00000000-0000-4000-8000-0000000000s${i}`.replace("s", "a"), name: `Studio ${"DAFBGCE"[i]}` }));
    const tags = Array.from({ length: 5 }, (_, j) => ({ id: `00000000-0000-4000-8000-00000000000${j}`, name: `Tag ${"CEABD"[j]}` }));
    const own = new FakeStashDB();
    let n = 0;
    for (const [i, st] of studios.entries()) {
      for (let k = 0; k <= i; k++, n++) {
        own.scenes.push({ ...FakeStashDB.scene(n, n), studio: { ...st, parent: null }, tags: tags.filter((_, j) => n % (j + 1) === 0) } as unknown as StashScene);
      }
    }
    const { host } = hostWithLibrary(own.scenes.map((s) => sceneToItem(s, false)));
    const ask = (op: string, filter: Record<string, unknown>) =>
      answer(host, { operationName: op, variables: { filter } }, { stashdb: own }) as Promise<{ data?: Record<string, any>; errors?: { message: string }[] }>;
    for (const [op, key, rowsKey, field] of [["FindStudios", "findStudios", "studios", "studio"], ["FindTags", "findTags", "tags", "tags"]] as const) {
      const truth = new Map<string, number>();
      for (const s of own.scenes) for (const v of field === "studio" ? [s.studio!.name] : s.tags.map((t) => t.name)) truth.set(v, (truth.get(v) ?? 0) + 1);
      const most = [...truth.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      const fewest = [...truth.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
      const page = async (filter: Record<string, unknown>) => {
        const r = await ask(op, filter);
        assert.ok(!r.errors, JSON.stringify(r.errors));
        const out = r.data![key] as { count: number } & Record<string, { name: string; scene_count: number }[]>;
        return { count: out.count, rows: out[rowsKey]!.map((x) => [x.name, x.scene_count] as [string, number]) };
      };
      const one = await page({ sort: "scenes_count", direction: "DESC", per_page: 2, page: 1 });
      const two = await page({ sort: "scenes_count", direction: "DESC", per_page: 2, page: 2 });
      assert.equal(one.count, most.length, field);
      assert.deepEqual([...one.rows, ...two.rows], most.slice(0, 4), `${field}: most Scenes first, page 2 after page 1`);
      assert.deepEqual((await page({ sort: "scenes_count", direction: "ASC", per_page: 3 })).rows, fewest.slice(0, 3), `${field}: fewest first`);
    }
  });

  it("leaves out Tags with no Scene here once the counts are sure, and keeps them while they are not", async () => {
    const gone = real.tags[0]!.name;
    const without = items.filter((i) => !facetValues(i, "tags").includes(gone));
    const { host } = hostWithLibrary(without);
    const names = async () => ((await dir(host, "FindTags", { filter: { per_page: 200 } })).data!.findTags.tags as { name: string }[]).map((t) => t.name);
    assert.ok(!(await names()).includes(gone), "a whole catalogue counted, and no Scene has it");
    // A tally begun partway through a walk (coverage under 90%): its 0 may only mean "not seen
    // yet", so a small row is counted by Ether, which knows; while Ether cannot answer, it is kept.
    const meta = JSON.parse((await host.kv.get("counts/meta"))!);
    meta.live.coverage = 0.5;
    await host.kv.put("counts/meta", JSON.stringify(meta));
    forgetCounts(host);
    restartInstanceForTest(host);
    assert.ok(!(await names()).includes(gone), "Ether counted it: none");
    restartInstanceForTest(host);
    const h = host as unknown as { kinds: { browse: unknown } };
    const browse = h.kinds.browse;
    h.kinds.browse = () => {
      throw new Error("Ether is restarting");
    };
    assert.ok(!(await names()).includes(gone), "Ether's count is remembered (exact.ts), so it is still none");
    for (const key of await host.kv.list("stash/exact/")) await host.kv.delete(key);
    restartInstanceForTest(host);
    assert.ok((await names()).includes(gone), "nothing remembered and Ether cannot answer: kept");
    h.kinds.browse = browse;
  });

  it("shows a small Tag's or Studio's count as its Scene list reports it while the tally is an estimate", async () => {
    // Live 2026-11-22, a tally begun 2.5% into a rewrite and scaled 39×: Studio 1111 Customs
    // showed 78 but listed 327; Tag 120 FPS showed 78 but listed 49.
    const { host, browses } = hostWithLibrary();
    const meta = JSON.parse((await host.kv.get("counts/meta"))!);
    meta.live.coverage = 0.025;
    await host.kv.put("counts/meta", JSON.stringify(meta));
    forgetCounts(host);
    restartInstanceForTest(host);
    const tags = (await dir(host, "FindTags", { filter: { per_page: 50 } })).data!.findTags.tags as { id: string; name: string; scene_count: number }[];
    const studios = (await dir(host, "FindStudios", { filter: { per_page: 50 } })).data!.findStudios.studios as { id: string; name: string; scene_count: number }[];
    assert.ok(tags.length > 0 && studios.length > 0);
    assert.ok(browses.length > 0, "Ether was asked: the rows are small");
    for (const [kind, rows] of [["tags", tags], ["studios", studios]] as const) {
      for (const row of rows) {
        const list = (await dir(host, "FindScenes", { filter: { per_page: 1000 }, scene_filter: { [kind]: { value: [row.id], modifier: "INCLUDES" } } })).data!.findScenes;
        assert.equal(row.scene_count, list.count, `${row.name}: the row and its list agree`);
        assert.equal(list.count, list.scenes.length, `${row.name}: the count is what is listed`);
      }
    }
  });

  /** A library whose tally is an estimate (begun partway), as the live one since 2026-11-21. */
  async function estimated() {
    const lib = hostWithLibrary();
    const meta = JSON.parse((await lib.host.kv.get("counts/meta"))!);
    meta.live.coverage = 0.5;
    await lib.host.kv.put("counts/meta", JSON.stringify(meta));
    forgetCounts(lib.host);
    return lib;
  }
  /** Browses that counted one row (a facet, one item asked). */
  const rowCounts = (browses: KindBrowseQuery[]) => browses.filter((q) => q.limit === 1 && q.facets && Object.keys(q.facets).length > 0);
  type Row = { id: string; name: string; scene_count: number };

  it("remembers Ether's row counts across answers and instances, so a Tags page asks once", async () => {
    // Live 2026-11-22 the counts were remembered per host object, which Ether makes anew every
    // request: every Tags page counted every row again (2.3–3.9 s; Kodi's 200 rows 9.5 s).
    const { host, browses } = await estimated();
    const first = (await dir(host, "FindTags", { filter: { per_page: 50 } })).data!.findTags.tags as Row[];
    assert.ok(rowCounts(browses).length > 0);
    // Another instance: nothing in memory, the KV key holds what the first counted.
    restartInstanceForTest(host);
    browses.length = 0;
    const again = (await dir(host, "FindTags", { filter: { per_page: 50 } })).data!.findTags.tags as Row[];
    assert.equal(rowCounts(browses).length, 0, "no row counted again");
    assert.deepEqual(again, first);
  });

  it("counts only what fits a second per answer, cheapest first, and fills in on later answers", async () => {
    const { host, browses } = await estimated();
    // Each count costs Ether 300 ms on a clock the budget reads.
    const realNow = Date.now;
    let clock = realNow();
    Date.now = () => clock;
    const h = host as unknown as { kinds: { browse: (k: string, q: KindBrowseQuery) => unknown } };
    const browse = h.kinds.browse;
    h.kinds.browse = (k, q) => {
      if (q.limit === 1 && q.facets) clock += 300;
      return browse(k, q);
    };
    try {
      const rows = async () => (await dir(host, "FindTags", { filter: { per_page: 50 } })).data!.findTags.tags as Row[];
      const page = await rows();
      const counted = rowCounts(browses).length;
      assert.ok(counted >= 1 && counted <= 3, `${counted} rows counted in one answer`);
      const sizes = rowCounts(browses).map((q) => items.filter(facetFilter(q, facetValues)).length);
      assert.deepEqual(sizes, [...sizes].sort((a, b) => a - b), "smallest first");
      let last = page;
      for (let i = 0; i < 40 && rowCounts(browses).length < page.length; i++) last = await rows();
      browses.length = 0;
      last = await rows();
      assert.equal(rowCounts(browses).length, 0, "every row known by now");
      for (const row of last) {
        const list = (await dir(host, "FindScenes", { filter: { per_page: 1000 }, scene_filter: { tags: { value: [row.id], modifier: "INCLUDES" } } })).data!.findScenes;
        assert.equal(row.scene_count, list.count, `${row.name}: the row and its list agree`);
      }
    } finally {
      Date.now = realNow;
      h.kinds.browse = browse;
    }
  });

  it("takes a row's count from its Scene list when Ether answered that list", async () => {
    const { host, browses } = await estimated();
    const tags = (await dir(host, "FindTags", { filter: { per_page: 50 } })).data!.findTags.tags as Row[];
    const tag = tags[0]!;
    for (const key of await host.kv.list("stash/exact/")) await host.kv.delete(key);
    restartInstanceForTest(host);
    const list = (await dir(host, "FindScenes", { filter: { per_page: 25 }, scene_filter: { tags: { value: [tag.id], modifier: "INCLUDES" } } })).data!.findScenes;
    restartInstanceForTest(host);
    browses.length = 0;
    const row = (await dir(host, "FindTag", { id: tag.id })).data!.findTag as Row;
    assert.equal(rowCounts(browses).length, 0, "the list's count was remembered");
    assert.equal(row.scene_count, list.count);
  });

  it("counts again once the library changes, showing the last count until then", async () => {
    const { host, browses } = await estimated();
    const rows = async () => (await dir(host, "FindTags", { filter: { per_page: 50 } })).data!.findTags.tags as Row[];
    const before = await rows();
    // A sync finished: the remembered counts may be out of date.
    await host.kv.put("catalogue/state", JSON.stringify({ version: 1, scenesSince: null, editsSince: null, run: null, lastError: null, lastFinished: "2026-11-23T00:00:00Z" }));
    restartInstanceForTest(host);
    browses.length = 0;
    const after = await rows();
    assert.ok(rowCounts(browses).length > 0, "counted again");
    assert.deepEqual(after, before);
  });

  it("keeps each viewer's counts apart: Ether counts what that viewer may see", async () => {
    const { host } = await estimated();
    await answer(host, { operationName: "FindTags", variables: { filter: { per_page: 5 } } }, { stashdb: db, viewer: "7" });
    await answer(host, { operationName: "FindTags", variables: { filter: { per_page: 5 } } }, { stashdb: db, viewer: "8" });
    assert.deepEqual((await host.kv.list("stash/exact/")).sort(), ["stash/exact/7", "stash/exact/8"]);
  });

  it("sorts Performers by StashDB's Scene counts and shows those, so the order holds", async () => {
    // Live, StashDB's order with Ether's counts came out 2103, 1739, 1776, 1754 (2026-11-21).
    const { host, browses } = hostWithLibrary();
    const busy = new FakeStashDB();
    busy.scenes = [...realScenes, ...[1, 2, 3].map((n) => ({ ...realScenes.at(-1)!, id: `copy-${n}` }))];
    const r = (await answer(host, { operationName: "FindPerformers", variables: { filter: { sort: "scenes_count", direction: "DESC", per_page: 100 } } }, { stashdb: busy })) as { data: Record<string, any> };
    const counts = (r.data.findPerformers.performers as { scene_count: number }[]).map((p) => p.scene_count);
    assert.ok(counts[0]! > 1 && counts.at(-1) === 1, JSON.stringify(counts));
    assert.deepEqual(counts, [...counts].sort((a, b) => b - a));
    assert.equal(browses.length, 0);
  });

  it("remembers listed names, so filtering Scenes by one asks StashDB nothing more", async () => {
    const { host, browses } = hostWithLibrary();
    const tags = (await dir(host, "FindTags", { filter: { per_page: 50 } })).data!.findTags.tags;
    const asked = db.directoryAsked.length;
    const r = await dir(host, "FindScenes", { scene_filter: { tags: { value: [tags[0].id], modifier: "INCLUDES" } } });
    assert.equal(db.directoryAsked.length, asked);
    assert.deepEqual(browses.at(-1)!.facets, { tags: [tags[0].name] });
    assert.ok(r.data!.findScenes.count > 0);
  });

  it("answers the marker Tag picker and the home counts", async () => {
    const { host } = hostWithLibrary();
    const picker = (await dir(host, "FindMarkerPrimaryTag", { filter: { q: real.tags[0]!.name } })).data!.findTags.tags;
    assert.ok(picker.some((t: { id: string }) => t.id === real.tags[0]!.id));
    const stats = (await dir(host, "GetStats")).data!.stats;
    assert.equal(stats.scene_count, items.length);
    assert.equal(stats.tag_count, new Set(realScenes.flatMap((s) => s.tags.map((t) => t.id))).size);
  });

  it("serves a Studio logo through Ether like the other images", async () => {
    const { host, cached } = hostWithLibrary();
    const i = "0".repeat(8) + "-0000-4000-8000-" + "0".repeat(12);
    const r = await stashRoute(host, { method: "GET", path: `/studio/${real.studio!.id}/image`, query: { i } });
    assert.equal(r.status, 200);
    assert.deepEqual(cached, [`https://stashdb.org/images/${i}`]);
  });
});

describe("watch history and favourites, per Viewer", () => {
  const db = new FakeStashDB();
  db.scenes = realScenes;
  const real = realScenes[0]!;
  const as = (host: MemoryHost, viewer: string | null, op: string, variables: Record<string, unknown> = {}) =>
    answer(host, { operationName: op, query: `mutation ${op} { x }`, variables }, { stashdb: db, viewer }) as Promise<{ data?: Record<string, any>; errors?: { extensions?: { code?: string } }[] }>;
  const scene = async (host: MemoryHost, viewer: string) => (await as(host, viewer, "FindScene", { id: real.id })).data!.findScene;

  it("keeps a resume point, plays, O-count and a rating for each Viewer apart", async () => {
    const { host } = hostWithLibrary();
    await as(host, "7", "SceneSaveActivity", { id: real.id, resume_time: 120.5, play_duration: 30 });
    await as(host, "7", "SceneSaveActivity", { id: real.id, resume_time: 200, play_duration: 80 });
    assert.equal((await as(host, "7", "SceneAddPlay", { id: real.id })).data!.sceneAddPlay.count, 1);
    assert.equal((await as(host, "7", "SceneIncrementPlayCount", { id: real.id })).data!.sceneIncrementPlayCount, 2);
    assert.equal((await as(host, "7", "SceneAddO", { id: real.id })).data!.sceneAddO.count, 1);
    assert.equal((await as(host, "7", "SceneUpdate", { input: { id: real.id, rating100: 80 } })).data!.sceneUpdate.rating100, 80);
    const s = await scene(host, "7");
    assert.deepEqual([s.resume_time, s.play_duration, s.play_count, s.o_counter, s.rating100], [200, 110, 2, 1, 80]);
    const other = await scene(host, "8");
    assert.deepEqual([other.resume_time, other.play_count, other.rating100], [null, 0, null], "another Viewer sees none of it");
    const listed = (await as(host, "7", "FindScenes", { filter: { per_page: 50 } })).data!.findScenes.scenes.find((x: { id: string }) => x.id === real.id);
    assert.equal(listed.play_count, 2, "lists show it too");
  });

  it("clears a rating, and refuses any other Scene change as read-only", async () => {
    const { host } = hostWithLibrary();
    await as(host, "7", "UpdateSceneRating", { id: real.id, rating: 60 });
    await as(host, "7", "SceneUpdate", { input: { id: real.id, rating100: null } });
    assert.equal((await scene(host, "7")).rating100, null);
    const r = await as(host, "7", "SceneUpdate", { input: { id: real.id, title: "x" } });
    assert.equal(r.errors![0]!.extensions!.code, "READ_ONLY");
    assert.deepEqual(await host.kv.list("watch/"), [], "nothing left once back to defaults");
  });

  it("saves nothing without a Viewer, or for an id that is not StashDB's", async () => {
    const { host } = hostWithLibrary();
    assert.equal((await as(host, null, "SceneAddO", { id: real.id })).errors![0]!.extensions!.code, "UNAUTHENTICATED");
    assert.equal((await as(host, "7", "SceneAddO", { id: "../x" })).errors![0]!.extensions!.code, "NOT_FOUND");
    assert.deepEqual((await host.kv.list("")).filter((k) => !k.startsWith("counts/")), [], "nothing but the Scene counts the catalogue keeps");
  });

  it("stars Performers, Studios and Tags, and lists only a Viewer's own stars", async () => {
    const { host } = hostWithLibrary();
    const performer = real.performers[0]!.performer;
    const r = await as(host, "7", "UpdatePerformerFavorite", { id: performer.id, favorite: true });
    assert.deepEqual(r.data!.performerUpdate, { __typename: "Performer", id: performer.id, favorite: true });
    await as(host, "7", "UpdateStudioFavorite", { id: real.studio!.id, favorite: true });
    await as(host, "7", "UpdateTagFavorite", { id: real.tags[0]!.id, favorite: true });
    assert.equal((await as(host, "7", "FindPerformer", { id: performer.id })).data!.findPerformer.favorite, true);
    assert.equal((await as(host, "8", "FindPerformer", { id: performer.id })).data!.findPerformer.favorite, false);
    const mine = (await as(host, "7", "FindPerformers", { performer_filter: { filter_favorites: true } })).data!.findPerformers;
    assert.deepEqual([mine.count, mine.performers.map((p: { id: string }) => p.id)], [1, [performer.id]]);
    assert.equal((await as(host, "8", "FindPerformers", { performer_filter: { filter_favorites: true } })).data!.findPerformers.count, 0);
    assert.equal((await as(host, "7", "FindStudios", { studio_filter: { favorite: true } })).data!.findStudios.studios[0].id, real.studio!.id);
    assert.equal((await as(host, "7", "FindTags", { tag_filter: { favorite: true } })).data!.findTags.tags[0].favorite, true);
    await as(host, "7", "UpdatePerformerFavorite", { id: performer.id, favorite: false });
    assert.equal((await as(host, "7", "FindPerformers", { performer_filter: { filter_favorites: true } })).data!.findPerformers.count, 0);
  });

  it("sorts a Viewer's own Performers and Studios as asked, not by when they were starred (#155)", async () => {
    const { host } = hostWithLibrary();
    const performers = [...new Map(realScenes.flatMap((sc) => sc.performers.map(({ performer }) => [performer.id, performer.name] as const))).entries()].slice(0, 4);
    assert.ok(performers.length >= 3);
    for (const [id] of performers) await as(host, "7", "UpdatePerformerFavorite", { id, favorite: true });
    const names = (r: { data?: Record<string, any> }) => r.data!.findPerformers.performers.map((p: { name: string }) => p.name);
    const byName = [...performers.map(([, n]) => n)].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
    assert.deepEqual(names(await as(host, "7", "FindPerformers", { filter: { sort: "name", direction: "ASC" }, performer_filter: { filter_favorites: true } })), byName);
    assert.deepEqual(names(await as(host, "7", "FindPerformers", { filter: { sort: "name", direction: "DESC" }, performer_filter: { filter_favorites: true } })), [...byName].reverse());
    const page2 = await as(host, "7", "FindPerformers", { filter: { sort: "name", direction: "ASC", per_page: 2, page: 2 }, performer_filter: { filter_favorites: true } });
    assert.deepEqual(names(page2), byName.slice(2, 4), "paged after sorting");

    const studios = [...new Map(realScenes.flatMap((sc) => (sc.studio ? [[sc.studio.id, sc.studio.name] as const] : []))).entries()].slice(0, 3);
    for (const [id, , rating] of studios.map(([id, n], i) => [id, n, [20, 80, 50][i]!] as const)) {
      await as(host, "7", "UpdateStudioFavorite", { id, favorite: true });
      await as(host, "7", "StudioUpdate", { input: { id, rating100: rating } });
    }
    const ids = (r: { data?: Record<string, any> }) => r.data!.findStudios.studios.map((x: { id: string }) => x.id);
    const want = studios.map(([id], i) => [id, [20, 80, 50][i]!] as const).sort((a, b) => b[1] - a[1]).map(([id]) => id);
    assert.deepEqual(ids(await as(host, "7", "FindStudios", { filter: { sort: "rating", direction: "DESC" }, studio_filter: { favorite: true } })), want);
  });

  it("lists every one of more than 500 favourites, with the right count (#203)", async () => {
    const { host } = hostWithLibrary();
    // 501 Studios, named in another order than they are starred in.
    const studios = Array.from({ length: 501 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, name: `Studio ${String((i * 37) % 501).padStart(3, "0")}` }));
    const many = new FakeStashDB();
    many.scenes = studios.map((studio, i) => ({ ...FakeStashDB.scene(i, 0), studio }) as StashScene);
    const ask = (op: string, variables: Record<string, unknown>) =>
      answer(host, { operationName: op, query: `mutation ${op} { x }`, variables }, { stashdb: many, viewer: "7" }) as Promise<{ data?: Record<string, any>; errors?: { message: string }[] }>;
    /** Every page of the Viewer's favourite Studios, sorted by name as StashFlow asks: each page's count, and the names. */
    const favourites = async (q?: string) => {
      const counts = new Set<number>();
      const names: string[] = [];
      for (let page = 1; ; page++) {
        const r = await ask("FindStudios", { filter: { sort: "name", direction: "ASC", per_page: 100, page, ...(q ? { q } : {}) }, studio_filter: { favorite: true } });
        assert.equal(r.errors, undefined, r.errors?.[0]?.message);
        counts.add(r.data!.findStudios.count);
        names.push(...r.data!.findStudios.studios.map((x: { name: string }) => x.name));
        if (r.data!.findStudios.studios.length < 100) return { counts: [...counts], names };
      }
    };
    const byName = (list: { name: string }[]) => list.map((x) => x.name).sort();
    for (const x of studios.slice(0, 500)) await ask("UpdateStudioFavorite", { id: x.id, favorite: true });
    assert.deepEqual(await favourites(), { counts: [500], names: byName(studios.slice(0, 500)) }, "500 favourites: sorted as asked");
    await ask("UpdateStudioFavorite", { id: studios[500]!.id, favorite: true });
    // One more than can be read to sort them: every one, newest star first, on every page the count of them all.
    assert.deepEqual(await favourites(), { counts: [501], names: studios.map((x) => x.name).reverse() });
    // A search past the bound reads the 500 newest stars: the oldest star is not among what it finds.
    assert.equal(studios[0]!.name, "Studio 000");
    assert.deepEqual(await favourites("Studio 00"), { counts: [9], names: byName(studios.slice(1).filter((x) => x.name.startsWith("Studio 00"))) });
  });

  it("puts a Viewer's rated Performers first under a search too, only those it finds, then StashDB's order (#157)", async () => {
    const { host } = hostWithLibrary();
    const all = (await db.performers({ page: 1, per_page: 200, sort: "NAME", direction: "ASC" })).performers;
    const word = "an";
    const found = all.filter((p) => p.name.toLowerCase().includes(word));
    assert.ok(found.length > 1);
    const best = found.at(-1)!;
    const other = all.find((p) => !p.name.toLowerCase().includes(word))!;
    await as(host, "7", "PerformerUpdate", { input: { id: best.id, rating100: 60 } });
    await as(host, "7", "PerformerUpdate", { input: { id: other.id, rating100: 100 } });
    const r = (await as(host, "7", "FindPerformers", { filter: { q: word, sort: "rating", direction: "DESC", per_page: 25 } })).data!.findPerformers;
    const ids = r.performers.map((p: { id: string }) => p.id);
    assert.equal(ids[0], best.id, "the rated one the search finds comes first, though last by name");
    assert.ok(!ids.includes(other.id), "a rated one the search does not find is left out");
    assert.deepEqual(new Set(ids), new Set(found.map((p) => p.id)), "each found once");
    // However many StashDB finds: the rest is its own order, page by page, not read whole.
    const big = new FakeStashDB();
    big.scenes = realScenes;
    const own = big.performers.bind(big);
    big.performers = async (input: DirectoryQuery) => ({ ...(await own(input)), count: 70_000 });
    const wide = (await answer(host, { operationName: "FindPerformers", query: "query FindPerformers { x }", variables: { filter: { q: word, sort: "rating", direction: "DESC" } } }, { stashdb: big, viewer: "7" })) as { data?: Record<string, any>; errors?: unknown[] };
    assert.equal(wide.errors, undefined);
    assert.equal(wide.data!.findPerformers.performers[0].id, best.id);
    // A criterion only StashDB checks (a Performer's Studio) is answered in StashDB's order, not refused.
    const studio = real.studio!.id;
    const byStudio = await as(host, "7", "FindPerformers", { filter: { sort: "rating", direction: "DESC" }, performer_filter: { studios: { value: [studio], modifier: "INCLUDES" } } });
    assert.equal(byStudio.errors, undefined);
  });

  it("filters Scenes to a Viewer's favourite Performers", async () => {
    const { host, browses } = hostWithLibrary();
    const performer = real.performers[0]!.performer;
    assert.equal((await as(host, "7", "FindScenes", { scene_filter: { performer_favorite: true } })).data!.findScenes.count, 0, "none starred yet");
    await as(host, "7", "UpdatePerformerFavorite", { id: performer.id, favorite: true });
    const r = await as(host, "7", "FindScenes", { scene_filter: { performer_favorite: true } });
    assert.deepEqual(browses.at(-1)!.facets, { performers: [performer.name] });
    assert.ok(r.data!.findScenes.scenes.some((s: { id: string }) => s.id === real.id));
  });

  it("reads the Viewer from Ether's header on the adapter route", async () => {
    const { host } = hostWithLibrary();
    const body = JSON.stringify({ operationName: "SceneAddO", query: "mutation SceneAddO($id: ID!) { sceneAddO(id: $id) { count } }", variables: { id: real.id } });
    await handle({ method: "POST", path: "/ether/v1/frontend/stash/graphql", headers: { "X-Ether-Viewer": "12" }, body }, host);
    assert.deepEqual(await host.kv.list("watch/"), [`watch/12/${real.id[0]}`]);
    const forged = await handle({ method: "POST", path: "/ether/v1/frontend/stash/graphql", headers: { "X-Ether-Viewer": "../1" }, body }, host);
    assert.equal((forged.body as unknown as { errors: { extensions: { code: string } }[] }).errors[0]!.extensions.code, "UNAUTHENTICATED");
  });
});

describe("filters", () => {
  const builtIns = ["Available to play", "Everything", "Trending on StashDB"];
  const db = new FakeStashDB();
  db.scenes = realScenes;
  const [a, b, c] = realScenes as [StashScene, StashScene, StashScene];
  const run = (host: MemoryHost, viewer: string | null, op: string, variables: Record<string, unknown> = {}) =>
    answer(host, { operationName: op, query: `${op.startsWith("Find") ? "query" : "mutation"} ${op} { x }`, variables }, { stashdb: db, viewer, names: async (_k, ids) => ids.map((id) => `name-of-${id}`) }) as Promise<{ data?: Record<string, any>; errors?: { message: string; extensions?: { code?: string } }[] }>;
  const scenes = (host: MemoryHost, viewer: string | null, scene_filter: Record<string, unknown>, filter: Record<string, unknown> = {}) =>
    run(host, viewer, "FindScenes", { filter: { per_page: 50, ...filter }, scene_filter });

  it("turns numbers and dates into Ether ranges, a NOT into two", () => {
    assert.deepEqual(rangesOf({ value: 300, modifier: "GREATER_THAN" }, "x", 0, 99), ["301..99"]);
    assert.deepEqual(rangesOf({ value: 5, value2: 2, modifier: "BETWEEN" }, "x"), ["2..5"]);
    assert.deepEqual(rangesOf({ value: 5, modifier: "NOT_EQUALS" }, "x", 0, 9), ["0..4", "6..9"]);
    const day = Date.UTC(2024, 0, 2) / 1000;
    assert.deepEqual(dateRanges({ value: "2024-01-02", modifier: "EQUALS" }, "date"), [`${day}..${day + 86_399}`]);
    assert.deepEqual(dateRanges({ value: "2024-01-02", modifier: "GREATER_THAN" }, "date"), [`${day + 86_400}..1000000000000000`]);
    assert.equal(passes({ value: 40, modifier: "GREATER_THAN" }, null), false, "unrated never passes a rating test");
    assert.equal(passes({ modifier: "IS_NULL" }, null), true);
  });

  it("asks Ether for dates, durations, titles and Studios it can match", async () => {
    const { host, browses } = hostWithLibrary();
    await scenes(host, "7", {
      date: { value: "2024-01-02", modifier: "GREATER_THAN" },
      duration: { value: 600, modifier: "GREATER_THAN" },
      title: { value: "beach", modifier: "INCLUDES" },
      studios: { value: [a.studio!.id], modifier: "INCLUDES", depth: null, excludes: null },
      organized: false,
      custom_fields: [],
      rating100: null,
    });
    const q = browses.at(-1)!;
    assert.equal(q.query, "beach");
    assert.deepEqual(q.facets!.duration, ["601..1000000000000000"]);
    assert.deepEqual(q.facets!.studio, [`name-of-${a.studio!.id}`]);
    assert.equal(q.facets!.released!.length, 1);
  });

  it("answers rating, play count and O-count from the Viewer's own history", async () => {
    const { host } = hostWithLibrary();
    await run(host, "7", "UpdateSceneRating", { id: a.id, rating: 80 });
    await run(host, "7", "UpdateSceneRating", { id: b.id, rating: 20 });
    await run(host, "7", "SceneAddPlay", { id: c.id });
    const rated = await scenes(host, "7", { rating100: { value: 40, modifier: "GREATER_THAN" } });
    assert.deepEqual(rated.data!.findScenes.scenes.map((s: { id: string }) => s.id), [a.id]);
    const played = await scenes(host, "7", { play_count: { value: 0, modifier: "GREATER_THAN" } });
    assert.deepEqual(played.data!.findScenes.scenes.map((s: { id: string }) => s.id), [c.id]);
    assert.equal((await scenes(host, "8", { rating100: { value: 40, modifier: "GREATER_THAN" } })).data!.findScenes.count, 0, "another Viewer's ratings are not mine");
  });

  it("sorts by the last O, latest first, then every other Scene newest first", async () => {
    const { host } = hostWithLibrary();
    await run(host, "7", "SceneAddO", { id: c.id });
    await new Promise((r) => setTimeout(r, 5));
    await run(host, "7", "SceneIncrementO", { id: b.id });
    const ids = (await scenes(host, "7", {}, { sort: "last_o_at", direction: "DESC" })).data!.findScenes.scenes.map((s: { id: string }) => s.id);
    assert.deepEqual(ids.slice(0, 2), [b.id, c.id]);
    const asc = (await scenes(host, "7", {}, { sort: "last_o_at", direction: "ASC" })).data!.findScenes.scenes.map((s: { id: string }) => s.id);
    assert.deepEqual(asc.slice(0, 2), [c.id, b.id]);
  });

  it("sorts by production date as by release date", async () => {
    const { host } = hostWithLibrary();
    const by = async (sort: string) => (await scenes(host, "7", {}, { sort, direction: "DESC" })).data!.findScenes.scenes.map((s: { id: string }) => s.id);
    assert.deepEqual(await by("production_date"), await by("date"));
  });

  it("sorts by the Viewer's rating: rated Scenes best first, then every other Scene newest first", async () => {
    const { host } = hostWithLibrary();
    await run(host, "7", "UpdateSceneRating", { id: b.id, rating: 60 });
    await run(host, "7", "UpdateSceneRating", { id: c.id, rating: 100 });
    const r = await scenes(host, "7", {}, { sort: "rating", direction: "DESC" });
    const ids = r.data!.findScenes.scenes.map((s: { id: string }) => s.id);
    assert.deepEqual(ids.slice(0, 2), [c.id, b.id], "rated first, best first");
    const all = await scenes(host, "7", {}, { sort: "date", direction: "DESC" });
    const newest = all.data!.findScenes.scenes.map((s: { id: string }) => s.id).filter((id: string) => id !== b.id && id !== c.id);
    assert.deepEqual(ids.slice(2), newest, "then the rest, newest first, each once");
    assert.equal(r.data!.findScenes.count, all.data!.findScenes.count);
    // Paged: page 2 of one carries on where page 1 stopped.
    const p2 = await scenes(host, "7", {}, { sort: "rating", direction: "DESC", per_page: 1, page: 2 });
    assert.deepEqual(p2.data!.findScenes.scenes.map((s: { id: string }) => s.id), [b.id]);
    const p3 = await scenes(host, "7", {}, { sort: "rating", direction: "DESC", per_page: 1, page: 3 });
    assert.deepEqual(p3.data!.findScenes.scenes.map((s: { id: string }) => s.id), [newest[0]]);
  });

  it("refuses what it cannot answer, naming it, instead of showing everything", async () => {
    const { host } = hostWithLibrary();
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ resolution: { value: "FULL_HD", modifier: "EQUALS" } }, /resolution/],
      [{ title: { value: "x", modifier: "MATCHES_REGEX" } }, /title with "matches regex"/],
    ];
    for (const [filter, message] of cases) {
      const r = await scenes(host, "7", filter);
      assert.equal(r.errors![0]!.extensions!.code, "UNSUPPORTED_FILTER");
      assert.match(r.errors![0]!.message, message);
    }
  });

  it("asks Ether for fields that are empty or set, and for titles that leave words out (ether#807)", async () => {
    const { host, browses } = hostWithLibrary();
    const asked = async (scene_filter: Record<string, unknown>) => {
      const r = await scenes(host, "7", scene_filter);
      assert.equal(r.errors, undefined, r.errors?.[0]?.message);
      const { empty, excludeQuery } = browses.at(-1)!;
      return { empty, excludeQuery, ids: (r.data!.findScenes.scenes as { id: string }[]).map((x) => x.id) };
    };
    assert.deepEqual((await asked({ tags: { value: [], modifier: "IS_NULL" } })).empty, { tags: true });
    assert.deepEqual((await asked({ performers: { value: [], modifier: "NOT_NULL" } })).empty, { performers: false });
    assert.deepEqual((await asked({ studios: { value: [], modifier: "IS_NULL" } })).empty, { studio: true });
    assert.deepEqual((await asked({ date: { value: "", modifier: "IS_NULL" } })).empty, { released: true });
    assert.deepEqual((await asked({ production_date: { value: "", modifier: "NOT_NULL" } })).empty, { production: false });
    assert.deepEqual((await asked({ duration: { value: 0, modifier: "IS_NULL" } })).empty, { duration: true });
    const every = await asked({});
    const notA = await asked({ title: { value: a.title, modifier: "EXCLUDES" } });
    assert.equal(notA.excludeQuery, a.title);
    assert.ok(!notA.ids.includes(a.id) && every.ids.includes(a.id), "the Scene with that title is left out");
    assert.equal(notA.ids.length, every.ids.length - every.ids.filter((id) => id === a.id).length);
  });

  it("answers the number of Performers and Tags, missing data and the StashDB id (#141)", async () => {
    const names: NameLookup = async (_k, ids) => ids.map((id) => `name-of-${id}`);
    const asked = async (scene_filter: Record<string, unknown>) => {
      const plan = await sceneQuery({}, scene_filter, { names });
      return { ...plan.query, none: plan.empty };
    };
    const big = "1000000000000000";
    assert.deepEqual((await asked({ performer_count: { value: 1, modifier: "GREATER_THAN" } })).facets!.performerCount, [`2..${big}`]);
    assert.deepEqual((await asked({ tag_count: { value: 3, value2: 1, modifier: "BETWEEN" } })).facets!.tagCount, ["1..3"]);
    assert.deepEqual((await asked({ performer_count: { value: 0, modifier: "NOT_EQUALS" } })).facets!.performerCount, [`1..${big}`]);
    assert.equal((await asked({ performer_count: { value: 0, modifier: "LESS_THAN" } })).none, true);
    assert.equal((await asked({ tag_count: { value: 0, modifier: "IS_NULL" } })).none, true, "every Scene has a count");

    assert.deepEqual((await asked({ is_missing: "date" })).empty, { released: true });
    assert.deepEqual((await asked({ is_missing: "studio" })).empty, { studio: true });
    assert.deepEqual((await asked({ is_missing: "tags" })).empty, { tags: true });
    assert.deepEqual((await asked({ is_missing: "performers" })).empty, { performers: true });
    assert.deepEqual((await sceneQuery({}, { is_missing: "performers" }, { names, performerIds: true })).query.empty, { performerIds: true });
    assert.deepEqual((await asked({ is_missing: "production_date" })).empty, { production: true });
    assert.deepEqual((await asked({ is_missing: "stash_id" })).facets![LOCAL_SCENE_FIELD], ["yes"]);
    const galleries = await asked({ is_missing: "galleries" });
    assert.ok(!galleries.none && !galleries.facets && !galleries.empty, "no Scene has a gallery: every Scene");

    assert.deepEqual((await asked({ stash_id_endpoint: { modifier: "IS_NULL" } })).facets![LOCAL_SCENE_FIELD], ["yes"]);
    assert.deepEqual((await asked({ stash_id_endpoint: { endpoint: STASHDB_URL, modifier: "NOT_NULL" } })).excludeFacets![LOCAL_SCENE_FIELD], ["yes"]);
    assert.deepEqual((await asked({ stash_id_endpoint: { stash_id: a.id, modifier: "EQUALS" } })).facets!.stashId, [a.id]);
    assert.deepEqual((await asked({ stash_id_endpoint: { stash_id: a.id, modifier: "NOT_EQUALS" } })).excludeFacets!.stashId, [a.id]);
    const local = `local-${"0".repeat(32)}`;
    assert.equal((await asked({ stash_id_endpoint: { stash_id: local, modifier: "EQUALS" } })).none, true, "a Local Scene's own id is no StashDB id (#148)");
    const notLocal = await asked({ stash_id_endpoint: { stash_id: local, modifier: "NOT_EQUALS" } });
    assert.ok(!notLocal.none && !notLocal.facets && !notLocal.excludeFacets, "every Scene");
    assert.equal((await asked({ stash_id_endpoint: { endpoint: "https://other.box/graphql", modifier: "NOT_NULL" } })).none, true, "no id from another box");
    const otherNone = await asked({ stash_id_endpoint: { endpoint: "https://other.box/graphql", modifier: "NOT_EQUALS" } });
    assert.ok(!otherNone.none && !otherNone.facets && !otherNone.excludeFacets, "no id from another box: every Scene");
    assert.deepEqual((await asked({ stash_id_count: { value: 1, modifier: "EQUALS" } })).excludeFacets![LOCAL_SCENE_FIELD], ["yes"]);
    assert.deepEqual((await asked({ stash_id_count: { value: 1, modifier: "LESS_THAN" } })).facets![LOCAL_SCENE_FIELD], ["yes"]);
    assert.equal((await asked({ stash_id_count: { value: 1, modifier: "GREATER_THAN" } })).none, true);
  });

  it("skips a list criterion StashFlow left with no values, and answers Performer Tags' none and any (#145)", async () => {
    const names: NameLookup = async (_k, ids) => ids.map((id) => `name-of-${id}`);
    const plan = (f: Record<string, unknown>) => sceneQuery({}, f, { names });
    const tagsOnly = await plan({ tags: { value: ["t1"], modifier: "INCLUDES" } });
    for (const left of [
      { performer_tags: { value: [], modifier: "INCLUDES_ALL", depth: null, excludes: null } },
      { groups: { value: [], modifier: "INCLUDES" } },
      { galleries: { value: [], modifier: "EXCLUDES" } },
    ]) {
      const p = await plan({ tags: { value: ["t1"], modifier: "INCLUDES" }, ...left });
      assert.deepEqual([p.query, p.empty], [tagsOnly.query, tagsOnly.empty], JSON.stringify(left));
    }
    const noneOf = await plan({ performer_tags: { value: [], modifier: "IS_NULL" } });
    assert.ok(!noneOf.empty && !noneOf.query.facets, "no Performer has a Tag: every Scene");
    assert.equal((await plan({ performer_tags: { value: [], modifier: "NOT_NULL" } })).empty, true);
    assert.equal((await plan({ performer_tags: { value: [], modifier: "EXCLUDES" , excludes: null } })).empty, false);
    await assert.rejects(plan({ performer_tags: { value: ["t1"], modifier: "INCLUDES" } }), /performer tags/);
  });

  it("still refuses what the Scenes do not carry, naming why (#141)", async () => {
    const { host } = hostWithLibrary();
    for (const [filter, message] of [
      [{ is_missing: "details" }, /missing details/],
      [{ is_missing: "cover" }, /missing cover/],
      [{ performer_tags: { value: ["t"], modifier: "INCLUDES" } }, /performer tags/],
    ] as [Record<string, unknown>, RegExp][]) {
      const r = await scenes(host, "7", filter);
      assert.equal(r.errors![0]!.extensions!.code, "UNSUPPORTED_FILTER");
      assert.match(r.errors![0]!.message, message);
    }
  });

  it("asks Ether to exclude Performers, Studios and Tags, or to require all of several (#626)", async () => {
    const { host, browses } = hostWithLibrary();
    const [t1, t2] = [a.tags[0]!.id, a.tags[1]!.id];
    const p = a.performers[0]!.performer.id;
    const asked = async (scene_filter: Record<string, unknown>) => {
      // The names here are made up: the real ones the last answer noted for these Tags (`tag-ids.ts`) are not theirs.
      await host.kv.delete(TAG_IDS_KEY);
      restartInstanceForTest(host);
      const r = await scenes(host, "7", scene_filter);
      assert.equal(r.errors, undefined, r.errors?.[0]?.message);
      const { facets, allFacets, excludeFacets } = browses.at(-1)!;
      return { facets, allFacets, excludeFacets };
    };
    // As StashFlow's criterion_mapping.dart sends them.
    assert.deepEqual(await asked({ tags: { value: [t1, t2], modifier: "EXCLUDES", depth: 0 } }), {
      facets: undefined,
      allFacets: undefined,
      excludeFacets: { tags: [`name-of-${t1}`, `name-of-${t2}`] },
    });
    assert.deepEqual(await asked({ tags: { value: [t1, t2], modifier: "INCLUDES_ALL", depth: 0 } }), {
      facets: undefined,
      allFacets: { tags: [`name-of-${t1}`, `name-of-${t2}`] },
      excludeFacets: undefined,
    });
    assert.deepEqual(await asked({ tags: { value: [t1], excludes: [t2], modifier: "INCLUDES", depth: 0 } }), {
      facets: { tags: [`name-of-${t1}`] },
      allFacets: undefined,
      excludeFacets: { tags: [`name-of-${t2}`] },
    });
    assert.deepEqual(await asked({ performers: { value: [p], modifier: "NOT_EQUALS" }, studios: { value: [a.studio!.id], modifier: "EXCLUDES" } }), {
      facets: undefined,
      allFacets: undefined,
      excludeFacets: { performers: [`name-of-${p}`], studio: [`name-of-${a.studio!.id}`] },
    });
    assert.deepEqual(await asked({ performers: { value: [p, "other"], modifier: "INCLUDES_ALL" }, performer_favorite: false }), {
      facets: undefined,
      allFacets: { performers: [`name-of-${p}`, "name-of-other"] },
      excludeFacets: undefined,
    });
  });

  it("lists Scenes a Viewer never played or rated through an exclusion (#626)", async () => {
    const { host, browses } = hostWithLibrary();
    await run(host, "7", "SceneAddPlay", { id: c.id });
    await run(host, "7", "UpdateSceneRating", { id: b.id, rating: 60 });
    const unplayed = await scenes(host, "7", { play_count: { value: 0, modifier: "EQUALS" } });
    assert.deepEqual(browses.at(-1)!.excludeFacets, { stashId: [c.id] }, "every Scene but the played one");
    assert.equal(unplayed.data!.findScenes.count, realScenes.length - 1);
    assert.ok(!unplayed.data!.findScenes.scenes.some((s: { id: string }) => s.id === c.id));
    const unrated = await scenes(host, "7", { rating100: { modifier: "IS_NULL" } });
    assert.equal(unrated.data!.findScenes.count, realScenes.length - 1);
    assert.ok(!unrated.data!.findScenes.scenes.some((s: { id: string }) => s.id === b.id));
    const none = await scenes(host, "8", { play_count: { value: 0, modifier: "EQUALS" } });
    assert.equal(none.data!.findScenes.count, realScenes.length, "a Viewer with no history: every Scene");
    assert.match((await scenes(host, null, { play_count: { value: 0, modifier: "EQUALS" } })).errors![0]!.message, /without signing in/);
  });

  it("keeps within Ether's 256 facet values a browse may carry, naming the rest beside the query", async () => {
    const names: NameLookup = async (_k, ids) => ids.map((id) => `n-${id}`);
    const ids = (n: number, p = "s") => Array.from({ length: n }, (_, i) => `${p}${i}`);
    const history = (list: string[]) => async () => Object.fromEntries(list.map((id) => [id, { plays: 1 } as Watched]));
    const count = (plan: ScenePlan) => [plan.query.facets, plan.query.allFacets, plan.query.excludeFacets].flatMap((m) => Object.values(m ?? {})).flat().length;
    // Played Scenes, with ten Tags: the ids fill what the Tags leave, and more go beside the query.
    const played = await sceneQuery({}, { play_count: { value: 0, modifier: "GREATER_THAN" }, tags: { value: ids(10, "t") } }, { names, history: history(ids(246)) });
    assert.equal(count(played), 256);
    const more = await sceneQuery({}, { play_count: { value: 0, modifier: "GREATER_THAN" }, tags: { value: ids(10, "t") } }, { names, history: history(ids(400)) });
    assert.deepEqual([count(more), more.among!.length], [10, 400]);
    // Unplayed Scenes when too many were played to exclude them all.
    const left = await sceneQuery({}, { play_count: { value: 0, modifier: "EQUALS" } }, { names, history: history(ids(300)) });
    assert.deepEqual([count(left), left.without!.length], [0, 300]);
    const fits = await sceneQuery({}, { play_count: { value: 0, modifier: "EQUALS" } }, { names, history: history(ids(256)) });
    assert.equal(fits.query.excludeFacets!.stashId!.length, 256);
    await assert.rejects(sceneQuery({}, { tags: { value: ids(200, "t"), excludes: ids(100, "x") } }, { names }), UnsupportedFilter);
  });

  it("meets the StashDB ID filter with a history filter, and with a sort by the history (#201)", async () => {
    const { host } = hostWithLibrary();
    const id = (stash_id: string, modifier = "EQUALS") => ({ stash_id_endpoint: { endpoint: STASHDB_URL, stash_id, modifier } });
    const listed = async (scene_filter: Record<string, unknown>, filter: Record<string, unknown> = {}) => {
      const r = await scenes(host, "7", scene_filter, filter);
      assert.equal(r.errors, undefined, r.errors?.[0]?.message);
      return { count: r.data!.findScenes.count as number, ids: (r.data!.findScenes.scenes as { id: string }[]).map((s) => s.id) };
    };
    await run(host, "7", "UpdateSceneRating", { id: b.id, rating: 80 });
    for (let i = 0; i < 3; i++) await run(host, "7", "SceneAddPlay", { id: c.id });
    await run(host, "7", "SceneAddPlay", { id: a.id });
    const rated = { rating100: { value: 60, modifier: "GREATER_THAN" } };
    const unplayed = { play_count: { value: 0, modifier: "EQUALS" } };
    // A Scene asked for that the history filter does not pass: nothing, not the Scenes that pass.
    assert.deepEqual(await listed({ ...id(a.id), ...rated }), { count: 0, ids: [] }, "a Scene never rated");
    assert.deepEqual(await listed({ ...id(c.id), ...unplayed }), { count: 0, ids: [] }, "a Scene played");
    assert.deepEqual(await listed({ ...id(b.id), ...rated }), { count: 1, ids: [b.id] });
    assert.deepEqual(await listed({ ...id(b.id), ...unplayed }), { count: 1, ids: [b.id] });
    // Sorted by the history, the Scene asked for and no other, with a play count or without.
    assert.deepEqual(await listed(id(a.id), { sort: "play_count", direction: "DESC" }), { count: 1, ids: [a.id] });
    assert.deepEqual(await listed(id(b.id), { sort: "play_count", direction: "DESC" }), { count: 1, ids: [b.id] });
    assert.deepEqual(await listed({ ...id(a.id), ...unplayed }, { sort: "play_count", direction: "DESC" }), { count: 0, ids: [] });
    // A Scene left out stays out of the played ones first and of the rest after them.
    const others = await listed(id(c.id, "NOT_EQUALS"), { sort: "play_count", direction: "DESC" });
    assert.equal(others.count, realScenes.length - 1);
    assert.equal(others.ids[0], a.id, "the played Scene left first");
    assert.ok(!others.ids.includes(c.id));
  });

  it("keeps the StashDB ID filter and a history filter within Ether's 256 facet values together (#201)", async () => {
    const names: NameLookup = async (_k, ids) => ids.map((id) => `n-${id}`);
    const ids = (n: number, p = "s") => Array.from({ length: n }, (_, i) => `${p}${i}`);
    const history = (list: string[], w: Watched = { plays: 1 } as Watched) => async () => Object.fromEntries(list.map((id) => [id, w]));
    const asked = (stash_id: string, modifier: string) => ({ stash_id_endpoint: { stash_id, modifier } });
    const unplayed = { play_count: { value: 0, modifier: "EQUALS" } };
    // The Scene asked for, of 400 played: it alone, whatever the bound leaves of the others.
    const one = await sceneQuery({}, { ...asked("s399", "EQUALS"), play_count: { value: 0, modifier: "GREATER_THAN" } }, { names, history: history(ids(400)) });
    assert.deepEqual([one.empty, one.query.facets], [false, { stashId: ["s399"] }]);
    // And when 400 were played, the unplayed Scene asked for is asked by its id, not by 400 exclusions.
    const fresh = await sceneQuery({}, { ...asked("x", "EQUALS"), ...unplayed }, { names, history: history(ids(400)) });
    assert.deepEqual([fresh.empty, fresh.query.facets, fresh.query.excludeFacets], [false, { stashId: ["x"] }, undefined]);
    // A Scene left out counts toward the bound beside the played ones left out, once.
    const fits = await sceneQuery({}, { ...asked("x", "NOT_EQUALS"), ...unplayed }, { names, history: history(ids(255)) });
    assert.deepEqual(fits.query.excludeFacets!.stashId, ["x", ...ids(255)]);
    const past = await sceneQuery({}, { ...asked("x", "NOT_EQUALS"), ...unplayed }, { names, history: history(ids(256)) });
    assert.deepEqual([past.query.excludeFacets, past.without!.length], [{ stashId: ["x"] }, 256]);
    const twice = await sceneQuery({}, { ...asked("s7", "NOT_EQUALS"), ...unplayed }, { names, history: history(ids(256)) });
    assert.equal(twice.query.excludeFacets!.stashId!.length, 256, "a played Scene also left out by id is one value");
    // A Group left out (`unlisted`) stays left out beside the played Scenes.
    const group = await sceneQuery({}, unplayed, { names, history: history(["p1"]), unlisted: ["u1", "u2"] });
    assert.deepEqual(group.query.excludeFacets!.stashId, ["u1", "u2", "p1"]);
    // Trending within both: the trending Scenes that are the one asked for and pass the history.
    const rated = history(["t2", "t3"], { rating: 80 } as Watched);
    const trending = await sceneQuery({ sort: "trending" }, { ...asked("t2", "EQUALS"), rating100: { value: 60, modifier: "GREATER_THAN" } }, { names, history: rated, trending: async () => ["t1", "t2", "t3"] });
    assert.deepEqual([trending.query.facets, trending.order], [{ stashId: ["t2"] }, ["t2"]]);
    // Sorted by the history: the Scenes asked for with a value first, the others of them after; never the library.
    const sorted = await sceneQuery({ sort: "play_count" }, asked("s1", "EQUALS"), { names, history: history(ids(3)) });
    assert.deepEqual([sorted.order, sorted.query.facets, sorted.rest], [["s1"], { stashId: ["s1"] }, undefined]);
    const never = await sceneQuery({ sort: "play_count" }, asked("x", "EQUALS"), { names, history: history(ids(3)) });
    assert.deepEqual([never.order, never.query.facets, never.rest], [undefined, { stashId: ["x"] }, undefined]);
  });

  it("answers Organized as Available: the chips StashFlow keeps per device and in presets", async () => {
    const [x, y] = realScenes as [StashScene, StashScene];
    const { host, browses } = hostWithLibrary([sceneToItem(x, true), ...realScenes.slice(1).map((s) => sceneToItem(s, false))]);
    const on = (await scenes(host, "7", { organized: true })).data!.findScenes;
    assert.deepEqual(browses.at(-1)!.facets!.availability, ["yes"]);
    assert.deepEqual(on.scenes.map((s: { id: string }) => s.id), [x.id]);
    assert.equal(on.scenes[0].organized, true, "the Scene says so too");
    const off = (await scenes(host, "7", { organized: false })).data!.findScenes;
    assert.deepEqual(browses.at(-1)!.facets!.availability, ["no"]);
    assert.equal(off.count, realScenes.length - 1);
    assert.ok(off.scenes.some((s: { id: string; organized: boolean }) => s.id === y.id && s.organized === false));
    await scenes(host, "7", { organized: null });
    assert.equal(browses.at(-1)!.facets?.availability, undefined, "All: no facet");
  });

  it("asks StashDB for the Performer criteria it has, and refuses the rest", async () => {
    const { host } = hostWithLibrary();
    // Height, hair colour and the like are refused on StashDB's list, which ignores them (2026-11-25).
    await run(host, "7", "FindPerformers", { performer_filter: { country: { value: "US", modifier: "EQUALS" }, age: { value: 30, modifier: "LESS_THAN" }, aliases: { value: "riley", modifier: "INCLUDES" }, ignore_auto_tag: false } });
    const asked = db.directoryAsked.at(-1)!;
    assert.deepEqual([asked.country, asked.age, asked.names], [{ value: "US", modifier: "EQUALS" }, { value: 30, modifier: "LESS_THAN" }, "riley"], "aliases through `names`, which StashDB applies");
    for (const f of [{ height_cm: { value: 170, modifier: "GREATER_THAN" } }, { career_start: { value: "2020-01-01", modifier: "GREATER_THAN" } }, { tattoos: { value: "arm", modifier: "INCLUDES" } }]) {
      const refused = await run(host, "7", "FindPerformers", { performer_filter: f });
      assert.match(refused.errors![0]!.message, /StashDB does not filter its Performers by it/, JSON.stringify(f));
    }
    const r = await run(host, "7", "FindPerformers", { performer_filter: { weight: { value: 60, modifier: "GREATER_THAN" } } });
    assert.match(r.errors![0]!.message, /weight/);
  });

  it("rates Performers and Studios per Viewer, lists them by rating, and refuses other edits", async () => {
    const { host } = hostWithLibrary();
    const p = a.performers[0]!.performer;
    const r = await run(host, "7", "PerformerUpdate", { input: { id: p.id, rating100: 80 } });
    assert.equal(r.data!.performerUpdate.rating100, 80);
    assert.equal((await run(host, "7", "FindPerformer", { id: p.id })).data!.findPerformer.rating100, 80);
    assert.equal((await run(host, "8", "FindPerformer", { id: p.id })).data!.findPerformer.rating100, null);
    const best = (await run(host, "7", "FindPerformers", { performer_filter: { rating100: { value: 60, modifier: "GREATER_THAN" } } })).data!.findPerformers;
    assert.deepEqual(best.performers.map((x: { id: string }) => x.id), [p.id]);
    await run(host, "7", "StudioUpdate", { input: { id: a.studio!.id, rating100: 40 } });
    assert.equal((await run(host, "7", "FindStudio", { id: a.studio!.id })).data!.findStudio.rating100, 40);
    const edit = await run(host, "7", "PerformerUpdate", { input: { id: p.id, name: "x" } });
    assert.equal(edit.errors![0]!.extensions!.code, "READ_ONLY");
  });

  it("combines favourites and ratings with other Performer filters, checked on each row", async () => {
    const { host } = hostWithLibrary();
    const people = [...new Map(realScenes.flatMap((s) => s.performers.map((p) => [p.performer.id, p.performer] as const))).values()];
    const female = people.find((p) => p.gender === "FEMALE")!;
    const male = people.find((p) => p.gender === "MALE")!;
    for (const p of [female, male]) await run(host, "7", "UpdatePerformerFavorite", { id: p.id, favorite: true });
    const asked = db.directoryAsked.length;
    const r = (await run(host, "7", "FindPerformers", { performer_filter: { filter_favorites: true, gender: { value_list: ["FEMALE"], modifier: "INCLUDES" } } })).data!.findPerformers;
    assert.deepEqual([r.count, r.performers.map((p: { id: string }) => p.id)], [1, [female.id]]);
    assert.equal(db.directoryAsked.length, asked, "StashDB was not searched, only read by id");
    await run(host, "7", "PerformerUpdate", { input: { id: male.id, rating100: 80 } });
    const rated = (await run(host, "7", "FindPerformers", { performer_filter: { rating100: { value: 60, modifier: "GREATER_THAN" }, name: { value: male.name.slice(0, 3), modifier: "INCLUDES" } } })).data!.findPerformers;
    assert.deepEqual(rated.performers.map((p: { id: string }) => p.id), [male.id]);
    const studio = await run(host, "7", "FindPerformers", { performer_filter: { filter_favorites: true, studios: { value: [a.studio!.id], modifier: "INCLUDES" } } });
    assert.match(studio.errors![0]!.message, /Studio together with favourites/);
  });

  it("sorts Performers and Studios by the Viewer's rating: rated first, best first, then StashDB's usual order", async () => {
    const { host } = hostWithLibrary();
    const people = [...new Map(realScenes.flatMap((s) => s.performers.map((p) => [p.performer.id, p.performer] as const))).values()];
    const [low, high] = [people.at(-1)!, people.at(-2)!];
    await run(host, "7", "PerformerUpdate", { input: { id: low.id, rating100: 40 } });
    await run(host, "7", "PerformerUpdate", { input: { id: high.id, rating100: 100 } });
    const usual = (await run(host, "7", "FindPerformers", { filter: { per_page: 6 } })).data!.findPerformers.performers.map((p: { id: string }) => p.id);
    const r = (await run(host, "7", "FindPerformers", { filter: { sort: "rating", direction: "DESC", per_page: 6 } })).data!.findPerformers;
    const ids = r.performers.map((p: { id: string }) => p.id);
    assert.deepEqual(ids.slice(0, 2), [high.id, low.id]);
    assert.deepEqual(ids.slice(2), usual.filter((id: string) => id !== high.id && id !== low.id).slice(0, 4), "then the page's run of the usual order, without the rated");
    assert.deepEqual(r.performers.slice(0, 2).map((p: { rating100: number }) => p.rating100), [100, 40]);
    const s = a.studio!;
    await run(host, "7", "StudioUpdate", { input: { id: s.id, rating100: 60 } });
    const studios = (await run(host, "7", "FindStudios", { filter: { sort: "rating", direction: "DESC", per_page: 3 } })).data!.findStudios;
    assert.equal(studios.studios[0].id, s.id);
  });

  it("shows no Performer twice across the pages of a rating sort when a rated one is also on the first page", async () => {
    const { host } = hostWithLibrary();
    const usual = (await run(host, "7", "FindPerformers", { filter: { per_page: 6 } })).data!.findPerformers.performers.map((p: { id: string }) => p.id);
    assert.ok(usual.length >= 4, "more Performers than a page of three");
    await run(host, "7", "PerformerUpdate", { input: { id: usual[0], rating100: 80 } });
    const page = async (n: number) =>
      (await run(host, "7", "FindPerformers", { filter: { sort: "rating", direction: "DESC", per_page: 3, page: n } })).data!.findPerformers.performers.map((p: { id: string }) => p.id);
    const shown = [...(await page(1)), ...(await page(2)), ...(await page(3))];
    assert.deepEqual(shown, usual, "the rated one, then the usual order: none twice, none missed");
    const first = (await run(host, "7", "FindPerformers", { filter: { sort: "rating", direction: "DESC", per_page: 3, page: 1 } })).data!.findPerformers;
    assert.equal(first.performers.length, 3, "page 1 comes back full with no empty slot");
    assert.equal(first.count, usual.length, "the count matches the deduplicated stream");
  });

  it("keeps the pages' runs when a rated Performer is one StashDB no longer answers for", async () => {
    const { host } = hostWithLibrary();
    const usual = (await run(host, "7", "FindPerformers", { filter: { per_page: 6 } })).data!.findPerformers.performers.map((p: { id: string }) => p.id);
    await run(host, "7", "PerformerUpdate", { input: { id: "00000000-0000-4000-8000-000000000000", rating100: 90 } });
    const page = async (n: number) =>
      (await run(host, "7", "FindPerformers", { filter: { sort: "rating", direction: "DESC", per_page: 3, page: n } })).data!.findPerformers.performers.map((p: { id: string }) => p.id);
    const shown = [...(await page(1)), ...(await page(2)), ...(await page(3))];
    assert.deepEqual(shown, usual, "none twice, none missed");
  });

  it("answers a random Performer from anywhere in the list, not always the most popular", async () => {
    const { host } = hostWithLibrary();
    const seen = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const r = (await run(host, "7", "FindPerformers", { filter: { sort: "random", direction: "DESC", per_page: 1, page: 1 } })).data!.findPerformers;
      assert.equal(r.performers.length, 1);
      seen.add(r.performers[0].id);
    }
    assert.ok(seen.size > 2, `${seen.size} different Performers in 12 tries`);
    // A seeded list gives the same page again.
    const page = async () => (await run(host, "7", "FindPerformers", { filter: { sort: "random_12345", per_page: 3, page: 2 } })).data!.findPerformers.performers.map((p: { id: string }) => p.id);
    assert.deepEqual(await page(), await page());
  });

  it("shows every Performer once across the pages of a seeded random list", async () => {
    const { host } = hostWithLibrary();
    const all = (await run(host, "7", "FindPerformers", { filter: { per_page: 50 } })).data!.findPerformers.performers.map((p: { id: string }) => p.id);
    for (const seed of [1, 7, 12345, 99999]) {
      const shown: string[] = [];
      for (let n = 1; n <= all.length + 1; n++) {
        shown.push(...(await run(host, "7", "FindPerformers", { filter: { sort: `random_${seed}`, per_page: 1, page: n } })).data!.findPerformers.performers.map((p: { id: string }) => p.id));
      }
      assert.deepEqual([...shown].sort(), [...all].sort(), `seed ${seed}: each once, and nothing past the last page`);
    }
  });

  describe("the Performers screens list", () => {
    const set = (host: unknown, settings: Record<string, unknown>) => ((host as { settings: { get(): unknown } }).settings = { get: () => settings });
    const genders = new Map(realScenes.flatMap((sc) => sc.performers.map((p) => [p.performer.id, p.performer.gender] as const)));
    const listed = async (host: Parameters<typeof run>[0]) =>
      (await run(host, "7", "FindPerformers", { filter: { per_page: 50 } })).data!.findPerformers.performers.map((p: { id: string }) => genders.get(p.id) ?? "");

    it("lists exactly the genders picked, whatever is Required", async () => {
      const { host } = hostWithLibrary();
      set(host, { listGenders: ["FEMALE"], genderMale: "required" });
      await run(host, "7", "FindPerformers", { filter: { per_page: 10 } });
      assert.equal(db.directoryAsked.at(-1)!.gender, "FEMALE", "one gender: StashDB's own filter");
      await run(host, "7", "FindPerformers", { filter: { per_page: 10 }, performer_filter: { gender: { value_list: ["MALE"], modifier: "INCLUDES" } } });
      assert.equal(db.directoryAsked.at(-1)!.gender, "MALE", "the screen's own gender choice wins");
      set(host, { listGenders: ["FEMALE", "NON_BINARY"], genderMale: "required" });
      const shown = await listed(host);
      assert.equal(db.directoryAsked.at(-1)!.gender, undefined, "several: checked here");
      assert.ok(shown.length > 0 && shown.every((g: string) => ["FEMALE", "NON_BINARY"].includes(g)));
    });

    it("left empty, lists the Required genders", async () => {
      const { host } = hostWithLibrary();
      set(host, { listGenders: [], genderFemale: "required", genderMale: "allowed", genderTransMale: "excluded" });
      await run(host, "7", "FindPerformers", { filter: { per_page: 10 } });
      assert.equal(db.directoryAsked.at(-1)!.gender, "FEMALE");
      set(host, { genderFemale: "required", genderTransFemale: "required" });
      const shown = await listed(host);
      assert.ok(shown.length > 0 && shown.every((g: string) => ["FEMALE", "TRANSGENDER_FEMALE"].includes(g)));
    });

    it("left empty with no gender Required, lists everyone", async () => {
      const { host } = hostWithLibrary();
      set(host, { genderMale: "allowed", genderTransMale: "excluded" });
      const shown = await listed(host);
      assert.equal(db.directoryAsked.at(-1)!.gender, undefined);
      assert.ok(new Set(shown).size > 1, "more than one gender is shown");
    });
  });

  it("saves, lists by mode and deletes each Viewer's own presets", async () => {
    const { host } = hostWithLibrary();
    const input = { mode: "SCENES", name: "Rated", find_filter: { sort: "date", direction: "DESC" }, object_filter: { rating100: { value: 60, modifier: "GREATER_THAN" } }, ui_options: {} };
    const saved = (await run(host, "7", "SaveSavedFilter", { input })).data!.saveFilter;
    assert.equal(saved.__typename, "SavedFilter");
    assert.deepEqual(saved.object_filter, input.object_filter, "kept exactly as sent");
    await run(host, "7", "SaveSavedFilter", { input: { ...input, mode: "PERFORMERS", name: "Mine" } });
    const scenesOnly = (await run(host, "7", "FindSavedFiltersByMode", { mode: "SCENES" })).data!.findSavedFilters;
    assert.deepEqual(scenesOnly.map((p: { name: string }) => p.name), [...builtIns, "Rated"]);
    assert.equal((await run(host, "7", "FindSceneSavedFilters")).data!.findSavedFilters.length, 4);
    assert.equal((await run(host, "8", "FindSavedFiltersByMode", { mode: "SCENES" })).data!.findSavedFilters.length, 3);
    assert.equal((await run(host, "7", "FindSavedFiltersByMode", { mode: "PERFORMERS" })).data!.findSavedFilters.length, 1, "built-ins are Scene presets");
    const renamed = (await run(host, "7", "SaveSavedFilter", { input: { ...input, id: saved.id, name: "Top" } })).data!.saveFilter;
    assert.equal(renamed.id, saved.id, "saving with an id replaces that preset");
    assert.equal((await run(host, "7", "DestroySavedFilter", { input: { id: saved.id } })).data!.destroySavedFilter, true);
    assert.equal((await run(host, "7", "FindSavedFiltersByMode", { mode: "SCENES" })).data!.findSavedFilters.length, 3);
  });

  // #207: a saved filter was stored as sent, 200 to a Viewer, each as large as the request: any
  // Viewer could fill the plugin's 50 MiB, and every full write sheds 1 MiB of Release records.
  it("refuses a saved filter too large to be one, and an overlong name, and stores nothing of them", async () => {
    const { host } = hostWithLibrary();
    const input = { mode: "SCENES", name: "Rated", find_filter: { sort: "date" }, object_filter: {}, ui_options: {} };
    // The limits apply to a save: a saved filter already stored over them still lists, and deletes.
    const old = { id: "1", ...input, name: "Old", object_filter: { tags: { value: Array.from({ length: 400 }, (_, n) => `01a1ed63-d704-70ef-8609-${String(n).padStart(12, "0")}`), modifier: "INCLUDES" } } };
    await host.kv.put("presets/7", JSON.stringify([old]));
    const before = (await host.kv.usage()).bytes;
    const names = async () => (await run(host, "7", "FindSavedFiltersByMode", { mode: "SCENES" })).data!.findSavedFilters.slice(builtIns.length).map((p: { name: string }) => p.name);

    for (const field of ["find_filter", "object_filter", "ui_options"]) {
      const big = await run(host, "7", "SaveSavedFilter", { input: { ...input, [field]: { q: "x".repeat(9000) } } });
      assert.match(big.errors![0]!.message, /saved filter is too large.*8 KB/i, field);
      assert.equal(big.errors![0]!.extensions!.code, "BAD_REQUEST");
    }
    const long = await run(host, "7", "SaveSavedFilter", { input: { ...input, name: "n".repeat(101) } });
    assert.match(long.errors![0]!.message, /name.*100 characters/);
    assert.deepEqual(await names(), ["Old"]);
    assert.equal((await host.kv.usage()).bytes, before, "nothing more is stored");

    // An ordinary large one: forty Tags and a dozen conditions is well within it.
    const tags = { value: Array.from({ length: 40 }, (_, n) => `01a1ed63-d704-70ef-8609-${String(n).padStart(12, "0")}`), modifier: "INCLUDES_ALL" };
    const ok = await run(host, "7", "SaveSavedFilter", { input: { ...input, name: "n".repeat(100), object_filter: { tags, performers: tags, studios: tags } } });
    assert.ok(!ok.errors, JSON.stringify(ok.errors));
    assert.deepEqual(await names(), ["Old", "n".repeat(100)]);
    assert.equal((await run(host, "7", "DestroySavedFilter", { input: { id: "1" } })).data!.destroySavedFilter, true);
    assert.deepEqual(await names(), ["n".repeat(100)]);
  });

  it("refuses a Viewer's saved filter past the 200th, saying so", async () => {
    const { host } = hostWithLibrary();
    const input = { mode: "SCENES", name: "Rated", find_filter: { sort: "date" }, object_filter: {}, ui_options: {} };
    await host.kv.put("presets/7", JSON.stringify(Array.from({ length: 200 }, (_, n) => ({ id: String(n + 1), ...input, name: `F${n}` }))));
    const more = await run(host, "7", "SaveSavedFilter", { input });
    assert.equal(more.errors![0]!.message, "At most 200 saved filters can be kept. Delete one to save another.");
    assert.equal(more.errors![0]!.extensions!.code, "BAD_REQUEST");
  });

  it("offers built-in Available and Everything presets that StashFlow can load and cannot change", async () => {
    const { host } = hostWithLibrary();
    const list = (await run(host, null, "FindSceneSavedFilters")).data!.findSavedFilters;
    assert.deepEqual(list.map((p: { name: string }) => p.name), builtIns, "listed without a Viewer too");
    const [available, everything] = list;
    // As StashFlow saves a boolean criterion (`_toSavedCriterion`), so its decoder sets the Organized chips.
    assert.deepEqual(available.object_filter, { organized: { value: "true", modifier: "EQUALS" } });
    assert.deepEqual(everything.object_filter, {});
    assert.equal(available.find_filter.__typename, "SavedFindFilterType");
    const over = await run(host, "7", "SaveSavedFilter", { input: { id: available.id, mode: "SCENES", name: "Mine", object_filter: {} } });
    assert.equal(over.errors![0]!.extensions!.code, "READ_ONLY");
    const gone = await run(host, "7", "DestroySavedFilter", { input: { id: everything.id } });
    assert.equal(gone.errors![0]!.extensions!.code, "READ_ONLY");
    const copy = (await run(host, "7", "SaveSavedFilter", { input: { mode: "SCENES", name: "Mine", object_filter: available.object_filter } })).data!.saveFilter;
    assert.notEqual(copy.id, available.id, "a Viewer's own copy gets its own id");
    assert.equal((await run(host, "7", "FindSceneSavedFilters")).data!.findSavedFilters.length, 4);
  });
});

describe("what the plugin does not have", () => {
  it("answers galleries, images, groups and markers with valid empty pages", async () => {
    const { host } = hostWithLibrary();
    assert.deepEqual((await gql(host, "FindGalleries")).data!.findGalleries.galleries, []);
    assert.equal((await gql(host, "FindGallery", { id: "1" })).data!.findGallery, null);
    assert.equal((await gql(host, "CountScenesMissingPhash")).data!.findScenes.count, 0);
  });

  it("refuses changes to the catalogue as read-only", async () => {
    const { host } = hostWithLibrary();
    const r = await gql(host, "SceneDestroy", { id: "x" });
    assert.equal(r.errors![0]!.extensions!.code, "READ_ONLY");
  });

  it("answers every StashFlow operation without throwing", async () => {
    const { host } = hostWithLibrary();
    for (const op of contract.operations) {
      const db = new FakeStashDB();
      const r = (await answer(host, { operationName: op.name, variables: { id: realScenes[0]!.id } }, { names: async () => [], stashdb: db })) as { data?: unknown; errors?: unknown[] };
      assert.ok(r.data !== undefined || r.errors?.length, op.name);
    }
  });
});

describe("media routes", () => {
  it("have Ether serve a Scene's stream at the adapter's own address, re-checking the viewer on every range", async () => {
    const { host } = hostWithLibrary();
    const id = realScenes[0]!.id;
    const ref = `pk:community.fizzwhirl.adult-scenes:scene:${id}`;
    const r = await stashRoute(host, { method: "GET", path: `/scene/${id}/stream` });
    assert.deepEqual([r.status, r.media], [200, { itemRef: ref }]);
    // A Release chosen in StashFlow's menu opens alone (its source, ether#661).
    const token = "abcdef";
    const chosen = await stashRoute(host, { method: "GET", path: `/scene/${id}/stream.m3u8`, query: { resolution: token } });
    assert.equal(chosen.media?.source, `r-${token}`);
    assert.equal((await stashRoute(host, { method: "GET", path: `/scene/${id}/stream.m3u8`, query: { resolution: "bad token!" } })).status, 404);
    assert.equal((await stashRoute(host, { method: "GET", path: "/scene/not-a-uuid/stream" })).status, 404);
    // Leaves Ether with no body, as a blob reply does.
    assert.equal("body" in withoutBodyWhenBlob(r), false);
  });

  it("serve a screenshot from Ether's cache, copying it from StashDB once", async () => {
    const { host, cached } = hostWithLibrary();
    const scene = (await gql(host, "FindScene", { id: realScenes[0]!.id })).data!.findScene;
    // Links now go to StashDB; the route still serves links handed out before.
    const i = (scene.paths.screenshot as string).split("/").at(-1)!.split("?")[0]!;
    const path = `/scene/${scene.id}/screenshot`;
    const first = await stashRoute(host, { method: "GET", path: path!, query: { i } });
    await stashRoute(host, { method: "GET", path: path!, query: { i } });
    assert.equal(first.status, 200);
    assert.equal(first.blob!.libraryKey, LIBRARY_KEY);
    assert.deepEqual(cached, [`https://stashdb.org/images/${i}`], "copied once");
    assert.equal(first.headers!["Content-Type"], "image/png", "StashDB's media type is kept");
    // Another instance (no memory of its own) finds it through plugin storage.
    restartInstanceForTest(host);
    const other = await stashRoute(host, { method: "GET", path: path!, query: { i } });
    assert.deepEqual([other.status, other.blob!.ref, cached.length], [200, first.blob!.ref, 1]);
  });

  it("give up on a slow image quickly instead of holding the plugin", async () => {
    const { host } = hostWithLibrary();
    (host as unknown as { http: Record<string, unknown> }).http.fetch = () => {
      throw new Error("context deadline exceeded");
    };
    const r = await stashRoute(host, { method: "GET", path: "/performer/x/image", query: { i: "21111111-1111-4111-8111-111111111111" } });
    assert.equal(r.status, 504);
    assert.equal(r.headers!["Cache-Control"], "no-store", "the app may ask again");
  });

  it("refuse an image id that is not StashDB's", async () => {
    const { host, cached } = hostWithLibrary();
    const r = await stashRoute(host, { method: "GET", path: "/performer/x/image", query: { i: "../../etc" } });
    assert.equal(r.status, 404);
    assert.deepEqual(cached, []);
  });

  it("go through Ether's router with the adapter prefix and the query string", async () => {
    const { host } = hostWithLibrary();
    const id = realScenes[0]!.id;
    const r = await handle({ method: "GET", path: `/ether/v1/frontend/stash/scene/${id}/stream` }, host);
    assert.ok(r.media, "Ether serves the stream itself");
    // A blob reply goes out with no body at all (measured on Ether v0.3.16: this once crashed).
    const shot = await handle({ method: "GET", path: `/ether/v1/frontend/stash/scene/${id}/screenshot?i=${"0".repeat(8)}-0000-4000-8000-${"0".repeat(12)}` }, host);
    assert.equal(shot.status, 200);
    assert.ok(shot.blob);
    assert.equal("body" in shot, false);
    const g = await handle({ method: "POST", path: "/ether/v1/frontend/stash/graphql", body: JSON.stringify({ operationName: "GetVersion" }) }, host);
    assert.equal((g.body as unknown as { data: { version: { version: string } } }).data.version.version, STASH_VERSION);
  });
});

describe("Kodi's Stash add-on", () => {
  // Every document plugin.video.stash sends (`stash_interface.py`), copied verbatim. It posts
  // `{query, variables}` with no operationName and names its operations in camelCase.
  const fixture = JSON.parse(readFileSync(new URL("./fixtures/kodi-stash-addon-f2cfe6b.json", import.meta.url), "utf8")) as {
    operations: { name: string; kind: string; query: string }[];
  };
  const doc = (name: string) => fixture.operations.find((o) => o.name === name)!.query;
  const db = new FakeStashDB();
  db.scenes = realScenes;
  const real = realScenes[0]!;
  type Reply = { data?: Record<string, any>; errors?: { message: string; extensions?: { code?: string } }[] };
  const kodi = (host: MemoryHost, name: string, variables: Record<string, unknown> = {}, viewer: string | null = "7") =>
    answer(host, { query: doc(name), variables }, { stashdb: db, viewer }) as Promise<Reply>;
  // What the add-on sends for each list (`find_scenes`, `find_performers`, …).
  const all = (sort = "name") => ({ per_page: -1, sort });
  const withScenes = { scene_count: { modifier: "GREATER_THAN", value: 0 } };

  it("answers every operation the add-on sends, as it sends them", async () => {
    const { host } = hostWithLibrary();
    const sent: Record<string, Record<string, unknown>> = {
      findScenes: { filter: { per_page: -1, sort: "title", direction: "ASC" } },
      findScene: { id: real.id },
      findPerformers: { filter: all(), performer_filter: withScenes },
      findTags: { filter: all(), tag_filter: withScenes },
      findStudios: { filter: all(), studio_filter: withScenes },
      findSceneMarkers: { filter: { per_page: -1, sort: "title", direction: "ASC" } },
      findSavedFilters: { mode: "SCENES" },
      findDefaultFilter: { mode: "SCENES" },
      sceneIncrementO: { id: real.id },
    };
    assert.deepEqual(Object.keys(sent).sort(), fixture.operations.map((o) => o.name).sort(), "every operation in the add-on is covered");
    for (const [name, variables] of Object.entries(sent)) {
      const r = await kodi(host, name, variables);
      assert.equal(r.errors, undefined, `${name}: ${r.errors?.[0]?.message}`);
    }
  });

  it("lists every Scene on one page, by title, with each field the add-on reads", async () => {
    const { host, browses } = hostWithLibrary();
    const r = await kodi(host, "findScenes", { filter: { per_page: -1, sort: "title", direction: "ASC" } });
    const { count, scenes } = r.data!.findScenes;
    assert.equal(count, items.length);
    assert.equal(scenes.length, items.length, "per_page -1 is one page");
    assert.equal(browses[0]!.sort, "title:asc");
    const s = scenes[0];
    // `_create_item` indexes these directly, so each key must be there, null or not.
    for (const key of ["id", "title", "details", "rating100", "date", "created_at", "play_count", "resume_time", "last_played_at"]) assert.ok(key in s, key);
    assert.ok(["duration", "video_codec", "audio_codec", "width", "height"].every((k) => k in s.files[0]));
    assert.ok(Array.isArray(s.scene_markers));
  });

  it("opens a one-page list of more than 256 Scenes again, read back from its remembered ids (#36)", async () => {
    // Ether takes at most 256 facet values a browse; Kodi asks a whole list as one page of up to 1,000.
    const many = Array.from({ length: 600 }, (_, i) => {
      const s = realScenes[i % realScenes.length]!;
      return sceneToItem({ ...s, id: `${s.id.slice(0, -4)}${String(i).padStart(4, "0")}` }, false);
    });
    const { host } = hostWithLibrary(many);
    // A filtered list (here: not one Tag, which a third of them have) is one whose pages are
    // remembered by their ids.
    const tagged = realScenes.flatMap((sc) => sc.tags.map((t) => t.id));
    const rarest = [...new Set(tagged)].sort((x, y) => tagged.filter((t) => t === x).length - tagged.filter((t) => t === y).length)[0]!;
    const scene_filter = { tags: { modifier: "EXCLUDES", value: [rarest] } };
    for (const time of ["first", "second"]) {
      const r = await kodi(host, "findScenes", { filter: { per_page: -1, sort: "date", direction: "DESC" }, scene_filter });
      assert.equal(r.errors, undefined, `${time} time: ${r.errors?.[0]?.message}`);
      assert.equal(r.data!.findScenes.scenes.length, 400, `${time} time`);
    }
  });

  it("gives a Scene with no known file its cover's shape, as StashFlow's masonry grid shapes its card from width ÷ height (#143)", async () => {
    const tall = { ...items[0]!, id: "tall", fields: { ...items[0]!.fields, stashId: "tall" }, art: [{ role: "poster", url: "https://stashdb.org/images/x", width: 600, height: 900 }] };
    const unknown = { ...items[0]!, id: "bare", fields: { ...items[0]!.fields, stashId: "bare" }, art: [{ role: "poster", url: "https://stashdb.org/images/y" }] };
    const { host } = hostWithLibrary([tall, unknown, ...items.slice(1)]);
    const scenes = (await kodi(host, "findScenes", { filter: { per_page: -1 } })).data!.findScenes.scenes as { id: string; files: { width: number; height: number }[] }[];
    const shape = (id: string) => { const f = scenes.find((s) => s.id === id)!.files[0]!; return [f.width, f.height]; };
    assert.deepEqual(shape("tall"), [67, 100], "2:3, plainly not a resolution");
    assert.deepEqual(shape("bare"), [16, 9], "a cover of unknown size: 16:9");
  });

  it("fills a file's missing side at 16:9, so a probe or name with one side still shapes the card", async () => {
    const { pictureShape } = await import("../src/stash/stash-scene.ts");
    assert.deepEqual(pictureShape(1920, 800), { width: 1920, height: 800 }, "both known: as they are");
    assert.deepEqual(pictureShape(undefined, 720), { width: 1280, height: 720 });
    assert.deepEqual(pictureShape(1920, undefined), { width: 1920, height: 1080 });
    assert.deepEqual(pictureShape(undefined, undefined), { width: 16, height: 9 });
  });

  it("never sends a null image, which the add-on would pass on to Kodi's artwork", async () => {
    const { host } = hostWithLibrary();
    const scenes = (await kodi(host, "findScenes", { filter: { per_page: -1 } })).data!.findScenes.scenes;
    const studio = scenes.find((s: { studio: unknown }) => s.studio).studio;
    assert.equal(typeof studio.image_path, "string", "the studio's banner");
    assert.ok(scenes.every((s: { paths: { screenshot: unknown } }) => typeof s.paths.screenshot === "string"));
    const tags = (await kodi(host, "findTags", { filter: all(), tag_filter: {} })).data!.findTags.tags;
    assert.ok(tags.length > 0 && tags.every((t: { image_path: unknown }) => t.image_path === ""), "StashDB has no Tag images: empty, as Kodi skips");
    const flow = (await answer(host, { operationName: "FindTags", variables: { filter: { per_page: 5 } } }, { stashdb: db })) as Reply;
    assert.equal(flow.data!.findTags.tags[0].image_path, null, "StashFlow's answers are unchanged");
  });

  it("lists only Performers, Studios and Tags with Scenes here, as the add-on asks", async () => {
    const { host } = hostWithLibrary();
    const p = (await kodi(host, "findPerformers", { filter: all(), performer_filter: withScenes })).data!.findPerformers.performers;
    assert.ok(p.length > 0 && p.every((x: { scene_count: number }) => x.scene_count > 0));
    const s = (await kodi(host, "findStudios", { filter: all(), studio_filter: withScenes })).data!.findStudios.studios;
    assert.ok(s.length > 0 && s.every((x: { scene_count: number }) => x.scene_count > 0));
    // A Studio StashDB lists with no Scene in this library is dropped from the page.
    const { host: narrow } = hostWithLibrary(items.slice(0, 1));
    const one = (await kodi(narrow, "findStudios", { filter: all(), studio_filter: withScenes })).data!.findStudios.studios;
    assert.deepEqual(one.map((x: { id: string }) => x.id), [real.studio!.id]);
    const exact = await kodi(host, "findStudios", { filter: all(), studio_filter: { scene_count: { modifier: "BETWEEN", value: 2, value2: 3 } } });
    assert.ok(exact.data!.findStudios.studios.every((x: { scene_count: number }) => x.scene_count >= 2 && x.scene_count <= 3), "any Scene-count test is checked on the page's rows");
  });

  it("answers markers truthfully: there are none, so no Tag has any", async () => {
    const { host } = hostWithLibrary();
    const tags = await kodi(host, "findTags", { filter: all(), tag_filter: { marker_count: { modifier: "GREATER_THAN", value: 0 } } });
    assert.deepEqual(tags.data!.findTags, { __typename: "FindTagsResultType", count: 0, tags: [] });
    const markers = await kodi(host, "findSceneMarkers", { filter: { per_page: -1 }, markers_filter: { tags: { modifier: "INCLUDES_ALL", value: [real.tags[0]!.id] } } });
    assert.deepEqual(markers.data!.findSceneMarkers.scene_markers, []);
  });

  it("opens a Performer, Studio or Tag's Scenes with the criterion the add-on builds", async () => {
    const { host, browses } = hostWithLibrary();
    const studio = { studios: { modifier: "INCLUDES_ALL", value: [real.studio!.id], depth: 0 } };
    const r = await kodi(host, "findScenes", { filter: { per_page: -1, sort: "title", direction: "ASC" }, scene_filter: studio });
    assert.equal(r.errors, undefined);
    assert.deepEqual(browses.at(-1)!.facets, { studio: [real.studio!.name] });
    const performer = real.performers[0]!.performer;
    await kodi(host, "findScenes", { filter: { per_page: -1 }, scene_filter: { performers: { modifier: "INCLUDES_ALL", value: [performer.id] } } });
    assert.deepEqual(browses.at(-1)!.facets, { performers: [performer.name] });
  });

  it("answers the exclude and all-of criteria its saved filters build (#626)", async () => {
    const { host, browses } = hostWithLibrary();
    // `criterion_parser.parse` gives each multi criterion {modifier, value, excludes, depth}.
    const list = async (scene_filter: Record<string, unknown>) => {
      const r = await kodi(host, "findScenes", { filter: { per_page: -1, sort: "title", direction: "ASC" }, scene_filter });
      assert.equal(r.errors, undefined, r.errors?.[0]?.message);
      return r.data!.findScenes.scenes as { id: string; tags: { id: string }[]; performers: { id: string }[]; studio: { id: string } | null }[];
    };
    const has = (ids: { id: string }[], id: string) => ids.some((x) => x.id === id);
    const [t1, t2] = [real.tags[0]!.id, real.tags[1]!.id];
    const withT1 = await list({ tags: { modifier: "INCLUDES", value: [t1], excludes: [], depth: 0 } });

    const butNotT2 = await list({ tags: { modifier: "INCLUDES", value: [t1], excludes: [t2], depth: 0 } });
    assert.deepEqual(browses.at(-1)!.excludeFacets, { tags: [real.tags[1]!.name] });
    assert.ok(butNotT2.every((s) => has(s.tags, t1) && !has(s.tags, t2)));
    assert.ok(!butNotT2.some((s) => s.id === real.id));
    assert.equal(butNotT2.length, withT1.filter((s) => !has(s.tags, t2)).length);

    const both = await list({ tags: { modifier: "INCLUDES_ALL", value: [t1, t2], excludes: [], depth: 0 } });
    assert.deepEqual(browses.at(-1)!.allFacets, { tags: [real.tags[0]!.name, real.tags[1]!.name] });
    assert.ok(both.some((s) => s.id === real.id) && both.every((s) => has(s.tags, t1) && has(s.tags, t2)));

    const performer = real.performers[0]!.performer.id;
    const without = await list({ performers: { modifier: "EXCLUDES", value: [performer], excludes: [], depth: 0 } });
    assert.ok(without.length > 0 && without.every((s) => !has(s.performers, performer)));
    assert.equal(without.length, items.length - (await list({ performers: { modifier: "INCLUDES", value: [performer] } })).length);

    const notStudio = await list({ studios: { modifier: "EXCLUDES", value: [real.studio!.id], excludes: [], depth: 0 } });
    assert.ok(notStudio.every((s) => s.studio?.id !== real.studio!.id));
  });

  it("offers the presets as saved filters, and no default filter", async () => {
    const { host, browses } = hostWithLibrary();
    const list = (await kodi(host, "findSavedFilters", { mode: "SCENES" })).data!.findSavedFilters;
    assert.deepEqual(list.map((f: { name: string }) => f.name), ["Available to play", "Everything", "Trending on StashDB"]);
    assert.equal(list[0].find_filter.sort, "date");
    assert.equal((await kodi(host, "findSavedFilters", { mode: "SCENE_MARKERS" })).data!.findSavedFilters.length, 0);
    assert.equal((await kodi(host, "findDefaultFilter", { mode: "SCENES" })).data!.findDefaultFilter, null);
    // `criterion_parser.parse` turns {organized: {value: "true"}} into `organized: True`.
    await kodi(host, "findScenes", { filter: { per_page: -1, sort: "date", direction: "DESC" }, scene_filter: { organized: true } });
    assert.deepEqual(browses.at(-1)!.facets, { availability: ["yes"] });
  });

  it("lists Trending on StashDB in StashDB's order, though the add-on keeps only a preset's sort", async () => {
    const { host } = hostWithLibrary();
    const trending = items.map((i) => i.id).reverse();
    await host.kv.put("catalogue/trending", JSON.stringify({ at: 1, tried: 1, ids: trending }));
    const preset = (await kodi(host, "findSavedFilters", { mode: "SCENES" })).data!.findSavedFilters.find((f: { name: string }) => f.name === "Trending on StashDB");
    // `get_filters` passes on `find_filter.sort` and `.direction`; the search words go nowhere.
    const { sort, direction } = preset.find_filter;
    const scenes = (await kodi(host, "findScenes", { filter: { per_page: -1, sort, direction } })).data!.findScenes.scenes;
    assert.deepEqual(scenes.map((s: { id: string }) => s.id), trending);
  });

  it("counts an O per Viewer from the context menu", async () => {
    const { host } = hostWithLibrary();
    assert.equal((await kodi(host, "sceneIncrementO", { id: real.id })).data!.sceneIncrementO, 1);
    assert.equal((await kodi(host, "sceneIncrementO", { id: real.id })).data!.sceneIncrementO, 2);
    assert.equal((await kodi(host, "sceneIncrementO", { id: real.id }, "8")).data!.sceneIncrementO, 1);
    const none = await kodi(host, "sceneIncrementO", { id: real.id }, null);
    assert.equal(none.errors![0]!.extensions!.code, "UNAUTHENTICATED");
  });

  it("gives Kodi an absolute link, since it cannot use a relative one, and StashFlow a relative one", async () => {
    const { host } = hostWithLibrary();
    const h = host as unknown as Record<string, unknown>;
    const asked: unknown[] = [];
    h.frontend = {
      streamURL: (ref: string, opts?: { absolute?: boolean }) => (asked.push(opts), { url: `${opts?.absolute ? "http://192.168.1.20:32720" : ""}/stash/.ether-media/ticket-for-${ref.split(":").at(-1)}` }),
    };
    const s = (await kodi(host, "findScene", { id: real.id })).data!.findScene;
    assert.equal(s.paths.stream, `http://192.168.1.20:32720/stash/.ether-media/ticket-for-${real.id}`);
    assert.equal(s.sceneStreams[0].url, s.paths.stream);
    const flow = (await answer(host, { operationName: "FindScene", variables: { id: real.id } })) as Reply;
    assert.equal(flow.data!.findScene.paths.stream, `/stash/.ether-media/ticket-for-${real.id}`, "StashFlow keeps its relative link");
    assert.deepEqual(asked, [{ absolute: true }, undefined]);
  });
});

describe("on Ether v0.3.18, which totals a browse only when it is free or asked (ether#682)", () => {
  const db = new FakeStashDB();
  db.scenes = realScenes;
  const real = realScenes[0]!;
  const dir = (host: MemoryHost, op: string, variables: Record<string, unknown> = {}) =>
    answer(host, { operationName: op, variables }, { stashdb: db }) as Promise<{ data?: Record<string, any>; errors?: { message: string }[] }>;
  const fresh = () => {
    const lib = hostWithLibrary(items);
    return lib;
  };
  const withTag = (name: string) => items.filter((i) => facetValues(i, "tags").includes(name)).length;

  it("counts the library and a Tag's Scenes exactly in FindScenes, on every page", async () => {
    const { host, browses } = fresh();
    const all = (await gql(host, "FindScenes", { filter: { per_page: 1 } })).data!.findScenes;
    assert.equal(all.count, items.length, "not the page's 1");
    // The Tag most Scenes have: more than a page of one.
    const tag = realScenes.flatMap((s) => s.tags).sort((a, b) => withTag(b.name) - withTag(a.name))[0]!;
    assert.ok(withTag(tag.name) > 1);
    const filter = { tags: { value: [tag.id], modifier: "INCLUDES" } };
    browses.length = 0;
    for (const page of [1, 2, 3]) {
      const r = (await dir(host, "FindScenes", { filter: { per_page: 1, page }, scene_filter: filter })).data!.findScenes;
      assert.equal(r.count, withTag(tag.name), `page ${page}`);
    }
    const listed = browses.filter((b) => b.facets);
    assert.equal(listed[0]!.total, "exact", "the first page counts");
    assert.ok(listed.length > 1 && listed.slice(1).every((b) => b.total === "cheap"), "later pages take Ether's count only if it is free");
    // Another instance (nothing remembered) opening page 2: it asks for the count again.
    restartInstanceForTest(host);
    const two = (await dir(host, "FindScenes", { filter: { per_page: 1, page: 2 }, scene_filter: filter })).data!.findScenes;
    assert.equal(two.count, withTag(tag.name));
  });

  it("shows Tags' and Studios' Scene counts as their lists report them, with a tally whole or begun partway", async () => {
    for (const coverage of [1, 0.025]) {
      const { host } = fresh();
      const meta = JSON.parse((await host.kv.get("counts/meta"))!);
      meta.live.coverage = coverage;
      await host.kv.put("counts/meta", JSON.stringify(meta));
      forgetCounts(host);
      const tags = (await dir(host, "FindTags", { filter: { per_page: 50 } })).data!.findTags.tags as { id: string; name: string; scene_count: number }[];
      const studios = (await dir(host, "FindStudios", { filter: { per_page: 50 } })).data!.findStudios.studios as { id: string; name: string; scene_count: number }[];
      assert.ok(tags.length > 0 && studios.length > 0);
      for (const [kind, field, rows] of [["tags", "tags", tags], ["studios", "studio", studios]] as const) {
        for (const row of rows) {
          const want = items.filter((i) => facetValues(i, field).includes(row.name)).length;
          assert.equal(row.scene_count, want, `${row.name} (coverage ${coverage}): the row`);
          const list = (await dir(host, "FindScenes", { filter: { per_page: 1000 }, scene_filter: { [kind]: { value: [row.id], modifier: "INCLUDES" } } })).data!.findScenes;
          assert.equal(list.count, want, `${row.name} (coverage ${coverage}): its list`);
        }
      }
    }
  });

  it("counts Performers from StashDB and opens one, Ether's totals aside", async () => {
    const { host } = fresh();
    const r = (await dir(host, "FindPerformers", { filter: { page: 1, per_page: 2, sort: "name", direction: "ASC" } })).data!.findPerformers;
    assert.equal(r.count, new Set(realScenes.flatMap((s) => s.performers.map((p) => p.performer.id))).size);
    const performer = real.performers[0]!.performer;
    const p = (await dir(host, "FindPerformer", { id: performer.id })).data!.findPerformer;
    assert.equal(p.scene_count, items.filter((i) => facetValues(i, "performers").includes(performer.name)).length);
  });

  it("gives the home counts the library's size, and finds one Scene without a count", async () => {
    const { host, browses } = fresh();
    assert.equal((await dir(host, "GetStats")).data!.stats.scene_count, items.length, "not the 1 Scene asked");
    assert.equal(browses.at(-1)!.total, "exact");
    const id = realScenes[1]!.id;
    assert.equal((await gql(host, "FindScene", { id })).data!.findScene.id, id);
    assert.equal(browses.at(-1)!.total, "none");
  });
});

describe("every field a client selects", () => {
  // StashFlow's cache (graphql_flutter) takes a selected field missing from `data` as a broken
  // reply and asks again forever (live 2026-11-22: a StashFlow newer than v1.42.0 spun on every
  // Performer and Scene). So each reply must hold every field path its document selects, and a
  // value wherever Stash's schema says the field is non-null.
  const live = JSON.parse(readFileSync(new URL("./fixtures/stashflow-live-2026-11-22-ops.json", import.meta.url), "utf8")) as {
    operations: Record<string, { query: string; variables: Record<string, unknown> }>;
  };
  const kodiDocs = JSON.parse(readFileSync(new URL("./fixtures/kodi-stash-addon-f2cfe6b.json", import.meta.url), "utf8")) as {
    operations: { name: string; query: string }[];
  };
  const fullContract = JSON.parse(readFileSync(contractPath, "utf8")) as {
    operations: { name: string; kind: string; fieldPaths: string[] }[];
  };
  const db = new FakeStashDB();
  db.scenes = realScenes;
  const real = realScenes[0]!;
  /**
   * Non-null types the filler has no honest value for (an enum member). Times are checked: a null
   * `Time!` crashed StashFlow's generated models live ("type 'Null' is not a subtype of type
   * 'String' in type cast", 2026-11-22).
   */
  const NO_EMPTY = new Set([...ENUM_TYPES]);

  /** Every selected field path absent from `value`, or null where the schema says non-null. */
  function gaps(value: unknown, declared: string, selections: Selection[], path: string, out: string[]): string[] {
    if (Array.isArray(value)) {
      value.forEach((v, i) => gaps(v, declared, selections, `${path}[${i}]`, out));
      return out;
    }
    if (value === null || typeof value !== "object") return out;
    const obj = value as Record<string, unknown>;
    const concrete = typeof obj.__typename === "string" ? obj.__typename : declared;
    for (const s of selections) {
      if (s.kind === "fragment") {
        const c = s.typeCondition;
        if (c === null || c === concrete || c === declared || ABSTRACT_TYPES[c]?.includes(concrete)) gaps(obj, declared, s.selections, path, out);
        continue;
      }
      const at = path ? `${path}.${s.key}` : s.key;
      if (!(s.key in obj)) {
        out.push(`${at} missing`);
        continue;
      }
      const spelled = s.name === "__typename" ? "String!" : (OBJECT_TYPES[concrete] ?? OBJECT_TYPES[declared])?.[s.name];
      const named = spelled?.replace(/[[\]!]/g, "") ?? "";
      if (obj[s.key] === null && spelled?.endsWith("!") && !NO_EMPTY.has(named)) out.push(`${at} null, but ${spelled}`);
      if (s.selections) gaps(obj[s.key], named, s.selections, at, out);
    }
    return out;
  }
  const check = (label: string, query: string, data: unknown) => {
    const op = operationIn(query);
    assert.ok(op, `${label}: the document parses`);
    const root = op.kind === "mutation" ? "Mutation" : "Query";
    assert.deepEqual(gaps(data, root, op.selections, "", []), [], label);
  };

  /** A document selecting `paths` ("findPerformer.tags.id"), as the contract lists them. */
  function documentOf(name: string, kind: string, paths: string[]): string {
    type Tree = Map<string, Tree>;
    const tree: Tree = new Map();
    for (const p of paths) {
      let at = tree;
      for (const part of p.split(".")) {
        if (!at.has(part)) at.set(part, new Map());
        at = at.get(part)!;
      }
    }
    const print = (t: Tree): string => [...t].map(([k, sub]) => (sub.size ? `${k} { ${print(sub)} }` : k)).join(" ");
    return `${kind} ${name} { ${print(tree)} }`;
  }

  /** Ids the test library knows, in place of the ones the live documents carried. */
  const ids: Record<string, string> = {
    FindScene: real.id,
    FindPerformer: real.performers[0]!.performer.id,
    FindStudio: real.studio!.id,
    FindTag: real.tags[0]!.id,
  };

  it("answers every document the live StashFlow sent with every field it selects", async () => {
    const { host } = hostWithLibrary();
    const names = Object.keys(live.operations);
    assert.ok(names.includes("FindPerformer") && names.includes("FindScene"));
    for (const [name, { query, variables }] of Object.entries(live.operations)) {
      const vars = ids[name] ? { ...variables, id: ids[name] } : variables;
      const r = (await answer(host, { operationName: name, query, variables: vars }, { stashdb: db })) as { data?: unknown; errors?: unknown[] };
      assert.equal(r.errors, undefined, name);
      check(name, query, r.data);
    }
  });

  it("answers every StashFlow operation it serves with every field path the contract lists", async () => {
    const { host } = hostWithLibrary();
    let checked = 0;
    for (const op of fullContract.operations) {
      const query = documentOf(op.name, op.kind, op.fieldPaths);
      const id = ids[op.name] ?? real.id;
      const variables = { id, input: { id, name: "Mine", mode: "SCENES" } };
      const r = (await answer(host, { operationName: op.name, query, variables }, { names: async () => [], stashdb: db, viewer: "7" })) as {
        data?: unknown;
        errors?: { extensions?: { code?: string } }[];
      };
      if (r.errors) {
        // Only what the plugin refuses outright has no data to check.
        assert.ok(["READ_ONLY", "NOT_IMPLEMENTED"].includes(r.errors[0]!.extensions!.code!), `${op.name}: ${JSON.stringify(r.errors)}`);
        continue;
      }
      check(op.name, query, r.data);
      checked++;
    }
    assert.ok(checked >= 34, `${checked} operations answered and checked`);
  });

  it("answers StashFlow's Groups with every field a newer StashFlow selects, the cover too", async () => {
    const { host } = hostWithLibrary();
    await host.kv.put("catalogue/trending", JSON.stringify({ at: 1, tried: 1, ids: items.map((i) => i.id) }));
    const group = "id name date rating100 director synopsis scene_count sub_group_count front_image_path back_image_path aliases duration created_at updated_at urls studio { id name } tags { id name } containing_groups { group { id } } sub_groups { group { id } } __typename";
    const docs: [string, string, Record<string, unknown>][] = [
      ["FindGroups", `query FindGroups($filter: FindFilterType, $group_filter: GroupFilterType) { findGroups(filter: $filter, group_filter: $group_filter) { count groups { ${group} } __typename } }`, { filter: { per_page: 25 } }],
      ["FindGroup", `query FindGroup($id: ID!) { findGroup(id: $id) { ${group} } }`, { id: "trending" }],
    ];
    for (const [name, query, variables] of docs) {
      const r = (await answer(host, { operationName: name, query, variables }, { names: async () => [], stashdb: db, viewer: "7" })) as { data?: any; errors?: unknown[] };
      assert.equal(r.errors, undefined, name);
      check(name, query, r.data);
    }
    const one = (await answer(host, { operationName: "FindGroup", query: docs[1]![1], variables: { id: "trending" } }, { names: async () => [], stashdb: db })) as { data: any };
    assert.equal(one.data.findGroup.scene_count, items.length);
    assert.match(one.data.findGroup.front_image_path, /^https:\/\/stashdb\.org\/images\//, "the newest Scene's cover");
  });

  it("answers every Kodi add-on document with every field it selects", async () => {
    const { host } = hostWithLibrary();
    for (const { name, query } of kodiDocs.operations) {
      const r = (await answer(host, { query, variables: { id: real.id, filter: { per_page: -1 }, mode: "SCENES" } }, { stashdb: db, viewer: "7" })) as { data?: unknown; errors?: unknown[] };
      assert.equal(r.errors, undefined, name);
      check(name, query, r.data);
    }
  });

  it("opens a Performer with the fields a newer StashFlow asks for, and real StashDB ids", async () => {
    const { host } = hostWithLibrary();
    const { query } = live.operations.FindPerformer!;
    const id = ids.FindPerformer!;
    const p = ((await answer(host, { operationName: "FindPerformer", query, variables: { id } }, { stashdb: db })) as { data: Record<string, any> }).data.findPerformer;
    assert.equal(p.id, id);
    assert.deepEqual(p.stash_ids, [{ __typename: "StashID", endpoint: STASHDB_URL, stash_id: id }]);
    assert.equal(p.o_counter, 0);
    assert.deepEqual(p.custom_fields, {});
    assert.ok("career_start" in p && "career_end" in p);
    assert.equal(p.__typename, "Performer");
    assert.ok(p.tags.every((t: Record<string, unknown>) => t.__typename === "Tag"));
  });

  it("opens a Scene with every field a newer StashFlow asks for, under aliases and fragments too", async () => {
    const { host } = hostWithLibrary();
    const { query } = live.operations.FindScene!;
    const s = ((await answer(host, { operationName: "FindScene", query, variables: { id: real.id } }, { stashdb: db })) as { data: Record<string, any> }).data.findScene;
    assert.equal(s.id, real.id);
    if (/\bo_counter\b/.test(query)) assert.equal(s.o_counter, 0, "StashFlow decodes a Scene's O-count as a required int");
    if (/\bstash_ids\b/.test(query)) assert.deepEqual(s.stash_ids.map((x: { stash_id: string }) => x.stash_id), [real.id]);
    // The same through an alias and an inline fragment, which the adapter never builds itself.
    const aliased = `query FindScene($id: ID) { scene: findScene(id: $id) { ... on Scene { ident: id stash_ids { endpoint stash_id } custom_fields } extra: o_counter } }`;
    const a = ((await answer(host, { operationName: "FindScene", query: aliased, variables: { id: real.id } }, { stashdb: db })) as { data: Record<string, any> }).data;
    assert.equal(a.scene.ident, real.id);
    assert.equal(a.scene.extra, 0);
    assert.deepEqual(a.scene.stash_ids, [{ __typename: "StashID", endpoint: STASHDB_URL, stash_id: real.id }]);
    assert.deepEqual(a.scene.custom_fields, {});
  });

  it("fills a mutation's result to its selection", async () => {
    const { host } = hostWithLibrary();
    const query = "mutation SceneAddO($id: ID!) { sceneAddO(id: $id) { count history __typename } __typename }";
    const r = (await answer(host, { query, variables: { id: real.id } }, { stashdb: db, viewer: "7" })) as { data?: unknown; errors?: unknown[] };
    assert.equal(r.errors, undefined);
    check("SceneAddO", query, r.data);
  });

  it("reads documents with strings, comments, directives and nested fragments", () => {
    const doc = `# a comment { not a brace
      query Q($f: String = "a { b } \\" c") @live { x: findScenes(filter: {q: "}"}) @include(if: true) { ...A count } }
      fragment A on FindScenesResultType { scenes { ...B } }
      fragment B on Scene { id ... on Scene { title } }`;
    assert.equal(operationIn(doc, "Q")?.kind, "query");
    assert.deepEqual(fillSelection({ x: { scenes: [{ id: "1" }] } }, doc, "Q"), { x: { scenes: [{ id: "1", title: null }], count: 0 } });
    assert.throws(() => readDocument("query { a "), DocumentError);
    assert.deepEqual(fillSelection({ a: 1 }, "query {", null), { a: 1 }, "an unreadable document leaves the reply as built");
  });

  it("fills a query of nested fragments at once, however often each is spread", () => {
    // Each fragment spreads the next twice: 26 levels are 2^26 visits when every spread is walked.
    const LEVELS = 26;
    const spread = (body: (next: string) => string) =>
      Array.from({ length: LEVELS }, (_, i) => `fragment F${i} on Scene { ${body(`...F${i + 1}`)} }`).join(" ");
    const query = `query Q { findScene(id: 1) { ...F0 } } ${spread((next) => `${next} ${next}`)} fragment F${LEVELS} on Scene { id title }`;
    const started = performance.now();
    assert.deepEqual(fillSelection({ findScene: { id: "x" } }, query, "Q"), { findScene: { id: "x", title: null } });
    assert.ok(performance.now() - started < 1_000, "within a second");
  });

  it("gives a fragment's fields to every object it is spread on, and at any depth", () => {
    // The same fragment on a Scene's Studio, on that Studio's parent, and twice on one of them.
    const query = `query Q { findScene(id: 1) { studio { ...S ...S parent_studio { ...S } } studio { ...More } } }
      fragment S on Studio { name details }
      fragment More on Studio { parent_studio { url } ...S }`;
    const studio = { id: "1", name: "A", parent_studio: { id: "2", name: "B" } };
    assert.deepEqual(fillSelection({ findScene: { studio } }, query, "Q"), {
      findScene: { studio: { id: "1", name: "A", details: null, parent_studio: { id: "2", name: "B", details: null, url: null } } },
    });
    // A chain longer than any client writes, its first link spread at the end again.
    const chain = Array.from({ length: 5_000 }, (_, i) => `fragment F${i} on Scene { ...F${i + 1} }`).join(" ");
    const long = `query Q { findScene(id: 1) { ...F0 ...F4999 } } ${chain} fragment F5000 on Scene { title }`;
    assert.deepEqual(fillSelection({ findScene: { id: "x" } }, long, "Q"), { findScene: { id: "x", title: null } });
    const cycle = "query Q { findScene(id: 1) { ...A } } fragment A on Scene { ...B title } fragment B on Scene { ...A code }";
    assert.deepEqual(fillSelection({ findScene: { id: "x" } }, cycle, "Q"), { findScene: { id: "x", code: null, title: null } });
  });

  it("fills a 100-Scene FindScenes cheaply", async () => {
    // 102 Scenes: the recorded three, cloned under fresh ids.
    const many = Array.from({ length: 34 }, (_, n) =>
      realScenes.map((s, i) => ({ ...s, id: `${String(n * 3 + i).padStart(8, "0")}-0000-4000-8000-000000000000` })),
    ).flat();
    const { host } = hostWithLibrary(many.map((s) => sceneToItem(s, false)));
    const { query } = live.operations.FindScenes!;
    const variables = { filter: { page: 1, per_page: 100, sort: "date", direction: "DESC" }, scene_filter: {} };
    const median = async (q: string | undefined) => {
      const times: number[] = [];
      for (let i = 0; i < 31; i++) {
        const t = performance.now();
        await answer(host, { operationName: "FindScenes", query: q, variables }, { stashdb: db });
        times.push(performance.now() - t);
      }
      return times.sort((a, b) => a - b)[15]!;
    };
    const r = (await answer(host, { operationName: "FindScenes", query, variables }, { stashdb: db })) as { data: Record<string, any> };
    assert.equal(r.data.findScenes.scenes.length, 100);
    check("FindScenes", query, r.data);
    const before = await median(undefined); // no document: nothing to fill
    const after = await median(query);
    // The fill alone, on a reply as built.
    const built = ((await answer(host, { operationName: "FindScenes", variables }, { stashdb: db })) as { data: unknown }).data;
    const t = performance.now();
    for (let i = 0; i < 30; i++) fillSelection(built, query, "FindScenes");
    const fill = (performance.now() - t) / 30;
    console.log(`100-Scene FindScenes: ${before.toFixed(2)} ms unfilled, ${after.toFixed(2)} ms filled; the fill alone ${fill.toFixed(3)} ms`);
    assert.ok(fill < 5, `the fill takes ${fill.toFixed(2)} ms`);
  });
});

describe("sorting Scenes by Performer age (Stash's performer_age)", () => {
  // The fixture's Scenes with ages given them: none for every fifth, one or two for the rest.
  const aged = items.map((item, n) => {
    const ages = n % 5 === 0 ? [] : [...new Set([String(18 + ((n * 7) % 30)), ...(n % 2 ? [String(16 + ((n * 3) % 40))] : [])])];
    return { ...item, fields: { ...item.fields, ages } };
  });
  const agesOf = (id: string) => ((aged.find((i) => i.id === id)!.fields.ages as string[]) ?? []).map(Number);
  const list = async (direction: "ASC" | "DESC", page: number, per_page: number) => {
    const { host } = hostWithLibrary(aged);
    const r = await gql(host, "FindScenes", { filter: { page, per_page, sort: "performer_age", direction } });
    assert.ok(!r.errors, JSON.stringify(r.errors));
    return r.data!.findScenes as { count: number; scenes: { id: string }[] };
  };
  const whole = async (direction: "ASC" | "DESC") => {
    const ids: string[] = [];
    for (let page = 1; ; page++) {
      const got = await list(direction, page, 7);
      ids.push(...got.scenes.map((s) => s.id));
      if (got.scenes.length < 7) return { count: got.count, ids };
    }
  };

  it("lists the youngest Performer's age first when ascending, unknown ages last, every Scene once", async () => {
    const { count, ids } = await whole("ASC");
    assert.equal(count, items.length);
    assert.deepEqual([...ids].sort(), items.map((i) => i.id).sort());
    const keys = ids.map((id) => (agesOf(id).length ? Math.min(...agesOf(id)) : Infinity));
        assert.deepEqual(keys, [...keys].sort((a, b) => a - b));
  });

  it("lists the oldest Performer's age first when descending, unknown ages last", async () => {
    const { ids } = await whole("DESC");
    assert.equal(new Set(ids).size, items.length);
    const keys = ids.map((id) => (agesOf(id).length ? Math.max(...agesOf(id)) : -Infinity));
    assert.deepEqual(keys, [...keys].sort((a, b) => b - a));
  });
});

// With the Featured Performers one gender, that gender's youngest and oldest ages are the
// Featured Performers' own, and the sort is one browse by Ether's field sort (ether#948). Each
// gender is tried, so none is a special case; the Scenes also carry another gender's ages, which
// must not sort them.
describe("sorting Scenes by Performer age when the Featured Performers are one gender", () => {
  const genders = Object.keys(AGE_FIELDS);
  const setList = (host: unknown, list: string[]) => ((host as { settings: { get(): unknown } }).settings = { get: () => ({ listGenders: list }) });
  const otherOf = (g: string) => genders[(genders.indexOf(g) + 1) % genders.length]!;
  const library = (g: string) =>
    items.map((item, n) => {
      const own = AGE_FIELDS[g]!;
      const other = AGE_FIELDS[otherOf(g)]!;
      const young = 18 + ((n * 7) % 30);
      const mine = n % 5 === 0 ? {} : { [own.youngest]: young, [own.oldest]: young + (n % 3) * 4 };
      const theirs = { [other.youngest]: 60 - young, [other.oldest]: 70 - young };
      return { ...item, fields: { ...item.fields, ...mine, ...theirs, ages: [String(young)] } };
    });
  const whole = async (g: string, list: string[], direction: "ASC" | "DESC") => {
    const all = library(g);
    const ids: string[] = [];
    const counts: number[] = [];
    const browses: KindBrowseQuery[] = [];
    for (let page = 1; ; page++) {
      const lib = hostWithLibrary(all);
      setList(lib.host, list);
      const r = await gql(lib.host, "FindScenes", { filter: { page, per_page: 7, sort: "performer_age", direction } });
      assert.ok(!r.errors, JSON.stringify(r.errors));
      browses.push(...lib.browses);
      const got = r.data!.findScenes as { count: number; scenes: { id: string }[] };
      ids.push(...got.scenes.map((s) => s.id));
      counts.push(got.count);
      if (got.scenes.length < 7) return { all, ids, counts, browses };
    }
  };

  for (const g of genders) {
    for (const [direction, end] of [["ASC", "youngest"], ["DESC", "oldest"]] as const) {
      it(`${g} only: ${direction === "ASC" ? "youngest first by their youngest" : "oldest first by their oldest"} age, unknown last, one field sort`, async () => {
        const { all, ids, counts, browses } = await whole(g, [g], direction);
        const field = AGE_FIELDS[g]![end];
        const age = (id: string) => (all.find((i) => i.id === id)!.fields as Record<string, unknown>)[field] as number | undefined;
        assert.deepEqual(counts, counts.map(() => all.length), "the count above every page is the library's");
        assert.deepEqual([...ids].sort(), all.map((i) => i.id).sort(), "each Scene once");
        const known = ids.filter((id) => age(id) !== undefined).map((id) => age(id)!);
        assert.deepEqual(known, [...known].sort((a, b) => (direction === "ASC" ? a - b : b - a)));
        assert.equal(ids.findIndex((id) => age(id) === undefined), known.length, "the Scenes with no known age after every other");
        assert.ok(browses.length > 0 && browses.every((q) => q.sort === `field:${field}:${direction.toLowerCase()}`), "one browse sorted by the field");
      });
    }

    it(`${g} with another gender Featured: the age buckets`, async () => {
      const { browses } = await whole(g, [g, otherOf(g)], "ASC");
      assert.ok(browses.every((q) => !q.sort?.startsWith("field:")), JSON.stringify(browses.map((q) => q.sort)));
      assert.ok(browses.some((q) => JSON.stringify(q.anyGroups ?? []).includes(`"field":"ages"`)), "read in buckets of the ages");
    });
  }
});

describe("sorting Scenes by length and by the number of Performers or Tags", () => {
  // 60 Scenes from the fixture's first: counts of 0 to 4 Performers and 0 to 6 Tags, so many tie;
  // every eighth has no count (a Local Scene). Every third has the Tag Pool, every other the Studio
  // North, and the lengths run 10 to 59 minutes.
  const [base] = items as [KindItemInput];
  const counted: KindItemInput[] = Array.from({ length: 60 }, (_, n) => {
    const { performerCount: _p, tagCount: _t, performerIds: _i, tags: _g, studio: _s, ...fields } = base.fields as Record<string, unknown>;
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const length = 600 + ((n * 37) % 50) * 60;
    const own = { ...fields, duration: length, studio: n % 2 === 0 ? "name-of-north" : "name-of-south", ...(n % 3 === 0 ? { tags: ["name-of-pool"] } : {}) };
    const scene = { ...base, id, title: `Scene ${n}`, released: 1_600_000_000 + ((n * 7919) % 60) * 86_400, index: length };
    if (n % 8 === 0) return { ...scene, fields: own };
    return { ...scene, fields: { ...own, performerCount: (n * 3) % 5, tagCount: (n * 5) % 7 } };
  });
  const of = (id: string) => counted.find((i) => i.id === id)!;
  const names = async (_k: string, ids: string[]) => ids.map((id) => `name-of-${id}`);
  const find = (host: MemoryHost, filter: Record<string, unknown>, scene_filter: Record<string, unknown> = {}) =>
    answer(host, { operationName: "FindScenes", variables: { filter, scene_filter } }, { names }) as Promise<{ data?: Record<string, any>; errors?: { message: string }[] }>;
  /** Every Scene of a sorted list, 7 a page; each page asked of a fresh host, or of one host throughout. */
  const whole = async (sort: string, direction: "ASC" | "DESC", sceneFilter: Record<string, unknown> = {}, oneHost = false) => {
    const ids: string[] = [];
    const counts: number[] = [];
    const browses: KindBrowseQuery[] = [];
    const shared = hostWithLibrary(counted);
    for (let page = 1; ; page++) {
      const lib = oneHost ? shared : hostWithLibrary(counted);
      const r = await find(lib.host, { page, per_page: 7, sort, direction }, sceneFilter);
      assert.ok(!r.errors, JSON.stringify(r.errors));
      if (!oneHost) browses.push(...lib.browses);
      const got = r.data!.findScenes as { count: number; scenes: { id: string }[] };
      ids.push(...got.scenes.map((s) => s.id));
      counts.push(got.count);
      if (got.scenes.length < 7) return { counts, ids, browses: oneHost ? shared.browses : browses };
    }
  };

  for (const [sort, field] of [["performer_count", "performerCount"], ["tag_count", "tagCount"]] as const) {
    const count = (id: string) => (of(id).fields as Record<string, unknown>)[field] as number | undefined;

    for (const [direction, label] of [["DESC", "most first"], ["ASC", "fewest first"]] as const) {
      it(`lists ${sort} ${label}, a Local Scene last, every Scene once on every page`, async () => {
        for (const oneHost of [false, true]) {
          const { counts, ids, browses } = await whole(sort, direction, {}, oneHost);
          assert.deepEqual(counts, counts.map(() => counted.length), "the count above every page is the library's");
          assert.deepEqual([...ids].sort(), counted.map((i) => i.id).sort(), "each Scene once");
          const sorted = ids.filter((id) => count(id) !== undefined).map((id) => count(id)!);
          assert.deepEqual(sorted, [...sorted].sort((a, b) => (direction === "DESC" ? b - a : a - b)));
          assert.equal(ids.findIndex((id) => count(id) === undefined), sorted.length, "the Local Scenes after every counted one");
          assert.ok(browses.every((q) => q.sort === `field:${field}:${direction.toLowerCase()}`), "one browse sorted by the field");
          assert.ok(browses.every((q) => !q.facets?.[field] && !q.excludeFacets?.[field]), "no count asked for by name");
        }
      });
    }

    it(`places a Scene with no ${field === "tagCount" ? "Tags" : "Performers"} as a count of 0, before the Local Scenes`, async () => {
      const { ids } = await whole(sort, "DESC");
      const zeros = ids.filter((id) => count(id) === 0);
      assert.ok(zeros.length > 0);
      const firstLocal = ids.findIndex((id) => count(id) === undefined);
      assert.ok(zeros.every((id) => ids.indexOf(id) < firstLocal));
      assert.deepEqual((await whole(sort, "ASC")).ids.slice(0, zeros.length).sort(), [...zeros].sort(), "fewest first opens on them");
    });

    it(`keeps a Tag, a Studio and a length beside ${sort}`, async () => {
      const filter = {
        tags: { value: ["pool"], modifier: "INCLUDES" },
        studios: { value: ["north"], modifier: "INCLUDES", depth: null, excludes: null },
        duration: { value: 1200, modifier: "GREATER_THAN" },
      };
      const kept = counted.filter((i, n) => n % 6 === 0 && i.index! > 1200).map((i) => i.id);
      assert.ok(kept.length > 3);
      const { counts, ids } = await whole(sort, "DESC", filter);
      assert.deepEqual([...ids].sort(), [...kept].sort());
      assert.equal(counts[0], kept.length);
      const sorted = ids.filter((id) => count(id) !== undefined).map((id) => count(id)!);
      assert.deepEqual(sorted, [...sorted].sort((a, b) => b - a));
    });
  }

  // Shortest first seeks past the Scenes of unknown length (`paging.test.ts`, with Ether's cursors).
  it("lists Scenes by their length, longest first", async () => {
    const { ids } = await whole("duration", "DESC");
    assert.equal(new Set(ids).size, counted.length);
    const lengths = ids.map((id) => of(id).index!);
    assert.deepEqual(lengths, [...lengths].sort((a, b) => b - a));
  });
});
