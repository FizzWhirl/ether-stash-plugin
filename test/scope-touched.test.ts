// What counts as Touched, and how the plugin learns of it (#66, spec docs/stashdb-scopes/spec.md,
// "Touched, opened and looked up"). A Touched Scene is never removed: a play or an O or a rating
// in any Viewer's Watch history, a Favourite (starred in Ether, or its Studio or a Performer a
// Viewer's Favourite), a playlist entry, a Local file or a Pack file Matched to it. Opened or
// looked up is not Touched: it writes a lookup record, which restarts the Rolling window.
// Driven as Ether drives it, through `handle`, on a ThePornDB-only install.
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { KIND } from "../src/catalogue/kind.ts";
import type { KindItemInput } from "../src/host.ts";
import { handle } from "../src/plugin.ts";
import { heldSceneOf, isTouched } from "../src/scope/touched.ts";
import { lookedUpOn, noteLookedUp } from "../src/scope/seen.ts";
import { EtherStores } from "../src/testing/ether-stores.ts";
import { tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { keepThePornDBScenes } from "../src/theporndb/keep.ts";
import { withLocalFile } from "../src/local/file-marks.ts";
import { LocalFileStore } from "../src/local/store.ts";
import { updatePackFileMatch } from "../src/playback/pack-match-record.ts";
import { addDue, newDraft, publishDue } from "../src/scope/due.ts";
import { unwantStashDbHistory, wantStashDbHistory } from "../src/stashdb/history.ts";
import { sceneFromThePornDB } from "../src/theporndb/source.ts";
import { wantHistory } from "../src/theporndb/history.ts";

const T0 = Date.parse("2026-12-19T10:00:00Z");
const DAY = 86_400_000;
const today = () => Math.floor(Date.now() / DAY);
const site: TpdbSite = { uuid: tpdbUuid(40, 1), id: 40, parent_id: null, network_id: null, name: "Only Tests", url: "https://onlytests.com" };
const performer = { id: tpdbUuid(7, 2), _id: 7, name: "Ada Test", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };
const scene = (n: number): TpdbScene => ({ ...tpdbScene(n, "2026-12-01"), site, performers: [{ id: tpdbUuid(1000 + n, 3), _id: 1000 + n, name: "Ada Test", parent: performer }] });
const ID = (n: number) => `tpdb-${tpdbUuid(n)}`;
const mockDay = (days: number) => mock.timers.setTime(Date.now() + days * DAY);

async function install() {
  const w = thePornDBInstall();
  const ether = new EtherStores(w.h);
  Object.assign(w.h.kinds as unknown as Record<string, unknown>, { state: ether.state, played: ether.played, rate: ether.rate, favorite: ether.favorite, favorites: ether.favorites, playlists: ether.playlists, playlist: ether.playlist, playlistUpdate: ether.playlistUpdate });
  await keepThePornDBScenes(w.h, [scene(1), scene(2), scene(3)].map(sceneFromThePornDB), Date.now());
  return { ...w, ether };
}
type Install = Awaited<ReturnType<typeof install>>;

const held = (w: Install, n: number): KindItemInput => w.h.storedItems(KIND).find((i) => i.id === ID(n))!;
const touched = async (w: Install, n: number) => isTouched(w.h, heldSceneOf(held(w, n)));

/** A StashFlow request as Viewer `viewer`, Ether's stores answering for them. */
async function as<T>(w: Install, viewer: string, run: () => Promise<T>): Promise<T> {
  w.ether.viewer = viewer;
  try {
    return await run();
  } finally {
    w.ether.viewer = null;
  }
}
const gql = (w: Install, op: string, query: string, vars: Record<string, unknown>, viewer = "12") => as(w, viewer, () => stashGraphQL(w, op, query, vars, viewer));

describe("Touched", () => {
  it(
    "a Scene played in StashFlow is Touched; one only opened is not, and has a lookup record of today",
    withClock(T0, async () => {
      const w = await install();
      assert.equal(await touched(w, 1), false);
      await gql(w, "SceneAddPlay", "mutation SceneAddPlay($id: ID!) { sceneAddPlay(id: $id) { count } }", { id: ID(1) });
      assert.equal(await touched(w, 1), true, "played");
      assert.equal(await lookedUpOn(w.h, ID(2)), null);
      await gql(w, "FindScene", "query FindScene($id: ID) { findScene(id: $id) { id } }", { id: ID(2) });
      assert.equal(await lookedUpOn(w.h, ID(2)), today(), "opened today");
      assert.equal(await touched(w, 2), false, "opened is not Touched");
    }),
  );

  for (const [what, op, query, vars] of [
    ["an O", "SceneAddO", "mutation SceneAddO($id: ID!) { sceneAddO(id: $id) { count } }", {}],
    ["a rating", "SceneUpdate", "mutation SceneUpdate($input: SceneUpdateInput!) { sceneUpdate(input: $input) { id } }", { input: { rating100: 60 } }],
    ["a resume point", "SceneSaveActivity", "mutation SceneSaveActivity($id: ID!, $resume_time: Float) { sceneSaveActivity(id: $id, resume_time: $resume_time) }", { resume_time: 120 }],
  ] as const) {
    it(
      `${what} in StashFlow, by any Viewer, makes a Scene Touched`,
      withClock(T0, async () => {
        const w = await install();
        const input = "input" in vars ? { input: { ...vars.input, id: ID(1) } } : { ...vars, id: ID(1) };
        await gql(w, op, query, input, "31");
        assert.equal(await touched(w, 1), true);
        assert.equal(await touched(w, 2), false);
      }),
    );
  }

  it(
    "a Scene whose Studio or one of whose Performers a Viewer favours is Touched, until the Favourite is dropped",
    withClock(T0, async () => {
      const w = await install();
      const { studio, performers } = heldSceneOf(held(w, 1));
      assert.ok(studio && performers[0], "the item names its Studio and Performer");
      const star = (op: string, field: string, id: string, favorite: boolean) =>
        gql(w, op, `mutation ${op}($id: ID!, $favorite: Boolean!) { ${field}(input: { id: $id, favorite: $favorite }) { id } }`, { id, favorite });
      await star("UpdatePerformerFavorite", "performerUpdate", performers[0]!, true);
      assert.equal(await touched(w, 1), true, "a Favourite Performer's");
      await star("UpdatePerformerFavorite", "performerUpdate", performers[0]!, false);
      assert.equal(await touched(w, 1), false, "the Favourite dropped");
      await star("UpdateStudioFavorite", "studioUpdate", studio!, true);
      assert.equal(await touched(w, 1), true, "a Favourite Studio's");
    }),
  );

  it(
    "a StashDB Scene of a Favourite's walked history is Touched while the walk is wanted",
    withClock(T0, async () => {
      const w = await install();
      const studio = "6a1f0c52-0000-4000-8000-00000000aa01";
      const stashDbScene = { id: "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f61", studio, parent: null, performers: [], localFile: false };
      assert.equal(await isTouched(w.h, stashDbScene), false);
      await wantStashDbHistory(w.h, { kind: "studio", id: studio }, "favourite");
      assert.equal(await isTouched(w.h, stashDbScene), true);
      await unwantStashDbHistory(w.h, { kind: "studio", id: studio }, "favourite");
      assert.equal(await isTouched(w.h, stashDbScene), false);
    }),
  );

  it(
    "a ThePornDB Scene of a Favourite's walked history is Touched",
    withClock(T0, async () => {
      const w = await install();
      const studio = { kind: "studio" as const, id: `tpdb-${tpdbUuid(40, 1)}` };
      assert.equal(await touched(w, 1), false);
      await wantHistory(w.h, studio, "favourite");
      assert.equal(await touched(w, 1), true);
    }),
  );

  it(
    "a Scene with a Local file is Touched, by its item's mark or the Local index; one Missing still waiting too",
    withClock(T0, async () => {
      const w = await install();
      await w.h.kinds.upsert(KIND, [withLocalFile(held(w, 1))]);
      assert.equal(await touched(w, 1), true, "the item's mark");
      const store = new LocalFileStore(w.h.kv);
      await store.put({ root: "/media", path: "a.mp4", size: 1, state: "identified", sceneId: ID(2), seenAt: Date.now() });
      await store.put({ root: "/media", path: "b.mp4", size: 1, state: "missing", was: "identified", sceneId: ID(3), seenAt: Date.now(), missingSince: Date.now() });
      assert.equal(await touched(w, 2), true, "a Local file");
      assert.equal(await touched(w, 3), true, "a Missing file still waiting");
    }),
  );

  it(
    "a Scene a Favourite's Match gave a Pack file is Touched; one the Match left tied is not",
    withClock(T0, async () => {
      const w = await install();
      await updatePackFileMatch(w.h, "pack-1", { "0": [0.9, ID(1)], "1": [0.5, 0] });
      assert.equal(await touched(w, 1), true);
      assert.equal(await touched(w, 2), false);
    }),
  );
});

describe("Touched in Ether's own apps", () => {
  const event = (id: string, name: string, itemRef?: string) => ({ id, name, at: new Date().toISOString(), payload: { viewerId: 0, titleKey: "9005000000000001", state: "watched", ...(itemRef ? { itemRef } : {}) } });
  const deliver = async (w: Install, events: unknown[]) => (await handle({ method: "POST", path: "/ether/event", body: { events } }, w.h)).body as { ack: string[] };

  it(
    "a watched event with the plugin's itemRef makes its Scene Touched; one without is acked and ignored",
    withClock(T0, async () => {
      const w = await install();
      const reply = await deliver(w, [
        event("e1", "viewer.watch.watched", `pk:community.fizzwhirl.adult-scenes:scene:${ID(1)}`),
        event("e2", "viewer.watch.watched"),
        event("e3", "viewer.watch.progress", `pk:community.fizzwhirl.adult-scenes:scene:${ID(3)}`),
      ]);
      assert.deepEqual(reply.ack, ["e1", "e2", "e3"]);
      assert.equal(await touched(w, 1), true, "watched in Ether");
      assert.equal(await touched(w, 2), false, "an event without the itemRef");
      assert.equal(await touched(w, 3), true, "a resume point in Ether");
    }),
  );

  it(
    "a play event is not acked when it cannot be kept, so Ether delivers it again",
    withClock(T0, async () => {
      const w = await install();
      const put = w.h.kv.put.bind(w.h.kv);
      w.h.kv.put = () => {
        throw new Error("plugins: storage quota exceeded");
      };
      const reply = await deliver(w, [event("e1", "viewer.watch.watched", `pk:community.fizzwhirl.adult-scenes:scene:${ID(1)}`)]);
      assert.deepEqual(reply.ack, []);
      w.h.kv.put = put;
    }),
  );

  const anyRequest = (w: Install, viewer: string) => gql(w, "FindScenes", "query FindScenes { findScenes { count } }", {}, viewer);

  it(
    "a Viewer's first StashFlow request of the day reads their Ether stars and playlists, and their state of the Scenes due",
    withClock(T0, async () => {
      const w = await install();
      w.ether.set("40", ID(1), { favorite: true });
      w.ether.addPlaylist("40", "Later", ["elsewhere:film", ID(2)]);
      w.ether.set("40", ID(3), { rating: 8 });
      await publishDue(w.h.kv, await addDue(w.h.kv, newDraft(Date.now()), [ID(3)]), 0);
      await anyRequest(w, "40");
      assert.deepEqual([await touched(w, 1), await touched(w, 2), await touched(w, 3)], [true, true, true]);
    }),
  );

  it(
    "the sweep is once a day per Viewer, and never runs once the answer's time has passed",
    withClock(T0, async () => {
      const w = await install();
      let calls = 0;
      const favorites = w.ether.favorites;
      (w.h.kinds as unknown as Record<string, unknown>).favorites = (kind: string, q: never) => (calls++, favorites(kind, q));
      await anyRequest(w, "40");
      await anyRequest(w, "40");
      assert.equal(calls, 1, "once today");
      w.ether.set("40", ID(1), { favorite: true });
      mockDay(1);
      await anyRequest(w, "40");
      assert.equal(calls, 2, "again the next day");
      assert.equal(await touched(w, 1), true);
      mockDay(1);
      const past = await handle({ method: "POST", path: "/ether/v1/frontend/stash/graphql", headers: { "X-Ether-Viewer": "40", "X-Ether-Deadline": new Date(Date.now() - 60_000).toISOString() }, body: JSON.stringify({ operationName: "FindScenes", query: "query FindScenes { findScenes { count } }" }) }, w.h);
      assert.equal(past.status, 200);
      assert.equal(calls, 2, "not past the answer's time");
    }),
  );

  it(
    "a Scene deleted and written again has none of its Ether state back, as Ether does",
    withClock(T0, async () => {
      const w = await install();
      w.ether.set("40", ID(1), { playCount: 1, favorite: true, rating: 9 });
      w.ether.addPlaylist("40", "Later", [ID(1)]);
      const item = held(w, 1);
      await w.h.kinds.delete(KIND, [ID(1)]);
      await w.h.kinds.upsert(KIND, [item]);
      w.ether.viewer = "40";
      assert.deepEqual(w.ether.state(KIND, [ID(1)]), [{ id: ID(1), playCount: 0, favorite: false }]);
      assert.deepEqual(w.ether.playlists(KIND).map((p) => [p.items, p.total]), [[[], 1]]);
      w.ether.viewer = null;
    }),
  );
});

describe("Looked up", () => {
  it(
    "1,200 StashDB Scenes looked up the same day all keep their records, though StashDB's time-ordered ids share their first digits",
    withClock(T0, async () => {
      const w = await install();
      // StashDB's ids are UUIDv7: every recent one begins `0193`.
      const id = (i: number) => `0193${i.toString(16).padStart(4, "0")}-aaaa-7aaa-8aaa-aaaaaaaaaaaa`;
      for (let p = 0; p < 12; p++) await noteLookedUp(w.h, Array.from({ length: 100 }, (_, k) => id(p * 100 + k)));
      assert.deepEqual([await lookedUpOn(w.h, id(0)), await lookedUpOn(w.h, id(1199))], [today(), today()]);
    }),
  );

  it(
    "a page's Scenes are noted in one read and one write, once a day, and one opened later has the later day",
    withClock(T0, async () => {
      const w = await install();
      const page = Array.from({ length: 40 }, (_, k) => ID(100 + k));
      const calls: string[] = [];
      const { get, put } = w.h.kv;
      w.h.kv.get = (key: string) => (calls.push("get"), get.call(w.h.kv, key));
      w.h.kv.put = (key: string, value: string) => (calls.push("put"), put.call(w.h.kv, key, value));
      await noteLookedUp(w.h, page);
      assert.deepEqual(calls, ["get", "put"]);
      await noteLookedUp(w.h, page);
      assert.deepEqual(calls, ["get", "put", "get"], "noted today already");
      const first = today();
      mockDay(1);
      await noteLookedUp(w.h, [page[7]!]);
      assert.deepEqual([await lookedUpOn(w.h, page[6]!), await lookedUpOn(w.h, page[7]!)], [first, first + 1]);
      mockDay(1);
      await noteLookedUp(w.h, page);
      assert.equal(await lookedUpOn(w.h, page[7]!), first + 2);
    }),
  );

  it(
    "a Scene a search kept from ThePornDB has a lookup record of today, and its stream notes an opening; a list card's screenshot does not",
    withClock(T0, async () => {
      const w = await install();
      w.tpdb.scenes = [{ ...scene(9), title: "Lighthouse Keeper" }];
      w.tpdb.sites = [site];
      await gql(w, "FindScenes", "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count scenes { id } } }", { filter: { q: "Lighthouse Keeper", per_page: 25 } });
      assert.ok(w.h.storedItems(KIND).some((i) => i.id === ID(9)), "kept from the search");
      assert.equal(await lookedUpOn(w.h, ID(9)), today());
      mockDay(1);
      await handle({ method: "GET", path: `/ether/v1/frontend/stash/scene/${ID(1)}/screenshot`, headers: { "X-Ether-Viewer": "12" } }, w.h);
      await handle({ method: "GET", path: `/ether/v1/frontend/stash/scene/${ID(2)}/stream`, headers: { "X-Ether-Viewer": "12" } }, w.h);
      assert.deepEqual([await lookedUpOn(w.h, ID(1)), await lookedUpOn(w.h, ID(2)), await lookedUpOn(w.h, ID(9))], [null, today(), today() - 1]);
    }),
  );

  it(
    "a StashDB Scene opened has a lookup record on every Scope, the whole too, so a narrowing keeps it (#68); its list card's screenshot is no opening",
    withClock(T0, async () => {
      const w = await install();
      const stashDb = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";
      const route = (scope: string, what: string) => {
        (w.h as unknown as { settings: unknown }).settings = { get: () => ({ stashdbScope: scope, hintProviders: false }) };
        return handle({ method: "GET", path: `/ether/v1/frontend/stash/scene/${stashDb}/${what}`, headers: { "X-Ether-Viewer": "12" } }, w.h);
      };
      await route("whole", "screenshot");
      assert.equal(await lookedUpOn(w.h, stashDb), null, "a list card, as a ThePornDB Scene's");
      await route("whole", "stream");
      assert.equal(await lookedUpOn(w.h, stashDb), today(), "the whole of StashDB");
      mockDay(1);
      await route("recent", "stream");
      assert.equal(await lookedUpOn(w.h, stashDb), today(), "Recent days only");
      mockDay(1);
      await w.h.kinds.upsert(KIND, [{ ...held(w, 1), id: stashDb, fields: { ...held(w, 1).fields, stashId: stashDb } }]);
      await gql(w, "FindScene", "query FindScene($id: ID) { findScene(id: $id) { id } }", { id: stashDb });
      assert.equal(await lookedUpOn(w.h, stashDb), today(), "opened in StashFlow");
    }),
  );
});
