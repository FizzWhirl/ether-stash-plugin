# Capturing StashFlow against a real Stash: Phase 0 step 2

Records every request StashFlow makes to a real Stash v0.32.0, so the parts that reading its
source cannot show are measured: the plain media routes, which auth headers go with which
request, and startup order.

## What is running (set up 2026-11-19)

| Piece | Where | Notes |
|---|---|---|
| Stash v0.32.0 (official image `stashapp/stash@sha256:1099ffd7…`) | `127.0.0.1:9999`, container `stash-bench` | Data under `/private/tmp/stash-bench`. No login configured. 3 dummy 720p videos made with ffmpeg, 2 studios, 2 performers, 2 tags |
| mitmproxy 12.3.1, reverse mode | `0.0.0.0:9998` → Stash | `keep_host_header=true`, so Stash builds media links that point back at the proxy |
| `capture.py` | logs to `bench/stash-capture/captures/capture.jsonl` | Header names and auth **scheme** only, never secret values |

Port 9998 is reachable from your home network while the proxy runs. The test Stash holds
only dummy videos.

## Capture steps (on your phone)

1. Install **StashFlow v1.42.0** from its [releases page](https://github.com/Alchemist-Aloha/StashFlow/releases/tag/v1.42.0).
2. Server address: `http://<this Mac's LAN IP>:9998`. Auth mode
   **None**, then repeat in **API key** and **Bearer token** modes with any value: the test
   Stash accepts everything, and only which header is sent matters.
3. In each mode, for a couple of minutes: open the app, scroll scenes, search, filter by a
   tag, open a performer, a studio and a tag, play a scene, seek, stop, play again (resume),
   star a performer, rate a scene.
4. Tell Claude the run is done. It reads `captures/capture.jsonl` and writes up the findings.

## Restarting or stopping

```bash
docker start stash-bench
```

```bash
mitmdump --mode reverse:http://127.0.0.1:9999 --listen-host 0.0.0.0 --listen-port 9998 --set keep_host_header=true -s bench/stash-capture/capture.py -q
```

```bash
docker rm -f stash-bench
```
