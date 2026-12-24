// StashFlow's Groups tab: the add-on's own Groups (`src/stash/groups.ts`), listed by FindGroups and
// FindGroup, and each Group's Scenes through FindScenes' `scene_filter.groups`.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import { TRENDING_KEY } from "../src/catalogue/trending.ts";
import type { KindItemInput } from "../src/host.ts";
import { PREPARED_KEY } from "../src/playback/prepared.ts";
import { STATE_KEY as PREWARM_STATE_KEY } from "../src/playback/prewarm-queue.ts";
import { answer } from "../src/stash/graphql.ts";
import { COUNT_BUDGET_MS, STATS_KEY } from "../src/stash/groups.ts";
import { KODI_OPERATIONS } from "../src/stash/kodi.ts";
import { ViewerState } from "../src/stash/viewer-state.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";

const SIZE = 60;

/** Scenes s0…s59, dated out of id order; Performers, Studios, a network and Tags in turn; even ones Available. */
function library(): KindItemInput[] {
  const scenes: StashScene[] = [];
  for (let n = 0; n < SIZE; n++) {
    const s = FakeStashDB.scene(n, Date.UTC(2026, 0, 1));
    s.release_date = new Date(Date.UTC(2025, 0, 1) + ((n * 37) % SIZE) * 86_400_000).toISOString().slice(0, 10);
    const p = n % 5;
    s.performers = [{ as: null, performer: { id: `p-${p}`, name: `Performer ${p}`, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }] as StashScene["performers"];
    const st = n % 4;
    s.studio = { id: `st-${st}`, name: `Studio ${st}`, ...(st === 0 ? { parent: { id: "net-a", name: "Network A" } } : {}) } as StashScene["studio"];
    s.tags = [{ id: `t-${n % 3}`, name: `Tag ${n % 3}` }];
    scenes.push(s);
  }
  return scenes.map((s, n) => sceneToItem(s, n % 2 === 0));
}

const NAMES: Record<string, string> = {
  ...Object.fromEntries([0, 1, 2, 3, 4].map((p) => [`p-${p}`, `Performer ${p}`])),
  ...Object.fromEntries([0, 1, 2, 3].map((s) => [`st-${s}`, `Studio ${s}`])),
  "net-a": "Network A",
  ...Object.fromEntries([0, 1, 2].map((t) => [`t-${t}`, `Tag ${t}`])),
};
const names = async (_kind: string, ids: string[]) => ids.flatMap((id) => (NAMES[id] ? [NAMES[id]!] : []));

async function setUp() {
  const items = library();
  const host = new MemoryHost();
  host.secrets.set(API_KEY_SECRET, "key");
  const ether = etherBrowse(items);
  (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: ether.browse };
  await host.kv.put(TRENDING_KEY, JSON.stringify({ at: 1, tried: 1, ids: ["s7", "gone", "s3", "s40", "s12", "s9", "s21", "s30", "s2", "s55"] }));
  // s5 was made Available lately but Ether still has it as not (an odd one): left out.
  await host.kv.put(PREPARED_KEY, JSON.stringify({ entries: [{ id: "s4", at: 1 }, { id: "s5", at: 2 }, { id: "s8", at: 3 }] }));
  await host.kv.put(PREWARM_STATE_KEY, JSON.stringify({ version: 1, done: ["s20", "s8", "s22"], prewarmed: 2, nothing: 0, skipped: 0 }));
  return { host, items, ether };
}

type Reply = { data?: Record<string, any>; errors?: { message: string }[] };
const ask = async (host: MemoryHost, operationName: string, variables: Record<string, unknown>, viewer: string | null = null) =>
  (await answer(host, { operationName, variables }, { names, viewer })) as Reply;

const inGroup = (id: string) => ({ groups: { value: [id], modifier: "INCLUDES", depth: 0 } });

/** Every page of a Group's Scenes, checking each against the count it reports. */
async function allPages(host: MemoryHost, id: string, viewer: string | null = null, perPage = 4, filter: Record<string, unknown> = { sort: "date", direction: "DESC" }) {
  const seen: string[] = [];
  let count = -1;
  for (let page = 1; page < 50; page++) {
    const r = await ask(host, "FindScenes", { filter: { ...filter, page, per_page: perPage }, scene_filter: inGroup(id) }, viewer);
    assert.equal(r.errors, undefined, JSON.stringify(r.errors));
    const { count: c, scenes } = r.data!.findScenes;
    if (count >= 0) assert.equal(c, count, "every page reports the same count");
    count = c;
    const want = Math.max(0, Math.min(perPage, count - (page - 1) * perPage));
    assert.equal(scenes.length, want, `page ${page} of ${id} is full up to the count`);
    seen.push(...scenes.map((s: { id: string }) => s.id));
    if (want < perPage) break;
  }
  assert.equal(new Set(seen).size, seen.length, "no Scene twice");
  assert.equal(seen.length, count);
  return { ids: seen, count };
}

const newestFirst = (a: KindItemInput, b: KindItemInput) => (b.released ?? 0) - (a.released ?? 0) || (a.id < b.id ? -1 : 1);

describe("StashFlow's Groups", () => {
  it("lists Trending and Newly prepared; Your favourites' newest only to a Viewer with favourites", async () => {
    const { host } = await setUp();
    const none = await ask(host, "FindGroups", { filter: { page: 1, per_page: 25 } });
    assert.deepEqual(none.data!.findGroups.groups.map((g: { id: string }) => g.id), ["trending", "prepared"]);
    assert.equal(none.data!.findGroups.count, 2);
    const noFavourites = await ask(host, "FindGroups", { filter: {} }, "7");
    assert.equal(noFavourites.data!.findGroups.count, 2, "a Viewer with no favourites has no favourites' Group");

    await new ViewerState(host.kv, "7").setFavourite("performer", "p-1", true);
    const r = await ask(host, "FindGroups", { filter: {} }, "7");
    const groups = r.data!.findGroups.groups;
    assert.deepEqual(groups.map((g: { id: string }) => g.id), ["trending", "prepared", "fav-newest"]);
    assert.deepEqual(groups.map((g: { name: string }) => g.name), ["Trending on StashDB", "Newly prepared", "Your favourites' newest"]);
    for (const g of groups) {
      assert.equal(g.__typename, "Group");
      assert.equal(g.rating100, null);
      assert.equal(g.director, null);
      assert.equal(g.sub_group_count, 0);
      assert.ok(g.synopsis.length > 0);
    }
  });

  // StashFlow's Tag, Performer and Studio pages have a Groups tab each: it listed every Group.
  it("lists none for a Tag's, Performer's or Studio's page: the add-on's Groups have none of their own", async () => {
    const { host } = await setUp();
    for (const field of ["tags", "performers", "studios"]) {
      const r = await ask(host, "FindGroups", { filter: {}, group_filter: { [field]: { value: ["x"], modifier: "INCLUDES", depth: 0 } } });
      assert.deepEqual(r.data!.findGroups.groups, [], field);
      assert.equal(r.data!.findGroups.count, 0, field);
    }
    const all = await ask(host, "FindGroups", { filter: {}, group_filter: { tags: { value: [], modifier: "INCLUDES" } } });
    assert.ok(all.data!.findGroups.count > 0, "an empty criterion asks for nothing");
  });

  it("has no Trending on StashDB without a StashDB key, in the list, by id or for its Scenes", async () => {
    const { host } = await setUp();
    host.secrets.delete(API_KEY_SECRET);
    const r = await ask(host, "FindGroups", { filter: {} });
    assert.deepEqual(r.data!.findGroups.groups.map((g: { id: string }) => g.id), ["prepared"]);
    assert.equal(r.data!.findGroups.count, 1);
    assert.equal((await ask(host, "FindGroup", { id: "trending" })).data!.findGroup, null);
    assert.equal((await ask(host, "FindScenes", { filter: {}, scene_filter: inGroup("trending") })).data!.findScenes.count, 0);
  });

  it("finds one Group by id, with its count and newest date; an unknown id is null", async () => {
    const { host, items } = await setUp();
    const r = await ask(host, "FindGroup", { id: "trending" });
    const g = r.data!.findGroup;
    assert.equal(g.id, "trending");
    assert.equal(g.scene_count, 9, "the trending Scenes the library has");
    const listed = items.filter((i) => ["s7", "s3", "s40", "s12", "s9", "s21", "s30", "s2", "s55"].includes(i.id)).sort(newestFirst);
    assert.equal(g.date, new Date(listed[0]!.released! * 1000).toISOString().slice(0, 10));
    assert.equal((await ask(host, "FindGroup", { id: "nope" })).data!.findGroup, null);
    assert.equal((await ask(host, "FindGroup", { id: "fav-newest" })).data!.findGroup, null, "no favourites, no such Group");
  });

  it("lists Trending's Scenes most trending first, whatever the sort, in full pages matching the count", async () => {
    const { host } = await setUp();
    const { ids, count } = await allPages(host, "trending");
    assert.deepEqual(ids, ["s7", "s3", "s40", "s12", "s9", "s21", "s30", "s2", "s55"]);
    const listed = (await ask(host, "FindGroups", { filter: {} })).data!.findGroups.groups[0];
    assert.equal(listed.scene_count, count, "FindGroups counts as FindScenes does");
    // Narrowed by another criterion: Available ones only.
    const r = await ask(host, "FindScenes", { filter: { per_page: 25 }, scene_filter: { ...inGroup("trending"), organized: true } });
    assert.deepEqual(r.data!.findScenes.scenes.map((s: { id: string }) => s.id), ["s40", "s12", "s30", "s2"]);
    assert.equal(r.data!.findScenes.count, 4);
  });

  it("lists Newly prepared newest first, Available ones only", async () => {
    const { host } = await setUp();
    const { ids, count } = await allPages(host, "prepared", null, 2);
    assert.deepEqual(ids, ["s8", "s4", "s22", "s20"], "made Available lately, then the prewarm job's, newest first; s5 is not Available");
    assert.equal((await ask(host, "FindGroup", { id: "prepared" })).data!.findGroup.scene_count, count);
  });

  it("lists the Viewer's favourites' newest Scenes: any favourite Performer or Studio, not a parent Studio's sub-studios (#151), newest first", async () => {
    const { host, items } = await setUp();
    const me = new ViewerState(host.kv, "7");
    await me.setFavourite("performer", "p-1", true);
    await me.setFavourite("studio", "net-a", true);
    await me.setFavourite("studio", "st-1", true);
    const want = items
      .filter((i) => (i.fields!.performers as { name: string }[]).some((p) => p.name === "Performer 1") || i.fields!.studio === "Studio 1")
      .sort(newestFirst)
      .map((i) => i.id);
    assert.ok(want.length > 20);
    const { ids, count } = await allPages(host, "fav-newest", "7", 7);
    assert.deepEqual(ids, want);
    assert.equal((await ask(host, "FindGroup", { id: "fav-newest" }, "7")).data!.findGroup.scene_count, count);
    // Another Viewer has no favourites: the Group is not theirs, and lists nothing.
    const other = await ask(host, "FindScenes", { filter: {}, scene_filter: inGroup("fav-newest") }, "8");
    assert.equal(other.data!.findScenes.count, 0);
  });

  it("lists the newest of every favourite, past the 256 Ether takes in one browse (#162)", async () => {
    const { host, items } = await setUp();
    const me = new ViewerState(host.kv, "7");
    // One at each end, whichever way they are kept.
    await me.setFavourite("performer", "p-1", true);
    const others = Array.from({ length: 300 }, (_, i) => `other-${i}`);
    for (const id of others) await me.setFavourite("performer", id, true);
    Object.assign(NAMES, Object.fromEntries(others.map((id) => [id, id])));
    await me.setFavourite("performer", "p-2", true);
    const want = items.filter((i) => (i.fields!.performers as { name: string }[]).some((p) => p.name === "Performer 1" || p.name === "Performer 2")).sort(newestFirst);
    assert.deepEqual((await allPages(host, "fav-newest", "7", 7)).ids, want.map((i) => i.id));
  });

  it("reads the favourites' newest one field a browse, never as an any-of group across fields (#136)", async () => {
    // Ether never drives a browse from an any-of group of several fields: it walks the whole
    // catalogue newest first, testing each Scene (16–26 s on a real library, 2026-12-14).
    const { host, ether } = await setUp();
    const me = new ViewerState(host.kv, "7");
    await me.setFavourite("performer", "p-1", true);
    await me.setFavourite("studio", "net-a", true);
    await ask(host, "FindScenes", { filter: {}, scene_filter: inGroup("fav-newest") }, "7");
    const asked = ether.asked.map((a) => a.query as { anyGroups?: { any: unknown[] }[]; facets?: Record<string, string[]> });
    assert.ok(asked.every((q) => (q.anyGroups ?? []).every((g) => g.any.length <= 1)), JSON.stringify(asked));
    const fields = asked.flatMap((q) => Object.keys(q.facets ?? {}));
    assert.ok(!fields.includes("network"), "no browse by network");
    for (const f of ["performers", "studio"]) assert.ok(fields.includes(f), `a browse by ${f}`);
  });

  it("finds Groups by name and sorts them by name; pages them", async () => {
    const { host } = await setUp();
    const q = await ask(host, "FindGroups", { filter: { q: "TREND" } });
    assert.deepEqual(q.data!.findGroups.groups.map((g: { id: string }) => g.id), ["trending"]);
    assert.equal(q.data!.findGroups.count, 1);
    const byName = await ask(host, "FindGroups", { filter: { sort: "name", direction: "ASC" } });
    assert.deepEqual(byName.data!.findGroups.groups.map((g: { name: string }) => g.name), ["Newly prepared", "Trending on StashDB"]);
    const page2 = await ask(host, "FindGroups", { filter: { page: 2, per_page: 1 } });
    assert.deepEqual(page2.data!.findGroups.groups.map((g: { id: string }) => g.id), ["prepared"]);
    assert.equal(page2.data!.findGroups.count, 2);
  });

  it("finds Scenes in any of several Groups, a Scene from each in turn (StashFlow's default when several are ticked)", async () => {
    const { host } = await setUp();
    const ids = async (scene_filter: Record<string, unknown>) => {
      const r = await ask(host, "FindScenes", { filter: { sort: "date", direction: "DESC", per_page: 50 }, scene_filter });
      assert.equal(r.errors, undefined, JSON.stringify(r.errors));
      assert.equal(r.data!.findScenes.count, r.data!.findScenes.scenes.length);
      return r.data!.findScenes.scenes.map((x: { id: string }) => x.id);
    };
    const both = await ids({ groups: { value: ["trending", "prepared"], modifier: "INCLUDES", depth: 0 } });
    const trending = ["s7", "s3", "s40", "s12", "s9", "s21", "s30", "s2", "s55"];
    // A Scene from each in turn, so each Group has its share of Ether's 256; within others,
    // Newly prepared is not narrowed to Available ones (s5). Trending's "gone" took a turn.
    assert.deepEqual(both, ["s7", "s8", "s5", "s3", "s4", "s40", "s22", "s12", "s20", "s9", "s21", "s30", "s2", "s55"]);
    // An unknown Group among them adds nothing.
    assert.deepEqual(await ids({ groups: { value: ["owner-99", "trending"], modifier: "INCLUDES" } }), trending);
  });

  it("finds Scenes in all of several Groups", async () => {
    const { host } = await setUp();
    const none = await ask(host, "FindScenes", { filter: {}, scene_filter: { groups: { value: ["trending", "prepared"], modifier: "INCLUDES_ALL" } } });
    assert.equal(none.data!.findScenes.count, 0, "no trending Scene is newly prepared");
    const unknown = await ask(host, "FindScenes", { filter: {}, scene_filter: { groups: { value: ["trending", "owner-99"], modifier: "INCLUDES_ALL" } } });
    assert.equal(unknown.data!.findScenes.count, 0);
  });

  it("sorts Groups by their Scene count and newest date, as StashFlow asks (2026-11-25)", async () => {
    const { host } = await setUp();
    await ask(host, "FindGroups", { filter: {} });
    const by = async (sort: string, direction: string) =>
      (await ask(host, "FindGroups", { filter: { sort, direction } })).data!.findGroups.groups.map((g: { id: string; scene_count: number }) => [g.id, g.scene_count]);
    const counts = await by("scenes_count", "DESC");
    assert.deepEqual(counts.map(([, n]: [string, number]) => n), [...counts.map(([, n]: [string, number]) => n)].sort((a, b) => b - a));
    assert.deepEqual((await by("scenes_count", "ASC")).map(([id]: [string]) => id), counts.map(([id]: [string]) => id).reverse());
    const dates = (await ask(host, "FindGroups", { filter: { sort: "date", direction: "DESC" } })).data!.findGroups.groups.map((g: { date: string }) => g.date);
    assert.deepEqual(dates, [...dates].sort().reverse());
  });

  it("answers an unknown Group with no Scenes, not an error; leaves a Group out", async () => {
    const { host } = await setUp();
    const r = await ask(host, "FindScenes", { filter: {}, scene_filter: inGroup("owner-99") });
    assert.equal(r.errors, undefined);
    assert.deepEqual([r.data!.findScenes.count, r.data!.findScenes.scenes], [0, []]);
    // Leaving a Group out is answered (2026-11-25, `several-of.test.ts`): none of its Scenes.
    const out = await ask(host, "FindScenes", { filter: { per_page: 100 }, scene_filter: { groups: { value: ["trending"], modifier: "EXCLUDES" } } });
    assert.equal(out.errors, undefined);
    assert.ok(!out.data!.findScenes.scenes.some((s: { id: string }) => s.id === "s7"), "s7 is trending");
  });

  it("after a restart, shows the stored counts at once and counts afresh only within the budget", async () => {
    const { host, ether } = await setUp();
    const first = (await ask(host, "FindGroups", { filter: {} })).data!.findGroups.groups;
    const counts = first.map((g: { scene_count: number }) => g.scene_count);
    assert.ok(counts.every((c: number) => c > 0));
    assert.ok(host.kv.get(STATS_KEY), "stored for the next start");
    // A restart (memory gone), and a browse slower than the whole budget.
    restartInstanceForTest(host);
    const browse = ether.browse;
    (host as unknown as { kinds: Record<string, unknown> }).kinds.browse = async (...args: unknown[]) => {
      await new Promise((r) => setTimeout(r, COUNT_BUDGET_MS + 50));
      return (browse as (...a: unknown[]) => unknown)(...args);
    };
    const started = Date.now();
    const again = (await ask(host, "FindGroups", { filter: {} })).data!.findGroups.groups;
    assert.deepEqual(again.map((g: { scene_count: number }) => g.scene_count), counts, "every Group shows a count");
    assert.ok(Date.now() - started < 3 * COUNT_BUDGET_MS, "one Group counted afresh, the rest from storage");
  });

  it("counts the Groups in the library's stats", async () => {
    const { host } = await setUp();
    const r = await answer(host, { operationName: "GetStats", query: "query GetStats { stats { group_count scene_count } }" }, { names, stashdb: new FakeStashDB() });
    assert.equal((r.data as any).stats.group_count, 2);
  });

  it("leaves Kodi's add-on as it was: it asks for no Groups", () => {
    assert.ok(!Object.values(KODI_OPERATIONS).some((op) => /Group/.test(op)));
  });
});
