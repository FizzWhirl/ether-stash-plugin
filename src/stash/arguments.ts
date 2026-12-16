// A request's arguments under Stash's own names (live trial 2026-11-27).
//
// The adapter answers by operation name and reads what was asked from the request's variables by
// the names of the root field's arguments (`filter`, `scene_filter`, `id`, `input`), as Stash's
// own operations name them (`findScenes(filter: $filter, scene_filter: $scene_filter)`). A client
// free to name its variables otherwise (`findScenes(filter: $f, scene_filter: $s)`), or to write
// an argument in (`findScenes(filter: {q: "beach"})`), was answered as if nothing was asked: the
// whole library. So `withArguments` reads the operation's root fields' arguments, each value with
// its variables put in, and returns the variables with each argument under its own name too. The
// client's own variables are kept (the favourite mutations read `$favorite` by its name); where an
// argument and a variable share a name, the argument wins.
//
// A document that does not parse leaves the variables as sent.

type Value = unknown;

/** GraphQL's tokens, keeping string values (as `{s: text}`), without whitespace, commas and comments. */
function tokens(source: string): (string | { s: string })[] {
  const out: (string | { s: string })[] = [];
  let i = 0;
  const n = source.length;
  while (i < n) {
    const c = source[i]!;
    if (c === " " || c === "\n" || c === "\r" || c === "\t" || c === "," || c === "﻿") i++;
    else if (c === "#") while (i < n && source[i] !== "\n" && source[i] !== "\r") i++;
    else if (c === '"') {
      if (source.startsWith('"""', i)) {
        const end = source.indexOf('"""', i + 3);
        if (end < 0) throw new Error("unterminated block string");
        out.push({ s: source.slice(i + 3, end).trim() });
        i = end + 3;
      } else {
        let j = i + 1;
        while (j < n && source[j] !== '"') j += source[j] === "\\" ? 2 : 1;
        if (j >= n) throw new Error("unterminated string");
        out.push({ s: JSON.parse(source.slice(i, j + 1)) as string });
        i = j + 1;
      }
    } else if (source.startsWith("...", i)) {
      out.push("...");
      i += 3;
    } else if ("!$&():=@[]{|}".includes(c)) {
      out.push(c);
      i++;
    } else {
      const m = /[_A-Za-z][_0-9A-Za-z]*|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
      m.lastIndex = i;
      const word = m.exec(source);
      if (!word) throw new Error(`unexpected "${c}" at ${i}`);
      out.push(word[0]);
      i += word[0].length;
    }
  }
  return out;
}

/** The root fields' arguments of the operation a request runs, variables put in; null when unread. */
export function rootArguments(query: string, operationName: string | null | undefined, variables: Record<string, unknown>): Record<string, Value> | null {
  let t: (string | { s: string })[];
  try {
    t = tokens(query);
  } catch {
    return null;
  }
  let p = 0;
  const word = () => {
    const w = t[p++];
    if (typeof w !== "string") throw new Error("expected a word");
    return w;
  };
  const value = (): Value => {
    const w = t[p++];
    if (w === undefined) throw new Error("unexpected end");
    if (typeof w === "object") return w.s;
    if (w === "$") {
      // Only a variable the client sent: `$__proto__` and `$constructor` name what every object has.
      const name = word();
      return Object.hasOwn(variables, name) ? (variables[name] ?? null) : null;
    }
    if (w === "[") {
      const list: Value[] = [];
      while (t[p] !== "]") list.push(value());
      p++;
      return list;
    }
    if (w === "{") {
      const obj: Record<string, Value> = {};
      while (t[p] !== "}") {
        const key = word();
        if (word() !== ":") throw new Error("expected :");
        obj[key] = value();
      }
      p++;
      return obj;
    }
    if (w === "true") return true;
    if (w === "false") return false;
    if (w === "null") return null;
    if (/^-?\d/.test(w)) return Number(w);
    return w; // an enum value
  };
  const skip = (open: string, close: string) => {
    for (let depth = 0; ; ) {
      const w = t[p++];
      if (w === undefined) throw new Error("unexpected end");
      if (w === open) depth++;
      else if (w === close && --depth === 0) return;
    }
  };
  try {
    // Find the operation: the named one, else the first.
    let start = -1;
    for (let i = 0; i < t.length; i++) {
      const w = t[i];
      if (i === 0 && w === "{") start = 0;
      if ((w === "query" || w === "mutation") && (i === 0 || t[i - 1] === "}")) {
        const name = t[i + 1];
        if (start < 0 || (operationName && name === operationName)) start = i;
        if (operationName && name === operationName) break;
      }
    }
    if (start < 0) return null;
    p = start;
    if (t[p] !== "{") {
      p++;
      if (typeof t[p] === "string" && /^[_A-Za-z]/.test(t[p] as string)) p++;
      if (t[p] === "(") skip("(", ")");
      while (t[p] === "@") {
        p += 2;
        if (t[p] === "(") skip("(", ")");
      }
    }
    if (t[p++] !== "{") return null;
    const args: Record<string, Value> = {};
    while (p < t.length && t[p] !== "}") {
      if (t[p] === "...") return args; // fragments at the root: not read
      word();
      if (t[p] === ":") {
        p++;
        word();
      }
      if (t[p] === "(") {
        p++;
        while (t[p] !== ")") {
          const name = word();
          if (word() !== ":") throw new Error("expected :");
          const v = value();
          if (!(name in args)) args[name] = v;
        }
        p++;
      }
      while (t[p] === "@") {
        p += 2;
        if (t[p] === "(") skip("(", ")");
      }
      if (t[p] === "{") skip("{", "}");
    }
    return args;
  } catch {
    return null;
  }
}

/** The request's variables with each root argument under its own name too (see above). */
export function withArguments(query: string | undefined, operationName: string | null | undefined, variables: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const vars = variables ?? {};
  if (!query) return vars;
  const args = rootArguments(query, operationName, vars);
  if (!args) return vars;
  const out = { ...vars };
  for (const [k, v] of Object.entries(args)) if (v !== null && v !== undefined) out[k] = v;
  return out;
}
