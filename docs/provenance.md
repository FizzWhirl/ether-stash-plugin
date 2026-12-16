# Code copied from ether-romm-plugin

Per plan decision D13, shared plumbing is copied now and may be extracted into a shared package
later. Every copied file is listed here with its source, so a later extraction or a fix
backported from either side knows exactly what to compare.

**Source:** `ether-romm-plugin`, commit `80d73db` (2026-11-19), from `hosted/`. Copied from the
commit, not the working tree, which had uncommitted changes outside `hosted/` at the time.

| File here | Copied from | Changes |
|---|---|---|
| `scripts/build.mjs` | `hosted/scripts/build.mjs` | Banner names this project and `src/entry.ts` |
| `test/buildgate.test.ts` | `hosted/test/buildgate.test.ts` | None |
| `src/host.ts` | `hosted/src/host.ts` | None |
| `src/http.ts` | `hosted/src/http.ts` | None |
| `src/qs.ts` | `hosted/src/qs.ts` | None |
| `src/budget.ts` | `hosted/src/intake/budget.ts` | Imports point at `./host.ts` and `./limits.ts`. Still contains RomM-specific helpers (download sizing); prune when Phase 2 settles what playback needs |
| `src/sources/bytes.ts` | `hosted/src/sources/bytes.ts` | None |
| `src/testing/digest.ts` | `hosted/src/testing/digest.ts` | None |
| `src/testing/memory-host.ts` | `hosted/src/testing/memory-host.ts` | Imports `unsafeMemberName` from `./archive-names.ts` instead of `../sources/blob.ts` |
| `src/testing/archive-names.ts` | `unsafeMemberName` from `hosted/src/sources/blob.ts` | Only that function |
| `tsconfig.json` | `hosted/tsconfig.json` | The comment no longer claims Ether bundles the source itself (it loads `dist/plugin.js`); `scripts/**/*.ts` in `include` again since 2026-11-29 (a stale script went unnoticed without it) |

**Written fresh, following the RomM approach:** `src/plugin.ts` (router, error envelopes, object
bodies for routes Ether parses, blob responses without a body), `src/entry.ts`, `src/limits.ts`
(sized for this add-on), `manifest.json`, `package.json`, `test/plugin.test.ts`,
`test/manifest.test.ts`.

**Copied for reference, not run:** `docs/research/stashbox-schema.graphql` is stash-box's GraphQL
schema (github.com/stashapp/stash-box at `96fb033`, MIT License, Copyright (c) 2019 stashapp).
