// The Status page's figures on ThePornDB's part of the Catalogue (final review, 2026-12-19): the
// Favourite Studios imported, the Scenes held, and ThePornDB's cooldown. The page makes a
// dozen small reads at most and never lists storage or Ether's items, so the sync counts at the
// end of each run (`countThePornDBCatalogue`) and the page reads one key (`CATALOGUE_KEY`), and the
// pace's (`PACE_KEY`), only while a ThePornDB token is saved.
//
// - **Studios:** the walks wanted for a Favourite (one storage list).
// - **Scenes held:** ThePornDB's items read back from Ether (`kinds.items`, keyset by id from
//   `tpdb-`), less those Merged into StashDB's (hidden, `localFile` "no"). At most `PAGES_A_RUN`
//   pages a run, going on from where the last stopped, and again a day after a count finishes:
//   the figure is the last whole count's.
// - **With ThePornDB alone** (no StashDB Scenes imported): Ether's own count as the last run finished is kept (`kinds.items`' total,
//   one read a run) for when Ether does not answer the page, and the page's Scenes Available, until the Scene
//   counts are first taken (`stash/recount-task.ts`), is counted with the held Scenes, over every Scene of the add-on (its Local Scenes too, read from the first id), again
//   at each run's end. A throwaway install holding 112 Scenes said "None yet" and "Scenes are being
//   counted" (2026-12-19). The Performers with most Scenes are counted with them (`popular.ts`).

import { KIND } from "../catalogue/kind.ts";
import { THEPORNDB_PREFIX } from "../catalogue/scene-id.ts";
import { catalogueHoldsStashDbScenes } from "../catalogue/state-key.ts";
import type { Host } from "../host.ts";
import { isHiddenFromLists } from "../local/file-marks.ts";
import { n } from "../numbers.ts";
import { relative, row, type Row } from "../status/view.ts";
import { readJSON } from "../storage.ts";
import { PACE_KEY } from "./client.ts";
import { FAVOURITE } from "./favourites.ts";
import { walksWantedFor } from "./history.ts";
import { popularCount } from "./popular.ts";

export const CATALOGUE_KEY = "theporndb/catalogue";
const PAGE = 1000;
const PAGES_A_RUN = 10;
const COUNT_AGAIN_MS = 24 * 60 * 60_000;

interface CatalogueCounts {
  v: 1;
  favourite: number;
  /** The last whole count of the held Scenes, and when it finished. */
  scenes?: number;
  countedAt?: number;
  /** A count under way: the last id read, and the Scenes so far; `everyScene` when it reads every Scene (ThePornDB alone). */
  cursor?: string;
  sofar?: number;
  everyScene?: boolean;
  /** With ThePornDB alone: Ether's count of the add-on's Scenes when the last run finished. */
  inEther?: number;
  /** With ThePornDB alone: the last whole count's Scenes Available, and the count under way's. */
  available?: number;
  availableSofar?: number;
}

/** The page's Scenes in Ether, by Ether's tally as it opens; and with ThePornDB alone its Scenes Available. Absent: not counted, or StashDB's figures stand. */
export interface PageCounts {
  inEther?: number;
  available?: number;
}

const read = (host: Host) => readJSON<CatalogueCounts>(host.kv, CATALOGUE_KEY, (v) => v?.v === 1);

/**
 * The add-on's Scenes by Ether's tally; undefined where it gave none. Two short reads whatever the
 * Catalogue holds, so a page may ask as it opens: two items by the key's order (`KindItems`,
 * `internal/pluginitems/store.go`, Ether v0.4.2-beta.10) and the sum of `plugin_item_tally`, a row for
 * each library and level, kept up as items are written (`countKindItems`, `sync.go`).
 */
export async function heldInEther(host: Host): Promise<number | undefined> {
  const total = (await host.kinds?.items(KIND, "", 1))?.total;
  return typeof total === "number" ? total : undefined;
}

/** The ThePornDB Scenes the Catalogue shows, as the sync last counted them (about once a day); undefined before it has. */
export const heldThePornDBScenes = async (host: Host): Promise<number | undefined> => (await read(host))?.scenes;

/** The sync's count at the end of a run: the Favourite Studios imported, and a few pages of the held Scenes. */
export async function countThePornDBCatalogue(host: Host, now: number): Promise<void> {
  const known = await read(host);
  const out: CatalogueCounts = {
    ...(known ?? { v: 1, favourite: 0 }),
    favourite: (await walksWantedFor(host, "studio", FAVOURITE)).length,
  };
  // With ThePornDB alone every Scene is counted, from the first id, at each run's end.
  const alone = !(await catalogueHoldsStashDbScenes(host.kv));
  if (alone) {
    const total = await heldInEther(host);
    if (total !== undefined) out.inEther = total;
  } else {
    delete out.inEther;
    delete out.available;
    delete out.availableSofar;
  }
  // A count under way begun the other way (StashDB's Scenes imported since, or none any more) begins again.
  if (out.cursor !== undefined && (out.everyScene === true) !== alone) {
    delete out.cursor;
    delete out.sofar;
    delete out.availableSofar;
  }
  if (out.cursor !== undefined || out.countedAt === undefined || alone || now - out.countedAt >= COUNT_AGAIN_MS) {
    let cursor = out.cursor ?? (alone ? "" : THEPORNDB_PREFIX);
    let sofar = out.sofar ?? 0;
    let available = out.availableSofar ?? 0;
    let end = false;
    const popular = alone ? await popularCount(host, out.cursor !== undefined) : null;
    for (let p = 0; p < PAGES_A_RUN && !end; p++) {
      const page = await host.kinds!.items(KIND, cursor, PAGE);
      const shown = page.items.filter((i) => !isHiddenFromLists(i));
      const ours = page.items.filter((i) => i.id.startsWith(THEPORNDB_PREFIX));
      sofar += shown.filter((i) => i.id.startsWith(THEPORNDB_PREFIX)).length;
      popular?.add(shown);
      available += shown.filter((i) => i.fields?.availability === "yes").length;
      end = (!alone && ours.length < page.items.length) || page.items.length < PAGE || !page.nextCursor;
      if (!end) cursor = page.nextCursor!;
    }
    await popular?.keep(end);
    if (end) {
      out.scenes = sofar;
      out.countedAt = now;
      if (alone) out.available = available;
      delete out.cursor;
      delete out.sofar;
      delete out.availableSofar;
      delete out.everyScene;
    } else {
      out.cursor = cursor;
      out.sofar = sofar;
      if (alone) {
        out.availableSofar = available;
        out.everyScene = true;
      } else delete out.everyScene;
    }
  }
  await host.kv.put(CATALOGUE_KEY, JSON.stringify(out));
}

/**
 * With ThePornDB alone, the page's Scenes in Ether (`total`, `heldInEther`'s, else the last run's), and
 * Scenes Available as the last run counted them: absent before one, and after one that ended before the
 * first Scene was kept.
 */
async function thePornDBOnlyCounts(host: Host, total: number | undefined): Promise<PageCounts> {
  const counts = await read(host);
  const inEther = total ?? counts?.inEther;
  const early = counts?.inEther === 0 && inEther !== 0;
  return { ...(inEther !== undefined ? { inEther } : {}), ...(counts?.available !== undefined && !early ? { available: counts.available } : {}) };
}

/**
 * The Status page's ThePornDB rows: the Favourite Studios imported, the Scenes held, and the
 * cooldown while one runs. Two storage reads.
 */
export async function thePornDBCatalogueRows(host: Host, now: number): Promise<Row[]> {
  const [counts, pace] = await Promise.all([read(host).catch(() => null), readJSON<{ until?: number }>(host.kv, PACE_KEY, (v) => typeof v === "object").catch(() => null)]);
  const rows: Row[] = [];
  const favourite = counts?.favourite ?? 0;
  if (favourite > 0) rows.push(row("theporndb-studios", "ThePornDB Favourite Studios imported", n(favourite)));
  if (counts?.scenes !== undefined) rows.push(row("theporndb-scenes", "ThePornDB Scenes", `${n(counts.scenes)} (counted ${relative(counts.countedAt!, now)})`));
  if (pace?.until && pace.until > now) rows.push(row("theporndb-cooldown", "ThePornDB cooldown", `ThePornDB asked the add-on to wait: its requests resume ${relative(pace.until, now)}`, "warning"));
  return rows;
}

/**
 * What the Status page and Test count as they open: Ether's tally, where a source fills the
 * Catalogue or did (`filled`); and where no sync of StashDB's stands (`alone`), what ThePornDB's counted.
 */
export async function countsForPage(host: Host, { filled, alone }: { filled: boolean; alone: boolean }): Promise<PageCounts> {
  const inEther = filled ? await heldInEther(host).catch(() => undefined) : undefined;
  if (alone) return thePornDBOnlyCounts(host, inEther).catch(() => ({}));
  return inEther !== undefined ? { inEther } : {};
}
