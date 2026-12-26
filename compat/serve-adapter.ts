// The adapter's Stash API over HTTP, for clients built from their own source (compat/README.md).
//
//   node compat/serve-adapter.ts [port]
//
// The real request handler (`stashRoute`) on a memory host holding a small Catalogue: the Scenes
// of a recorded StashDB page, with StashDB itself faked from the same page, so ids, Performers,
// Studios and Tags are real ones. It stands where Ether's frontend adapter does: it answers under
// `/stash`, refuses a request without `Authorization: Bearer` or Basic (as Ether does), and names
// the Viewer `7` in `X-Ether-Viewer`, so ratings and play counts are kept. Images answer a 1×1 PNG.

import { createServer } from "node:http";
import { readFileSync } from "node:fs";

import { INDEX_STATE_KEY } from "../src/catalogue/index-state.ts";
import { sceneToItem } from "../src/catalogue/item.ts";
import type { KindItemInput } from "../src/host.ts";
import { sceneIndex } from "../src/index/scene-index.ts";
import { countRecords } from "../src/stash/counts.ts";
import { stashRoute } from "../src/stash/routes.ts";
import type { StashScene } from "../src/stashdb/client.ts";
import { etherBrowse } from "../src/testing/ether-browse.ts";
import { FakeStashDB } from "../src/testing/fake-stashdb.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const port = Number(process.argv[2] ?? 8790);
const PREFIX = "/stash";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const page = JSON.parse(readFileSync(new URL("../test/fixtures/stashdb-2026-11-19/query-scenes-page.json", import.meta.url), "utf8"));
// Every field StashDB can fill is filled, where the recorded page left it empty, so a reply's
// shape is the adapter's and not the recording's (compat/parity.ts compares shapes).
const scenes = (page.data.queryScenes.scenes as StashScene[]).map((s) => ({
  ...s,
  details: s.details || "Details of the Scene.",
  director: s.director || "A Director",
  code: s.code || "CODE-1",
  performers: s.performers.map((credit) => ({
    ...credit,
    performer: {
      ...credit.performer,
      disambiguation: credit.performer.disambiguation || "the one",
      aliases: credit.performer.aliases?.length ? credit.performer.aliases : [`${credit.performer.name} Alias`],
      images: credit.performer.images?.length ? credit.performer.images : [{ id: credit.performer.id, url: `https://stashdb.org/images/${credit.performer.id}`, width: 300, height: 400 }],
    },
  })),
}));
const items: KindItemInput[] = scenes.map((s) => sceneToItem(s, false));

const host = new MemoryHost();
for (const [key, value] of countRecords(items)) await host.kv.put(key, value);
// A Group of this plugin's own (`groups.ts`): the Scenes trending on StashDB.
await host.kv.put("catalogue/trending", JSON.stringify({ at: Date.now(), tried: Date.now(), ids: items.map((i) => i.id) }));
const h = host as unknown as Record<string, unknown>;
const ether = etherBrowse(items);
h.kinds = { ...host.kinds, browse: ether.browse };
h.frontend = { streamURL: (ref: string) => ({ url: `/ether/v1/kind-media/ticket-for-${ref.split(":").at(-1)}` }) };
h.http = { ...host.http, fetch: () => ({ status: 200, headers: { "Content-Type": "image/png" }, body: "", bodyBase64: PNG }) };
const stashdb = new FakeStashDB();
stashdb.scenes = scenes;
// Lists come from the Scene index, as on an install whose StashDB walk has finished.
await sceneIndex(host).put("stashdb", scenes.map((scene, i) => ({ scene, fields: items[i]!.fields! })));
await host.kv.put(INDEX_STATE_KEY, JSON.stringify({ v: 1, held: "in" }));
const times = { created: "2024-01-02T03:04:05Z", updated: "2026-11-19T19:06:35Z" };
const image = (id: string) => [{ url: `https://stashdb.org/images/${id}`, width: 300 }];
stashdb.details = {
  performer: (p) => ({
    ...times,
    urls: [{ url: `https://example.com/performer/${p.id}` }],
    birth_date: "1990-05-17", ethnicity: "CAUCASIAN", country: "US", eye_color: "BLUE", hair_color: "BROWN",
    height: 168, cup_size: "C", band_size: 34, waist_size: 24, hip_size: 36, breast_type: "NATURAL",
    career_start_year: 2015, tattoos: [{ location: "Left arm", description: "Rose" }],
    piercings: [{ location: "Navel", description: null }], images: p.images.length ? p.images : image(p.id),
  }),
  studio: (s) => ({ ...times, aliases: [`${s.name} Alias`], urls: [{ url: `https://example.com/studio/${s.id}` }], images: image(s.id) }),
  tag: (t) => ({ ...times, description: `What ${t.name} means.`, aliases: [`${t.name} alias`] }),
};

const authorized = (value: string | undefined) => /^(Bearer|Basic) \S+/.test(value ?? "");

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://adapter");
  if (!url.pathname.startsWith(PREFIX)) return void res.writeHead(404).end();
  if (!authorized(req.headers.authorization)) return void res.writeHead(401, { "Content-Type": "application/json" }).end('{"error":"unauthorized"}');
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const headers: Record<string, string> = { "x-ether-viewer": "7" };
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers[k] = v;
  try {
    const reply = await stashRoute(host, {
      method: req.method ?? "GET",
      path: url.pathname.slice(PREFIX.length) || "/",
      query: Object.fromEntries(url.searchParams),
      headers,
      body: Buffer.concat(chunks).toString("utf8"),
    }, { stashdb });
    if (reply.media !== undefined) return void res.writeHead(204).end();
    const body = reply.blob !== undefined ? Buffer.from(PNG, "base64") : typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body ?? "");
    res.writeHead(reply.status, reply.headers ?? {}).end(body);
  } catch (caught) {
    console.error(caught);
    res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: String(caught) }));
  }
}).listen(port, "127.0.0.1", () => console.log(`serving the adapter on http://127.0.0.1:${port}${PREFIX}`));
