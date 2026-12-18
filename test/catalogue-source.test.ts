// The Catalogue source interface's cases (`src/testing/catalogue-source-cases.ts`), run against
// each adapter: StashDB's over the StashDB fake.

import { THEPORNDB_PREFIX } from "../src/catalogue/scene-id.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { stashdbSource } from "../src/stashdb/source.ts";
import { catalogueSourceCases, WORLD_T0, type WorldScene } from "../src/testing/catalogue-source-cases.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";

const iso = (minutes: number) => new Date(WORLD_T0 + minutes * 60_000).toISOString();

function stashdbScene(w: WorldScene): StashScene {
  return {
    ...FakeStashDB.scene(0, WORLD_T0),
    id: w.id,
    title: w.title,
    release_date: w.date,
    created: iso(w.created),
    updated: iso(w.updated),
    studio: { id: w.studio.id, name: w.studio.name, parent: w.studio.parent ? { id: w.studio.parent.id, name: w.studio.parent.name } : null },
    performers: w.performers.map((p) => ({ as: null, performer: { id: p.id, name: p.name, disambiguation: null, gender: "FEMALE", aliases: p.aliases ?? [] } })),
    fingerprints: w.phash ? [{ hash: w.phash, algorithm: "PHASH", duration: 600, submissions: 1, reports: 0 }] : [],
  } as StashScene;
}

catalogueSourceCases("StashDB", (world) => {
  const fake = new FakeStashDB();
  fake.scenes = world.map(stashdbScene);
  const asked: string[] = [];
  const scene = fake.scene.bind(fake);
  fake.scene = async (id: string) => (asked.push(id), scene(id));
  return { source: stashdbSource(fake), id: (w) => w, foreignId: `${THEPORNDB_PREFIX}${world[0]!.id}`, askedById: () => asked };
});
