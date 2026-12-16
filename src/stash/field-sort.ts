// Ether's field sort (ether#948, v0.3.28): `field:<key>`, as a kind declares it in `browse.sorts`,
// asked with its direction as a suffix, `field:<key>:asc` or `field:<key>:desc`. Read as Ether
// reads it (`ParseKindFieldSort`, `pluginitems/browse_field_sort.go` at 9e06f652a): a suffix wins,
// else the browse's `desc`, else ascending.

/** A field sort: the field's key and its direction. */
export interface FieldSort {
  key: string;
  desc: boolean;
}

const PREFIX = "field:";

/** The sort's name without a direction (`field:tagCount`), as `browse.sorts` declares it and Ether's cursor names it. */
export const fieldSortColumn = (key: string): string => `${PREFIX}${key}`;

/** The sort as a browse asks it (`field:tagCount:desc`). */
export const fieldSortName = ({ key, desc }: FieldSort): string => `${fieldSortColumn(key)}:${desc ? "desc" : "asc"}`;

/** The field sort a browse's `sort` names, with `desc` for one without a suffix; null for a column sort. */
export function parseFieldSort(sort: string | undefined, desc?: boolean): FieldSort | null {
  const trimmed = (sort ?? "").trim();
  if (trimmed.slice(0, PREFIX.length).toLowerCase() !== PREFIX) return null;
  const rest = trimmed.slice(PREFIX.length);
  const at = rest.lastIndexOf(":");
  const suffix = at >= 0 ? rest.slice(at + 1).toLowerCase() : "";
  if (suffix === "asc" || suffix === "desc") return { key: rest.slice(0, at), desc: suffix === "desc" };
  return { key: rest, desc: Boolean(desc) };
}
