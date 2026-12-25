// Set-up's last two steps, Connect an app and Play a Scene, done by any supported app: Vela, which
// reaches Ether's library and never the adapter, and Kodi, whose add-on reports no play. Through
// Ether's own routes: the event delivery, the adapter and `resolve`; what is read is the Status
// page's checklist and the set-up wizard's own tests.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { KIND } from "../src/catalogue/kind.ts";
import { rank, type Candidate } from "../src/playback/search.ts";
import { ReleaseStore } from "../src/playback/store.ts";
import { ADAPTER_PREFIX, handle } from "../src/plugin.ts";
import { STATUS_PAGE, type StatusPage } from "../src/status/page.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";
import { failSetupRead } from "./status-helpers.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));


const SCENE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const itemOf = (id: string) => ({ id, level: "scene", playable: true, title: "Corrupting Abstinence", fields: { stashId: id, duration: 1200 } });

/** An install holding two Scenes, the first with a Release that plays. */
async function install(): Promise<MemoryHost> {
  const h = new MemoryHost();
  h.origin = "http://192.168.1.20:32720";
  (h.kinds as { browse?: unknown }).browse = (kind: string, q: never) => etherBrowse(h.storedItems(KIND)).browse(kind, q);
  await h.kinds!.upsert(KIND, [itemOf(SCENE), itemOf(OTHER)] as never);
  restartInstanceForTest(h);
  const release = { title: "Corrupting Abstinence 1080p", infoHash: "a".repeat(40), cached: true, protocol: "torrent", source: "torrent" } as unknown as Candidate;
  await new ReleaseStore(h).update(SCENE, () => ({ releases: rank([release]), checkedAt: Date.now(), searchedAt: Date.now(), cacheCheckedAt: Date.now() }));
  return h;
}

const post = async (h: MemoryHost, path: string, body: unknown, headers = {}) => {
  const answer = (await handle({ method: "POST", path, headers, body }, h)).body;
  return (typeof answer === "string" ? JSON.parse(answer) : answer) as Record<string, any>;
};
const step = async (h: MemoryHost, key: string) => ((await handle({ method: "GET", path: STATUS_PAGE }, h)).body as unknown as StatusPage).data.setup.find((r) => r.key === key)?.value;
const wizard = async (h: MemoryHost, name: "connected" | "play") => (await post(h, `/ether/v1/setup/${name}`, {})).ok as boolean;

const watched = (source: string, id = SCENE, name = "viewer.watch.progress") => ({
  events: [{ id: "e1", name, payload: { viewerId: 1, itemRef: `pk:community.fizzwhirl.stash-apps:${KIND}:${id}`, source, surface: "vela" } }],
});
const kodi = (h: MemoryHost, id: string) => post(h, `${ADAPTER_PREFIX}/graphql`, { query: "query findScene($id: ID) { findScene(id: $id) { id title paths { stream screenshot } } }", variables: { id } }, { "X-Ether-Viewer": "7" });
const kodiLists = (h: MemoryHost) => post(h, `${ADAPTER_PREFIX}/graphql`, { query: "query findScenes($filter: FindFilterType) { findScenes(filter: $filter) { count scenes { id title } } }", variables: { filter: { page: 1, per_page: 25 } } }, { "X-Ether-Viewer": "7" });
const resolved = (h: MemoryHost, id: string) => post(h, `/ether/v1/kinds/${KIND}/resolve`, { item: { id, level: "scene", title: "Corrupting Abstinence", fields: { stashId: id, duration: 1200 } } });

describe("set-up's last two steps with Vela", () => {
  it("a Play in Vela does both: it signs in to Ether, never to the add-on", async () => {
    const h = await install();
    assert.equal(await wizard(h, "connected"), false);
    assert.equal(await wizard(h, "play"), false);
    assert.deepEqual((await post(h, "/ether/event", watched("playback"))).ack, ["e1"]);
    assert.equal(await step(h, "stashflow"), "Done");
    assert.equal(await step(h, "play"), "Done");
    assert.equal(await wizard(h, "connected"), true);
    assert.equal(await wizard(h, "play"), true);
  });

  it("a Scene marked watched, or an imported history, is not a Play", async () => {
    for (const source of ["manual", "import", "plugin"]) {
      const h = await install();
      assert.deepEqual((await post(h, "/ether/event", watched(source, SCENE, "viewer.watch.watched"))).ack, ["e1"]);
      assert.equal(await wizard(h, "play"), false, source);
    }
  });
});

describe("set-up's last two steps with Kodi", () => {
  it("connects with its first list, and plays when Ether is handed what it asked to play", async () => {
    const h = await install();
    await kodiLists(h);
    assert.equal(await wizard(h, "connected"), true);
    assert.equal(await wizard(h, "play"), false, "a list is not a Play");
    assert.match(String((await kodi(h, SCENE)).data.findScene.paths.stream), /^http:\/\/192\.168\.1\.20/);
    assert.equal(await wizard(h, "play"), false, "asked for, not found yet");
    assert.equal((await resolved(h, SCENE)).sources.length, 1);
    assert.equal(await wizard(h, "play"), true);
    assert.equal(await step(h, "play"), "Done");
  });

  it("a Scene with nothing to play, or one Ether resolves for something else, is not a Play", async () => {
    const h = await install();
    await kodi(h, OTHER);
    await resolved(h, OTHER);
    await resolved(h, SCENE);
    assert.equal(await wizard(h, "play"), false);
  });

  for (const half of ["asks to play", "is handed what it asked for"] as const) {
    it(`keeps every step done when the read of them fails once as Kodi ${half}`, async () => {
      const h = await install();
      await kodi(h, SCENE);
      await post(h, `${ADAPTER_PREFIX}/graphql`, { query: "query Version { version { version } }" }, { "X-Ether-Viewer": "7" });
      restartInstanceForTest(h);
      const had = JSON.parse((await h.kv.get("setup/progress"))!);
      failSetupRead(h);
      if (half === "asks to play") await kodi(h, OTHER);
      else await resolved(h, SCENE);
      for (const [name, value] of Object.entries(had)) if (name !== "kodiScene") assert.equal(JSON.parse((await h.kv.get("setup/progress"))!)[name], value, name);
      assert.equal(await step(h, "stashflow"), "Done");
    });
  }

  it("costs nothing once a Play is recorded", async () => {
    const h = await install();
    await kodi(h, SCENE);
    await resolved(h, SCENE);
    await kodi(h, SCENE);
    let reads = 0;
    const get = h.kv.get.bind(h.kv);
    h.kv.get = (key: string) => {
      if (key === "setup/progress") reads++;
      return get(key);
    };
    await kodi(h, SCENE);
    await resolved(h, SCENE);
    assert.equal(reads, 0);
  });
});

describe("the steps' words", () => {
  const steps = manifest.ether.contributes.setup.steps as { key: string; body: string }[];
  const body = (key: string) => steps.find((s) => s.key === key)!.body;

  it("name every app, and tell nobody to skip the Play", async () => {
    assert.match(body("stashflow"), /StashFlow: add it as a server\. Kodi: see \[Connecting Kodi\]\([^)]*#connecting-kodi\)\. Vela/);
    assert.doesNotMatch(body("play"), /StashFlow|skip/);
    assert.match((await post(await install(), "/ether/v1/setup/connected", {})).detail, /StashFlow, Kodi or Vela/);
  });

  it("stay within the 200 characters a set-up text may have", () => {
    for (const s of steps) {
      const read = s.body.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
      assert.ok(read.length <= 200, `${s.key}: ${read.length}`);
    }
  });
});
