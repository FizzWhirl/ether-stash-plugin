// Two Scene queries as one that lists what both do, for the Scene index: a source's What to import
// (`index/what-to-import.ts`) and a list's own filters, where the list is itself any one of several
// queries (`IndexAsk.sources`). Not for Ether, whose bound of values a browse it knows nothing of.

import type { KindBrowseQuery } from "../host.ts";

/** No Scene has this id. */
const NONE: KindBrowseQuery = { facets: { stashId: ["-"] } };

const joined = (a: Record<string, string[]> = {}, b: Record<string, string[]> = {}): Record<string, string[]> => {
  const out = { ...a };
  for (const [field, values] of Object.entries(b)) out[field] = [...(out[field] ?? []), ...values];
  return out;
};

/** What `a` and `b` both list, sorted and searched as `a`; `b` must have no text of its own. */
export function bothOf(a: KindBrowseQuery, b: KindBrowseQuery): KindBrowseQuery {
  const conflict = Object.entries(b.empty ?? {}).some(([field, blank]) => a.empty?.[field] !== undefined && a.empty[field] !== blank);
  if (conflict) return NONE;
  const facets = { ...a.facets };
  const anyGroups = { ...a.anyGroups };
  // A second any-of list of one field is one more that must hold, not more values of the first.
  for (const [field, values] of Object.entries(b.facets ?? {})) {
    if (facets[field]) anyGroups[field] = [...(anyGroups[field] ?? []), values];
    else facets[field] = values;
  }
  for (const [field, groups] of Object.entries(b.anyGroups ?? {})) anyGroups[field] = [...(anyGroups[field] ?? []), ...groups];
  return {
    ...a,
    facets,
    anyGroups,
    allFacets: joined(a.allFacets, b.allFacets),
    excludeFacets: joined(a.excludeFacets, b.excludeFacets),
    anyOf: [...(a.anyOf ?? []), ...(b.anyOf ?? [])],
    ages: [...(a.ages ?? []), ...(b.ages ?? [])],
    empty: { ...a.empty, ...b.empty },
  };
}
