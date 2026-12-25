# Coding standards

Read at review. Judgement calls only: anything mechanical is a check in `npm run check`.

- **A new rule in an ordered pipeline is tested through every earlier step that can take the same
  input.** The local scan's "who claims a file, in order" list (`CLAIM_ORDER` in `src/local/claim.ts`) is the
  main one: a rule at step 5 needs a test where steps 1–4 could have claimed the file first
  (ticket 30's first fix passed its tests and did nothing on live, because a copy of a present file
  is claimed at step 3).
- **A new filter, or a new thing a query carries, is tested on every route a list can take**:
  `sameOnEveryRoute` (`src/testing/every-route.ts`; `test/every-route.test.ts` has one of each
  kind). Ether's browse, a walk, oldest first, random order, a long history and a scrolled list each
  read the query themselves, and a library of a few Scenes takes only the simplest of them: on
  2026-11-30 a list with an Age in the Scene listed nothing in random order, after seven reviews of
  a filter tested on eight Scenes.
- **A new way for a release to Match is tested with the names that nearly fit**, each refused:
  another Studio whose word starts the same (`TeamSkeetStepSiblings` for `TeamSkeet Selects`), a
  word that is only in the tech tail (`…XviD-iPT.Team`), the date read the other way round
  (`22.06.21`), the parent Studio's or a sister Studio's own release that day. Review found each of
  these accepted on 2026-11-28 by a rule whose tests held only the names it was written for. The
  verdict snapshot (`test/rule-verdicts.test.ts`) shows which real names a change moves; it cannot
  show the made-up ones.
- **Compatibility from 1.0 on** (`CONTRIBUTING.md`, "Compatibility"): an update reads what the
  release before it wrote, or moves it on; an Ether older than the manifest's `minEther` gets no
  code. A default that is right on its own merits (a word never used counts from when it was
  learned) is fine.
- **Domain words from `CONTEXT.md`**, never its `_Avoid_` words, in owner-facing copy, comments
  and new names. A name in code that was there before its word became one to avoid stays until
  that code is reshaped for another reason: `prewarm` in file, function and stored-key names and
  in log lines (`docs/console/grilling-notes.md`, 15), where the Owner reads "prepared ahead". The
  phrases of two words or more are checked in added lines (`scripts/check-avoid-words.mjs`); the
  single words are yours to judge.
- **A change to what Play can or cannot do changes the user guide's account of it in the same
  commit** (`docs/user-guide.md`), with a line under "Unreleased" in
  `CHANGELOG.md`. The README is the short public page: it changes only when a feature, a
  requirement or a permission does. On 2026-11-30 Play learned to match the videos inside
  RAR sets while both documents still said such packs cannot be matched.
- **A comment says why the code works as it does, as it is now**: a module's header and a
  function's doc alike, citing Ether source locations for Ether behaviour. What the code did before,
  and when it changed, belongs in `docs/agents/tickets-log.md` or the commit. A
  dated measurement or a dated sighting on live is a reason, not history, and stays
  (`on live 2026-11-29 the largest count was 120`).
- **An Ether behaviour measured on live goes into the shared test double in the same change**
  (`src/testing/ether-browse.ts`, `src/testing/memory-host.ts`), with its Ether source location.
  A test that passes against a double Ether disagrees with proves nothing: until 2026-11-30 the
  double said a number range never finds a stored 0, and a ticket to write an age of 0 as 1 was
  written on its word. Ether finds a stored 0 with any range that holds 0 (`ExcludesZero`,
  `internal/libraryfilter/plugin_facets.go`; on live `0..0` listed the Scenes with no Tag). So
  what goes into the double is what Ether's source and a live check both say.
- **A change to how a list is ordered, or where it starts, changes the key its positions are
  remembered under** (`list` in `src/stash/paging.ts`). Positions kept under an unchanged key are
  taken up again: after the shortest-first fix of 2026-11-29, pages 49 to 60 still opened at the
  old place.
- **What an instance keeps in memory is an `instanceMemory` slot** (`src/instance-memory.ts`),
  never a module-level `Map` or `let`: Ether builds a new host object for each request, and a
  module global outlives a test's host, so a test passed on what an earlier one left behind
  (#161: the trending fetch and an unread Studio were both hidden that way). A new test host is a
  new instance; `restartInstanceForTest(host)` is the same storage under a cold instance. Parsed
  text that depends on nothing but itself (GraphQL documents, `selection.ts`) may stay global.
