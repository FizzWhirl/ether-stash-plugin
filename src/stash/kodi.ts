// Kodi's Stash add-on (plugin.video.stash, github.com/gitgiggety/plugin.video.stash, read at
// f2cfe6b; plan §8 Phase 4).
//
// The add-on sends nine fixed documents (`test/fixtures/kodi-stash-addon-f2cfe6b.json`) with no
// `operationName`, named in camelCase (`query findScenes(…)`), where StashFlow names its own in
// PascalCase. So a Kodi request is known by its operation's name, and answered as the StashFlow
// operation that asks the same thing, with two changes Kodi needs:
//
// - **No null images.** The add-on hands `image_path` and `screenshot` straight to Kodi's artwork
//   (`setArt`) and appends `?apikey=` to them as strings; real Stash always sends a link there.
//   An empty string is what the add-on itself skips (`if image_path != ''`).
// - **Absolute stream links.** Kodi plays `paths.stream` as given, so its Scenes carry absolute
//   ticket links: `frontend.streamURL(…, {absolute: true})` prefixes the address Kodi used
//   (ether#772). Until 2026-11-25 the owner typed that address in a setting.
//
// **Signing in:** the add-on sends its key only as an `ApiKey` header, which Ether's adapter proxy
// drops (it reads Bearer or Basic, `frontendadapter/auth.go`). Python's `requests` turns a URL's
// `user:password@` into Basic auth, so the Ether token goes in the add-on's server address
// (`http://kodi:<token>@host:32720/stash`) and its API key setting stays empty, which also keeps
// the token off the StashDB image links.


/** Kodi's operation names, and the StashFlow operation answering each. */
export const KODI_OPERATIONS: Readonly<Record<string, string>> = {
  findScenes: "FindScenes",
  findScene: "FindScene",
  findPerformers: "FindPerformers",
  findTags: "FindTags",
  findStudios: "FindStudios",
  findSceneMarkers: "FindSceneMarkers",
  findSavedFilters: "FindSavedFiltersByMode",
  findDefaultFilter: "FindDefaultFilter",
  sceneIncrementO: "SceneIncrementO",
};

/** An answer reshaped for the add-on (see above). */
export function forKodi(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => forKodi(v));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    // An adapter-served image (a converted SVG logo) needs the token, which Kodi's artwork loader
    // does not send: none, as for StashDB's own SVG.
    if ((key === "image_path" || key === "screenshot") && (v === null || (typeof v === "string" && v.startsWith("/")))) out[key] = "";
    else out[key] = forKodi(v);
  }
  return out;
}
