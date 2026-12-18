# Tickets log

What each ticket built, the seams to reuse, decisions, and anything left for later
(`docs/agents/implementer.md`). The log of the work before v1.0.0 is in the private history.

## #6 ThePornDB 02: ThePornDB key and a paced ThePornDB client (2026-12-18)

- **Built:** `src/theporndb/client.ts` (`createThePornDB`: REST, Bearer, `User-Agent` "Ether add-on
  (stash-apps)", `check` (`/auth/user`), `scenesOn(kind, date, page)` 25 a page and never past page
  400, `changes(type, from, page)`, `get(path, query)` with null for a 404; `Tpdb*` record types);
  `src/theporndb/key.ts` (secret `theporndbApiKey`, `readThePornDBKey`, `thePornDBFor(host, key)`,
  the card's Test connection, the Test button's note); `src/testing/fake-theporndb.ts`
  (`FakeThePornDB`, an HTTP-level fake on an injected clock: 422 past 25 a page, empty past 10,000,
  429 past 25 requests a minute or with `refuseAll`, `/changes`, hash and by-id lookups).
- **Seams to reuse:** `thePornDBFor(host, key)` for every caller; catch `ThePornDBError` with
  failure `paced` / `cooling_down` and return `continueInMs: error.retryInMs` (no timers in the guest).
  The fake's `received` / `receivedAt` show what was asked and when.
- **Decisions:** pace and cooldown share one KV value (`theporndb/pace`): one request every 3 s from
  the whole pool; a 429 cools down 60 s, doubling to an hour, reset by a success. No compare-and-set
  in KV, so two instances can share a slot. 401 is a rejected token; 403 and 5xx unreachable.
- **Manifest (permanent):** network `api.theporndb.net`, `cdn.theporndb.net`, `thumb.theporndb.net`;
  secret `theporndbApiKey`; integration card `theporndb` (catalog, scene, no logo, no status key
  written yet, `integration.theporndb.enabled` not read yet: the sync tickets should honour it).
