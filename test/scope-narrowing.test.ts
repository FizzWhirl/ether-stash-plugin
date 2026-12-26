// Narrowing StashDB's Scope (#68, spec docs/stashdb-scopes/spec.md, "Narrowing the Scope"): the
// Scenes the new Scope leaves out that nobody Touched go through the removal task's ordinary rule,
// its pass started as soon as the setting is saved; Touched Scenes, and those opened within the
// Rolling window, stay. A narrowing walks StashDB nothing again; widening walks as a filter change
// does. Driven as Ether drives it, through `handle`, over the StashDB fake.
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { handle } from "../src/plugin.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { catalogueStep, catalogueWanted } from "../src/catalogue/job.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, iso, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { withLocalFile } from "../src/local/file-marks.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";

const T0 = Date.parse("2026-12-19T10:00:00Z");
const DAY = 86_400_000;
const days = (k: number) => mock.timers.setTime(Date.now() + k * DAY);
const HARBOUR = "5b0c2b1e-0000-4000-8000-0000000000a1";
const uuid = (k: number) => `5b0c2b1e-0000-4000-8000-${String(k).padStart(12, "0")}`;
const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** Harbour's Scene `k`, dated `daysAgo` before T0. */
const stashScene = (k: number, daysAgo: number): StashScene => ({
  ...FakeStashDB.scene(k, T0 - 4000 * DAY),
  id: uuid(k),
  title: `Harbour ${k}`,
  release_date: dateOf(T0 - daysAgo * DAY),
  duration: 1800,
  studio: { id: HARBOUR, name: "Harbour Pictures", parent: null },
});

/** StashDB built on this Scope (the whole unless said): Scenes 1–3 within 30 days, 4–6 from late 2024 and early 2025, 7 from 2015. */
async function wholeInstall(scope: Record<string, unknown> = { stashdbScope: "whole" }) {
  const db = new FakeStashDB();
  db.scenes = [stashScene(1, 2), stashScene(2, 7), stashScene(3, 12), stashScene(4, 700), stashScene(5, 720), stashScene(6, 740), stashScene(7, 4000)];
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(API_KEY_SECRET, "key");
  let settings: Record<string, unknown> = { hintProviders: false, ...scope };
  (h as unknown as { settings: unknown }).settings = { get: () => settings };
  (h as unknown as { http: unknown }).http = httpOf(stashdbFetch(db));
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  let t = Date.now();
  for (let i = 0; i < 200; i++) {
    const step = await catalogueStep(h, { stashdb: db, now: () => iso((t += 1000)) });
    if (step.done || step.continueInMs === undefined) break;
  }
  const w = { h };
  return {
    w,
    db,
    held: () => h.storedItems(KIND).map((i) => i.id).sort(),
    /** The Owner saves What to import with these changes. */
    save: (changes: Record<string, unknown>) => (settings = { ...settings, ...changes }),
  };
}

/** StashFlow opens a Scene's page (FindScene), as Viewer 12. */
const open = (w: { h: MemoryHost }, id: string) => stashGraphQL(w, "FindScene", "query FindScene($id: ID) { findScene(id: $id) { id } }", { id }, "12");
/** Viewer 12 comes back: a request that reads no Scene, after which their sweep runs. */
const visit = (w: { h: MemoryHost }) => stashGraphQL(w, "GetVersion", "query GetVersion { version { version } }", {}, "12");
const play = (w: { h: MemoryHost }, id: string) => stashGraphQL(w, "SceneAddPlay", "mutation SceneAddPlay($id: ID!) { sceneAddPlay(id: $id) { count } }", { id }, "12");

describe("Narrowing StashDB's Scope", () => {
  it(
    "the whole to Recent days: untouched Scenes outside the days are listed by the next pass and go the day after; played ones and one opened on the whole within the window stay",
    withClock(T0, async () => {
      const t = await wholeInstall();
      assert.equal(t.held().length, 7);
      await runBackgroundWork(t.w, 400);
      await play(t.w, uuid(4));
      await open(t.w, uuid(5));
      t.save({ stashdbScope: "recent" });
      // The same day: the next schedule starts the pass, so the Scenes left out are due today.
      await runBackgroundWork(t.w, 400);
      assert.equal(t.held().length, 7, "nothing goes before a Viewer's sweep had a day");
      await visit(t.w);
      days(1);
      await runBackgroundWork(t.w, 400);
      assert.deepEqual(t.held(), [uuid(1), uuid(2), uuid(3), uuid(4), uuid(5)], "played, opened within the window, and the 30 days stay");
    }),
  );

  it(
    "from a year to Recent days, after the day's pass: the pass starts again at once",
    withClock(T0, async () => {
      const t = await wholeInstall({ stashdbScope: "fromYear", importFromYear: 2024 });
      assert.deepEqual(t.held(), [1, 2, 3, 4, 5, 6].map(uuid));
      await runBackgroundWork(t.w, 400);
      t.save({ stashdbScope: "recent" });
      await runBackgroundWork(t.w, 400);
      days(1);
      await runBackgroundWork(t.w, 400);
      assert.deepEqual(t.held(), [1, 2, 3].map(uuid), "listed the day of the save, gone the next");
    }),
  );

  it(
    "the whole to from a year walks StashDB nothing again; a played Scene from before the year stays, the rest go a day after the pass lists them",
    withClock(T0, async () => {
      const t = await wholeInstall();
      await runBackgroundWork(t.w, 400);
      await play(t.w, uuid(7));
      const walked = t.db.askedByDate.length;
      t.save({ stashdbScope: "fromYear", importFromYear: 2025 });
      assert.notEqual(await catalogueWanted(t.w.h, Date.now()), "rebuild", "no walk of every Scene");
      await runBackgroundWork(t.w, 400);
      assert.equal(t.held().length, 7, "the walk removes nothing for the year");
      days(1);
      await runBackgroundWork(t.w, 400);
      assert.equal(t.db.askedByDate.length, walked, "StashDB was walked nothing again");
      assert.deepEqual(t.held(), [1, 2, 3, 4, 7].map(uuid), "Scene 4 is from January 2025; Scene 7 was played");
    }),
  );

  it(
    "a later year with a Tag left out at once: the walk the Tag needs removes the Tag's Scenes, never a Scene for its date",
    withClock(T0, async () => {
      const t = await wholeInstall();
      t.db.scenes = t.db.scenes.map((s) => (s.id === uuid(2) ? { ...s, tags: [{ id: "tag-x", name: "Left Out" }] } as StashScene : s));
      await runBackgroundWork(t.w, 400);
      await play(t.w, uuid(7));
      const walked = t.db.askedByDate.length;
      t.save({ stashdbScope: "fromYear", importFromYear: 2025, excludeTags: ["Left Out"] });
      await runBackgroundWork(t.w, 400);
      assert.ok(t.db.askedByDate.length > walked, "the Tag left out walks every Scene");
      assert.deepEqual(t.held(), [1, 3, 4, 5, 6, 7].map(uuid), "the Tag's Scene went with the walk; the year's left the walk alone");
      days(1);
      await runBackgroundWork(t.w, 400);
      assert.deepEqual(t.held(), [1, 3, 4, 7].map(uuid), "the removal task then takes the untouched Scenes from before the year");
    }),
  );

  it(
    "widening walks every Scene again, as a filter change does: more Recent days, an earlier year, the whole",
    withClock(T0, async () => {
      const t = await wholeInstall({ stashdbScope: "fromYear", importFromYear: 2025 });
      assert.notEqual(await catalogueWanted(t.w.h, Date.now()), "rebuild");
      for (const [changes, walks] of [
        [{ importFromYear: 2026 }, false],
        [{ importFromYear: 2024 }, true],
        [{ stashdbScope: "whole" }, true],
        [{ stashdbScope: "recent" }, false],
      ] as const) {
        t.save({ stashdbScope: "fromYear", importFromYear: 2025, ...changes });
        assert.equal((await catalogueWanted(t.w.h, Date.now())) === "rebuild", walks, JSON.stringify(changes));
      }
      const r = await wholeInstall({ stashdbScope: "recent", recentDays: 10 });
      for (const [recentDays, walks] of [[5, false], [0, false], [20, true]] as const) {
        r.save({ recentDays });
        assert.equal((await catalogueWanted(r.w.h, Date.now())) === "rebuild", walks, `${recentDays} Recent days`);
      }
    }),
  );

  it(
    "a walk of every Scene asked without the date applies StashDB's edits to a held Scene from before the year",
    withClock(T0, async () => {
      const t = await wholeInstall();
      await runBackgroundWork(t.w, 400);
      t.save({ stashdbScope: "fromYear", importFromYear: 2025 });
      await play(t.w, uuid(7));
      t.db.scenes = t.db.scenes.map((s) => (s.id === uuid(7) ? { ...s, title: "Harbour 7, renamed", updated: new Date(Date.now()).toISOString() } : s));
      // A Tag left out walks every Scene without the year (`scopeSafe`).
      t.save({ excludeTags: ["Left Out"] });
      await runBackgroundWork(t.w, 400);
      const seven = t.w.h.storedItems(KIND).find((i) => i.id === uuid(7));
      assert.equal(seven?.title, "Harbour 7, renamed");
    }),
  );
});

describe("A Tag or Studio left out on Recent days (#167)", () => {
  const OTHER = { id: "5b0c2b1e-0000-4000-8000-0000000000c1", name: "Quay Films", parent: { id: "5b0c2b1e-0000-4000-8000-0000000000c2", name: "Quay Network" } };
  /** Scenes 1 to 3 within the 30 days; 4 to 7 older, each looked up; 4, 5 and 6 with the Tag, 7 of another Studio (those within the days are the catalogue's walk's, `stashdb-sync-scope.test.ts`). */
  async function lookedUp() {
    const t = await wholeInstall();
    const tagged = [4, 5, 6].map(uuid);
    t.db.scenes = t.db.scenes.map((s) => ({ ...s, ...(tagged.includes(s.id) ? { tags: [{ id: "tag-x", name: "Left Out" }] } : {}), ...(s.id === uuid(7) ? { studio: OTHER } : {}), updated: iso(Date.now() + 1000) }));
    days(1);
    await runBackgroundWork(t.w, 400);
    for (const k of [4, 5, 6, 7]) await open(t.w, uuid(k));
    t.save({ stashdbScope: "recent" });
    for (let i = 0; i < 3; i++) {
      await runBackgroundWork(t.w, 400);
      await visit(t.w);
      days(1);
    }
    await runBackgroundWork(t.w, 400);
    assert.deepEqual(t.held(), [1, 2, 3, 4, 5, 6, 7].map(uuid), "looked up within the window");
    return t;
  }
  type Lookedup = Awaited<ReturnType<typeof lookedUp>>;
  /** The rest of the day of the save, and the next. */
  async function aDayOn(t: Lookedup) {
    await runBackgroundWork(t.w, 400);
    await visit(t.w);
    days(1);
    await runBackgroundWork(t.w, 400);
  }

  it("removes the held Scenes that have the Tag whatever their date; one played and one with a Local file stay", withClock(T0, async () => {
    const t = await lookedUp();
    await play(t.w, uuid(4));
    await t.w.h.kinds.upsert(KIND, [withLocalFile(t.w.h.storedItems(KIND).find((i) => i.id === uuid(5))!)]);
    t.save({ excludeTags: ["Left Out"] });
    await runBackgroundWork(t.w, 400);
    assert.ok(t.held().includes(uuid(6)), "listed first, for the Viewers' sweeps");
    await aDayOn(t);
    assert.deepEqual(t.held(), [1, 2, 3, 4, 5, 7].map(uuid));
  }));

  it("removes a left-out Studio's, by its parent's name too", withClock(T0, async () => {
    const t = await lookedUp();
    t.save({ excludeStudios: ["Quay Network"] });
    await aDayOn(t);
    assert.deepEqual(t.held(), [1, 2, 3, 4, 5, 6].map(uuid));
  }));

  it("keeps a Favourite's, and all of them when the Tag is wanted again the same day", withClock(T0, async () => {
    const t = await lookedUp();
    await stashGraphQL(t.w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id } }", { id: OTHER.id, favorite: true }, "12");
    t.save({ excludeStudios: ["Quay Films"], excludeTags: ["Left Out"] });
    await runBackgroundWork(t.w, 400);
    t.save({ excludeTags: [] });
    await visit(t.w);
    days(1);
    await runBackgroundWork(t.w, 400);
    await aDayOn(t);
    assert.deepEqual(t.held(), [1, 2, 3, 4, 5, 6, 7].map(uuid));
  }));

  /** Scene 6's lookup lapsed, and the pass listed it as ageing out; a day on. */
  async function ageingOut(): Promise<Lookedup> {
    const t = await lookedUp();
    for (let i = 0; i < 60; i++) {
      days(1);
      await runBackgroundWork(t.w, 400);
      await visit(t.w);
      const { gen } = JSON.parse((await t.w.h.kv.get("scope/due")) ?? "{}") as { gen?: string };
      if (((await t.w.h.kv.get(`scope/due/${gen}/0`)) ?? "").includes(uuid(6))) {
        days(1);
        return t;
      }
    }
    throw new Error("never listed");
  }

  it("a Scene listed for its age, then looked up, waits a day of its own once its Tag is left out", withClock(T0, async () => {
    const t = await ageingOut();
    await open(t.w, uuid(6));
    t.save({ excludeTags: ["Left Out"] });
    await runBackgroundWork(t.w, 400);
    assert.ok(t.held().includes(uuid(6)), "not in the pass that follows the save");
    await aDayOn(t);
    assert.ok(!t.held().includes(uuid(6)));
  }));

  it("the same Scene stays when the Tag is wanted again meanwhile", withClock(T0, async () => {
    const t = await ageingOut();
    await open(t.w, uuid(6));
    t.save({ excludeTags: ["Left Out"] });
    await runBackgroundWork(t.w, 400);
    t.save({ excludeTags: [] });
    await aDayOn(t);
    assert.ok(t.held().includes(uuid(6)));
  }));

  it("a save just before midnight UTC removes nothing until 24 hours after the listing, a pass between or not", withClock(T0, async () => {
    const t = await lookedUp();
    mock.timers.setTime(Date.parse(`${dateOf(Date.now())}T23:40:00Z`));
    t.save({ excludeTags: ["Left Out"] });
    await runBackgroundWork(t.w, 400);
    await visit(t.w);
    const saved = Date.now();
    mock.timers.setTime(saved + 40 * 60_000);
    await runBackgroundWork(t.w, 400);
    await visit(t.w);
    assert.ok(t.held().includes(uuid(6)), "40 minutes on, the next UTC day");
    mock.timers.setTime(saved + DAY + 40 * 60_000);
    await runBackgroundWork(t.w, 400);
    assert.ok(!t.held().includes(uuid(6)), "listed 24 hours by then");
  }));

  it("a Tag put back and left out again between two passes counts from the later save", withClock(T0, async () => {
    const t = await lookedUp();
    /** As Ether saves: the new settings to the plugin first, then stored. */
    const save = async (excludeTags: string[]) => {
      await handle({ method: "POST", path: "/ether/configure", body: { hintProviders: false, stashdbScope: "recent", excludeTags } }, t.w.h);
      t.save({ excludeTags });
    };
    await save(["Left Out"]);
    await runBackgroundWork(t.w, 400);
    await visit(t.w);
    mock.timers.setTime(Date.now() + 20 * 3_600_000);
    await save([]);
    await save(["Left Out"]);
    const again = Date.now();
    mock.timers.setTime(again + 5 * 3_600_000);
    await runBackgroundWork(t.w, 400);
    await visit(t.w);
    assert.ok(t.held().includes(uuid(6)), "listed 25 hours, left out again 5 hours ago");
    mock.timers.setTime(again + 2 * DAY);
    await runBackgroundWork(t.w, 400);
    assert.ok(!t.held().includes(uuid(6)));
  }));
});
