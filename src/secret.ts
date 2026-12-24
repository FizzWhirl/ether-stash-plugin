// The add-on's saved keys, as Ether answers for them.

import type { Host } from "./host.ts";

/** Why, without a full stop: a sentence is built around it. */
export const reasonOf = (caught: unknown): string => (caught instanceof Error ? caught.message : String(caught)).replace(/\.+$/, "");

/**
 * A saved key, or null when none is saved. Ether throws for both: "secret <name> is not saved"
 * (`secretFromSettings`, `internal/plugins/host.go`, v0.4.2-beta.10), and its database's own error
 * when it cannot tell. Only the first means no key; the second throws here, so a busy moment never
 * passes for a key the Owner removed, which clears what was made with it.
 */
export async function readSecret(host: Pick<Host, "secret">, name: string): Promise<string | null> {
  let value: unknown;
  try {
    value = await host.secret?.get(name);
  } catch (caught) {
    if (/\bis not saved\b/.test(reasonOf(caught))) return null;
    throw new Error(`Ether could not read the saved key (${reasonOf(caught)}). Try again in a minute.`, { cause: caught });
  }
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** Whether a key is saved, for what only tells the Owner or a Viewer so: one that cannot be read is, never "add your key". */
export const isSaved = (key: Promise<string | null>): Promise<boolean> => key.then((k) => k !== null, () => true);
