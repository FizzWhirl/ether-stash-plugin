// Choosing a Release in StashFlow's stream menu (plan §5.5): the streams offered, the route that
// mints a source-scoped ticket (Ether v0.3.17, #661), the resolver answering with only the chosen
// Release, and Ether's Usenet check (#665) keeping bad NZBs out of the menu and Direct.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { KindItemInput } from "../src/host.ts";
import { releaseLabel, releaseToken, sourceIdOf, tokenOfSource } from "../src/playback/choice.ts";
import { CHOSEN_GONE, PREPARE_JOB, resolve, RESOLUTION_MEMORY_MS, toSource, type PrepareStep } from "../src/playback/resolve.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { PutAside } from "../src/playback/put-aside.ts";
import { MAX_RELEASES, releaseKey, type Candidate } from "../src/playback/search.ts";
import { ReleaseStore, type SceneReleases } from "../src/playback/store.ts";
import { afterPass } from "../src/playback/readiness.ts";
import { handle } from "../src/plugin.ts";
import { answer } from "../src/stash/graphql.ts";
import { stashRoute } from "../src/stash/routes.ts";
import { NOT_AVAILABLE_STREAM, storedReleases } from "../src/stash/stash-scene.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { MemoryHost, type FakeSourcesOptions } from "../src/testing/memory-host.ts";
import { shownInMenu, streamSourceKind } from "../src/testing/stashflow-streams.ts";
import { CheckLedger, MAX_CHECK_ROUNDS, PLAYBACK_FAILURE_MEMORY_MS, RATE_LIMITED_WAIT_MS, USENET_CHECKS_KEPT_PER_MINUTE } from "../src/playback/usenet.ts";

const realScenes = JSON.parse(
  await readFile(new URL("./fixtures/stashdb-2026-11-19/query-scenes-page.json", import.meta.url), "utf8"),
).data.queryScenes.scenes as StashScene[];
const kodiFixture = JSON.parse(await readFile(new URL("./fixtures/kodi-stash-addon-f2cfe6b.json", import.meta.url), "utf8")) as {
  operations: { name: string; query: string }[];
};
const item = sceneToItem(realScenes[0]!, false);
const id = item.id;

const GB = 1024 ** 3;
const UHD: Candidate = { title: "Studio 26 11 17 Someone Title XXX 2160p MP4-WRB", infoHash: "aa".repeat(20), cached: true, size: 4.2 * GB, resolution: 2160 };
const FHD: Candidate = { title: "Studio 26 11 17 Someone Title XXX 1080p MP4-WRB", nzbRef: "https://nzb/1", size: 1.6 * GB };
const PACK: Candidate = {
  title: "Someone MegaPack",
  infoHash: "cc".repeat(20),
  cached: true,
  size: 80 * GB,
  file: "Someone/Studio.26.11.17.Someone.Title.720p.mp4",
  fileIndex: 3,
  fileSize: 700 * 1024 ** 2,
};
const PLAIN: Candidate = { title: "Someone Title", infoHash: "dd".repeat(20), seeders: 3 };

/** A host whose `kinds.browse` finds the Scene by its StashDB id, recording each ticket minted. */
function hostWithScene(releases?: Candidate[], sources?: FakeSourcesOptions) {
  const host = new MemoryHost(sources ? { sources } : {});
  const minted: { ref: string; opts?: unknown }[] = [];
  const h = host as unknown as Record<string, unknown>;
  h.kinds = {
    ...host.kinds,
    browse: (_kind: string, q: { facets?: { stashId?: string[] } }) => ({
      items: [item as KindItemInput].filter((i) => q.facets?.stashId?.includes(i.id)),
      total: 1,
    }),
  };
  const real = host.frontend.streamURL;
  h.frontend = {
    streamURL: (ref: string, opts?: { source?: string }) => {
      minted.push(opts === undefined ? { ref } : { ref, opts });
      return real(ref, opts);
    },
  };
  // As the prepare job leaves a record: an NZB it did not find good is couldn't be checked (`afterPass`).
  const ready = releases ? new ReleaseStore(host).update(id, () => ({ releases: releases.map((c) => afterPass(c, 1)), checkedAt: 1 })) : Promise.resolve();
  return { host, minted, ready };
}

type Stream = { url: string; mime_type: string; label: string };
const streams = async (host: MemoryHost, op = "SceneStreams") => {
  const r = (await answer(host, { operationName: op, variables: { id } })) as { data: { findScene: { sceneStreams: Stream[] } } };
  return shownInMenu(r.data.findScene.sceneStreams);
};

describe("the streams StashFlow's menu lists", () => {
  it("never lists a Release Ether reported as failed", async () => {
    const { host } = hostWithScene();
    await new ReleaseStore(host).update(id, () => ({ releases: [UHD, FHD], checkedAt: 1, putAside: PutAside.none.add(FHD, "failedToPlay", 1) }));
    const labels = (await streams(host)).map((s) => s.label);
    assert.deepEqual(labels, ["Direct stream", "MP4 2160p · 4.2 GB · Debrid"]);
  });

  it("is Direct alone before a search has found Releases", async () => {
    const { host } = hostWithScene();
    const list = await streams(host);
    assert.deepEqual(list.map((s) => s.label), ["Direct stream"]);
  });

  it("has an entry for the stream a Scene that was not Available plays at, without which Apply does nothing", async () => {
    const { host } = hostWithScene();
    const r = (await answer(host, { operationName: "SceneStreams", variables: { id } })) as { data: { findScene: { sceneStreams: Stream[] } } };
    const playing = `/stash/scene/${id}/${NOT_AVAILABLE_STREAM}`;
    assert.deepEqual(r.data.findScene.sceneStreams.filter((s) => streamSourceKind(s.url) === streamSourceKind(playing)).map((s) => s.url), [playing]);
  });

  it("is Direct, then one HLS-kind link per stored Release in Play's tiers, each with its own resolution token", async () => {
    const { host, ready } = hostWithScene([UHD, FHD, PACK, PLAIN]);
    await ready;
    for (const op of ["SceneStreams", "SceneStreamsForPlayer", "FindScene"]) {
      const list = await streams(host, op);
      assert.equal(list.length, 5, op);
      assert.equal(list[0]!.label, "Direct stream");
      assert.ok(!/\.\w+$/.test(list[0]!.url.split("?")[0]!), "Direct's last path segment has no extension: StashFlow's 'direct' kind");
      const tokens = list.slice(1).map((s) => {
        // `.m3u8`, not `.mp4`: StashFlow seeks an `.mp4` link by reopening it with `start=` (a live
        // transcode), so a chosen Release began again at 0:00 on every switch and scrub.
        const m = new RegExp(`^/stash/scene/${id}/stream\\.m3u8\\?resolution=([0-9a-f]{6})$`).exec(s.url);
        assert.ok(m, s.url);
        return m[1]!;
      });
      assert.equal(new Set(tokens).size, 4, "StashFlow tells streams apart by kind and the resolution parameter");
      assert.deepEqual(tokens, [UHD, FHD, PACK, PLAIN].map(releaseToken), "a torrent no debrid service holds is offered last");
      assert.deepEqual(list.slice(1).map((s) => s.label), [
        "MP4 2160p · 4.2 GB · Debrid",
        "MP4 1080p · 1.6 GB · Usenet",
        "MP4 720p · 700 MB · Debrid · pack",
        "MP4 Unknown · torrent",
      ]);
    }
  });

  it("keeps each Release's token when the Releases are ranked again", async () => {
    const before = [UHD, FHD, PACK].map(releaseToken);
    const { host, ready } = hostWithScene([PACK, UHD, FHD]);
    await ready;
    const urls = (await streams(host)).slice(1).map((s) => s.url.split("=")[1]);
    assert.deepEqual(urls, [before[2], before[0], before[1]]);
    assert.equal(releaseToken({ ...UHD, seeders: 99, score: 5 }), before[0], "only the Release's identity counts");
  });

  it("tells two files of the same pack apart", () => {
    assert.notEqual(releaseToken(PACK), releaseToken({ ...PACK, file: "Someone/Other.mp4" }));
  });

  it("leaves Kodi's answer as it was: one stream", async () => {
    const { host, ready } = hostWithScene([UHD, FHD]);
    await ready;
    const query = kodiFixture.operations.find((o) => o.name === "findScene")!.query;
    const r = (await answer(host, { query, variables: { id } }, { viewer: "7" })) as { data: { findScene: { sceneStreams: Stream[]; paths: { stream: string } } } };
    assert.equal(r.data.findScene.sceneStreams.length, 1);
    assert.equal(r.data.findScene.sceneStreams[0]!.url, r.data.findScene.paths.stream);
  });
});

describe("the chosen Release's route", () => {
  it("has Ether serve the Release's source alone, not a part (Ether refuses parts on a Scene)", async () => {
    const { host } = hostWithScene();
    const token = releaseToken(UHD);
    const r = await stashRoute(host, { method: "GET", path: `/scene/${id}/stream.m3u8`, query: { resolution: token } });
    assert.deepEqual([r.status, r.media], [200, { itemRef: `pk:community.fizzwhirl.adult-scenes:scene:${id}`, source: `r-${token}` }]);
    assert.equal(tokenOfSource(`r-${token}`), token);
  });

  it("names the same id the resolver gives that Release's source", () => {
    for (const c of [UHD, FHD, PACK, PLAIN]) assert.equal(toSource(c).id, `r-${releaseToken(c)}`);
    assert.equal(sourceIdOf(UHD), toSource({ ...UHD, seeders: 1, score: 9 }).id, "stable whatever its rank");
  });

  it("goes through Ether's router with the adapter prefix and the query string", async () => {
    const { host } = hostWithScene();
    const token = releaseToken(FHD);
    const r = await handle({ method: "GET", path: `/ether/v1/frontend/stash/scene/${id}/stream.m3u8?resolution=${token}` }, host);
    assert.equal(r.media?.source, sourceIdOf(FHD));
    assert.equal("body" in r, false, "a media reply leaves with no body");
  });

  it("is automatic without a token, and refuses a malformed one", async () => {
    const { host } = hostWithScene();
    assert.deepEqual((await stashRoute(host, { method: "GET", path: `/scene/${id}/stream.m3u8` })).media, { itemRef: `pk:community.fizzwhirl.adult-scenes:scene:${id}` });
    assert.equal((await stashRoute(host, { method: "GET", path: `/scene/${id}/stream.m3u8`, query: { resolution: "ORIGINAL" } })).status, 404);
    // The `.m3u8` link StashFlow lists now, with `start=` (ignored: the whole file, seeked by range).
    const started = await stashRoute(host, { method: "GET", path: `/scene/${id}/stream.m3u8`, query: { resolution: releaseToken(UHD), start: "123.400" } });
    assert.equal(started.media?.source, sourceIdOf(UHD));
  });

  it("reads only its own source ids", () => {
    assert.equal(tokenOfSource(undefined), null);
    assert.equal(tokenOfSource("h-" + "aa".repeat(20)), null);
    assert.equal(tokenOfSource("r-12345"), null);
    assert.equal(tokenOfSource("r-abcdef"), "abcdef");
  });
});

describe("resolving a chosen Release", () => {
  const T = 1_800_000_000_000;
  type Answer = { sources: { id: string; release: Record<string, unknown>; label: string }[]; reasons?: string[] };
  const src = (c: Candidate) => sourceIdOf(c);

  it("answers with that Release alone, so Ether cannot fall over to another version", async () => {
    const { host, ready } = hostWithScene([UHD, FHD, PACK]);
    await ready;
    const a = (await resolve(host, { item, source: src(FHD) }, T)) as Answer;
    assert.equal(a.sources.length, 1);
    assert.equal(a.sources[0]!.release.nzbRef, FHD.nzbRef);
    assert.equal(a.sources[0]!.id, src(FHD), "the id Ether matches the ticket's source against");
    assert.equal(a.sources[0]!.label, "1080p · 1.6 GB · Usenet", "labelled like the menu, for Ether's own version lists");
    const timed = (await resolve(host, { item: { ...item, fields: { ...(item.fields ?? {}), duration: 2000 } }, source: src(FHD) }, T)) as { sources: { durationSec?: number; durationToleranceSec?: number }[] };
    assert.deepEqual([timed.sources[0]!.durationSec, timed.sources[0]!.durationToleranceSec], [2000, 40], "its running time is checked as an automatic Play's is");
    const p = (await resolve(host, { item, source: src(PACK) }, T)) as Answer;
    assert.deepEqual([p.sources.length, p.sources[0]!.release.file, p.sources[0]!.release.fileIndex], [1, PACK.file, PACK.fileIndex]);
  });

  it("does not count as a play of the ranked list (Ether keeps a chosen source's candidates apart)", async () => {
    const { host, ready } = hostWithScene([UHD, FHD]);
    await ready;
    await resolve(host, { item, source: src(FHD) }, T);
    const auto = (await resolve(host, { item }, T + 1000)) as Answer;
    assert.equal(auto.sources.length, 2, "not taken for a failed play within 15 minutes");
    // And a choice right after an automatic play is not a failure of that play either.
    const chosen = (await resolve(host, { item, source: src(UHD) }, T + 2000)) as Answer;
    assert.equal(chosen.sources.length, 1);
  });

  it("says the chosen Release is gone when it is no longer stored (dropped, or searched again since)", async () => {
    const { host, ready } = hostWithScene([UHD, FHD]);
    await ready;
    const a = (await resolve(host, { item, source: src(PLAIN) }, T)) as Answer;
    assert.deepEqual(a, { sources: [], reasons: [CHOSEN_GONE] });
    const stranger = (await resolve(host, { item, source: "kind:something-else" }, T)) as Answer;
    assert.deepEqual(stranger, { sources: [], reasons: [CHOSEN_GONE] }, "Ether would find no source with that id anyway");
    const auto = (await resolve(host, { item }, T + RESOLUTION_MEMORY_MS + 1)) as Answer;
    assert.deepEqual(auto.sources.map((s) => s.id), [src(UHD), src(FHD)], "the ranked list, each with its stable id");
  });

  it("asks for the prepare job when nothing is stored, as without a choice", async () => {
    const { host } = hostWithScene();
    const a = await resolve(host, { item, source: src(UHD) }, T);
    assert.deepEqual(a, { pending: true, retryInMs: 1000, job: PREPARE_JOB });
  });

  it("drops the chosen Release when Ether says it failed, and offers no other", async () => {
    const { host, ready } = hostWithScene([UHD, FHD]);
    await ready;
    const a = (await resolve(host, { item, source: src(UHD), client: { exclude: [`kind:${UHD.infoHash}`] } }, T)) as Answer;
    assert.deepEqual(a.sources, []);
    assert.match(a.reasons![0]!, /chosen release failed/i);
    const left = await new ReleaseStore(host).get(id);
    assert.deepEqual(left!.releases.map(releaseKey), [releaseKey(FHD)]);
    assert.ok(left!.putAside!.has(UHD, T + 86_400_000), "for good");
  });

  it("reads 4K in a name as 2160p", () => {
    assert.equal(releaseLabel({ title: "x 4K" }), "MP4 2160p · torrent");
  });
});


describe("Ether's Usenet check (#665): the prepare job checks every NZB it keeps", () => {
  const T = 1_800_000_000_000;
  const BAD: Candidate = { title: "Studio 26 11 17 Someone Title XXX 720p MP4-BAD", nzbRef: "https://nzb/bad", size: 0.7 * GB };
  const FAILED: Candidate = { title: "Studio 26 11 17 Someone Title XXX 480p MP4-OLD", nzbRef: "https://nzb/failed", size: 0.3 * GB };
  type Answer = { sources: { id: string; release: Record<string, unknown> }[] };
  const usenetCalls = (calls: Array<Record<string, unknown>>) => calls.filter((c) => c.kind === "usenet_check");
  const asked = (calls: Array<Record<string, unknown>>) => usenetCalls(calls).map((c) => (c.candidate as Candidate).nzbRef);

  // A Scene whose release names the fake indexer can Match (as in playback.test.ts).
  const own = sceneToItem({
    ...realScenes[0]!, id: "a3f0c2d4-0000-4000-8000-000000000001", title: "Corrupting Abstinence", release_date: "2026-11-17", code: null,
    studio: { id: "s1", name: "Brazzers Exxtra", parent: null },
    performers: [{ as: null, performer: { id: "p1", name: "Nomi Carter", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
  } as StashScene, false);
  const name = (p: string) => `BrazzersExxtra 26 11 17 Nomi Carter Corrupting Abstinence XXX ${p} MP4-WRB`;
  const nzb = (n: number, score: number): Candidate => ({ title: name(`${n}080p`), nzbRef: `https://nzb/${n}`, indexer: "nzbgeek", score });
  const results = (list: Candidate[]) => () => list as unknown as Array<Record<string, unknown>>;

  /** Call the job as Ether does until it is done; each step's `now` follows the one before. */
  async function runJob(host: MemoryHost, start: number, clock?: () => number) {
    const steps: PrepareStep[] = [];
    let now = start;
    while (!steps.at(-1)?.done) {
      if (steps.length > 30) throw new Error("the job never finished");
      steps.push(await prepare(host, { item: own }, now, clock));
      now += steps.at(-1)!.continueInMs ?? 1000;
    }
    return { steps, now };
  }

  it("checks the NZBs in a call of their own after the searches, however long those took, and keeps a good one in a bad one's place", async () => {
    // Seen live 2026-11-21: the searches took 28–44 s, the checks were allowed only in the first
    // 12 s of that same call, and 47 of 56 NZBs kept were never checked.
    const calls: Array<Record<string, unknown>> = [];
    const found = [
      { title: name("2160p"), nzbRef: BAD.nzbRef, indexer: "nzbgeek", score: 10 },
      { title: name("1080p"), nzbRef: FHD.nzbRef, indexer: "nzbgeek", score: 5 },
    ];
    const host = new MemoryHost({ sources: { calls, search: () => found, usenet: { bad: [BAD.nzbRef!] } } });
    let t = 0;
    const slow = () => (t += 20_000); // every look at the clock 20 s on: a wave of searches takes 20 s
    let at = T;
    let first = await prepare(host, { item: own }, at, slow);
    // Handed over after the first wave, before any check (ADR 0007, play-tiers decision 28): both, never checked.
    const before = (await resolve(host, { item: own }, at + 500)) as Answer;
    assert.deepEqual(before.sources.map((s) => s.release.nzbRef), [BAD.nzbRef, FHD.nzbRef]);
    // A wave a call; NZBs never checked do not end the job's search, and the packs have their turn (decision 27).
    while (/Searching the indexers|Looking inside packs/.test(first.progress)) first = await prepare(host, { item: own }, (at += 1000), slow);
    assert.equal(first.done, false);
    assert.match(first.progress, /Checking Usenet releases/);
    assert.equal(usenetCalls(calls).length, 0, "not in the calls that searched");
    // One NZB a round while none is known good (Play starts on the first good one), so the bad
    // 2160p, then the 1080p in its place.
    let second = await prepare(host, { item: own }, (at += 1000), slow);
    for (let i = 2; !second.done && i < 6; i++) second = await prepare(host, { item: own }, (at += 1000), slow);
    // Its 6 own searches and 4 for packs.
    assert.match(host.logs.at(-1)!, /Found 1 matching release in 10 searches\. 1 Usenet release Ether found incomplete left out\./);
    const record = await new ReleaseStore(host).get(own.id);
    assert.deepEqual(record!.releases.map((c) => c.nzbRef), [FHD.nzbRef]);
    assert.deepEqual([record!.releases[0]!.usenetOk, typeof record!.releases[0]!.usenetCheckedAt], [true, "number"]);
    assert.ok(record!.putAside!.has(BAD, T + 86_400_000), "remembered, so later searches skip it");
    assert.deepEqual(asked(calls), [BAD.nzbRef, FHD.nzbRef], "best first, one at a time");
    assert.equal((usenetCalls(calls)[0]!.candidate as Record<string, unknown>).indexer, "nzbgeek", "handed back as the indexer gave it");
    // A later Play, after Ether's 15-minute memory of the hand-over (asked again within it means it failed).
    const direct = (await resolve(host, { item: own }, T + RESOLUTION_MEMORY_MS + 60_000)) as Answer;
    assert.deepEqual(direct.sources.map((s) => s.release.nzbRef), [FHD.nzbRef]);
    assert.equal((direct.sources[0]!.release.candidate as Record<string, unknown>).usenetOk, undefined, "verdicts stay ours");
  });

  it("checks the next NZB in turn when a bad one leaves, so every Release kept carries a verdict", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const seven = [1, 2, 3, 4, 5, 6, 7].map((n) => nzb(n, 10 - n));
    const host = new MemoryHost({ sources: { calls, search: results(seven), usenet: { bad: [seven[0]!.nzbRef!, seven[1]!.nzbRef!] } } });
    await runJob(host, T);
    const record = await new ReleaseStore(host).get(own.id);
    assert.equal(record!.releases.length, MAX_RELEASES);
    assert.ok(record!.releases.every((c) => c.usenetOk === true));
    assert.equal(usenetCalls(calls).length, 7, `four at once, then the three that moved up: ${asked(calls).join(" ")}`);
  });

  it("keeps to Ether's 20 checks a minute across jobs, waiting for room", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const host = new MemoryHost({ sources: { calls, search: results([nzb(1, 5)]), usenet: {} } });
    await new CheckLedger(host.kv).record(T - 10_000, USENET_CHECKS_KEPT_PER_MINUTE); // other jobs' checks
    const first = await prepare(host, { item: own }, T);
    assert.equal(first.done, false);
    assert.match(first.progress, /Waiting for Ether's limit/);
    assert.equal(first.continueInMs, 50_000, "until the oldest check is a minute old");
    assert.equal(usenetCalls(calls).length, 0);
    const second = await prepare(host, { item: own }, T + 50_000);
    assert.equal(second.done, true, second.progress);
    assert.equal(usenetCalls(calls).length, 1);
  });

  it("waits and asks again when Ether answers rate_limited, and in the end keeps the NZB unchecked", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const host = new MemoryHost({ sources: { calls, search: results([nzb(1, 5)]), usenet: { perMinute: 0 } } });
    const { steps } = await runJob(host, T);
    assert.equal(steps[0]!.continueInMs, RATE_LIMITED_WAIT_MS);
    assert.equal(usenetCalls(calls).length, MAX_CHECK_ROUNDS);
    const record = await new ReleaseStore(host).get(own.id);
    assert.deepEqual(record!.releases.map((c) => [c.nzbRef, c.usenetOk]), [["https://nzb/1", undefined]]);
  });

  it("ends at once, keeping the NZBs unchecked, when Ether cannot check (before v0.3.17, a background call)", async () => {
    for (const usenet of [undefined, { background: true }]) {
      const calls: Array<Record<string, unknown>> = [];
      const host = new MemoryHost({ sources: { calls, search: results([nzb(1, 5), nzb(2, 4)]), ...(usenet ? { usenet } : {}) } });
      const { steps } = await runJob(host, T);
      assert.equal(steps.length, 1);
      assert.match(host.logs.at(-1)!, /Ether could not check Usenet releases/);
      assert.equal(usenetCalls(calls).length, 1, "the first check says Ether cannot, and no more are asked");
      const record = await new ReleaseStore(host).get(own.id);
      assert.equal(record!.releases.length, 2);
      assert.equal((await storedReleases(host, own.id)).length, 2, "so the menu lists them");
      assert.equal(((await resolve(host, { item: own }, T + 60_000)) as Answer).sources.length, 2, "and Play does not ask again");
    }
  });

  it("leaves NZBs never checked when Ether cannot check (the day's checks spent, a background call): the Scene is not Available, and Play hands them in the second tier (play-tiers decision 33)", async () => {
    const cases: Array<[string, FakeSourcesOptions["usenet"]]> = [
      ["the day's checks spent", { daily: { perDay: 0, now: () => T } }],
      ["a background call", { background: true }],
    ];
    for (const [why, usenet] of cases) {
      const host = new MemoryHost({ sources: { search: results([nzb(1, 5), nzb(2, 4)]), usenet } });
      await runJob(host, T);
      const store = new ReleaseStore(host);
      const record = await store.get(own.id);
      assert.deepEqual(record!.releases.map((c) => [c.nzbRef, c.usenetOk, c.usenetMissedAt]), [["https://nzb/1", undefined, undefined], ["https://nzb/2", undefined, undefined]], `${why}: never checked`);
      assert.deepEqual([...(await store.availability([own.id]))], [], `${why}: not Available`);
      const answer = (await resolve(host, { item: own }, T + RESOLUTION_MEMORY_MS + 60_000)) as { pending?: boolean; sources?: { tier?: number; release: { nzbRef?: string } }[] };
      assert.equal(answer.pending, undefined, `${why}: no wait for a check`);
      assert.deepEqual(answer.sources!.map((s) => [s.release.nzbRef, Math.floor(s.tier! / 100)]), [["https://nzb/1", 2], ["https://nzb/2", 2]], `${why}: the second tier`);
    }
  });

  it("answers the menu from storage alone: no check, however many NZBs", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const { host, ready } = hostWithScene([UHD, FHD, BAD], { calls, usenet: { bad: [BAD.nzbRef!] } });
    await ready;
    for (const op of ["SceneStreams", "FindScene"]) await streams(host, op);
    assert.equal(usenetCalls(calls).length, 0);
  });

  it("offers an NZB never checked after what starts at once, and a Play hands it over at once in that order, with no check", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const { host } = hostWithScene(undefined, { calls, usenet: { bad: [BAD.nzbRef!] } });
    const good: Candidate = { ...FHD, usenetOk: true, usenetCheckedAt: T - 60_000 };
    await new ReleaseStore(host).update(id, () => ({ releases: [BAD, UHD, good], checkedAt: T - 60_000 }));
    assert.deepEqual((await streams(host)).slice(1).map((s) => s.url.split("=")[1]), [UHD, good, BAD].map(releaseToken));

    const first = (await resolve(host, { item }, T)) as Answer;
    assert.deepEqual(first.sources.map((s) => s.id), [sourceIdOf(UHD), sourceIdOf(FHD), sourceIdOf(BAD)], "the never-checked NZB last");
    assert.equal(usenetCalls(calls).length, 0, "no Usenet check at Play time");
  });

  it("trusts a good Usenet verdict: a Scene handed over 20 minutes before plays at once, with no check (2026-11-22)", async () => {
    // Viewers press Play once or twice within ~30 s (inside Ether's own 15-minute memory) and come
    // back weeks later, so a re-check 15–45 minutes after a hand-over only made Plays wait.
    const calls: Array<Record<string, unknown>> = [];
    const { host } = hostWithScene(undefined, { calls, usenet: { playbackFailed: [FAILED.nzbRef!] } });
    const checked = (c: Candidate): Candidate => ({ ...c, usenetOk: true, usenetCheckedAt: T - 1000 });
    await new ReleaseStore(host).update(id, () => ({ releases: [checked(FHD), checked(FAILED)], checkedAt: T - 1000, servedAt: T }));
    const later = T + RESOLUTION_MEMORY_MS + 5 * 60_000;
    const answer = (await resolve(host, { item }, later)) as Answer;
    assert.deepEqual(answer.sources.map((s) => s.release.nzbRef), [FHD.nzbRef, FAILED.nzbRef]);
    assert.equal(usenetCalls(calls).length, 0, "no Usenet check at Play time");
  });

  it("leaves Kodi's answer as it was: no checks, one stream", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const { host, ready } = hostWithScene([UHD, FHD, BAD], { calls, usenet: { bad: [BAD.nzbRef!] } });
    await ready;
    const query = kodiFixture.operations.find((o) => o.name === "findScene")!.query;
    const r = (await answer(host, { query, variables: { id } }, { viewer: "7" })) as { data: { findScene: { sceneStreams: Stream[] } } };
    assert.equal(r.data.findScene.sceneStreams.length, 1);
    assert.equal(usenetCalls(calls).length, 0);
  });
});

describe("the Scene's file details", () => {
  // The real clock: the stream route notes an away Play with it (`noteAway`).
  const T = Date.now();
  const file = { path: "stashdb:x", basename: "T", size: 0, height: 0, width: 0, format: "", duration: 1600, bit_rate: 0, frame_rate: 0 };
  const scene = { files: [file] };
  const NZB_1080: Candidate = { title: "Studio 26 11 17 Name Title XXX 1080p MP4-GRP", nzbRef: "https://nzb/1", size: 1_600_000_000, resolution: 1080 };
  const UHD_T: Candidate = { title: "Studio 26 11 17 Name Title XXX 2160p MP4-GRP", infoHash: "aa".repeat(20), cached: true, size: 8_000_000_000, resolution: 2160 };
  const FHD_T: Candidate = { title: "Studio 26 11 17 Name Title XXX 1080p MP4-GRP", infoHash: "bb".repeat(20), cached: true, size: 2_000_000_000, resolution: 1080 };
  const UNCACHED: Candidate = { title: "Studio 26 11 17 Name Title XXX 2160p MP4-OTH", infoHash: "cc".repeat(20), cached: false };

  it("name the Release: its name, height, size, container and average bit rate", async () => {
    const { withReleaseFile } = await import("../src/stash/stash-scene.ts");
    const out = withReleaseFile(scene, { ...NZB_1080, usenetOk: true } as Candidate);
    assert.deepEqual(out.files[0], { ...file, path: NZB_1080.title, basename: NZB_1080.title, size: 1_600_000_000, height: 1080, width: 1920, format: "mp4", bit_rate: 8_000_000 });
    assert.equal(withReleaseFile(scene, null), scene, "unchanged (the cover's shape) when nothing starts at once");
    const unnamed = withReleaseFile(scene, { title: "Studio 26 11 17 Name Title XXX MP4-GRP", nzbRef: "https://nzb/2", probe: { width: 1920 } } as Candidate);
    assert.deepEqual([unnamed.files[0]!.width, unnamed.files[0]!.height], [1920, 1080], "a width alone: its height at 16:9, never a strip");
  });

  /** The first source a Play is handed, and the Release the file details name, for one record. */
  async function both(record: SceneReleases, away = false) {
    const { defaultRelease } = await import("../src/playback/resolve.ts");
    // A Play from away is noted only for a Scene Ether lists for the Viewer (`away.ts`).
    const { host } = hostWithScene();
    (host as unknown as { settings: unknown }).settings = { get: () => ({}) };
    await new ReleaseStore(host).update(id, () => record);
    const shown = await defaultRelease(host, id, away, T);
    if (away) await stashRoute(host, { method: "GET", path: `/scene/${id}/stream`, headers: { "X-Ether-Origin": "http://ether-mac.example.ts.net:32720" } } as never);
    const answer_ = (await resolve(host, { item }, T)) as { sources?: { release: { infoHash?: string; nzbRef?: string } }[] };
    const played = answer_.sources?.[0]?.release ?? null;
    return { shown: shown ? (shown.infoHash ?? shown.nzbRef) : null, played: played ? (played.infoHash ?? played.nzbRef) : null };
  }

  it("follow Play's own order: the best that starts at once", async () => {
    const r = await both({ releases: [UHD_T, FHD_T], checkedAt: T - 1000 });
    assert.deepEqual(r, { shown: UHD_T.infoHash, played: UHD_T.infoHash });
  });

  it("follow Play past an NZB still waiting for its check, to a cached torrent", async () => {
    const r = await both({ releases: [NZB_1080, FHD_T], checkedAt: T - 1000 });
    assert.deepEqual(r, { shown: FHD_T.infoHash, played: FHD_T.infoHash });
  });

  it("follow the away-from-home cap", async () => {
    const r = await both({ releases: [UHD_T, FHD_T], checkedAt: T - 1000 }, true);
    assert.deepEqual(r, { shown: FHD_T.infoHash, played: FHD_T.infoHash });
  });

  it("name a torrent nobody holds when it is all Play hands over, and nothing when nothing is handed", async () => {
    assert.deepEqual(await both({ releases: [UNCACHED], checkedAt: T - 1000 }), { shown: UNCACHED.infoHash, played: UNCACHED.infoHash });
    const r = await both({ releases: [{ ...UNCACHED, downloadRefused: true }], checkedAt: T - 1000 });
    assert.equal(r.shown, null);
  });
});
