// The Status page's Catalogue panel on StashDB's Scope (#70, spec docs/stashdb-scopes/spec.md,
// "Status page"): it names the Scope with the Scenes in it, the Scenes looked up and kept, the
// Scenes removed in the last pass, the Scenes due to leave, and a pass's progress while one runs.
// The removal task counts them; the page reads its record only. Driven as Ether drives it, through
// `handle`, over the StashDB fake.
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { KIND } from "../src/catalogue/kind.ts";
import { catalogueStep } from "../src/catalogue/job.ts";
import { handle } from "../src/plugin.ts";
import { removalTask } from "../src/scope/removal.ts";
import { STATUS_PAGE, type StatusPage } from "../src/status/page.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, iso, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";

const T0 = Date.parse("2026-12-19T10:00:00Z");
const DAY = 86_400_000;
const days = (k: number) => mock.timers.setTime(Date.now() + k * DAY);
const HARBOUR = "5b0c2b1e-0000-4000-8000-0000000000a1";
const uuid = (k: number) => `5b0c2b1e-0000-4000-8000-${String(k).padStart(12, "0")}`;
const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const stashScene = (k: number, daysAgo: number, title = `Harbour ${k}`): StashScene => ({
  ...FakeStashDB.scene(k, T0 - 4000 * DAY),
  id: uuid(k),
  title,
  release_date: dateOf(T0 - daysAgo * DAY),
  duration: 1800,
  studio: { id: HARBOUR, name: "Harbour Pictures", parent: null },
});

/** StashDB built on this Scope: Scenes 1–3 within 30 days, 4–6 from late 2024 and early 2025, 7 from 2015. */
async function install(scope: Record<string, unknown>) {
  const db = new FakeStashDB();
  db.scenes = [stashScene(1, 2), stashScene(2, 7), stashScene(3, 12), stashScene(4, 700), stashScene(5, 720), stashScene(6, 740), stashScene(7, 4000, "Lighthouse Keepers")];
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
  return { w, held: () => h.storedItems(KIND).map((i) => i.id).sort(), save: (changes: Record<string, unknown>) => (settings = { ...settings, ...changes }) };
}

async function catalogue(w: { h: MemoryHost }) {
  const page = (await handle({ method: "GET", path: STATUS_PAGE }, w.h)).body as unknown as StatusPage;
  return page.data.catalogue;
}
const valueOf = (rows: { key: string; value: string }[], key: string) => rows.find((r) => r.key === key)?.value;
const open = (w: { h: MemoryHost }, id: string) => stashGraphQL(w, "FindScene", "query FindScene($id: ID) { findScene(id: $id) { id } }", { id }, "12");
const visit = (w: { h: MemoryHost }) => stashGraphQL(w, "GetVersion", "query GetVersion { version { version } }", {}, "12");
const play = (w: { h: MemoryHost }, id: string) => stashGraphQL(w, "SceneAddPlay", "mutation SceneAddPlay($id: ID!) { sceneAddPlay(id: $id) { count } }", { id }, "12");

describe("The Status page names StashDB's Scope", () => {
  it(
    "the whole of StashDB: the Scope alone, nothing looked up or removed",
    withClock(T0, async () => {
      const t = await install({ stashdbScope: "whole" });
      await runBackgroundWork(t.w, 400);
      const rows = await catalogue(t.w);
      assert.equal(valueOf(rows, "scope"), "The whole of StashDB");
      assert.equal(valueOf(rows, "looked-up"), undefined);
      assert.equal(valueOf(rows, "removed"), undefined);
    }),
  );

  it(
    "from a year on: the year and the Scenes from it",
    withClock(T0, async () => {
      const t = await install({ stashdbScope: "fromYear", importFromYear: 2025 });
      assert.equal(valueOf(await catalogue(t.w), "scope"), "From 2025 on: 4 Scenes", "before the first pass, what the build wrote");
      await runBackgroundWork(t.w, 400);
      assert.equal(valueOf(await catalogue(t.w), "scope"), "From 2025 on: 4 Scenes");
    }),
  );

  it(
    "the whole narrowed to Recent days: the pass lists the Scenes left out, removes them the next day, and the page says each",
    withClock(T0, async () => {
      const t = await install({ stashdbScope: "whole" });
      await runBackgroundWork(t.w, 400);
      await play(t.w, uuid(4));
      await open(t.w, uuid(5));
      t.save({ stashdbScope: "recent" });
      await runBackgroundWork(t.w, 400);
      let rows = await catalogue(t.w);
      assert.equal(valueOf(rows, "scope"), "Last 30 days: 3 Scenes");
      assert.equal(valueOf(rows, "looked-up"), "1 (counted just now)", "Scene 5, opened within the Rolling window");
      assert.equal(valueOf(rows, "removed"), "None (just now)");
      assert.equal(valueOf(rows, "due"), "2 untouched Scenes at the next pass, after each recent Viewer's next visit");
      await visit(t.w);
      days(1);
      await runBackgroundWork(t.w, 400);
      assert.deepEqual(t.held(), [1, 2, 3, 4, 5].map(uuid));
      rows = await catalogue(t.w);
      assert.match(valueOf(rows, "removed")!, /^2 Scenes \(/);
      assert.equal(valueOf(rows, "due"), undefined, "none due");
    }),
  );

  it(
    "recent days set to 0: says Last 0 days (none)",
    withClock(T0, async () => {
      const t = await install({ stashdbScope: "recent", recentDays: 0 });
      await runBackgroundWork(t.w, 400);
      assert.equal(valueOf(await catalogue(t.w), "scope"), "Last 0 days (none)");
    }),
  );

  it(
    "Due to leave counts only what the next pass removes: a Scene whose last day is tomorrow goes the pass after",
    withClock(T0, async () => {
      const t = await install({ stashdbScope: "whole" });
      // Dated 29 days ago: within the 30 Recent days until tomorrow ends.
      await t.w.h.kinds.upsert(KIND, [{ id: uuid(8), title: "Harbour 8", level: "scene", released: Math.floor((T0 - 29 * DAY) / 1000), hints: { date: dateOf(T0 - 29 * DAY) } }]);
      await runBackgroundWork(t.w, 400);
      t.save({ stashdbScope: "recent" });
      await runBackgroundWork(t.w, 400);
      assert.equal(valueOf(await catalogue(t.w), "due"), "4 untouched Scenes at the next pass, after each recent Viewer's next visit; 1 more later");
    }),
  );

  it(
    "a pass under way says how far it has read, and a narrowing says so",
    withClock(T0, async () => {
      const t = await install({ stashdbScope: "fromYear", importFromYear: 2024 });
      // 1,500 more Scenes from 2015: two pages of the walk.
      await t.w.h.kinds.upsert(
        KIND,
        Array.from({ length: 1500 }, (_, i) => ({ id: `5b0c2b1e-0000-4000-9000-${String(i).padStart(12, "0")}`, title: `Old ${i}`, level: "scene", released: Math.floor((T0 - 4000 * DAY) / 1000), hints: { date: "2015-12-01" } })),
      );
      await runBackgroundWork(t.w, 400);
      t.save({ stashdbScope: "recent" });
      const step = await removalTask.step(t.w.h, Date.now(), undefined);
      assert.equal(step.done, false);
      assert.equal(valueOf(await catalogue(t.w), "pass"), "Narrowing the Scope: 1,000 of about 1,506 read, none removed yet");
    }),
  );

  it(
    "the whole narrowed to Recent days, with no ThePornDB Scenes and so no pass before it, says Narrowing the Scope",
    withClock(T0, async () => {
      const t = await install({ stashdbScope: "whole" });
      await t.w.h.kinds.upsert(
        KIND,
        Array.from({ length: 1500 }, (_, i) => ({ id: `5b0c2b1e-0000-4000-9000-${String(i).padStart(12, "0")}`, title: `Old ${i}`, level: "scene", released: Math.floor((T0 - 4000 * DAY) / 1000), hints: { date: "2015-12-01" } })),
      );
      await runBackgroundWork(t.w, 400);
      // Ether delivers the new settings to `/ether/configure` and stores them only once it answered.
      await handle({ method: "POST", path: "/ether/configure", body: { hintProviders: false, stashdbScope: "recent" } }, t.w.h);
      t.save({ stashdbScope: "recent" });
      const step = await removalTask.step(t.w.h, Date.now(), undefined);
      assert.equal(step.done, false);
      assert.match(valueOf(await catalogue(t.w), "pass") ?? "", /^Narrowing the Scope: 1,000 (of about [\d,]+ )?read, none removed yet$/);
    }),
  );

  it(
    "no Scope chosen: the row says to choose one",
    withClock(T0, async () => {
      const h = new MemoryHost({ sources: {} });
      h.secrets.set(API_KEY_SECRET, "key");
      (h as unknown as { settings: unknown }).settings = { get: () => ({}) };
      const page = (await handle({ method: "GET", path: STATUS_PAGE }, h)).body as unknown as StatusPage;
      assert.equal(valueOf(page.data.catalogue, "scope"), "Not chosen: nothing is built until it is");
    }),
  );
});
