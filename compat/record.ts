// A pass-through proxy that records every GraphQL exchange, for the parity diff (compat/parity.ts).
//
//   node compat/record.ts <port> <upstream base URL> <out.jsonl>
//
// Forwards each request to the upstream, path appended to the base URL's path, headers and body
// unchanged, and appends one line per GraphQL POST: {operationName, query, variables, status,
// reply}; compat/replay.ts sends a recording's requests again.

import { appendFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

const [portArg, upstreamArg, out] = process.argv.slice(2);
if (!portArg || !upstreamArg || !out) {
  console.error("usage: node compat/record.ts <port> <upstream base URL> <out.jsonl>");
  process.exit(2);
}
const upstream = new URL(upstreamArg);
// "/" for a server at the root: joined with the request path it would make "//graphql", a host.
const basePath = upstream.pathname.replace(/\/$/, "");
writeFileSync(out, "");

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = Buffer.concat(chunks);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined || ["host", "connection", "content-length", "accept-encoding"].includes(k)) continue;
    headers.set(k, Array.isArray(v) ? v.join(", ") : v);
  }
  const target = new URL(basePath + (req.url ?? "/"), upstream.origin);
  try {
    const answer = await fetch(target, { method: req.method, headers, body: ["GET", "HEAD"].includes(req.method ?? "GET") ? undefined : body, redirect: "manual" });
    const reply = Buffer.from(await answer.arrayBuffer());
    if (req.method === "POST" && target.pathname.endsWith("/graphql")) {
      try {
        const request = JSON.parse(body.toString("utf8"));
        // StashFlow's client sends no operationName: it is the document's.
        const named = /\b(?:query|mutation)\s+([A-Za-z_]\w*)/.exec(String(request.query ?? ""))?.[1] ?? null;
        const line = { operationName: request.operationName ?? named, query: request.query ?? null, variables: request.variables ?? {}, status: answer.status, reply: JSON.parse(reply.toString("utf8")) };
        appendFileSync(out, JSON.stringify(line) + "\n");
      } catch {
        // A body that is not JSON (a multipart upload) is forwarded but not recorded.
      }
    }
    const back: Record<string, string> = {};
    answer.headers.forEach((value, key) => {
      if (!["content-encoding", "content-length", "transfer-encoding", "connection"].includes(key)) back[key] = value;
    });
    res.writeHead(answer.status, back).end(reply);
  } catch (caught) {
    console.error(`${req.method} ${target.href}: ${String(caught)}`);
    res.writeHead(502).end(String(caught));
  }
}).listen(Number(portArg), "127.0.0.1", () => console.log(`recording ${upstream.href} on http://127.0.0.1:${portArg}`));
