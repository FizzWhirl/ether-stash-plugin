// Performers' StashDB ids on each Scene (`PERFORMER_IDS_SHAPE`, prepared 2026-11-25, not yet
// written): a Performer filter by name also finds a namesake's Scenes. Turned on with a catalogue
// rewrite, which the owner left for a production build.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { ITEM_SHAPE, PERFORMER_IDS_SHAPE, sceneToItem } from "../src/catalogue/item.ts";
import { planLists } from "../src/stash/scene-finder.ts";
import { sceneQuery } from "../src/stash/scenes.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";

const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
const declared = JSON.stringify(manifest).includes('"key":"performerIds"');
const names = async (_k: string, ids: string[]) => ids.map((id) => `name of ${id}`);

describe("Performers' ids on each Scene", () => {
  it("are written and declared together, only once the item shape reaches them", () => {
    const on = ITEM_SHAPE >= PERFORMER_IDS_SHAPE;
    assert.equal(declared, on, "the manifest declares `performerIds` exactly when items carry it");
    const s = FakeStashDB.scene(1, 0);
    s.performers = [{ as: null, performer: { id: "p-1", name: "Charli Rose", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }] as typeof s.performers;
    assert.equal("performerIds" in (sceneToItem(s, false).fields ?? {}), on);
    assert.equal("agesAll" in (sceneToItem(s, false).fields ?? {}), false, "Every age known is no longer written: nothing reads it");
  });

  it("leave out a Scene with a Performer whose age is not known from an age for every one (2026-11-25)", async () => {
    const cast = (id: number, ...births: (string | null)[]) => {
      const s = FakeStashDB.scene(id, 0);
      s.release_date = "2024-06-01";
      s.performers = births.map((birth_date, i) => ({ as: null, performer: { id: `p-${id}-${i}`, name: `Performer ${id}-${i}`, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [], birth_date } })) as typeof s.performers;
      return sceneToItem(s, false, { keep: [], drop: [], list: ["FEMALE"] });
    };
    const items = [cast(1, "2005-09-01"), cast(2, "2005-09-01", null), cast(3, null)];
    const listedBy = async (filter: Record<string, unknown>) => {
      const plan = await sceneQuery({}, filter, { names, featured: ["FEMALE"] });
      return items.filter((i) => planLists(plan, i)).map((i) => i.id);
    };
    assert.deepEqual(await listedBy({ performer_age: { value: 18, modifier: "EQUALS" } }), [items[0]!.id]);
    assert.deepEqual(await listedBy({ performers_filter: { age: { value: 18, modifier: "EQUALS" } } }), [items[0]!.id, items[1]!.id], "a Performer filter's age keeps it");
  });

  it("filter by id once the catalogue has them, by name until then", async () => {
    const byId = await sceneQuery({}, { performers: { value: ["p-1", "p-2"], modifier: "INCLUDES_ALL", excludes: ["p-3"] } }, { names, performerIds: true });
    assert.deepEqual([byId.query.allFacets, byId.query.excludeFacets], [{ performerIds: ["p-1", "p-2"] }, { performerIds: ["p-3"] }]);
    const out = await sceneQuery({}, { performers: { value: ["p-1"], modifier: "EXCLUDES" } }, { names, performerIds: true });
    assert.deepEqual(out.query.excludeFacets, { performerIds: ["p-1"] });
    const fav = await sceneQuery({}, { performer_favorite: true }, { names, performerIds: true, favouritePerformers: ["p-9"] });
    assert.deepEqual(fav.query.facets, { performerIds: ["p-9"] });
    const byName = await sceneQuery({}, { performers: { value: ["p-1"], modifier: "INCLUDES" } }, { names });
    assert.deepEqual(byName.query.facets, { performers: ["name of p-1"] });
  });
});
