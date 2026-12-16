#!/usr/bin/env bash
# Start the adapter (compat/serve-adapter.ts) in the background on 127.0.0.1:<port> (8790), and wait
# until it answers. Its log is compat/.serve.log.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
port="${1:-8790}"
nohup node "$root/compat/serve-adapter.ts" "$port" >"$root/compat/.serve.log" 2>&1 </dev/null &
for _ in $(seq 60); do
  curl -fsS -o /dev/null -X POST -H 'Authorization: Bearer compat' -H 'Content-Type: application/json' \
    -d '{"query":"{ version { version } }"}' "http://127.0.0.1:$port/stash/graphql" && { echo "serving on http://127.0.0.1:$port/stash"; exit 0; }
  sleep 1
done
cat "$root/compat/.serve.log"
exit 1
