// Another Scene of the same day, told apart where the day's Scenes are known (`namesAnother`,
// `days-scenes.ts`). Seen on live 2026-11-29: FTV Girls, three Scenes with one performer in a day.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sceneToItem } from "../src/catalogue/item.ts";
import { sceneFacts } from "../src/matching/facts.ts";
import { namesAnother, releaseMatchesScene, scenesItNames } from "../src/matching/rule-f.ts";
import { withoutTheDaysOtherScenes } from "../src/playback/days-scenes.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const NOW = Date.UTC(2026, 10, 29);
const mia = { performer: { id: "p-mia", name: "Mia Malkova", aliases: ["Jessica"], gender: "FEMALE" }, as: "Jessica" };
const day = (n: number, title: string, date = "2025-09-20") =>
  ({ ...FakeStashDB.scene(n, NOW), title, release_date: date, studio: { id: "ftv", name: "FTV Girls" }, performers: [mia] }) as unknown as ReturnType<typeof FakeStashDB.scene>;
const spreads = day(1, "Beautifully Flexible - Unique Spreads");
const please = day(2, "Beautifully Flexible - More Please");
const princess = day(3, "Beautifully Flexible - White Princess");
const name = (title: string) => `FTVGirls.25.09.20.Jessica.aka.Mia.Malkova.${title}.REMASTERED.XXX.2160p.MP4-NBQ`;

describe("a release that is another Scene's of the same day", () => {
  const facts = sceneFacts(spreads);
  const others = [please, princess].map(sceneFacts);

  it("Matches each of the day's Scenes on its own, and names the one whose title it carries", () => {
    for (const s of [spreads, please, princess]) assert.ok(releaseMatchesScene(sceneFacts(s), name("More.Please")));
    assert.equal(namesAnother(facts, others, name("More.Please")), true);
    assert.equal(namesAnother(sceneFacts(please), [spreads, princess].map(sceneFacts), name("More.Please")), false, "it is this Scene's");
  });

  it("is not another's when no other Scene of the day carries its title, or it has none of its own", () => {
    assert.equal(namesAnother(facts, others, name("Sunny.Afternoon")), false, "a title StashDB words otherwise");
    assert.equal(namesAnother(facts, others, "FTVGirls.25.09.20.Jessica.aka.Mia.Malkova.XXX.2160p.MP4-NBQ"), false);
    assert.equal(namesAnother(facts, [], name("More.Please")), false, "no other Scene that day");
    assert.equal(namesAnother({ ...facts, code: "jessica-2424" }, others, "FTVGirls.25.09.20.jessica-2424.More.Please.XXX.2160p.MP4-NBQ"), false, "the Scene's code names it");
    assert.equal(namesAnother(facts, [sceneFacts(day(4, "Beautifully Flexible - More Please", "2025-09-27"))], name("More.Please")), false, "a Scene of another day does not Match it");
  });
});

describe("titles compared on the words that tell them apart", () => {
  const facts = sceneFacts(spreads);
  const others = [please, princess].map(sceneFacts);

  it("is another's when it carries the series name the Scenes share and the other's own words", () => {
    assert.equal(namesAnother(facts, others, name("Beautifully.Flexible.More.Please")), true);
    assert.equal(namesAnother(facts, others, name("Beautifully.Flexible.Unique.Spreads")), false);
    assert.equal(namesAnother(facts, others, name("Beautifully.Flexible")), false, "the shared name alone says neither");
  });

  it("is not another's for one word in common with a longer title", () => {
    const debut = sceneFacts(day(5, "Backdoor Debut"));
    const threesome = sceneFacts(day(6, "Anal Creampie Threesome"));
    assert.equal(namesAnother(debut, [threesome], name("First.Anal")), false);
    assert.equal(namesAnother(debut, [threesome], name("Anal.Creampie")), true, "most of the other's title");
  });

  it("is not another's when it carries words of both titles", () => {
    assert.equal(namesAnother(facts, others, name("Unique.Spreads.And.More.Please")), false);
  });

  it("narrows the day's Scenes a name Matches to the one it names", () => {
    const day3 = [spreads, please, princess];
    assert.deepEqual(scenesItNames(day3, sceneFacts, name("White.Princess")).map((s) => s.id), [princess.id]);
    assert.deepEqual(scenesItNames(day3, sceneFacts, name("Sunny.Afternoon")).map((s) => s.id), day3.map((s) => s.id), "a title none of them has: all stay");
  });
});

describe("a search that found only the day's other Scenes' releases", () => {
  const db = () => Object.assign(new FakeStashDB(), { scenes: [spreads, please, princess] });
  const item = sceneToItem(spreads, false);
  const facts = sceneFacts(spreads);
  const found = [{ title: name("More.Please") }, { title: name("White.Princess") }];

  it("asks StashDB for the day's Scenes once and leaves out what they name", async () => {
    const stashdb = db();
    assert.deepEqual(await withoutTheDaysOtherScenes(new MemoryHost(), item, found, stashdb), []);
    assert.deepEqual(stashdb.scenesOnAsked, [["2025-09-20", ["p-mia"]]]);
    const mixed = [{ title: name("Unique.Spreads") }, ...found, { title: name("Sunny.Afternoon") }];
    assert.deepEqual((await withoutTheDaysOtherScenes(new MemoryHost(), item, mixed, stashdb)).map((r) => r.title), [name("Unique.Spreads"), name("Sunny.Afternoon")]);
  });

  it("does not ask when a release carries the Scene's whole title, and keeps all when StashDB fails or is not set up", async () => {
    const stashdb = db();
    const own = [{ title: name("Beautifully.Flexible.Unique.Spreads") }, { title: name("More.Please") }];
    assert.equal(await withoutTheDaysOtherScenes(new MemoryHost(), item, own, stashdb), own);
    assert.equal(stashdb.scenesOnAsked.length, 0);
    stashdb.scenesOn = async () => { throw new Error("StashDB is down"); };
    assert.equal(await withoutTheDaysOtherScenes(new MemoryHost(), item, found, stashdb), found);
    assert.equal(await withoutTheDaysOtherScenes(new MemoryHost(), item, found), found, "no API key");
  });
});
