<p align="center"><img src="assets/stash.svg" alt="Stash logo" width="96"></p>

# Adult scene apps (Stash) for Ether

[![ci](https://github.com/FizzWhirl/ether-stash-plugin/actions/workflows/ci.yml/badge.svg)](https://github.com/FizzWhirl/ether-stash-plugin/actions/workflows/ci.yml)
[![release](https://img.shields.io/github/v/release/FizzWhirl/ether-stash-plugin?include_prereleases&sort=semver)](https://github.com/FizzWhirl/ether-stash-plugin/releases)
[![licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)
[![Ether](https://img.shields.io/badge/Ether-v0.4.2--beta.10-6e40c9)](https://github.com/braedonsaunders/ether)

> **Adults only (18+, or the age of majority where you live).** This add-on catalogues adult content.

Browse the Scenes of [StashDB](https://stashdb.org), [ThePornDB](https://theporndb.net) or both in
a Stash app, and play any of them through your own [Ether](https://github.com/braedonsaunders/ether)
server.

This add-on turns Ether into a [Stash](https://github.com/stashapp/stash) server. Point
[StashFlow](https://github.com/Alchemist-Aloha/StashFlow) or
[Kodi's Stash add-on](https://github.com/gitgiggety/plugin.video.stash) at it, and you get the
Catalogue (Scenes, Performers, Studios, Tags and Groups) to browse, search and filter
as if it were your own Stash library. Ether's own app, Vela, can show the Scenes too. Press Play on any Scene and the add-on finds a copy through
the sources you have set up in Ether, checks it really is that Scene, and Ether plays it.

## How it works

1. **The Catalogue.** The add-on imports a Scope of Scenes into Ether from its Catalogue sources
   and keeps it up to date every hour. From StashDB (invite-only) you choose the Scope: the whole of
   StashDB (about 1.1M Scenes, hours, PostgreSQL recommended), from a year on, or Last N days
   (minutes). From ThePornDB (open to anyone) its Recent days, your Favourites' Scenes
   and those your sources find Releases of. A search or a Studio's, Performer's or Tag's page looks up the rest from either source as
   a Viewer opens it; what nobody plays, rates, stars or has a file of leaves again after the days
   you set. Gender,
   Tag, Studio, length and age narrow both. With both, StashDB is the record and ThePornDB adds only
   what it lacks.
2. **The apps.** StashFlow (Android, iOS, desktop) or Kodi signs in to Ether with a token of its
   own and talks to it as it would to Stash. Vela, Ether's own app, shows the Scenes from Ether's
   library once you turn that on.
3. **Play.** The add-on searches Ether's indexers for that Scene, keeps only the Releases that
   Match it, and hands them to Ether best first. If one fails, the next is tried.

It hosts and ships no content: everything plays through the indexers, debrid services and Usenet
providers you set up in Ether.

## Features

**Browsing**
- Any Scene of StashDB or ThePornDB, imported ahead or looked up when reached, with its Studio,
  Performers, Tags and Groups, following each source's changes.
- StashFlow's filters and sorts, and a Scene search that understands Performer and Tag names
  (and their aliases) and ages.
- Each Viewer has their own Watch history, ratings, Favourites and saved filters. Ether's library
  Rules hide Scenes in the apps too.

**Playing**
- A Release is offered only when its name Matches the Scene, and is left out when its running time
  shows it is a trailer or another Scene. Releases are ordered by your quality profile in Ether.
- Finds the Scene's file inside a Pack (a torrent or Usenet post holding many Scenes), including
  files split in parts and RAR sets.
- **Prepared ahead:** new Scenes of your Favourite Performers and Studios, StashDB's and ThePornDB's, and
  the Scenes your saved filters list, are looked for before anyone presses Play, so they start at once.

**Your own files**
- Pick folders in Ether and their videos are matched to Catalogue Scenes by fingerprint (StashDB's,
  then ThePornDB's) or by name. A matched file plays straight from disk; one no source knows becomes
  a Local Scene of its own.

**Optional extras**
- **Hint providers:** three third-party Stremio addons that suggest torrents for a Scene, so Play
  can start without a search. On by default; each can be turned off (see [Privacy](#privacy)).
- **A language model,** if you have one set up in Ether: it learns misspelt search words and settles
  unclear files in Packs.

**Looking after itself**
- A Status page with what to do next, and a Diagnostics page with the numbers to quote in an issue.

## What you need

| | |
|---|---|
| Ether | **v0.4.2-beta.10** or later. |
| A Catalogue source | A [StashDB](https://stashdb.org) API key (invite-only; the READ role is enough), a [ThePornDB](https://theporndb.net) API token (open to anyone), or both. |
| Database | **PostgreSQL recommended** for the whole of StashDB: about a million Scenes (some 40 GB). SQLite works, but every write waits its turn, so a big sync can hold up the rest of Ether; Last N days is a few thousand Scenes. |
| Sources in Ether | An indexer covering adult releases, and a debrid service or a Usenet provider. Without them Scenes browse but nothing plays. |
| An app | [StashFlow](https://github.com/Alchemist-Aloha/StashFlow) (tested with 1.47.0) or [Kodi's Stash add-on](https://github.com/gitgiggety/plugin.video.stash) (tested with 0.0.10 in Kodi 21), or Vela, Ether's own app (tested with 0.2.25; 0.3.0 or later names a Scene's Studio on its page). |

## Install

1. Download `stash-apps-<version>.etherpkg` from the
   [latest release](https://github.com/FizzWhirl/ether-stash-plugin/releases/latest).
2. In Ether, open **Plugins**, install it from the file, and approve the
   [permissions](#permissions) it asks for.
3. Press **Run setup** when Ether offers it.

To update, install the newer package over the old one: settings and stored data are kept.

**Moving from 1.0 is the exception:** Ether refuses the update, so uninstall 1.0 first and set the
add-on up again. Its settings, keys, Catalogue, Watch history, Favourites and ratings are lost; your
video files are not touched. See [Moving from 1.0](docs/user-guide.md#moving-from-10).

To check a download: `sha256sum -c stash-apps-<version>.etherpkg.sha256`, or
`gh attestation verify stash-apps-<version>.etherpkg -R FizzWhirl/ether-stash-plugin`.

## Setup

Ether's setup drawer walks you through seven steps and saves each as you go. You can leave and come
back: open the add-on on Ether's **Plugins** page and press **Open** beside **Continue setup**.

1. **Connect a Catalogue source:** paste your StashDB API key, your ThePornDB API token, or both.
2. **Choose what to import**: StashDB's Scope (the whole of StashDB, from a year on, or Last N
   days), then narrow it if you like; with ThePornDB alone, which Scenes are kept. These are
   the settings' first three tabs: **StashDB**, **ThePornDB** and **What to import**.
3. **Build the Catalogue:** with StashDB, minutes on Last N days, several hours for the whole; with
   ThePornDB alone, it imports the newest Scenes for ThePornDB's days to import, and a Studio's whole history comes in
   when a Viewer favourites it.
4. **Set up sources** in Ether: an indexer, and a debrid service or Usenet provider.
5. **Add your own files** (optional): pick the folders that hold them.
6. **Connect an app:** turn **Stash** on in Ether's **Apps**, create a sign-in, and add the server
   in StashFlow or Kodi.
7. **Play a Scene.**

The add-on's settings, in Ether's Plugins page, are five tabs: **StashDB**, **ThePornDB**,
**What to import**, **Playing Scenes** and **Local files**.

The [user guide](docs/user-guide.md) explains each step, every setting, Rules, Kodi, Vela, and the Status
and Diagnostics pages.

## Privacy

The add-on talks to stashdb.org only if you give it a StashDB API key, to theporndb.net only if you
give it a ThePornDB API token, and to nothing else unless the Hint providers are on. Of the three,
only TPB 4K Porn is sent anything about a Scene: a StashDB Scene's id (never a ThePornDB Scene's), at most once an
hour, for a Scene that is played or Prepared ahead with nothing ready to play. Porn Tube and the
Adult Stremio Addon are only asked for their own lists of newest releases. Turn any of them off in
the add-on's settings, on the Playing Scenes tab.

You are responsible for what you access through your sources, and for the law where you live.

## Permissions

Ether shows these when you install.

| Permission | What for |
|---|---|
| Network: `stashdb.org` | The Catalogue, images and lists. |
| Network: `tpb-adult-addon.click`, `ptube.ers.pw`, `asa.00696900.xyz` | The three Hint providers (see [Privacy](#privacy)). |
| Secret: `stashdbApiKey` | Your StashDB key, kept by Ether and sent only to stashdb.org. |
| Network: `api.theporndb.net`, `cdn.theporndb.net`, `thumb.theporndb.net` | ThePornDB, when you give it a token. |
| Secret: `theporndbApiKey` | Your ThePornDB token, kept by Ether and sent only to theporndb.net. |
| Sources: search and check | Searching Ether's indexers and checking Usenet and debrid. |
| Media: probe | Reading a Release's length and resolution, to tell the Scene from a trailer. |
| Folders: read | Reading the folders you pick for your own files. Nothing is written. |
| Language model: complete and search | Optional. You can revoke the "while a Viewer searches" part on its own. |
| Storage: durable | Release lists and Pack file lists kept between restarts. |

## Troubleshooting

- **The app says "app unavailable", or every request answers 404:** Stash is turned off in Ether's
  **Apps**.
- **Every request fails, or StashFlow says the reply is invalid:** check that StashFlow's Stash URL
  is the Server address Ether gave (ending in `/stash`) and that its authentication is
  **Bearer Token**.
- **Scenes browse but nothing plays:** Ether needs at least one working indexer and a debrid or
  Usenet service (setup's **Set up sources** step).
- **Anything else:** open an [issue](https://github.com/FizzWhirl/ether-stash-plugin/issues) with
  the numbers from the add-on's **Diagnostics** page.

## Contributing

Bug reports and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report security
problems privately, as [SECURITY.md](SECURITY.md) describes. Changes are listed in
[CHANGELOG.md](CHANGELOG.md).

## Licence

[MIT](LICENSE). The Stash logo in `assets/` belongs to the Stash project (AGPL-3.0); see
[NOTICE](NOTICE). This add-on is not affiliated with or endorsed by Stash, StashDB, ThePornDB,
StashFlow, Kodi or Ether.
