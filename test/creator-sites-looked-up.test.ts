// Creator-site Scenes only when looked up (#83, docs/stashdb-scopes): ThePornDB's creator sites
// setting (`creatorSites`) has a third choice, "Only when looked up", the default. A creator site's
// Scene then comes in only through a Viewer's search or page, a Favourite's history or a Release
// the feed Matched; the Recent days walk and its re-walks leave it out. A creator site is told
// apart by structure: a Studio named after its platform with a colon (spaces aside), one named after
// a Performer of the Scene (rule A), and a site with no parent or network whose newest 25 Scenes
// have one Performer in 80% of them (rule B, one cached request a site, on the walk only). The
// sites and Performers are real ThePornDB ones as read on 2026-12-20 (their ids, names and who
// is in their newest Scenes). Driven as Ether drives it, through `handle`, the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { handle } from "../src/plugin.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { httpOf } from "../src/testing/memory-host.ts";
import { runBackgroundWork, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { ThePornDB, TpdbPerformer, TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { sceneFromThePornDB } from "../src/theporndb/source.ts";
import { MOST_WAITING, queueStudioReads, readNextStudio, STUDIO_READS_KEY, VERDICTS_A_KEY, VERDICTS_PREFIX } from "../src/theporndb/single-creator.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");
const DAY = 86_400_000;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const YESTERDAY = dayOf(T0 - DAY);
const DAY_BEFORE = dayOf(T0 - 2 * DAY);

const site = (n: number, name: string, parent?: TpdbSite, network = parent): TpdbSite => ({
  uuid: tpdbUuid(n, 1), id: n, parent_id: parent?.id ?? null, network_id: network?.id ?? null, name, url: null,
  ...(parent ? { parent } : {}), ...(network ? { network } : {}),
});
const performer = (n: number, name: string, aliases: string[] = []): TpdbPerformer => ({ id: tpdbUuid(n, 2), _id: n, name, disambiguation: null, aliases, extras: { gender: "Female", birthday: null } });

// A clip platform and a creator's page on it.
const manyvids = site(500, "ManyVids");
const sisisPage = site(501, "ManyVids: sisirose", manyvids);
const sisi = performer(7, "SiSi Rose", ["Sisi"]);
// A studio.
const adultPrime = site(6744, "Adult Prime");
/** A POV studio whose producer is in every Scene: B would catch it, but it has a parent. */
const hardcoreHoliday = site(38132, "Hardcore Holiday", adultPrime);
const jasonLove = performer(201, "Jason Love");
/** No parent, many Performers: a studio (its top Performer in 14 of 25). */
const reflectiveDesire = site(6117, "Reflective Desire");
const vespa = performer(202, "Vespa");
const chuck = performer(203, "Chuck Faerie");
// Rule A: named after its Performer.
const leluLove = site(119078, "Lelu Love");
const lelu = performer(117201, "Lelu Love");
const vna = site(3283, "VNA");
const vnaGirls = site(9200, "Vna Girls Network", vna, vna);
const saraJaySite = site(3166, "Sara Jay", vnaGirls, vna);
const saraJay = performer(204, "Sara Jay");
// Rule B: no parent, one Performer in 80% or more of the newest 25.
const grandeRicardo = site(110148, "Grande Ricardo");
const ricardo = performer(205, "Ricardo Grande");
const princessNikki = site(46993, "Princess Nikki Cruel");
const nikky = performer(206, "Nikky Thorne");
// The colon test with spaces aside.
const mdh = site(800, "MyDirtyHobby");
const schnuggiesPage = site(801, "My Dirty Hobby: Schnuggie91", mdh);
const schnuggie = performer(207, "Schnuggie91");
const partners = Array.from({ length: 30 }, (_, i) => performer(300 + i, `Partner ${i}`));

let next = 1;
/** A Scene on `on` dated `date` with these Performers (the first credited as `as`, when given). */
function scene(on: TpdbSite, date: string, cast: TpdbPerformer[], title = `${on.name} ${next}`, as?: string): TpdbScene {
  const n = next++;
  return {
    ...tpdbScene(n, date, T0 - 40 * DAY),
    title,
    created: `${date}T12:00:00.000000Z`,
    site: on,
    performers: cast.map((p, i) => ({ id: tpdbUuid(5000 + n * 10 + i, 3), _id: 5000 + n * 10 + i, name: i === 0 && as ? as : p.name, parent: p })),
    duration: 1500,
  };
}

/** A site's older Scenes (a month back), `lead` in `share` of 23 of them: with the two in the window, its newest 25. */
function history(on: TpdbSite, lead: TpdbPerformer, share: number, as?: string): TpdbScene[] {
  return Array.from({ length: 23 }, (_, i) => scene(on, dayOf(T0 - (30 + i) * DAY), i < share ? [lead, partners[i]!] : [partners[i]!, partners[(i + 7) % 30]!], undefined, i < share ? as : undefined));
}

function world(settings: Record<string, unknown> = {}) {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.sites = [manyvids, sisisPage, adultPrime, hardcoreHoliday, reflectiveDesire, leluLove, vna, vnaGirls, saraJaySite, grandeRicardo, princessNikki, mdh, schnuggiesPage];
  tpdb.performers = [sisi, jasonLove, vespa, chuck, lelu, saraJay, ricardo, nikky, schnuggie, ...partners];
  const w = thePornDBInstall(tpdb);
  let saved: Record<string, unknown> = { hintProviders: false, recentDays: 0, ...settings };
  (w.h as unknown as { settings: unknown }).settings = { get: () => saved };
  return { w, tpdb, set: (s: Record<string, unknown>) => void (saved = { ...saved, ...s }) };
}

type World = ReturnType<typeof world>;
const keptTitles = (w: World["w"]) => w.kept().map((i) => i.title).sort();
const build = (w: World["w"]) => handle({ method: "POST", path: "/ether/action/catalogue", body: "{}" }, w.h);
const search = async (w: World["w"], q: string) =>
  ((await stashGraphQL(w, "FindScenes", "query FindScenes($filter: FindFilterType) { findScenes(filter: $filter) { count scenes { id title } } }", { filter: { q } })).findScenes as { scenes: { id: string; title: string }[] }).scenes;
const findScene = async (w: World["w"], id: string) => {
  const found = (await stashGraphQL(w, "FindScene", "query FindScene($id: ID!) { findScene(id: $id) { id title } }", { id })).findScene as { id: string; title: string } | null;
  return found && { id: found.id, title: found.title };
};
/** ThePornDB's reads of one site's newest Scenes (rule B). */
const siteReads = (tpdb: FakeThePornDB, s: TpdbSite) =>
  tpdb.received.map((r) => new URL(r.url)).filter((u) => u.pathname === "/scenes" && u.searchParams.get("site_id") === String(s.id) && !u.searchParams.has("site_operation")).length;

describe("creator-site Scenes only when looked up", () => {
  it("is the default: a search keeps a creator site's Scene and it opens, while the Recent days walk of the same day keeps none", withClock(T0, async () => {
    const { w, tpdb } = world({ recentDays: 1 });
    const clip = scene(sisisPage, YESTERDAY, [sisi], "Sisi Custom Clip");
    const studio = scene(hardcoreHoliday, YESTERDAY, [jasonLove, partners[0]!], "Holiday Romance");
    tpdb.scenes = [clip, studio];
    await build(w);
    await runBackgroundWork(w);
    assert.deepEqual(keptTitles(w), ["Holiday Romance"], "the walk leaves the creator site's Scene out");

    const found = await search(w, "Sisi Custom");
    assert.deepEqual(found.map((s) => s.title), ["Sisi Custom Clip"], "the search finds and keeps it");
    assert.deepEqual(await findScene(w, `tpdb-${clip.id}`), { id: `tpdb-${clip.id}`, title: "Sisi Custom Clip" });
    assert.deepEqual(keptTitles(w), ["Holiday Romance", "Sisi Custom Clip"]);
  }));

  it("tells single-creator sites apart by rules A and B (parentless), reading each site once at ThePornDB's pace", withClock(T0, async () => {
    const { w, tpdb } = world({ recentDays: 2 });
    const twoDays = (date: string) => [
      scene(leluLove, date, [lelu], `Lelu ${date}`),
      scene(saraJaySite, date, [saraJay, partners[1]!], `Sara ${date}`),
      scene(schnuggiesPage, date, [schnuggie], `Schnuggie ${date}`),
      scene(grandeRicardo, date, [ricardo, partners[2]!], `Ricardo ${date}`),
      scene(princessNikki, date, [nikky, partners[3]!], `Nikki ${date}`, "Princess Nikki"),
      scene(reflectiveDesire, date, [vespa, chuck], `Reflective ${date}`),
      scene(hardcoreHoliday, date, [jasonLove, partners[4]!], `Holiday ${date}`),
    ];
    tpdb.scenes = [
      ...twoDays(YESTERDAY),
      ...twoDays(DAY_BEFORE),
      ...history(grandeRicardo, ricardo, 23),
      ...history(princessNikki, nikky, 18, "Princess Nikki"),
      ...history(reflectiveDesire, vespa, 12),
      ...history(hardcoreHoliday, jasonLove, 23),
    ];
    await build(w);
    await runBackgroundWork(w);
    assert.deepEqual(keptTitles(w), [
      `Holiday ${DAY_BEFORE}`,
      `Holiday ${YESTERDAY}`,
      // Not read yet when yesterday's page was kept: a site not yet read counts as a studio.
      `Nikki ${YESTERDAY}`,
      `Reflective ${DAY_BEFORE}`,
      `Reflective ${YESTERDAY}`,
      `Ricardo ${YESTERDAY}`,
    ]);
    // Rule A needs no request; B reads only the sites with no parent or network it has to judge.
    assert.deepEqual([leluLove, saraJaySite, schnuggiesPage, grandeRicardo, princessNikki, reflectiveDesire, hardcoreHoliday].map((s) => siteReads(tpdb, s)), [0, 0, 0, 1, 1, 1, 0]);
    assert.equal(tpdb.tooMany, 0);

    // A day on: today's walk judges by what was read, and reads no site again.
    const later = T0 + DAY;
    mock.timers.setTime(later);
    tpdb.scenes.push(scene(grandeRicardo, dayOf(later - DAY), [ricardo], "Ricardo Again"), scene(reflectiveDesire, dayOf(later - DAY), [vespa], "Reflective Again"));
    await runBackgroundWork(w);
    const kept = keptTitles(w);
    assert.ok(kept.includes("Reflective Again") && !kept.includes("Ricardo Again"), kept.join(", "));
    assert.deepEqual([grandeRicardo, princessNikki, reflectiveDesire].map((s) => siteReads(tpdb, s)), [1, 1, 1], "kept, not read again");
  }));

  it("never reads a Studio whose row names its parent by number alone", withClock(T0, async () => {
    const { w, tpdb } = world({ recentDays: 2 });
    // Hardcore Holiday as a row may come: `parent_id` and `network_id` set, the parent's own row left out.
    const bare: TpdbSite = { uuid: hardcoreHoliday.uuid, id: hardcoreHoliday.id, parent_id: adultPrime.id, network_id: adultPrime.id, name: hardcoreHoliday.name, url: null };
    tpdb.scenes = [scene(bare, YESTERDAY, [jasonLove], "Holiday One"), scene(bare, DAY_BEFORE, [jasonLove], "Holiday Two"), ...history(bare, jasonLove, 23)];
    await build(w);
    await runBackgroundWork(w);
    assert.deepEqual(keptTitles(w), ["Holiday One", "Holiday Two"]);
    assert.equal(siteReads(tpdb, bare), 0);
  }));

  it("goes on walking when ThePornDB cannot answer for one Studio, which is read again when the walk meets it next", withClock(T0, async () => {
    const { w, tpdb } = world({ recentDays: 2 });
    tpdb.scenes = [YESTERDAY, DAY_BEFORE].flatMap((d) => [scene(grandeRicardo, d, [ricardo], `Ricardo ${d}`), scene(reflectiveDesire, d, [vespa, chuck], `Reflective ${d}`)]);
    // Grande Ricardo's newest Scenes answer with a page ThePornDB's client cannot read, every time.
    let tries = 0;
    (w.h as unknown as { http: unknown }).http = httpOf((request) => {
      if (request.url.includes(`site_id=${grandeRicardo.id}&`)) {
        tries++;
        return { status: 200, headers: {}, body: "<html>oops</html>" };
      }
      if (request.url.startsWith("https://api.theporndb.net/")) return tpdb.fetch(request);
      return { status: 404, headers: {}, body: "" };
    });
    await build(w);
    await runBackgroundWork(w);
    assert.deepEqual(keptTitles(w), [`Reflective ${DAY_BEFORE}`, `Reflective ${YESTERDAY}`, `Ricardo ${DAY_BEFORE}`, `Ricardo ${YESTERDAY}`], "both days walked; no verdict, so a studio");
    assert.equal(tries, 1, "given up after the failure");
    // The next day's walk: queued again by the last page, it is tried again.
    mock.timers.setTime(T0 + DAY);
    tpdb.scenes.push(scene(grandeRicardo, dayOf(T0), [ricardo], "Ricardo Again"));
    await runBackgroundWork(w);
    assert.equal(tries, 2);
    assert.ok(keptTitles(w).includes("Ricardo Again"));
  }));

  it("keeps a Favourite Performer's creator-site Scenes through the Favourite's history", withClock(T0, async () => {
    const { w, tpdb } = world();
    tpdb.scenes = [scene(sisisPage, "2026-10-01", [sisi], "Sisi Older Clip"), scene(sisisPage, "2026-11-01", [sisi], "Sisi Newer Clip")];
    await stashGraphQL(w, "UpdatePerformerFavorite", "mutation UpdatePerformerFavorite($id: ID!, $favorite: Boolean!) { performerUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id: `tpdb-${sisi.id}`, favorite: true });
    await runBackgroundWork(w);
    assert.deepEqual(keptTitles(w), ["Sisi Newer Clip", "Sisi Older Clip"]);
  }));

  it("leaves Off and On as they were, a saved true or false reading as On or Off", withClock(T0, async () => {
    for (const off of [false, "false"]) {
      const { w, tpdb } = world({ creatorSites: off });
      tpdb.scenes = [scene(sisisPage, YESTERDAY, [sisi], "Sisi Custom Clip"), scene(leluLove, YESTERDAY, [lelu], "Lelu Custom Clip")];
      assert.deepEqual(await search(w, "Custom Clip"), [], `${JSON.stringify(off)}: a search keeps no creator site's Scene`);
    }
    for (const on of [true, "true"]) {
      const { w, tpdb } = world({ creatorSites: on, recentDays: 1 });
      tpdb.scenes = [scene(sisisPage, YESTERDAY, [sisi], "Sisi Custom Clip"), scene(leluLove, YESTERDAY, [lelu], "Lelu Custom Clip"), scene(grandeRicardo, YESTERDAY, [ricardo], "Ricardo Clip"), ...history(grandeRicardo, ricardo, 23)];
      // A Studio left waiting from before the switch.
      await w.h.kv.put(STUDIO_READS_KEY, JSON.stringify([[`tpdb-${reflectiveDesire.uuid}`, reflectiveDesire.id]]));
      await build(w);
      await runBackgroundWork(w);
      assert.deepEqual(keptTitles(w), ["Lelu Custom Clip", "Ricardo Clip", "Sisi Custom Clip"], `${JSON.stringify(on)}: the walk keeps them`);
      assert.deepEqual([siteReads(tpdb, grandeRicardo), siteReads(tpdb, reflectiveDesire)], [0, 0], "no Studio is read while every creator site is kept");
      assert.equal(await w.h.kv.get(STUDIO_READS_KEY), null, "and none is left waiting");
    }
  }));

  it("keeps rule B's verdicts and the sites waiting within their bounds in storage", withClock(T0, async () => {
    const { w } = world();
    // 150 parentless sites the walk kept unread: at most 100 wait.
    const sites = Array.from({ length: 150 }, (_, i) => site(20_000 + i, `Small Studio ${i}`));
    const rows = sites.map((on) => scene(on, YESTERDAY, [partners[0]!]));
    await queueStudioReads(w.h, rows.map(sceneFromThePornDB), sites, T0);
    assert.equal((JSON.parse((await w.h.kv.get(STUDIO_READS_KEY))!) as unknown[]).length, MOST_WAITING);

    // A verdicts key full: reading one more site of it drops the oldest read.
    const answers: Pick<ThePornDB, "get"> = { get: async <T>() => ({ data: [] }) as T };
    const read = (await readNextStudio(w.h, answers as ThePornDB, T0, () => false))!;
    const key = (await w.h.kv.list(VERDICTS_PREFIX))[0]!;
    const full = Object.fromEntries(Array.from({ length: VERDICTS_A_KEY }, (_, i) => [`tpdb-old-${i}`, { c: false, d: dayOf(T0 - (200 - i) * DAY), n: 25 }]));
    await w.h.kv.put(key, JSON.stringify({ ...full, ...JSON.parse((await w.h.kv.get(key))!) }));
    // The next sites waiting, until one falls in that key.
    let another: string | null;
    while ((another = await readNextStudio(w.h, answers as ThePornDB, T0, () => false)) !== null && !JSON.parse((await w.h.kv.get(key))!)[another]);
    const held = JSON.parse((await w.h.kv.get(key))!) as Record<string, unknown>;
    assert.equal(Object.keys(held).length, VERDICTS_A_KEY);
    assert.ok(held[read] && another && held[another] && !held["tpdb-old-0"], "the newest kept, the oldest dropped");
  }));
});
