# Upkeep

How the plugin imports, finds, checks and stores things, for an Owner who wants to know why it does what it
does. You need none of this to use it: start with the [user guide](user-guide.md).

**Importing:** [StashDB](#what-is-imported-from-stashdb) · [ThePornDB](#what-is-imported-from-theporndb) ·
[Looking Scenes up](#looking-scenes-up) · [The hourly sync](#the-hourly-sync) ·
[Two sources together](#two-sources-together) · [Which Scenes leave](#which-scenes-leave) ·
[Changing what to import](#changing-what-to-import)

**Playing:** [Finding a Release](#finding-a-release) · [Packs](#packs) · [Hint providers](#hint-providers) ·
[Prepared ahead](#prepared-ahead) · [Favourites' Packs](#favourites-packs) ·
[Matching your files](#matching-your-files) · [Learned words](#learned-words)

**Watching over it:** [Background work](#background-work) · [Needs attention](#needs-attention) ·
[Diagnostics](#diagnostics) · [Storage](#storage)

## What is imported from StashDB

StashDB's Scope is imported once, newest first, then kept up to date by the hourly sync. **From a year on** at
2010 leaves out about 12% of StashDB. **Last N days** goes by the date StashDB gives a Scene.

On those two, a StashDB Studio or Performer that a Viewer favourites brings their whole StashDB history, whatever
its dates, within minutes. When no Viewer favourites them any more, the import stops. What it brought then leaves
like any other untouched Scene.

What to import still applies to all of it. Until StashDB's first build finishes, other Background work waits.

## What is imported from ThePornDB

- **The days in ThePornDB's days to import,** up to yesterday, the newest first. Each new day is added once it
  ends.
- **A Favourite's whole history,** newest first. This is the only way a whole Studio is imported.
- **A Scene a new Release is Matched to:** that Scene alone, never its Studio.
- **What Viewers look up.**

**The pace.** ThePornDB is asked at most once every 3 seconds, by the whole plugin, and more slowly after it
refuses. A Viewer's request goes ahead of Background work. A day takes a request for every 25 Scenes
ThePornDB lists for it, creator sites' included: about 85 when it is new, and about 150 a month later, when some 3,900
are listed. So 30 days take 2 to 4 hours. With ThePornDB alone they go ahead of
most Background work. With both sources they take turns with it, after StashDB's build.

**Days are read again.** ThePornDB fills a day in over weeks: after a month it lists about 40% more studio Scenes.
So each day is read again when it is 7 days old, and at 30 days, keeping only what is new. The read at 30 days is
skipped unless **ThePornDB's days to import** or **Keep untouched Scenes for (days)** is more than 30.

**The most there is room for** is 2,000,000 Scenes, Ether's limit for one plugin.

### Creator sites

Most of ThePornDB's new Scenes come from clip creators, and indexers rarely have them. Measured in December 2026,
they had about 1 in 70, against 2 in 5 of studios' Scenes. A creator site is any of these:

- a creator's own page on a clip platform;
- a Studio named after a Performer of the Scene;
- a Studio with no parent or network, that has one person in at least 80% of its newest 25 Scenes.

The plugin reads such a Studio's newest Scenes once, and again after about 90 days. The first Scenes it meets,
before that reading, are kept as a studio's.

### JAV titles and movies

With their switches on, they come in the same ways as Scenes do.

- **A JAV title's** label is its Studio, and its product code is its code. A Release named by that code is Matched
  to it. ThePornDB lists some JAV titles again among its movies: those copies are left out.
- **A movie** is one long Scene, not linked to the Scenes inside it. Its Releases are Matched by title and volume,
  with the Studio or the year, never by a Performer. If a volume's Release names neither, its running time decides.
  A Release cut into the movie's scenes is not taken, and Packs are not searched.

## Looking Scenes up

Outside the Scope, a search in StashFlow, or a Studio's, Performer's or Tag's page, asks the source within the
Viewer's own request and keeps what it finds. What to import still applies.

- **A page counts all the source's Scenes** of that Studio, Performer or Tag, and fetches each next page as the
  Viewer scrolls.
- **When a source is slow or down,** the page shows what is held, and Background work fetches the rest. The same
  search a little later shows it. ThePornDB has 4 seconds to answer.
- **With both keys,** a new search asks both at once. A ThePornDB Scene shows once StashDB is known not to have it.
  While the page is not full and ThePornDB has more, the page waits longer, up to 11 seconds in all.
- **The same search again** asks ThePornDB nothing for a day, unless you let more in meanwhile, such as a Tag put back.
- **Scrolling** a search, or a Studio's, Performer's or Tag's page in another order than newest first, shows each Scene
  once. Scenes fetched on the way that belong further up come at the list's end (in a search by title words, on the
  next page), and the list opened again has them in their place.
- **Opening a ThePornDB Studio or Performer** also brings their newest 250 Scenes in Background work.
- **In Kodi,** a Studio, Performer or Tag opened shows the Scenes that arrive in time, and Background work fetches
  the rest.

Nothing is looked up on StashDB when the whole of it is imported.

## The hourly sync

**StashDB's sync** applies its edits, Merges, renames and deletions to every Scene held, whatever its date, and adds
new Scenes in the Scope. An edit to a Scene not held brings nothing in. Once a day it also keeps StashDB's 500
trending Scenes, so `trending` works on every Scope.

A Scene StashDB deletes leaves the Catalogue. If you have a file of it, the file becomes a Local Scene with the old
details as Guessed, and everyone's plays and ratings move to it.

**ThePornDB's sync** fetches the Scenes held that changed, renames Performers, and brings in Favourites' new Scenes.
It checks at most 40 Favourites an hour, in turn. ThePornDB lists 10,000 changes at most. If there were more, its
recent days are read again, and older changes are passed over.

A Scene, page or search ThePornDB always fails on is left out and tried again later, so it holds up nothing else.
Remove the token, or turn ThePornDB's card off, and the sync stops. Its Scenes stay and still play.

## Two sources together

StashDB is the record. A ThePornDB Scene is kept only when StashDB has no Scene of the same Studio, on the same day,
with a Performer in common. When no Performers are listed, the title decides.

- **In a search,** StashDB is asked first, and ThePornDB in the time left. A result StashDB holds is shown as
  StashDB's Scene. Checking takes about 6 seconds at most, so a new search usually answers within 8. What was not
  checked in time shows when you search again 10 seconds later.
- **On a StashDB Studio's or Performer's page,** ThePornDB's extra Scenes are added where it clearly has more: at
  least 20 more, and a tenth more. This is asked once a month for each. A Studio with 10,000 Scenes or more on
  ThePornDB is left as StashDB's.
- **A Release** is looked for on StashDB first, and on ThePornDB only if StashDB has no Scene for it.

### When two names are one

- **A Studio** is the same on both when its name and web site agree, or its name alone when ThePornDB has no web
  site for it. When only the names agree, a Scene counts as StashDB's only if its title is the same too, with a
  Performer in common.
- **A Performer** is the same when the name or an alias agrees, and one more thing does: the birthday, a web address,
  or a Scene both hold. A link from ThePornDB to StashDB's Performer is enough by itself. Otherwise they stay two.
- **A Tag** is StashDB's when its name or an alias agrees, whatever the case or punctuation. Other Tags stay
  ThePornDB's. StashDB's list of Tags is read once a week for this.

A ThePornDB Scene then shows StashDB's Performers and Tags, and keeps them each time it is saved again. A Favourite
Studio or Performer that is the same on both brings the Scenes of both.

### Merging a Scene both sources hold

A ThePornDB Scene kept earlier may turn out to be StashDB's too: you added a StashDB key, or StashDB added the Scene
since. The task **ThePornDB Scenes into StashDB** then **Merges** it into StashDB's Scene, if it is surely the same:

- the same day and the same title;
- the same Studio, or one of the same name;
- both name Performers, with one in common;
- exactly one Scene on each side fits.

Anything less sure is left alone. A Scene shown twice is better than two Scenes made one, which cannot be undone. A
Scene whose StashDB twin What to import leaves out is not Merged either.

If Ether does not save StashDB's Scene, or StashDB fails on it, the others are Merged without it. It stays as it
is, with its files and Releases, and is tried again on the next two days. Then it is named in the plugin's log and
tried again after 30 days. The same goes for a day of a Studio StashDB always fails on: its Scenes stay as they are,
and are asked about again each day. New Scenes of that day are imported too, so one may show twice until StashDB answers. If Ether does not hide the old Scene after a Merge, you see both until it does,
and either opens as StashDB's.

**What moves.** Local files and Releases move at once. Each Viewer's plays, resume point, O-count, rating, chosen
version, Ether favourite and playlist entries move on their next StashFlow request. In a playlist, StashDB's Scene
goes at the end; the old entry stays where it was, and plays StashDB's Scene. Old links reach it too. What a Viewer
gives the old Scene in Ether's own apps after that stays on it.

**How long it takes.** After you add a StashDB key, an hour or two for a large Catalogue. After that, the ThePornDB
Scenes of the last 30 days are looked at once a day.

### When StashDB's key is removed

StashDB's Scenes stay. But nothing can say which ThePornDB Scenes StashDB holds, so ThePornDB adds only what Viewers
look up, and only from Studios StashDB was found not to hold. Favourites' histories and ThePornDB's days wait. Save
the key again, and all of it carries on.

## Scenes Ether was too slow to save

A Scene Ether does not save in time does not hold up the others that came with it. The task **Scenes to save again**
fetches and saves it on its own, an hour later, then 4 and 12 hours after that. If Ether is still too slow, the
Scene is given up and named in the plugin's log. While Ether saves nothing at all, the tasks wait and nothing is
given up.

## Which Scenes leave

The user guide lists [what always stays](user-guide.md#untouched-scenes-leave). In more detail:

- The task **Removing untouched Scenes** runs once a day.
- An imported recent Scene is counted from its date, by the longer of **Keep untouched Scenes for (days)** and its
  source's days to import. Any other Scene is counted from when it was last looked up or opened in StashFlow or Kodi.
- A Missing file that is still waiting keeps its Scene. So does what Viewers did with a ThePornDB Scene that was
  Merged into it.
- Ether tells the plugin of every play. It tells it nothing of a Scene opened, starred, rated or put in a playlist in
  Ether's own apps. For a Viewer who uses StashFlow or Kodi, stars and playlists are read once a day, and ratings of
  the Scenes about to go.

### A smaller Scope

Narrowing StashDB's Scope does not walk StashDB again. Within minutes, the Scenes it leaves out are listed. The next
day's run removes those nobody touched or opened lately. Each Viewer who used StashFlow or Kodi in the last week must
first have opened the app again, so that what they keep is known. Up to 50,000 go in a day, so narrowing the whole of
StashDB to recent days takes about three weeks.

## Changing what to import

**Leaving more out.**

- The next sync checks every StashDB Scene of the Scope, and removes those now left out. One with a Local file stays.
  One that was played goes too.
- On **Last N days** only the days are checked. An older Scene held with a Tag or Studio you now leave out goes at
  least 24 hours after you save, unless somebody touched it. Put the Tag or Studio back before then and it stays. A
  gender, age or length you leave out does not reach the older Scenes. They leave as they age.
- ThePornDB Scenes are checked as they are kept or synced. One kept before the change stays until then.
- Leaving out more Tags or Studios than before downloads all of the Scope once, to find the Scenes to remove.

**Wanting more.** StashDB's Scope is walked again, and so are Favourites' histories and ThePornDB's days, so older
Scenes come in too.

A change made while the first build or a sync is running takes full effect at the sync after it. Turning **List Scenes
before their release date** off keeps back new Scenes only: one already listed stays until its source changes it.

## Finding a Release

On Play, the plugin searches Ether's indexers and keeps only the Releases whose name Matches the Scene. It hands them
to Ether in three groups, each in the order of your quality profile:

1. those that start at once: torrents your debrid service holds, and Usenet Releases found complete or that could not
   be checked;
2. Usenet Releases not checked yet;
3. torrents your debrid service does not hold, which Ether may download if you allow it.

Play waits only when nothing is stored for the Scene, and then only until something can be handed over. If you allow
cached torrents only, a Scene with none is searched again.

**Checks.**

- A Usenet Release is checked straight after it is found. One with missing articles, or a running time far from the
  Scene's, is not offered again. One whose running time Ether cannot read stays.
- The first cached torrent has its running time read too.
- A Scene left with nothing that starts at once is no longer Available.
- **Recheck** asks your debrid service again, once a week, about each Available Scene.

**New releases** reads your indexers' newest Releases every 30 minutes and Matches them to Scenes. A Release ThePornDB
answers with an error is tried again after 5 minutes, then about hourly. It is given up if it still fails more than a
day later.

**What is never taken for a Scene:** a set of photos (`IMAGESET`), and, for a Scene dated by year or month alone, a
Release of that time under another title.

## Packs

When nothing that starts at once is found for the Scene itself, the plugin looks for a Pack that holds it: first the
Hint provider's, then those of its Performers and Studio. It reads the Pack's list of files, and Ether plays the one
file that Matches. For one Scene it makes at most 12 searches and reads 16 Packs. The Play's note says how many were
found, and why any were not read.

- **Torrent Packs** are read only if your debrid service holds them.
- **RAR archives** are matched by the videos stored in them. Compressed archives cannot be.
- **When a file's name is unclear,** and Ether has a language model, the model picks. Its pick must pass the same
  checks as a name, and is remembered.
- **A file of the wrong length** is left out for that Scene alone, and the next file that Matches is tried. The Pack is
  left out only when none fits. A file in an archive is left out for 30 minutes only, because it is checked with the
  whole archive.

## Hint providers

These third-party Stremio addons suggest torrents. Each torrent must still Match the Scene, and plays through your own
debrid service. One that fails is skipped for 5 minutes, then 15, then an hour.

| Provider | What it is asked, and sent |
|---|---|
| **TPB 4K Porn** (`tpb-adult-addon.click`) | The StashDB id of a Scene with nothing ready to play, when it is played or Prepared ahead, at most once an hour for one Scene. So it can tell which Scenes your Ether looks for. It is also asked for its list of Scenes, and for its Packs named after the Scene's Performers or Studio. It is never asked about a ThePornDB Scene or a Local Scene. |
| **Porn Tube** (`ptube.ers.pw`) | Its list of newest releases, and the torrents of entries on it. It is never sent a Scene. |
| **Adult Stremio Addon** (`asa.00696900.xyz`) | The same as Porn Tube. |

Their lists are read every 30 minutes, or 5 minutes later when no indexer could answer. None is sent a Viewer, a key or
a Scene's name. Each sees the internet address your Ether asks from, as any server does.

## Prepared ahead

A Scene Prepared ahead has its Releases looked for before anyone presses Play. These are:

- **New Scenes** of anyone's Favourite Performers and Studios, or that anyone's saved filter lists. New means released
  in the last 90 days. For ThePornDB, it means added there in the last two days.
- **StashDB's top 10 trending Scenes,** once a day.
- **Up to 10 Scenes of a Group page** that StashFlow lists.

It reads only the results Ether already saved, and asks your indexers nothing. So many Scenes have nothing found this
way. Pressing Play on one searches your indexers then.

At most 30 new Scenes are added at each sync, and 40 are prepared in a day, retries included. Reaching the limit is
normal. A Scene with nothing found is looked for again after 12 hours, 1 day and 3 days.

## Favourites' Packs

The Packs of anyone's Favourite Studios and Performers are looked for in the same saved results, newly starred ones
first. The lists of files are kept, and matched to the Favourite's Scenes, so a Play goes straight to the right Pack.
Nothing is downloaded but the NZBs whose lists are read.

- **A file in a cached torrent** makes its Scene Available at once. A torrent no longer cached does not.
- **A file in an NZB** is checked on Usenet first. These checks spend Ether's daily background Usenet checks (20, set
  under **Sources › Indexers › Daily budgets**), after new Releases. The rest wait for the next day. If a check cannot be
  made after three tries, the file is offered as it is.
- **A Usenet Pack of RAR sets** is checked only when its Scenes are played.
- **A parent Studio's Packs** are matched to its sub-studios' Scenes too.
- **A file two Scenes match equally** is left for Play to decide.

Each Favourite is looked at again every 7 days, for at most 60 Packs at a time.

## Matching your files

A video is matched to its Scene in this order:

1. **By its fingerprint on StashDB.** The scan reads the first and last 64 KiB of the file, and a few frames if StashDB
   does not know that.
2. **By its fingerprint on ThePornDB,** from the frames, when a token is saved. With both keys, the file goes to
   StashDB's Scene when StashDB surely holds the same one.
3. **By its name, on StashDB.** The name must hold a Performer's full name and the title, fit exactly one Scene, and the
   video's length must be within about 5% of the Scene's. A date in the name is used, with the Performers or the Studio.

Otherwise it is read whole, once, and becomes a Local Scene. Each week, Local Scenes are looked up again. One a source
has come to know is **folded** into its Scene, with its files and everyone's Watch history. Links to it work for another
30 days. A file whose ThePornDB Scene is left out by What to import stays a Local Scene.

**Files still being copied** are left alone, and looked at again a few minutes later. **Files of other kinds,** such as
pictures and subtitles, are passed over. A name such as `.plexignore` is not read.

**Numbered files of one Scene,** in one folder and of one type, are either parts or copies:

- `Part 2`, `pt3`, `cd1` or `01w` says parts, whatever their lengths. Each becomes a Local Scene of its own, with the
  Scene's details. The Scene itself keeps none of them.
- A number alone (`Title-1`, `Title-2`) says parts only when each file is shorter than the Scene, and together they are
  no longer than it. Otherwise they are copies, and stay as versions of the Scene.
- A resolution or the day of a date is not a part number.

## Learned words

When a StashFlow search leaves words unread and finds fewer than 10 Scenes, the plugin asks your language model what they
mean. It may choose only from the Tags, looks, Performers and Studios in your Catalogue. The search waits at most 8
seconds. If the answer comes in time, you see the better list at once. If not, Background work asks later. At most 8
questions are asked a minute.

A learned word is forgotten after 30 days without use. **Clear learned words,** on **Diagnostics**, forgets them all.

Ether lists the model as two permissions: **Uses your configured language model,** and **Uses your language model while a
viewer searches**. Revoke the second alone, and searches no longer wait for it.

## Background work

Ether's **Background jobs** shows two jobs of the plugin. One is named after the Scene being played ("Finding Releases:
…"). The other, **Background work**, does one kind of work at a time:

| Work | What it does |
|---|---|
| **StashDB sync**, **ThePornDB sync** | The hourly syncs. |
| **Scene index** | Reads every StashDB Scene, newest first, into the plugin's own small record of Scenes, and takes in those Ether holds. It adds nothing to Ether, gives way to other work, and carries on after a restart. |
| **Scene index: ThePornDB** | Reads ThePornDB's studio Scenes into the same record, with a ThePornDB token: the newest of every Studio first, then the older ones, about four days in all at the pace ThePornDB allows. Creators' own pages on clip platforms are left out, as are JAV titles and movies. It starts once StashDB's are read, waits while anything else asks ThePornDB, and then reads what changed once a day. When Ether's storage for the plugin has no room for more, the oldest stay out, and the Status page says so. |
| **What Viewers look up on StashDB**, **… on ThePornDB** | The rest of what a search or page asked for. |
| **The next page of lists** | The Scenes of the page after the one a Viewer scrolled to. |
| **Whole histories from StashDB**, **… from ThePornDB** | Every Scene of each Favourite. |
| **New Scenes from ThePornDB** | ThePornDB's days to import. |
| **ThePornDB Scenes into StashDB** | [Merging](#merging-a-scene-both-sources-hold). |
| **Removing untouched Scenes** | [Which Scenes leave](#which-scenes-leave). |
| **Scene counts** | With ThePornDB alone, how many Scenes each Studio, Tag and age has, hourly. StashDB's sync does it otherwise. |
| **New releases**, **Recheck** | [Finding a Release](#finding-a-release). |
| **Folder scan** | Your own files. |
| **Prepared ahead**, **Favourites' Packs**, **Learned words** | As above. |

Work for a source with no key is not listed until it has run once. **Run now** puts a kind of work first. A long one,
such as a build, gets about 2 minutes and then takes its turn again.

## Needs attention

Ether checks the plugin often, and shows it as needing attention when:

- no key is saved, a source rejected its key, or StashDB's key was removed from an install with both;
- Ether cannot read a saved key or the settings;
- no Scope is chosen for StashDB, From a year on has no year, or StashDB is not built yet;
- a source's last sync failed;
- the plugin's storage is 90% full;
- a folder scan is held back;
- a kind of Background work has waited more than twice its usual wait.

On the **Status** page, Scenes in Ether is Ether's own count, taken as the page opens. Looked up by Viewers is from
the last removal pass, and says when that was. Scenes Available is counted hourly in a Catalogue of up to 10,000 Scenes. In a larger one it is counted weekly, or when the size has changed by 1%.

## Diagnostics

- **Catalogue:** each source's last sync error in full, how far StashDB is synced, whether the Scene counts are current,
  and where the last full build spent its time. **ThePornDB and StashDB failures** names what either always fails on. Until that is
  settled, Scenes with that title or day are not Merged, for 30 days at most. **ThePornDB changes passed over** says when
  there were more changes than ThePornDB lists.
- **Playback:** Scenes searched and Available, how full the store of Releases is, Packs listed, Favourites' Packs, and the
  model's remembered answers. Press **Count Releases now** to count them.
- **Prepared ahead:** retries, totals, and the last read of the newest Releases.
- **Language model:** calls in the last minute, any pause Ether asked for, and learned words.
- **Scans:** what the last scan of your folders counted.
- **Storage:** what is used, by kind.

## Storage

Ether gives a plugin 50 MiB and 10,000 keys, besides the Catalogue itself, which is in Ether's database. The plugin
keeps Releases, image references, each Viewer's history and Favourites, and its progress there. Releases have at most 32
MiB. When they or the image references are full, the oldest are dropped, and are found again when needed. A Viewer's own
data is never dropped.

In a test with 50,000 Scenes searched, and 10 Viewers with 2,000 watched Scenes each, it used about 42 MiB.
