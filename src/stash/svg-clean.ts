// Rewrites benign SVG markup that Ether's SVG check refuses (ether#630, v0.3.17), before a Studio
// logo is handed to `cache.rasterize` (plan §7).
//
// Ether (`internal/artwork/svg.go`, `validateSVG`) refuses any `<!DOCTYPE>`, a processing
// instruction other than the XML declaration, `<style>`, `<use>`, and any `href` attribute; then
// `oksvg` (strict mode) refuses an element it does not know, outside `<defs>`. Most StashDB logos
// are Illustrator or Inkscape exports that trip one of these with markup that draws nothing or can
// be written another way. This module only rewrites that markup; it never works around a limit
// (sizes, counts, numbers, `url()`, scripts, images, text), which Ether still checks afterwards.
//
// QuickJS has no DOMParser, so this is a small tag-level parser: elements, attributes in either
// quote, CDATA, comments, directives and processing instructions. Anything it cannot parse is
// returned unchanged, and Ether decides.

/** Bumped when the cleaner changes, so logos an older one could not get past Ether are tried again. */
export const SVG_CLEANER_VERSION = 2;

/** Ether's `MaxSVGBytes`: a larger document is refused whatever it holds, so is not cleaned. */
const MAX_BYTES = 512 << 10;

/** Ether's element limit: copies for `<use>` stop there, leaving the rest for Ether to refuse. */
const MAX_ELEMENTS = 1024;

interface Attr {
  name: string;
  /** As written: entity references undecoded. */
  raw: string;
  quote: '"' | "'";
}

interface Element {
  kind: "element";
  name: string;
  attrs: Attr[];
  children: Node[];
  parent?: Element;
}

/** Text, CDATA and the XML declaration, kept as written. */
interface Raw {
  kind: "raw";
  text: string;
  cdata?: boolean;
}

type Node = Element | Raw;

const NAME = /^[^\s/>=<"']+/;

const decode = (raw: string): string =>
  raw.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, ref: string) => {
    const r = ref.toLowerCase();
    if (r === "amp") return "&";
    if (r === "lt") return "<";
    if (r === "gt") return ">";
    if (r === "quot") return '"';
    if (r === "apos") return "'";
    const code = r.startsWith("#x") ? parseInt(r.slice(2), 16) : parseInt(r.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

const encode = (value: string): string => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

/** `xlink:href` → `href`: Ether and oksvg compare the local name only. */
const local = (name: string): string => name.slice(name.indexOf(":") + 1);

/** The general entities a DOCTYPE's internal subset declares (Illustrator writes `&ns_svg;`). */
function entitiesOf(doctype: string, into: Map<string, string>): void {
  const re = /<!ENTITY\s+([^\s%]+)\s+(["'])([^"']*)\2\s*>/g;
  for (let m = re.exec(doctype); m; m = re.exec(doctype)) {
    // A value that is itself markup or references other entities is left undefined: the
    // document then fails to parse in Ether, as it would have.
    if (!/[&<]/.test(m[3]!) && !into.has(m[1]!)) into.set(m[1]!, m[3]!);
  }
}

/** The document as a tree under a nameless root, or `undefined` when it is not well-formed. */
function parse(src: string): Element | undefined {
  const doc: Element = { kind: "element", name: "", attrs: [], children: [] };
  const entities = new Map<string, string>();
  let open = doc;
  let rooted = false;
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    const end = lt < 0 ? src.length : lt;
    if (end > i) open.children.push({ kind: "raw", text: src.slice(i, end) });
    if (lt < 0) break;
    i = lt;
    if (src.startsWith("<!--", i)) {
      const end = src.indexOf("-->", i + 4);
      if (end < 0) return undefined;
      i = end + 3;
    } else if (src.startsWith("<![CDATA[", i)) {
      const end = src.indexOf("]]>", i + 9);
      if (end < 0) return undefined;
      open.children.push({ kind: "raw", text: src.slice(i, end + 3), cdata: true });
      i = end + 3;
    } else if (src.startsWith("<!", i)) {
      // A directive (`<!DOCTYPE …>`), with an internal subset in brackets and quoted strings.
      let depth = 0;
      let quote = "";
      let j = i + 2;
      for (; j < src.length; j++) {
        const c = src[j]!;
        if (quote) {
          if (c === quote) quote = "";
        } else if (c === '"' || c === "'") quote = c;
        else if (c === "[") depth++;
        else if (c === "]") depth--;
        else if (c === ">" && depth <= 0) break;
      }
      if (j >= src.length) return undefined;
      entitiesOf(src.slice(i, j + 1), entities);
      i = j + 1;
    } else if (src.startsWith("<?", i)) {
      const end = src.indexOf("?>", i + 2);
      if (end < 0) return undefined;
      // Only the XML declaration before the root survives, as Ether requires. The text here is
      // already decoded, and goes back to Ether as UTF-8, which is all its decoder reads.
      const pi = src.slice(i, end + 2);
      if (/^<\?xml[\s?]/.test(pi) && !rooted) {
        open.children.push({ kind: "raw", text: pi.replace(/(\sencoding\s*=\s*)(["'])[^"']*\2/, "$1$2UTF-8$2") });
      }
      i = end + 2;
    } else if (src.startsWith("</", i)) {
      const m = /^<\/([^\s>]+)\s*>/.exec(src.slice(i, i + 256));
      if (!m || m[1] !== open.name || !open.parent) return undefined;
      open = open.parent;
      i += m[0].length;
    } else {
      const name = NAME.exec(src.slice(i + 1, i + 257))?.[0];
      if (!name) return undefined;
      const el: Element = { kind: "element", name, attrs: [], children: [], parent: open };
      let j = i + 1 + name.length;
      let closed = false;
      for (;;) {
        while (j < src.length && /\s/.test(src[j]!)) j++;
        if (src.startsWith("/>", j)) {
          closed = true;
          j += 2;
          break;
        }
        if (src[j] === ">") {
          j++;
          break;
        }
        const attr = NAME.exec(src.slice(j, j + 256))?.[0];
        if (!attr) return undefined;
        j += attr.length;
        while (j < src.length && /\s/.test(src[j]!)) j++;
        if (src[j] !== "=") return undefined;
        j++;
        while (j < src.length && /\s/.test(src[j]!)) j++;
        const quote = src[j];
        if (quote !== '"' && quote !== "'") return undefined;
        const end = src.indexOf(quote, j + 1);
        if (end < 0) return undefined;
        el.attrs.push({ name: attr, raw: src.slice(j + 1, end), quote });
        j = end + 1;
      }
      open.children.push(el);
      rooted = true;
      if (!closed) open = el;
      i = j;
    }
  }
  if (open !== doc) return undefined;
  if (entities.size) {
    // Each reference is replaced once, never recursively, and the growth is bounded: past
    // `MAX_BYTES` Ether refuses the document anyway, so cleaning gives up.
    let grown = 0;
    const expand = (s: string) =>
      s.replace(/&([^\s&;#]+);/g, (whole, name: string) => {
        if (!entities.has(name)) return whole;
        const value = encode(entities.get(name)!);
        grown += value.length;
        if (grown > MAX_BYTES) throw new Error("entities expand too far");
        return value;
      });
    try {
      walk(doc, (el) => {
        for (const a of el.attrs) a.raw = expand(a.raw);
        for (const c of el.children) if (c.kind === "raw" && !c.cdata) c.text = expand(c.text);
      });
    } catch {
      return undefined;
    }
  }
  return doc;
}

function serialize(node: Node): string {
  if (node.kind === "raw") return node.text;
  const inner = node.children.map(serialize).join("");
  if (!node.name) return inner;
  const attrs = node.attrs.map((a) => ` ${a.name}=${a.quote}${a.raw}${a.quote}`).join("");
  return node.children.length ? `<${node.name}${attrs}>${inner}</${node.name}>` : `<${node.name}${attrs}/>`;
}

/** Every element, parents before children; `visit` may not remove the one it is given. */
function walk(el: Element, visit: (el: Element) => void): void {
  for (const c of [...el.children]) {
    if (c.kind === "element") {
      visit(c);
      walk(c, visit);
    }
  }
}

const elements = (doc: Element): Element[] => {
  const all: Element[] = [];
  walk(doc, (el) => all.push(el));
  return all;
};

function remove(el: Element): void {
  const siblings = el.parent!.children;
  siblings.splice(siblings.indexOf(el), 1);
}

const attrOf = (el: Element, name: string): Attr | undefined => el.attrs.find((a) => a.name === name);
const valueOf = (el: Element, name: string): string | undefined => {
  const a = attrOf(el, name);
  return a ? decode(a.raw) : undefined;
};

function setAttr(el: Element, name: string, value: string): void {
  const a = attrOf(el, name);
  if (a) {
    a.raw = encode(value);
    a.quote = '"';
  } else el.attrs.push({ name, raw: encode(value), quote: '"' });
}

const dropAttr = (el: Element, test: (a: Attr) => boolean) => {
  el.attrs = el.attrs.filter((a) => !test(a));
};

function clone(el: Element, parent: Element): Element {
  const copy: Element = { kind: "element", name: el.name, attrs: el.attrs.map((a) => ({ ...a })), children: [], parent };
  copy.children = el.children.map((c) => (c.kind === "raw" ? { ...c } : clone(c, copy)));
  return copy;
}

const hrefOf = (el: Element): Attr | undefined => el.attrs.find((a) => local(a.name).toLowerCase() === "href");

/** `#id` → the element with that id, or `undefined` for anything else (an external link). */
function target(el: Element, ids: Map<string, Element>): Element | undefined {
  const href = hrefOf(el);
  const m = href && /^\s*#([^\s#]+)\s*$/.exec(decode(href.raw));
  return m ? ids.get(m[1]!) : undefined;
}

function idsOf(doc: Element): Map<string, Element> {
  const ids = new Map<string, Element>();
  walk(doc, (el) => {
    const id = valueOf(el, "id");
    if (id !== undefined && !ids.has(id)) ids.set(id, el);
  });
  return ids;
}

// ---- 1. Markup that draws nothing ----

/**
 * Editor bookkeeping (`<metadata>`, `<sodipodi:namedview>`, anything in the Inkscape or Sodipodi
 * namespaces) and `<clipPath>`, which oksvg refuses outside `<defs>` and ignores inside: the
 * rendering is what Ether draws for a clip path in `<defs>`.
 */
function dropNonDrawing(doc: Element): void {
  for (const el of elements(doc)) {
    const name = el.name.toLowerCase();
    if (name === "metadata" || name === "clippath" || /^(sodipodi|inkscape):/.test(name)) remove(el);
  }
}

// ---- 2. Styles ----

/** CSS properties that are also SVG presentation attributes, which oksvg and Ether read as such. */
const PRESENTATION = new Set([
  "fill",
  "stroke",
  "stroke-width",
  "opacity",
  "fill-opacity",
  "stroke-opacity",
  "fill-rule",
  "clip-rule",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "display",
  "visibility",
  "stop-color",
  "stop-opacity",
]);

const NUMERIC = new Set(["stroke-width", "opacity", "fill-opacity", "stroke-opacity", "stroke-miterlimit", "stroke-dashoffset", "stop-opacity"]);

interface Declaration {
  property: string;
  value: string;
  important: boolean;
}

/** Split on `sep` outside parentheses and quotes (`url(data:…;base64,…)`). */
function splitTop(s: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === sep && depth === 0) {
      parts.push(s.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(s.slice(start));
  return parts;
}

/** `fill: #fff` and the like; other properties are dropped with the stylesheet. */
function declarations(body: string): { kept: Declaration[]; rest: string[] } {
  const kept: Declaration[] = [];
  const rest: string[] = [];
  for (const part of splitTop(body, ";")) {
    const colon = part.indexOf(":");
    if (colon < 0) {
      if (part.trim()) rest.push(part.trim());
      continue;
    }
    const property = part.slice(0, colon).trim().toLowerCase();
    let value = part.slice(colon + 1).trim();
    const important = /!\s*important\s*$/i.test(value);
    if (important) value = value.replace(/!\s*important\s*$/i, "").trim();
    if (!PRESENTATION.has(property) || !value) {
      rest.push(part.trim());
      continue;
    }
    // `url("#a")` → `url(#a)`, the only `url()` Ether accepts; `2px` → `2` where oksvg wants a number.
    value = value.replace(/url\(\s*(["']?)(#[^"'()\s]+)\1\s*\)/gi, "url($2)");
    if (NUMERIC.has(property)) value = value.replace(/^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)px$/i, "$1");
    kept.push({ property, value, important });
  }
  return { kept, rest };
}

interface Rule {
  tag?: string;
  classes: string[];
  specificity: number;
  order: number;
  declarations: Declaration[];
}

/** The rules of a stylesheet, or `undefined` when one that styles drawing is beyond simple selectors. */
function rulesOf(css: string, order: { n: number }): Rule[] | undefined {
  const rules: Rule[] = [];
  let s = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (;;) {
    s = s.trimStart();
    if (!s) return rules;
    if (s.startsWith("@")) {
      const at = /^@([\w-]+)/.exec(s)?.[1]?.toLowerCase();
      const semi = s.indexOf(";");
      const brace = s.indexOf("{");
      if (brace < 0 || (semi >= 0 && semi < brace)) {
        if (at !== "charset") return undefined; // `@import` and the like
        s = s.slice(semi < 0 ? s.length : semi + 1);
        continue;
      }
      if (at !== "font-face") return undefined; // `@media` and the like
      const close = s.indexOf("}", brace);
      if (close < 0) return undefined;
      s = s.slice(close + 1);
      continue;
    }
    const open = s.indexOf("{");
    const close = s.indexOf("}", open);
    if (open < 0 || close < 0) return undefined;
    const { kept } = declarations(s.slice(open + 1, close));
    for (const selector of s.slice(0, open).split(",")) {
      const m = /^([a-zA-Z][\w-]*|\*)?((?:\.[\w-]+)*)$/.exec(selector.trim());
      if (!m || (!m[1] && !m[2])) {
        if (kept.length) return undefined;
        continue;
      }
      const tag = m[1] && m[1] !== "*" ? m[1] : undefined;
      const classes = m[2] ? m[2].slice(1).split(".") : [];
      rules.push({ tag, classes, specificity: classes.length * 10 + (tag ? 1 : 0), order: order.n++, declarations: kept });
    }
    s = s.slice(close + 1);
  }
}

const styleText = (el: Element): string =>
  el.children.map((c) => (c.kind === "element" ? "" : c.cdata ? c.text.slice(9, -3) : decode(c.text))).join("");

/**
 * Write `<style>` rules and `style="…"` declarations as presentation attributes, by the CSS
 * cascade: a stylesheet rule beats the element's presentation attribute, `style="…"` beats both,
 * and `!important` beats those. oksvg reads `style="…"` for most properties but not `stop-color`
 * or `stop-opacity`, and Ether checks numbers only in attributes, so declarations become
 * attributes even without a stylesheet. A stylesheet with a selector or at-rule beyond this is
 * left whole, and Ether refuses the document.
 */
function inlineStyles(doc: Element): void {
  const sheets = elements(doc).filter((el) => local(el.name).toLowerCase() === "style");
  const order = { n: 0 };
  let rules: Rule[] | undefined = [];
  for (const sheet of sheets) {
    const found = rulesOf(styleText(sheet), order);
    if (!found) {
      rules = undefined;
      break;
    }
    rules.push(...found);
  }
  const inlineSheets = rules !== undefined;
  for (const el of elements(doc)) {
    if (local(el.name).toLowerCase() === "style") continue;
    const cascade: Array<{ d: Declaration; rank: number; order: number }> = [];
    if (inlineSheets) {
      const classes = new Set((valueOf(el, "class") ?? "").split(/\s+/).filter(Boolean));
      for (const rule of rules!) {
        if (rule.tag && rule.tag !== el.name) continue;
        if (!rule.classes.every((c) => classes.has(c))) continue;
        for (const d of rule.declarations) cascade.push({ d, rank: (d.important ? 2000 : 0) + rule.specificity, order: rule.order });
      }
      dropAttr(el, (a) => a.name === "class");
    }
    const style = attrOf(el, "style");
    if (style) {
      const { kept, rest } = declarations(decode(style.raw));
      for (const d of kept) cascade.push({ d, rank: d.important ? 3000 : 1000, order: 0 });
      if (rest.length) setAttr(el, "style", rest.join(";"));
      else dropAttr(el, (a) => a === style);
    }
    cascade.sort((a, b) => a.rank - b.rank || a.order - b.order);
    for (const { d } of cascade) setAttr(el, d.property, d.value);
  }
  if (inlineSheets) for (const sheet of sheets) remove(sheet);
}

// ---- 3. References ----

const GRADIENT = /^(linear|radial)gradient$/i;
const GEOMETRY: Record<string, string[]> = {
  lineargradient: ["x1", "y1", "x2", "y2"],
  radialgradient: ["cx", "cy", "r", "fx", "fy", "fr"],
};

/**
 * A gradient that borrows another's stops (`<linearGradient xlink:href="#a">`, as Inkscape
 * writes them) gets its own copy, and the attributes it does not set, so the `href` can go.
 * oksvg ignores the link, drawing such a gradient without stops.
 */
function ownGradients(doc: Element): void {
  const ids = idsOf(doc);
  for (const el of elements(doc)) {
    if (!GRADIENT.test(el.name) || !hrefOf(el)) continue;
    const chain: Element[] = [];
    for (let at = target(el, ids); at && GRADIENT.test(at.name) && !chain.includes(at) && at !== el && chain.length < 8; at = target(at, ids)) {
      chain.push(at);
      if (!hrefOf(at)) break;
    }
    const last = chain[chain.length - 1];
    if (!last || hrefOf(last)) continue; // dangling, a loop, or too long: left for Ether
    const hasStops = (g: Element) => g.children.some((c) => c.kind === "element" && local(c.name) === "stop");
    if (!hasStops(el)) {
      const source = chain.find(hasStops);
      if (source) el.children = source.children.map((c) => (c.kind === "raw" ? { ...c } : clone(c, el)));
    }
    const inherited = ["gradientUnits", "gradientTransform", "spreadMethod"];
    for (const g of chain) {
      const names = [...inherited, ...(g.name.toLowerCase() === el.name.toLowerCase() ? (GEOMETRY[el.name.toLowerCase()] ?? []) : [])];
      for (const name of names) {
        const a = attrOf(g, name);
        if (a && !attrOf(el, name)) el.attrs.push({ ...a });
      }
    }
    dropAttr(el, (a) => a === hrefOf(el));
  }
}

const isAncestor = (a: Element, of: Element) => {
  for (let p: Element | undefined = of; p; p = p.parent) if (p === a) return true;
  return false;
};

const numbers = (s: string | undefined) => (s ?? "").trim().split(/[\s,]+/).map(Number).join(" ");

/**
 * Whether a `<symbol>` draws at its own coordinates where `use` places it: the use gives it the
 * whole viewport (no width or height, or 100%) and its viewBox is none or the root's.
 */
function plainSymbol(symbol: Element, use: Element, doc: Element): boolean {
  const full = (v: string | undefined) => v === undefined || v.trim() === "100%";
  if (!full(valueOf(use, "width")) || !full(valueOf(use, "height"))) return false;
  const own = valueOf(symbol, "viewBox");
  const root = doc.children.find((c): c is Element => c.kind === "element");
  return own === undefined || (root !== undefined && numbers(own) === numbers(valueOf(root, "viewBox")));
}

/**
 * `<use href="#id">` becomes a `<g>` holding a copy of the element it names, moved by the use's
 * `x`/`y`. A `<symbol>` is copied as a `<g>` when it draws at its own coordinates
 * (`plainSymbol`); other symbols and nested `<svg>` (which scale into their own viewport), a
 * missing id, an external link, or a reference loop are left for Ether to refuse. Symbols are
 * then dropped: one never draws by itself, and oksvg refuses the element.
 */
function expandUses(doc: Element): void {
  const ids = idsOf(doc);
  let budget = MAX_ELEMENTS - elements(doc).length;
  const expand = (use: Element, depth: number) => {
    const source = target(use, ids);
    if (!source || depth > 8 || isAncestor(source, use)) return;
    const kind = local(source.name).toLowerCase();
    if (kind === "svg" || (kind === "symbol" && !plainSymbol(source, use, doc))) return;
    const cost = 2 + elements(source).length; // the `<g>`, the copy and its content
    if (cost > budget) return;
    budget -= cost;
    const g: Element = { kind: "element", name: "g", attrs: [], children: [], parent: use.parent };
    const x = valueOf(use, "x")?.trim() || "0";
    const y = valueOf(use, "y")?.trim() || "0";
    const moves = [valueOf(use, "transform")?.trim(), x !== "0" || y !== "0" ? `translate(${x} ${y})` : ""].filter(Boolean).join(" ");
    for (const a of use.attrs) {
      if (!["x", "y", "width", "height", "transform"].includes(a.name) && local(a.name).toLowerCase() !== "href") g.attrs.push(a);
    }
    if (moves) setAttr(g, "transform", moves);
    const copy = clone(source, g);
    dropAttr(copy, (a) => a.name === "id");
    if (kind === "symbol") {
      copy.name = "g";
      dropAttr(copy, (a) => a.name === "viewBox" || a.name === "preserveAspectRatio");
    }
    g.children = [copy];
    const siblings = use.parent!.children;
    siblings[siblings.indexOf(use)] = g;
    for (const inner of [copy, ...elements(copy)]) if (local(inner.name).toLowerCase() === "use") expand(inner, depth + 1);
  };
  for (const el of elements(doc)) if (local(el.name).toLowerCase() === "use") expand(el, 0);
  for (const el of elements(doc)) if (local(el.name).toLowerCase() === "symbol") remove(el);
}

/** oksvg draws `display="none"` content; it is not meant to be seen. */
function dropHidden(doc: Element): void {
  for (const el of elements(doc)) {
    if (valueOf(el, "display")?.trim().toLowerCase() !== "none") continue;
    let inDefs = false;
    for (let p = el.parent; p; p = p.parent) if (/^(defs|lineargradient|radialgradient|pattern|symbol)$/i.test(local(p.name))) inDefs = true;
    if (!inDefs && el.parent) remove(el);
  }
}

/**
 * oksvg looks a gradient up when it reads the `fill="url(#id)"` naming it, and draws black for
 * one it has not reached yet; SVG allows the gradient anywhere. Every gradient moves, in order,
 * into a `<defs>` at the start of the root, where it draws nothing, as anywhere else.
 */
function gradientsFirst(doc: Element): void {
  const root = doc.children.find((c): c is Element => c.kind === "element");
  if (!root) return;
  const gradients = elements(root).filter((el) => GRADIENT.test(local(el.name)) && !elementAncestor(el, (p) => GRADIENT.test(local(p.name))));
  if (!gradients.length) return;
  const defs: Element = { kind: "element", name: "defs", attrs: [], children: [], parent: root };
  for (const g of gradients) {
    remove(g);
    g.parent = defs;
    defs.children.push(g);
  }
  root.children.unshift(defs);
}

function elementAncestor(el: Element, test: (p: Element) => boolean): boolean {
  for (let p = el.parent; p; p = p.parent) if (test(p)) return true;
  return false;
}

/**
 * oksvg reads the root's attributes in order and stops at the first size it cannot parse
 * (`width="100%"`, `"2.6in"`), so a viewBox after one is never read and Ether refuses the
 * document as having no size. The viewBox goes first; nothing else depends on the order.
 */
function viewBoxFirst(doc: Element): void {
  const root = doc.children.find((c): c is Element => c.kind === "element");
  const viewBox = root?.attrs.find((a) => a.name === "viewBox");
  if (root && viewBox) root.attrs = [viewBox, ...root.attrs.filter((a) => a !== viewBox)];
}

// Sticky, each read from where the last ended (`lastIndex`): the guest's engine (QuickJS) copies
// what `slice` takes, so reading each number from a slice of the rest made a long path's cost the
// square of its length, and any Viewer can ask for any StashDB image's logo (#207).
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const FLAG = /[01]/y;
const SEPARATORS = /[\s,]*/y;

/** An arc command's parameters, 7 an arc, its two flags single digits however written; null if malformed. */
function arcParameters(text: string): string[] | null {
  const out: string[] = [];
  let i = 0;
  while (true) {
    SEPARATORS.lastIndex = i;
    SEPARATORS.exec(text);
    i = SEPARATORS.lastIndex;
    if (i >= text.length) break;
    const next = out.length % 7 === 3 || out.length % 7 === 4 ? FLAG : NUMBER;
    next.lastIndex = i;
    const m = next.exec(text);
    if (!m) return null;
    out.push(m[0]);
    i = next.lastIndex;
  }
  return out.length > 0 && out.length % 7 === 0 ? out : null;
}

/**
 * Path data with every arc under its own command letter and its flags written apart. oksvg draws
 * each arc after the first of one `a`/`A` command with the first arc's parameters (`addSeg` hands
 * `AddArcFromA`'s `rasterx.AddArc` the whole list, oksvg v0.0.0-20221011165216), and reads compact
 * flags (`011`) as one number: the round letters of Ultra Films' logo came out as blobs (#153).
 * The same arcs, written another way.
 */
export function explicitArcs(d: string): string {
  return d.replace(/([Aa])([^MmZzLlHhVvCcSsQqTtAa]*)/g, (whole, command: string, text: string) => {
    const p = arcParameters(text);
    if (!p) return whole;
    const arcs: string[] = [];
    for (let i = 0; i < p.length; i += 7) arcs.push(command + p.slice(i, i + 7).join(" "));
    return arcs.join("");
  });
}

/** Every `d` with its arcs written one a command (`explicitArcs`). */
function splitArcs(doc: Element): void {
  for (const el of elements(doc)) {
    const d = attrOf(el, "d");
    if (d && /[Aa]/.test(d.raw) && !d.raw.includes("&")) d.raw = explicitArcs(d.raw);
  }
}

/**
 * The SVG with benign markup Ether refuses rewritten: DOCTYPE, comments and stray processing
 * instructions removed; stylesheets and `style="…"` written as attributes; internal `<use>` and
 * gradient links expanded; editor metadata, clip paths and hidden content dropped; the root's
 * viewBox read first; arcs written one a command, as oksvg draws them right only so. Anything else, safe or not, is left as it was.
 */
export function cleanSvg(svg: string): string {
  if (svg.length > 4 * MAX_BYTES) return svg; // Ether refuses it whatever it holds
  const doc = parse(svg.replace(/^\uFEFF/, ""));
  if (!doc) return svg;
  dropNonDrawing(doc);
  inlineStyles(doc);
  ownGradients(doc);
  expandUses(doc);
  dropHidden(doc);
  gradientsFirst(doc);
  viewBoxFirst(doc);
  splitArcs(doc);
  return serialize(doc);
}
