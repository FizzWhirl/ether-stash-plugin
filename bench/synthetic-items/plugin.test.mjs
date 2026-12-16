// Offline test: run plugin.js in a fresh context with a fake `ether` host, the way Ether's
// QuickJS runtime does (one script, a global `handle`, no modules).
//
//   node --test bench/synthetic-items/plugin.test.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const SOURCE = readFileSync(new URL("./plugin.js", import.meta.url), "utf8");
const MANIFEST = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"));

/** A fake host: in-memory KV and kind store, with the checks Ether applies to each item. */
function load(settings = {}) {
  const kv = new Map();
  const store = new Map();
  const calls = { upsert: 0, delete: 0 };
  const kind = MANIFEST.ether.contributes.mediaKinds[0];
  const declared = new Set(kind.fields.map((f) => f.key));
  const ether = {
    settings: { get: () => settings },
    kv: { get: (k) => (kv.has(k) ? kv.get(k) : null), put: (k, v) => kv.set(k, v) },
    kinds: {
      upsert(kindKey, items) {
        assert.equal(kindKey, kind.key);
        assert.ok(items.length <= 1000, "batch over MaxKindUpsertItems");
        for (const it of items) {
          // internal/plugins/host_kinds.go, CheckKindItem
          assert.match(it.id, /^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/);
          assert.ok(it.title.trim() !== "" && it.title.length <= 500);
          assert.ok((it.summary ?? "").length <= 20000);
          assert.equal(it.level, kind.levels[0].key);
          for (const key of Object.keys(it.fields)) assert.ok(declared.has(key), `undeclared field ${key}`);
          store.set(it.id, it);
        }
        calls.upsert++;
        return items.length;
      },
      delete(kindKey, ids) {
        for (const id of ids) store.delete(id);
        calls.delete++;
      },
    },
  };
  const context = vm.createContext({ ether, Date, Math, JSON, String, Number, Object, Array });
  vm.runInContext(SOURCE, context, { filename: "plugin.js" });
  return { handle: context.handle, bench: context.__bench, kv, store, calls };
}

const job = (handle, op, continuation) =>
  handle({ method: "POST", path: `/ether/job/${op}`, headers: {}, body: JSON.stringify(continuation ? { continuation } : {}) });

test("the script defines a global handle and no module syntax", () => {
  assert.doesNotMatch(SOURCE, /^\s*(export|import)\s/m);
  assert.equal(typeof load().handle, "function");
});

test("items are deterministic and shaped like the real catalogue", () => {
  const { bench } = load();
  const cfg = { ...bench.DEFAULTS };
  const a = bench.makeItem(12345, cfg);
  const b = bench.makeItem(12345, cfg);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, bench.makeItem(12346, cfg));
  assert.ok(a.fields.tags.length >= cfg.tagsMin && a.fields.tags.length <= cfg.tagsMax);
  assert.ok(a.fields.performers.length >= 1 && a.fields.performers.length <= cfg.performersMax);
  assert.equal(a.summary.length, cfg.summaryChars);
});

test("value spread is skewed: common values dominate, and the vocabulary is used widely", () => {
  const { bench } = load();
  const cfg = { ...bench.DEFAULTS };
  const tags = new Map();
  const studios = new Map();
  for (let i = 0; i < 20000; i++) {
    const it = bench.makeItem(i, cfg);
    for (const t of it.fields.tags) tags.set(t, (tags.get(t) ?? 0) + 1);
    studios.set(it.fields.studio, (studios.get(it.fields.studio) ?? 0) + 1);
  }
  const counts = [...tags.values()].sort((x, y) => y - x);
  assert.ok(tags.size > 1500, `only ${tags.size} distinct tags`);
  assert.ok(counts[0] > 20 * counts[Math.floor(counts.length / 2)], "tag use is not skewed");
  assert.ok(studios.size > 3000, `only ${studios.size} distinct studios`);
});

test("publish runs to completion across calls, in batches of 1000, then clear removes everything", () => {
  const h = load({ itemCount: 2500, callBudgetSeconds: 1 });
  let reply = job(h.handle, "publish");
  let guard = 0;
  while (!reply.body.done) {
    assert.equal(reply.status, 200);
    assert.equal(typeof reply.body, "object", "a job body must be an object, not a JSON string");
    assert.equal(reply.body.continueInMs, 0);
    reply = job(h.handle, "publish", reply.body.continuation);
    assert.ok(++guard < 50);
  }
  assert.equal(h.store.size, 2500);
  assert.equal(h.calls.upsert, 3);
  assert.match(reply.body.progress, /^publish 2500\/2500 items/);
  const progress = JSON.parse(h.kv.get("bench:progress"));
  assert.equal(progress.series.at(-1).upTo, 2500);

  reply = job(h.handle, "clear");
  while (!reply.body.done) reply = job(h.handle, "clear", reply.body.continuation);
  assert.equal(h.store.size, 0);
});

test("a call stops at its budget and resumes where it left off", () => {
  const h = load({ itemCount: 5000 });
  // A deadline exactly at the plugin's 10 s safety margin leaves no budget, so the call must hand
  // back without writing anything rather than overrun.
  const atMargin = new Date(Date.now() + 10_000).toISOString();
  const first = h.handle({ method: "POST", path: "/ether/job/publish", headers: { "X-Ether-Deadline": atMargin }, body: "{}" });
  assert.ok(!first.body.done);
  assert.equal(h.store.size, 0);
  const second = job(h.handle, "publish", first.body.continuation);
  assert.ok(second.body.done);
  assert.equal(h.store.size, 5000);
});

test("Ether's install check gets the shape without starting a publish", () => {
  const h = load();
  const reply = h.handle({ method: "POST", path: "/ether/job/publish", headers: { "X-Ether-Request-Id": "kit-check" }, body: "{}" });
  assert.equal(reply.body.done, true);
  assert.equal(h.calls.upsert, 0);
});

test("routes Ether calls answer in the shapes it expects", () => {
  const { handle } = load();
  assert.equal(JSON.parse(handle({ method: "GET", path: "/ether/health" }).body).status, "ok");
  assert.deepEqual(JSON.parse(handle({ method: "POST", path: "/ether/configure", body: "{}" }).body), { errors: {} });
  const page = handle({ method: "GET", path: "/ether/view/bench" });
  assert.equal(page.body.spec.specVersion, 1);
  for (const key of ["title", "subtitle", "items", "rate", "state"]) assert.equal(typeof page.body.data[key], "string");
  for (const label of ["items", "rate", "run", "publish", "clear"]) assert.ok(MANIFEST.ether.strings.en[label]);
  assert.equal(handle({ method: "POST", path: "/ether/action/publish" }).body.job, "publish");
  const resolve = JSON.parse(handle({ method: "POST", path: "/ether/v1/kinds/scene/resolve", body: "{}" }).body);
  assert.deepEqual(resolve.sources, []);
  const missing = handle({ method: "GET", path: "/ether/nope" });
  assert.equal(missing.status, 404);
  assert.equal(JSON.parse(missing.body).error.code, "no_route");
});
