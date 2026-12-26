// StashFlow's Studios, Performers and Tags tabs on a ThePornDB-only install: answered live from
// ThePornDB within the Viewer's request (its `/sites`, `/performers`, `/tags`), never an error,
// driven through `handle` with the ThePornDB fake over the host's HTTP and the clock mocked.

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import { API_KEY_SECRET } from "../src/stashdb/key.ts";
import { PACE_KEY, VIEWER_WAIT_KEY } from "../src/theporndb/client.ts";
import { FakeThePornDB, tpdbUuid } from "../src/testing/fake-theporndb.ts";
import { STASH_GRAPHQL, stashGraphQL, thePornDBInstall, withClock } from "../src/testing/theporndb-install.ts";
import { handle } from "../src/plugin.ts";
import type { TpdbPerformer, TpdbSite, TpdbTag } from "../src/theporndb/client.ts";

const T0 = Date.parse("2026-12-19T10:00:00Z");

const site = (n: number, name: string, extra: Partial<TpdbSite> = {}): TpdbSite => ({
  uuid: tpdbUuid(n, 1), id: n, parent_id: null, network_id: null, name, short_name: name, url: `https://${name.toLowerCase().replace(/\W/g, "")}.com`, logo: null, ...extra,
});
const performer = (n: number, name: string, extra: Partial<TpdbPerformer> = {}): TpdbPerformer => ({
  id: tpdbUuid(n, 2), _id: n, name, disambiguation: null, aliases: [], image: null, extras: { gender: "Female", birthday: null }, ...extra,
});
const tag = (n: number, name: string): TpdbTag => ({ id: n, uuid: tpdbUuid(n, 4), name });

const brazzers = site(10, "Brazzers", { logo: "https://cdn.theporndb.net/sites/10/logo.png" });
const exxtra = site(11, "Brazzers Exxtra", { parent_id: 10, network_id: 10, parent: brazzers, network: brazzers });
const vixen = site(12, "Vixen");
const sites = [brazzers, exxtra, vixen, ...Array.from({ length: 30 }, (_, i) => site(100 + i, `Site ${String(i).padStart(2, "0")}`))];

const adriana = performer(1, "Adriana Chechik", { aliases: ["Adriana"], image: "https://thumb.theporndb.net/performers/1.jpg", extras: { gender: "Female", birthday: "1991-11-04" } });
const isiah = performer(2, "Isiah Maxwell", { extras: { gender: "Male", birthday: null } });
const tags = [tag(1, "Anal"), tag(2, "Blonde"), tag(3, "Threesome")];

function install() {
  const w = thePornDBInstall(new FakeThePornDB(() => Date.now()));
  w.tpdb.sites = sites;
  w.tpdb.performers = [adriana, isiah];
  w.tpdb.tags = tags;
  return w;
}

const STUDIOS = `query FindStudios($filter: FindFilterType, $studio_filter: StudioFilterType) {
  findStudios(filter: $filter, studio_filter: $studio_filter) { count studios { id name image_path url urls aliases favorite rating100 scene_count
    created_at updated_at details parent_studio { id name image_path } child_studios { id name } stash_ids { endpoint stash_id } } } }`;

describe("StashFlow's lists on a ThePornDB-only install", () => {
  it("lists Studios from ThePornDB, with their logos, parents and count", withClock(T0, async () => {
    const w = install();
    const data = await stashGraphQL(w, "FindStudios", STUDIOS, { filter: { page: 1, per_page: 25, sort: "name", direction: "ASC" } });
    const found = data.findStudios as { count: number; studios: Record<string, any>[] };
    assert.equal(found.count, sites.length);
    assert.equal(found.studios.length, 25);
    const first = found.studios[0]!;
    assert.equal(first.id, `tpdb-${brazzers.uuid}`);
    assert.equal(first.name, "Brazzers");
    assert.equal(first.image_path, "https://cdn.theporndb.net/sites/10/logo.png");
    assert.equal(first.url, "https://brazzers.com");
    assert.equal(typeof first.created_at, "string");
    assert.equal(first.favorite, false);
    assert.deepEqual(found.studios[1]!.parent_studio, { __typename: "Studio", id: `tpdb-${brazzers.uuid}`, name: "Brazzers", image_path: "https://cdn.theporndb.net/sites/10/logo.png" });
  }));

  it("asks ThePornDB nothing for a page it answered a moment ago, on any instance", withClock(T0, async () => {
    const w = install();
    const page = { filter: { page: 1, per_page: 25 } };
    await stashGraphQL(w, "FindStudios", STUDIOS, page);
    const asked = w.tpdb.received.length;
    assert.equal(asked, 1);
    mock.timers.setTime(Date.now() + 60_000);
    const again = (await stashGraphQL(w, "FindStudios", STUDIOS, page)).findStudios as { count: number; studios: unknown[] };
    assert.equal(again.studios.length, 25);
    assert.equal(w.tpdb.received.length, asked, "the kept answer");
    await stashGraphQL(w, "FindStudios", STUDIOS, { filter: { page: 2, per_page: 25 } });
    assert.equal(w.tpdb.received.length, asked + 1, "the next page is asked");
  }));

  it("searches Performers by name, with their pictures, birth dates and genders as listed", withClock(T0, async () => {
    const w = install();
    const query = `query FindPerformers($filter: FindFilterType, $performer_filter: PerformerFilterType) {
      findPerformers(filter: $filter, performer_filter: $performer_filter) { count performers { id name alias_list gender birthdate image_path favorite scene_count created_at tags { id } } } }`;
    const data = await stashGraphQL(w, "FindPerformers", query, { filter: { q: "adriana", page: 1, per_page: 40 } });
    const found = data.findPerformers as { count: number; performers: Record<string, unknown>[] };
    assert.equal(found.count, 1);
    const picked = found.performers.map((p) => Object.fromEntries(["id", "name", "alias_list", "gender", "birthdate", "image_path", "favorite", "scene_count", "created_at", "tags"].map((k) => [k, p[k]])));
    assert.deepEqual(picked, [{
      id: `tpdb-${adriana.id}`, name: "Adriana Chechik", alias_list: ["Adriana"], gender: "FEMALE", birthdate: "1991-11-04",
      image_path: "https://thumb.theporndb.net/performers/1.jpg", favorite: false, scene_count: 0, created_at: "2000-01-01T00:00:00Z", tags: [],
    }]);
    assert.match(w.tpdb.received[0]!.url, /\/performers\?q=adriana&page=1&per_page=25$/);
  }));

  it("lists Tags, and opens one by its ThePornDB id", withClock(T0, async () => {
    const w = install();
    const query = `query FindTags($filter: FindFilterType) { findTags(filter: $filter) { count tags { id name aliases scene_count image_path } } }`;
    const found = (await stashGraphQL(w, "FindTags", query, { filter: { page: 1, per_page: 25 } })).findTags as { count: number; tags: { id: string; name: string }[] };
    assert.equal(found.count, 3);
    assert.deepEqual(found.tags.map((t) => t.name), ["Anal", "Blonde", "Threesome"]);
    const one = (await stashGraphQL(w, "FindTag", "query FindTag($id: ID!) { findTag(id: $id) { id name } }", { id: `tpdb-${tags[1]!.uuid}` })).findTag as Record<string, unknown>;
    assert.deepEqual({ id: one.id, name: one.name }, { id: `tpdb-${tags[1]!.uuid}`, name: "Blonde" });
  }));

  it("answers the Performers and Tags StashFlow's pickers ask for by id, in that order, without StashDB's (v1.48)", withClock(T0, async () => {
    const w = install();
    const performers = (await stashGraphQL(w, "FindPerformers", `query FindPerformers($filter: FindFilterType, $ids: [ID!]) { findPerformers(filter: $filter, ids: $ids) { count performers { id name } } }`, { filter: { direction: "DESC" }, ids: [`tpdb-${isiah.id}`, "01a1ed63-d704-70ef-8609-fa13dadd57ea", `tpdb-${adriana.id}`] })).findPerformers as { count: number; performers: { name: string }[] };
    assert.deepEqual([performers.count, performers.performers.map((p) => p.name)], [2, ["Isiah Maxwell", "Adriana Chechik"]]);
    const found = (await stashGraphQL(w, "FindTags", `query FindTags($filter: FindFilterType, $ids: [ID!]) { findTags(filter: $filter, ids: $ids) { count tags { id name } } }`, { filter: { direction: "ASC" }, ids: [`tpdb-${tags[2]!.uuid}`] })).findTags as { count: number; tags: { name: string }[] };
    assert.deepEqual([found.count, found.tags.map((t) => t.name)], [1, ["Threesome"]]);
  }));

  it("opens a Studio and a Performer no kept Scene names, from ThePornDB", withClock(T0, async () => {
    const w = install();
    const studio = (await stashGraphQL(w, "FindStudio", "query FindStudio($id: ID!) { findStudio(id: $id) { id name image_path url parent_studio { id name } } }", { id: `tpdb-${exxtra.uuid}` })).findStudio as Record<string, any>;
    assert.equal(studio.name, "Brazzers Exxtra");
    assert.equal(studio.parent_studio.name, "Brazzers");
    const p = (await stashGraphQL(w, "FindPerformer", "query FindPerformer($id: ID!) { findPerformer(id: $id) { id name gender image_path } }", { id: `tpdb-${isiah.id}` })).findPerformer as Record<string, any>;
    assert.deepEqual({ name: p.name, gender: p.gender, image_path: p.image_path }, { name: "Isiah Maxwell", gender: "MALE", image_path: null });
  }));

  it("answers an empty page, never an error, while ThePornDB refuses, and a kept page still shows", withClock(T0, async () => {
    const w = install();
    await stashGraphQL(w, "FindStudios", STUDIOS, { filter: { page: 1, per_page: 25 } });
    w.tpdb.refuseAll = true;
    const refused = (await stashGraphQL(w, "FindStudios", STUDIOS, { filter: { page: 2, per_page: 25 } })).findStudios as { count: number; studios: unknown[] };
    assert.deepEqual(refused, { __typename: "FindStudiosResultType", count: 0, studios: [] });
    const cooling = w.tpdb.received.length;
    const tagsNow = (await stashGraphQL(w, "FindTags", "query FindTags { findTags { count tags { id } } }")).findTags as { count: number };
    assert.equal(tagsNow.count, 0);
    assert.equal(w.tpdb.received.length, cooling, "nothing is sent while ThePornDB cools down");
    const kept = (await stashGraphQL(w, "FindStudios", STUDIOS, { filter: { page: 1, per_page: 25 } })).findStudios as { studios: unknown[] };
    assert.equal(kept.studios.length, 25);
  }));

  it("lists a Viewer's Favourite Studios, newest star first, from ThePornDB", withClock(T0, async () => {
    const w = install();
    await w.h.kv.put("favourites/12", JSON.stringify({ performer: [], studio: [`tpdb-${vixen.uuid}`, `tpdb-${brazzers.uuid}`], tag: [] }));
    const found = (await stashGraphQL(w, "FindStudios", STUDIOS, { filter: { page: 1, per_page: 25 }, studio_filter: { favorite: true } })).findStudios as { count: number; studios: Record<string, unknown>[] };
    assert.equal(found.count, 2);
    assert.deepEqual(found.studios.map((s) => [s.name, s.favorite]), [["Brazzers", true], ["Vixen", true]]);
  }));

  it("reads a longer Stash page from ThePornDB's pages of 25 that hold it", withClock(T0, async () => {
    const w = install();
    const found = (await stashGraphQL(w, "FindStudios", STUDIOS, { filter: { page: 1, per_page: 30 } })).findStudios as { count: number; studios: { name: string }[] };
    assert.equal(found.studios.length, 30);
    assert.equal(w.tpdb.received.length, 2);
    const second = (await stashGraphQL(w, "FindStudios", STUDIOS, { filter: { page: 2, per_page: 30 } })).findStudios as { studios: { name: string }[] };
    assert.deepEqual(second.studios.map((s) => s.name), ["Site 27", "Site 28", "Site 29"]);
    assert.equal(w.tpdb.received.length, 2, "page 2 of 30 is on ThePornDB's second page, kept");
  }));

  it("goes at most two turns ahead of Background work's requests, else waits for its turn as a search does", withClock(T0, async () => {
    const w = install();
    // Three turns ahead, and another Viewer's request waiting on the pace: answered at once, nothing sent.
    await w.h.kv.put(PACE_KEY, JSON.stringify({ v: 1, next: Date.now() + 7_000, until: 0, cooldownMs: 0 }));
    await w.h.kv.put(VIEWER_WAIT_KEY, JSON.stringify({ by: "a search", until: Date.now() + 1_000 }));
    const start = Date.now();
    assert.equal(((await stashGraphQL(w, "FindStudios", STUDIOS)).findStudios as { count: number }).count, 0);
    assert.equal(w.tpdb.received.length, 0, "three turns ahead, another waiting: not sent");
    assert.equal(Date.now(), start, "no wait");
    // With no one waiting, the turn a second away is waited for, within the request's time.
    await w.h.kv.delete(VIEWER_WAIT_KEY);
    await w.h.kv.put(PACE_KEY, JSON.stringify({ v: 1, next: Date.now() + 7_000, until: 0, cooldownMs: 0 }));
    assert.equal(((await stashGraphQL(w, "FindStudios", STUDIOS)).findStudios as { count: number }).count, sites.length);
    assert.equal(Date.now(), start + 1_000, "waited a second for its turn");
  }));

  it("asks ThePornDB nothing when the request reached Ether too long ago for StashFlow's 15 s", withClock(T0, async () => {
    const w = install();
    const deadline = new Date(Date.now() - 13_000 + 30_000).toISOString().replace(/\.\d{3}Z$/, "Z");
    const reply = await handle({ method: "POST", path: STASH_GRAPHQL, headers: { "X-Ether-Viewer": "12", "X-Ether-Deadline": deadline }, body: JSON.stringify({ operationName: "FindStudios", query: STUDIOS, variables: {} }) }, w.h);
    assert.equal(reply.status, 200);
    assert.equal(w.tpdb.received.length, 0, "13 s spent before it reached the plugin: what is known, at once");
  }));

  it("leaves the lists to StashDB with both keys saved", withClock(T0, async () => {
    const w = install();
    w.h.secrets.set(API_KEY_SECRET, "stashdb-key");
    const reply = await handle({ method: "POST", path: STASH_GRAPHQL, headers: { "X-Ether-Viewer": "12" }, body: JSON.stringify({ operationName: "FindStudios", query: STUDIOS, variables: {} }) }, w.h);
    assert.ok(reply.status === 200);
    assert.equal(w.tpdb.received.length, 0, "ThePornDB is not asked");
  }));

  it("answers StashFlow's home counts: Scenes held, and the lists' sizes ThePornDB last gave, else 0", withClock(T0, async () => {
    const w = install();
    const STATS = "query GetStats { stats { scene_count performer_count studio_count tag_count image_count } }";
    const before = (await stashGraphQL(w, "GetStats", STATS)).stats as Record<string, number>;
    assert.deepEqual([before.scene_count, before.performer_count, before.studio_count, before.tag_count], [0, 0, 0, 0]);
    assert.equal(w.tpdb.received.length, 0, "the home screen asks ThePornDB nothing");
    await stashGraphQL(w, "FindStudios", STUDIOS, { filter: { page: 1, per_page: 25 } });
    const after = (await stashGraphQL(w, "GetStats", STATS)).stats as Record<string, number>;
    assert.equal(after.studio_count, sites.length);
    assert.equal(after.performer_count, 0);
  }));
});

