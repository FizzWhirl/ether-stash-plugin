# Changelog

All notable changes to this plugin are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/); a version is `manifest.json`'s. Each version names the
Ether it needs when that changes.

## [Unreleased]

ThePornDB joins StashDB as a source of Scenes, you choose how much of StashDB to import, and Vela is
supported. The plugin is now called **Adult Scenes**. **Moving from 1.0 needs a reinstall.**

### Before you update

- **Ether takes this version as another plugin,** so it does not update 1.0. Its name was "Adult scene apps
  (Stash)", and its id is now `community.fizzwhirl.adult-scenes`. Remove 1.0 first: while both are on, your
  apps still reach 1.0. The steps are in the user guide, under
  [Moving from 1.0](https://github.com/FizzWhirl/ether-adult-scenes-plugin/blob/main/docs/user-guide.md#moving-from-10).
- **You lose** the plugin's settings, keys and chosen folders; every Viewer's Watch history, Favourites,
  ratings, saved filters and playlist entries for these Scenes; the details you gave Local Scenes and the
  list of Ignored files; the Rules and app switches of the Scenes library; and the Catalogue, which is
  built again.
- **You keep** your video files, and Ether's own sources, Viewers and other libraries.
- **Ether v0.4.2-beta.10 or later is needed.** An older Ether refuses the install.
- **Choose StashDB's Scope in set-up.** Nothing is built from StashDB until you do. For all of StashDB,
  as in 1.0, choose **The whole of StashDB**.

### New

- **ThePornDB as a Catalogue source,** alone or beside StashDB. It needs only a free account. With both,
  StashDB is the record and ThePornDB adds only the Scenes StashDB lacks.
- **StashDB's Scope:** import the whole of StashDB, from a year on, or only the last days you set. The
  smallest builds in minutes.
- **Scenes looked up as you go:** outside the Scope, a search or a Studio's, Performer's or Tag's page in
  StashFlow fetches what it needs. A Favourite Studio or Performer brings their whole history.
- **Every list covers all of StashDB,** once its index is built: any search, page, filter and sort, with a count
  that stays the same as you scroll. A page fetches the Scenes it shows, and Background work the next page's.
- **Lists cover ThePornDB's Scenes too,** with either key or both. A page the index fills no longer waits for ThePornDB: what
  a search or a creator's page still finds there shows when the list is opened again.
- **Changing What to import** shows in lists at once.
- **When StashDB or ThePornDB is slow or down,** lists show the Scenes Ether has, and the others once it answers.
- **Untouched Scenes leave:** a Scene outside the Scope that nobody plays, rates, stars or has a file of is
  removed after 30 days, or the days you set. It is found again when someone looks for it.
- **StashFlow 1.48:** Next and Previous start sooner, as it opens the Scenes beside the one playing. Only
  Available ones are opened ahead, except in its feed, so your indexers are not searched for a Scene nobody
  played.
- **A gender you require or leave out** also counts for Performers with no ThePornDB profile of their own, by the
  gender given with the Scene.
- **A Scene index:** the plugin reads all of StashDB into a small record of its own, in the background and whatever
  the Scope. The Status page says how far it is.
- **ThePornDB's studio Scenes** go into the Scene index too, with a ThePornDB token: all Studios' newest first, over some
  days, then each day's changes. Creators' own pages are left out, and a Scene StashDB surely has as well is there once. The plugin
  now also reaches `theporndb.net`, for ThePornDB's changes.
- **JAV titles and movies** from ThePornDB, each with its own switch, off as installed.
- **Vela, Ether's own app,** can show and play the Scenes. It stays off until you turn it on: see
  [Watching in Vela](https://github.com/FizzWhirl/ether-adult-scenes-plugin/blob/main/docs/user-guide.md#watching-in-vela).
- **A search read as Tags** goes on with the Scenes that have the words as typed, once the Tags' own run out.
- **Local files are looked up on ThePornDB** too, when StashDB does not know them.
- **Search finds a Studio's Scenes** by any plain word of the Studio's name, in Kodi too.
- **Scene type** (JAV or Movie) is a condition for Rules.

### Changed

- **Performers are no longer imported into a library of their own.** StashFlow's Performers screen asks the
  Catalogue source as you browse. It can no longer filter all Performers by hair or eye colour,
  measurements, career dates, tattoos or piercings, nor sort them by height. Those filters still work on
  your own Favourites and rated Performers. Rules on the Performers library go with it.
- **The settings, pages and guide say "plugin",** as Ether does. They said "add-on".
- **Settings are five tabs:** StashDB, ThePornDB, What to import, Playing Scenes and Local files. Fine
  tuning is gone.
- **Fewer numbers to set:** New Scenes prepared a day is now the switch **Prepare new Scenes ahead** (at most
  40 a day). Packs per Favourite (60) and Look again every (7 days) are fixed.
- **The Status page** says in plain words what went wrong and what to do, links to where you put it right,
  and says what each kind of Background work does.
- **Scenes in Ether,** on the Status page, is counted as you open the page, not at the last sync.
- **3D Releases of a VR Scene** play automatically, unless your quality profile in Ether plays 3D only when
  picked.
- **StashFlow's Tag, Performer and Studio pages** no longer list every Group.
- **Sorting Performers by career length** is refused with a message, as Stash refuses it.

### Fixed

- **Ether shows the plugin as needing attention** when it does, such as when a key was refused. It always said
  Healthy.
- **Play searches your indexers** for a Scene that was Prepared ahead with nothing found. It used to say no
  Release was found for up to an hour.
- **Lists by your own history are whole.** Filters and sorts by plays, rating, O-count or resume stopped at
  about 250 Scenes, and the Favourite Performers filter at 256 Favourites.
- **A parent Studio's page in StashFlow** lists its sub-studios' Scenes too, not only its own.
- **Random order shows every Scene, once.** It repeated some and never reached others. StashFlow's Random
  Scene button gives another Scene each time, not one an hour.
- **A search shows the same Scenes each time you open it.** Some it had shown went missing as the Catalogue grew.
- **A search with a Tag or a least length** scrolls on with far fewer "not found yet" pages, and its count is
  right from the first page more often.
- **A list of Scenes no longer stops early** when Scenes arrive while you scroll it. In random order they come
  after those already there; in another order a few you have seen may show again.
- **StashFlow's home screen** shows your own plays, Scenes played and O-count, which read 0.
- **Performers, Studios and Tags screens** no longer stop before the end of the list.
- **Set-up finishes with Kodi alone.** Its last step waited for StashFlow.
- **Kodi shows** pictures for Local Scenes, and the Studio logos StashDB has only as SVG.
- **A renamed Tag** on a Scene opens and lists the Scenes that carry it.
- **StashDB's sync no longer fails** when more than 1,000 Scenes leave the Catalogue at once.
- **A first scan of many files** writes far less to the drive, and a long scan no longer runs into Ether's
  12-hour limit.
- **When Ether cannot read its storage or settings for a moment,** the plugin waits, where it could go on as
  if nothing was set.
- **Away from home, play first** also works for an address that starts with `fc` or `fd`.

## [1.0.0] - 2026-12-16

The first public release. Adult scene apps (Stash) turns Ether into a Stash server: StashFlow and
Kodi's Stash add-on browse, search and play the whole StashDB Catalogue through your own Ether.

- **Catalogue:** every StashDB Scene with its Studio, Performers, Tags and Groups, synced hourly,
  or a narrower part of it by gender, year, Tag, Studio, length or age.
- **Play through Ether:** Releases found through your indexers, debrid services and Usenet
  providers, offered only when they Match the Scene, best first, with fail-over to the next.
- **Packs:** the Scene's file found inside a torrent or Usenet Pack, including files in parts and
  RAR sets.
- **Prepared ahead:** new Scenes of Favourite Performers and Studios, and those your saved filters
  list, are looked for before anyone presses Play.
- **Your own files:** folders you pick in Ether are matched to StashDB Scenes and play from disk.
- **Per Viewer:** Watch history, ratings, Favourites and saved filters, with Ether's Rules applied
  in the apps.
- **Optional:** three Hint providers that suggest torrents, and a language model for misspelt
  searches and unclear Pack files.
