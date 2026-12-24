// The task "ThePornDB Scenes into StashDB" takes turns with ThePornDB's sync, and with the removal of
// untouched Scenes (`scope/removal.ts`). Background work never steps two tasks at once, but Run now can
// step one beside it (`work/claim.ts`), and each pair reads and writes the same held Scenes: a Scene
// judged untouched and then Merged into would be removed with the ThePornDB Scene hidden. The sync and
// the removal need no turns between them. Each writes its own mark (`theporndb/turn/<who>`) before it
// reads the other's, as the claim does: of two at once, at most one steps; the other waits `TURN_WAIT_MS`.

import type { Host } from "../host.ts";
import { STEP_STALE_MS } from "../work/claim.ts";

export type Turn = "sync" | "merge" | "removal";
/** Whose step each never steps beside. */
const BESIDE: Record<Turn, Turn[]> = { sync: ["merge"], merge: ["sync", "removal"], removal: ["merge"] };
const turnKey = (who: Turn) => `theporndb/turn/${who}`;
/** How long the one that waits waits before asking again. */
export const TURN_WAIT_MS = 10_000;

/** Take `who`'s turn: false (and nothing kept) while a step it never steps beside is under way. */
export async function takeTurn(host: Host, who: Turn, now: number): Promise<boolean> {
  await host.kv.put(turnKey(who), String(now + STEP_STALE_MS));
  for (const other of BESIDE[who]) {
    if (Number((await host.kv.get(turnKey(other))) ?? 0) <= now) continue;
    await host.kv.delete(turnKey(who));
    return false;
  }
  return true;
}

/** `who`'s step is over. */
export async function endTurn(host: Host, who: Turn): Promise<void> {
  await Promise.resolve(host.kv.delete(turnKey(who))).catch(() => undefined);
}
