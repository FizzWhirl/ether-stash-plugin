// The StashDB client against real responses (test/fixtures/stashdb-2026-11-19, recorded from
// stashdb.org, stash-box v0.10.3), and the change walk against an in-memory StashDB.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import type { HostFetchRequest, HostFetchResponse } from "../src/host.ts";
import {
  createStashDB,
  StashDBError,
  type EditPage,
  type EditStream,
  type SceneFilter,
  type StashDB,
  type StashScene,
} from "../src/stashdb/client.ts";
import {
  FULL_PAGE_SIZE,
  INCREMENTAL_PAGE_SIZE,
  isoMs,
  MIN_PAGE_SIZE,
  OVERLAP_MS,
  batchRefetches,
  startRefetch,
  startWalk,
  walkStep,
  type Changes,
  type Stream,
} from "../src/stashdb/sync.ts";
import { FakeStashDB, fakeWith, iso, MIN, T0 } from "../src/testing/fake-stashdb.ts";

const fixture = async (name: string) =>
  readFile(new URL(`./fixtures/stashdb-2026-11-19/${name}`, import.meta.url), "utf8");

const scenesPage = await fixture("query-scenes-page.json");
const destroys = await fixture("edits-scene-destroy.json");
const merges = await fixture("edits-performer-merge.json");
const editsOf = async (name: string) => JSON.parse(await fixture(name)).data.queryEdits.edits as EditPage["edits"];

/** A fake `http.fetch` that answers by GraphQL operation and records what was sent. */
function fakeFetch(answer: (op: string, variables: any) => Partial<HostFetchResponse> | Error) {
  const sent: { request: HostFetchRequest; op: string; variables: any }[] = [];
  const fetch = (request: HostFetchRequest): HostFetchResponse => {
    const { query, variables } = JSON.parse(request.body ?? "{}");
    const op = /^\s*query\s+(\w+)/.exec(query)?.[1] ?? "?";
    sent.push({ request, op, variables });
    const a = answer(op, variables);
    if (a instanceof Error) throw a;
    return { status: 200, headers: {}, body: "", ...a };
  };
  return { fetch, sent };
}

const ok = (body: string) => ({ status: 200, body });

describe("StashDB client", () => {
  it("asks for a page of Scenes, most recently updated first, with the key in ApiKey", async () => {
    const { fetch, sent } = fakeFetch(() => ok(scenesPage));
    const db = createStashDB({ fetch, apiKey: "k" });
    const page = await db.scenesByUpdated(3, 2000);
    assert.equal(sent[0]!.request.method, "POST");
    assert.equal(sent[0]!.request.url, "https://stashdb.org/graphql");
    assert.equal(sent[0]!.request.headers?.ApiKey, "k");
    assert.deepEqual(sent[0]!.variables.input, { page: 3, per_page: 2000, sort: "UPDATED_AT", direction: "DESC" });
    assert.equal(page.count, 1130426);
    assert.equal(page.scenes.length, 3);
  });

  it("asks for a parent Studio's Studios once, only for a Studio named after its parent", async () => {
    const page = JSON.parse(scenesPage);
    const [first, second, third] = page.data.queryScenes.scenes;
    const group = { id: "vmg", name: "Vixen Media Group", aliases: [] };
    first.studio = { id: "i", name: "Vixen Media Group - Intimates", aliases: [], parent: group };
    second.studio = { id: "b", name: "Vixen Media Group - Behind The Scenes", aliases: [], parent: { ...group } };
    third.studio = { id: "t", name: "Tushy", aliases: [], parent: { ...group } };
    const subs = ["Blacked", "Tushy", "Vixen", "Vixen Media Group - Behind The Scenes", "Vixen Media Group - Intimates"].map((name) => ({ name, deleted: false }));
    const { fetch, sent } = fakeFetch((op) =>
      ok(op === "SisterStudios" ? JSON.stringify({ data: { findStudio: { sub_studios: { studios: [...subs, { name: "Gone", deleted: true }] } } } }) : JSON.stringify(page)),
    );
    const db = createStashDB({ fetch, apiKey: "k" });
    const { scenes } = await db.scenesByUpdated(1, 100);
    // Its sister Studios, without those named after the parent too and without what StashDB deleted.
    assert.deepEqual(scenes[0]!.studio!.parent!.sisters, ["Blacked", "Tushy", "Vixen"]);
    assert.deepEqual(scenes[1]!.studio!.parent!.sisters, ["Blacked", "Tushy", "Vixen"]);
    // A Studio with a name of its own does not take its sisters'.
    assert.equal(scenes[2]!.studio!.parent!.sisters, undefined);
    assert.deepEqual(sent.map((x) => x.op).filter((op) => op === "SisterStudios"), ["SisterStudios"]);
    assert.equal(sent.find((x) => x.op === "SisterStudios")!.variables.id, "vmg");
    await db.scenesByUpdated(2, 100);
    assert.equal(sent.filter((x) => x.op === "SisterStudios").length, 1);
  });

  it("answers the Scenes without their sister Studios when StashDB fails to name them, and asks again", async () => {
    const page = JSON.parse(scenesPage);
    page.data.queryScenes.scenes[0].studio = { id: "i", name: "Vixen Media Group - Intimates", aliases: [], parent: { id: "vmg", name: "Vixen Media Group", aliases: [] } };
    let fail = true;
    const { fetch, sent } = fakeFetch((op) =>
      op !== "SisterStudios" ? ok(JSON.stringify(page)) : fail ? { status: 502, body: "" } : ok(JSON.stringify({ data: { findStudio: { sub_studios: { studios: [{ name: "Vixen", deleted: false }] } } } })),
    );
    const db = createStashDB({ fetch, apiKey: "k" });
    const first = await db.scenesByUpdated(1, 100);
    assert.equal(first.scenes.length, 3);
    assert.equal(first.scenes[0]!.studio!.parent!.sisters, undefined);
    fail = false;
    assert.deepEqual((await db.scenesByUpdated(1, 100)).scenes[0]!.studio!.parent!.sisters, ["Vixen"]);
    assert.equal(sent.filter((x) => x.op === "SisterStudios").length, 2);
  });

  it("reads a real Scene's studio, performers, tags and images", async () => {
    const { fetch } = fakeFetch(() => ok(scenesPage));
    const { scenes } = await createStashDB({ fetch, apiKey: "k" }).scenesByUpdated(1, 100);
    const withParent = scenes.find((s) => s.studio?.parent);
    assert.ok(withParent, "a fixture Scene has a parent studio");
    assert.ok(scenes.some((s) => s.performers.length >= 3));
    for (const s of scenes) {
      assert.equal(s.deleted, false);
      assert.ok(isoMs(s.updated) > isoMs("2026-01-01T00:00:00Z"));
      assert.ok(s.performers.every((p) => typeof p.performer.id === "string"));
    }
  });

  it("follows applied edits of one kind, most recently closed first", async () => {
    const { fetch, sent } = fakeFetch((_op, v) => ok(v.input.operation === "DESTROY" ? destroys : merges));
    const db = createStashDB({ fetch, apiKey: "k" });
    const d = await db.edits("scene-destroys", 1, 100);
    const m = await db.edits("performer-merges", 2, 100);
    assert.deepEqual(sent[0]!.variables.input, {
      target_type: "SCENE", operation: "DESTROY", applied: true, sort: "CLOSED_AT", direction: "DESC", page: 1, per_page: 100,
    });
    assert.equal(sent[1]!.variables.input.target_type, "PERFORMER");
    assert.equal(sent[1]!.variables.input.operation, "MERGE");
    assert.ok(d.edits.every((e) => e.operation === "DESTROY" && e.target));
    assert.ok(m.edits.every((e) => e.operation === "MERGE" && e.merge_sources.length > 0));
  });

  it("narrows Scenes to one Tag, Performer or Studio (Studio includes its children)", async () => {
    const { fetch, sent } = fakeFetch(() => ok(scenesPage));
    const db = createStashDB({ fetch, apiKey: "k" });
    await db.scenesByUpdated(1, 2000, { by: "tags", ids: ["t1", "t2"] });
    await db.scenesByUpdated(1, 2000, { by: "performers", ids: ["p1"] });
    await db.scenesByUpdated(1, 2000, { by: "parentStudio", id: "st1" });
    assert.deepEqual(sent[0]!.variables.input.tags, { value: ["t1", "t2"], modifier: "INCLUDES" });
    assert.deepEqual(sent[1]!.variables.input.performers, { value: ["p1"], modifier: "INCLUDES" });
    assert.equal(sent[2]!.variables.input.parentStudio, "st1");
    assert.equal(sent[2]!.variables.input.sort, "UPDATED_AT");
  });

  it("asks for MODIFY edits with the fields a rename changes", async () => {
    const { fetch, sent } = fakeFetch(() => ok(destroys));
    await createStashDB({ fetch, apiKey: "k" }).edits("studio-renames", 1, 500);
    assert.equal(sent[0]!.variables.input.target_type, "STUDIO");
    assert.equal(sent[0]!.variables.input.operation, "MODIFY");
    assert.match(sent[0]!.request.body!, /StudioEdit \{ name parent \{ id \} \}/);
  });

  it("reports the key's roles for the Test button", async () => {
    const { fetch } = fakeFetch(() => ok(JSON.stringify({ data: { version: { version: "v0.10.3" }, me: { name: "x", roles: ["READ"] } } })));
    assert.deepEqual(await createStashDB({ fetch, apiKey: "k" }).check(), { version: "v0.10.3", roles: ["READ"] });
  });

  const failures: [string, Partial<HostFetchResponse> | Error, string][] = [
    // Measured: a wrong key is HTTP 401 with an empty body.
    ["a wrong key (401, empty body)", { status: 401, body: "" }, "key_rejected"],
    // Measured: no key is HTTP 200 with a GraphQL error.
    ["no key (200, not authorized)", ok('{"errors":[{"message":"not authorized","path":["queryScenes"]}],"data":null}'), "key_rejected"],
    ["a rate limit", { status: 429, body: "" }, "unreachable"],
    ["a server error", { status: 502, body: "<html>" }, "unreachable"],
    ["a network failure", new Error("dial tcp: timeout"), "unreachable"],
    // Ether v0.3.15's own refusal of a body over 10 MiB (`internal/plugins/host.go`).
    ["Ether refusing a page over 10 MiB", new Error("plugins: response larger than 10485760 bytes"), "too_large"],
    ["a body that is not JSON", ok("<html>"), "bad_response"],
    ["another GraphQL error", ok('{"errors":[{"message":"unknown field"}],"data":null}'), "bad_response"],
  ];
  for (const [what, answer, failure] of failures) {
    it(`classifies ${what} as ${failure}`, async () => {
      const { fetch } = fakeFetch(() => answer);
      await assert.rejects(createStashDB({ fetch, apiKey: "k" }).scenesByUpdated(1, 100), (e: unknown) => {
        assert.ok(e instanceof StashDBError);
        assert.equal(e.failure, failure);
        assert.ok(!e.message.includes("k\""), "the key is never in a message");
        return true;
      });
    });
  }
});

describe("isoMs", () => {
  it("reads StashDB's microsecond UTC timestamps", () => {
    assert.equal(isoMs("2026-11-19T20:36:51.417714Z"), Date.UTC(2026, 10, 19, 20, 36, 51, 417));
  });
  it("applies an offset", () => {
    assert.equal(isoMs("2026-11-19T20:00:00+02:00"), Date.UTC(2026, 10, 19, 18, 0, 0));
  });
  it("refuses anything else", () => {
    assert.throws(() => isoMs("19/11/2026"));
  });
});


async function walk(db: StashDB, stream: Stream, since: string | null, pageSize?: number) {
  return drain(db, startWalk(stream, since, pageSize));
}

async function drain(db: StashDB, first: ReturnType<typeof startWalk>) {
  const all: Changes = { upserts: [], deletes: [], performerMerges: [], refetch: [] };
  let cursor = first;
  let steps = 0;
  let last;
  for (;;) {
    last = await walkStep(db, cursor);
    steps++;
    assert.ok(steps < 1000, "the walk ends");
    all.upserts.push(...last.changes.upserts);
    all.deletes.push(...last.changes.deletes);
    all.performerMerges.push(...last.changes.performerMerges);
    all.refetch.push(...last.changes.refetch);
    if (!last.next) break;
    cursor = last.next;
  }
  const ids = new Set(all.upserts.map((s) => s.id));
  return { ...all, ids, steps, newest: last.newest, total: last.total, pageSize: cursor.pageSize };
}

describe("walking Scenes", () => {
  const db = fakeWith(250);

  it("imports everything when there is no `since`, in pages of 1,500, and remembers the newest", async () => {
    const r = await walk(db, "scenes", null);
    assert.equal(r.steps, 1);
    assert.equal(r.upserts.length, 250);
    assert.equal(r.total, 250);
    assert.equal(r.newest, iso(T0));
    assert.equal(startWalk("scenes", null).pageSize, FULL_PAGE_SIZE);
    assert.equal(startWalk("scenes", iso(T0)).pageSize, INCREMENTAL_PAGE_SIZE);
  });

  it("ends on StashDB's count, so a full last page costs no extra request", async () => {
    const r = await walk(fakeWith(300), "scenes", null, 100);
    assert.equal(r.steps, 3);
    assert.equal(r.ids.size, 300);
  });

  it("stops at `since`, keeping the overlap", async () => {
    const r = await walk(db, "scenes", iso(T0 - 30 * MIN), 100);
    assert.equal(r.steps, 1);
    // s0..s30 are at or after `since`; s31..s40 are inside the 10-minute overlap.
    assert.equal(r.upserts.length, 31 + OVERLAP_MS / MIN);
  });

  it("walks past a page boundary when `since` is deep", async () => {
    const r = await walk(db, "scenes", iso(T0 - 150 * MIN), 100);
    assert.equal(r.steps, 2);
    assert.equal(r.upserts.length, 151 + 10);
  });

  it("loses no Scene when another is updated mid-walk: the moved one comes with the next sync", async () => {
    const live = fakeWith(250);
    // After page 1 is served, s200 (on page 3) is updated and jumps to the front, behind us.
    live.afterPage = (page) => {
      if (page === 1) live.scenes[200]!.updated = iso(T0 + MIN);
    };
    const first = await walk(live, "scenes", null, 100);
    assert.equal(first.ids.size, 249, "everything but the moved Scene");
    assert.ok(!first.ids.has("s200"));
    assert.equal(first.upserts.length, 250, "the shift shows one Scene twice");

    live.afterPage = undefined;
    const next = await walk(live, "scenes", first.newest, 100);
    assert.ok(next.upserts.some((s) => s.id === "s200" && s.updated === iso(T0 + MIN)));
  });

  it("finishes on an empty StashDB without a `newest`", async () => {
    const r = await walk(new FakeStashDB(), "scenes", null);
    assert.equal(r.steps, 1);
    assert.equal(r.newest, null);
  });
});

describe("page-size check", () => {
  it("adopts StashDB's cap when it silently serves fewer than asked", async () => {
    const live = fakeWith(4500);
    live.cap = 100;
    const r = await walk(live, "scenes", null);
    assert.equal(r.ids.size, 4500, "every Scene");
    assert.equal(r.pageSize, 100);
    assert.equal(r.steps, 45, "no wasted request after the switch");
    assert.equal(r.newest, iso(T0));
  });

  it("finds its place when the cap appears mid-walk (StashDB upgraded during an import)", async () => {
    const live = fakeWith(5000);
    live.afterPage = (page) => {
      if (page === 1) live.cap = 300;
    };
    const r = await walk(live, "scenes", null, 1000);
    assert.equal(r.ids.size, 5000, "every Scene");
    assert.equal(r.pageSize, 300);
  });

  it("treats a short last page as the end, not a cap", async () => {
    const live = fakeWith(2345);
    const r = await walk(live, "scenes", null);
    assert.equal(r.steps, 2);
    assert.equal(r.pageSize, FULL_PAGE_SIZE);
    assert.deepEqual(live.asked, [[1, 1500], [2, 1500]]);
  });

  it("halves the page when Ether refuses it as too large, without losing its place", async () => {
    const live = fakeWith(3000);
    live.tooLargeOver = 600;
    const r = await walk(live, "scenes", null);
    assert.equal(r.ids.size, 3000);
    assert.equal(r.pageSize, 375);
    assert.deepEqual(live.asked.slice(0, 3), [[1, 1500], [1, 750], [1, 375]]);
  });

  it("gives up once the page cannot shrink further", async () => {
    const live = fakeWith(300);
    live.tooLargeOver = 50;
    await assert.rejects(walk(live, "scenes", null), (e: unknown) => e instanceof StashDBError && e.failure === "too_large");
    assert.equal(live.asked.at(-1)![1], MIN_PAGE_SIZE);
  });

  it("still finishes when new Scenes arrive mid-walk and the count grows", async () => {
    const live = fakeWith(450);
    let added = 0;
    live.afterPage = () => {
      if (added < 30) live.scenes.push(FakeStashDB.scene(10_000 + added++, T0 + (added + 1) * MIN));
    };
    const r = await walk(live, "scenes", null, 100);
    for (let i = 0; i < 450; i++) assert.ok(r.ids.has(`s${i}`), `s${i} seen`);
  });
});

describe("walking edits", () => {
  it("turns real DESTROY edits into Scene deletions", async () => {
    const db = new FakeStashDB();
    db.editsBy["scene-destroys"] = JSON.parse(destroys).data.queryEdits.edits;
    const r = await walk(db, "scene-destroys", null);
    assert.deepEqual(r.deletes, db.editsBy["scene-destroys"].map((e) => e.target!.id));
  });

  it("turns real Performer MERGE edits into moves to the surviving Performer", async () => {
    const db = new FakeStashDB();
    const edits = JSON.parse(merges).data.queryEdits.edits as EditPage["edits"];
    db.editsBy["performer-merges"] = edits;
    const r = await walk(db, "performer-merges", null);
    const expected = edits.flatMap((e) => e.merge_sources.map((s) => ({ from: s.id, to: e.target!.id })));
    assert.deepEqual(r.performerMerges, expected);
    assert.ok(r.performerMerges.every((m) => m.from !== m.to));
  });

  it("stops at `since`", async () => {
    const db = new FakeStashDB();
    db.editsBy["scene-destroys"] = Array.from({ length: 50 }, (_, n) => ({
      id: `e${n}`, operation: "DESTROY" as const, closed: iso(T0 - n * 60 * MIN), target: { id: `s${n}` }, merge_sources: [],
    }));
    const r = await walk(db, "scene-destroys", iso(T0 - 5 * 60 * MIN));
    assert.deepEqual(r.deletes, ["s0", "s1", "s2", "s3", "s4", "s5"]);
  });
});

describe("merges and renames", () => {
  it("re-fetches the surviving Performer's Scenes after a merge, and moves Favourites", async () => {
    const db = new FakeStashDB();
    const edits = JSON.parse(merges).data.queryEdits.edits as EditPage["edits"];
    db.editsBy["performer-merges"] = edits;
    const r = await walk(db, "performer-merges", null);
    assert.deepEqual(r.refetch, [{ by: "performers", ids: edits.map((e) => e.target!.id) }]);
  });

  it("re-fetches the surviving Tag's Scenes after a real Tag merge", async () => {
    const db = new FakeStashDB();
    const edits = await editsOf("edits-tag-merges.json");
    db.editsBy["tag-merges"] = edits;
    const r = await walk(db, "tag-merges", null);
    assert.deepEqual(r.refetch, [{ by: "tags", ids: edits.map((e) => e.target!.id) }]);
    assert.deepEqual(r.performerMerges, [], "Favourites follow Performers only");
  });

  it("re-fetches a merged Studio with its child Studios", async () => {
    const db = new FakeStashDB();
    const edits = await editsOf("edits-studio-merges.json");
    db.editsBy["studio-merges"] = edits;
    const r = await walk(db, "studio-merges", null);
    assert.deepEqual(r.refetch, edits.map((e) => ({ by: "parentStudio", id: e.target!.id })));
  });

  for (const [stream, by] of [["performer-renames", "performers"], ["tag-renames", "tags"], ["studio-renames", "parentStudio"]] as const) {
    it(`${stream}: re-fetches only for real edits that change a field a Scene shows`, async () => {
      const db = new FakeStashDB();
      // Recorded as two edits that change a shown field, then two that change something else.
      const edits = await editsOf(`edits-${stream}.json`);
      assert.equal(edits.length, 4);
      db.editsBy[stream] = edits;
      const r = await walk(db, stream, null);
      const ids = edits.slice(0, 2).map((e) => e.target!.id);
      const expected = by === "parentStudio" ? ids.map((id) => ({ by, id })) : [{ by, ids }];
      assert.deepEqual(r.refetch, expected);
    });
  }

  it("asks for one re-fetch when several edits in a page hit the same target", async () => {
    const db = new FakeStashDB();
    const edit = (n: number) => ({
      id: `e${n}`, operation: "MERGE" as const, closed: iso(T0 - n * MIN), target: { id: "tag-1" }, merge_sources: [{ id: `old-${n}` }],
    });
    db.editsBy["tag-merges"] = [edit(0), edit(1), edit(2)];
    const r = await walk(db, "tag-merges", null);
    assert.deepEqual(r.refetch, [{ by: "tags", ids: ["tag-1"] }]);
  });

  it("batches re-fetches across streams: Tags and Performers by the hundred, Studios one each", () => {
    const tags = Array.from({ length: 250 }, (_, i) => ({ by: "tags" as const, ids: [`t${i}`] }));
    const batched = batchRefetches([
      ...tags,
      { by: "tags", ids: ["t0", "t1"] },
      { by: "performers", ids: ["p1"] },
      { by: "parentStudio", id: "st1" },
      { by: "parentStudio", id: "st1" },
    ]);
    assert.deepEqual(batched.map((f) => (f.by === "parentStudio" ? `studio:${f.id}` : `${f.by}:${f.ids.length}`)), [
      "tags:100", "tags:100", "tags:50", "performers:1", "studio:st1",
    ]);
  });

  it("a batched re-fetch finds the Scenes of every Tag in the batch", async () => {
    const db = fakeWith(30);
    db.scenes[3]!.tags = [{ id: "a", name: "A" }];
    db.scenes[17]!.tags = [{ id: "b", name: "B" }];
    db.scenes[25]!.tags = [{ id: "c", name: "C" }];
    const r = await drain(db, startRefetch({ by: "tags", ids: ["a", "b"] }));
    assert.deepEqual([...r.ids].sort(), ["s17", "s3"]);
  });

  it("a re-fetch walks every Scene of the target, however old, and nothing else", async () => {
    const db = fakeWith(5000);
    // Every third Scene carries the Tag, the oldest from years before the merge.
    db.scenes.forEach((s, i) => {
      if (i % 3 === 0) s.tags = [{ id: "tag-1", name: "Survivor" }];
    });
    db.scenes[4998]!.updated = "2020-04-07T11:25:44.204405Z";
    const r = await drain(db, startRefetch({ by: "tags", ids: ["tag-1"] }));
    assert.equal(r.ids.size, 1667);
    assert.ok(r.ids.has("s4998"), "a Scene untouched since 2020 is still re-fetched");
    assert.ok(r.upserts.every((s) => s.tags.some((t) => t.id === "tag-1")));
    assert.equal(r.steps, 2, "1,667 Scenes take two pages of 1,500");
  });

  it("a Studio re-fetch includes Scenes of its child Studios", async () => {
    const db = fakeWith(10);
    db.scenes[0]!.studio = { id: "st-1", name: "Parent", parent: null };
    db.scenes[1]!.studio = { id: "st-2", name: "Child", parent: { id: "st-1", name: "Parent" } };
    db.scenes[2]!.studio = { id: "st-3", name: "Other", parent: null };
    const r = await drain(db, startRefetch({ by: "parentStudio", id: "st-1" }));
    assert.deepEqual([...r.ids].sort(), ["s0", "s1"]);
  });
});

describe("StashDB's fingerprint lookup (local library ticket 18)", () => {
  const sceneWith = (id: string) => ({ ...FakeStashDB.scene(1, T0), id, fingerprints: [{ hash: "0123456789abcdef", algorithm: "OSHASH", duration: 1800, submissions: 3, reports: 0 }] });

  it("asks 40 files a call at most, one list of fingerprints per file, and answers one list of Scenes per file in order", async () => {
    const { fetch, sent } = fakeFetch((_op, variables) => {
      const files = variables.fingerprints as { hash: string; algorithm: string }[][];
      return ok(JSON.stringify({ data: { findScenesBySceneFingerprints: files.map((f) => [sceneWith(`scene-${f[0]!.hash}`)]) } }));
    });
    const db = createStashDB({ fetch, apiKey: "k" });
    const files = Array.from({ length: 45 }, (_, i) => [{ hash: i.toString(16).padStart(16, "0"), algorithm: "OSHASH" as const }]);
    const answer = await db.scenesByFingerprints(files);
    assert.deepEqual(sent.map((s) => s.variables.fingerprints.length), [40, 5]);
    assert.equal(answer.length, 45);
    assert.equal(answer[44]![0]!.id, `scene-${(44).toString(16).padStart(16, "0")}`);
    assert.equal(answer[0]![0]!.fingerprints![0]!.hash, "0123456789abcdef", "each fingerprint comes with its hash and duration");
    assert.match(sent[0]!.request.body!, /findScenesBySceneFingerprints/);
  });

  it("asks nothing for no files", async () => {
    const { fetch, sent } = fakeFetch(() => ok("{}"));
    assert.deepEqual(await createStashDB({ fetch, apiKey: "k" }).scenesByFingerprints([]), []);
    assert.equal(sent.length, 0);
  });
});

describe("StashDB's scene search (local library ticket 26)", () => {
  it("asks searchScenes for the term, one page, and answers its Scenes", async () => {
    const { fetch, sent } = fakeFetch(() => ok(JSON.stringify({ data: { searchScenes: { scenes: [FakeStashDB.scene(1, T0)] } } })));
    const scenes = await createStashDB({ fetch, apiKey: "k" }).searchScenes("Nomi Carter Corrupting Abstinence", 25);
    assert.deepEqual(scenes.map((s) => s.id), ["s1"]);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0]!.variables, { term: "Nomi Carter Corrupting Abstinence", perPage: 25 });
    assert.match(sent[0]!.request.body!, /searchScenes\(term: \$term, page: 1, per_page: \$perPage\)/);
  });

  it("is answered by the fake as stash-box ranks it: any word, more words first", async () => {
    const db = new FakeStashDB();
    db.scenes = [
      { ...FakeStashDB.scene(1, T0), title: "Office Hours" },
      { ...FakeStashDB.scene(2, T0), title: "Corrupting Abstinence" },
      { ...FakeStashDB.scene(3, T0), title: "Pool Day" },
    ];
    const found = await db.searchScenes("corrupting office abstinence", 25);
    assert.deepEqual(found.map((s) => s.id), ["s2", "s1"]);
  });
});

describe("FakeStashDB's fingerprint lookup, as StashDB answers it", () => {
  const db = new FakeStashDB();
  db.scenes = [
    { ...FakeStashDB.scene(1, T0), fingerprints: [{ hash: "0123456789ABCDEF", algorithm: "OSHASH", duration: 1800, submissions: 1, reports: 0 }] },
    { ...FakeStashDB.scene(2, T0), fingerprints: [{ hash: "0000000000000000", algorithm: "PHASH", duration: 60, submissions: 1, reports: 0 }] },
  ];

  it("refuses more than 40 files", async () => {
    const files = Array.from({ length: 41 }, () => [{ hash: "0123456789abcdef", algorithm: "OSHASH" as const }]);
    await assert.rejects(db.scenesByFingerprints(files), /too many scenes/);
  });

  it("matches on the number, reads a longer hash as 0, and answers nothing for MD5", async () => {
    const answer = await db.scenesByFingerprints([
      [{ hash: "0123456789abcdef", algorithm: "OSHASH" }],
      [{ hash: "0123456789abcdef0", algorithm: "OSHASH" }],
      [{ hash: "9e107d9d372bb6826bd81d3542a419d6", algorithm: "MD5" }],
    ]);
    assert.deepEqual(answer.map((scenes) => scenes.map((s) => s.id)), [["s1"], ["s2"], []]);
  });

  it("fails the whole call on bad hex", async () => {
    await assert.rejects(db.scenesByFingerprints([[{ hash: "not-hex-at-all!!", algorithm: "PHASH" }]]), /invalid fingerprint hash/);
  });
});
