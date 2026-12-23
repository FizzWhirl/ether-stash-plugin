// Favourites' Packs for ThePornDB Favourites (#39): a Favourite ThePornDB Studio or Performer has
// their Packs searched by name and Matched against their ThePornDB Scenes, under the same limits as
// a StashDB Favourite's; a Scene the Catalogue does not keep gets nothing. Driven as Ether drives
// it, through `handle`, with the clock mocked.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ReleaseFile } from "../src/host.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { fakeSources } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbPerformer, TpdbScene, TpdbSite } from "../src/theporndb/client.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const HASH = "3".repeat(40);

const site = (n: number, name: string, above?: TpdbSite): TpdbSite => ({
  uuid: tpdbUuid(n, 1), id: n, parent_id: above?.id ?? null, network_id: above?.id ?? null, name, url: null,
  ...(above ? { network: above, parent: above } : {}),
});
const solo = site(30300, "Solo Lounge");
const clips = site(40000, "ClipPlace");
/** A creator's own page on a clip platform: never kept with creator sites Off. */
const adasPage = site(40001, "ClipPlace: Ada Lane", clips);
const bobsPage = site(40002, "ClipPlace: Bob Ray", clips);
const ada: TpdbPerformer = { id: tpdbUuid(1, 2), _id: 1, name: "Ada Lane", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };

let next = 1;
function scene(title: string, date: string, on: TpdbSite): TpdbScene {
  const n = next++;
  return {
    ...tpdbScene(n, date, T0 - 30 * 86_400_000),
    title,
    created: `${date}T12:00:00.000000Z`,
    site: on,
    performers: [{ id: tpdbUuid(1000 + n, 3), _id: 1000 + n, name: ada.name, parent: ada }],
    duration: 1800,
  };
}

const files = (...paths: string[]): ReleaseFile[] => paths.map((path, index) => ({ index, path, size: 1e9 + index }));

describe("Favourites' Packs for ThePornDB Favourites", () => {
  it("a Favourite ThePornDB Performer's Pack makes her kept Scenes Available; a Scene the Catalogue does not keep gets nothing", withClock(T0, async () => {
    const tpdb = new FakeThePornDB(() => Date.now());
    const morning = scene("Morning Light", "2026-05-11", solo);
    const noon = scene("Noon Light", "2026-06-13", solo);
    const own = scene("Just Me", "2026-07-02", adasPage);
    tpdb.sites = [solo, clips, adasPage, bobsPage];
    tpdb.performers = [ada];
    tpdb.scenes = [morning, noon, own];
    const w = thePornDBInstall(tpdb);
    // Creator sites Off: a Favourite's history keeps her own page's Scenes otherwise (#83).
    (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, theporndbRecentDays: 0, creatorSites: "false" }) };
    const searches: string[] = [];
    const pack = { title: "Ada.Lane.2026.XXX.1080p.MegaPACK", infoHash: HASH, seeders: 9, indexer: "x" };
    w.h.sources = fakeSources({
      search: (q: string) => {
        searches.push(q);
        return q === "Ada Lane megapack" ? [pack] : [];
      },
      cached: [HASH],
      torrentFiles: { [HASH]: files("Solo.Lounge.26.05.11.Ada.Lane.Morning.Light.mp4", "ClipPlace.26.07.02.Ada.Lane.Just.Me.mp4") },
    });
    await stashGraphQL(w, "UpdatePerformerFavorite", "mutation UpdatePerformerFavorite($id: ID!, $favorite: Boolean!) { performerUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id: `tpdb-${ada.id}`, favorite: true });
    await runBackgroundWork(w);

    assert.ok(searches.includes("Ada Lane megapack"), "her Packs are searched by her name");
    const item = (title: string) => w.kept().find((i) => i.title === title);
    assert.equal((item("Morning Light")?.fields as { availability?: string }).availability, "yes");
    assert.equal((await new ReleaseStore(w.h).get(`tpdb-${morning.id}`))?.releases[0]?.file, "Solo.Lounge.26.05.11.Ada.Lane.Morning.Light.mp4");
    assert.equal((item("Noon Light")?.fields as { availability?: string }).availability, "no", "not in the Pack");
    assert.equal(item("Just Me"), undefined, "a creator site's Scene is not written");
    assert.equal(w.tpdb.tooMany, 0, "never past ThePornDB's pace");
  }));
});
