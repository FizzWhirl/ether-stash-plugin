// The web APIs QuickJS does not have.
//
// Ether's hosted guest is a QuickJS instance with a prelude that builds `ether` and `console`
// and nothing else. `URL` and `URLSearchParams` are **not** ECMAScript — they are host APIs —
// so they are absent, and using them fails at runtime with
// `ReferenceError: URLSearchParams is not defined`. That is not a hypothetical: the first real
// install of this plugin failed every route with exactly that, after 718 unit tests passed,
// because Node provides both.
//
// `sources/bytes.ts` already handles `TextEncoder`, `TextDecoder`, `atob` and `btoa` the same
// way — probe for the global, fall back to a hand-written implementation. This module does that
// for the two URL types, and is the only place in the build that may.
//
// The subset here is deliberately the subset the plugin uses: `get` on a query string, and
// `protocol`/`hostname` on an absolute URL. Widening it without a caller is how a hand-written
// parser starts disagreeing with the real one.

/** Percent-decode, treating `+` as a space, and leaving a malformed escape alone. */
export function decodeComponent(value: string): string {
  const spaced = value.indexOf("+") >= 0 ? value.replace(/\+/g, " ") : value;
  if (spaced.indexOf("%") < 0) return spaced;
  try {
    return decodeURIComponent(spaced);
  } catch {
    // A malformed escape is common enough in hand-typed query strings that throwing would turn
    // a typo into a 500. Decoding it as far as it goes is the kinder answer, and the parsed
    // value is only ever compared against known keys.
    return spaced.replace(/%([0-9a-fA-F]{2})/g, (_whole, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
  }
}

/**
 * A query string, with the `URLSearchParams` subset the plugin calls.
 *
 * Repeated keys keep every value, in order, because the durable query handling rule is that
 * "the path wins" and a flattened map cannot express the rest either way — so the order is
 * preserved even though only the first value is ever read.
 */
export class Query {
  private readonly pairs: Array<[string, string]>;

  constructor(init: string | Iterable<[string, string]> = "") {
    this.pairs = typeof init === "string" ? parsePairs(init) : [...init];
  }

  /** The first value for `name`, or null. Matches `URLSearchParams.get`. */
  get(name: string): string | null {
    for (const [key, value] of this.pairs) if (key === name) return value;
    return null;
  }

  has(name: string): boolean {
    return this.pairs.some(([key]) => key === name);
  }

  /** Replace every value for `name` with one. */
  set(name: string, value: string): void {
    const at = this.pairs.findIndex(([key]) => key === name);
    if (at < 0) {
      this.pairs.push([name, value]);
      return;
    }
    this.pairs[at] = [name, value];
    for (let index = this.pairs.length - 1; index > at; index -= 1) {
      if (this.pairs[index]![0] === name) this.pairs.splice(index, 1);
    }
  }

  append(name: string, value: string): void {
    this.pairs.push([name, value]);
  }

  entries(): Array<[string, string]> {
    return [...this.pairs];
  }

  toString(): string {
    return this.pairs
      .map(([key, value]) => `${encodeComponent(key)}=${encodeComponent(value)}`)
      .join("&");
  }
}

function parsePairs(text: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  if (text === "") return out;
  for (const part of text.split("&")) {
    if (part === "") continue;
    const equals = part.indexOf("=");
    const rawKey = equals < 0 ? part : part.slice(0, equals);
    const rawValue = equals < 0 ? "" : part.slice(equals + 1);
    out.push([decodeComponent(rawKey), decodeComponent(rawValue)]);
  }
  return out;
}

/** Percent-encode a query component. Kept here so both sides of a round trip agree. */
export function encodeComponent(value: string): string {
  // `encodeURIComponent` is ECMAScript and present in the guest; this wrapper exists so the
  // pairing with `decodeComponent` is visible, and so a future swap has one call site.
  return encodeURIComponent(value);
}

/** The parts of an absolute URL the plugin validates. */
export interface HttpParts {
  protocol: string;
  hostname: string;
}

/**
 * Split an absolute http(s) URL, or null when it is not one.
 *
 * Used only to validate an operator-supplied base URL and a scraped link: `protocol` must be
 * http(s) and `hostname` must be non-empty. Anything more elaborate belongs behind a real URL
 * parser, and implementing one by hand is how a validator accepts something a fetch cannot.
 */
export function httpParts(value: string): HttpParts | null {
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)/.exec(value.trim());
  if (match === null) return null;
  const protocol = `${(match[1] ?? "").toLowerCase()}:`;
  // Strip userinfo, then a port; `hostname` in the DOM is the host without the port.
  const authority = (match[2] ?? "").replace(/^.*@/, "");
  const colon = authority.lastIndexOf(":");
  const hostname = colon >= 0 && !authority.includes("]") ? authority.slice(0, colon) : authority;
  return { protocol, hostname: hostname.toLowerCase() };
}
