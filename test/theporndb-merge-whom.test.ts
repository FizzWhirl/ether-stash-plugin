// The Merge run asks ThePornDB only about the held Scenes a StashDB Scene may match (#168), and
// Merges what it would Merge if it asked about every one: over a generated Catalogue of near-misses
// (`src/testing/held-catalogue.ts`), the Merges are those the strict rule makes of every Scene as
// ThePornDB has it now. A Merge cannot be undone, so each kind a shortcut could get wrong is named too.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB } from "../src/testing/fake-theporndb.ts";
import { heldCatalogue, type HeldCatalogue } from "../src/testing/held-catalogue.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { withClock } from "../src/testing/theporndb-install.ts";
import { ThePornDBError } from "../src/theporndb/client.ts";
import { stashDbHolds, strictTwin } from "../src/theporndb/gap-fill.ts";
import { keepThePornDBScenes } from "../src/theporndb/keep.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { thePornDBMergeStep, thePornDBMergeTask } from "../src/theporndb/merge.ts";
import { sceneFromThePornDB } from "../src/theporndb/source.ts";
import { thePornDBSyncStep } from "../src/theporndb/sync.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;

/**
 * An install that kept `c.held` from ThePornDB alone; then StashDB's key saved, and ThePornDB's sync run over
 * what ThePornDB changed meanwhile, or with `unnoted` before it changed anything, so nothing notes it.
 */
async function install(c: HeldCatalogue, { unnoted = false } = {}) {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.scenes = unnoted ? c.held : c.now;
  tpdb.sites = c.sites;
  tpdb.performers = c.performers;
  const db = new FakeStashDB();
  db.scenes = c.stash;
  db.details.studio = (s) => (c.addresses.has(s.id) ? { urls: [{ url: c.addresses.get(s.id)! }] } : {});
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, stashdbScope: "whole", creatorSites: "true", recentDays: 0, theporndbRecentDays: 0 }) };
  const stashdb = stashdbFetch(db);
  (h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => (request.url.startsWith("https://api.theporndb.net/") ? tpdb.fetch(request) : stashdb(request)));
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  await keepThePornDBScenes(h, c.held.map(sceneFromThePornDB), Date.now());
  h.secrets.set(API_KEY_SECRET, "key");
  await until(() => thePornDBSyncStep(h, Date.now()));
  tpdb.scenes = c.now;
  return { h, tpdb, db };
}
type Install = Awaited<ReturnType<typeof install>>;

async function until(step: () => Promise<{ done: boolean; continueInMs?: number; progress: string; failed?: boolean }>, done = (s: { done: boolean }) => s.done) {
  for (let i = 0; i < 50_000; i++) {
    const s = await step();
    assert.ok(!s.failed, s.progress);
    if (done(s)) return;
    mock.timers.setTime(Date.now() + Math.max(50, s.continueInMs ?? 0));
  }
  throw new Error("never ended");
}

/** The Merges made, `<ThePornDB's id>` to StashDB's. */
async function merges(h: MemoryHost): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const key of await h.kv.list("theporndb/merge/into/")) Object.assign(out, JSON.parse((await h.kv.get(key))!));
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** What the strict rule Merges when it decides on every held Scene as ThePornDB has it now: each twin that one Scene alone has. */
async function mergesOfEvery(w: Install, c: HeldCatalogue): Promise<Record<string, string>> {
  const froms = new Map<string, string[]>();
  for (const t of c.now) {
    const scene = sceneFromThePornDB(t);
    const twin = strictTwin(scene, (await stashDbHolds(w.h, [scene], Date.now())).matches.get(scene.id));
    if (twin) froms.set(twin.id, [...(froms.get(twin.id) ?? []), scene.id]);
  }
  return Object.fromEntries([...froms].flatMap(([to, from]) => (from.length === 1 ? [[from[0]!, to] as const] : [])).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The Scenes ThePornDB was asked for by id since `from`. */
const scenesAsked = (w: Install, from: number) => w.tpdb.received.slice(from).flatMap((r) => /\/scenes\/([^/?]+)$/.exec(r.url)?.[1] ?? []);

/** A few Scenes made by hand, over the generated Studio 0 (at StashDB's address) and Studio 1. */
function few(make: (of: { t: (n: number, change?: object) => HeldCatalogue["held"][number]; s: (n: number, change?: Partial<StashScene>) => StashScene }) => Partial<HeldCatalogue>): HeldCatalogue {
  const base = heldCatalogue(60, 12, T0, 7);
  const like = base.held.find((x) => x.performers.length > 0)!;
  const t = (n: number, change: object = {}) => ({ ...like, id: `${n.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`, _id: n, title: `Title ${n}`, date: "2026-12-10", site: base.sites[0]!, last_updated: new Date(T0 - 60 * DAY).toISOString(), ...change });
  const s = (n: number, change: Partial<StashScene> = {}): StashScene => ({
    ...FakeStashDB.scene(n, T0 - DAY), id: `5b0c2b1e-0000-4000-8003-${n.toString(16).padStart(12, "0")}`, title: `Title ${n}`, release_date: "2026-12-10", studio: { id: [...base.addresses.keys()][0]!, name: "Studio 0 House", parent: null },
    performers: [{ as: null, performer: { id: "5b0c2b1e-0000-4000-8004-000000000001", name: like.performers[0]!.parent!.name, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }],
    ...change,
  });
  const made = make({ t, s });
  return { ...base, held: [], stash: [], ...made, now: made.now ?? made.held ?? [] };
}

describe("whom the Merge run asks ThePornDB about", () => {
  for (const seed of [1, 2, 3]) {
    it(`Merges what the strict rule makes of every held Scene as ThePornDB has it now, asking about few (seed ${seed})`, withClock(T0, async () => {
      const c = heldCatalogue(400, 60, T0, seed);
      const w = await install(c);
      const before = w.tpdb.received.length;
      assert.equal(await thePornDBMergeTask.runNow(w.h, Date.now()), true);
      await until(() => thePornDBMergeStep(w.h, Date.now()));
      const made = await merges(w.h);
      assert.ok(Object.keys(made).length >= 40, "the Catalogue has twins to find");
      assert.deepEqual(made, await mergesOfEvery(w, c));
      const asked = scenesAsked(w, before);
      assert.equal(new Set(asked).size, asked.length, "none asked about twice");
      assert.ok(asked.length < c.held.length * 0.7, `${asked.length} of ${c.held.length}`);
    }));
  }

  it("carries on a run the version before began, from its place, with its counts or without", withClock(T0, async () => {
    for (const counts of [{}, { read: 200, found: 30 }]) {
      const c = heldCatalogue(400, 60, T0, 4);
      const w = await install(c);
      const half = c.held.map((t) => `tpdb-${t.id}`).sort()[199]!;
      // What the version before proposed up to there: each Scene's strict twin.
      const twins: Record<string, string[]> = {};
      for (const t of c.now.filter((x) => `tpdb-${x.id}` <= half)) {
        const scene = sceneFromThePornDB(t);
        const twin = strictTwin(scene, (await stashDbHolds(w.h, [scene], Date.now())).matches.get(scene.id));
        if (twin) (twins[twin.id] ??= []).push(scene.id);
      }
      const { fnv1a } = await import("../src/local/store.ts");
      for (let k = 0; k < 64; k++) await w.h.kv.put(`theporndb/merge/twins/${k}`, JSON.stringify(Object.fromEntries(Object.entries(twins).filter(([to]) => fnv1a(to) % 64 === k))));
      await w.h.kv.put("theporndb/merge/pass", JSON.stringify({ v: 1, phase: "propose", merged: 0, startedAt: Date.now(), cursor: half, ...counts }));
      const before = w.tpdb.received.length;
      const first = (await thePornDBMergeStep(w.h, Date.now())).progress;
      assert.match(first, "read" in counts ? /^2\d\d .*checked, 30 found/ : /^Checking ThePornDB's Scenes against StashDB\.$/);
      await until(() => thePornDBMergeStep(w.h, Date.now()));
      assert.deepEqual(await merges(w.h), await mergesOfEvery(w, c));
      // Before its place, only those noted out of date, or with the title of a twin found, are asked about again.
      const again = scenesAsked(w, before).filter((id) => `tpdb-${id}` <= half).length;
      assert.ok(again <= 30, `${again} of 200 asked about again`);
    }
  }));

  it("asks once for a Studio with no pairing, not for each of its Scenes", withClock(T0, async () => {
    // StashDB does not hold Studio 5; forty of its Scenes are held.
    const c = few(({ t }) => ({ held: Array.from({ length: 40 }, (_, i) => t(i + 1)) }));
    c.held.forEach((x) => (x.site = c.sites[5]!));
    const w = await install(c);
    const before = w.tpdb.received.length;
    await thePornDBMergeTask.runNow(w.h, Date.now());
    await until(() => thePornDBMergeStep(w.h, Date.now()));
    assert.equal(scenesAsked(w, before).length, 1);
  }));

  it("asks nothing of a paired Studio's Scene on a day StashDB has none of it", withClock(T0, async () => {
    const c = few(({ t, s }) => ({ held: [t(1), t(2, { date: "2026-12-11" }), t(3, { date: "2026-12-12" })], stash: [s(1)] }));
    const w = await install(c);
    const before = w.tpdb.received.length;
    await thePornDBMergeTask.runNow(w.h, Date.now());
    await until(() => thePornDBMergeStep(w.h, Date.now()));
    assert.deepEqual(Object.keys(await merges(w.h)), [`tpdb-${c.held[0]!.id}`]);
    assert.equal(scenesAsked(w, before).length, 1);
  }));

  it("asks StashDB nothing about a twin Merged by an earlier run", withClock(T0, async () => {
    const c = few(({ t, s }) => ({ held: [t(1), t(2, { date: "2026-12-11" }), t(3, { date: "2026-12-12" })], stash: [s(1), s(2, { release_date: "2026-12-11" })] }));
    const w = await install(c);
    const run = async () => {
      await thePornDBMergeTask.runNow(w.h, Date.now());
      await until(() => thePornDBMergeStep(w.h, Date.now()));
    };
    await run();
    assert.equal(Object.keys(await merges(w.h)).length, 2);
    const asked = mock.method(w.db, "scene");
    await run();
    assert.equal(asked.mock.callCount(), 0);
  }));

  // The sync does not keep again a Scene StashDB holds, so its item stays as it was: here on another day.
  it("Merges neither of two Scenes of one twin though one's item still has the day ThePornDB gave it before", withClock(T0, async () => {
    const changed = { last_updated: new Date(T0 - 3_600_000).toISOString() };
    const c = few(({ t, s }) => ({ held: [t(1), t(2, { date: "2026-11-02" })], now: [t(1), t(2, { title: "Title 1", ...changed })], stash: [s(1)] }));
    const w = await install(c);
    await thePornDBMergeTask.runNow(w.h, Date.now());
    await until(() => thePornDBMergeStep(w.h, Date.now()));
    assert.deepEqual(await merges(w.h), {});
  }));

  /** ThePornDB changes `scene`, and its hourly sync runs. */
  async function changedOnThePornDB(w: Install, n: number, change: object) {
    mock.timers.setTime(Date.now() + 2 * 3_600_000);
    w.tpdb.scenes = w.tpdb.scenes.map((x, i) => (i === n ? { ...x, ...change, last_updated: new Date().toISOString() } : x));
    mock.timers.setTime(Date.now() + 1000);
    await until(() => thePornDBSyncStep(w.h, Date.now()));
  }

  for (const [what, was] of [["day", { date: "2026-11-02" }], ["Studio", { site: heldCatalogue(60, 12, T0, 7).sites[6]! }]] as const) {
    it(`Merges neither of two Scenes of one twin though one's ${what} changed on ThePornDB and nothing noted it`, withClock(T0, async () => {
      // The first held of the old Studio is asked about to pair it: Scene 1 is, not Scene 3.
      const c = few(({ t, s }) => ({ held: [t(1, was), t(2), t(3, { title: "Title, 2!", ...was })], now: [t(1, was), t(2), t(3, { title: "Title 2" })], stash: [s(2)] }));
      const w = await install(c, { unnoted: true });
      await thePornDBMergeTask.runNow(w.h, Date.now());
      await until(() => thePornDBMergeStep(w.h, Date.now()));
      assert.deepEqual(await merges(w.h), {});
    }));
  }

  it("Merges neither of two Scenes of one twin when one is noted after the run read it", withClock(T0, async () => {
    const c = few(({ t, s }) => ({ held: [t(1, { date: "2026-11-02", title: "Working Title" }), ...Array.from({ length: 30 }, (_, i) => t(i + 2))], stash: [s(9)] }));
    const w = await install(c);
    await thePornDBMergeTask.runNow(w.h, Date.now());
    // The first page read, Scene 1 left out of it.
    for (let i = 0; i < 4; i++) {
      await thePornDBMergeStep(w.h, Date.now());
      mock.timers.setTime(Date.now() + 5_000);
    }
    await changedOnThePornDB(w, 0, { date: "2026-12-10", title: "Title 9" });
    await until(() => thePornDBMergeStep(w.h, Date.now()));
    assert.deepEqual(await merges(w.h), {});
  }));

  const run = async (w: Install) => {
    await thePornDBMergeTask.runNow(w.h, Date.now());
    await until(() => thePornDBMergeStep(w.h, Date.now()));
  };
  const failsOn = (id: string) => (url: URL) => (url.pathname === `/scenes/${id}` ? 500 : null);

  for (const [what, now, merged] of [["is its twin's too", {}, []], ["is another day's", { date: "2026-11-02" }, [2]]] as const) {
    it(`leaves out a Scene ThePornDB fails on as it looks, Merges nothing it may be, and decides once ThePornDB answers: it ${what}`, withClock(T0, async () => {
      // Scene 3 is asked about for its title alone: its item has another day. (Scene 1 pairs the Studio.)
      const was = { date: "2026-11-02" };
      const c = few(({ t, s }) => ({ held: [t(1, was), t(2), t(3, { title: "Title, 2!", ...was })], now: [t(1, was), t(2), t(3, { title: "Title 2", ...now })], stash: [s(2)] }));
      const w = await install(c, { unnoted: true });
      const before = w.tpdb.received.length;
      w.tpdb.broken = failsOn(c.held[2]!.id);
      await run(w);
      assert.equal(scenesAsked(w, before).filter((id) => id === c.held[2]!.id).length, 3, "tried three times, then the run went on");
      assert.deepEqual(await merges(w.h), {}, "Scene 3 may be the twin's too");
      w.tpdb.broken = null;
      for (let day = 0; day < 3; day++) {
        mock.timers.setTime(Date.now() + DAY + 1000);
        await until(() => thePornDBMergeStep(w.h, Date.now()));
      }
      assert.deepEqual(Object.keys(await merges(w.h)), merged.map((n) => `tpdb-${c.held[n - 1]!.id}`));
    }));
  }

  for (const seed of [1, 2, 3]) {
    it(`makes no Merge the strict rule does not make while ThePornDB fails on one Scene in twenty (seed ${seed})`, withClock(T0, async () => {
      const c = heldCatalogue(400, 60, T0, seed);
      const w = await install(c);
      const failing = new Set(c.held.filter((_, i) => i % 20 === seed).map((x) => `/scenes/${x.id}`));
      w.tpdb.broken = (url) => (failing.has(url.pathname) ? 500 : null);
      await thePornDBMergeTask.runNow(w.h, Date.now());
      // Failing on the Scene asked for beside it as well looks like an outage: Background work tries the step again.
      const again = (caught: unknown) => {
        if (!(caught instanceof ThePornDBError)) throw caught;
        return { done: false, progress: caught.message, continueInMs: 60_000 };
      };
      await until(() => thePornDBMergeStep(w.h, Date.now()).catch(again));
      const [made, right] = [await merges(w.h), await mergesOfEvery(w, c)];
      assert.ok(Object.keys(made).length >= 10, `${Object.keys(made).length} Merged`);
      for (const [from, to] of Object.entries(made)) assert.equal(right[from], to, from);
    }));
  }

  it("asks about a Scene the sync left out, whose item is old, before it Merges into its twin", withClock(T0, async () => {
    const c = few(({ t, s }) => ({ held: [t(1), t(2, { date: "2026-11-02", title: "Working Title" })], stash: [s(1)] }));
    const w = await install(c);
    const broken = failsOn(c.held[1]!.id);
    w.tpdb.broken = broken;
    await changedOnThePornDB(w, 1, { date: "2026-12-10", title: "Title 1" });
    w.tpdb.broken = null;
    await run(w);
    assert.deepEqual(await merges(w.h), {}, "it is the twin's too");
  }));

  for (const seed of [1, 2, 3]) {
    it(`makes no Merge the strict rule does not make, with none of ThePornDB's changes noted (seed ${seed})`, withClock(T0, async () => {
      const c = heldCatalogue(400, 60, T0, seed);
      const w = await install(c, { unnoted: true });
      await thePornDBMergeTask.runNow(w.h, Date.now());
      await until(() => thePornDBMergeStep(w.h, Date.now()));
      const [made, right] = [await merges(w.h), await mergesOfEvery(w, c)];
      for (const [from, to] of Object.entries(made)) assert.equal(right[from], to, from);
      // Left as they are, shown twice: those alone with a twin whose old Studio or day hid it.
      const changed = new Set(c.held.flatMap((x, i) => (x.date !== c.now[i]!.date || x.site?.uuid !== c.now[i]!.site?.uuid ? [`tpdb-${x.id}`] : [])));
      for (const from of Object.keys(right)) assert.ok(from in made || changed.has(from), from);
    }));
  }

  it("asks nothing more about a Scene noted out of date once the sync kept it again", withClock(T0, async () => {
    const c = few(({ t, s }) => ({ held: [t(1), t(2, { date: "2026-11-02" })], stash: [s(1)] }));
    const w = await install(c);
    await changedOnThePornDB(w, 1, { date: "2026-12-10" });
    const asked = async () => {
      const before = w.tpdb.received.length;
      await thePornDBMergeTask.runNow(w.h, Date.now());
      await until(() => thePornDBMergeStep(w.h, Date.now()));
      return scenesAsked(w, before).includes(c.held[1]!.id);
    };
    assert.equal(await asked(), true, "StashDB holds one like it: not kept again, noted");
    w.db.scenes = [];
    await changedOnThePornDB(w, 1, { duration: 1700 });
    assert.equal(await asked(), false, "kept again, its item right");
  }));
});
