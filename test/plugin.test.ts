// The scaffold's routes answer in the shapes Ether requires.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ADAPTER_PREFIX, handle, START_PATH, withoutBodyWhenBlob } from "../src/plugin.ts";
import { OPTIONS_PATH } from "../src/catalogue/scope-options.ts";
import { TEST_ROUTE } from "../src/catalogue/integration.ts";
import { LOCAL_LIBRARY_PAGE } from "../src/local/page.ts";
import { PREPARE_JOB } from "../src/playback/resolve.ts";
import { DIAGNOSTICS_PAGE } from "../src/status/diagnostics.ts";
import { SETUP_BUILD_TEST, SETUP_CONNECTED_TEST, SETUP_PLAY_TEST, SETUP_SOURCE_TEST, SETUP_SOURCES_TEST } from "../src/status/guided-setup.ts";
import { STATUS_PAGE } from "../src/status/page.ts";
import { THEPORNDB_TEST_ROUTE } from "../src/theporndb/key.ts";
import { RUN_NOW_JOB, WORK_JOB, WORK_SCHEDULE } from "../src/work/routes.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const call = (method: string, path: string, body: unknown = "{}") => handle({ method, path, body }, new MemoryHost());

describe("Ether's own routes", () => {
  it("tells Ether what needs the Owner, in the two fields its health check reads", async () => {
    const res = await call("GET", "/ether/health");
    assert.equal(res.status, 200);
    // A fresh install has no StashDB key yet (test/storage.test.ts has the rest).
    assert.deepEqual(res.body, { status: "attention", reason: "Add a StashDB API key on StashDB's card on Ether's Integrations page, or a ThePornDB API token on ThePornDB's card on Ether's Integrations page." });
  });

  it("accepts any proposed settings, as an object body: Ether v0.4.1 reads the reply itself and refuses the save otherwise (#196)", async () => {
    const res = await call("POST", "/ether/configure");
    assert.deepEqual(res.body as unknown, { errors: {} });
  });

  it("hands /ether/test an object body, which Ether parses directly", async () => {
    const res = await call("POST", "/ether/test");
    assert.equal(typeof res.body, "object");
    // A fresh install has no StashDB key: the test fails with a reason, as a 200.
    assert.equal(res.status, 200);
    assert.equal((res.body as unknown as { ok: boolean }).ok, false);
  });

  it("hands /ether/test's error envelope over as an object too, when the route throws", async () => {
    // No host at all: outside Ether, `etherHost()` throws.
    const res = await handle({ method: "POST", path: "/ether/test" });
    assert.equal(res.status, 500);
    assert.equal(typeof res.body, "object");
    assert.equal((res.body as unknown as { error: { code: string } }).error.code, "internal_error");
  });

  it("answers the kind resolve with no sources and a reason, as an object Ether can read", async () => {
    const res = await call("POST", "/ether/v1/kinds/scene/resolve");
    // Ether v0.3.16 refuses a string here: "cannot unmarshal string into … KindResolveResponse".
    assert.equal(typeof res.body, "object");
    const body = res.body as unknown as { sources: unknown[]; reasons: string[] };
    assert.deepEqual(body.sources, []);
    assert.ok(body.reasons.length > 0);
  });

  it("uses Ether's error envelope for an unknown /ether/ route", async () => {
    const res = await call("GET", "/ether/nope");
    assert.equal(res.status, 404);
    assert.equal((res.body as { error: { code: string } }).error.code, "no_route");
  });

  // Ether unmarshals these replies into a struct and unwraps no string (`forEther`): what is marshalled
  // to it must be a JSON object, whether the route answered or refused.
  const READ_BY_ETHER = [
    ["GET", "/ether/health"], ["POST", "/ether/configure"], ["POST", "/ether/test"], ["GET", STATUS_PAGE], ["GET", DIAGNOSTICS_PAGE], ["GET", LOCAL_LIBRARY_PAGE],
    ["POST", START_PATH], ["POST", WORK_JOB], ["POST", RUN_NOW_JOB], ["POST", PREPARE_JOB], ["POST", WORK_SCHEDULE], ["GET", `${OPTIONS_PATH}excludeTags`], ["GET", `${OPTIONS_PATH}unknown`],
    ["POST", TEST_ROUTE], ["POST", THEPORNDB_TEST_ROUTE], ["POST", SETUP_SOURCE_TEST], ["POST", SETUP_BUILD_TEST], ["POST", SETUP_SOURCES_TEST], ["POST", SETUP_CONNECTED_TEST], ["POST", SETUP_PLAY_TEST],
    ["POST", "/ether/v1/kinds/scene/resolve"], ["POST", "/ether/event"], ["GET", "/ether/nope"],
  ] as const;
  for (const [method, path] of READ_BY_ETHER) {
    it(`hands Ether an object from ${path}`, async () => {
      const wire = JSON.stringify((await call(method, path)).body);
      assert.match(wire, /^[{[]/, "as Ether reads it off the wire");
    });
  }

  it("ignores a query string when routing", async () => {
    const res = await call("GET", "/ether/health?x=1");
    assert.equal(res.status, 200);
  });
});

describe("the Stash adapter placeholder", () => {
  it("answers GraphQL in Stash's content type", async () => {
    const res = await call("POST", "/graphql");
    assert.equal(res.headers?.["Content-Type"], "application/graphql-response+json");
    assert.ok(JSON.parse(res.body as string).errors.length > 0);
  });

  it("uses a plain error shape outside /ether/", async () => {
    const res = await call("GET", "/no/such/route");
    assert.equal(res.status, 404);
    assert.ok(JSON.parse(res.body as string).detail);
  });
});

describe("requests through the adapter", () => {
  // Measured on Ether v0.3.15: StashFlow's /graphql arrives with the adapter prefix.
  it("strips Ether's adapter prefix before routing", async () => {
    const res = await call("POST", "/ether/v1/frontend/stash/graphql");
    assert.equal(res.status, 200);
    assert.equal(res.headers?.["Content-Type"], "application/graphql-response+json");
  });

  it("hands adapter JSON over as an object, because the proxy writes the body verbatim", async () => {
    const res = await call("POST", "/ether/v1/frontend/stash/graphql");
    assert.equal(typeof res.body, "object");
    assert.ok((res.body as unknown as { errors: unknown[] }).errors.length > 0);
  });

  it("answers an unknown adapter path in the adapter's shape, not Ether's envelope", async () => {
    const res = await call("GET", "/ether/v1/frontend/stash/no/such/route");
    assert.equal(res.status, 404);
    assert.ok((res.body as unknown as { detail: string }).detail);
  });

  // Ether's proxy passes every sub-path under the mount to the plugin, unfiltered
  // (`frontendadapter/proxy.go`, measured on the RomM plugin 2026-12-13): `/stash/ether/configure`
  // with any Viewer's token arrives as `/ether/v1/frontend/stash/ether/configure`. Only the Stash
  // routes answer such a request.
  const OWNER_ROUTES = ["/ether/health", "/ether/configure", "/ether/test", STATUS_PAGE, DIAGNOSTICS_PAGE, LOCAL_LIBRARY_PAGE, START_PATH, WORK_JOB, RUN_NOW_JOB, PREPARE_JOB, WORK_SCHEDULE, `${OPTIONS_PATH}scope`, TEST_ROUTE, SETUP_BUILD_TEST, SETUP_PLAY_TEST, "/ether/v1/kinds/scene/resolve", "/ether/event"];
  for (const route of OWNER_ROUTES) {
    it(`never hands a Viewer the owner route ${route}`, async () => {
      for (const method of ["GET", "POST"]) {
        const host = new MemoryHost();
        const before = await host.kv.usage();
        const res = await handle({ method, path: `${ADAPTER_PREFIX}${route}`, body: "{}", headers: { "X-Ether-Viewer": "2" } }, host);
        assert.equal(res.status, 404, `${method} ${route}`);
        assert.ok((res.body as unknown as { detail?: string }).detail, "the adapter's 404, not Ether's envelope");
        assert.deepEqual(await host.kv.usage(), before, "nothing stored");
      }
    });
  }

  it("does not treat a different adapter key as this one", async () => {
    const res = await call("POST", "/ether/v1/frontend/stashx/graphql");
    assert.equal(res.status, 404);
    assert.equal((res.body as { error: { code: string } }).error.code, "no_route");
  });
});

describe("blob responses", () => {
  it("drop the body key entirely", () => {
    const out = withoutBodyWhenBlob({ status: 200, body: "", blob: { libraryKey: "k", ref: "blob:x" } });
    assert.equal("body" in out, false);
  });
});
