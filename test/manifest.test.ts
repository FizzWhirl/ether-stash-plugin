// The manifest and the code agree on what was asked of Ether.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";

import { DECLARED_LIMITS } from "../src/limits.ts";
import { ADAPTER_KEY, KIND_KEY } from "../src/plugin.ts";
import { WORK_SCHEDULE } from "../src/work/routes.ts";

const manifest = JSON.parse(await readFile(new URL("../manifest.json", import.meta.url), "utf8"));
const ether = manifest.ether;

// The kinds' shape at v1's fresh install (fields and search fields; docs/v1/spec.md). Ether
// re-indexes every item when this differs, compared with only each field's `rules` blanked
// (v0.3.28, indexShapeChanged), so a change here is a rewrite night the Owner schedules.
// Since: `sceneType` (#12, ThePornDB's JAV titles and movies); the Studio as a search field (#151).
const installedShape = JSON.parse(await readFile(new URL("./fixtures/kind-shape-v1.json", import.meta.url), "utf8"));

type Field = { key: string; rules?: boolean };

// Hidden from new Rules conditions and facet pickers (Ether v0.3.28, #976): internal.
const HIDDEN_FROM_RULES: Record<string, string[]> = {
  scene: ["duration", "stashId", "performerIds", "featured"],
};

describe("manifest", () => {
  it("asks for the oldest Ether CI checks (.github/ether-release), so an older Ether refuses the install (minEther, Ether v0.3.34)", async () => {
    const pinned = (await readFile(new URL("../.github/ether-release", import.meta.url), "utf8")).trim();
    assert.equal(`v${manifest.minEther}`, pinned);
  });

  // The README went on saying v0.4.1-beta.4 after the pin moved to v0.4.1 (2026-12-15).
  it("names that Ether in the README: its badge and its Requirements row", async () => {
    const pinned = (await readFile(new URL("../.github/ether-release", import.meta.url), "utf8")).trim();
    const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
    const badge = /img\.shields\.io\/badge\/Ether-(.+)-[0-9a-f]{6}\)/.exec(readme);
    assert.ok(badge, "the README has an Ether badge");
    // shields.io reads a dash in a badge's text as two.
    assert.equal(badge[1]!.replaceAll("--", "-"), pinned);
    assert.ok(readme.includes(`| Ether | **${pinned}** or later`), `the Requirements row says ${pinned} or later`);
  });

  // scripts/ether-check.sh runs a downloaded Ether only when its sha256 is written here, so a
  // release whose builds were swapped under the same tag is refused. Lines of other releases may
  // stand beside the pin's (ether-watch.yml adds a new release's before the pin moves).
  it("pins the sha256 of that Ether's Linux and macOS builds, in `sha256sum` lines", async () => {
    const text = await readFile(new URL("../.github/ether-release.sha256", import.meta.url), "utf8");
    assert.ok(text.endsWith("\n") && !text.includes("\n\n"), "one line each, the last one ended");
    const lines = text.trimEnd().split("\n");
    for (const line of lines) assert.match(line, /^[0-9a-f]{64} {2}ether_[0-9A-Za-z][0-9A-Za-z.-]*_(linux_amd64|darwin_universal)\.tar\.gz$/);
    const builds = lines.map((line) => line.slice(66));
    assert.equal(new Set(builds).size, builds.length, "a build is pinned once");
    const latest = (await readFile(new URL("../.github/ether-latest", import.meta.url), "utf8")).trim().replace(/^v/, "");
    for (const version of new Set([manifest.minEther, latest]))
      for (const platform of ["linux_amd64", "darwin_universal"]) assert.ok(builds.includes(`ether_${version}_${platform}.tar.gz`), `Ether ${version} for ${platform}`);
  });

  // CI checks the package on the oldest supported Ether (minEther) and on the newest release
  // checked; ether-watch moves the newest one, and minEther rises only when the plugin needs it.
  it("checks a newest Ether no older than the oldest supported", async () => {
    const latest = (await readFile(new URL("../.github/ether-latest", import.meta.url), "utf8")).trim();
    // A beta only on a feature branch: `scripts/land-branch.sh` keeps one out of main.
    const release = /^v?(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/;
    const parts = (v: string) => (release.exec(v) ?? assert.fail(`${v} is a release or a beta`)).slice(1).map((n) => (n === undefined ? Infinity : Number(n)));
    const [a, b] = [parts(latest), parts(manifest.minEther)];
    const order = a.map((n, i) => (n === b[i] ? 0 : n - b[i]!)).find((d) => d !== 0) ?? 0;
    assert.ok(order >= 0, `.github/ether-latest ${latest} is not older than minEther ${manifest.minEther}`);
  });

  it("declares exactly the runtime limits the code budgets against", () => {
    assert.deepEqual(ether.runtime.limits, DECLARED_LIMITS);
  });

  it("asks for durable storage: Pack file lists are kept for good in durable blobs (#856)", () => {
    assert.equal(ether.permissions.storage, "durable");
  });

  it("points Ether at the bundle the build writes", () => {
    assert.equal(ether.runtime.kind, "hosted");
    assert.equal(ether.runtime.entry, "dist/plugin.js");
  });

  it("declares the kind and adapter the router serves", () => {
    assert.equal(ether.contributes.mediaKinds[0].key, KIND_KEY);
    const adapter = ether.contributes.frontendAdapters[0];
    assert.equal(adapter.key, ADAPTER_KEY);
    // ADR-0002: each person signs in with an Ether token (v0.3.15, #579).
    assert.equal(adapter.auth, "ether_token");
    // Only the Scene kind is the adapter's; Performers are queried live.
    assert.deepEqual(adapter.libraries, [KIND_KEY]);
  });

  it("only facets on indexed or people fields, or Ether's envelope keys (validateMediaKind, v0.3.16)", () => {
    for (const kind of ether.contributes.mediaKinds) {
    const indexed = new Set(kind.fields.filter((f: { indexed?: boolean; type: string }) => f.indexed || f.type === "people").map((f: { key: string }) => f.key));
    for (const facet of kind.browse.facets) {
      assert.ok(indexed.has(facet) || ["year", "released", "rating"].includes(facet), `facet ${facet}`);
    }
    }
  });

  it("uses adapterOnly only together with a frontend adapter, as Ether's install check requires", () => {
    const kind = ether.contributes.mediaKinds[0];
    if (kind.present?.adapterOnly) assert.ok(ether.contributes.frontendAdapters.length > 0);
  });

  it("declares Background work's schedule, which runs Learned words, and the model permission, and no command", () => {
    assert.ok(ether.schedule.some((s: { call: string; every: string }) => s.call === WORK_SCHEDULE && s.every === "15m"), "15m is Ether's shortest schedule");
    // Ether v0.3.18 (#702): the model also while a viewer searches, on the adapter's `/graphql`
    // only (a declared `searchPaths` entry; `/graphql` is not a conventional search subpath).
    assert.equal(ether.permissions.ai, "complete+search");
    const adapter = ether.contributes.frontendAdapters.find((a: { key: string }) => a.key === "stash");
    assert.deepEqual(adapter.searchPaths, ["/graphql"]);
    assert.ok(ether.capabilities.includes("ui"));
    assert.ok(!ether.contributes.pages.some((p: { route: string }) => p.route === "/ether/view/words"), "no Search words page");
    // No command: one would put a Command search link in Ether's drawer; Diagnostics has the button.
    assert.equal(ether.contributes.commands, undefined);
    for (const gone of ["wordsTitle", "wordsDescription", "learnedPanel", "forgetLabel", "forgetSubmit", "forgetWords", "learnNow"]) assert.equal(ether.strings.en[gone], undefined, gone);
  });

  it("keeps every kind's fields and search fields as installed, so the install rewrites no item", () => {
    for (const kind of ether.contributes.mediaKinds) {
      const fields = kind.fields.map(({ rules: _rules, ...rest }: Field) => rest);
      assert.deepEqual({ fields, searchFields: kind.browse.searchFields }, installedShape[kind.key], kind.key);
    }
  });

  it("hides the internal fields from Rules and facet pickers, and only those", () => {
    for (const kind of ether.contributes.mediaKinds) {
      const hidden = kind.fields.filter((f: Field) => f.rules === false).map((f: Field) => f.key);
      assert.deepEqual(hidden.sort(), [...(HIDDEN_FROM_RULES[kind.key] ?? [])].sort(), kind.key);
      assert.ok(kind.fields.every((f: Field) => f.rules === undefined || f.rules === false), `${kind.key}: rules is only ever false`);
    }
  });
});

describe("the Scenes library in Vela", () => {
  const scene = ether.contributes.mediaKinds.find((k: { key: string }) => k.key === KIND_KEY);

  it("names a Scene's Studio and Scene type on its page", () => {
    const facts = scene.levels[0].presentation.detailFacts as { field: string; label: string }[];
    assert.deepEqual(facts.map((f) => f.field), ["studio", "sceneType"]);
    for (const { field } of facts) assert.ok(scene.fields.some((f: Field) => f.key === field), field);
  });

  // No Scene has a rating of its own (Viewers' are personal): Vela's Top Rated row was the titles from A.
  it("offers no sort by rating, nor the length under Ether's unnamed index", () => {
    assert.ok(!scene.browse.sorts.includes("rating"));
    assert.ok(!scene.browse.sorts.includes("index"));
  });

  it("finds Scenes by their Studio's name", () => {
    assert.ok(scene.browse.searchFields.includes("studio"));
  });
});

describe("the Scene kind's field sorts (ether#948, v0.3.28)", () => {
  const scene = ether.contributes.mediaKinds.find((k: { key: string }) => k.key === KIND_KEY);
  const fieldSorts = (scene.browse.sorts as string[]).filter((s) => s.startsWith("field:"));

  it("declares the length, the two counts and the youngest and oldest age of each gender", () => {
    const genders = ["Female", "Male", "TransFemale", "TransMale", "Intersex", "NonBinary"];
    assert.deepEqual(
      [...fieldSorts].sort(),
      ["field:lengthMinutes", "field:performerCount", "field:tagCount", ...genders.flatMap((g) => [`field:youngest${g}`, `field:oldest${g}`])].sort(),
    );
  });

  it("names only indexed number fields, as Ether's install check asks", () => {
    for (const sort of fieldSorts) {
      const field = scene.fields.find((f: { key: string }) => f.key === sort.slice("field:".length));
      assert.ok(field?.indexed && ["int", "float", "date", "duration"].includes(field.type), sort);
    }
  });
});
