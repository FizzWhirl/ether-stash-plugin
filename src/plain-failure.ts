// A failure in plain words: what the Owner reads on Status, in a toast or in set-up, and what a
// Viewer reads in an app. An error's own text (a Go error with an address in it, an HTTP status, a
// storage refusal) is for whoever tracks it down: Diagnostics shows a sync's in full, and the
// add-on's log any other (`logJobRun`).
//
// Read from the text where the error itself is gone: a sync's last error is stored as text, by
// `StashDBError` and `ThePornDBError` (`stashdb/client.ts`, `theporndb/client.ts`).

import type { Host } from "./host.ts";
import { logJobRun } from "./job-reply.ts";
import { StashDBError } from "./stashdb/client.ts";
import { StorageFull } from "./storage.ts";
import { ThePornDBError } from "./theporndb/client.ts";

export const errorText = (caught: unknown): string => (caught instanceof Error ? caught.message : String(caught));

/** What happened, as a sentence without its full stop, and whether the source gave no answer at all. */
export interface PlainFailure {
  words: string;
  /** StashDB or ThePornDB did not answer: nothing to fix, it is asked again. */
  noAnswer: boolean;
}

/** The refusals and time-outs that are Ether's, for the Owner. */
function etherWords(text: string): string | null {
  if (/quota exceeded|storage is full/i.test(text)) return "The add-on's storage is full";
  if (/deadline|timeout|timed out|canceling statement/i.test(text)) return "Ether took too long to answer";
  return null;
}

/** A failure as the Owner reads it. `failure`: the kind stored beside the text, where there is one. */
export function plainFailure({ message, failure }: { message: string; failure?: string }): PlainFailure {
  const text = message.replace(/\.+$/, "");
  // Its own words already (`readSettings`, `readSecret`).
  if (text.startsWith("Ether could not read")) return { words: text, noAnswer: false };
  const source = failure === "ether" ? null : (/^(StashDB|ThePornDB)\b/.exec(text)?.[1] ?? null);
  if (!source) return { words: etherWords(text) ?? "Something went wrong in the add-on", noAnswer: false };
  // Its own words already, with where the key is saved (`THEPORNDB_KEY_REJECTED`).
  if (failure === "key_rejected" || /^\w+ rejected the API/.test(text)) return { words: text, noAnswer: false };
  if (/^\w+ answered HTTP 403$/.test(text)) return { words: `${source} refused the request`, noAnswer: false };
  if (failure === "unreachable" || /^\w+ (unreachable\b|answered HTTP (429|5\d\d)$)/.test(text)) return { words: `${source} did not answer`, noAnswer: true };
  return { words: `${source} sent an answer the add-on could not read`, noAnswer: false };
}

/** What was caught, as the Owner reads it; its own text goes to the add-on's log, as `<doing>: <text>`. */
export function plainCaught(host: Pick<Host, "log">, doing: string, caught: unknown): PlainFailure {
  logJobRun(host, doing, errorText(caught));
  const failure = caught instanceof StashDBError || caught instanceof ThePornDBError ? caught.failure : undefined;
  return plainFailure({ message: errorText(caught), ...(failure ? { failure } : {}) });
}

/** What was caught, as a Viewer reads it in an app: they can only wait, or ask the Owner. */
export function viewerWords(host: Pick<Host, "log">, doing: string, caught: unknown): string {
  logJobRun(host, doing, errorText(caught));
  // Written for a Viewer already, and it says that the change was lost.
  if (caught instanceof StorageFull) return caught.message;
  if (caught instanceof StashDBError || caught instanceof ThePornDBError) {
    const source = caught instanceof StashDBError ? "StashDB" : "ThePornDB";
    if (caught.failure === "key_rejected") return `${source} refused this server's key. Ask the person who runs it to check it.`;
    if (caught.failure === "paced" || caught.failure === "cooling_down") return "ThePornDB is busy. Try again in a minute.";
    return `${source} is not answering right now, so this cannot be shown. Scenes still browse and play.`;
  }
  const ether = etherWords(errorText(caught));
  if (ether?.startsWith("Ether")) return "The server took too long to answer. Try again in a minute.";
  if (ether) return "This server's storage is full. Ask the person who runs it to check the add-on's Status page.";
  return "Something went wrong on this server. If it happens again, ask the person who runs it to check the add-on's log.";
}
