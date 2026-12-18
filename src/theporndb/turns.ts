// ThePornDB's sync and the task "ThePornDB Scenes into StashDB" take turns. Background work never
// steps two tasks at once, but Run now can step one beside it (`work/claim.ts`), and the two read and
// write the same held Scenes. Each writes its own mark (`theporndb/turn/<who>`) before it reads the
// other's, as the claim does: of two at once, at most one steps; the other waits `TURN_WAIT_MS`.

import type { Host } from "../host.ts";
import { STEP_STALE_MS } from "../work/claim.ts";

export type Turn = "sync" | "merge";
const turnKey = (who: Turn) => `theporndb/turn/${who}`;
/** How long the one that waits waits before asking again. */
export const TURN_WAIT_MS = 10_000;

/** Take `who`'s turn: false (and nothing kept) while the other's step is under way. */
export async function takeTurn(host: Host, who: Turn, now: number): Promise<boolean> {
  await host.kv.put(turnKey(who), String(now + STEP_STALE_MS));
  const other = Number((await host.kv.get(turnKey(who === "sync" ? "merge" : "sync"))) ?? 0);
  if (other > now) {
    await host.kv.delete(turnKey(who));
    return false;
  }
  return true;
}

/** `who`'s step is over. */
export async function endTurn(host: Host, who: Turn): Promise<void> {
  await Promise.resolve(host.kv.delete(turnKey(who))).catch(() => undefined);
}
