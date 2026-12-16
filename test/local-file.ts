// A Local file found the way Ether would find it, for tests of other jobs that meet Scenes with
// Local files: the owner picks a folder holding the file, and the scan job reads it (probe, MD5,
// name Match) and writes its Scene. Not a test file itself.

import { localScanStep } from "../src/local/scan.ts";
import type { StashDB } from "../src/stashdb/client.ts";
import type { MemoryHost } from "../src/testing/memory-host.ts";

const ROOT = "/own";

/**
 * Put a video at `path` in a folder picked in Ether and scan it with `db`. The host's
 * `media.probe` is the folders fake's only during the scan.
 */
export async function scanLocalFile(host: MemoryHost, db: StashDB, path: string, durationSec: number, now = Date.now()): Promise<void> {
  host.fakeFolders.tree[ROOT] = { [path]: { size: 1_000_000_000, mtime: 1_732_000_000, md5: "9e107d9d372bb6826bd81d3542a419d6", video: { durationSec, width: 1920, height: 1080 } } };
  const h = host as unknown as { media?: unknown };
  const media = h.media;
  h.media = { probe: host.fakeFolders.probe };
  try {
    for (let i = 0; i < 50; i++) if ((await localScanStep(host, { stashdb: db, now: () => now })).done) return;
    throw new Error("the scan did not finish");
  } finally {
    h.media = media;
  }
}
