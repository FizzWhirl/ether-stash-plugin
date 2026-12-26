// Available Scenes rechecked in the background (`src/playback/recheck.ts`, 2026-11-25): the
// debrid cache asked again, the first ready torrent's running time checked once, and a Scene left
// with nothing that plays now written as not Available, whichever Catalogue source it is from.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { hiddenFromLists, isHiddenFromLists } from "../src/local/file-marks.ts";
import { PACE_KEY } from "../src/theporndb/client.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { sceneFromThePornDB } from "../src/theporndb/source.ts";
import { tpdbScene } from "../src/testing/fake-theporndb.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import { notePrepared } from "../src/playback/prepared.ts";
import { BUCKETS_PER_CALL, dueAt, PROBES_PER_CALL, UNMARK_PER_CALL, readRecheck, RECHECK_EVERY_MS, spreadOf, RECHECK_GAP_MS, RECHECK_KEY, recheckDueAt, recheckStep, recheckWanted, runRecheckNow } from "../src/playback/recheck.ts";
import type { Candidate } from "../src/playback/search.ts";
import { bucketOf, ReleaseStore } from "../src/playback/store.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { scanLocalFile } from "./local-file.ts";

const NOW = 1_800_000_000_000;
const T1: Candidate = { title: "Studio.26.01.01.Scene.1080p", infoHash: "a".repeat(40), cached: true };
const T2: Candidate = { title: "Studio.26.01.01.Scene.720p", infoHash: "b".repeat(40), cached: true };
const NZB: Candidate = { title: "Studio.26.01.01.Scene.1080p.nzb", nzbRef: "https://nzb.example/1" };

/** The release-store key index a Scene id lands in. */
const keyOf = (id: string) => parseInt(bucketOf(id).slice("releases/".length), 16);

function setUp(opts: { cached?: (hash: string) => boolean; seconds?: number; upsertFails?: boolean } = {}) {
  const host = new MemoryHost();
  const db = new FakeStashDB();
  const scene = { ...FakeStashDB.scene(1, NOW), duration: 1800 };
  db.scenes = [scene];
  const calls: Record<string, unknown>[] = [];
  const probes: unknown[] = [];
  (host as unknown as { sources: unknown }).sources = {
    resolve: (q: { kind: string; infoHashes?: string[] }) => {
      calls.push(q);
      return { candidates: (q.infoHashes ?? []).map((h) => ({ infoHash: h, cached: opts.cached ? opts.cached(h) : true })) };
    },
  };
  (host as unknown as { media: unknown }).media = { probe: async (s: unknown) => (probes.push(s), { durationSec: opts.seconds ?? 1790 }) };
  host.kinds!.upsert(KIND, [sceneToItem(scene, true)]);
  if (opts.upsertFails) {
    const real = host.kinds!.upsert.bind(host.kinds);
    let failing = true;
    (host.kinds as { upsert: unknown }).upsert = (kind: string, items: unknown[]) => {
      if (failing) throw new Error("kinds.upsert: deadline exceeded");
      return real(kind, items as never);
    };
    return { host, db, scene, calls, probes, heal: () => (failing = false) };
  }
  return { host, db, scene, calls, probes, heal: () => undefined };
}

/** Start the cycle at the Scene's key, so the call reads it. */
const startAt = async (host: MemoryHost, id: string) =>
  host.kv.put(RECHECK_KEY, JSON.stringify({ v: 1, since: NOW - RECHECK_EVERY_MS, next: keyOf(id), freshSeen: NOW, unmark: [], lastAt: 0, cycle: { checked: 0, dropped: 0, probed: 0, wrong: 0, unmarked: 0, startedAt: NOW } }));

const availability = (host: MemoryHost, id: string) => (host.storedItems(KIND).find((i) => i.id === id)?.fields as { availability?: string } | undefined)?.availability;

describe("rechecking Available Scenes", () => {
  it("writes a Scene as not Available when the debrid service no longer holds its torrent", async () => {
    const { host, db, scene, calls } = setUp({ cached: () => false });
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...T1 }], checkedAt: NOW - RECHECK_EVERY_MS }));
    await startAt(host, scene.id);
    const step = await recheckStep(host, NOW + 1000);
    assert.equal(calls.filter((c) => c.kind === "debrid_check").length, 1, "one debrid check for the call");
    assert.equal((await new ReleaseStore(host).get(scene.id))!.releases[0]!.cached, false);
    assert.equal(availability(host, scene.id), "no");
    const item = host.storedItems(KIND).find((i) => i.id === scene.id)!;
    assert.equal(item.title, scene.title, "the whole item");
    assert.equal(step.progress, "1 Available Scene rechecked, 1 torrent no longer held by a debrid service, 1 Scene no longer Available.");
    assert.deepEqual(host.logs, ["info: Recheck: Rechecked 1 Available Scene; 1 torrent is no longer held by the debrid service; 1 no longer Available."]);
  });

  it("asks Ether through the descriptor whether debrid still holds a torrent known by it alone", async () => {
    // `debrid_check` takes info hashes only; `release_files` fetches the torrent, then asks debrid (kindresolver.go at 9e06f652a).
    const { host, db, scene, calls } = setUp();
    (host.sources as { resolve: unknown }).resolve = (q: { kind: string; candidate?: Candidate }) => (calls.push(q), { candidates: q.kind === "release_files" ? [{ ...q.candidate, infoHash: "d".repeat(40) }] : [] });
    const described: Candidate = { title: "Studio.26.01.01.Scene.1080p", torrentRef: "r1:" + "d".repeat(64), cached: true };
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [described], checkedAt: NOW - RECHECK_EVERY_MS }));
    await startAt(host, scene.id);
    await recheckStep(host, NOW + 1000);
    assert.equal(calls.filter((c) => c.kind === "release_files").length, 1);
    assert.equal((await new ReleaseStore(host).get(scene.id))!.releases[0]!.cached, false);
    assert.equal(availability(host, scene.id), "no");
  });

  it("keeps a Scene Available while another release still plays, the one held put first", async () => {
    const { host, db, scene } = setUp({ cached: (h) => h === T2.infoHash });
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...T1 }, { ...T2 }], checkedAt: NOW - RECHECK_EVERY_MS }));
    await startAt(host, scene.id);
    await recheckStep(host, NOW + 1000);
    const record = (await new ReleaseStore(host).get(scene.id))!;
    assert.equal(record.releases[0]!.infoHash, T2.infoHash);
    assert.equal(availability(host, scene.id), "yes");
  });

  it("checks the first ready torrent's running time once, and not again once it fits", async () => {
    const { host, db, scene, probes } = setUp({ seconds: 1790 });
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...T1 }], checkedAt: NOW - RECHECK_EVERY_MS }));
    await startAt(host, scene.id);
    await recheckStep(host, NOW + 1000);
    assert.equal(probes.length, 1);
    assert.ok((await new ReleaseStore(host).get(scene.id))!.lengthChecked);
    await startAt(host, scene.id);
    await recheckStep(host, NOW + 2000);
    assert.equal(probes.length, 1, "a file's length does not change");
    assert.equal(availability(host, scene.id), "yes");
  });

  it("writes a Scene as not Available when its only ready torrent is the wrong length", async () => {
    const { host, db, scene } = setUp({ seconds: 577 });
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...T1 }], checkedAt: NOW - RECHECK_EVERY_MS }));
    await startAt(host, scene.id);
    const step = await recheckStep(host, NOW + 1000);
    assert.equal((await new ReleaseStore(host).get(scene.id))!.releases.length, 0);
    assert.equal(availability(host, scene.id), "no");
    assert.equal(step.progress, "1 Available Scene rechecked, 1 Release of the wrong length put aside, 1 Scene no longer Available.");
    assert.match(host.logs.at(-1)!, /1 checked for running time, 1 the wrong length; 1 no longer Available/);
  });

  it("leaves a Scene that plays from Usenet alone: no debrid check, no probe", async () => {
    const { host, db, scene, calls, probes } = setUp();
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...NZB, usenetOk: true, usenetCheckedAt: NOW }], checkedAt: NOW - RECHECK_EVERY_MS }));
    await startAt(host, scene.id);
    const step = await recheckStep(host, NOW + 1000);
    assert.equal(calls.length, 0);
    assert.equal(probes.length, 0);
    assert.equal(availability(host, scene.id), "yes");
    assert.equal(step.progress, "1 Available Scene rechecked.");
  });

  it("says 'Nothing new.' when no Scene was due, with the run's counts in the log", async () => {
    const { host, db } = setUp();
    const step = await recheckStep(host, NOW + 1000);
    assert.deepEqual(step, { done: true, progress: "Nothing new." });
    assert.deepEqual(host.logs, ["info: Recheck: Rechecked 0 Available Scenes; 0 no longer Available."]);
  });

  it("writes the Scenes waiting to be turned off a few at a time, skipping any that start at once", async () => {
    const { host, db } = setUp();
    const ids = Array.from({ length: UNMARK_PER_CALL + 5 }, (_, i) => `u${i}`);
    db.scenes = ids.map((id, i) => ({ ...FakeStashDB.scene(i + 10, NOW), id, duration: 1800 }));
    host.kinds!.upsert(KIND, db.scenes.map((sc) => sceneToItem(sc, true)));
    // A torrent nobody holds: the Scene waits for a download, so it is not Available.
    await new ReleaseStore(host).update("u1", () => ({ releases: [{ ...T1, cached: false }], checkedAt: NOW }));
    // One that starts at once is left Available.
    await new ReleaseStore(host).update("u2", () => ({ releases: [{ ...T2 }], checkedAt: NOW }));
    await host.kv.put(RECHECK_KEY, JSON.stringify({ v: 1, since: NOW, next: 0, freshSeen: NOW, unmark: ids, lastAt: 0, cycle: { checked: 0, dropped: 0, probed: 0, wrong: 0, unmarked: 0, startedAt: NOW } }));
    await recheckStep(host, NOW + 1000);
    assert.equal(availability(host, "u1"), "no");
    assert.equal(availability(host, "u2"), "yes");
    assert.equal(availability(host, ids.at(-1)!), "yes", "past this call's share");
    assert.equal((await readRecheck(host)).unmark.length, 5, "the rest wait for the next call");
    await recheckStep(host, NOW + RECHECK_GAP_MS + 2000);
    assert.equal(availability(host, ids.at(-1)!), "no");
    assert.equal((await readRecheck(host)).unmark.length, 0);
  });

  it("takes a Scene made Available since the last call first, wherever the cycle is", async () => {
    const { host, db, scene, probes } = setUp();
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...T1 }], checkedAt: NOW - RECHECK_EVERY_MS }));
    await host.kv.put(RECHECK_KEY, JSON.stringify({ v: 1, since: NOW - RECHECK_EVERY_MS, next: (keyOf(scene.id) + 100) % 256, freshSeen: NOW, unmark: [], lastAt: 0, cycle: { checked: 0, dropped: 0, probed: 0, wrong: 0, unmarked: 0, startedAt: NOW } }));
    await notePrepared(host.kv, scene.id, NOW + 500);
    await recheckStep(host, NOW + 1000);
    assert.equal(probes.length, 1, "probed though its key is not this call's");
    const state = await readRecheck(host);
    assert.equal(state.freshSeen, NOW + 500);
  });

  it("measures a key of many Scenes over several calls, writing the key once for their recheck dates", async () => {
    const { host, db, probes } = setUp();
    // Many Available Scenes in one key.
    const ids: string[] = [];
    for (let n = 0; ids.length < PROBES_PER_CALL + 3; n++) if (bucketOf(`10${n.toString(16)}`) === bucketOf("100")) ids.push(`10${n.toString(16)}`);
    db.scenes = ids.map((id, i) => ({ ...FakeStashDB.scene(i + 10, NOW), id, duration: 1800 }));
    host.kinds!.upsert(KIND, db.scenes.map((sc) => sceneToItem(sc, true)));
    const store = new ReleaseStore(host);
    for (const [i, id] of ids.entries()) await store.update(id, () => ({ releases: [{ ...T1, infoHash: i.toString(16).padStart(40, "c") }], checkedAt: NOW - RECHECK_EVERY_MS }));
    let puts = 0;
    const put = host.kv.put.bind(host.kv);
    host.kv.put = (k: string, v: string) => (k.startsWith("releases/") && puts++, put(k, v));
    await startAt(host, ids[0]!);
    await recheckStep(host, NOW + 1000);
    assert.equal(probes.length, PROBES_PER_CALL);
    assert.equal((await readRecheck(host)).probe?.length, 3, "the rest wait for the next call");
    assert.equal(puts, 1 + PROBES_PER_CALL, "the key written once for the recheck dates, then once for each length that fitted");
    await recheckStep(host, NOW + 2000);
    assert.equal(probes.length, PROBES_PER_CALL + 3, "the next call goes on with them, though its keys are others");
    assert.deepEqual((await readRecheck(host)).probe, []);
  });

  it("tries a failed write again at the next call", async () => {
    const { host, db, scene, heal } = setUp({ cached: () => false, upsertFails: true });
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...T1 }], checkedAt: NOW - RECHECK_EVERY_MS }));
    await startAt(host, scene.id);
    await recheckStep(host, NOW + 1000);
    assert.deepEqual((await readRecheck(host)).unmark, [scene.id]);
    assert.equal(availability(host, scene.id), "yes");
    heal();
    await recheckStep(host, NOW + 2000);
    assert.equal(availability(host, scene.id), "no");
    assert.deepEqual((await readRecheck(host)).unmark, []);
  });

  it("moves through the 256 keys a few a call, keeping the last full week's counts", async () => {
    const { host, db } = setUp();
    await host.kv.put(RECHECK_KEY, JSON.stringify({ v: 1, since: NOW - RECHECK_EVERY_MS, next: 254, freshSeen: NOW, unmark: [], lastAt: 0, cycle: { checked: 5, dropped: 1, probed: 0, wrong: 0, unmarked: 1, startedAt: NOW - RECHECK_EVERY_MS } }));
    await recheckStep(host, NOW);
    const state = await readRecheck(host);
    assert.equal(state.next, (254 + BUCKETS_PER_CALL) % 256);
    assert.equal(state.last?.checked, 5);
    assert.equal(state.cycle.checked, 0);
  });

  it("rechecks each Scene a week after its last recheck, not before", async () => {
    const { host, db, scene, calls } = setUp();
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...T1 }], checkedAt: NOW - RECHECK_EVERY_MS }));
    await startAt(host, scene.id);
    await recheckStep(host, NOW + 1000);
    assert.equal(calls.length, 1);
    assert.equal((await new ReleaseStore(host).get(scene.id))!.recheckedAt, NOW + 1000);
    await startAt(host, scene.id);
    await recheckStep(host, NOW + 1000 + RECHECK_EVERY_MS - 60_000);
    assert.equal(calls.length, 1, "not due yet");
    await startAt(host, scene.id);
    await recheckStep(host, NOW + 1000 + RECHECK_EVERY_MS);
    assert.equal(calls.length, 2, "due a week on");
  });

  it("dates a Scene whose Releases a new search replaced from when they were found", () => {
    const since = NOW;
    assert.equal(dueAt("x", { releases: [T1], checkedAt: NOW + 5_000 }, since), NOW + 5_000 + RECHECK_EVERY_MS, "a search after the first call");
    assert.equal(dueAt("x", { releases: [T1], checkedAt: 0, hintedAt: NOW + 9_000 }, since), NOW + 9_000 + RECHECK_EVERY_MS, "a hint's torrents");
    assert.equal(dueAt("x", { releases: [T1], checkedAt: NOW + 5_000, recheckedAt: NOW + 7_000 }, since), NOW + 7_000 + RECHECK_EVERY_MS, "its own recheck first");
    const before = dueAt("x", { releases: [T1], checkedAt: NOW - 1000 }, since);
    assert.equal(before, since + Math.round(spreadOf("x") * RECHECK_EVERY_MS), "found before the first call: its place in the week");
  });

  it("spreads Scenes Available before the first call over the week after it, by id", () => {
    const since = NOW;
    const due = Array.from({ length: 700 }, (_, i) => dueAt(`01a${i.toString(16)}-scene`, { releases: [T1], checkedAt: 0 }, since) - since);
    assert.ok(due.every((d) => d >= 0 && d <= RECHECK_EVERY_MS));
    const perDay = Array.from({ length: 7 }, (_, d) => due.filter((x) => Math.floor(x / (RECHECK_EVERY_MS / 7)) === d).length);
    assert.ok(perDay.every((n) => n > 60 && n < 140), `about 100 a day: ${perDay}`);
    assert.equal(spreadOf("x"), spreadOf("x"), "the same day every time");
  });

  it("is wanted once the last call is old enough, with either source's key, and never without one", async () => {
    const host = new MemoryHost();
    await host.kv.put(RECHECK_KEY, JSON.stringify({ v: 1, since: NOW - RECHECK_EVERY_MS, next: 0, freshSeen: NOW, unmark: [], lastAt: NOW, cycle: { checked: 0, dropped: 0, probed: 0, wrong: 0, unmarked: 0, startedAt: NOW } }));
    assert.equal(await recheckWanted(host, NOW + RECHECK_GAP_MS), false, "no key");
    host.secrets.set(API_KEY_SECRET, "key");
    assert.equal(await recheckWanted(host, NOW + 60_000), false);
    assert.equal(await recheckWanted(host, NOW + RECHECK_GAP_MS), true);
    host.secrets.delete(API_KEY_SECRET);
    host.secrets.set(THEPORNDB_KEY_SECRET, "token");
    assert.equal(await recheckWanted(host, NOW + RECHECK_GAP_MS), true, "ThePornDB alone");
    assert.equal(await recheckDueAt(host, NOW), NOW + RECHECK_GAP_MS);
    assert.equal(await runRecheckNow(host, NOW + 60_000), true);
    assert.equal(await recheckWanted(host, NOW + 60_000), true, "Run now");
  });
  it("keeps a Scene with a Local file Available and marked when its Releases stop playing (local library, ticket 05)", async () => {
    const { host, db, scene } = setUp({ cached: () => false, seconds: 577 });
    // A Scene a file's name can Match: dated, with a Performer.
    const nomi = { id: "p-nomi", name: "Nomi Carter", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null };
    db.scenes[0] = { ...scene, title: "Corrupting Abstinence", release_date: "2026-01-01", performers: [{ as: null, performer: nomi }] } as typeof scene;
    await scanLocalFile(host, db, "2026-01-01 Nomi Carter - Corrupting Abstinence.mp4", 1795, NOW);
    assert.equal((host.storedItems(KIND).find((i) => i.id === scene.id)!.fields as Record<string, unknown>).localFile, "yes", "the scan found it");
    // One torrent the debrid service no longer holds, one ready but the wrong length.
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...T2 }, { ...T1 }], checkedAt: NOW - RECHECK_EVERY_MS }));
    await startAt(host, scene.id);
    await recheckStep(host, NOW + 1000);
    await recheckStep(host, NOW + 2000);
    const fields = host.storedItems(KIND).find((i) => i.id === scene.id)!.fields as Record<string, unknown>;
    assert.equal(fields.availability, "yes");
    assert.equal(fields.localFile, "yes");
  });
});

describe("rechecking ThePornDB's Scenes", () => {
  const KEYS: Record<string, string[]> = { "ThePornDB alone": [THEPORNDB_KEY_SECRET], "both keys": [API_KEY_SECRET, THEPORNDB_KEY_SECRET], "StashDB alone": [API_KEY_SECRET] };

  /** A kept ThePornDB Scene whose Performer is written as StashDB's, with one torrent, due now. */
  async function kept(opts: Parameters<typeof setUp>[0], secrets: string[]) {
    const { host, scene: stash, probes } = setUp(opts);
    for (const name of secrets) host.secrets.set(name, "key");
    const requests: unknown[] = [];
    // Neither source answers.
    host.http.fetch = async (request) => {
      requests.push(request);
      throw new Error("no answer");
    };
    const paired = { as: null, performer: { id: "sp-1", name: "Ada Lane", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } };
    const scene = { ...sceneFromThePornDB({ ...tpdbScene(6, "2026-11-02"), title: "Theirs", duration: 1800 }), performers: [paired] };
    host.kinds!.upsert(KIND, [sceneToItem(scene, true)]);
    await new ReleaseStore(host).update(scene.id, () => ({ releases: [{ ...T1 }], checkedAt: NOW - RECHECK_EVERY_MS }));
    await startAt(host, scene.id);
    return { host, scene, stash, probes, requests };
  }
  const itemOf = (host: MemoryHost, id: string) => host.storedItems(KIND).find((i) => i.id === id)!;

  for (const [name, secrets] of Object.entries(KEYS)) {
    it(`writes one as not Available when its torrent is no longer held, the rest of it as it was: ${name}`, async () => {
      const { host, scene, requests } = await kept({ cached: () => false }, secrets);
      const before = structuredClone(itemOf(host, scene.id));
      const pace = JSON.stringify({ v: 1, next: NOW + 60_000, until: NOW + 60_000, cooldownMs: 60_000 });
      await host.kv.put(PACE_KEY, pace);
      const step = await recheckStep(host, NOW + 1000);
      assert.deepEqual(itemOf(host, scene.id), { ...before, fields: { ...before.fields, availability: "no" } });
      assert.equal(step.progress, "1 Available Scene rechecked, 1 torrent no longer held by a debrid service, 1 Scene no longer Available.");
      assert.equal(requests.length, 0, "neither source is asked");
      assert.equal(await host.kv.get(PACE_KEY), pace, "no turn of ThePornDB's pace taken");
    });
  }

  it("puts aside a torrent of the wrong length, and keeps one that fits", async () => {
    const wrong = await kept({ seconds: 577 }, KEYS["ThePornDB alone"]!);
    await recheckStep(wrong.host, NOW + 1000);
    assert.equal(availability(wrong.host, wrong.scene.id), "no");
    const fits = await kept({ seconds: 1790 }, KEYS["ThePornDB alone"]!);
    await recheckStep(fits.host, NOW + 1000);
    assert.equal(fits.probes.length, 1);
    assert.equal(availability(fits.host, fits.scene.id), "yes");
  });

  it("leaves a Scene Ether cannot read for the next call, and rechecks the others", async () => {
    const { host, scene, stash } = await kept({ cached: () => false }, KEYS["both keys"]!);
    await new ReleaseStore(host).update(stash.id, () => ({ releases: [{ ...T2, cached: false }], checkedAt: NOW }));
    const state = await readRecheck(host);
    await host.kv.put(RECHECK_KEY, JSON.stringify({ ...state, unmark: [scene.id, stash.id] }));
    const items = host.kinds!.items;
    host.kinds!.items = (kind, cursor, limit) => {
      if (cursor.startsWith("tpdb-")) throw new Error("kinds.items: deadline exceeded");
      return items(kind, cursor, limit);
    };
    await recheckStep(host, NOW + 1000);
    assert.equal(availability(host, scene.id), "yes", "not read: as it was");
    assert.equal(availability(host, stash.id), "no", "the other settled");
    assert.deepEqual((await readRecheck(host)).unmark, [scene.id]);
    host.kinds!.items = items;
    await recheckStep(host, NOW + 2000);
    assert.equal(availability(host, scene.id), "no");
  });

  it("probes a Scene whose item could not be read at the next call", async () => {
    const { host, scene, probes } = await kept({ seconds: 577 }, KEYS["ThePornDB alone"]!);
    const items = host.kinds!.items;
    host.kinds!.items = () => {
      throw new Error("kinds.items: deadline exceeded");
    };
    await recheckStep(host, NOW + 1000);
    assert.equal(probes.length, 0);
    assert.equal(availability(host, scene.id), "yes");
    host.kinds!.items = items;
    await recheckStep(host, NOW + 2000);
    assert.equal(availability(host, scene.id), "no");
  });

  it("brings back neither a Merged Scene's hidden item nor a Scene the Catalogue no longer holds", async () => {
    const { host, scene, stash } = await kept({ cached: () => false }, KEYS["both keys"]!);
    host.kinds!.upsert(KIND, [hiddenFromLists(itemOf(host, scene.id))]);
    host.kinds!.delete(KIND, [stash.id]);
    await host.kv.put(RECHECK_KEY, JSON.stringify({ ...(await readRecheck(host)), unmark: [stash.id] }));
    await recheckStep(host, NOW + 1000);
    assert.equal(isHiddenFromLists(itemOf(host, scene.id)), true);
    assert.deepEqual(host.storedItems(KIND).map((i) => i.id), [scene.id]);
    assert.deepEqual((await readRecheck(host)).unmark, []);
  });
});
