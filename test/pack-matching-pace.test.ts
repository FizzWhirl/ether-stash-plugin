// ThePornDB's pace stopping a slice of Favourites' Packs writing part way (#39 review): the Scenes
// written before it are counted, and the rest wait for a later call. `writeAssigned` and
// `withdrawAssigned` called directly, with a source whose second Scene read meets the pace.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import type { CatalogueSources } from "../src/catalogue/sources.ts";
import type { ReleaseFile } from "../src/host.ts";
import { packFileId } from "../src/playback/pack-match-record.ts";
import { withdrawAssigned, writeAssigned, type PackAssignment, type PackWithdrawal } from "../src/playback/pack-matching.ts";
import { PackStore } from "../src/playback/pack-store.ts";
import { keptKey, releaseKey } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { ThePornDBError } from "../src/theporndb/client.ts";
import { withFile } from "../src/playback/pack-leads.ts";

const T = 1_800_000_000_000;
const HASH = "3".repeat(40);
const pack = { title: "WowGirls.2023.XXX.MegaPACK", infoHash: HASH, seeders: 9, indexer: "x" };
const files: ReleaseFile[] = [0, 1, 2].map((index) => ({ index, path: `WowGirls.23.05.0${index + 1}.mp4`, size: 1e9 + index }));
const scenes: StashScene[] = files.map((_, i) => ({ ...FakeStashDB.scene(i + 1, T - 1000), id: `c000000${i + 1}-0000-4000-8000-000000000000`, title: `Scene ${i + 1}`, duration: 1800 }));

/** A source answering the first `answered` Scene reads, then meeting ThePornDB's pace. */
function pacedAfter(answered: number): CatalogueSources {
  let reads = 0;
  const scene = async (id: string) => {
    if (++reads > answered) throw new ThePornDBError("paced", "ThePornDB's pace", undefined, 2000);
    return scenes.find((s) => s.id === id) ?? null;
  };
  return { list: [], stashdb: null, theporndb: null, forId: () => null, scene };
}

async function setup() {
  const host = new MemoryHost({ sources: { cached: [HASH], torrentFiles: { [HASH]: files } } });
  for (const s of scenes) host.kinds!.upsert(KIND, [sceneToItem(s, false)]);
  await new PackStore(host).put(releaseKey(pack), files, T - 1000, pack);
  const key = keptKey(releaseKey(pack));
  const queue: PackAssignment[] = scenes.map((s, i) => [s.id, key, packFileId(files[i]!)]);
  return { host, key, queue };
}

describe("ThePornDB's pace part way through writing a Favourite's Scenes", () => {
  it("counts the Scenes written before the pace, and leaves the rest queued", async () => {
    const { host, queue } = await setup();
    const written = await writeAssigned(host, pacedAfter(1), queue, T, "studio:x");
    assert.equal(written.available, 1, "the Scene written before the pace is counted");
    assert.ok(written.waiting, "the pace is handed back");
    assert.deepEqual(queue.map(([id]) => id), [scenes[1]!.id, scenes[2]!.id], "the rest wait");
  });

  it("counts the Scenes withdrawn before the pace, and leaves the rest queued", async () => {
    const { host, key } = await setup();
    const store = new ReleaseStore(host);
    for (const [i, s] of scenes.entries()) {
      await store.update(s.id, () => ({ releases: [withFile({ candidate: { ...pack, cached: true } }, files[i]!)], checkedAt: T }));
    }
    const withdrawals: PackWithdrawal[] = scenes.map((s, i) => [s.id, key, packFileId(files[i]!)]);
    const withdrawn = await withdrawAssigned(host, pacedAfter(1), withdrawals);
    assert.equal(withdrawn.unmarked, 1, "the Scene written as not Available before the pace is counted");
    assert.ok(withdrawn.waiting, "the pace is handed back");
    assert.deepEqual(withdrawals.map(([id]) => id), [scenes[1]!.id, scenes[2]!.id], "the rest wait");
  });
});
