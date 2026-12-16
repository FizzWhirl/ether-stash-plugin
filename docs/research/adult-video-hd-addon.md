# Adult Video HD (Stremio addon) as a Hint provider

Checked 2026-11-18 against `https://h-gate.site/AdultVideo/manifest.json`
(`community.adultvideo.hd` v1.0.5; listed at stremio-addons.net/addons/adult-video-hd).

**Verdict: not a Hint provider.** It has no StashDB ids and no release names, so there is
nothing to Match against the Catalogue. It is a different kind of source: direct streams
scraped from tube and JAV sites.

## What it is

- Type `AdultVideo`, 78 catalogues. Its ids are **tube-site ids**: `missav:`, `jable:`,
  `pornhub:`, `epr:` (Eporner), `whb:`/`whm:`, `ptx:`/`ptm:`, `pb:`/`pbm:`, `vxp:`/`vxm:`,
  `javtiful:`, `javhd:`, `asiangirl:`, `hoestubexx:`, `erome:`, `123av:`, `hub:`. There is no
  `stash:` or `porndb:` id, unlike the TPB addon.
- `behaviorHints.configurationRequired: true`.

## Sampled per catalogue (first item of each, 15 catalogues)

| Field | Result |
|---|---|
| Streams | **Direct HTTP**: HLS or MP4 URLs, mostly through the addon author's proxy `rt-openclaw.roxxy-tech.com`, some direct from the site (`c3.cdnjhd.com`, `hoestubexx.com`). No info hashes, no NZBs, no release names. |
| Paywall | 7 of 15 sampled catalogues (Jable, Pornhub, `whb`, `ptx`, `pb`, `vxp`) answered only an upsell stream: "🎁 Free 1-hour trial — Get your own personal add-on — every title unlocked", pointing at its `/configure` page. Javtiful answered no streams. |
| Performers | In `links` (`category: "Cast"`) for some sources (Jable, Pornhub, `pb`, `vxp`); absent for others. |
| Dates | `released` present for some sources (MissAV, Jable, `pb`, AsianGirl, 123AV); absent for the Western tube sources. |
| Studio | Not a field. Sometimes inside the id slug, e.g. `whb:v769895-brazzers-skyla-novea-undress`. |
| JAV | Ids carry the **product code**: `missav:siro-5781`, `jable:mida-830`, `javhd:…PYM-579`, `123av:fc2-ppv-5007686`. |

## What it would mean here

- **As a Hint provider:** no use. A hint is a release name an indexer can search for. This
  addon only knows where a tube site hosts a stream.
- **As a file source:** it would break [ADR-0001](../adr/0001-stashdb-catalogue-ether-sources.md)
  ("files come only from Ether's sources"). It would also route playback through a third-party
  proxy, half of it is behind a paid trial, and matching tube titles to StashDB Scenes has no
  release-naming convention to lean on: Western entries have no date or studio field, which
  rule (f) needs.
- **The one useful property:** JAV product codes (`MIDA-830`, `SIRO-5781`) are an exact
  identity, the way info hashes are for torrents. StashDB is weak on JAV. If a JAV Catalogue
  source is added later (JAVStash or ThePornDB), product codes would make matching exact, both
  for this addon and for indexer release names, which conventionally carry the code.
