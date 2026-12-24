// ThePornDB's birthdays as birth dates (#39): a ThePornDB Performer's birthday gives their Age in
// the Scene, so an Owner's Rules on the youngest and oldest ages and What to import's Youngest and
// Oldest age work on a ThePornDB-only install, and for ThePornDB's own Performers with both keys. A
// Performer paired with StashDB's keeps StashDB's birth date. Driven as Ether drives it, through
// `handle`, with the fakes answering over the host's HTTP and the clock mocked.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { NO_FILTERS } from "../src/catalogue/filters.ts";
import { ITEM_SHAPE, sceneToItem } from "../src/catalogue/item.ts";
import { STATE_KEY } from "../src/catalogue/job.ts";
import { emptyState } from "../src/catalogue/state.ts";
import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest } from "../src/host.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbPerformer, TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");

const site = (n: number, name: string, url: string | null = null): TpdbSite => ({ uuid: tpdbUuid(n, 1), id: n, parent_id: null, network_id: null, name, url });
const solo = site(30300, "Solo Lounge", "https://sololounge.com");

function performer(n: number, name: string, gender: string, extras: TpdbPerformer["extras"] = {}): TpdbPerformer {
  return { id: tpdbUuid(n, 2), _id: n, name, disambiguation: null, aliases: [], extras: { gender, birthday: null, birthday_type: null, links: [], ...extras } };
}

let next = 1;
function scene(title: string, date: string, on: TpdbSite, ...cast: TpdbPerformer[]): TpdbScene {
  const n = next++;
  return {
    ...tpdbScene(n, date, T0 - 86_400_000),
    title,
    created: `${date}T12:00:00.000000Z`,
    site: on,
    performers: cast.map((p, i) => ({ id: tpdbUuid(1000 + n * 10 + i, 3), _id: 1000 + n * 10 + i, name: p.name, parent: p })),
    duration: 1800,
  };
}

/** A Viewer favours a ThePornDB Studio, and Background work walks its history. */
async function favouriteAndWalk(w: { h: MemoryHost }, studio: TpdbSite) {
  await stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id: `tpdb-${studio.uuid}`, favorite: true });
  await runBackgroundWork(w);
}

/** The kept item of a ThePornDB Scene, by its title. */
function kept(h: MemoryHost, title: string) {
  const item = h.storedItems(KIND).find((i) => i.title === title);
  assert.ok(item, `${title} is kept`);
  return item.fields as Record<string, unknown>;
}

describe("ThePornDB's birthdays as birth dates", () => {
  it("a ThePornDB-only install: each Performer's birthday gives their Age in the Scene", withClock(T0, async () => {
    const ada = performer(1, "Ada Lane", "Female", { birthday: "2000-06-15" });
    const bea = performer(2, "Bea Moss", "Female");
    const cal = performer(3, "Cal Reed", "Male", { birthday: "1980-12-20" });
    const tpdb = new FakeThePornDB(() => Date.now());
    tpdb.sites = [solo];
    tpdb.performers = [ada, bea, cal];
    tpdb.scenes = [scene("Morning Light", "2026-12-11", solo, ada, cal), scene("Noon Light", "2026-12-13", solo, bea)];
    const w = thePornDBInstall(tpdb);
    await favouriteAndWalk(w, solo);

    const morning = kept(w.h, "Morning Light");
    assert.equal(morning.youngestFemale, 26);
    assert.equal(morning.oldestFemale, 26);
    assert.equal(morning.youngestMale, 45, "his birthday comes after the Scene's day");
    assert.deepEqual(morning.ages, ["26", "45"], "the Performers screens list everyone");
    assert.equal(morning.unknownAgeGenders, undefined);
    const noon = kept(w.h, "Noon Light");
    assert.equal(noon.youngestFemale, undefined, "no birthday, no age");
    assert.deepEqual(noon.unknownAgeGenders, ["Female"]);
  }));

  it("What to import's Youngest age leaves out a ThePornDB Scene by its Performers' birthdays", withClock(T0, async () => {
    const ada = performer(1, "Ada Lane", "Female", { birthday: "2000-06-15" });
    const dee = performer(4, "Dee Hart", "Female", { birthday: "2006-01-02" });
    const bea = performer(2, "Bea Moss", "Female");
    const tpdb = new FakeThePornDB(() => Date.now());
    tpdb.sites = [solo];
    tpdb.performers = [ada, dee, bea];
    tpdb.scenes = [scene("Morning Light", "2026-12-11", solo, ada), scene("Noon Light", "2026-12-13", solo, dee), scene("Evening Light", "2026-12-15", solo, bea)];
    const w = thePornDBInstall(tpdb);
    (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, minAge: 21 }) };
    await favouriteAndWalk(w, solo);
    assert.deepEqual(w.kept().map((i) => i.title).sort(), ["Evening Light", "Morning Light"], "Dee was 20; Bea's age is not known, so not judged");
  }));

  it("a birthday ThePornDB marks as not exact counts as its year", withClock(T0, async () => {
    const ada = performer(1, "Ada Lane", "Female", { birthday: "2000-12-15", birthday_type: "Estimated" });
    const tpdb = new FakeThePornDB(() => Date.now());
    tpdb.sites = [solo];
    tpdb.performers = [ada];
    tpdb.scenes = [scene("Morning Light", "2026-12-11", solo, ada)];
    const w = thePornDBInstall(tpdb);
    await favouriteAndWalk(w, solo);
    assert.equal(kept(w.h, "Morning Light").youngestFemale, 26, "taken as the first of January 2000 (exact, she would be 25)");
  }));
});

const SISI = "5b0c2b1e-0000-4000-8000-00000000515e";

/**
 * Both keys: StashDB's Sisi Rose, born 1999-04-02 and on X as `sisirose`; the Catalogue holds
 * StashDB's one Scene of hers. ThePornDB's Solo Lounge Scenes name `cast`.
 */
async function bothKeys(...cast: TpdbPerformer[]) {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.sites = [solo];
  tpdb.performers = cast;
  tpdb.scenes = [scene("Morning Light", "2026-12-11", solo, ...cast)];
  const db = new FakeStashDB();
  const sisi: StashScene = {
    ...FakeStashDB.scene(1, T0 - 5 * 86_400_000),
    title: "Behind The Booty",
    release_date: "2026-12-10",
    studio: { id: "5b0c2b1e-0000-4000-8000-0000000000bb", name: "Only BBC", parent: null },
    performers: [{ as: null, performer: { id: SISI, name: "Sisi Rose", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }],
  };
  db.scenes = [sisi];
  db.details.performer = (p) => (p.id === SISI ? { birth_date: "1999-04-02", urls: [{ url: "https://x.com/SisiRose" }] } : {});
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  h.secrets.set(API_KEY_SECRET, "key");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false }) };
  const stashdb = stashdbFetch(db);
  (h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => (request.url.startsWith("https://api.theporndb.net/") ? tpdb.fetch(request) : stashdb(request)));
  (h as unknown as { sources: unknown }).sources = { resolve: () => ({ candidates: [] }) };
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  await h.kinds!.upsert(KIND, db.scenes.map((sc) => sceneToItem(sc, false, NO_FILTERS)));
  await h.kv.put(STATE_KEY, JSON.stringify({ ...emptyState(), itemShape: ITEM_SHAPE }));
  return { h, tpdb, db };
}

/** A Scene's page in StashFlow: each Performer's birth date, from which it shows their age on the Scene's date. */
async function birthdatesOnPage(w: { h: MemoryHost }, title: string): Promise<Record<string, string | null>> {
  const item = w.h.storedItems(KIND).find((i) => i.title === title);
  assert.ok(item, `${title} is kept`);
  const data = await stashGraphQL(w, "FindScene", "query FindScene($id: ID) { findScene(id: $id) { id performers { id name birthdate } } }", { id: item.id });
  const performers = (data.findScene as { performers: { name: string; birthdate: string | null }[] }).performers;
  return Object.fromEntries(performers.map((p) => [p.name, p.birthdate]));
}

describe("ThePornDB's birthdays on a Scene's page", () => {
  it("a ThePornDB-only install: each Performer's birth date is ThePornDB's birthday, with one request for the Scene", withClock(T0, async () => {
    const ada = performer(1, "Ada Lane", "Female", { birthday: "2000-06-15" });
    const bea = performer(2, "Bea Moss", "Female");
    const tpdb = new FakeThePornDB(() => Date.now());
    tpdb.sites = [solo];
    tpdb.performers = [ada, bea];
    tpdb.scenes = [scene("Morning Light", "2026-12-11", solo, ada, bea)];
    const w = thePornDBInstall(tpdb);
    await favouriteAndWalk(w, solo);
    const asked = tpdb.received.length;
    assert.deepEqual(await birthdatesOnPage(w, "Morning Light"), { "Ada Lane": "2000-06-15", "Bea Moss": null });
    assert.equal(tpdb.received.length - asked, 1, "the Scene's record, once");
    await birthdatesOnPage(w, "Morning Light");
    assert.equal(tpdb.received.length - asked, 1, "remembered: not asked again");
  }));
});

describe("ThePornDB's birthdays with both keys", () => {
  it("a Performer paired with StashDB's keeps StashDB's birth date; one of ThePornDB's own has ThePornDB's", withClock(T0, async () => {
    // Paired by the shared link; ThePornDB's birthday is an estimate, a year earlier than StashDB's.
    const sisi = performer(7, "Sisi Rose", "Female", { birthday: "1998-01-01", birthday_type: "Estimated", links: { Twitter: "https://x.com/SisiRose" } });
    const ada = performer(1, "Ada Lane", "Female", { birthday: "1990-12-20" });
    const w = await bothKeys(sisi, ada);
    await favouriteAndWalk(w, solo);
    const morning = kept(w.h, "Morning Light");
    assert.ok((morning.performerIds as string[]).includes(SISI), "ThePornDB's Sisi Rose is written as StashDB's");
    assert.equal(morning.oldestFemale, 35, "Ada, by ThePornDB's birthday (her birthday comes after the Scene's day)");
    assert.equal(morning.youngestFemale, 27, "Sisi, by StashDB's 1999-04-02, not ThePornDB's 1998");
    assert.deepEqual(await birthdatesOnPage(w, "Morning Light"), { "Sisi Rose": "1999-04-02", "Ada Lane": "1990-12-20" }, "the Scene's page says the same");
  }));
});
