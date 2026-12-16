// StashFlow's plays and ratings mirrored into Ether's own stores, and Ether's shown back
// (`stash/viewer-state.ts`, ether lab after v0.3.20, 2026-11-25).

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { KindItemState } from "../src/host.ts";
import { merged, ViewerState, type EtherState } from "../src/stash/viewer-state.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

function ether(states: KindItemState[] = []) {
  const calls: string[] = [];
  const e: EtherState = {
    state: async (ids) => (calls.push(`state ${ids.length}`), states.filter((s) => ids.includes(s.id))),
    played: async (id) => void calls.push(`played ${id}`),
    rate: async (id, r) => void calls.push(`rate ${id} ${r}`),
  };
  return { e, calls };
}

describe("plays and ratings in Ether's stores", () => {
  it("records a StashFlow play and rating in Ether too, and nothing else", async () => {
    const { e, calls } = ether();
    const s = new ViewerState(new MemoryHost().kv, "7", e);
    await s.update("a", (w) => ({ ...w, plays: (w.plays ?? 0) + 1, playedAt: 1 }));
    await s.update("a", (w) => ({ ...w, rating: 80 }));
    await s.update("a", (w) => ({ ...w, resume: 300 }));
    await s.update("a", (w) => ({ ...w, o: 1 }));
    await s.update("a", (w) => ({ ...w, rating: undefined }));
    assert.deepEqual(calls, ["played a", "rate a 8", "rate a 0"]);
  });

  it("shows a play or rating made in an Ether app in StashFlow", async () => {
    const at = Date.parse("2026-11-25T01:00:00Z");
    const { e } = ether([{ id: "a", playCount: 3, lastPlayedAt: at, favorite: false, rating: 7 }]);
    const s = new ViewerState(new MemoryHost().kv, "7", e);
    await s.update("a", (w) => ({ ...w, plays: 1, playedAt: at - 1000, resume: 42 }));
    const st = (await s.scenes(["a", "b"])).get("a")!;
    assert.deepEqual([st.play_count, st.last_played_at, st.rating100, st.resume_time], [3, "2026-11-25T01:00:00.000Z", 70, 42]);
    assert.equal((await s.scenes(["b"])).get("b")!.play_count, 0);
  });

  it("keeps the add-on's own rating over Ether's, and carries on when Ether does not answer", async () => {
    assert.equal(merged({ rating: 60 }, { id: "a", playCount: 0, favorite: false, rating: 9 }).rating100, 60);
    const broken: EtherState = { state: async () => Promise.reject(new Error("down")), played: async () => Promise.reject(new Error("down")), rate: async () => undefined };
    const s = new ViewerState(new MemoryHost().kv, "7", broken);
    await s.update("a", (w) => ({ ...w, plays: 1 }));
    assert.equal((await s.scenes(["a"])).get("a")!.play_count, 1);
  });
});
