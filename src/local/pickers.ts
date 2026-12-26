// The console editor's search pickers (ticket 21; ether#859, Ether 0.3.24). A page's
// `ether.settingsForm` draws a `select` or `multiSelect` with `search: true` and asks
// `/ether/options/{key}?q=…` as the owner types (a `select` from two letters on); Ether wraps the
// list answered here as `{options}`. Each form field key names its own choices:
//
// - `studio`, `performers`, `tags`: Catalogue (StashDB) records by name and alias, by their
//   StashDB id; `edit.ts` looks each new one up in the Catalogue again. Without
//   a StashDB key, or while StashDB is unreachable, there are none. Each value is `pickerValue`'s JSON
//   `{id, name}`, which Ether shows by the name (ticket 22); there is no None: emptying the field clears it.
//
// The route has Ether's 2 s for a view: one StashDB search.

import { readApiKey, stashdbFor } from "../stashdb/key.ts";
import { MAX_OPTIONS, ranked, type Option } from "../catalogue/scope-options.ts";
import type { Host } from "../host.ts";
import type { StashDB } from "../stashdb/client.ts";
import { CATALOGUE_KINDS, pickerValue, type CatalogueKind } from "./edit.ts";

/** The Catalogue kind a picker's form field key picks, or null. */
const kindOfField = (key: string): CatalogueKind | null =>
  (Object.keys(CATALOGUE_KINDS) as CatalogueKind[]).find((k) => CATALOGUE_KINDS[k].field === key) ?? null;


const normalise = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/** The choices for one of the editor's pickers, or null when `key` is not one of them. */
export async function editorOptions(host: Host, key: string, q: string): Promise<Option[] | null> {
  const kind = kindOfField(key);
  if (!kind) return null;
  const text = q.trim();
  if (!text) return [];
  const apiKey = await readApiKey(host).catch(() => null);
  if (!apiKey) return [];
  return catalogueOptions(stashdbFor(host, apiKey), kind, text).catch(() => [] as Option[]);
}

/**
 * The search's records with the one of exactly that name first, which the search's first page can
 * miss behind alias matches. Both are asked at once: the client sends them in one `fetchMany`
 * (`stashdbFor`, `batchingFetch`).
 */
async function withExact<T extends { id: string }>(search: Promise<T[]>, named: Promise<(T | null)[]>): Promise<T[]> {
  const [list, [exact]] = await Promise.all([search, named.catch(() => [null])]);
  return exact && !list.some((x) => x.id === exact.id) ? [exact, ...list] : list;
}

async function catalogueOptions(db: StashDB, kind: CatalogueKind, text: string): Promise<Option[]> {
  const input = { page: 1, per_page: MAX_OPTIONS, sort: "NAME", direction: "ASC" as const, names: text };
  const top = (list: Option[]) => ranked(text, list).slice(0, MAX_OPTIONS);
  const words = normalise(text);
  if (kind === "performer") {
    const { performers } = await db.performers(input);
    return top(
      performers.map((p) => {
        const alias = normalise(p.name).includes(words) ? undefined : (p.aliases ?? []).find((a) => normalise(a).includes(words));
        const hint = [p.disambiguation, alias ? `Also ${alias}` : null].filter(Boolean).join("; ");
        return { value: pickerValue(p), label: p.name, ...(hint ? { hint } : {}) };
      }),
    );
  }
  if (kind === "tag") {
    const tags = await withExact(db.tags(input).then((r) => r.tags), db.tagsNamed([text]));
    return top(tags.map((t) => ({ value: pickerValue(t), label: t.name, ...(t.description ? { hint: t.description.slice(0, 120) } : {}) })));
  }
  const studios = await withExact(db.studios(input).then((r) => r.studios), db.studiosNamed([text]));
  return top(studios.map((s) => ({ value: pickerValue(s), label: s.name, ...(s.parent ? { hint: `Part of ${s.parent.name}` } : {}) })));
}

