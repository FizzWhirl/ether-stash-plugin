// One module writes Scene items (`src/catalogue/write-scenes.ts`, #166). With both keys, a
// ThePornDB Scene keeps StashDB's Performers and Tags whoever writes its item again (the
// recent-release feed, a Pack's Match and its check, a Local file gone, Recheck); a Merged Scene
// stays hidden; and one Scene Ether refuses loses only itself. Driven through each job, both fakes
// answering over the host's HTTP and the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest, KindItemInput, ReleaseFile } from "../src/host.ts";
import { hiddenFromLists } from "../src/local/file-marks.ts";
import { retryLeaving } from "../src/local/leave.ts";
import { localScanStep } from "../src/local/scan.ts";
import { LocalFileStore } from "../src/local/store.ts";
import { installSources } from "../src/catalogue/sources.ts";
import { settle } from "../src/playback/availability.ts";
import { feedStep } from "../src/playback/feed.ts";
import { checkNextPackFile } from "../src/playback/pack-checks.ts";
import { withdrawAssigned, writeAssigned, type PackAssignment } from "../src/playback/pack-matching.ts";
import { PackStore } from "../src/playback/pack-store.ts";
import { notePrepared, readPrepared } from "../src/playback/prepared.ts";
import { RECHECK_EVERY_MS, RECHECK_KEY, recheckStep } from "../src/playback/recheck.ts";
import { keptKeyOf, releaseKey, type Candidate } from "../src/playback/search.ts";
import { packFileId } from "../src/playback/pack-match-record.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB, stashdbFetch } from "../src/testing/fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { fakeSources, httpOf, MemoryHost } from "../src/testing/memory-host.ts";
import { withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbPerformer, TpdbScene, TpdbSite, TpdbTag } from "../src/theporndb/client.ts";
import { keepThePornDBScenes } from "../src/theporndb/keep.ts";
import { THEPORNDB_KEY_SECRET } from "../src/theporndb/key.ts";
import { noteMergedInto } from "../src/theporndb/merged.ts";
import { sceneFromThePornDB } from "../src/theporndb/source.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;
const ROOT = "/Volumes/media/scenes";
const PHASH = "f0e1d2c3b4a59687";
const HASH = "3".repeat(40);
const NZB = "https://nzb.example/pack-1";

const SISI = "5b0c2b1e-0000-4000-8000-00000000515e";
const BIG_TITS = "5b0c2b1e-0000-4000-8000-00000000b1b1";
const solo: TpdbSite = { uuid: tpdbUuid(30300, 1), id: 30300, parent_id: null, network_id: null, name: "Solo Lounge", url: "https://sololounge.com" };
/** StashDB's Sisi Rose by the birthday, and StashDB's Big Tits by the spelling. */
const sisi: TpdbPerformer = { id: tpdbUuid(7, 2), _id: 7, name: "Sisi Rose", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: "1999-04-02", birthday_type: null, links: {} } };
const bigTits: TpdbTag = { id: 1, uuid: tpdbUuid(1, 4), name: "big-tits" };

function scene(n: number, title: string, date: string): TpdbScene {
  return {
    ...tpdbScene(n, date, T0 - 30 * DAY), title, created: `${date}T12:00:00.000000Z`, site: solo, tags: [bigTits], duration: 1800,
    performers: [{ id: tpdbUuid(1000 + n, 3), _id: 1000 + n, name: sisi.name, parent: sisi }],
    hashes: n === 1 ? [{ hash: PHASH, type: "PHASH", duration: 1796 }] : [],
  };
}
const morning = scene(1, "Morning Light", "2026-12-11");
const noon = scene(2, "Noon Light", "2026-12-12");
const evening = scene(3, "Evening Light", "2026-12-13");
const idOf = (s: TpdbScene) => `tpdb-${s.id}`;

const video: FakeFile = { size: 1_500_000_000, mtime: 1_732_000_000, md5: "9e107d9d372bb6826bd81d3542a419d6", oshash: "a1b2c3d4e5f60718", phash: PHASH, video: { durationSec: 1795, width: 1920, height: 1080 } };

/** Both keys saved, nothing kept yet; StashDB holds Sisi Rose and Big Tits, and no Scene of ThePornDB's. */
function install(sources: Parameters<typeof fakeSources>[0] = {}, settings: Record<string, unknown> = {}) {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.scenes = [morning, noon, evening];
  tpdb.sites = [solo];
  tpdb.performers = [sisi];
  tpdb.tags = [bigTits];
  const db = new FakeStashDB();
  db.scenes = [{
    ...FakeStashDB.scene(1, T0 - 5 * DAY), title: "Pool Party", release_date: "2026-12-01", duration: 1800, tags: [{ id: BIG_TITS, name: "Big Tits" }],
    performers: [{ as: null, performer: { id: SISI, name: "Sisi Rose", disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }],
  }];
  db.details.performer = (p) => (p.id === SISI ? { birth_date: "1999-04-02" } : {});
  const h = new MemoryHost({ folders: { [ROOT]: {} }, sources });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  h.secrets.set(API_KEY_SECRET, "key");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, stashdbScope: "whole", theporndbRecentDays: 0, ...settings }) };
  const stashdb = stashdbFetch(db);
  (h as unknown as { http: unknown }).http = httpOf((request: HostFetchRequest) => (request.url.startsWith("https://api.theporndb.net/") ? tpdb.fetch(request) : stashdb(request)));
  const item = (s: TpdbScene) => h.storedItems(KIND).find((i) => i.id === idOf(s));
  return { h, tpdb, db, item };
}
type Install = ReturnType<typeof install>;

const keep = (w: Install, scenes: TpdbScene[]) => keepThePornDBScenes(w.h, scenes.map(sceneFromThePornDB), Date.now());
const fieldsOf = (item: KindItemInput | undefined) => (item?.fields ?? {}) as Record<string, unknown>;

/** Fails unless the Scene is written with StashDB's Performer and Tag, and Available as given. */
function assertStashDbs(w: Install, s: TpdbScene, availability: "yes" | "no") {
  const f = fieldsOf(w.item(s));
  assert.deepEqual([f.performerIds, f.tags, f.availability], [[SISI], ["Big Tits"], availability]);
  const { stash } = w.item(s)!.hints as { stash: { performers: { id: string }[] } };
  assert.deepEqual(stash.performers.map((p) => p.id), [SISI], "StashFlow opens StashDB's Performer from it");
}

async function untilDone(step: () => Promise<{ done?: boolean; continueInMs?: number }>) {
  for (let i = 0; i < 2000; i++) {
    const s = await step();
    if (s.done) return;
    mock.timers.setTime(Date.now() + Math.max(1, s.continueInMs ?? 0));
  }
  throw new Error("the job did not finish");
}
const scan = (w: Install) => untilDone(() => localScanStep(w.h, {}));

const release = (s: TpdbScene): Candidate & Record<string, unknown> => ({ title: `SoloLounge ${s.date!.slice(2).replaceAll("-", " ")} Sisi Rose ${s.title} XXX 1080p MP4-WRB`, infoHash: HASH, seeders: 10, indexer: "x", cached: true });

/** A Pack holding the Scene's one file, read already, and the file Matched to it. */
async function pack(w: Install, s: TpdbScene, by: Partial<Candidate>): Promise<PackAssignment> {
  const file: ReleaseFile = { index: 0, path: `SoloLounge.26.12.11.Sisi.Rose.${s.title}.mp4`, size: 1e9 };
  const candidate: Candidate = { title: "Sisi.Rose.MegaPACK", ...by };
  await new PackStore(w.h).put(releaseKey(candidate), [file], Date.now(), candidate);
  return [idOf(s), keptKeyOf(candidate), packFileId(file)];
}

describe("with both keys, a ThePornDB Scene written again keeps StashDB's Performers and Tags", () => {
  it("when the feed finds a Release that starts at once", withClock(T0, async () => {
    const w = install({ search: (q) => (q === "" ? [release(morning)] : []), cached: [HASH] });
    await untilDone(() => feedStep(w.h, Date.now()));
    assertStashDbs(w, morning, "yes");
  }));

  it("when the feed brings a creator site's Scene by its Release, noted newly prepared", withClock(T0, async () => {
    // On "Only when looked up" (the default), the Scene is written once its Release is stored.
    const manyvids: TpdbSite = { uuid: tpdbUuid(500, 1), id: 500, parent_id: null, network_id: null, name: "ManyVids", url: null };
    const page: TpdbSite = { uuid: tpdbUuid(501, 1), id: 501, parent_id: 500, network_id: 500, name: "ManyVids: Sisi Rose", url: null, parent: manyvids, network: manyvids };
    const clip = { ...evening, site: page };
    const w = install({ search: (q) => (q === "" ? [{ ...release(clip), title: release(clip).title!.replace("SoloLounge", "ManyVids") }] : []), cached: [HASH] });
    w.tpdb.scenes = [clip];
    w.tpdb.sites = [manyvids, page];
    const before = w.h.calls.upserts;
    await untilDone(() => feedStep(w.h, Date.now()));
    assertStashDbs(w, clip, "yes");
    assert.equal(w.h.calls.upserts - before, 1, "written once");
    assert.deepEqual((await readPrepared(w.h.kv)).entries.map((e) => e.id), [idOf(clip)]);
  }));

  it("when a Pack's cached torrent is Matched to it, and when that Match is withdrawn", withClock(T0, async () => {
    const w = install();
    await keep(w, [morning]);
    const assigned = await pack(w, morning, { infoHash: HASH, cached: true });
    const sources = await installSources(w.h);
    await writeAssigned(w.h, sources, [assigned], Date.now(), "performer:x");
    assertStashDbs(w, morning, "yes");
    mock.timers.setTime(Date.now() + 5_000);
    assert.equal((await withdrawAssigned(w.h, sources, [assigned])).unmarked, 1);
    assertStashDbs(w, morning, "no");
  }));

  it("when a Pack's NZB file is checked on Usenet", withClock(T0, async () => {
    const w = install({ usenet: { probe: { [`${NZB}#0`]: { durationSec: 1800 } } } });
    await keep(w, [morning]);
    const sources = await installSources(w.h);
    await writeAssigned(w.h, sources, [await pack(w, morning, { nzbRef: NZB })], Date.now(), "performer:x");
    mock.timers.setTime(Date.now() + 5_000);
    assert.equal((await checkNextPackFile(w.h, sources, Date.now())).available, 1);
    assertStashDbs(w, morning, "yes");
  }));

  it("when its Local file is found, and when it is gone", withClock(T0, async () => {
    const w = install();
    w.h.fakeFolders.tree[ROOT] = { "clip.mp4": video };
    await scan(w);
    assertStashDbs(w, morning, "yes");
    assert.equal(fieldsOf(w.item(morning)).localFile, "yes");
    w.h.fakeFolders.tree[ROOT] = { "other.mp4": { ...video, md5: "0".repeat(32), oshash: "0".repeat(16), phash: "0123456789abcdef" } };
    mock.timers.setTime(Date.now() + DAY);
    await scan(w);
    assertStashDbs(w, morning, "no");
    assert.equal(fieldsOf(w.item(morning)).localFile, undefined, "no longer marked as having one");
  }));

  it("when Recheck finds nothing that starts any more", withClock(T0, async () => {
    const w = install();
    const store = new ReleaseStore(w.h);
    await store.update(idOf(morning), () => ({ releases: [release(morning)], checkedAt: T0 - RECHECK_EVERY_MS }));
    await keep(w, [morning]);
    assertStashDbs(w, morning, "yes");
    await store.update(idOf(morning), (r) => ({ ...r, releases: [{ ...release(morning), cached: false }] }));
    await w.h.kv.put(RECHECK_KEY, JSON.stringify({ v: 1, since: T0 - RECHECK_EVERY_MS, next: 0, freshSeen: T0 - 2000, unmark: [], lastAt: 0, cycle: { checked: 0, dropped: 0, probed: 0, wrong: 0, unmarked: 0, startedAt: T0 } }));
    await notePrepared(w.h.kv, idOf(morning), T0 - 1000);
    await recheckStep(w.h, T0);
    assertStashDbs(w, morning, "no");
  }));

  it("and a Local file gone still removes it when a Tag it shows is left out", withClock(T0, async () => {
    const settings: Record<string, unknown> = {};
    const w = install({}, settings);
    (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, stashdbScope: "whole", theporndbRecentDays: 0, ...settings }) };
    w.h.fakeFolders.tree[ROOT] = { "clip.mp4": video };
    await scan(w);
    settings.excludeTags = ["Big Tits"];
    await w.h.kv.put("local/leaving", JSON.stringify([idOf(morning)]));
    await new LocalFileStore(w.h.kv).remove(ROOT, "clip.mp4");
    mock.timers.setTime(Date.now() + 5_000);
    await retryLeaving(w.h, { sources: await installSources(w.h) });
    assert.equal(w.item(morning), undefined);
  }));
});

describe("a ThePornDB Scene Merged into StashDB's", () => {
  /** Morning Light held, then Merged while a job had its item or its id in hand. */
  async function merged() {
    const w = install();
    await keep(w, [morning]);
    const before = w.item(morning)!;
    await w.h.kinds.upsert(KIND, [hiddenFromLists(before)]);
    await noteMergedInto(w.h, idOf(morning), "s1");
    await new ReleaseStore(w.h).update(idOf(morning), () => ({ releases: [release(morning)], checkedAt: T0 }));
    return { ...w, before };
  }
  const stillHidden = (w: Install) => assert.deepEqual([w.item(morning)!.hidden, fieldsOf(w.item(morning)).localFile, fieldsOf(w.item(morning)).availability], [true, "no", "no"]);

  it("stays hidden when a Release is found for it, by its item now or as it was before the Merge", withClock(T0, async () => {
    const w = await merged();
    assert.equal(await settle(w.h, idOf(morning), "search", { item: w.item(morning)! }), null);
    assert.equal(await settle(w.h, idOf(morning), "check", { item: w.before }), null);
    assert.equal(await settle(w.h, idOf(morning), "packCheck", { stash: sceneFromThePornDB(morning), shown: false }), null);
    stillHidden(w);
  }));

  it("stays hidden, never removed, when a scan tries again a Local file that left it", withClock(T0, async () => {
    const w = await merged();
    for (const deleted of [false, true]) {
      if (deleted) w.tpdb.scenes = [];
      await w.h.kv.put("local/leaving", JSON.stringify([idOf(morning)]));
      mock.timers.setTime(Date.now() + 5_000);
      await retryLeaving(w.h, { sources: await installSources(w.h) });
      stillHidden(w);
    }
  }));
});

describe("a page of ThePornDB Scenes", () => {
  /** Ether refusing, or timing out on, any write with one of these ids. */
  function failing(w: Install, on: string[], message: (id: string) => string) {
    const upsert = w.h.kinds.upsert.bind(w.h.kinds);
    w.h.kinds.upsert = (kind, items) => {
      const bad = items.find((i) => on.includes(i.id));
      if (bad) throw new Error(message(bad.id));
      return upsert(kind, items);
    };
  }

  it("is kept but for the one Ether refuses", withClock(T0, async () => {
    const w = install();
    failing(w, [idOf(noon)], (id) => `plugins: kind item "${id}": hints are larger than 16 KiB`);
    const kept = await keep(w, [morning, noon, evening]);
    assert.deepEqual(kept.written.map((i) => i.id), [idOf(morning), idOf(evening)]);
    assert.deepEqual([w.item(morning)?.title, w.item(noon), w.item(evening)?.title], ["Morning Light", undefined, "Evening Light"]);
    assert.ok(w.h.logs.some((l) => l.includes(idOf(noon)) && l.includes("16 KiB")), "the add-on's log names it");
  }));

  it("is kept but for the one Ether cannot write in time", withClock(T0, async () => {
    const w = install();
    failing(w, [idOf(noon)], () => "context deadline exceeded");
    assert.deepEqual((await keep(w, [morning, noon, evening])).written.map((i) => i.id), [idOf(morning), idOf(evening)]);
  }));

  it("fails whole, to be tried again, while Ether writes nothing in time", withClock(T0, async () => {
    const w = install();
    failing(w, [morning, noon, evening].map(idOf), () => "context deadline exceeded");
    await assert.rejects(keep(w, [morning, noon, evening]), /deadline/);
  }));
});
