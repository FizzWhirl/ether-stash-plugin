// Widening a ThePornDB-only install (#10): the Owner's Studios to always import have their whole
// history imported, and a window of the last N days of new releases imports every Scene of those
// days but creator sites', rolling forward daily without dropping what it kept. Both are off by
// default. Driven through `handle`, ThePornDB's fake answering over the host's HTTP, the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { handle } from "../src/plugin.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { runBackgroundWork, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbScene, TpdbSite } from "../src/theporndb/client.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const site = (n: number, name: string, network?: TpdbSite): TpdbSite => ({
  uuid: tpdbUuid(n, 1), id: n, parent_id: network?.id ?? null, network_id: network?.id ?? null, name, url: null,
  ...(network ? { network, parent: network } : {}),
});
const network = site(10, "Blue Network");
const harbour = site(11, "Harbour Studio", network);
const meadow = site(12, "Meadow Films");
const clips = site(20, "ClipHub");
const creatorA = site(21, "ClipHub: anna", clips);
const creatorB = site(22, "ClipHub: bella", clips);

let next = 1;
/** A Scene of `on`, dated `daysAgo` days before T0. */
function scene(on: TpdbSite, daysAgo: number): TpdbScene {
  const n = next++;
  return { ...tpdbScene(n, dayOf(T0 - daysAgo * DAY), T0 - 30 * DAY), created: new Date(T0 - 30 * DAY).toISOString(), site: on };
}

/** Harbour's 80 Scenes over 160 days (four pages), Meadow's one a day for 10 days, two creators' one a day. */
function world(settings: Record<string, unknown> = {}) {
  const tpdb = new FakeThePornDB(() => Date.now());
  const harbours = Array.from({ length: 80 }, (_, i) => scene(harbour, 2 * i + 1));
  const meadows = Array.from({ length: 10 }, (_, i) => scene(meadow, i));
  const creators = Array.from({ length: 10 }, (_, i) => [scene(creatorA, i), scene(creatorB, i)]).flat();
  tpdb.scenes = [...harbours, ...meadows, ...creators];
  tpdb.sites = [network, harbour, meadow, clips, creatorA, creatorB];
  const w = thePornDBInstall(tpdb);
  let saved: Record<string, unknown> = { hintProviders: false, recentDays: 0, ...settings };
  (w.h as unknown as { settings: unknown }).settings = { get: () => saved };
  const set = (more: Record<string, unknown>) => void (saved = { ...saved, ...more });
  return { w, set, harbours, meadows, creators };
}

const keptIds = (w: ReturnType<typeof thePornDBInstall>) => new Set(w.kept().map((i) => i.id));
const idOf = (s: TpdbScene) => `tpdb-${s.id}`;
/** A picked Studio as Ether saves it: the picker's value, JSON `{id, name}`. */
const picked = (s: TpdbSite) => JSON.stringify({ id: `tpdb-${s.uuid}`, name: s.name });

async function options(w: ReturnType<typeof thePornDBInstall>, key: string, q: string) {
  const r = await handle({ method: "GET", path: `/ether/options/${key}`, query: { q } }, w.h);
  assert.equal(r.status, 200);
  return (typeof r.body === "string" ? JSON.parse(r.body) : r.body) as { value: string; label: string; hint?: string }[];
}

describe("Studios to always import", () => {
  it("imports a Studio on the list, its whole history", withClock(T0, async () => {
    const { w, harbours, meadows } = world({ alwaysImportStudios: [picked(network)] });
    await runBackgroundWork(w);
    const kept = keptIds(w);
    assert.ok(harbours.every((s) => kept.has(idOf(s))), "every Scene of the network's studio");
    assert.ok(!meadows.some((s) => kept.has(idOf(s))), "no other Studio's");
    assert.equal(w.tpdb.tooMany, 0);
  }));

  it("stops walking a Studio taken off the list (what it kept is ordinary then: the Rolling window's, #67)", withClock(T0, async () => {
    const { w, set } = world({ alwaysImportStudios: [picked(network)] });
    await runBackgroundWork(w, 3);
    const before = keptIds(w);
    assert.ok(before.size > 0 && before.size < 80, `part of the history first (${before.size})`);
    set({ alwaysImportStudios: [] });
    mock.timers.setTime(Date.now() + 60 * 60_000);
    await runBackgroundWork(w);
    const after = keptIds(w);
    assert.ok([...after].every((id) => before.has(id)), `the walk stopped: nothing more kept (${after.size})`);
  }));

  it("offers ThePornDB's Studios by name as the Owner types, while ThePornDB is busy too", withClock(T0, async () => {
    const { w } = world({ alwaysImportStudios: [picked(network)] });
    await runBackgroundWork(w, 3);
    // The Owner typing: each word asked at once, though the pool's turn was just taken.
    assert.deepEqual((await options(w, "alwaysImportStudios", "meadow")).map((o) => o.label), ["Meadow Films"]);
    const found = await options(w, "alwaysImportStudios", "harb");
    assert.deepEqual(found.map((o) => o.label), ["Harbour Studio"]);
    assert.deepEqual(JSON.parse(found[0]!.value), { id: `tpdb-${harbour.uuid}`, name: "Harbour Studio" });
    assert.equal(found[0]!.hint, "Part of Blue Network");
    assert.deepEqual(await options(w, "alwaysImportStudios", ""), []);
  }));
});

describe("A window of new releases", () => {
  it("imports the last N days but creator sites', and nothing older", withClock(T0, async () => {
    const { w, harbours, meadows, creators } = world({ recentDays: 3 });
    await runBackgroundWork(w);
    const kept = keptIds(w);
    // Up to yesterday: the window's days are walked once they are over.
    const inWindow = (s: TpdbScene) => s.date! >= dayOf(T0 - 3 * DAY) && s.date! <= dayOf(T0 - DAY);
    const want = [...harbours, ...meadows].filter(inWindow).map(idOf).sort();
    assert.ok(want.length >= 4);
    assert.deepEqual([...kept].sort(), want);
    assert.ok(!creators.some((s) => kept.has(idOf(s))), "creator sites left out");
    assert.equal(w.tpdb.tooMany, 0);
  }));

  it("rolls forward a day, the day that left the Recent days kept while the Rolling window keeps it", withClock(T0, async () => {
    const { w, meadows } = world({ recentDays: 2, keepUntouchedDays: 10 });
    await runBackgroundWork(w);
    const before = keptIds(w);
    const asked = w.tpdb.received.length;

    const today = tpdbScene(9000, dayOf(T0), T0);
    w.tpdb.scenes.push({ ...today, site: meadow });
    mock.timers.setTime(T0 + DAY);
    await runBackgroundWork(w);
    const after = keptIds(w);
    assert.ok([...before].every((id) => after.has(id)), "the day that left the Recent days stays within the Rolling window");
    assert.ok(after.has(`tpdb-${today.id}`), "the new day is imported");
    assert.ok(after.has(idOf(meadows[1]!)));
    const days = w.tpdb.received.slice(asked).map((r) => new URL(r.url).searchParams.get("date")).filter(Boolean);
    assert.deepEqual([...new Set(days)], [dayOf(T0)], "only the new day is asked");
  }));

  it("does nothing while both are off", withClock(T0, async () => {
    const { w } = world();
    await runBackgroundWork(w);
    assert.equal(keptIds(w).size, 0);
    assert.equal(w.tpdb.received.filter((r) => new URL(r.url).pathname.startsWith("/scenes")).length, 0);
  }));
});
