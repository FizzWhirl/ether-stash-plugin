// The Hint providers (`src/hints/providers.ts`, `catalogues.ts`, 2026-11-24): on by default, each
// set aside for a while after failing, and their catalogues walked by the feed job. The answers
// below are shaped as the addons answered on 2026-11-24.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { fromBase64, jstrmRelease, pollHintCatalogues, releaseLine, slugName, TPB_PAGE } from "../src/hints/catalogues.ts";
import { BACKOFF_MS, noteOutcome, PROVIDERS, providerReady, readHealth, readyProviders } from "../src/hints/providers.ts";
import { tpbAddonBase, tpbHints } from "../src/hints/tpb.ts";
import type { HostFetchRequest } from "../src/host.ts";
import { feedStep } from "../src/playback/feed.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import type { StashDB, StashScene } from "../src/stashdb/client.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const NOW = Date.parse("2026-11-24T12:00:00Z");
const H1 = "99b5c52463200e0e70e06e74553cbd3e5ec63537";
const H2 = "eb54574f24cf5cd687ecfd78ad824425143c2bc6";
const H3 = "a43f0f01d159f10867b136bf6a671f926c008837";
const H4 = "4ad54948a21b56e514aaa32b06a79b1c5edd3378";
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const jstrm = `jstrm:${b64(JSON.stringify({ h: H3, t: "MilfsLikeItBig 16 04 09 India Summer The Cougar And The Virgin", w: "piratebay" }))}`;

/** The three addons, by URL; `down` names providers whose every request fails. */
function addons(down: string[] = []) {
  const asked: string[] = [];
  const bodies: Record<string, string> = {
    // A raw newline inside a string, as TPB's catalogue sends.
    [`${PROVIDERS.tpb.base}/catalog/Porn/stashdb_cat.json`]: `{"metas":[{"id":"stash:s-1","name":"One\nline"},{"id":"stash:s-2","name":"Two"}]}`,
    [`${PROVIDERS.tpb.base}/catalog/Porn/stashdb_cat/skip=${TPB_PAGE}.json`]: `{"metas":[{"id":"stash:s-3","name":"Three"}]}`,
    [`${PROVIDERS.tpb.base}/catalog/Porn/stashdb_cat/skip=${TPB_PAGE * 2}.json`]: `{"metas":[]}`,
    [`${PROVIDERS.tpb.base}/catalog/Porn/xxx_recent.json`]: JSON.stringify({ metas: [{ id: jstrm }, { id: "jstrm:bm90IGpzb24=" }] }),
    [`${PROVIDERS.tpb.base}/catalog/Porn/xxx_fhd_recent.json`]: `{"metas":[]}`,
    [`${PROVIDERS.porntube.base}/catalog/movie/tpdb_catalog.json`]: `{"metas":[{"id":"porndb:11876860","name":"Hairy 2"}]}`,
    [`${PROVIDERS.porntube.base}/stream/movie/porndb%3A11876860.json`]: JSON.stringify({
      streams: [{ name: "Torrent", title: "📁  117 MB  🖥️  720p \r\nTheLifeErotic.26.11.22.Hitomi.Hairy.2.XXX.720p.HEVC.x265.PRT", infoHash: H2 }],
    }),
    [`${PROVIDERS.asa.base}/catalog/porn/recent.json`]: JSON.stringify({
      metas: [{ id: "knaben:c853417bbe0d1ab98af4fbf7a4b798f49f2b8646" }, { id: "pornrips:evilangel-26-11-23-lacey-jayne-xxx-1080p-hevc-x265-prt" }],
    }),
    [`${PROVIDERS.asa.base}/stream/movie/pornrips%3Aevilangel-26-11-23-lacey-jayne-xxx-1080p-hevc-x265-prt.json`]: JSON.stringify({
      streams: [{ name: "Torrent · 1080P", title: "1080P · 1080 MB\nDirect torrent (P2P)", infoHash: H1 }],
    }),
    [`${PROVIDERS.tpb.base}/stream/Porn/stash:s-1.json`]: JSON.stringify({
      streams: [{ name: "🧲 Torrent 1080p", title: "SalsaXXX 26 11 23 Becky California German XXX 1080p", infoHash: H4 }],
    }),
  };
  const fetch = (r: HostFetchRequest) => {
    asked.push(r.url);
    if (down.some((d) => r.url.startsWith(d))) throw new Error(`${r.url.split("/")[2]} did not answer in time`);
    const body = bodies[r.url];
    return { status: body === undefined ? 404 : 200, headers: {}, body: body ?? "" };
  };
  return { fetch, asked };
}

function hostWith(down: string[] = [], settings: Record<string, unknown> = {}) {
  const host = new MemoryHost();
  const a = addons(down);
  const h = host as unknown as Record<string, unknown>;
  h.http = { fetch: a.fetch };
  h.settings = { get: () => settings };
  return { host, asked: a.asked };
}

describe("a Hint provider's health", () => {
  it("is on by default, and set aside after failing: 5, 15, then 60 minutes; one answer clears it", async () => {
    const { host } = hostWith();
    assert.equal(await providerReady(host, "porntube", NOW), true);
    await noteOutcome(host, "porntube", false, NOW, "down");
    assert.equal(await providerReady(host, "porntube", NOW + BACKOFF_MS[0]! - 1), false);
    assert.equal(await providerReady(host, "porntube", NOW + BACKOFF_MS[0]!), true);
    await noteOutcome(host, "porntube", false, NOW, "down");
    assert.equal((await readHealth(host)).porntube!.until, NOW + BACKOFF_MS[1]!);
    await noteOutcome(host, "porntube", false, NOW, "down");
    await noteOutcome(host, "porntube", false, NOW, "down");
    assert.equal((await readHealth(host)).porntube!.until, NOW + BACKOFF_MS[2]!);
    await noteOutcome(host, "porntube", true, NOW);
    assert.equal(await providerReady(host, "porntube", NOW), true);
    assert.equal(await providerReady(host, "tpb", NOW), true, "one provider's failures leave the others alone");
  });

  it("is off when the owner turns it off", async () => {
    const { host } = hostWith([], { asaHints: false });
    assert.equal(await providerReady(host, "asa", NOW), false);
  });

  it("keeps Play from asking TPB while it is set aside, and a 404 is not a failure", async () => {
    const { host } = hostWith([PROVIDERS.tpb.base]);
    const facts = { title: "x", studio: "x", date: "2026-11-23", performers: [] } as never;
    const answer = await tpbHints(host, PROVIDERS.tpb.base, "s-9", facts);
    assert.match(answer.error ?? "", /did not answer in time/);
    assert.equal(await tpbAddonBase(host), null, "Play skips it until the wait is over");

    const fine = hostWith();
    await tpbHints(fine.host, PROVIDERS.tpb.base, "unknown", facts);
    assert.equal(await tpbAddonBase(fine.host), PROVIDERS.tpb.base);
  });
});

describe("reading the providers' catalogues", () => {
  it("reads the names they carry", () => {
    assert.equal(fromBase64(b64("Café ✓")), "Café ✓");
    assert.deepEqual(jstrmRelease(jstrm), { infoHash: H3, title: "MilfsLikeItBig 16 04 09 India Summer The Cougar And The Virgin", indexer: "TPB 4K Porn" });
    assert.equal(jstrmRelease("jstrm:bm90IGpzb24="), null);
    assert.equal(slugName("evilangel-26-11-23-lacey-jayne-xxx-1080p-hevc-x265-prt"), "evilangel 26 11 23 lacey jayne xxx 1080p hevc x265 prt");
    assert.equal(releaseLine({ title: "📁  117 MB  🖥️  720p \r\nTheLifeErotic.26.11.22.Hitomi.Hairy.2.XXX.720p" }), "TheLifeErotic.26.11.22.Hitomi.Hairy.2.XXX.720p");
  });

  it("gathers StashDB ids and releases from every provider, once each", async () => {
    const { host } = hostWith();
    const poll = await pollHintCatalogues(host, NOW, new Set());
    assert.deepEqual(poll.stashIds, ["s-1", "s-2"]);
    assert.deepEqual(
      poll.candidates.map((c) => [c.indexer, c.infoHash, c.title]),
      [
        ["TPB 4K Porn", H3, "MilfsLikeItBig 16 04 09 India Summer The Cougar And The Virgin"],
        ["Porn Tube", H2, "TheLifeErotic.26.11.22.Hitomi.Hairy.2.XXX.720p.HEVC.x265.PRT"],
        ["Adult Stremio Addon", H1, "evilangel 26 11 23 lacey jayne xxx 1080p hevc x265 prt"],
      ],
    );
    assert.equal(poll.tpbSkip, TPB_PAGE, "the next poll reads one page deeper too");
    assert.deepEqual(poll.errors, []);

    const again = await pollHintCatalogues(host, NOW, new Set(poll.seen), poll.tpbSkip);
    assert.deepEqual(again.stashIds, ["s-3"], "only the deeper page is new");
    assert.deepEqual(again.candidates, []);
    assert.equal(again.tpbSkip, TPB_PAGE * 2);
    const end = await pollHintCatalogues(host, NOW, new Set([...poll.seen, ...again.seen]), again.tpbSkip);
    assert.equal(end.tpbSkip, 0, "after the last page the deep walk starts again from the top");
  });

  it("carries on without a provider that is down, and sets it aside", async () => {
    const { host, asked } = hostWith([PROVIDERS.porntube.base]);
    const poll = await pollHintCatalogues(host, NOW, new Set());
    assert.deepEqual(poll.candidates.map((c) => c.indexer), ["TPB 4K Porn", "Adult Stremio Addon"]);
    assert.match(poll.errors.join(), /Porn Tube: ptube\.ers\.pw did not answer in time/);
    const before = asked.length;
    await pollHintCatalogues(host, NOW + 60_000, new Set(poll.seen), poll.tpbSkip);
    assert.equal(asked.slice(before).some((u) => u.startsWith(PROVIDERS.porntube.base)), false, "not asked while set aside");
  });

  it("asks no provider when Ask Hint providers is off, even one whose own switch is on", async () => {
    const { host, asked } = hostWith([], { hintProviders: false, tpbHints: true, porntubeHints: true, asaHints: true });
    const poll = await pollHintCatalogues(host, NOW, new Set());
    assert.deepEqual([poll.candidates, poll.stashIds, asked], [[], [], []]);
    assert.equal(await tpbAddonBase(host), null, "Play does not ask TPB 4K Porn either");
    assert.deepEqual(await readyProviders(host, NOW), []);
  });

  it("has each provider follow its own switch when Ask Hint providers is on", async () => {
    const { host, asked } = hostWith([], { hintProviders: true, porntubeHints: false });
    const poll = await pollHintCatalogues(host, NOW, new Set());
    assert.deepEqual([...new Set(poll.candidates.map((c) => c.indexer))], ["TPB 4K Porn", "Adult Stremio Addon"]);
    assert.equal(asked.some((u) => u.startsWith(PROVIDERS.porntube.base)), false);
    assert.equal(await tpbAddonBase(host), PROVIDERS.tpb.base);
  });

  it("reads nothing from providers the owner turned off", async () => {
    const { host, asked } = hostWith([], { tpbHints: false, porntubeHints: false, asaHints: false });
    const poll = await pollHintCatalogues(host, NOW, new Set());
    assert.deepEqual([poll.candidates, poll.stashIds, asked], [[], [], []]);
  });
});

describe("the feed job with the providers' catalogues", () => {
  const scene = (id: string, date: string, performer: string, studio: string): StashScene =>
    ({
      id,
      title: "T",
      release_date: date,
      production_date: null,
      duration: 1800,
      code: null,
      director: null,
      details: null,
      deleted: false,
      created: "2026-11-01T00:00:00Z",
      updated: "2026-11-01T00:00:00Z",
      urls: [],
      studio: { id: `st-${studio}`, name: studio, parent: null },
      performers: [{ as: null, performer: { id: `p-${performer}`, name: performer, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
      tags: [],
      images: [],
    }) as unknown as StashScene;

  it("stores a hinted release for the Scene it names, and asks TPB about the Scenes it lists", async () => {
    const scenes = [scene("s-1", "2026-11-23", "Becky California", "SalsaXXX"), scene("lj", "2026-11-23", "Lacey Jayne", "Evil Angel")];
    const { host } = hostWith();
    host.kinds!.upsert("scene", scenes.map((s) => sceneToItem(s, false)));
    host.secrets.set("stashdbApiKey", "k");
    (host as unknown as { sources: unknown }).sources = {
      resolve: (q: { kind: string; infoHashes?: string[] }) =>
        q.kind === "debrid_check" ? (q.infoHashes ?? []).map((h) => ({ infoHash: h, cached: true })) : { candidates: [] },
    };
    const db = {
      performers: async (input: { name: string }) => {
        const ps = scenes.flatMap((s) => s.performers.map((p) => p.performer)).filter((p) => p.name.toLowerCase() === input.name.toLowerCase());
        return { count: ps.length, performers: ps.map((p) => ({ ...p, aliases: [] })) };
      },
      scenesOn: async (date: string, ids: string[]) => scenes.filter((s) => s.release_date === date && s.performers.some((p) => ids.includes(p.performer.id))),
      scene: async (id: string) => scenes.find((s) => s.id === id) ?? null,
    } as unknown as StashDB;
    let step;
    for (let i = 0; i < 20; i++) {
      step = await feedStep(host, NOW, () => 0, db);
      if (step.done) break;
    }
    assert.equal(step!.done, true);
    const store = new ReleaseStore(host);
    assert.equal((await store.get("lj"))!.releases[0]!.infoHash, H1, "the Adult Stremio Addon's PornRips release, matched by name");
    assert.equal((await store.get("s-1"))!.releases[0]!.infoHash, H4, "TPB's torrent for a Scene its catalogue lists");
    assert.match(host.logs.at(-1)!, /from Hint providers/);
  });
});
