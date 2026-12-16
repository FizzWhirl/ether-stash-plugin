// A port of Ether v0.3.17's SVG safety check (`validateSVG` and `safeSVGNumbers` in
// `internal/artwork/svg.go`), for tests: the memory host's `cache.rasterize` refuses what Ether
// refuses, and logo fixtures can be checked without an Ether.
//
// Go's `encoding/xml` decoder is emulated as far as these rules see it: comments and CDATA pass,
// any `<!…>` is a Directive, `<?target …?>` a ProcInst, names split at the first colon (`xlink:href`
// has the local name `href`), attribute values entity-decoded, and a malformed document, an
// undefined entity or a mismatched end tag an error. Checked against the Go function on the 90
// StashDB logos in `test/fixtures/svg-logos/` (plan §7): the same verdict on each, cleaned or not.
//
// It does not cover oksvg's own refusals after the check (an element it does not know outside
// `<defs>`, a missing viewBox).

const MAX_SVG_BYTES = 512 << 10;

const utf8Length = (s: string) => new TextEncoder().encode(s).length;

/** Go's `xml.Name.Local`: the part after the first colon, unless that leaves either side empty. */
function localName(s: string): string {
  const i = s.indexOf(":");
  return i < 1 || i > s.length - 2 ? s : s.slice(i + 1);
}

/** Entity-decode as Go's strict decoder does, or `undefined` for an unknown or broken reference. */
function decodeText(s: string): string | undefined {
  let out = "";
  let i = 0;
  for (;;) {
    const amp = s.indexOf("&", i);
    if (amp < 0) return out + s.slice(i);
    out += s.slice(i, amp);
    const semi = s.indexOf(";", amp);
    if (semi < 0) return undefined;
    const ref = s.slice(amp + 1, semi);
    const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    if (ref in named) out += named[ref];
    else if (/^#x[0-9a-fA-F]+$/.test(ref) || /^#[0-9]+$/.test(ref)) {
      const code = ref[1] === "x" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      if (!(code > 0 && code <= 0x10ffff)) return undefined;
      out += String.fromCodePoint(code);
    } else return undefined;
    i = semi + 1;
  }
}

/** Ether's `safeSVGNumbers`: every number finite, within ±1e6, and at most 2048 of them. */
export function safeSVGNumbers(s: string): boolean {
  const lower = s.toLowerCase();
  if (lower.includes("nan") || lower.includes("inf")) return false;
  const digit = (c: string | undefined) => c !== undefined && c >= "0" && c <= "9";
  let count = 0;
  for (let i = 0; i < s.length; ) {
    const c = s[i]!;
    if (!digit(c) && c !== "." && c !== "-" && c !== "+") {
      i++;
      continue;
    }
    const start = i;
    if (c === "-" || c === "+") i++;
    let digits = false;
    while (digit(s[i])) {
      digits = true;
      i++;
    }
    if (s[i] === ".") {
      i++;
      while (digit(s[i])) {
        digits = true;
        i++;
      }
    }
    if (!digits) return false;
    if (s[i] === "e" || s[i] === "E") {
      i++;
      if (s[i] === "-" || s[i] === "+") i++;
      const exponent = i;
      while (digit(s[i])) i++;
      if (exponent === i) return false;
    }
    const value = Number(s.slice(start, i));
    if (!Number.isFinite(value) || Math.abs(value) > 1e6) return false;
    if (++count > 2048) return false;
  }
  return true;
}

const URL_OK = (lower: string) =>
  lower.startsWith("url(#") && lower.endsWith(")") && lower.split("url(").length - 1 === 1 && !/[() \t\r\n"']/.test(lower.slice(5, -1));

/** Ether's `validateSVG`: `undefined` when it accepts the document, else the first rule it breaks. */
export function etherSvgRefusal(svg: string): string | undefined {
  const size = utf8Length(svg);
  if (size === 0 || size > MAX_SVG_BYTES) return "size";
  let elements = 0;
  let paths = 0;
  let depth = 0;
  let pathBytes = 0;
  let root = false;
  const stack: string[] = [];
  let i = 0;
  while (i < svg.length) {
    const lt = svg.indexOf("<", i);
    const text = svg.slice(i, lt < 0 ? svg.length : lt);
    if (text && decodeText(text) === undefined) return "xml error";
    if (lt < 0) break;
    i = lt;
    if (svg.startsWith("<!--", i)) {
      const end = svg.indexOf("-->", i + 4);
      if (end < 0) return "xml error";
      i = end + 3;
    } else if (svg.startsWith("<![CDATA[", i)) {
      const end = svg.indexOf("]]>", i + 9);
      if (end < 0) return "xml error";
      i = end + 3;
    } else if (svg.startsWith("<!", i)) {
      return "directive";
    } else if (svg.startsWith("<?", i)) {
      const end = svg.indexOf("?>", i + 2);
      if (end < 0) return "xml error";
      const target = /^<\?([^\s?]+)/.exec(svg.slice(i, end + 2))?.[1];
      if (target !== "xml" || root) return "processing instruction";
      const encoding = /\sencoding\s*=\s*["']([^"']*)["']/.exec(svg.slice(i, end + 2))?.[1];
      if (encoding && !/^utf-?8$/i.test(encoding)) return "xml error";
      i = end + 2;
    } else if (svg.startsWith("</", i)) {
      const m = /^<\/([^\s>]+)\s*>/.exec(svg.slice(i, i + 512));
      if (!m || stack.pop() !== m[1]) return "xml error";
      depth--;
      i += m[0].length;
    } else {
      const name = /^[^\s/>=<"']+/.exec(svg.slice(i + 1, i + 513))?.[0];
      if (!name) return "xml error";
      let j = i + 1 + name.length;
      const attrs: Array<[string, string]> = [];
      let selfClosing = false;
      for (;;) {
        while (j < svg.length && /\s/.test(svg[j]!)) j++;
        if (svg.startsWith("/>", j)) {
          selfClosing = true;
          j += 2;
          break;
        }
        if (svg[j] === ">") {
          j++;
          break;
        }
        const attr = /^[^\s/>=<"']+/.exec(svg.slice(j, j + 512))?.[0];
        if (!attr) return "xml error";
        j += attr.length;
        while (j < svg.length && /\s/.test(svg[j]!)) j++;
        if (svg[j] !== "=") return "xml error";
        j++;
        while (j < svg.length && /\s/.test(svg[j]!)) j++;
        const quote = svg[j];
        if (quote !== '"' && quote !== "'") return "xml error";
        const end = svg.indexOf(quote, j + 1);
        if (end < 0) return "xml error";
        const raw = svg.slice(j + 1, end);
        if (raw.includes("<")) return "xml error";
        const value = decodeText(raw);
        if (value === undefined) return "xml error";
        attrs.push([attr, value]);
        j = end + 1;
      }
      i = j;

      depth++;
      elements++;
      if (depth > 64 || elements > 1024) return "too many elements";
      const local = localName(name).toLowerCase();
      if (!root) {
        if (local !== "svg") return "root";
        root = true;
      }
      if (["script", "foreignobject", "image", "use", "text", "style"].includes(local)) return `<${local}>`;
      if (local === "path" && ++paths > 128) return ">128 paths";
      for (const [attrName, attrValue] of attrs) {
        const key = localName(attrName).toLowerCase();
        const value = attrValue.trim();
        const bytes = utf8Length(value);
        if (bytes > 16384) return "attribute >16 KiB";
        if (key.startsWith("on") || key === "href") return "href/on*";
        if ((local === "path" && key === "d") || key === "points") {
          pathBytes += bytes;
          if (bytes > 8192) return "path >8 KiB";
          if (pathBytes > 32768) return "paths >32 KiB";
        }
        if (["d", "points", "transform", "viewbox", "x", "y", "x1", "x2", "y1", "y2", "cx", "cy", "r", "rx", "ry", "width", "height", "stroke-width"].includes(key)) {
          if (!safeSVGNumbers(value)) return "numbers";
        }
        const lower = value.toLowerCase();
        if (lower.includes("url(") && !URL_OK(lower)) return "url()";
      }
      if (selfClosing) depth--;
      else stack.push(name);
    }
  }
  if (!root || depth !== 0 || stack.length) return root ? "xml error" : "root";
  return undefined;
}

/** The elements oksvg draws or keeps (`drawFuncs`); any other outside `<defs>` fails its strict mode. */
const OKSVG_ELEMENTS = new Set(["svg", "g", "line", "stop", "rect", "circle", "ellipse", "polyline", "polygon", "path", "desc", "defs", "style", "title", "linearGradient", "radialGradient", "use"]);

/**
 * What `Rasterize` refuses after `validateSVG`, as far as these logos meet it: oksvg's strict
 * mode fails on an element it does not know outside `<defs>`, and Ether refuses a document whose
 * viewBox oksvg never read (its root reader stops at a `width`/`height` it cannot parse, such as
 * `100%`). For a document `etherSvgRefusal` accepted, so well-formed.
 */
export function oksvgRefusal(svg: string): string | undefined {
  const body = svg.replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "");
  const tag = /<(\/?)([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
  let defs = 0;
  let first = true;
  let sized = true; // checked after parsing, as Rasterize does
  for (let m = tag.exec(body); m; m = tag.exec(body)) {
    const [, close, name, attrs, selfClosing] = m;
    const local = localName(name!);
    if (close) {
      if (local === "defs") defs--;
      continue;
    }
    if (first) {
      // oksvg's `svgF`: attributes in order, returning at the first it cannot parse.
      first = false;
      let [w, h, width, height] = [0, 0, 0, 0];
      const read = () => {
        for (const [, attr, , value] of attrs!.matchAll(/([^\s=]+)\s*=\s*(["'])([\s\S]*?)\2/g)) {
          const key = localName(attr!);
          if (key === "viewBox") {
            const n = value!.trim().split(/[\s,]+/).map(Number);
            if (n.length !== 4 || n.some((x) => !Number.isFinite(x))) return;
            [w, h] = [n[2]!, n[3]!];
          } else if (key === "width" || key === "height") {
            let v = value!;
            if (!/[0-9]$/.test(v)) for (const unit of ["cm", "mm", "px", "pt"]) if (v.endsWith(unit)) v = v.slice(0, -unit.length);
            if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(v)) return;
            if (key === "width") width = Number(v);
            else height = Number(v);
          }
        }
        if (w === 0) w = width;
        if (h === 0) h = height;
      };
      read();
      sized = w >= 1e-6 && h >= 1e-6;
    }
    if (defs === 0 && !OKSVG_ELEMENTS.has(local)) return `oksvg: <${local}>`;
    if (local === "defs" && !selfClosing) defs++;
  }
  return sized ? undefined : "no viewBox";
}

/** Whether Ether's `cache.rasterize` turns this SVG into a PNG, as far as the port can tell. */
export const etherRasterRefusal = (svg: string): string | undefined => etherSvgRefusal(svg) ?? oksvgRefusal(svg);
