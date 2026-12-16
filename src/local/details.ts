// A Local Scene's details and their Guessed marks (spec: "Local Scenes"; grilling decision 8).
//
// When a Local Scene is made, its title (the file name), date, Studio and Performers are filled in
// (`auto-fill.ts`) and each one filled is **Guessed** until the owner confirms or changes it (the
// console editor, ticket 12, `edit.ts`, writes here and clears the marks). Duration and resolution are not
// guesses: the probe measured them, so they carry no mark.
//
// The details are kept here, by Local Scene id, and the Scene's item is built from them, so a
// rescan (a changed file, a copy, a later scan of the same contents) never guesses again: what is
// stored, confirmed or Guessed, stays. They are grouped into 256 keys by an FNV-1a hash of the id
// (`local/details/a3`), as the file records are.
//
// The owner sees the marks in Ether's console as the item field `guessed` (installed forever,
// ticket 06): one value per Guessed detail, left out when none is.

import type { KvService } from "../host.ts";
import type { Named } from "./auto-fill.ts";
import { fnvBucket, parse } from "./store.ts";

/**
 * A detail filled for the owner, and so marked Guessed: by auto fill (title, date, Studio,
 * Performers), or copied from a Scene StashDB deleted (all six, `deleted.ts`).
 */
export type Guess = "title" | "date" | "details" | "studio" | "performers" | "tags";

/** The item field that shows the Guessed details in Ether's console. */
export const GUESSED_FIELD = "guessed";
/** Each Guessed detail as the console shows it. */
export const GUESS_LABEL: Record<Guess, string> = { title: "Title", date: "Date", details: "Details", studio: "Studio", performers: "Performers", tags: "Tags" };

export interface LocalSceneDetails {
  title: string;
  /** `YYYY-MM-DD`. */
  date?: string;
  studio?: Named;
  performers: Named[];
  /** The description: the owner's own (the console editor), or a deleted StashDB Scene's (Guessed). */
  details?: string;
  /** Catalogue Tags the owner chose, or a deleted StashDB Scene's (Guessed); auto fill never sets any. */
  tags?: Named[];
  /** The details still Guessed, in `GUESS_LABEL` order. */
  guessed: Guess[];
  /** When an editor last changed them (ms): StashFlow's `updated_at`. */
  editedAt?: number;
}

const DETAILS = "local/details/";
const bucketOf = (sceneId: string) => DETAILS + fnvBucket(sceneId.toLowerCase());

type Bucket = Record<string, LocalSceneDetails>;

export class LocalSceneDetailsStore {
  private readonly kv: KvService;
  constructor(kv: KvService) {
    this.kv = kv;
  }

  async get(sceneId: string): Promise<LocalSceneDetails | null> {
    return parse<Bucket>(await this.kv.get(bucketOf(sceneId)))[sceneId] ?? null;
  }

  /** Every Local Scene's details, by id, reading each of the (at most 256) keys once. */
  async all(): Promise<[string, LocalSceneDetails][]> {
    const out: [string, LocalSceneDetails][] = [];
    for (const key of (await this.kv.list(DETAILS)) ?? []) out.push(...Object.entries(parse<Bucket>(await this.kv.get(key))));
    return out;
  }

  async put(sceneId: string, details: LocalSceneDetails): Promise<void> {
    const key = bucketOf(sceneId);
    const bucket = parse<Bucket>(await this.kv.get(key));
    bucket[sceneId] = details;
    await this.kv.put(key, JSON.stringify(bucket));
  }

  /** Forget a Local Scene's details (it was folded into a StashDB Scene, whose details win). */
  async delete(sceneId: string): Promise<void> {
    const key = bucketOf(sceneId);
    const bucket = parse<Bucket>(await this.kv.get(key));
    if (!(sceneId in bucket)) return;
    delete bucket[sceneId];
    if (Object.keys(bucket).length > 0) await this.kv.put(key, JSON.stringify(bucket));
    else await this.kv.delete(key);
  }
}
