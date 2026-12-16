# Review: what Ether v0.4.1-beta.2 changes for the add-on

Read on 2026-12-13 in Ether's source at v0.4.1-beta.2 (`f1cbf75b2`), compared with v0.4.0
(`0065701b6`). 26 commits touch `internal/plugins`, the manifest schema or the TypeScript SDK.
`ether plugin check` passed on rc.6 at v0.4.1-beta.1 (issue #85).

## What the add-on uses

- **Stream tickets under the adapter's mount** (`0387cc750`, ether#1413, filed by us). A ticket
  minted during an adapter request (`AdapterKeyFromContext`) is
  `/<mount>/.ether-media/<ticket>`. The adapter proxy serves it before authentication
  (`proxyHandler`, `proxy.go`), and only for the adapter that issued it (`ServeTicket`). So a ticket
  goes wherever `/stash` goes, with the ticket's prepared play (`PrepareTicket`: one open per
  Play, fall-back with `fallback: true`). Direct is the ticket again (issue #93), undoing #79's
  stream route for StashFlow, whose `media` reply opened a release again on every range read.
  The hosting guide also lists `/ether/v1/kind-media/` among the direct routes (`b221eaccd`).

## Nothing the add-on must change

- Guided setup gets an optional introduction and closing (`3044e5fc9`). It's optional; the
  wizard stays as it is.
- Promoted plugin jobs wake and run at normal priority (`b899851b0`): Run now's job starts sooner.
- Pairing code length, public GET routes on adapters (`39ddebc86`, `56ce8f14a`, ether#1387): for
  pairing clients; StashFlow signs in with a token.
- Source-plugin release opens and audiobook parts (`212c21d3a`, `66e5423f4`, `fa6232395`,
  `61072c3a1`): the add-on is not a source plugin.
- Sign-in provider plugins and directory accounts (`4af42834e` and on): not used.
- Usenet RAR checks (`d3e21498a`, `0f060ed4f`): Ether's side of `usenet_check`.
