# Security

## Reporting a problem

Please report security problems privately through GitHub's
[private vulnerability reporting](https://github.com/FizzWhirl/ether-stash-plugin/security/advisories/new),
not in a public issue. Include the add-on and Ether versions, what an attacker could do, and how to
reproduce it. You should hear back within a week.

## Supported versions

Only the latest release is supported, on the Ether version its release notes name.

## In scope

- The credential the add-on holds: the StashDB API key, which Ether keeps as a secret and which
  must reach only stashdb.org.
- What the Stash server (a frontend adapter) lets someone on the network reach. Viewers reach it
  only through Ether's own authentication (a token from Ether's **Connect apps**).
- Any request to a host outside `permissions.network` in `manifest.json`, which Ether should refuse.

Problems in Ether itself belong in [Ether's repository](https://github.com/braedonsaunders/ether/security).
