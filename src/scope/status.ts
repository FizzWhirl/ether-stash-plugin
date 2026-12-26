// The Status page's rows on StashDB's Scope and the removal task (#70, spec
// docs/stashdb-scopes/spec.md, "Status page"): the Scope with the Scenes in it, the Scenes
// Viewers looked up, those removed in the last pass, those due to leave (what the next pass removes, and how
// many more go later), and a pass's progress while one
// runs. The removal task counts them as it walks (`removal.ts`); the page reads `scope/state` alone
// (one small key) and the settings.

import { scopeIn, scopeNarrowed, yearMissing, type StashDbScope } from "../catalogue/scope.ts";
import type { Host } from "../host.ts";
import { count, n } from "../numbers.ts";
import { relative, row, type Row } from "../status/view.ts";
import { readScopeState } from "./removal.ts";

const scenes = (k: number) => count(k, "Scene");
const untouched = (k: number) => count(k, "untouched Scene");
const sameScope = (a: StashDbScope | null | undefined, b: StashDbScope | null) => JSON.stringify(a ?? null) === JSON.stringify(b);

function scopeName(scope: StashDbScope): string {
  if (scope.kind === "whole") return "The whole of StashDB";
  if (scope.kind === "fromYear") return `From ${scope.year} on`;
  return scope.days === 0 ? "Last 0 days (none)" : `Last ${n(scope.days)} day${scope.days === 1 ? "" : "s"}`;
}

/** The last walk of every StashDB Scene in the Scope: when it finished, and the Scenes it wrote. */
export interface Built {
  at: number;
  scenes: number;
}

/**
 * StashDB's Scope as a row (`stashdb`: the install has StashDB's key), then the removal task's
 * figures from its last pass and the pass under way. `inEther`, Ether's count, sizes a first pass;
 * `built` stands for the Scenes in the Scope until a pass has counted them since.
 */
export async function scopeRows(host: Host, settings: Record<string, unknown> | null, opts: { stashdb: boolean; inEther?: number; built?: Built }, now: number): Promise<{ scope: Row[]; removal: Row[] }> {
  const state = await readScopeState(host).catch(() => null);
  const scope = settings ? scopeIn(settings) : null;
  const last = state?.last;
  const out: { scope: Row[]; removal: Row[] } = { scope: [], removal: [] };
  if (opts.stashdb && settings) {
    if (scope === null) out.scope.push(row("scope", "StashDB's Scope", yearMissing(settings) ? "From a year on, with no year set: nothing is built until it is" : "Not chosen: nothing is built until it is", "warning"));
    else {
      // The Scenes in it, as the last pass counted them, while the Scope is still the one it walked; a
      // build finished since says it better.
      const byPass = last?.inScope !== undefined && sameScope(state?.applied, scope) ? last.inScope : undefined;
      const inScope = opts.built && opts.built.at > (last?.endedAt ?? 0) ? opts.built.scenes : byPass;
      const counted = (scope.kind === "fromYear" || (scope.kind === "recent" && scope.days > 0)) && inScope !== undefined ? `: ${scenes(inScope)}` : "";
      out.scope.push(row("scope", "StashDB's Scope", scopeName(scope) + counted));
    }
  }
  const pass = state?.pass;
  if (pass) {
    const narrowing = state.applied !== undefined && scopeNarrowed(state.applied, pass.scope ?? null);
    const total = last?.read ?? opts.inEther;
    const read = `${n(pass.read)}${total !== undefined && total > pass.read ? ` of about ${n(total)}` : ""} read`;
    out.removal.push(row("pass", "Removing untouched Scenes", `${narrowing ? "Narrowing the Scope" : "Under way"}: ${read}, ${pass.removed > 0 ? `${scenes(pass.removed)} removed` : "none removed yet"}`));
  }
  if (last) {
    if (last.lookedUp !== undefined) out.removal.push(row("looked-up", "Looked up by Viewers", `${n(last.lookedUp)} (counted ${relative(last.endedAt, now)})`));
    out.removal.push(row("removed", "Removed in the last pass", `${last.removed > 0 ? scenes(last.removed) : "None"} (${relative(last.endedAt, now)})`));
    const due = last.due ?? 0;
    // What the next pass removes: listed and past its last day by then; it waits for each Viewer
    // whose app was used this week to have read it (`ether-touches.ts`). The rest go later.
    const next = last.next ?? 0;
    if (due > 0) {
      const later = due - next;
      const value = next > 0 ? `${untouched(next)} at the next pass, after each recent Viewer's next visit${later > 0 ? `; ${n(later)} more later` : ""}` : `${untouched(due)}, after the next pass`;
      out.removal.push(row("due", "Due to leave", value));
    }
  }
  return out;
}
