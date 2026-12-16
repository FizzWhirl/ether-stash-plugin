// StashDB's Tag ids kept once instead of on every Scene (`src/stash/tag-ids.ts`, item shape 9),
// FindTag by a name when no id was known, and control characters left out of names.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFile } from "node:fs/promises";
import { sceneToItem, withoutControls } from "../src/catalogue/item.ts";
import { findTag } from "../src/stash/directory.ts";
import { toStashScene } from "../src/stash/stash-scene.ts";
import { TAG_IDS_KEY, tagIds, UNKNOWN_TTL_MS, withTagIds } from "../src/stash/tag-ids.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB, T0 } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";

const real = (JSON.parse(await readFile(new URL("./fixtures/stashdb-2026-11-19/query-scenes-page.json", import.meta.url), "utf8")).data.queryScenes.scenes as StashScene[])[0]!;

function db(asked: string[][]) {
  const fake = new FakeStashDB();
  const s = FakeStashDB.scene(1, T0);
  s.tags = [{ id: "t-1", name: "Lesbian" }, { id: "t-2", name: "Outdoors" }];
  fake.scenes = [s];
  const named = fake.tagsNamed.bind(fake);
  fake.tagsNamed = async (names: string[]) => {
    asked.push(names);
    return named(names);
  };
  return fake;
}

describe("Tag ids kept once", () => {
  it("gives a Scene's Tags their StashDB ids from one map, asking StashDB only for names it lacks", async () => {
    const host = new MemoryHost();
    const asked: string[][] = [];
    const stash = db(asked);
    const item = sceneToItem({ ...real, tags: [{ id: "t-1", name: "Lesbian" }, { id: "t-2", name: "Outdoors" }] }, false);
    assert.equal((item.hints as { stash: Record<string, unknown> }).stash.tags, undefined, "no Tags in the hints");
    const [scene] = await withTagIds(host, stash, [toStashScene(item)], T0);
    assert.deepEqual(scene!.tags.map((t) => [t.name, t.id]), [["Lesbian", "t-1"], ["Outdoors", "t-2"]]);
    restartInstanceForTest(host);
    await withTagIds(host, stash, [toStashScene(item)], T0 + 1000);
    assert.deepEqual(asked, [["Lesbian", "Outdoors"]], "kept in KV: StashDB asked once");
    assert.ok((await host.kv.get(TAG_IDS_KEY))!.includes("t-1"));
  });

  it("remembers a name StashDB does not know for a day, and gives its name meanwhile", async () => {
    const host = new MemoryHost();
    const asked: string[][] = [];
    const stash = db(asked);
    assert.equal((await tagIds(host, stash, ["Renamed"], T0)).size, 0);
    await tagIds(host, stash, ["Renamed"], T0 + 1000);
    assert.equal(asked.length, 1, "not asked again within the day");
    await tagIds(host, stash, ["Renamed"], T0 + UNKNOWN_TTL_MS + 1);
    assert.equal(asked.length, 2);
    const [scene] = await withTagIds(host, null, [{ tags: [{ id: "Renamed", name: "Renamed" }] }], T0);
    assert.deepEqual(scene!.tags, [{ id: "Renamed", name: "Renamed" }], "without StashDB, the name stands in");
  });

  it("opens a Tag by its name when the Scene had no id for it", async () => {
    const host = new MemoryHost();
    const stash = db([]);
    const tag = await findTag(host, stash, "Outdoors");
    assert.equal(tag?.id, "t-2");
  });
});

describe("control characters in names", () => {
  it("are left out, and a Scene without any is the same object", () => {
    const p = real.performers[0]!;
    const dirty: StashScene = { ...real, performers: [{ ...p, performer: { ...p.performer, name: "Shanda Fay\u0000" } }] };
    const item = sceneToItem(dirty, false);
    assert.ok(!JSON.stringify(item).includes("\\u0000"));
    assert.equal((item.hints as { performerNames: string[] }).performerNames[0], "Shanda Fay");
    assert.equal(withoutControls(real), real);
  });
});
