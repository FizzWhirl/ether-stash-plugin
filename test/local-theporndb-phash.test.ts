// Local files looked up on ThePornDB by pHash (#13, spec "Local files"): with a ThePornDB key, a
// file StashDB does not know (or every file, with no StashDB key) is asked of ThePornDB by its
// pHash before it becomes a Local Scene; a hit is that `tpdb-` Scene's Local file. StashDB is asked
// first when both keys are set. Driven through the scan job and Play, with the ThePornDB fake
// answering over the host's HTTP and the clock mocked (ThePornDB's requests are paced).

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { localSceneId, thePornDbId } from "../src/catalogue/scene-id.ts";
import { editLocalScene } from "../src/local/edit.ts";
import { localScanStep } from "../src/local/scan.ts";
import { handle } from "../src/plugin.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { localFilesPlayed } from "../src/testing/local-play.ts";
import { httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import type { TpdbScene } from "../src/theporndb/client.ts";
import { HELD_KEY } from "../src/theporndb/keep.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { STATE_KEY } from "../src/catalogue/state-key.ts";
import { stashDbStudiosOf } from "../src/theporndb/studio-pairs.ts";

const ROOT = "/Volumes/media/scenes";
const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;
const MD5 = "9e107d9d372bb6826bd81d3542a419d6";
const OSHASH = "a1b2c3d4e5f60718";
const PHASH = "f0e1d2c3b4a59687";
const OTHER_PHASH = "0123456789abcdef";
const STASHDB_SCENE = "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60";

const video = (more: Partial<FakeFile> = {}): FakeFile => ({
  size: 1_500_000_000,
  mtime: 1_732_000_000,
  md5: MD5,
  oshash: OSHASH,
  phash: PHASH,
  video: { durationSec: 1795, width: 1920, height: 1080 },
  ...more,
});

/** A ThePornDB Scene holding this pHash, of about the file's length. */
function onThePornDB(n: number, title: string, phash: string): TpdbScene {
  return { ...tpdbScene(n, "2026-11-02"), title, duration: 1800, hashes: [{ hash: phash, type: "PHASH", duration: 1796 }] };
}

/** A StashDB Scene holding the file's oshash. */
const onStashDB = (): StashScene =>
  ({
    id: STASHDB_SCENE, title: "Known To StashDB", release_date: "2024-03-15", production_date: null, duration: 1800, code: null, director: null,
    details: null, deleted: false, created: "2026-11-01T00:00:00Z", updated: "2026-11-01T00:00:00Z", urls: [],
    studio: { id: "st1", name: "Some Studio", parent: null }, performers: [], tags: [], images: [],
    fingerprints: [{ hash: OSHASH, algorithm: "OSHASH", duration: 1796, submissions: 2, reports: 0 }],
  }) as unknown as StashScene;

/** An install with a ThePornDB token saved, and a StashDB client when `stashdb` is given. */
function install(files: Record<string, FakeFile>, options: { stashdb?: StashScene[] } = {}) {
  const tpdb = new FakeThePornDB(() => Date.now());
  const host = new MemoryHost({ folders: { [ROOT]: files } });
  host.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  (host as unknown as { settings: unknown }).settings = { get: () => ({}) };
  (host as unknown as { http: unknown }).http = httpOf((request) => {
    if (request.url.startsWith("https://api.theporndb.net/")) return tpdb.fetch(request);
    return { status: 404, headers: {}, body: "" };
  });
  let db: FakeStashDB | undefined;
  if (options.stashdb) {
    db = new FakeStashDB();
    db.scenes = options.stashdb;
  }
  return { host, tpdb, db };
}
type Install = ReturnType<typeof install>;

/** One scan to its end, the clock moved on by each pause the scan asks for. */
async function scan(w: Install) {
  for (let i = 0; i < 2000; i++) {
    const step = await localScanStep(w.host, w.db ? { stashdb: w.db } : {});
    if (step.done) return;
    mock.timers.setTime(Date.now() + Math.max(1, step.continueInMs ?? 0));
  }
  throw new Error("the scan did not finish");
}

/** The Local files Play would play for the Scene. */
const localFiles = (host: MemoryHost, id: string) => localFilesPlayed(host, ROOT, id);

const isLocalScene = (host: MemoryHost, md5 = MD5) => host.storedItems("scene").some((i) => i.id === localSceneId(md5));
const hashLookups = (tpdb: FakeThePornDB) => tpdb.received.filter((r) => r.url.includes("/scenes/hash/")).map((r) => new URL(r.url));

function withClock(test: () => Promise<void>): () => Promise<void> {
  return async () => {
    mock.timers.enable({ apis: ["Date"], now: T0 });
    try {
      await test();
    } finally {
      mock.timers.reset();
    }
  };
}

describe("with only a ThePornDB key, a file whose pHash ThePornDB knows", () => {
  it(
    "is that Scene's Local file, not a Local Scene",
    withClock(async () => {
      const w = install({ "clip.mp4": video() });
      w.tpdb.scenes = [onThePornDB(1, "Poolside Afternoon", PHASH)];
      await scan(w);
      const id = thePornDbId(tpdbUuid(1));
      assert.deepEqual(await localFiles(w.host, id), ["clip.mp4"]);
      assert.equal(w.host.storedItems("scene").find((i) => i.id === id)?.title, "Poolside Afternoon");
      assert.equal(isLocalScene(w.host), false);
      const [asked] = hashLookups(w.tpdb);
      assert.equal(asked?.pathname, `/scenes/hash/${PHASH}`);
      assert.equal(asked?.searchParams.get("type"), "PHASH");
    }),
  );

  // #83: a fingerprint hit is a lookup, so on "Only when looked up" (the default) a creator site's Scene takes its file; on Off it does not.
  it(
    "is a creator site's Scene's Local file on Only when looked up, and a Local Scene on Off",
    withClock(async () => {
      const manyvids = { uuid: tpdbUuid(500, 1), id: 500, parent_id: null, network_id: null, name: "ManyVids", url: null };
      const page = { uuid: tpdbUuid(501, 1), id: 501, parent_id: 500, network_id: 500, name: "ManyVids: sisirose", url: null, parent: manyvids, network: manyvids };
      const clip = { ...onThePornDB(1, "Sisi Custom Clip", PHASH), site: page };
      const id = thePornDbId(tpdbUuid(1));
      const w = install({ "clip.mp4": video() });
      w.tpdb.scenes = [clip];
      await scan(w);
      assert.deepEqual(await localFiles(w.host, id), ["clip.mp4"]);
      assert.equal(isLocalScene(w.host), false);

      const off = install({ "clip.mp4": video() });
      (off.host as unknown as { settings: unknown }).settings = { get: () => ({ creatorSites: "false" }) };
      off.tpdb.scenes = [clip];
      await scan(off);
      assert.equal(off.host.storedItems("scene").some((i) => i.id === id), false);
      assert.equal(isLocalScene(off.host), true);
    }),
  );

  it(
    "is found for every such file, ThePornDB's pace waited for",
    withClock(async () => {
      const w = install({ "a.mp4": video(), "b.mp4": video({ md5: "0".repeat(32), oshash: "b1b2c3d4e5f60718", phash: OTHER_PHASH, mtime: 1_732_000_100 }) });
      w.tpdb.scenes = [onThePornDB(1, "Poolside Afternoon", PHASH), onThePornDB(2, "Rooftop", OTHER_PHASH)];
      await scan(w);
      assert.deepEqual([await localFiles(w.host, thePornDbId(tpdbUuid(1))), await localFiles(w.host, thePornDbId(tpdbUuid(2)))], [["a.mp4"], ["b.mp4"]]);
    }),
  );

  it(
    "names its Studio in StashFlow",
    withClock(async () => {
      const w = install({ "clip.mp4": video() });
      const site = { uuid: tpdbUuid(9, 1), id: 9, parent_id: null, network_id: null, name: "Only BBC", url: null };
      w.tpdb.scenes = [{ ...onThePornDB(1, "Poolside Afternoon", PHASH), site }];
      await scan(w);
      const query = "query FindStudio($id: ID!) { findStudio(id: $id) { id name } }";
      const reply = await handle({ method: "POST", path: "/ether/v1/frontend/stash/graphql", headers: { "X-Ether-Viewer": "12" }, body: JSON.stringify({ operationName: "FindStudio", query, variables: { id: `tpdb-${site.uuid}` } }) }, w.host);
      const body = (typeof reply.body === "string" ? JSON.parse(reply.body) : reply.body) as { data?: { findStudio: { name: string } | null } };
      assert.equal(body.data?.findStudio?.name, "Only BBC");
    }),
  );

  it(
    "cannot be edited as a Local Scene: its details are ThePornDB's",
    withClock(async () => {
      const w = install({ "clip.mp4": video() });
      w.tpdb.scenes = [onThePornDB(1, "Poolside Afternoon", PHASH)];
      await scan(w);
      const outcome = await editLocalScene(w.host, thePornDbId(tpdbUuid(1)), { title: "Mine" });
      assert.deepEqual(outcome, { ok: false, reason: "Scenes from ThePornDB cannot be edited: their details are ThePornDB's." });
    }),
  );
});

describe("with only a ThePornDB key, a file ThePornDB does not know", () => {
  it(
    "becomes a Local Scene",
    withClock(async () => {
      const w = install({ "clip.mp4": video() });
      await scan(w);
      assert.equal(isLocalScene(w.host), true);
      assert.deepEqual(await localFiles(w.host, localSceneId(MD5)), ["clip.mp4"]);
    }),
  );

  it(
    "is folded into ThePornDB's Scene once ThePornDB learns its pHash, on the slow relook",
    withClock(async () => {
      const w = install({ "clip.mp4": video() });
      await scan(w);
      assert.equal(isLocalScene(w.host), true);
      w.tpdb.scenes = [onThePornDB(1, "Poolside Afternoon", PHASH)];
      mock.timers.setTime(Date.now() + 8 * DAY);
      await scan(w);
      assert.deepEqual(await localFiles(w.host, thePornDbId(tpdbUuid(1))), ["clip.mp4"]);
      assert.deepEqual(await localFiles(w.host, localSceneId(MD5)), ["clip.mp4"], "asked for still, the Local Scene plays ThePornDB's");
    }),
  );
});

// #130: the relook asks one Local Scene a request, and saves only the next ones each time.
it(
  "the slow relook asks ThePornDB of every Local Scene, saving no long list at each request",
  withClock(async () => {
    const files = 130;
    const hex = (n: number) => (0xabc000 + n).toString(16);
    const tree = Object.fromEntries(Array.from({ length: files }, (_, i) => [`clip-${i}.mp4`, video({ size: 1_500_000_000 + i, md5: hex(i).padStart(32, "1"), oshash: hex(i).padStart(16, "2"), phash: hex(i).padStart(16, "3") })]));
    const w = install(tree);
    await scan(w);
    const before = hashLookups(w.tpdb).length;
    mock.timers.setTime(Date.now() + 8 * DAY);
    let longest = 0;
    const put = w.host.kv.put.bind(w.host.kv);
    w.host.kv.put = (key, value) => {
      const run = key === "local/scan" ? (JSON.parse(value) as { run?: { relook?: string[]; relookOnThePornDB?: string[] } }).run : undefined;
      if (run && !run.relook) longest = Math.max(longest, run.relookOnThePornDB?.length ?? 0);
      return put(key, value);
    };
    await scan(w);
    const asked = hashLookups(w.tpdb).slice(before).map((u) => u.pathname);
    assert.equal(new Set(asked).size, files);
    assert.ok(longest > 0 && longest <= 50, `${longest} saved at once`);
  }),
);

describe("with both keys", () => {
  it(
    "StashDB is asked first: a file it knows is never looked up on ThePornDB",
    withClock(async () => {
      const w = install({ "clip.mp4": video() }, { stashdb: [onStashDB()] });
      w.tpdb.scenes = [onThePornDB(1, "Poolside Afternoon", PHASH)];
      await scan(w);
      assert.deepEqual(await localFiles(w.host, STASHDB_SCENE), ["clip.mp4"]);
      assert.deepEqual(hashLookups(w.tpdb), []);
    }),
  );

  it(
    "a file StashDB does not know is looked up on ThePornDB before it becomes a Local Scene",
    withClock(async () => {
      const w = install({ "clip.mp4": video() }, { stashdb: [] });
      w.tpdb.scenes = [onThePornDB(1, "Poolside Afternoon", PHASH)];
      await scan(w);
      assert.deepEqual(await localFiles(w.host, thePornDbId(tpdbUuid(1))), ["clip.mp4"]);
      assert.equal(isLocalScene(w.host), false);
    }),
  );
});

describe("a ThePornDB Scene's Local file", () => {
  it(
    "moved to another folder stays that Scene's",
    withClock(async () => {
      const w = install({ "clip.mp4": video() });
      w.tpdb.scenes = [onThePornDB(1, "Poolside Afternoon", PHASH)];
      await scan(w);
      const tree = w.host.fakeFolders.tree[ROOT]!;
      tree["moved/clip.mp4"] = tree["clip.mp4"]!;
      delete tree["clip.mp4"];
      mock.timers.setTime(Date.now() + 60 * 60_000);
      await scan(w);
      assert.deepEqual(await localFiles(w.host, thePornDbId(tpdbUuid(1))), ["moved/clip.mp4"]);
    }),
  );
});

describe("with both keys, a file whose pHash ThePornDB knows and StashDB's Scenes do not", () => {
  const site = { uuid: tpdbUuid(40, 1), id: 40, parent_id: null, network_id: null, name: "Only BBC", url: "https://onlybbc.com" };
  const ada = { id: tpdbUuid(41, 2), _id: 41, name: "Ada Lane", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };
  const STUDIO = "5b0c2b1e-0000-4000-8000-0000000000bb";
  /** ThePornDB's Scene, at Only BBC with Ada, Tagged `Big-Tits`. */
  const hit = (): TpdbScene => ({
    ...onThePornDB(1, "Poolside Afternoon", PHASH),
    date: "2026-11-02",
    site,
    performers: [{ id: tpdbUuid(42, 3), _id: 42, name: "Ada Lane", parent: ada }],
    tags: [{ id: 7, uuid: tpdbUuid(7, 4), name: "Big-Tits" }],
  });
  /** StashDB's Scene at its Only BBC with Ada, on `date`, named `title`; Tagged `Big Tits`. */
  const stashScene = (title: string, date: string): StashScene =>
    ({
      ...onStashDB(),
      fingerprints: [],
      title,
      release_date: date,
      studio: { id: STUDIO, name: "Only BBC", parent: null },
      performers: [{ as: null, performer: { id: "sp-ada", name: "Ada Lane", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }],
      tags: [{ id: "st-tits", name: "Big Tits", description: null, aliases: [] }],
    }) as unknown as StashScene;

  /** Both keys saved, StashDB's fake answering over the host's HTTP too (the keep's Tag list and pairings). */
  function bothKeys(stashdb: StashScene[]) {
    const w = install({ "clip.mp4": video({ oshash: "ffffffffffffffff" }) }, { stashdb });
    w.db!.details.studio = (s) => (s.id === STUDIO ? { urls: [{ url: "https://www.onlybbc.com/" }] } : {});
    w.host.secrets.set(API_KEY_SECRET, "key");
    const wire = stashdbFetch(w.db!);
    (w.host as unknown as { http: unknown }).http = httpOf((request) => (request.url.startsWith("https://api.theporndb.net/") ? w.tpdb.fetch(request) : wire(request)));
    w.tpdb.scenes = [hit()];
    return w;
  }

  it(
    "is kept as ThePornDB's through its keep: its Tags as StashDB's, and its sync on",
    withClock(async () => {
      const w = bothKeys([stashScene("Elsewhere", "2026-10-01")]);
      await scan(w);
      const id = thePornDbId(tpdbUuid(1));
      assert.deepEqual(await localFiles(w.host, id), ["clip.mp4"]);
      const item = w.host.storedItems("scene").find((i) => i.id === id);
      assert.deepEqual(item?.fields?.tags, ["Big Tits"], "the Tag StashDB holds by that name");
      assert.equal(await w.host.kv.get(HELD_KEY), "1", "ThePornDB's sync keeps it current");
    }),
  );

  it(
    "is the StashDB Scene's Local file when StashDB surely holds the same Scene",
    withClock(async () => {
      const w = bothKeys([stashScene("Poolside Afternoon", "2026-11-02")]);
      await scan(w);
      assert.deepEqual(await localFiles(w.host, STASHDB_SCENE), ["clip.mp4"]);
      assert.equal(w.host.storedItems("scene").some((i) => i.id === thePornDbId(tpdbUuid(1))), false, "no ThePornDB Scene beside it");
    }),
  );

  it(
    "stays ThePornDB's when StashDB's Scene that day is not surely it (another title)",
    withClock(async () => {
      const w = bothKeys([stashScene("Poolside Evening", "2026-11-02")]);
      await scan(w);
      assert.deepEqual(await localFiles(w.host, thePornDbId(tpdbUuid(1))), ["clip.mp4"]);
    }),
  );
  it(
    "stays a Local Scene when What to import leaves its ThePornDB Scene out: never written past the keep",
    withClock(async () => {
      const w = bothKeys([]);
      (w.host as unknown as { settings: unknown }).settings = { get: () => ({ excludeStudios: ["Only BBC"] }) };
      await scan(w);
      assert.equal(w.host.storedItems("scene").some((i) => i.id === thePornDbId(tpdbUuid(1))), false);
      assert.equal(isLocalScene(w.host), true);
      assert.equal(await w.host.kv.get(HELD_KEY), null);
    }),
  );

  describe("and StashDB's key removed since", () => {
    /** Both keys as above, the Catalogue built from StashDB, then StashDB's key removed; `pair` remembers Only BBC's pairing. */
    async function removed(pair: string[] | null) {
      const w = bothKeys([]);
      await w.host.kv.put(STATE_KEY, JSON.stringify({ version: 1, scenesSince: new Date(T0).toISOString(), editsSince: null, run: null, lastError: null, lastFinished: T0 }));
      if (pair) await stashDbStudiosOf(w.host, { studiosLike: async () => [pair.length ? [{ id: pair[0]!, name: "Only BBC", aliases: [], urls: [{ url: "https://onlybbc.com/" }], parent: null }] : []] } as never, [{ id: `tpdb-${site.uuid}`, name: site.name, url: site.url }], Date.now());
      w.host.secrets.delete(API_KEY_SECRET);
      return { ...w, db: undefined };
    }

    it(
      "a hit of a Studio StashDB was found not to hold is ThePornDB's",
      withClock(async () => {
        const w = await removed([]);
        await scan(w);
        assert.deepEqual(await localFiles(w.host, thePornDbId(tpdbUuid(1))), ["clip.mp4"]);
      }),
    );

    it(
      "a hit of a Studio paired with StashDB's, or never asked about, stays a Local Scene",
      withClock(async () => {
        for (const pair of [[STUDIO], null]) {
          const w = await removed(pair);
          await scan(w);
          assert.equal(w.host.storedItems("scene").some((i) => i.id === thePornDbId(tpdbUuid(1))), false, String(pair));
          assert.equal(isLocalScene(w.host), true);
        }
      }),
    );
  });
});
