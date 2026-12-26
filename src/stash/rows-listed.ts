// Which rows of the Scene index a Viewer's lists show, whatever the list asks: each must pass one of
// these queries (`IndexAsk.sources`). A count beside a list is of the same rows, so it asks here too.
//
// - **What to import** as it is now, so changing it shows at once, less the Scenes dated after today
//   unless the Owner lists those (`catalogue/upcoming.ts` holds them back from Ether; the index has them).
// - **A Local file**, or the Viewer's touch: listed whatever What to import says.

import type { CatalogueFilters } from "../catalogue/filters.ts";
import { releasedAt } from "../catalogue/item.ts";
import { readShowUpcoming, todayOf } from "../catalogue/upcoming.ts";
import type { Host, KindBrowseQuery } from "../host.ts";
import { INDEX_SOURCES, type IndexAsk, type IndexView } from "../index/scene-index.ts";
import { whatToImport } from "../index/what-to-import.ts";
import { LOCAL_FILE_FIELD } from "../local/file-marks.ts";
import { writeRange } from "./number-range.ts";
import { bothOf } from "./query-both.ts";

/** Rows of every source that pass any of these. */
export const ofAnySource = (any: KindBrowseQuery[]): NonNullable<IndexAsk["sources"]> => Object.fromEntries(INDEX_SOURCES.map((source) => [source, any]));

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
