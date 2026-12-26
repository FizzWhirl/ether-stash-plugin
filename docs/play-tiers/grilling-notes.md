# Play tiers and deeper playback modules — grilling notes

Started 2026-12-02, from an architecture review of `src/playback/` (main at abe4185).

## Goal

A Scene plays as quickly as it can, ideally first time, and when a Release fails, Ether moves to
the next. The plugin hands Ether everything at once in a sensible order and spends Usenet checks
only on deciding that a Scene is Available. The playback modules are rebuilt so each rule lives in
one place: what a Release's state is, what is put aside, what a check's verdict does, when a Scene
is Available, and what a write to the Release store keeps.

## Where it stands (2026-12-02, abe4185)

- **Seven rules answer "does this Release start now?"** in six files: `playsNow` (search.ts),
  `startsNow` (store.ts), `needsVerify` (usenet.ts), `readyTorrent`/`startingOrder` (resolve.ts),
  `handOver`'s `known` (prepare.ts), `checkRound`'s `nothingYet` (usenet.ts), `storedReleases`
  (stash/scenes.ts). The verdict fields sit outside `Candidate` (10 casts in src, 21 in tests).
- **`verifiedAt` is one date on the whole record** ("the prepare job finished a check pass",
  plan §5) that is read as a fact about each NZB: an NZB with no verdict in a record that has it
  "goes to Play". An NZB added after the pass inherits it, so `awaitsCheck` (`PackFileRef.w`)
  overrides it, and the Favourites' packs Match clears `verifiedAt` and gives it back
  (`PackCheck.v`, `asBefore`).
- **The put-aside list is a string format** (`excluded`: `keptKey`, `fileKeyOf`, `…@<until>`) that
  about 12 callers build and read; commit f58f3a9 touched 9 files to make one reading rule hold. The
  prepare job keeps a second list (`CheckState.putAside`) merged by hand.
- **A check's verdict is applied four times** (`checkRound`, the feed's `keep`, `checkNextPackFile`,
  `checkLength`), each building `afterWrongLength`'s inputs its own way.
- **`ReleaseStore.put` takes the whole record**; six writes rebuild it by listing fields (prepare's
  search-threw, `handOver`, `finish`; resolve's all-failed, 15-minute rule, hint ready) and drop
  what they don't list.
- **Making a Scene Available** goes through `markAvailable` in prepare (five importers); taking it
  away is done by hand in pack-matching and recheck, each with its own Local-file guard.
- **`packs.ts`** is 1,250 lines holding six concerns.
- On live (read-only, 2026-12-02): 1,071 Release records start now; 19 of them only through NZBs
  with no verdict in a record with `verifiedAt` (89 such NZBs, none a Pack file). Scene
  `01a217a9-de5c-7fe0-a149-177e0994531a` is marked Available but nothing in its record starts.
  The Pack check queue (`pack-fav/checks`) is empty and no Pack file is Matched yet.

## Verified Ether facts (v0.3.28, `9e06f652a`, read in source 2026-12-02; not tested live)

Recorded in the `ether-plugins` skill (sources.md "The Play path end to end",
frontend-adapters.md, runtime.md).

- Ether moves down a plugin's list itself when a Release fails at open, for torrents and NZBs
  alike (`kindstream.OpenSources`, `kindstream.go:526`): two opens in flight, a 2 s grace, 30 s a
  Release. A debrid error, an uncached torrent, a wrong running time and missing head articles all
  fail at open.
- Opening a torrent is the debrid cache check (`Acquire`, ~0.3–1 s); Ether remembers "cached" 12 h,
  "not cached" 30 min.
- **Ether never article-checks a plugin's NZBs at Play**: `openPreparedRelease`
  (`kindresolver.go:4388`) only fetches and opens (head and archive headers). An NZB missing middle
  parts opens, plays, and dies part-way through. Its own movie NZBs are sampled first.
- **Mid-stream fail-over:** every surface but a frontend adapter plays a plugin kind through the
  playback session (Vela, Silo, Plex, Jellyfin/Emby, Infuse, Stremio, Xtream, DLNA, WebDAV). HLS
  output switches at the playhead with no break; a direct-play byte range switches too but the
  player must restart (409 "source changed"). **A frontend adapter's stream (StashFlow) has none**:
  it is a plain byte server (`frontendadapter/media.go:215`).
- StashFlow's "Direct" and the plugin's "HLS" entries both read the raw file by range today: the
  `.m3u8` links redirect to the file.
- A pending resolve's job is foreground: its `usenet_check` spends only the 20 a minute. Owner and
  scheduled jobs are background calls and spend the daily allowance (~20 uncached a UTC day, #735)
  (`action_jobs.go:569-571`).

## Verified Ether facts, v0.3.29 (`b6a22ac22`, read in source 2026-12-04; live runs it since that day)

Recorded in the `ether-plugins` skill (sources.md, the `usenet_check` entries).

- **`usenet_check` and playback failures are per selected file** (`a1c140adf`, #1025). A candidate
  with `fileIndex` (the NZB document index, as `release_files` counts) and/or `file` (the posted
  file's name, by basename) is checked alone (`CheckFileArticles`); a RAR or split volume checks its
  whole volume set, missing volumes included. The verdict is cached per file; a good whole-NZB
  verdict also answers a file, a bad one does not. With neither field the check is the whole NZB's,
  as before.
- A playback failure is recorded against the played file, and a bad answer lists the files with
  missing articles (`missingFiles: [{index, path, missing}]`).
- Ether's failed-release id still names the file only as `:file:<sha256 of its ReleaseTarget JSON>`
  (`assignKindReleaseID`), an encoding internal to Ether.
- **Checked on the throwaway harvest Ether, 2026-12-04** (v0.3.29, `scripts/research/file-check-job.ts`,
  a 10 GB NZB Pack from NZBGeek): file 0 answered on its own (22 articles sampled, 5.2 s, not
  cached), file 0 again `cached: true` (1 ms), file 1 on its own (23 articles, 12.2 s, not cached),
  then the whole NZB a verdict of its own (32 articles, 5.0 s). On another Pack checked whole
  first, every file check after it (index 999 too) was answered from that good verdict, `cached:
  true`, for its 15 minutes.
- **A check naming a file Ether cannot find fails as "not available yet"** (index 999, or a name no
  posted file has: `ErrWrongContent` wraps `ErrNotAvailable`), the same text as Ether not able to
  check at all, which the plugin reads as "stop checking for this job" (`CANNOT_CHECK`). The
  plugin's names come from Ether's own listing (`release_files` lists `StableName`, which the check
  accepts), and Play names the file the same way (index and name; an archive member by its
  volume's index), so the check's verdict and Play's playback failure share one key.

## Decisions

1. **Refactors change no behaviour.** Where one turns up two places applying a rule differently,
   each difference is its own question and its own commit, never folded into the refactor.
2. **Order:** readiness → PutAside → applyVerdict → Availability → Release store → split
   `packs.ts`; one branch each, each landed with `scripts/land-branch.sh` before the next starts.
3. *Superseded by 12.* (The menu hides an NZB waiting for its own check until it passes.)
4. *Superseded by 12.* (A pick of such a file plays as a whole-Scene Play.)
5. **Resolve keeps `hintReleases`** in its three record rebuilds (all failed, the 15-minute rule, a
   hint that plays), until a search ranks them. Its own commit, landed before the Release store
   branch. (The prepare job's drop is deliberate: a search ranks them.)
6. **Each Release carries its own state**; the record-wide `verifiedAt` and `awaitsCheck` are
   deleted, and so is the Match's clearing and giving back. An NZB is *never checked*, *good* (with
   when) or *couldn't be checked* (a finished pass could not reach it, with when); a torrent is
   *cached* or *not held*. Live's records are taken as they are (D15): the 19 Scenes above leave
   Available until checked.
7. **PutAside: callers give the Release and the reason**; PutAside holds today's table (below),
   the indexer-key hashing, lapsing and the cap of 20. Interface: `has(release, now)`,
   `add(release, reason, now)`, `merge(other)`.

   | Reason | A Pack's file | A one-file Release |
   |---|---|---|
   | Usenet found it incomplete | that file, 30 min | whole Release, for good |
   | Ether failed to play it | NZB: that file, 30 min · torrent: whole, for good | for good |
   | Ether failed an NZB the Scene holds no Release of | — | whole NZB, 30 min |
   | Wrong running time | that file, for good | whole Release, for good |
   | No Matching file left in the Pack | whole Pack for this Scene, for good | — |
8. **The Release store's writes:** `searched(id, outcome)` for the six rebuilding writes (it
   replaces the search's part: Releases, checked when, misses, `recheckedAt`, `lengthChecked`; uses
   up `hintReleases` only when a search ranked them; keeps hint names, `hintedAt` and PutAside),
   and `update(id, fn)` for every other write (keeps what it doesn't change, re-reads the latest).
   No whole-record `put`.
9. **Two behaviour changes ride with the readiness branch**, because the new model cannot express
   today's: an NZB the feed adds after a pass is *never checked* (it no longer counts as starting);
   a Pack file a finished pass couldn't reach is *couldn't be checked* and is handed to Ether,
   ending a `pending` loop when a check can't be made. Each has its own test and spec line.
10. *Folded into 11.* (A retry after a failure, and a part request, follow the tiers.)
11. **Play hands Ether everything at once, in tiers, and never waits for a check:**
    tier 1 cached torrents, good NZBs and NZBs a pass couldn't reach; tier 2 never-checked NZBs;
    tier 3 torrents no debrid service holds (Ether may queue a download). `pending` only when the
    Scene has no Releases and must be searched. Usenet checks are spent only on deciding a Scene is
    Available, and on the running-time probe. No background queue for every unchecked NZB. A retry
    after a failure and a part request use the same tiers. Its own commit after readiness.
12. **The menu offers every Release not put aside, in the tiers**; a pick plays alone with
    `fallback: true` (Ether opens the rest if it fails at open). Replaces 3 and 4.
13. **The Pack check queue holds only Pack files whose check could make a Scene Available.** An
    extra version of an Available Scene sits unchecked in tier 2; a file whose check couldn't be
    made leaves as *couldn't be checked*; a Scene that stops being Available queues its unchecked
    versions again.
14. **Upstream request:** a frontend adapter's media reply may ask for Ether's HLS playback session,
    so StashFlow gets the mid-stream switch the other players have. The plugin would aim to serve
    both StashFlow's Direct (its default) and its HLS entries through it; whether Direct does is
    decided once start time and StashFlow's player can be measured on live. Neutral wording; the
    Owner says yes before it is filed.
15. **A torrent known only by Ether's descriptor that no debrid service holds is kept, in tier 3**,
    like any torrent nobody holds (`finish` stops dropping it).
16. **The search skips apply only to a Scene with a tier-1 Release**: the feed's new Release
    (`feed.ts:291`), the Hint provider lookup (`feed.ts:236`) and Prepared ahead (`prewarm.ts:127`).
17. **A Play that has to search hands over as soon as the search and debrid answers are in**, in
    the tiers, and the same job keeps checking the top NZBs afterwards (foreground, cheap) to decide
    Available and lift good NZBs into tier 1.
18. **The feed puts an incomplete NZB aside by the table** (it drops it today and puts nothing
    aside). Its own commit, before the applyVerdict branch.
19. **The prepare job writes each verdict to the stored record as it lands** (`applyVerdict` +
    `update`); its own state keeps only what it needs to resume (Releases still to check, rounds).
    Its own commit inside the applyVerdict branch.
20. **Availability: `settle(sceneId, cause)` is the only way a Scene's Available changes.** It reads
    the record (through readiness) and the Local files, keeps ADR 0005's rule, and on a change to
    yes picks the queue from the cause: a Pack Match → `recheck/packs`, anything else →
    `prepared/recent`. Recheck calls it, so a stale flag is corrected; how `01a217a9-…` went stale
    is looked at while building, and a code path found comes back as a decision-1 question.
21. **`packs.ts` splits** into pack-rule (the in-Pack Match), pack-store (`PackStore`, unchanged),
    pack-leads (Pack leads, listing, lead order), the prepare job's own state (into prepare), and
    the call clock (beside its main caller). Provenance headers move with the code (D13). No
    MatchCommit for pack-favourites: one caller, nothing varies across it.
22. **ADR 0007 records the Play policy** (11, 12, 13, 17), with why, the options rejected and what
    would reopen it. ADR 0006's status line (oshash and phash have come from Ether since v0.3.24)
    and ADR 0003's "subset fallback stays for older Ethers" (against D15) are corrected in the same
    docs commit.
23. **"Put aside" enters `CONTEXT.md`** (Playback). The tiers and the check states stay code words:
    the Owner never sees them.
24. Shared understanding confirmed; written up as this spec and 15 tickets.
25. A Scene with only uncached torrents is answered with them and `pending` (#853): Ether tries
    them, and the prepare job searches afresh only if none can be fetched. (2026-12-02, after
    ticket 03 handed them alone.)
26. The feed keeps a descriptor-only torrent no debrid service holds, like any uncached torrent.
27. Opening a Scene, the "searched lately" stamp and the prepare job's early stop count only a
    tier-1 Release as done; the feed stops stamping `checkedAt`.
28. A Play that has to search is handed what the first wave finds; the same job carries on with the
    later waves and Packs and writes what it finds for the next Play.
29. The record's stamp is split: `checkedAt` (its Releases were refreshed; the feed sets it) and
    `searchedAt` (only a search sets it, and the two "searched lately" checks read it). Decision 27's
    second part is done this way. (Owner, 2026-12-03.)
30. Every path that can change whether a Scene starts calls `settle` (the feed, Play's revisit, a
    retry after a failure, the running-time probe), and Recheck settles every Scene marked Available.
    (Owner, 2026-12-03.)
31. The prepare job uses `hintReleases` up only when a search ranked them: a failed search and a
    Play answered from a Pack read before, with no search, keep them for the next search (decision
    5's rule). (Owner, 2026-12-03.)
32. A torrent nobody holds that fails at open is not put aside: it failed for not being held, which
    tier 3 already says; Ether remembers it 30 min. (2026-12-03, from a review of main: decision
    25's torrents were put aside for good by Ether's call right after they failed.)
33. A pass Ether could not check at all (Prepared ahead with the day's checks spent, a background
    call) leaves each NZB as it was, not *couldn't be checked*: a never-checked NZB does not make
    the Scene Available, and Play hands it in tier 2 and checks it. As Favourites' pack checks
    already wait for the next day. Narrows decision 9. (Owner, 2026-12-03.)

34. **A Pack's file is checked alone** (Ether v0.3.29, #1025): by its `fileIndex`, with `file` (the
    posted name) when it is not inside an archive set, and the verdict applies to that file only.
    `checkRound` asks one check per file, not per NZB. A one-file Release keeps the whole-NZB check.
    Supersedes "one check per NZB" in decision 7's callers and ticket 11's `uniqueNzbs`. (Owner,
    2026-12-04.)
35. **An incomplete Pack file outside an archive set is put aside for good**, as a one-file Release;
    one inside an archive set keeps 30 min, its check being the whole volume set's, which may hold
    other Scenes' files. Amends decision 7's table. (Owner, 2026-12-04.)
36. **A Pack's NZB file that failed to play follows the same rule**: for good outside an archive
    set, 30 min inside one. Amends decision 7's table. (Owner, 2026-12-04.)
37. **Which file of a failed NZB:** a Scene holding one file of the NZB Ether names puts that file
    aside by decision 36; one holding several, when the id carries `:file:`, puts each aside for
    30 min. The plugin does not rebuild Ether's `ReleaseTarget` hash. (Owner, 2026-12-04.)
38. **`failedNotHeld` is unchanged:** the whole NZB, 30 min. (Owner, 2026-12-04.)
39. **A file inside an archive set still gets no background check**; Play decides. Its check could
    only put the set aside early, for 30 min, since no probe reads its running time and the Pack
    check queue counts a good verdict only with one. (Owner, 2026-12-04.)
40. **`missingFiles` is not used.** Open question in the spec's Further Notes. (Owner, 2026-12-04.)
41. Shared understanding confirmed; written up in the spec ("Per-file Usenet checks") and ticket 16.
42. **Ether asking again within 15 minutes, naming nothing, puts a Pack's NZB file aside for 30 min
    only** (`mayHaveFailed`): the failure is inferred, not Ether's word about that file. Likewise a
    Scene's one file of a failed NZB when another file of it was put aside since the hand-over.
    (Owner, 2026-12-04, from ticket 16's review.)
43. **A check naming a file that Ether answers "not available yet" asks the whole NZB once**
    (`askFile`). Ether gives that text both for a file it cannot find and for Usenet not serving
    (`kindresolver_usenet_check.go` at b6a22ac22); the plugin cannot tell them apart by the text.
    The whole NZB answered (good or bad): that file alone failed, kept *couldn't be checked*, and
    the job's other checks go on (a Favourite's Pack check tries it again, as any failed check).
    Not answered: checking stops, as decision 33. The extra check is not counted in `CheckLedger`.
    (Owner, 2026-12-04: "yes, make it", ticket 17.)
44. **A file Ether cannot find, though it checks the whole NZB, is put aside for 30 minutes**
    (`notFound`), not kept *couldn't be checked*: the whole NZB's good verdict answers that file's
    later checks for 15 minutes, so a retry would read it good and Play would hand over a file
    Ether cannot open. 30 minutes outlasts that; then it is searched and checked afresh. The whole
    NZB's check meeting Ether's 20 a minute waits as any check does (`limited`), and one failing on
    its own skips that file (`failed`); only "not available yet" on the whole NZB too stops checking.
    (Owner, 2026-12-04, option A, from ticket 17's review.)
45. **Another file of the Pack is asked, never the whole NZB** (replaces the whole-NZB check of
    decisions 43 and 44). Ether's good verdict on a whole NZB answers *every* file's check of that
    NZB for 15 minutes (`lookupSelectedUsenetCheck` at b6a22ac22), so asking it judged the Pack's
    other files by the whole NZB's 32 articles and undid decisions 34–37 for that time. A file's
    verdict is that file's alone. `askFile` asks one other file of the Pack from its remembered list
    (`PackStore`; a loose file first, another `fileIndex`), unprobed. Answered (good or bad): the
    first file is put aside for 30 minutes (`notFound`, as decision 44). `limited` waits, `failed`
    skips that file. No other file known, or "not available yet" again: checking stops (decision 33).
    30 minutes still holds: a playback failure or bad verdict on the file is Ether's 30.
    (Owner, 2026-12-04, option A, from ticket 18's review.)

## Checked against earlier decisions

No ADR decides how playback is built inside. ADR 0001 is amended by D6 (a hinted torrent first)
and ADR 0005 (the Owner's folders), both on record. The behaviour the specs fix is kept unless a
decision above changes it: the put-aside rules (ether-0328 ticket 07, plan §5), the feed's checks
asking no probe, Pack-made Scenes going to `recheck/packs`, short Pack refs for storage size, the
measured record sizes (plan §5 storage table). "Play checks it if picked" (pack-favourites-match
spec, "Scenes already Available") was not true in the code: a menu pick went to Ether unchecked
(`resolve.ts:243`). Decision 12 makes that the rule.
