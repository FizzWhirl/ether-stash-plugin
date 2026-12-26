// Dated Local file names whose Performers StashDB lists by first name, and Studios written as one
// word (#180): `Ftvgirls 23 06 03 Mindy Corin I Can Be Extreme XXX 1080p MP4-NBQ` is FTV Girls'
// "I Can Be Extreme" with Mindy. The words before the date name the Studio by its web address
// (ftvgirls.com); its Scenes near the date are held to rule (f). Driven through the scan job.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { LocalSceneDetailsStore } from "../src/local/details.ts";
import { localScanStep } from "../src/local/scan.ts";
import { LocalFileStore } from "../src/local/store.ts";
import { siteName, studioNamedBy, studiosNamedBy } from "../src/matching/studio-word.ts";
import { createStashDB, type StashScene } from "../src/stashdb/client.ts";
import type { FakeFile } from "../src/testing/fake-folders.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const ROOT = "/Volumes/media/clips";
const FTV = { id: "st-ftv", name: "FTV Girls", parent: null };
const NAME = "Ftvgirls 23 06 03 Mindy Corin I Can Be Extreme XXX 1080p MP4-NBQ.mp4";

const scene = (id: string, title: string, date: string, performer: string, studio = FTV): StashScene =>
  ({
    id, title, release_date: date, production_date: null, duration: 1800, code: null, director: null, details: null, deleted: false,
    created: "2026-11-01T00:00:00Z", updated: "2026-11-01T00:00:00Z", urls: [], studio,
    performers: [{ as: null, performer: { id: `p-${performer}`, name: performer, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }],
    tags: [], images: [], fingerprints: [],
  }) as unknown as StashScene;

const file = (durationSec = 1790): FakeFile => ({ size: 1_200_000_000, mtime: 1_732_000_000, md5: "9e107d9d372bb6826bd81d3542a419d6", video: { durationSec, width: 1920, height: 1080 } });

async function scanned(files: Record<string, FakeFile>, scenes: StashScene[]) {
  const host = new MemoryHost({ folders: { [ROOT]: files } });
  (host as unknown as Record<string, unknown>).settings = { get: () => ({}) };
  const db = new FakeStashDB();
  db.scenes = scenes;
  db.details.studio = (s) => (s.id === FTV.id ? { urls: [{ url: "https://www.ftvgirls.com/" }] } : {});
  for (let i = 0; i < 2000; i++) if ((await localScanStep(host, { stashdb: db })).done) return { host, db };
  throw new Error("the scan did not finish");
}

describe("a Studio as a name writes it", () => {
  it("is its name, an alias or its web address's site name, spaces and case aside", () => {
    const ftv = { name: "FTV Girls", aliases: ["FTVGirls.com"], urls: [{ url: "https://www.ftvgirls.com/models" }] };
    assert.equal(studioNamedBy(ftv, "Ftvgirls"), true);
    assert.equal(studioNamedBy(ftv, "FTV Girls"), true);
    assert.equal(studioNamedBy({ name: "Brazzers Exxtra" }, "BrazzersExxtra"), true);
    assert.equal(studioNamedBy({ name: "Xvideo Studio", urls: [{ url: "https://xvid.com" }] }, "xvid"), false, "a short word is never a site name");
    assert.equal(studioNamedBy(ftv, "Girls"), false);
    assert.equal(siteName("https://www.ftvgirls.com/"), "ftvgirls");
    assert.equal(siteName("ftvgirls.co.uk"), "ftvgirls");
    assert.equal(siteName("https://www.brazzers.com/sites/view/id/1"), null, "a page on a site is a sub-Studio's, not the site's");
    assert.equal(siteName("https://onlyfans.com/someone"), null);
  });

  it("by name or alias before any Studio by its site", () => {
    const sub = { name: "Asses in Public", urls: [{ url: "https://www.brazzers.com/" }] };
    const own = { name: "Brazzers", urls: [] };
    assert.deepEqual(studiosNamedBy([sub, own], "Brazzers"), [own]);
  });
});

describe("a dated Local file name whose Performer StashDB lists by first name (#180)", () => {
  it("is matched through the Studio its first word names and the date", async () => {
    const { host, db } = await scanned({ [NAME]: file() }, [scene("s-extreme", "I Can Be Extreme", "2023-06-03", "Mindy"), scene("s-other", "Sunny Days", "2023-06-04", "Mindy")]);
    assert.deepEqual((await new LocalFileStore(host.kv).forScene("s-extreme")).map((r) => r.path), [NAME]);
    assert.deepEqual(db.searchesAsked, [], "found by the Studio and date, not by a word search");
  });

  it("within two days of StashDB's date, as rule (f) allows", async () => {
    const { host } = await scanned({ [NAME]: file() }, [scene("s-extreme", "I Can Be Extreme", "2023-06-05", "Mindy")]);
    assert.equal((await new LocalFileStore(host.kv).forScene("s-extreme")).length, 1);
  });

  it("not a Scene of the Studio's that day with another Performer", async () => {
    const { host } = await scanned({ [NAME]: file() }, [scene("s-other", "Sunny Days", "2023-06-03", "Sandy")]);
    assert.equal((await new LocalFileStore(host.kv).forScene("s-other")).length, 0);
  });
});

// The names that nearly fit (`CODING_STANDARDS.md`): each has the Performer's first name and a
// date, and a title no Scene has, so only the Studio and the date could Match it.
describe("a name that nearly fits the Studio-and-date Match is refused (#180)", () => {
  const NETWORK = { id: "st-net", name: "FTV Network", parent: null };
  const GIRLS = { id: "st-ftv", name: "FTV Girls", parent: NETWORK };
  const MILFS = { id: "st-milfs", name: "FTV MILFs", parent: NETWORK };
  /** FTV Girls exists on StashDB by a Scene of years before. */
  const old = scene("s-old", "First Time", "2015-01-10", "Alice", GIRLS as unknown as typeof FTV);
  const urls: Record<string, string[]> = {
    [GIRLS.id]: ["https://www.ftvgirls.com/"],
    // StashDB lists a network's address on its other Studios too.
    [MILFS.id]: ["https://www.ftvmilfs.com/", "https://www.ftvgirls.com/"],
    [NETWORK.id]: ["https://www.ftvgirls.com/network"],
  };
  const refused = async (name: string, scenes: StashScene[]) => {
    const host = new MemoryHost({ folders: { [ROOT]: { [name]: file() } } });
    (host as unknown as Record<string, unknown>).settings = { get: () => ({}) };
    const db = new FakeStashDB();
    db.scenes = [old, ...scenes];
    db.details.studio = (s) => ({ urls: (urls[s.id] ?? []).map((url) => ({ url })) });
    for (let i = 0; i < 2000; i++) if ((await localScanStep(host, { stashdb: db })).done) break;
    const records = await new LocalFileStore(host.kv).all();
    assert.deepEqual(records.map((r) => [r.path, r.state, r.sceneId?.startsWith("local-")]), [[name, "unmatched", true]], "the file is a Local Scene's");
    return db;
  };
  const of = (studio: typeof GIRLS, id: string, date: string) => scene(id, "Sunny Days", date, "Mindy", studio as unknown as typeof FTV);

  it("matches the Studio's own Scene of that day, the title aside (what each name below nearly is)", async () => {
    const name = "Ftvgirls 23 06 03 Mindy Corin Morning Walk XXX 1080p MP4-NBQ.mp4";
    const { host } = await scanned({ [name]: file() }, [old, of(GIRLS, "s-girls", "2023-06-03")]);
    assert.deepEqual((await new LocalFileStore(host.kv).forScene("s-girls")).map((r) => r.path), [name]);
  });

  it("a sister Studio's release that day, though it lists the same web address", async () => {
    const db = await refused("Ftvgirls 23 06 03 Mindy Corin Morning Walk XXX 1080p MP4-NBQ.mp4", [of(MILFS, "s-milfs", "2023-06-03")]);
    assert.deepEqual(db.studiosByWordAsked, ["Ftvgirls"]);
  });

  it("a sister Studio's release that day, when the word is its web address too and no Studio's name", async () => {
    // Both Studios are named by the address alone, so the sister's Scenes are looked at: rule (f) finds neither its Studio nor its title in the name.
    const SITE_ONLY = { id: "st-site", name: "First Time Videos", parent: NETWORK };
    urls[SITE_ONLY.id] = ["https://www.ftvgirls.com/"];
    await refused("Ftvgirls 23 06 03 Mindy Corin Morning Walk XXX 1080p MP4-NBQ.mp4", [of(SITE_ONLY, "s-site-old", "2015-02-02"), of(MILFS, "s-milfs", "2023-06-03")]);
  });

  it("the parent Studio's own release that day", async () => {
    await refused("Ftvgirls 23 06 03 Mindy Corin Morning Walk XXX 1080p MP4-NBQ.mp4", [of(NETWORK as unknown as typeof GIRLS, "s-net", "2023-06-03")]);
  });

  it("a Studio whose word starts the same: Ftvmilfs is not FTV Girls, nor is Ftv", async () => {
    await refused("Ftvmilfs 23 06 03 Mindy Corin Morning Walk XXX 1080p MP4-NBQ.mp4", [of(GIRLS, "s-girls", "2023-06-03")]);
    // StashDB's name search finds FTV Girls by `Ftv`, a part of its name.
    const db = await refused("Ftv 23 06 03 Mindy Corin Morning Walk XXX 1080p MP4-NBQ.mp4", [of(GIRLS, "s-girls", "2023-06-03")]);
    assert.ok((await db.studiosByWord("Ftv")).some((s) => s.name === "FTV Girls"));
  });

  it("a Studio whose name only starts with the word: Ftvgirls is not FTV Girls Extreme", async () => {
    const EXTREME = { id: "st-extreme", name: "FTVGirls Extreme", parent: NETWORK };
    await refused("Ftvgirlsextreme 23 06 03 Mindy Corin Morning Walk XXX 1080p MP4-NBQ.mp4", [of(GIRLS, "s-girls", "2023-06-03")]);
    const db = new FakeStashDB();
    db.scenes = [of(EXTREME, "s-extreme", "2023-06-03")];
    assert.deepEqual((await db.studiosByWord("Ftvgirls")).map((s) => s.name), ["FTVGirls Extreme"], "StashDB's name search finds it");
    await refused("Ftvgirls 23 06 03 Mindy Corin Morning Walk XXX 1080p MP4-NBQ.mp4", [of(EXTREME, "s-extreme", "2023-06-03")]);
  });

  it("the date with its day and month the other way round: 23 03 06 is not 3 June 2023", async () => {
    await refused("Ftvgirls 23 03 06 Mindy Corin Morning Walk XXX 1080p MP4-NBQ.mp4", [of(GIRLS, "s-girls", "2023-06-03")]);
  });

  it("a Scene StashDB dates by that month alone, under another title: a month is no exact day (#200)", async () => {
    await refused("Ftvgirls 23 06 03 Mindy Corin Morning Walk XXX 1080p MP4-NBQ.mp4", [of(GIRLS, "s-girls", "2023-06")]);
  });

  it("the date read day first: 03 06 23 is 23 June 2003, not 3 June 2023", async () => {
    await refused("Ftvgirls 03 06 23 Mindy Corin Morning Walk XXX 1080p MP4-NBQ.mp4", [of(GIRLS, "s-girls", "2023-06-03")]);
  });

  it("but matches by its title a Scene StashDB dates by its month alone, the day read being in that month (#184)", async () => {
    const name = "Ftvgirls 23 06 03 Mindy Corin Sunny Days XXX 1080p MP4-NBQ.mp4";
    const { host } = await scanned({ [name]: file() }, [old, of(GIRLS, "s-girls", "2023-06")]);
    assert.deepEqual((await new LocalFileStore(host.kv).forScene("s-girls")).map((r) => r.path), [name]);
  });

  it("the Studio's word in the technical tail, not before the date", async () => {
    await refused("23 06 03 Mindy Corin Morning Walk XXX 1080p MP4-Ftvgirls.mp4", [of(GIRLS, "s-girls", "2023-06-03")]);
    await refused("Clips 23 06 03 Mindy Corin Morning Walk XXX 1080p Ftvgirls.mp4", [of(GIRLS, "s-girls", "2023-06-03")]);
  });
});

describe("a Local Scene's Studio filled from a one-word Studio name (#180)", () => {
  it("is the Studio whose web address it is", async () => {
    const { host } = await scanned({ [NAME]: file() }, [scene("s-other", "Sunny Days", "2023-05-01", "Mindy")]);
    const [record] = await new LocalFileStore(host.kv).all();
    const details = await new LocalSceneDetailsStore(host.kv).get(record!.sceneId!);
    assert.equal(details?.studio?.name, "FTV Girls");
  });

  it("asks StashDB for a one-word site by its exact root addresses, which is all its url filter matches (#182)", async () => {
    const sent: Record<string, unknown>[] = [];
    const db = createStashDB({
      apiKey: "k",
      fetch: async (r) => {
        sent.push(JSON.parse(String(r.body)).variables);
        return { status: 200, headers: {}, body: JSON.stringify({ data: { n: { studios: [] }, u0: { studios: [{ id: "st-ftv", name: "FTV Girls", aliases: [], urls: [{ url: "https://ftvgirls.com/" }] }] } } }) };
      },
    });
    const found = await db.studiosByWord!("Ftvgirls");
    assert.deepEqual(found.map((s) => s.name), ["FTV Girls"]);
    assert.equal(sent[0]!.u0, "https://ftvgirls.com/");
    assert.ok(Object.values(sent[0]!).some((asked) => asked === "https://www.ftvgirls.com/"));
  });
});

// The double's own statement of StashDB's rule (#205): it is asked the plugin's client's real
// requests and matches an address only where it is the one stored, so the four addresses the client
// writes (`siteUrls`) are tested against it and not against themselves.
describe("the fake StashDB answers a web address as StashDB does: the stored one, exactly (#182)", () => {
  const storing = (...urls: string[]) => {
    const db = new FakeStashDB();
    db.scenes = [scene("s-extreme", "I Can Be Extreme", "2023-06-03", "Mindy")];
    db.details.studio = () => ({ urls: urls.map((url) => ({ url })) });
    return db;
  };
  const names = (studios: { name: string }[]) => studios.map((s) => s.name);

  it("the very address stored finds its Studio, and nothing like it does", () => {
    const db = storing("https://ftvgirls.com/");
    assert.deepEqual(names(db.studiosAt("https://ftvgirls.com/")), ["FTV Girls"]);
    for (const asked of ["ftvgirls", "ftvgirls.com", "%ftvgirls%", "https://ftvgirls.com", "https://www.ftvgirls.com/", "http://ftvgirls.com/", "HTTPS://FTVGIRLS.COM/", "https://ftvgirls.com/models", ""]) {
      assert.deepEqual(db.studiosAt(asked), [], asked);
    }
  });

  it("a one-word site is found where one of the root addresses the plugin asks is the one stored", async () => {
    for (const stored of ["https://ftvgirls.com/", "https://www.ftvgirls.com/", "http://ftvgirls.com/", "http://www.ftvgirls.com/"]) {
      assert.deepEqual(names(await storing(stored).studiosByWord("Ftvgirls")), ["FTV Girls"], stored);
    }
  });

  it("and not a site stored any other way: none of the addresses asked is it", async () => {
    for (const stored of ["https://ftvgirls.com", "https://www.ftvgirls.com/models", "https://tour.ftvgirls.com/", "https://ftvgirls.net/", "https://www.FTVGirls.com/"]) {
      assert.deepEqual(names(await storing(stored).studiosByWord("Ftvgirls")), [], stored);
    }
  });

  it("a phrase is asked by address only for auto fill, and found the same way", async () => {
    const phrase = [{ key: "k", text: "Ftvgirls" }];
    const studiosOf = async (db: FakeStashDB, byUrl: boolean) => names((await db.phrases(phrase, undefined, byUrl)).get("k")?.studios ?? []);
    assert.deepEqual(await studiosOf(storing("https://www.ftvgirls.com/"), true), ["FTV Girls"]);
    assert.deepEqual(await studiosOf(storing("https://www.ftvgirls.com/"), false), []);
    assert.deepEqual(await studiosOf(storing("https://www.ftvgirls.com/models"), true), []);
  });
});
