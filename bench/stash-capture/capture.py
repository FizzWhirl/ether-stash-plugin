"""mitmproxy plugin: log what a Stash client sends, for Phase 0 step 2.

Writes one JSON line per request to $CAPTURE_OUT (default captures/capture.jsonl):
method, path, query keys, header names, which auth scheme was used (never its value), the
GraphQL operation name and variable names, and the response status, type and size.

Secrets are never written: Authorization, ApiKey and Cookie values are reduced to their
scheme or to "present".
"""

import json
import os
import time

from mitmproxy import http

OUT = os.environ.get("CAPTURE_OUT", os.path.join(os.path.dirname(__file__), "captures", "capture.jsonl"))
os.makedirs(os.path.dirname(OUT), exist_ok=True)


def _auth(headers) -> dict:
    out = {}
    auth = headers.get("Authorization")
    if auth:
        out["Authorization"] = auth.split(" ", 1)[0]  # "Bearer" or "Basic", never the value
    for name in ("ApiKey", "Cookie"):
        if headers.get(name):
            out[name] = "present"
    return out


def _graphql(flow: http.HTTPFlow) -> dict:
    if not flow.request.path.split("?", 1)[0].endswith("/graphql"):
        return {}
    try:
        body = json.loads(flow.request.get_text() or "{}")
    except ValueError:
        return {"graphql": "unparseable"}
    docs = body if isinstance(body, list) else [body]
    ops = []
    for doc in docs:
        if not isinstance(doc, dict):
            continue
        query = doc.get("query") or ""
        name = doc.get("operationName")
        if not name:
            for word in ("query", "mutation", "subscription"):
                at = query.find(word + " ")
                if at >= 0:
                    name = query[at + len(word) + 1 :].split("(")[0].split("{")[0].strip()
                    break
        ops.append({"operation": name, "variables": sorted((doc.get("variables") or {}).keys())})
    return {"graphql": ops}


def response(flow: http.HTTPFlow) -> None:
    req, res = flow.request, flow.response
    path, _, query = req.path.partition("?")
    record = {
        "t": round(time.time(), 3),
        "method": req.method,
        "path": path,
        "queryKeys": sorted({kv.split("=", 1)[0] for kv in query.split("&") if kv}),
        "host": req.headers.get("Host", ""),
        "headers": sorted(h for h in req.headers.keys() if h.lower() not in ("authorization", "apikey", "cookie")),
        "auth": _auth(req.headers),
        "range": req.headers.get("Range", ""),
        "userAgent": req.headers.get("User-Agent", ""),
        **_graphql(flow),
        "status": res.status_code if res else None,
        "contentType": res.headers.get("Content-Type", "") if res else "",
        "bytes": len(res.raw_content or b"") if res else 0,
    }
    with open(OUT, "a", encoding="utf-8") as fh:
        fh.write(json.dumps(record) + "\n")
