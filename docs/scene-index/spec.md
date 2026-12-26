# The Scene index

Decision: `docs/adr/0010-scene-index.md`. The Owner asked for it on 2026-12-26 ("build out the feature
now"), after the speed test, the ThePornDB arrival test and the site test under "Measured".

## Problem

A Viewer who searches, or opens a Studio, Performer or Tag not held yet, waits 6 to 12 s a page while
the plugin asks StashDB and ThePornDB. Some pages fail, dates jump, counts move, sorts and filters
cover only what was fetched, and an Owner must first choose how much of StashDB to bring in.

## What a Viewer and an Owner get

1. A search, or a Studio's, Performer's or Tag's list, in any supported sort and filter, covers every
   StashDB Scene, and every ThePornDB studio Scene walked so far, with a count that does not move while scrolling.
2. A page never opened before answers in 3 s, one opened before in 1 s (the 95th percentile, live's kind of Mac).
3. No page fails because a source is slow or down: what is held is shown, and the page says so.
4. Changing What to import shows in lists at once.
5. Nothing to choose about StashDB's Scope. The days to import say how many recent days Ether holds ahead.
6. Studios, Performers and Tags show their exact number of Scenes, and sort by it, past 500 matches.
7. New Releases are Matched against every indexed Scene, not only those held.
8. Status says how far each source's index is, in one line, with what is left.

## How it works

### The index (`src/index/`)

One module, one interface (`scene-index.ts`): add or replace Scenes, change the marks an item alone has, remove
Scenes, answer a `KindBrowseQuery` with ids in order and the count, count Scenes by groups of values, list a
field's values, and one step of its own upkeep.

- **A row** is what `sceneItem` (`catalogue/item.ts`) gives a Scene to be filtered, searched and sorted by. No
  picture or detail is kept. As built: values are hashed; words are kept as text, once a part, as a search finds
  what starts with a word; so is each title's sort key; and the values of `studio`, `network`, `tags` and
  `performerIds` once, so they can be listed with their counts. A value that depends on a setting (the genders
  listed, for `featured`, `ages` and the looks) is stored by gender, and put together as the list is asked.
- **The same answers as Ether.** For any query both can answer, the index and `kinds.browse` give the same
  Scenes in the same order. `src/testing/ether-browse.ts` is the reference; a test compares them on random queries.
  As built, but for: a text search takes the sort it is asked, and finds every match where Ether's stops at its best
  1,000; `added` is when the source recorded the Scene; and `field:youngest` and `field:oldest` sort by the genders listed.
- **Stored** in durable blobs. As built, a part has up to 65,536 rows of one source, newest first, and parts
  overlap in date (this said each a range of dates): a list is asked of every part and put together, so a Scene is
  put without rewriting what lies around its date. What is put is a small part of its own, which also says which rows
  of older parts are gone or have other marks. Upkeep makes one part of 32 of the smallest or 8 larger ones, from
  their own lists, and writes a part anew once a quarter of it is gone. A part is never changed: the list of parts
  is switched in one KV write, and the old blobs are deleted half an hour later. To stay small, a part leaves out what
  can be told: a word that rows have by a Tag's name alone is found through the Tag (`index/tag-words.ts`); a title's
  common letters are written as one byte (`index/letters.ts`); a name is kept by one large part, not by each.
- **A crash at any point** leaves the last whole state. It can leave one blob (2 MB at most) that nothing names.
- **Its size** stays under what Ether's quota (`cache.usage({durable: true})`, which the Owner may change)
  leaves after 256 MiB for Packs and the rest. Past it ThePornDB's oldest are left out, and Status says so.
- **Memory:** no step or request holds the whole index; an instance stays under the manifest's 256 MiB.

### Filling it

- **StashDB:** a task of Background work walks every Scene newest first, then keeps in step with the daily sync
  (changes, merges, deletions). It resumes after a restart. It keeps nothing in Ether.
  As built (#228): the sync that keeps it in step is the Catalogue's hourly one, begun at once when the walk ends and
  reading StashDB's changes from the walk's start on, so until #231 it waits for a Scope to be chosen. The walk is
  finished for lists (`indexAnswersLists`) only after that sync. Each page begins a little before the end of the one
  before, so a deletion under the walk makes it miss none. With no StashDB key, what is held is enough.
- **ThePornDB:** the list of sites is read (100 a page). A site is a creator's when the rules in `theporndb/keep.ts`
  and `single-creator.ts` say so; with every site known, a platform is a parent most of whose many sites carry
  `<its name>: `, not one with two such (Dorcel's series are not creators' pages). Sites under one studio network are
  walked as one list. The walk is by rounds: every list's first page (its newest 25), then every list's second, and so
  on, so the newest Scenes of all sites come first. A list past ThePornDB's 10,000 is split by date.
  As built (#224): a platform is a parent or network that 10 sites or more are named after with a colon, and more than half of
  all its sites; every site under one is left out, however it is named. A network with one of those under it is asked for by parent, else
  site by site. A site under nobody and with nobody under it is judged by its first page. A Scene whose Studio is named after one of its
  Performers is left out wherever it is. The walk waits for StashDB's, which has the storage first, but not for one that stands still (a rejected key, no answer). On the 5,500 sites sampled the code
  finds the four platforms and no other, and leaves out 3,301 sites (60%); the other 2,199 are 629 lists.
- **ThePornDB's changes** are read daily, and their Scenes fetched 100 a request by GraphQL
  (`https://theporndb.net/graphql`, `findScene` under aliases; `ApiKey` header).
  As built (#224): a request that fails is asked again for half as many, down to one Scene, which is then left out and tried a day
  later. GraphQL gives a Scene's site without what it is under, so the list of sites is kept, compactly, as a directory (about 1 MB): a
  changed Scene's network and whether it is a creator's come from there, and a site not in it is asked for by itself, once. After a gap of more than 13 days, or of more changes than ThePornDB lists (10,000, about two days'), the sites and rounds are walked
  again, each list as far back as two weeks before the gap; an older Scene edited or deleted in the gap stays as it was.
- **Both:** a ThePornDB Scene that is surely a StashDB one (`strictTwin`) is not listed beside it.
  As built (#224): the index settles it from its rows (`src/index/twins.ts`), in the same write as either comes, goes or is marked, so no request is made and it does not matter which came
  first: the same day, title and Studio's name, a Performer's name in common, and one such StashDB Scene only. One Available or with a
  Local file is listed all the same, as the Merge settles those.
- **The pace** (one request each 3 s) is ThePornDB's as before: a Viewer first, then what keeps lists right, the walk last.
- **Everything held** goes in where it is written to Ether (`catalogue/write-scenes.ts`) and leaves where it is
  deleted, unless its source's walk holds it.

### A list

`sceneQuery` turns a request into a `KindBrowseQuery` as before. Then:

1. A query that asks only what the index knows is answered by it. One that asks for a Viewer's history, rating or
   Favourites as ids is, too, when the ids fit. One that asks what only Ether holds (Available, a Local file,
   a Group) is Ether's, as before: every Scene it could list is held.
2. What to import is added to the query for each source's rows; a Scene the Viewer touched, or with a Local file, is
   listed whatever it says, as now.
3. The page's Scenes not held are fetched by id, kept (`keepScene` is not asked again) and read back with the
   others through the Viewer's request. One a Rule hides, or its source no longer has, is passed over, and the page is
   filled from the next, so a page is short only at the list's end.
4. The pages of one scroll are cut from the same state of the index: what comes in meanwhile is shown the next
   time the list is opened. A Scene is never shown twice or passed over in a scroll.
5. The next page's Scenes are fetched ahead by Background work, once a page past the first is asked.
6. ThePornDB is asked live for a search or a page only while its walk is not finished, or when creator sites are kept
   "Only when looked up"; after the answer, by Background work, unless the index does not fill the page.
7. Until StashDB's walk has finished, lists are answered as before this feature.

A Viewer's request is due in 13 s (`viewerAnswerBy`). A source that does not answer in time leaves out the Scenes not
held: the page shows the held ones, and the next look asks again.

As built (#229, `src/stash/index-list.ts`; one place chooses, `indexed` in `stash/scene-finder.ts`):

- **Ether answers** Available, the Owner's files (Matched and Local Scenes), every Group, Trending, a list sorted by the
  Viewer's own history alone, and a history or names past Ether's 256 values. The index has no such bound, so the last two could
  move to it; a rating sort's rest already does.
- **Touched** is the Viewer's own plays, ratings and the like, and Ether's of the same Viewer. A Favourite's Scenes that What to
  import leaves out are not listed for it.
- **A search** read as a Tag or a look, and its words as typed, are one list in the sort asked. The Scene whose title is
  typed comes first when it is among the ten the index finds best: the index keeps no titles, so those ten are fetched.
- **The count** is the index's, taken on page 1. A Scene a Rule hides or StashDB no longer has is still in it.
- **A scroll** is one KV record a list: the state of the index, the question, and how many places were passed over before a
  page, noted only where that number changes. Two scrolls of a list are kept, and 64 lists. After 30 minutes without a page
  the scroll goes on in the index as it is then.
- **While StashDB does not answer,** a page goes on for held Scenes at most 1,000 places, and the next pages show the ones left
  out first. A page past the first that is still not full is "not found yet" in StashFlow, whose scroll ends for good at a short
  page; Kodi, which pages by the count, gets it short. A Studio's or Tag's list needs its name, which StashDB gives: with
  StashDB down just after a restart, that list fails as it did before.

As built (#230, both sources):

- **ThePornDB's Scenes of a page** are one GraphQL request (100 at most), sent beside StashDB's. The item kept is the one REST
  gives, but for the site's own picture (`backdrop`), which GraphQL does not give: the daily sync adds it when the Scene
  changes. They are kept without asking StashDB about each, as a listed one was not found to be StashDB's.
- **A source without a key,** or with its card off, has only its held Scenes listed. The others are back with the key.
- **What ThePornDB is asked** (`thePornDBBesideIndex` in `lookups/found-scenes.ts`): anything while its walk is not finished; after it,
  a search, a Performer, a Tag or a creator's Studio while creator sites are kept at all ("On" too: the walk leaves them out whatever
  the setting), and a search while JAV titles or movies are kept. A Studio the walk read whole is not asked for.
- **A first page the index fills** leaves that to Background work, the look whether ThePornDB has more of a StashDB
  Studio or Performer than StashDB included. **A page it does not fill** waits, within the Viewer's time. Page 1 is then cut
  anew. A later page shows what came since page 1 after the list's end, as no Scene shown may move; opened again, the list has them in order.
- **A looked-up Scene the walk has** is not kept for being looked up, so StashDB is not asked about it. It is kept when a page shows it.
- **A ThePornDB Scene Merged into StashDB's** is taken out of the index.
- **The Merge run goes by StashDB's answers alone, as before.** Its rule needs exactly one StashDB Scene of the paired Studio that
  day that Matches, by aliases too. The index has no aliases, and its hashes tell only that two titles are equal, so it can
  neither prove that nor rule it out; a Merge cannot be undone.
- **Left:** with StashDB's key removed, a ThePornDB Scene whose twin of StashDB's is in the index and not held is not listed: the
  index works twins out from all its rows.
- **A page's calls to Ether** run one after another, so they are few whatever the page: none of 40 held costs 2 browses, 1 write,
  1 request, about 14 reads and 3 writes of storage. For that a row says whether Ether holds its Scene (`held`,
  `catalogue/index-held.ts`; whoever puts a walk's rows carries it over), the Release and Local file stores are asked only of
  Scenes that may be in them, and a page's looked-up records are written together. A Scene said to be held that the Viewer is not
  shown is asked of Ether by itself, so a wrong mark loses none.
- **The next page** is fetched when Background work next looks, within a minute while it runs and within 15 when it does not. From then
  on it looks every 3 s until two minutes after the last page.

### Settings, set-up, Status

StashDB's Scope and its year go, with the walk that wrote the whole of StashDB to Ether. **StashDB's days to import** and
**ThePornDB's days to import** stay (30 as installed): what Ether holds ahead, for Vela and for preparing Scenes. The Rolling
window, Favourites' histories, creator sites, JAV, movies and What to import stay. Set-up no longer asks for a Scope. No
migration: only this unreleased feature line wrote those settings (`CONTRIBUTING.md`, "Compatibility").

## Out of scope

"More like this"; filtering every Performer by looks; a shared ready-made index; JAVStash; showing index Scenes in Vela.

## Measured (2026-12-26)

- **Speed, 1.1M made-up rows** on a throwaway Ether: pages 0.05 to 0.5 s, 0.7 s at worst; after a restart up to 1.5 s;
  198 MB; a build of 10 minutes; a day's changes 17 s; 400 MB of extra memory while building, which must come down.
  The prototype is `~/.ether-test/index-test/prototype-code/src` (its row holds names and titles; this one need not).
- **ThePornDB,** 129 requests: `/sites` has 108,406 (100 a page; 1,000 is a 422); of 5,500 sampled 60% are creators' by
  their platform (ManyVids, I Want Clips, FansDB, Yourvids); Dorcel has four `Dorcel: ` series and is none. Many of the
  other 43,000 are one amateur's page under a studio network, or a JAV label with no Scene on `/scenes`. `/scenes` gives 25 a page
  at most. GraphQL's `queryScenes` answers nothing and `searchScene` 25; `findScene` under 100 aliases gives 100 Scenes in
  2.1 s, 100 KB (25 in 1.3 s); its `studio.parent` was null for all 8 Scenes compared, each under a parent by `/scenes`. `/changes/scenes` had 9,850 for two days, and goes back two weeks at most.
- **StashDB:** `queryScenes` answers 1,000 Scenes and more a page, deep pages as fast (`docs/research/stashdb-api.md`).
- ThePornDB's studio Scenes: 2.7M (2.1 to 3.3M; ADR-0009).

### The index as built (2026-12-27)

A throwaway Ether v0.4.2-beta.10 on an M-series Mac, 1.1M made-up StashDB Scenes and 2.7M of ThePornDB, spread as recorded
searches have them; the times are of a request as the client sees it. 89,000 more were put as a walk does before the pages were timed.

| What | Limit | Measured |
|---|---|---|
| A page, 27 kinds of list, pages 1, 6 and 100 (486 asked) | 1 s, 95th percentile | 0.96 s; median 0.30 s; worst 2.05 s |
| The first after a restart, nothing of the files in memory | 2 s | median 1.5 s; 4 of the 27 kinds over 2 s, 2.9 s at worst; Ether starting the plugin is 0.57 s of each |
| Size | 750 MB | 733 MB (193 B a Scene), and up to 45 MB more for half an hour after a busy walk |
| Memory of one instance | 256 MiB | within it, as Ether allows no more; all of Ether grew by 285 MB with one instance timed |

- **What is slow** is text: a word that is a Tag's name finds a tenth of all Scenes (0.6 to 1.3 s, 2 s when new to the instance), as
  best first needs those with it in the title apart. Filters alone take 0.04 to 0.9 s, 1.1 s for page 100 under ThePornDB's What to import.
  A turn of a loop in Ether's engine is 0.7 µs and a read of a blob 0.2 ms, and a list is asked of some 70 parts.
- **A put** of 25 Scenes takes 0.21 s, of 1,000 5.9 s; a put writes what it holds and no more. **Upkeep** makes one part of eight of 1,000 in
  13 s, of 65,536 rows in 68 s, so it is for Background work only. Marks: 40 in 0.06 s, 300 in 0.4 s, 1,000 in 1.2 s.
- **A walk** of 25 Scenes each 3 s writes about 1.2 GB a day, parts made anew counted. With 62 small parts waiting, twice what upkeep leaves,
  the 95th percentile of a page was 1.06 s, the median 0.35 s.
- **Of ids:** the 40 on a page in 0.2 s, 300 in 0.8 s, 1,000 in 2.2 s, right after marks changed.
- **Counts** of 40 groups 0.45 s, of 300 2.2 s. **Every value** of `tags` with its count 30 s in 17 steps, `studio` (50,000) 16 s in 10,
  `network` 7 s in 5, `performerIds` (365,000) 54 s in 32: for Background work. Their names take about 10 MB.

## Tests

Through the plugin's own requests on `MemoryHost` with the fake sources, as elsewhere. The index's interface has a test of its
own against the reference browse, with random Scenes and queries. Speed, size and memory are measured on a throwaway Ether with
3.8M made-up rows, before lists are built on it: a page in 1 s (the 95th percentile; 2 s for the first after a restart), 750 MB,
256 MiB of memory. Past those, ThePornDB's part is cut to what fits.
