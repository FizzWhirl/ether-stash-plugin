# The Catalogue comes from StashDB, and files come from Ether's own sources

Ether can import Stremio addons, but its Stremio support only understands movies and TV
matched by IMDb, TMDB or TVDB ids. An adult addon declares its own type (`Porn`) and its own
ids, so an imported addon produces no usable library. The adult addon we looked at
(TPB 4K Porn) was also a single torrent site with thin metadata: studio and date only
appear inside its description text.

So the plugin splits the job. **StashDB is the Catalogue**, playing the part TMDB plays for
movies: Scenes, Performers, Studios and Tags with stable ids, which are also what Stash client
apps are built around. **Ether's own indexers find the Releases**, via `indexer_search` with
category `adult` (Newznab 6000, `internal/core/search_category.go` at v0.3.14), and Ether's
debrid and Usenet services play them. The plugin contains no source of its own.

## Considered options

- **Import a Stremio addon into Ether.** Rejected: Ether's Stremio path cannot represent it.
- **A Stremio addon as both catalogue and source.** Rejected: thin metadata, tied to one
  site, and it bypasses the indexers, Usenet and debrid the operator already configured.
- **Direct-stream addons as an optional file source** (e.g. Adult Video HD: tube and JAV-site
  HLS/MP4 URLs through the author's proxy, half behind a paid trial). Rejected: files would
  bypass the operator's sources, and its Western entries carry no date or studio, so they
  rarely Match a StashDB Scene. Its JAV product codes would Match exactly, so revisit it only
  alongside a JAV Catalogue source ([research](../research/adult-video-hd-addon.md)).
- **ThePornDB.** Wider coverage, including JAV and creator content. Deferred: it can be added
  later as a second Catalogue source, once matching across the two is designed.

## Amended 2026-11-20: a hinted torrent may be played directly

The original decision used a Hint provider's release name only as a search term on Ether's
indexers. It now also hands Ether the hint's info hash as the first Release, with no search,
when the Scene has nothing stored. Measured: the TPB 4K Porn addon answers `stash:<StashDB id>`
in about 0.1 s, so the lookup fits inside `resolve`, while a search needs the pending job and
can take tens of seconds.

What stays: the plugin still contains no source of its own and serves no bytes. The torrent
plays through the owner's debrid account (Ether's `release` pattern), the provider is off until
the owner gives its address and approves its host, and the name must Match the Scene by rule
(f). If it fails to play, the 15-minute rule drops it and the normal search runs, trying the
hint's exact name first.

Torrent sites themselves (The Pirate Bay, 1337x, XXXClub, PornRips, Sukebei) are not built
into the plugin. Ether runs Cardigann site definitions itself (`internal/cardigann`); a plugin
cannot contribute indexers, and Ether ships no definitions. The owner adds them in Ether, and
the plugin's searches use whatever is installed.
