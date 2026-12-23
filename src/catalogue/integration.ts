// StashDB as a card on Ether's Integrations page (`ether.contributes.integrations`,
// Ether v0.3.33, `internal/plugins/content_integrations.go`; the `ether-plugins` skill's
// `integrations.md`). The card holds the StashDB API key (Ether shows it there, not in this
// add-on's settings), an
// on/off switch, Test connection, and the catalogue's size and last sync. Three things are the
// add-on's:
//
// - **On/off** is the setting `integration.stashdb.enabled`, which Ether works out per call and
//   forces off while no key is saved. While it is off the catalogue does not sync (`job.ts`,
//   `work-task.ts`); Play and the folder scan still ask StashDB. Ether deletes nothing.
// - **Test connection** POSTs to `TEST_ROUTE` with no body and shows only `{ok}`: a provider's
//   message can carry credentials, so Ether drops it. The add-on's own Test and Status page keep
//   explaining a failure.
// - **The status** Ether reads from this add-on's KV (`STATUS_KEY`): `{count, lastSync, health}`,
//   at most 1 KiB, `lastSync` RFC 3339 and not in the future. Written when a run starts
//   ("loading"), finishes ("ok") and stops on a failure ("error"); a run left under way when the
//   card is turned off reads "ok" again (`settleWhileOff`), since no job of Ether's corrects it.

import type { Host } from "../host.ts";
import { readMeta } from "../stash/counts.ts";

export const INTEGRATION_KEY = "stashdb";
export const ENABLED_SETTING = `integration.${INTEGRATION_KEY}.enabled`;
export const STATUS_KEY = `integration.${INTEGRATION_KEY}.status`;
/** The card's Test connection (`ContentIntegration.testRoute`: one segment after `setup/`). */
export const TEST_ROUTE = `/ether/v1/setup/${INTEGRATION_KEY}`;

/** Where the Owner saves, checks and turns off the StashDB key, as every sentence names it. */
export const KEY_PLACE = "StashDB's card on Ether's Integrations page";
/** Where the Owner saves and checks the ThePornDB token, as every sentence names it. */
export const THEPORNDB_KEY_PLACE = "ThePornDB's card on Ether's Integrations page";

/** Why the catalogue does not sync while the card is off. */
export const OFF_TEXT = `StashDB is turned off on ${KEY_PLACE}: the Catalogue does not sync until it is turned on again.`;

export type IntegrationHealth = "loading" | "ok" | "error";

/** Whether the card is on. Ether always sends the setting; a host without it (a test's) is on. */
export async function stashdbOn(host: Host): Promise<boolean> {
  try {
    return (await host.settings?.get())?.[ENABLED_SETTING] !== false;
  } catch {
    return true;
  }
}

/**
 * The card's status: the catalogue's Scenes (the Scene counts' tally in use), the last finished
 * sync, and `health`. Never fails its caller: the card is a view of the catalogue, not part of it.
 */
export async function publishStatus(host: Host, health: IntegrationHealth, lastSync: string | null): Promise<void> {
  try {
    const meta = await readMeta(host.kv).catch(() => null);
    const count = meta?.live?.scenes;
    const at = lastSync ? Date.parse(lastSync) : NaN;
    const status = {
      ...(typeof count === "number" && count >= 0 ? { count } : {}),
      ...(Number.isFinite(at) && at <= Date.now() ? { lastSync: new Date(at).toISOString() } : {}),
      health,
    };
    await host.kv.put(STATUS_KEY, JSON.stringify(status));
  } catch {
    // The next run writes it again.
  }
}

/**
 * The card turned off, or the Scope cleared, while a run was under way: its "loading" becomes "ok" (what the Catalogue
 * holds, as last synced). Read where the catalogue's want is, at most once a minute; writes only
 * then.
 */
export async function settleWhileOff(host: Host, lastSync: string | null): Promise<void> {
  try {
    const raw = await host.kv.get(STATUS_KEY);
    if (raw && (JSON.parse(raw) as { health?: unknown }).health === "loading") await publishStatus(host, "ok", lastSync);
  } catch {
    // The next run writes it again.
  }
}
