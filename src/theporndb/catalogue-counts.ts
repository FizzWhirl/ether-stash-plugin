// The Status page's figures on ThePornDB's part of the Catalogue (final review, 2026-12-19): the
// Studios imported for each reason, the Scenes held, and ThePornDB's cooldown. The page makes a
// dozen small reads at most and never lists storage or Ether's items, so the sync counts at the
// end of each run (`countThePornDBCatalogue`) and the page reads one key (`CATALOGUE_KEY`), and the
// pace's (`PACE_KEY`), only while a ThePornDB token is saved.
//
// - **Studios:** the walks wanted for a Favourite and for Studios to always import (one storage
//   list each); the automatic ones the page reads as it did (`automatic.ts`).
// - **Scenes held:** ThePornDB's items read back from Ether (`kinds.items`, keyset by id from
//   `tpdb-`), less those Merged into StashDB's (hidden, `localFile` "no"). At most `PAGES_A_RUN`
//   pages a run, going on from where the last stopped, and again a day after a count finishes:
//   the figure is the last whole count's.
// - **With ThePornDB alone** (no StashDB Scenes imported, so no Scene counts, `stash/counts.ts`, and
//   no StashDB sync's count of Ether's): the page's Scenes in Ether is Ether's own count when the last
//   run finished (`kinds.items`' total, one read a run), and its Scenes Available is counted with the
//   held Scenes, over every Scene of the add-on (its Local Scenes too, read from the first id), again
//   at each run's end. A throwaway install holding 112 Scenes said "None yet" and "Scenes are being
//   counted" (2026-12-19).

import { KIND } from "../catalogue/kind.ts";
import { THEPORNDB_PREFIX } from "../catalogue/scene-id.ts";
import { catalogueHoldsStashDbScenes } from "../catalogue/state-key.ts";
import type { Host } from "../host.ts";
import { LOCAL_FILE_FIELD } from "../local/file-marks.ts";
import { n } from "../numbers.ts";
import { relative, row, type Row } from "../status/view.ts";
import { readJSON } from "../storage.ts";
import { PACE_KEY } from "./client.ts";
import { FAVOURITE } from "./favourites.ts";
import { walksWantedFor } from "./history.ts";
import { ALWAYS_REASON } from "./widening.ts";

export const CATALOGUE_KEY = "theporndb/catalogue";
const PAGE = 1000;
const PAGES_A_RUN = 10;
const COUNT_AGAIN_MS = 24 * 60 * 60_000;

interface CatalogueCounts {
  v: 1;
  favourite: number;
  always: number;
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

/** With ThePornDB alone, the page's Scenes in Ether and Scenes Available (null: not counted, or StashDB's figures stand). */
export interface ThePornDBOnlyCounts {
  inEther?: number;
  available?: number;
}

const read = (host: Host) => readJSON<CatalogueCounts>(host.kv, CATALOGUE_KEY, (v) => v?.v === 1);

/** The sync's count at the end of a run: the Studios each reason wants, and a few pages of the held Scenes. */
export async function countThePornDBCatalogue(host: Host, now: number): Promise<void> {
  const known = await read(host);
  const out: CatalogueCounts = {
    ...(known ?? { v: 1, favourite: 0, always: 0 }),
    favourite: (await walksWantedFor(host, "studio", FAVOURITE)).length,
    always: (await walksWantedFor(host, "studio", ALWAYS_REASON)).length,
  };
  // With ThePornDB alone every Scene is counted, from the first id, at each run's end.
  const alone = !(await catalogueHoldsStashDbScenes(host.kv));
  if (alone) {
    const total = (await host.kinds!.items(KIND, "", 1)).total;
    if (typeof total === "number") out.inEther = total;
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
    for (let p = 0; p < PAGES_A_RUN && !end; p++) {
      const page = await host.kinds!.items(KIND, cursor, PAGE);
      const shown = page.items.filter((i) => i.fields?.[LOCAL_FILE_FIELD] !== "no");
      const ours = page.items.filter((i) => i.id.startsWith(THEPORNDB_PREFIX));
      sofar += shown.filter((i) => i.id.startsWith(THEPORNDB_PREFIX)).length;
      available += shown.filter((i) => i.fields?.availability === "yes").length;
      end = (!alone && ours.length < page.items.length) || page.items.length < PAGE || !page.nextCursor;
      if (!end) cursor = page.nextCursor!;
    }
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

/** With ThePornDB alone, the page's Scenes in Ether and Scenes Available as the last run left them: one storage read. */
export async function thePornDBOnlyCounts(host: Host): Promise<ThePornDBOnlyCounts> {
  const counts = await read(host);
  return { ...(counts?.inEther !== undefined ? { inEther: counts.inEther } : {}), ...(counts?.available !== undefined ? { available: counts.available } : {}) };
}

/**
 * The Status page's ThePornDB rows: the Studios imported by reason, the Scenes held, and the
 * cooldown while one runs. Two storage reads.
 */
export async function thePornDBCatalogueRows(host: Host, automatic: number, now: number): Promise<Row[]> {
  const [counts, pace] = await Promise.all([read(host).catch(() => null), readJSON<{ until?: number }>(host.kv, PACE_KEY, (v) => typeof v === "object").catch(() => null)]);
  const rows: Row[] = [];
  const favourite = counts?.favourite ?? 0;
  const always = counts?.always ?? 0;
  if (automatic + favourite + always > 0) rows.push(row("theporndb-studios", "ThePornDB Studios imported", `${n(automatic)} automatic, ${n(favourite)} Favourite, ${n(always)} always`));
  if (counts?.scenes !== undefined) rows.push(row("theporndb-scenes", "ThePornDB Scenes", `${n(counts.scenes)} (counted ${relative(counts.countedAt!, now)})`));
  if (pace?.until && pace.until > now) rows.push(row("theporndb-cooldown", "ThePornDB cooldown", `ThePornDB asked the add-on to wait: its requests resume ${relative(pace.until, now)}`, "warning"));
  return rows;
}
