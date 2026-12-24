// Both keys (#15): a ThePornDB Tag shows as the StashDB Tag of the same name or alias, case and
// punctuation aside, so a Tag filter covers both sources' Scenes; an unmatched one stays
// ThePornDB's own. Driven as Ether drives it, through `handle`, with both fakes answering over the
// host's HTTP and the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { NO_FILTERS } from "../src/catalogue/filters.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest } from "../src/host.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbScene, TpdbSite, TpdbTag } from "../src/theporndb/client.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { sameTagAcrossSources } from "../src/theporndb/tags.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");

const solo: TpdbSite = { uuid: tpdbUuid(30300, 1), id: 30300, parent_id: null, network_id: null, name: "Solo Lounge", url: "https://sololounge.com" };
const tag = (n: number, name: string): TpdbTag => ({ id: n, uuid: tpdbUuid(n, 4), name });

/** ThePornDB's Tags: two spellings of StashDB's Big Tits (one its alias), and one StashDB lacks. */
const bigTits = tag(1, "big-tits");
const largeBreasts = tag(2, "Large Breasts");
const outdoor = tag(3, "Outdoor Sex");

function tpdbOf(n: number, title: string, date: string, tags: TpdbTag[]): TpdbScene {
  return { ...tpdbScene(n, date, T0 - 86_400_000), title, created: `${date}T12:00:00.000000Z`, site: solo, tags, duration: 1800 };
}

/** StashDB's Big Tits, with its alias. */
const BIG_TITS = "5b0c2b1e-0000-4000-8000-00000000b1b1";
function stashScene(n: number, title: string): StashScene {
  return { ...FakeStashDB.scene(n, T0 - 5 * 86_400_000), title, release_date: "2026-12-01", duration: 1800, tags: [{ id: BIG_TITS, name: "Big Tits" }] };
}

async function bothKeys(tpdbKeyOnly = false) {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.scenes = [tpdbOf(1, "Morning Light", "2026-12-11", [bigTits, largeBreasts, outdoor]), tpdbOf(2, "Noon Light", "2026-12-12", [outdoor])];
  tpdb.sites = [solo];
  tpdb.tags = [bigTits, largeBreasts, outdoor];
  const db = new FakeStashDB();
  db.scenes = [stashScene(1, "Pool Party")];
  db.details.tag = (t) => (t.id === BIG_TITS ? { aliases: ["Large Breasts"] } : {});
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  if (!tpdbKeyOnly) h.secrets.set(API_KEY_SECRET, "key");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false }) };
  const stashdb = stashdbFetch(db);
  /** StashDB not answering its Tag list, and how many times that was asked. */
  const stash = { tagsDown: false, tagPages: 0 };
  (h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => {
    if (request.url.startsWith("https://api.theporndb.net/")) return tpdb.fetch(request);
    if (String(request.body ?? "").includes("queryTags")) {
      if (stash.tagsDown) return { status: 503, headers: {}, body: "" };
      stash.tagPages++;
    }
    return stashdb(request);
  });
  (h as unknown as { sources: unknown }).sources = { resolve: () => ({ candidates: [] }) };
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  if (!tpdbKeyOnly) await h.kinds!.upsert(KIND, db.scenes.map((sc) => sceneToItem(sc, false, NO_FILTERS)));
  return { h, tpdb, db, stash };
}

async function favouriteSolo(w: { h: MemoryHost }) {
  await stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id: `tpdb-${solo.uuid}`, favorite: true });
}

const tagsOf = (w: { h: MemoryHost }, title: string) => w.h.storedItems(KIND).find((i) => i.title === title)?.fields?.tags;

const SCENES = "query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { title tags { id name } } } }";
type Found = { findScenes: { count: number; scenes: { title: string; tags: { id: string; name: string }[] }[] } };

describe("both keys: ThePornDB Tags shown as the matching StashDB Tags", () => {
  it("a ThePornDB Tag shows as StashDB's of the same name or alias; an unmatched one stays its own", withClock(T0, async () => {
    const w = await bothKeys();
    await favouriteSolo(w);
    await runBackgroundWork(w);
    assert.deepEqual(tagsOf(w, "Morning Light"), ["Big Tits", "Outdoor Sex"], "both spellings one StashDB Tag; Outdoor Sex ThePornDB's own");

    const found = (await stashGraphQL(w, "FindScenes", SCENES, { filter: { per_page: 25, sort: "title" } })) as Found;
    const morning = found.findScenes.scenes.find((s) => s.title === "Morning Light")!;
    assert.deepEqual(morning.tags.map(({ id, name }) => ({ id, name })), [{ id: BIG_TITS, name: "Big Tits" }, { id: `tpdb-${outdoor.uuid}`, name: "Outdoor Sex" }]);
  }));

  it("a Tag filter in StashFlow covers both sources' Scenes", withClock(T0, async () => {
    const w = await bothKeys();
    await favouriteSolo(w);
    await runBackgroundWork(w);
    const found = (await stashGraphQL(w, "FindScenes", SCENES, { filter: { per_page: 25, sort: "title" }, scene_filter: { tags: { value: [BIG_TITS], modifier: "INCLUDES" } } })) as Found;
    assert.deepEqual(found.findScenes.scenes.map((s) => s.title).sort(), ["Morning Light", "Pool Party"]);
  }));

  it("StashDB's Tags are read once a week, not on every keep", withClock(T0, async () => {
    const w = await bothKeys();
    await favouriteSolo(w);
    await runBackgroundWork(w);
    assert.equal(w.stash.tagPages, 1);
    w.tpdb.scenes.push(tpdbOf(3, "Evening Light", "2026-12-15", [bigTits]));
    mock.timers.setTime(Date.now() + 2 * 3_600_000);
    await runBackgroundWork(w);
    assert.deepEqual(tagsOf(w, "Evening Light"), ["Big Tits"]);
    assert.equal(w.stash.tagPages, 1, "the list read once");
  }));

  it("keeps nothing under ThePornDB's names while StashDB's Tags cannot be read, and pairs them once they can", withClock(T0, async () => {
    const w = await bothKeys();
    w.stash.tagsDown = true;
    await favouriteSolo(w);
    await runBackgroundWork(w, 40);
    assert.equal(tagsOf(w, "Morning Light"), undefined);
    w.stash.tagsDown = false;
    mock.timers.setTime(Date.now() + 10 * 60_000);
    await runBackgroundWork(w);
    assert.deepEqual(tagsOf(w, "Morning Light"), ["Big Tits", "Outdoor Sex"]);
  }));

  it("with ThePornDB's token alone, its Tags are its own and StashDB is never asked", withClock(T0, async () => {
    const w = await bothKeys(true);
    await favouriteSolo(w);
    await runBackgroundWork(w);
    assert.deepEqual(tagsOf(w, "Morning Light"), ["big-tits", "Large Breasts", "Outdoor Sex"]);
    assert.equal(w.stash.tagPages, 0);
  }));
});

describe("the same Tag across sources", () => {
  const stash = { name: "Big Tits", aliases: ["Large Breasts"] };
  it("by name or alias, case and punctuation aside", () => {
    for (const name of ["Big Tits", "big-tits", "BIG_TITS", "big tits!", "large breasts", "Large-Breasts"]) assert.ok(sameTagAcrossSources(name, stash), name);
  });
  it("refuses the ones that nearly fit", () => {
    for (const name of ["Big Tit", "Big Tits Worship", "Tits", ""]) assert.ok(!sameTagAcrossSources(name, stash), name);
  });
});
