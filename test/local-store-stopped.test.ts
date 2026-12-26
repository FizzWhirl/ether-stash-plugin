// A Local file moved from one Scene to another while the plugin is stopped (or storage fails) at any of
// its writes: the file is always one Scene's, and moving it again ends as it would have.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { LocalFileStore, type LocalFileRecord } from "../src/local/store.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const [FROM, TO] = ["tpdb-0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f60", "0193a6c2-6a4f-7c11-9e0a-3b2c1d4e5f61"];
const record = (state: "identified" | "missing", sceneId: string) =>
  ({ root: "/Volumes/media", path: "a.mp4", size: 1, state, seenAt: 0, sceneId, matchedBy: "fingerprint", matched: { title: "A" } }) as LocalFileRecord;

describe("A Local file's record", () => {
  for (const [what, before, after] of [
    ["to another Scene", record("identified", FROM), record("identified", TO)],
    ["to another Scene while Missing", record("missing", FROM), record("missing", TO)],
    ["to Missing", record("identified", FROM), record("missing", FROM)],
  ] as const) {
    it(`moved ${what} is in the library whichever write fails`, async () => {
      for (let failing = 1; failing <= 4; failing++) {
        const { kv } = new MemoryHost({ sources: {} });
        const store = new LocalFileStore(kv);
        await store.put(before);
        let writes = 0;
        const stopping = new Proxy(kv, {
          get: (on, name) =>
            name === "put" || name === "delete"
              ? (...args: [string, string]) => {
                  if (++writes >= failing) throw new Error("stopped");
                  return (on[name] as (...a: unknown[]) => unknown).apply(on, args);
                }
              : (Reflect.get(on, name) as () => unknown).bind(on),
        });
        await new LocalFileStore(stopping).put(after).catch(() => undefined);
        const files = [...(await store.inLibraryFor(FROM)), ...(await store.inLibraryFor(TO))];
        assert.equal(files.length, 1, `stopped at write ${failing}`);
        await store.put(after);
        assert.equal((await store.inLibraryFor(after.sceneId!)).length, 1);
      }
    });
  }
});
