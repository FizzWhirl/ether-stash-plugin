---
status: accepted (2026-12-26, feature scene-index, spec docs/scene-index); amends ADR-0009 (lists no longer look Scenes up page by page; StashDB's Scope goes)
---

# Scene lists come from a compact index the plugin keeps, not from the sources' own lists

ADR-0009 made the Catalogue a Scope plus Scenes looked up, and every list of what is not held then
asks two slow sites page by page while a Viewer scrolls: 6 to 12 s a page on live (2026-12-26),
pages that fail, dates that jump, counts that move, and StashDB's best 1,000 only. The cause is the
place the list is built, so faster asking cannot cure it.

What stopped a whole copy was the cost of a full Ether record: about 28 KB a Scene, 32 GB for StashDB.
A list needs far less. Measured on a throwaway Ether (2026-12-26, 1.1M made-up Scenes): an index of
198 MB answers a filtered, sorted page with its exact count in 0.05 to 0.5 s (0.7 s at worst; up to
1.5 s for the first after a restart).

**So the plugin keeps a Scene index:** for each Scene its id, date, length and the values its Ether
item would be filtered by, in durable blobs. It holds every StashDB Scene, ThePornDB's studio Scenes,
and whatever else is held (Local Scenes, JAV titles, movies, creator sites' Scenes looked up). A list
is answered from it: which Scenes, in which order, how many. The page's Scenes that Ether does not
hold are then fetched by id in one request a source, kept as Ether items as before, and read back
from Ether.

- **Rules still hold,** because every Scene shown is an Ether item read through the Viewer's own
  request. That is why the index does not answer pages by itself, though it could sooner.
- **The index takes the query Ether takes** (`KindBrowseQuery`), so filters, searches and sorts are
  turned into a query once, and either can answer it.
- **What to import applies as a list is asked,** so changing it needs no second import.
- **ThePornDB:** 8.8M Scenes, 25 a request, 20 requests a minute: 12 days for all, for every install.
  Its studio Scenes are about 2.7M. ThePornDB lists its 108,406 sites 100 a page, and a creator's page
  is told from a studio by its place under a clip platform, so sites can be left out before a Scene is
  asked for (the walk by day could not). About 120,000 requests, 4 days, newest Scenes of every site first.
  Its GraphQL answers 100 Scenes by id in one request (2.1 s), which keeps the index in step daily and
  fills a page. (129 requests measured this, 2026-12-26; `docs/scene-index/spec.md`, "Measured".)

## Considered options

- **Show pages from the index alone.** Quicker by one request, but Ether applies a Viewer's Rules to
  its own items only, and a Scene that cannot be opened, starred or played until it is written is a
  second kind of Scene in every module.
- **Everything on ThePornDB.** 70% is clip creators' own Scenes, which indexers rarely have, for three
  times the requests and more than the 1 GiB Ether gives a plugin's durable blobs.
- **More work on the lookups.** Four rounds (#176, #199, #202, #208) each left the same class of fault.
- **One ready-made index for every install to download.** Minutes instead of days, but it hands out the
  sources' data; not without their leave.

## Consequences

- StashDB's Scope is not a choice any more: every Scene of it can be found. The days to import still
  decide what Ether holds ahead of any Viewer, which is all Ether's own apps (Vela) can show.
- A Scene listed for the first time still costs one request to its source; the next pages of a list
  are fetched ahead.
- With ThePornDB unwalked, and always for creator sites, a search also asks ThePornDB live, after the
  answer unless the index has too few Scenes to fill the page.
- The index is a second copy of what lists filter by. It is written where items are written, and can be
  thrown away and built again from the sources.
