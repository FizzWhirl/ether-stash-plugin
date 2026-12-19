// The storage budget (plan §8 Phase 4): caps on the two caches, room made for what must not be
// lost, a full store that never crashes a request, and what health and the Test button report.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { STATE_KEY } from "../src/catalogue/job.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import type { Host } from "../src/host.ts";
import type { Candidate } from "../src/playback/search.ts";
import { PutAside } from "../src/playback/put-aside.ts";
import { bucketOf, putMakingRoom, ReleaseStore, trim, type SceneReleases } from "../src/playback/store.ts";
import { handle, health } from "../src/plugin.ts";
import { stashRoute } from "../src/stash/routes.ts";
import { ViewerState } from "../src/stash/viewer-state.ts";
import { describeUsage, IMAGE_BUCKET_BYTES, isQuotaError, RELEASE_BUCKET_BYTES, StorageFull } from "../src/storage.ts";
import { MemoryHost, httpOf } from "../src/testing/memory-host.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";

const hex = (i: number, n = 32) => (i.toString(16).padStart(8, "0").repeat(Math.ceil(n / 8))).slice(0, n);
/** Ids that all land in the bucket `releases/ab`. */
/** The `i`th Scene id (in order) whose records share the key `releases/ab`. */
const SAME_KEY: string[] = [];
for (let n = 0; SAME_KEY.length < 400; n++) {
  const id = `${hex(n, 8)}-0000-4000-8000-${hex(n, 12)}`;
  if (bucketOf(id) === "releases/ab") SAME_KEY.push(id);
}
const idIn = (i: number) => SAME_KEY[i]!;
const release = (i: number): Candidate => ({
  infoHash: hex(i, 40),
  title: `Studio.24.11.15.Some.Performer.A.Long.Enough.Scene.Title.XXX.2160p.MP4-GRP ${i}`,
  size: 4_000_000_000,
  seeders: 100,
  indexer: "Indexer",
  score: 1000,
  resolution: 2160,
});
const full = (i: number, at: number): SceneReleases => ({ releases: [1, 2, 3, 4, 5].map((k) => release(i * 10 + k)), checkedAt: at });

describe("the memory host's kv quota, as Ether's", () => {
  it("refuses a put past the bytes quota, writing nothing", async () => {
    const host = new MemoryHost();
    host.kvQuotaBytes = 1000;
    await host.kv.put("a", "x".repeat(400));
    assert.throws(() => host.kv.put("b", "x".repeat(400)), (e: unknown) => isQuotaError(e));
    assert.equal(await host.kv.get("b"), null);
    // Replacing a value counts only the difference.
    await host.kv.put("a", "y".repeat(700));
    assert.deepEqual(await host.kv.usage!(), { bytes: 956, keys: 1, quotaBytes: 1000, quotaKeys: 10_000 });
  });

  it("refuses a new key past the keys quota", async () => {
    const host = new MemoryHost();
    host.kvQuotaKeys = 2;
    await host.kv.put("a", "1");
    await host.kv.put("b", "1");
    assert.throws(() => host.kv.put("c", "1"), /storage quota exceeded/);
    await host.kv.put("a", "2");
  });
});

describe("Release records", () => {
  it("cap each key, dropping Scenes with nothing found first, then those used longest ago", async () => {
    const host = new MemoryHost();
    const store = new ReleaseStore(host);
    await store.update(idIn(0), () => ({ releases: [], checkedAt: 999_999 }));
    for (let i = 1; i < 200; i++) await store.update(idIn(i), () => (full(i, i)));
    const raw = (await host.kv.get("releases/ab"))!;
    assert.ok(raw.length <= RELEASE_BUCKET_BYTES, `${raw.length} bytes`);
    assert.equal(await store.get(idIn(0)), null, "nothing-found goes first, however recent");
    assert.equal(await store.get(idIn(1)), null, "then the oldest");
    assert.ok(await store.get(idIn(199)), "the newest is kept");
    const kept = Object.keys(JSON.parse(raw)).length;
    assert.ok(kept > 100 && kept < 199, `${kept} kept`);
  });

  it("trim never drops the record being written", () => {
    const bucket: Record<string, SceneReleases> = { a: full(1, 1), b: full(2, 2) };
    assert.equal(trim(bucket, 10, "a"), 1);
    assert.deepEqual(Object.keys(bucket), ["a"]);
  });

  it("are skipped, not thrown, when storage is full of something else", async () => {
    const host = new MemoryHost();
    host.kvQuotaBytes = 3000;
    await host.kv.put("watch/1/a", "x".repeat(2400));
    await new ReleaseStore(host).update(idIn(1), () => (full(1, 1)));
    assert.equal(await new ReleaseStore(host).get(idIn(1)), null);
  });

  it("count Scenes searched and Available without parsing", async () => {
    const host = new MemoryHost();
    const store = new ReleaseStore(host);
    await store.update("00000000-0000-4000-8000-000000000001", () => (full(1, 1)));
    await store.update("ff000000-0000-4000-8000-000000000002", () => ({ releases: [], checkedAt: 1, hintReleases: [release(3)] }));
    await store.update(idIn(3), () => ({ releases: [release(4)], checkedAt: 1, putAside: PutAside.none.add({ infoHash: '"releases":[' }, "failedToPlay", 1) }));
    assert.deepEqual(await store.counts(), { scenes: 3, available: 2 });
  });
});

describe("a write that must not be lost", () => {
  it("drops old Release records to make room, then succeeds", async () => {
    const host = new MemoryHost();
    const store = new ReleaseStore(host);
    for (let i = 0; i < 300; i++) await store.update(`${hex(i, 2)}000000-0000-4000-8000-${hex(i, 12)}`, () => (full(i, i)));
    host.kvQuotaBytes = (await host.kv.usage!()).bytes + 300;
    await putMakingRoom(host.kv, "favourites/1", "x".repeat(5000));
    assert.equal((await host.kv.get("favourites/1"))!.length, 5000);
    assert.ok((await store.counts()).scenes < 300);
  });

  it("answers a Viewer with a plain error when nothing can be dropped", async () => {
    const host = new MemoryHost();
    host.kvQuotaBytes = 600;
    await host.kv.put("presets/2", "x".repeat(300));
    await assert.rejects(new ViewerState(host.kv, "1").setFavourite("performer", "p".repeat(400), true), StorageFull);
  });

  it("reaches StashFlow as a GraphQL error, not a failed request", async () => {
    const host = new MemoryHost();
    host.kvQuotaBytes = 300;
    const r = await stashRoute(host, {
      method: "POST",
      path: "/graphql",
      headers: { "X-Ether-Viewer": "1" },
      body: { operationName: "UpdatePerformerFavorite", query: "mutation UpdatePerformerFavorite { x }", variables: { id: "11111111-1111-4111-8111-111111111111", favorite: true } },
    });
    assert.equal(r.status, 200);
    assert.match(JSON.parse(r.body).errors[0].message, /storage is full/);
  });
});

describe("image refs", () => {
  it("cap each key, dropping the oldest", async () => {
    const host = new MemoryHost();
    (host as unknown as { http: Host["http"] }).http = httpOf(() => ({ status: 200, headers: { "Content-Type": "image/jpeg" }, body: "img" }));
    const ids = Array.from({ length: 400 }, (_, i) => `ab${hex(i, 6)}-0000-4000-8000-${hex(i, 12)}`);
    for (const i of ids) assert.equal((await stashRoute(host, { method: "GET", path: "/performer/x/image", query: { i } })).status, 200);
    const raw = (await host.kv.get("images/ab"))!;
    assert.ok(raw.length <= IMAGE_BUCKET_BYTES, `${raw.length} bytes`);
    const kept = Object.keys(JSON.parse(raw));
    assert.ok(!kept.includes(ids[0]!) && kept.includes(ids.at(-1)!));
  });
});

describe("health", () => {
  const withKey = () => {
    const host = new MemoryHost();
    host.secrets.set(API_KEY_SECRET, "key");
    (host as unknown as { settings: unknown }).settings = { get: () => ({ stashdbScope: "whole" }) };
    return host;
  };

  it("is ok with a key, no StashDB failure and room to spare", async () => {
    assert.deepEqual(await health(withKey()), { status: "ok", reason: "" });
  });

  it("asks for attention with no key", async () => {
    const h = await health(new MemoryHost());
    assert.equal(h.status, "attention");
    assert.match(h.reason, /StashDB API key/);
  });

  it("asks for attention when StashDB rejected the key or failed", async () => {
    const host = withKey();
    const state = (failure: string) => JSON.stringify({ version: 1, scenesSince: null, editsSince: null, run: null, lastFinished: null, lastError: { failure, message: "StashDB: timeout", at: "2026-11-20T10:00:00Z" } });
    // StashDB rejects the key when Test asks it: health follows its last answer (`status/setup.ts`).
    (host as unknown as { http: Host["http"] }).http = httpOf(() => ({ status: 401, headers: {}, body: "" }));
    await handle({ method: "POST", path: "/ether/test" }, host);
    assert.equal((await health(host)).reason, "StashDB rejected the API key; check it on StashDB's card on Ether's Integrations page.");
    (host as unknown as { http: Host["http"] }).http = httpOf(() => ({ status: 200, headers: {}, body: JSON.stringify({ data: { version: { version: "v0.10.3" }, me: { name: "x", roles: ["READ"] } } }) }));
    await handle({ method: "POST", path: "/ether/test" }, host);
    assert.equal((await health(host)).status, "ok");
    await host.kv.put(STATE_KEY, state("unreachable"));
    assert.match((await health(host)).reason, /last StashDB sync failed \(2026-11-20T10:00:00Z\): StashDB: timeout/);
  });

  it("asks for attention near full, by bytes or keys", async () => {
    const host = withKey();
    host.kvQuotaBytes = 10_000;
    await host.kv.put("x", "x".repeat(9000));
    const h = await health(host);
    assert.equal(h.status, "attention");
    assert.match(h.reason, /Storage is 93% full/);
    const keys = withKey();
    keys.kvQuotaKeys = 10;
    for (let i = 0; i < 9; i++) await keys.kv.put(`k${i}`, "1");
    assert.match((await health(keys)).reason, /90% full/);
  });

  it("works on a host without kv.usage (before v0.3.15)", async () => {
    const host = withKey();
    delete (host.kv as { usage?: unknown }).usage;
    assert.equal((await health(host)).status, "ok");
  });

  it("leaves through the router as Ether's JSON", async () => {
    const res = await handle({ method: "GET", path: "/ether/health" }, withKey());
    assert.deepEqual(JSON.parse(res.body as string), { status: "ok", reason: "" });
  });

  it("makes no network calls", async () => {
    const host = withKey();
    (host as unknown as { http: Host["http"] }).http = httpOf(() => assert.fail("health must not fetch"));
    await health(host);
  });
});

describe("storage use", () => {
  it("describes usage in MiB and keys", () => {
    assert.equal(describeUsage({ bytes: 3.25 * 1024 * 1024, keys: 1540, quotaBytes: 50 * 1024 * 1024, quotaKeys: 10_000 }), "Storage: 3.3 of 50.0 MiB, 1,540 of 10,000 keys.");
  });
});
