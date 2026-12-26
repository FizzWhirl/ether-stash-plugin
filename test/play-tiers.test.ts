// Play hands Ether every Release not put aside, at once, in three tiers (ADR 0007; play-tiers
// spec, "Tiers at Play"): 1 cached torrents, good NZBs and NZBs a pass couldn't reach; 2 NZBs never
// checked; 3 torrents no debrid service holds. Each source's `tier` lets Ether reorder only inside
// its tier. Through `resolve` on the memory host: what Ether is handed, and in what order; and
// through the Stash adapter: what StashFlow's menu lists (spec "Menu").

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { KindBrowseQuery, KindItemInput } from "../src/host.ts";
import { releaseToken, sourceIdOf } from "../src/playback/choice.ts";
import { PREPARE_JOB, resolve } from "../src/playback/resolve.ts";
import { PutAside } from "../src/playback/put-aside.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { answer } from "../src/stash/graphql.ts";
import { stashRoute } from "../src/stash/routes.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { shownInMenu } from "../src/testing/stashflow-streams.ts";

const T = 1_800_000_000_000;
const MIN = 60_000;
const ID = "01a1ed63-d704-70ef-8609-fa13dadd57ea";
const item = sceneToItem({ ...FakeStashDB.scene(1, T), id: ID }, true);

const NAME = "Studio 26 11 17 Someone Scene 1080p";
const cached: Candidate = { title: NAME, infoHash: "a".repeat(40), cached: true, resolution: 1080 };
const good: Candidate = { title: NAME, nzbRef: "https://i.example/getnzb/good.nzb", usenetOk: true, usenetCheckedAt: T - MIN, resolution: 1080 };
const missed: Candidate = { title: NAME, nzbRef: "https://i.example/getnzb/missed.nzb", usenetMissedAt: T - MIN, resolution: 1080 };
const never: Candidate = { title: NAME, nzbRef: "https://i.example/getnzb/never.nzb", resolution: 1080 };
const never2: Candidate = { title: NAME, nzbRef: "https://i.example/getnzb/never2.nzb", resolution: 1080 };
const notHeld: Candidate = { title: NAME, infoHash: "b".repeat(40), cached: false, resolution: 1080 };

interface Source {
  tier?: number;
  release: { infoHash?: string; nzbRef?: string };
}
interface Answer {
  sources?: Source[];
  pending?: boolean;
  job?: string;
}

const named = (s: Source) => s.release.infoHash ?? s.release.nzbRef;
const nameOf = (c: Candidate) => c.infoHash ?? c.nzbRef;

async function stored(releases: Candidate[], extra: { checkedAt?: number } = {}) {
  const host = new MemoryHost();
  await new ReleaseStore(host).update(ID, () => ({ releases, checkedAt: extra.checkedAt ?? T - MIN }));
  return host;
}

/** The tiers of a list, as runs: each source's tier, read in order. */
const tiersOf = (sources: Source[]) => sources.map((s) => s.tier);

describe("a Play of the whole Scene", () => {
  it("hands a good NZB and a never-checked one at once, the good one first, with no wait", async () => {
    const host = await stored([never, good]);
    const answer = (await resolve(host, { item }, T)) as Answer;
    assert.equal(answer.pending, undefined, "no wait for a check");
    assert.deepEqual(answer.sources!.map(named), [good.nzbRef, never.nzbRef]);
    const [first, second] = tiersOf(answer.sources!);
    assert.equal(typeof first, "number");
    assert.notEqual(first, second, "Ether may not put the never-checked one ahead");
  });

  it("hands only never-checked NZBs at once, sharing a tier", async () => {
    const host = await stored([never, never2]);
    const answer = (await resolve(host, { item }, T)) as Answer;
    assert.equal(answer.pending, undefined);
    assert.deepEqual(answer.sources!.map(named), [never.nzbRef, never2.nzbRef]);
    const [a, b] = tiersOf(answer.sources!);
    assert.equal(typeof a, "number");
    assert.equal(a, b, "two of a kind: Ether picks the quicker");
  });

  it("hands every tier in order: cached torrents, good and unreachable NZBs; never-checked NZBs; torrents nobody holds", async () => {
    const host = await stored([notHeld, never, missed, cached, good]);
    const answer = (await resolve(host, { item }, T)) as Answer;
    assert.deepEqual(answer.sources!.map(named), [missed, cached, good, never, notHeld].map(nameOf));
    const tiers = tiersOf(answer.sources!);
    assert.equal(new Set(tiers.slice(0, 3)).size, 1, "the first tier's Releases of one quality are one tier for Ether");
    assert.equal(new Set(tiers).size, 3, "three tiers, none shared across them");
  });

  it("keeps a better Release ahead of a worse one in the same tier, each in a tier of its own", async () => {
    const uhd: Candidate = { ...cached, infoHash: "c".repeat(40), resolution: 2160, score: 300 };
    const hd: Candidate = { ...good, score: 200 };
    const host = await stored([uhd, hd]);
    const answer = (await resolve(host, { item }, T)) as Answer;
    assert.deepEqual(answer.sources!.map(named), [uhd.infoHash, hd.nzbRef]);
    const [a, b] = tiersOf(answer.sources!);
    assert.notEqual(a, b, "the owner's quality order is kept: Ether reorders only what is alike");
  });

  it("hands torrents nobody holds, however long ago they were found, with pending beside them (#853)", async () => {
    const host = await stored([notHeld], { checkedAt: T - 2 * 60 * MIN });
    const answer = (await resolve(host, { item }, T)) as Answer;
    assert.deepEqual(answer.sources!.map(named), [notHeld.infoHash]);
    assert.equal(answer.pending, true, "the job searches if Ether may fetch none");
    assert.equal(answer.job, PREPARE_JOB);
    const withMore = (await resolve(await stored([notHeld, never]), { item }, T)) as Answer;
    assert.equal(withMore.pending, undefined, "not beside an NZB");
  });

  it("waits only when nothing is stored, and names the prepare job", async () => {
    const host = new MemoryHost();
    const answer = (await resolve(host, { item }, T)) as Answer;
    assert.equal(answer.pending, true);
    assert.equal(answer.job, PREPARE_JOB);
  });
});

describe("a retry after Ether names failed Releases", () => {
  it("hands the rest in tiers, never-checked NZBs included", async () => {
    const host = await stored([never, good, notHeld, cached]);
    const answer = (await resolve(host, { item, client: { exclude: [`kind:${good.nzbRef}`] } }, T)) as Answer;
    assert.equal(answer.pending, undefined);
    assert.deepEqual(answer.sources!.map(named), [cached, never, notHeld].map(nameOf));
    assert.equal(new Set(tiersOf(answer.sources!)).size, 3);
  });
});

describe("a part request", () => {
  it("hands every Release not put aside, in tiers", async () => {
    const host = await stored([never, notHeld, cached]);
    const answer = (await resolve(host, { item, partIndex: 0 }, T)) as Answer;
    assert.deepEqual(answer.sources!.map(named), [cached, never, notHeld].map(nameOf));
    assert.equal(new Set(tiersOf(answer.sources!)).size, 3);
  });
});

/** A host whose browse (Ether's, `etherBrowse`) finds the Scene, for StashFlow's menu (the Stash adapter). */
async function menuHost(releases: Candidate[], putAside?: PutAside) {
  const host = new MemoryHost();
  const ether = etherBrowse([item as KindItemInput]);
  (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: (kind: string, q: KindBrowseQuery) => ether.browse(kind, q) };
  await new ReleaseStore(host).update(ID, () => ({ releases, checkedAt: T - MIN, ...(putAside ? { putAside } : {}) }));
  return host;
}

type Stream = { url: string; label: string };
const menu = async (host: MemoryHost) => {
  const r = (await answer(host, { operationName: "SceneStreams", variables: { id: ID } })) as { data: { findScene: { sceneStreams: Stream[] } } };
  return shownInMenu(r.data.findScene.sceneStreams).slice(1).map((s) => /resolution=([0-9a-f]{6})$/.exec(s.url)![1]);
};

describe("StashFlow's menu", () => {
  it("lists every Release in Play's tiers: a never-checked NZB after the tier-1 versions, a torrent nobody holds last", async () => {
    const host = await menuHost([never, notHeld, cached, good]);
    assert.deepEqual(await menu(host), [cached, good, never, notHeld].map(releaseToken));
  });

  it("leaves out a Release put aside", async () => {
    const host = await menuHost([cached, never], PutAside.none.add(never, "failedToPlay", T - MIN));
    assert.deepEqual(await menu(host), [cached].map(releaseToken));
  });

  it("hands a pick of a never-checked NZB alone, and a Viewer's remembered pick of it is minted with fallback", async () => {
    const host = await menuHost([cached, never]);
    const picked = (await resolve(host, { item, source: sourceIdOf(never) }, T)) as Answer;
    assert.deepEqual(picked.sources!.map(named), [never.nzbRef]);
    await stashRoute(host, { method: "GET", path: `/scene/${ID}/stream.m3u8`, query: { resolution: releaseToken(never) }, headers: { "X-Ether-Viewer": "7" } } as never);
    const r = (await answer(host, { operationName: "FindScene", variables: { id: ID } }, { viewer: "7" })) as { data: { findScene: { paths: { stream: string } } } };
    const stream = r.data.findScene.paths.stream;
    assert.match(stream, new RegExp(`source=${sourceIdOf(never)}`));
    assert.match(stream, /fallback=1/);
  });
});
