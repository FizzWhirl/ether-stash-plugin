# User guide

How to set up Adult Scenes, use it, and look things up. The [README](../README.md) is the
short version. How the plugin works underneath is in [Upkeep](upkeep.md).

> **Adults only (18+, or the age of majority where you live).** This plugin catalogues adult content.

**Set up:** [What you need](#what-you-need) · [Moving from 1.0](#moving-from-10) · [Setup](#setup) ·
[The plugin's pages](#the-plugins-pages)

**Use:** [Connecting StashFlow](#connecting-stashflow) · [Connecting Kodi](#connecting-kodi) ·
[Watching in Vela](#watching-in-vela) · [Searching](#searching) · [Filters and sorts](#filters-and-sorts) ·
[Favourites, saved filters and Groups](#favourites-saved-filters-and-groups) ·
[Choosing a version](#choosing-a-version) · [Your own files](#your-own-files)

**Look up:** [Settings](#settings) · [Untouched Scenes leave](#untouched-scenes-leave) · [Rules](#rules) ·
[Status, Local library and Diagnostics](#status-local-library-and-diagnostics) ·
[When something is wrong](#when-something-is-wrong) · [Known limits](#known-limits)

A few words used throughout:

- The **Catalogue** is every Scene the plugin knows, whether or not a file of it has been found.
- Its **Catalogue sources** are StashDB and ThePornDB.
- A **Release** is a torrent or Usenet post that may be a Scene. A **Pack** is a Release holding many Scenes.
- A Scene is **Available** once something ready to play has been found for it.
- The **Owner** runs Ether and installs the plugin. A **Viewer** is each person who watches.

## What you need

- **Ether v0.4.2-beta.10 or later.** It is on Ether's beta channel: **Maintenance › Updates › Channel**.
  Ether refuses the plugin on an older version.
- **A Catalogue source:** a StashDB API key, a ThePornDB API token, or both.
  - **StashDB** is invite-only. The READ role is enough. You choose how much of it to import.
  - **ThePornDB** is open to anyone with a free account. On its own it imports recent Scenes, and looks up
    the rest as you search.
  - **With both,** StashDB is the record, and ThePornDB adds only the Scenes StashDB lacks.
- **Sources in Ether:** an indexer that covers adult releases, and a debrid service or a Usenet provider.
  Without them you can browse Scenes, but only your own files play.
- **An app:** StashFlow, Kodi with its Stash add-on, or Vela.
- **PostgreSQL, for the whole of StashDB.** That is about a million Scenes and some 40 GB of Ether's
  database. SQLite takes one write at a time, so a big sync holds up the rest of Ether. The same writes ran
  about three times faster on PostgreSQL. The last 30 days are a few thousand Scenes, and either will do.
- **A language model in Ether** (optional; **Integrations › Language model**). It works out misspelt search
  words and picks unclear files in Packs. A reasoning model works, but takes a few seconds to answer.

## Moving from 1.0

This version has a new name, Adult Scenes. It was "Adult scene apps (Stash)". Ether takes it as another plugin,
so it does not update 1.0. Remove 1.0 before you install it: while both are on, your apps still reach 1.0.

1. Note your settings. They start again at their defaults, and you are asked for your keys and folders again.
2. In Ether, open **Plugins** and open **Adult scene apps (Stash)**. In its **More actions** menu press **Remove…**.
3. If Ether shows **Undo its changes first**, turn it off. Undoing takes the Catalogue apart a Scene at a
   time, which can take hours. Everything is removed either way.
4. Press **Remove**, install the new package, and press **Run setup**.

**You lose:**

- the plugin's settings, keys and chosen folders;
- every Viewer's Watch history, Favourites, ratings, saved filters and playlist entries for these Scenes;
- the details you gave Local Scenes, and the list of Ignored files;
- the Scenes library's Rules and its choice of apps;
- the Catalogue, which is built again.

**You keep** your video files, and Ether's own sources, Viewers and other libraries.

## Setup

Set-up takes about fifteen minutes. The import then runs by itself, for minutes or hours depending on what
you choose.

When you install the plugin, press **Run setup**. To come back later, open the plugin on Ether's
**Plugins** page. Its **Overview** tab has **Continue setup** (**Plugin setup** once every step is done):
press **Open** beside it. Each step is saved as you go, and you can open the steps in any order.

### 1. Connect a Catalogue source

Paste your StashDB **API key** (from your StashDB account page), your ThePornDB **API token** (from the API
page of your ThePornDB account), or both. Press **Check the keys**. The step says what each source answered.

This step is required: Ether hides the plugin's Scenes until it is done. You can change either key later on
its card on Ether's **Integrations** page.

### 2. Choose what to import

**With StashDB, choose StashDB's Scope.** Nothing is built from StashDB until you do.

| Scope | What is imported | Time to build |
|---|---|---|
| **The whole of StashDB** | About 1.1 million Scenes. Nothing is looked up, and nothing leaves. | Hours |
| **From a year on** | Every Scene from the year you set (2020 as installed). | Up to hours, by the year |
| **Last N days** | The newest Scenes: 30 days, unless you change it. | Minutes |

On the last two, older Scenes are not out of reach. A search in StashFlow, or a Studio's, Performer's or
Tag's page, [looks them up](upkeep.md#looking-scenes-up) in a few seconds.

**With ThePornDB,** the newest Scenes are imported: 30 days, unless you change it.

The other choices narrow both sources: genders, ages, Tags and Studios to leave out, and length. Each is
explained under [Settings](#settings). Set them now if you can. After the first build, changing them checks
every StashDB Scene again.

### 3. Build the Catalogue

Press **Build the Catalogue**.

- **With StashDB,** the build starts within 15 minutes. The newest Scenes come first, and the whole of
  StashDB can be browsed within the first hour.
- **With ThePornDB alone,** the first Scenes show within a minute. The 30 days take 2 to 4 hours, because
  ThePornDB is asked only once every 3 seconds.

It carries on when you close the drawer, so go on with the next steps. After the build, the Catalogue syncs
every hour.

### 4. Set up sources

Press **Open Sources**. Add an **indexer** that covers adult releases, and a **debrid service** or a **Usenet
provider**. The step finishes once Ether lists an indexer.

### 5. Add your own files (optional)

Pick the folders that hold files of Scenes, press **Save**, then **Save and continue**. The plugin only
reads them. You can do this later too: see [Your own files](#your-own-files).

### 6. Connect an app

**StashFlow and Kodi:**

1. Press **Turn Stash on** in the step, and switch **Stash** on. You do this once, for everyone.
2. Back in the step, choose the person under **Choose a viewer** and press **Create app sign-in**. It shows
   a **Server address** and an **Access token**. The token is shown only once.
3. Put them in the app: see [Connecting StashFlow](#connecting-stashflow) or
   [Connecting Kodi](#connecting-kodi).

If the sign-in says "app unavailable", Stash is still off.

The Server address is the Stash app's published address if you set one (**Apps**, Stash, **Published
addresses**). Otherwise it is the address you opened Ether's console from. So open the console by its network
address, not `localhost`, or a phone cannot reach it. The token works at any of Ether's addresses.

**Vela** needs neither Stash nor a sign-in here: see [Watching in Vela](#watching-in-vela).

The step finishes when StashFlow or Kodi first connects, or when a Scene plays in Vela.

### 7. Play a Scene

Open a Scene in your app and press **Play**. The first play of a Scene can take a little longer, while a good
Release is found. In Vela, the step finishes once you pause the Scene or it ends.

### Adding the second source later

- **StashDB, added to ThePornDB:** save the key, open **Plugin setup**, choose StashDB's Scope, press **Save
  and continue**, then **Build the Catalogue**. Saving the key alone imports nothing. ThePornDB Scenes that
  are surely StashDB's too are then [Merged](upkeep.md#merging-a-scene-both-sources-hold).
- **ThePornDB, added to StashDB:** save the token. Its Scenes come in by themselves.

## The plugin's pages

The plugin has three pages in Ether. They are in no menu. To open one, either:

- open the plugin on Ether's **Plugins** page, and on its **Overview** tab press the page's name beside
  **Appears in**; or
- press **⌘K** (**Ctrl+K**) anywhere in Ether's console, and type the page's name.

| Page | What it is for |
|---|---|
| **Status** | What the plugin is doing, and anything that needs you. |
| **Local library** | Your own files: scans, Local Scenes and their details. |
| **Diagnostics** | Numbers for tracking down a problem. |

Each page ends with links to the other two. What they show is under
[Status, Local library and Diagnostics](#status-local-library-and-diagnostics).

## Connecting StashFlow

[StashFlow](https://github.com/Alchemist-Aloha/StashFlow) runs on Android, iOS and desktop. Each Viewer needs
their own sign-in. Set-up makes the first. For anyone else, open **Connect apps** in Ether, choose **Stash**
and create one for that person. The same page lists the sign-ins, and can remove them.

In StashFlow, add a server:

1. **Stash URL:** the Server address, such as `http://your-ether:32720/stash`.
2. **Authentication Method:** **Bearer Token** (in 1.48, under **Show more**).
3. **Token:** the Access token.

**Behind a reverse proxy,** forward `/stash` to Ether unchanged. Lists, pictures and Play all stay under it,
so the rest of Ether can stay behind a sign-in.

Watch history, resume points, ratings, Favourites and saved filters belong to the Viewer whose token is used.
Plays and ratings are shared with Ether's other apps, both ways. Resume points and O-counts are not.

**Next and Previous** start almost at once in StashFlow 1.48 and later, when that Scene is Available: the app opens
it while the one before it plays. A Scene that is not Available is looked for only when you get to it. The feed is
different: StashFlow opens the next Scene there whether it is Available or not, so scrolling it searches your indexers.

## Connecting Kodi

[Kodi's Stash add-on](https://github.com/gitgiggety/plugin.video.stash) uses the same kind of sign-in, but the
token goes in the address:

1. Create a sign-in for the Viewer, as above.
2. In the settings of Kodi's Stash add-on, set the server address to
   `http://kodi:<token>@your-ether:32720/stash`. That is the Server address with `kodi:<token>@` after
   `http://`.
3. Leave its **API key** empty.

Scenes list up to 1,000 on a page. Saved filters show as filters. Performer, Studio and Tag screens open their
Scenes. A resume point saved in StashFlow is offered, and the O-count is kept.

What differs from StashFlow:

- Kodi keeps its own resume points and play counts, and does not send them back.
- The Performers, Studios and Tags screens show only StashDB's first 200 by name. With the whole of StashDB,
  they leave out those with no Scenes here. With ThePornDB alone they show its first 50. A saved filter, or
  StashFlow, reaches the others.
- Kodi's search does not read names and ages as [StashFlow's does](#searching).
- There are no markers and no Tag images. A Local Scene with an image beside its video shows a card with its
  title. In a very long list the last pictures can be blank.
- There is one stream for each Scene. The lower-resolution option does nothing.

In Kodi 21.3, a list of 1,000 Scenes opened in about 9 seconds, and Play started in 6 to 13.

## Watching in Vela

Vela is Ether's own app. It shows the Scenes from Ether's library. This is off as installed, because Vela is
often shared with people the Scenes are not for.

Choose first which Viewers see the Scenes library: everyone who does also finds Scenes in Vela's search and
on its Home. Then, in Ether:

1. Open the **Scenes** library's settings and find **Show in apps**.
2. Turn off **Only in its own app**.
3. Turn on **Vela**, and turn off any app you do not want the Scenes in.

You get **Recommended**, **Library**, **Studios**, **Performers** and **Tags**. Search finds a title, Studio,
Performer or Tag. You can filter by Studio, Performer, Tag, year, Scene type, looks, Ages in the Scene,
Available and your own files. Rules apply as they do in StashFlow. A Scene's page names its Studio, and
whether it is a JAV title or a movie, in Vela 0.3.0 and later.

What StashFlow does and Vela does not:

- **Vela shows only what the Catalogue holds.** It looks nothing up on StashDB or ThePornDB. Look a Scene up
  in StashFlow, and Vela has it too.
- **It has no Groups, saved filters or O-count,** and does not read a search as StashFlow's is read.
- **A star, rating or playlist made only in Vela does not keep a Scene.** One outside the Scope can leave,
  and lose them. A Scene you play is kept. See [Untouched Scenes leave](#untouched-scenes-leave).

Known limits in Ether's own code:

- A Scene you are part-way through may be missing from Continue Watching, though its page resumes it.
- A Scene that cannot play does not say why.
- The numbers beside filters ignore a Viewer's Rules.
- A Scene that has left the lists can still show its picture in a playlist.

### Other Ether apps

Jellyfin, Emby, Plex or DLNA can show the Scenes too, turned on in the same place. This is **not tested or
supported**. Check what each app lets in: one with no sign-in, such as DLNA, shows the Scenes to anyone on
your network. The point above about stars, ratings and playlists applies there too.

## Searching

This is StashFlow's search of Scenes. Type names, not only title words: `jane doe outdoor` lists Jane Doe's
Scenes tagged Outdoor.

| Type | And you get |
|---|---|
| A Performer's name | Their Scenes. Name several for Scenes with all of them. |
| A Tag, or another name StashDB has for it | Scenes with that Tag. Name several for Scenes with all of them. |
| A Studio | Its Scenes. A parent Studio brings its sub-studios' Scenes. |
| `redhead`, `blonde`, `japanese`, `latina` | Scenes with a Featured Performer of that hair, ethnicity or nationality. |
| `debut` | Scenes from a Performer's first year. |
| `under 30`, `over 40`, `25 to 30`, `25+`, `in her 20s` | Scenes by [age](#ages). |
| `2019` | Scenes released that year. |
| `trending` | StashDB's trending Scenes, most trending first. |
| A full title | That Scene first. |
| Anything else | A text search of titles, and of Studio, Performer and Tag names. |

You can mix them. `recent`, `new` and `latest` mean the normal newest-first order. Once a name is recognised,
words such as `and`, `with` and `scenes` are ignored.

- When a search can be read in more than one way, the longest name wins. A name of several words is a
  Performer before a Studio before a Tag. A single word is a look first, then a Tag. It is a Performer only
  when it is their full name.
- A name no Scene here has is treated as a plain word. A search that finds nothing as read is answered as
  typed. When words read as Tags or looks run out of Scenes (`garden hose`: the Tag Garden), the Scenes with
  the words as typed follow them, and the count grows. A single word that is a Tag lists that Tag alone.
  StashFlow does not show how a search was read.
- A new phrase asks StashDB once, which takes about a second. The answer is remembered for a day.
- With a language model in Ether, words that were not understood can be [learned](upkeep.md#learned-words).

### Ages

An age is always the **Age in the Scene**: how old a Performer was on the Scene's date, never their age today.
A Scene's page in StashFlow shows it beside each Performer's name.

**With no gender named,** the age is that of the Scene's **Featured Performers**: those whose gender the
Performers screens list. Every one of them must be in range, and none of unknown age. So Scenes whose Featured
Performers have no birth date (about a quarter of StashDB's) are not found. `all` or `both` in front asks the
same thing. `teen` means 18 and 19.

**With a gender directly beside the age,** it is that gender's:

- `women under 30`: there is a woman, and every woman whose age is known is under 30.
- `no men over 50`: no man in the Scene is known to be over 50. Scenes with no men are listed.
- `no men`: no man is credited at all.
- `women under 30 no men over 50`: both apply.

A bare number (`women 28`) names nobody's age. If a gender word stands with neither an age nor `no`, `without`
or `not`, the whole search is read without gender words. The words are woman, girl, female and lady; man, guy
and male; trans woman and trans man; intersex and non-binary; and their plurals. The rarer rules are in
[the ages spec](rules-ages/spec.md), under "Search".

## Filters and sorts

StashFlow's filters work when the Catalogue can answer them. One it cannot answer is refused with a message
that names it, and is never silently ignored.

Once the plugin's index of StashDB is built, a list covers every StashDB Scene that What to import keeps,
whether or not Ether has it yet, and every ThePornDB Scene the index has. Until then it covers the Scenes Ether has
and those it looks up. With ThePornDB alone there is nothing to wait for.

- **The count is of the whole list,** and stays the same while you scroll. What arrives meanwhile shows when you
  open the list again. A Rule can hide Scenes that are still counted.
- **A page fetches the Scenes it shows** from StashDB and ThePornDB, so it is slower the first time. While you scroll,
  Background work fetches the next page ahead.
- **ThePornDB is also asked for what the index lacks:** any Scene until its index is built, and creator sites' Scenes
  after that. A full page does not wait for it: what it finds shows when you open the list again. A page that is not
  full waits.
- **When you remove a source's key,** lists keep only the Scenes of it that Ether has. Save it again for the rest.
- **When a source is slow or down,** a list shows the Scenes Ether has. Scrolling on, StashFlow may say that the
  page was not found yet: scroll again later. The Scenes left out come first once it answers.
- **Changing What to import** shows at once. A Scene you played or rated, or have a file of, stays listed.
- **Only what Ether has** is listed for Organized, the Groups, your own files, Trending, and filters by a long history.

### Filtering Scenes

- **These work:** Performers, Studios and Tags (any of, all of, none of, has none); dates; length; number of
  Performers or Tags; your own rating, plays, O-count and resume point; Favourite Performers; StashDB ID and
  how many it has; and Missing date, production date, Studio, Performers, Tags or StashDB ID.
- **These are refused:** resolution, codecs, path and other file filters; Performer tags; and Missing cover,
  details, studio code, director or URL.
- **Organized** means Available.
- **Performer age** asks about Featured Performers, as [a search does](#ages). Every one must be in range,
  from 18 to 120. "Is set" lists Scenes where one's age is known, and "is empty" those where none is.
- **A Performer filter on Scenes** can use age, hair or eye colour, ethnicity, country or breast type. An
  unknown age does not keep a Scene out here. Each choice is matched on its own: "blonde, brown eyes" also
  finds a blonde with blue eyes beside a brunette with brown eyes.
- **A very long history** can make a list too slow for the app to wait for. The message then says to narrow it.

### Sorting Scenes

- **Performer count** and **Tag count** sort both ways. A Scene with no Tags counts as 0.
- **Performer age** goes by the youngest Featured Performer, or by the oldest when reversed. Scenes with no
  known age come last.
- Beside an age in the search or filter, those three list newest first instead.
- **Random** holds every Scene of the list once: with no filter, with a filter that keeps at least one Scene
  in fifty, and in any list of up to 3,000 Scenes. A longer list from a narrower filter holds about 3,000,
  drawn from all its dates. A longer word search holds the first 1,000, as does a narrow list by age. Scenes
  that arrive while you scroll come at the end, and none of the last 20,000 you were shown comes up again. A list still being looked
  up as you scroll holds every Scene once whatever its length.
- **File size, bitrate, frame rate, resolution, path** and the like list by release date. So does **Date
  added**, on a list of more than about 250 Scenes filtered by your history.

### Performers, Studios and Tags

These lists are read live from the source, so they need it to be reachable.

- **Looks, measurements, career dates, tattoos and piercings** filter only your Favourites and the Performers
  you rated, as StashDB cannot filter by them. Height is a filter there, but not a sort.
- **Favourites only,** or a filter by your rating, sorts by name, date added or changed, number of Scenes,
  your rating, and a Performer's birth date, death date or career start. With more than 500 of them, they list
  newest star first, or best rated first under a rating filter. A search or another filter then reads only the
  first 500.
- **Your rating** lists those you rated first, then the rest in the usual order.
- **Number of Scenes** for Studios and Tags under a filter works for up to 500 matches. Narrow the filter if
  there are more.
- **"This page took too long to find"** means few rows fit among many, or that StashDB or ThePornDB has not
  answered in time. It is not the end of the list: scroll or try again, and it goes on from there.
- **On StashDB's smaller Scopes,** a Performer or Tag is listed even when none of its Scenes is held yet.
  Opening it looks them up.
- **With both sources,** a search for a Performer's name also asks ThePornDB, and lists those only it has
  after StashDB's. ThePornDB's own Tags are listed under **Favourites only**.
- **A Tag that has been renamed** still opens from a Scene that carries the old name. If no source has the Tag
  any more, its page lists its Scenes and says that it cannot be starred.

**With ThePornDB alone:**

- Performers with the most Scenes here come first, up to 600, then ThePornDB's others in its own order. Name,
  date added, date changed and random work too. Another sort is refused.
- Studios and Tags stay in ThePornDB's order.
- A search matches names only, and other filters are refused.
- Counts show 0, except for the Performers counted here.
- While ThePornDB is busy, a page can come back empty. Look again shortly.

## Favourites, saved filters and Groups

**Favourites.** Star a Performer or Studio, and their new Scenes are Prepared ahead, and their Packs are read
ahead. Unless you import the whole of StashDB, their whole history is imported too, over the next minutes or
hours. A starred parent Studio does not star its sub-studios.

**Saved filters.** Use StashFlow's own **Save filter**. New Scenes that a saved filter would list are Prepared
ahead. A Viewer keeps up to 200, each with a name of at most 100 characters and at most 8 KB in size, which is
some two hundred picked names. Three are built in: **Available to play**, **Everything** and **Trending on
StashDB** (not with ThePornDB alone).

**Groups.** StashFlow hides its Groups tab. Turn it on under **Settings › Interface › Customize Tabs**. The
plugin makes the Groups, and they cannot be edited:

| Group | What it holds |
|---|---|
| **Trending on StashDB** | StashDB's trending Scenes, refreshed daily. It needs a StashDB key. |
| **Newly prepared** | Up to 200 Available Scenes made ready lately, by a Play or ahead of one. |
| **Your favourites' newest** | The newest 200 Scenes of your Favourites, once you have one. |
| **Unmatched** | Every Local Scene, once a folder is picked. |
| **Matched files** | Every Scene from a Catalogue source that you have a file of, once a folder is picked. |

StashFlow's other filters narrow any Group. The first three keep their own order, except under a sort by your
history. "Not in Matched files" is not offered.

## Choosing a version

Once a Scene has been played or prepared, StashFlow (1.43 or later) lists its Releases in the player's stream
menu, for example "2160p · 4.2 GB · Debrid".

- **Direct** picks for you, and tries the next Release if one fails.
- **A Release you pick** plays alone. If it fails, you are told.
- The words say where it comes from: your debrid service (by name), **Usenet**, **pack** (a file inside a Pack)
  or **torrent** (one your debrid service does not hold yet).

A Usenet Release found broken leaves the menu. Ether's own apps list the same versions.

## Your own files

Pick folders in set-up, or later below the plugin's settings, under **Folders this plugin can read**. The
plugin reads those folders and changes nothing in them. A scan starts within 15 minutes, then every hour.

Each video is matched to its Scene, by its contents first and then by its name. A match plays from disk before
any Release. A video no source knows becomes a **Local Scene**: it plays and keeps Watch history like any
other, and is in the **Unmatched** Group. How a file is matched is under
[Matching your files](upkeep.md#matching-your-files).

- **To leave a folder out,** put an empty file named `.ignore` or `.nomedia` in it.
- **To give a Local Scene its details,** use **Edit** on the [Local library page](#local-library).
- **Do not pick the same folders in Ether's own Local folders.** Ether would list the videos in its own apps
  as well.
- **If files go missing,** their Scenes are hidden at first, not removed. A scan that would lose many files
  waits for you to confirm it on the Local library page. So does a folder you un-pick.
- **Numbered parts of one Scene** become a Local Scene each, titled "(Part 2 of 6)".

## Settings

Open the plugin on Ether's **Plugins** page, then its **Settings** tab. It has five parts. A setting shows
only when it applies, and a source's settings show once its key is saved.

The keys themselves are on each source's card on Ether's **Integrations** page. Turn a card off to stop that
source's sync and keep its Scenes. **Delete** removes the key.

### StashDB

| Setting | As installed | What it does |
|---|---|---|
| **StashDB's Scope** | None | The whole of StashDB, From a year on, or Last N days. See [Choose what to import](#2-choose-what-to-import). |
| **Released from (year)** | 2020 | For From a year on, from 1900 to 2100. |
| **StashDB's days to import** | 30 | For Last N days, up to 365. 0 imports none. |

A smaller Scope later removes the untouched Scenes it leaves out, [a little each day](upkeep.md#a-smaller-scope).
A wider one walks StashDB again.

### ThePornDB

| Setting | As installed | What it does |
|---|---|---|
| **ThePornDB's days to import** | 30 | The newest days, up to 365. 0 imports none. |
| **ThePornDB's creator sites** | Only when looked up | Clip creators' own Scenes, which indexers rarely have. **Only when looked up** keeps those that a search, a page, a Favourite or a Release brings. **Off** keeps none, and **On** keeps them all. |
| **ThePornDB's JAV titles** | Off | Keeps titles from ThePornDB's JAV list as Scenes. |
| **ThePornDB's movies** | Off | Keeps whole movies, each as one long Scene. |

More days mean more waiting: a day is 80 to 150 requests, 3 seconds apart, and older days are the fuller ones. See
[What is imported from ThePornDB](upkeep.md#what-is-imported-from-theporndb).

### What to import

These apply to both sources. A Scene left out is not stored.

| Setting | As installed | What it does |
|---|---|---|
| **Women**, **Men**, **Trans women**, **Trans men**, **Intersex people**, **Non-binary people** | Allowed | **Required:** a Scene needs at least one Performer of a Required gender. **Left out:** it has none of that gender. |
| **Youngest age**, **Oldest age** | 0, no limit | Leaves out a Scene with a Performer outside these ages on its date. Only Required genders count, if there are any. Unknown ages are not judged. |
| **Leave out these Tags**, **Leave out these Studios** | None | Type to search. A parent Studio takes its sub-studios with it. |
| **Shortest length (minutes)** | 0, no limit | Leaves out shorter Scenes, when the length is known. |
| **List Scenes before their release date** | Off | Off, a Scene dated in the future is listed once its date comes. One you have a file of is always listed. |
| **Performers screens list** | Automatic | Who the Performers screens list. Automatic is the Required genders, or everyone. It also decides who is a Featured Performer. |
| **Keep untouched Scenes for (days)** | 30 | From 1 to 365. See [Untouched Scenes leave](#untouched-scenes-leave). |

**Some Performers have no ThePornDB profile of their own,** only a name and a gender given with the Scene. They count
by that gender. Their age stays unknown, so an app's age filter leaves their Scenes out.

Changing these after the first build checks every StashDB Scene again. What that removes and brings in is under
[Changing what to import](upkeep.md#changing-what-to-import).

### Playing Scenes

| Setting | As installed | What it does |
|---|---|---|
| **Ask Hint providers** | On | Asks three Stremio addons for a Scene's torrents. See [Hint providers](upkeep.md#hint-providers). |
| **TPB 4K Porn hints**, **Porn Tube hints**, **Adult Stremio addon hints** | On | Turns one of them off. |
| **Leave out these indexers** | None | This plugin's searches skip them. Ether's own searches still use them. |
| **Away from home, play first** | Up to 1080p | Outside your home network, tries Releases up to this resolution first. |
| **Prepare new Scenes ahead** | On | Looks for new Scenes' Releases before anyone plays them, for at most 40 Scenes a day. See [Prepared ahead](upkeep.md#prepared-ahead). |
| **Read Favourites' Packs ahead of Play** | On | Finds your Favourites' Packs and reads their file lists. See [Favourites' Packs](upkeep.md#favourites-packs). |
| **Usenet Packs read a day** | 40 | Each downloads an NZB, which counts against your indexer's daily limit. 0 reads torrent Packs only. |

### Local files

| Setting | As installed | What it does |
|---|---|---|
| **Scan every (minutes)** | 60 | How often your folders are read, at least 15. |
| **Largest loss without asking (%)** | 10 | A scan that would lose more than this share of a folder's files waits for you. So does one that would lose a whole subfolder of 3 or more. |
| **Keep Missing files (days)** | 7 | Days of healthy scans before a Missing file is removed. |
| **Edit a Local Scene in StashFlow** | Off | Lets one Viewer change a Local Scene's details in StashFlow. |
| **Viewer who may edit** | None | That Viewer, usually yourself. |

## Untouched Scenes leave

A Scene from outside its source's Scope does not stay for good. Once a day, the plugin removes those that
nobody touched, and that nobody looked up or opened for the days in **Keep untouched Scenes for (days)**. An
imported recent Scene is counted from its date. A removed Scene comes back when a search or page next reaches
it.

**These always stay:**

- a Scene played in any app;
- a Scene rated, starred or put in a playlist in StashFlow or Kodi;
- a Scene with a Local file, or with a file in a Favourite's Pack;
- a Scene of a Favourite Studio (its sub-studios too) or Performer;
- a Scene in StashDB's Scope;
- a Local Scene.

> **Stars, ratings and playlists made only in Ether's own apps are not seen.** This means Vela, Plex, Jellyfin
> and the like. A Scene kept only by them can be removed, and they are lost for good. It matters only if you
> show the Scenes library in those apps. For a Viewer who also uses StashFlow or Kodi, they are read when that
> app is used.

With the whole of StashDB and no ThePornDB Scenes, nothing leaves.

## Rules

A Rule is a show or hide condition on a library in Ether, for everyone or for one Viewer. Write Rules in
Ether's Rules editor, on the **Scenes** library. They apply in StashFlow and Kodi too.

**A Rule hides Scenes and nothing else.** That Viewer still sees every Performer, Studio and Tag, with a count
of all its Scenes, even if every one of them is hidden.

**Conditions you can use,** beside Ether's own year, rating and release date:

- **Studio**, **Network** (a parent Studio, with its sub-studios), **Performers**, **Tags**, **Performer
  gender**, **Number of performers**, **Number of tags**, **Production date** and **Scene type** (JAV or Movie;
  other Scenes have none).
- **Youngest woman's age** and **Oldest woman's age**, and the same pair for men, trans women, trans men,
  intersex and non-binary Performers. They count every Performer of that gender whose age is known.
- **Genders with an unknown age**: each gender with a Performer whose age is not known.
- **Length (minutes)**, rounded down.
- **Ages in the Scene**, **Hair colour**, **Eye colour**, **Ethnicity**, **Performer country**, **Breasts** and
  **Debut**, for the Featured Performers only.
- **Available**, **Has a Local file**, **It is a Local Scene** and **Has Guessed details**.

### Three Rules, worked

Write a limit as a **hide** Rule.

1. **No man over 50, no woman over 30.** Two Rules: hide when **Oldest man's age** is greater than 50, and hide
   when **Oldest woman's age** is greater than 30.
2. **No man of unknown age either.** Hide when **Genders with an unknown age** has any of Male.
3. **Nothing under 5 minutes.** Hide when **Length (minutes)** is less than 5.

**Why hide, and not "show only"?** A condition matches only a Scene that has a value for it. "Show only when
Oldest man's age is less than 51" would hide every Scene without a man. In the same way, a Scene of unknown
length is left alone by the third Rule.

## Status, Local library and Diagnostics

How to open them is under [The plugin's pages](#the-plugins-pages).

### Status

Until set-up is finished, it leads with a checklist of six steps (Add your own files is not one). Then it shows:

- **One line,** such as "Working: 4,321 of 12,345 Scenes Available, synced 12 minutes ago."
- **Needs attention,** only when something needs you, with a link to where you put it right.
- **Catalogue:** Scenes in Ether, the last and next sync, how far the [Scene index](upkeep.md#background-work) is, StashDB's
  Scope, ThePornDB's figures, and what has left and is due to leave. **Sync now** asks for a sync.
- **Playing:** Scenes Available, how many wait to be prepared ahead, how many were today, and the daily limit.
- **Background work:** each kind of work, what it does and when it last ran. **Run now** runs it next. See
  [Background work](upkeep.md#background-work).

### Local library

- **Scans,** with **Scan now**.
- **Local Scenes,** those with Guessed details first. A Guessed detail was filled in from the file's name,
  folder or length. **Edit** opens a Scene's details.
- **Files matched to Catalogue Scenes,** and whether each was matched by its fingerprint or its name.
- **Remove or restore a file.** A file you remove is Ignored: scans skip it until you restore it. The file
  itself is not touched.
- **When there are any:** held-back scans, Missing files, unreadable videos, Ignored files, and Folds, which are
  Local Scenes that a source came to know and that became part of its Scene.

An **unreadable video** is damaged, or in a format Ether does not know. Try it in another player, then replace
it or convert it to MP4 or MKV.

**Editing from StashFlow.** Turn on **Edit a Local Scene in StashFlow** and choose the **Viewer who may edit**.
That Viewer can then save a Local Scene's title, date, details, Studio, Performers and Tags. The last three are
picked from the Catalogue. StashFlow cannot empty a title, date, details or Studio. A title has at most 200
characters, and details at most 5,000. Nobody can edit a Scene from StashDB or ThePornDB.

**Performer photos** on a Local Scene come from StashDB, so they need its key.

### Diagnostics

You never need this page yourself. It is there to quote from when you ask for help. Each number is explained
under [Diagnostics](upkeep.md#diagnostics).

## When something is wrong

Look at **Needs attention** on the **Status** page first, or press **Test** in the plugin's settings. Test
checks your keys, the Tags and Studios you left out, and the Hint providers. It names the one problem and its
fix.

| What you see | What to do |
|---|---|
| "App unavailable", or every request answers 404 | Turn **Stash** on in Ether's **Apps**. |
| Every request fails, or the reply is "invalid" | Check that the Stash URL ends in `/stash`, and that the authentication is **Bearer Token**. |
| Scenes browse but nothing plays | Ether needs a working indexer, and a debrid service or Usenet provider. |
| Play says the indexers could not be searched | Each failed, or Ether paused it. Check them in Ether's **Sources**. A Play two minutes later searches again. |
| Nothing is built | Choose StashDB's Scope, then press **Build the Catalogue** in **Plugin setup**. |
| A key was rejected | Correct it on Ether's **Integrations** page. |
| "StashDB's key was removed" | Save it again. Until then ThePornDB adds [very little](upkeep.md#when-stashdbs-key-is-removed). |
| A sync failed | Nothing: it is tried again within the hour. The whole error is on **Diagnostics**. |
| A folder scan is held back | If a disk is not connected, connect it. If you removed the files, press **Mark these files Missing** on the **Local library** page. |
| Background work "has been due for 2 hours" | Press its **Run now** on the **Status** page. |
| Storage is nearly full | Nothing: the oldest Releases are dropped, and are found again when played. |

For anything else, open an [issue](https://github.com/FizzWhirl/ether-adult-scenes-plugin/issues) with the numbers
from **Diagnostics**. Please leave out titles and names.

## Known limits

- **When StashDB is down,** Scenes still browse and play, and imports wait. Performer, Studio and Tag lists
  need it.
- **Pictures** of StashDB's Scenes load straight from stashdb.org, so the device must reach it. A ThePornDB
  Scene's picture comes through Ether, except in Kodi.
- **Some Studio logos stay blank.** Ether converts StashDB's SVG logos a few at a time, and cannot convert
  about a quarter of them.
- **The Catalogue is read-only.** Scans, scrapers, markers, images and galleries in StashFlow answer empty or
  with an error. Rating a Scene works.
- **Some lengths are worked out.** About a fifth of StashDB's Scenes have none. The plugin then uses the middle
  length of the files people matched to the Scene.
- **StashFlow's home counts** of plays, Scenes played and O's cover your whole history, Scenes no longer listed
  included.
