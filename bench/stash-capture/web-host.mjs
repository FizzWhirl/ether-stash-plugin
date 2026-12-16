// Serve StashFlow's web build and the Stash API from one origin, so the browser needs no CORS.
//
//   node bench/stash-capture/web-host.mjs <unzipped web build> [port=9997] [upstream=http://127.0.0.1:9998]
//
// /StashFlow/* is the web build (its index.html sets <base href="/StashFlow/">). Every other
// path, including /graphql and the /scene/... media routes, is passed to the upstream (the
// capture proxy) with the request's Host header kept. Stash builds absolute media links from
// that header, so they come back pointing at this origin too.

import { appendFileSync } from "node:fs";
import { createReadStream, statSync } from "node:fs";
import http from "node:http";
import { extname, join, normalize } from "node:path";

const [root, portArg, upstreamArg] = process.argv.slice(2);
if (!root) {
  console.error("usage: web-host.mjs <unzipped web build> [port] [upstream]");
  process.exit(2);
}
const port = Number(portArg ?? 9997);
const upstream = new URL(upstreamArg ?? "http://127.0.0.1:9998");
const PREFIX = "/StashFlow/";
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
  ".json": "application/json", ".wasm": "application/wasm", ".png": "image/png", ".ico": "image/x-icon",
  ".svg": "image/svg+xml", ".ttf": "font/ttf", ".otf": "font/otf", ".css": "text/css",
};

function serveStatic(req, res) {
  let rel = decodeURIComponent(new URL(req.url, "http://x").pathname.slice(PREFIX.length)) || "index.html";
  let file = normalize(join(root, rel));
  if (!file.startsWith(normalize(root))) {
    res.writeHead(403).end();
    return;
  }
  try {
    if (statSync(file).isDirectory()) file = join(file, "index.html");
  } catch {
    file = join(root, "index.html"); // client-side route: let the app handle it
  }
  res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(res);
}

// Test only: STASH_TEST_BEARER stands in for a phone app that sends its token with media requests,
// which a browser's <img> and <video> cannot. Added to requests that carry no Authorization.
const testBearer = process.env.STASH_TEST_BEARER;

function proxy(req, res) {
  const headers = { ...req.headers };
  if (testBearer && !headers.authorization) headers.authorization = `Bearer ${testBearer}`;
  const out = http.request(
    { hostname: upstream.hostname, port: upstream.port, method: req.method, path: req.url, headers },
    (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    },
  );
  out.on("error", (e) => res.writeHead(502).end(String(e)));
  if (!requestLog) {
    req.pipe(out);
    return;
  }
  // STASH_REQUEST_LOG: append each GraphQL request (operation and variables) as a JSON line.
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    if (req.url.endsWith("/graphql")) {
      try {
        const j = JSON.parse(body.toString("utf8"));
        const op = j.operationName ?? /(?:query|mutation)\s+(\w+)/.exec(j.query ?? "")?.[1];
        appendFileSync(requestLog, JSON.stringify({ at: new Date().toISOString(), op, variables: j.variables }) + "\n");
      } catch {}
    }
    out.end(body);
  });
}
const requestLog = process.env.STASH_REQUEST_LOG;

http
  .createServer((req, res) => {
    if (req.url === "/" || req.url === "/StashFlow") {
      res.writeHead(302, { Location: PREFIX }).end();
    } else if (req.url.startsWith(PREFIX)) {
      serveStatic(req, res);
    } else {
      proxy(req, res);
    }
  })
  .listen(port, "127.0.0.1", () => console.log(`StashFlow web on http://localhost:${port}${PREFIX}, API via ${upstream.href}`));
