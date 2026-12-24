# User guide

How Adult scene apps (Stash) works and how to set it up. The [README](../README.md) is the short version.

> **Adults only (18+, or the age of majority where you live).** This add-on catalogues adult content.

Three apps are supported: [StashFlow](https://github.com/Alchemist-Aloha/StashFlow) (Android, iOS,
desktop), [Kodi's Stash add-on](https://github.com/gitgiggety/plugin.video.stash)
(plugin.video.stash) and Vela, Ether's own app. StashFlow does the most; the others' differences are
under [Connecting Kodi](#connecting-kodi) and [Watching in Vela](#watching-in-vela).

Contents: [What it does](#what-it-does) · [What you need](#what-you-need) · [Moving from 1.0](#moving-from-10) · [Setup](#setup) ·
[Connecting StashFlow](#connecting-stashflow) · [Rules](#rules) · [Connecting Kodi](#connecting-kodi) ·
[Watching in Vela](#watching-in-vela) · [Other Ether apps](#other-ether-apps) ·
[Known limits](#known-limits) · [Health](#health) · [Storage](#storage)

## What it does

- **Catalogue.** Imports Scenes from StashDB, ThePornDB or both, with their Studios, Performers
  and Tags, then syncs every hour. Each source is held as a Scope plus the Scenes Looked up. From
  StashDB the Scope is your choice (the whole of StashDB, from a year on, or Last N days) and
  it follows StashDB's merges, renames and deletions; from ThePornDB it is the Recent days, the
  Studios your Viewers favourite, and the Scenes your sources find Releases of. Outside the Scope, a search or a Studio's, Performer's or Tag's page looks Scenes up as a
  Viewer opens it, and what nobody touches leaves again after the Rolling window. With both keys
  ThePornDB adds only what StashDB lacks (see [Setup](#1-connect-a-catalogue-source-required)).
- **Playback.** On Play, it searches your Ether indexers for the Scene, keeps only Releases whose
  names match it, and hands them to Ether in order of your quality profile. Ether plays the first
  one that works. A Scene with a Release that starts at once is **Available**.
- **Play order.** Once Releases are stored, Play hands Ether every one not left out at once, in
  three groups, each in your quality order: those that start at once (held by your debrid
  service, or Usenet Releases found complete or that could not be checked), then Usenet
  Releases never checked, then torrents no debrid service holds (Ether may download one if you
  allow it). Play waits only while a Scene with nothing stored is searched, and then only until a
  search finds something it can hand over (the search goes on for the next Play), or when a Scene
  has only torrents no debrid service holds and you allow cached torrents only: then it searches
  again. A Scene left with nothing that starts at once is no longer Available, whatever left it
  so (a failed Play, a torrent the debrid service dropped, the running-time check).
- **Recheck.** Once a week, Background work asks your debrid service again about each Available
  Scene's torrents, and checks the first one's running time if it was not checked yet. It covers
  StashDB's and ThePornDB's Scenes alike, with either key or both, and asks neither source anything.
- **Usenet checks.** Usenet Releases a Play's search finds are handed over at once and checked
  with Ether straight after, their articles and their video's running time together. One found
  complete moves up and makes the Scene Available. One with missing articles, or whose video is
  far from the Scene's length (a trailer, another Scene), is left out and not offered again. One
  of the right length keeps what Ether read of it (height, container, size) for the stream menu,
  and one whose running time Ether could not read stays offered. A Scene's first debrid-cached
  torrent has its running time read ahead of Play too.
- **Hint providers.** Three third-party Stremio addons whose torrents carry Release names, all
  on by default: **TPB 4K Porn** (asked on Play by StashDB id, about 0.1 s, so for StashDB Scenes only, and its list of the
  StashDB Scenes it holds walked in the background), **Porn Tube** and the **Adult Stremio Addon**
  (their newest releases read every 30 minutes with the recent-release feed, or after 5 when no
  indexer could answer the feed). Every hinted torrent must still match the Scene and play through
  your own debrid account. A provider that fails or times out is skipped for 5 minutes, then 15,
  then an hour, so nothing waits on one that is down.
  **What they are sent.** TPB 4K Porn (`tpb-adult-addon.click`) is sent a StashDB Scene's id, in
  the address of the request, when a Scene with nothing ready to play is played or Prepared ahead
  (at most once an hour for one Scene); so it can tell which Scenes your Ether looks for. A
  ThePornDB Scene or a Local Scene is never sent. A Pack
  search also asks it for the file lists of its own Packs named after the Scene's Performers or
  Studio. Porn Tube (`ptube.ers.pw`) and the Adult Stremio Addon (`asa.00696900.xyz`) are never
  sent a Scene: they are asked for their lists of newest releases and for the torrents of entries
  on those lists. None is sent a Viewer, a key or a Scene's name; each sees, as any server does, the
  internet address your Ether asks from.
- **Scenes inside Packs.** A Pack is a Release that holds many Scenes in one torrent or Usenet
  post, such as everything a Studio released. When nothing that starts at once (a cached torrent
  or a Usenet Release found complete) turns up for the Scene itself, the add-on looks for a Pack
  holding it: the Hint provider's own Packs, then a search for the Performer's Packs and the
  Studio's Packs. It lists the files of Packs your debrid service already holds, or of Usenet
  Packs, finds the Scene's file by its name, and has Ether play only that file. A torrent site
  that names a Pack without an info hash has its torrent file fetched when the Pack is listed, and
  the Pack is read only if your debrid service holds it. At most 12 Pack searches and 16 Pack
  listings are made for one Scene (a Pack listed before costs nothing), and uncached torrent
  Packs are skipped. The Play's note says how many Packs were found and how many were, or were
  not, looked into, with the reason (not cached, no link, not listed yet).
- **What counts as the Scene's file.** A Pack posted as RAR archives is matched by the videos
  stored inside them; one whose archives are compressed cannot be. A Release named as an image set
  (`IMAGESET`, the Scene's photos) is never taken for the Scene and never read as a Pack. A Scene
  StashDB dates by year or month alone (`2000`, `2000-01`) counts any date inside that year or
  month as near its date, never as its exact day: a Release or a Pack's file of that year under
  another title is not taken for it. When the file's name is unclear (several files fit, or none
  quite does) and Ether lends the add-on your language model, the model is asked to pick one; its
  pick plays only if it passes the same checks as a name match, and the answer is remembered.
- **Checks inside Packs.** A Pack's file is checked on its own, so another Scene's file of the
  same Pack is not affected. One inside an archive is checked with its whole archive set, which
  may hold other Scenes' files, so it is left out for 30 minutes only. When a file of the wrong
  length is one Scene's file inside a Pack, only that file is left out for that Scene, and the
  Pack's next file that matches the Scene is checked instead (most often the right one is another
  Scene of the same day in the same Pack). The Pack is left out only when none of its matching
  files fits.
- **Prepared ahead.** New Scenes from anyone's Favourite Performers and Studios (StashDB's as its
  sync brings them, ThePornDB's as its sync, ThePornDB's Recent days or the
  recent-release feed bring them), or that anyone's saved filter lists, are prepared ahead after each sync: looked for before anyone plays them, so
  they play at once (see Settings). So are the day's top 10 trending Scenes on StashDB, and up to
  10 Scenes of each Group page StashFlow lists.
- **Favourites' Packs.** Favourite Studios' and Favourite Performers' Packs (StashDB's and ThePornDB's) are found and their
  file lists read ahead, so a Play picks the right Pack, and the right part of a 50-part Pack, at
  once (see Settings).
- **Learning search words.** Searches that found little because of words the add-on did not
  understand (`stokings`, `redhed`) are worked out by your language model, briefly during the
  search itself and otherwise later, and remembered, so the next search with those words is
  understood at once (see the Scene search below).
- **StashFlow.** Browse, search, filter, play, resume, rate and star, with each person's Watch
  history, Favourites, ratings and saved filters kept separately.

## What you need

- **Ether v0.4.2-beta.10 or later** (on Ether's beta channel: Maintenance › Updates › Channel). Ether refuses to install the add-on on an older one. Its
  setup steps need Ether 0.4's Plugin setup.
- **A Catalogue source:** a StashDB account and its API key (StashDB is invite-only; the free READ
  role is enough), a free ThePornDB account and its API token (open to anyone), or both.
- **Ether on PostgreSQL** (recommended, above all for the whole of StashDB). The whole of StashDB is
  about a million Scenes, some 40 GB of Ether's database; Last N days is a few thousand. SQLite has one writer: a sync's writes hold it for seconds, a re-index for
  minutes, and Ether's other writes wait or fail meanwhile. On PostgreSQL the same writes ran about
  three times faster.
- **Ether sources:** at least one indexer that covers adult releases, and a debrid service or a
  Usenet provider to play them. Without these, Scenes browse but nothing plays.
- **Optional: a language model** set up in Ether (Integrations › Language model). It
  learns search words and settles unclear files inside Packs. Without one, all of these simply stay off. A reasoning model works, but answers take a
  few seconds. Ether lists the add-on's use of it as two permission lines: **Uses your configured
  language model** (jobs and your own actions) and **Uses your language model while a viewer
  searches** (a few seconds inside a poor StashFlow search, below). You can revoke the second
  alone; searches then leave the words to the background job.

## Moving from 1.0

Ether refuses this version as an update over 1.0 ("kind was removed"), because the Performers
library 1.0 kept in Ether is gone. 1.0 stays installed and working until you reinstall:

1. Note your settings: they start again at their defaults, and your keys and folders are asked for
   again.
2. In Ether, open **Plugins**, open the add-on and press **Remove**.
3. Install the new package and press **Run setup**.

A reinstall loses the add-on's settings, keys and chosen folders; every Viewer's Watch history,
Favourites, ratings and playlist entries for these Scenes; Local Scenes' edited details; and the
Catalogue, which is built again. Your video files, and Ether's own sources, users and other
libraries, are not touched.

## Setup

Setting up takes about fifteen minutes of your time, then building that runs on its own: minutes for
Last N days, several hours for the whole of StashDB. Ether walks you through it in its **Plugin setup** drawer, one step at a time.

**Before you start**, have to hand:

- a **StashDB account** (by invitation, at [stashdb.org](https://stashdb.org)), a **ThePornDB
  account** (sign up free at [theporndb.net](https://theporndb.net)), or both;
- **sources in Ether**, or the details to add them: an indexer that covers adult releases, and a
  debrid service or a Usenet provider;
- **StashFlow** installed on the phone, tablet or computer you will watch on, or Kodi with its
  Stash add-on.

**Opening setup.** When you install the add-on, Ether offers to run its setup: press **Run setup**.
To come back to it later, open the add-on on Ether's **Plugins** page. Its Overview shows
**Continue setup** until every step is done or skipped; press **Open** beside it. Each step is
saved as you go, so you can close the drawer at any point and carry on later where you left off.
The steps are listed down the side of the drawer, each with a tick once done, and you can open any
of them in any order.

### 1. Connect a Catalogue source (required)

The add-on gets its Scenes, Performers and Studios from a Catalogue source: StashDB, ThePornDB, or
both. **Which to choose:** StashDB is invite-only; with an invite, it gives the Scope you choose
(next step), built once and then synced, and looks up the rest. ThePornDB is open to anyone; on its
own it imports its Recent days and looks up the rest as Viewers ask, as described below. With both,
StashDB stays the record.

Paste your StashDB **API key** (from your StashDB account page), your ThePornDB **API token** (from
the API page of your theporndb.net account), or both, into the step and press **Check the keys**.
The step saves them, checks each with its source and says what each answered; a key its source
rejected is marked beside its field. The step is done once every key you saved was accepted.

Until this step is done, Ether keeps the add-on's Scenes hidden. Each key is stored as a secret and
sent only to its own source. They are the same as on the **StashDB** and **ThePornDB** cards on
Ether's **Integrations** page: change them in either place. **Test connection** on each card, and
the add-on's **Test** button, say whether that source accepted its key.

With a ThePornDB token and no StashDB key, ThePornDB is the Catalogue, filled as Viewers use it:
a search in StashFlow, or a ThePornDB Studio's, Performer's or Tag's page opened there, has its
Scenes fetched from ThePornDB and kept (Looked up). A search asks ThePornDB within the Viewer's own request and answers with what
it finds (ThePornDB's best results for the words), and a Studio's or Performer's page opens with
their newest Scenes, each next page fetched as the Viewer scrolls, the page counting all of
ThePornDB's Scenes of them; this takes a few seconds more than a search of what is kept. ThePornDB is asked no
more than once every 3 seconds from the whole add-on, and waits longer after it refuses requests;
a Viewer's request goes ahead of Background work's next one, or waits a few seconds for its turn.
When ThePornDB cannot answer in time (refusing requests for a while, slower than 4 seconds, or
down), the search or page answers with what is kept already, nothing fails, the next page tries again, and Background work fetches it ("What Viewers look up on
ThePornDB"): the same search a little later shows it. The same words searched again within a day
ask ThePornDB nothing. Opening a Studio or Performer also has Background work bring their newest
250 Scenes; a Studio or Performer a Viewer favourites brings their whole history, newest
first, over the following hours (Background work's "Whole histories from ThePornDB"). Once no
Viewer favourites them, the walk stops, and what it kept is ordinary: what nobody touched leaves with
the Rolling window ([Untouched Scenes leave](#untouched-scenes-leave)). Kept Scenes look and play like any
other; their pictures come through Ether.
The recent-release feed fills it too: your indexers' newest Releases, and the Hint providers'
while they are on, are Matched to ThePornDB Scenes, and a Matched Scene is kept: that Scene alone,
never its Studio's whole history, however many of the Studio's Releases turn up (a Studio's whole
history comes only from a Viewer's Favourite). A Release ThePornDB answers with an error holds
up no other: it is tried again after 5 minutes, then about once an hour, and given up only when it
still fails more than a day after the first error. With ThePornDB alone, the
Status page's Scenes in Ether and the Scenes Available are as each hourly sync left them.
**ThePornDB's creator sites** (the ThePornDB tab) decides where creator sites' Scenes are kept: a
creator's own page on a clip platform (a Studio named like `ManyVids: <creator>`, or one under such
a platform), or a single creator's own Studio (one named after a Performer of the Scene, or one with no
parent or network that has one person in at least 80% of its newest 25 Scenes; the add-on reads a
Studio's newest Scenes once, while importing the newest Scenes for ThePornDB's days to import, and again after about 90
days). They are most of ThePornDB's new Scenes, and your indexers find few of them: measured in
December 2026, about 1 in 70, against 2 in 5 of studios' Scenes. **Only when looked up**, as
installed, keeps them when a search, a Studio's, Performer's or Tag's page, a Favourite's history or
a Release found for one brings them, and never through ThePornDB's days to import; once kept they leave
with the Rolling window like any Scene nobody touched. A single creator's own Studio is told apart once its
Scenes have been read, so its first Scenes the import meets are kept as a studio's. **Off** keeps
none (a Studio found to be a single creator's stays out of a search too); **On** keeps them like any
other. A switch saved before this choice existed stays Off or On.
A Studio's whole history, its own sites' too, comes from a Viewer's Favourite: favourite it in
StashFlow, and its Scenes are imported and kept for as long as it is a Favourite. **ThePornDB's days of recent
Scenes** (in the ThePornDB tab) keeps every Scene ThePornDB dates on each of the last that many days, up to yesterday, and
rolls forward a day each day (Background work's "New Scenes from ThePornDB"). It is 30 as installed,
so a new install has the last month to browse (with a StashDB key too, where it fills the newest days
StashDB's users have not added yet); set 0 to stop it. A day is about 3,900 Scenes before the other choices (about 500 once creator sites are
left out) and 150 requests. ThePornDB fills a day in over weeks (a month on, a day lists about 40%
more studio Scenes than the day after it ended), so each day is walked again when it is 7 days old
and again at 30 days, keeping only what was added since: about 150 more requests each time, two such
walks a day, after the new days. The walk at 30 days runs only while **ThePornDB's days to import** or **Keep
untouched Scenes for** is more than 30, as otherwise what it brought would be removed as it came
(see [Untouched Scenes leave](#untouched-scenes-leave)). A day already more than 30 days old when you raise the days gets
its first walk only. So a long window takes hours at first (with ThePornDB alone its days go ahead of the rest of
Background work until they are all imported, raised days too; with StashDB too they take their turn
with the other long work, StashDB's build first; either way New releases and the sync take turns with them) and the Catalogue grows by every day it adds: Ether holds at most 2,000,000 items for the add-on. The other What to import choices,
creator sites included, still apply. Unstarring a Favourite, or lowering the days, makes what
they brought ordinary: what nobody touched leaves with the Rolling window.
ThePornDB's JAV titles and its movies are kept only when **ThePornDB's JAV titles** and
**ThePornDB's movies** are switched on in the ThePornDB tab (both off at first); then they come
in the same ways. A JAV title's label is its Studio and its product code (`SAVR-242`) its code: a
Release in the feed named by that code is Matched to it, as Play finds Releases by it. ThePornDB
lists some JAV titles a second time among its movies: those copies, told by the product code their
title starts with, are left out. With ThePornDB alone a search shows its JAV titles and movies
with its Scenes; when several searches follow each other quickly, they may come a little later. A movie is
one long Scene, not linked to the Scenes inside it. Its Releases are Matched by its title and volume with
its Studio or year (the running time decides when a volume's Release names neither), never by a Performer: a
Release cut into the movie's scenes ("Split Scenes") is not taken, since no one file of it is the movie, and
Packs are not searched for it. Rules can tell them apart by **Scene type**
(JAV or Movie; a Scene has none).

With a StashDB key as well, StashDB is the record and ThePornDB fills only what it lacks. All of
the above still happens, but a ThePornDB Scene is kept only when StashDB has no Scene of the same
Studio on the same day with a Performer in common (with no Performers listed, the same title),
so no Scene shows twice: a search, a Favourite's history and the recent-release feed all leave
out what StashDB holds. A search's answer from ThePornDB checks this with StashDB within the
Viewer's request too, for about 6 seconds and with a limit on what one search asks of StashDB, so a
new search usually answers within 8 seconds. What is not checked by then is not listed yet: the same
search 10 seconds later goes on with it, and so does Background work by itself. A result StashDB holds shows as StashDB's Scene in its place, added to the Catalogue
if it did not hold it yet. A Studio is the same on both when its name and its web site agree (its
name alone when ThePornDB has no web site for it). Where the names agree but the web sites do not
(ThePornDB often gives the network's), a Scene counts as StashDB's only when its title is the same
too, with a Performer in common. Favouriting a Studio whose name and web site both agree brings the other's
missing Scenes too. Opening a StashDB Studio's or Performer's page in StashFlow also fetches
the same Studio's or Performer's Scenes from ThePornDB while the Viewer waits, newest first, as a
ThePornDB Studio's page does, but only where ThePornDB clearly has more of them: at least 20 Scenes
more than StashDB, and at least a tenth more. The Scenes StashDB lacks then show among StashDB's in
date order, and the page counts StashDB's Scenes plus those kept. ThePornDB is read only as far back
as the page shown reaches; when it is slow, what is still missing shows on a later visit. Whether ThePornDB has more is
asked once a month a Studio or Performer (one ThePornDB request and one StashDB request); a Studio
with 10,000 Scenes or more on ThePornDB (its count stops there) is left as StashDB's. A Studio is
taken as the same here only when its name and web site agree, and a Performer only once paired. The feed asks StashDB first, and ThePornDB only for a Release StashDB has no
Scene for. **ThePornDB's days to import** keeps
only what StashDB lacks too. A ThePornDB Scene's Tags that StashDB holds by name or alias (case
and punctuation aside: `big-tits` is StashDB's `Big Tits`) show as StashDB's, so a Tag filter in
StashFlow, and **Leave out these Tags**, cover both sources' Scenes; a Tag StashDB lacks stays as
ThePornDB names it, and opens, lists its Scenes and is starred as ThePornDB's (the Tags screen lists
it under **Favourites only**). StashDB's Tag list is read for this once a week (about 30 requests); while
StashDB cannot be asked and it has never been read, ThePornDB Scenes wait in Background work.

A StashDB key saved on an install that already holds ThePornDB Scenes has each of them
looked for on StashDB, in Background work ("ThePornDB Scenes into StashDB"; ThePornDB is asked again
only about those StashDB may hold, so an hour or two for a large Catalogue). One that is surely a StashDB Scene (exactly one
StashDB Scene of the same Studio, or of one of the same name at another web site, on the same day, both naming Performers with one in common, with the same title,
and no other ThePornDB Scene for it) is **Merged** into it: its Local files and Releases become the
StashDB Scene's, and each Viewer's plays, resume point, O-count, rating, chosen version, Ether
favourite and playlist entries follow on their next StashFlow request (a playlist gets the StashDB
Scene at its end; its ThePornDB entry stays where it was and plays the StashDB Scene). The
ThePornDB Scene leaves every list for good, and an old link or a Play of it reaches the StashDB
Scene. A favourite, rating or playlist entry given to it in Ether's own apps after its Viewer's
history moved stays on it. Anything less sure is left as it is:
a Scene shown twice is better than two Scenes made one, which cannot be undone. The hourly sync
notes a ThePornDB Scene it fetches again that StashDB has come to hold, and the task Merges it after
its next daily look (below), within a day, once no other ThePornDB Scene could be the same one. StashDB
is filled by its users and lags on the newest days, so with both keys the task also looks again,
once a day, for each ThePornDB Scene released in the last 30 days (StashDB requests only), and
Merges those StashDB has added since, by the same rule; one whose day at that Studio has another
StashDB Scene naming Performers, or two ThePornDB Scenes for one StashDB Scene, is left as it is. The add-on's Performer,
Studio and Tag Favourites are not moved by this. A ThePornDB Scene whose StashDB Scene What to
import leaves out is not Merged: it stays as it is.

With both keys, a Local file ThePornDB knows by its pHash (one StashDB did not know) becomes the
StashDB Scene's Local file when StashDB surely holds the same Scene (as for a Merge: the same
Studio, day and title, a Performer in common); otherwise it is the ThePornDB Scene's, shown with
StashDB's Tags and synced like any other. A file whose ThePornDB Scene What to import leaves out,
or one ThePornDB deleted, stays a Local Scene.

Remove StashDB's key from an install with both, and the Catalogue keeps StashDB's Scenes, but
nothing can then ask StashDB which ThePornDB Scenes it holds. Until the key is back, ThePornDB adds
only what Viewers look up, and of that only the Scenes of Studios StashDB was found, while the key
was there, not to hold (a Studio StashDB holds, one it has the name of, or one never looked for, brings nothing); Favourites'
histories and **ThePornDB's days to import** wait, and
Needs attention says "StashDB's key was removed: ThePornDB adds only what Viewers look up until it
is back". Local files found on ThePornDB by their pHash follow the same rule. The hourly sync still
keeps the ThePornDB Scenes current. Once the key is saved again, the ThePornDB Scenes kept
meanwhile are looked for on StashDB and Merged where they surely are its Scenes.

A search or a Studio ThePornDB will not answer (an error other than asking too fast) is given up,
noted in the add-on's log, and the searches after it go on.

Kept ThePornDB Scenes are synced every hour: those ThePornDB changed are fetched again (and a
Performer ThePornDB renamed is renamed on them), and a Favourite ThePornDB Studio's or Performer's
new Scenes are brought in, even while none of its Scenes is kept (with both keys, when StashDB
holds them all). At most 40 Favourites' histories are checked an hour, taking
turns, so with more each is checked every few hours. A Favourite made before the token was saved
has its history brought once it is. Remove the token, or turn ThePornDB's card off, and
the sync stops: the Scenes stay in the Catalogue and still play, and the **Status** page's Catalogue
panel says they are no longer synced. Nothing is deleted.

### 2. Choose what to import (optional)

This step asks the settings of three tabs, later found in the add-on's settings: **StashDB**,
**ThePornDB** and **What to import** (see [Settings](#settings)). A source's settings show only once it is connected. With StashDB, choose **StashDB's Scope** first; none is chosen for you, and nothing is built until
you choose:

- **The whole of StashDB**: about 1.1 million Scenes, hours to build and tens of gigabytes of disk.
  PostgreSQL is recommended for it: on SQLite a sync's writes hold up the rest of Ether. Every
  Scene is there at once, even while StashDB is down, nothing is looked up and nothing is removed.
- **From a year on**: every Scene from **Released from (year)** on; older ones are looked up.
  Smaller and quicker to build, by how recent the year is.
- **Last N days (set below)**: the Scenes StashDB dates within **StashDB's days to import** (30 unless you
  change it, a few thousand Scenes), built in minutes, the newest first; each hourly sync adds the
  new days' Scenes. The smallest: everything older is looked up, a few seconds the first time a
  search or page reaches it, and leaves again with the Rolling window once nobody touches it.

On either of the last two, a StashDB Studio or Performer a Viewer favourites brings their whole
StashDB history, whatever its dates, over the following minutes (Background work's "Whole
histories from StashDB"); the other choices below still apply to it. Once no Viewer favours them,
a walk under way stops and what it brought is ordinary: what nobody touched leaves with the Rolling
window (below).

On From a year on and Last N days, nothing outside them is out of reach: a Viewer's search in
StashFlow, and a StashDB Studio's, Performer's or Tag's page, ask StashDB within the request and
keep what it finds (What to import's other choices still apply), so each Scene opens and plays. A
Studio's, Performer's or Tag's page counts all of StashDB's Scenes of them, and each next page is fetched as the Viewer
scrolls. When StashDB is slow, the page shows what is held and Background work ("What Viewers look
up on StashDB") fetches the rest. On the whole of StashDB nothing is looked up. With a ThePornDB
token too, StashDB is asked first and ThePornDB in the time left, each Scene shown once (StashDB's
where StashDB has it); a StashDB Studio's or Performer's page counts StashDB's Scenes plus
ThePornDB's extras kept (below). A StashDB Tag's page asks ThePornDB by every ThePornDB Tag shown
as it, and counts its missing Scenes the same way; a Tag only ThePornDB has asks ThePornDB alone.
When StashDB takes the time, ThePornDB's part is left to
Background work and shows next time.

The hourly sync keeps what is held up to date on either: StashDB's edits to any Scene held (one
looked up, a Favourite's, or one older than the Recent days now) are applied whatever its date, and
new Scenes within the Scope come in; an edit to a Scene not held brings nothing, as a later lookup
fetches it as it is then. StashDB's 500 trending Scenes, fetched once a day, are kept too, so
`trending` and **Trending on StashDB** list as many as on the whole of StashDB.

#### Untouched Scenes leave

What is looked up does not stay for good, or the Catalogue would grow without end. **Keep untouched
Scenes for (days)** (in the What to import tab; 30 as installed, 1 to 365) is the Rolling window: once a day Background work ("Removing untouched Scenes") removes each Scene
outside its source's Scope that nobody touched and that was not looked up or opened within that many
days. A Recent days Scene is counted from its date (by the longer of the Rolling window and that source's
Recent days), so the recent days roll on, ThePornDB's too. A removed Scene is found again by the
next search or page that reaches it. Never removed:

- a Scene played, rated, starred or put in a playlist in StashFlow or Kodi, by any Viewer;
- a Scene played in any app, Ether's own included (Ether tells the add-on of each play);
- a Scene with a Local file (or a Missing one still waiting), or a Release file a Favourite's Pack
  Matched to it;
- a Scene of a Favourite Studio (its sub-studios' too) or Performer, or of a Favourite's whole
  history;
- a Scene in StashDB's Scope (every one on the whole of StashDB; from the year on, on From a year on);
- a Local Scene, and a ThePornDB Scene Merged into StashDB's.

A StashDB Scene that a ThePornDB Scene was Merged into stays for whatever kept either: what a Viewer
did with the ThePornDB Scene counts for it, before that Viewer comes back too, and so does the day it
was last looked up or opened. A Scene from before StashDB's year whose last Local file goes stays by
these rules as well.

**Warning: favourites, ratings and playlist entries made in Ether's own apps (Vela, Plex,
Jellyfin; not StashFlow or Kodi) are not seen.** Ether tells an add-on nothing of them, nor of a
Scene opened there (so that does not restart its Rolling window), and lets it
read a Viewer's state only within that Viewer's StashFlow or Kodi request: for a Viewer who also uses
StashFlow or Kodi, their Ether stars and playlists are read once a day, and their ratings of the
Scenes about to go. A Scene starred, rated or put in a playlist only in Ether's own apps can be
removed, and Ether's state of it is lost for good: it does not come back when the Scene is found
again. As shipped, the Scenes are shown to StashFlow and Kodi alone; this matters once you publish
the Scenes library to Ether's own apps in Ether's console, and the removal runs then too.

On the whole of StashDB with no ThePornDB Scenes nothing is removed, and the task does not run. With no
Scope chosen, no StashDB Scene is removed.

**A smaller Scope** (the whole to From a year on or Last N days, a later year, Last N days
from a year, fewer days in **StashDB's days to import**) walks StashDB nothing again. After you save it, the
task runs on Background work's next schedule (within minutes) rather than waiting for the next day,
and lists the Scenes the new Scope leaves out; the next day's run removes those nobody touched (by
the rules above; one opened within the Rolling window stays too, the whole of StashDB included).
Before a listed Scene goes, each Viewer who used StashFlow or Kodi in the last week must have
read the list (their app does it over its first requests of the day); a part they have not read
waits another day. Up to 50,000 go a day, so a Catalogue of the whole of StashDB narrowed to recent
days empties over about three weeks, a page at a time, while Ether stays responsive. A wider Scope
walks StashDB again, as any other change under What to import does.

Then narrow it to what you watch if you like: which genders to require or leave out, the shortest
length, Performers' ages, and Tags and Studios to leave out. Each choice is explained under
[Settings](#settings). Choose now: changing these after the first build means checking every
StashDB Scene again (a smaller Scope aside, above).

With ThePornDB alone the add-on imports the newest Scenes for **ThePornDB's days to import**, the Scenes your sources
find Releases of, your Viewers' Favourite Studios and Performers, and what a Viewer opens or
searches for, and these choices say which of their Scenes are kept. To widen it, set a
different number in **ThePornDB's days to import** (30 as installed; see above), or favourite a Studio in StashFlow. **ThePornDB's creator sites** is Only when looked up: a creator's
own page or Studio comes in only when a Viewer looks it up or a Favourite brings it (see above). These ThePornDB settings sit right after StashDB's, before What to import; without a ThePornDB token they do nothing.

### 3. Build the Catalogue

With ThePornDB alone, **Build the Catalogue** imports the newest Scenes for ThePornDB's days to import at once: every
Scene ThePornDB dates on the last 30 days up to yesterday (or as many as you set), the newest day
first, so the first Scenes are browsable within a minute. The step passes once pressed and shows how
far it has got ("New ThePornDB Scenes: 2 of 30 days, 812 Scenes kept"). The press carries on to the
last of the days, about 4 hours at ThePornDB's pace (longer while New releases or the sync take turns with it),
ahead of the rest of Background work; each new day is
then added once it ends, taking its turn with the other long work. Beside it, a Studio's whole history is imported when a
Viewer makes it a Favourite, so carry on with the next steps. With the days at 0 there is nothing to import:
the step says so, and finishes once a Favourite Studio is imported.

With StashDB, press **Build the Catalogue** once StashDB's Scope is chosen (until then the step
says to choose it). The StashDB build starts within 15 minutes, and the step finishes once
it is running, showing how far it has got (for example "Building: 12,345 of 1,100,000 Scenes so
far"); the Status page follows it from there. The newest Scenes come first. Last N days is
built in minutes; the whole of StashDB takes several hours, browsable within the first hour, and
carries on when you close the drawer, so carry on with the next steps while it runs. Until it finishes, the add-on's
other background work (New releases and the rest) waits. If StashDB refuses the key meanwhile, correct it and
press **Check the keys** or **Test**: the build carries on within 15 minutes. After the first
build the Catalogue syncs every hour by itself.

### 4. Set up sources

The add-on finds and plays Scenes through Ether's own sources. Press **Open Sources** to go to
Ether's Sources page and add:

- an **indexer** that covers adult releases, and
- a **debrid service** or a **Usenet provider**, to fetch what the indexers find.

Then come back to setup. The step checks every few seconds and finishes once Ether lists an
indexer, naming the ones it found. Without sources you can browse Scenes but not play them.

### 5. Add your own files (optional)

If you already have files of Scenes, pick the folders that hold them, press **Save**, then **Save
and continue**. The add-on only ever reads them: it
matches each file to its Scene and plays your copy before looking anywhere else. Skip
this step if you have none; you can pick folders at any time in the add-on's settings, under
**Folders this plugin can read**. More under [Your own files](#your-own-files).

### 6. Connect an app (StashFlow, Kodi or Vela)

StashFlow and Kodi reach the add-on through Ether's **Stash** app, which starts turned off. First
press **turn Stash on** in the step, switch **Stash** on (once, for everyone), then come back to setup. Vela needs
neither Stash nor a sign-in here: turn it on in the Scenes library's **Show in apps**. Ether does not
tell the add-on about the switch: if creating the sign-in below says "app unavailable", Stash is
still off.

Each person who watches is a Viewer in Ether and needs their own sign-in. In the step:

1. Choose the person under **Choose a viewer** and press **Create app sign-in**. The step shows a
   **Server address** and an **Access token**, each with a copy button. The Server address is
   the Stash app's published address if you set one (**Apps**, Stash, **Published addresses**),
   for example a remote address; otherwise it is the address you opened Ether's console from. So
   open the console from your network address (such as `http://192.168.1.20:32720/ether`), not
   `localhost`, or StashFlow on a phone cannot reach it. The token works at any of Ether's
   addresses.
2. In StashFlow, add a server. Paste the Server address as the **Stash URL**, set the
   **Authentication Method** to **Bearer Token**, and paste the Access token as the **Token**.
   Save it.

For Kodi, use the same sign-in, but the token goes in the add-on's server address: see
[Connecting Kodi](#connecting-kodi).

The step checks every few seconds and finishes when StashFlow or Kodi first connects, or when a
Scene plays in Vela. The access token is
shown only once: if you lose it, make another sign-in (Ether's **Connect apps** page lists them
and can remove one). To connect someone else later, see [Connecting StashFlow](#connecting-stashflow).

### 7. Play a Scene

Open any Scene in StashFlow, Kodi or Vela and press **Play**. A Scene's first play can take a little longer
while Ether finds a good copy. The step finishes when the app reports the play, and setup is complete.
Kodi reports none, so there it finishes when Ether has a copy to give it.

### After setup

The add-on's **Status** page shows six of these steps as a checklist (all but Add your own files)
until a Scene has played; there, Build the Catalogue is done when the first build finishes, and Set up
sources when Ether lists an indexer, as in setup. With ThePornDB alone, Choose what to import is done
when Build the Catalogue is pressed, and Build the Catalogue when the first new ThePornDB Scene is
kept (both also when a Viewer's Favourite Studio is imported); the
Catalogue panel shows **ThePornDB's days to import** so far ("3 of 30 days, 1,234 Scenes kept",
then "; 2 days checked again" for those of the last 30 days walked again). Then it shows
one line such as "Working: 4,321 of 12,345 Scenes Available, synced 12 minutes ago." Setup then stays
finished: a key you later remove (leaving no Catalogue source), or one its source rejects, shows
under **Needs attention** with its fix, naming StashDB or ThePornDB, not as a step again. While Needs attention holds anything, the line leaves out "Working" and
ends "See Needs attention." A StashDB key added after setup starts no import by itself: open **Plugin setup** (**Continue
setup** while a step is left) on the add-on's **Overview** tab again, choose its Scope, press **Save and
continue**, then **Build the Catalogue** (the button
is on this page too). Needs attention, Test and the StashDB tab say so. Ether's own **Sync now**, in the add-on's settings, does not
start it. While nothing is counted or synced yet, the line says so and what to
do next instead: "Nothing is built yet. Press Build the Catalogue…", or with ThePornDB alone
"Nothing is imported from ThePornDB yet. Press Build the Catalogue…".

**Test**, in the add-on's settings, gives the same verdict in a sentence or two. It checks the
StashDB key and the ThePornDB token (naming the one its source rejected), the Tags and Studios you left out, and the Hint providers. Then it says the one
problem and how to fix it; or, when nothing is wrong, the next step; or, when you are set up,
"Working" with how many of your Scenes are Available and the last sync. It adds, only when true, how many
of the Hint providers that are switched on did not answer, storage when it is nearly full, and any
Tag or Studio you left out that StashDB no longer knows (with a ThePornDB token too, that neither
knows; with ThePornDB alone, that ThePornDB does not know). It asks ThePornDB about 4 names at most,
and leaves out a name ThePornDB did not answer about. It checks the token ahead of the add-on's own
requests, and leaves it out when those are too far ahead.

### Settings

The settings are five tabs, in the order you decide them: **StashDB**, **ThePornDB**,
**What to import**, **Playing Scenes** and **Local files**. Nothing is folded away: a setting shown only
when it applies (a year, a provider's own switch, a number of Packs) sits under the choice it
depends on.

The **StashDB API key** and the **ThePornDB API token** are not among them: each is on its own
card on Ether's **Settings › Integrations** page (the ThePornDB card works as the StashDB card
below does, for ThePornDB's sync). The card also shows how many Scenes the Catalogue holds and when it last
synced, and has a switch: turned off, the Catalogue stops syncing (the Status page's Next sync says
so) and keeps what it holds; Play and your own files still look names up on
StashDB. Turn it on again to sync. Delete on the card removes the key and turns it off.

**StashDB** is how much of StashDB is imported ahead. With no StashDB API key saved the tab says
StashDB is not connected and where the key goes; its settings show once one
is saved (with the key deleted later, the year or days of the Scope you had chosen stays in view).

- **StashDB's Scope**: the whole of StashDB, from a year on, or Last N days (set below) (see
  [Choose what to import](#2-choose-what-to-import-optional)). No default.
- **Released from (year)**: with From a year on, StashDB Scenes before that year are left out of
  the build and looked up instead (2010 leaves out about 12%). 2020 as installed, from 1900 to 2100.
  With no year (a 0 an earlier build saved), nothing is built and Needs attention asks for the year.
  Shown only on From a year on.
- **StashDB's days to import** (30, up to 365): StashDB imports the Scenes from that many
  recent days, then each new day. Shown only on Last N days. 0: none.
- **Start StashDB's import**: where to start the first import once the Scope is chosen: **Build the
  Catalogue** in **Plugin setup**, on the add-on's Overview tab. Until then choosing a Scope starts nothing.

**ThePornDB** is how much of ThePornDB is imported ahead (recent days and the Scenes only ThePornDB
lists). Its settings show once a ThePornDB API token is saved.

- **ThePornDB's days to import** (30, up to 365): ThePornDB imports the Scenes from that many
  recent days, then each new day. 0: none.
- **ThePornDB's creator sites** (Only when looked up), **ThePornDB's JAV titles**, **ThePornDB's movies** (both off): see
  [Connect a Catalogue source](#1-connect-a-catalogue-source-required).

**What to import** says which Scenes the Catalogue keeps, from either source, and how long untouched
ones stay. Scenes left out are not stored. A walk of every Scene (the build, or a rewrite) asks StashDB
without those left out by Tag or Studio, or outside the Scope's dates, so they are not even
downloaded and the walk is shorter; an hourly sync's changed Scenes are downloaded and then left
out.

Changing the Scope or What to import later rewrites the StashDB Catalogue: the next sync checks every StashDB
Scene, removing those now left out and adding those now wanted. A smaller Scope is the exception:
it walks nothing, and the Scenes it leaves out go through
[Untouched Scenes leave](#untouched-scenes-leave). A ThePornDB Scene is checked when
it is kept (fetched, walked or synced), so one kept before a change stays. A change made while the first build or a sync is
running takes effect in full at the sync after it. Leaving out more Tags or Studios than
before downloads all of StashDB once for that rewrite, to find the Scenes to remove; a Scene with a
Local file stays, and one played goes too.

On Last N days that rewrite asks for the days alone. A StashDB Scene held from before them with a Tag or
Studio you now leave out goes through [Untouched Scenes leave](#untouched-scenes-leave) instead: it
is listed within minutes and removed by the first daily pass at least 24 hours later, looked up or
not; put the Tag or Studio back before then and it stays. What is never removed there
stays, such as a Scene played, or a Favourite Studio's or Performer's. A gender, an age or a length you
now leave out does not reach the Scenes held from before the days: they leave as they age.

Wanting more again (a Tag, a Studio or a gender no longer left out, a lower length, ThePornDB's JAV
titles, movies or creator sites) walks every Favourite's history again, and ThePornDB's recent days, so
their older Scenes come in too.

- **Women**, **Men**, **Trans women**, **Trans men**, **Intersex people**, **Non-binary
  people**: each Required, Allowed or Left out. A Scene needs at least one Performer of a
  Required gender, and none of a Left out one.
- **Youngest age** and **Oldest age**: a Scene is left out if a Performer of a Required gender
  (any Performer, when none is Required) was younger or older on its date; Performers without a
  birth date (on StashDB, or a birthday on ThePornDB) are not judged.
- **Leave out these Tags** and **Leave out these Studios**: type to search StashDB and ThePornDB
  (whichever has a key) and pick each as a chip; each choice says which of them has it, and a name
  both have is one choice that leaves out both. While ThePornDB asks the add-on to wait, the
  ThePornDB names already in the Catalogue are offered instead (Virtual Reality is about 4% of Scenes, JAV about 2%). A parent Studio takes its
  sub-studios with it. **Test** names any your sources no longer have.
- **Shortest length (minutes)**: when the Scene's source knows its length.
- **List Scenes before their release date** (off): StashDB and ThePornDB list some Scenes ahead of
  their release, and none can play yet. Off, such a Scene is kept back and appears in the hour after
  its date comes (UTC); on, it is listed at once. A Scene you have a file of is always listed.
  Turning it off keeps back Scenes from the next sync on; one already listed stays until its
  source next changes it.
- **Performers screens list**: who the Performers screens list. Left empty, they list the genders
  you set to Required, or everyone when none is. Pick genders here to list exactly those instead.
  Everyone still shows on their own Scenes and in search.
- **Keep untouched Scenes for (days)** (30, 1 to 365; a 0 saved by an earlier build reads as 30):
  the Rolling window, after which an untouched Scene from either source outside its Scope leaves (see
  [Untouched Scenes leave](#untouched-scenes-leave), and its warning on Ether's own apps).

For the ages and the shortest length, 0 means no limit (Ether's settings cannot leave a number empty).

**Playing Scenes** is how Scenes are found and made ready to play. All of it is optional.

- **Ask Hint providers** (on): one switch for the three third-party Stremio addons. They are asked which
  torrents they have for a Scene, so Play can start without a search. They only suggest: each
  torrent must still Match the Scene, and plays through your debrid account. Off, none is asked.
- **TPB 4K Porn hints**, **Porn Tube hints**, **Adult Stremio addon hints**: under it while it is
  on, a switch for each Hint provider, to stop asking one of them. TPB 4K Porn is asked about
  StashDB Scenes only.
- **Leave out these indexers**: this add-on's searches skip them. Ether's own movie and TV
  searches still use them.
- **Away from home, play first** (up to 1080p): outside your home network, Releases up to this
  resolution are tried first; higher ones still follow if those fail.
- **Prepare new Scenes ahead** (on): see below. StashDB's and ThePornDB's new Scenes.
- **Read Favourites' Packs ahead of Play** (on; StashDB's and ThePornDB's Favourites) and **Usenet Packs read a day** (default 40): see below.

**Local files** is how your own files are read (the folders themselves are picked below the
add-on's settings: see [Your own files](#your-own-files)).

- **Scan every (minutes)** (60, at least 15): how often the folders you picked are read; the Local
  library page also has Scan now.
- **Largest loss without asking (%)** (10): a scan that would lose more than this share of a
  folder's files, or a whole subfolder of 3 or more, waits for you to confirm it.
- **Keep Missing files (days)** (7): days of healthy scans before a Missing file is removed; its
  Scene is hidden meanwhile, not deleted.
- **Edit a Local Scene in StashFlow** (off) and, under it once on, **Viewer who may edit**: lets
  one Viewer, usually you, change a Local Scene's details from StashFlow. See the Local library
  page, under Health.

### Scenes prepared ahead

After each sync, new Scenes (released in the last 90 days) from anyone's Favourite Performers and
Studios are **prepared ahead**. A ThePornDB Scene is new when ThePornDB added it in the last two
days and its hourly sync, ThePornDB's Recent days or the recent-release feed brings it;
the Scenes a Favourite's whole history brings are not new. For each, Background work (see Health)
looks through the results Ether already saved (from its checks for new releases and from earlier
searches), checks Usenet and debrid, and stores what it finds, so pressing Play answers at once. It
asks your indexers nothing: Ether keeps their searches for Plays. So many Scenes have nothing found
this way, and pressing Play on one searches your indexers then, as for any other Scene. It queues at
most 30 new Scenes per sync and prepares them one at a time, waiting while someone's Play is being
prepared. A Scene with nothing to play yet is looked for again 12 hours, 1 day and 3 days later. When a Play's
own search reaches no indexer (each failing, or paused by Ether after failures), Play says the
indexers could not be searched, and a Play two minutes later searches again.
The job starts at most 40 in a day, retries included. Reaching the limit is normal: more Scenes are
prepared ahead the next day. **Prepare new Scenes ahead**, switched off, stops all of this, the
trending and Group Scenes below included; a Scene with a Local file is still looked for when opened. A Scene is
left out only when it already has a Release that starts at once; one holding only Usenet Releases
never checked, or torrents no debrid service holds, is prepared ahead (and the recent-release feed
and the Hint providers still bring it new Releases), so it can become Available.

Besides new Scenes, Background work prepares ahead the day's top 10 trending Scenes on StashDB
(once a day) and, when StashFlow lists a Group page, up to 10 of its Scenes not yet Available.

**Favourites' Packs** are read ahead too. Background work looks in the same saved results for the Packs of
anyone's Favourite Studios and Performers, StashDB's and ThePornDB's alike (by name, under the
same limits), a newly starred one first, and reads the file lists of
those that can play now: debrid-cached torrents, torrents named without an info hash (read if
your debrid service holds them), and NZBs. Each Pack's file list and the dates its
files name are kept for good, so a Play matches the Scene's file without reading the Pack again, and
for a Pack in numbered parts goes straight to the part whose dates hold the Scene. Nothing is
downloaded.

Each Pack read is then matched against the Favourite's own Scenes (a Studio's with its
sub-studios': a parent Studio's Pack holds them), file by file, and a Scene whose
file it holds is **made Available** before anyone presses Play; one already Available gains the
file as another version. A file two Scenes match equally is left for Play to decide. Each time a
Favourite is looked at, the Scenes StashDB has added for it since are matched against the Packs
already kept for it, without reading those Packs again; a torrent Pack is first asked of the debrid
service again, and one no longer cached gives its file for Play to download, not Available. A file
in a debrid-cached torrent makes its Scene Available at once. A
file in an NZB first has its own Usenet check, which reads its running time: only a complete file
of the Scene's length makes the Scene Available. These checks spend **Ether's daily background
Usenet checks** (20 a day unless you raise them in Ether: Sources › Indexers › Daily budgets),
shared with recent Releases, which go first; then Scenes not yet Available, newest first. An
extra version of a Scene already Available is not checked ahead: Play offers it after the Scene's
checked versions, and it is checked only if the Scene stops being Available. A file whose check
cannot be made (its indexer does not answer three times) is offered as it is, and makes its Scene
Available. Checks left over wait for the next day; the job's last line and Diagnostics say how
many wait. A Usenet Pack posted as RAR sets is not
checked ahead: its Scenes are checked when played. Its settings:

- **Read Favourites' Packs ahead of Play** (Playing Scenes; on): off, Packs are only looked into when a
  Scene is played.
- **Usenet Packs read a day** (Playing Scenes; default 40): reading a Usenet Pack's file list
  fetches its NZB from your indexer, which counts it against your daily download limit. 0 reads
  torrents only: those your debrid service holds, and those a torrent site names without an info
  hash, whose torrent file is fetched from the site to ask your debrid service about it.

Each Favourite is looked at again every 7 days for new Packs, at most 60 of them each time; the rest
wait for the next time.

### Your own files

Optional: setup's Add your own files step, or any time later. In Ether, pick the folders the add-on may read (below the
add-on's settings: Folders this plugin can read). There is no folder setting to fill in: the
add-on scans exactly the folders picked for it, and only ever reads them.
Picking one makes a scan due at once (it starts within 15 minutes, at once while Background work
runs); un-picking one is held back on
the **Local library** page until you confirm its files should go. The settings' Local files tab
holds the scan interval and the two safety rules.
A file still being copied in is left alone until the copy ends (it was changed in the last minute,
or grew while the scan looked at it), and the scan comes back for it a few minutes later rather
than at the next hourly scan. To leave a folder out, put an empty file named `.ignore` (as
Jellyfin uses) or `.nomedia` in it: the folder and everything under it are skipped, and any of
its files already in the library go Missing, as if you had removed them. (`.plexignore` patterns
are not read.)
Pick these folders for the add-on only, not also in Ether's own **Local folders** (Ether 0.4):
there Ether would identify the same videos itself and list them in its own apps, beside the
add-on's Scenes.
A Scene StashDB deletes leaves the Catalogue even when you have a file of it: the file becomes a
Local Scene in **Unmatched**, with the deleted Scene's details filled in as Guessed, and everyone's
plays and ratings move to it.

A video is matched to its StashDB Scene by its fingerprint first. The scan reads only the first and
last 64 KiB of a video for it (Stash's oshash), and a few frames when StashDB does not know that;
only a video it cannot match is read whole, once, to become a Local Scene. Failing that, by its name: a
dated name (`NorthlightExtra.24.03.15.Ava.Stone.Summer.Trip.mp4`) is looked up by its
date and Performers, or, when StashDB knows no Performer by those words (Studios that list them by
first name: `Nlgirls 23 06 03 Lena Brooks Garden Party`), by the Studio the words before the
date name, written its way, by an alias or by its web address (`Nlgirls` is NL Girls,
nlgirls.com), among that Studio's Scenes within two days of the date; a name with no date (`Ava Stone - Summer Trip.mp4`), or whose date names no
Scene, is searched on StashDB by its words, once per file. Either way the name must hold a
Performer's full name and the title, name exactly one Scene, and the video's length must be within
about 5% of the Scene's; otherwise the video becomes a Local Scene in Unmatched.

Some Studios' clips come as numbered parts (`Summer Trip 01w.wmv` to `06w.wmv`), each matched to
the whole Scene by its fingerprint. A Scene's files in one folder, of one type, whose names differ
only by such a number (at least two) become a Local Scene each, titled by its part
("Island Days - Summer Trip (Part 2 of 6)") with the Scene's date, Studio, Performers, Tags
and description, so each part shows and plays on its own. A part found later joins them and the
others' "of 6" follows, unless you edited that title. The StashDB Scene keeps none of them and stays
in the Catalogue for its Releases.

Copies of the whole Scene stay its versions. A resolution (`4k`, `8k`) or the day of a date
(`Title - 2024-05-17`) is no part number. A part word or a letter after the number (`Part 2`, `pt3`,
`cd1`, `01w`) says parts, whatever the files' lengths. A number alone (`Title-1.mp4` and
`Title-2.mp4`, as a download made twice is named) says parts only when the lengths agree: a file
about as long as the Scene, or longer, is a copy of it; files that together run longer than the
Scene are cuts of it; and where StashDB gives the Scene no length, files numbered plainly stay
versions.

## Connecting StashFlow

Each Viewer needs their own sign-in; setup's Connect an app step makes the first.
For anyone else:

1. In Ether, open **Connect apps**, choose **Stash** and create a sign-in for that person (if
   Stash is not offered, turn it on in Ether's **Apps** page first). Ether
   shows a **Server address**, such as `http://your-ether:32720/stash`, and an **Access token**.
2. In StashFlow, add a server. The **Stash URL** is the Server address (an address ending in
   `/stash/graphql` works too: StashFlow posts to the address exactly as typed, and the add-on
   answers both).
3. Set the **Authentication Method** to **Bearer Token** and paste the Access token as the
   **Token**.

**Behind a reverse proxy** (an HTTPS address of your own): forward `/stash` to Ether unchanged.
StashFlow's and Kodi's lists, pictures and Play all stay under `/stash` (Play's links are Ether's
stream tickets, which Ether serves under the add-on's address), so they work even when the proxy
keeps the rest of Ether (`/ether/`) behind a sign-in, as Ether's hosting guide suggests.

Everything personal (Watch history, resume points, ratings, Favourites, saved filters) belongs to
the Viewer whose token is used. A Viewer keeps up to 200 saved filters, each at most 8 KB as
stored (some two hundred picked Performers, Studios or Tags) with a name of at most 100 characters;
a larger one is refused when saved, with a message saying so. Plays and Scene ratings are also kept in Ether's own watch
state for that Viewer, so a Scene played or rated in another Ether app shows as played or rated
in StashFlow, and the other way round; resume points and O-counts stay with the add-on.

**A Favourite Studio is that Studio alone:** starring a parent Studio stars none of its
sub-studios, and their Scenes are not counted as a Favourite's in Your favourites' newest or when
Scenes are prepared ahead. Star a sub-studio to have it too. Favourites' Packs are the one
exception: a parent Studio's Pack holds its sub-studios' Scenes, so a Favourite Studio's Packs are
matched against its sub-studios' Scenes as well as its own.

### The Performer age filter

StashFlow's **Performer age** filter asks about a Scene's **Featured Performers**: the Performers
whose gender the Performers screens list (the "Performers screens list" setting, in the What to import
tab). The age it reads is the **Age in the Scene**: how old a Performer was on the Scene's
date, worked out from the birth date on StashDB, or the birthday on ThePornDB for a ThePornDB
Performer (a Performer the add-on knows to be StashDB's too keeps StashDB's; a birthday ThePornDB
marks as not exact counts as its year). It is never the Performer's age today.

A Scene passes when every Featured Performer is in the range you set. A Scene with a Featured
Performer whose age is not known is left out, and so is a Scene with no Featured Performer at all.
"Is empty" lists the Scenes where no Featured Performer's age is known; "is set" lists the Scenes
where one is. The filter can name ages from 18 to 120. An age outside that comes from a wrong date
on StashDB: it is kept as recorded and passes no range.

### Sorting Scenes

- **Performer count** and **Tag count** sort both ways, most first and fewest first, and a page
  deep in the list comes as quickly as the first. Scenes with the same count keep one order, so
  no Scene repeats or goes missing from page to page. A Scene with no Tags counts as 0; a Local
  Scene counts the Performers and Tags you gave it. Every filter you set still applies.
- **Performer age** sorts by the Featured Performers' Age in the Scene: youngest first by the
  youngest of them, oldest first by the oldest, Scenes with no known age last, as in Stash. When
  the Performers screens list one gender it is as quick on every page; with several genders it
  is read one age at a time, and slows the deeper you page.
- Beside an age in the search or the Performer age filter, these three sorts list newest first
  instead: Ether cannot yet answer that combination quickly enough.

### Sorting Performers, Studios and Tags

- A sort holds under a search or a filter. A search of the Performers screen comes in the sort
  you picked, or StashDB's most popular first with none picked. On a StashDB Scope
  that is not the whole of StashDB, every StashDB Performer with Scenes on StashDB is listed and
  searchable even when none of their Scenes is held yet; only Performers with no Scenes on StashDB
  are hidden. Plain name searches ask StashDB live, Tags with no held Scenes stay listed, and opening a StashDB
  Performer or Studio queues a StashDB lookup for their Scenes. With both keys saved, searching
  Performers by name also searches ThePornDB live within the request's time, showing StashDB's
  Performers first and ThePornDB-only ones after (skipping paired Performers, those with a StashDB
  link, and same-name matches unless whole birthdays differ). Opening a ThePornDB-only Performer
  resolves their details live when a ThePornDB token is saved.
- With few rows to show among many left out (Performers by fewest Scenes, Studios or Tags filtered
  by a number of Scenes), a page can take longer to find than StashFlow waits. The screen then says
  "This page took too long to find": try again, and the search goes on from where it stopped.
- **Favourites only**, or a filter by your rating, sorts your own Performers, Studios or Tags by
  name, date added or changed, number of scenes, your rating, and a Performer's birth date, death
  date or career start; another sort lists them newest star first.
  With more than 500 of them the sort is not applied, since each would first have to be read
  from StashDB: all of them are listed, newest star first (best rated first under a filter by
  your rating alone), with the right count. A search or another filter beside it then reads only
  the first 500 in that order: it lists and counts what matches among those, and an older star
  that matches is not shown.
- **Your rating** lists the Performers, Studios or Tags you rated first, best first (worst first
  ascending), then the rest in StashDB's usual order (Performers most popular first, Studios and
  Tags by name). Under a filter or search, only your rated ones it finds come first. With nothing
  rated it is StashDB's usual order.
- **Hair or eye colour, height, breast type, cup, band, waist or hip size, career start or end,
  tattoos and piercings** filter only your own Performers (Favourites only, or a filter by your
  rating): StashDB cannot filter by them, so elsewhere the screen says so. It has no sort by height
  either.
- **Number of scenes** for Studios and Tags under a filter: StashDB has no such sort, so up to
  500 matches are sorted here. More than 500 is refused with a message saying so; narrow the
  filter first.

**With ThePornDB alone** (a ThePornDB token, no StashDB key), the Studios, Performers and Tags
tabs list ThePornDB's own Studios, Performers and Tags, asked of ThePornDB while you wait (a few
seconds, sharing ThePornDB's pace with searches), and so do their search box and a Studio, Performer or Tag you open. A page
shown in the last 10 minutes is shown again without asking. A search matches
names only, and another filter is refused with a message. Studio logos and Performer pictures load
from ThePornDB.

- **Performers** come with the most Scenes in your Catalogue first (up to 600 of them, counted when a
  ThePornDB sync ends), then ThePornDB's others in its own order: ThePornDB has no order by
  popularity. Sort by number of scenes or your rating and you get the same, whichever direction.
  Name, date added and date changed sort as ThePornDB does, and random shuffles the most popular. A
  search with no sort picked comes best match first. Another sort, such as birth date, is refused
  with a message.
- **Studios and Tags** come in ThePornDB's order whatever the sort.
- **Number of scenes:** ThePornDB gives none, so each shows 0, except the Performers counted in your
  Catalogue.

**Favourites only** lists yours, newest star first (or by name). While
ThePornDB is busy with the add-on's other requests, or refuses requests for a while, a page not
shown recently comes back empty rather than failing: scroll or look again shortly. The home
screen's counts are the Scenes you can see and the sizes ThePornDB's lists gave when last shown
(0 before a tab is opened). With a StashDB key too, these tabs are StashDB's, as above.

A Tag on a Scene that no source has under that name any more (renamed since the Scene was imported)
still opens and lists the Scenes held that carry it. It cannot be starred, and its page says so. A
Tag StashDB renamed lists those Scenes on its own page too.

### What the Scene search understands

Type names, not just title words: `Ava Stone lesbian threesome` lists Ava Stone's Scenes tagged
both Lesbian and Threesome.

- **Performers** by their StashDB name (`Ava Stone`, `Mia Hart`). Several named: Scenes with
  all of them.
- **Tags** by name or by any of StashDB's aliases for them: `lesbo`, `3some`, `bj`, `milf`,
  `4k` and `2160p` (4K Available). Several named: Scenes with all of them. A plural works too
  (`threesomes`).
- **Ages:** `under 30`, `over 40`, `younger than 25`, `25 to 30 years old`, `between 20 and 25`,
  `aged 20 to 25`, `20-25`, `at least 25`, `at most 30`, `25 or older`, `30 or younger`, `25+`,
  `<30`, `>40`, `<=30`, `>=25`, `22 year old`, `only 18`, `just 19`, `in her 20s`, `teen` (18 and
  19). An age on its own is read as the Performer age filter reads it (above): every Featured
  Performer is in range, and none has an unknown age. `all`, `every`, `both` or `each` in front
  (`all 18 lesbian`, `both under 25`) ask the same thing. A Scene's page in StashFlow shows each
  Performer's Age in the Scene beside their name (a ThePornDB Performer's from their ThePornDB
  birthday, read when the Scene is opened). Scenes whose Featured Performers have no birth
  date on StashDB (about a quarter) or birthday on ThePornDB are not found by age.
- **Whose age.** The add-on reads the likely searches. It does not read every way of putting one.
  These read as you would mean them:
  - `red heads under 30`, `lesbian under 25`, `blonde over 40`, `milf over 40`, `teen anal`: a look
    or a Tag with an age. No gender is named, so the age is the Featured Performers'.
  - `women under 30`, `men over 50`, `women 18 to 25`, `trans women under 30`: the age is that
    gender's, whatever the Performers screens list. Every Performer of that gender with a known age
    is in range, and the Scene has one. One of unknown age does not keep the Scene out.
  - `no men over 50`, `orgy no man over 40`: no man in the Scene is known to be that old. Scenes
    with no men still list.
  - `lesbian no men`, `no men or trans men`: with no age beside the gender word, no Scene that
    credits a man at all, whatever his age.
  - `women under 30 men over 40`, `threesome women under 30`, `anal women under 30 no men over 50`,
    `women under 30 2019`, `new women under 30`: several at once. Each part applies.

  A gender word names whose age only when a marked age stands directly beside it: `under 30`,
  `over 50`, `18 to 25`, `aged 25`. A bare number does not (`girls 18`). `no`, `without` or `not`
  in front turns it round. When the rest of the search is not plain (a gender word with neither
  an age beside it nor such a word in front, say, or a word beside the pair that is no Tag, Studio
  or Performer here), the whole
  search is read with no gender words at all: every age in it is the Featured Performers'.

  The gender words: `woman`, `women`, `girl`, `girls`, `female`, `females`, `lady`, `ladies`;
  `man`, `men`, `guy`, `guys`, `male`, `males`; `trans woman`, `trans women`, `trans man`,
  `trans men` (also as one word, or with a hyphen); `intersex`; `non-binary`, `nonbinary`,
  `non binary`. The rarer rules, and the wrong readings that are known and left as they are, are
  in [the ages spec](rules-ages/spec.md) under "Search".
- **Looks** of the Featured Performers, one word each: hair (`redhead`, `ginger`, `blonde`,
  `brunette`, `auburn`), ethnicity (`asian`, `ebony`, `latina`, `indian`, `arab`), nationality (`japanese`,
  `czech`, `russian`, `american`, `british` and about twenty more) and `debut` (Scenes from a
  Performer's first year). These come from StashDB's Performer pages, which are more complete
  than its Scene Tags, so `redhead` finds redheads whether or not the Scene is tagged.
- **Trending:** `trending` lists StashDB's trending Scenes, most trending first (up to about 250
  of the 500 kept, fetched once a day), with the rest of the search and filters applied
  (`trending redhead`). The built-in saved filter **Trending on StashDB** does the same.
- **Studios** by name (`Northlight Extra`, `NL Girls`); a parent Studio such as `Northlight` means
  its sub-studios' Scenes.
- **A year** (`2019`): Scenes released that year. `recent`, `new` and `latest` are the normal
  newest-first order.
- Words such as `and`, `with`, `featuring`, `scenes`, `porn` and `girls` are ignored once
  something is recognised.
  **Anything else stays a text search** of titles, Studio, Performer and Tag names, alongside the names
  (`Ava Stone pool party`).

**Full titles** are found as typed: a search that reads like a Scene's title
(`Be Nice or Watch Him Kiss Her`) lists that Scene first, even when some of its words are also
Tags. Common words (`or`, `him`, `her`) never become filters on their own.

When several readings are possible, the longest name wins, and a name of several words is read
as a Performer before a Studio before a Tag (`Cherry Vale` is a Performer, even though `cherry` is
a Tag). A single word is a Tag first, and is a Performer only by their full StashDB name, never an
alias. A look word comes before a Tag of the same name. A name or look no Scene in your Catalogue
has is treated as a plain word. When nothing is recognised, or StashDB cannot be reached, the search works exactly as typed, and a search the
reading empties is answered as typed too. StashFlow does not show how a search was read. Kodi's
search is unchanged.

**Learned words.** When a StashFlow search leaves words unread and finds fewer than 10 Scenes
(first page only), the add-on asks your language model right then what those words most likely
mean, choosing only from the Tags, looks, Performers and Studios your Catalogue has. It waits at
most 8 seconds: if the answer comes in time, the meaning is remembered and that same search is
read again with it, so you see the better list at once. If the model is slower, busy (at most 8
such questions a minute, apart from the background job's share), refused or unreadable, the
search is answered as before and its words are left to Background work (see Health), which asks
the same question with up to 30 seconds to answer. Ether remembers an answer for the same search
for 10 minutes, and a remembered word is never asked about again. Kodi's search, later pages and
other screens never ask the model. An
ordinary word maps to a Tag or a look before a Studio or Performer (`petit` is Petite, not a
Studio whose name starts with it), and a Studio or Performer is accepted only when the word spells
its name. Answers are checked against the Catalogue and kept while searches use them: a word no
search has used for 30 days is forgotten, and its words may be asked about again. The Diagnostics
page says how many are learned and how many searches wait; its **Clear learned words** button
forgets them all.

**Saved filters.** Make a filter with StashFlow's own controls (a search, Tags, Performers,
Studios, sort, Tags left out) and keep it with StashFlow's Save filter; each person's are their
own. When the hourly sync brings new Scenes released lately that someone's saved filter would
list, they are prepared ahead of time, as new Scenes from Favourites are. Every Viewer also has
three built-in saved filters, listed before their own, which can be loaded but not changed or
deleted: **Available to play** (Scenes with something ready to play), **Everything** (no filter)
and **Trending on StashDB** (not with ThePornDB alone). StashFlow's **Organized** filter means Available: on, it lists
Available Scenes; off, the rest.

**Groups.** StashFlow hides its Groups tab by default: turn it on under Settings › Interface ›
Customize Tabs. The add-on fills it with lists of its own (StashFlow cannot make or change Groups):

- **Trending on StashDB:** StashDB's trending Scenes, most trending first (refreshed daily). Shown
  only with a StashDB key.
- **Newly prepared:** Scenes made ready to play lately, by someone pressing Play or ahead of time,
  newest first (up to 200, Available ones only).
- **Your favourites' newest:** the newest 200 Scenes with your Favourite Performers or Studios
  (each Studio's own Scenes, not a parent Studio's sub-studios'). Shown
  only once you have a Favourite.
- **Unmatched:** every Local Scene, a video in your own folder that StashDB does not know, newest
  first. Shown once a folder is picked for the local library.
- **Matched files:** every StashDB Scene you have a file of in your own folders, newest first.
  Shown with Unmatched. Leaving it out of a list ("not in Matched files") is not offered.

StashFlow's other filters narrow any Group. Its sort button (the Group's "View all") sorts
Unmatched and Matched files as it sorts the Scenes tab; "Scene Number in Group", the order a Group
opens in, is newest first, and reversed, oldest first. The first three keep their own order whatever
sort is picked, but for a sort by your history (play count, rating, last played…): the Group's
Scenes with a value come first, then its others in its own order. Scenes with no release date come last either way.
Group counts are kept between restarts, so the tab opens at once; they are brought up to date as
it is viewed.

**Scene lengths.** About a fifth of StashDB's Scenes, mostly from before 2010, have no length of
their own. The add-on then uses the length of the files people matched to the Scene (the middle
value, counted by how often each file was submitted), so those Scenes do not show 0:00.

The first time a phrase is searched the add-on asks StashDB once (about half a second to a
second); the answer is remembered for a day.

## Rules

A Rule is a show or hide condition you set on a library in Ether, for everyone or for one Viewer.
You write Rules in Ether's Rules editor, on the Scenes library. They
apply in StashFlow and Kodi too, because their Scene lists come from Ether as each Viewer sees them.

**What a Viewer under Rules still sees.** A Rule on the Scenes library hides Scenes and nothing
else. That Viewer's Performers, Studios and Tags screens still list every Performer, Studio and
Tag, with its name, picture and details, also one whose every Scene is hidden from them. The Scene
count beside a row is counted over the whole library, not over what that Viewer may open: the row's
own Scene list then holds only the Scenes their Rules leave, perhaps none. So a Rule keeps Scenes from a Viewer; it does not keep them from learning that
a Performer, Studio or Tag is in the library, or how many Scenes it has.

The editor offers Ether's own year, rating and release date, and the conditions below. A number or
a date can be compared: less than, greater than, between. A list of words is picked as chips: any
of them, all of them, none of them.

**Useful conditions on Scenes:**

- **Studio**, **Network** (a parent Studio: one Rule covers all its sub-studios), **Performers**,
  **Featured performers**, **Tags**, **Performer gender**, **Number of performers**, **Number of
  tags**, **Production date**.
- **Youngest woman's age** and **Oldest woman's age**, and the same pair for men, trans women,
  trans men, intersex Performers and non-binary Performers. These are numbers. Each is the Age in
  the Scene: how old the Performer was on the Scene's date, never their age today. They count
  every Performer of that gender in the Scene whose age is known, whatever the Performers screens
  list. A Scene with no such Performer has no value for that gender.
- **Genders with an unknown age**: each gender that has a Performer in the Scene whose age is not
  known (no birth date on StashDB or birthday on ThePornDB, or the Scene has no date). Its values are Female, Male, Trans
  woman, Trans man, Intersex and Non-binary.
- **Length (minutes)**: whole minutes, rounded down. A Scene shorter than a minute is 0. A Scene
  whose length is not known has no value.
- **Ages in the Scene** (chips, for "any of 19, 20, 21"), **Hair colour**, **Eye colour**,
  **Ethnicity**, **Performer country**, **Breasts** and **Debut**. These describe the Featured
  Performers only.
- **Available**, **Has a Local file**, **It is a Local Scene**, **Has Guessed details**.

**Conditions the editor leaves out.** The add-on's own workings ("Internal: Length in seconds",
"Internal: StashDB id", "Internal: Performer ids") are not offered for a new Rule, nor in the library's filter pickers.

### Three Rules, worked

Write a limit as a **hide** Rule.

1. **No man over 50, no woman over 30.** Two Rules:
   hide when **Oldest man's age** is greater than 50;
   hide when **Oldest woman's age** is greater than 30.
   A Scene with no men has no "Oldest man's age", so the first Rule leaves it alone.
2. **No man of unknown age either.** The first Rule cannot see a man whose age is not
   known. To close that gap, add:
   hide when **Genders with an unknown age** has any of Male.
3. **Nothing under 5 minutes.**
   Hide when **Length (minutes)** is less than 5.
   A Scene of 40 seconds is stored as 0 minutes and is hidden. A Scene whose length is not known
   is left alone.

**Why hide, and not "show only".** A condition matches only a Scene that has a value for it. "Show
only when Oldest man's age is less than 51" would therefore hide every Scene without a man, and
every Scene whose men have no known age. The hide Rule touches only the Scenes that have a man
over 50.

## Connecting Kodi

[Kodi's Stash add-on](https://github.com/gitgiggety/plugin.video.stash) (plugin.video.stash) is
supported beside StashFlow. Nothing extra needs turning on: the Stash app in Ether's **Apps**
(turned on in setup's Connect an app step) serves both. The one difference is where the token goes:

1. Create a sign-in in Ether's **Connect apps** as above, one per Viewer. Note its Access token.
2. In Kodi's Stash add-on settings, set the **server address with the token in it**:
   `http://kodi:<token>@your-ether:32720/stash`: the sign-in's Server address with `kodi:<token>@`
   after `http://`, at an address the Kodi device can reach. Leave its **API key empty**. Kodi's
   Stash add-on sends its key in a header Ether does not accept, but it turns a password in the address into
   a login Ether does accept. Kodi's stream links are made absolute with the address Kodi used,
   which Ether passes on, so nothing else needs setting.

In Kodi, Scenes list (one page of up to 1,000), saved filters show as filters, Performer, Studio and Tag
screens open their Scenes, Play works, a resume point saved in StashFlow is offered, and the
O-count is kept. Kodi keeps its own resume points and play counts; it does not send them back.
Tested in Kodi 21.3 on macOS with Kodi's Stash add-on 0.0.10 (2026-12-09): a list of 1,000
Scenes opens in about 9 seconds (a large Tag's in up to 18), and Play starts in 6 to 13 seconds,
seeking included. The resume point and O-count are checked against that add-on's source only.
Known limits:

- With StashDB on the whole catalogue, the Performers, Studios and Tags screens show only
  StashDB's first 200 by name that have Scenes here. On a smaller StashDB Scope, Studios and Tags
  show StashDB's first 200 by name without filtering out rows with 0 Scenes here; Performers uses
  StashDB's own count. With ThePornDB alone, those screens list ThePornDB's first 50 rows in its
  own order. Most Performers are easier to reach by a saved filter or in StashFlow.
- Markers screens are empty and Tags have no images. A Local Scene with an image beside its
  video shows a card with its title instead, and in a very long list the last of these pictures can
  be blank. ThePornDB Scene covers load directly from ThePornDB.
- Kodi's Stash add-on's lower-resolution playback option does nothing: there is one stream.

## Watching in Vela

Vela, Ether's own app, plays the Scenes from Ether's library itself. A new install keeps the library
out of it, because Vela is often shared with people the Scenes are not for.

To turn it on, in Ether:

1. Open the **Scenes** library's settings and find **Show in apps**.
2. Turn off **Only in its own app**.
3. Turn on **Vela**, and turn off any other app you do not want the Scenes in.

Choose which Viewers see the library first: everyone who does also finds Scenes in Vela's search and
on its Home. Rules apply in Vela as they do in StashFlow.

You get **Recommended**, the whole **Library**, **Studios**, **Performers** and **Tags**; search by
title, Studio, Performer or Tag; filters by Studio, Performer, Tag, year, Scene type (JAV or Movie),
Ages in the Scene, looks, Available and your own files; and sorts by title, date, length, date added,
number of Performers or Tags, and Performers' ages. A Scene's page names its Studio, and whether it is a JAV title or a movie, in Vela
0.3.0 and later: on an older Vela use the Studio filter.

What StashFlow does and Vela does not:

- **It shows only what the Catalogue holds.** A search, Studio or Performer in Vela looks nothing up
  on StashDB or ThePornDB. Look a Scene up in StashFlow and Vela has it too.
- **No Groups, saved filters or O-count,** and none of StashFlow's readings of a search, such as
  Studio nicknames.
- **Stars, ratings and playlists made only in Vela do not keep a Scene:** one outside the Scope can
  leave the library with them. See the warning under
  [Untouched Scenes leave](#untouched-scenes-leave). A Scene you play is kept.
- **Upcoming Scenes** are listed among the others, by their date.

Known limits in Ether's own code: a Scene you are part-way through may have no Continue Watching row,
though its page resumes it; a Scene that cannot play says so without the reason StashFlow gives; the
numbers beside filters ignore a Viewer's Rules; and a Scene that has left the lists can still show
its picture on a playlist that holds it.

A Local Scene shows its frame there, and Scenes the add-on keeps but hides, such as one whose file
goes Missing, are left out.

## Other Ether apps

Ether's other apps (such as Jellyfin, Emby, Plex or DLNA) can show the Scenes too, turned on in the
same place, but this is **not tested or supported**, and what works there is limited: those apps know
nothing of Studios, Performers or Tags as StashFlow shows them, and none of StashFlow's search,
filters or saved filters.

Check first what each app lets in: an app with no sign-in, such as DLNA, shows the Scenes to anyone on
your network who can reach it. A Viewer's Rules apply as in any Ether app. Untouched Scenes are still
removed then, and what a Viewer stars, rates or puts in a playlist only in those apps is not seen (see
[Untouched Scenes leave](#untouched-scenes-leave)).

Tag aliases are not stored: StashFlow's search reads them from StashDB itself.

## Known limits

In StashFlow, and in Kodi where it offers the same screen:

- **Hiding content:** use Ether's library Rules (see Rules, above). Rules apply in StashFlow too:
  Scene lists come from Ether as each Viewer sees them. Performer, Studio and Tag rows and their
  Scene counts are not hidden (Rules, "What a Viewer under Rules still sees").
- **Filters Ether cannot answer are refused** with an error that names the filter, for example
  "This server can't filter by resolution." They are never silently ignored. Excluding
  Performers, Studios or Tags and "all of these Tags" work, as do Kodi's saved filters that
  exclude them, and so does "has no Tags" (or Performers, or Studio). Number of performers,
  Number of tags, Missing (date, production date, studio, performers, tags, StashDB id), StashDB
  ID and StashDB ID count work too; a Local Scene is the one with no StashDB id. Picking a tag under
  Performer tags is refused: StashDB Performers have no Tags (its "has none" is every Scene). So
  are Missing cover, details, studio code, director, URL and the file filters (resolution, codecs,
  path and the like). A list filter left with nothing picked is ignored. Filters and sorts by
  your own history (played, rated, O-count, resume) list every Scene, however many you have played.
  With a history of many thousands, a list that would take longer than the app waits says so. The
  Favourite Performers filter takes any number of them, within the same limit. StashFlow's home counts
  of plays, Scenes played and O's are your whole history, Scenes no longer listed included.
- **Sorts the Catalogue has nothing to sort by** list by release date: file size, bitrate, frame rate,
  resolution, path, file date and the like. "Date added" also goes by release date on a list of more
  than about 250 Scenes filtered by your history.
- **Random order** of a filtered list holds the whole list, up to 3,000 Scenes. Of a longer one it
  holds about 3,000 drawn from all its dates, and of a word search or a list by age the first 1,000;
  the count is then what you can scroll through. With no filter, or a very broad one, every page
  comes from the whole list, and a Scene can come up again on a later page.
- **Performer age and looks on Scenes:** the Performer age filter works (its meaning is under
  "The Performer age filter", above). A Performer filter on Scenes by age reads the same way,
  but a Featured Performer of unknown age does not keep the Scene out. A Performer filter on
  Scenes by hair or eye colour, ethnicity, country or breast type works too; each of those is
  matched by some Featured Performer on its own, so "blonde, brown eyes" also finds a blonde with
  blue eyes beside a brunette with brown eyes. Other Performer criteria on Scenes are refused.
- **Choosing a version (StashFlow 1.43 or later):** once a Scene has been played or prepared,
  the player's stream menu lists each Release found under MP4, for example
  "2160p · 4.2 GB · Debrid" (held by your debrid service, named as Ether names it, such as
  "TorBox"; "Usenet" streams from your Usenet provider; "pack": a file inside a bigger
  Release; "torrent": one no debrid service holds yet). Every Release found is listed, in the
  order Play tries them: those that start at once first, then Usenet Releases not checked yet,
  then torrents to download. A Usenet Release Ether finds broken (articles missing, or it failed
  to play) is dropped from the menu and from Direct. Direct picks automatically and tries the
  next Release if one fails (a VR Scene's 3D Releases too, unless your quality profile in Ether plays 3D only when picked); a Release you choose plays alone, and if it fails you are told so. Ether's own apps list the same versions.
  Kodi still has one stream.
- **Images load straight from StashDB.** The phone contacts stashdb.org, and images are missing
  while StashDB cannot be reached from it.
- **Studio logos that StashDB has only as SVG** are converted to PNG by Ether on first view.
  Ether converts a few at a time, so on a page with many new ones the rest appear on later views. A logo Ether cannot convert stays blank: about a quarter of
  them, mostly ones whose drawing is too detailed for Ether's size limits, or that hold a
  picture or text. Gradients draw; clipping and blur do not.
- **Performer, Studio and Tag lists** are read live from StashDB, so they need StashDB to be
  reachable. Scene browsing and playback do not.
- **Paging:** every page is full until the list ends, and the count is exact for filtered lists
  Ether answers. Narrow filters made of several parts are filtered by Ether; broad ones are read
  in date order by the add-on, which is faster for them. A page already seen comes back at once.
- **Read-only:** the Catalogue cannot be edited from StashFlow. Edits, scans, scrapers, markers,
  images and galleries answer empty or with a read-only error; Groups are the add-on's own lists
  (above) and cannot be edited. The one exception is a Local Scene's details, and only for the
  one Viewer you allow (**Edit a Local Scene in StashFlow**, under the Local library page below):
  anyone else's Save is refused with a message that says where you edit them. Rating a Scene is
  not an edit: every Viewer's rating is their own.
- **What Ether cannot tell the add-on:** a Scene starred, rated or put in a playlist in Ether's own
  apps by a Viewer who never uses StashFlow or Kodi, and any Scene opened there. Such a Scene can
  be removed as untouched, and Ether's state of it is lost with it (see
  [Untouched Scenes leave](#untouched-scenes-leave)). As shipped, the Scenes show in StashFlow and
  Kodi alone, so this matters only once you publish the Scenes library to Ether's own apps.
- **When StashDB is down,** browsing and playback carry on. Imports pause and retry. Ether shows
  the add-on as needing attention until a sync succeeds.

## Health

Ether checks the add-on often. It asks for attention, with a reason, when:

- neither a StashDB API key nor a ThePornDB API token is saved;
- StashDB rejected the key or ThePornDB the token, or the last StashDB or ThePornDB sync failed
  (a removed ThePornDB token, or ThePornDB's card turned off, is no failure: the Catalogue's
  ThePornDB row says its Scenes are no longer synced);
- StashDB's key was removed from an install with both (see Connect a Catalogue source);
- Ether cannot read a saved key or the add-on's settings: the reason gives Ether's own words, and
  Background work that needs them waits until it can;
- From a year on is chosen with no year set;
- the add-on's storage is 90% full;
- a scan of your own folders is held back until you confirm it;
- a kind of background work has waited more than twice its usual wait to run (twice your interval
  for the Folder scan): "New releases has been due for 2 hours".

A reason says in plain words what happened and what you do next. A source that did not answer needs
nothing from you: the sync is tried again within the hour. The error in full is on **Diagnostics**.

The add-on has three pages in Ether. They show only what Ether's own pages don't: Ether already
shows the add-on's health, calls, stored Scene count, running jobs and permissions. Each page ends
with links to the other two.

Ether's **Background jobs** names each of the add-on's two jobs. **Background work** runs the
StashDB sync, What Viewers look up on StashDB and Whole histories from StashDB (on a Scope that is
not the whole), New releases, Recheck, the Folder scan,
Prepared ahead, Favourites' Packs and Learned words, and with a ThePornDB token ThePornDB sync,
What Viewers look up on ThePornDB, Whole histories from ThePornDB, New Scenes from ThePornDB and
ThePornDB Scenes into StashDB, and Removing untouched Scenes (outside the whole of StashDB, or with
ThePornDB Scenes held), one step at a time, and its line says which
it is on and which comes next. ThePornDB Scenes into StashDB also says how far it has got ("3,120 of
about 6,485 ThePornDB Scenes checked, 41 found on StashDB"). A Play's job names its Scene: "Finding Releases: <the Scene's
title>".

**Status** is what you act on. Until setup is finished it leads with the checklist (see Setup).
After that it shows:

- **One line** saying it is working, with the Scenes Available and the last sync; with something
  under Needs attention it gives the two numbers and points there.
- **Needs attention**, only when something needs you: what is wrong and what to do about it (the
  reasons above), with a link to where you put it right.
- **Catalogue:** **Scenes in Ether**, when StashDB's last sync finished and when the next is
  due (named StashDB's when ThePornDB's is there too; left out on an install that never had a
  StashDB key), **StashDB's Scope** with the Scenes in it as the last build or daily pass counted them
  ("Last 30 days: 4,120 Scenes", "From 2020 on: 120,000 Scenes", "The whole of
  StashDB", or "Not chosen"), ThePornDB's sync once ThePornDB Scenes are kept, and, with a ThePornDB token, the
  ThePornDB Favourite Studios imported, ThePornDB's
  Scenes (counted by its sync about once a day), the cooldown while ThePornDB has asked the add-on
  to wait, and **ThePornDB's days to import** so far ("3 of 30 days, 1,234 Scenes kept"). Once
  "Removing untouched Scenes" has run: **Looked up by Viewers** (outside their Scope, either
  source), **Removed in the last pass**, and **Due to leave** (untouched Scenes the next pass
  removes, and how many more later while a smaller Scope empties a little each day); while a pass runs,
  how far it has read ("Narrowing the Scope: 40,000 of about 210,000 read, 12,000 Scenes removed").
  Scenes in Ether is Ether's own count of the add-on's Scenes, taken each time a sync finishes
  (your Local Scenes are among them), so it matches the count Ether shows as of the last sync.
  **Sync now** asks for a sync, which Background work runs next (**Build the Catalogue** while
  nothing is built yet).
- **Playing:** Scenes Available (from both sources, counted again after each hourly sync in a
  Catalogue of up to 10,000 Scenes, and in a larger one weekly or once its size has changed by 1%), how many wait to be prepared ahead, how many were prepared
  ahead today, and the daily limit.
- **Background work:** each kind of background work that can run on your install, what it does, its last
  run ("Last run 10 minutes ago") and, while it waits to run, for how long. Work for a source with
  no key (StashDB's sync on a ThePornDB-only install, ThePornDB's on a StashDB-only one) is left out
  until it has run once. New releases and Recheck run with either key. Its **Run now** button runs it next, ahead of
  everything (a long queue, such as a rewrite of the Catalogue, for one slice of about 2 minutes,
  then in its turn); the toast says it runs next, is already running, has nothing to do now, or
  could not start and why.

**Local library** is for your own files. With no folder picked it is one panel that says what the
feature does and where to pick folders. With folders it shows the scans (and **Scan now**), your
Local Scenes and their details, Guessed ones first, each with an **Edit** button that opens its
editor above the list (**Close** closes it), the files matched to Catalogue Scenes (each Scene's
title, Studio and date, the file, and whether a Fingerprint match or its name matched it; newest
first), and one form to remove or restore a file. Both lists show 100 a page, with Previous and
Next when there are more. Held-back scans and
Missing files come first when there are any; unreadable videos, Ignored files and folded Local
Scenes show only when there are any. **Unreadable videos** lists the files with a video's name
(`.mp4`, `.mkv`, `.avi`, `.wmv`, and kinds that do not play here, `.vob`, `.rmvb`, `.mts` and
the like) that Ether could not read: damaged, or in a format
it does not know. Check one in another player, then replace it or convert it to MP4 or MKV; it is
read again when its file changes. Pictures, subtitles and other files in your folders are passed
over and listed nowhere. **Folds** lists the Local Scenes StashDB later recognised: when a scan
finds a Local Scene's file by its fingerprint on StashDB, the Local Scene is folded into that
StashDB Scene, which takes its files and everyone's Watch history. An app that still has the Local
Scene's own link plays the StashDB Scene's file for the 30 days it is kept.

**Performer photos on a Local Scene** come from StashDB, so they need a StashDB key and a Performer
StashDB knows. When StashDB does not answer within 2 seconds the Scene is shown without them, and
they are asked for again after about 5 minutes.

**Editing a Local Scene from StashFlow.** As installed, a Local Scene's details are changed on
this page only, and StashFlow's edit screen is refused for everyone. To use that screen too, open
the add-on's settings, **Local files** tab, turn on **Edit a Local Scene in StashFlow** and choose one
Viewer under **Viewer who may edit**: yourself, as a rule. Ether tells the add-on which Viewer is
asking but not who the Owner is, so you name the one. That Viewer's Save changes the title, date,
details, Studio, Performers and Tags (the last three picked from the Catalogue; StashFlow cannot
empty a title, date, details or Studio), with a title of at most 200 characters and details of at
most 5,000; a longer one is refused with a message saying so. It works only on a Local Scene that
Viewer's Rules let them see. Turn the switch off to stop it again: the Viewer chosen is kept for
next time. Scenes from StashDB cannot be edited by anyone.

**Diagnostics** holds the numbers for tracking down a problem. You never need to open it; it is
there to read out when you ask for help.

- **Catalogue:** why the last sync of each source failed, how far the Catalogue is synced, whether the Scene
  counts are current, and where the last full build spent its
  time (asking StashDB, making items, Ether's writes, and waiting between calls), and the last call of
  a run under way. **ThePornDB
  failures** names what ThePornDB fails on every time while it answers for the rest, such as one
  Scene. Background work goes on without it and tries it again, within the hour or the next day; the
  line goes once ThePornDB answers. Meanwhile no ThePornDB Scene is Merged into a StashDB Scene
  with that Scene's title or day, for 30 days at most (into none at all when it has neither). **ThePornDB changes passed over** says when ThePornDB last had more changes than
  it lists (10,000), or kept failing on a part of them: its days to import are then walked again,
  and an older Scene keeps what it had until ThePornDB changes it again.
- **Playback:** Scenes searched for Releases and how many are Available, how full the Release
  store is (of its 32 MiB, and its fullest key, which drops Scenes used longest ago once full),
  Packs listed (Usenet and torrent), **Favourites' Packs** (Packs kept and the space they use,
  Scenes Available from Packs, and Usenet checks waiting, with a pointer to Ether's daily budget
  when they wait past the day), and the language model's remembered answers inside Packs. Counting reads every
  stored Release (up to 32 MiB), so it's done only by the **Count Releases now** button here; the
  page says when it was counted.
- **Prepared ahead:** retries and when the next is due, totals, and the last read of the
  indexers' recent Releases.
- **Language model:** calls in the last minute and who made them, any pause Ether asked for,
  searches tried lately without an answer, and the words search learned: how many, how many
  searches wait, the last learning run, and **Clear learned words**.
- **Scans:** what the last scan of your folders counted (new or changed, waiting to be
  identified, identified, not matched).
- **Storage:** bytes and keys used against Ether's 50 MiB and 10,000, and the biggest kinds of
  stored data.

Times read "12 minutes ago" with the server's clock beside them. The page reads only small
records and calls no service, so it opens quickly.

## Storage

Ether gives each add-on 50 MiB and 10,000 keys of storage. This add-on keeps found Releases,
image references, each person's history and Favourites, and the import's progress there. Found
Releases and image references are capped, and the oldest are dropped first; they are found
again when needed. Each person's own data is never dropped. In a test with 50,000 Scenes
searched and 10 people with 2,000 watched Scenes each, the add-on used about 42 MiB.
