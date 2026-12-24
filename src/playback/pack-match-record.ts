// Which Scene a Favourite's Match gave each file of a Pack (pack-favourites-match, tickets 03, 05).
//
// One kv key a Pack (`pack-fav/files/<keptKey>`): each file the in-pack rule Matched to a
// Favourite's Scenes, with the best score and the Scene it went to, or 0 for an even tie. Every
// Match of the Pack, for any Favourite, and for Scenes a Favourite gained later, is weighed against
// it (`weighMatch` in `pack-matching.ts`, ticket 05), as if all had been Matched at once, and its
// changes kept once the Scenes are written. Read when a Scene's Pack file is found the wrong length
// (`applyVerdict`, `verdict.ts`): for a Scene the Match gave one of the Pack's files, the Pack's next file is
// never one it gave another Scene or left tied; with none left the Pack is put aside for the
// Scene, and Play decides later.
//
// **Decided before written.** A Match's Scenes are written over several calls, and any of them may
// be rechecked in between, its file found the wrong length. So a Match's changes are kept as
// pending (`pack-fav/pending/<keptKey>`, `notePendingMatch`) before any of its Scenes is written,
// and read with the record wherever a wrong length's next file is chosen (`readPackFileOwners`): a
// Scene never takes as its next file one the Match gave another Scene not yet written.
// The record itself takes them once the Scenes are written (`updatePackFileMatch`, which drops the
// pending ones): a pass lost before then weighs the Match again against the record as it was, and
// writes the same Scenes. A Scene given a file in either (one whose file a pending change takes
// still holds it) is barred from every file the two together give another Scene or leave tied. An
// un-starred Favourite's stopped pass drops the pending changes its passes left (`dropPendingOf`).
//
// A file is named by its index (`packFileId`), and a file inside an archive set by its index and a
// hash of its path too: the set's files share one index, as the Release store keys them.

import type { Host } from "../host.ts";
import { isKeyed, kvRecords } from "../kv-records.ts";
import { readJSON } from "../storage.ts";
import { hashText, type Candidate } from "./search.ts";

const PREFIX = "pack-fav/files/";
const PENDING_PREFIX = "pack-fav/pending/";

/** A Pack file's name in a Match: its index, and inside an archive set its path's hash too. */
export const packFileId = (f: { index: number; path: string; insideArchive?: boolean }): string => (f.insideArchive ? `${f.index}|${hashText(f.path)}` : String(f.index));

/** The `packFileId` of a Pack's file chosen on a Release (`withFile`); null for a Release with no file. */
export const packFileIdOf = (c: Candidate): string | null =>
  c.fileIndex === undefined ? null : packFileId({ index: c.fileIndex, path: c.file ?? "", insideArchive: c.insideArchive === true });

/** A file's `packFileId` → the Scene id given it, or 0 for an even tie. */
export type PackFileOwners = Record<string, string | 0>;

/** A file's `packFileId` → the best score a Scene had for it, and the Scene given it (0 for an even tie). */
export type PackFileMatch = Record<string, [number, string | 0]>;

const matches = kvRecords<PackFileMatch>(isKeyed, () => ({}));

/** A Pack's record for a new Match to be weighed against. Throws when storage fails: weighed against none, it would take files from the Scenes that hold them. */
export const matchToWeigh = (host: Pick<Host, "kv">, packKey: string): Promise<PackFileMatch> => matches.read(host.kv, `${PREFIX}${packKey}`);

/** A Pack's record as a Play reads it: none when it cannot be read, as the Play goes on without it. */
export const readPackFileMatch = (host: Pick<Host, "kv">, packKey: string): Promise<PackFileMatch | null> =>
  readJSON<PackFileMatch>(host.kv, `${PREFIX}${packKey}`, isKeyed);

/** A Match's changes not yet written, and the Favourite (`kind:id`) whose pass decided them. */
interface Pending {
  f: string;
  m: PackFileMatch;
}

const pendings = kvRecords<Pending | null>((p) => isKeyed(p?.m), () => null);
const readPending = (host: Pick<Host, "kv">, packKey: string): Promise<Pending | null> =>
  readJSON<Pending>(host.kv, `${PENDING_PREFIX}${packKey}`, (p) => typeof p.m === "object" && p.m !== null);

/** Who holds a Pack's files: each file's Scene now, and every Scene a Match gave one of them. */
export interface PackFileHolders {
  /** Each file's Scene (0 for an even tie): the record, with a Match's pending changes over it. */
  owners: PackFileOwners;
  /** Every Scene given a file in the record or the pending changes: one a pending change took its file from still holds it until withdrawn. */
  scenes: Set<string>;
}

/** Which Scene each file went to: the record, with a Match's changes not yet written over it. */
export async function readPackFileOwners(host: Pick<Host, "kv">, packKey: string): Promise<PackFileHolders | null> {
  const record = await readPackFileMatch(host, packKey);
  const pending = (await readPending(host, packKey))?.m ?? null;
  if (!record && !pending) return null;
  const given = (m: PackFileMatch | null) => Object.values(m ?? {}).flatMap(([, owner]) => (owner === 0 ? [] : [owner]));
  const owners: PackFileOwners = Object.fromEntries(Object.entries({ ...record, ...pending }).map(([index, [, owner]]) => [index, owner]));
  return { owners, scenes: new Set([...given(record), ...given(pending)]) };
}

/** Keep a Match's changes as pending, before its Scenes are written: read by `readPackFileOwners`. `favourite` is the pass's. */
export async function notePendingMatch(host: Pick<Host, "kv">, packKey: string, changes: PackFileMatch, favourite: string): Promise<void> {
  await pendings.change(host.kv, `${PENDING_PREFIX}${packKey}`, (had) => ({ f: favourite, m: { ...had?.m, ...changes } }));
}

/**
 * Drop the pending changes a Favourite's passes decided and never wrote (an un-starred Favourite's
 * pass stopped, perhaps after a pass lost before it): no pass of it will write them now.
 */
export async function dropPendingOf(host: Pick<Host, "kv">, favourite: string): Promise<void> {
  for (const key of await host.kv.list(PENDING_PREFIX)) {
    const packKey = key.slice(PENDING_PREFIX.length);
    if ((await pendings.read(host.kv, key))?.f === favourite) await host.kv.delete(key);
  }
}

/** Overwrite some files' entries: a Match weighed against the record (`weighMatch`), its Scenes written. Drops the pending ones. */
export async function updatePackFileMatch(host: Pick<Host, "kv">, packKey: string, changes: PackFileMatch): Promise<void> {
  await matches.change(host.kv, `${PREFIX}${packKey}`, (had) => ({ ...had, ...changes }));
  await host.kv.delete(`${PENDING_PREFIX}${packKey}`);
}

/**
 * For a Scene a Match gave one of this Pack's files (in the record or pending), whether a file of
 * it is barred as its next file (given to another Scene, or tied); never for a Scene no Match gave
 * any of them.
 */
export function barredFor(holders: PackFileHolders | null, sceneId: string): (next: Candidate) => boolean {
  if (!holders || !holders.scenes.has(sceneId)) return () => false;
  const { owners } = holders;
  return (next) => {
    const id = packFileIdOf(next);
    const owner = id === null ? undefined : owners[id];
    return owner !== undefined && owner !== sceneId;
  };
}
