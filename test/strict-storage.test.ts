// A failed storage, settings or key read never counts as "nothing there" (#165): what is kept for
// good is not written over, a task stops and is tried again, and a Viewer's request still answers.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { listedForViewer, readFilters } from "../src/catalogue/filters.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { catalogueStep, catalogueWanted } from "../src/catalogue/job.ts";
import { splitUpcoming, UPCOMING_KEY } from "../src/catalogue/upcoming.ts";
import type { Host, KvService } from "../src/host.ts";
import { providerOn } from "../src/hints/providers.ts";
import { addPendingMerge } from "../src/local/fold-merges.ts";
import { foldLocalScene } from "../src/local/fold.ts";
import { openAsks } from "../src/lookups/lookups.ts";
import { feedStep, runFeedNow } from "../src/playback/feed.ts";
import { queuePackRecheck, readPackQueue } from "../src/playback/prepared.ts";
import { recheckStep, runRecheckNow } from "../src/playback/recheck.ts";
import { handle } from "../src/plugin.ts";
import { onSceneItIsNow } from "../src/playback/now-of.ts";
import { notePlayedInEther, pagesSweptByAll } from "../src/scope/ether-touches.ts";
import { removalTask } from "../src/scope/removal.ts";
import { noteLookedUp } from "../src/scope/seen.ts";
import { toMergedTwins } from "../src/stash/graphql.ts";
import { ViewerState } from "../src/stash/viewer-state.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET, readApiKey } from "../src/stashdb/key.ts";
import { wantStashDbHistory } from "../src/stashdb/history.ts";
import { statusPage } from "../src/status/page.ts";
import { FakeStashDB, iso } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { STASH_GRAPHQL, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import { wantHistory } from "../src/theporndb/history.ts";
import { learnPlatforms } from "../src/theporndb/keep.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { KEY_GONE_KEY, stashDbKeyRemoved } from "../src/theporndb/key-removed.ts";
import { mergedThePornDBHidden, thePornDBMergeStep } from "../src/theporndb/merge.ts";
import { mergedInto, noteMergedInto } from "../src/theporndb/merged.ts";
import { rememberThePornDBNames, thePornDBNames } from "../src/theporndb/names.ts";
import { writePair } from "../src/theporndb/performer-pair-store.ts";
import { noteStudioTwin } from "../src/theporndb/stashdb-lists.ts";
import { STUDIO_PAIR_PREFIX, stashDbStudiosOf } from "../src/theporndb/studio-pairs.ts";
import { thePornDBSyncStep } from "../src/theporndb/sync.ts";
import { thePornDBAlone, thePornDBWideningTask, WINDOW_KEY } from "../src/theporndb/widening.ts";

const T0 = Date.parse("2026-12-19T10:00:00Z");
const TPDB = (n: number) => `tpdb-aa000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const STASH = (n: number) => `5b0c2b1e-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Every read of a key `match` names fails until the answer is called. */
function failing(kv: KvService, match: (key: string) => boolean): () => void {
  const get = kv.get;
  kv.get = (key: string) => {
    if (match(key)) throw new Error("plugins: storage busy");
    return get.call(kv, key);
  };
  return () => void (kv.get = get);
}

const settingsOf = (h: MemoryHost, get: () => Record<string, unknown>) => ((h as unknown as { settings: unknown }).settings = { get });
const busy = (): never => { throw new Error("database is locked"); };

/** Every key's value now, but those a test does not look at. */
const stored = async (kv: KvService, prefix: string) => Object.fromEntries(await Promise.all((await kv.list(prefix)).map(async (k) => [k, await kv.get(k)] as const)));

describe("a change after a failed read writes nothing, whatever the record", () => {
  const records: [string, string, (h: MemoryHost, n: number) => unknown][] = [
    ["a Merge's redirect", "theporndb/merge/into/", (h, n) => noteMergedInto(h, TPDB(n), STASH(n))],
    ["a play in Ether's apps", "scope/played/", (h, n) => notePlayedInEther(h.kv, Array.from({ length: 40 }, (_, k) => STASH(n * 100 + k)))],
    ["a lookup record", "scope/seen/", (h, n) => noteLookedUp(h, Array.from({ length: 600 }, (_, k) => STASH(n * 1000 + k)), T0)],
    ["a Performer's pairing", "theporndb/pair/", (h, n) => writePair(h.kv, TPDB(1), { id: STASH(n), name: "A", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null }, n)],
    ["a StashDB Studio's twin", "theporndb/pair/stashdb-studio/", (h, n) => noteStudioTwin(h.kv, STASH(1), TPDB(n))],
    ["a ThePornDB name", "theporndb/names/", (h, n) => rememberThePornDBNames(h, [["studio", TPDB(n), `Studio ${n}`]])],
    ["a ThePornDB history wanted", "theporndb/history/", (h, n) => wantHistory(h, { kind: "studio", id: TPDB(1) }, `reason ${n}`, n)],
    ["a StashDB history wanted", "stashdb/history/", (h, n) => wantStashDbHistory(h, { kind: "studio", id: STASH(1) }, `reason ${n}`, n)],
    ["a fold still to merge", "local/", (h, n) => addPendingMerge(h.kv, { from: `local-${n}`, to: STASH(n), at: n })],
    ["a Viewer's Watch history", "watch/", (h, n) => new ViewerState(h.kv, "12").update(STASH(1), (w) => ({ ...w, plays: (w.plays ?? 0) + n }))],
    ["a clip platform", "theporndb/platforms", (h, n) => learnPlatforms(h, [{ ...FakeStashDB.scene(n, T0), studio: { id: `s${n}`, name: `Clips: Creator ${n}`, parent: { id: "p", name: "Clips" } } } as StashScene])],
  ];
  for (const [what, prefix, note] of records) {
    it(what, async () => {
      const h = new MemoryHost();
      h.secrets.set(THEPORNDB_KEY_SECRET, "token");
      await note(h, 1);
      const before = await stored(h.kv, prefix);
      assert.notDeepEqual(before, {}, "something is kept");
      const mend = failing(h.kv, (k) => k.startsWith(prefix));
      await Promise.resolve().then(() => note(h, 2)).catch(() => undefined);
      mend();
      const after = await stored(h.kv, prefix);
      for (const [key, value] of Object.entries(before)) assert.equal(after[key], value, key);
      await note(h, 2);
      assert.notDeepEqual(await stored(h.kv, prefix), before, "done when it is tried again");
    });
  }

  it("a kept-back Scene: the write step stops", async () => {
    const { kv } = new MemoryHost();
    const kept = { ...FakeStashDB.scene(1, T0), id: STASH(1), release_date: "2027-03-01" };
    const rule = { today: "2026-12-19", showAll: false, releaseDue: false, leftKept: [] };
    await (await splitUpcoming(kv, [kept], [], new Set(), rule)).store([]);
    const before = await kv.get(UPCOMING_KEY);
    const mend = failing(kv, (k) => k === UPCOMING_KEY);
    await assert.rejects(splitUpcoming(kv, [{ ...kept, id: STASH(2) }], [], new Set(), rule), /busy/);
    mend();
    assert.equal(await kv.get(UPCOMING_KEY), before);
  });

  it("a Studio's pairing: used for this keep, and the key's others stay", async () => {
    const h = new MemoryHost();
    const studios = [{ id: TPDB(1), name: "Harbour", url: "https://harbour.example" }];
    const stashdb = { studiosLike: async () => [[{ id: STASH(1), name: "Harbour", urls: [{ url: "https://harbour.example" }] }]] } as never;
    await stashDbStudiosOf(h, stashdb, studios, T0);
    const [key] = await h.kv.list(STUDIO_PAIR_PREFIX);
    const others = JSON.stringify({ other: { ids: ["x"], nameOnly: false, at: T0 } });
    await h.kv.put(key!, others);
    let reads = 0;
    const get = h.kv.get;
    // The first read (is it paired?) answers; the one before the write fails.
    h.kv.get = (k: string) => (k === key && ++reads > 1 ? busy() : get.call(h.kv, k));
    const { pairings } = await stashDbStudiosOf(h, stashdb, studios, T0);
    h.kv.get = get;
    assert.deepEqual(pairings.get(TPDB(1))?.ids, [STASH(1)]);
    assert.equal(await h.kv.get(key!), others);
  });
});

describe("damaged records stop no task for ever", () => {
  it("a Viewer's sweep record that is garbled holds back no page of the due list", async () => {
    const { kv } = new MemoryHost();
    await kv.put("scope/ether/12", "{");
    await kv.put("scope/ether/13", JSON.stringify({ day: 100, starred: [], listed: [], touched: [], due: { gen: "g", pages: 1, of: 2 } }));
    assert.equal(await pagesSweptByAll(kv, { v: 2, gen: "g", day: 99, lasts: ["a", "b"] }, 100), 1);
  });

  it("garbled redirects read as none, and the next Merge keeps a copy of them", async () => {
    const h = new MemoryHost();
    const { kv } = h;
    await kv.put("theporndb/merge/into/aa", "[1");
    assert.equal((await mergedInto(kv, [TPDB(1)])).size, 0);
    await noteMergedInto(h, TPDB(2), STASH(2));
    assert.deepEqual([...(await mergedInto(kv, [TPDB(2)]))], [[TPDB(2), STASH(2)]]);
    assert.equal(await kv.get("damaged/theporndb/merge/into/aa"), "[1");
  });
});

describe("damaged records are copied before they are written again", () => {
  it("a lookup record", async () => {
    const h = new MemoryHost();
    await noteLookedUp(h, [TPDB(1)], T0);
    const [key] = await h.kv.list("scope/seen/");
    await h.kv.put(key!, "{broken");
    await noteLookedUp(h, [TPDB(1)], T0);
    assert.equal(await h.kv.get(`damaged/${key}`), "{broken");
    assert.notEqual(await h.kv.get(key!), "{broken");
  });

  it("a Merge log key that expires", withClock(T0, async () => {
    const w = thePornDBInstall();
    await w.h.kv.put("theporndb/merge/log", JSON.stringify({ v: 1, next: 201, newest: { 0: T0 - 31 * 86_400_000, 1: T0 } }));
    await w.h.kv.put("theporndb/merge/log/0", "[{");
    await thePornDBMergeStep(w.h, Date.now());
    assert.equal(await w.h.kv.get("theporndb/merge/log/0"), null);
    assert.equal(await w.h.kv.get("damaged/theporndb/merge/log/0"), "[{");
  }));

  it("the Merge log itself, never begun again below the Merges that expired", async () => {
    const { kv } = new MemoryHost();
    await kv.put("theporndb/merge/first", "200");
    await kv.put("theporndb/merge/log", "{");
    assert.deepEqual(await mergedThePornDBHidden(kv), ["tpdb-merged:200"]);
  });
});

describe("a position moves on only past what was read", () => {
  it("New releases' and Recheck's places are not begun again", withClock(T0, async () => {
    const w = thePornDBInstall();
    for (const [key, state, run] of [
      ["feed/state", { v: 1, seen: ["a"], queue: [], polledAt: T0 }, [() => runFeedNow(w.h), () => feedStep(w.h, T0)]],
      ["recheck/state", { v: 1, since: 1, next: 9, freshSeen: 5, unmark: [STASH(1)], lastAt: 1, cycle: {} }, [() => runRecheckNow(w.h, T0), () => recheckStep(w.h, T0)]],
    ] as const) {
      await w.h.kv.put(key, JSON.stringify(state));
      for (const go of run) {
        const mend = failing(w.h.kv, (k) => k === key);
        await assert.rejects(async () => go(), /busy/, key);
        mend();
        assert.deepEqual(JSON.parse((await w.h.kv.get(key))!), state);
      }
    }
  }));

  it("Packs' Scenes queued for Recheck are numbered past what it has read, though the queue was lost", async () => {
    const h = new MemoryHost();
    await h.kv.put("recheck/state", JSON.stringify({ v: 1, packSeen: 500 }));
    await queuePackRecheck(h, [STASH(1)]);
    assert.deepEqual((await readPackQueue(h)).entries, [{ id: STASH(1), n: 501 }]);
    const mend = failing(h.kv, (k) => k === "recheck/packs");
    await assert.rejects(queuePackRecheck(h, [STASH(2)]), /busy/);
    mend();
    assert.equal((await readPackQueue(h)).entries.length, 1);
  });

  it("a fold is listed beside the earlier ones, or not at all", async () => {
    const h = new MemoryHost();
    const list = JSON.stringify({ count: 1, folds: [{ from: "a", fromTitle: "A", to: STASH(9), toTitle: "Z", at: 1 }] });
    await h.kv.put("local/folds", list);
    let reads = 0;
    const get = h.kv.get;
    h.kv.get = (k: string) => (k === "local/folds" && ++reads > 1 ? busy() : get.call(h.kv, k));
    await foldLocalScene(h, "local-1", { ...FakeStashDB.scene(1, T0), id: STASH(1) } as StashScene, await readFilters(h), T0);
    h.kv.get = get;
    const after = JSON.parse((await h.kv.get("local/folds"))!) as { count: number; folds: { from: string }[] };
    assert.ok(after.folds.some((f) => f.from === "a"), "the earlier fold is still listed");
  });

  it("ThePornDB's sync does not begin again at nothing", withClock(T0, async () => {
    const w = thePornDBInstall();
    await w.h.kv.put("theporndb/held", "1");
    const state = JSON.stringify({ v: 1, syncedFrom: T0 - 3_600_000, lastFinished: T0 - 3_600_000 });
    await w.h.kv.put("theporndb/sync", state);
    const mend = failing(w.h.kv, (k) => k === "theporndb/sync");
    await Promise.resolve().then(() => thePornDBSyncStep(w.h, Date.now())).catch(() => undefined);
    mend();
    assert.equal(await w.h.kv.get("theporndb/sync"), state);
  }));

  it("ThePornDB's days walked are not walked again", withClock(T0, async () => {
    const w = thePornDBInstall();
    settingsOf(w.h, () => ({ theporndbRecentDays: 3 }));
    const state = JSON.stringify({ v: 1, walked: ["2026-12-18", "2026-12-17"], kept: 7 });
    await w.h.kv.put(WINDOW_KEY, state);
    const mend = failing(w.h.kv, (k) => k === WINDOW_KEY);
    const step = await thePornDBWideningTask.step(w.h, Date.now(), undefined);
    mend();
    assert.equal(step.failed, true);
    assert.equal(await w.h.kv.get(WINDOW_KEY), state);
  }));

  it("an ask of Background work is not forgotten", async () => {
    const h = new MemoryHost();
    const key = `lookups/ask/stashdb/studio/${STASH(1)}`;
    await h.kv.put(key, JSON.stringify({ v: 1, ask: { kind: "studio", id: STASH(1) }, askedAt: T0 }));
    const mend = failing(h.kv, (k) => k === key);
    await openAsks(h, { source: "stashdb" } as never, T0);
    mend();
    assert.notEqual(await h.kv.get(key), null);
  });

  it("the removal's pass is not dropped while the settings cannot be read", withClock(T0, async () => {
    const h = new MemoryHost();
    settingsOf(h, () => ({ stashdbScope: "recent", recentDays: 30 }));
    assert.equal(await removalTask.runNow(h, T0), true);
    const pass = await h.kv.get("scope/state");
    settingsOf(h, busy);
    const step = await removalTask.step(h, T0, undefined);
    assert.equal(step.failed, true);
    assert.equal(await h.kv.get("scope/state"), pass);
  }));
});

describe("settings and keys that cannot be read", () => {
  const recentInstall = async () => {
    const db = new FakeStashDB();
    db.scenes = [{ ...FakeStashDB.scene(1, T0), id: STASH(1), release_date: "2026-12-10", tags: [{ id: "t", name: "Left Out" }] } as StashScene];
    const h = new MemoryHost({ sources: {} });
    h.secrets.set(API_KEY_SECRET, "key");
    settingsOf(h, () => ({ hintProviders: false, stashdbScope: "recent", recentDays: 30, excludeTags: ["Left Out"] }));
    return { h, db };
  };

  it("stop the StashDB sync: nothing left out is imported, and it is tried again", withClock(T0, async () => {
    const { h, db } = await recentInstall();
    const saved = (h as unknown as { settings: { get: () => Record<string, unknown> } }).settings.get;
    settingsOf(h, busy);
    await assert.rejects(catalogueWanted(h, T0), /settings/);
    for (let i = 0; i < 5; i++) await catalogueStep(h, { stashdb: db, now: () => iso(Date.now()) }).catch(() => undefined);
    assert.deepEqual(h.storedItems(KIND), []);
    settingsOf(h, saved);
    for (let i = 0; i < 50 && !(await catalogueStep(h, { stashdb: db, now: () => iso(Date.now()) })).done; i++) mock.timers.setTime(Date.now() + 1000);
    assert.deepEqual(h.storedItems(KIND), [], "the Tag is still left out");
  }));

  it("a key is none only when Ether says it is not saved", async () => {
    const h = new MemoryHost();
    assert.equal(await readApiKey(h), null, "never saved");
    h.secrets.set(API_KEY_SECRET, " key ");
    assert.equal(await readApiKey(h), "key");
    // Ether's own words, as `secretFromSettings` wraps them.
    const throwing = (message: string) => ({ secret: { get: () => { throw new Error(message); } } }) as unknown as Host;
    assert.equal(await readApiKey(throwing("unavailable: secret stashdbApiKey is not saved")), null);
    await assert.rejects(readApiKey(throwing("database is locked")), /could not read the saved key \(database is locked\)/);
  });

  it("an unreadable StashDB key is not a removed one", async () => {
    const { h } = await recentInstall();
    await h.kv.put("catalogue/state", JSON.stringify({ version: 1, scenesSince: "2026-12-18T00:00:00Z", editsSince: null, run: null, lastError: null, lastFinished: "2026-12-18T00:00:00Z" }));
    (h as unknown as { secret: unknown }).secret = { get: busy };
    await assert.rejects(stashDbKeyRemoved(h));
    assert.equal(await h.kv.get(KEY_GONE_KEY), null, "no Merge run starts again for it");
  });

  it("a StashDB key removed is not taken for one never saved while storage fails", async () => {
    const { h } = await recentInstall();
    h.secrets.delete(API_KEY_SECRET);
    await h.kv.put("catalogue/state", JSON.stringify({ version: 1, scenesSince: "2026-12-18T00:00:00Z", run: null }));
    const mend = failing(h.kv, (k) => k === "catalogue/state");
    await assert.rejects(stashDbKeyRemoved(h), /busy/);
    await assert.rejects(thePornDBAlone(h), /busy/);
    mend();
    assert.equal(await stashDbKeyRemoved(h), true);
  });

  it("the Owner reads why, in health and under Needs attention, when they stay unreadable", withClock(T0, async () => {
    const { h } = await recentInstall();
    (h as unknown as { secret: unknown }).secret = { get: () => { throw new Error("cipher: message authentication failed"); } };
    const said = async () => [JSON.stringify((await handle({ method: "GET", path: "/ether/health" }, h)).body), JSON.stringify(await statusPage(h, T0))];
    for (const text of await said()) {
      assert.match(text, /could not read the saved StashDB API key \(cipher: message authentication failed\)/);
    }
    settingsOf(h, busy);
    assert.match((await said())[1]!, /could not read the plugin's settings \(database is locked\)/);
  }));

  it("Test says the key could not be read, never to add one, and health does not ask for one", async () => {
    const { h } = await recentInstall();
    (h as unknown as { secret: unknown }).secret = { get: busy };
    const answer = (await handle({ method: "POST", path: "/ether/test" }, h)).body as unknown as { ok: boolean; message: string };
    assert.equal(answer.ok, false);
    assert.match(answer.message, /could not read the saved key/);
    assert.doesNotMatch(JSON.stringify((await handle({ method: "GET", path: "/ether/health" }, h)).body), /[Aa]dd |Save a|Connect a/);
  });

  it("ask no Hint provider", async () => {
    const h = new MemoryHost();
    settingsOf(h, busy);
    assert.equal(await providerOn(h, "tpb"), false);
  });
});

describe("a Viewer's request still answers", () => {
  it("goes by the settings read last, or shows everyone when there are none", async () => {
    const h = new MemoryHost();
    settingsOf(h, busy);
    assert.deepEqual(await listedForViewer(h), []);
    settingsOf(h, () => ({ listGenders: ["FEMALE"] }));
    await readFilters(h);
    settingsOf(h, busy);
    assert.deepEqual(await listedForViewer(h), ["FEMALE"]);
  });

  it("stars a ThePornDB Studio while the redirects cannot be read: only Scenes are Merged", withClock(T0, async () => {
    const w = thePornDBInstall();
    failing(w.h.kv, (k) => k.startsWith("theporndb/merge/into/"));
    await stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean) { studioUpdate(input: { id: $id, favorite: $favorite }) { id } }", { id: TPDB(1), favorite: true });
    assert.deepEqual((await new ViewerState(w.h.kv, "12").favourites()).studio, [TPDB(1)]);
  }));

  const ADD = "mutation SceneAddPlay($id: ID!) { sceneAddPlay(id: $id) { count } }";

  it("lists, looks and plays go by the id given while the redirects cannot be read; a change is refused, not lost", withClock(T0, async () => {
    const w = thePornDBInstall();
    await noteMergedInto(w.h, TPDB(1), STASH(1));
    assert.deepEqual(await toMergedTwins(w.h, { id: TPDB(1) }), { id: STASH(1) });
    const mend = failing(w.h.kv, (k) => k.startsWith("theporndb/merge/into/"));
    const found = await stashGraphQL(w, "FindScene", "query FindScene($id: ID) { findScene(id: $id) { id } }", { id: TPDB(1) });
    assert.equal(found.findScene, null);
    const request = { item: { id: TPDB(1) } } as never;
    assert.equal(await onSceneItIsNow(w.h, request), request);
    const reply = await handle({ method: "POST", path: STASH_GRAPHQL, headers: { "X-Ether-Viewer": "12" }, body: JSON.stringify({ operationName: "SceneAddPlay", query: ADD, variables: { id: TPDB(1) } }) }, w.h);
    assert.match(JSON.stringify(reply.body), /Nothing was saved/);
    mend();
    assert.deepEqual(await w.h.kv.list("watch/"), []);
    await stashGraphQL(w, "SceneAddPlay", ADD, { id: TPDB(1) });
    assert.equal((await new ViewerState(w.h.kv, "12").records([STASH(1)]))[STASH(1)]?.plays, 1);
  }));

  it("lists Scenes and stars a Studio while neither settings nor keys can be read", withClock(T0, async () => {
    const w = thePornDBInstall();
    settingsOf(w.h, busy);
    (w.h as unknown as { secret: unknown }).secret = { get: busy };
    await stashGraphQL(w, "FindScenes", "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count } }", { filter: { per_page: 5 } });
    await stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean) { studioUpdate(input: { id: $id, favorite: $favorite }) { id } }", { id: STASH(1), favorite: true });
    assert.deepEqual((await new ViewerState(w.h.kv, "12").favourites()).studio, [STASH(1)]);
  }));

  it("answers a Studio's name it can read, and none it cannot", async () => {
    const h = new MemoryHost();
    await rememberThePornDBNames(h, [["studio", TPDB(1), "Harbour"]]);
    failing(h.kv, (k) => k.startsWith("theporndb/names/"));
    assert.equal((await thePornDBNames(h, "studio", [TPDB(1)])).size, 0);
  });
});
