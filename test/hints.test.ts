// The TPB addon as a Hint provider: asked during `resolve`, its torrent goes to Ether first, and
// when it fails to play the search runs with its exact name. Real addon answers from 2026-11-20.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { KIND } from "../src/catalogue/kind.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { exactNameQuery, HINT_TIMEOUT_MS, tpbAddonBase, tpbHints, TPB_ADDRESS, TPB_SETTING, uncut } from "../src/hints/tpb.ts";
import { releaseLabel } from "../src/playback/choice.ts";
import { HINT_RECHECK_MS, PREPARE_JOB, resolve, RESOLUTION_MEMORY_MS } from "../src/playback/resolve.ts";
import { prepare } from "../src/testing/job-clock.ts";
import { factsFromItem, type Candidate } from "../src/playback/search.ts";
import { handle } from "../src/plugin.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const fixture = (name: string) => readFile(new URL(`./fixtures/tpb-addon-2026-11-20/${name}`, import.meta.url), "utf8");
const KNOWN = await fixture("stream-stash-01a1f270.json");
const UNKNOWN = await fixture("stream-unknown-scene.json");
const HASH = "0123456789abcdef0123456789abcdef01234567";
const NAME = "EvilAngel 26 11 19 Simon Kitty XXX 1080p MP4-WRB [XC]";

const realScene = (JSON.parse(
  await readFile(new URL("./fixtures/stashdb-2026-11-19/query-scenes-page.json", import.meta.url), "utf8"),
).data.queryScenes.scenes as StashScene[])[0]!;

/** The Scene the addon's answer is for, with what rule (f) looks at. */
const scene: StashScene = {
  ...realScene,
  id: "01a1f270-7001-747d-b4a7-9cb63fd5d9ab",
  title: "Passionate Poolside BJ & Fuck",
  release_date: "2026-11-19",
  code: null,
  studio: { id: "s1", name: "Evil Angel", parent: null },
  performers: [{ as: null, performer: { id: "p1", name: "Simon Kitty", disambiguation: null, gender: null, deleted: false, merged_into_id: null } }],
};
const item = sceneToItem(scene, false);
const T = 1_800_000_000_000;
const BASE = TPB_ADDRESS;

interface Setup {
  /** The addon's answer body, or an Error for an unreachable addon. */
  addon?: string | Error;
  on?: unknown;
  indexer?: (query: string) => Candidate[];
  cached?: string[];
}

function setup({ addon = KNOWN, on = true, indexer = () => [], cached = [] }: Setup = {}) {
  const host = new MemoryHost();
  void host.kinds.upsert(KIND, [item]);
  const fetches: HostFetchRequest[] = [];
  const searches: string[] = [];
  const h = host as unknown as Record<string, unknown>;
  h.settings = { get: () => ({ [TPB_SETTING]: on }) };
  h.http = {
    fetch: (request: HostFetchRequest) => {
      fetches.push(request);
      if (addon instanceof Error) throw addon;
      return { status: 200, headers: {}, body: request.url.endsWith("/manifest.json") ? '{"id":"com.stremio.tpbporn"}' : addon };
    },
  };
  h.sources = {
    resolve: (q: { kind: string; query?: string; infoHashes?: string[] }) => {
      if (q.kind === "debrid_check") return { candidates: (q.infoHashes ?? []).filter((x) => cached.includes(x)).map((infoHash) => ({ infoHash, cached: true })) };
      searches.push(q.query ?? "");
      return { candidates: indexer(q.query ?? "") };
    },
  };
  return { host, fetches, searches };
}

type Sources = { sources: { pattern: string; label: string; release: { infoHash?: string; candidate: Candidate } }[] };

describe("the TPB addon's address", () => {
  it("is the built-in address unless the owner turned it off", async () => {
    for (const [given, want] of [
      [true, TPB_ADDRESS],
      ["true", TPB_ADDRESS],
      [null, TPB_ADDRESS],
      [false, null],
      ["false", null],
    ] as const) {
      const { host } = setup({ on: given });
      assert.equal(await tpbAddonBase(host), want, String(given));
    }
  });

  it("strips the uploader tag for an exact-name search", () => {
    assert.equal(exactNameQuery(NAME), "EvilAngel 26 11 19 Simon Kitty XXX 1080p MP4-WRB");
  });
});

describe("pressing Play with the Hint provider on", () => {
  it("hands Ether the addon's matching torrent at once, with no search", async () => {
    const { host, fetches, searches } = setup({ cached: [HASH] });
    const answer = (await resolve(host, { item }, T)) as Sources;
    assert.equal(fetches[0]!.url, `${BASE}/stream/Porn/stash:${scene.id}.json`);
    assert.equal(fetches[0]!.timeoutMs, HINT_TIMEOUT_MS);
    assert.deepEqual(searches, [], "no indexer search");
    assert.equal(answer.sources.length, 1);
    assert.equal(answer.sources[0]!.pattern, "release");
    assert.equal(answer.sources[0]!.release.infoHash, HASH);
    assert.match(answer.sources[0]!.label, / · Debrid$/, "labelled like the menu");
    assert.equal(answer.sources[0]!.release.candidate.title, NAME);
    assert.equal(answer.sources[0]!.release.candidate.cached, true, "debrid-checked");
    assert.equal(host.storedItems(KIND).at(-1)!.fields!.availability, "yes");
  });

  it("drops a hinted torrent that does not Match the Scene", async () => {
    const other = sceneToItem({ ...scene, id: "b0000000-0000-4000-8000-000000000002", title: "Something Else", performers: [] }, false);
    const { host } = setup();
    assert.deepEqual(await resolve(host, { item: other }, T), { pending: true, retryInMs: 1000, job: PREPARE_JOB });
  });

  it("falls through to the search when the addon has nothing, and does not ask it again for an hour", async () => {
    const { host, fetches } = setup({ addon: UNKNOWN });
    assert.deepEqual(await resolve(host, { item }, T), { pending: true, retryInMs: 1000, job: PREPARE_JOB });
    await resolve(host, { item }, T + 1000); // Ether retrying while the job runs
    assert.equal(fetches.length, 1);
    await resolve(host, { item }, T + HINT_RECHECK_MS + 1);
    assert.equal(fetches.length, 2);
  });

  // The addon knows StashDB ids only: a ThePornDB or Local Scene's id is never sent to it (#19).
  it("never asks the addon about a ThePornDB Scene or a Local Scene", async () => {
    for (const id of ["tpdb-01a1f270-7001-747d-b4a7-9cb63fd5d9ab", `local-${"0".repeat(32)}`]) {
      const { host, fetches } = setup({ cached: [HASH] });
      await resolve(host, { item: sceneToItem({ ...scene, id }, false) }, T);
      assert.deepEqual(fetches.map((f) => f.url), [], id);
    }
  });

  it("falls through to the search when the addon is unreachable or not approved", async () => {
    const { host } = setup({ addon: new Error("tpb.example needs owner approval; the owner can approve it in this plugin's settings") });
    assert.deepEqual(await resolve(host, { item }, T), { pending: true, retryInMs: 1000, job: PREPARE_JOB });
  });

  it("when the hinted torrent fails to play, searches its exact name first, never offering it again", async () => {
    const usenet: Candidate = { title: "EvilAngel 26 11 19 Simon Kitty XXX 1080p MP4-WRB", nzbRef: "https://nzb/1" };
    const { host, searches } = setup({ cached: [HASH], indexer: (q) => (q.startsWith("EvilAngel 26 11 19 Simon Kitty") ? [usenet, { title: NAME, infoHash: HASH }] : []) });
    await resolve(host, { item }, T); // handed the hinted torrent
    assert.deepEqual(await resolve(host, { item }, T + 60_000), { pending: true, retryInMs: 1000, job: PREPARE_JOB }, "asked again within 15 minutes: it failed");

    const job = await prepare(host, { item }, T + 61_000);
    assert.equal(searches[0], exactNameQuery(NAME));
    // The NZB found is never checked: the search goes on past the short first wave (play-tiers decision 27).
    assert.match(host.logs.at(-1)!, /Found 1 matching release in 11 searches/, "the hint's exact name, then every other search");
    const answer = (await resolve(host, { item }, T + 62_000)) as Sources;
    assert.deepEqual(answer.sources.map((s) => s.release.candidate.nzbRef), ["https://nzb/1"]);
  });

  it("searches instead when the debrid service has not cached the hinted torrent, and offers it only after what plays now", async () => {
    // Ether v0.3.16 with a cached-only debrid service answered 503 at once for an uncached hint
    // torrent handed over alone, and the Usenet releases the search would find were never tried.
    const usenet: Candidate = { title: "EvilAngel 26 11 19 Simon Kitty XXX 1080p MP4-WRB", nzbRef: "https://nzb/1" };
    const { host, searches } = setup({ indexer: (q) => (q.startsWith("EvilAngel 26 11 19 Simon Kitty") ? [usenet] : []) });
    assert.deepEqual(await resolve(host, { item }, T), { pending: true, retryInMs: 1000, job: PREPARE_JOB }, "not served: it cannot play now");
    await prepare(host, { item }, T + 1_000);
    assert.equal(searches[0], exactNameQuery(NAME), "the hint's name is still searched first");
    const answer = (await resolve(host, { item }, T + 2_000)) as Sources;
    // The uncached hint torrent comes after the NZB, for Ether to download if the owner allows (#708).
    assert.deepEqual(answer.sources.map((s) => s.release.candidate.nzbRef ?? s.release.infoHash).slice(0, 1), ["https://nzb/1"]);
  });

  it("labels a hinted torrent with the height and size the addon gives, and never with a cut name", async () => {
    const facts = factsFromItem(item);
    const cut = "EvilAngel 26 11 19 Simon Kitty Passionate Poolside BJ Fuck XXX 108";
    assert.equal(uncut(cut), "EvilAngel 26 11 19 Simon Kitty Passionate Poolside BJ Fuck XXX");
    // Seen live: the addon cuts at 63 characters, here inside nothing.
    assert.equal(uncut("Deeper 26 11 12 Isa Bella Graceful Deportment XXX 1080p MP4-P2P"), "Deeper 26 11 12 Isa Bella Graceful Deportment XXX 1080p MP4-P2P", "a whole word stays");
    assert.equal(uncut("TushyRaw 26 11 08 Eve Sweet Eve Stretches Her Little Hole XXX 4"), "TushyRaw 26 11 08 Eve Sweet Eve Stretches Her Little Hole XXX");
    assert.equal(uncut("Short name XXX 4"), "Short name XXX 4", "a name shorter than the cut is whole");
    const answer = (streams: unknown[]) => tpbHints(setup({ addon: JSON.stringify({ streams }) }).host, BASE, scene.id, facts);
    const [fromName] = (await answer([{ name: "🧲 Torrent 1080p", description: cut, infoHash: HASH }])).releases;
    assert.deepEqual([fromName!.title, fromName!.resolution, fromName!.size], [uncut(cut), 1080, undefined]);
    const [fromCut] = (await answer([{ name: "🧲 Torrent", description: cut, infoHash: HASH }])).releases;
    assert.equal(fromCut!.resolution, 1080, "the cut tail `108` can only be 1080p");
    const [sized] = (await answer([{ name: "🧲 Torrent 4K", description: `${NAME}\n💾 4.2 GB`, infoHash: HASH }])).releases;
    assert.deepEqual([sized!.resolution, sized!.size], [2160, Math.round(4.2 * 1024 ** 3)]);
    assert.equal(releaseLabel({ ...fromName!, cached: true }), "MP4 1080p · Debrid");
    assert.equal(releaseLabel({ ...sized!, cached: true }), "MP4 2160p · 4.2 GB · Debrid");
  });

  it("does nothing differently when no address is set", async () => {
    const { host, fetches } = setup({ on: false });
    assert.deepEqual(await resolve(host, { item }, T), { pending: true, retryInMs: 1000, job: PREPARE_JOB });
    assert.equal(fetches.length, 0);
  });

  it("answers from the stored hint again once Ether's 15-minute memory has passed", async () => {
    const { host, fetches } = setup({ cached: [HASH] });
    await resolve(host, { item }, T);
    const later = (await resolve(host, { item }, T + RESOLUTION_MEMORY_MS + 1)) as Sources;
    assert.equal(later.sources[0]!.release.infoHash, HASH);
    assert.equal(fetches.length, 1, "from the store, not the addon");
  });
});
