// A port of the parts of Ether's page checks this add-on's pages use, so a test catches what a
// live install would answer `502 invalid_view` (or refuse at install) for. From Ether v0.3.18:
//
// - `viewspec.ValidatePlugin` (`internal/viewspec/validate.go`, `blocks.go`, `cells.go`,
//   `widgets.go`): closed block and cell unions with fixed field sets, no class-name fields, Ether
//   widgets only with their prop shapes, `app` tables, `{$: path}` references off the prototype.
// - The kit's copy check (`checkViewSpecStrings`, `internal/plugins/kit/check.go`): user-visible
//   fields hold `$t:key` (or a reference), and each key's English text passes `LintCopy`
//   (`internal/plugins/manifest.go`): sentence case, no dashes, no "!", no "just", within 80
//   characters (40 for labels, headers and submit labels).
//
// Block kinds this add-on does not use are refused here rather than ported: add them from Ether's
// source when a page needs one.

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isRef = (v: unknown) => isObj(v) && "$" in v && Object.keys(v).length === 1;

const WIDGETS: Record<string, { required: string[]; optional: string[]; literals: Record<string, string[]> }> = {
  "ether.settingsForm": { required: ["groups", "values", "action"], optional: ["submitLabel"], literals: { groups: ["array"], values: ["object"], action: ["string"], submitLabel: ["string"] } },
  "ether.actionButton": { required: ["label", "action"], optional: ["params", "variant"], literals: { label: ["string"], action: ["string"], params: ["object"], variant: ["string"] } },
  "ether.healthStrip": { required: ["items"], optional: [], literals: { items: ["array"] } },
  "ether.badge": { required: ["label"], optional: ["variant"], literals: { label: ["string"], variant: ["string"] } },
};
const TONES = ["default", "negative", "positive", "warning", "muted", "strong"];
const CLASS_FIELDS = new Set(["className", "bodyClassName", "itemClassName", "actionsClassName", "headerClassName", "fallbackClassName", "labelClassName"]);

export function validatePluginSpec(spec: unknown): string[] {
  const errors: string[] = [];
  const err = (path: string, message: string) => errors.push(`${path || "(root)"}: ${message}`);
  const strict = (o: Obj, path: string, allowed: string[], required: string[]) => {
    for (const k of Object.keys(o)) if (!allowed.includes(k) && !required.includes(k)) err(`${path}.${k}`, "unknown property");
    for (const k of required) if (!(k in o)) err(`${path}.${k}`, "is required");
  };
  const ref = (v: unknown, path: string) => {
    if (!isRef(v)) return err(path, "must be a field reference");
    const p = (v as { $: unknown }).$;
    if (typeof p !== "string" || p === "" || p.length > 200 || p.split(".").some((s) => ["__proto__", "constructor", "prototype"].includes(s))) err(path, "bad field path");
  };
  const value = (v: unknown, path: string) => {
    if (typeof v === "string") return;
    if (isRef(v)) return ref(v, path);
    err(path, "must be a string or a field reference");
  };
  const tone = (v: unknown, path: string, options = TONES) => (isRef(v) ? ref(v, path) : typeof v === "string" && options.includes(v) ? undefined : err(path, "bad tone"));
  const walkClasses = (v: unknown, path: string) => {
    if (Array.isArray(v)) v.forEach((x, i) => walkClasses(x, `${path}.${i}`));
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) (CLASS_FIELDS.has(k) && err(`${path}.${k}`, "class-name fields are not allowed"), walkClasses(x, `${path}.${k}`));
  };
  const widget = (o: Obj, path: string) => {
    const shape = WIDGETS[String(o.widget)];
    if (!shape) return err(`${path}.widget`, `unknown or unported Ether widget ${String(o.widget)}`);
    const props = isObj(o.props) ? o.props : {};
    for (const [name, v] of Object.entries(props)) {
      if (![...shape.required, ...shape.optional].includes(name)) err(`${path}.props.${name}`, "unknown prop");
      else if (isRef(v)) ref(v, `${path}.props.${name}`);
      else if (shape.literals[name]) {
        const kind = typeof v === "string" ? "string" : typeof v === "boolean" ? "bool" : Array.isArray(v) ? "array" : isObj(v) ? "object" : "number";
        if (!shape.literals[name].includes(kind)) err(`${path}.props.${name}`, `must be ${shape.literals[name].join("|")}`);
      }
    }
    for (const name of shape.required) if (!(name in props)) err(`${path}.props.${name}`, "prop is required");
  };
  const cell = (c: unknown, path: string) => {
    if (!isObj(c)) return err(path, "cell must be an object");
    switch (c.kind) {
      case "text":
        strict(c, path, ["className", "fallback", "tone", "numeric", "fallbackClassName", "prefix", "suffix"], ["kind", "field"]);
        ref(c.field, `${path}.field`);
        if ("tone" in c) tone(c.tone, `${path}.tone`);
        if ("numeric" in c && typeof c.numeric !== "boolean") err(`${path}.numeric`, "must be a boolean");
        if ("fallback" in c) value(c.fallback, `${path}.fallback`);
        return;
      case "number":
        strict(c, path, ["tone"], ["kind", "field"]);
        return ref(c.field, `${path}.field`);
      case "link":
        strict(c, path, ["className"], ["kind", "field", "href"]);
        ref(c.field, `${path}.field`);
        return ref(c.href, `${path}.href`);
      case "widget":
        // `cells.go`: a widget in a cell, its props resolved against the row (`web/src/viewspec/cells.tsx`).
        strict(c, path, ["props"], ["kind", "widget"]);
        if ("props" in c && !isObj(c.props)) err(`${path}.props`, "props must be an object");
        return widget(c, path);
      default:
        return err(`${path}.kind`, `unknown or unported cell kind ${String(c.kind)}`);
    }
  };
  const blocks = (arr: unknown, path: string, depth: number) => {
    if (!Array.isArray(arr)) return err(path, "must be an array");
    if (depth > 6) return err(path, "block nesting exceeds the maximum depth of 6");
    if (arr.length > 40) err(path, "must have at most 40 item(s)");
    arr.forEach((b, i) => block(b, `${path}.${i}`, depth));
  };
  const block = (b: unknown, path: string, depth: number) => {
    if (!isObj(b)) return err(path, "block must be an object");
    const s = (allowed: string[], required: string[]) => strict(b, path, [...allowed, "when"], required);
    if ("when" in b) ref(b.when, `${path}.when`);
    switch (b.kind) {
      case "page-header":
        s(["description", "back", "actions", "actionsClassName"], ["kind", "title"]);
        value(b.title, `${path}.title`);
        if ("description" in b) value(b.description, `${path}.description`);
        return;
      case "text":
        s(["tone", "className"], ["kind", "content"]);
        value(b.content, `${path}.content`);
        if ("tone" in b) tone(b.tone, `${path}.tone`);
        return;
      case "heading":
        s(["className"], ["kind", "level", "content"]);
        if (b.level !== 2 && b.level !== 3) err(`${path}.level`, "level must be 2 or 3");
        return value(b.content, `${path}.content`);
      case "widget":
        s(["props"], ["kind", "widget"]);
        if ("props" in b && !isObj(b.props)) err(`${path}.props`, "props must be an object");
        return widget(b, path);
      case "grid":
        s(["className", "as"], ["kind", "blocks"]);
        return blocks(b.blocks, `${path}.blocks`, depth + 1);
      case "panel":
        s(["iconKey", "hint", "className", "bodyClassName"], ["kind", "title", "blocks"]);
        value(b.title, `${path}.title`);
        if ("hint" in b) value(b.hint, `${path}.hint`);
        return blocks(b.blocks, `${path}.blocks`, depth + 1);
      case "pagination":
        // From Ether v0.4.1-beta.4 `blocks.go`: Previous and Next set the view parameter `pageParamKey`.
        s(["bare", "pageParamKey"], ["kind", "basePath", "total", "page", "perPage"]);
        value(b.basePath, `${path}.basePath`);
        for (const k of ["total", "page", "perPage"]) ref(b[k], `${path}.${k}`);
        if ("bare" in b && typeof b.bare !== "boolean") err(`${path}.bare`, "must be a boolean");
        if ("pageParamKey" in b && (typeof b.pageParamKey !== "string" || b.pageParamKey.length > 60)) err(`${path}.pageParamKey`, "must be a string of at most 60 characters");
        return;
      case "repeat":
        // From Ether v0.3.24 `blocks.go`: one copy of the blocks per row, keyed by `itemKey`.
        s(["className", "itemClassName", "unwrapped", "empty"], ["kind", "items", "itemKey", "blocks"]);
        ref(b.items, `${path}.items`);
        ref(b.itemKey, `${path}.itemKey`);
        if ("unwrapped" in b && typeof b.unwrapped !== "boolean") err(`${path}.unwrapped`, "must be a boolean");
        if ("empty" in b) {
          if (!isObj(b.empty)) err(`${path}.empty`, "empty must be an object");
          else (strict(b.empty, `${path}.empty`, ["className"], ["text"]), value(b.empty.text, `${path}.empty.text`));
        }
        return blocks(b.blocks, `${path}.blocks`, depth + 1);
      case "stat-tile":
        s(["sub", "tone"], ["kind", "iconKey", "accent", "label", "value"]);
        for (const k of ["iconKey", "accent", "label", "value"]) value(b[k], `${path}.${k}`);
        if ("sub" in b) value(b.sub, `${path}.sub`);
        if ("tone" in b) tone(b.tone, `${path}.tone`, ["default", "positive", "warning", "negative"]);
        return;
      case "table": {
        s(["variant", "sorting", "leading", "trailing", "empty", "emptyRow"], ["kind", "rows", "rowKey", "columns"]);
        if ("variant" in b && b.variant !== "app") err(`${path}.variant`, "variant must be app");
        // A table's empty state is `{title, description?}` (`internal/viewspec/blocks.go:436`, 0.3.24).
        if ("empty" in b) {
          if (!isObj(b.empty)) err(`${path}.empty`, "empty must be an object");
          else (strict(b.empty, `${path}.empty`, ["description"], ["title"]), value(b.empty.title, `${path}.empty.title`));
        }
        ref(b.rows, `${path}.rows`);
        ref(b.rowKey, `${path}.rowKey`);
        const cols = b.columns;
        if (!Array.isArray(cols) || cols.length < 1 || cols.length > 60) return err(`${path}.columns`, "must be an array of 1 to 60");
        cols.forEach((c, i) => {
          const cp = `${path}.columns.${i}`;
          if (!isObj(c)) return err(cp, "column must be an object");
          strict(c, cp, ["align", "sort", "className", "headerClassName", "srOnlyHeader"], ["header", "cell"]);
          value(c.header, `${cp}.header`);
          if ("align" in c && !["left", "right", "center"].includes(String(c.align))) err(`${cp}.align`, "bad align");
          cell(c.cell, `${cp}.cell`);
        });
        return;
      }
      default:
        return err(`${path}.kind`, `unknown or unported block kind ${String(b.kind)}`);
    }
  };

  if (!isObj(spec)) return ["(root): spec must be an object"];
  walkClasses(spec, "");
  strict(spec, "", ["route", "bodyClassName"], ["specVersion", "layout", "header", "body"]);
  if (spec.specVersion !== 1) err("specVersion", "specVersion must be 1");
  if (!["list", "detail", "bare"].includes(String(spec.layout))) err("layout", "bad layout");
  blocks(spec.header, "header", 1);
  blocks(spec.body, "body", 1);
  return errors;
}

/** Ether's `LintCopy`: "" when the copy passes. */
export function lintCopy(text: string, max: number): string {
  const s = text.trim();
  if (max > 0 && [...s].length > max) return `is longer than ${max} characters`;
  if (/[—–]/.test(s)) return "must not contain em or en dashes";
  if (s.includes("!")) return "must not contain exclamation marks";
  if (/\b(simply|easily|just)\b/i.test(s)) return "must not use the words simply, just or easily";
  const first = [...s].find((c) => /\p{L}/u.test(c));
  if (first && first === first.toLowerCase() && first !== first.toUpperCase()) return "must use sentence case";
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length >= 3) {
    const caps = words.filter((w) => {
      const c = [...w][0]!;
      return c !== c.toLowerCase() && c === c.toUpperCase();
    }).length;
    if (caps * 3 > words.length * 2) return "must use sentence case";
  }
  return "";
}

const USER_VISIBLE = new Set(["title", "description", "label", "header", "content", "text", "searchPlaceholder", "placeholder", "submitLabel", "openLabel", "empty"]);

/** The kit's copy check: every user-visible string is a `$t:` key whose English text passes `lintCopy`. */
export function checkSpecStrings(spec: unknown, en: Record<string, string>): string[] {
  const errors: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${path}[${i}]`));
    if (!isObj(v)) return;
    for (const [k, x] of Object.entries(v)) {
      const p = path ? `${path}.${k}` : k;
      if (typeof x === "string" && USER_VISIBLE.has(k)) {
        if (!x.startsWith("$t:")) errors.push(`${p}: literal string ${JSON.stringify(x)}`);
        else {
          const key = x.slice(3);
          const text = en[key];
          if (text === undefined) errors.push(`${p}: no English text for ${key}`);
          else {
            const problem = lintCopy(text, ["label", "header", "submitLabel", "openLabel"].includes(k) ? 40 : 80);
            if (problem) errors.push(`${p}: ${key} ${problem}`);
          }
        }
        continue;
      }
      walk(x, p);
    }
  };
  walk(spec, "");
  return errors;
}
