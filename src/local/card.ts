// A Local Scene's placeholder card (local library ticket 14, grilling decision 18): its title and
// resolution on a plain card, as an SVG Ether rasterises to PNG (`cache.rasterize`, ether#630).
//
// Ether's SVG check refuses `<text>` (`validateSVG`, `internal/artwork/svg.go`; `testing/ether-svg.ts`
// ports it), and allows at most 2,048 numbers in a document. So the words are drawn as strokes, in
// a small capitals-only line font on a 4 x 6 grid, and the title is cut to fit the numbers.

import { localFileName } from "./sources.ts";

const WIDTH = 640;
const HEIGHT = 360;
/** Ether's ceiling is 2,048 numbers; the rest of the document uses a few dozen. */
const NUMBER_BUDGET = 1900;
const TITLE_UNIT = 5;
const TITLE_LINE_CHARS = 17;
const TITLE_LINES = 3;
const RES_UNIT = 4;

/**
 * Each glyph's strokes: polylines of points written `xy` (x 0-4, y 0-6, y down), space-separated.
 * A missing glyph is drawn as a space.
 */
const GLYPHS: Record<string, string> = {
  A: "062046 1333",
  B: "003041423303 3344453606 0006",
  C: "4130100105163645",
  D: "00204244260600",
  E: "40000646 0333",
  F: "400006 0333",
  G: "41301001051636454323",
  H: "0006 4046 0343",
  I: "1030 2026 1636",
  J: "4045361605",
  K: "0006 400346",
  L: "000646",
  M: "0600234046",
  N: "06004640",
  O: "103041453616050110",
  P: "06003041423303",
  Q: "103041453616050110 2446",
  R: "06003041423303 2346",
  S: "413010010213334445361605",
  T: "0040 2026",
  U: "000516364540",
  V: "002640",
  W: "0016233640",
  X: "0046 4006",
  Y: "0023 4023 2326",
  Z: "00400646",
  "0": "103041453616050110 4105",
  "1": "112026 1636",
  "2": "01103041420646",
  "3": "0110304142334445361605 1333",
  "4": "36300444",
  "5": "4000033344453606",
  "6": "4130100105163645443303",
  "7": "004016",
  "8": "13020110304142331304051636454433",
  "9": "4313020110304145361605",
  "-": "1333",
  ".": "2526",
  ",": "2516",
  "'": "2021",
  "!": "2024 2526",
  "?": "01103041422324 2526",
  ":": "2122 2425",
  "(": "30212536",
  ")": "10212516",
  "/": "4006",
  "+": "1333 2234",
  "·": "2223",
};

/** The text as the font can draw it: accents dropped, capitals, unknown characters as spaces. */
function drawable(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .split("")
    .map((c) => (GLYPHS[c] ? c : " "))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

/** Each glyph's points, as integers in its own grid. */
const strokesOf = (c: string): [number, number][][] =>
  (GLYPHS[c] ?? "").split(" ").filter(Boolean).map((s) => s.match(/../g)!.map((p) => [Number(p[0]), Number(p[1])] as [number, number]));

/** How many numbers a line of text costs as path data. */
const costOf = (line: string) => [...line].reduce((n, c) => n + strokesOf(c).reduce((m, s) => m + s.length * 2, 0), 0);

/** One line of text as path data, centred on `cx`, its top at `top`. */
function pathOf(line: string, unit: number, cx: number, top: number): string {
  const advance = unit * 6;
  const left = Math.round(cx - (line.length * advance - unit * 2) / 2);
  let d = "";
  [...line].forEach((c, i) => {
    for (const stroke of strokesOf(c)) {
      stroke.forEach(([x, y], j) => {
        d += `${j === 0 ? "M" : "L"}${left + i * advance + x * unit} ${top + y * unit}`;
      });
    }
  });
  return d;
}

/** The title in at most `TITLE_LINES` lines, words kept whole where they fit, cut with "...". */
function linesOf(title: string): string[] {
  const words = drawable(title).split(" ").filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (let word of words) {
    while (word.length > TITLE_LINE_CHARS) {
      if (line) lines.push(line);
      lines.push(word.slice(0, TITLE_LINE_CHARS));
      word = word.slice(TITLE_LINE_CHARS);
      line = "";
    }
    if (!line) line = word;
    else if (line.length + 1 + word.length <= TITLE_LINE_CHARS) line += ` ${word}`;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length === 0) lines.push("UNTITLED SCENE");
  if (lines.length > TITLE_LINES) {
    lines.length = TITLE_LINES;
    lines[TITLE_LINES - 1] = `${lines[TITLE_LINES - 1]!.slice(0, TITLE_LINE_CHARS - 3).trimEnd()}...`;
  }
  return lines;
}

/** The card for a Local Scene titled `title`, its best Local file `resolution` high (`720p`), if known. */
export function placeholderCard(title: string, resolution: string | null): string {
  const res = drawable(resolution ? `${resolution} · ${localFileName()}` : localFileName());
  let lines = linesOf(title);
  // Cut the title until the document is within Ether's number limit.
  while (lines.length > 1 && lines.reduce((n, l) => n + costOf(l), costOf(res)) > NUMBER_BUDGET) lines = lines.slice(0, -1);
  while (lines[0]!.length > 1 && costOf(lines[0]!) + costOf(res) > NUMBER_BUDGET) lines[0] = lines[0]!.slice(0, -1);
  const lineHeight = TITLE_UNIT * 10;
  const blockHeight = lines.length * lineHeight - TITLE_UNIT * 4 + RES_UNIT * 14;
  const top = Math.round((HEIGHT - blockHeight) / 2);
  const title_d = lines.map((l, i) => pathOf(l, TITLE_UNIT, WIDTH / 2, top + i * lineHeight)).join("");
  const res_d = pathOf(res, RES_UNIT, WIDTH / 2, top + lines.length * lineHeight - TITLE_UNIT * 4 + RES_UNIT * 8);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">`,
    `<rect x="0" y="0" width="${WIDTH}" height="${HEIGHT}" fill="#22252d"/>`,
    `<path d="${title_d}" fill="none" stroke="#eceef3" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`,
    `<path d="${res_d}" fill="none" stroke="#9aa3b5" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
    `</svg>`,
  ].join("");
}
