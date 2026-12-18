// The final review's fixes to ThePornDB's Background work (2026-12-19): a Viewer's ask ThePornDB
// answers with a lasting error fails alone; the sync runs whenever anything needs it, not only
// while ThePornDB Scenes are held; its reads of wanted histories are capped and taken in turn; a
// Favourite made before the token was saved is walked once it is. Driven as Ether drives it.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import type { HostFetchRequest } from "../src/host.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { HISTORY_PREFIX, wantHistory } from "../src/theporndb/history.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { PACE_KEY } from "../src/theporndb/client.ts";
import { statusPage } from "../src/status/page.ts";
import { askThePornDB, thePornDBStep } from "../src/theporndb/on-demand.ts";
import { readThePornDBSync, thePornDBSyncTask, WANTED_READS } from "../src/theporndb/sync.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;
const HOUR = 3_600_000;

const site = (n: number, name: string): TpdbSite => ({ uuid: tpdbUuid(n, 1), id: n, parent_id: null, network_id: null, name, url: null });
const harbour = site(11, "Harbour Studio");
function scene(n: number, on: TpdbSite, title: string, daysAgo: number): TpdbScene {
  return { ...tpdbScene(n, new Date(T0 - daysAgo * DAY).toISOString().slice(0, 10), T0 - 30 * DAY), title, site: on };
}

async function favourite(w: { h: ReturnType<typeof thePornDBInstall>["h"] }, id: string) {
  await stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id, favorite: true });
}

describe("a Viewer's ask ThePornDB answers with a lasting error", () => {
  it("fails alone, logged, and the next ask goes on", withClock(T0, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    tpdb.scenes = [scene(1, harbour, "Harbour Lights", 3)];
    tpdb.sites = [harbour];
    const w = thePornDBInstall(tpdb);
    // ThePornDB answers one search with a 422, as it does for words it will not search.
    (w.h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) =>
      new URL(request.url).searchParams.get("q") === "broken" ? { status: 422, headers: {}, body: "{}" } : tpdb.fetch(request));
    assert.ok(await askThePornDB(w.h, { kind: "search", term: "broken" }, Date.now()));
    mock.timers.setTime(Date.now() + 1000);
    assert.ok(await askThePornDB(w.h, { kind: "search", term: "Harbour" }, Date.now()));
    const first = await thePornDBStep(w.h, Date.now());
    assert.notEqual(first.failed, true, "not the task's failure");
    assert.match(first.progress, /failed: ThePornDB answered HTTP 422/);
    assert.ok(w.h.logs.some((l) => l.includes("ThePornDB answered HTTP 422")), "logged");
    await runBackgroundWork(w);
    assert.deepEqual(w.kept().map((i) => i.title), ["Harbour Lights"]);
  }));
});

describe("ThePornDB's sync with no ThePornDB Scene held", () => {
  it("reads a wanted history's newest page even when everything it kept was Merged or held by StashDB", withClock(T0, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    tpdb.sites = [harbour];
    const w = thePornDBInstall(tpdb);
    // A Favourite whose walk found nothing to keep (every Scene StashDB's): nothing held.
    await favourite(w, `tpdb-${harbour.uuid}`);
    await runBackgroundWork(w);
    assert.deepEqual(w.kept(), []);

    mock.timers.setTime(Date.now() + 10 * 60_000);
    tpdb.scenes.push({ ...scene(5, harbour, "Fresh Today", 0), created: new Date(Date.now()).toISOString(), last_updated: new Date(Date.now()).toISOString() });
    mock.timers.setTime(Date.now() + 2 * HOUR);
    await runBackgroundWork(w);
    assert.deepEqual(w.kept().map((i) => i.title), ["Fresh Today"]);
  }));

  it("asks ThePornDB nothing when nothing needs it", withClock(T0, async () => {
    const w = thePornDBInstall();
    mock.timers.setTime(Date.now() + 3 * HOUR);
    assert.equal(await thePornDBSyncTask.wanted(w.h, Date.now()), null);
    assert.equal(await thePornDBSyncTask.runNow(w.h, Date.now()), false);
  }));
});

describe("ThePornDB's sync's reads of wanted histories", () => {
  it(`reads at most ${WANTED_READS} a run, the next run going on from where the last stopped`, withClock(T0, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    const sites = Array.from({ length: WANTED_READS + 10 }, (_, i) => site(100 + i, `Studio ${i}`));
    tpdb.sites = sites;
    const w = thePornDBInstall(tpdb);
    for (const s of sites) await wantHistory(w.h, { kind: "studio", id: `tpdb-${s.uuid}` }, "always");
    // Every walk done: only the sync reads them.
    for (const key of await w.h.kv.list(HISTORY_PREFIX)) {
      const walk = JSON.parse((await w.h.kv.get(key))!) as Record<string, unknown>;
      await w.h.kv.put(key, JSON.stringify({ ...walk, done: true, doneAt: Date.now() }));
    }
    const read = () => new Set(tpdb.received.map((r) => new URL(r.url).searchParams.get("site_id")).filter((x) => x !== null));
    const step = async () => {
      for (let i = 0; i < 200; i++) {
        const s = await thePornDBSyncTask.step(w.h, Date.now(), undefined);
        mock.timers.setTime(Date.now() + Math.max(100, s.continueInMs ?? 0));
        if (!(await readThePornDBSync(w.h)).run) return;
      }
    };
    await step();
    const first = read();
    assert.equal(first.size, WANTED_READS);
    tpdb.received.length = 0;
    mock.timers.setTime(Date.now() + 2 * HOUR);
    await step();
    const second = read();
    assert.equal(second.size, WANTED_READS);
    assert.equal(new Set([...first, ...second]).size, sites.length, "the second run reads the ten the first did not first");
  }));
});

describe("a Favourite made before ThePornDB's token was saved", () => {
  it("writes nothing of ThePornDB's then, and is walked once the token is saved", withClock(T0, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    tpdb.scenes = [scene(1, harbour, "Harbour Lights", 3)];
    tpdb.sites = [harbour];
    const w = thePornDBInstall(tpdb);
    w.h.secrets.delete(THEPORNDB_KEY_SECRET);
    await favourite(w, `tpdb-${harbour.uuid}`);
    assert.deepEqual((await w.h.kv.list("theporndb/")).filter((k) => k.startsWith(HISTORY_PREFIX)), [], "no walk wanted without a token");
    w.h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
    await runBackgroundWork(w);
    assert.deepEqual(w.kept().map((i) => i.title), ["Harbour Lights"]);
  }));
});

describe("the Status page's ThePornDB figures", () => {
  it("count the Studios imported by reason and the Scenes held, and say when ThePornDB asked to wait", withClock(T0, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    const meadow = site(12, "Meadow Films");
    tpdb.scenes = [scene(1, harbour, "Harbour Lights", 3), scene(2, harbour, "Harbour Nights", 4), scene(3, meadow, "Meadow Morning", 5)];
    tpdb.sites = [harbour, meadow];
    const w = thePornDBInstall(tpdb);
    await favourite(w, `tpdb-${harbour.uuid}`);
    await wantHistory(w.h, { kind: "studio", id: `tpdb-${meadow.uuid}` }, "always");
    await runBackgroundWork(w);
    mock.timers.setTime(Date.now() + 2 * HOUR);
    await runBackgroundWork(w);
    const value = async (key: string) => (await statusPage(w.h)).data.catalogue.find((r) => r.key === key)?.value;
    assert.equal(await value("theporndb-studios"), "0 automatic, 1 Favourite, 1 always");
    assert.match(String(await value("theporndb-scenes")), /^3 \(counted /);
    assert.equal(await value("theporndb-cooldown"), undefined);
    await w.h.kv.put(PACE_KEY, JSON.stringify({ v: 1, next: 0, until: Date.now() + 5 * 60_000, cooldownMs: 300_000 }));
    assert.match(String(await value("theporndb-cooldown")), /resume in 5 minutes/);
  }));
});
