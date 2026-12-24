// Make a reply carry every field its operation selected (live 2026-11-22).
//
// The adapter answers by operation name with objects it builds itself (`graphql.ts`); it does not
// execute GraphQL. A client that selects a field those objects lack gets a reply without it, and
// StashFlow's cache (graphql_flutter) takes a selected field missing from `data` as a broken
// result: it throws and asks again, forever. A StashFlow newer than v1.42.0 selected
// `career_start`, `custom_fields`, `stash_ids` and more on a Performer and a Scene, and opening
// either spun (FindPerformer sent 6 times in 8 s, each answered in milliseconds).
//
// So after a reply is built, `fillSelection` walks it against the request's selection set and
// adds each missing field with an empty value of its schema type (`schema.generated.ts`), at
// every level, inside lists, under aliases, through named and inline fragments. Fields the
// adapter adds beyond the selection are kept: extra fields are harmless to both clients.
//
// The empty value of a missing field:
//   - nullable → null;
//   - non-null list → [];
//   - Int!, Float!, Int64! → 0; Boolean! → false; String!, ID! → "";
//   - Map!, BoolMap!, Any!, PluginConfigMap! → {};
//   - Time!, Timestamp! → the object's own release `date` at midnight UTC, else its `created_at`,
//     else the Unix epoch. StashFlow's generated models cast every non-null field straight to its
//     Dart type, so a null `Time!` (`created_at`, `updated_at`) fails as "type 'Null' is not a
//     subtype of type 'String' in type cast" and the page does not open (seen live 2026-11-22).
//     Items keep no "added to the library" time, so the release date is the nearest true one.
//   - an enum or an object → null. A made-up enum member would be shown as fact, and an object
//     needs an `id`, which the client's cache would key on (`Studio:` with an empty id would merge
//     every such object into one).
//   - A field the reply already holds as null, where the schema says non-null, is corrected the
//     same way (the Scene builder answers `created_at: null`).
//   - `__typename` → the object's schema type, when that is a concrete type.
//   - an aliased field → the value built under the field's own name, when there is one.
// A caller's `derive` can supply a real value instead (a StashDB id's `stash_ids`, `graphql.ts`).
//
// Cost: the document is read once and kept (by text) with each selection's fields per type, so a
// reply is one pass over its objects, copying only those that gain a field.

import { ABSTRACT_TYPES, OBJECT_TYPES } from "./schema.generated.ts";

/** One field of a selection: the reply key (alias, else name), the field, its sub-selection. */
interface FieldNode {
  kind: "field";
  key: string;
  name: string;
  selections: Selection[] | null;
}
/** An inline fragment, or a named fragment's spread once resolved: `typeCondition` null applies always. */
interface FragmentNode {
  kind: "fragment";
  typeCondition: string | null;
  selections: Selection[];
}
export type Selection = FieldNode | FragmentNode;

export interface Operation {
  kind: "query" | "mutation" | "subscription";
  name: string | null;
  selections: Selection[];
}

/** Thrown for a document that does not parse; the reply is then sent as built. */
export class DocumentError extends Error {}

// ---------------------------------------------------------------------------------------------
// Reading a document

const PUNCT = new Set(["!", "$", "&", "(", ")", ":", "=", "@", "[", "]", "{", "|", "}"]);

/** GraphQL's tokens, without whitespace, commas, comments and the string values' contents. */
function tokens(source: string): string[] {
  const out: string[] = [];
  let i = 0;
  const n = source.length;
  while (i < n) {
    const c = source[i]!;
    if (c === " " || c === "\n" || c === "\r" || c === "\t" || c === "," || c === "﻿") {
      i++;
    } else if (c === "#") {
      while (i < n && source[i] !== "\n" && source[i] !== "\r") i++;
    } else if (c === '"') {
      // A string value: only argument values and directives hold one, and both are skipped.
      if (source.startsWith('"""', i)) {
        const end = source.indexOf('"""', i + 3);
        if (end < 0) throw new DocumentError("unterminated block string");
        i = end + 3;
      } else {
        i++;
        while (i < n && source[i] !== '"') i += source[i] === "\\" ? 2 : 1;
        if (i >= n) throw new DocumentError("unterminated string");
        i++;
      }
      out.push('""');
    } else if (c === ".") {
      if (!source.startsWith("...", i)) throw new DocumentError(`unexpected "." at ${i}`);
      out.push("...");
      i += 3;
    } else if (PUNCT.has(c)) {
      out.push(c);
      i++;
    } else {
      const m = /[_A-Za-z][_0-9A-Za-z]*|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
      m.lastIndex = i;
      const word = m.exec(source);
      if (!word) throw new DocumentError(`unexpected "${c}" at ${i}`);
      out.push(word[0]);
      i += word[0].length;
    }
  }
  return out;
}

const NAME = /^[_A-Za-z][_0-9A-Za-z]*$/;

/** Every operation in a document, with named fragments spread in place. */
export function readDocument(source: string): Operation[] {
  const t = tokens(source);
  let p = 0;
  const peek = () => t[p];
  const next = () => {
    if (p >= t.length) throw new DocumentError("unexpected end of document");
    return t[p++]!;
  };
  const expect = (want: string) => {
    const got = next();
    if (got !== want) throw new DocumentError(`expected "${want}", got "${got}"`);
  };
  const name = () => {
    const got = next();
    if (!NAME.test(got)) throw new DocumentError(`expected a name, got "${got}"`);
    return got;
  };
  /** Skip a balanced group opened by `open` (arguments, variable definitions, list or object values). */
  const skipGroup = (open: string, close: string) => {
    expect(open);
    for (let depth = 1; depth > 0; ) {
      const c = next();
      if (c === open) depth++;
      else if (c === close) depth--;
    }
  };
  const skipDirectives = () => {
    while (peek() === "@") {
      p++;
      name();
      if (peek() === "(") skipGroup("(", ")");
    }
  };

  /** Named spreads, resolved once every fragment is read. */
  const spreads: { node: FragmentNode; name: string }[] = [];
  const selectionSet = (): Selection[] => {
    expect("{");
    const out: Selection[] = [];
    while (peek() !== "}") {
      if (peek() === "...") {
        p++;
        if (peek() === "on") {
          p++;
          const typeCondition = name();
          skipDirectives();
          out.push({ kind: "fragment", typeCondition, selections: selectionSet() });
        } else if (peek() === "@" || peek() === "{") {
          skipDirectives();
          out.push({ kind: "fragment", typeCondition: null, selections: selectionSet() });
        } else {
          const node: FragmentNode = { kind: "fragment", typeCondition: null, selections: [] };
          spreads.push({ node, name: name() });
          skipDirectives();
          out.push(node);
        }
        continue;
      }
      let key = name();
      let field = key;
      if (peek() === ":") {
        p++;
        field = name();
      }
      if (peek() === "(") skipGroup("(", ")");
      skipDirectives();
      out.push({ kind: "field", key, name: field, selections: peek() === "{" ? selectionSet() : null });
    }
    p++;
    return out;
  };

  const operations: Operation[] = [];
  const fragments = new Map<string, FragmentNode>();
  while (p < t.length) {
    const head = peek()!;
    if (head === "{") {
      operations.push({ kind: "query", name: null, selections: selectionSet() });
    } else if (head === "query" || head === "mutation" || head === "subscription") {
      p++;
      const opName = peek() !== "(" && peek() !== "{" && peek() !== "@" ? name() : null;
      if (peek() === "(") skipGroup("(", ")");
      skipDirectives();
      operations.push({ kind: head, name: opName, selections: selectionSet() });
    } else if (head === "fragment") {
      p++;
      const fragName = name();
      expect("on");
      const typeCondition = name();
      skipDirectives();
      fragments.set(fragName, { kind: "fragment", typeCondition, selections: selectionSet() });
    } else {
      throw new DocumentError(`unexpected "${head}"`);
    }
  }
  for (const { node, name: n } of spreads) {
    const frag = fragments.get(n);
    if (!frag) throw new DocumentError(`unknown fragment ${n}`);
    // Shared, not copied: `collect` knows a fragment it has read by this list.
    node.typeCondition = frag.typeCondition;
    node.selections = frag.selections;
  }
  return operations;
}

/** Documents read so far, by text: a client sends the same few again and again. */
const documents = new Map<string, Operation[] | DocumentError>();
const MAX_DOCUMENTS = 200;

function documentOf(source: string): Operation[] | DocumentError {
  let doc = documents.get(source);
  if (!doc) {
    try {
      doc = readDocument(source);
    } catch (e) {
      doc = e instanceof DocumentError ? e : new DocumentError(String(e));
    }
    if (documents.size >= MAX_DOCUMENTS) documents.delete(documents.keys().next().value!);
    documents.set(source, doc);
  }
  return doc;
}

/** The operation a request runs: the named one, else the document's only one. */
export function operationIn(source: string, operationName?: string | null): Operation | null {
  const doc = documentOf(source);
  if (doc instanceof DocumentError) return null;
  const named = operationName ? doc.find((o) => o.name === operationName) : undefined;
  return named ?? (doc.length === 1 ? doc[0]! : null);
}

// ---------------------------------------------------------------------------------------------
// Types

interface FieldType {
  named: string;
  list: boolean;
  nonNull: boolean;
}

const fieldTypes = new Map<string, FieldType>();

/** "[StashID!]!" → named StashID, a non-null list. */
function parseType(spelled: string): FieldType {
  let t = fieldTypes.get(spelled);
  if (!t) {
    t = { named: spelled.replace(/[[\]!]/g, ""), list: spelled.startsWith("["), nonNull: spelled.endsWith("!") };
    fieldTypes.set(spelled, t);
  }
  return t;
}

const ZERO = new Set(["Int", "Float", "Int64"]);
const MAPS = new Set(["Map", "BoolMap", "Any", "PluginConfigMap"]);

const TIMES = new Set(["Time", "Timestamp"]);
const EPOCH = "1970-01-01T00:00:00Z";

/** A time for a non-null `Time!` the reply has none for: the object's release date, else its `created_at`, else the epoch. */
function timeOf(obj: Record<string, unknown>): string {
  const date = obj.date;
  if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) return `${date}T00:00:00Z`;
  const created = obj.created_at;
  if (typeof created === "string" && created !== "") return created;
  return EPOCH;
}

/** The empty value of a field of this type on `obj` (see the top of this file). */
function emptyOf(t: FieldType | undefined, obj: Record<string, unknown> = {}): unknown {
  if (!t || !t.nonNull) return null;
  if (t.list) return [];
  if (ZERO.has(t.named)) return 0;
  if (t.named === "Boolean") return false;
  if (t.named === "String" || t.named === "ID") return "";
  if (MAPS.has(t.named)) return {};
  if (TIMES.has(t.named)) return timeOf(obj);
  // Enums and objects: see above.
  return null;
}

/** Whether a fragment on `condition` applies to an object of type `concrete` (static type `declared`). */
function applies(condition: string | null, concrete: string, declared: string): boolean {
  if (condition === null || condition === concrete || condition === declared) return true;
  return ABSTRACT_TYPES[condition]?.includes(concrete) ?? false;
}

/** A selection's fields for one object type, merged by reply key. */
interface Collected {
  key: string;
  name: string;
  type: FieldType | undefined;
  /** Sub-selections of every occurrence of the key, null for a leaf. */
  selections: Selection[] | null;
}

const collectedCache = new WeakMap<Selection[], Map<string, Collected[]>>();

function collect(selections: Selection[], concrete: string, declared: string): Collected[] {
  let byType = collectedCache.get(selections);
  if (!byType) collectedCache.set(selections, (byType = new Map()));
  const cacheKey = concrete === declared ? concrete : `${concrete}<${declared}`;
  let out = byType.get(cacheKey);
  if (out) return out;
  const fields = OBJECT_TYPES[concrete] ?? OBJECT_TYPES[declared];
  const byKey = new Map<string, { name: string; parts: Selection[][] }>();
  // A fragment's fields are the same each time it is spread on this one object, so it is read once:
  // walked at every spread, fragments that each spread the next twice double the work at every
  // level, and a cycle never ends. The next object starts afresh. A list of what is left to read,
  // not recursion: a client's chain of fragments can be longer than the guest's stack is deep.
  const spread = new Set<Selection[]>();
  const left = [...selections].reverse();
  for (let s = left.pop(); s; s = left.pop()) {
    if (s.kind === "fragment") {
      if (spread.has(s.selections) || !applies(s.typeCondition, concrete, declared)) continue;
      spread.add(s.selections);
      for (let i = s.selections.length - 1; i >= 0; i--) left.push(s.selections[i]!);
      continue;
    }
    let field = byKey.get(s.key);
    if (!field) byKey.set(s.key, (field = { name: s.name, parts: [] }));
    if (s.selections) field.parts.push(s.selections);
  }
  out = [...byKey].map(([key, { name, parts }]) => {
    const spelled = fields?.[name];
    // One occurrence keeps its own list, which the cache above knows it by.
    return { key, name, type: spelled ? parseType(spelled) : undefined, selections: parts.length > 1 ? parts.flat() : (parts[0] ?? null) };
  });
  byType.set(cacheKey, out);
  return out;
}

/**
 * The fields a request asks of one of its query's root fields (`stats`), so that only those are
 * worked out; null when they cannot be told (no document, or one that does not parse): all of them.
 */
export function fieldsAsked(query: string | undefined, operationName: string | null | undefined, root: string): Set<string> | null {
  const op = query ? operationIn(query, operationName) : null;
  const field = op ? collect(op.selections, "Query", "Query").find((f) => f.name === root) : undefined;
  if (!field?.selections) return null;
  const type = field.type?.named ?? "";
  return new Set(collect(field.selections, type, type).map((f) => f.name));
}

// ---------------------------------------------------------------------------------------------
// Filling

/**
 * A real value for a missing field, or undefined to use the empty one. `object` is the reply's
 * object as built (its other fields are there to read).
 */
export type Derive = (type: string, field: string, object: Record<string, unknown>) => unknown;

/** `value` (of static type `declared`) with every field `selections` asks for. Copies only what changes. */
function fillValue(value: unknown, declared: string, selections: Selection[], derive: Derive | undefined): unknown {
  if (Array.isArray(value)) {
    let copy: unknown[] | null = null;
    for (let i = 0; i < value.length; i++) {
      const v = value[i];
      const filled = fillValue(v, declared, selections, derive);
      if (filled !== v) (copy ??= value.slice())[i] = filled;
    }
    return copy ?? value;
  }
  if (value === null || typeof value !== "object") return value;
  const obj = value as Record<string, unknown>;
  const named = obj.__typename;
  const concrete = typeof named === "string" ? named : declared;
  let copy: Record<string, unknown> | null = null;
  for (const f of collect(selections, concrete, declared)) {
    if (!(f.key in obj)) {
      let v: unknown;
      if (f.name === "__typename") {
        if (!OBJECT_TYPES[concrete] || ABSTRACT_TYPES[concrete]) continue; // unknown or abstract: nothing true to say
        v = concrete;
      } else if (f.key !== f.name && f.name in obj) {
        // An alias: the reply was built under the field's own name.
        v = obj[f.name];
      } else {
        v = derive?.(concrete, f.name, obj);
        if (v === undefined) v = emptyOf(f.type, obj);
      }
      // A derived value is filled like a built one (`stash_ids { updated_at }`).
      if (f.selections && v !== null && typeof v === "object") v = fillValue(v, f.type?.named ?? "", f.selections, derive);
      (copy ??= { ...obj })[f.key] = v;
      continue;
    }
    if (!f.selections) {
      // Held as null where the schema says non-null: a strict decoder fails on it as on a missing field.
      if (obj[f.key] === null && f.type?.nonNull) {
        const fixed = emptyOf(f.type, obj);
        if (fixed !== null) (copy ??= { ...obj })[f.key] = fixed;
      }
      continue;
    }
    const v = obj[f.key];
    if (v === null || typeof v !== "object") continue;
    // A field the schema does not know still has its own selection filled, with nulls.
    const filled = fillValue(v, f.type?.named ?? "", f.selections, derive);
    if (filled !== v) (copy ??= { ...obj })[f.key] = filled;
  }
  return copy ?? obj;
}

/**
 * A reply's `data` with every field the request's operation selected, at every level. `data` is
 * returned unchanged when the request has no document (StashFlow's tests and a few callers send
 * only `operationName`) or it does not parse.
 */
export function fillSelection(data: unknown, query: string | undefined, operationName?: string | null, derive?: Derive): unknown {
  if (!query || data === null || typeof data !== "object") return data;
  const op = operationIn(query, operationName);
  if (!op) return data;
  const root = op.kind === "mutation" ? "Mutation" : op.kind === "subscription" ? "Subscription" : "Query";
  return fillValue(data, root, op.selections, derive);
}
