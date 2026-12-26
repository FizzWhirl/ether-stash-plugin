# TPB 4K Porn (Stremio addon) as a Hint provider

Checked 2026-11-20 against `https://tpb-adult-addon.click/manifest.json`
(`com.stremio.tpbporn` v1.9.482) and its configure page.

**Verdict: usable as a Hint provider asked per Scene, fast enough to ask at Play time.**

## Where its torrents come from

From its configure page:

- **Main torrent sites:** The Pirate Bay, 1337x and XXXClub, 4K and 1080p.
- **Optional extras:** PornRips.to; Sukebei (Nyaa's adult index), matched to JavStash by
  product code; JAV sites (Manko, ProjectJav, T66Y). "Lower debrid hit rate."
- **Fallbacks the user sets up:** their own Jackett or Prowlarr (Torznab), a self-hosted
  Zilean (DMM hashes), and Usenet (Easynews, NZBGeek, DrunkSlug, any Newznab). Each is used
  only "when a scene has no torrent match".

So it mostly does not search at Play time. Its server matches torrents to ThePornDB and StashDB
Scenes ahead of time, and a stream request looks up what it already matched (inferred from the
page's "backend torrents for a scene" and the timings below).

## Asking per StashDB id

`GET /stream/Porn/stash:<StashDB id>.json`, unconfigured:

| Scene | Time | Answer |
|---|---|---|
| Two from 2026-11-19 | 0.08–0.13 s | One torrent each: name in `description`, `infoHash`, trackers |
| Three from 2013–2023 | ~0.08 s | `{"streams":[]}` |

Example: `EvilAngel 26 11 19 Simon Kitty XXX 1080p MP4-WRB [XC]` with its info hash
(fixture `test/fixtures/tpb-addon-2026-11-20/`). `[XC]` is XXXClub's uploader tag.

It only knows Scenes it has matched, mostly recent ones. The plugin uses it in `resolve`
(`src/hints/tpb.ts`): a matching torrent is handed to Ether first, with no search
([ADR-0001](../adr/0001-stashdb-catalogue-ether-sources.md), amended).

## Torrent sites in Ether instead

Ether runs Cardigann site definitions itself (`internal/cardigann`), installed by the owner by
upload or from a definitions source URL; it ships none, and a plugin cannot add indexers.
Prowlarr's public definitions (`Prowlarr/Indexers`, `definitions/v11`) include `thepiratebay`,
`1337x`, `xxxclub`, `pornrips`, `sukebeinyaasi` and `nyaasi` (checked 2026-11-20). Whether
Ether parses each of them is not yet tested.
