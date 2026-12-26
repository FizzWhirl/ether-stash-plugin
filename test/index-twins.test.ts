// A ThePornDB Scene surely StashDB's too, in the Scene index (`src/index/twins.ts`): listed once,
// whichever came first, and back when StashDB's goes.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneIndex } from "../src/index/scene-index.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const uuid = (n: number) => `5b0c2b1e-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ours, theirs] = [uuid(1), `tpdb-${uuid(2)}`];
const person = (name: string) => ({ as: null, performer: { id: name, name, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }) as unknown as StashScene["performers"][number];
const scene = (id: string, more: Partial<StashScene> = {}): StashScene => ({
  ...FakeStashDB.scene(1, 0), id, title: "Red Door, Part 1", release_date: "2026-12-01", studio: { id: "s", name: "Blue Lamp", parent: null }, performers: [person("Anna Stone"), person("Max Lee")], ...more,
});

function index() {
  const kept = sceneIndex(new MemoryHost());
  /** Listed ids once the index is tidied, and their count beside a count by Performer. */
  const listed = async () => {
    while (await kept.upkeep());
    const page = await (await kept.at()).page({ query: { sort: "title" }, offset: 0, limit: 100 });
    assert.equal(page.count, page.ids.length);
    return page.ids.sort();
  };
  return { kept, listed };
}

describe("a ThePornDB Scene surely StashDB's", () => {
  it("is listed and counted once, whichever came first, and again when StashDB's goes", async () => {
    for (const stashDbFirst of [true, false]) {
      const { kept, listed } = index();
      const put = [() => kept.put("stashdb", [scene(ours)]), () => kept.put("theporndb", [scene(theirs, { title: "Red Door - part 1", studio: { id: "t", name: "BlueLamp.com", parent: null }, performers: [person("Áñna-Stone"), person("Another")] })])];
      for (const one of stashDbFirst ? put : put.reverse()) await one();
      assert.deepEqual(await listed(), [ours]);
      assert.deepEqual(await (await kept.at()).counts([[{ field: "performers", values: ["Anna Stone"] }]], { query: {} }), [1]);
      assert.equal((await (await kept.at()).known([theirs])).size, 1);
      await kept.remove([ours]);
      assert.deepEqual(await listed(), [theirs]);
    }
  });

  it("is not one that differs in its day, title, Studio or every Performer, or has none of them", async () => {
    const near: Partial<StashScene>[] = [
      { release_date: "2026-12-02" }, { release_date: null }, { title: "Red Door, Part 2" }, { title: null }, { studio: { id: "t", name: "Blue Lamps", parent: null } },
      { studio: null }, { performers: [person("Anna Stones")] }, { performers: [] },
    ];
    for (const more of near) {
      const { kept, listed } = index();
      await kept.put("stashdb", [scene(ours)]);
      await kept.put("theporndb", [scene(theirs, more)]);
      assert.deepEqual(await listed(), [ours, theirs], JSON.stringify(more));
    }
    const { kept, listed } = index();
    await kept.put("stashdb", [scene(ours, { title: null, code: null })]);
    await kept.put("theporndb", [scene(theirs, { title: null, code: null })]);
    assert.deepEqual(await listed(), [ours, theirs], "neither has a title");
  });

  it("is listed when two StashDB Scenes are the same as it", async () => {
    const { kept, listed } = index();
    await kept.put("stashdb", [scene(ours), scene(uuid(3))]);
    await kept.put("theporndb", [scene(theirs)]);
    assert.deepEqual(await listed(), [ours, uuid(3), theirs]);
  });

  it("is listed while it is Available or has a Local file", async () => {
    const { kept, listed } = index();
    await kept.put("stashdb", [scene(ours)]);
    await kept.put("held", [{ scene: scene(theirs), fields: { availability: "yes" } }]);
    assert.deepEqual(await listed(), [ours, theirs]);
    await kept.mark(new Map([[theirs, { availability: "no", localFile: "yes" }]]));
    assert.deepEqual(await listed(), [ours, theirs]);
    await kept.mark(new Map([[theirs, { availability: "no" }]]));
    assert.deepEqual(await listed(), [ours]);
  });
});
