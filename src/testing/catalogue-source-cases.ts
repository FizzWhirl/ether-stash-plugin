// The Catalogue source interface's cases (`catalogue/source.ts`), run against each adapter with
// the same Scenes: `test/catalogue-source.test.ts` runs them for StashDB, and ThePornDB's adapter
// joins it there. An adapter's test builds its own fake from `SOURCE_WORLD` and says how its ids
// are written (`id`), and names an id of another source it must never be asked about.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { CatalogueSource } from "../catalogue/source.ts";

/** A Scene as each adapter's fake is built from: ids are the source's bare ones. */
export interface WorldScene {
  id: string;
  title: string;
  date: string;
  /** Minutes after the world's start it was created, and last changed. */
  created: number;
  updated: number;
  studio: { id: string; name: string; parent?: { id: string; name: string } };
  performers: { id: string; name: string; aliases?: string[] }[];
  /** A 16-digit pHash a file of it has. */
  phash?: string;
}

/** The world's start: minutes in a Scene are counted from here. */
export const WORLD_T0 = Date.UTC(2026, 11, 1, 12, 0, 0);
const at = (minutes: number) => new Date(WORLD_T0 + minutes * 60_000).toISOString();

const vixen = { id: "0d2f6a7e-0000-4000-8000-000000000001", name: "Vixen" };
const group = { id: "0d2f6a7e-0000-4000-8000-000000000002", name: "Vixen Media Group" };
const tushy = { id: "0d2f6a7e-0000-4000-8000-000000000003", name: "Tushy", parent: group };
const blacked = { id: "0d2f6a7e-0000-4000-8000-000000000004", name: "Blacked", parent: group };
const mia = { id: "0d2f6a7e-0000-4000-8000-0000000000a1", name: "Mia Malkova", aliases: ["Jessica"] };
const riley = { id: "0d2f6a7e-0000-4000-8000-0000000000a2", name: "Riley Reid" };
const scene = (n: number) => `0d2f6a7e-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Five Scenes: two Studios of one parent, one alone; two Performers, one with an alias. */
export const SOURCE_WORLD: WorldScene[] = [
  { id: scene(1), title: "Morning Light", date: "2025-09-20", created: 1, updated: 50, studio: tushy, performers: [mia], phash: "a1b2c3d4e5f60718" },
  { id: scene(2), title: "Evening Rain", date: "2025-09-20", created: 2, updated: 10, studio: blacked, performers: [riley] },
  { id: scene(3), title: "Second Morning", date: "2025-09-21", created: 3, updated: 40, studio: blacked, performers: [mia, riley] },
  { id: scene(4), title: "Poolside", date: "2025-09-20", created: 4, updated: 30, studio: vixen, performers: [mia] },
  { id: scene(5), title: "Rooftop", date: "2025-10-02", created: 5, updated: 20, studio: tushy, performers: [riley], phash: "0f0e0d0c0b0a0908" },
];
export const WORLD = { vixen, group, tushy, blacked, mia, riley, scene } as const;

export interface SourceUnderTest {
  source: CatalogueSource;
  /** The adapter's id for a world id (bare for StashDB, prefixed for ThePornDB). */
  id(worldId: string): string;
  /** An id of another source this one must answer null for without asking. */
  foreignId: string;
  /** Ids the source's fake was asked about by id, to show the foreign one never was. */
  askedById(): string[];
}

export function catalogueSourceCases(name: string, setup: (world: WorldScene[]) => SourceUnderTest): void {
  describe(`${name} as a Catalogue source`, () => {
    const titles = (scenes: { title: string | null }[]) => scenes.map((s) => s.title);

    it("gives one Scene by its id, null for one it does not hold, and never asks about another source's id", async () => {
      const t = setup(SOURCE_WORLD);
      assert.equal((await t.source.scene(t.id(scene(3))))?.title, "Second Morning");
      assert.equal(await t.source.scene(t.id(scene(99))), null);
      assert.equal(t.source.owns(t.id(scene(3))), true);
      assert.equal(t.source.owns(t.foreignId), false);
      assert.equal(await t.source.scene(t.foreignId), null);
      assert.ok(!t.askedById().includes(t.foreignId), "the other source's id was never sent");
    });

    it("gives a day's Scenes with any of these Performers, and the Performers a name or alias means", async () => {
      const t = setup(SOURCE_WORLD);
      const ids = await t.source.performersNamed("jessica");
      assert.deepEqual(ids, [t.id(mia.id)], "by an alias, any case");
      assert.deepEqual(await t.source.performersNamed("Mia"), [], "a part of a name is not the name");
      assert.ok(t.source.scenesOn, "this source asks by date and Performer");
      const day = await t.source.scenesOn!("2025-09-20", ids, 25);
      assert.deepEqual(titles(day).sort(), ["Morning Light", "Poolside"]);
    });

    it("pages a Studio's Scenes, its child Studios' too, oldest created first", async () => {
      const t = setup(SOURCE_WORLD);
      const first = await t.source.studioScenes(t.id(group.id), 1, 2);
      const second = await t.source.studioScenes(t.id(group.id), 2, 2);
      assert.equal(first.count, 4);
      assert.deepEqual(titles([...first.scenes, ...second.scenes]), ["Morning Light", "Evening Rain", "Second Morning", "Rooftop"]);
      assert.deepEqual(titles((await t.source.studioScenes(t.id(vixen.id), 1, 25)).scenes), ["Poolside"]);
      assert.deepEqual((await t.source.studioScenes(t.foreignId, 1, 25)).scenes, [], "another source's Studio");
    });

    it("pages a Performer's Scenes, oldest created first", async () => {
      const t = setup(SOURCE_WORLD);
      const got = await t.source.performerScenes(t.id(riley.id), 1, 25);
      assert.deepEqual(titles(got.scenes), ["Evening Rain", "Second Morning", "Rooftop"]);
      assert.deepEqual((await t.source.performerScenes(t.foreignId, 1, 25)).scenes, [], "another source's Performer");
    });

    it("searches by the words of a title", async () => {
      const t = setup(SOURCE_WORLD);
      assert.equal((await t.source.search("Rooftop", 10))[0]?.title, "Rooftop");
    });

    it("finds each file's Scene by its pHash, in the files' order", async () => {
      const t = setup(SOURCE_WORLD);
      const got = await t.source.scenesByHashes([
        [{ hash: "0f0e0d0c0b0a0908", algorithm: "PHASH" }],
        [{ hash: "ffffffffffffffff", algorithm: "PHASH" }],
        [{ hash: "a1b2c3d4e5f60718", algorithm: "PHASH" }],
      ]);
      assert.deepEqual(got.map(titles), [["Rooftop"], [], ["Morning Light"]]);
    });

    it("gives every Scene changed since a time, most recently changed first", async () => {
      const t = setup(SOURCE_WORLD);
      const since = at(25);
      const seen: string[] = [];
      for (let page = 1; page < 10; page++) {
        const got = await t.source.changesSince(since, page, 2);
        const kept = got.scenes.filter((s) => Date.parse(s.updated) >= Date.parse(since));
        seen.push(...kept.map((s) => s.title ?? ""));
        if (kept.length < got.scenes.length || got.scenes.length === 0) break;
      }
      assert.deepEqual(seen, ["Morning Light", "Second Morning", "Poolside"]);
    });
  });
}
