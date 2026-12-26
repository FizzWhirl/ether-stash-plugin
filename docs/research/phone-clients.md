# Choosing an Android phone client

Checked 2026-11-18. **Chosen: StashFlow.** The candidates came from the Stash forum's
"other projects" category and a GitHub search. Each app's source was read for how it
authenticates and what it sends.

| App | State | Auth it can send | Notes |
|---|---|---|---|
| **StashFlow** ([repo](https://github.com/Alchemist-Aloha/StashFlow)) | v1.42.0 (2026-11-13), 30 releases, 84 stars, GPL-3.0, 67-post forum thread | Cookie, **Bearer**, Basic or `ApiKey`, chosen in settings (`lib/core/data/auth/auth_headers.dart`) | Built for phones (Flutter, also desktop and iOS). 35 queries and 29 mutations (ten inline in Dart), **no GraphQL subscription**. |
| Stashy for Android ([repo](https://github.com/1letzgo/stashy/tree/main/android)) | "VERY early alpha", freemium on Play Store, MIT, 64 stars | `ApiKey` only | |
| StashTube ([repo](https://github.com/Two-Play/StashTube)) | Beta, 10 stars, AGPL-3.0 | `ApiKey` only (`lib/core/config/server_config.dart:55`) | YouTube-style layout. |
| StashAppAndroidTV ([repo](https://github.com/damontecres/StashAppAndroidTV)) | v0.9.1, active | `ApiKey` only | Runs on phones, but its README says the UI "is not fully optimized for touch input". Uses a WebSocket subscription. |

## Why authentication decides it

Ether's plugin adapter forwards only a fixed set of request headers
(`frontendadapter/headers.go:26`), so `ApiKey` never reaches the plugin. It reads a credential
only from `Authorization: Bearer` or Basic (`frontendadapter/auth.go`). StashFlow is the only
candidate that can send Bearer.

That was necessary but, on Ether v0.3.14, not sufficient: Ether's tokens are tied to one surface
(`identity/grants.go`), and Connect apps could not issue one for a plugin adapter. Since v0.3.15
(#579) it can, so each person signs in with their own token in StashFlow's Bearer mode
([ADR-0002](../adr/0002-viewer-identity-from-ether.md)).

## Note

StashFlow's server address keeps any path you give it, and media notification art is fetched
in-app with the auth headers (`video_player_provider.dart`). Both still need confirming
against a real Stash in Phase 0.

## How StashFlow sends a search (read 2026-12-19, `20bdfc8`)

- Every GraphQL request gives up after 15 s (`graphqlRequestTimeout`,
  `lib/core/data/graphql/graphql_client.dart:25`), through an abortable deadline on the transport.
- The Scenes page's search box sends its words only when the search view closes, and only when
  they changed (`list_page_scaffold.dart`, `viewOnClose`); while typing it shows the search
  history, never a query. A changed sort or filter sends the same words again (`scene_list_provider.dart`).
- A list asks the next page only while the last one was full ("A short page is the last one"),
  not by `count` (`list_pagination.dart`): 40 a page on the Scenes page (`kDefaultPageSize`), 30 on
  a Studio's or Performer's Scenes grid, 24 for its preview strip (`entity_media_filter_scope.dart`).
