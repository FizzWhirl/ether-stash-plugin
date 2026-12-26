// The Scene finder (#167): a Stash Scene filter (StashFlow's find filter and Scene criteria)
// answered for a Viewer, as a page of Scenes (`find`, FindScenes and the Groups' counts) or as which
// of some Scenes it lists (`lists`, the check of Viewers' saved filters on newly written Scenes).
// It builds what the filter is read with itself (`SceneContext`: the trending list, the Tag names,
// the networks, the catalogue's shape, the Featured genders) and, for a page, the Group the
// criteria name, the search's reading and the walk (`sceneQuery`, `findSearchedScenes`,
// `paging.ts`).

import { PERFORMER_IDS_SHAPE } from "../catalogue/item.ts";
import { listedForViewer } from "../catalogue/filters.ts";
import { readState } from "../catalogue/state.ts";
import { readTrending } from "../catalogue/trending.ts";
import { indexAnswersLists } from "../catalogue/index-state.ts";
import type { Host, KindBrowseQuery, KindItemInput } from "../host.ts";
import type { IndexView } from "../index/scene-index.ts";
import { instanceMemory } from "../instance-memory.ts";
import { LOCAL_FILE_FIELD } from "../local/file-marks.ts";
import { hidingStamp } from "../local/hidden.ts";
import { LOCAL_SCENE_FIELD } from "../local/scenes.ts";
import { preparesAhead, queueItemsForPrewarm } from "../playback/prewarm-queue.ts";
import { performerTwins } from "../theporndb/performer-pair-store.ts";
import { readThePornDBKey, thePornDBOn } from "../theporndb/key.ts";
import { studioTwins } from "../theporndb/stashdb-lists.ts";
import { agesCounted } from "./age-query.ts";
import { etherShape, queryMatches } from "./browse-match.ts";
import { COUNTED_FIELDS, readCounts } from "./counts.ts";
import { groupById, groupMembers, groupsAsked, hasLocalScenes, listGroups, withinGroups, type GroupContext } from "./groups.ts";
import { indexedPage, type IndexedPage } from "./index-list.ts";
import { scenesCame, type CameSince, type PageOptions } from "./paging.ts";
import { randomSeed } from "./random-scenes.ts";
import { featuredGenders, sceneQuery, type FindFilter, type NameLookup, type SceneContext, type ScenePlan } from "./scenes.ts";
import { scenesWithAny } from "./by-ids.ts";
import { browser } from "./scene-browse.ts";
import { otherNamesOf } from "./tag-ids.ts";
import { answering, findSearchedScenes, isTitleOf, type AnsweredBy, type Item } from "./title-search.ts";
import type { StashDB } from "../stashdb/client.ts";
import type { Understood } from "./understand.ts";
import type { Watched } from "./viewer-state.ts";

/** Who the Scenes are found for, and how their words are read. */
export interface FinderViewer {
  names: NameLookup;
  /** The Viewer's starred Performers, for `performer_favorite`. */
  favouritePerformers?: string[];
  /** The Viewer's history, read only when a criterion or sort needs it; absent without a Viewer. */
  history?: () => Promise<Record<string, Watched>>;
  /** Reads the search text for names (`understand.ts`); absent, it is searched as typed (Kodi). */
  understand?: (q: string) => Promise<Understood | null>;
  /** When the answer is due (`viewerAnswerBy`): a list too long to read by then is refused. */
  answerBy?: number;
  /** The Viewer's Groups (`groups.ts`): a page's criteria may name one. */
  groups?: GroupContext;
  /** The StashDB a list's Scenes are fetched from (tests); otherwise the saved key's. */
  stashdb?: StashDB;
  /** The app takes a page that is not full for what it is, not the list's end (Kodi). */
  shortPages?: boolean;
}

/** What the caller knows already (the catalogue job, mid-write): else read from storage. */
export interface FinderKnown {
  performerIds?: boolean;
  /** The genders the Performers screens list (`CatalogueFilters.list`). */
  featured?: string[];
}

/** A page of Scenes, and what answered it (`title-search.ts`). `fromTop`: a text search, whose pages are cut from its top. `asTyped`: it ends with the Scenes of the words as typed, so those a source finds by them come onto it. */
export type FoundScenes = Awaited<ReturnType<typeof findSearchedScenes>>;

/** The scroll a page belongs to (`PageOptions.scroll`), and where it is read from, when not by its number (`PageOptions.from`). */
export interface InScroll {
  id: string;
  from?: PageOptions["from"];
}

/** Told how the search box was read. */
type Heard = (q: string, meant: Understood | null) => void;

export interface SceneFinder {
  /**
   * A page from the Scene index, over every Scene of the sources walked, held or not
   * (`index-list.ts`); null when Ether answers the list (`onlyEther`), the index is not filled yet,
   * or ThePornDB is on: the index has not its Scenes, which a list finds by asking it (#230).
   */
  indexed(filter: FindFilter, criteria: Record<string, unknown>, heard?: Heard): Promise<IndexedPage | null>;
  /**
   * A page as FindScenes answers it, within the Group its criteria name (an unknown Group has no
   * Scenes); `newest` orders a Group's Scenes newest first. `heard` is told how the search box was
   * read. `scroll`: the scroll the page belongs to.
   */
  find(filter: FindFilter, criteria: Record<string, unknown>, newest: boolean, heard?: Heard, scroll?: InScroll): Promise<FoundScenes>;
  /** What came after a moment to the list `find` last answered (`scenesCame`). A list of set ids (a history, an order) gains none. */
  came(after: string, limit: number): Promise<CameSince>;
  /** The ids of these Scenes the filter lists. Throws when the filter cannot be answered (`UnsupportedFilter`). */
  lists(filter: FindFilter, criteria: Record<string, unknown>, items: KindItemInput[]): Promise<string[]>;
}

export function sceneFinder(host: Host, viewer: FinderViewer, known: FinderKnown = {}): SceneFinder {
  const featuredOf = async () => featuredGenders({ featured: known.featured ?? (await listedForViewer(host)) });
  const contextOf = async (featured: string[], extra: Pick<SceneContext, "listed" | "unlisted" | "hideMissing" | "understand" | "scenesWithAny">, index?: IndexView): Promise<SceneContext> => ({
    names: viewer.names,
    performerTwins: (ids: string[]) => performerTwins(host.kv, ids),
    studioTwins: (ids: string[]) => studioTwins(host.kv, ids),
    otherTagNames: (id: string) => otherNamesOf(host, id),
    ...(viewer.favouritePerformers ? { favouritePerformers: viewer.favouritePerformers } : {}),
    ...(viewer.history ? { history: viewer.history } : {}),
    trending: async () => (await readTrending(host.kv)).ids,
    tagNames: async () => (await readCounts(host, ["tags"]))?.keys("tags") ?? [],
    // Each row of the index has them.
    performerIds: index !== undefined || (known.performerIds ?? (await catalogueHasPerformerIds(host))),
    featured,
    // The counts know no Scene a lookup kept since they were taken.
    isNetwork: async (name: string) => {
      if (index) return (await index.page({ query: { facets: { network: [name] } }, offset: 0, limit: 1 })).count > 0;
      if (((await readCounts(host, ["network"]))?.of("network", name) ?? 0) > 0) return true;
      if (!host.kinds?.browse) return false;
      return (await browser(host)({ facets: { network: [name] }, limit: 1, total: "none" })).items.length > 0;
    },
    ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== undefined)),
  });

  /** The viewer's reading of the search box, told to `heard`. */
  const reading = (heard?: Heard): Pick<SceneContext, "understand"> => {
    const understand = viewer.understand;
    if (!understand) return {};
    return {
      understand: async (q: string) => {
        const meant = await understand(q);
        heard?.(q, meant);
        return meant;
      },
    };
  };

  let last: ScenePlan | null = null;
  return {
    async indexed(filter, criteria, heard) {
      if (groupsAsked(criteria) || !(await indexAnswersLists(host)) || (await asksThePornDB(host))) return null;
      return indexedPage({
        host,
        filter,
        criteria,
        async plan(index) {
          const extra = { ...reading(heard), hideMissing: (await hidingStamp(host.kv)) !== "", scenesWithAny: (field: string, values: string[]) => scenesWithAny(host, field, values, viewer.answerBy) };
          const plan = await sceneQuery(filter, criteria, await contextOf(await featuredOf(), extra, index));
          return onlyEther(plan) ? null : plan;
        },
        touched: async () => Object.keys((await viewer.history?.()) ?? {}),
        ...(viewer.answerBy !== undefined ? { answerBy: viewer.answerBy } : {}),
        ...(viewer.stashdb ? { stashdb: viewer.stashdb } : {}),
        ...(viewer.shortPages ? { shortPages: true } : {}),
      });
    },

    async find(asked, askedCriteria, newest, heard, scroll) {
      last = null;
      let filter = asked;
      let sceneFilter = askedCriteria;
      let listed: string[] | undefined;
      let unlisted: string[] | undefined;
      const groupsAskedFor = groupsAsked(sceneFilter);
      const groupId = groupsAskedFor?.mode === "in" ? (groupsAskedFor.ids[0] ?? null) : null;
      if (groupsAskedFor) {
        const groups = viewer.groups;
        if (!groups) return { count: 0, items: [], answeredBy: "read" };
        if (groupsAskedFor.mode === "in") {
          const found = await Promise.all(groupsAskedFor.ids.map((id) => groupById(groups, id)));
          const within = await withinGroups(found, groupsAskedFor.all, filter, sceneFilter, newest);
          if (!within) return { count: 0, items: [], answeredBy: "read" };
          ({ filter, sceneFilter, listed } = within);
        } else {
          const every = await listGroups(groups);
          const named = groupsAskedFor.ids.map((id) => every.find((g) => g.id === id) ?? null);
          let criteria: Record<string, unknown> | undefined;
          ({ listed, unlisted, criteria } = await groupMembers(groupsAskedFor.mode, named, every));
          const { groups: _g, movies: _m, ...rest } = sceneFilter;
          sceneFilter = { ...rest, ...criteria };
          if (listed && listed.length === 0) return { count: 0, items: [], answeredBy: "read" };
        }
      }
      // What is hidden (ticket 27): a list's remembered pages hold only while it is unchanged.
      const hiding = await hidingStamp(host.kv);
      const featured = await featuredOf();
      const plan = await sceneQuery(
        filter,
        sceneFilter,
        await contextOf(featured, {
          ...reading(heard),
          ...(listed ? { listed } : {}),
          ...(unlisted?.length ? { unlisted } : {}),
          hideMissing: hiding !== "",
          scenesWithAny: (field, values) => scenesWithAny(host, field, values, viewer.answerBy),
        }),
      );
      if (plan.empty && !plan.plain) return { count: 0, items: [], answeredBy: "read" };
      // The reading's list, or the words as typed when it finds nothing or the search is a title.
      const found = await findSearchedScenes(host, plan, filter.page ?? 1, filter.per_page ?? 25, {
        seed: randomSeed(filter.sort, { page: filter.page ?? 1, perPage: filter.per_page ?? 25 }),
        // Lists Ether would count slowly are walked (`paging.ts`), told by the Scene counts.
        counts: (q) => readCounts(host, countedFieldsOf(q, featured)).catch(() => null),
        featured,
        // Local Scenes the words as typed find come first (`title-search.ts`).
        localScenes: () => hasLocalScenes(host),
        hiding,
        ...(viewer.answerBy !== undefined ? { answerBy: viewer.answerBy } : {}),
        ...(scroll ? { scroll: scroll.id, ...(scroll.from ? { from: scroll.from } : {}) } : {}),
      });
      last = answering(plan, found.answeredBy);
      // A Group's Scenes, listed or counted: queue the ones not ready for prewarming (2026-11-23).
      if (groupId !== null && (await preparesAhead(host).catch(() => false))) await queueItemsForPrewarm(host.kv, found.items, Date.now());
      return found;
    },

    async came(after, limit) {
      if (!last || last.empty || last.order || last.among) return { items: [], next: null };
      return scenesCame(host, last.query, after, limit, last.without);
    },

    async lists(filter, criteria, items) {
      const plan = await sceneQuery(filter, criteria, await contextOf(await featuredOf(), { understand: viewer.understand, listed: items.map((i) => i.id) }));
      return items.filter((item) => planLists(plan, item)).map((item) => item.id);
    },
  };
}

/** What only Ether holds of a Scene, or changes there from hour to hour: whether it is Available, and the Owner's own files. */
const ETHERS = new Set(["availability", LOCAL_FILE_FIELD, LOCAL_SCENE_FIELD]);

/** ThePornDB's token is saved and its card on; also when that cannot be told. */
const asksThePornDB = (host: Host): Promise<boolean> => readThePornDBKey(host).then(async (key) => key !== null && (await thePornDBOn(host)), () => true);

/**
 * Whether Ether answers this list, not the Scene index: one of what only it holds, every Scene of which is held, or a
 * list of set Scenes (Trending; a history sorted by itself, or too long to name). Leaving the Owner's files out, the index can.
 */
function onlyEther(plan: ScenePlan): boolean {
  const { query } = plan;
  const { anyGroups = [] } = etherShape(query);
  const asked = [...Object.keys(query.facets ?? {}), ...Object.keys(query.allFacets ?? {}), ...anyGroups.flatMap((g) => ("any" in g ? g.any.map((alt) => alt.field) : [g.field]))];
  const ofEther = asked.some((f) => ETHERS.has(f)) || query.excludeFacets?.availability !== undefined || Object.keys(query.empty ?? {}).some((f) => ETHERS.has(f));
  return ofEther || plan.among !== undefined || plan.without !== undefined || (plan.order !== undefined && !plan.rest);
}

/** Whether a search's plan lists this item: its reading, or its words as typed being the item's title. */
export function planLists(plan: ScenePlan, item: KindItemInput): boolean {
  if (!plan.empty && queryMatches(plan.query, item)) return true;
  return Boolean(plan.plain && !plan.plain.empty && isTitleOf(plan.typed ?? "", item.title) && queryMatches(plan.plain.query, item));
}

/** The counted fields a Scene query's estimate reads (a date range reads the per-year counts). */
const countedFieldsOf = (asked: KindBrowseQuery, featured: string[]) => {
  // The Featured Performers' age, asked of their numbers, is counted by the text ages (`age-query.ts`).
  const q = agesCounted(asked, featured);
  const keys = [q.facets, q.allFacets, q.excludeFacets].flatMap((m) => Object.keys(m ?? {})).map((k) => (k === "released" ? "year" : k === "duration" ? "length" : k));
  return COUNTED_FIELDS.filter((f) => keys.includes(f));
};

/** Whether the catalogue was fully written with Performers' ids, read at most once a minute per instance. */
const idsKnown = instanceMemory(() => ({ at: 0, yes: false }));
async function catalogueHasPerformerIds(host: Host): Promise<boolean> {
  const held = idsKnown(host);
  if (held.at && Date.now() - held.at < 60_000) return held.yes;
  held.yes = await readState(host)
    .then(async (s) =>
      s.itemShape === undefined && s.scenesSince === null && s.lastFinished === null && s.run === null
        ? (await readThePornDBKey(host)) !== null
        : (s.itemShape ?? 1) >= PERFORMER_IDS_SHAPE,
    )
    .catch(() => false);
  held.at = Date.now();
  return held.yes;
}
