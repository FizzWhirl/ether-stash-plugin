// Builds a v1.0.0 install's data with v1.0.0's own code and writes it as JSON, for
// `test/v1-upgrade.test.ts`: what Ether held for the install when the Owner upgraded. Run by
// `scripts/v1-fixtures.sh`, from a copy of the v1.0.0 tree (its `./src` imports are v1.0.0's).
//   node v1-fixtures.mts <year, or 0 for the whole> <out.json>
// `.mts`, so the repo's typecheck (which reads today's `src`) leaves it alone.
import { readFileSync, writeFileSync } from "node:fs";
import { catalogueStep } from "./src/catalogue/job.ts";
import { KIND } from "./src/catalogue/kind.ts";
import { localScanStep } from "./src/local/scan.ts";
import { answer } from "./src/stash/graphql.ts";
import type { StashScene } from "./src/stashdb/client.ts";
import { FakeStashDB, iso } from "./src/testing/fake-stashdb.ts";
import { MemoryHost } from "./src/testing/memory-host.ts";

const year = Number(process.argv[2]);
const out = process.argv[3]!;
const T0 = Date.parse("2026-12-10T10:00:00Z");
const u = (k: number) => `5b0c2b1e-0000-4000-8000-${String(k).padStart(12, "0")}`;
const NETWORK = { id: u(9001), name: "Big Harbour Network", parent: null };
const HARBOUR = { id: u(9002), name: "Harbour Pictures", parent: NETWORK };
const COVE = { id: u(9003), name: "Cove Films", parent: null };
const ada = { id: u(8001), name: "Ada Test", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null };
const bea = { id: u(8002), name: "Bea Other", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null };
const cal = { id: u(8003), name: "Cal Third", disambiguation: null, gender: "MALE", deleted: false, merged_into_id: null };

function scene(k: number, title: string, date: string | null, studio: unknown, performers: unknown[], production: string | null = null): StashScene {
  return {
    id: u(k), title, details: null, release_date: date, production_date: production, duration: 1800, code: null, director: null,
    deleted: false, created: iso(T0 - 400 * 86_400_000), updated: iso(T0 - 300 * 86_400_000 + k * 1000), urls: [],
    studio: studio as StashScene["studio"], performers: performers.map((p) => ({ as: null, performer: p })) as StashScene["performers"],
    tags: [{ id: u(7000 + k), name: k % 2 ? "Outdoors" : "Indoors" }], images: [],
  };
}

const world: StashScene[] = [
  scene(1, "Morning Tide", "2025-06-01", HARBOUR, [ada]),
  scene(2, "Harbour Lights", "2024-03-10", HARBOUR, [bea, cal]),
  scene(3, "First Of The Year", "2024-01-01", COVE, [bea]),
  scene(4, "Late Autumn", "2026-11-30", COVE, [cal, bea]),
  scene(11, "Old Pier Walk", "2019-05-01", HARBOUR, [bea]),
  scene(12, "Dusty Attic", "2018-02-02", COVE, [cal, bea]),
  scene(13, "Lighthouse Keepers", "2015-08-08", COVE, [bea]),
  scene(14, "Ada Before", "2020-04-04", COVE, [ada]),
  scene(15, "Undated Thing", null, COVE, [bea]),
];

const db = new FakeStashDB();
db.scenes = world;
const host = new MemoryHost();
host.secrets.set("stashdbApiKey", "key");
// What Ether stores for v1's settings: every declared default, and the Owner's year.
const schema = JSON.parse(readFileSync("settings.schema.json", "utf8")) as { groups: { fields: { key: string; default?: unknown }[] }[] };
const settings: Record<string, unknown> = {};
for (const g of schema.groups) for (const f of g.fields) if (f.default !== undefined) settings[f.key] = f.default;
settings.importFromYear = year;
(host as unknown as { settings: unknown }).settings = { get: () => settings };

let t = T0;
// The same bytes each run: every clock the code reads is this one.
Date.now = () => t;
const now = () => iso((t += 1000));
await host.kv.put("catalogue/build", "yes");
for (let i = 0; ; i++) {
  if (i === 400) throw new Error("the build did not finish");
  if ((await catalogueStep(host, { stashdb: db, now })).done) break;
}

// Local files: Old Pier Walk's (matched by name), Dusty Attic's (matched, then gone: Missing), and one no Scene matches.
const ROOT = "/own";
const file = (md5: string, durationSec: number) => ({ size: 1_000_000_000, mtime: 1_732_000_000, md5, video: { durationSec, width: 1920, height: 1080 } });
const scan = async () => {
  const h = host as unknown as { media?: unknown };
  h.media = { probe: host.fakeFolders.probe };
  try {
    // The scan's clock stands still within a call, so a call is never out of time.
    for (let i = 0; i < 80; i++) {
      const step = await localScanStep(host, { stashdb: db, now: () => t });
      t += 60_000;
      if (step.done) return;
    }
    throw new Error("the scan did not finish");
  } finally {
    delete h.media;
  }
};
host.fakeFolders.tree[ROOT] = {
  "HarbourPictures.19.05.01.Bea.Other.Old.Pier.Walk.mp4": file("11111111111111111111111111111111", 1795),
  "CoveFilms.18.02.02.Cal.Third.Bea.Other.Dusty.Attic.mp4": file("22222222222222222222222222222222", 1798),
  "holiday tape from the lake.mp4": file("33333333333333333333333333333333", 600),
};
// Enough other files that one going is under the 10% that holds a scan back for the Owner's yes.
for (let k = 0; k < 10; k++) (host.fakeFolders.tree[ROOT] as Record<string, unknown>)[`notes/readme-${k}.txt`] = { size: 100, mtime: 1_732_000_000, md5: String(k).repeat(32) };
await scan();
delete (host.fakeFolders.tree[ROOT] as Record<string, unknown>)["CoveFilms.18.02.02.Cal.Third.Bea.Other.Dusty.Attic.mp4"];
t += 86_400_000;
await scan();

// Watch history and Favourites, as StashFlow writes them.
const gql = (op: string, variables: Record<string, unknown>, viewer = "7") => answer(host, { operationName: op, variables }, { stashdb: db, viewer, names: async () => [] });
await gql("SceneAddPlay", { id: u(2) });
await gql("SceneAddPlay", { id: u(11) });
await gql("SceneUpdate", { input: { id: u(11), rating100: 80 } });
await gql("SceneSaveActivity", { id: u(4), resume_time: 300, play_duration: 300 }, "9");
await gql("UpdatePerformerFavorite", { id: ada.id, favorite: true });
await gql("UpdateTagFavorite", { id: u(7003), favorite: true }, "9");

const kv: Record<string, string> = {};
for (const key of await host.kv.list("")) kv[key] = (await host.kv.get(key))!;
const items: Record<string, unknown[]> = {};
for (const kind of [KIND, "performer"]) {
  const list = host.storedItems(kind);
  if (list.length) items[kind] = list;
}
writeFileSync(out, JSON.stringify({ about: `What Ether held for a v1.0.0 install ${year ? `importing from ${year}` : "of the whole of StashDB"}, written by v1.0.0's own code (scripts/v1-fixtures.sh, ticket #69): settings, KV, items; the StashDB world it was built from.`, settings, kv, items, stashdb: world }, null, 1) + "\n");
console.log(Object.entries(items).map(([k, v]) => `${k}: ${v.length} ${(v as { id: string }[]).map((i) => i.id.slice(-6)).join(" ")}`).join("\n"));
