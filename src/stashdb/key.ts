// The StashDB API key and a client with it: a module of its own, so the parts that only need to
// know whether StashDB can be asked (ThePornDB's gap fill, its Tags, the sources, What to import's
// pickers) do not pull in the catalogue job.

import type { Host } from "../host.ts";
import { batchingFetch } from "../http-many.ts";
import { readSecret } from "../secret.ts";
import { createStashDB, type StashDB } from "./client.ts";

/** The secret's name is the settings field's key (Ether derives it), and must be declared. */
export const API_KEY_SECRET = "stashdbApiKey";

/** The saved API key, or null when none is saved (the state every install starts in). Throws when Ether cannot tell. */
export const readApiKey = (host: Host): Promise<string | null> => readSecret(host, API_KEY_SECRET);

/**
 * A StashDB client over Ether's HTTP. Requests started together (a `Promise.all` of reads: a page
 * of the Viewer's own Performers, the home counts, names by id) go to Ether as one
 * `http.fetchMany` call (`batchingFetch`).
 */
export function stashdbFor(host: Host, apiKey: string): StashDB {
  return createStashDB({ fetch: batchingFetch(host.http), apiKey });
}
