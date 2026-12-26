# Grilling notes: release codes

Settled with the Owner on 2026-12-03, choosing what to take from the review of another
plugin (`docs/research/theporndb-plugin.md`).

1. **Which review items become specs?** Codes with any separators and conflicting codes (one
   spec, this one), rejection reasons (`docs/refusal-reasons/`) and image sets
   (`docs/image-sets/`). Honouring StashDB's `Retry-After` is dropped. StashDB sends no rate-limit
   headers (measured 2026-11-19, `docs/research/stashdb-api.md`), and the import job already backs
   off on a 429 (15 s, doubling to 5 minutes, five tries). Size ÷ length, JAV's other code shapes,
   JAVStash and `setup.steps` are not taken now.
2. **How far does a conflicting code refuse?** All the way. A Release carrying the Scene's code
   and another code of the same letters never Matches the Scene, by code or by rule (f). The other
   plugin refuses it only on its code path. Ours holds that a name holding two codes of one
   series is a compilation or several Scenes, whichever step would have taken it. (Corrected 2026-12-03: such a
   name is a Pack only if it has a pack word, as before; a refused one is not handed over.)
3. **Is the conflict rule safe as first specced?** No. Reading another code as any run of whole
   words was measured on 2026-12-03 over 273 harvest pairs whose Scene has a trusted code. It
   refused all 3 right Releases of `LTP147`, because the code ran on into `[720p]` or the date,
   and it caught no real conflict. The spec now reads a second code strictly: series-shaped codes
   only, one whole word of digits of the same width, never a resolution or a date. It was also
   checked against every caller of `releaseMatchesScene` and `codeMatches`.
4. **Build the code tickets now?** No: a harvest of coded Scenes comes first (ticket 00). None of
   our 25,431 fixture names carries two codes of one series, and the separators change gains no
   name, so neither change can yet be shown to help. 01 and 02 are built only if the harvest shows
   gains or catches. Refusal reasons no longer waits for 02.
5. **Build 01 or 02 after the harvest?** No: both are closed, not built (Owner, 2026-12-04). The
   harvest of 60 coded Scenes (ticket 00) found 34 names for 13 Scenes, every one carrying the code
   as `codeMatches` already reads it; 01 gains none, 02 catches none and refuses no right name.
   Reopen either only if a later harvest shows a name it would gain or catch.
