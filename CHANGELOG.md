# Changelog

All notable changes to this add-on are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/); a version is `manifest.json`'s. Each version names the
Ether it needs when that changes.

## [Unreleased]

**Moving from 1.0 needs a reinstall.** Ether refuses this version as an update over 1.0 ("kind was
removed"), because the Performers library 1.0 kept in Ether is gone. Until you reinstall, 1.0 stays
installed and working.

1. Note your settings: they start again at their defaults, and your keys and folders are asked for
   again.
2. In Ether, open **Plugins**, open the add-on and press **Remove**.
3. Install the new package and press **Run setup**.

**What a reinstall loses:** the add-on's settings, keys and chosen folders; every Viewer's Watch
history, Favourites, ratings and playlist entries for these Scenes; Local Scenes' edited details; and
the Catalogue, which is built again. Your video files, and Ether's own sources, users and other
libraries, are not touched.

- **The Performers library is gone:** StashFlow's Performers screen now always asks the Catalogue
  source as you browse, and nothing about Performers is imported ahead. The screen no longer filters
  all Performers by hair or eye colour, height, breast type, cup, band, waist or hip size, career
  start or end, tattoos or piercings, nor sorts them by height, because StashDB cannot; those filters
  still work on your own Favourites and rated Performers. Scenes still filter by their Performers' looks. Rules on the
  Performers library go with it.
- **Lists by your own history are whole:** filtering or sorting by plays, rating, O-count or resume
  stopped at about 250 Scenes, and "never played" was refused past that. Plays and ratings made in
  Ether's own apps count too, where Ether tells the add-on of them. The Favourite Performers filter
  no longer stops working past 256 Favourites.
- **StashFlow's Random Scene button gives another Scene each time,** not one an hour, and a filtered
  list in random order is no longer its newest 1,000 Scenes only.
- **StashFlow's home counts are your own:** plays, Scenes played and O-count showed 0. Hidden
  Scenes are not counted, and the screen still answers while StashDB cannot be reached.
- **Performers, Studios and Tags screens fill each page,** so StashFlow no longer stops scrolling
  early when some rows of a page were left out, however far down the list. Random pages are full too,
  and a list sorted by your rating keeps to the number of Scenes you filter by. When StashDB is too
  slow for a page to be found in time, the screen says so, and trying again goes on from there.

- **One Scene ThePornDB always fails on no longer stops the rest:** the sync, a Favourite's history,
  ThePornDB's days to import and **ThePornDB Scenes into StashDB** go on without it and try it again
  later. **Diagnostics** names it. When ThePornDB is down, they wait as before.
- **Wanting more under What to import brings the older Scenes too:** a Tag, Studio or gender no longer
  left out, or a lower length, has Favourites' histories and ThePornDB's days to import walked again.
- **On Last N days, a Tag or Studio you leave out now removes every Scene of StashDB's that has it,**
  those from before the days too. Those go at least 24 hours after you save, and one played, rated,
  a Favourite or with a Local file stays.
- **ThePornDB's sync catches up after a long stop:** ThePornDB lists 10,000 changes at most. When there
  were more, its days to import are walked again and **Diagnostics** says older changes were passed over.
- **New searches are faster with StashDB and ThePornDB:** the add-on checks ThePornDB's results with
  StashDB many at a time, not one by one, so a search nobody made before usually answers within 8
  seconds. Results not checked by then show when you search again a little later.
- **Fewer Scenes shown twice with StashDB and ThePornDB:** a Studio with the same name on both but a
  different web site on each was taken for two Studios. A Scene of it with the same title, day and a
  Performer in common now counts as the same Scene. To Merge those already in your Catalogue, press
  **Run now** on **ThePornDB Scenes into StashDB** (an hour or two for a large Catalogue).
- **Set-up finishes for Kodi and Vela too:** its last two steps waited for StashFlow, so an install
  without it never finished. Kodi's sign-in and Plays count now, and Vela's Plays.
- **Set-up says what a refused key stops:** the build step no longer reads "Building: 0 Scenes so far",
  and a corrected key leaves Needs attention once Test passes. How long a build takes goes by the
  Scope, and the sources step reads the same in setup and on the Status page.
- **The Status page says things plainly:** an error reads as what happened, how long ago and what
  you do next, with the error in full on Diagnostics; a Play that finds nothing says when to try
  again. Each row under Needs attention links to where you put it right, each kind of background work
  says what it does, and the add-on's three pages link to each other.
- **From a year on asks for its year:** with none set, Needs attention and setup now say that the year
  is what is missing. A new install starts at 2020.

- **Performers sort with ThePornDB alone:** those with the most Scenes in your Catalogue come first,
  with their number of Scenes, then ThePornDB's others. Name, date added, date changed and random
  work too; a sort ThePornDB does not have says so.

- **ThePornDB sync and New releases run during a long import:** **New Scenes from ThePornDB** took
  every request ThePornDB allows, so neither ran until the import ended, hours later. They now take
  turns with it. The import takes longer while they have work. With StashDB too, **ThePornDB Scenes
  into StashDB** first runs once the import is done, unless you press its Run now.

- **When Ether cannot read its storage or settings for a moment, the add-on waits and tries again:** it no
  longer goes on as if there were no filters, no saved key or nothing done yet. **Test** and
  **Needs attention** then say what could not be read, not that no key is saved.

- **Recheck covers ThePornDB's Scenes:** a Scene from ThePornDB whose Releases no longer start is no
  longer left Available, and Recheck now runs with a ThePornDB token alone.

- **New releases no longer stops at one release:** with ThePornDB, a release whose Performer shares a
  name with another, or a Hint provider's whose Scene has several Performers, held up every release
  behind it.

  A release ThePornDB keeps answering with an error no longer holds them up either: it is
  tried again after 5 minutes, then about once an hour, and given up only when it still fails more
  than a day after the first error. With StashDB too, a JAV title found while StashDB was unreachable is kept once it answers.

- **JAV titles no longer come in as movies:** ThePornDB lists some JAV titles a second time among its
  movies. Those copies are left out, so with **ThePornDB's JAV titles** and **ThePornDB's movies**
  both on each title shows once, and with movies alone none does.

- **A search finds JAV titles and movies at once** with ThePornDB alone and their switches on: before,
  they came some minutes later, and a search for a product code first showed nothing.
  Words searched before a switch was turned on are looked up again at once.

- **ThePornDB's movies are found to play:** a movie's Releases carry its title, volume and Studio but no
  Performer, so nearly all were refused. They are now Matched by those. A Release of the movie
  cut into its scenes is not taken, nor another Studio's movie of the same name.

- **Fewer settings for preparing ahead:** **New Scenes prepared a day** is now a switch, **Prepare new
  Scenes ahead**, on by default, with at most 40 a day built in. **Packs per Favourite** (60) and
  **Look again every (days)** (7) are gone, and those values are built in. A number you had set for
  one of the three is no longer read.
- **Play always searches a Scene that was prepared ahead without a find:** Ether answers Background
  work from the results it already saved and asks no indexer, yet a Scene with nothing found that way
  counted as searched, and a Play within the hour said no release was found. Play now searches your
  indexers at once, and the settings and user guide say what preparing ahead reads.
- **A source's settings tab says when it is not connected:** with no StashDB API key or ThePornDB token
  saved, its tab was a title with nothing under it. It now says so, and where to save the key.

- **Trending on StashDB** is no longer listed without a StashDB key: neither the Group nor, with
  ThePornDB alone, the saved filter.

- **A Local Scene's Performers have their photos again,** from StashDB.

- **A Local Scene folded into another Scene still plays** in an app that kept its link: Play opens the
  Scene it became.

- **Vela, Ether's own app, is supported.** It stays off until you turn it on in the Scenes library's
  **Show in apps** (the user guide, "Watching in Vela"). There:
  - A Scene's page names its Studio, and whether it is a JAV title or a movie (Vela 0.3.0 or later).
  - Search finds Scenes by their Studio's name. This reaches StashFlow and Kodi too: a plain word in a
    search also finds the Studios it names, and a **Title** filter reads them as it does Tags and
    Performers ("Excludes" leaves their Scenes out).
  - **Scene type** (JAV or Movie) is a filter, and length is a sort.
  - Cards show the whole release date, not only the year.
  - Recommended no longer has a Top Rated row, which was only the titles from A.
  - The filters list Performers once, not twice.
  - A page's backdrop is never a second, portrait image cut to a strip. A Scene imported before this
    version changes when it is next updated.
  - Play works on a ThePornDB Scene that was Merged into StashDB's, and on a Local Scene folded into
    another, where it waited for good when nothing had been searched yet.

- **StashFlow's Tag, Performer and Studio pages** no longer list every Group under Groups.

- **Every Tag on a Scene opens:** a Tag your sources no longer have under that name opened as nothing, or
  under its new name with no Scenes. It now lists the Scenes held that carry it, and says when it cannot
  be starred. A Tag only ThePornDB has opens, lists its Scenes and can be starred.

- **Kodi:** a Studio, Performer or Tag opened there shows the Scenes that arrive in time, and Background
  work fetches the rest of a long list. ThePornDB's Scene covers now show in Kodi.

- **Needs Ether v0.4.2-beta.10 or later.** An older Ether refuses the install. With it:
  - Set-up and Settings show only the settings of the sources whose key is saved.
  - Kodi shows pictures for Local Scenes, and the Studio logos StashDB has only as SVG.
  - A VR Scene's 3D Releases play automatically, in Ether's own apps too, unless your quality
    profile plays 3D only when picked.
  - Ether's own library shows a Local Scene's frame, and leaves out Scenes the add-on keeps but
    hides, such as one whose file goes Missing.

- **Direct link to Stash in guided set-up:** the **Connect an app** step now links directly to
  `/apps/plugin:community.fizzwhirl.stash-apps:stash` (**Turn on Stash in Apps**) so you land on the
  Stash tab in Apps even while it is turned off.

- **Aligned StashDB and ThePornDB settings wording:** **Days to import** is now **StashDB's days to
  import** to match **ThePornDB's days to import**, both tab descriptions share the same structure,
  and redundant leading **On Last N days:** / **With From a year on:** prefixes are removed from
  those fields. No setting key or default changes.

- **ThePornDB before What to import, and clearer days wording:** in settings and set-up step 2,
  **ThePornDB** now sits right after **StashDB** and before **What to import**. StashDB's Scope
  option reads **Last N days (set below)**, the number fields read **Days to import** and
  **ThePornDB's days to import**, and the Status page shows **Last 30 days: 3 Scenes** (or
  **Last 0 days (none)**) and **ThePornDB's days to import**. No setting key or default changes.

- **Local file scan and Background work stop before Ether's 12 h limit:** each local scan step
  (listing folders, probing moves, claiming files, taking frames, relooking, reshaping, splitting
  parts) now makes at least one step of progress before honoring its 4 s call budget, and frame
  capture keeps a cursor across calls so it does not restart from the first Local Scene each time.
  Background `phash` jobs time out after 5 minutes, `md5` jobs after 5 minutes without progress or
  30 minutes total (cancelling the job), waits for a busy folder-hash slot cap at 10 minutes, and
  `rate_limited` move probes cap at 3 waits. Background work exits cleanly after 10 hours so it
  does not hit Ether's 12 h hard limit.

- **Separate StashDB and ThePornDB settings tabs, with separate Days of recent Scenes:** the
  **Catalogue** tab is now **StashDB** (StashDB's Scope, Released from (year) shown only on From a
  year on, and **Days of recent Scenes** shown only on Recent days only);
  **ThePornDB** adds **ThePornDB's days of recent Scenes** at the top; **Keep untouched Scenes for
  (days)** moves into **What to import** and applies to either source. Both days settings default to
  30, with 0 meaning none. On From a year on or the whole of StashDB, untouched StashDB Scenes are kept
  by date for **Keep untouched Scenes for** alone.
- **Performer search and directory reach every source:** on a StashDB Scope that is not the whole of
  StashDB (From a year on or Recent days only), StashDB Performers with Scenes on StashDB are no
  longer hidden just because none of their Scenes is held yet, and name searches on the Performers screen
  ask StashDB live. Tags with no
  held Scenes stay listed, and opening a StashDB Performer or Studio queues a StashDB lookup for
  their Scenes. With both StashDB and ThePornDB keys saved, a name search on the Performers screen
  also asks ThePornDB live (StashDB first, then ThePornDB-only Performers not already on StashDB
  within the request's time), and opening a ThePornDB-only Performer loads their details live.

- **The settings in five tabs, in the order you decide them:** **Catalogue** (StashDB's Scope, its
  year, Days of recent Scenes, Keep untouched Scenes for), **What to import**, **ThePornDB** (creator
  sites, JAV titles, movies), **Playing Scenes** (each Hint provider's switch under Ask Hint
  providers, the Packs' numbers under their switch) and **Local files**. Fine tuning, folded under
  every tab, is gone; every saved setting keeps its value.
- **Released from (year) shows only when it applies:** in the settings and set-up it is shown with
  StashDB's Scope on From a year on, and hidden otherwise.
- **Short, plain settings and set-up texts:** every setting's help, each group's description, each
  set-up step and the Status page's checklist now say what to do in a sentence or two; the user
  guide keeps the full account. **Days of recent Scenes** and **Keep untouched Scenes for** show
  their real default, 30, as Ether's settings cannot leave a number empty.
- **The Status page shows StashDB's Scope at work:** the Catalogue panel names StashDB's Scope with
  the Scenes in it ("Recent days only: 30 days, 4,120 Scenes", "From 2020 on"), and, once
  "Removing untouched Scenes" has run, the Scenes looked up and kept, those removed in the last
  pass, those the next pass removes and how many more go later, and a pass's progress while it
  runs (a smaller Scope's "Narrowing the Scope", from the whole too). The settings' help, set-up and the user guide now describe the three
  Scopes, lookups and the Rolling window throughout: Released from (year) no longer says older
  Scenes are out of reach.
- **A smaller StashDB Scope removes what it leaves out, gently:** the whole to From a year on or
  Recent days only, a later year, or fewer Days of recent Scenes no longer walks StashDB again.
  After saving, "Removing untouched Scenes" runs on Background work's next schedule instead of the
  next day; the Scenes the new Scope leaves out that nobody touched go the day after, up to 50,000 a
  day, a page at a time, once each Viewer active in the last week has read them as due. Played,
  rated, starred, in a playlist, with a Local file or in a Pack, or opened within the Rolling window
  (on the whole of StashDB too): kept. The Scope's
  help and set-up's step 2 say so before you save. A wider Scope walks StashDB again, as before.
- **ThePornDB's creator sites: Only when looked up, the new default:** creator sites' Scenes come
  in only when a search, a Studio's, Performer's or Tag's page, a Favourite's history or a Release
  found for one brings them, never through Days of recent Scenes; your indexers find about 1 in 70
  of them. A single creator's own Studio is now told apart too: a Studio named after a Performer of the
  Scene, or one with no parent or network that has one person in nearly all its newest Scenes (read
  once a Studio, while importing the recent days). A Studio named `My Dirty Hobby: <creator>` under
  `MyDirtyHobby` is a creator's page too. Off and On are as before.
- **Untouched Scenes leave after the Rolling window:** a new setting, **Keep untouched Scenes for
  (days)** (30), and a daily Background work task, "Removing
  untouched Scenes". Outside StashDB's Scope, a Scene nobody touched that was not looked up or
  opened within that many days (a Recent days Scene: past its date) is removed, ThePornDB's too, and
  found again by the next search or page. Never removed: a Scene played, rated, starred or in a
  playlist in StashFlow or Kodi, played anywhere, with a Local file or a Favourite's Pack file, of a
  Favourite Studio (its sub-studios' too) or Performer, or in the Scope. Favourites, ratings and
  playlist entries made in Ether's own apps are not seen, so such a Scene can be removed, losing
  them. ThePornDB's days are walked again at 30 days old only while the days or the window pass 30.
  An unfavoured Favourite's history now leaves the same way instead of staying.
- **A Tag's page looks its Scenes up too:** outside the whole of StashDB, a StashDB Tag's page asks
  StashDB for the Tag's Scenes, newest first, as a Studio's page does; with a ThePornDB token too it
  also asks ThePornDB by every ThePornDB Tag shown as that Tag, each Scene shown once, its missing
  Scenes adding to the count. A Tag only ThePornDB has asks ThePornDB alone, counted by ThePornDB.
- **A Scene from before your year is not lost with its Local file:** on From a year on, removing a
  Scene's last Local file took a Scene from before the year out of the Catalogue at once, played or
  not. It now stays by the same rules as any Scene: one a Viewer touched is kept.
- **Both sources within the search outside the whole of StashDB:** with both keys on From a year
  on or Recent days only, a Viewer's search and a StashDB Studio's or Performer's page ask StashDB
  first and ThePornDB in the time left, each Scene shown once (StashDB's where StashDB has it).
  ThePornDB's missing Scenes of a StashDB Studio or Performer (where it clearly has more) add to the
  page's count, so the Viewer scrolls on to them. When StashDB takes the time, ThePornDB's part is
  fetched by Background work and shows next time.
- **StashDB's sync outside the whole of StashDB:** on From a year on and Recent days only, the
  hourly sync applies StashDB's edits to every Scene held whatever its date (one looked up, a
  Favourite's history, one older than the Recent days now), and adds new Scenes within the Scope;
  an edit to a Scene not held brings nothing in. StashDB's 500 trending Scenes are kept once a day,
  so the trending search and **Trending on StashDB** are full on Recent days only too.
- **A Favourite brings in their whole StashDB history:** on any Scope but the whole of StashDB
  (from a year on, or Recent days only), favouriting a StashDB Studio or Performer in StashFlow
  brings in every Scene StashDB lists for them, whatever its date, as Background work ("Whole
  histories from StashDB"); What to import's other filters still apply. Unfavouriting stops a walk
  under way, and what it brought leaves with the Rolling window unless touched. A Favourite made earlier is walked once the Scope is not the
  whole; on the whole of StashDB nothing more is needed, and nothing is walked.
- **StashDB answers within the search outside the whole of StashDB:** on From a year on and Recent
  days only, a Viewer's search in StashFlow, and a StashDB Studio's or Performer's page, ask StashDB
  at once and show what it finds, kept (as What to import keeps it, the year or the days aside), so
  a Scene outside the Scope opens and plays. A Studio's or Performer's page counts all of StashDB's
  Scenes of them, newest first, each next page fetched as the Viewer scrolls; when StashDB is slow
  the page shows what is held, and Background work ("What Viewers look up on StashDB") fetches it.
- **Scene counts cover both sources:** after StashDB's first build, Scenes Available and the Studios and
  Tags lists counted only the Scenes that build wrote, leaving out ThePornDB's and those Viewers looked
  up. The counts now cover every Scene in Ether, and in a Catalogue of up to 10,000 Scenes are taken
  again every hour. StashDB's Scope on the Status page shows a build's Scenes as soon as it ends.
- **Tag, Studio and Performer lists open sooner with both sources:** the add-on read ThePornDB page
  after page for Scenes StashDB lacks, so a Tag's list could take over 15 seconds and fail in StashFlow.
  It now reads only as far back as the page shown reaches, and stops sooner when ThePornDB is slow:
  the Scenes still missing then show on a later visit.
- **StashDB added to a ThePornDB install:** Needs attention and Test say when StashDB's Scenes are not
  imported yet, and to press Build the Catalogue in **Plugin setup**, on the add-on's Overview tab; the
  StashDB tab of settings says so too. The ThePornDB token is checked ahead of the add-on's own requests, so
  Test no longer fails for them.
- **Both keys: a StashDB Scene a search shows in place of ThePornDB's** is now kept for as long as any
  other looked-up Scene; before, the next day's removal could take it.
- **Choose StashDB's Scope at set-up:** What to import now starts with **StashDB's Scope**: the whole
  of StashDB (about 1.1 million Scenes, hours to build and tens of gigabytes of disk; PostgreSQL is
  recommended for it), from a year on (Released from (year)), or Recent days only (the Scenes StashDB
  dates within Days of recent Scenes, built in minutes, newest first, each new day's added by the
  hourly sync). None is chosen for you: with a StashDB key and no Scope, nothing is built, and Build
  the Catalogue and Needs attention say to choose one (a Scope cleared later stops the sync the
  same way). **Days of recent Scenes** (30, 0 for none) replaces Days of new ThePornDB
  Scenes and sets ThePornDB's days too, so a ThePornDB-only install's first build now imports the
  last 30 days, the newest first (about 4 hours at ThePornDB's pace). The year applies only on
  From a year on.
- **A StashDB Studio's or Performer's page adds ThePornDB's missing Scenes:** with both keys,
  opening a StashDB Studio or Performer in StashFlow fetches the same Studio's or Performer's newest
  Scenes from ThePornDB within the request, where ThePornDB clearly has more of them than StashDB (at
  least 20 Scenes and a tenth more), and shows those StashDB lacks among StashDB's in date order. It
  is asked once a month a Studio or Performer; one StashDB holds as fully as ThePornDB fetches
  nothing more, and a Studio over ThePornDB's 10,000-Scene count is left as StashDB's.
- **ThePornDB answers within the search:** a Viewer's search in StashFlow, and a ThePornDB Studio's
  or Performer's page, ask ThePornDB at once and show what it finds (its best results for the words,
  or the newest Scenes), kept, so each opens and plays; each next page is fetched as the Viewer
  scrolls, and a Studio's or Performer's page counts all of ThePornDB's Scenes of them. Before, the first look came back empty and only the
  same search a little later showed them. ThePornDB's pace is kept (a Viewer's request goes ahead of
  Background work's next one, or waits a few seconds for its turn); when ThePornDB is refusing,
  slower than 4 seconds or down, the search answers with what is kept and Background work fetches
  it. A page that left some of ThePornDB's Scenes out (What to import, upcoming Scenes) fetches the
  next ones to fill it. The same search sent again asks ThePornDB nothing for a day. With both
  keys, a result StashDB holds shows as StashDB's Scene in its place; StashDB is asked within the
  request while there is time, and the rest is left to Background work. The answer always comes
  within StashFlow's 15 seconds.
- **StashFlow's Studios, Performers and Tags tabs work with ThePornDB alone:** they failed ("The
  server could not complete the request") without a StashDB key. Now they list ThePornDB's own
  Studios, Performers and Tags, asked of ThePornDB while the Viewer waits (a few seconds at most,
  never more than two requests ahead of Background work), with their search, Favourites only, a
  Studio, Performer or Tag opened, Studio logos and Performer pictures. A page shown in the last 10
  minutes is not asked again; while ThePornDB is busy or refusing, a page comes back empty instead
  of an error. In ThePornDB's order, with 0 Scenes each (ThePornDB gives no count). StashFlow's home
  counts answer too (the lists' sizes ThePornDB last gave, else 0). With both keys, nothing changes.
- **ThePornDB's Recent days are walked again:** ThePornDB fills a day in over weeks, so each
  day imported is walked again when it is 7 days old and when it is 30, keeping what was added since
  (about 150 ThePornDB requests each, two a day, after the new days). The Status page's row adds how
  many days were walked again.
- **With both keys, a Scene StashDB adds later shows once:** once a day, Background work's
  "ThePornDB Scenes into StashDB" looks again at the ThePornDB Scenes released in the last 30 days
  and Merges each that StashDB has since added, by the same strict rule (StashDB requests only).
  Before, only a Scene ThePornDB changed was looked at again, so many showed twice.
- **A ThePornDB-only install has Scenes at once:** Days of recent Scenes is 30
  (with a StashDB key too, keeping only what StashDB lacks), and on a ThePornDB-only install Build the Catalogue imports those days straight
  away, the newest day first, so the first Scenes are browsable within a minute and the days are in
  within about 4 hours, ahead of other Background work; each new day is added as it ends. Set it to 0 to stop. The Status page shows how far it is (days done, Scenes
  kept), and set-up's Choose what to import and Build the Catalogue follow it, where they waited for
  the first Studio. With both keys it runs among the long queues, after StashDB's build, and fills
  the newest days StashDB's users have not added yet; a StashDB key added later no longer stops it.
- **Build the Catalogue says it once:** the first build's answer is "The StashDB build starts
  within a few minutes", and the set-up wizard no longer repeats it.
- **Background work lists only what can run:** a StashDB-only install no longer lists ThePornDB's
  tasks as "Not run yet", nor a ThePornDB-only one StashDB's sync. A task
  that has run keeps its row.
- **A finished set-up with nothing built** no longer says "Working: Scenes are being counted": the
  Status page (and Test) say nothing is built yet and what to do, and the Catalogue panel carries
  Build the Catalogue.
- **The Status page counts a ThePornDB-only install's Scenes:** Scenes in Ether and Scenes Available
  (and Test's verdict) said "None yet" and "Scenes are being counted" however many Scenes
  ThePornDB had brought; each hourly ThePornDB sync now counts them.
- **ThePornDB's sync no longer fails every run** with "cannot read property '0' of null": it
  stopped whenever a changed Scene sorted after every ThePornDB Scene the Catalogue holds.
- **A StashDB sync no longer stops on a big page:** when more than 1,000 of a page's Scenes were to
  leave the Catalogue (a tighter filter, or a sync after a long pause with an import year set), the
  sync failed every hour ("kind delete batch larger than 1000 items"). Removals now go in batches.
- **ThePornDB sync failures need attention:** a ThePornDB sync that failed is under Needs attention
  ("ThePornDB sync failed") and in Ether's health, as a failed StashDB sync is; Test is then not ok.
  Removing the token, or turning ThePornDB's card off, is not a failure.
- **"Catalogue sync" is now "StashDB sync"** under Background work and in its lines; its schedule
  and last run carry over.
- **Test on a ThePornDB-only install** names the left-out Tags and Studios ThePornDB does not know
  (about 4 names asked at most).
- **A ThePornDB API token** can be saved on ThePornDB's new card on Ether's Integrations page,
  beside StashDB's key; Test connection there, and the add-on's Test button, say whether ThePornDB
  accepted it. New permissions: `api.theporndb.net`,
  `cdn.theporndb.net`, `thumb.theporndb.net` and the secret `theporndbApiKey`.
- **A ThePornDB-only install:** with a ThePornDB token and no StashDB key, a search in StashFlow,
  or a ThePornDB Studio or Performer opened there, fetches its Scenes from ThePornDB in Background
  work ("What Viewers look up on ThePornDB") and keeps them; they list, open and play like any other Scene, their pictures through Ether.
  Creator sites (`ManyVids: <creator>`) are left out.
- **ThePornDB Favourites:** in a ThePornDB-only install, favouriting a ThePornDB Studio or Performer
  in StashFlow brings their whole ThePornDB history into the Catalogue, newest first, in Background
  work; unfavouriting stops it and keeps what came.
- **ThePornDB Scenes stay current:** every hour the ThePornDB Scenes the Catalogue holds that
  ThePornDB changed are fetched again, a renamed Performer is renamed on them, and a Favourite
  ThePornDB Studio's or Performer's new Scenes come in, even while none of its Scenes is kept
  (with both keys, StashDB holding them all). With many Favourites, up to 40 are checked an hour,
  in turn. A Favourite made before the token was saved has its history brought once it is. Removing the
  ThePornDB token, or turning its card off, stops that sync: the Scenes stay and play, and the
  Status page says they are no longer synced.
- **Local files looked up on ThePornDB:** with a ThePornDB token, a Local file StashDB does not
  know (or every file, with no StashDB key) is looked up on ThePornDB by its pHash before it
  becomes a Local Scene, and a file ThePornDB knows becomes that Scene's Local file. The weekly
  relook asks ThePornDB too, so a Local Scene it comes to know is folded into its Scene. A
  ThePornDB-only install now scans its folders: before, its files waited for a StashDB key. With
  both keys, a file ThePornDB knows whose Scene StashDB surely holds (same Studio, day, title and a
  Performer in common) becomes the StashDB Scene's Local file, not a second Scene; otherwise its
  ThePornDB Scene shows StashDB's Tags and is kept current like any other. A file whose ThePornDB
  Scene What to import leaves out (or ThePornDB deleted) stays a Local Scene.
- **The recent-release feed on a ThePornDB-only install:** the feed now Matches your indexers' and
  Hint providers' Releases to ThePornDB Scenes too, and keeps each Scene it Matches. A Studio's
  whole history is imported only when a Viewer makes it a Favourite (Background work's "Whole
  histories from ThePornDB"), never from the Releases found. Creator sites are left out unless you switch on **ThePornDB's creator sites**
  under What to import.
- **Widening a ThePornDB-only install:** **Days of recent Scenes** (What to import) imports every Scene ThePornDB dates
  on each of the last that many days (up to yesterday), creator sites aside unless kept, rolling
  forward each day (Background work's "New Scenes from ThePornDB"; 30, see above). Lowering the
  days keeps what came. A Studio's whole history comes from a Viewer's Favourite.
- **Set up with either Catalogue source:** the setup drawer's and Status page's first step is now
  **Connect a Catalogue source**: a StashDB API key, a ThePornDB API token, or both, each checked
  with its source, with a line on which to choose. With ThePornDB alone, Choose what to import and
  Build the Catalogue say what really happens (Studios imported when Viewers favourite them) and are done when the first Studio is imported, so such an install
  reaches Play a Scene and its Scenes are no longer hidden. Needs attention, health and Test name
  the source whose key was rejected.
- **JAV titles and movies from ThePornDB:** two switches under What to import, off by default.
  On, ThePornDB's JAV titles and movies come in as Scenes the way its Scenes do (a search, a Studio
  or Performer opened, Favourites, days of new
  ThePornDB Scenes, the hourly sync). A JAV title's label is its
  Studio and its product code its code, and the recent-release feed Matches a Release named by that
  code (`SAVR-242 …`). A movie is one long Scene. The Scene type field (JAV, Movie) lets Rules tell
  them apart. Off, none is kept, even what a Viewer searches for.
- **Both keys: ThePornDB fills only what StashDB lacks.** With a StashDB key and a ThePornDB token,
  searches, Favourites, the recent-release feed and the two widening settings now bring ThePornDB
  Scenes too, but only those
  StashDB does not hold (same Studio, same day, a Performer in common), so no Scene shows twice. A
  ThePornDB Studio is StashDB's when it has the same name and web site, or the name alone when
  ThePornDB has no web site for it, and favouriting a StashDB Studio brings the Scenes only
  ThePornDB has of it. **Leave out these Tags**
  and **Leave out these Studios** search both, each choice naming its source.
- **ThePornDB Favourites and birthdays:** a ThePornDB Performer's birthday is now their birth date,
  so the Performer age filter, the Rules' youngest and oldest ages and What to import's **Youngest
  age** and **Oldest age** work on ThePornDB Scenes, and a ThePornDB Scene's page in StashFlow
  shows each Performer's age (a Performer the add-on pairs with StashDB's keeps StashDB's birth
  date). New Scenes of Favourite ThePornDB Studios and Performers, from
  ThePornDB's hourly sync, ThePornDB's Recent days or the recent-release feed, are
  Prepared ahead; a Favourite's whole history is not. **Favourites' Packs** search ThePornDB
  Favourites' Packs by name too, under the same limits.
- **Both keys: ThePornDB Tags shown as StashDB's.** A ThePornDB Scene's Tag StashDB holds by name or
  alias, case and punctuation aside (`big-tits` is `Big Tits`), shows as StashDB's Tag, so a Tag
  filter in StashFlow covers both sources' Scenes and **Leave out these Tags** leaves out both; a
  Tag StashDB lacks stays ThePornDB's own. StashDB's Tag list is read once a week for this.
- **A StashDB key added to a ThePornDB install:** each ThePornDB Scene that is surely a StashDB
  Scene (exactly one of the same Studio, day and title, both naming Performers, one in common, and no other
  ThePornDB Scene for it) is Merged into it in Background work ("ThePornDB Scenes into StashDB"), as
  is one the hourly sync finds StashDB now holds. Its Local files and Releases move at once; each
  Viewer's plays, resume point, O-count, rating, picked version, Ether favourite and playlist
  entries move on their next StashFlow request (a playlist gets the StashDB Scene at its end, its
  ThePornDB entry left in place, which plays the StashDB Scene). The
  ThePornDB Scene leaves every list for good, and its old id reaches the StashDB Scene. Anything
  less sure is left as it is, and so is a ThePornDB Scene whose StashDB Scene What to import leaves out.
- **StashDB's key removed from an install with both:** ThePornDB then adds only what Viewers look
  up, and of that only the Scenes of Studios StashDB was found, while the key was there, not to
  hold; Favourites' histories and Days of recent Scenes wait. Needs attention says "StashDB's key was removed:
  ThePornDB adds only what Viewers look up until it is back". Local files found on ThePornDB
  follow the same rule. Saving the key again resumes them, and what ThePornDB kept meanwhile is
  Merged into StashDB's Scenes where it surely is one.
- **ThePornDB on the Status page:** with a ThePornDB token, the Catalogue panel counts the ThePornDB
  Studios imported for a Favourite, ThePornDB's Scenes (counted about
  once a day by its sync), and says when ThePornDB has asked the add-on to wait, and until when.
- **On a StashDB-only install too:** **Leave out these Tags** and **Leave out these Studios**
  choices now say their source first ("StashDB · Part of Big Network"); the
  folder scan's progress line, while Local Scenes are looked up again, no longer names StashDB.
- **A first scan of a large local library writes far less to the drive:** the add-on saved its whole list of waiting
  files every 2 seconds while it read each one, which came to many GB for thousands of files. It now saves only the next few.
- **A search ThePornDB will not answer** (an error other than its pace) now fails alone, noted in
  the add-on's log, and the searches after it go on; before, it held up every other one.
- **Both keys: one Performer when surely the same person.** A ThePornDB Performer is shown as the
  StashDB Performer of the same name or alias only when one more thing agrees: the same birthday,
  a web address both list, or a Scene both hold. Their page then lists both sources' Scenes, and
  ThePornDB's Scenes name the StashDB Performer. A ThePornDB Performer whose links name a StashDB
  Performer is that Performer. A Favourite follows to the StashDB Performer and still brings their
  ThePornDB Scenes. Otherwise they stay two Performers.
- **Settings and pages for either source:** What to import now says what it does with StashDB, with
  ThePornDB and with both, and its five ThePornDB settings sit together at its foot, each saying it
  needs a ThePornDB token. Settings that work on StashDB's Scenes or Favourites alone (New Scenes
  prepared a day, Favourites' Packs, TPB 4K Porn hints) say so. On a ThePornDB-only install the
  Status page's Catalogue panel no longer shows StashDB's build and a missing StashDB key; with
  both, StashDB's sync rows are named. TPB 4K Porn is no longer asked about a ThePornDB or Local
  Scene (it knows StashDB ids only). With both keys, Test names a left-out Tag or Studio only when
  neither source knows it. Local library's matched files panel is "Files matched to Catalogue
  Scenes".
- **Performers sorted by career length** are refused with a message, as Stash itself refuses that
  sort, rather than listed by career start. StashFlow does not offer it.
- **Away from home, play first** also works when the name your Ether is reached at starts with `fc`
  or `fd` (`fdroid.example.com`): it was taken for a home address.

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
