// What rule (f) knows about a StashDB Scene.

import type { StashScene } from "../stashdb/client.ts";
import type { SceneFacts } from "./rule-f.ts";

/**
 * The other names a Scene's Studio goes by: its aliases, its parent Studio and the parent's
 * aliases. Measured on the 358 labelled release names (docs/research/release-matching.md):
 * the parent finds 2 more releases (317 → 319) and none wrongly; the aliases change nothing
 * there but cost nothing. And, for a Studio named after its parent (`Vixen Media Group -
 * Intimates`), its sister Studios: 3 of 4 such Scenes were found and refused without them
 * (2026-11-28).
 */
export function studioAliases(scene: StashScene): string[] {
  const studio = scene.studio;
  if (!studio) return [];
  const names = [...(studio.aliases ?? [])];
  // A Studio named after its parent is released under its sister Studios' names (`parent.sisters`,
  // filled by the StashDB client for such a Studio only; docs/research/release-matching.md,
  // "Studio names release names do not follow").
  if (studio.parent) names.push(studio.parent.name, ...(studio.parent.aliases ?? []), ...(studio.parent.sisters ?? []));
  return [...new Set(names.filter((n) => n.trim() !== "" && n !== studio.name))];
}

/**
 * Every name a Scene's performers may appear under in a release: each performer's StashDB name,
 * the name they performed as in this Scene (`as`), and their aliases of two or more words.
 *
 * Measured on the 358 labelled release names: the performing-as names find 5 more releases
 * (322 → 327, e.g. "Anna L" for Anna Ralphs at Hegre) and none wrongly. All aliases found the
 * same 5, but half of them are single first names, which over a whole catalogue would let a
 * first name and a nearby date stand in for an identity; aliases of two or more words found 2 of
 * the 5 on their own.
 */
const TWO_WORDS = /\S\s+\S/;

export function performerNames(scene: StashScene): string[] {
  const names: string[] = [];
  for (const { as, performer } of scene.performers) {
    names.push(performer.name);
    if (as) names.push(as);
    // Two or more words: whitespace between two other characters (a test, not a split: cheaper in QuickJS).
    for (const alias of performer.aliases ?? []) if (TWO_WORDS.test(alias)) names.push(alias);
  }
  const seen = new Set<string>();
  return names.filter((name) => {
    const key = name.trim().toLowerCase();
    if (key === "" || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The names a Scene credits its performers under where they differ from their StashDB names
 * (`[name, as]`, e.g. a performer who has since changed name): releases of the time use them.
 */
export function creditedAs(scene: StashScene): [string, string][] {
  const out: [string, string][] = [];
  for (const { as, performer } of scene.performers) {
    const credited = as?.trim();
    if (credited && credited.toLowerCase() !== performer.name.trim().toLowerCase() && !out.some(([n]) => n === performer.name)) out.push([performer.name, credited]);
  }
  return out;
}

export function sceneFacts(scene: StashScene): SceneFacts {
  return {
    title: scene.title ?? "",
    studio: scene.studio?.name ?? null,
    date: scene.release_date ?? scene.production_date,
    performers: performerNames(scene),
    credited: [...new Set(scene.performers.map(({ performer }) => performer.name.trim()).filter((n) => n !== ""))],
    studioAliases: studioAliases(scene),
    code: scene.code,
    creditedAs: creditedAs(scene),
    ...(scene.sceneType === "Movie" ? { movie: { timed: !!scene.duration } } : {}),
  };
}
