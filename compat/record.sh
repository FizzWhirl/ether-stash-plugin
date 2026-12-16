#!/usr/bin/env bash
# Start a recording proxy (compat/record.ts) in the background on 127.0.0.1:<port>, forwarding to
# <upstream>, recording to <out.jsonl>, and wait until it listens.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
port="${1:?port}" upstream="${2:?upstream}" out="${3:?out.jsonl}"
nohup node "$root/compat/record.ts" "$port" "$upstream" "$out" >"$root/compat/.record-$port.log" 2>&1 </dev/null &
for _ in $(seq 30); do
  grep -q recording "$root/compat/.record-$port.log" 2>/dev/null && { cat "$root/compat/.record-$port.log"; exit 0; }
  sleep 1
done
cat "$root/compat/.record-$port.log"
exit 1
