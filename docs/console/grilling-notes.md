# Console set-up: grilling notes

Record of the /grill-with-docs session of 2026-11-29 on branch `feature/console-setup`. Source for
`docs/console/spec.md`. Decisions 1 to 19 are the owner's answers; 20 onward were left to the
session's judgement at the owner's word ("yes to all following questions").

## Goal (as asked)

Make the add-on's console easy for people to set up and understand: cut, simplify or combine
settings and views, and improve the text.

## Decisions

1. **Written for the Owner who has never used Stash.** They have Ether and want Scenes in
   StashFlow; they do not know StashDB, API keys or Hint providers. The Stash veteran is served by
   the same screens. Diagnostics move out of the way; they are not deleted.

2. **Set up means a Scene plays in StashFlow.** Six steps: StashDB key, what to import, the first
   build, sources in Ether, StashFlow connected, a Scene played. Folders and a language model are
   offered afterwards, not part of set-up.

3. **Two owner pages plus Diagnostics.** Status leads with the checklist until set-up is finished,
   then shrinks it to one line. Storage, language model, tie-breaker counts and the key-prefix
   table move to a third page, Diagnostics. No separate Setup page.

4. **One control for the Performers screens' list.** The six switches become one multi-select,
   "Performers screens list". Empty means automatic: the genders marked Required, or everyone when
   none is Required. (Rule alone was rejected: women Required with men Allowed-and-unlisted and
   trans women Allowed-and-listed need the same import choice and opposite lists.)

5. **Tuning is folded, not deleted.** Ether draws a settings group marked `advanced` folded at the
   foot of every tab. Visible in Playing Scenes: New Scenes prepared a day, Usenet packs read a
   day, Read favourites' packs ahead. Folded: Packs per favourite, Look again every, Scan every,
   Largest loss without asking, Keep Missing files. The "Your own files" tab goes; its explanation
   moves to the Local library page.

6. **One Hint providers switch.** "Ask Hint providers" in Playing Scenes, on by default, naming the
   three. The three individual switches move to the folded group.

7. **All import filters stay on "What to import".** They are the only settings expensive to change
   late. The description leads with "leave everything as it is to import all of StashDB" and the
   warning. The two age descriptions are shortened.

8. **Status once set up:** a one-line summary; Needs attention (shown only when something needs the
   Owner to act); Catalogue (Scenes in the Catalogue, last sync, next sync; Sync now); Playing
   (Scenes Available, new Scenes waiting, prepared today). Reaching the daily limit is a plain row,
   never a warning. Everything else moves to Diagnostics unchanged, with Count Releases now and
   Clear learned words. "Build or sync now" is "Build the Catalogue" in the checklist and "Sync
   now" afterwards.

9. **Local library page.** No folders picked: one panel explaining the feature and where to pick
   folders. Folders picked: Scans always (Folders, Last scan, Files, Next scan; Scan now); Held
   back scans and Missing files only when they hold something, first; Local Scenes and Edit
   details as now; one "Remove or restore a file" form (file or Scene id, Remove or Restore) under
   Local Scenes, always reachable; Set aside, Ignored files and Folds only when they hold
   something, at the foot. The four counting rows (New or changed, Waiting to be identified,
   Identified, Not matched) go to Diagnostics. The page is not merged into Status.

10. **Job lines are owner sentences.** Each job ends on one short sentence; the detail goes to the
    add-on's log. A Play's line names the Scene ("*Title*: 5 Releases found."), never the Viewer.
    A job whose counts are all 0 says "Nothing new."

11. **The command goes.** "Clear learned search words" leaves the manifest; the button on
    Diagnostics is the one way to do it.

12. **The "(old)" fields are dropped once, at the first release**, not now. Ether refuses an update
    that removes a field, so live is uninstalled and rebuilt then.

13. **Live's data is not carried over** at that step (an uninstall purges everything the add-on
    owns: `Manager.Remove`, `internal/plugins/manager.go`, read at `50d70b575`). Settings and
    grants are put back; the rest is rebuilt. An upstream ask to allow removing a field is filed
    anyway.

14. **Three upstream asks**, filed 2026-11-30 as #974, #975 and #976 (text in `docs/research/`): the
    job list (labels, and routine jobs crowding it); grants the installed manifest cannot use still
    drawn under Approved addresses; removing a field on update. The stale
    `tpb-adult-addon.click` grant on live was revoked on 2026-11-29.

15. **"Prepared ahead"** is the one word for making a Scene ready before anyone plays it, in every
    owner-facing place. "Prewarm" stays in code and logs only. (CONTEXT.md.)

16. **"Owner"** is the person the console is written for. (CONTEXT.md.) The console says "you".

17. **"Pack"** is defined and explained once where it first appears in settings. (CONTEXT.md.)

18. **The checklist:**

    | # | Step | Done when | Says |
    |---|---|---|---|
    | 1 | Connect to StashDB | a key is saved and StashDB has not rejected it | create a free account at stashdb.org, copy the API key from the account page, paste it in settings |
    | 2 | Choose what to import | the first build has started | optional; changing it later checks every Scene again |
    | 3 | Build the Catalogue | the first build has finished | button Build the Catalogue; progress while running |
    | 4 | Set up sources in Ether | one of the add-on's searches has had an answer from an indexer | add an indexer that covers adult releases and a debrid or Usenet service |
    | 5 | Connect StashFlow | a StashFlow request has arrived | Connect apps, Stash, create a token; server URL is Ether's address followed by `/stash/graphql`; Bearer |
    | 6 | Play a Scene | any Scene has played | open a Scene in StashFlow and press Play |

    Step 5 gives the pattern of the address, not the address. Step 4 reads "not checked yet" until
    a search has run. Kodi is not mentioned.

19. **Test gives the checklist's verdict** in one or two sentences: the one problem and its fix,
    or the next step, or "Working" with the Available count and last sync. It still makes its live
    checks; a Hint provider that is down is "1 of 3 Hint providers did not answer"; storage only
    when nearly full.

20. **The folded group is titled "Fine tuning"** ("More options" is already Ether's name for the
    grants section of the same drawer). It holds, in order: Performers screens list, the three
    Hint provider switches, Packs per favourite, Look again every, Scan every, Largest loss without
    asking, Keep Missing files.

21. **Setting keys.** New: `listGenders` (multi-select of the six genders, default empty) and
    `hintProviders` (switch, default on; off means no provider is asked, whatever the three say).
    Gone: the six `list…` switches. No carry-over of old values (plan D15); on live the automatic
    rule gives what is set now.

22. **Set-up progress is remembered, not worked out on the page.** A page has 2 s, no network and a
    small read budget, so each step's "done" is a small remembered fact written where the thing
    happens. Recording must not add a stored read or write to every StashFlow request.

23. **Needs attention holds only what the Owner can fix:** the last sync failed (with why), StashDB
    rejected the key, storage nearly full, a scan held back, set-up finished but no indexer has
    answered lately. It shares its reasons with the health route so the two never disagree.

24. **Diagnostics** is a third page, "Diagnostics", described as "Numbers for tracking down a
    problem". It has its own read budget, tested.

25. **The README's Setup section is rewritten** to the six steps and the new settings, and uses
    "prepared ahead" and "pack" throughout.

26. **No ADR.** Nothing here is hard to reverse.

## Verified Ether facts (read at `50d70b575`, 2026-11-29)

- The drawer's "Command search" link is drawn for any add-on that contributes a command
  (`web/src/pages/plugins/types.ts`, case `"command"`).
- Approved addresses is drawn when the manifest declares the `operator` network entry, or a stored
  operator-host grant exists, or one is pending (`showOperatorHosts`,
  `web/src/pages/plugins/drawer/PluginSetup.tsx`). An update that omits `grants` keeps stored ones.
- Background jobs lists the last 16 job snapshots per add-on by route path; only Ether's own jobs
  carry a label (`BeginHostJob`, `internal/plugins/action_jobs.go`; `ActionJobs.tsx`).
- A settings group with `advanced: true` is drawn as a folded section at the foot of every tab;
  every other group is its own tab (`SchemaGroups`, `web/src/pages/settings/SchemaForm.tsx`). A
  plugin schema cannot fold single fields of a group (`schemaToFieldGroups` maps no `more`).
- An uninstall purges the add-on's stored data, secrets, grants and items (`Manager.Remove`).
- A frontend adapter learns the address its client used (#772, v0.3.21), but a console page is
  not an adapter request and is told no address.
