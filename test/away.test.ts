// A lower resolution first when the viewer is away from home (`src/playback/away.ts`, 2026-11-25):
// a 4K release took longer to start over the home upload than StashFlow's player waits.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sceneToItem } from "../src/catalogue/item.ts";
import { AWAY_SETTING, AWAY_TTL_MS, capFirst, isAway } from "../src/playback/away.ts";
import { resolve } from "../src/playback/resolve.ts";
import type { Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { stashRoute } from "../src/stash/routes.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const NOW = 1_800_000_000_000;
const ID = "01a1ed63-d704-70ef-8609-fa13dadd57ea";
const UHD: Candidate = { title: "Scene 2160p", infoHash: "a".repeat(40), cached: true, resolution: 2160 };
const HD: Candidate = { title: "Scene 1080p", infoHash: "b".repeat(40), cached: true, resolution: 1080 };
const SD: Candidate = { title: "Scene 480p", infoHash: "c".repeat(40), cached: true, resolution: 480 };

async function setUp(settings: Record<string, unknown> = {}) {
  const host = new MemoryHost();
  (host as unknown as { settings: unknown }).settings = { get: () => settings };
  await new ReleaseStore(host).update(ID, () => ({ releases: [UHD, HD, SD], checkedAt: NOW }));
  const item = sceneOf(ID);
  // Ether's answer to the adapter's Viewer: the Scenes their Rules leave visible (`ether.rule`).
  const ether = etherBrowse([item]);
  (host as unknown as { kinds: unknown }).kinds = { ...host.kinds, browse: ether.browse };
  return { host, item, ether };
}
const sceneOf = (id: string) => sceneToItem({ ...FakeStashDB.scene(1, NOW), id }, true);
/** A StashDB id no test Scene has: `n` in its last group. */
const idOf = (n: number) => `01a1ed63-d704-70ef-8609-${n.toString(16).padStart(12, "0")}`;
const TAILSCALE = "http://media.tail0000.ts.net:32720";
const stream = (host: MemoryHost, origin: string, id = ID) =>
  stashRoute(host, { method: "GET", path: `/scene/${id}/stream`, headers: { "X-Ether-Origin": origin, "X-Ether-Viewer": "7" } });
/** What the plugin keeps of Plays from away: its storage keys, and their bytes. */
const kept = (host: MemoryHost) => {
  const keys = host.kv.list("away/") as string[];
  return { keys: keys.length, bytes: keys.reduce((sum, k) => sum + String(host.kv.get(k) ?? "").length, 0) };
};
const order = async (host: MemoryHost, item: unknown, now = NOW) =>
  ((await resolve(host, { item } as never, now)) as { sources: { release: { candidate: Candidate } }[] }).sources.map((s) => s.release.candidate.resolution);

describe("away from home", () => {
  it("tells home addresses from away ones", () => {
    for (const home of ["http://192.168.1.10:32720", "http://10.0.0.2", "http://172.20.1.1", "http://127.0.0.1:32720", "http://mac.local:32720", "http://[::1]:32720", "http://[fd12:3456::1]:32720", "http://[fc00::1]", "http://[fe80::1]:32720"]) assert.equal(isAway(home), false, home);
    for (const away of ["http://media.tail0000.ts.net:32720", "http://100.64.0.10:32720", "https://media.example.com", "https://fdroid.example.com", "https://fcmedia.example.com:32720", "http://[2001:db8::1]:32720", "http://[fd::1]"]) assert.equal(isAway(away), true, away);
    assert.equal(isAway(null), false, "no address: as at home");
  });

  it("puts releases at or below the cap first, the rest after as a fall-back", () => {
    assert.deepEqual(capFirst([UHD, HD, SD], 1080).map((c) => c.resolution), [1080, 480, 2160]);
    assert.deepEqual(capFirst([UHD, HD], 0).map((c) => c.resolution), [2160, 1080], "no cap: as ranked");
  });

  it("plays 1080p first for a Scene streamed through Tailscale, the best at home", async () => {
    const { host, item } = await setUp();
    await stream(host, "http://media.tail0000.ts.net:32720");
    assert.deepEqual(await order(host, item, Date.now()), [1080, 480, 2160]);
    const home = await setUp();
    await stream(home.host, "http://192.168.1.10:32720");
    assert.deepEqual(await order(home.host, home.item, Date.now()), [2160, 1080, 480]);
  });

  it("follows the owner's cap, and forgets an away Play after a minute", async () => {
    const { host, item } = await setUp({ [AWAY_SETTING]: "720" });
    await stream(host, "http://100.64.0.10:32720");
    assert.deepEqual(await order(host, item, Date.now()), [480, 2160, 1080]);
    // A second Play within 15 minutes reads as the first failing (`resolve.ts`), so a fresh Scene.
    const later = await setUp({ [AWAY_SETTING]: "720" });
    await stream(later.host, "http://100.64.0.10:32720");
    assert.deepEqual(await order(later.host, later.item, Date.now() + AWAY_TTL_MS + 1000), [2160, 1080, 480], "a minute on, as at home");
    const none = await setUp({ [AWAY_SETTING]: "0" });
    await stream(none.host, "http://100.64.0.10:32720");
    assert.deepEqual(await order(none.host, none.item, Date.now()), [2160, 1080, 480], "the best, as at home");
  });

  // #207: a key for each Scene asked for from away, written before Ether had checked the Scene,
  // let any Viewer use up the plugin's 10,000 storage keys with made-up ids.
  it("keeps nothing for a Scene the Viewer cannot see, or one that does not exist", async () => {
    const { host, item, ether } = await setUp();
    for (let n = 1; n <= 30; n++) await stream(host, TAILSCALE, idOf(n));
    assert.deepEqual(kept(host), { keys: 0, bytes: 0 }, "made-up Scene ids");
    ether.rule = () => false;
    await stream(host, TAILSCALE);
    assert.deepEqual(kept(host), { keys: 0, bytes: 0 }, "a Scene the Viewer's Rules hide");
    assert.deepEqual(await order(host, item, Date.now()), [2160, 1080, 480], "and its Play is not capped by them");
  });

  it("caps a Play from away right after one whose look-up of the Scene failed", async () => {
    const { host, item, ether } = await setUp();
    // The same `kinds` object: it is what holds an instance's memory (`instance-memory.ts`).
    const kinds = host.kinds as unknown as { browse: unknown };
    kinds.browse = () => {
      throw new Error("plugins: kinds.browse: context deadline exceeded");
    };
    await stream(host, TAILSCALE);
    assert.deepEqual(kept(host), { keys: 0, bytes: 0 }, "nothing noted while Ether did not answer");
    kinds.browse = ether.browse;
    await stream(host, TAILSCALE);
    assert.deepEqual(await order(host, item, Date.now()), [1080, 480, 2160], "the next Play, seconds later, is capped");
  });

  it("looks a Scene up once in 20 seconds when Ether answered that the Viewer cannot see it", async () => {
    const { host, item, ether } = await setUp();
    ether.rule = () => false;
    await stream(host, TAILSCALE);
    ether.rule = () => true;
    await stream(host, TAILSCALE);
    assert.deepEqual(await order(host, item, Date.now()), [2160, 1080, 480], "not noted until its 20 s are over");
  });

  it("keeps every Play from away in one stored record of a bounded size", async () => {
    const { host, item } = await setUp();
    const others = Array.from({ length: 400 }, (_, n) => sceneOf(idOf(n + 1)));
    (host as unknown as { kinds: unknown }).kinds = { ...host.kinds, browse: etherBrowse([item, ...others]).browse };
    await stream(host, TAILSCALE);
    for (const other of others) await stream(host, TAILSCALE, other.id);
    const { keys, bytes } = kept(host);
    assert.equal(keys, 1, "one key, however many Scenes");
    assert.ok(bytes < 8 * 1024, `${bytes} bytes for 401 Scenes within a minute`);
    await new ReleaseStore(host).update(others[399]!.id, () => ({ releases: [UHD, HD, SD], checkedAt: NOW }));
    assert.deepEqual(await order(host, others[399], Date.now()), [1080, 480, 2160], "the latest Scene is still capped");
  });

  it("drops a Play from away out of the record once its minute is over", async () => {
    const { host, item } = await setUp();
    const other = sceneOf(idOf(1));
    (host as unknown as { kinds: unknown }).kinds = { ...host.kinds, browse: etherBrowse([item, other]).browse };
    const realNow = Date.now;
    try {
      await stream(host, TAILSCALE);
      const one = kept(host).bytes;
      Date.now = () => realNow() + AWAY_TTL_MS + 1000;
      await stream(host, TAILSCALE, other.id);
      assert.equal(kept(host).bytes, one, "the first Scene's note made way for the second's");
    } finally {
      Date.now = realNow;
    }
  });
});
