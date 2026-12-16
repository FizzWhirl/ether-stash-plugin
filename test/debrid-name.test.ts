// Version labels name the debrid service holding a torrent: Ether's `cachedBy` (v0.3.18, ether#704)
// when it sends it, else the owner's service (`DEBRID_NAME`).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEBRID_NAME, releaseDescription } from "../src/playback/choice.ts";
import { refreshCached, type Candidate } from "../src/playback/search.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const torrent = (extra: Partial<Candidate> = {}): Candidate => ({ title: "Some.Scene.2026.1080p.mp4", infoHash: "aa".repeat(20), cached: true, size: 2_000_000_000, ...extra });

describe("the debrid service in version labels", () => {
  it("is the first service Ether names, else the owner's", () => {
    assert.match(releaseDescription(torrent({ cachedBy: [{ id: "rd", name: "Real-Debrid" }, { id: "tb", name: "TorBox" }] })), / · Real-Debrid$/);
    assert.match(releaseDescription(torrent()), new RegExp(` · ${DEBRID_NAME}$`));
    assert.match(releaseDescription(torrent({ cachedBy: [{ id: "x" }] })), new RegExp(` · ${DEBRID_NAME}$`), "a service with no name");
  });

  it("is carried from a debrid_check answer, and dropped when the torrent is no longer cached", async () => {
    const host = new MemoryHost();
    let holds = true;
    (host as unknown as { sources: unknown }).sources = {
      resolve: (q: { infoHashes?: string[] }) => ({ candidates: (q.infoHashes ?? []).map((h) => ({ infoHash: h, cached: holds, ...(holds ? { cachedBy: [{ id: "pm", name: "Premiumize" }] } : {}) })) }),
    };
    const c = torrent({ cached: false });
    assert.equal(await refreshCached(host, [c]), true);
    assert.deepEqual(c.cachedBy, [{ id: "pm", name: "Premiumize" }]);
    assert.match(releaseDescription(c), / · Premiumize$/);
    holds = false;
    await refreshCached(host, [c]);
    assert.equal(c.cached, false);
    assert.equal(c.cachedBy, undefined);
  });
});
