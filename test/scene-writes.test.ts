// One module writes Scene items (`src/catalogue/write-scenes.ts`, #166). With both keys, a
// ThePornDB Scene keeps StashDB's Performers and Tags whoever writes its item again (the
// recent-release feed, a Pack's Match and its check, a Local file gone, Recheck); a Merged Scene
// stays hidden; and one Scene Ether refuses loses only itself. Driven through each job, both fakes
// answering over the host's HTTP and the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { readFilters } from "../src/catalogue/filters.ts";
import { keepStashDbScenes } from "../src/catalogue/keep-stashdb.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import { KIND } from "../src/catalogue/kind.ts";
import { noteLate } from "../src/catalogue/late-scenes.ts";
import { lateScenesTask } from "../src/catalogue/late-task.ts";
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
import { stashDbHistoryStep } from "../src/stashdb/history.ts";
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
import { thePornDBSyncStep } from "../src/theporndb/sync.ts";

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

  /** A creator site's Scene, on "Only when looked up" (the default) written once its Release is stored. */
  function creatorSite() {
    const manyvids: TpdbSite = { uuid: tpdbUuid(500, 1), id: 500, parent_id: null, network_id: null, name: "ManyVids", url: null };
    const page: TpdbSite = { uuid: tpdbUuid(501, 1), id: 501, parent_id: 500, network_id: 500, name: "ManyVids: Sisi Rose", url: null, parent: manyvids, network: manyvids };
    const clip = { ...evening, site: page };
    const w = install({ search: (q) => (q === "" ? [{ ...release(clip), title: release(clip).title!.replace("SoloLounge", "ManyVids") }] : []), cached: [HASH] });
    w.tpdb.scenes = [clip];
    w.tpdb.sites = [manyvids, page];
    return { ...w, clip };
  }

  it("when the feed brings a creator site's Scene by its Release, noted newly prepared", withClock(T0, async () => {
    const { clip, ...w } = creatorSite();
    const before = w.h.calls.upserts;
    await untilDone(() => feedStep(w.h, Date.now()));
    assertStashDbs(w, clip, "yes");
    assert.equal(w.h.calls.upserts - before, 1, "written once");
    assert.deepEqual((await readPrepared(w.h.kv)).entries.map((e) => e.id), [idOf(clip)]);
  }));

  it("when StashDB fails once after a creator site's Release is stored, and the feed tries again", withClock(T0, async () => {
    const { clip, ...w } = creatorSite();
    const host = w.h as unknown as { http: { fetch: (r: HostFetchRequest) => Promise<unknown> } };
    const http = host.http;
    let failed = 0;
    host.http = {
      ...http,
      fetch: async (r) => {
        const stored = (await new ReleaseStore(w.h).get(idOf(clip)))?.releases.length;
        if (stored && failed < 3 && !r.url.startsWith("https://api.theporndb.net/")) {
          failed++;
          throw new Error("connection refused");
        }
        return http.fetch(r);
      },
    };
    let threw = 0;
    for (let done = false; !done && threw < 5; ) {
      try {
        const s = await feedStep(w.h, Date.now());
        done = s.done === true;
        mock.timers.setTime(Date.now() + Math.max(1, s.continueInMs ?? 0));
      } catch {
        threw++;
        mock.timers.setTime(Date.now() + 15 * 60_000);
      }
    }
    assert.ok(failed > 0, "StashDB failed after the Release was stored");
    assertStashDbs(w, clip, "yes");
    assert.deepEqual((await readPrepared(w.h.kv)).entries.map((e) => e.id), [idOf(clip)]);
  }));

  it("when the prepare job has had its item in hand from before StashDB's key was saved", withClock(T0, async () => {
    const w = install();
    w.h.secrets.delete(API_KEY_SECRET);
    await keep(w, [morning]);
    const inHand = w.item(morning)!;
    w.h.secrets.set(API_KEY_SECRET, "key");
    await keep(w, [morning]);
    await new ReleaseStore(w.h).update(idOf(morning), () => ({ releases: [release(morning)], checkedAt: T0 }));
    assert.equal(await settle(w.h, idOf(morning), "search", { item: inHand }), "yes");
    assertStashDbs(w, morning, "yes");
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

  it("stays hidden when the Merge comes while a Pack's file is checked", withClock(T0, async () => {
    const w = install({ usenet: { probe: { [`${NZB}#0`]: { durationSec: 1800 } } } });
    await keep(w, [morning]);
    const sources = await installSources(w.h);
    await writeAssigned(w.h, sources, [await pack(w, morning, { nzbRef: NZB })], Date.now(), "performer:x");
    mock.timers.setTime(Date.now() + 5_000);
    const mergedMeanwhile = {
      ...sources,
      scene: async (id: string) => {
        const answer = await sources.scene(id);
        await w.h.kinds.upsert(KIND, [hiddenFromLists(w.item(morning)!)]);
        await noteMergedInto(w.h, idOf(morning), "s1");
        return answer;
      },
    };
    assert.equal((await checkNextPackFile(w.h, mergedMeanwhile, Date.now())).available, 0);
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

describe("a Scene Ether does not take", () => {
  const LATE = "context deadline exceeded";
  /** Ether refusing, or not writing in time, any write with one of these ids; every write, with "all". Answers how it is put right. */
  function failing(w: Install, on: string[] | "all", message: (id: string) => string) {
    const upsert = w.h.kinds.upsert.bind(w.h.kinds);
    w.h.kinds.upsert = (kind, items) => {
      const bad = items.find((i) => on === "all" || on.includes(i.id));
      if (bad) throw new Error(message(bad.id));
      return upsert(kind, items);
    };
    return () => void (w.h.kinds.upsert = upsert);
  }
  const page = [morning, noon, evening];
  const titles = (w: Install) => w.h.storedItems(KIND).map((i) => i.title).sort();

  it("is left out alone when Ether refuses it", withClock(T0, async () => {
    const w = install();
    failing(w, [idOf(noon)], (id) => `plugins: kind item "${id}": hints are larger than 16 KiB`);
    assert.deepEqual((await keep(w, page)).written.map((i) => i.id), [idOf(morning), idOf(evening)]);
    assert.deepEqual(titles(w), ["Evening Light", "Morning Light"]);
    assert.ok(w.h.logs.some((l) => l.includes(idOf(noon)) && l.includes("16 KiB")), "the add-on's log names it");
  }));

  const HOUR = 3_600_000;
  /** Background work's retries of late Scenes, looked at each quarter of an hour for `hours`; how many it made. */
  async function retriesFor(w: Install, hours: number) {
    let steps = 0;
    for (const end = Date.now() + hours * HOUR; Date.now() < end; mock.timers.setTime(Date.now() + 15 * 60_000)) {
      if ((await lateScenesTask.wanted(w.h, Date.now())) === null) continue;
      steps++;
      await lateScenesTask.step(w.h, Date.now(), undefined);
    }
    return steps;
  }
  const saidOf = (w: Install, s: TpdbScene) => w.h.logs.filter((l) => l.includes(idOf(s)) && l.includes("deadline")).length;
  const listed = (w: Install) => w.h.kv.get("catalogue/late-writes");

  it("in time does not hold the others of its page, and is written on its own once Ether can", withClock(T0, async () => {
    const w = install();
    const mend = failing(w, [idOf(noon)], () => LATE);
    assert.deepEqual((await keep(w, page)).written.map((i) => i.id), [idOf(morning), idOf(evening)]);
    mend();
    assert.equal(await retriesFor(w, 0.9), 0, "not within the hour");
    await retriesFor(w, 1);
    assertStashDbs(w, noon, "no");
    assert.equal(await listed(w), null, "nothing more to try");
  }));

  // What Ether v0.4.2-beta.10 sends for a write that ran out of its own time (`src/ether-error.ts`).
  for (const text of [
    "host call kinds.upsert exceeded its 30 s deadline",
    "host call timed out",
    "ERROR: canceling statement due to user request (SQLSTATE 57014)",
    "interrupted (9)",
    "sql: transaction has already been committed or rolled back",
  ]) {
    it(`in time is told by Ether's words: ${text}`, withClock(T0, async () => {
      const w = install();
      const mend = failing(w, [idOf(noon)], () => text);
      assert.deepEqual((await keep(w, page)).written.map((i) => i.id), [idOf(morning), idOf(evening)]);
      mend();
      await retriesFor(w, 2);
      assertStashDbs(w, noon, "no");
    }));
  }

  for (const text of ["context canceled", "call exceeded its 30 s deadline for /ether/v1/jobs/work", "database is locked (waited 10s for this process's other writer)"]) {
    it(`is not called late when it was not the Scene that was slow: ${text}`, withClock(T0, async () => {
      const w = install();
      failing(w, [idOf(noon)], () => text);
      await assert.rejects(keep(w, page));
      assert.equal(await listed(w), null, "not listed for later: its page is read again");
    }));
  }

  it("in time is written when Ether was only slow for some hours", withClock(T0, async () => {
    const w = install();
    const mend = failing(w, page.map(idOf), () => LATE);
    await w.h.kinds.upsert(KIND, [heldBefore(w)]);
    await keep(w, page);
    await retriesFor(w, 6);
    mend();
    await retriesFor(w, 24);
    for (const s of page) assertStashDbs(w, s, "no");
  }));

  it("in time is given up after tries spread over hours, named in the log", withClock(T0, async () => {
    const w = install();
    failing(w, [idOf(noon)], () => LATE);
    await keep(w, page);
    await retriesFor(w, 10);
    assert.equal(saidOf(w, noon), 0, "still tried after 10 hours");
    await retriesFor(w, 38);
    assert.equal(saidOf(w, noon), 1);
    assert.equal(await listed(w), null);
  }));

  it("in time is tried from the start again after it was written", withClock(T0, async () => {
    const w = install();
    let mend = failing(w, [idOf(noon)], () => LATE);
    await keep(w, page);
    await retriesFor(w, 10);
    mend();
    assert.equal((await keep(w, page)).written.length, 3);
    assert.equal(await listed(w), null, "its tries went with the write");
    mend = failing(w, [idOf(noon)], () => LATE);
    await keep(w, page);
    await retriesFor(w, 10);
    assert.equal(saidOf(w, noon), 0);
    mend();
  }));

  /** Another Scene of the Catalogue, StashDB's. */
  const heldBefore = (w: Install) => sceneToItem(w.db.scenes[0]!, false);

  it("in time holds the walk while Ether writes nothing, and puts nothing of the add-on's own in the Catalogue", withClock(T0, async () => {
    const w = install();
    await w.h.kinds.upsert(KIND, [heldBefore(w)]);
    const mend = failing(w, "all", () => LATE);
    const written: string[] = [];
    const upsert = w.h.kinds.upsert;
    w.h.kinds.upsert = (kind, items) => (written.push(...items.map((i) => i.id)), upsert(kind, items));
    for (let i = 0; i < 200; i++) {
      await assert.rejects(keep(w, i % 2 ? page : [noon]), /deadline/);
      await retriesFor(w, 0.25);
    }
    mend();
    const known = new Set([...page.map(idOf), w.db.scenes[0]!.id]);
    assert.deepEqual(written.filter((id) => !known.has(id)), []);
    assert.equal((await keep(w, page)).written.length, 3);
    assert.equal(w.h.storedItems(KIND).length, 4);
  }));

  it("in time, alone on a quiet install, holds its walk no longer than Ether takes to write another Scene", withClock(T0, async () => {
    const w = install();
    await w.h.kinds.upsert(KIND, [heldBefore(w)]);
    failing(w, [idOf(noon)], () => LATE);
    assert.deepEqual((await keep(w, [noon])).written, []);
    await retriesFor(w, 48);
    assert.equal(saidOf(w, noon), 1);
    // The Scene written to tell shows what it did.
    const { etag: was, ...before } = heldBefore(w);
    const { etag: is, ...after } = w.h.storedItems(KIND)[0]!;
    assert.deepEqual(after, before);
    assert.equal(Date.parse(is!), Date.parse(was!));
    assert.notEqual(is, was, "Ether skips a write that changes nothing");
  }));

  it("in time, the first Scene of all, holds its walk a day at most", withClock(T0, async () => {
    const w = install();
    failing(w, [idOf(noon)], () => LATE);
    const started = Date.now();
    for (let i = 0; i < 200 && (await keep(w, [noon]).catch(() => null)) === null; i++) mock.timers.setTime(Date.now() + 15 * 60_000);
    const held = (Date.now() - started) / HOUR;
    assert.ok(held >= 23 && held <= 25, `${held} hours`);
    await retriesFor(w, 48);
    assert.equal(await listed(w), null);
  }));

  it("in time leaves the good Scene after two late ones written, StashDB's too", withClock(T0, async () => {
    const w = install();
    const three = ["a1", "a2", "a3"].map((id) => ({ ...w.db.scenes[0]!, id }));
    failing(w, ["a1", "a2"], () => LATE);
    assert.deepEqual(await keepStashDbScenes(w.h, three, await readFilters(w.h), Date.now()), ["a3"]);
  }));

  it("in time never keeps the rest of a page of such Scenes from being written", withClock(T0, async () => {
    const w = install();
    const many = Array.from({ length: 8 }, (_, i) => scene(100 + i, `Scene ${i}`, "2026-12-11"));
    w.tpdb.scenes = many;
    await w.h.kinds.upsert(KIND, [heldBefore(w)]);
    failing(w, many.slice(0, 7).map(idOf), () => LATE);
    await keep(w, many);
    await retriesFor(w, 6);
    assert.deepEqual(titles(w), ["Pool Party", "Scene 7"]);
    await retriesFor(w, 72);
    assert.equal(await listed(w), null);
  }));

  it("in time does not stop a Favourite's StashDB history, but Ether writing nothing does", withClock(T0, async () => {
    for (const down of [false, true]) {
      const w = install({}, { stashdbScope: "recent", stashdbRecentDays: 1 });
      await keep(w, [morning]);
      await w.h.kv.put("favourites/viewer", JSON.stringify({ performer: [SISI] }));
      failing(w, down ? "all" : [w.db.scenes[0]!.id], () => LATE);
      const threw = [];
      for (let i = 0; i < 5; i++) {
        threw.push(await stashDbHistoryStep(w.h, Date.now()).then(() => false, () => true));
        mock.timers.setTime(Date.now() + 15 * 60_000);
      }
      assert.deepEqual(threw, Array(5).fill(down));
    }
  }));

  it("in time does not hold ThePornDB's sync on a changed Scene", withClock(T0, async () => {
    const w = install();
    await keep(w, page);
    await untilDone(() => thePornDBSyncStep(w.h, Date.now()));
    mock.timers.setTime(Date.now() + DAY);
    w.tpdb.scenes = page.map((s) => (s === noon ? { ...s, title: "Noon Light, Longer", last_updated: new Date(Date.now()).toISOString() } : s));
    const mend = failing(w, [idOf(noon)], () => LATE);
    let last;
    for (let i = 0; i < 40 && !last?.done; i++) {
      last = await thePornDBSyncStep(w.h, Date.now());
      mock.timers.setTime(Date.now() + Math.max(1, last.continueInMs ?? 60_000));
    }
    assert.deepEqual([last!.done, last!.failed], [true, undefined]);
    mend();
    await retriesFor(w, 2);
    assert.equal(w.item(noon)!.title, "Noon Light, Longer");
  }));
});

describe("a Scene Ether did not write in time, kept again on its own", () => {
  const HOUR = 3_600_000;
  /** Morning Light held and Noon Light late, `failing` until `mend` is called; `trying` runs what is due after `hours`. */
  async function late(settings: Record<string, unknown> = {}, given: TpdbScene[] = [noon]) {
    const w = install({}, settings);
    await keep(w, [morning]);
    const upsert = w.h.kinds.upsert.bind(w.h.kinds);
    const slow = (on: (i: KindItemInput) => boolean, meanwhile = async () => {}) => {
      w.h.kinds.upsert = async (kind, items) => {
        if (!items.some(on)) return upsert(kind, items);
        await meanwhile();
        throw new Error("context deadline exceeded");
      };
    };
    const mend = () => void (w.h.kinds.upsert = upsert);
    slow((i) => given.some((s) => idOf(s) === i.id));
    const trying = async (hours: number) => {
      mock.timers.setTime(Date.now() + hours * HOUR);
      return lateScenesTask.step(w.h, Date.now(), undefined);
    };
    return { ...w, upsert, slow, mend, trying };
  }

  it("is read from ThePornDB's own list for a new JAV title or movie", withClock(T0, async () => {
    const jav: TpdbScene = { ...scene(41, "SAVR-01242: Class", "2026-12-16"), type: "JAV", external_id: "savr-01242" };
    const movie: TpdbScene = { ...scene(42, "A Long Film", "2026-12-15"), type: "Movie" };
    const w = await late({ jav: true, movies: true }, [jav, movie]);
    Object.assign(w.tpdb, { jav: [jav], movies: [movie] });
    await keep(w, [jav, movie]);
    assert.deepEqual([w.item(jav), w.item(movie)], [undefined, undefined]);
    w.mend();
    await w.trying(2);
    mock.timers.setTime(Date.now() + 5_000);
    await w.trying(0);
    assert.deepEqual([w.item(jav)?.title, w.item(movie)?.title], [jav.title, movie.title]);
  }));

  it("undoes nothing written to another Scene while Ether is asked whether it writes at all", withClock(T0, async () => {
    // Noon Light is late; Evening Light, the next held, is asked with first and is late too; Night Light after it.
    const night = scene(4, "Night Light", "2026-12-14");
    for (const change of ["merged", "available", "removed"] as const) {
      const w = await late();
      await keep(w, [evening, night]);
      let writes = 0;
      w.slow((i) => i.id === idOf(noon) || i.id === idOf(evening), async () => {
        const now = w.item(night)!;
        if (++writes !== 2) return;
        if (change === "removed") await w.h.kinds.delete(KIND, [now.id]);
        else await w.upsert(KIND, [change === "merged" ? hiddenFromLists(now) : { ...now, fields: { ...now.fields, availability: "yes" } }]);
        if (change === "merged") await noteMergedInto(w.h, now.id, "s1");
      });
      // Only once Evening Light is asked with: Noon Light's own write comes before.
      await keep(w, [noon]).catch(() => undefined);
      const after = w.item(night);
      assert.deepEqual(after && [after.hidden, fieldsOf(after).availability], { merged: [true, "no"], available: [undefined, "yes"], removed: undefined }[change], change);
    }
  }));

  it("is named in the log when given up after ThePornDB failed on it", withClock(T0, async () => {
    const w = await late();
    await keep(w, [noon]);
    w.mend();
    const host = w.h as unknown as { http: { fetch: (r: HostFetchRequest) => Promise<unknown> } };
    const http = host.http;
    host.http = { ...http, fetch: async (r) => (r.url.includes(`/scenes/${noon.id}`) ? { status: 500, headers: {}, body: "{}" } : http.fetch(r)) };
    for (let i = 0; i < 4; i++) await w.trying(13);
    assert.equal(await w.h.kv.get("catalogue/late-writes"), null);
    assert.ok(w.h.logs.some((l) => l.includes(idOf(noon))), w.h.logs.join("\n"));
  }));

  it("does not say Ether is slow when StashDB is", withClock(T0, async () => {
    const w = await late();
    w.mend();
    // Of a Studio StashDB was not asked about yet.
    const other: TpdbSite = { ...solo, uuid: tpdbUuid(30400, 1), id: 30400, name: "Other Lounge", url: "https://otherlounge.com" };
    const elsewhere = { ...noon, site: other };
    w.tpdb.scenes = [elsewhere];
    w.tpdb.sites = [solo, other];
    await noteLate(w.h.kv, { written: [], late: [{ id: idOf(noon) }], untried: [] }, Date.now());
    const host = w.h as unknown as { http: { fetch: (r: HostFetchRequest) => Promise<unknown> } };
    const http = host.http;
    host.http = { ...http, fetch: async (r) => {
      if (!r.url.startsWith("https://api.theporndb.net/")) throw new Error("context deadline exceeded");
      return http.fetch(r);
    } };
    const step = await w.trying(2);
    assert.match(step.progress, /StashDB/);
    assert.doesNotMatch(step.progress, /Ether/);
    host.http = http;
    await w.trying(1);
    assert.equal(w.item(noon)?.title, "Noon Light");
  }));
});

describe("a Scene made Available that the Catalogue does not hold", () => {
  it("is written from the whole item a job has, StashDB's trending Scenes Prepared ahead", withClock(T0, async () => {
    const w = install();
    const item = sceneToItem(w.db.scenes[0]!, false);
    await new ReleaseStore(w.h).update(item.id, () => ({ releases: [release(morning)], checkedAt: T0 }));
    assert.equal(await settle(w.h, item.id, "search", { item }), "yes");
    assert.deepEqual(w.h.storedItems(KIND).map((i) => [i.title, fieldsOf(i).availability]), [["Pool Party", "yes"]]);
  }));

  it("is not put back when it is no longer Available", withClock(T0, async () => {
    const w = install();
    assert.equal(await settle(w.h, "s1", "play", { item: sceneToItem(w.db.scenes[0]!, true) }), null);
    assert.equal(w.h.storedItems(KIND).length, 0);
  }));
});
