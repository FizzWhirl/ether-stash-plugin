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

import { KIND } from "../catalogue/kind.ts";
import { THEPORNDB_PREFIX } from "../catalogue/scene-id.ts";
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
  /** A count under way: the last id read, and the Scenes so far. */
  cursor?: string;
  sofar?: number;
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
  if (out.cursor !== undefined || out.countedAt === undefined || now - out.countedAt >= COUNT_AGAIN_MS) {
    let cursor = out.cursor ?? THEPORNDB_PREFIX;
    let sofar = out.sofar ?? 0;
    let end = false;
    for (let p = 0; p < PAGES_A_RUN && !end; p++) {
      const page = await host.kinds!.items(KIND, cursor, PAGE);
      const ours = page.items.filter((i) => i.id.startsWith(THEPORNDB_PREFIX));
      sofar += ours.filter((i) => i.fields?.[LOCAL_FILE_FIELD] !== "no").length;
      end = ours.length < page.items.length || page.items.length < PAGE || !page.nextCursor;
      if (!end) cursor = page.nextCursor!;
    }
    if (end) {
      out.scenes = sofar;
      out.countedAt = now;
      delete out.cursor;
      delete out.sofar;
    } else {
      out.cursor = cursor;
      out.sofar = sofar;
    }
  }
  await host.kv.put(CATALOGUE_KEY, JSON.stringify(out));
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
