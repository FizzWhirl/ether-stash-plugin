// Performers' birth dates for a Scene's page (2026-11-23).
//
// StashFlow shows each Performer's age on the Scene's date beside their name, on the Scene's own
// page (`scene_performer_title.dart`, `ageAtSceneYear`), worked out from the Performer's
// `birthdate` on the Scene. The stored item keeps only the Performers' ids and names, so the dates
// are read when a Scene is opened, each from the Performer's own source, and remembered for a
// week. A lookup that fails leaves that Performer's date empty: the name still shows, without an age.
//
// - **StashDB's Performers:** each one's page, together, in one host call (`http.fetchMany`
//   through the StashDB client).
// - **ThePornDB's Performers** (#39): ThePornDB's record of the Scene, one request at once
//   (`getNow`: a Viewer is waiting), names each Performer with their birthday
//   (`birthDateOf`). A Performer paired with StashDB's is named on the Scene by StashDB's id, so
//   StashDB's birth date is theirs. A Local Scene's Performers have none.

import { sourceOfId, thePornDBUuidOf } from "../catalogue/scene-id.ts";
import type { Host } from "../host.ts";
import type { StashDB } from "../stashdb/client.ts";
import { instanceMemory } from "../instance-memory.ts";
import type { TpdbScene } from "../theporndb/client.ts";
import { keptListOf } from "../theporndb/keep.ts";
import { readThePornDBKey, thePornDBFor } from "../theporndb/key.ts";
import { sceneFromThePornDB } from "../theporndb/source.ts";

/** How long a birth date (or its absence) is remembered. */
export const BIRTH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const knownOf = instanceMemory(() => new Map<string, { at: number; birth: string | null }>());

/**
 * Each id's birth date (`YYYY`, `YYYY-MM` or `YYYY-MM-DD`), or null when unknown: StashDB's ids
 * asked of `db` (none without it), ThePornDB's read from the ThePornDB Scene `sceneId`'s record.
 */
export async function birthDates(host: Host, db: StashDB | null, sceneId: string, ids: string[], now = Date.now()): Promise<Map<string, string | null>> {
  const known = knownOf(host);
  const out = new Map<string, string | null>();
  const ask: string[] = [];
  for (const id of ids) {
    const kept = known.get(id);
    if (kept && now - kept.at < BIRTH_TTL_MS) out.set(id, kept.birth);
    else ask.push(id);
  }
  const remember = (id: string, birth: string | null) => {
    known.set(id, { at: now, birth });
    out.set(id, birth);
  };
  const fromStashDb = db ? ask.filter((id) => sourceOfId(id) === "stashdb") : [];
  const answers = await Promise.all(fromStashDb.map((id) => db!.performer(id).catch(() => undefined)));
  // A failed lookup is not remembered: asked again next time.
  fromStashDb.forEach((id, i) => answers[i] !== undefined && remember(id, answers[i]?.birth_date ?? null));
  if (ask.some((id) => sourceOfId(id) === "theporndb") && sourceOfId(sceneId) === "theporndb") {
    for (const { performer } of (await thePornDBSceneNow(host, sceneId))?.performers ?? []) {
      if (sourceOfId(performer.id) === "theporndb" && ask.includes(performer.id)) remember(performer.id, performer.birth_date ?? null);
    }
  }
  if (known.size > 5000) known.clear();
  return out;
}

/** ThePornDB's record of a kept Scene, asked at once; null without a token, or when it fails. */
async function thePornDBSceneNow(host: Host, sceneId: string) {
  try {
    const token = await readThePornDBKey(host);
    if (!token) return null;
    const found = await thePornDBFor(host, token).getNow<{ data?: TpdbScene }>(`/${await keptListOf(host, sceneId)}/${thePornDBUuidOf(sceneId)}`);
    return found?.data?.id ? sceneFromThePornDB(found.data) : null;
  } catch {
    return null;
  }
}
