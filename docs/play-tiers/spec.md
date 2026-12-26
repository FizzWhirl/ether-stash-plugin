# Spec: Play tiers and deeper playback modules

Labels: `ready-for-agent`
Integration branch: `main`; each ticket its own branch (`pt/<NN>-<slug>`), landed with
`scripts/land-branch.sh` before the next starts.
Sources: [grilling notes](grilling-notes.md) (decisions 1–24, 2026-12-02, against abe4185).
Tickets: `.scratch/play-tiers/issues/`.

## Problem Statement

A Viewer presses Play and sometimes waits for a Usenet check before anything starts, even when a
good NZB is stored and would play at once. Sometimes the wait never ends: a Pack file waiting for
its own check, in a Scene with no cached torrent, sends every Play back to `pending` while Ether
cannot make the check. The plugin checks Releases before Play that Ether would try and move past
by itself, and it planned to queue checks for every unchecked NZB that the daily allowance of 20
could never cover.

The code that decides all this is spread out. Whether a Release starts is answered by seven rules
in six files. One date on the whole record (`verifiedAt`) stands for a fact about each NZB, so every
new way of adding an NZB has to remember an override. The put-aside list is a string format that a
dozen callers build by hand. A check's verdict is applied in four places that differ in small ways.
Each write to the Release store rebuilds the record and drops what it forgets to list. Making a
Scene Available goes through one module and taking it away through two others. Each Pack fix of
the last month had to be repeated across several of these.

## Solution

**Play hands Ether every Release at once, in three tiers**, and Ether moves down the list itself
when one fails to open:

1. cached torrents, good NZBs, and NZBs a finished pass couldn't reach;
2. NZBs never checked;
3. torrents no debrid service holds (Ether may queue one for download).

Play waits only when the Scene has nothing stored and must be searched, and then only for the
search. The menu offers the same Releases in the same order. Usenet checks are spent on deciding
that a Scene is Available (a Play's own job, cheap; the Pack check queue for Scenes not yet
Available, within the day's allowance) and on the running-time probe.

Underneath, the playback modules are rebuilt so each rule has one home: each Release carries its
own state and one readiness function answers every "does it start / is it offered / is it
Available" question; PutAside owns the put-aside table; `applyVerdict` owns what a check's verdict
does; Availability's `settle` owns whether a Scene is Available; the Release store's `searched`
and `update` own what a write keeps; `packs.ts` is split along the modules it holds.

## User Stories

1. As a Viewer, I want Play to start with what can start now, so that I never wait for a check
   while a cached torrent or a good NZB is stored.
2. As a Viewer, I want a Release that fails to open replaced by the next one without my doing
   anything, so that something plays.
3. As a Viewer, I want the Releases most likely to play tried first, so that Play usually works
   first time.
4. As a Viewer, I want a Scene whose only Release could not be checked to be tried anyway, so that
   Play never hangs on "preparing".
5. As a Viewer, I want the menu to offer every version still worth trying, checked ones first, so
   that I can pick another when one fails.
6. As a Viewer, I want a Scene shown as Available to play, so that the default view lists what
   plays.
7. As a Viewer, I want a Scene with only unchecked or uncached Releases still to gain new Releases
   from the feed, Hint lookups and preparation ahead, so that it can become Available.
8. As a Viewer, I want a Play of a Scene with nothing stored to start as soon as its search is
   done, so that the first Play is quick.
9. As a Viewer, I want a Release found broken not offered again for a while, so that I am not
   handed it twice.
10. As a Viewer, I want a Hint provider's Releases kept when a Play rewrites the Scene's record, so
    that a later search can still rank them.
11. As an Owner, I want the day's Usenet checks spent only where they make a Scene Available, so
    that the allowance goes furthest.
12. As an Owner, I want a Scene Available from a Local file to stay Available whatever its Releases
    do, as today (ADR 0005).
13. As an Owner, I want StashFlow to gain Ether's mid-stream switch once Ether offers it to
    adapters, so that a Release dying part-way through is rescued as in Ether's own apps.

## Implementation Decisions

- **Release state** (ticket 02). A Release carries its own state: an NZB is *never checked*,
  *good* (with when) or *couldn't be checked* (with when); a torrent is *cached* or *not held*;
  a torrent known only by Ether's descriptor is a torrent like any other. One readiness function
  over that state answers: makes the Scene Available (tier 1); offered in the menu (not put aside);
  hand-over order (tiers); checked within a pass (good older than 5 minutes, or couldn't be
  checked: `needsCheck`); queued for a background check (never checked, Scene not Available); no
  search needed (tier 1). The record-wide `verifiedAt`, `awaitsCheck` (`PackFileRef.w`),
  `PackCheck.v` and `asBefore` are deleted. The `finish` of a pass writes *couldn't be checked* on
  each kept NZB it could not reach, unless Ether could not check at all (the day's checks spent, a
  background call): then each keeps its state, and the Scene is not Available (decision 33). A `PackFileRef` stores the state in a short field so Pack
  Releases stay short (plan §5 storage table). `toSource` strips the state from what Ether gets.
  Live's records are read as they are (D15); no conversion.
- **Tiers at Play** (ticket 03). A whole-Scene Play, a retry after Ether names failed Releases, and
  a part request hand over tiers 1, 2, 3 in that order, each Release's `tier` set so Ether's ranked
  window reorders only within a tier. `pending` only when no Release is stored and a search must
  run, or the prepare job is running for a Scene with none. `needsVerify` and `readyTorrent` go.
  *As built (ticket 03):* Ether's routing treats a tier's sources as one quality (it zeroes their
  score, `RoutePlayableTier`), so one `tier` per Play tier would drop the owner's quality order
  and the away cap inside it. A source's `tier` is Play's tier × 100 plus a step at each change of
  score or resolution inside it (`inTiers`): Ether reorders only Releases alike, never across Play's
  tiers. The away cap orders inside each tier. A Scene whose only Releases are torrents nobody holds
  is handed them however long ago it was searched, with `pending` beside them (#853, decision 25):
  Ether tries them and starts the prepare job, which searches afresh, only if every one failed as
  not cached under "Cached torrents only"; with it off Ether downloads one. A torrent nobody holds that
  fails at open (Ether names it, or asks again within its 15 minutes) is not put aside (decision
  32): it failed for not being held, and the search Ether starts may keep it again. The
  prepare job's check of a stored record without a search (`onlyVerify`) went with `needsVerify`:
  no Play pends on it now.
- **Menu** (ticket 04). `storedReleases` and `sceneStreams` list every Release not put aside, in
  the tiers. A pick (`request.source`) of any stored Release is handed alone, as today; Ether's
  `fallback` re-opens the rest if it fails at open. `chosenVersion` likewise.
- **A Play that searches** (ticket 05). The prepare job writes the search's Releases (debrid answers
  in) through `searched` as soon as they are in; the waiting `resolve` hands them over in tiers; the
  same job then checks the top NZBs (`usenet_check`, foreground) and writes each verdict as it lands.
  *As built (ticket 05):* `handOver` writes a provisional record with `put` (ticket 14 makes it
  `searched`) once the search is whole and, when it found nothing that plays now, the packs have
  had their turn: Packs are part of the search, so a Play is not handed only the torrents nobody
  holds while a Pack may hold a cached file. It writes again after each round of checks, with
  what the round put aside in `excluded`. While nothing is known good, a round checks the best
  NZB alone, so the first verdict lands after one check's time.
- **Pack check queue** (ticket 06). `pack-fav/checks` takes only a Pack file of a Scene not
  Available; an extra version of an Available Scene is not queued; a Scene that leaves Available
  queues its unchecked Pack files (today's re-sorting at pick time). An entry whose check could not
  be made leaves the queue with its file *couldn't be checked*.
  *As built (ticket 06):* an extra version's entry is kept in `pack-fav/checks` but held (`x: 1`):
  never checked and not counted as waiting. The re-sort at pick time only ever read the Scenes of
  entries due, so a held entry's Scene is read again at least once a UTC day (`PackCheck.a`; the
  job starts for that read when nothing else is due), and one no longer Available is checked in
  its turn. "Could not be made" is a check that failed three times (its indexer did not answer;
  it waited for the next UTC day before): the file is *couldn't be checked*, so the Scene is
  written Available (tier 1, as `startsAtOnce` reads it) and queued for Recheck. Ether's day spent
  (`unavailable`) still waits for the next day.
- **Descriptor-only torrents** (ticket 07): kept by `finish` and the Match alike, handed in tier 3.
  *As built (ticket 07):* `waitsForDownload` takes any torrent nobody holds that is not refused, so
  the prepare job's search and `finish` keep one (up to `MAX_DOWNLOADABLE` with the rest) and
  `handTier` hands it in tier 3, with `pending` beside it when it is all (decision 25). Ether can
  download one: it fetches the torrent through the plugin to open it (`resolveTorrent`,
  `kindresolver.go:4312`, from `openPreparedRelease`, :4403) and counts it a torrent in #708's
  queue and #853's fallback (`isTorrentReleaseSource`, :3271). `downloadRefused` is never known
  for one (only a `debrid_check` answer carries "Cached torrents only"), so it is kept under that
  setting too and Ether's open fails as not cached. *As built (decision 26):* the recent-release
  feed's `keep` keeps one likewise, for tier 3; it never makes the Scene Available.
- **Skips** (ticket 08): `feed.ts:291`, `feed.ts:236` and `prewarm.ts:127` skip only a Scene with a
  tier-1 Release.
  *As built (ticket 08):* the three read `startsAtOnce` (tier 1), and so does the prewarm job's own
  "already has Releases" skip when a Scene's turn comes (`prewarm.ts`, it skipped any Release):
  without it a Scene queued from Trending would be skipped at its turn. Left as they were, reading
  the same question: `asked.ts` (a Scene a Viewer opens is searched ahead only with no Releases),
  the prewarm job's "searched lately" (`checkedAt`, which the feed sets when it stores an NZB),
  `searchDone` (a wave finding any Release that plays now ends the search) and the prepare job's
  pack search (skipped when the search found one that plays now, a never-checked NZB too).
  *As built (decision 27):* `asked.ts` (`wouldAsk`) leaves a Scene a Viewer opens for the search
  when it has no tier-1 Release, unless it was searched within the hour (`checkedAt`,
  `NOTHING_FOUND_TTL_MS`, as before), so each open does not search again; `searchDone` ends the
  search only on a tier-1 Release, and the prepare job looks inside Packs unless the search found
  one. A search that finds only never-checked NZBs now makes every wave and has the Packs' turn
  before Play is handed anything. The feed's `checkedAt` stamp is not yet removed: Recheck's
  `dueAt`, the Release store's `trim` order (`lastUsed`) and resolve's revisit (`lastAsked`) read
  it as well, and lose it with it (a question for the Owner).
  *As built (decision 29):* the record's stamp is split. `checkedAt` stays "its Releases were last
  refreshed" (the feed and a Pack Match set it; Recheck's `dueAt`, `trim`, resolve's revisit and
  nothing-found answer and the prepare job's 60 s gate read it); `searchedAt` is set only by the
  prepare job (its search, a Play's or Prepared ahead's, its failed search, and its look inside
  Packs read before), and the two "searched lately" checks (`wouldAsk`, the prewarm job's skip)
  read it. Where a record is emptied to be searched again (`checkedAt` 0) `searchedAt` goes too.
  A record with no `searchedAt` (live's, D15) reads as never searched.
  *As built (decision 28):* the prepare job's search calls `handOver` after each wave once what
  the waves found holds a Release that plays now (a never-checked NZB) and none that starts at
  once (that one goes straight on to the checks, which hand over): Play is handed it in the tiers
  while the job makes the later waves and the Packs' step, and each later hand-over writes what
  they add (a cached copy in tier 1, the Scene Available). What the waves found so far is read as
  the whole search's is (`withoutOtherScenes`, the day's Scenes from StashDB, the Hint provider's
  torrents). Torrents nobody holds alone are still not handed over before the Packs (ticket 05).
- **PutAside** (ticket 09). Owned by the record, replacing `excluded: string[]` and
  `CheckState.putAside`. `has(release, now)`, `add(release, reason, now)`, `merge(other)`; reasons
  `incomplete`, `failedToPlay`, `failedNotHeld`, `wrongLength`, `noFileLeft`; the table in grilling
  notes decision 7 decides scope and duration (`BAD_VERDICT_KEPT_MS`, 30 min); keys keep hashing NZB
  links without the indexer key; at most `MAX_PUT_ASIDE` (20), lapsed ones dropped first. `keptKey`,
  `fileKeyOf`, `putAsideUntil`, `putAsideAt`, `putAsideNow`, `incompleteKey`, `failedPutAside`,
  `putAsideForFailed` and `withoutLapsed` become internal. Its stored form may change (D15).
  *As built (ticket 09):* `src/playback/put-aside.ts`. The record holds `putAside?: PutAside`
  (immutable: `add` and `merge` answer a new one). Beside `has`, `add` and `merge`: `PutAside.of`
  (read a stored list), `stored()` (the record's form, its newest 20), `at(now)` (an `Aside`, what
  is put aside at one moment, which the search, the Pack steps and `checkRound` take in place of
  a key set), `current(now)` (less those lapsed, as today's writes after a Play or a check),
  `size`, `count(...reasons)` (the job's last line), `sameAs` (`handOver`'s "changed nothing")
  and `toJSON` (a check's form, with why). The bucket keeps the same `excluded` list of strings,
  so live's records read as they are; a check's state (`CheckState.putAside`, in `pack-runs/`) is
  now a list with reasons, and a run caught mid-check by the install starts over. `add` drops
  those lapsed first when past 20; `merge` does not cap (a record is stored with its newest 20, as
  before). `afterWrongLength` answers the reason (`wrongLength`, or `noFileLeft` for a Pack with no
  file left) instead of a key; Ether's failed releases come as Releases (`failedReleases`, stubs
  for those the Scene holds none of). `keptKey` and `keptKeyOf` stay in `search.ts`: they are a
  Release's stored identity for the Pack store, the Pack index and the Favourites' passes too;
  `sameFile` (search.ts) replaces comparing `fileKeyOf`s.
- **Feed's incomplete verdict** (ticket 10): `PutAside.add(release, "incomplete")`, as every other
  caller.
  *As built (ticket 10):* the feed writes the Scene's record with the NZB put aside (a Scene with
  no record gets one with no Releases, as the wrong length already did). A Pack's file never
  reaches the feed's check: its candidates have no file chosen, and a Pack's next file follows
  only a file (`afterWrongLength`); the 30-minute rule for one is PutAside's own (its table test).
- **applyVerdict** (ticket 11). `applyVerdict(record, release, result, {facts, sceneId, now}) →
  {record, next}` owns good, incomplete, wrong length and the Pack's next file (today's
  `afterWrongLength`, `withoutWrongLength`, `nextPackFile`, the bar on files another Scene holds).
  Callers keep their budgets: `checkRound` (rounds, `CheckLedger`), the feed and `checkLength`
  (`MAX_PACK_FILES_TRIED`, 3), the Pack check queue (the day's allowance). The feed passes no probe
  facts (no Scene Matched at check time, as today). The prepare job writes each verdict to the
  stored record as it lands (decision 19).
  *As built (ticket 11, refactor):* `src/playback/verdict.ts`, `applyVerdict(host, record, release,
  result, {facts, sceneId, now})`: `host` reads the Pack's remembered list and its Match's owners
  (the refactor commit had an `aside`, the stored record's put-asides beside the job's own; gone
  with decision 19, the job's list now carrying the record's).
  A verdict changes the record's own copy of `release` (the same file): good, *good* from now with
  the probe's facts on the file probed; incomplete, put aside and dropped; wrong length, put aside
  with the Pack's next Matching file in its place (`WRONG_LENGTH` for `checkLength`'s torrents);
  `limited`, `unavailable` and `failed` change nothing. Ether's verdict being the whole NZB's stays
  `checkRound`'s: it applies it to each Release of that NZB, and still asks one check per NZB,
  probing a file outside an archive set (`uniqueNzbs`). The feed does pass the Scene's facts, as
  it did (its checks follow the Match, and probe); its NZBs carry no file, so they have no next
  file. The Pack check queue applies a good verdict only once the probe read the Scene's length,
  and keeps its own "couldn't be checked" after three failures.
  *As built (ticket 11, decision 19):* each round of `checkRound` writes its verdicts to the
  Scene's stored record first (`write`, the prepare job's `writeVerdicts`: the latest record re-read,
  what lapsed dropped, Available once a Release starts at once), then to the job's own list (the
  Releases still to check, a Pack's next file in its place). The run (`CheckState`) keeps no
  put-aside list, only how many it put aside by why (`leftOut`, the job's last line); `handOver`
  and `finish` read what is put aside from the record and merge nothing. A run from before
  (no `leftOut`) starts over. This reaches a record the job did not write, which `handOver` leaves
  alone: Prepared ahead's job for a Scene holding the feed's never-checked NZB now lifts it into
  tier 1 (or puts it aside) as its check lands, where before it waited for the job's end; a Play's
  own job already wrote each round through `handOver`. A Release found incomplete or the wrong length that the
  stored record does not hold (`handOver` wrote nothing: a record that plays was there) is put
  aside in it all the same, by PutAside's table, with nothing added to its Releases. `PutAside` loses what only the run used
  (`count`, `toJSON`, reasons).
- **Availability** (ticket 12). `settle(sceneId, cause)` replaces `markAvailable` and the two hand
  un-markings; causes `search`, `play`, `feed`, `packMatch`, `check`, `lengthProbe`, `recheck`. It
  reads the record through readiness and the Scene's Local files, writes Available yes or no, and
  on a change to yes adds the Scene to `recheck/packs` for `packMatch`, else to `prepared/recent`.
  *As built:* `settle(host, sceneId, cause, scene)` in `availability.ts`; `scene` is Ether's item
  (a request's: written only when its `availability` differs) or a StashDB Scene with what Ether
  is taken to hold (`shown`; a job cannot read Ether's items), null, deleted or filtered out left
  alone. Causes `search`, `check` (the prepare job's verdicts), `play`, `hint`, `feed`,
  `lengthProbe`, `packMatch` (a Match and its withdrawal), `packCheck` (a Pack file's Usenet
  check, also to `recheck/packs`, as before), `recheck`. Callers keep their guards (when to
  settle); `settle` decides the value. The catalogue import and the Local library
  still build whole items with the field by the same rule. The Pack recheck queue moved into
  `prepared.ts` beside "Newly prepared".
  *As built (decision 30):* every path that can change whether a Scene starts settles after its
  write. The recent-release feed calls `settle` (`feed`) instead of writing yes, so a new Release
  ranked out of the record by five that score higher leaves the Scene as it was (and is not counted
  ready); resolve settles (`play`) after a revisit's debrid answer and after a retry that leaves
  Releases; `checkLength` settles whenever it put a torrent aside (its `playsNow` guard went: a
  Scene left with only never-checked NZBs is no longer Available). Recheck cannot list the Scenes
  Ether marks Available (a job reads Ether's items only by `kinds.items`, the whole catalogue): its
  weekly scan takes, besides records that start at once, those it rechecked before (`recheckedAt`,
  stamped only on Scenes that started then) that no longer do, settles them, and drops their
  `recheckedAt` so each is settled once. A Scene marked Available that Recheck never saw start and
  whose record no longer exists (dropped by `trim`) is not reached.
  *As built (#161):* Recheck settles with Ether's own item, read by id (`heldSceneItem`), not one
  built from StashDB, so ThePornDB's Scenes are settled alike and no Catalogue source is asked.
  *Known gap, left as it is (Owner, 2026-12-03):* the prepare job settles with the item its Play's
  request brought, which can be stale by the job's end. If another job changed the Scene meanwhile,
  `settle` may skip a write it should make (Recheck or the next Play corrects it), and a write puts
  back the request's fields over a catalogue sync that ran during the job (until StashDB changes
  the Scene again). Both need two jobs on one Scene within a job's run (6–80 s on live); a fix
  would build the item from StashDB at the job's end, a call a Play.
- **Hints kept** (ticket 13): resolve's three rebuilds keep `hintReleases`. *As built:* the
  rebuild after a held hinted torrent is handed over (`fromHint`) also keeps that answer's
  torrents nobody holds, first, with the record's earlier ones after (the same Release once): they
  were dropped there before, though a search should rank them when the held one fails.
- **Release store** (ticket 14). `searched(id, outcome)` and `update(id, fn)` replace `put`; the
  store's bucket internals (256 buckets, short Pack refs, trimming) are unchanged.
  *As built:* both work on the latest record, read in the same pass as its key is written.
  `searched(id, outcome | (latest) => outcome | null)` replaces the search's part (Releases,
  `checkedAt`, `searchedAt`, `failed`, `miss`, `provisional`, `servedAt`; `recheckedAt`,
  `lengthChecked` and `cacheCheckedAt` go with the old Releases) and keeps what is put aside, the
  hint names, `hintedAt` and `hintReleases` unless the outcome gives them; `hintsRanked` uses up
  `hintReleases`. Its callers: the prepare job's failed search, `handOver` and `finish`; resolve's
  all-failed and 15-minute rebuilds and the hint that plays (which keeps `checkedAt` and
  `searchedAt`: no search ran). `update(id, fn)` (an empty record for a Scene with none; null writes
  nothing) and `updateMany` (Recheck's stamps, each key once) carry every other write; a verdict
  is applied inside `update`, to the latest record. The prepare job uses `hintReleases` up only
  when a search ranked them: its failed search, a Pack read before with no search and a hand-over
  after a wave while the search goes on (decision 28) keep them (decision 31). Diagnostics', Status's and Favourites' packs'
  storage tests seed Releases through `searched` and `update` (short Pack Releases to Packs kept
  by `PackStore.put`), the Pack index through `PackIndex.put`, and the checks waiting through
  `queuePackChecks`, spent for the day by a `checkNextPackFile` Ether refuses. Raw keys stay where
  no store call writes them: the old kv Pack cache, a run Diagnostics only lists by its prefix,
  and the stores outside play-tiers (the catalogue's state, words learned, the tie-breaker's
  answers).
- **`packs.ts` split** (ticket 15): pack-rule, pack-store, pack-leads, the prepare job's own state
  into prepare, the call clock beside its main caller; no behaviour change.
  *As built:* `pack-rule.ts`, `pack-store.ts`, `pack-leads.ts` (the prepare job's look inside
  Packs, with `PackLead`, `withFile`, `filesLeft`, `listFiles`), `CheckState`/`PackRun`/
  `PackRunStore` in `prepare.ts`; the call clock in `call-clock.ts` beside `prepare.ts`, a file of
  its own because `pack-leads.ts` and `usenet.ts` take it and `prepare.ts` imports both.
  `MAX_PACK_FILES_TRIED` went to `verdict.ts`. A test writes a stored run this build cannot read
  (`usenet-length.test.ts`): no store call writes one.
- **Per-file Usenet checks** (ticket 16; grilling notes decisions 34–40, Ether v0.3.29). A Pack's
  file is checked alone (`fileIndex`, plus `file` outside an archive set) and its verdict is that
  file's; `checkRound` asks one check per file. PutAside's table changes for a Pack's NZB file:

  | Reason | Outside an archive set | Inside an archive set | A one-file Release |
  |---|---|---|---|
  | `incomplete` | that file, for good | that file, 30 min | whole Release, for good |
  | `failedToPlay` (NZB) | that file, for good | that file, 30 min | for good |

  A failed NZB the Scene holds one file of puts that file aside by the table; several files, when
  Ether's id carries `:file:`, each for 30 min. `failedNotHeld`, torrents, `wrongLength` and
  `noFileLeft` are unchanged; a file inside an archive set still gets no background check. Entries
  already put aside for 30 min lapse as they are (D15).
  *As built (ticket 16):* `checkKey`/`uniqueChecks` in `usenet.ts`; a new PutAside reason,
  `mayHaveFailed`: a Usenet Pack's file for 30 min, anything else as `failedToPlay`. `putAsideFailed`
  counts Ether's ids per NZB: a Scene holding more files of it than Ether named, or with another file
  of it put aside since the hand-over (a wrong length replaced in place), puts each aside as
  `mayHaveFailed`; otherwise each by the table (Ether names each failed file by an id of its own).
  Ether asking again within 15 minutes with no id puts what it was handed aside as `mayHaveFailed`
  too (Owner, 2026-12-04, from the review). A Release of the whole NZB and an archive member of it
  are two checks now, not one; a check that fails skips only what it was asking about.
- **Documents** (ticket 01): ADR 0007 (the Play policy), ADRs 0003 and 0006 corrected, "Put aside"
  in `CONTEXT.md`. Each behaviour ticket changes the README's and `docs/plan.md`'s account of Play
  in the same commit (`CODING_STANDARDS.md`), and amends the pack-favourites-match spec where it
  says otherwise ("Play checks it if picked", `awaitsCheck`, `verifiedAt` cleared).

## Testing Decisions

- Every test goes through the plugin seam (`resolve`, `prepare`, `packFavouritesStep`, the Stash
  adapter's GraphQL and stream routes) on MemoryHost, asserting what a Viewer or the Owner sees:
  what Ether is handed and in what order, what the menu lists, whether the Scene is Available,
  which queue it joins.
- New modules get their own table tests: readiness (every state × every question), PutAside (each
  reason × Pack file / one-file Release, lapsing at 30 minutes, the cap, no indexer key stored),
  applyVerdict (each verdict × records with and without a next file, a file another Scene holds).
- Tests stop seeding raw put-aside keys (`putAsideUntil(fileKeyOf(…))`), raw bucket JSON, raw
  `pack-fav/checks` and `pack-runs/<id>` records, and verdict casts (`as { usenetOk }`): they seed
  through the stores' own calls.
- A refactor ticket's existing tests pass unchanged in what they assert; only how they seed may
  change. A behaviour ticket's test is shown red without the change (`scripts/red-on.sh`).
- The two behaviour changes of ticket 02 each have a test named for them.

## Out of Scope

- Checking every unchecked NZB in the background (rejected, decision 11).
- Changing what makes a Match, or the in-Pack rule.
- Serving StashFlow through Ether's HLS session: it waits on the upstream request
  (ether#1069), then a spec of its own, measured on live.
- Renaming `prewarm` in names and stored keys (`CODING_STANDARDS.md` leaves it until that code is
  reshaped; these tickets touch it only in small ways).
- A MatchCommit for pack-favourites (decision 21).

## Further Notes

- On install of ticket 02, live's 19 Scenes Available only through NZBs with no verdict leave
  Available until a Play's job checks them (counted 2026-12-02).
- Ether does not article-check a plugin's NZBs at Play, and StashFlow gets no mid-stream switch:
  tier 2 is a risk on StashFlow alone among the players. The upstream request is the fix.
- Ether's saved winner (15 min) is reopened even if its NZB has `playbackFailed` (read in source,
  untested). If live shows a Viewer handed a failed NZB again within 15 minutes, that is a further
  upstream question.
- `missingFiles` (Ether v0.3.29) is not used (decision 40). If live shows one-file Releases put
  aside for missing articles in a sample or extra rather than the video, list the NZB and check
  the video by its index before putting the Release aside.
