// The runtime limits this plugin declares in `manifest.json` (`ether.runtime.limits`).
//
// Ether starts a hosted plugin at a 32 MiB heap and a short deadline unless the manifest asks
// for more by number (`runtimeLimitsWithCeilings`, `internal/plugins/runtime_limits.go`), and
// clamps every request to the owner's ceilings. `test/manifest.test.ts` fails if this object and
// the manifest disagree, so code that budgets against these numbers cannot drift from what
// Ether was asked for.
//
// Sized for what the plugin does, not copied from the RomM plugin: it fetches JSON from StashDB
// and an addon or two, and never downloads media or opens archives.
//
// | Limit         | Why this size                                                            |
// |---------------|--------------------------------------------------------------------------|
// | `memoryBytes` | Scene pages of 100 and per-batch publish arrays, with room for growth    |
// | `deadline`    | The first StashDB import is ~11,300 requests at 1/s, about 3 h, as a job |
// | `unitBudget`  | Effectively unbounded for a job; viewer paths are clamped by Ether      |
// | `fetchBytes`  | The largest response is one GraphQL page, well under 16 MiB              |

const MiB = 1024 ** 2;

export const DECLARED_LIMITS = {
  memoryBytes: 256 * MiB,
  deadline: "6h",
  unitBudget: 400_000_000_000,
  fetchBytes: 16 * MiB,
  /**
   * Instances Ether may run at once (v0.3.16 #620, at most 4). One instance meant one slow call
   * (a 30 s image download) held up every StashFlow request behind it (2026-11-20). In-memory
   * caches (names, cursors, image refs) are per instance; storage is shared.
   */
  poolSize: 4,
} as const;
