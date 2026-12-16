// Scene ids: a StashDB Scene's is StashDB's UUID; a Local Scene's is minted here (local library,
// ticket 01).
//
// **A Local Scene id is `local-` and its first Local file's MD5** (32 lower-case hex digits),
// minted once when the Local Scene is made and never changed, even if that file goes. A file the
// scan read only by its oshash (#133) gives sixteen 0s and its oshash instead (`localSceneIdOf`). `l`, `o`
// and the second `l` are not hex digits, so it can never look like a StashDB UUID, and at 38
// characters it fits Ether's external-id rule (`^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$`,
// `internal/plugins/host_kinds.go`). The item's `stashId` field holds it too: that field is the
// Scene's id as the adapter reads a Scene back (Ether has no get-by-id), whatever its source.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MD5 = /^[0-9a-f]{32}$/i;

export const LOCAL_SCENE_PREFIX = "local-";
const LOCAL = /^local-[0-9a-f]{32}$/;

/** The Local Scene id for a file with this MD5. Throws on anything that is not an MD5. */
export function localSceneId(md5: string): string {
  if (!MD5.test(md5)) throw new Error(`not an MD5: ${md5}`);
  return LOCAL_SCENE_PREFIX + md5.toLowerCase();
}

export const isLocalSceneId = (id: string): boolean => LOCAL.test(id);

/** StashDB's id for a Scene, Performer, Studio, Tag or image. */
export const isStashDbId = (id: string): boolean => UUID.test(id);

/** A Scene id of either kind: what the adapter's Scene routes and personal mutations accept. */
export const isSceneId = (id: string): boolean => isStashDbId(id) || isLocalSceneId(id);
