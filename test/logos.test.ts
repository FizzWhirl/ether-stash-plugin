// Studio logos StashDB has only as SVG (about 12% of Studios), which StashFlow cannot draw: served
// as PNGs Ether converts with `cache.rasterize` (ether#630), the SVG fetched as text with
// `http.fetch` bounded by `timeoutMs`, cleaned of markup Ether's check refuses (`svg-clean.ts`),
// and put in the blob cache; each converted once. The memory host's `cache.rasterize` refuses
// what Ether's would (`src/testing/ether-svg.ts`).

import assert from "node:assert/strict";
import { SVG_CLEANER_VERSION } from "../src/stash/svg-clean.ts";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import type { StashDB, StashStudio } from "../src/stashdb/client.ts";
import { findStudio, findStudios, NEW_LOGOS_PER_ANSWER, toStashStudio } from "../src/stash/directory.ts";
import { REFUSED } from "../src/stash/images.ts";
import { forKodi } from "../src/stash/kodi.ts";
import { IMAGE_TIMEOUT_MS, LIBRARY_KEY, stashRoute } from "../src/stash/routes.ts";
import { MemoryHost, type NetworkResource } from "../src/testing/memory-host.ts";
import { restartInstanceForTest } from "../src/instance-memory.ts";

const uuid = (n: number) => `${n.toString(16).padStart(8, "0")}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const imageUrl = (id: string) => `https://stashdb.org/images/${id}`;
const SVG_DOC = new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 1"><rect width="4" height="1"/></svg>`);

function studio(n: number, images: { url: string; width: number }[]): StashStudio {
  return { id: uuid(n), name: `Studio ${n}`, urls: [], images, parent: null, performers: { count: 0 } };
}
const svgImage = (id: string) => ({ url: imageUrl(id), width: -1 });
const pngImage = (id: string) => ({ url: imageUrl(id), width: 300 });

/** A host whose network holds the given SVGs, and whose library has no Scenes (counts are 0). */
function logoHost(network: Record<string, NetworkResource> = {}) {
  const host = new MemoryHost({ network });
  (host as unknown as Record<string, unknown>).kinds = { ...host.kinds, browse: () => ({ items: [], total: 0 }) };
  return host;
}

/** A StashDB holding just these Studios. */
const dbOf = (list: StashStudio[]) =>
  ({
    studios: async () => ({ count: list.length, studios: list }),
    studio: async (id: string) => list.find((s) => s.id === id) ?? null,
  }) as unknown as StashDB;

const logoPath = (s: StashStudio, svg: string) => `/stash/studio/${s.id}/logo?i=${svg}&v=${SVG_CLEANER_VERSION}`;
const get = (host: MemoryHost, link: string) => {
  const [path, query] = link.replace(/^\/stash/, "").split("?");
  return stashRoute(host, { method: "GET", path: path!, query: Object.fromEntries(new URLSearchParams(query)) });
};
/** The downloads of StashDB images so far. */
const fetched = (host: MemoryHost) => host.requests.filter((r) => r.url.startsWith("https://stashdb.org/images/"));

describe("SVG-only Studio logos", () => {
  const svg = uuid(0x5001);
  const png = uuid(0x5002);

  it("link an SVG-only Studio to its converted logo, and leave a raster logo as it was", () => {
    const only = studio(1, [svgImage(svg)]);
    assert.equal(toStashStudio(only, 0).image_path, logoPath(only, svg));
    const both = studio(2, [svgImage(svg), pngImage(png)]);
    assert.equal(toStashStudio(both, 0).image_path, imageUrl(png), "a raster image is still linked straight to StashDB");
    assert.equal(toStashStudio(studio(3, []), 0).image_path, null);
  });

  it("serve the SVG as a PNG Ether converted, copying and converting it once", async () => {
    const host = logoHost({ [imageUrl(svg)]: { bytes: SVG_DOC, contentType: "image/svg+xml" } });
    const s = studio(1, [svgImage(svg)]);
    const first = await get(host, logoPath(s, svg));
    assert.equal(first.status, 200);
    assert.equal(first.headers!["Content-Type"], "image/png");
    assert.equal(first.blob!.libraryKey, LIBRARY_KEY);
    assert.match(new TextDecoder().decode(host.blob(first.blob!.ref)!), /^\x89PNG/);
    assert.deepEqual(
      fetched(host).map((r) => [r.url, r.timeoutMs]),
      [[imageUrl(svg), IMAGE_TIMEOUT_MS]],
      "the SVG is fetched, giving up after a few seconds",
    );
    assert.equal(host.rasterized.length, 1);
    assert.equal(host.rasterized[0]!.libraryKey, LIBRARY_KEY);
    assert.deepEqual(host.rasterized[0]!.options, { width: 640, format: "png" });
    // Again, and from another instance (no memory of its own): served from the cache.
    await get(host, logoPath(s, svg));
    restartInstanceForTest(host);
    const other = await get(host, logoPath(s, svg));
    assert.deepEqual([other.status, other.blob!.ref, fetched(host).length, host.rasterized.length], [200, first.blob!.ref, 1, 1]);
  });

  it("clean a logo Ether's check refuses as it is, and convert the cleaned copy", async () => {
    // Illustrator's export: a comment and a stylesheet of class rules.
    const bytes = readFileSync(new URL("./fixtures/svg-logos/7b8ec0ab-9835-4415-8b21-40e8ccb049fc.svg", import.meta.url));
    const host = logoHost({ [imageUrl(svg)]: { bytes, contentType: "image/svg+xml" } });
    const r = await get(host, logoPath(studio(1, [svgImage(svg)]), svg));
    assert.equal(r.status, 200);
    const source = new TextDecoder().decode(host.blob(host.rasterized[0]!.source));
    assert.doesNotMatch(source, /<style|<!--|class=/);
    assert.match(source, /fill="#898989"/);
  });

  it("answer no image, not an error, for an SVG Ether refuses to convert, and stop linking it", async () => {
    const bad = new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><script>alert(1)</script></svg>`);
    const host = logoHost({ [imageUrl(svg)]: { bytes: bad } });
    const s = studio(1, [svgImage(svg)]);
    const r = await get(host, logoPath(s, svg));
    assert.equal(r.status, 404);
    assert.equal(r.blob, undefined);
    // Remembered for every instance: never fetched again, and the Studio now shows no image.
    restartInstanceForTest(host);
    assert.equal((await get(host, logoPath(s, svg))).status, 404);
    assert.equal(fetched(host).length, 1);
    const shown = await findStudio(host, dbOf([s]), s.id);
    assert.equal(shown!.image_path, null);
  });

  it("try once more, with the cleaner, a logo refused before it", async () => {
    const good = uuid(0x5003);
    const still = uuid(0x5004);
    const host = logoHost({
      [imageUrl(good)]: { bytes: readFileSync(new URL("./fixtures/svg-logos/685ae53a-3e42-4c6c-8fa3-0c8c9a0e75f6.svg", import.meta.url)) },
      [imageUrl(still)]: { bytes: readFileSync(new URL("./fixtures/svg-logos/6b120542-d2f1-4e12-9313-a64ff734d08d.svg", import.meta.url)) },
    });
    // What the code before the cleaner kept for a refused logo: no ref and no type.
    await host.kv.put(`images/${good.slice(0, 2)}`, JSON.stringify({ [`svg:${good}`]: ["", ""], [`svg:${still}`]: ["", ""] }));
    const s = studio(1, [svgImage(good)]);
    const t = studio(2, [svgImage(still)]);
    const shown = await findStudios(host, dbOf([s, t]), { per_page: 25 });
    assert.deepEqual(
      shown.studios.map((x: { image_path: string | null }) => x.image_path),
      [logoPath(s, good), logoPath(t, still)],
      "linked again, as not yet tried",
    );
    assert.equal((await get(host, logoPath(s, good))).status, 200, "its DOCTYPE was all Ether refused");
    assert.equal((await get(host, logoPath(t, still))).status, 404, "text, which Ether cannot draw");
    const kept = JSON.parse((await host.kv.get(`images/${still.slice(0, 2)}`))!) as Record<string, [string, string]>;
    assert.deepEqual(kept[`svg${SVG_CLEANER_VERSION}:${still}`], ["", REFUSED], "refused by this cleaner, remembered as such");
    // Once only: neither is fetched again, from this instance or another.
    restartInstanceForTest(host);
    assert.equal((await get(host, logoPath(t, still))).status, 404);
    assert.equal((await get(host, logoPath(s, good))).status, 200);
    assert.equal(fetched(host).length, 2);
    assert.equal((await findStudio(host, dbOf([t]), t.id))!.image_path, null);
  });

  it("give up on a slow SVG with a 504 the app may retry, and convert it next time", async () => {
    const resource: NetworkResource = { bytes: SVG_DOC, delayMs: 30_000 };
    const host = logoHost({ [imageUrl(svg)]: resource });
    const s = studio(1, [svgImage(svg)]);
    const slow = await get(host, logoPath(s, svg));
    assert.equal(slow.status, 504);
    assert.equal(slow.headers!["Cache-Control"], "no-store");
    assert.equal(host.rasterized.length, 0);
    resource.delayMs = 200;
    assert.equal((await get(host, logoPath(s, svg))).status, 200, "not remembered as failed");
  });

  it("link only a few unconverted logos per answer, and every converted one", async () => {
    const list = Array.from({ length: 20 }, (_, i) => studio(100 + i, [svgImage(uuid(0x6000 + i))]));
    const network = Object.fromEntries(list.map((_, i) => [imageUrl(uuid(0x6000 + i)), { bytes: SVG_DOC }]));
    const host = logoHost(network);
    const db = dbOf(list);
    const page = async () => (await findStudios(host, db, { per_page: 25 })).studios.map((s: { image_path: string | null }) => s.image_path);
    const first = await page();
    const linked = first.filter((p) => p !== null) as string[];
    assert.equal(linked.length, NEW_LOGOS_PER_ANSWER, "a grid of SVG logos is not a grid of slow calls");
    for (const link of linked) assert.equal((await get(host, link)).status, 200);
    const second = await page();
    assert.equal(second.filter((p) => p !== null).length, NEW_LOGOS_PER_ANSWER * 2, "converted ones, plus a few more");
    assert.ok(linked.every((l) => second.includes(l)));
  });

  it("counts a network's sub-studios against the same allowance", async () => {
    const children = Array.from({ length: 10 }, (_, i) => ({ id: uuid(0x700 + i), name: `Child ${i}`, images: [svgImage(uuid(0x7100 + i))] }));
    const parent = { ...studio(0x7000, [pngImage(png)]), sub_studios: { studios: children } };
    const host = logoHost();
    const shown = await findStudio(host, dbOf([parent]), parent.id);
    assert.equal(shown!.image_path, imageUrl(png));
    assert.equal(shown!.child_studios.filter((c: { image_path: string | null }) => c.image_path !== null).length, NEW_LOGOS_PER_ANSWER);
  });

  it("send Kodi no adapter image, which its artwork loader could not sign in for", () => {
    const answer = forKodi({ studio: { image_path: "/stash/studio/x/logo?i=y" }, performer: { image_path: imageUrl(png) } });
    assert.deepEqual(answer, { studio: { image_path: "" }, performer: { image_path: imageUrl(png) } });
  });
});
