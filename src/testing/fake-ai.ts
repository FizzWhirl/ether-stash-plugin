// A scripted `ether.ai` for tests: each call takes the next scripted answer, a JSON value or a
// failure code thrown the way Ether's hosted shim throws it (an Error with `code`, its message
// carrying `__ETHER_FAULT__{…}`; `servicePrelude`, `internal/plugins/wasm/js.go`, preview 884876d).
//
// It also keeps Ether's path rule (`AICompleteAllowedPath` and `AIComplete`,
// `internal/plugins/host_ai.go`, v0.3.18): told the path being served (`path`), it refuses viewer
// and frontend-adapter paths with `forbidden`, except a declared search path (`searchPaths`, as the
// manifest's `permissions.ai: "complete+search"` and `frontendAdapters[].searchPaths` allow it)
// when the call carries a non-empty `searchQuery` and the owner has not revoked it
// (`searchGranted`). It records every call either way, so a test can assert none was made.

import type { AIMessage, AIService } from "../host.ts";

/**
 * One scripted reply: a JSON value (handed back as `json` and as its text when the request has a
 * schema, as text only when it has none, as Ether does), raw `text` (what a model wrote, for the
 * schema-less retry), a failure, or a function of the request giving a JSON value.
 */
export type Scripted = { json: unknown } | { text: string } | { fail: "not_configured" | "forbidden" | "rate_limited" | "invalid_output" | "timeout" | "unavailable" } | ((request: AIRequest) => unknown);

export interface AIRequest {
  messages: AIMessage[];
  schema?: Record<string, unknown>;
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
  searchQuery?: string;
}

/** Ether refuses the model on these (a subset of `isClientRequestPath`). */
export function refusedPath(path: string): boolean {
  return path.startsWith("/ether/v1/frontend/") || path.startsWith("/ether/view") || path === "/ether/health" || path === "/ether/configure" || path.startsWith("/ether/stream/");
}

export class FakeAI implements AIService {
  readonly calls: { path: string; request: AIRequest }[] = [];
  /** The route being served; set by a test around `handle`. */
  path = "/ether/job/work";
  /** Client paths Ether lets ask during a search (the manifest's adapter `searchPaths`). */
  searchPaths: string[] = ["/ether/v1/frontend/stash/graphql"];
  /** False when the owner revoked "Uses your language model while a viewer searches" (`ai.search`). */
  searchGranted = true;

  script: Scripted[];

  constructor(script: Scripted[] = []) {
    this.script = script;
  }

  complete(request: AIRequest): { text: string; json?: unknown } {
    this.calls.push({ path: this.path, request });
    if (refusedPath(this.path)) {
      const search = this.searchPaths.includes(this.path.split("?")[0]!);
      if (!search) throw fault("forbidden", `ai.complete cannot run on viewer or client request path ${this.path}`);
      if (!this.searchGranted) throw fault("forbidden", "permission ai.search was revoked");
      if (!request.searchQuery?.trim()) throw fault("forbidden", "ai.complete on a search route requires a non-empty searchQuery");
    }
    const next = this.script.shift();
    if (next === undefined) throw fault("unavailable", "no scripted answer");
    const reply = (json: unknown) => (request.schema ? { text: JSON.stringify(json), json } : { text: JSON.stringify(json) });
    if (typeof next === "function") return reply(next(request));
    if ("fail" in next) throw fault(next.fail, next.fail);
    if ("text" in next) return { text: next.text };
    return reply(next.json);
  }
}

function fault(code: string, message: string): Error {
  const e = new Error(`__ETHER_FAULT__${JSON.stringify({ code, message })}`) as Error & { code: string };
  e.code = code;
  return e;
}

/** The user message's JSON (the question the plugin asked). */
export function questionOf(request: AIRequest): Record<string, unknown> {
  const user = request.messages.find((m) => m.role === "user");
  return JSON.parse(user?.content ?? "{}") as Record<string, unknown>;
}
