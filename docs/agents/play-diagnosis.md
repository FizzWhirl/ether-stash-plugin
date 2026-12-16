# A Play that fails: where the facts are

Read the facts before naming a cause: each cause below has been guessed wrong on live, and the
evidence was always in one of these places. Scripts are in `~/.ether-test/bin`; all read live
(port 32720) and print no links or keys.

## In order

1. **The add-on's own line for the Play:** `live-plog 'Play:'`. One line per prepare job: what
   was found, the searches, when nothing was, how many results did not Match and the three
   commonest reasons (`41 results did not Match (no performer 23, date off 9, pack 5).`), the pack note, the
   model note, the search waves and how long the job ran from when. These lines are only in the add-on's log, never in Ether's stdout.
2. **Ether's side of the Play:** `live-log <from> <to> 'kind media|opening release|open failed|NZB fetch'`.
   Opens, failures by stage (`debrid_acquire`, `fetch_nzb`, `engine_open`), refusals.
3. **The Scene's record:** `live-scene <id>`. Its Releases, when it was last searched, the
   whole miss note. Read its `why` first: the unmatched results counted by the step of the Match
   rule that refused them (`releaseVerdict`, `src/matching/rule-f.ts`). Then its near misses,
   each as `"<why>: <name>"`, then the searches and packs.
4. **Its packs:** `live-packs <id | title words>`. The pack searches kept, every pack read before
   named after it (its days and whether they cover the Scene's date, its videos, files inside
   archive sets, whether its release is kept), and the model's remembered answers.
5. **One NZB's file names:** `live-nzb <release name words>`. The names Ether read and the raw
   subjects, from Ether's NZB store.
6. **The jobs:** `live-jobs`. Ether refuses a fifth prepare job at once ("Four playback
   preparation jobs are already running").

To try a Scene again within the hour, `live-kv reset-scene <id>`; to have a pack read again,
`live-kv drop-pack <keptKey>`. Edit live's storage only with `live-kv`: it keeps Ether's quota
count right.

## What the facts usually say

- **Refused at once, "no playable source":** the Scene was searched within the hour and nothing
  was found (`NOTHING_FOUND_TTL_MS`); its record's last check says when.
- **The player gave up:** no "kind media refused" line and no "opening release" for the Scene,
  but the job found something later. StashFlow waits under a minute while Ether answers
  "preparing"; Ether logs neither the wait nor a client hanging up.
- **Not in any pack:** `live-packs` shows the packs read and their days; a Scene outside every
  pack's days, or a pack whose days skip the Scene's, is not there.
- **Names Ether cut:** `live-nzb` shows files named by a last word (`Teen].mp4`): ether#996.
- **Archive sets:** a pack of RAR parts shows its files inside only when Ether listed them
  (`members`); compressed ones cannot stream.
- **Usenet copies incomplete:** `engine_open` "release is incomplete … lacks N of M parts":
  no complete copy; the 32-article check missed it.
- **Torrents refused:** "not cached by any debrid provider": the owner's Cached torrents only is
  on (`config.json` `debrid.cachedOnly`).
- **The model gave no answer:** the model note names why (`payment_required` is the provider
  out of credit; the account may be shared with another add-on's Ether).
