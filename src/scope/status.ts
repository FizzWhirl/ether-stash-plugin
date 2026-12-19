// The Status page's rows on StashDB's Scope and the removal task (#70, spec
// docs/stashdb-scopes/spec.md, "Status page"): the Scope with the Scenes in it, the Scenes looked up
// and kept, those removed in the last pass, those due to leave, and a pass's progress while one
// runs. The removal task counts them as it walks (`removal.ts`); the page reads `scope/state` alone
// (one small key) and the settings.

import { scopeIn, scopeNarrowed, type StashDbScope } from "../catalogue/scope.ts";
import type { Host } from "../host.ts";
import { n } from "../numbers.ts";
import { relative, row, type Row } from "../status/view.ts";
import { readScopeState } from "./removal.ts";

const scenes = (k: number) => `${n(k)} Scene${k === 1 ? "" : "s"}`;
const sameScope = (a: StashDbScope | null | undefined, b: StashDbScope | null) => JSON.stringify(a ?? null) === JSON.stringify(b);

function scopeName(scope: StashDbScope): string {
  if (scope.kind === "whole") return "The whole of StashDB";
  if (scope.kind === "fromYear") return `From ${scope.year} on`;
  return `Recent days only: ${scope.days === 0 ? "none" : `${n(scope.days)} day${scope.days === 1 ? "" : "s"}`}`;
}

/**
 * StashDB's Scope as a row (`stashdb`: the install has StashDB's key), then the removal task's
 * figures from its last pass and the pass under way. `inEther`, Ether's count, sizes a first pass.
 */
export async function scopeRows(host: Host, settings: Record<string, unknown> | null, opts: { stashdb: boolean; unchosen: boolean; inEther?: number }, now: number): Promise<{ scope: Row[]; removal: Row[] }> {
  const state = await readScopeState(host).catch(() => null);
  const scope = settings ? scopeIn(settings) : null;
  const last = state?.last;
  const out: { scope: Row[]; removal: Row[] } = { scope: [], removal: [] };
  if (opts.stashdb && settings) {
    if (opts.unchosen || scope === null) out.scope.push(row("scope", "StashDB's Scope", "Not chosen: nothing is built until it is", "warning"));
    else {
      // The Scenes in it, as the last pass counted them, while the Scope is still the one it walked.
      const counted = scope.kind !== "whole" && last?.inScope !== undefined && sameScope(state?.applied, scope) ? `${scope.kind === "fromYear" ? ":" : ","} ${scenes(last.inScope)}` : "";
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
    if (last.lookedUp !== undefined) out.removal.push(row("looked-up", "Scenes looked up and kept", n(last.lookedUp)));
    out.removal.push(row("removed", "Removed in the last pass", `${last.removed > 0 ? scenes(last.removed) : "None"} (${relative(last.endedAt, now)})`));
    const due = last.due ?? 0;
    const listed = last.listed ?? due;
    if (due > 0)
      out.removal.push(
        row("due", "Due to leave", listed >= due ? `${n(due)} untouched Scene${due === 1 ? "" : "s"}, at the next pass` : `${n(listed)} of ${n(due)} untouched Scenes at the next pass; the rest after, ${n(listed)} a day`),
      );
  }
  return out;
}
