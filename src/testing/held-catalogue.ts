// A generated ThePornDB-only Catalogue whose StashDB key is added later, for the Merge run
// (`theporndb/merge.ts`): held ThePornDB Scenes of every kind that nearly has a StashDB twin, the
// same ones for the same seed. Each Scene is as it was when it was kept (`held`) and as ThePornDB
// has it now (`now`), changed for some.

import { FakeStashDB } from "./fake-stashdb.ts";
import { tpdbScene, tpdbUuid } from "./fake-theporndb.ts";
import type { StashScene } from "../stashdb/client.ts";
import type { TpdbPerformer, TpdbScene, TpdbSite } from "../theporndb/client.ts";

export interface HeldCatalogue {
  held: TpdbScene[];
  now: TpdbScene[];
  sites: TpdbSite[];
  performers: TpdbPerformer[];
  stash: StashScene[];
  /** A StashDB Studio's addresses, by its id. */
  addresses: Map<string, string>;
}

/** Numbers in [0, 1), the same ones for a seed (mulberry32). */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `size` held Scenes over the 40 days before `nowMs` and the odd older one, a Studio for about every `size / studios` of them. */
export function heldCatalogue(size: number, studios: number, nowMs: number, seed = 168): HeldCatalogue {
  const random = seeded(seed);
  const below = (n: number) => Math.floor(random() * n);
  const day = (back: number) => new Date(nowMs - back * 86_400_000).toISOString().slice(0, 10);
  const out: HeldCatalogue = { held: [], now: [], sites: [], performers: [], stash: [], addresses: new Map() };
  const stashIdOf = (n: number, kind: number) => `5b0c2b1e-0000-4000-8${kind.toString().padStart(3, "0")}-${n.toString(16).padStart(12, "0")}`;

  // Performers: each with a name of one word too, which an item does not keep.
  for (let i = 0; i < 40; i++) out.performers.push({ id: tpdbUuid(i, 2), _id: i, name: `Person Number${i}`, disambiguation: null, aliases: [`Solo${i}`], extras: { gender: "Female", birthday: null } });

  // Studios: at StashDB's address; at a network's; with none; renamed since (the old name an alias on StashDB); two of the name on StashDB; not on StashDB.
  const onStash: string[][] = [];
  const renamed = new Map<number, TpdbSite>();
  for (let i = 0; i < studios; i++) {
    const kind = i % 6;
    const name = `Studio ${i} House`;
    const site: TpdbSite = { uuid: tpdbUuid(i, 1), id: 30_000 + i, parent_id: null, network_id: null, name, url: kind === 1 || kind === 4 ? "https://network.example" : kind === 2 ? null : `https://studio${i}.example` };
    out.sites.push(site);
    if (kind === 3) renamed.set(i, { ...site, name: `Studio ${i} Mansion` });
    const ids = kind === 5 ? [] : kind === 4 ? [stashIdOf(i, 1), stashIdOf(i, 2)] : [stashIdOf(i, 1)];
    for (const id of ids) out.addresses.set(id, `https://studio${i}.example/`);
    onStash.push(ids);
  }

  const stashScene = (n: number, t: TpdbScene, studio: string, changes: Partial<StashScene> = {}): StashScene => ({
    ...FakeStashDB.scene(n, nowMs - 5 * 86_400_000),
    id: stashIdOf(n, 3),
    title: t.title,
    release_date: t.date,
    duration: t.duration,
    studio: { id: studio, name: out.sites.find((s) => s.uuid === t.site!.uuid)!.name, parent: null },
    performers: t.performers.map((p) => ({ as: null, performer: { id: stashIdOf(p.parent!._id, 4), name: p.parent!.name, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } })),
    ...changes,
  });
  const credit = (i: number) => ({ id: tpdbUuid(1000 + i, 3), _id: 1000 + i, name: out.performers[i]!.name, parent: out.performers[i]! });

  let n = 0;
  let s = 0;
  const hold = (scene: TpdbScene, change: Partial<TpdbScene> = {}) => {
    const at = out.sites.findIndex((x) => x.uuid === scene.site?.uuid);
    const now = { ...scene, ...(renamed.has(at) ? { site: renamed.get(at)! } : {}), ...change };
    if (Object.keys(change).length > 0) now.last_updated = new Date(nowMs - 3_600_000).toISOString();
    out.held.push(scene);
    out.now.push(now);
    return now;
  };
  while (out.held.length < size) {
    const at = below(studios);
    const who = below(40);
    const made: TpdbScene = {
      ...tpdbScene(++n, day(random() < 0.8 ? below(40) : 40 + below(400)), nowMs - 60 * 86_400_000),
      // Ids in an order of their own, as ThePornDB's are.
      id: `${below(0xffffffff).toString(16).padStart(8, "0")}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`,
      title: `Title Number ${n}`,
      site: out.sites[at]!,
      performers: [credit(who)],
      duration: random() < 0.1 ? null : 1800,
    };
    const ids = onStash[at]!;
    const studio = ids[below(Math.max(1, ids.length))];
    const kind = below(24);
    // Most Scenes StashDB lacks, some at a Studio it does not hold.
    if (studio === undefined || kind < 9) hold(made);
    else {
      const add = (t: TpdbScene, changes: Partial<StashScene> = {}) => out.stash.push(stashScene(++s, t, studio, changes));
      const other = `5b0c2b1e-0000-4000-8001-${((at + 6) % studios).toString(16).padStart(12, "0")}`;
      if (kind < 12) add(hold(made));
      // The Performer in common only by the one-word name.
      else if (kind === 12) add(hold(made), { performers: stashScene(0, made, studio).performers.map((p) => ({ ...p, as: `Solo${who}`, performer: { ...p.performer, id: stashIdOf(who, 5), name: "Someone Else" } })) });
      else if (kind === 13) add(hold(made), { title: `${made.title} Part 2` });
      else if (kind === 14) add(hold(made), { performers: stashScene(0, { ...made, performers: [credit((who + 1) % 40)] }, studio).performers });
      else if (kind === 15) {
        // Two of ThePornDB's for one of StashDB's; the second lists its Performer by the one-word name.
        add(hold(made));
        hold({ ...made, id: `${below(0xffffffff).toString(16).padStart(8, "0")}-0000-4000-8000-${(++n).toString(16).padStart(12, "0")}`, _id: n });
      } else if (kind === 16) {
        // Two of StashDB's for one of ThePornDB's, the second by a one-word name.
        const t = hold(made);
        add(t);
        add(t, { title: "Another Cut", performers: stashScene(0, t, studio).performers.map((p) => ({ ...p, as: `Solo${who}`, performer: { ...p.performer, id: stashIdOf(who, 5), name: "Someone Else" } })) });
      } else if (kind === 17) add(hold({ ...made, performers: [] }), { performers: stashScene(0, made, studio).performers });
      else if (kind === 18) add(hold(made), { performers: [] });
      else if (kind === 19) add(hold({ ...made, performers: [] }, { performers: made.performers }));
      else if (kind === 20) {
        // No date when it was kept, or still none.
        if (random() < 0.5) add(hold({ ...made, date: null }, { date: made.date }));
        else {
          add(made);
          hold({ ...made, date: null });
        }
      } else if (kind === 21) add(hold({ ...made, title: "Working Title" }, { title: made.title }));
      else if (kind === 22) {
        // Another day when it was kept; for half, a second Scene ThePornDB has of the same twin.
        const t = hold({ ...made, date: day(500 + below(50)) }, { date: made.date });
        add(t);
        if (random() < 0.5) hold({ ...t, last_updated: made.last_updated, id: `${below(0xffffffff).toString(16).padStart(8, "0")}-0000-4000-8000-${(++n).toString(16).padStart(12, "0")}`, _id: n });
      } else if (onStash[(at + 6) % studios]!.length > 0 && at % 6 === 0) {
        // Another Studio when it was kept, or none.
        const was = random() < 0.5 ? null : out.sites[(at + 6) % studios]!;
        add(hold({ ...made, site: was }, { site: made.site }));
      } else add(hold(made), { studio: { id: other, name: "A Sister", parent: null } });
    }
  }
  return out;
}
