---
status: accepted (revised 2026-11-19 for Ether v0.3.15)
---

# Who is watching comes from Ether: each person signs in with an Ether token

Everything personal (Favourites, Watch history) is stored per Ether Viewer, and the plugin
never manages its own users or keys.

The Stash adapter is declared with `auth: "ether_token"`. Since Ether v0.3.15 (#579), Connect
apps lists a plugin adapter declared that way and issues each Viewer a sign-in token for its
surface (`plugin:<pluginID>:<adapterKey>`; `internal/admin/connect_apps.go` accepts adapters
whose auth is `ether_token` or `basic`). Each person pastes their own token into StashFlow,
which sends it in its Bearer mode as `Authorization: Bearer <token>`. That is the credential
form Ether's adapter reads (`internal/plugins/frontendadapter/auth.go`, `bearerCredential`).
Ether resolves the Viewer, applies that Viewer's library visibility, and passes the Viewer to
the plugin. A request without a valid token is refused with 401, so the library has a sign-in.

## History

The first version of this ADR (2026-11-18, against v0.3.14) recorded a single Viewer.
Ether's tokens are bound to one surface (`internal/identity/grants.go`), and Connect apps
then issued them only for built-in apps, so no token could reach a plugin adapter. The adapter
had to use `none_lan`, which gives every LAN request the one Viewer the owner picked. Storage
was keyed by Viewer from the start for exactly this change, so moving to `ether_token`
needs no data migration.

## Considered options

- **`none_lan`.** Rejected now that tokens exist: everyone on the home network becomes the
  same Viewer, with no sign-in.
- **Treat each distinct `ApiKey` as a person, with keys managed by the plugin.** Rejected: it
  duplicates Ether's identity system without its per-Viewer library visibility, and stores
  credentials in the plugin. Ether also drops the `ApiKey` header before the plugin sees it
  (`frontendadapter/headers.go`).
- **A PIN in the server path** (`/stash/<PIN>`, which StashFlow preserves). Rejected: a shared
  secret in a URL, made unnecessary by per-Viewer tokens.
