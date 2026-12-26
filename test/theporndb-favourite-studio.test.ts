// A ThePornDB Studio a Viewer favourites in StashFlow (#88): its whole history is imported, its own
// sites' too, and its Scenes are Touched, so the Rolling window never removes them. This is why
// What to import has no list of ThePornDB Studios to always import: a Favourite does the same.
// On a ThePornDB-only install and with both keys, driven as Ether drives it, through `handle`.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf, type MemoryHost } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { keepThePornDBScenes } from "../src/theporndb/keep.ts";
import { sceneFromThePornDB } from "../src/theporndb/source.ts";

const T0 = Date.parse("2026-12-20T10:00:00Z");
const DAY = 86_400_000;

const network: TpdbSite = { uuid: tpdbUuid(60, 1), id: 60, parent_id: null, network_id: null, name: "Blue Network", url: null };
const child: TpdbSite = { uuid: tpdbUuid(61, 1), id: 61, parent_id: 60, network_id: 60, name: "Harbour Studio", url: null, network, parent: network };
const other: TpdbSite = { uuid: tpdbUuid(70, 1), id: 70, parent_id: null, network_id: null, name: "Meadow Films", url: null };

let next = 1;
const scene = (on: TpdbSite, date: string): TpdbScene => ({ ...tpdbScene(next++, date, T0 - 30 * DAY), site: on });
/** The network's history over years, its own Scenes and its site's, and another Studio's. */
const history = [scene(network, "2015-03-01"), scene(child, "2019-06-01"), scene(child, "2026-11-01"), scene(network, "2026-12-01")];
const others = [scene(other, "2019-06-02")];
const idOf = (s: TpdbScene) => `tpdb-${s.id}`;

function install(withStashDb: boolean) {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.scenes = [...history, ...others];
  tpdb.sites = [network, child, other];
  const w = thePornDBInstall(tpdb);
  (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, theporndbRecentDays: 0, keepUntouchedDays: 10 }) };
  if (withStashDb) {
    // StashDB holds none of these Studios' Scenes: every one is a gap ThePornDB fills.
    w.h.secrets.set(API_KEY_SECRET, "key");
    const stashdb = stashdbFetch(new FakeStashDB());
    (w.h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => (request.url.startsWith("https://api.theporndb.net/") ? tpdb.fetch(request) : stashdb(request)));
  }
  return w;
}

const favourite = (w: { h: MemoryHost }, on: TpdbSite) =>
  stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id: `tpdb-${on.uuid}`, favorite: true });
const held = (w: { h: MemoryHost }) => new Set(w.h.storedItems(KIND).map((i) => i.id));

describe("a ThePornDB Studio a Viewer favourites in StashFlow", () => {
  for (const [what, withStashDb] of [
    ["on a ThePornDB-only install", false],
    ["with both keys", true],
  ] as const) {
    it(
      `${what}: brings its whole history, its own sites' too, and keeps it past the Rolling window`,
      withClock(T0, async () => {
        const w = install(withStashDb);
        await favourite(w, network);
        await runBackgroundWork(w);
        assert.deepEqual([...held(w)].sort(), history.map(idOf).sort(), "every Scene of the network and its site, no other Studio's");
        // Another Studio's Scene kept by a lookup, left alone: the Rolling window removes it.
        await keepThePornDBScenes(w.h, others.map(sceneFromThePornDB), Date.now());
        // A year on, with Keep untouched Scenes for at 10 days: a Favourite's Scenes are Touched.
        for (const step of [40, 1, 400, 1]) {
          mock.timers.setTime(Date.now() + step * DAY);
          await runBackgroundWork(w);
        }
        assert.deepEqual([...held(w)].sort(), history.map(idOf).sort(), "still kept; the other Studio's Scene removed");
      }),
    );
  }
});
