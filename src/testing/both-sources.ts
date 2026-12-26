// Both sources beside each other, each with a Scene of the other's, over an Ether whose every host call takes
// what it does on a real one (`REAL_COSTS`), on the mocked clock: what a Viewer waits, and what a list shows as
// it is scrolled. The worlds below are shaped as the sources were measured (2026-12-25, #208): a Studio
// with busier sub-Studios, a Tag ThePornDB has forty Scenes a day of, a search either source goes on finding for.

import { mock } from "node:test";

import { KIND } from "../catalogue/kind.ts";
import type { HostFetchRequest } from "../host.ts";
import type { StashScene } from "../stashdb/client.ts";
import { API_KEY_SECRET } from "../stashdb/key.ts";
import type { TpdbPerformer, TpdbScene, TpdbSite } from "../theporndb/client.ts";
import { THEPORNDB_KEY_SECRET } from "../theporndb/key.ts";
import { etherBrowse } from "./ether-browse.ts";
import { FakeStashDB, stashdbFetch } from "./fake-stashdb.ts";
import { FakeThePornDB, tpdbScene, tpdbUuid } from "./fake-theporndb.ts";
import { httpOf, MemoryHost } from "./memory-host.ts";
import { REAL_COSTS } from "./real-costs.ts";

/** The worlds' today. */
export const T0 = Date.parse("2026-12-18T10:00:00Z");
export const n = (i: number) => String(i).padStart(2, "0");
export const later = (ms: number) => mock.timers.setTime(Date.now() + ms);

/** One Scene on both sources, as ThePornDB has it, and as StashDB would. */
export interface Both {
  tpdb: TpdbScene;
  stash: StashScene;
}

/** Scene `i` of the search `word`: of Studio `studio` that day, with a Performer of its own who has a birthday. */
export function both(word: string, i: number, studio: number, date: string): Both {
  // Without the word, which would list the Studio's Scene from long ago as well.
  const name = `Person ${n(i)}`;
  const who: TpdbPerformer = { id: tpdbUuid(4000 + i, 2), _id: 4000 + i, name, disambiguation: null, aliases: [], extras: { gender: "Female", birthday: "1995-01-02" } };
  const site: TpdbSite = { uuid: tpdbUuid(900 + studio, 1), id: 900 + studio, parent_id: null, network_id: null, name: `Plot ${n(studio)}`, url: `https://plot${n(studio)}.com` };
  return {
    tpdb: { ...tpdbScene(i, date), title: `${word} ${n(i)}`, site, performers: [{ id: tpdbUuid(5000 + i, 3), _id: 5000 + i, name, parent: who }], duration: 1800 },
    stash: {
      ...FakeStashDB.scene(i, T0), title: `${word} ${n(i)}`, release_date: date, duration: 1800, tags: [],
      studio: { id: `6a0c2b1e-0000-4000-8000-0000000001${n(studio)}`, name: `Plot ${n(studio)}`, parent: null },
      performers: [{ as: null, performer: { id: `6a0c2b1e-0000-4000-8000-0000000002${n(i)}`, name, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null, aliases: [] } }],
    },
  };
}

/**
 * Both keys and nothing kept yet, StashDB's Scope the Recent days alone, so a search asks StashDB
 * first. ThePornDB has every one of `scenes`; StashDB every fifth, whose title its own search does
 * not find, and `more` besides.
 */
export function bothSources(scenes: Both[], more: StashScene[] = []) {
  const tpdb = new FakeThePornDB(() => Date.now());
  tpdb.scenes = scenes.map((s) => s.tpdb);
  tpdb.sites = [...new Map(scenes.map((s) => [s.tpdb.site!.uuid, s.tpdb.site!])).values()];
  const db = new FakeStashDB();
  db.scenes = [...scenes.filter((_, i) => i % 5 === 0).map((s) => s.stash), ...more];
  // Every Studio is on StashDB, by a Scene from long ago where it holds none asked about.
  for (const s of scenes) if (!db.scenes.some((x) => x.studio!.id === s.stash.studio!.id)) db.scenes.push({ ...s.stash, id: s.stash.id.replace(/^.{8}/, "ffffffff"), title: "Shed", release_date: "2020-01-01" });
  db.details.studio = (s) => ({ urls: [{ url: `https://${s.name.toLowerCase().replace(" ", "")}.com/` }] });
  const h = new MemoryHost({ sources: {} });
  h.secrets.set(THEPORNDB_KEY_SECRET, FakeThePornDB.TOKEN);
  h.secrets.set(API_KEY_SECRET, "key");
  (h as unknown as { settings: unknown }).settings = { get: () => ({ hintProviders: false, stashdbScope: "recent", recentDays: 0, theporndbRecentDays: 0 }) };
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  const wire = stashdbFetch(db);
  const w = {
    h, tpdb, db,
    /** How long a round of StashDB's takes, and whether it refuses them. */
    stashdbMs: REAL_COSTS.roundMs,
    /** How long StashDB's own search takes, when longer; and Ether to write one Scene. */
    searchMs: REAL_COSTS.lightSearchMs,
    writeMs: REAL_COSTS.writeMs,
    down: false,
    /** The status it refuses with. */
    refusal: 503,
    /** How long ThePornDB takes to answer. */
    theporndbMs: REAL_COSTS.thePornDbMs,
    /** A query of StashDB's that never answers, by name. */
    hangs: "",
    /** A query that asks about many never answers: more variables than these, by its name. */
    hangsOver: {} as Record<string, number>,
    /** StashDB's requests by the query's name, and ThePornDB's. */
    asked: {} as Record<string, number>,
    /** The Studios' days asked of StashDB so far. */
    daysAsked: [] as string[],
    /** The Scenes written, in order. */
    written: [] as string[],
  };
  const ofStashDB = (r: HostFetchRequest) => !r.url.startsWith("https://api.theporndb.net/");
  /** A round's requests, answered once its time has passed; one whose own time ends first fails then. */
  const round = (rs: HostFetchRequest[]) => {
    const hangs = (r: HostFetchRequest) => (w.hangs !== "" && r.body?.includes(`query ${w.hangs}(`)) || Object.entries(w.hangsOver).some(([query, most]) => r.body?.includes(`query ${query}(`) && Object.keys((JSON.parse(r.body) as { variables: object }).variables).length > most);
    const takes = (r: HostFetchRequest) => (hangs(r) ? 60_000 : ofStashDB(r) ? Math.max(w.stashdbMs, r.body?.includes("query SearchedScenes(") ? w.searchMs : 0) : w.theporndbMs);
    const given = (r: HostFetchRequest) => r.timeoutMs ?? 30_000;
    mock.timers.setTime(Date.now() + Math.max(...rs.map((r) => Math.min(takes(r), given(r)))));
    return new Set(rs.filter((r) => takes(r) > given(r)));
  };
  const answer = (late: Set<HostFetchRequest>) => async (r: HostFetchRequest) => {
    const what = ofStashDB(r) ? (/^query (\w+)/.exec((JSON.parse(r.body!) as { query: string }).query)?.[1] ?? "?") : "ThePornDB";
    w.asked[what] = (w.asked[what] ?? 0) + 1;
    if (what === "StudioScenesOn" && !late.has(r)) for (const input of Object.values((JSON.parse(r.body!) as { variables: Record<string, { date: { value: string }; studios: { value: string[] } }> }).variables)) w.daysAsked.push(`${input.studios.value[0]} ${input.date.value}`);
    if (late.has(r)) throw new Error("context deadline exceeded");
    if (!ofStashDB(r)) return tpdb.fetch(r);
    return w.down ? { status: w.refusal, headers: {}, body: "" } : wire(r);
  };
  (h as unknown as { http: unknown }).http = {
    fetch: (r: HostFetchRequest) => answer(round([r]))(r),
    fetchMany: async (rs: HostFetchRequest[]) => {
      const out = [];
      for (let i = 0; i < rs.length; i += 6) out.push(...(await httpOf(answer(round(rs.slice(i, i + 6)))).fetchMany(rs.slice(i, i + 6))));
      return out;
    },
  };
  const upsert = h.kinds.upsert.bind(h.kinds);
  (h.kinds as { upsert: typeof upsert }).upsert = (kind, items) => {
    if (kind === KIND) {
      later(items.length * w.writeMs);
      w.written.push(...items.map((i) => i.id));
    }
    return upsert(kind, items);
  };
  return w;
}
export type World = ReturnType<typeof bothSources>;

/** A Scene as each source has it: which holds it is the world's. */
export interface Listed {
  title: string;
  /** StashDB's title, when it is another. */
  stashTitle?: string;
  date: string;
  on: "stashdb" | "theporndb" | "both";
  studio: number;
  /** The Studio's parent, on either source. */
  parent?: number;
  tagged?: boolean;
}

/** The Tag of a world's `tagged` Scenes. */
export const ROOFTOP = { id: "8c0c2b1e-0000-4000-8000-000000000071", name: "Rooftop" };
export const studioId = (i: number) => `6a0c2b1e-0000-4000-8000-0000000${String(100 + i).padStart(5, "0")}`;
const siteOf = (i: number, parent?: number): TpdbSite => ({ uuid: tpdbUuid(900 + i, 1), id: 900 + i, parent_id: parent === undefined ? null : 900 + parent, network_id: null, name: `Plot ${n(i)}`, url: `https://plot${n(i)}.com` });

/** Both sources with these Scenes, those of one day each with another Performer: two of a Studio, day and Performer Match. */
export function listedOn(scenes: Listed[]): World {
  const w = bothSources([]);
  const id = (i: number) => String(i).padStart(12, "0");
  scenes.forEach((s, i) => {
    const { tpdb, stash } = both("x", s.on === "stashdb" ? 60 + (i % 30) : i % 60, s.studio, s.date);
    if (s.on !== "theporndb") {
      const parent = s.parent === undefined ? null : { id: studioId(s.parent), name: `Plot ${n(s.parent)}` };
      w.db.scenes.push({ ...stash, id: `7b0c2b1e-0000-4000-8000-${id(i)}`, title: s.stashTitle ?? s.title, studio: { ...stash.studio!, parent }, tags: s.tagged ? [ROOFTOP] : [] } as StashScene);
    }
    if (s.on !== "stashdb") {
      const parent = s.parent === undefined ? undefined : siteOf(s.parent);
      w.tpdb.scenes.push({ ...tpdb, id: `7c0c2b1e-0000-4000-8000-${id(i)}`, _id: 100_000 + i, title: s.title, site: { ...siteOf(s.studio, s.parent), ...(parent ? { parent } : {}) }, tags: s.tagged ? [{ id: 71, uuid: tpdbUuid(71, 4), name: ROOFTOP.name }] : [] } as TpdbScene);
    }
  });
  w.db.details.studio = (s) => ({ urls: [{ url: `https://${s.name.toLowerCase().replace(" ", "")}.com/` }] });
  w.db.extraTags = [ROOFTOP.name];
  w.tpdb.tags = [{ id: 71, uuid: tpdbUuid(71, 4), name: ROOFTOP.name }];
  w.tpdb.sites = [...new Map(w.tpdb.scenes.map((s) => [s.site!.uuid, s.site!])).values()];
  return w;
}

/** The day `i` before the worlds' newest. */
export const before = (i: number) => new Date(Date.UTC(2026, 11, 17) - i * 86_400_000).toISOString().slice(0, 10);

/** Studio 1 with 30 Scenes from long ago, and its sub-Studio 2 with one every day, 370 of them. */
export const groupWorld = () =>
  listedOn([
    ...Array.from({ length: 30 }, (_, i) => ({ title: `Own ${n(i)}`, date: i < 5 ? before(i * 11) : `2011-11-${n(30 - i)}`, on: "stashdb" as const, studio: 1 })),
    ...Array.from({ length: 370 }, (_, i) => ({ title: `Sub ${n(i)}`, date: before(i), on: "stashdb" as const, studio: 2, parent: 1 })),
  ]);

/**
 * A Tag with three Scenes a day on StashDB, 450 in all, and forty on ThePornDB, 1,200 in all, every tenth of them StashDB's too.
 * ThePornDB's fifty newest are of forty Studios, which no page before had (2026-12-26, #208).
 */
export const tagWorld = () =>
  listedOn([
    ...Array.from({ length: 450 }, (_, i) => ({ title: `Stash ${n(i)}`, date: before(Math.floor(i / 3)), on: "stashdb" as const, studio: 1 + (i % 9), tagged: true })),
    ...Array.from({ length: 1_200 }, (_, i) => ({ title: `Porn ${n(i)}`, date: before(Math.floor(i / 40)), on: i % 10 === 0 ? ("both" as const) : ("theporndb" as const), studio: 100 + Math.floor((i * 4) / 5), tagged: true })),
  ]);

/**
 * A search of two words, each Scene of a Studio of its own to check: StashDB finds 1,100 Scenes by any one of them,
 * `ofStashDB` with both, on its first pages among others. ThePornDB has those too, then `renamed` that StashDB
 * titles without the words (a check each, and nowhere on the page), then `ofThePornDB` of its own, then others.
 */
export function searchWorld(ofStashDB = 50, renamed = 60, ofThePornDB = 60) {
  const w = listedOn([
    ...Array.from({ length: ofStashDB }, (_, i) => ({ title: `Harbour Light ${n(i)}`, date: before(i * 5), on: "both" as const, studio: 1 + i })),
    ...Array.from({ length: renamed }, (_, i) => ({ title: `Harbour Light Again ${n(i)}`, stashTitle: `Pier ${n(i)}`, date: before(i * 6 + 2), on: "both" as const, studio: 601 + i })),
    ...Array.from({ length: ofThePornDB }, (_, i) => ({ title: `Harbour Light Late ${n(i)}`, date: before(i * 7 + 1), on: "theporndb" as const, studio: 401 + i })),
    ...Array.from({ length: 1_100 - ofStashDB }, (_, i) => ({ title: `Harbour ${n(i)}`, date: before(i), on: "stashdb" as const, studio: 1 + (i % 9) })),
    ...Array.from({ length: 170 }, (_, i) => ({ title: `Light ${n(i)}`, date: before(i), on: "theporndb" as const, studio: 201 + i })),
  ]);
  w.tpdb.anyWord = true;
  const right = w.db.scenes.filter((s) => s.title!.startsWith("Harbour Light"));
  const wrong = w.db.scenes.filter((s) => !s.title!.startsWith("Harbour Light") && !s.title!.startsWith("Pier"));
  // Those with both words first, every other one.
  const found: StashScene[] = [];
  while (right.length > 0) found.push(...right.splice(0, 1), ...wrong.splice(0, 1));
  found.push(...wrong);
  w.db.searchScenePage = async (_term, page, size) => ({ count: found.length, scenes: found.slice((page - 1) * size, page * size) });
  return w;
}

/**
 * A search as one was on a real Ether (2026-12-26, #208): StashDB finds 1,050 Scenes best match first, 690 of them with both words, in no
 * order of date; ThePornDB counts 700, of which three have both.
 */
export function mixedSearchWorld() {
  const w = listedOn([
    ...Array.from({ length: 690 }, (_, i) => ({ title: `Harbour Light ${n(i)}`, date: before((i * 397) % 690), on: "stashdb" as const, studio: 1 + (i % 9), tagged: i % 2 === 0 })),
    ...Array.from({ length: 360 }, (_, i) => ({ title: `Harbour ${n(i)}`, date: before(i), on: "stashdb" as const, studio: 1 + (i % 9) })),
    ...[5, 60, 200].map((day, i) => ({ title: `Harbour Light Late ${n(i)}`, date: before(day), on: "theporndb" as const, studio: 401 + i, tagged: true })),
    ...Array.from({ length: 697 }, (_, i) => ({ title: `Light ${n(i)}`, date: before(i), on: "theporndb" as const, studio: 501 + i })),
  ]);
  w.tpdb.anyWord = true;
  const found = w.db.scenes.filter((s) => s.title!.startsWith("Harbour"));
  w.db.searchScenePage = async (_term, page, size) => ({ count: found.length, scenes: found.slice((page - 1) * size, page * size) });
  return w;
}

/**
 * A big search most of whose Scenes the Owner's What to import leaves out (a woman required), as many as on a real Ether
 * (2026-12-26, #208): ThePornDB finds 2,580, three a day, and gives a woman's gender in three of ten by the shared Performer,
 * in as many by the site's own entry beside a shared Performer with none, which wins; StashDB finds 220 of its own.
 */
export function leftOutSearchWorld() {
  const w = listedOn([
    ...Array.from({ length: 220 }, (_, i) => ({ title: `Harbour Light ${n(i)}`, date: before(i * 4), on: "stashdb" as const, studio: 1 + (i % 9) })),
    ...Array.from({ length: 2_580 }, (_, i) => ({ title: `Harbour Light Late ${n(i)}`, date: before(Math.floor(i / 3)), on: "theporndb" as const, studio: 401 + (i % 300) })),
  ]);
  w.tpdb.anyWord = true;
  w.tpdb.scenes.forEach((s, i) => {
    if ([0, 3, 7].includes(i % 10)) return;
    s.performers = s.performers.map((p) => ({ ...p, extra: { gender: [1, 4, 8].includes(i % 10) ? "Female" : null }, parent: { ...p.parent!, extras: { gender: null } } }));
  });
  const settings = (w.h as unknown as { settings: { get(): object } }).settings.get();
  (w.h as unknown as { settings: unknown }).settings = { get: () => ({ ...settings, genderFemale: "required", creatorSites: "true" }) };
  return w;
}
