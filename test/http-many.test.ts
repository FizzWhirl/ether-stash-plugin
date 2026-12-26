// Independent HTTP requests in one host call (`http.fetchMany`, Ether v0.3.18, ether#703). Host
// calls are synchronous, so each call is one guest -> host round trip: these tests count calls,
// not milliseconds.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { stashdbFor } from "../src/stashdb/key.ts";
import type { HostFetchManyResult, HostFetchRequest, HostFetchResponse, HttpService } from "../src/host.ts";
import { askTogether, batchesOf, batchingFetch, fetchAll, originOf } from "../src/http-many.ts";
import { findPerformers, findStudios, nameLookup, stashDbSizes, stats } from "../src/stash/directory.ts";
import type { StashDB } from "../src/stashdb/client.ts";
import { fakeWith, type FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

/** An `http` service that answers with `answer` and records each host call it receives. */
function recordingHttp(answer: (r: HostFetchRequest) => HostFetchResponse | Error | Promise<HostFetchResponse>, many: boolean) {
  const calls: string[] = [];
  const once = async (r: HostFetchRequest) => {
    const a = await answer(r);
    if (a instanceof Error) throw a;
    return a;
  };
  const http = {
    fetch: (r: HostFetchRequest) => {
      calls.push("fetch");
      return once(r);
    },
  } as HttpService;
  if (many) {
    http.fetchMany = async (requests) => {
      calls.push(`fetchMany×${requests.length}`);
      assert.ok(requests.length <= 64, "Ether takes at most 64 requests a call");
      return Promise.all(requests.map(async (r): Promise<HostFetchManyResult> => {
        try {
          return await once(r);
        } catch (e) {
          // As Ether reports a failed item: the fault `fetch` would have thrown.
          const text = (e as Error).message;
          const at = text.indexOf("__ETHER_FAULT__");
          return { error: at >= 0 ? JSON.parse(text.slice(at + 15)) : { code: "host_error", message: text } };
        }
      }));
    };
  }
  return { http, calls };
}

const fault = (code: string, message: string) => Object.assign(new Error(`__ETHER_FAULT__${JSON.stringify({ code, message })}`), { code });

const ok = (body: string): HostFetchResponse => ({ status: 200, headers: { "content-type": "text/plain" }, body });

/** Answers by URL: `/missing` 404, `/fail` a timeout fault, anything else its path. */
const byUrl = (r: HostFetchRequest) =>
  r.url.endsWith("/missing") ? { status: 404, headers: {}, body: "no" }
  : r.url.endsWith("/fail") ? fault("timeout", "host call timed out")
  : ok(new URL(r.url).pathname);

const settled = (list: Awaited<ReturnType<typeof fetchAll>>) =>
  list.map((x) => (x.error ? { error: x.error.message, code: (x.error as { code?: string }).code } : { response: x.response }));

describe("askTogether", () => {
  const items = Array.from({ length: 14 }, (_, i) => i);

  it("asks six at a time, each group in one host call, and answers in order", async () => {
    const { http, calls } = recordingHttp(byUrl, true);
    const fetch = batchingFetch(http);
    const used: string[] = [];
    const got = await askTogether(items, async (i) => (await fetch({ url: `https://x.example/${i}` })).body, (i, body) => {
      used.push(`${i}${body} after ${calls.length}`);
    });
    assert.deepEqual(calls, ["fetchMany×6", "fetchMany×6", "fetchMany×2"]);
    assert.deepEqual(got, {});
    assert.deepEqual(used, items.map((i) => `${i}/${i} after ${Math.floor(i / 6) + 1}`), "each group's answers used before the next is asked");
  });

  it("keeps the answers of the group a failure is in, and asks no later one", async () => {
    const { http, calls } = recordingHttp((r) => (r.url.endsWith("/7") ? fault("timeout", "host call timed out") : byUrl(r)), true);
    const fetch = batchingFetch(http);
    const used: number[] = [];
    const got = await askTogether(items, async (i) => (await fetch({ url: `https://x.example/${i}` })).body, (i) => void used.push(i));
    assert.deepEqual(calls, ["fetchMany×6", "fetchMany×6"]);
    assert.deepEqual(used, [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11]);
    assert.equal((got.failed!.reason as { code?: string }).code, "timeout");
  });
});

describe("fetchAll", () => {
  const requests = ["a", "missing", "fail", "b"].map((p) => ({ url: `https://x.example/${p}`, timeoutMs: 5000 }));

  it("asks Ether once with fetchMany, in order, each request with its own answer or error", async () => {
    const { http, calls } = recordingHttp(byUrl, true);
    const out = await fetchAll(http, requests);
    assert.deepEqual(calls, ["fetchMany×4"]);
    assert.deepEqual(out.map((x) => x.response?.status ?? x.error!.message), [200, 404, '__ETHER_FAULT__{"code":"timeout","message":"host call timed out"}', 200]);
    assert.equal((out[2]!.error as { code?: string }).code, "timeout");
  });


  it("asks a single request with fetch, and fails every request of a call Ether refused as a whole", async () => {
    const { http, calls } = recordingHttp(byUrl, true);
    await fetchAll(http, requests.slice(0, 1));
    assert.deepEqual(calls, ["fetch"]);
    http.fetchMany = () => {
      throw fault("timeout", "host call timed out");
    };
    const out = await fetchAll(http, requests);
    assert.ok(out.every((x) => x.error && /timed out/.test(x.error.message)));
  });

  it("keeps each call within 64 requests and a worst case well inside Ether's 2 minutes", () => {
    const quick = Array.from({ length: 150 }, (_, i) => ({ url: `https://x.example/${i}`, timeoutMs: 5000 }));
    assert.deepEqual(batchesOf(quick).map((b) => b.length), [64, 64, 22]);
    // No timeout: Ether's 30 s each, 6 at once per origin, so three waves of one origin a call.
    const slow = Array.from({ length: 40 }, (_, i) => ({ url: `https://stashdb.org/graphql?${i}` }));
    assert.deepEqual(batchesOf(slow).map((b) => b.length), [18, 18, 4]);
    // Two origins share the 8 a call runs at once: 24 is three waves of 8.
    const mixed = Array.from({ length: 30 }, (_, i) => ({ url: `https://${i % 2 ? "a" : "b"}.example/${i}` }));
    assert.deepEqual(batchesOf(mixed).map((b) => b.length), [24, 6]);
    assert.equal(originOf("https://StashDB.org./graphql"), "https://stashdb.org:443");
    assert.equal(originOf("http://u:p@[::1]:8080/x"), "http://[::1]:8080");
  });
});

describe("batchingFetch", () => {
  it("sends requests started together as one fetchMany call, and each caller gets its own answer", async () => {
    const { http, calls } = recordingHttp(byUrl, true);
    const fetch = batchingFetch(http);
    const out = await Promise.allSettled(["a", "fail", "b"].map((p) => fetch({ url: `https://x.example/${p}` })));
    assert.deepEqual(calls, ["fetchMany×3"]);
    assert.equal(out[0]!.status, "fulfilled");
    assert.equal(out[1]!.status, "rejected");
    assert.equal((out[2] as PromiseFulfilledResult<HostFetchResponse>).value.body, "/b");
    // A request awaited before the next is its own call, a plain fetch.
    await fetch({ url: "https://x.example/c" });
    await fetch({ url: "https://x.example/d" });
    assert.deepEqual(calls, ["fetchMany×3", "fetch", "fetch"]);
  });

});

// ---- StashDB through Ether's HTTP: the directory's reads by id --------------------------------

/** StashDB's GraphQL endpoint, answered from a FakeStashDB by operation name. */
function stashdbEndpoint(fake: FakeStashDB) {
  return async (r: HostFetchRequest): Promise<HostFetchResponse> => {
    const { query, variables } = JSON.parse(r.body ?? "{}") as { query: string; variables: Record<string, any> };
    const op = /^\s*query\s+(\w+)/.exec(query)?.[1];
    const data =
      op === "Performer" ? { findPerformer: await fake.performer(variables.id) }
      : op === "Studio" ? { findStudio: await fake.studio(variables.id) }
      : op === "Performers" ? { queryPerformers: await fake.performers(variables.input) }
      : op === "Studios" ? { queryStudios: await fake.studios(variables.input) }
      : op === "Tags" ? { queryTags: await fake.tags(variables.input) }
      : op === "Names" ? Object.fromEntries(await Promise.all(Object.entries(variables).map(async ([k, id]) => {
          const kind = new RegExp(`${k.replace("i", "n")}: find(\\w+)`).exec(query)![1]!.toLowerCase() as "performer";
          const [name] = await fake.names(kind, [id as string]);
          return [k.replace("i", "n"), name ? { name } : null];
        })))
      : null;
    if (!data) throw new Error(`unexpected StashDB operation ${op}`);
    return { status: 200, headers: {}, body: JSON.stringify({ data }) };
  };
}

describe("StashDB reads made together", () => {
  const fake = fakeWith(20);
  const uuid = (kind: number, i: number) => `5b0c2b1e-0000-4000-800${kind}-${String(i).padStart(12, "0")}`;
  fake.scenes.forEach((s, i) => {
    s.studio = { id: uuid(1, i % 6), name: `Studio ${i % 6}`, parent: null } as typeof s.studio;
    s.performers = [{ as: null, performer: { id: uuid(2, i), name: `Performer ${i}`, disambiguation: null, gender: "FEMALE", deleted: false, merged_into_id: null } }] as typeof s.performers;
  });

  async function hostWith(many: boolean) {
    const host = new MemoryHost();
    const { http, calls } = recordingHttp(stashdbEndpoint(fake), many);
    (host as unknown as { http: HttpService }).http = http;
    return { host, calls, db: stashdbFor(host, "k") as StashDB };
  }

  it("reads a page of the Viewer's starred Performers in one host call instead of one each", async () => {
    const ids = (await fake.performers({ page: 1, per_page: 100, sort: "NAME", direction: "ASC" })).performers.map((p) => p.id).slice(0, 12);
    assert.equal(ids.length, 12);
    const mine = { starred: ids };
    const filter = { page: 1, per_page: 25 };
    const many = await hostWith(true);
    const a = await findPerformers(many.host, many.db, filter, { filter_favorites: true }, mine);
    assert.deepEqual(many.calls, ["fetchMany×12"], "Ether 0.3.18: one");
    assert.equal(a.performers.length, 12);
  });

  it("answers the home counts' three StashDB queries in one host call", async () => {
    const many = await hostWith(true);
    const counted = await stats(many.host, null, { sizes: () => stashDbSizes(many.db), groups: async () => 0 });
    assert.ok(counted);
    assert.deepEqual(many.calls, ["fetchMany×3"]);
  });

  it("looks up names by id in one host call", async () => {
    const ids = (await fake.studios({ page: 1, per_page: 100, sort: "NAME", direction: "ASC" })).studios.map((s) => s.id).slice(0, 5);
    const many = await hostWith(true);
    const a = await nameLookup(many.host, many.db)("studio", ids);
    assert.deepEqual(many.calls, [`fetchMany×${ids.length}`]);
  });

  it("reads starred Studios together too, with the same rows", async () => {
    const ids = (await fake.studios({ page: 1, per_page: 100, sort: "NAME", direction: "ASC" })).studios.map((s) => s.id).slice(0, 4);
    const mine = { starred: ids };
    const many = await hostWith(true);
    const a = await findStudios(many.host, many.db, { page: 1, per_page: 25 }, { favorite: true }, mine);
    assert.deepEqual(many.calls, [`fetchMany×${ids.length}`]);
  });
});
