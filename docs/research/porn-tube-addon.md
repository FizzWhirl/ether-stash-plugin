# Porn Tube (Stremio addon) as a Hint provider

Checked 2026-11-18 against `https://ptube.ers.pw/manifest.json` (`pw.ers.porntube` v0.5.3;
second instance `dirty-pink.ers.pw`, identical manifest; listed at
stremio-addons.net/addons/porn-tube). "Premium Porn Torrents, 4K & VR. Supports Real-Debrid,
TorBox & Easynews."

**Verdict: usable as a Hint provider, by walking its catalogue rather than asking about a
Scene.**

## What it is

- Type `movie`, id prefixes `pt` and `porndb`. One catalogue, `tpdb_catalog`, with extras
  `skip`, `search` and `genre`. `configurationRequired: true`.
- **The catalogue is ThePornDB**: `porndb:<id>`, with title, cast in `links`, year, studio
  logo, runtime and the studio's page URL. Pages are 36 items, and paging works at least to
  `skip=3600`.
- **Streams are torrents with full release names**, even without configuration: e.g.
  `MetArt.26.11.17.Lucy.Dumas.Power.Cycle.2.XXX.720p.HEVC.x265.PRT` with an info hash and
  size. In 20 of 20 recent scenes sampled there was at least one torrent: 39 in total.
- **Search returns nothing unconfigured** (two queries for a title and a performer that are
  in the catalogue both returned empty). It presumably needs the configuration (debrid or
  ThePornDB key). Not tested configured.

## How it would be used

1. Walk `tpdb_catalog` newest first, 36 per page. Once caught up, read only new pages.
2. For each entry, `/stream/movie/porndb:<id>.json` to get release names.
3. Match each name to the Catalogue with rule (f). A name that Matches a Scene becomes a
   Release hint for it. A name that Matches nothing is dropped.

Its ThePornDB ids are not used for identity, so no StashDB ↔ ThePornDB crosswalk is needed.
It costs two requests per entry. Its info hashes are not used as Releases: per
[ADR-0001](../adr/0001-stashdb-catalogue-ether-sources.md), the hint becomes an exact-name
search on Ether's indexers.

## Compared

| Addon | Ids | Release names | Usable as |
|---|---|---|---|
| TPB 4K Porn | `stash:`, `porndb:`, `jstrm:` | yes, torrents | Hint provider: ask per StashDB id, or walk catalogues ([note](tpb-addon.md)) |
| Porn Tube | `porndb:` | yes, torrents | Hint provider: walk the catalogue |
| Adult Video HD | tube-site ids | **no**: direct HLS/MP4 | Not a Hint provider ([note](adult-video-hd-addon.md)) |
