// Response helpers, in RomM's shapes and Ether's adapter contract.
//
// The adapter contract is {status, headers?, body: string}: Ether has already
// parsed the HTTP request and will write the response itself. A frontend adapter
// never sees a socket, so "headers" here means response headers.

export type Response = {
  status: number;
  headers?: Record<string, string>;
  body: string;
  /**
   * Host-served bytes, for a response that must be a file rather than text.
   *
   * Added in Ether v0.3.13 (`fix(plugins): serve adapter redirects and cached bytes`). The
   * host rechecks the plugin capability, the viewer and the library, then streams the blob —
   * honouring `Range` — so bytes never enter the guest and the 4 MiB result cap does not apply.
   *
   * `libraryKey` must be **this plugin's own** library key (`core.PluginLibraryKey`), and
   * `memberIndex` selects one entry of a cached archive rather than the whole blob.
   *
   * **A blob response carries no body at all.** Ether checks `len(resp.Body) != 0` and answers
   * `502 invalid blob response` when there is one — and the empty string is two bytes of JSON, so
   * `body: ""` failed every single time. `body` stays required here because a hundred test
   * doubles and callers depend on it, so the omission is made once on the way out: see
   * `withoutBodyWhenBlob` in `plugin.ts`, which every response passes through.
   */
  blob?: { libraryKey: string; ref: string; memberIndex?: number };
  /**
   * Host-served media (ether lab after v0.3.20): Ether opens one of this plugin's playable items
   * for the authenticated viewer and serves its bytes at the adapter URL, through the same path
   * as a stream ticket. Every Range request re-authenticates with the app's own credentials, so
   * nothing expires mid-Scene. Like `blob`, it carries no body.
   */
  media?: { itemRef: string; partIndex?: number; source?: string };
  /**
   * A stored item's artwork, served by Ether (v0.3.21): it fetches the item's own `art` URL of
   * this role through its guarded, cached image fetcher, so a plugin cannot proxy any other
   * address (`ServeFrontendArt`, `internal/app/frontend_adapter.go`, v0.4.1). No body, as `media`.
   */
  art?: { itemRef: string; role?: string };
};

const JSON_HEADERS = { "Content-Type": "application/json" };

export function json(
  status: number,
  value: unknown,
  headers: Record<string, string> = {},
): Response {
  return { status, headers: { ...JSON_HEADERS, ...headers }, body: JSON.stringify(value) };
}

/**
 * A JSON body left as an **object** rather than stringified, for the routes Ether parses.
 *
 * Two callers, one reason: `Manager.handleView` parses a page body straight into `{spec, data}`,
 * and `saveActionProposal` unmarshals an action body into `map[string]json.RawMessage`. Neither
 * unwraps a JSON *string*, and a hosted plugin's `body` field is a string — so both report
 * `invalid_view` / `invalid plugin action result` for a body that is perfectly valid JSON.
 *
 * The conformance kit is lenient (`unwrapResponseBytes`), which is why this passed every local
 * check and only appeared against a real install.
 *
 * A page document, with the body left as an **object** rather than stringified.
 *
 * `Response.body` is a string because that is RomM's contract and Grout reads text. Ether's
 * `wasm.Response.Body` is a `json.RawMessage`, and its own Studio page routes return `body` as an
 * object. `Manager.handleView` parses a page body straight into `{spec, data}` with **no**
 * unwrapping step, so a stringified document fails that parse and is reported as
 * `502 invalid_view` — while the same document passes `viewspec.ValidatePlugin`, because the
 * conformance kit *does* unwrap a string. Two checks, one of them lenient.
 *
 * The cast is the price of one honest exception instead of a union that every RomM route would
 * have to narrow. `entry.ts` passes the object through, so Ether receives an object.
 */
export function pageResponse(document: object): Response {
  return {
    status: 200,
    headers: JSON_HEADERS,
    body: document as unknown as string,
  };
}

/** RomM's error shape: `{"detail": "..."}`, which Grout classifies by status. */
export function error(status: number, detail: string): Response {
  return json(status, { detail });
}

/**
 * Ether's plugin error shape: `{"error": {"code", "message"}}`.
 *
 * Two error shapes, and they are not interchangeable. `/api/…` is the RomM surface a client
 * speaks and uses `detail`; `/ether/…` is Ether's own plugin API and SPEC §5.1.2 requires the
 * envelope below — a plugin that answers `{"detail"}` there is rejected at install with
 * "error response must use shape {\"error\":{...}}", which is how this was found. Both fields
 * must be non-empty.
 */
export function pluginError(status: number, code: string, message: string): Response {
  return json(status, { error: { code, message } });
}

/** A redirect Grout follows; it treats the final status as the outcome. */
export function redirect(location: string): Response {
  return { status: 302, headers: { Location: location }, body: "" };
}

/**
 * 503 rather than 404 when the item exists but cannot be supplied.
 *
 * `errors.md` fixes this distinction: a 404 tells a client the thing is not in
 * the library, and a title that is present but unresolvable is a different fact.
 */
export function unavailable(detail: string): Response {
  return error(503, detail);
}

/** Parse an integer query value, returning `fallback` for anything unparseable. */
export function intParam(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}
