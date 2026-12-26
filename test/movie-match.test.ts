// A movie's releases are named by its title, volume and Studio, with no Performer (#134): the rule
// that reads them (`matching/movie.ts`), on names 47 movies' title searches found (2026-12-23) and
// on names that nearly fit, and the searches and Packs a movie's Play uses.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import type { Host } from "../src/host.ts";
import { sceneFacts } from "../src/matching/facts.ts";
import { releaseVerdict, type SceneFacts } from "../src/matching/rule-f.ts";
import { packQueries } from "../src/playback/pack-leads.ts";
import { isPackFor, matchFile } from "../src/playback/pack-rule.ts";
import { factsFromItem, searchQueries, searchWave, startSearch } from "../src/playback/search.ts";
import { FakeStashDB, T0 } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const movie = (title: string, studio: string | null, date: string | null, more: Partial<SceneFacts> = {}): SceneFacts => ({
  title, studio, date, performers: ["Mia Melano", "Jules Jordan"], studioAliases: [], movie: { timed: true }, ...more,
});
const why = (scene: SceneFacts, name: string) => {
  const v = releaseVerdict(scene, name);
  return v.match ? "match" : v.why;
};

const PUPPIES = movie("Slut Puppies 16", "Jules Jordan Video", "2023-09-27");
const ICON = movie("Interracial Icon Vol. 13", "Blacked.com", "2020-01-29");
const BEAUTY = movie("Anal Beauty 18", "Tushy.com", "2023-02-07");
const FANTASIES = movie("Threesome Fantasies", "Lets Doe It", "2021-12-24");
const YOUNG = movie("Young & Beautiful 5", "Fallout Films", "2019-11-21");

describe("a movie's release", () => {
  const taken: [SceneFacts, string][] = [
    [PUPPIES, "Slut.Puppies.16.XXX.DVDRip.x264-CiCXXX"],
    [PUPPIES, "Slut.Puppies.16.2023.Jules.Jordan.Video"],
    [PUPPIES, "Slut Puppies #16 [Jules Jordan] (2023) 540p"],
    [PUPPIES, "Slut Puppies 16 [Jules Jordan Video 2023] XXX WEB-DL 720p [XC]"],
    [ICON, "Interracial Icon 13 [Blacked]"],
    [ICON, "Interracial Icon Volume 13 (Blacked) NEW 2020 XXX WEB-DL"],
    [ICON, "[BDWC] Interracial Icon 13  (Laurent Sky / Blacked)"],
    [ICON, "Blacked.Interracial.Icon.13.XXX.1080p.MP4-KTR"],
    [BEAUTY, "Anal.Beauty.18.XXX.DVDRip.x264-CiCXXX"],
    [YOUNG, "Young And Beautiful 5 [Fallout Films] XXX DVDRip"],
    [YOUNG, "Young And Beautiful 5 XXX DVDRip x264-Pr0nStarS"],
    [FANTASIES, "Threesome Fantasies (Lets Doe It) 2021 WEB-DL 720p"],
    [FANTASIES, "Threesome.Fantasies.2021.XXX.720p"],
    // ThePornDB dates some volumes by a later sale: with the Studio named, the volume settles it.
    [movie("Big Black Wet Asses 17", "Elegant Angel", "2024-03-01"), "Big Black Wet Asses! 17 (Elegant Angel) 2021 WEB-DL 720p"],
    [movie("Anal Total 11", "Brasileirinhas", "2024-04-07"), "Brasileirinhas.Anal.Total.11.2004.DVDRip.x264-worldmkv"],
    [movie("3-Way Lesbian Lickfest", "Lipstick Lesbian Entertainment", "2020-12-05"), "3-Way Lesbian Lickfest (2019).mp4"],
    [movie("Pirates II: Stagnetti's Revenge", "Digital Playground", "2008-09-26"), "Pirates.2.Stagnettis.Revenge.2008.XXX.1080p.BluRay"],
    [movie("This Ain't Star Trek XXX", "Hustler", "2009-09-01"), "This.Aint.Star.Trek.XXX.2009.DVDRip.XviD"],
    [movie("Nymphos", "Evil Angel", "2020-01-01"), "Nymphos [Evil Angel] (2020) HD 720p"],
    [PUPPIES, "Slut Puppies 16 [Jules Jordan] (2023) FullHD 1080p"],
    [PUPPIES, "Slut.Puppies.16.German.XXX.DVDRip.x264-GROUP"],
    [PUPPIES, "JulesJordan.Slut.Puppies.16.XXX.1080p"],
    [PUPPIES, "Slut.Puppies.16.XXX.iNTERNAL.XviD-iPT.Team-Pornfuscated"],
    [PUPPIES, "Slut Puppies 16 [Jules Jordan] XXX WEB-DL 720p H.264 MP4-P2P [XC]"],
  ];
  for (const [scene, name] of taken) it(`${scene.title}: ${name}`, () => assert.equal(why(scene, name), "match"));
});

describe("a name that nearly fits a movie", () => {
  const refused: [SceneFacts, string, string][] = [
    // Another volume, and a title with no volume that is not volume 15.
    // A bracket is read, before the title and after the tech tail (#136).
    [PUPPIES, "[Evil Angel] Slut Puppies 16 720p", "title"],
    [PUPPIES, "[Mia Melano] Slut Puppies 16 720p", "title"],
    [PUPPIES, "[Split Scenes] Slut Puppies 16 [Jules Jordan] 720p", "part of a movie"],
    [movie("Slut Puppies 16", "Jules Jordan Video", "2023-09-27", { performers: ["Mia Melano"] }), "Slut Puppies 16 [Jules Jordan, Mia Melano] 720p", "title"],
    [movie("Threesome Fantasies", "Lets Doe It", "2021-01-01"), "Threesome Fantasies [Lets Doe It Vol 15] 2021", "title"],
    [movie("Threesome Fantasies", "Lets Doe It", "2021-01-01"), "Threesome Fantasies 2021 XXX 720p [Vixen]", "title"],
    [movie("Threesome Fantasies", "Lets Doe It", "2021-01-01"), "Threesome Fantasies X [Lets Doe It] (2021)", "title"],
    [movie("3-Way Lesbian Lickfest", "Some Studio", "2019-01-01"), "3-Way Lesbian Lickfest XXX DVDRip", "no studio or title"],
    [PUPPIES, "Slut Puppies 15 (Jules Jordan Video) 2020 WEB-DL 720p", "title"],
    [FANTASIES, "Threesome.Fantasies.15", "title"],
    [FANTASIES, "Threesome Fantasies Volume 15 (Lets Doe It) 2021 WEB-DL 720p", "title"],
    // A site of the film's name, its Scene dated 18 December 2024.
    [BEAUTY, "Anal-Beauty.18.12.24.Emma.Fantasy.XXX.1080p.MP4-KTR", "title"],
    // One scene of the film, by its Performer.
    [ICON, "Mia Melano - Interracial Icon 13 720p", "title"],
    [ICON, "Interracial Icon 13 Mia Melano [Blacked] 720p", "title"],
    // A longer title that starts or ends the same, from the same Studio or not.
    [movie("Threesome Fantasies", "Pure Passion", "2020-06-12"), "Threesome Fantasies Fulfilled [Pure Passion 2020] XXX WEB-DL", "title"],
    [FANTASIES, "Erotic Threesome Fantasies [Evil Angel] (2021) HD 720p", "title"],
    // Another Studio's film of the same name.
    [movie("Big Wet Asses 20", "Brasileirinhas", "2012-04-07"), "Big.Wet.Asses.20.2012.Elegant.Angel.720p", "title"],
    [movie("Big Wet Asses 20", "Brasileirinhas", "2012-04-07"), "Big Wet Asses 20 [Elegant Angel] (2012) HD 720p", "title"],
    [movie("Lesbian Encounters", "Thagson", "2023-04-03"), "Lesbian.Encounters.XXX.iNTERNAL.XviD-iPT.Team", "no studio or title"],
    [movie("Lesbian Encounters", "Thagson", "2023-04-03"), "Lesbian.Encounters.2009.XXX.XviD-iPT.Team", "date off"],
    [movie("Nymphos", "Evil Angel", "2020-01-01"), "Nymphos.2020.XXX.720p", "no studio or title"],
    // Two Studios have a volume 5, and without the running time Play cannot tell them apart.
    [{ ...YOUNG, movie: { timed: false } }, "Young And Beautiful 5 XXX DVDRip x264-Pr0nStarS", "no studio or title"],
    // The same three after the tech tail has begun: a sequel, a scene, another Studio.
    [movie("This Ain't Star Trek", "Hustler", "2010-01-01"), "This Aint Star Trek XXX 2 [Hustler] 2010", "title"],
    [movie("Young & Beautiful", "Vixen", "2017-01-01"), "Young & Beautiful XXX [Vixen] Vol 3", "title"],
    [movie("Pirates", "Digital Playground", "2005-01-01"), "Pirates (Digital Playground) 1080p Part II", "title"],
    [PUPPIES, "Slut.Puppies.16.XXX.Mia.Melano.1080p-KTR", "title"],
    [PUPPIES, "Slut Puppies 16 [Jules Jordan] (2023) 1080p Mia Melano", "title"],
    [PUPPIES, "Slut Puppies 16 [Jules Jordan] 1080p - Mia Melano", "title"],
    [PUPPIES, "Slut Puppies 16 2023 720p [Evil Angel]", "title"],
    [movie("Slut Puppies", "Hot Teens", "2020-01-01"), "Hot Slut Puppies 2020 720p", "title"],
    [PUPPIES, "Slut Puppies 16 XXX sc03 720p", "part of a movie"],
    [PUPPIES, "Slut Puppies 16 HD 1080p s02", "part of a movie"],
    [PUPPIES, "Slut.Puppies.16.WEB-DL.SplitScenes", "part of a movie"],
    [PUPPIES, "Slut.Puppies.16.XXX.Trailer.720p", "part of a movie"],
    // The film cut into its scenes, a disc of it, many films, its photos, its extras.
    [PUPPIES, "Slut Puppies 16 [Jules Jordan] (2023) 540p Split Scenes", "part of a movie"],
    [ICON, "Interracial Icon 13  (Blacked) [2020  WEB-DL] (Split", "part of a movie"],
    [PUPPIES, "Slut.Puppies.16.XXX.DVDRip.CD1.x264", "part of a movie"],
    [PUPPIES, "Slut Puppies 16 Scene 3 [Jules Jordan]", "part of a movie"],
    [FANTASIES, "Threesome Fantasies [Lets Doe It] 2021 MegaPack", "pack"],
    [PUPPIES, "Slut.Puppies.16.XXX.IMAGESET-FuGLi", "image set"],
    [PUPPIES, "Slut Puppies 16 [Jules Jordan] BTS 720p", "extra"],
  ];
  for (const [scene, name, reason] of refused) it(`${scene.title}: ${name} (${reason})`, () => assert.equal(why(scene, name), reason));

  it("has no title to be read by when the title has no Latin letter", () => assert.equal(why(movie("人妻", "KMP", "2020-01-01"), "人妻 [KMP] 2020"), "title"));
});

describe("a movie's Play", () => {
  const stash = FakeStashDB.scene(1, T0);
  stash.title = "Interracial Icon Vol. 13";
  stash.sceneType = "Movie";
  stash.duration = 8740;

  it("reads it as a movie from ThePornDB's answer and from its item alike", () => {
    assert.deepEqual(sceneFacts(stash).movie, { timed: true });
    assert.deepEqual(factsFromItem(sceneToItem(stash)).movie, { timed: true });
    assert.deepEqual(sceneFacts({ ...stash, duration: null }).movie, { timed: false });
    assert.equal(sceneFacts({ ...stash, sceneType: undefined }).movie, undefined);
  });

  it("searches its title, then its title with the Studio, and no Pack", () => {
    assert.deepEqual(searchQueries(ICON), ["interracial icon 13", "interracial icon 13 Blacked"]);
    assert.deepEqual(packQueries(ICON), []);
    assert.equal(isPackFor(ICON, "Mia Melano MegaPack"), false);
  });

  it("takes the film's own file from a Pack read before, not a scene of it", () => {
    const file = (index: number, path: string) => ({ index, path, size: 1e9 * (index + 1) });
    const files = [file(0, "Pack/Interracial Icon 13.mkv"), file(1, "Pack/Interracial Icon 13 - Mia Melano.mp4"), file(2, "Pack/Interracial Icon 12.mkv")];
    assert.equal(matchFile(ICON, files)?.index, 0);
  });

  it("waits for the slower indexers, having one wave of searches", async () => {
    const asked: Record<string, unknown>[] = [];
    const h = new MemoryHost();
    const host = { ...h, sources: { resolve: async (q: Record<string, unknown>) => (asked.push(q), { candidates: [], indexers: [{ name: "a", status: "answered" }] }) } } as unknown as Host;
    await searchWave(host, ICON, startSearch(ICON));
    assert.deepEqual(asked.map((q) => [q.timeoutMs, q.firstResults]), [[8000, undefined], [8000, undefined]]);
  });
});
