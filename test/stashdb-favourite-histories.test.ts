// Favourites' histories on StashDB (docs/stashdb-scopes/spec.md, "Favourites' histories on StashDB";
// ticket #65): on any Scope but the whole, a Viewer favouriting a StashDB Studio or Performer has
// their whole StashDB history brought into the Catalogue by Background work, whatever its dates;
// What to import's other filters still apply. Unfavouriting stops a walk under way and keeps what it
// brought. On the whole of StashDB nothing is walked. Driven as Ether drives it, through `handle`,
// StashDB's fake answering over the host's HTTP and the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { handle } from "../src/plugin.ts";
import { stashDbHistoryWalks, ofWalkedHistory } from "../src/stashdb/history.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, withClock } from "../src/testing/theporndb-install.ts";
import { workIdle } from "../src/testing/work.ts";
import { WORK_JOB } from "../src/work/job.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;

const HARBOUR = "0e4c5b1e-0000-4000-8000-000000000011";
const MEADOW = "0e4c5b1e-0000-4000-8000-000000000012";
const ADA = "0e4c5b1e-0000-4000-8000-0000000000a1";
const BEA = "0e4c5b1e-0000-4000-8000-0000000000b2";
const person = (id: string, name: string) => ({ as: null, performer: { id, name, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } });

/** Scene `n` of `studio`, released `daysAgo` days before T0 (created then), with this Performer. */
function scene(n: number, studio: { id: string; name: string }, daysAgo: number, who: ReturnType<typeof person>, tags: string[] = []): StashScene {
  const at = T0 - daysAgo * DAY;
  return {
    ...FakeStashDB.scene(n, at),
    release_date: new Date(at).toISOString().slice(0, 10),
    studio: { ...studio, parent: null },
    performers: [who],
    tags: tags.map((name) => ({ id: `tag-${name}`, name })),
  };
}

/**
 * Harbour: 230 Scenes over the last ten years, Ada in every tenth and Bea in the rest; Meadow: 5 of
 * Ada's, one tagged "Parody". Every one older than the Recent days.
 */
function world(settings: Record<string, unknown>) {
  const db = new FakeStashDB();
  const harbour = { id: HARBOUR, name: "Harbour Studio" };
  const meadow = { id: MEADOW, name: "Meadow Films" };
  const harbours = Array.from({ length: 230 }, (_, i) => scene(i + 1, harbour, 3650 - i * 15, i % 10 === 0 ? person(ADA, "Ada Lane") : person(BEA, "Bea Moss")));
  const meadows = Array.from({ length: 5 }, (_, i) => scene(500 + i, meadow, 2000 - i * 100, person(ADA, "Ada Lane"), i === 0 ? ["Parody"] : []));
  db.scenes = [...harbours, ...meadows];
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(API_KEY_SECRET, "key");
  let saved: Record<string, unknown> = { hintProviders: false, packFavourites: false, recentDays: 0, ...settings };
  (h as unknown as { settings: unknown }).settings = { get: () => saved };
  const stashdb = stashdbFetch(db);
  /** The history walks' requests: a Studio's or Performer's Scenes, oldest created first. */
  const walked: number[] = [];
  (h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => {
    const { query, variables } = JSON.parse(request.body ?? "{}") as { query: string; variables: { input?: { sort?: string; per_page?: number } } };
    if (query.includes("queryScenes") && variables.input?.sort === "CREATED_AT") walked.push(variables.input.per_page ?? 0);
    return stashdb(request);
  });
  const ids = () => new Set(h.storedItems(KIND).map((i) => i.id));
  return { h, db, harbours, meadows, ids, walked, set: (next: Record<string, unknown>) => (saved = { ...saved, ...next }) };
}

async function favourite(w: { h: MemoryHost }, kind: "Studio" | "Performer", id: string, on = true) {
  await stashGraphQL(w, `Update${kind}Favorite`, `mutation Update${kind}Favorite($id: ID!, $favorite: Boolean!) { ${kind.toLowerCase()}Update(input: { id: $id, favorite: $favorite }) { id favorite } }`, { id, favorite: on });
}

/** Background work's calls until `until` holds or it has nothing to step. */
async function workUntil(w: { h: MemoryHost }, until: () => boolean): Promise<void> {
  let continuation: unknown;
  for (let i = 0; i < 500 && !until(); i++) {
    const reply = (await handle({ method: "POST", path: WORK_JOB, body: continuation === undefined ? {} : { continuation } }, w.h)).body as unknown as Record<string, unknown>;
    if (reply.done === true || (await workIdle(w.h))) return;
    continuation = reply.continuation;
    mock.timers.setTime(Date.now() + Math.max(100, Number(reply.continueInMs ?? 0)));
  }
}

const RECENT = { stashdbScope: "recent" };

describe("a Favourite's whole history on StashDB", () => {
  it("favouriting a Performer on Recent days only brings in all their Scenes, from every Studio", withClock(T0, async () => {
    const w = world(RECENT);
    await favourite(w, "Performer", ADA);
    await runBackgroundWork(w);
    const hers = [...w.harbours.filter((_, i) => i % 10 === 0), ...w.meadows].map((s) => s.id).sort();
    assert.deepEqual([...w.ids()].sort(), hers);
    assert.ok(w.walked.every((n) => n === 100), "pages of 100");
  }));

  it("favouriting a Studio brings in its whole history, page after page", withClock(T0, async () => {
    const w = world(RECENT);
    await favourite(w, "Studio", HARBOUR);
    await runBackgroundWork(w);
    assert.deepEqual([...w.ids()].sort(), w.harbours.map((s) => s.id).sort(), "all 230 Scenes");
    assert.equal(w.walked.length, 3, "three pages, each asked once");
    // Favoured again later, it is not walked again.
    await favourite(w, "Studio", HARBOUR);
    await runBackgroundWork(w);
    assert.equal(w.walked.length, 3);
  }));

  it("unfavouriting stops a walk under way, and what it brought is ordinary: removed untouched by the Rolling window's pass (#67)", withClock(T0, async () => {
    const w = world(RECENT);
    await favourite(w, "Studio", HARBOUR);
    await workUntil(w, () => w.ids().size > 0);
    assert.equal(w.ids().size, 100, "the first page is in");
    await favourite(w, "Studio", HARBOUR, false);
    await runBackgroundWork(w);
    assert.equal(w.ids().size, 100, "nothing more walked");
    // Listed due by that day's pass, removed by the next day's (untouched, outside the Scope).
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    assert.equal(w.ids().size, 0, "what came is removed, untouched and outside the Scope");
    assert.equal(w.walked.length, 1);
  }));

  it("on From a year on, the years before are brought in too, and What to import's other filters apply", withClock(T0, async () => {
    const w = world({ stashdbScope: "fromYear", importFromYear: 2026, excludeTags: ["Parody"] });
    await favourite(w, "Performer", ADA);
    await runBackgroundWork(w);
    const ids = w.ids();
    assert.ok(w.harbours.filter((_, i) => i % 10 === 0).every((s) => ids.has(s.id)), "every one of hers, years before 2026 too");
    assert.ok(!ids.has(w.meadows[0]!.id), "the excluded Tag's Scene is left out");
    assert.ok(w.meadows.slice(1).every((s) => ids.has(s.id)));
  }));

  it("the whole of StashDB walks nothing", withClock(T0, async () => {
    const w = world({ stashdbScope: "whole" });
    await favourite(w, "Performer", ADA);
    await runBackgroundWork(w);
    assert.deepEqual(w.walked, [], "no Favourite's history is asked of StashDB");
  }));

  it("a Favourite made on the whole of StashDB is walked once the Scope is not whole", withClock(T0, async () => {
    const w = world({ stashdbScope: "whole" });
    await favourite(w, "Studio", MEADOW);
    await runBackgroundWork(w);
    assert.deepEqual(w.walked, []);
    w.set({ stashdbScope: "recent" });
    // The catalogue's own walk of the whole is replaced: what the Favourite walk brings is checked by its request.
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    assert.equal(w.walked.length, 1, "Meadow's one page");
    assert.ok(w.meadows.every((s) => w.ids().has(s.id)));
  }));

  it("a Tag wanted again brings the history's older Scenes that have it; a Tag left out walks nothing again (#167)", withClock(T0, async () => {
    const w = world({ ...RECENT, excludeTags: ["Parody"] });
    await favourite(w, "Studio", MEADOW);
    await runBackgroundWork(w);
    assert.deepEqual([w.ids().size, w.walked.length], [4, 1]);
    w.set({ excludeTags: ["Parody", "Outdoor"] });
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    assert.equal(w.walked.length, 1);
    w.set({ excludeTags: ["Outdoor"] });
    mock.timers.setTime(Date.now() + DAY);
    await runBackgroundWork(w);
    assert.ok(w.ids().has(w.meadows[0]!.id));
    assert.equal(w.walked.length, 2, "once");
  }));

  it("says which Scenes are a Favourite's walked history, for Touched", withClock(T0, async () => {
    const w = world(RECENT);
    await favourite(w, "Performer", ADA);
    await favourite(w, "Studio", MEADOW);
    await runBackgroundWork(w);
    const walks = await stashDbHistoryWalks(w.h);
    assert.equal(ofWalkedHistory(w.meadows[1]!, walks), true, "Meadow's");
    assert.equal(ofWalkedHistory(w.harbours[0]!, walks), true, "Ada's");
    assert.equal(ofWalkedHistory(w.harbours[1]!, walks), false, "Bea's at Harbour");
    await favourite(w, "Performer", ADA, false);
    assert.equal(ofWalkedHistory(w.harbours[0]!, await stashDbHistoryWalks(w.h)), false, "no longer once unfavoured");
  }));
});
