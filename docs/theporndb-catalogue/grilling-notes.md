# Grilling notes: ThePornDB as a Catalogue source

Settled with the Owner on 2026-12-18, after measuring ThePornDB's API from a throwaway Ether
(ADR-0008, "measured from Ether").

1. **Ask ThePornDB about terms first?** No: build without asking, staying well under the measured
   limit.
2. **Sources per install?** StashDB, ThePornDB, or both, StashDB the record when both are set. The
   Owner added: ThePornDB is always imported selectively, never whole.
3. **How is ThePornDB narrowed?** Not by the Owner picking Studios ("too much burden"). Studios are
   imported automatically from what the recent-release feed finds playable, plus Favourites, plus
   on demand; creator sites left out by default; an optional always-import list and new-releases
   window, both off by default. The Owner added: these rules must work for an install with both
   sources, in settings and behaviour.
4. **Both keys?** ThePornDB fills gaps only (the feed, Favourites and search each drop what StashDB
   holds); one "What to import" section, picks showing their source.
5. **A key added or removed?** StashDB added: a ThePornDB Scene StashDB holds is Merged into it,
   Favourites, Watch history, Releases and Local file links moving. A key removed: its Scenes stay,
   no longer synced; nothing deleted.
6. **JAV and movies?** Imported as Scenes, each with a switch, **off by default** (the Owner's
   change: the recommendation was on).
7. **Tags with both keys?** Matched to StashDB's by name or alias; unmatched ones stay ThePornDB's.
8. **Performers with both keys?** Paired only on a name or alias plus one more fact (birthday,
   shared link, a shared Scene); otherwise kept apart.
   Added 2026-12-19 (the coordinator's decision, building #16): a ThePornDB Performer whose own
   `links` name a StashDB Performer (`https://stashdb.org/performers/<uuid>`, measured that day:
   ThePornDB's links often carry one) is that Performer on the link alone, unless StashDB has none
   or deleted them; the name-plus-fact rule is the fallback. Known limit: a StashDB Favourite with
   no pairing yet is not looked for on ThePornDB.
9. **Build order?** Both pieces (ThePornDB alone, and both keys) in one spec.
10. **Do Hint providers count toward automatic Studios?** Yes, the same as the indexers' Releases,
    while the Hint providers are on; TPB's StashDB-id list only with a StashDB key.

Revised 2026-12-19 (the Owner): no automatic Studios (answers 3 and 10). A Studio's whole history
is imported only for a Favourite or the always-import list: the Owner's indexers carry Releases of
most active Studios, so the rule would import nearly everything, and the feed and the folder scan
already keep each Scene they Match.

Measured during the session: one full day (2026-12-01) was 3,860 Scenes, 87% creator sites
(Manyvids 2,166, I Want Clips 821, Yourvids 221), leaving about 510 from 390 sites. Clips4Sale
appears both as `Clips4Sale: <creator>` and as a plain network, so creator sites are told apart by
network or parent, not only by the colon.
