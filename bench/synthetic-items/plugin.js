// Synthetic items: a throwaway Ether plugin for Phase 0 step 3.
//
// It publishes N synthetic items (default 1,128,986) into one kind, with the field shapes and
// cardinalities the real add-on will have, so Ether's publish speed and filter speed can be
// measured at full size before anything real is built. See README.md beside this file.
//
// Plain script, no build: Ether's hosted runtime evaluates one file in QuickJS and calls the
// global `handle` (internal/plugins/wasm/js.go). There must be no `export`/`import`.
//
// Everything is generated from the item's index with a seeded PRNG, so a run is reproducible and
// `clear` can regenerate every id to delete without storing a list.

"use strict";

(function () {
  const KIND = "scene";
  const LEVEL = "scene";
  const BATCH = 1000; // MaxKindUpsertItems at v0.3.14 (internal/plugins/host_kinds.go)
  const PROGRESS_KEY = "bench:progress";

  /** Defaults, overridable in settings. Vocabulary sizes are estimates of the real catalogue. */
  const DEFAULTS = {
    itemCount: 1128986,
    studios: 15000,
    performers: 120000,
    tags: 2500,
    tagsMin: 5,
    tagsMax: 35,
    performersMax: 4,
    summaryChars: 400,
    callBudgetSeconds: 240,
    seed: 20261119,
  };

  // ---------------------------------------------------------------- generation

  /** mulberry32: small, fast, deterministic. */
  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * A skewed pick in [0, n): a few values are very common, most are rare. That is the shape of
   * real studio, performer and tag use, and it is what makes `GROUP BY ... ORDER BY count` work
   * hard. Exponent 2.2 is a plausible skew, not a measured one.
   */
  function skewed(r, n) {
    return Math.min(n - 1, Math.floor(Math.pow(r(), 2.2) * n));
  }

  const WORDS = (
    "after again almost along always another around away back because before being below between " +
    "both came come could each even every first found from great have here house into just know " +
    "large last later little long made make many might more most much must never next night only " +
    "other over own part place right same second should show small some still such take than that " +
    "their them then there these they thing think this those three through time under until very " +
    "want water well were what when where which while white with within without world would year"
  ).split(" ");

  function words(r, chars) {
    let out = "";
    while (out.length < chars) out += (out ? " " : "") + WORDS[Math.floor(r() * WORDS.length)];
    return out.slice(0, chars);
  }

  function pad(n, width) {
    const s = String(n);
    return s.length >= width ? s : "0".repeat(width - s.length) + s;
  }

  /** Item `index` (0-based). Same index and settings → same item, always. */
  function makeItem(index, cfg) {
    const r = rng((cfg.seed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0);
    const studio = "Studio " + pad(skewed(r, cfg.studios), 5);
    const performerCount = 1 + Math.floor(r() * cfg.performersMax);
    const performers = [];
    for (let i = 0; i < performerCount; i++) {
      const p = "Performer " + pad(skewed(r, cfg.performers), 6);
      if (performers.indexOf(p) < 0) performers.push(p);
    }
    const tagCount = cfg.tagsMin + Math.floor(r() * (cfg.tagsMax - cfg.tagsMin + 1));
    const tags = [];
    for (let i = 0; i < tagCount * 2 && tags.length < tagCount; i++) {
      const t = "tag-" + pad(skewed(r, cfg.tags), 4);
      if (tags.indexOf(t) < 0) tags.push(t);
    }
    const year = 2000 + Math.floor(r() * 27);
    return {
      id: itemId(index),
      level: LEVEL,
      playable: true,
      title: words(r, 12 + Math.floor(r() * 40)) + " " + pad(index, 7),
      summary: words(r, cfg.summaryChars),
      year: year,
      art: [{ role: "poster", url: "https://images.invalid/scene/" + itemId(index) + ".jpg" }],
      fields: {
        studio: studio,
        performers: performers,
        tags: tags,
        // A small Available share, as the real catalogue will have early on.
        available: r() < 0.03 ? "yes" : "no",
        hinted: r() < 0.05 ? "yes" : "no",
        duration: 300 + Math.floor(r() * 3300),
      },
    };
  }

  function itemId(index) {
    return "s" + index; // letters and digits only: Ether forbids ':' in external ids
  }

  // ---------------------------------------------------------------- settings and progress

  function config() {
    let saved = {};
    try {
      const raw = ether.settings.get();
      if (raw && typeof raw === "object") saved = raw;
    } catch (e) {
      saved = {};
    }
    const cfg = {};
    for (const key of Object.keys(DEFAULTS)) {
      const value = Number(saved[key]);
      cfg[key] = Number.isFinite(value) && value > 0 ? Math.floor(value) : DEFAULTS[key];
    }
    cfg.tagsMax = Math.max(cfg.tagsMax, cfg.tagsMin);
    return cfg;
  }

  function readProgress() {
    try {
      const raw = ether.kv.get(PROGRESS_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function writeProgress(p) {
    ether.kv.put(PROGRESS_KEY, JSON.stringify(p));
  }

  function freshProgress(cfg, op) {
    return {
      op: op,
      itemCount: cfg.itemCount,
      next: 0,
      startedAt: Date.now(),
      finishedAt: 0,
      activeMs: 0,
      calls: 0,
      batches: 0,
      batchMsSum: 0,
      batchMsMax: 0,
      // Mean batch time per 50,000 items, to show whether writes slow down as the store grows.
      series: [],
      seriesBucket: { items: 0, ms: 0 },
      lastError: "",
    };
  }

  // ---------------------------------------------------------------- jobs

  /** Milliseconds this call may spend, from Ether's deadline header and the configured cap. */
  function callBudget(headers, cfg) {
    const capMs = cfg.callBudgetSeconds * 1000;
    const raw = headers["x-ether-deadline"];
    const deadline = raw ? Date.parse(raw) : NaN;
    if (!Number.isFinite(deadline)) return capMs;
    return Math.max(0, Math.min(capMs, deadline - Date.now() - 10000));
  }

  function runJob(op, headers, body) {
    const cfg = config();
    const token = body && body.continuation && typeof body.continuation === "object" ? body.continuation : null;
    let p = readProgress();
    if (!token || !p || p.op !== op) p = freshProgress(cfg, op);
    p.calls += 1;

    const started = Date.now();
    const budget = callBudget(headers, cfg);
    while (p.next < p.itemCount && Date.now() - started < budget) {
      const end = Math.min(p.next + BATCH, p.itemCount);
      const t0 = Date.now();
      try {
        if (op === "publish") {
          const items = [];
          for (let i = p.next; i < end; i++) items.push(makeItem(i, cfg));
          ether.kinds.upsert(KIND, items);
        } else {
          const ids = [];
          for (let i = p.next; i < end; i++) ids.push(itemId(i));
          ether.kinds.delete(KIND, ids);
        }
      } catch (e) {
        p.lastError = String((e && e.message) || e).slice(0, 300);
        p.activeMs += Date.now() - started;
        writeProgress(p);
        return { failed: true, progress: op + " stopped at item " + p.next + ": " + p.lastError };
      }
      const ms = Date.now() - t0;
      p.batches += 1;
      p.batchMsSum += ms;
      if (ms > p.batchMsMax) p.batchMsMax = ms;
      p.seriesBucket.items += end - p.next;
      p.seriesBucket.ms += ms;
      if (p.seriesBucket.items >= 50000 || end === p.itemCount) {
        p.series.push({ upTo: end, meanBatchMs: Math.round((p.seriesBucket.ms * BATCH) / p.seriesBucket.items) });
        p.seriesBucket = { items: 0, ms: 0 };
      }
      p.next = end;
    }
    p.activeMs += Date.now() - started;
    const done = p.next >= p.itemCount;
    if (done) p.finishedAt = Date.now();
    writeProgress(p);

    const rate = p.activeMs > 0 ? Math.round((p.next * 1000) / p.activeMs) : 0;
    const progress = op + " " + p.next + "/" + p.itemCount + " items, " + rate + " items/s, " +
      Math.round(p.activeMs / 1000) + " s active over " + p.calls + " call(s)";
    if (done) return { done: true, progress: progress };
    return { continueInMs: 0, continuation: { next: p.next }, progress: progress };
  }

  // ---------------------------------------------------------------- page

  function view() {
    const p = readProgress();
    const fmt = (n) => String(n == null ? "-" : n);
    let state = "Nothing run yet.";
    if (p) {
      const mean = p.batches > 0 ? Math.round(p.batchMsSum / p.batches) : 0;
      const wall = (p.finishedAt || Date.now()) - p.startedAt;
      state = p.op + ": " + p.next + " of " + p.itemCount + " items" +
        (p.finishedAt ? " (finished)" : "") +
        ". Active " + Math.round(p.activeMs / 1000) + " s, wall " + Math.round(wall / 1000) + " s" +
        ", mean batch " + mean + " ms, max " + p.batchMsMax + " ms" +
        (p.lastError ? ". Last error: " + p.lastError : "") +
        ". Per 50k: " + p.series.map((s) => s.upTo + "=" + s.meanBatchMs + "ms").join(", ");
    }
    return {
      spec: {
        specVersion: 1,
        layout: "detail",
        header: [{ kind: "page-header", title: { $: "title" }, description: { $: "subtitle" } }],
        body: [
          { kind: "stat-tile", iconKey: "database", accent: "primary", label: "$t:items", value: { $: "items" } },
          { kind: "stat-tile", iconKey: "check", accent: "primary", label: "$t:rate", value: { $: "rate" } },
          {
            kind: "panel",
            title: "$t:run",
            blocks: [
              { kind: "text", content: { $: "state" } },
              { kind: "widget", widget: "ether.actionButton", props: { label: "$t:publish", action: "publish" } },
              { kind: "widget", widget: "ether.actionButton", props: { label: "$t:clear", action: "clear" } },
            ],
          },
        ],
      },
      data: {
        title: "Synthetic items",
        subtitle: "Publishes synthetic items to measure Ether at full catalogue size.",
        items: fmt(p ? p.next : 0),
        rate: p && p.activeMs > 0 ? Math.round((p.next * 1000) / p.activeMs) + "/s" : "-",
        state: state,
      },
    };
  }

  // ---------------------------------------------------------------- routing

  /** Routes whose body Ether parses as an object (a JSON string there is rejected). */
  const OBJECT_BODY = ["/ether/view/", "/ether/action/", "/ether/job/", "/ether/test"];

  function respond(path, status, value) {
    const asObject = OBJECT_BODY.some((prefix) => path.indexOf(prefix) === 0);
    return {
      status: status,
      headers: { "Content-Type": "application/json" },
      body: asObject ? value : JSON.stringify(value),
    };
  }

  function fail(path, status, code, message) {
    return respond(path, status, { error: { code: code, message: message } });
  }

  function lowerHeaders(raw) {
    const out = {};
    if (raw && typeof raw === "object") {
      for (const key of Object.keys(raw)) {
        const v = raw[key];
        out[key.toLowerCase()] = Array.isArray(v) ? String(v[0]) : String(v);
      }
    }
    return out;
  }

  function parseBody(raw) {
    if (raw && typeof raw === "object") return raw;
    if (typeof raw === "string" && raw.trim() !== "") {
      try {
        return JSON.parse(raw);
      } catch (e) {
        return {};
      }
    }
    return {};
  }

  function handle(request) {
    const method = String((request && request.method) || "GET").toUpperCase();
    const path = String((request && request.path) || "/").split("?")[0];
    const headers = lowerHeaders(request && request.headers);
    try {
      if (path === "/ether/health") return respond(path, 200, { status: "ok", reason: "" });
      if (path === "/ether/configure") return respond(path, 200, { errors: {} });
      if (path === "/ether/test") {
        const p = readProgress();
        return respond(path, 200, {
          ok: true,
          message: p ? p.op + ": " + p.next + "/" + p.itemCount + " items" : "nothing run yet",
        });
      }
      if (path === "/ether/view/bench" && method === "GET") return respond(path, 200, view());
      if (path === "/ether/action/publish" && method === "POST") {
        return respond(path, 200, { job: "publish", toast: "Publishing synthetic items.", refresh: true });
      }
      if (path === "/ether/action/clear" && method === "POST") {
        return respond(path, 200, { job: "clear", toast: "Deleting synthetic items.", refresh: true });
      }
      if (path === "/ether/job/publish" || path === "/ether/job/clear") {
        // Ether's install check calls declared routes with a tiny budget. Answer the shape only.
        if (headers["x-ether-request-id"] === "kit-check") return respond(path, 200, { done: true, progress: "check" });
        return respond(path, 200, runJob(path.slice("/ether/job/".length), headers, parseBody(request.body)));
      }
      if (path === "/ether/v1/kinds/" + KIND + "/resolve" && method === "POST") {
        return respond(path, 200, { sources: [], reasons: ["synthetic items have no bytes"] });
      }
      if (path.indexOf("/ether/") === 0) return fail(path, 404, "no_route", "no route for " + method + " " + path);
      return respond(path, 404, { detail: "no route" });
    } catch (e) {
      const message = String((e && e.message) || e);
      if (path.indexOf("/ether/") === 0) return fail(path, 500, "internal_error", message);
      return respond(path, 500, { detail: message });
    }
  }

  globalThis.handle = handle;
  // For the offline test only; Ether ignores it.
  globalThis.__bench = { makeItem: makeItem, itemId: itemId, DEFAULTS: DEFAULTS, BATCH: BATCH };
})();
