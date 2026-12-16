// The SVG cleaner run on StashDB Studio logos before Ether rasterises them (plan §7): it rewrites
// benign markup Ether v0.3.17's SVG check refuses, and nothing that check exists to stop.
//
// `etherSvgRefusal` is a port of Ether's `validateSVG`, and `etherRasterRefusal` adds what oksvg
// refuses after it; both agree with the Go code, file by file, on 90 StashDB logos, raw and
// cleaned (checked 2026-11-21 against `internal/artwork/svg.go` and oksvg be6e8873101c).

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { cleanSvg, explicitArcs } from "../src/stash/svg-clean.ts";
import { etherRasterRefusal, etherSvgRefusal } from "../src/testing/ether-svg.ts";

const svg = (body: string, attrs = 'viewBox="0 0 10 10"') => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${attrs}>${body}</svg>`;
const fixture = (name: string) => readFileSync(new URL(`./fixtures/svg-logos/${name}`, import.meta.url), "utf8");

describe("SVG cleaner", () => {
  it("removes a DOCTYPE, with its internal subset, comments and processing instructions", () => {
    const doc = [
      `<?xml version="1.0" encoding="iso-8859-1"?>`,
      `<!-- Generator: Adobe Illustrator -->`,
      `<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [`,
      `  <!ENTITY ns_svg "http://www.w3.org/2000/svg">`,
      `  <!ENTITY ns_flows "http://ns.adobe.com/Flows/1.0/">`,
      `]>`,
      `<svg xmlns="&ns_svg;" viewBox="0 0 10 10"><?xpacket begin="x"?><path d="M0 0h10v10z"/><!-- a > b --></svg>`,
    ].join("\n");
    assert.notEqual(etherSvgRefusal(doc), undefined);
    assert.equal(etherSvgRefusal(doc.replace("iso-8859-1", "utf-8")), "directive");
    const clean = cleanSvg(doc);
    assert.doesNotMatch(clean, /DOCTYPE|ENTITY|<!--|xpacket/);
    assert.match(clean, /^<\?xml version="1.0" encoding="UTF-8"\?>/, "the declaration stays, naming the encoding Ether reads");
    assert.match(clean, /<svg [^>]*xmlns="http:\/\/www.w3.org\/2000\/svg"/, "entities the subset declared are expanded");
    assert.equal(etherRasterRefusal(clean), undefined);
  });

  it("writes class rules as attributes on matching elements and drops the stylesheet", () => {
    const doc = svg(
      `<style type="text/css"><![CDATA[
        /* Illustrator */
        .st0, .st2 { fill: #898989; fill-rule: evenodd; font-family: 'Arial' }
        .st1{fill:url( "#g" );stroke-width:2px}
        rect { stroke: red }
        rect.big { stroke: blue }
      ]]></style>` +
        `<path class="st0" d="M0 0h1v1z"/><path class="st1 st2" fill="#000" d="M0 0h1v1z"/>` +
        `<path class="st0" style="fill:#fff" d="M0 0h1v1z"/><rect width="1" height="1"/><rect class="big" width="2" height="2"/>`,
    );
    assert.equal(etherSvgRefusal(doc), "<style>");
    const clean = cleanSvg(doc);
    assert.doesNotMatch(clean, /<style|class=|font-family/);
    assert.match(clean, /<path d="M0 0h1v1z" fill="#898989" fill-rule="evenodd"\/>/);
    // A stylesheet rule beats the presentation attribute (CSS); the later rule wins between equals.
    assert.match(clean, /<path fill="url\(#g\)" d="M0 0h1v1z" fill-rule="evenodd" stroke-width="2"\/>/);
    assert.match(clean, /<path d="M0 0h1v1z" fill="#fff" fill-rule="evenodd"\/>/, "style=\"…\" beats the stylesheet");
    assert.match(clean, /<rect width="1" height="1" stroke="red"\/>/);
    assert.match(clean, /<rect width="2" height="2" stroke="blue"\/>/, "the more specific selector wins");
    assert.equal(etherRasterRefusal(clean), undefined);
  });

  it("leaves a stylesheet it cannot apply whole, for Ether to refuse", () => {
    for (const css of ["g > path { fill: red }", "@media (min-width: 1px) { .a { fill: red } }", "@import url(http://example.com/a.css);"]) {
      const clean = cleanSvg(svg(`<style>${css}</style><path class="a" d="M0 0h1v1z"/>`));
      assert.match(clean, /<style>/, css);
      assert.match(clean, /class="a"/, css);
      assert.equal(etherSvgRefusal(clean), "<style>", css);
    }
  });

  it("writes style=\"…\" presentation properties as attributes, which oksvg reads and Ether checks", () => {
    // oksvg ignores `stop-color` in `style`, so Illustrator's gradients draw without it.
    const doc = svg(
      `<linearGradient id="g"><stop offset="0" style="stop-color:#FFFFFF;stop-opacity:0.5"/></linearGradient>` +
        `<path style="fill:url(#g);stroke-width:0.26;overflow:visible" d="M0 0h1v1z"/>`,
    );
    assert.equal(etherSvgRefusal(doc), "url()", "Ether wants url(#id) to be the whole value");
    const clean = cleanSvg(doc);
    assert.match(clean, /<stop offset="0" stop-color="#FFFFFF" stop-opacity="0.5"\/>/);
    assert.match(clean, /<path style="overflow:visible" d="M0 0h1v1z" fill="url\(#g\)" stroke-width="0.26"\/>/);
    assert.equal(etherRasterRefusal(clean), undefined);
  });

  it("expands <use> of an element in the document, moved by its x and y", () => {
    const doc = svg(
      `<defs><path id="p" d="M0 0h1v1z" fill="red"/><g id="pair"><use xlink:href="#p"/><use href="#p" x="2"/></g></defs>` +
        `<use xlink:href="#pair" x="1" y="2.5" transform="scale(2)" fill="blue"/>`,
    );
    assert.equal(etherSvgRefusal(doc), "<use>");
    const clean = cleanSvg(doc);
    assert.doesNotMatch(clean, /<use|href/);
    assert.match(clean, /<g fill="blue" transform="scale\(2\) translate\(1 2.5\)"><g><g><path d="M0 0h1v1z" fill="red"\/><\/g><g transform="translate\(2 0\)"><path d="M0 0h1v1z" fill="red"\/><\/g><\/g><\/g>/);
    assert.equal(etherRasterRefusal(clean), undefined);
  });

  it("expands <use> of a <symbol> that draws at its own coordinates, and no other", () => {
    const plain = cleanSvg(svg(`<use href="#s"/><symbol id="s" viewBox="0 0 10 10"><path d="M0 0h1v1z"/></symbol>`));
    assert.match(plain, /<g><g><path d="M0 0h1v1z"\/><\/g><\/g>/);
    assert.equal(etherRasterRefusal(plain), undefined);
    const scaled = cleanSvg(svg(`<use href="#s" width="5" height="5"/><symbol id="s" viewBox="0 0 10 10"><path d="M0 0h1v1z"/></symbol>`));
    assert.match(scaled, /<use href="#s"/);
    assert.equal(etherSvgRefusal(scaled), "<use>");
  });

  it("gives a gradient that borrows another's stops its own, and keeps url(#id) fills", () => {
    const doc = svg(
      `<defs><linearGradient id="a" spreadMethod="pad"><stop offset="0" stop-color="#a0f"/><stop offset="1" stop-color="#fff"/></linearGradient>` +
        `<linearGradient id="b" xlink:href="#a" x1="0" x2="1"/></defs><path fill="url(#b)" d="M0 0h1v1z"/>`,
    );
    assert.equal(etherSvgRefusal(doc), "href/on*");
    const clean = cleanSvg(doc);
    assert.match(clean, /<linearGradient id="b" x1="0" x2="1" spreadMethod="pad"><stop offset="0" stop-color="#a0f"\/><stop offset="1" stop-color="#fff"\/><\/linearGradient>/);
    assert.match(clean, /fill="url\(#b\)"/);
    assert.equal(etherRasterRefusal(clean), undefined);
  });

  it("moves gradients ahead of their use, which oksvg otherwise draws black", () => {
    const clean = cleanSvg(svg(`<path fill="url(#late)" d="M0 0h1v1z"/><linearGradient id="late"><stop offset="0" stop-color="#f00"/></linearGradient>`));
    assert.match(clean, /^<svg[^>]*><defs><linearGradient id="late">.*<\/defs><path fill="url\(#late\)"/);
  });

  it("drops editor metadata, clip paths and hidden content, which oksvg refuses or draws", () => {
    const doc = svg(
      `<sodipodi:namedview id="n" pagecolor="#fff"/><metadata><rdf:RDF/></metadata>` +
        `<clipPath id="c"><path d="M0 0h1v1z"/></clipPath><g clip-path="url(#c)"><path d="M0 0h2v2z"/></g>` +
        `<g style="display:none"><path d="M0 0h3v3z"/></g>`,
      'width="100%" height="100%" viewBox="0 0 10 10"',
    );
    assert.equal(etherSvgRefusal(doc), undefined, "Ether's check passes it…");
    assert.equal(etherRasterRefusal(doc), "oksvg: <namedview>", "…and oksvg refuses it");
    const sized = svg(`<path d="M0 0h1v1z"/>`, 'width="100%" height="100%" viewBox="0 0 10 10"');
    assert.equal(etherRasterRefusal(sized), "no viewBox", "oksvg stops at width=\"100%\" before the viewBox");
    assert.equal(etherRasterRefusal(cleanSvg(sized)), undefined);
    const clean = cleanSvg(doc);
    assert.doesNotMatch(clean, /namedview|metadata|clipPath|h3v3/);
    assert.match(clean, /<svg viewBox="0 0 10 10" /, "the viewBox is read first");
    assert.match(clean, /<g clip-path="url\(#c\)"><path d="M0 0h2v2z"\/><\/g>/);
    assert.equal(etherRasterRefusal(clean), undefined);
  });

  it("does not make unsafe or external content pass", () => {
    const unsafe: Record<string, string> = {
      script: svg(`<script>alert(1)</script><path d="M0 0h1v1z"/>`),
      "event handler": svg(`<path onclick="alert(1)" d="M0 0h1v1z"/>`),
      "external use": svg(`<use xlink:href="http://example.com/a.svg#x"/>`),
      "use of a missing id": svg(`<use href="#nowhere"/>`),
      "use of an image": svg(`<defs><image id="i" href="data:image/png;base64,AAAA"/></defs><use href="#i"/>`),
      "use of a script": svg(`<defs><g id="s"><script>alert(1)</script></g></defs><use href="#s"/>`),
      "link": svg(`<a href="http://example.com"><path d="M0 0h1v1z"/></a>`),
      "external gradient": svg(`<linearGradient id="g" xlink:href="http://example.com/a.svg#g"/>`),
      "url() in a class": svg(`<style>.a{fill:url(http://example.com/x)}</style><path class="a" d="M0 0h1v1z"/>`),
      "url() in style": svg(`<path style="fill:url(http://example.com/x)" d="M0 0h1v1z"/>`),
      "javascript url()": svg(`<path style="stroke:url(javascript:alert(1))" d="M0 0h1v1z"/>`),
      "foreignObject": svg(`<foreignObject><div xmlns="http://www.w3.org/1999/xhtml"/></foreignObject>`),
      "huge number": svg(`<path style="stroke-width:1e9" d="M0 0h1v1z"/>`),
      "self-referencing use": svg(`<g id="loop"><use href="#loop"/></g>`),
    };
    for (const [what, doc] of Object.entries(unsafe)) {
      assert.notEqual(etherSvgRefusal(cleanSvg(doc)), undefined, what);
    }
  });

  it("bounds what it builds: entity expansion and <use> copies stop at Ether's limits", () => {
    const entity = `<!DOCTYPE svg [<!ENTITY a "${"x".repeat(4096)}">]>` + svg(`<desc>${"&a;".repeat(200)}</desc>`);
    assert.equal(cleanSvg(entity), entity, "past 512 KiB it is left for Ether to refuse");
    const many = svg(`<defs><g id="p">${'<path d="M0 0h1v1z"/>'.repeat(50)}</g></defs>${'<use href="#p"/>'.repeat(40)}`);
    const clean = cleanSvg(many);
    assert.ok((clean.match(/<path/g) ?? []).length <= 1024);
    assert.match(clean, /<use href="#p"\/>/, "the copies that would pass the limit are not made");
    assert.notEqual(etherSvgRefusal(clean), undefined);
  });

  it("returns a document it cannot parse unchanged", () => {
    for (const doc of ["<svg><path></svg>", "<svg a=b/>", "not svg", "<svg><!-- open"]) assert.equal(cleanSvg(doc), doc);
  });
});

describe("StashDB logos Ether refused as they were", () => {
  /** Recorded from Ether's Go `validateSVG` and oksvg (see the top of this file). */
  const cases: Record<string, { before: string; after?: string }> = {
    "685ae53a-3e42-4c6c-8fa3-0c8c9a0e75f6.svg": { before: "directive" },
    "3758bc6f-3d6f-47a0-a7e5-51b30d0b8971.svg": { before: "directive" }, // and no viewBox read
    "7b8ec0ab-9835-4415-8b21-40e8ccb049fc.svg": { before: "<style>" },
    "e6f6c974-06cd-4555-b24e-719a61f83cbf.svg": { before: "<style>" },
    "3d969223-a133-41d1-80f4-c7291a10fa52.svg": { before: "href/on*" },
    "1b43b23d-efb0-4343-807d-7a831ae606a0.svg": { before: "url()" },
    "bbdbc697-b103-4f77-a7b0-aec09f4978ed.svg": { before: "<use>" },
    "0fa7f8e6-8a23-45ed-ab64-6931126cafa3.svg": { before: "oksvg: <namedview>" },
    "65002a9a-60e3-44c1-9b4f-8d8d457e4b85.svg": { before: "oksvg: <clipPath>" },
    // Text, which oksvg cannot draw: still refused.
    "6b120542-d2f1-4e12-9313-a64ff734d08d.svg": { before: "href/on*", after: "<text>" },
  };

  it("holds the fixtures this lists", () => {
    assert.deepEqual(readdirSync(new URL("./fixtures/svg-logos/", import.meta.url)).sort(), Object.keys(cases).sort());
  });

  for (const [name, { before, after }] of Object.entries(cases)) {
    it(`${name.slice(0, 8)}: ${before} → ${after ?? "converted"}`, () => {
      const raw = fixture(name);
      assert.equal(etherRasterRefusal(raw), before);
      assert.equal(etherRasterRefusal(cleanSvg(raw)), after);
    });
  }

  it("keeps an Illustrator logo's colours, from its classes", () => {
    const clean = cleanSvg(fixture("7b8ec0ab-9835-4415-8b21-40e8ccb049fc.svg"));
    assert.match(clean, /<path id="X" d="[^"]+" fill-rule="evenodd" clip-rule="evenodd" fill="#898989"\/>/);
    assert.match(clean, /<path id="BLACK" d="[^"]+" fill-rule="evenodd" clip-rule="evenodd" fill="#FFFFFF"\/>/);
  });
});

describe("arcs (#153)", () => {
  it("are written one a command with their flags apart, as oksvg draws them right only so", () => {
    // Ultra Films' logo: implicit repeated arcs, which oksvg drew with the first arc's numbers.
    assert.equal(explicitArcs("M60 0V8.92a6.963 6.963 0 0 1-.725 3.752 3.302 3.302 0 0 1-2.99 1.406Z"), "M60 0V8.92a6.963 6.963 0 0 1 -.725 3.752a3.302 3.302 0 0 1 -2.99 1.406Z");
    assert.equal(explicitArcs("M0 0A5,5 0 0110 10"), "M0 0A5 5 0 0 1 10 10", "compact flags written apart");
    assert.equal(explicitArcs("M0 0a1 1 0 1"), "M0 0a1 1 0 1", "malformed: left as it was");
    assert.equal(explicitArcs("M1e-3 2l3 4"), "M1e-3 2l3 4");
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0a1 1 0 0 0 1 1 1 1 0 0 0 1 1"/></svg>';
    assert.match(cleanSvg(svg), /d="M0 0a1 1 0 0 0 1 1a1 1 0 0 0 1 1"/);
  });

  // #207: any Viewer can have any StashDB image cleaned (`/studio/x/logo?i=`), and the arcs were
  // read by taking the rest of the path as a new string for each number. Ether's guest engine
  // (QuickJS) copies what it slices, so a path of 100,000 arcs made 700,000 copies of what was left
  // of its 1.5 MB, 525 GB in all. Node slices without copying and shows no delay, so the characters
  // sliced are counted here as the guest would copy them.
  it("reads a long path once through, not once for each number", () => {
    const arcs = 100_000;
    const d = `M0 0a${"5 5 0 01 10 10 ".repeat(arcs)}Z`;
    const proto = String.prototype as unknown as Record<string, (this: string, ...args: number[]) => string>;
    const real = { slice: proto.slice!, substring: proto.substring!, substr: proto.substr! };
    let copied = 0;
    for (const [name, cut] of Object.entries(real)) {
      proto[name] = function (...args) {
        const part = cut.apply(this, args);
        copied += part.length;
        return part;
      };
    }
    let out: string;
    try {
      out = explicitArcs(d);
    } finally {
      Object.assign(proto, real);
    }
    assert.ok(copied <= 4 * d.length, `${copied} characters copied for a path of ${d.length}`);
    assert.equal(out.length, "M0 0".length + arcs * "a5 5 0 0 1 10 10".length + 1);
    assert.ok(out.startsWith("M0 0a5 5 0 0 1 10 10a5 5 0 0 1 10 10a") && out.endsWith("a5 5 0 0 1 10 10Z"));
  });
});
