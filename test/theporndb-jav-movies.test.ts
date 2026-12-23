// JAV titles and movies from ThePornDB (#12): two switches on the ThePornDB tab, off by default. Off,
// nothing from ThePornDB's `/jav` and `/movies` is kept, even what a Viewer searches for. On, they
// come into the same Scenes through the same rules (on demand, Favourites): a
// JAV title's label is its Studio and its product code the Scene's code, by which the feed Matches
// a Release; a movie is one long Scene. Driven through `handle`, ThePornDB's fake over the host's HTTP.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { installSources } from "../src/catalogue/sources.ts";
import type { Candidate } from "../src/playback/search.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { runBackgroundWork, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbScene, TpdbSite } from "../src/theporndb/client.ts";

const T0 = Date.parse("2026-12-18T10:00:00Z");

const site = (n: number, name: string, network?: TpdbSite): TpdbSite => ({
  uuid: tpdbUuid(n, 1), id: n, parent_id: network?.id ?? null, network_id: network?.id ?? null, name, url: null,
  ...(network ? { network, parent: network } : {}),
});
const r18 = site(9482, "R18");
const kmp = site(9506, "KMPVR-Color-", r18);
const bellesa = site(3572, "Bellesa Films");
const hana = { id: tpdbUuid(9, 2), _id: 9, name: "Hana Mori", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };

function entry(n: number, type: string, title: string, on: TpdbSite, date: string, externalId: string | null): TpdbScene {
  return {
    ...tpdbScene(n, date, T0 - 86_400_000),
    type, title, external_id: externalId, site: on, created: `${date}T05:36:30.000000Z`,
    performers: [{ id: tpdbUuid(100 + n, 3), _id: 100 + n, name: "Hana Mori", parent: hana }],
    duration: type === "Movie" ? 8890 : 4920,
  };
}

/** As ThePornDB lists them (2026-12-18): the code in the title and, lower case, in `external_id`; `sku` null. */
const javTitle = entry(1, "JAV", "SAVR-01242: Adult Breast Sucking In Class", kmp, "2026-12-16", "savr-01242");
const movie = entry(2, "Movie", "Perfect Chemistry 3", bellesa, "2026-12-15", "3193360");
const plain = entry(3, "Scene", "Chemistry Class", bellesa, "2026-12-14", "chemistry-class");

/** A ThePornDB-only install with these settings and the indexers' recent releases. */
function install(settings: Record<string, unknown> = {}) {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.scenes = [plain];
  tpdb.jav = [javTitle];
  tpdb.movies = [movie];
  tpdb.sites = [r18, kmp, bellesa];
  tpdb.performers = [hana];
  const w = thePornDBInstall(tpdb);
  const indexed: Candidate[] = [];
  (w.h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, theporndbRecentDays: 0, ...settings }) };
  (w.h as unknown as { sources: unknown }).sources = { resolve: (q: { kind: string }) => ({ candidates: q.kind === "indexer_search" ? indexed : [] }) };
  return { ...w, indexed };
}
type Install = ReturnType<typeof install>;

const SCENE_FIELDS = "id title code date studio { id name }";
type Shown = { id: string; title: string; code: string | null; date: string; studio: { id: string; name: string } | null };

async function findScenes(w: Install, filter: Record<string, unknown>, sceneFilter: Record<string, unknown> = {}) {
  const data = await stashGraphQL(w, "FindScenes", `query FindScenes($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { count scenes { ${SCENE_FIELDS} } } }`, { filter, scene_filter: sceneFilter });
  return data.findScenes as { count: number; scenes: Shown[] };
}

async function favourite(w: Install, id: string) {
  await stashGraphQL(w, "UpdateStudioFavorite", "mutation UpdateStudioFavorite($id: ID!, $favorite: Boolean!) { studioUpdate(input: { id: $id, favorite: $favorite }) { id favorite } }", { id, favorite: true });
}

const keptTitles = (w: Install) => w.kept().map((i) => i.title).sort();
const asked = (w: Install, path: string) => w.tpdb.received.filter((r) => new URL(r.url).pathname.startsWith(path)).length;

describe("JAV titles and movies from ThePornDB", () => {
  it("keeps none while their switches are off, even what a Viewer searches for", withClock(T0, async () => {
    const w = install();
    await findScenes(w, { q: "Chemistry" });
    await findScenes(w, { q: "SAVR-01242" });
    await runBackgroundWork(w);
    assert.deepEqual(keptTitles(w), ["Chemistry Class"]);
    assert.equal(asked(w, "/jav") + asked(w, "/movies"), 0, "ThePornDB's JAV and movies are not asked for");
  }));

  it("keeps a JAV title with its label as the Studio and its product code as the code, and a movie as one Scene", withClock(T0, async () => {
    const w = install({ jav: true, movies: true });
    await findScenes(w, { q: "Chemistry" });
    await findScenes(w, { q: "SAVR-01242" });
    await runBackgroundWork(w);
    assert.deepEqual(keptTitles(w), ["Chemistry Class", "Perfect Chemistry 3", "SAVR-01242: Adult Breast Sucking In Class"]);

    const jav = (await findScenes(w, { q: "SAVR" })).scenes;
    assert.deepEqual(jav.map((s) => ({ code: s.code, studio: s.studio?.name })), [{ code: "SAVR-1242", studio: "KMPVR-Color-" }]);
    const film = (await findScenes(w, { q: "Perfect Chemistry" })).scenes;
    assert.deepEqual(film.map((s) => ({ code: s.code, studio: s.studio?.name })), [{ code: null, studio: "Bellesa Films" }], "a movie's catalogue number is not a code");

    // The Owner's Rules tell them apart by the Scene type.
    const typeOf = (title: string) => w.kept().find((i) => i.title === title)?.fields?.sceneType;
    assert.deepEqual([typeOf("Chemistry Class"), typeOf(javTitle.title), typeOf(movie.title)], [undefined, "JAV", "Movie"]);
  }));

  it("keeps no JAV title or movie while off, even one ThePornDB answers among its Scenes", withClock(T0, async () => {
    const w = install();
    w.tpdb.scenes.push(javTitle, movie);
    await findScenes(w, {}, { studios: { value: [`tpdb-${kmp.uuid}`, `tpdb-${bellesa.uuid}`], modifier: "INCLUDES" } });
    await runBackgroundWork(w);
    assert.deepEqual(keptTitles(w), ["Chemistry Class"]);
  }));

  it("reads a JAV title ThePornDB lists among its movies as a JAV title: kept only with both switched on", withClock(T0, async () => {
    // As `/movies?q=SSIS` answered on 2026-12-23: typed `Movie`, the code in the title and `external_id`.
    const listed = entry(20, "Movie", "Ssis-196 - Chemistry After Work", kmp, "2026-12-13", "ssis-196");
    const padded = entry(21, "Movie", "SAVR-01300: Chemistry At Night", kmp, "2026-12-13", "savr1300");
    // Movies: a shop's number, a title with no code, and a code that is not the title's.
    const films = [
      entry(22, "Movie", "Japanese Chemistry", kmp, "2026-12-12", "dvd57059"),
      entry(23, "Movie", "Top-100 Chemistry Moments", kmp, "2026-12-12", "3193361"),
      entry(24, "Movie", "SSIS-197 Chemistry", kmp, "2026-12-12", "ssis-198"),
      entry(25, "Movie", "SSIS-199 Chemistry", kmp, "2026-12-12", null),
    ];
    const filmTitles = [movie.title, ...films.map((f) => f.title)];
    const run = async (settings: Record<string, unknown>) => {
      const w = install(settings);
      w.tpdb.movies.push(listed, padded, ...films);
      await findScenes(w, { q: "Chemistry" });
      await runBackgroundWork(w);
      return w;
    };
    assert.deepEqual(keptTitles(await run({ movies: true })), [plain.title, ...filmTitles].sort(), "not kept while JAV is off");
    const javOnly = await run({ jav: true });
    assert.deepEqual(keptTitles(javOnly), [plain.title], "movies off: ThePornDB's movies are not read");
    assert.equal(asked(javOnly, "/movies"), 0);

    const w = await run({ jav: true, movies: true });
    assert.deepEqual(keptTitles(w), [plain.title, ...filmTitles, listed.title, padded.title].sort());
    const typeOf = (title: string) => w.kept().find((i) => i.title === title)?.fields?.sceneType;
    assert.deepEqual([typeOf(listed.title), typeOf(padded.title), ...filmTitles.map(typeOf)], ["JAV", "JAV", ...filmTitles.map(() => "Movie")]);
    const shown = (await findScenes(w, { q: "Chemistry" })).scenes;
    const codeOf = (title: string) => shown.find((s) => s.title === title)?.code;
    assert.deepEqual([codeOf(listed.title), codeOf(padded.title), ...filmTitles.map(codeOf)], ["SSIS-196", "SAVR-1300", ...filmTitles.map(() => null)]);

    // Its changes and its record are read from /movies, the only list that answers its id.
    const stamp = new Date(Date.now() + 30 * 60_000).toISOString();
    w.tpdb.movies = w.tpdb.movies.map((m) => (m.id === listed.id ? { ...m, title: "Ssis-196 - Renamed", last_updated: stamp } : m));
    mock.timers.setTime(Date.now() + 2 * 3_600_000);
    await runBackgroundWork(w);
    assert.ok(keptTitles(w).includes("Ssis-196 - Renamed"));
    const sources = await installSources(w.h, { stashdb: null });
    assert.equal((await sources.scene(`tpdb-${listed.id}`))?.title, "Ssis-196 - Renamed");
    assert.equal(asked(w, `/jav/${listed.id}`) + asked(w, `/scenes/${listed.id}`), 0);
  }));

  it("keeps only the kinds switched on", withClock(T0, async () => {
    const w = install({ movies: true });
    await findScenes(w, { q: "Chemistry" });
    await findScenes(w, { q: "SAVR-01242" });
    await runBackgroundWork(w);
    assert.deepEqual(keptTitles(w), ["Chemistry Class", "Perfect Chemistry 3"]);
    assert.equal(asked(w, "/jav"), 0);
  }));

  it("brings a Favourite Studio's JAV titles and movies with its Scenes, and walks them when switched on later", withClock(T0, async () => {
    const settings: Record<string, unknown> = {};
    const w = install(settings);
    const more = entry(4, "Movie", "Perfect Chemistry 2", bellesa, "2026-10-01", "3100000");
    w.tpdb.movies.push(more);
    await favourite(w, `tpdb-${bellesa.uuid}`);
    await runBackgroundWork(w);
    assert.deepEqual(keptTitles(w), ["Chemistry Class"]);

    settings.movies = true;
    await runBackgroundWork(w);
    assert.deepEqual(keptTitles(w), ["Chemistry Class", "Perfect Chemistry 2", "Perfect Chemistry 3"]);

    // The hourly sync brings its new movie, as its new Scenes.
    w.tpdb.movies.push(entry(5, "Movie", "Perfect Chemistry 4", bellesa, "2026-12-18", "3200000"));
    mock.timers.setTime(Date.now() + 2 * 3_600_000);
    await runBackgroundWork(w);
    assert.ok(keptTitles(w).includes("Perfect Chemistry 4"));
    assert.equal(asked(w, "/jav"), 0);
    assert.equal(w.tpdb.tooMany, 0);
  }));

  it("Matches a Release to a JAV title by its product code, as releases write it", withClock(T0, async () => {
    const release = (title: string, k: number): Candidate => ({ title, infoHash: k.toString(16).padStart(40, "0"), seeders: 10, indexer: "x", cached: true });
    const off = install();
    off.indexed.push(release("SAVR-1242 Adult Breast Sucking 1080p", 1));
    await runBackgroundWork(off);
    assert.deepEqual(keptTitles(off), []);
    assert.equal(asked(off, "/jav"), 0, "not looked up while JAV is off");

    const w = install({ jav: true });
    // ThePornDB's `q` is fuzzy (measured 2026-12-19: `SAVR-1242` answers 29 rows, mostly the label's
    // other titles): a wrong title answers first, and is refused.
    w.tpdb.jav.unshift(entry(6, "JAV", "SAVR-12420: Another Title Of The Label", kmp, "2026-12-17", "savr-12420"));
    w.indexed.push(release("SAVR-1242 Adult Breast Sucking 1080p", 1), release("[FHD] ABCD-777 Somebody Else", 2));
    await runBackgroundWork(w);
    assert.deepEqual(keptTitles(w), [javTitle.title]);
    assert.equal(w.kept()[0]!.fields?.availability, "yes", "its Release is stored: it plays now");
  }));

  it("Matches a Release to a JAV title listed among the movies, asked for only when /jav has none", withClock(T0, async () => {
    const listed = entry(20, "Movie", "Ssis-196 - After Work", kmp, "2026-12-13", "ssis-196");
    const release = (title: string, k: number): Candidate => ({ title, infoHash: k.toString(16).padStart(40, "0"), seeders: 10, indexer: "x", cached: true });
    const run = async (settings: Record<string, unknown>, title: string) => {
      const w = install(settings);
      // A movie the search answers too, whose own code is not the release's.
      w.tpdb.movies.unshift(entry(24, "Movie", "SSIS-196 Remembered", kmp, "2026-12-12", "ssis-198"));
      w.tpdb.movies.push(listed);
      w.indexed.push(release(title, 1));
      await runBackgroundWork(w);
      return w;
    };
    const w = await run({ jav: true, movies: true }, "SSIS-196 1080p");
    assert.deepEqual(keptTitles(w), [listed.title]);
    assert.equal(w.kept()[0]!.fields?.availability, "yes");
    const paths = w.tpdb.received.map((r) => new URL(r.url)).filter((u) => u.searchParams.has("q")).map((u) => `${u.pathname} ${u.searchParams.get("q")}`);
    assert.deepEqual(paths, ["/jav SSIS-196", "/jav SSIS-00196", "/movies SSIS-196"], "each asked once");
    assert.deepEqual(keptTitles(await run({ jav: true, movies: true }, "SSIS-197 1080p")), []);
    const javOnly = await run({ jav: true }, "SSIS-196 1080p");
    assert.deepEqual([keptTitles(javOnly), asked(javOnly, "/movies")], [[], 0]);
    const found = await run({ jav: true, movies: true }, "SAVR-1242 1080p");
    assert.deepEqual([keptTitles(found), asked(found, "/movies")], [[javTitle.title], 0]);
  }));

  it("takes a JAV title only when its product code is the release's, whatever else the release names", withClock(T0, async () => {
    const yua = { id: tpdbUuid(10, 2), _id: 10, name: "Yua Mikami", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };
    const hot = { ...entry(7, "JAV", "SAVR-00242: Hot Spring Night", kmp, "2025-01-10", "savr-00242"), performers: [{ id: tpdbUuid(107, 3), _id: 107, name: "Yua Mikami", parent: yua }] };
    const release = (title: string, k: number): Candidate => ({ title, infoHash: k.toString(16).padStart(40, "0"), seeders: 10, indexer: "x", cached: true });
    // Each refused; `codeRead`: whether the name is read as starting with a code at all.
    const nearMisses: [string, boolean][] = [
      ["SAVR-999 Yua Mikami Hot Spring Night 1080p", true], // another code; Performer, title and Studio fit
      ["SAV-242 Yua Mikami Hot Spring Night", true], // another label
      ["SAVR-2420 Yua Mikami Hot Spring Night", true], // another number
      ["Hot Spring Night Yua Mikami 1080p SAVR-242", false], // a code in the tail only
      ["Tushy-2025.01.10 Yua Mikami Hot Spring Night", false], // a Studio and a date
      ["SAVR-2025 01 10 Yua Mikami Hot Spring Night", false], // a year, then a date
    ];
    for (const [k, [title, codeRead]] of nearMisses.entries()) {
      const w = install({ jav: true });
      w.tpdb.jav.push(hot);
      w.indexed.push(release(title, k + 1));
      await runBackgroundWork(w);
      assert.deepEqual(keptTitles(w), [], title);
      assert.equal(asked(w, "/jav") > 0, codeRead, title);
    }

    // The same code written otherwise is the same code.
    for (const [k, title] of ["SAVR-0242 Yua Mikami 1080p", "SAVR-242 1080p", "[FHD] SAVR-00242"].entries()) {
      const w = install({ jav: true });
      w.tpdb.jav.push(hot);
      w.indexed.push(release(title, k + 1));
      await runBackgroundWork(w);
      assert.deepEqual(keptTitles(w), [hot.title], title);
    }
  }));

  it("leaves out a movie dated far ahead, as ThePornDB dates some (3024-01-03)", withClock(T0, async () => {
    const w = install({ movies: true });
    w.tpdb.movies.push(entry(8, "Movie", "Chemistry Of The Future", bellesa, "3024-01-03", "9999999"));
    await findScenes(w, { q: "Chemistry" });
    await runBackgroundWork(w);
    assert.deepEqual(keptTitles(w), ["Chemistry Class", "Perfect Chemistry 3"]);
  }));

  it("keeps a held JAV title and movie current through ThePornDB's own changes and ids, never asking /scenes for them", withClock(T0, async () => {
    const w = install({ jav: true, movies: true });
    await findScenes(w, { q: "Chemistry" });
    await findScenes(w, { q: "SAVR-01242" });
    await runBackgroundWork(w);
    const stamp = new Date(Date.now() + 30 * 60_000).toISOString();
    w.tpdb.jav = w.tpdb.jav.map((t) => (t.id === javTitle.id ? { ...t, title: "SAVR-01242: Renamed On ThePornDB", last_updated: stamp } : t));
    w.tpdb.movies = w.tpdb.movies.map((m) => (m.id === movie.id ? { ...m, title: "Perfect Chemistry 3 (Director's Cut)", last_updated: stamp } : m));
    mock.timers.setTime(Date.now() + 2 * 3_600_000);
    await runBackgroundWork(w);
    assert.deepEqual(keptTitles(w), ["Chemistry Class", "Perfect Chemistry 3 (Director's Cut)", "SAVR-01242: Renamed On ThePornDB"]);
    assert.ok(asked(w, "/changes/jav") > 0 && asked(w, "/changes/movies") > 0, "read through /changes/jav and /changes/movies");
    assert.equal(asked(w, `/scenes/${javTitle.id}`) + asked(w, `/scenes/${movie.id}`), 0, "ThePornDB answers 404 there");

    // Read by its id from its own list (as Local files read a Scene).
    const sources = await installSources(w.h, { stashdb: null });
    assert.equal((await sources.scene(`tpdb-${javTitle.id}`))?.title, "SAVR-01242: Renamed On ThePornDB");
    mock.timers.setTime(Date.now() + 10_000);
    assert.equal((await sources.scene(`tpdb-${movie.id}`))?.title, "Perfect Chemistry 3 (Director's Cut)");
    assert.equal(asked(w, `/scenes/${javTitle.id}`) + asked(w, `/scenes/${movie.id}`), 0);
  }));

  it("brings the JAV titles and movies of the days of new releases, when switched on", withClock(T0, async () => {
    const off = install({ theporndbRecentDays: 3 });
    await runBackgroundWork(off);
    assert.deepEqual(keptTitles(off), []);
    assert.equal(asked(off, "/jav") + asked(off, "/movies"), 0);

    const w = install({ theporndbRecentDays: 3, jav: true, movies: true });
    await runBackgroundWork(w);
    assert.deepEqual(keptTitles(w), ["Perfect Chemistry 3", javTitle.title], "dated within the last 3 days; the Scene of 4 days ago is not");
  }));
});
