// The script Ether's hosted runtime loads.
//
// **Not an ES module.** Ether evaluates the entry in QuickJS and probes for a global `handle`
// (`internal/plugins/wasm/js.go`); a top-level `export` is a syntax error there. The build bundles
// this file as an IIFE, and `scripts/build.mjs` refuses a bundle that exports or that does not
// assign the global. Copied in approach from ether-romm-plugin (docs/provenance.md).

import { handle } from "./plugin.ts";

(globalThis as unknown as { handle: typeof handle }).handle = handle;
