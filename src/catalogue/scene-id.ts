// Scene ids: a StashDB Scene's is StashDB's UUID; a ThePornDB Scene's is `tpdb-` and ThePornDB's
// UUID; a Local Scene's is minted here (local library, ticket 01). An id says its own source
// (`sourceOfId`), so stored StashDB ids stay bare and nothing written before is rewritten
// (ADR-0008). A ThePornDB Studio's, Performer's and Tag's ids carry the same prefix.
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

export const THEPORNDB_PREFIX = "tpdb-";
/** `t`, `p` and `b` are not hex digits, so a ThePornDB id never reads as a StashDB UUID either. */
const THEPORNDB = /^tpdb-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** ThePornDB's id for a Scene, Performer, Studio or Tag, as the plugin keeps it: `tpdb-<uuid>`. */
export const isThePornDbId = (id: string): boolean => THEPORNDB.test(id);

/** ThePornDB's own UUID in a `tpdb-` id, lower-cased: ids are kept lower-cased, but one may come in from a Viewer's request as typed. */
export const thePornDBUuidOf = (id: string): string => id.slice(THEPORNDB_PREFIX.length).toLowerCase();

/** The plugin's id for ThePornDB's own UUID. */
export const thePornDbId = (uuid: string): string => THEPORNDB_PREFIX + uuid.toLowerCase();

/** A Performer's, Studio's or Tag's id at a source. A bare name, which a Tag carries while no id is known for it, is none. */
export const isSourceId = (id: string): boolean => isStashDbId(id) || isThePornDbId(id);

/**
 * Which source an id is from, by its prefix alone: `local-` a Local Scene, `tpdb-` ThePornDB, and
 * anything else StashDB's (the test doubles' StashDB ids are not UUIDs, so no shape is asked of it).
 */
export function sourceOfId(id: string): "stashdb" | "theporndb" | "local" {
  if (id.startsWith(LOCAL_SCENE_PREFIX)) return "local";
  if (id.toLowerCase().startsWith(THEPORNDB_PREFIX)) return "theporndb";
  return "stashdb";
}

/** A Scene id of any source: what the adapter's Scene routes and personal mutations accept. */
export const isSceneId = (id: string): boolean => isStashDbId(id) || isThePornDbId(id) || isLocalSceneId(id);
