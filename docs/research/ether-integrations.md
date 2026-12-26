# Ether's content integrations: should the plugin use them?

Read 2026-12-08 in Ether's source at v0.3.33 (`d86e9deba`). This is a reading only: nothing has
been run. Ether's own behaviour is written up generically in the `ether-plugins` skill's
`integrations.md`; this note is what it means for this plugin. The Owner asked, through the RomM
plugin's session.

## What it is

Since **v0.3.30** (the version live runs, and the plugin's floor), a plugin can declare
`ether.contributes.integrations`. Each entry is a `catalog` or `enrichment` service for its own
kinds. It appears as a card on Ether's **Settings › Integrations**, beside TMDB and TVDB. The card
shows its settings fields, **Test connection**, an on/off switch, and "{count} titles", the last
sync and a health status, which the plugin publishes in KV. A kind can also set
`library.catalogueField`: then each catalogue is a choice in the library's **Titles come from**, and
a library shows only the items of the catalogues chosen.

## What each of the plugin's services could be

| Service | Fits | Why |
|---|---|---|
| StashDB | **Yes**, `catalog` on Scenes | The plugin's catalogue; its key is the one required field |
| The Owner's own files (Local library) | **Yes**, `catalog` with `local: true` | Ether's docs name a granted folder as the example of a local catalogue |
| Another stash-box (FansDB, PMVStash), ThePornDB, JAVStash | Later, `catalog` | Each would be a second catalogue that a library can choose. A stash-box has StashDB's schema, so the same code could read it. Not built and not planned |
| Hint providers, NZBIndex | No | They are sources of Releases, not catalogues or enrichment. They stay in the plugin's settings |
| The language model | No | It is Ether's own integration |

## Benefits

- **The StashDB key is where Owners look for keys:** on Integrations, beside TMDB and TVDB, with a
  test, a status card ("1,128,986 titles · Ready") and a switch. The plugin's own settings get
  shorter.
- **Configuration from the environment:** `ETHER_PLUGIN_COMMUNITY_DOT_FIZZWHIRL_DOT_STASH_DASH_APPS_STASHDBAPIKEY`
  (under the v1 id) sets the key without the console, useful for Docker installs once public.
- **A library per catalogue:** with `catalogueField`, an Owner can make a library of their own files
  only, or StashDB only. Later, a second stash-box would come in without changing the library model.
- **It looks like the rest of Ether**, which counts once the plugin is public.

## Downsides and risks

- **Five days old upstream** (2026-12-03). The UI has changed in each release since, and nothing of
  it has been run here. Turning an integration off deletes nothing: the plugin has to stop its own
  sync.
- **The test returns only a verdict.** Ether drops the message, so "StashDB rejected the key" can't
  be said on the card. The plugin's own Test and Status page keep their sentences.
- **The "Connect to StashDB" settings tab would be left empty.** Ether removes the key from the
  drawer but not its group, so the tab goes and the Set up checklist's step 1 points to Integrations
  instead.
- **`catalogueField` costs a rewrite, and maybe speed.** It is an indexed field on every Scene, so
  adding it later is a night's rewrite and a migration. A library with catalogues chosen adds a
  recursive `EXISTS` on every browse, untimed at a million Scenes. StashFlow's browses are
  already tuned to the second.
- **A catch with `local`:** a library starts with only the catalogues that are on by default.
  StashDB needs a key, so it can't be one of them, and a library would start out showing only the
  Owner's own files until the Owner adds StashDB. Avoid this by not declaring the local catalogue,
  or by the plugin choosing the library's sources itself, if Ether allows it (not checked).

**Corrections from the RomM plugin's reading (2026-12-08, merged into `integrations.md`):**
- The "only your own files at first" catch is already in v0.3.30, not added later. It applies only to a
  kind with `catalogueField`.
- **The card's fields render properly only from v0.3.33** (`b58852115`: labels, order, help text).
  On v0.3.30–v0.3.32 they show raw. So adopting the card means a v1 floor of v0.3.33 or later. Live
  runs v0.3.30 today.
- A catalogue's `job` runs only for a library whose sources name the catalogue, which needs
  `catalogueField`. It is started from the console's library browse alone, so whether it ever runs
  for an app-only library is open. The plugin's own schedule stays the way it syncs either way.
- With a catalogue chosen, `kinds.visible` runs the library policy's SQL for each batch too. That is
  the adapter's path, so the browse-cost question covers StashFlow's visibility checks as well.
- Turning a catalogue off leaves its items visible.

## Cost to adopt

1. **The StashDB card alone** (no `catalogueField`): a manifest entry (key `stashdb`,
   `requiredFields: ["stashdbApiKey"]`, a test route under `/ether/v1/setup/`, the logo), publishing
   `integration.stashdb.status` at the end of each sync, honouring `integration.stashdb.enabled`,
   and moving the set-up copy (checklist step 1, Test, user guide, README) to Integrations. No item
   change, no rewrite: about one ticket, and it can go in before or after v1. It needs Ether v0.3.33
   or later to look right, so it goes with moving live and the floor to v0.3.33.
2. **Catalogues per library** (`catalogueField`, StashDB and the Owner's own files): adds an indexed
   `catalogues` field on every Scene (`["stashdb"]`, `["local"]`, both after a fold), a timing of
   StashFlow's browse shapes with a catalogue chosen, and an answer to the `local` default above.
   It is free only in the **v1 fresh install**. After v1, it costs a rewrite night and a migration.

## Recommendation

Adopt step 1 in v1: it is cheap, it moves the key to where Ether puts keys, and the plugin keeps
its own Test sentences. Decide step 2 now, because only the v1 install makes it free. Take it only
if per-library catalogues are worth the untimed browse cost. That can be measured on a throwaway
Ether before the v1 install. Otherwise leave it out: one catalogue per library is today's model,
and it can come later at the cost of one rewrite.

**Decided 2026-12-08:** the StashDB card (step 1) goes into v1 with a floor of v0.3.33 or later;
catalogues per library (step 2) do not (`docs/v1/spec.md`).
