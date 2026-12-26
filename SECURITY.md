# Security

## Reporting a problem

Please report security problems privately through GitHub's
[private vulnerability reporting](https://github.com/FizzWhirl/ether-adult-scenes-plugin/security/advisories/new),
not in a public issue. Include the add-on and Ether versions, what an attacker could do, and how to
reproduce it. You should hear back within a week.

## Supported versions

Only the latest release is supported, on the Ether version its release notes name.

## In scope

- The credentials the add-on holds, which Ether keeps as secrets: the StashDB API key, which must
  reach only stashdb.org, and the ThePornDB API token, which must reach only theporndb.net.
- What the Stash server (a frontend adapter) lets someone on the network reach. Viewers reach it
  only through Ether's own authentication (a token from Ether's **Connect apps**).
- Any request to a host outside `permissions.network` in `manifest.json`, which Ether should refuse.

Problems in Ether itself belong in [Ether's repository](https://github.com/braedonsaunders/ether/security).
