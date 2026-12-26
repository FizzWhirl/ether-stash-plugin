// Which rows of the Scene index a Viewer's lists show, whatever the list asks: each must pass one of
// these queries (`IndexAsk.sources`). A count beside a list is of the same rows, so it asks here too.
//
// - **What to import** as it is now, so changing it shows at once, less the Scenes dated after today
//   unless the Owner lists those (`catalogue/upcoming.ts` holds them back from Ether; the index has them).
// - **A source that is asked nothing** (its key removed, or its card off) has only its held Scenes listed: the others
//   could not be shown. They are listed again once it is back, as its rows stay.
// - **A Local file**, or the Viewer's touch: listed whatever What to import says.

import type { CatalogueFilters } from "../catalogue/filters.ts";
import { stashdbOn } from "../catalogue/integration.ts";
import { releasedAt } from "../catalogue/item.ts";
import { readShowUpcoming, todayOf } from "../catalogue/upcoming.ts";
import type { Host, KindBrowseQuery } from "../host.ts";
import { INDEX_SOURCES, type IndexAsk, type IndexSource, type IndexView } from "../index/scene-index.ts";
import { whatToImport } from "../index/what-to-import.ts";
import { LOCAL_FILE_FIELD } from "../local/file-marks.ts";
import { readApiKey } from "../stashdb/key.ts";
import { readThePornDBKey, thePornDBOn } from "../theporndb/key.ts";
import { writeRange } from "./number-range.ts";
import { bothOf } from "./query-both.ts";

/** Rows of every source that pass any of these; of those `heldOnly`, the Scenes Ether holds. */
export const ofAnySource = (any: KindBrowseQuery[], heldOnly: IndexSource[] = []): NonNullable<IndexAsk["sources"]> =>
  Object.fromEntries(INDEX_SOURCES.map((source) => [source, heldOnly.includes(source) ? any.map((rows) => bothOf(rows, { facets: { held: ["yes"] } })) : any]));

/** The sources whose Scenes cannot be fetched, as their key is not saved or their card is off: lists have only those held. One that cannot be told is asked. */
export async function heldOnlySources(host: Host): Promise<IndexSource[]> {
  const isAsked = async (key: Promise<string | null>, on: Promise<boolean>) => Promise.all([key, on]).then(([saved, turnedOn]) => saved !== null && turnedOn, () => true);
  const [stashdb, theporndb] = [await isAsked(readApiKey(host), stashdbOn(host)), await isAsked(readThePornDBKey(host), thePornDBOn(host))];
  return [...(stashdb ? [] : ["stashdb" as const]), ...(theporndb ? [] : ["theporndb" as const])];
}

/** What a row must pass one of to be listed. `touched`: the Scenes the Viewer touched, read only when What to import leaves any out. */
export async function rowsListed(host: Host, view: IndexView, filters: CatalogueFilters, touched: () => Promise<string[]>): Promise<KindBrowseQuery[]> {
  const chosen = whatToImport(filters);
  const later = writeRange(releasedAt(todayOf(Date.now()))! + 1, Infinity);
  const imported = (await readShowUpcoming(host)) ? chosen : bothOf(chosen, { excludeFacets: { released: [later] } });
  const local: KindBrowseQuery = { facets: { [LOCAL_FILE_FIELD]: ["yes"] } };
  if (Object.keys(chosen).length === 0) return [imported, local];
  // Those the rest leaves out are named, as few are: a scroll keeps this question.
  const known = [...(await view.known(await touched())).keys()];
  if (known.length === 0) return [imported, local];
  const { ids } = await view.page({ query: { facets: { stashId: known } }, sources: ofAnySource([imported, local]), listed: filters.list, offset: 0, limit: known.length });
  const listed = new Set(ids);
  const others = known.filter((id) => !listed.has(id));
  return others.length > 0 ? [imported, local, { facets: { stashId: others } }] : [imported, local];
}
