// StashFlow's Performers screen with ThePornDB alone: its sorts, the most popular in the Catalogue
// first, and a Performer name search with both keys over several pages.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import type { KindItemInput } from "../src/host.ts";
import { countThePornDBCatalogue } from "../src/theporndb/catalogue-counts.ts";
import { MOST_POPULAR, popularCount, popularPerformers } from "../src/theporndb/popular.ts";
import type { TpdbPerformer } from "../src/theporndb/client.ts";
import { FakeThePornDB, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import { thePornDBPerformerExtras, thePornDBPerformers } from "../src/stash/theporndb-directory.ts";

const T0 = Date.parse("2026-12-23T10:00:00Z");
const idOf = (n: number) => `tpdb-${tpdbUuid(n, 2)}`;
const performer = (n: number, name: string, gender = "Female"): TpdbPerformer => ({
  id: tpdbUuid(n, 2), _id: n, name, disambiguation: null, aliases: [], image: null, extras: { gender, birthday: null },
});
const PEOPLE = Array.from({ length: 40 }, (_, i) => performer(i + 1, `Person ${String(i + 1).padStart(2, "0")}`));

/** A held Scene crediting these Performers, `featured` those the screens list. */
const scene = (n: number, people: number[], featured = people, fields: Record<string, unknown> = {}): KindItemInput => ({
  id: `tpdb-${tpdbUuid(n, 9)}`, level: "scene", title: `Scene ${n}`,
  hints: { stash: { studio: null, performers: people.map((p) => ({ id: idOf(p), name: PEOPLE[p - 1]!.name })), urls: [], director: null } },
  fields: { featured: featured.map((p) => ({ name: PEOPLE[p - 1]!.name, thumb: `https://thumb.theporndb.net/${p}.jpg` })), ...fields },
});

async function install(scenes: KindItemInput[]) {
  const w = thePornDBInstall(new FakeThePornDB(() => Date.now()));
  w.tpdb.performers = PEOPLE;
  await w.h.kinds!.upsert(KIND, scenes);
  await countThePornDBCatalogue(w.h, Date.now());
  return w;
}
const SCENES = [scene(1, [30, 7]), scene(2, [30, 7]), scene(3, [30, 12], [30]), scene(4, [12], []), scene(5, [9], [9], { localFile: "no" })];
const names = (r: { performers: { name: string }[] }) => r.performers.map((p) => p.name);

describe("Performers with ThePornDB alone", () => {
  it("lists those with most Scenes in the Catalogue first, then ThePornDB's others, none twice", withClock(T0, async () => {
    const w = await install(SCENES);
    const first = await thePornDBPerformers(w.h, { page: 1, per_page: 25, sort: "scenes_count", direction: "DESC" }, {}, [], ["FEMALE"]);
    assert.deepEqual(names(first).slice(0, 4), ["Person 30", "Person 07", "Person 01", "Person 02"]);
    assert.deepEqual(first.performers.slice(0, 3).map((p) => [p.scene_count, p.image_path, p.gender]), [[3, "https://thumb.theporndb.net/30.jpg", "FEMALE"], [2, "https://thumb.theporndb.net/7.jpg", "FEMALE"], [0, null, "FEMALE"]]);
    const second = await thePornDBPerformers(w.h, { page: 2, per_page: 25, sort: "scenes_count", direction: "DESC" }, {}, [], ["FEMALE"]);
    assert.equal(new Set([...names(first), ...names(second)]).size, 40);
    assert.deepEqual([first.performers.length, second.performers.length, second.count], [25, 15, 40]);
    assert.deepEqual(names(await thePornDBPerformers(w.h, { page: 1, per_page: 2 }, {}, [], ["FEMALE"])), ["Person 30", "Person 07"], "and with no sort picked");
  }));

  it("still lists the most popular while ThePornDB refuses", withClock(T0, async () => {
    const w = await install(SCENES);
    w.tpdb.refuseAll = true;
    assert.deepEqual(names(await thePornDBPerformers(w.h, { page: 1, per_page: 25 }, {}, [], ["FEMALE"])), ["Person 30", "Person 07"]);
  }));

  it("sorts by name, date added and date changed as ThePornDB does", withClock(T0, async () => {
    const w = await install(SCENES);
    const orders: string[] = [];
    for (const [sort, direction] of [["name", "ASC"], ["name", "DESC"], ["created_at", "DESC"], ["created_at", "ASC"], ["updated_at", "DESC"], ["updated_at", "ASC"]] as const) {
      const got = await thePornDBPerformers(w.h, { page: 1, per_page: 5, sort, direction }, {}, [], ["FEMALE"]);
      assert.equal(got.performers.length, 5);
      if (sort === "name") assert.equal(names(got)[0], direction === "ASC" ? "Person 01" : "Person 40");
      orders.push(new URL(w.tpdb.received.at(-1)!.url).searchParams.get("orderBy")!);
    }
    assert.deepEqual(orders, ["asc_name", "desc_name", "recently_created", "reverse_created", "recently_updated", "reverse_updated"]);
  }));

  it("refuses a sort ThePornDB lacks by name, asking it nothing", withClock(T0, async () => {
    const w = await install(SCENES);
    for (const [sort, words] of [["birthdate", /birth date/], ["career_length", /career length/]] as const)
      await assert.rejects(thePornDBPerformers(w.h, { page: 1, per_page: 5, sort }, {}, [], ["FEMALE"]), words);
    assert.equal(w.tpdb.received.length, 0);
  }));

  it("shuffles the most popular at random, the same for one seed", withClock(T0, async () => {
    const w = await install(Array.from({ length: 20 }, (_, i) => scene(i + 1, [i + 1])));
    const page = async (sort: string) => names(await thePornDBPerformers(w.h, { page: 1, per_page: 10, sort }, {}, [], ["FEMALE"]));
    assert.deepEqual(await page("random_12"), await page("random_12"));
    assert.notDeepEqual(await page("random_12"), await page("random_99"));
  }));

  it("carries a count over several runs", async () => {
    const h = new MemoryHost();
    const one = await popularCount(h, false);
    one.add([scene(1, [1]), scene(2, [2])]);
    await one.keep(false);
    assert.deepEqual(await popularPerformers(h), [], "not shown half counted");
    const two = await popularCount(h, true);
    two.add([scene(3, [2])]);
    await two.keep(true);
    assert.deepEqual((await popularPerformers(h)).map((p) => [p.name, p.scenes]), [["Person 02", 2], ["Person 01", 1]]);
    assert.ok(MOST_POPULAR * 200 < 128 * 1024, "one storage key");
  });
});

describe("a Performer name search with both keys", () => {
  it("shows no ThePornDB Performer twice over its pages when StashDB has some of them", withClock(T0, async () => {
    const w = await install([]);
    const inStashDb = ["Person 02", "Person 03", "Person 05"].map((name) => ({ name, aliases: [], birth_date: null }));
    const seen: string[] = [];
    for (let page = 1; page <= 4; page++) {
      const { extras } = await thePornDBPerformerExtras(w.h, {
        filter: { q: "person", page, per_page: 10 }, criteria: {}, starred: [], shown: ["FEMALE"], stashCount: 3, stashPerformers: async () => inStashDb,
      });
      seen.push(...extras.map((p) => p.name));
    }
    assert.equal(seen.length, 37);
    assert.equal(new Set(seen).size, 37);
  }));
});
