// A StashDB key added later (#17, spec "Merge across sources"): each held ThePornDB Scene that is
// surely a StashDB Scene (one StashDB Scene Matches it, the same title, no other held Scene for
// it) is Merged into it. Its Local files and stored Releases move at once; each Viewer's Watch
// history, rating, version, Ether favourite and playlist entries on their next StashFlow request;
// the ThePornDB Scene leaves every list for good, its id now its twin's. Anything less is left as
// it is. Driven as Ether drives it, through `handle`, both fakes answering over the host's HTTP.

import { noteLookedUp } from "../src/scope/seen.ts";
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest, KindItemInput } from "../src/host.ts";
import { isHiddenFromLists } from "../src/local/file-marks.ts";
import { localScanStep } from "../src/local/scan.ts";
import { LocalFileStore } from "../src/local/store.ts";
import { sourceIdOf } from "../src/playback/choice.ts";
import { resolve } from "../src/playback/resolve.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { chosenVersion, rememberVersion } from "../src/stash/versions.ts";
import { ViewerState } from "../src/stash/viewer-state.ts";
import { EtherStores } from "../src/testing/ether-stores.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import type { TpdbPerformer, TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { holdsThePornDBScenes, keepThePornDBScenes } from "../src/theporndb/keep.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { sceneFromThePornDB } from "../src/theporndb/source.ts";
import { mergeIntoStashDB, thePornDBMergeStep, thePornDBMergeTask } from "../src/theporndb/merge.ts";
import { UPKEEP } from "../src/work/chooser.ts";
import { endTurn, takeTurn } from "../src/theporndb/turns.ts";
import { thePornDBSyncStep } from "../src/theporndb/sync.ts";
import { toMergedTwins } from "../src/stash/graphql.ts";
import { STATE_KEY } from "../src/catalogue/state-key.ts";
import { stashDbKeyRemoved } from "../src/theporndb/key-removed.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;

const onlyBBC: TpdbSite = { uuid: tpdbUuid(30247, 1), id: 30247, parent_id: null, network_id: null, name: "Only BBC", url: "https://onlybbc.com" };
const sisi: TpdbPerformer = { id: tpdbUuid(7, 2), _id: 7, name: "Sisi Rose", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };

function scene(n: number, title: string, date: string): TpdbScene {
  return {
    // Changed long ago: ThePornDB's sync does not fetch it again.
    ...tpdbScene(n, date, T0 - 30 * DAY),
    title,
    site: onlyBBC,
    performers: [{ id: tpdbUuid(1000 + n, 3), _id: 1000 + n, name: "Sisi Rose", parent: sisi }],
    duration: 1800,
  };
}

/** StashDB holds this one (the same Studio, day and Performer); not the other. */
const booty = scene(1, "Behind The Booty", "2026-12-10");
const late = scene(2, "Late Checkout", "2026-12-14");
const BOOTY = `tpdb-${booty.id}`;
const LATE = `tpdb-${late.id}`;
/** StashDB's Scene of it. */
const S1 = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";

const BBC = "5b0c2b1e-0000-4000-8000-0000000000bb";
const stashBooty = (): StashScene => ({
  ...FakeStashDB.scene(1, T0 - 5 * DAY),
  id: S1,
  title: "Behind The Booty",
  release_date: "2026-12-10",
  duration: 1800,
  studio: { id: BBC, name: "Only BBC", parent: null },
  performers: [{ as: null, performer: { id: "sp-sisi", name: "Sisi Rose", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }],
});

const ROOT = "/Volumes/media/scenes";
const FILE = "Only BBC - Behind The Booty.mp4";

/**
 * A ThePornDB-only install holding `scenes`, with Ether's own stores for each Viewer; `addStashDB`
 * saves the StashDB key, as the Owner does on the plugin's page.
 */
async function install(scenes: TpdbScene[]) {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.scenes = scenes;
  tpdb.sites = [onlyBBC];
  tpdb.performers = [sisi];
  const db = new FakeStashDB();
  db.scenes = [stashBooty()];
  db.details.studio = (s) => (s.id === BBC ? { urls: [{ url: "https://www.onlybbc.com/" }] } : {});
  // A picked folder, empty: a test puts a file in it to be scanned.
  const h = new MemoryHost({ sources: {}, folders: { [ROOT]: {} } });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, stashdbScope: "whole" }) };
  const stashdb = stashdbFetch(db);
  (h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => (request.url.startsWith("https://api.theporndb.net/") ? tpdb.fetch(request) : stashdb(request)));
  const ether = new EtherStores(h);
  const kinds = h.kinds as unknown as Record<string, unknown>;
  Object.assign(kinds, {
    browse: (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q),
    state: ether.state,
    played: ether.played,
    rate: ether.rate,
    favorite: ether.favorite,
    playlists: ether.playlists,
    playlist: ether.playlist,
    playlistUpdate: ether.playlistUpdate,
  });
  await keepThePornDBScenes(h, scenes.map(sceneFromThePornDB), Date.now());
  const w = { h, tpdb, db, ether };
  const addStashDB = () => h.secrets.set(API_KEY_SECRET, "key");
  const removeStashDB = () => h.secrets.delete(API_KEY_SECRET);
  return { ...w, addStashDB, removeStashDB };
}
type Install = Awaited<ReturnType<typeof install>>;

/** A StashFlow request as Viewer `viewer`, Ether's stores answering for them. */
async function as<T>(w: Install, viewer: string, run: () => Promise<T>): Promise<T> {
  w.ether.viewer = viewer;
  try {
    return await run();
  } finally {
    w.ether.viewer = null;
  }
}

const HISTORY = "query FindScene($id: ID) { findScene(id: $id) { id resume_time play_count o_counter rating100 } }";
const history = async (w: Install, id: string, viewer = "12") => {
  const s = (await as(w, viewer, () => stashGraphQL(w, "FindScene", HISTORY, { id }, viewer))).findScene as Record<string, unknown> | null;
  return s ? [s.play_count, s.o_counter, s.resume_time, s.rating100] : null;
};
const listed = async (w: Install, viewer = "12") =>
  ((await as(w, viewer, () => stashGraphQL(w, "FindScenes", "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { scenes { id } } }", { filter: { per_page: 100 } }, viewer))).findScenes as { scenes: { id: string }[] }).scenes.map((s) => s.id).sort();

async function watch(w: Install, id: string, viewer = "12") {
  await as(w, viewer, async () => {
    await stashGraphQL(w, "SceneAddPlay", "mutation SceneAddPlay($id: ID!) { sceneAddPlay(id: $id) { count } }", { id }, viewer);
    await stashGraphQL(w, "SceneAddPlay", "mutation SceneAddPlay($id: ID!) { sceneAddPlay(id: $id) { count } }", { id }, viewer);
    await stashGraphQL(w, "SceneSaveActivity", "mutation SceneSaveActivity($id: ID!, $resume_time: Float, $play_duration: Float) { sceneSaveActivity(id: $id, resume_time: $resume_time, playDuration: $play_duration) }", { id, resume_time: 300, play_duration: 100 }, viewer);
    await stashGraphQL(w, "SceneUpdate", "mutation SceneUpdate($input: SceneUpdateInput!) { sceneUpdate(input: $input) { id rating100 } }", { input: { id, rating100: 80 } }, viewer);
  });
}

const item = (w: Install, id: string) => w.h.storedItems(KIND).find((i) => i.id === id);

describe("a StashDB key added later: ThePornDB Scenes StashDB holds are Merged", () => {
  it("starts by itself once ThePornDB's days to import are walked, or at once by Run now", withClock(T0, async () => {
    const w = await install([booty]);
    w.addStashDB();
    assert.equal(await thePornDBMergeTask.wanted(w.h, T0), null, "30 days wait to be imported");
    assert.equal(await thePornDBMergeTask.runNow(w.h, T0), true);
    assert.equal(await thePornDBMergeTask.wanted(w.h, T0), UPKEEP, "the Owner's run goes on");

    const walked = await install([booty]);
    walked.addStashDB();
    await runBackgroundWork(walked);
    assert.ok(!(await listed(walked)).includes(`tpdb-${booty.id}`), "Merged once the days were walked");
  }));

  it("says how many Scenes it has checked, of about how many, and how many it found on StashDB", withClock(T0, async () => {
    const w = await install([booty, late]);
    w.addStashDB();
    await thePornDBMergeTask.runNow(w.h, Date.now());
    const next = async () => {
      mock.timers.setTime(Date.now() + 4000);
      return (await thePornDBMergeStep(w.h, Date.now())).progress;
    };
    // ThePornDB's sync has not counted the held Scenes yet: read back, then the first asked about.
    const [read, first] = [await next(), await next()];
    await w.h.kv.put("theporndb/catalogue", JSON.stringify({ v: 1, favourite: 0, scenes: 2, countedAt: T0 }));
    const second = await next();
    // Read in the order of their ids, which are ThePornDB's own.
    assert.ok(BOOTY < LATE);
    assert.deepEqual([read, first, second], ["0 ThePornDB Scenes checked, 0 found on StashDB.", "1 ThePornDB Scene checked, 1 found on StashDB.", "2 of about 2 ThePornDB Scenes checked, 1 found on StashDB."]);
  }));

  it("carries on a run begun before its Scenes were counted, from where it was, giving no number", withClock(T0, async () => {
    const w = await install([booty, late]);
    w.addStashDB();
    const [before, after] = [BOOTY, LATE].sort() as [string, string];
    await w.h.kv.put("theporndb/merge/pass", JSON.stringify({ v: 1, phase: "propose", merged: 0, startedAt: T0, cursor: before }));
    const asked: string[] = [];
    const fetch = w.tpdb.fetch.bind(w.tpdb);
    w.tpdb.fetch = (request) => (asked.push(request.url), fetch(request));
    // Read back, then asked about.
    for (let i = 0; i < 2; i++) assert.equal((await thePornDBMergeStep(w.h, Date.now())).progress, "Checking ThePornDB's Scenes against StashDB.");
    const about = (id: string) => asked.some((url) => url.includes(id.slice("tpdb-".length)));
    assert.deepEqual([about(before), about(after)], [false, true], asked.join(" "));
  }));

  /** Three Scenes held: two of Only BBC, which StashDB does not name so, and one of a Studio it has paired; the run done. */
  async function runWithNoneOfTheName() {
    const w = await install([booty, late]);
    // As a pairing made before StashDB had the name: none, for a week.
    w.db.scenes = [{ ...stashBooty(), studio: { id: BBC, name: "Renamed Since", parent: null } }];
    w.addStashDB();
    await runBackgroundWork(w);
    assert.deepEqual(await listed(w), [BOOTY, LATE].sort(), "its Studio is on StashDB under no name it has");
    w.db.scenes = [stashBooty()];
    w.db.studiosLikeAsked = [];
    return w;
  }

  it("asks again about a Studio StashDB had none of when the Owner presses Run now, once a Studio", withClock(T0, async () => {
    const w = await runWithNoneOfTheName();
    const asked = w.tpdb.received.length;
    await thePornDBMergeTask.runNow!(w.h, Date.now());
    await runBackgroundWork(w);
    assert.deepEqual(await listed(w), [LATE, S1].sort(), "found now, and Merged");
    assert.equal(w.tpdb.tooMany, 0, "within ThePornDB's pace");
    const about = (from: number) => w.tpdb.received.slice(from).flatMap((r) => /\/scenes\/([^/?]+)$/.exec(r.url)?.[1] ?? []);
    assert.deepEqual(about(asked), [booty.id], "one Scene of the Studio asked for, though two are held");

    // Still none after a Run now: that answer stands for the rest of the run.
    const none = await install([booty, late]);
    none.db.scenes = [];
    none.addStashDB();
    await runBackgroundWork(none);
    const before = none.tpdb.received.length;
    await thePornDBMergeTask.runNow!(none.h, Date.now());
    await runBackgroundWork(none);
    assert.equal(none.tpdb.received.slice(before).filter((r) => /\/scenes\/[^/?]+$/.test(r.url)).length, 1);
  }));

  it("does not ask again by itself within the week: not when StashDB's key is back", withClock(T0, async () => {
    const w = await runWithNoneOfTheName();
    w.removeStashDB();
    await runBackgroundWork(w);
    w.addStashDB();
    const asked = w.tpdb.received.length;
    await runBackgroundWork(w);
    assert.deepEqual(await listed(w), [BOOTY, LATE].sort());
    assert.equal(w.tpdb.received.slice(asked).filter((r) => /\/scenes\/[^/?]+$/.test(r.url)).length, 0);
  }));

  it("moves a Viewer's Watch history and rating to the StashDB Scene, and the ThePornDB Scene leaves the lists", withClock(T0, async () => {
    const w = await install([booty, late]);
    await watch(w, BOOTY);
    await watch(w, LATE);
    w.addStashDB();
    await runBackgroundWork(w);
    assert.deepEqual(await history(w, S1), [2, 0, 300, 80], "the StashDB Scene has what the Viewer did");
    assert.deepEqual(await listed(w), [LATE, S1].sort(), "each Scene once; the one StashDB lacks stays");
    assert.deepEqual(await history(w, LATE), [2, 0, 300, 80], "the unmatched ThePornDB Scene is untouched");
    assert.equal((await new ViewerState(w.h.kv, "12").records([BOOTY]))[BOOTY]?.plays, 2, "the ThePornDB Scene's own record is left as it was");
  }));

  it("moves the Ether favourite, playlist entries and rating a Viewer gave in Ether's own apps", withClock(T0, async () => {
    const w = await install([booty, late]);
    w.ether.set("12", BOOTY, { playCount: 3, lastPlayedAt: Date.now(), rating: 9, favorite: true });
    w.ether.addPlaylist("12", "Evening", ["elsewhere:film", LATE, BOOTY, "elsewhere:song"]);
    w.addStashDB();
    await runBackgroundWork(w);
    const [plays, , , rating] = (await history(w, S1))!;
    assert.deepEqual([plays, rating], [3, 90]);
    const mine = w.ether.byViewer.get("12")!;
    assert.equal(mine.get(S1)?.favorite, true, "the StashDB Scene is the Viewer's favourite");
    assert.equal(mine.get(BOOTY)?.favorite, false);
    assert.deepEqual(w.ether.playlistsOf("12")[0]!.entries, ["elsewhere:film", LATE, BOOTY, "elsewhere:song", S1], "the StashDB Scene added at the end (Ether adds only there); the ThePornDB entry left, as it plays the StashDB Scene");
  }));

  it("leaves the ThePornDB Scene a favourite when Ether would not make the StashDB Scene one", withClock(T0, async () => {
    const w = await install([booty]);
    w.ether.set("12", BOOTY, { favorite: true });
    const favorite = w.ether.favorite;
    (w.h.kinds as unknown as Record<string, unknown>).favorite = (kind: string, ids: string[], on: boolean) => {
      if (ids.includes(S1)) throw new Error("Ether busy");
      return favorite(kind, ids, on);
    };
    w.addStashDB();
    await runBackgroundWork(w);
    await history(w, S1);
    assert.equal(w.ether.byViewer.get("12")!.get(BOOTY)?.favorite, true, "not lost");
  }));

  it("tries a Viewer's playlists again on their next request when Ether could not list them", withClock(T0, async () => {
    const w = await install([booty]);
    w.ether.addPlaylist("12", "Evening", [BOOTY]);
    let fail = true;
    (w.h.kinds as unknown as Record<string, unknown>).playlists = (kind: string) => {
      if (fail) {
        fail = false;
        throw new Error("Ether busy");
      }
      return w.ether.playlists(kind);
    };
    w.addStashDB();
    await runBackgroundWork(w);
    await history(w, S1);
    assert.deepEqual(w.ether.playlistsOf("12")[0]!.entries, [BOOTY]);
    await history(w, S1);
    assert.deepEqual(w.ether.playlistsOf("12")[0]!.entries, [BOOTY, S1]);
  }));

  it("moves each Merge once when two requests of one Viewer come at once", withClock(T0, async () => {
    const w = await install([booty]);
    await watch(w, BOOTY);
    w.ether.addPlaylist("12", "Evening", ["elsewhere:a", BOOTY, "elsewhere:b"]);
    w.addStashDB();
    await runBackgroundWork(w);
    w.ether.viewer = "12";
    try {
      await Promise.all([stashGraphQL(w, "FindScene", HISTORY, { id: S1 }), stashGraphQL(w, "FindScene", HISTORY, { id: S1 })]);
    } finally {
      w.ether.viewer = null;
    }
    assert.deepEqual(await history(w, S1), [2, 0, 300, 80], "the plays counted once");
    assert.deepEqual(w.ether.playlistsOf("12")[0]!.entries, ["elsewhere:a", BOOTY, "elsewhere:b", S1], "nothing lost, the StashDB Scene once");
  }));

  it("moves the Local file and the stored Releases to the StashDB Scene", withClock(T0, async () => {
    const w = await install([booty, late]);
    const files = new LocalFileStore(w.h.kv);
    await files.put({ root: ROOT, path: FILE, size: 1_500_000_000, state: "identified", seenAt: Date.now(), sceneId: BOOTY, matchedBy: "fingerprint", matched: { title: "Behind The Booty" } });
    const release = { title: "OnlyBBC 26 12 10 Sisi Rose Behind The Booty XXX 1080p MP4-WRB", infoHash: "a".repeat(40), seeders: 10, indexer: "x", cached: true };
    await new ReleaseStore(w.h).update(BOOTY, () => ({ releases: [release], checkedAt: Date.now() }));
    await rememberVersion(w.h.kv, "12", BOOTY, sourceIdOf(release));
    w.addStashDB();
    await runBackgroundWork(w);
    assert.deepEqual((await files.forScene(S1)).map((r) => r.path), [FILE], "the Local file is the StashDB Scene's");
    assert.equal(item(w, S1)?.fields?.localFile, "yes");
    assert.deepEqual((await new ReleaseStore(w.h).get(S1))?.releases.map((r) => r.infoHash), ["a".repeat(40)]);
    await history(w, S1);
    assert.equal(await chosenVersion(w.h, "12", S1), sourceIdOf(release), "the Viewer's pick of version moves too");
  }));

  it("redirects the old id to the StashDB Scene: a play, a look-up and Play act on it", withClock(T0, async () => {
    const w = await install([booty]);
    const release = { title: "OnlyBBC 26 12 10 Sisi Rose Behind The Booty XXX 1080p MP4-WRB", infoHash: "b".repeat(40), seeders: 10, indexer: "x", cached: true };
    await new ReleaseStore(w.h).update(BOOTY, () => ({ releases: [release], checkedAt: Date.now() }));
    w.addStashDB();
    await runBackgroundWork(w);
    await watch(w, BOOTY);
    const found = (await as(w, "12", () => stashGraphQL(w, "FindScene", HISTORY, { id: BOOTY }))).findScene as { id: string };
    assert.equal(found.id, S1);
    assert.deepEqual(await history(w, S1), [2, 0, 300, 80], "the plays on the old id are the StashDB Scene's");
    const played = (await resolve(w.h, { item: item(w, BOOTY) as KindItemInput })) as { sources?: { infoHash?: string }[] };
    assert.ok((played.sources ?? []).length > 0, "Play of the hidden item plays the StashDB Scene's Releases");
  }));

  // Vela's Play of the hidden item waited for good: the job wrote its record where Play never read it.
  it("prepares the StashDB Scene when Ether's own app plays the hidden item with nothing stored", withClock(T0, async () => {
    const w = await install([booty]);
    w.addStashDB();
    await runBackgroundWork(w);
    const old = item(w, BOOTY) as KindItemInput;
    const waits = async () => "pending" in (await resolve(w.h, { item: old }));
    assert.ok(await waits(), "nothing stored: Play waits for the prepare job");
    await prepare(w.h, { item: old }, Date.now());
    const store = new ReleaseStore(w.h);
    assert.ok(await store.get(S1), "the record is the StashDB Scene's");
    assert.equal(await store.get(BOOTY), null);
    assert.ok(!(await waits()), "Play has its answer");
  }));

  it("keeps the hidden ThePornDB Scene for good; after 30 days a Viewer who never came back has their history moved", withClock(T0, async () => {
    const w = await install([booty]);
    await watch(w, BOOTY, "9");
    w.ether.set("9", BOOTY, { favorite: true });
    w.addStashDB();
    await runBackgroundWork(w);
    assert.equal(await holdsThePornDBScenes(w.h), false, "no ThePornDB Scene is left shown: ThePornDB's sync stops");
    mock.timers.setTime(Date.now() + 31 * DAY);
    await runBackgroundWork(w);
    assert.equal(item(w, BOOTY)?.fields?.localFile, "no", "kept, hidden: Ether's state of it stays");
    assert.equal(w.ether.byViewer.get("9")!.get(BOOTY)?.favorite, true);
    assert.deepEqual(await history(w, S1, "9"), [2, 0, 300, 80]);
  }));

  it("Merges a held Scene ThePornDB's sync fetches again once StashDB holds it", withClock(T0, async () => {
    const w = await install([booty, late]);
    // StashDB holds the Studio, with another Scene, but not this one yet.
    const other = { ...stashBooty(), id: "s9", title: "Another Day", release_date: "2026-12-01" };
    w.db.scenes = [other];
    w.addStashDB();
    await runBackgroundWork(w);
    await watch(w, BOOTY);
    assert.deepEqual(await listed(w), [BOOTY, LATE].sort(), "StashDB holds neither yet");
    // StashDB adds it; ThePornDB changes it, and the hourly sync fetches it again.
    w.db.scenes = [other, stashBooty()];
    const before = { ...booty };
    booty.last_updated = new Date(Date.now()).toISOString();
    try {
      mock.timers.setTime(Date.now() + 2 * 3_600_000);
      // The sync alone only notes it: the Merge is the task's to make.
      for (let i = 0; i < 100 && !(await thePornDBSyncStep(w.h, Date.now())).done; i++) mock.timers.setTime(Date.now() + 5_000);
      assert.ok((await listed(w)).includes(BOOTY));
      assert.equal(await w.h.kv.get("theporndb/merge/log"), null, "the sync writes no Merge");
      // Merged once the next daily check has looked for a look-alike.
      mock.timers.setTime(Date.now() + DAY);
      await runBackgroundWork(w);
    } finally {
      Object.assign(booty, before);
    }
    assert.deepEqual(await history(w, S1), [2, 0, 300, 80]);
    assert.deepEqual(await listed(w), [LATE, S1].sort());
  }));

  it("never shows a Merged Scene again: not when the sync fetches it after the StashDB key is removed", withClock(T0, async () => {
    const w = await install([booty, late]);
    w.addStashDB();
    await runBackgroundWork(w);
    w.removeStashDB();
    const before = { ...booty };
    booty.title = "Behind The Booty (Extended)";
    booty.last_updated = new Date(Date.now()).toISOString();
    late.last_updated = new Date(Date.now()).toISOString();
    try {
      mock.timers.setTime(Date.now() + 2 * 3_600_000);
      await runBackgroundWork(w);
    } finally {
      Object.assign(booty, before);
      late.last_updated = scene(2, "x", "2026-12-14").last_updated;
    }
    assert.equal(item(w, BOOTY)?.fields?.localFile, "no");
    assert.deepEqual(await listed(w), [LATE, S1].sort());
    // Nor when a Viewer's search brings it from ThePornDB again.
    await as(w, "12", () => stashGraphQL(w, "FindScenes", "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count } }", { filter: { q: "Booty", page: 1 } }));
    await runBackgroundWork(w);
    assert.equal(item(w, BOOTY)?.fields?.localFile, "no");
  }));

  it("never shows a Merged Scene again: a file whose pHash ThePornDB gives it is the StashDB Scene's", withClock(T0, async () => {
    const PHASH = "f0e1d2c3b4a59687";
    const w = await install([{ ...booty, hashes: [{ hash: PHASH, type: "PHASH", duration: 1796 }] }]);
    w.tpdb.scenes = [{ ...booty, hashes: [{ hash: PHASH, type: "PHASH", duration: 1796 }] }];
    w.addStashDB();
    await runBackgroundWork(w);
    w.h.fakeFolders.tree[ROOT] = { "clip.mp4": { size: 1_500_000_000, mtime: 1_732_000_000, md5: "9e107d9d372bb6826bd81d3542a419d6", oshash: "a1b2c3d4e5f60718", phash: PHASH, video: { durationSec: 1795, width: 1920, height: 1080 } } };
    for (let i = 0; i < 2000; i++) {
      const step = await localScanStep(w.h, {});
      if (step.done) break;
      mock.timers.setTime(Date.now() + Math.max(1, step.continueInMs ?? 0));
    }
    assert.deepEqual((await new LocalFileStore(w.h.kv).forScene(S1)).map((r) => r.path), ["clip.mp4"]);
    assert.equal(item(w, BOOTY)?.fields?.localFile, "no", "the ThePornDB Scene stays hidden");
  }));

  it("does not Merge a ThePornDB Scene whose title is another's: Part 2 is not Part 1", withClock(T0, async () => {
    const part2 = scene(5, "Pool Party Part 2", "2026-12-12");
    const w = await install([part2]);
    w.db.scenes = [{ ...stashBooty(), id: "s5", title: "Pool Party Part 1", release_date: "2026-12-12" }];
    await watch(w, `tpdb-${part2.id}`);
    w.addStashDB();
    await runBackgroundWork(w);
    assert.ok((await listed(w)).includes(`tpdb-${part2.id}`), "left as it is: shown twice beats Merged wrongly");
    assert.deepEqual(await history(w, `tpdb-${part2.id}`), [2, 0, 300, 80]);
  }));

  it("Merges a Scene whose Studio ThePornDB puts at its network's address, by the name; another title stays", withClock(T0, async () => {
    const network = { ...onlyBBC, url: "https://pervypass.com" };
    const w = await install([{ ...booty, site: network }, { ...late, site: network }]);
    w.tpdb.sites = [network];
    w.addStashDB();
    w.db.scenes.push({ ...stashBooty(), id: "s2", title: "Checked Out", release_date: "2026-12-14" });
    await runBackgroundWork(w);
    const shown = await listed(w);
    assert.ok(shown.includes(S1) && !shown.includes(BOOTY), "Merged");
    assert.ok(shown.includes(LATE), "the same day and Performer at a Studio of that name, with another title: left as it is");
  }));

  it("does not Merge by the Studio's name alone when another StashDB Scene of it that day has the Performer too", withClock(T0, async () => {
    const network = { ...onlyBBC, url: "https://pervypass.com" };
    const w = await install([{ ...booty, site: network }]);
    w.tpdb.sites = [network];
    w.db.scenes.push({ ...stashBooty(), id: "s2", title: "Behind The Booty BTS" });
    w.addStashDB();
    await runBackgroundWork(w);
    assert.ok((await listed(w)).includes(BOOTY));
  }));

  it("does not Merge by the name alone when a second StashDB Studio of that name has a Scene that day with the Performer", withClock(T0, async () => {
    const network = { ...onlyBBC, url: "https://pervypass.com" };
    const w = await install([{ ...booty, site: network }]);
    w.tpdb.sites = [network];
    const namesake = { id: "5b0c2b1e-0000-4000-8000-0000000000cc", name: "Only BBC", parent: null };
    w.db.scenes.push({ ...stashBooty(), id: "s2", title: "Behind The Booty BTS", studio: namesake });
    w.addStashDB();
    await runBackgroundWork(w);
    assert.ok((await listed(w)).includes(BOOTY));
  }));

  it("does not Merge two held ThePornDB Scenes into one StashDB Scene", withClock(T0, async () => {
    const again = { ...scene(6, "Behind The Booty", "2026-12-10"), site: { ...onlyBBC } };
    const w = await install([booty, again]);
    w.addStashDB();
    await runBackgroundWork(w);
    const shown = await listed(w);
    assert.ok(shown.includes(BOOTY) && shown.includes(`tpdb-${again.id}`), "neither is Merged");
  }));

  it("hides nothing without a logged Merge when a write fails on the way, and finishes it after", withClock(T0, async () => {
    const w = await install([booty]);
    await watch(w, BOOTY);
    const put = w.h.kv.put.bind(w.h.kv);
    let fail = true;
    (w.h.kv as { put: unknown }).put = async (key: string, value: string) => {
      if (fail && key === "theporndb/merge/log/0") {
        fail = false;
        throw new Error("storage busy");
      }
      return put(key, value);
    };
    w.addStashDB();
    await runBackgroundWork(w);
    assert.ok((await listed(w)).includes(BOOTY), "not hidden: its Merge was not logged");
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    assert.deepEqual(await listed(w), [S1]);
    assert.deepEqual(await history(w, S1), [2, 0, 300, 80], "moved once");
  }));

  it("a Viewer's history waits, and is moved, when the log could not be read on their request", withClock(T0, async () => {
    const w = await install([booty]);
    await watch(w, BOOTY);
    w.addStashDB();
    await runBackgroundWork(w);
    const get = w.h.kv.get.bind(w.h.kv);
    for (const key of ["theporndb/merge/log/0", "theporndb/merge/log", "theporndb/merge/viewer/12"]) {
      w.h.kv.get = (k: string) => {
        if (k === key) throw new Error("storage busy");
        return get(k);
      };
      assert.deepEqual(await history(w, S1), [0, 0, null, null], `${key}: answered without it`);
    }
    w.h.kv.get = get;
    assert.deepEqual(await history(w, S1), [2, 0, 300, 80], "moved on the next request");
  }));

  it("a damaged log is put together again from its Merges, so a later one reaches a Viewer who moved the first", withClock(T0, async () => {
    const w = await install([booty, late]);
    await watch(w, BOOTY);
    await watch(w, LATE);
    w.addStashDB();
    await runBackgroundWork(w);
    assert.deepEqual(await history(w, S1), [2, 0, 300, 80]);
    await w.h.kv.put("theporndb/merge/log", "{");
    const LATER = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f61";
    await mergeIntoStashDB(w.h, LATE, { ...stashBooty(), id: LATER, title: "Late Checkout", release_date: "2026-12-14" }, Date.now());
    assert.deepEqual(await history(w, LATER), [2, 0, 300, 80]);
  }));

  it("a Merge after a damaged log key is logged at its own number", withClock(T0, async () => {
    const w = await install([booty, late]);
    await watch(w, LATE);
    w.addStashDB();
    await runBackgroundWork(w);
    await w.h.kv.put("theporndb/merge/log/0", "[{");
    await history(w, S1);
    const LATER = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f61";
    await mergeIntoStashDB(w.h, LATE, { ...stashBooty(), id: LATER, title: "Late Checkout", release_date: "2026-12-14" }, Date.now());
    assert.deepEqual(await history(w, LATER), [2, 0, 300, 80]);
  }));

  it("hides the item on the next run when hiding it failed after its Merge was logged", withClock(T0, async () => {
    const w = await install([booty]);
    const upsert = w.h.kinds!.upsert.bind(w.h.kinds);
    let fail = true;
    (w.h.kinds as { upsert: unknown }).upsert = async (kind: string, items: KindItemInput[]) => {
      if (fail && items.some((i) => i.id === BOOTY && i.fields?.localFile === "no")) {
        fail = false;
        throw new Error("Ether busy");
      }
      return upsert(kind, items);
    };
    w.addStashDB();
    await runBackgroundWork(w);
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    assert.deepEqual(await listed(w), [S1]);
  }));

  it("moves many Merges over a Viewer's next requests", withClock(T0, async () => {
    const day = (k: number) => new Date(Date.UTC(2026, 0, 1) + k * DAY).toISOString().slice(0, 10);
    const many = Array.from({ length: 230 }, (_, k) => scene(100 + k, `Day ${k}`, day(k)));
    const w = await install(many);
    w.db.scenes = many.map((t, k) => ({ ...stashBooty(), id: `m${k}`, title: t.title!, release_date: t.date! }));
    const lastOne = `tpdb-${many.at(-1)!.id}`;
    // Looked up today, so the Rolling window keeps them while the Merges run (#67).
    await noteLookedUp(w.h, many.map((t) => `tpdb-${t.id}`));
    await watch(w, lastOne);
    w.addStashDB();
    await runBackgroundWork(w, 5_000);
    assert.equal(await holdsThePornDBScenes(w.h), false);
    assert.deepEqual(await history(w, "m229"), [0, 0, null, null], "a request moves the first hundred");
    await history(w, "m229");
    assert.deepEqual(await history(w, "m229"), [2, 0, 300, 80], "the third request reaches it");
  }));

  it("does not Merge two Scenes with no Performers on either side, whatever their titles", withClock(T0, async () => {
    const compilation = { ...scene(7, "Compilation", "2026-12-11"), performers: [] };
    const w = await install([compilation]);
    w.db.scenes = [{ ...stashBooty(), id: "s7", title: "Compilation", release_date: "2026-12-11", performers: [] }];
    w.addStashDB();
    await runBackgroundWork(w);
    assert.ok((await listed(w)).includes(`tpdb-${compilation.id}`));
  }));

  it("never steps beside ThePornDB's sync: Run now of one while the other steps waits", withClock(T0, async () => {
    const w = await install([booty]);
    w.addStashDB();
    await takeTurn(w.h, "sync", Date.now());
    const step = await thePornDBMergeStep(w.h, Date.now());
    assert.equal(step.done, false);
    assert.match(step.progress, /waiting for ThePornDB's sync/);
    await endTurn(w.h, "sync");
    await takeTurn(w.h, "merge", Date.now());
    const sync = await thePornDBSyncStep(w.h, Date.now());
    assert.equal(sync.done, false);
    assert.match(sync.progress, /waiting for ThePornDB Scenes into StashDB/);
    await endTurn(w.h, "merge");
    await runBackgroundWork(w);
    assert.deepEqual(await listed(w), [S1]);
  }));

  it("reads a Merged id in a request's id lists as the StashDB Scene's", withClock(T0, async () => {
    const w = await install([booty]);
    w.addStashDB();
    await runBackgroundWork(w);
    const vars = await toMergedTwins(w.h, { ids: [BOOTY, LATE], scene_ids: [BOOTY], scene_filter: { id: { value: BOOTY, modifier: "EQUALS" }, OR: { id: { value: [BOOTY], modifier: "INCLUDES" } } } });
    assert.deepEqual(vars, { ids: [S1, LATE], scene_ids: [S1], scene_filter: { id: { value: S1, modifier: "EQUALS" }, OR: { id: { value: [S1], modifier: "INCLUDES" } } } });
  }));

  it("leaves everything as it is without a StashDB key", withClock(T0, async () => {
    const w = await install([booty]);
    await watch(w, BOOTY);
    await runBackgroundWork(w);
    assert.deepEqual(await listed(w), [BOOTY]);
    assert.deepEqual(await history(w, BOOTY), [2, 0, 300, 80]);
  }));
});

describe("a Merge that cannot be made", () => {
  const S2 = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f61";
  const stashLate = (): StashScene => ({ ...stashBooty(), id: S2, title: "Late Checkout", release_date: "2026-12-14" });
  /** Two held Scenes StashDB holds too, the first with a Local file and a Release; Ether, or StashDB, fails on the first one's twin. */
  async function world(how: "refused" | "late" | "StashDB fails" | "not hidden" | "day fails") {
    const w = await install([booty, late]);
    w.db.scenes = [stashBooty(), stashLate()];
    await new LocalFileStore(w.h.kv).put({ root: ROOT, path: FILE, size: 1_500_000_000, state: "identified", seenAt: Date.now(), sceneId: BOOTY, matchedBy: "fingerprint", matched: { title: "Behind The Booty" } });
    await new ReleaseStore(w.h).update(BOOTY, () => ({ releases: [{ title: "OnlyBBC 26 12 10 Sisi Rose Behind The Booty XXX 1080p MP4-WRB", infoHash: "a".repeat(40), seeders: 10, indexer: "x", cached: true }], checkedAt: Date.now() }));
    const fails = { on: true, all: false, down: false };
    const upsert = w.h.kinds!.upsert.bind(w.h.kinds);
    (w.h.kinds as { upsert: unknown }).upsert = async (kind: string, items: KindItemInput[]) => {
      if (fails.all) throw new Error("context deadline exceeded");
      if (fails.on && how === "not hidden" && items.some((i) => i.id === BOOTY && i.fields?.localFile === "no")) throw new Error("context deadline exceeded");
      if (fails.on && (how === "refused" || how === "late") && items.some((i) => i.id === S1)) throw new Error(how === "refused" ? `plugins: kind item "${S1}": hints are larger than 16 KiB` : "context deadline exceeded");
      return upsert(kind, items);
    };
    const { http } = w.h;
    (w.h as unknown as { http: unknown }).http = httpOf(async (r: HostFetchRequest) =>
      fails.down && new URL(r.url).hostname === "stashdb.org" ? { status: 500, headers: {}, body: "" } :
      fails.on && how === "day fails" && new URL(r.url).hostname === "stashdb.org" && /StudioScenesOn/.test(r.body ?? "") && (r.body ?? "").includes("2026-12-10") ? { status: 500, headers: {}, body: "" } :
      fails.on && how === "StashDB fails" && new URL(r.url).hostname === "stashdb.org" && /findScene\b/.test(r.body ?? "") && (r.body ?? "").includes(S1) ? { status: 500, headers: {}, body: "" } : ((await http!.fetch(r)) as never));
    const files = async (id: string) => (await new LocalFileStore(w.h.kv).inLibraryFor(id)).length;
    const releases = async (id: string) => (await new ReleaseStore(w.h).get(id))?.releases.length ?? 0;
    /** Background work's steps of the task, for this many days. */
    const work = async (days: number) => {
      for (const end = Date.now() + days * DAY; Date.now() < end; mock.timers.setTime(Date.now() + 30 * 60_000)) {
        for (let i = 0; i < 200 && (await thePornDBMergeTask.wanted(w.h, Date.now())) !== null; i++) {
          const step = await thePornDBMergeTask.step(w.h, Date.now(), undefined);
          if (step.done || (step.continueInMs ?? 0) >= 60_000) break;
          mock.timers.setTime(Date.now() + (step.continueInMs ?? 0));
        }
      }
    };
    w.addStashDB();
    await thePornDBMergeTask.runNow!(w.h, Date.now());
    return { ...w, fails, files, releases, work, said: () => w.h.logs.filter((l) => l.includes("Left the ThePornDB Scene")).length };
  }

  for (const how of ["refused", "late", "StashDB fails"] as const) {
    it(`never holds the others, keeps its file and Releases, and is made once it can be (${how})`, withClock(T0, async () => {
      const w = await world(how);
      await w.work(0.5);
      const shown = await listed(w);
      assert.ok(shown.includes(S2) && !shown.includes(LATE), "the other is Merged");
      assert.ok(shown.includes(BOOTY), "it stays as it is");
      assert.deepEqual([await w.files(BOOTY), await w.releases(BOOTY), await w.files(S1), await w.releases(S1)], [1, 1, 0, 0]);
      w.fails.on = false;
      await w.work(2);
      assert.deepEqual(await listed(w), [S1, S2].sort());
      assert.deepEqual([await w.files(BOOTY), await w.files(S1), await w.releases(S1)], [0, 1, 1]);
      const { availability, localFile } = item(w, S1)!.fields as Record<string, unknown>;
      assert.deepEqual([availability, localFile], ["yes", "yes"]);
    }));

    it(`is left out after three tries, and said so once in the log (${how})`, withClock(T0, async () => {
      const w = await world(how);
      await w.work(1.5);
      assert.equal(w.said(), 0, "tried again the next day");
      await w.work(12);
      assert.equal(w.said(), 1);
      assert.deepEqual([await w.files(BOOTY), await w.releases(BOOTY)], [1, 1]);
    }));
  }

  it("never holds a run whose twins were found before their titles were kept", withClock(T0, async () => {
    const w = await world("StashDB fails");
    const phase = async () => (JSON.parse((await w.h.kv.get("theporndb/merge/pass"))!) as { phase: string }).phase;
    while ((await phase()) === "propose") {
      const step = await thePornDBMergeTask.step(w.h, Date.now(), undefined);
      mock.timers.setTime(Date.now() + (step.continueInMs ?? 0));
    }
    for (const key of await w.h.kv.list("theporndb/merge/titles/")) await w.h.kv.delete(key);
    await w.work(0.5);
    const shown = await listed(w);
    assert.ok(shown.includes(S2) && shown.includes(BOOTY));
  }));

  it("of a Scene Ether never hides: the run goes on, both Scenes show, and it is hidden once Ether does", withClock(T0, async () => {
    const w = await world("not hidden");
    await w.work(8);
    assert.deepEqual(await listed(w), [BOOTY, S1, S2].sort(), "both of the one, never neither");
    assert.deepEqual([await w.files(S1), await w.releases(S1)], [1, 1]);
    assert.ok(await holdsThePornDBScenes(w.h), "ThePornDB's sync goes on for the one that shows");
    assert.equal(w.h.logs.filter((l) => l.includes("still shows beside it")).length, 1);
    w.fails.on = false;
    await w.work(32);
    assert.deepEqual(await listed(w), [S1, S2].sort());
    assert.equal(await holdsThePornDBScenes(w.h), false);
  }));

  it("whose Studio's day StashDB always fails on: the run and each daily check go on, and it is made once StashDB answers", withClock(T0, async () => {
    const w = await world("day fails");
    await w.work(0.5);
    const shown = await listed(w);
    assert.ok(shown.includes(S2) && shown.includes(BOOTY) && !shown.includes(LATE) && !shown.includes(S1));
    assert.ok(w.h.logs.some((l) => l.includes(BOOTY) && l.includes("StashDB fails")));
    const checkedAt = async () => (JSON.parse((await w.h.kv.get("theporndb/merge/pass"))!) as { checkedAt: number }).checkedAt;
    const before = await checkedAt();
    await w.work(2);
    assert.ok((await checkedAt()) > before, "a daily check came to its end");
    w.fails.on = false;
    await w.work(3);
    assert.deepEqual(await listed(w), [S1, S2].sort());
  }));

  for (const stopped of ["Ether stops answering", "the plugin stops"] as const) {
    it(`${stopped} just as the old Scene is hidden: it is hidden by the next daily check, though another ThePornDB Scene is held`, withClock(T0, async () => {
      const w = await world("refused");
      // StashDB never had this one: the run's last look at the held Scenes ends at it.
      const alone = scene(0, "Zed Third", "2026-12-12");
      await keepThePornDBScenes(w.h, [sceneFromThePornDB(alone)], Date.now());
      w.fails.on = false;
      const upsert = w.h.kinds!.upsert.bind(w.h.kinds);
      const put = w.h.kv.put.bind(w.h.kv);
      let down = 0;
      (w.h.kinds as { upsert: unknown }).upsert = async (kind: string, items: KindItemInput[]) => {
        if (down < 2 && stopped === "Ether stops answering" && items.some((i) => i.id === LATE && i.fields?.localFile === "no")) down = 2;
        if (down === 2 && Date.now() < T0 + 3 * 3_600_000) throw new Error("connection refused");
        return upsert(kind, items);
      };
      (w.h.kv as { put: unknown }).put = async (key: string, value: string) => {
        await put(key, value);
        if (stopped === "the plugin stops" && down === 0 && key.startsWith("theporndb/merge/into/") && value.includes(LATE.slice(5))) {
          down = 1;
          throw new Error("the plugin was stopped");
        }
      };
      await w.work(3);
      assert.ok(down > 0);
      assert.deepEqual(await listed(w), [`tpdb-${alone.id}`, S1, S2].sort());
      assert.equal(await w.h.kv.get("theporndb/merge/unhidden"), null);
    }));
  }

  for (const paired of ["renewed", "over a week old"] as const) {
    it(`is made by the try after 30 days, its Studio's pairing ${paired}`, withClock(T0, async () => {
      const old = { ...booty, date: "2026-10-10" };
      const w = await install([old]);
      (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, stashdbScope: "whole", keepUntouchedDays: 365 }) };
      w.db.scenes = [{ ...stashBooty(), release_date: "2026-10-10" }];
      let tries = 0;
      const upsert = w.h.kinds!.upsert.bind(w.h.kinds);
      (w.h.kinds as { upsert: unknown }).upsert = async (kind: string, items: KindItemInput[]) => {
        if (items.some((i) => i.id === S1)) tries++;
        if (Date.now() < T0 + 10 * DAY && items.some((i) => i.id === S1)) throw new Error(`plugins: kind item "${S1}": hints are larger than 16 KiB`);
        return upsert(kind, items);
      };
      w.addStashDB();
      await thePornDBMergeTask.runNow!(w.h, Date.now());
      for (const end = T0 + 36 * DAY; Date.now() < end; mock.timers.setTime(Date.now() + 1_200_000)) {
        for (let i = 0; i < 200 && (await thePornDBMergeTask.wanted(w.h, Date.now())) !== null; i++) {
          const step = await thePornDBMergeTask.step(w.h, Date.now(), undefined);
          if (step.done) break;
          mock.timers.setTime(Date.now() + Math.max(1_000, step.continueInMs ?? 0));
        }
        if (Date.now() < T0 + 30 * DAY) assert.ok(tries <= 3, "three tries, then none for 30 days");
        // Another Scene of the Studio kept: it is paired anew.
        if (paired === "renewed") await keepThePornDBScenes(w.h, [sceneFromThePornDB(scene(40, "Kept Since", new Date(Date.now() - DAY).toISOString().slice(0, 10)))], Date.now());
      }
      const shown = await listed(w);
      assert.ok(shown.includes(S1) && !shown.includes(BOOTY));
    }));
  }

  it("of 130 Scenes of one Studio StashDB fails on: the others are Merged", withClock(T0, async () => {
    const dawn: TpdbSite = { ...onlyBBC, uuid: tpdbUuid(30248, 1), id: 30248, name: "Dawn Studio", url: "https://dawnstudio.com" };
    const DAWN = "5b0c2b1e-0000-4000-8000-0000000000dd";
    const w = await install([...Array.from({ length: 130 }, (_, i) => ({ ...scene(100 + i, `Dawn ${i}`, i < 65 ? "2026-12-01" : new Date(T0 - (i - 63) * DAY).toISOString().slice(0, 10)), site: dawn })), booty]);
    w.tpdb.sites = [onlyBBC, dawn];
    const { studio } = w.db.details;
    w.db.details.studio = (s) => (s.id === DAWN ? { urls: [{ url: "https://www.dawnstudio.com/" }] } : studio!(s));
    w.db.scenes = [stashBooty(), { ...stashBooty(), id: "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5fde", title: "Elsewhere", release_date: "2020-01-01", studio: { id: DAWN, name: "Dawn Studio", parent: null } }];
    const { http } = w.h;
    (w.h as unknown as { http: unknown }).http = httpOf(async (r: HostFetchRequest) => (/StudioScenesOn/.test(r.body ?? "") && (r.body ?? "").includes(DAWN) ? { status: 500, headers: {}, body: "" } : ((await http!.fetch(r)) as never)));
    w.addStashDB();
    await thePornDBMergeTask.runNow!(w.h, Date.now());
    for (const end = Date.now() + DAY; Date.now() < end; ) {
      if ((await thePornDBMergeTask.wanted(w.h, Date.now())) === null) break;
      const step = await thePornDBMergeTask.step(w.h, Date.now(), undefined);
      mock.timers.setTime(Date.now() + Math.max(1_000, step.continueInMs ?? 0));
    }
    // One of theirs is of its day, but of a Studio StashDB has as another than its own.
    const shown = await listed(w);
    assert.ok(shown.includes(S1) && !shown.includes(BOOTY));
  }));

  it("waits while StashDB is down, and leaves nothing out", withClock(T0, async () => {
    const w = await world("day fails");
    w.fails.on = false;
    w.fails.down = true;
    await w.work(3);
    assert.equal(await w.h.kv.get("theporndb/left-out/merge"), null);
    w.fails.down = false;
    await w.work(0.5);
    assert.deepEqual(await listed(w), [S1, S2].sort());
  }));

  it("waits while Ether writes nothing at all, and is no try", withClock(T0, async () => {
    const w = await world("late");
    w.fails.on = false;
    w.fails.all = true;
    await w.work(5);
    assert.deepEqual(await listed(w), [BOOTY, LATE].sort());
    assert.deepEqual([await w.files(BOOTY), await w.releases(BOOTY), w.said()], [1, 1, 0]);
    w.fails.all = false;
    await w.work(0.5);
    assert.deepEqual(await listed(w), [S1, S2].sort(), "the run itself goes on, no daily check later");
  }));
});

describe("a Merge while a search is scrolled", () => {
  const FIND = "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { scenes { id } } }";
  for (const sort of ["title", "random_5"]) {
    it(`never shows the StashDB twin of a Scene shown before, and shows it in that one's place on its page (${sort})`, withClock(T0, async () => {
      const held = Array.from({ length: 9 }, (_, i) => scene(i + 1, `Booty Call ${i + 1}`, `2026-12-0${i + 1}`));
      const twinOf = (id: string) => `0193a6c2-6a4f-7c11-9e0a-0000000000${id.slice(5, 7)}${String(held.findIndex((s) => `tpdb-${s.id}` === id)).padStart(2, "0")}`.replace(/[^0-9a-f-]/g, "0");
      const w = await install(held);
      const page = async (n: number) => {
        mock.timers.setTime(Date.now() + 3_000);
        return ((await as(w, "12", () => stashGraphQL(w, "FindScenes", FIND, { filter: { q: "booty call", page: n, per_page: 3, sort, direction: "ASC" } }, "12"))).findScenes as { scenes: { id: string }[] }).scenes.map((s) => s.id);
      };
      const merge = async (id: string) => {
        const from = held.find((s) => `tpdb-${s.id}` === id)!;
        assert.ok(await mergeIntoStashDB(w.h, id, { ...stashBooty(), id: twinOf(id), title: from.title, release_date: from.date! }, Date.now()));
      };
      const first = await page(1);
      await merge(first[1]!);
      const second = await page(2);
      await merge(second[0]!);
      await merge(first[2]!);
      assert.deepEqual(await page(2), [twinOf(second[0]!), second[1], second[2]], "asked again");
      const shown = [...first, ...second, ...(await page(3)), ...(await page(4))];
      assert.equal(shown.length, 9);
      assert.equal(new Set(shown).size, 9);
      for (const id of [first[1]!, first[2]!, second[0]!]) assert.ok(!shown.includes(twinOf(id)));
    }));
  }
});

describe("a StashDB twin the Owner's What to import leaves out", () => {
  it("is not Merged into: the ThePornDB Scene stays as it is, with its history", withClock(T0, async () => {
    const w = await install([booty]);
    w.db.scenes = [{ ...stashBooty(), tags: [{ id: "t-out", name: "Left Out", aliases: [] }] }];
    (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, stashdbScope: "whole", excludeTags: ["Left Out"] }) };
    await watch(w, BOOTY);
    w.addStashDB();
    await runBackgroundWork(w);
    const shown = await listed(w);
    assert.ok(shown.includes(BOOTY), "the ThePornDB Scene is shown");
    assert.ok(!shown.includes(S1), "the StashDB Scene is not written");
    assert.deepEqual(await history(w, BOOTY), [2, 0, 300, 80]);
  }));
});

describe("StashDB's key removed and saved again", () => {
  it("Merges what ThePornDB kept meanwhile, though the task never ran while the key was away", withClock(T0, async () => {
    const w = await install([late]);
    w.addStashDB();
    await runBackgroundWork(w);
    // The Catalogue built from StashDB; the key removed, and a Scene StashDB holds kept from ThePornDB meanwhile (a Viewer's search).
    await w.h.kv.put(STATE_KEY, JSON.stringify({ version: 1, scenesSince: new Date(T0).toISOString(), editsSince: null, run: null, lastError: null, lastFinished: T0 }));
    w.removeStashDB();
    assert.equal(await stashDbKeyRemoved(w.h), true, "a task of ThePornDB's sees it gone");
    w.tpdb.scenes.push(booty);
    await keepThePornDBScenes(w.h, [sceneFromThePornDB(booty)], Date.now());
    w.addStashDB();
    mock.timers.setTime(Date.now() + 60_000);
    await runBackgroundWork(w);
    const shown = await listed(w);
    assert.ok(!shown.includes(BOOTY) && shown.includes(S1), "Merged into StashDB's");
  }));
});

describe("both keys: a held ThePornDB Scene StashDB adds later (the daily check)", () => {
  /** Both keys; StashDB holds Only BBC with another Scene, not `held`'s: they are kept from ThePornDB. */
  async function keptWhileStashDBLacksThem(held: TpdbScene[]) {
    const w = await install(held);
    // Looked up today, so the Rolling window keeps an older one while it is checked (#67).
    await noteLookedUp(w.h, held.map((t) => `tpdb-${t.id}`));
    const other = { ...stashBooty(), id: "s9", title: "Another Day", release_date: "2026-12-01" };
    w.db.scenes = [other];
    w.addStashDB();
    await runBackgroundWork(w);
    assert.ok((await listed(w)).includes(`tpdb-${held[0]!.id}`), "StashDB lacks it: kept from ThePornDB");
    return { w, other };
  }
  /** ThePornDB's requests for one Scene since `from`. */
  const scenesFetched = (w: Install, from: number) => w.tpdb.received.slice(from).filter((r) => /\/(scenes|jav|movies)\/[^/?]+/.test(new URL(r.url).pathname));

  it("is Merged by the next day's check, though ThePornDB never changes it, and asks ThePornDB nothing for it", withClock(T0, async () => {
    const { w, other } = await keptWhileStashDBLacksThem([booty, late]);
    await watch(w, BOOTY);
    w.db.scenes = [other, stashBooty()];
    const asked = w.tpdb.received.length;
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    assert.deepEqual(await listed(w), [LATE, S1].sort(), "Merged into StashDB's; the one StashDB lacks stays");
    assert.deepEqual(await history(w, S1), [2, 0, 300, 80]);
    assert.deepEqual(scenesFetched(w, asked), [], "no ThePornDB request for a held Scene");
  }));

  it("is Merged by the daily check at a Studio paired by its name alone, and one with another title is not", withClock(T0, async () => {
    const network = { ...onlyBBC, url: "https://pervypass.com" };
    const { w, other } = await keptWhileStashDBLacksThem([{ ...booty, site: network }, { ...late, site: network }]);
    w.db.scenes = [other, stashBooty(), { ...stashBooty(), id: "s2", title: "Checked Out", release_date: "2026-12-14" }];
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    const shown = await listed(w);
    assert.ok(shown.includes(S1) && !shown.includes(BOOTY));
    assert.ok(shown.includes(LATE));
  }));

  it("is not checked again once released more than 30 days ago", withClock(T0, async () => {
    const old = scene(7, "Old Times", "2026-11-01");
    const { w, other } = await keptWhileStashDBLacksThem([old]);
    w.db.scenes = [other, { ...stashBooty(), id: "s7", title: "Old Times", release_date: "2026-11-01" }];
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    assert.ok((await listed(w)).includes(`tpdb-${old.id}`), "left as it is");
  }));

  it("is not Merged while another StashDB Scene of the Studio that day names Performers: one may be it through a name the Catalogue does not keep", withClock(T0, async () => {
    // ThePornDB knows Sisi Rose as "Sisi" too: the item keeps names of two words or more only.
    const known = { ...booty, performers: [{ ...booty.performers[0]!, parent: { ...sisi, aliases: ["Sisi"] } }] };
    const { w, other } = await keptWhileStashDBLacksThem([known]);
    const sisiOnly = { ...stashBooty(), id: "s8", title: "Pool Day", performers: [{ as: "Sisi", performer: { ...stashBooty().performers[0]!.performer, id: "sp-other", name: "Sisi Jones" } }] };
    w.db.scenes = [other, stashBooty(), sisiOnly];
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    assert.ok((await listed(w)).includes(BOOTY), "two StashDB Scenes may be it: neither");
  }));

  it("Merges neither of two held Scenes StashDB's one Scene is the twin of", withClock(T0, async () => {
    const again = scene(6, "Behind The Booty", "2026-12-10");
    const { w, other } = await keptWhileStashDBLacksThem([booty, again]);
    w.db.scenes = [other, stashBooty()];
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    const shown = await listed(w);
    assert.ok(shown.includes(BOOTY) && shown.includes(`tpdb-${again.id}`), "two for one: neither");
  }));

  it("Merges neither of two held Scenes ThePornDB's sync notes for StashDB's one Scene", withClock(T0, async () => {
    const again = scene(6, "Behind The Booty", "2026-12-10");
    const { w, other } = await keptWhileStashDBLacksThem([booty, again]);
    w.db.scenes = [other, stashBooty()];
    const before = [{ ...booty }, { ...again }];
    const changed = new Date(Date.now()).toISOString();
    for (const s of w.tpdb.scenes) s.last_updated = changed;
    try {
      mock.timers.setTime(Date.now() + 2 * 3_600_000);
      await runBackgroundWork(w);
    } finally {
      Object.assign(booty, before[0]);
    }
    const shown = await listed(w);
    assert.ok(shown.includes(BOOTY) && shown.includes(`tpdb-${again.id}`), "two for one: neither");
  }));

  it("waits while the Studio's pairing is older than a week: it is not paired again without its address", withClock(T0, async () => {
    const { w, other } = await keptWhileStashDBLacksThem([booty]);
    w.db.scenes = [other, stashBooty()];
    mock.timers.setTime(Date.now() + 8 * DAY);
    // A held Scene released within 30 days of then.
    await runBackgroundWork(w);
    assert.ok((await listed(w)).includes(BOOTY), "not Merged on a stale pairing");
  }));

  it("does not Merge into a sister Studio's Scene of that day", withClock(T0, async () => {
    const { w, other } = await keptWhileStashDBLacksThem([booty]);
    w.db.scenes = [other, { ...stashBooty(), studio: { id: "sister-studio", name: "Only BBC Extra", parent: { id: BBC, name: "Only BBC" } } }];
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    assert.ok((await listed(w)).includes(BOOTY), "another Studio's Scene is not it");
  }));

  it("does not Merge into the same title a day before or after", withClock(T0, async () => {
    const { w, other } = await keptWhileStashDBLacksThem([booty]);
    w.db.scenes = [other, { ...stashBooty(), id: "s-before", release_date: "2026-12-09" }, { ...stashBooty(), id: "s-after", release_date: "2026-12-11" }];
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    assert.ok((await listed(w)).includes(BOOTY), "another day's Scene is not it");
  }));

  it("leaves a Scene already Merged as it is: its history moves once", withClock(T0, async () => {
    const w = await install([booty]);
    await watch(w, BOOTY);
    w.addStashDB();
    await runBackgroundWork(w);
    assert.deepEqual(await listed(w), [S1]);
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    assert.deepEqual(await listed(w), [S1]);
    assert.deepEqual(await history(w, S1), [2, 0, 300, 80], "moved once");
  }));

  /** ThePornDB changes `changed`, and its hourly sync alone runs: it notes each with a strict twin. */
  async function syncNotes(w: Install, changed: TpdbScene[]) {
    const before = changed.map((s) => ({ ...s }));
    for (const s of changed) s.last_updated = new Date(Date.now()).toISOString();
    try {
      mock.timers.setTime(Date.now() + 2 * 3_600_000);
      for (let i = 0; i < 100 && !(await thePornDBSyncStep(w.h, Date.now())).done; i++) mock.timers.setTime(Date.now() + 5_000);
    } finally {
      changed.forEach((s, i) => Object.assign(s, before[i]));
    }
  }

  it("does not Merge on a note StashDB has since made unsure: a second StashDB Scene added while its key was away", withClock(T0, async () => {
    const { w, other } = await keptWhileStashDBLacksThem([booty]);
    w.db.scenes = [other, stashBooty()];
    await syncNotes(w, [booty]);
    // The Catalogue built from StashDB, so a task of ThePornDB's notes the key gone.
    await w.h.kv.put(STATE_KEY, JSON.stringify({ version: 1, scenesSince: new Date(T0).toISOString(), editsSince: null, run: null, lastError: null, lastFinished: T0 }));
    w.removeStashDB();
    assert.equal(await stashDbKeyRemoved(w.h), true, "a task of ThePornDB's sees it gone");
    // StashDB adds another of that Studio and day with Sisi Rose: the Scene is no longer surely S1.
    w.db.scenes = [other, stashBooty(), { ...stashBooty(), id: "s-bts", title: "Behind The Booty: BTS" }];
    w.addStashDB();
    mock.timers.setTime(Date.now() + 60_000);
    await runBackgroundWork(w);
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    // The index lists the two once (`index/twins.ts`): of the same title StashDB has one.
    assert.equal(isHiddenFromLists(item(w, BOOTY)!), false, "a note is a hint: not Merged");
  }));

  it("does not Merge on a note StashDB has since made unsure, though the task never saw the key gone", withClock(T0, async () => {
    const { w, other } = await keptWhileStashDBLacksThem([booty]);
    w.db.scenes = [other, stashBooty()];
    await syncNotes(w, [booty]);
    w.db.scenes = [other, stashBooty(), { ...stashBooty(), id: "s-bts", title: "Behind The Booty: BTS" }];
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    assert.ok((await listed(w)).includes(BOOTY), "a note is a hint: not Merged");
  }));

  it("does not Merge a Scene the sync notes while a held look-alike has the same twin", withClock(T0, async () => {
    const again = scene(6, "Behind The Booty", "2026-12-10");
    const { w, other } = await keptWhileStashDBLacksThem([booty, again]);
    w.db.scenes = [other, stashBooty()];
    // Only one of them changes on ThePornDB.
    await syncNotes(w, [booty]);
    await runBackgroundWork(w);
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    const shown = await listed(w);
    assert.ok(shown.includes(BOOTY) && shown.includes(`tpdb-${again.id}`), "two for one: neither");
  }));

  it("does not Merge a Scene the sync notes while a held look-alike older than 30 days has the same twin", withClock(T0, async () => {
    const old = scene(8, "Old Times", "2026-11-01");
    const oldAgain = scene(9, "Old Times", "2026-11-01");
    const { w, other } = await keptWhileStashDBLacksThem([old, oldAgain]);
    w.db.scenes = [other, { ...stashBooty(), id: "s7", title: "Old Times", release_date: "2026-11-01" }];
    await syncNotes(w, [old]);
    await runBackgroundWork(w);
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    const shown = await listed(w);
    assert.ok(shown.includes(`tpdb-${old.id}`) && shown.includes(`tpdb-${oldAgain.id}`), "two for one: neither");
  }));

  for (const [what, added] of [
    ["one with another Performer", () => [{ ...stashBooty(), id: "s-other", performers: [{ as: null, performer: { ...stashBooty().performers[0]!.performer, id: "sp-x", name: "Wholly Different" } }] }]],
    ["two that Match", () => [stashBooty(), { ...stashBooty(), id: "s-two" }]],
  ] as const) {
    it(`does not Merge by Run now what a daily check only proposed: ${what}`, withClock(T0, async () => {
      const { w, other } = await keptWhileStashDBLacksThem([booty]);
      w.db.scenes = [other, ...added()];
      mock.timers.setTime(Date.now() + DAY);
      await runBackgroundWork(w);
      assert.ok((await listed(w)).includes(BOOTY), "the daily check leaves it");
      assert.equal(await thePornDBMergeTask.runNow!(w.h, Date.now()), true);
      await runBackgroundWork(w);
      assert.ok((await listed(w)).includes(BOOTY), "and so does the run");
    }));
  }

  it("does not Merge a second ThePornDB Scene into the same twin when the run starts again", withClock(T0, async () => {
    const { w, other } = await keptWhileStashDBLacksThem([booty]);
    w.db.scenes = [other, stashBooty()];
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    assert.ok(!(await listed(w)).includes(BOOTY), "Merged");
    // ThePornDB lists it again under another id, held before StashDB is asked.
    const again = scene(6, "Behind The Booty", "2026-12-10");
    w.tpdb.scenes.push(again);
    w.removeStashDB();
    await keepThePornDBScenes(w.h, [sceneFromThePornDB(again)], Date.now());
    w.addStashDB();
    assert.equal(await thePornDBMergeTask.runNow!(w.h, Date.now()), true);
    await runBackgroundWork(w);
    assert.ok((await listed(w)).includes(`tpdb-${again.id}`), "two for one: the second stays");
  }));

  it("Merges a Scene the sync notes after the next daily check, a day later at most", withClock(T0, async () => {
    const { w, other } = await keptWhileStashDBLacksThem([booty]);
    w.db.scenes = [other, stashBooty()];
    await syncNotes(w, [booty]);
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    assert.ok(!(await listed(w)).includes(BOOTY), "Merged");
  }));
});
