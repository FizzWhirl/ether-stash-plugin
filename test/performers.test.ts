// StashDB's Performers as Ether's `performer` kind (`catalogue/performers.ts`) and StashFlow's
// Performers screen answered from it (`stash/performer-catalogue.ts`), 2026-11-25: every criterion
// and sort StashDB ignores or lacks (height, measurements, tattoos…).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { PAGE, PERFORMER_KIND, STUCK_TRIES, STUCK_WAIT_MS, WRITE_CHUNK, PERFORMERS_STATE_KEY, performersDueAt, performersReady, performersStep, performersWanted, performerToItem, readPerformersState, runPerformersNow } from "../src/catalogue/performers.ts";
import type { DirectoryQuery, StashDB, StashPerformer } from "../src/stashdb/client.ts";
import { answer } from "../src/stash/graphql.ts";
import { catalogueQuery } from "../src/stash/performer-catalogue.ts";
import { findPerformers } from "../src/stash/directory.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { fullCheckDue, noteScenePerformers, readHidden } from "../src/catalogue/performer-presence.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";

const NOW = Date.UTC(2026, 10, 25);
let n = 0;
function performer(over: Partial<StashPerformer> = {}): StashPerformer {
  n++;
  return {
    id: `0000000${n}`.slice(-8) + "-0000-4000-8000-000000000000",
    name: `Performer ${n}`, disambiguation: null, aliases: [], gender: "FEMALE", urls: [], birth_date: null, death_date: null,
    ethnicity: null, country: null, eye_color: null, hair_color: null, height: null, cup_size: null, band_size: null, waist_size: null,
    hip_size: null, breast_type: null, career_start_year: null, career_end_year: null, tattoos: null, piercings: null, images: [],
    scene_count: 1, created: new Date(NOW - 1e9 + n * 1000).toISOString(), updated: new Date(NOW - 1e9 + n * 1000).toISOString(), ...over,
  };
}

/** StashDB's `queryPerformers` as the import and sync use it: gender, a page, created or updated order. */
function stashdb(all: StashPerformer[]): StashDB & { asked: DirectoryQuery[] } {
  const asked: DirectoryQuery[] = [];
  return {
    asked,
    performers: async (input: DirectoryQuery) => {
      asked.push(input);
      let list = all.filter((p) => !input.gender || p.gender === input.gender);
      const key = input.sort === "UPDATED_AT" ? "updated" : input.sort === "NAME" ? "name" : "created";
      // A tie comes back in no fixed order from one page to the next, as StashDB's does.
      const shuffle = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0) + input.page * 7919) % 1_000_003, 0);
      list = [...list].sort((a, b) => (a[key]! < b[key]! ? -1 : a[key]! > b[key]! ? 1 : shuffle(a.id) - shuffle(b.id)));
      if (input.direction === "DESC") list.reverse();
      const start = (input.page - 1) * input.per_page;
      return { count: list.length, performers: list.slice(start, start + input.per_page) };
    },
    performer: async (id: string) => all.find((p) => p.id === id) ?? null,
  } as unknown as StashDB & { asked: DirectoryQuery[] };
}

async function imported(all: StashPerformer[]) {
  const host = new MemoryHost();
  host.secrets.set(API_KEY_SECRET, "key");
  (host as unknown as { settings: unknown }).settings = { get: () => ({ listGenders: ["FEMALE"], importPerformers: true }) };
  const db = stashdb(all);
  let step;
  do step = await performersStep(host, NOW, db, 0);
  while (!step.done);
  // The check against the library is tested on its own (below); here it is not due yet.
  await host.kv.put(PERFORMERS_STATE_KEY, JSON.stringify({ ...(await readPerformersState(host))!, presenceAt: NOW }));
  return { host, db, step };
}


describe("Performers as items", () => {
  it("indexes what StashDB ignores, sorts on the item's columns, and keeps the details in the hints", () => {
    const p = performer({ height: 168, cup_size: "d", band_size: 34, waist_size: 26, hip_size: 36, breast_type: "NATURAL", hair_color: "BLONDE", eye_color: "BLUE", ethnicity: "CAUCASIAN", country: "US", birth_date: "1995-05-01", career_start_year: 2015, tattoos: [{ location: "Left arm", description: "rose" }], piercings: [], aliases: ["Pat"], scene_count: 120 });
    const item = performerToItem(p);
    assert.deepEqual([item.title, item.year, item.rating, item.index, item.released], [p.name, 2015, 1.68, 120, Date.UTC(1995, 4, 1) / 1000]);
    assert.deepEqual(item.fields, {
      pStashId: p.id, gender: "Female", pCountry: "United States", pEthnicity: "Caucasian", pHair: "Blonde", pEyes: "Blue", heightCm: 168, cup: "D", band: 34, waist: 26, hip: 36,
      pBreasts: "Natural", careerStart: 2015, birthYear: 1995, birthdate: Date.UTC(1995, 4, 1) / 1000, tattooed: "yes", tattoos: ["left arm"], pierced: "no", aliases: ["Pat"], sceneCount: 120,
    });
    assert.equal((item.hints as { performer: StashPerformer }).performer.id, p.id);
  });
});

describe("the import and sync", () => {
  it("imports the genders the lists show, oldest first, a page at a time, then is ready", async () => {
    const all = [...Array.from({ length: PAGE + 5 }, () => performer()), performer({ gender: "MALE" })];
    const { host, db, step } = await imported(all);
    assert.equal(step.progress, "105 Performers checked again by name.");
    assert.match(host.logs.at(-1)!, /^info: Performers: Performers checked again by name: 105 on StashDB\.$/);
    assert.equal(host.storedItems(PERFORMER_KIND).length, PAGE + 5, "the man is not imported");
    assert.ok(db.asked.every((q) => q.gender === "FEMALE"));
    assert.deepEqual([...new Set(db.asked.map((q) => q.sort))], ["CREATED_AT", "NAME"], "by creation, then by name");
    assert.equal(await performersReady(host), true);
    assert.equal((await readPerformersState(host))!.phase, "sync");
  });

  it("finds again by name those a tie in creation times hid", async () => {
    const created = new Date(NOW - 5e9).toISOString();
    const all = Array.from({ length: PAGE * 3 }, () => performer({ created }));
    const { host, db } = await imported(all);
    const first = db.asked.filter((q) => q.sort === "CREATED_AT").length;
    assert.ok(first >= 3);
    assert.equal(host.storedItems(PERFORMER_KIND).length, PAGE * 3, "every one, though the walk by creation shuffled the tie");
  });

  it("syncs what StashDB changed since, a page a call, moving the mark only once the walk reaches it", async () => {
    const all = Array.from({ length: 5 }, () => performer());
    const { host, db } = await imported(all);
    all[2] = { ...all[2]!, height: 171, updated: new Date(NOW + 1000).toISOString() };
    const step = await performersStep(host, NOW + 3_600_000, db, 0);
    assert.equal(step.done, true);
    assert.equal(step.progress, "1 Performer updated from StashDB.");
    assert.match(host.logs.at(-1)!, /^info: Performers: Performers up to date: 1 changed on StashDB since the last run\.$/);
    // Nothing changed on StashDB since: every count is 0.
    const logged = host.logs.length;
    assert.deepEqual(await performersStep(host, NOW + 3_700_000, db, 0), { done: true, progress: "Nothing new." });
    assert.equal(host.logs.length, logged + 1, "one log line a job run");
    assert.match(host.logs.at(-1)!, /0 changed on StashDB since the last run/);
    assert.equal(host.storedItems(PERFORMER_KIND).find((i) => i.id === all[2]!.id)!.rating, 1.71);
    const before = (await readPerformersState(host))!.syncedTo;
    // A full page of changes: the walk goes on next call, and the mark waits for it.
    const busy = { ...db, performers: async () => ({ count: 300, performers: Array.from({ length: PAGE }, (_, i) => ({ ...performer(), updated: new Date(NOW + 10_000 + i).toISOString() })) }) } as unknown as StashDB;
    const more = await performersStep(host, NOW + 7_200_000, busy, 0);
    assert.deepEqual([more.done, more.continueInMs], [false, 0]);
    const s = (await readPerformersState(host))!;
    assert.deepEqual([s.syncedTo, s.syncPage], [before, 2], "part way: the mark stays");
    const last = await performersStep(host, NOW + 7_201_000, { ...db, performers: async () => ({ count: 300, performers: [] }) } as unknown as StashDB, 0);
    assert.equal(last.done, true);
    assert.equal((await readPerformersState(host))!.syncedTo, NOW + 10_000 + PAGE - 1, "reached: the newest seen");
  });

  it("writes ten at a time, and tries a page whose writes run out of time again, then passes it over", async () => {
    const { host, db } = await imported(Array.from({ length: PAGE * 2 }, () => performer()));
    const sizes: number[] = [];
    let failing = 99;
    const kinds = host.kinds!;
    (host as unknown as { kinds: unknown }).kinds = { ...kinds, upsert: async (k: string, items: unknown[]) => {
      sizes.push(items.length);
      if (failing-- > 0) throw new Error("host call kinds.upsert exceeded its 30 s deadline");
      return kinds.upsert(k, items as never);
    } };
    await host.kv.put(PERFORMERS_STATE_KEY, JSON.stringify({ ...(await readPerformersState(host))!, filledAt: undefined, fillPage: 1 }));
    const steps = [];
    for (let i = 0; i < STUCK_TRIES; i++) steps.push(await performersStep(host, NOW + i, db, 0));
    assert.deepEqual(steps.slice(0, -1).map((x) => x.continueInMs), Array(STUCK_TRIES - 1).fill(STUCK_WAIT_MS));
    assert.match(steps.at(-1)!.progress, /Passed over/);
    assert.equal((await readPerformersState(host))!.fillPage, 2, "on to the next page");
    failing = 0;
    sizes.length = 0;
    const done = await performersStep(host, NOW + 10, db, 0);
    assert.equal(done.done, false);
    assert.ok(sizes.length === PAGE / WRITE_CHUNK && sizes.every((n) => n === WRITE_CHUNK), `ten at a time: ${sizes}`);
    assert.equal((await readPerformersState(host))!.stuck, undefined);
  });

  it("runs without timers, as Ether's guest does, and stays wanted while its import is under way", async () => {
    const timer = globalThis.setTimeout;
    (globalThis as { setTimeout?: unknown }).setTimeout = undefined;
    try {
      const { step } = await imported(Array.from({ length: PAGE * 2 + 1 }, () => performer()));
      assert.equal(step.done, true);
    } finally {
      globalThis.setTimeout = timer;
    }
    const host = new MemoryHost();
    host.secrets.set(API_KEY_SECRET, "key");
    (host as unknown as { settings: unknown }).settings = { get: () => ({ listGenders: ["FEMALE"], importPerformers: true }) };
    await performersStep(host, NOW, stashdb(Array.from({ length: PAGE + 1 }, () => performer())), 0);
    assert.equal(await performersWanted(host, NOW + 60_000), true, "the import goes on");
  });

  it("imports again from the start when the genders the lists show change", async () => {
    const { host } = await imported([performer()]);
    (host as unknown as { settings: unknown }).settings = { get: () => ({ listGenders: ["FEMALE", "MALE"], importPerformers: true }) };
    assert.equal(await performersReady(host), false);
  });
});

describe("StashFlow's Performers criteria as catalogue browses", () => {
  it("asks for heights, colours, tattoos and measurements, and sorts by height with the unknown left out", () => {
    const q = catalogueQuery({ sort: "height", direction: "DESC" }, {
      height_cm: { value: 170, modifier: "GREATER_THAN" }, hair_color: { value: "blonde", modifier: "EQUALS" }, eye_color: { value: "Blue", modifier: "NOT_EQUALS" },
      tattoos: { value: "arm", modifier: "INCLUDES" }, measurements: { value: "34D-26-36", modifier: "EQUALS" }, career_start: { value: "2015-01-01", modifier: "GREATER_THAN" },
    }, ["FEMALE"])!;
    assert.equal(q.sort, "rating:desc");
    assert.deepEqual(q.facets, { heightCm: ["171..400"], pHair: ["Blonde"], tattoos: ["arm"], cup: ["D"], careerStart: ["2016..9999"], gender: ["Female"] });
    assert.deepEqual(q.excludeFacets, { pEyes: ["Blue"], inLibrary: ["no"] }, "and those with no Scene in the library");
    const byHeight = catalogueQuery({ sort: "height", direction: "ASC" }, {}, [])!;
    assert.deepEqual(byHeight.facets, { heightCm: ["1..400"] }, "no height, no place in a height sort");
  });

  it("asks the catalogue for fields left empty, instead of leaving them to StashDB (ether#807)", () => {
    const q = catalogueQuery({ sort: "birthdate" }, {
      height_cm: { value: 0, modifier: "IS_NULL" }, birthdate: { value: "", modifier: "IS_NULL" }, career_end: { value: "", modifier: "IS_NULL" },
      hair_color: { value: "", modifier: "NOT_NULL" },
    }, ["FEMALE"])!;
    assert.deepEqual(q.empty, { heightCm: true, birthdate: true, careerEnd: true, pHair: false });
    assert.deepEqual(q.facets, { birthYear: ["1..9999"], gender: ["Female"] });
    const unknownAge = catalogueQuery({ sort: "name" }, { age: { value: 0, modifier: "IS_NULL" } }, [])!;
    assert.deepEqual(unknownAge.empty, { birthYear: true });
    const noGender = catalogueQuery({ sort: "name" }, { gender: { modifier: "IS_NULL" } }, ["FEMALE"])!;
    assert.deepEqual(noGender.empty, { gender: true });
    assert.equal(noGender.facets, undefined, "the genders shown are not asked beside \"no gender\"");
    const unbornSort = catalogueQuery({ sort: "birthdate" }, { birth_year: { value: 0, modifier: "IS_NULL" } }, [])!;
    assert.equal(unbornSort.facets, undefined, "a sort's own field is not required when it is asked empty");
  });

  it("leaves Studios, Tags, random orders and the like to StashDB", () => {
    assert.equal(catalogueQuery({ sort: "name" }, { studios: { value: ["s"], modifier: "INCLUDES" } }, []), null);
    assert.equal(catalogueQuery({ sort: "random_123" }, {}, []), null);
    assert.equal(catalogueQuery({ sort: "weight" }, {}, []), null);
  });
});

describe("the Performers screen from the catalogue", () => {
  it("sorts by height and filters by what StashDB ignores, with exact counts and pages", async () => {
    const heights = [150, 182, 165, 175, 160, 190, 171, 168];
    const all = heights.map((h, i) => performer({ height: h, hair_color: i % 2 ? "BLONDE" : "BRUNETTE", tattoos: i % 3 ? null : [{ location: "arm", description: null }] }));
    all.push(performer());
    const { host } = await imported(all);
    (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: etherBrowse(host.storedItems(PERFORMER_KIND)).browse };
    const ask = async (variables: Record<string, unknown>) => (await answer(host, { operationName: "FindPerformers", variables }, { names: async () => [] })) as { data?: any; errors?: { message: string }[] };
    const tall = await ask({ filter: { sort: "height", direction: "DESC", per_page: 3, page: 1 } });
    assert.equal(tall.errors, undefined, JSON.stringify(tall.errors));
    assert.deepEqual(tall.data.findPerformers.performers.map((p: { height_cm: number }) => p.height_cm), [190, 182, 175]);
    assert.equal(tall.data.findPerformers.count, 8, "the one with no height is left out of a height sort");
    const page2 = await ask({ filter: { sort: "height", direction: "DESC", per_page: 3, page: 2 } });
    assert.deepEqual(page2.data.findPerformers.performers.map((p: { height_cm: number }) => p.height_cm), [171, 168, 165]);
    const blondeTall = await ask({ filter: { sort: "name", per_page: 20 }, performer_filter: { hair_color: { value: "Blonde", modifier: "EQUALS" }, height_cm: { value: 170, modifier: "GREATER_THAN" } } });
    assert.deepEqual(blondeTall.data.findPerformers.performers.map((p: { height_cm: number }) => p.height_cm).sort(), [175, 182, 190]);
    const inked = await ask({ filter: { per_page: 20 }, performer_filter: { tattoos: { value: "", modifier: "NOT_NULL" } } });
    assert.equal(inked.data.findPerformers.count, 3);
    const busy = await ask({ filter: { per_page: 20 }, performer_filter: { scene_count: { value: 1, modifier: "GREATER_THAN" } } });
    assert.equal(busy.data.findPerformers.count, 0, "every one here has a single Scene");
    const one = await ask({ filter: { per_page: 3 }, performer_filter: { scene_count: { value: 1, modifier: "EQUALS" } } });
    assert.deepEqual([one.data.findPerformers.count, one.data.findPerformers.performers.length], [9, 3]);
    await host.kv.put(PERFORMERS_STATE_KEY, "{}");
  });
});

describe("Performers with no Scene in the library", () => {
  async function library(all: StashPerformer[], sceneCast: string[][]) {
    const { host, db } = await imported(all);
    host.kinds!.upsert("scene", sceneCast.map((ids, i) => ({ id: `s${i}`, level: "scene", title: `Scene ${i}`, fields: { performerIds: ids } })));
    // Due now.
    await host.kv.put(PERFORMERS_STATE_KEY, JSON.stringify({ ...(await readPerformersState(host))!, presenceAt: undefined }));
    return { host, db };
  }
  const mark = (host: MemoryHost, id: string) => (host.storedItems(PERFORMER_KIND).find((i) => i.id === id)!.fields as Record<string, unknown>).inLibrary;
  const run = async (host: MemoryHost, db: StashDB, at: number) => {
    let step;
    do step = await performersStep(host, at, db, 0);
    while (!step.done);
    return step;
  };

  it("are marked by the full check, and only they are written", async () => {
    const all = [performer(), performer(), performer({ scene_count: 0 }), performer()];
    const { host, db } = await library(all, [[all[0]!.id], [all[0]!.id, "a-man"], [all[3]!.id]]);
    assert.equal(await performersWanted(host, NOW + 1000), true);
    const written: string[] = [];
    const kinds = host.kinds!;
    (host as unknown as { kinds: unknown }).kinds = { ...kinds, upsert: (k: string, items: { id: string }[]) => (k === PERFORMER_KIND && written.push(...items.map((i) => i.id)), kinds.upsert(k, items as never)) };
    const step = await run(host, db, NOW + 1000);
    assert.equal(step.progress, "1 Performer shown or hidden to match the Scenes in the Catalogue.");
    assert.match(host.logs.at(-1)!, /1 changed; 2 hidden/);
    assert.deepEqual(written, [all[1]!.id], "the one StashDB counts none for was marked when imported");
    assert.equal(mark(host, all[1]!.id), "no");
    assert.equal(mark(host, all[2]!.id), "no");
    assert.equal(mark(host, all[0]!.id), undefined, "in the library: left as it was");
    assert.deepEqual([...(await readHidden(host))!].sort(), [all[1]!.id, all[2]!.id].sort());
    assert.equal(await performersWanted(host, NOW + 6 * 60_000), false, "not again until it is due (`fullCheckDue`)");
  });

  it("are shown again when the catalogue writes a Scene of theirs, without a full check", async () => {
    const all = [performer(), performer()];
    const { host, db } = await library(all, [[all[0]!.id]]);
    await run(host, db, NOW + 1000);
    assert.equal(mark(host, all[1]!.id), "no");
    const reads = host.calls.items;
    await noteScenePerformers(host, [{ id: "s9", level: "scene", title: "New", fields: { performerIds: [all[1]!.id, all[0]!.id] } }]);
    const later = NOW + 6 * 60_000;
    assert.equal(await performersWanted(host, later), true);
    const step = await run(host, db, later);
    assert.equal(step.progress, "1 Performer with new Scenes shown again.");
    assert.match(host.logs.at(-1)!, /Showed 1 Performer/);
    assert.equal(mark(host, all[1]!.id), "yes");
    assert.equal((await readHidden(host))!.has(all[1]!.id), false);
    assert.equal(host.calls.items, reads, "no walk of the library");
  });

  it("are passed over one at a time when showing them again keeps running out of time, and the sync is not disturbed", async () => {
    // Live, 2026-12-06: a Performer to show again whose read timed out at every try.
    const all = [performer(), performer(), performer()];
    const { host, db } = await library(all, [[all[0]!.id]]);
    await run(host, db, NOW + 1000);
    const slow = all[1]!.id;
    await noteScenePerformers(host, [{ id: "s9", level: "scene", title: "New", fields: { performerIds: [slow, all[2]!.id] } }]);
    const stuckDb = { ...db, performer: async (id: string) => {
      if (id === slow) throw new Error("host call http.fetch exceeded its 30 s deadline");
      return db.performer(id);
    } } as unknown as StashDB;
    const later = NOW + 6 * 60_000;
    const steps = [];
    for (let i = 0; i < STUCK_TRIES * 2 + 2; i++) {
      const step = await performersStep(host, later + i, stuckDb, 0);
      steps.push(step);
      if (step.done) break;
    }
    const s = (await readPerformersState(host))!;
    assert.equal(s.syncPage, undefined, "the sync's page is not passed over for a Performer's read");
    assert.equal(s.stuck, undefined);
    assert.equal(mark(host, all[2]!.id), "yes", "the other is shown again");
    assert.equal(mark(host, slow), "no", "the one that kept running out of time stays hidden");
    assert.equal(await performersWanted(host, later + 60_000), false, "nothing left: not wanted again until a sync is due");
    assert.ok(host.logs.some((l) => l.includes(slow) && /deadline/.test(l)), `the passed-over Performer and why are logged: ${host.logs.join(" | ")}`);
  });

  it("count every Performer shown again over the run in its closing line, not only the last call's", async () => {
    const all = Array.from({ length: 8 }, () => performer());
    const { host, db } = await library(all, [[all[0]!.id]]);
    await run(host, db, NOW + 1000);
    await noteScenePerformers(host, [{ id: "s9", level: "scene", title: "New", fields: { performerIds: all.slice(1).map((p) => p.id) } }]);
    const step = await run(host, db, NOW + 6 * 60_000);
    assert.equal(step.progress, "7 Performers with new Scenes shown again.");
    assert.match(host.logs.at(-1)!, /Showed 7 Performers/);
  });

  it("are passed over when their write keeps failing, while the others in the same write are shown", async () => {
    const all = [performer(), performer(), performer()];
    const { host, db } = await library(all, [[all[0]!.id]]);
    await run(host, db, NOW + 1000);
    const bad = all[1]!.id;
    await noteScenePerformers(host, [{ id: "s9", level: "scene", title: "New", fields: { performerIds: [bad, all[2]!.id] } }]);
    const kinds = host.kinds!;
    (host as unknown as { kinds: unknown }).kinds = { ...kinds, upsert: async (k: string, items: { id: string }[]) => {
      if (items.some((i) => i.id === bad)) throw new Error("field value too long");
      return kinds.upsert(k, items as never);
    } };
    const later = NOW + 6 * 60_000;
    let step;
    for (let i = 0; i < STUCK_TRIES * 3; i++) {
      step = await performersStep(host, later + i, db, 0);
      if (step.done) break;
    }
    assert.equal(step!.done, true);
    assert.equal(mark(host, all[2]!.id), "yes");
    assert.equal(mark(host, bad), "no");
    assert.equal(await performersWanted(host, later + 60_000), false);
    assert.ok(host.logs.some((l) => l.includes(bad) && /too long/.test(l)));
  });

  it("pass over the sync's first page when its writes keep running out of time, and the sync still finishes", async () => {
    const { host, db } = await imported(Array.from({ length: PAGE + 5 }, () => performer()));
    const later = NOW + 7_200_000;
    // Every Performer changed since: the sync reads page 1, then page 2.
    const changed = { ...db, performers: async (q: DirectoryQuery) => {
      const r = await db.performers(q);
      return { ...r, performers: r.performers.map((p) => ({ ...p, updated: new Date(later - 1000).toISOString() })) };
    } } as unknown as StashDB;
    let failing = STUCK_TRIES;
    const kinds = host.kinds!;
    (host as unknown as { kinds: unknown }).kinds = { ...kinds, upsert: async (k: string, items: unknown[]) => {
      if (failing-- > 0) throw new Error("host call kinds.upsert exceeded its 30 s deadline");
      return kinds.upsert(k, items as never);
    } };
    let step;
    for (let i = 0; i < STUCK_TRIES * 4; i++) {
      step = await performersStep(host, later + i, changed, 0);
      if (step.done) break;
    }
    assert.equal(step!.done, true, "the sync finished");
    const s = (await readPerformersState(host))!;
    assert.deepEqual([s.syncPage, s.lastRunAt], [undefined, later], "its start is kept");
    assert.equal(await performersWanted(host, later + 60_000), false);
  });

  it("stop the run when the full check's writes keep running out of time, and pass over no sync page", async () => {
    const all = [performer(), performer()];
    const { host, db } = await library(all, [[all[0]!.id]]);
    const kinds = host.kinds!;
    (host as unknown as { kinds: unknown }).kinds = { ...kinds, upsert: async () => {
      throw new Error("host call kinds.upsert exceeded its 30 s deadline");
    } };
    const steps = [];
    for (let i = 0; i < STUCK_TRIES * 4; i++) {
      steps.push(await performersStep(host, NOW + 1000 + i, db, 0));
      if (steps.at(-1)!.done) break;
    }
    assert.equal(steps.at(-1)!.done, true);
    assert.match(steps.at(-1)!.progress, /Stopped/);
    const s = (await readPerformersState(host))!;
    assert.deepEqual([s.syncPage, s.stuck], [undefined, undefined]);
  });

  it("are checked in full again after a walk of every Scene, and monthly", async () => {
    const presenceAt = NOW;
    assert.equal(fullCheckDue(undefined, presenceAt, undefined, NOW + 86_400_000), false);
    assert.equal(fullCheckDue(undefined, presenceAt, new Date(NOW + 1000).toISOString(), NOW + 2000), true, "after a full walk");
    assert.equal(fullCheckDue(undefined, presenceAt, new Date(NOW - 1000).toISOString(), NOW + 2000), false, "a full walk before the check");
    assert.equal(fullCheckDue(undefined, presenceAt, undefined, NOW + 30 * 86_400_000), true, "a month on");
    assert.equal(fullCheckDue(undefined, undefined, undefined, NOW), true, "never run");
  });

  it("are shown by the full check when the library has Scenes of theirs, whatever StashDB counts", async () => {
    const stale = performer({ scene_count: 0 });
    const { host, db } = await library([stale], [[stale.id]]);
    assert.equal(mark(host, stale.id), "no", "written hidden: StashDB counts none");
    await run(host, db, NOW + 1000);
    assert.equal(mark(host, stale.id), "yes");
    assert.equal((await readHidden(host))!.size, 0);
  });

  it("are marked as written by an import or sync, from the hidden list", () => {
    const p = performer();
    assert.equal((performerToItem(p, new Set([p.id])).fields as Record<string, unknown>).inLibrary, "no");
    assert.equal((performerToItem(p, new Set()).fields as Record<string, unknown>).inLibrary, undefined);
    assert.equal((performerToItem(p).fields as Record<string, unknown>).inLibrary, undefined, "no check yet: shown");
    assert.equal((performerToItem({ ...p, scene_count: 0 }).fields as Record<string, unknown>).inLibrary, "no");
  });

  it("are left out of a list StashDB answers, but not of the Viewer's starred ones", async () => {
    const shownP = performer();
    const hiddenP = performer();
    const host = new MemoryHost();
    (host as unknown as { settings: unknown }).settings = { get: () => ({ importPerformers: true }) };
    await host.kv.put("performers/hidden", JSON.stringify([hiddenP.id]));
    const db = stashdb([shownP, hiddenP]);
    const random = await findPerformers(host, db, { page: 1, per_page: 25, sort: "random_7" });
    assert.deepEqual(random.performers.map((p: { id: string }) => p.id), [shownP.id]);
    const starred = await findPerformers(host, db, { page: 1, per_page: 25 }, { filter_favorites: true }, { starred: [hiddenP.id] });
    assert.deepEqual(starred.performers.map((p: { id: string }) => p.id), [hiddenP.id]);
  });

  it("are left out of the Performers screen", async () => {
    const q = catalogueQuery({ sort: "name" }, {}, ["FEMALE"])!;
    const host = new MemoryHost();
    const a = performer();
    const b = performer();
    host.kinds!.upsert(PERFORMER_KIND, [performerToItem(a), performerToItem(b, new Set([b.id]))]);
    const page = etherBrowse(host.storedItems(PERFORMER_KIND)).browse(PERFORMER_KIND, { ...q, limit: 10 });
    assert.deepEqual(page.items.map((i) => i.id), [a.id]);
  });
});

describe("a search of the Performer catalogue with a sort (#155)", () => {
  it("comes in the sort asked, not Ether's search order, which ignores sort", async () => {
    const host = new MemoryHost();
    const [a, b, c] = [performer(), performer(), performer()];
    a.name = "Riley Zed";
    b.name = "Riley Abbott";
    c.name = "Riley Moon";
    const items = [a, b, c].map((p) => performerToItem(p));
    const asked: Record<string, unknown>[] = [];
    // Ether's text search: its own order whatever `sort` says.
    (host as unknown as { kinds: unknown }).kinds = {
      ...host.kinds,
      browse: (_k: string, q: Record<string, unknown>) => (asked.push(q), { items, total: items.length }),
    };
    const q = catalogueQuery({ q: "riley", sort: "name", direction: "ASC" }, {}, [])!;
    const { cataloguePage } = await import("../src/stash/performer-catalogue.ts");
    assert.deepEqual((await cataloguePage(host, q, 1, 25)).performers.map((p) => p.name), ["Riley Abbott", "Riley Moon", "Riley Zed"]);
    const desc = catalogueQuery({ q: "riley", sort: "name", direction: "DESC" }, {}, [])!;
    const page2 = await cataloguePage(host, desc, 2, 2);
    assert.deepEqual([page2.count, page2.performers.map((p) => p.name)], [3, ["Riley Abbott"]]);
    assert.equal(asked.every((x) => x.query === "riley" && x.sort === undefined), true, JSON.stringify(asked));
    const relevance = catalogueQuery({ q: "riley" }, {}, [])!;
    assert.equal(relevance.sort, undefined, "no sort asked: Ether's order");
  });
});

describe("opt-in Performer catalogue (off by default)", () => {
  it("does not want, schedule, run, or read the Performer catalogue when importPerformers is unset or false", async () => {
    for (const settings of [{}, { importPerformers: false }]) {
      const host = new MemoryHost();
      host.secrets.set(API_KEY_SECRET, "key");
      (host as unknown as { settings: unknown }).settings = { get: () => settings };
      const db = stashdb([performer()]);
      assert.equal(await performersWanted(host, NOW), false);
      assert.equal(await performersDueAt(host), null);
      assert.equal(await runPerformersNow(host), false);
      const step = await performersStep(host, NOW, db, 0);
      assert.equal(step.done, true);
      assert.match(step.progress, /off \(available on The whole of StashDB\)/i);
      assert.equal(db.asked.length, 0);
      assert.equal(await performersReady(host), false);
    }
  });

  it("queries StashDB live, ignores stale performers/hidden, leaves state untouched, and points to StashDB's Performers when toggled off after an import", async () => {
    const shownP = performer({ name: "Alpha Shown" });
    const hiddenP = performer({ name: "Beta Hidden" });
    const { host, db } = await imported([shownP, hiddenP]);
    await host.kv.put("performers/hidden", JSON.stringify([hiddenP.id]));
    const itemsBefore = host.storedItems(PERFORMER_KIND).length;
    const stateBefore = { ...(await readPerformersState(host))!, stuck: 2 };
    await host.kv.put(PERFORMERS_STATE_KEY, JSON.stringify(stateBefore));

    // Toggle off after import finished: stored items/state stay intact, but runtime uses live StashDB.
    (host as unknown as { settings: unknown }).settings = { get: () => ({ stashdbScope: "whole", importPerformers: false, listGenders: ["FEMALE"] }) };
    assert.equal(await performersWanted(host, NOW + 3_600_000), false);
    assert.equal(await performersDueAt(host), null);
    assert.equal(await runPerformersNow(host), false);
    const step = await performersStep(host, NOW + 3_600_000, db, 0);
    assert.equal(step.done, true);
    assert.equal((await readPerformersState(host))?.stuck, 2, "performers/state untouched");
    assert.equal(await performersReady(host), false);
    assert.equal(host.storedItems(PERFORMER_KIND).length, itemsBefore);
    assert.equal((await readPerformersState(host))?.importedAt, stateBefore.importedAt);

    db.asked.length = 0;
    const res = await findPerformers(host, db, { page: 1, per_page: 25, sort: "name" }, {}, undefined, ["FEMALE"]);
    assert.ok(db.asked.length > 0, "queried StashDB live");
    assert.deepEqual(res.performers.map((p: { id: string }) => p.id).sort(), [shownP.id, hiddenP.id].sort(), "stale performers/hidden ignored");

    await assert.rejects(
      () => findPerformers(host, db, { page: 1, per_page: 25 }, { hair_color: { value: "Blonde", modifier: "EQUALS" } }),
      /StashDB's Performers/,
    );
  });

  it("stays off on non-whole Scopes even when importPerformers is true", async () => {
    for (const scope of [{ stashdbScope: "fromYear" }, { stashdbScope: "fromYear", importFromYear: 2025 }, { stashdbScope: "recent", recentDays: 30 }]) {
      const p = performer({ name: "Alpha Live" });
      const host = new MemoryHost();
      host.secrets.set(API_KEY_SECRET, "key");
      (host as unknown as { settings: unknown }).settings = { get: () => ({ ...scope, importPerformers: true, listGenders: ["FEMALE"] }) };
      const db = stashdb([p]);
      assert.equal(await performersWanted(host, NOW), false);
      assert.equal(await performersDueAt(host), null);
      assert.equal(await runPerformersNow(host), false);
      assert.equal(await performersReady(host), false);
      const step = await performersStep(host, NOW, db, 0);
      assert.equal(step.done, true);
      assert.match(step.progress, /The whole of StashDB/);
      assert.equal(db.asked.length, 0);
      const res = await findPerformers(host, db, { page: 1, per_page: 25, sort: "name" }, {}, undefined, ["FEMALE"]);
      assert.ok(db.asked.length > 0, "queried StashDB live");
      assert.deepEqual(res.performers.map((x: { id: string }) => x.id), [p.id]);
    }
  });
});
