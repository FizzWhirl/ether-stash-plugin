// ThePornDB's Recent days walked again (the Owner's decision, 2026-12-19): ThePornDB fills a day
// in over weeks (2026-12-18 listed 539 Scenes a day after it ended; 2026-11-18 listed 3,610 a month
// on), so each day the window imports is walked again when it is 7 days old and again at 30 days,
// keeping what was added since. A Scene already held is not written again; the same filters apply,
// with gap-fill on a both-keys install. The re-walks are level 3, after the window's own days,
// newest first. Driven through Background work, ThePornDB's fake answering, the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { handle } from "../src/plugin.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { httpOf } from "../src/testing/memory-host.ts";
import { STATUS_PAGE, type StatusPage } from "../src/status/page.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { runBackgroundWork, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { thePornDBWideningTask } from "../src/theporndb/widening.ts";
import { FIRST, QUEUE } from "../src/work/chooser.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const site = (n: number, name: string, network?: TpdbSite): TpdbSite => ({
  uuid: tpdbUuid(n, 1), id: n, parent_id: network?.id ?? null, network_id: network?.id ?? null, name, url: null,
  ...(network ? { network, parent: network } : {}),
});
const meadow = site(12, "Meadow Films");
const clips = site(20, "ClipHub");
const creatorA = site(21, "ClipHub: anna", clips);
const creatorB = site(22, "ClipHub: bella", clips);

let next = 1;
/** A Scene of `on` dated `day`, added to ThePornDB a month before T0. */
function scene(on: TpdbSite, day: string): TpdbScene {
  const n = next++;
  return { ...tpdbScene(n, day, T0 - 30 * DAY), created: new Date(T0 - 30 * DAY).toISOString(), site: on };
}

/** Meadow's one Scene a day on each of the 40 days before T0. */
function world(settings: Record<string, unknown> = {}) {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.scenes = Array.from({ length: 40 }, (_, i) => scene(meadow, dayOf(T0 - (i + 1) * DAY)));
  tpdb.sites = [meadow, clips, creatorA, creatorB];
  const w = thePornDBInstall(tpdb);
  const saved: Record<string, unknown> = { hintProviders: false, theporndbRecentDays: 7, ...settings };
  (w.h as unknown as { settings: unknown }).settings = { get: () => saved };
  const written: string[] = [];
  const upsert = w.h.kinds!.upsert.bind(w.h.kinds);
  w.h.kinds!.upsert = (kind, items) => {
    written.push(...items.map((i) => i.id));
    return upsert(kind, items);
  };
  return { w, saved, written };
}

type Install = ReturnType<typeof thePornDBInstall>;
const keptIds = (w: Install) => new Set(w.kept().map((i) => i.id));
const idOf = (s: TpdbScene) => `tpdb-${s.id}`;
const scenesAsked = (w: Install, from = 0) =>
  w.tpdb.received.slice(from).map((r) => new URL(r.url)).filter((u) => u.pathname === "/scenes" && u.searchParams.has("date")).map((u) => u.searchParams.get("date"));
const daysAsked = (w: Install, from = 0) => [...new Set(scenesAsked(w, from))];
type Row = { key: string; label: string; value: string };
const newScenesRow = async (w: Install) =>
  (((await handle({ method: "GET", path: STATUS_PAGE }, w.h)).body as unknown as StatusPage).data.catalogue as Row[]).find((r) => r.key === "new-scenes")?.value;

/** Background work run at noon on each day from `from` to `to` days after T0, inclusive. */
async function daily(w: Install, from: number, to: number): Promise<void> {
  for (let d = from; d <= to; d++) {
    mock.timers.setTime(Math.max(Date.now(), T0 + d * DAY));
    await runBackgroundWork(w);
  }
}

describe("ThePornDB's Recent days walked again", () => {
  it("walks each day again at 7 and at 30 days old, keeping what ThePornDB added since, and no more", withClock(T0, async () => {
    // A Rolling window longer than 30 days: a Scene dated a month ago is still kept.
    const { w } = world({ keepUntouchedDays: 40 });
    await runBackgroundWork(w);
    const yesterday = dayOf(T0 - DAY);
    const lateAt3 = scene(meadow, yesterday);
    const lateAt20 = scene(meadow, yesterday);
    const lateAt40 = scene(meadow, yesterday);
    w.tpdb.scenes.push(lateAt3);
    let asked = w.tpdb.received.length;
    await daily(w, 1, 5);
    assert.ok(!scenesAsked(w, asked).includes(yesterday), "not walked again before it is 7 days old");
    assert.ok(!keptIds(w).has(idOf(lateAt3)));
    await daily(w, 6, 6);
    assert.ok(scenesAsked(w, asked).includes(yesterday), "walked again at 7 days old");
    assert.ok(keptIds(w).has(idOf(lateAt3)), "a Scene added since is kept");
    w.tpdb.scenes.push(lateAt20);
    asked = w.tpdb.received.length;
    await daily(w, 7, 28);
    assert.ok(!scenesAsked(w, asked).includes(yesterday), "not walked between 7 and 30 days old");
    await daily(w, 29, 29);
    assert.ok(scenesAsked(w, asked).includes(yesterday), "walked again at 30 days old");
    assert.ok(keptIds(w).has(idOf(lateAt20)));
    w.tpdb.scenes.push(lateAt40);
    asked = w.tpdb.received.length;
    await daily(w, 30, 45);
    assert.ok(!scenesAsked(w, asked).includes(yesterday), "never a third time");
    assert.ok(!keptIds(w).has(idOf(lateAt40)));
  }));

  it("walks a day again at 30 days old only while the Rolling window is longer than 30 days (#67)", withClock(T0, async () => {
    const { w, saved } = world({ keepUntouchedDays: 30 });
    await runBackgroundWork(w);
    const yesterday = dayOf(T0 - DAY);
    let asked = w.tpdb.received.length;
    await daily(w, 6, 6);
    assert.ok(scenesAsked(w, asked).includes(yesterday), "walked again at 7 days old");
    asked = w.tpdb.received.length;
    await daily(w, 7, 29);
    assert.ok(!scenesAsked(w, asked).includes(yesterday), "not at 30: what it brought would be removed as it came");
    saved.keepUntouchedDays = 31;
    asked = w.tpdb.received.length;
    await daily(w, 30, 30);
    assert.ok(scenesAsked(w, asked).includes(yesterday), "the window raised past 30 days, the day is walked again, a day late");
  }));

  it("writes no Scene it already holds again", withClock(T0, async () => {
    const { w, written } = world();
    await runBackgroundWork(w);
    const yesterday = dayOf(T0 - DAY);
    const held = w.tpdb.scenes.find((s) => s.date === yesterday)!;
    assert.equal(written.filter((id) => id === idOf(held)).length, 1);
    const late = scene(meadow, yesterday);
    w.tpdb.scenes.push(late);
    const from = written.length;
    await daily(w, 6, 6);
    assert.deepEqual(written.slice(from).filter((id) => id === idOf(held) || id === idOf(late)), [idOf(late)], "only the new Scene is written");
  }));

  it("keeps the same filters: a creator site's Scene added since is left out", withClock(T0, async () => {
    const { w } = world();
    await runBackgroundWork(w);
    const yesterday = dayOf(T0 - DAY);
    const creators = [scene(creatorA, yesterday), scene(creatorB, yesterday)];
    w.tpdb.scenes.push(...creators);
    await daily(w, 6, 6);
    assert.ok(creators.every((s) => !keptIds(w).has(idOf(s))));
  }));

  it("walks the window's new day first, then the days due again, newest first", withClock(T0, async () => {
    const { w } = world({ theporndbRecentDays: 14 });
    await runBackgroundWork(w);
    // Seven days on, the days first walked at 1 to 6 days old are due again, after the 7 days that
    // ended meanwhile; the day first walked at 7 days old waits for 30.
    const asked = w.tpdb.received.length;
    mock.timers.setTime(T0 + 7 * DAY);
    await runBackgroundWork(w);
    const newDays = Array.from({ length: 7 }, (_, i) => dayOf(T0 + (6 - i) * DAY));
    const again = Array.from({ length: 6 }, (_, i) => dayOf(T0 - (i + 1) * DAY));
    assert.deepEqual(daysAsked(w, asked), [...newDays, ...again]);
  }));

  it("is level 3 work, even on a ThePornDB-only install", withClock(T0, async () => {
    const { w } = world();
    assert.equal(await thePornDBWideningTask.wanted(w.h, T0), FIRST, "the first week is level 1");
    await runBackgroundWork(w);
    await daily(w, 1, 1);
    assert.equal(await thePornDBWideningTask.wanted(w.h, Date.now()), null, "nothing left that day");
    // The next day: its own day walked (one page, empty), then only the day 7 days old is due.
    const at = T0 + 2 * DAY;
    mock.timers.setTime(at);
    assert.equal((await thePornDBWideningTask.step(w.h, at, undefined)).done, false);
    assert.deepEqual(daysAsked(w).at(-1), dayOf(T0 + DAY));
    assert.equal(await thePornDBWideningTask.wanted(w.h, at), QUEUE);
  }));

  it("gives a day already older than 30 days when the days were raised only its first walk", withClock(T0, async () => {
    const { w, saved } = world();
    await runBackgroundWork(w);
    saved.theporndbRecentDays = 40;
    await runBackgroundWork(w);
    const old = dayOf(T0 - 35 * DAY);
    const late = scene(meadow, old);
    w.tpdb.scenes.push(late);
    const asked = w.tpdb.received.length;
    await daily(w, 1, 10);
    assert.ok(!scenesAsked(w, asked).includes(old));
    assert.ok(!keptIds(w).has(idOf(late)));
  }));

  it("the Status page says how many days were walked again", withClock(T0, async () => {
    const { w } = world();
    await runBackgroundWork(w);
    assert.equal(await newScenesRow(w), "7 of 7 days, 7 Scenes kept");
    // The days 6 and 5 days old are 7 days old over the next two days.
    w.tpdb.scenes.push(scene(meadow, dayOf(T0 - 6 * DAY)));
    await daily(w, 1, 2);
    assert.equal(await newScenesRow(w), "7 of 7 days, 8 Scenes kept; 2 days checked again");
  }));
});

describe("ThePornDB's Recent days walked again with StashDB's key too", () => {
  it("keeps what ThePornDB added since that StashDB lacks", withClock(T0, async () => {
    const { w } = world();
    const stashdb = stashdbFetch(new FakeStashDB());
    const tpdb = w.tpdb;
    (w.h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => (request.url.startsWith("https://api.theporndb.net/") ? tpdb.fetch(request) : stashdb(request)));
    w.h.secrets.set(API_KEY_SECRET, "key");
    await runBackgroundWork(w);
    const late = scene(meadow, dayOf(T0 - DAY));
    w.tpdb.scenes.push(late);
    await daily(w, 6, 6);
    assert.ok(keptIds(w).has(idOf(late)));
    assert.equal(await thePornDBWideningTask.wanted(w.h, Date.now()), null);
  }));
});
