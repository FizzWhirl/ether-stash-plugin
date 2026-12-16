# Adult Stremio Addon as a Hint provider

Checked 2026-11-24 against `https://asa.00696900.xyz/manifest.json` (`org.adult.stremio.addon`
v4.2.1; listed at stremio-addons.net/addons/adult-stremio-addon, updated that day).

**Verdict: usable only in the background (prewarm and favourites), not while Play waits.** It
has release names and info hashes without configuration, but no StashDB ids, and its search takes
12–15 s.

## What it is

- Type `porn`; ids `pornrips:<release slug>`, `knaben:<info hash>`, `tpb:`, `xxxclub:`,
  `mypornclub:`, `asa:scene:`. There is no `stash:` id, unlike the TPB 4K Porn addon.
- `configurable: true`, `configurationRequired: false`. Catalogues: `recent`, `studio`, `tag`,
  `quality` (each with `genre` and `skip`) and `search`. Pages of 24.
- Its sources are torrent sites Ether's indexers can mostly reach already: PornRips, Knaben (a
  meta-search), The Pirate Bay and xxxClub.

## Sampled

| | Result |
|---|---|
| `recent`, first page | 24 entries: 17 `pornrips:`, 7 `knaben:`. Names are ThePornDB titles with ThePornDB posters, description with date, studio and cast. |
| Streams, unconfigured | `pornrips:` entries: one torrent each with an info hash ("Direct torrent (P2P)"). `knaben:` entries: none (presumably needs a debrid token). |
| Release name | Only as the id's slug: `pornrips:evilangel-26-11-23-lacey-jayne-xxx-1080p-hevc-x265-prt`, lower case with hyphens. Rule (f) would need it turned back into words. |
| Search | `Lacey Jayne` 21 results, `evilangel 26 11 23` the exact release; **12–15 s each**. |

## How it could be used

Off the Play path only: in the prewarm and favourites jobs, search `<studio word> <yy mm dd>` per
Scene, turn the slug into a name, Match it by rule (f), and keep matching info hashes as
Releases. Since its sources overlap Ether's own indexers, the gain over an indexer search is small.
It isn't worth building before Porn Tube.
