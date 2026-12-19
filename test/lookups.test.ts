// Lookups (`src/lookups/`): the shared cases (`src/testing/lookup-cases.ts`) run against each
// adapter, ThePornDB's over the ThePornDB fake; and the asks' storage, at most `MAX_ASKS`.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ASK_PREFIX, MAX_ASKS } from "../src/lookups/lookups.ts";
import { LOOKUP_T0, lookupCases, type LookupScene } from "../src/testing/lookup-cases.ts";
import { tpdbScene, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { runBackgroundWork, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import type { TpdbScene, TpdbSite } from "../src/theporndb/client.ts";
import { askThePornDB } from "../src/theporndb/on-demand.ts";

const site = (n: number, name: string): TpdbSite => ({ uuid: tpdbUuid(n, 1), id: n, parent_id: null, network_id: null, name, url: null });
const harbour = site(41, "Harbour Pictures");
const dawn = site(42, "Dawn Studio");
const performer = { id: tpdbUuid(9, 2), _id: 9, name: "Ava Lune", disambiguation: null, aliases: [], extras: { gender: "Female", birthday: null } };

function tpdbOf(s: LookupScene): TpdbScene {
  return {
    ...tpdbScene(s.n, s.date, LOOKUP_T0 - 86_400_000),
    title: s.title,
    created: `${s.date}T12:00:00.000000Z`,
    site: s.studio === "harbour" ? harbour : dawn,
    performers: s.withPerformer ? [{ id: tpdbUuid(500 + s.n, 3), _id: 500 + s.n, name: "Ava Lune", parent: performer }] : [],
    duration: 1800,
  };
}

lookupCases("ThePornDB", (world) => {
  const w = thePornDBInstall();
  w.tpdb.scenes = world.map(tpdbOf);
  w.tpdb.sites = [harbour, dawn];
  w.tpdb.performers = [performer];
  return {
    w,
    ids: { harbour: `tpdb-${harbour.uuid}`, dawn: `tpdb-${dawn.uuid}`, performer: `tpdb-${performer.id}` },
    requests: () => w.tpdb.received.length,
    pagesAsked: () => w.tpdb.received.map((r) => new URL(r.url)).filter((u) => u.pathname === "/scenes" && !u.searchParams.has("q")).map((u) => Number(u.searchParams.get("page"))),
    slow: (on) => void (w.tpdb.slowMs = on ? 60_000 : 0),
  };
});

describe("Lookups' asks in storage", () => {
  it(`keeps at most ${MAX_ASKS} asks, the oldest done one forgotten first`, withClock(LOOKUP_T0, async () => {
    const w = thePornDBInstall();
    // A thousand asks fetched in the last days, the oldest first, and some new ones left after them.
    for (let i = 0; i < MAX_ASKS; i++) {
      const at = Date.now() - 3 * 86_400_000 + i * 60_000;
      await w.h.kv.put(`${ASK_PREFIX}theporndb/search/done${i}`, JSON.stringify({ v: 1, ask: { kind: "search", term: `done ${i}` }, askedAt: at, doneAt: at }));
    }
    for (const term of ["first new", "second new", "third new"]) assert.ok(await askThePornDB(w.h, { kind: "search", term }, Date.now()));
    await runBackgroundWork(w);
    const keys = w.h.kv.list(ASK_PREFIX) as string[];
    assert.ok(keys.length <= MAX_ASKS, `${keys.length} asks kept`);
    for (const i of [0, 1, 2]) assert.ok(!keys.includes(`${ASK_PREFIX}theporndb/search/done${i}`), `the oldest done ask ${i} forgotten`);
    assert.ok(keys.includes(`${ASK_PREFIX}theporndb/search/done3`), "the next oldest kept");
    assert.equal(keys.filter((k) => !k.includes("/done")).length, 3, "the new asks kept, and fetched");
  }));
});
