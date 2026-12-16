// The record's stamp is split (play-tiers grilling notes decision 29): `checkedAt` says its Releases
// were refreshed (the feed sets it), `searchedAt` that a search ran (only a search sets it), and the
// two "searched lately" checks read `searchedAt`: Prepared ahead's skip and opening a Scene with a
// Local file (`local-versions.test.ts`). Through the prewarm job and the prepare job on the memory host.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { prepare } from "../src/playback/prepare.ts";
import { prewarmStep } from "../src/playback/prewarm.ts";
import { queueItemsForPrewarm } from "../src/playback/prewarm-queue.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const NOW = Date.parse("2026-11-24T12:00:00Z");
const DAY = 86_400_000;
const MINUTE = 60_000;
const HASH = "a1".repeat(20);
const RIGHT = "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 2160p MP4-WRB";
/** An NZB the recent-release feed stored for the Scene, never checked (the day's checks were spent). */
const NEVER: Candidate = { title: "BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX 1080p MP4-WRB", nzbRef: "https://nzb/never" };

const SCENE = {
  ...FakeStashDB.scene(1, NOW - DAY),
  id: "a0000000-0000-4000-8000-00000000000a",
  title: "Corrupting Abstinence",
  release_date: "2026-11-17",
  studio: { id: "st-b", name: "Brazzers Exxtra", parent: null },
  performers: [{ as: null, performer: { id: "p-n", name: "Nomi Carter", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
} as StashScene;

/** A host whose indexers find `found` (a debrid service holds `HASH`). */
function hostFinding(found: Record<string, unknown>[]) {
  const searches: string[] = [];
  const host = new MemoryHost({
    sources: {
      cached: [HASH],
      search: (q: string) => {
        searches.push(q);
        return /Nomi Carter|BrazzersExxtra|Corrupting/.test(q) ? found : [];
      },
    },
  });
  host.secrets.set("stashdbApiKey", "k");
  host.kinds!.upsert(KIND, [sceneToItem(SCENE, false)]);
  return { host, searches };
}

async function prepareAhead(host: MemoryHost, from: number) {
  await queueItemsForPrewarm(host.kv, [sceneToItem(SCENE, false)], from);
  let now = from;
  for (let i = 0; i < 100; i++) {
    const step = await prewarmStep(host, now, () => (now += 4000));
    if (step.done) return;
    now += step.continueInMs ?? 1000;
  }
  assert.fail("the prewarm job does not end");
}

const availability = (host: MemoryHost) => (host.storedItems(KIND).find((i) => i.id === SCENE.id)?.fields as { availability?: string } | undefined)?.availability;

describe("searched lately (play-tiers decision 29)", () => {
  it("is not said of a Scene the recent-release feed stored a never-checked NZB for: Prepared ahead searches it", async () => {
    const { host, searches } = hostFinding([{ title: RIGHT, infoHash: HASH, seeders: 20, indexer: "x" }]);
    // As the feed writes it: its Releases refreshed now, no search.
    await new ReleaseStore(host).update(SCENE.id, () => ({ releases: [NEVER], checkedAt: NOW - 5 * MINUTE }));
    await prepareAhead(host, NOW);
    assert.doesNotMatch(host.logs.join("\n"), /searched lately/);
    assert.ok(searches.length > 0, "the indexers searched");
    assert.equal(availability(host), "yes", "the search's cached torrent makes it Available");
  });

  it("is said within the hour after a Play's search: Prepared ahead skips the Scene", async () => {
    const { host, searches } = hostFinding([]);
    let now = NOW;
    for (let i = 0; i < 100; i++) {
      const step = await prepare(host, { item: sceneToItem(SCENE, false) }, now, () => (now += 4000));
      if (step.done) break;
      now += step.continueInMs ?? 1000;
    }
    const made = searches.length;
    assert.ok(made > 0, "the Play's search ran");
    await prepareAhead(host, NOW + 10 * MINUTE);
    assert.match(host.logs.join("\n"), /was searched lately/);
    assert.equal(searches.length, made, "no second search");
  });
});
