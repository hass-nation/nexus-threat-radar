# nexus-gateway (Zig 0.14.1)

Read-only API gateway and WebSocket fallback bridge for NEXUS. It serves cached
aggregate intelligence from ClickHouse, proxies an Apache Arrow IPC stream, and
forwards FlatBuffers telemetry envelopes from NATS to browser clients. The full
wire contract is in [`docs/architecture.md`](../../docs/architecture.md).

## Build, test, run

From the repository root in Git Bash on this machine:

```bash
source .tools/nexus-env.sh
cd backend/gateway
zig build test
zig build -Doptimize=ReleaseSafe
./zig-out/bin/nexus-gateway.exe
```

Requirements: Zig **0.14.1**, no external Zig packages and no libc. Builds on
Windows and Linux with the standard library only. The binary reads its
configuration from the environment (see `.env.example`); it does not load
`.env` itself.

Minimum useful local run (no dependencies; overview reports `unavailable`):

```bash
NEXUS_GATEWAY_PORT=8080 ./zig-out/bin/nexus-gateway.exe
```

With ClickHouse and NATS:

```bash
NEXUS_GATEWAY_CLICKHOUSE_URL=http://127.0.0.1:8123 \
NEXUS_GATEWAY_NATS_URL=nats://127.0.0.1:4222 \
NEXUS_GATEWAY_PORT=8080 ./zig-out/bin/nexus-gateway.exe
```

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `NEXUS_GATEWAY_ADDR` | `127.0.0.1` | Listen IP (parsed with `std.net.Address.parseIp`) |
| `NEXUS_GATEWAY_PORT` | `8080` | TCP port |
| `NEXUS_GATEWAY_CLICKHOUSE_URL` | `http://127.0.0.1:8123` | ClickHouse HTTP endpoint; set to empty to mark it `unconfigured` |
| `NEXUS_GATEWAY_CLICKHOUSE_USER` | `default` | `X-ClickHouse-User` header |
| `NEXUS_GATEWAY_CLICKHOUSE_PASSWORD` | empty | `X-ClickHouse-Key` header (never logged) |
| `NEXUS_GATEWAY_DATABASE` | `nexus` | Database identifier (validated, must be `[A-Za-z_][A-Za-z0-9_]*`) |
| `NEXUS_GATEWAY_NATS_URL` | `nats://127.0.0.1:4222` | Plain `nats://` upstream; empty disables the bridge |
| `NEXUS_GATEWAY_CACHE_TTL_MS` | `1000` | TTL for the cached `/overview` body |
| `NEXUS_GATEWAY_STALE_AFTER_MS` | `3600000` | Freshness threshold used to label data `stale` |
| `NEXUS_GATEWAY_OTLP_ENDPOINT` | empty | Logged as configured/disabled; OTLP export is not implemented (see limitations) |

## HTTP API

All responses are HTTP/1.1 with `Connection: close`, `Content-Type:
application/json; charset=utf-8` (except `204`, `101` and the Arrow export),
`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET, OPTIONS`,
`Access-Control-Allow-Headers: Content-Type, traceparent`,
`X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, a W3C
`traceparent` and `X-Nexus-Trace-Id`. Inbound `traceparent` is validated and its
trace id is preserved with a fresh span id; malformed input gets a fresh trace.

| Route | Behavior |
| --- | --- |
| `GET /api/v1/health` | Always 200. `status` is `ok` only when ClickHouse is `up` and NATS is not `down`; otherwise `degraded`. ClickHouse probe (`SELECT 1`) is memoized for 2 s. Includes cache entries/hits/misses. |
| `GET /api/v1/meta` | Gateway/source metadata, endpoint list and `transport: "websocket_fallback"`. |
| `GET /api/v1/overview` | TTL cache with hit/miss stats. Invalidation is epoch-based: a NATS telemetry frame bumps the epoch and drops the cached body, and a late fetch started under an older epoch is not stored. ClickHouse/parse failures return HTTP 200 with `data_state: "unavailable"`; no rows gives `"empty"`; otherwise `"live"` or `"stale"`. |
| `GET /api/v1/series/{key}` | Allowlisted keys only. Optional `from`, `to` (epoch ms) and `limit` (1..20000, default 5000); `from > to` is 400. 503 JSON when ClickHouse is unavailable, 502 on malformed upstream rows. |
| `GET /api/v1/replay` | `from`/`to` optional (default: last 24 h ending now), `limit` 1..1000 default 200; oldest first; payloads are parsed and embedded as JSON values. 503 when ClickHouse is unavailable. |
| `GET /api/v1/export/series.arrow?key=...` | Allowlisted key; proxies raw ClickHouse `FORMAT ArrowStream` bytes with `application/vnd.apache.arrow.stream`. 400 unknown key, 503 dependency failure. |
| `GET /api/v1/stream` | RFC 6455 upgrade. See below. A plain GET without upgrade headers returns 400 JSON. |
| `OPTIONS /api/v1/*` | 204 with CORS headers and empty body. |

Other methods on API paths return 405 JSON with `Allow: GET, OPTIONS`; unknown
routes return 404 JSON. All ClickHouse SQL uses constant fragments, validated
integers and allowlisted series keys; request strings are never interpolated.
Target/query values are percent-decoded; header/head limits are 64 headers and
16 KiB; requests are rejected as 400 on malformed syntax, 431 when the head is
too large. Headers are not exposed in logs; errors from ClickHouse bodies are
never logged.

### WebSocket fallback (`/api/v1/stream`)

- Requires `GET`, `Upgrade: websocket`, `Connection` containing `Upgrade`,
  `Sec-WebSocket-Key` (non-empty, <= 128 bytes), `Sec-WebSocket-Version: 13`.
- Writes a spec-compliant 101 with `Sec-WebSocket-Accept`; then sends text
  frames `{"type":"hello","schema_version":1}` and
  `{"type":"upstream","state":"connected|disconnected"}`.
- Subscribes to NATS `nexus.telemetry.v1.>` with a minimal core NATS client
  (`CONNECT`, `SUB`, `PING`; connected state is only reported after the PONG
  confirms the subscription; reconnect backoff 500 ms..10 s). Each `MSG` or
  `HMSG` payload is enqueued unchanged and sent as one binary WebSocket frame
  (complete FlatBuffers `TelemetryEnvelope`); the gateway never parses or
  rewrites payloads. Payloads over 4 MiB are discarded.
- **Single-thread session ownership:** the session thread is the only reader
  and writer of the socket. NATS messages and upstream state changes go into a
  bounded per-client queue (64 frames / 8 MiB) and are drained by the session
  thread. Overflow frames are dropped and counted (`dropped_frames`); the NATS
  reader never blocks on a slow client. This design was chosen after testing
  showed that a blocking receive plus a concurrent send on one Windows socket
  caused peer resets; it also matches the contract's bounded-queue requirement.
- The session loop polls with `WSAPoll` (Windows) / `poll` (POSIX) in 10 ms
  slices, so outbound frames are flushed promptly while client frames are
  serviced. Client masking, `FIN`, reserved bits, control-frame size and
  payload bounds are validated in `ws.zig`. Ping gets Pong; Close is echoed and
  ends the session; protocol errors / oversized client frames send Close
  1002 / 1009. Text/binary/continuation data from clients is read and ignored.
- Heartbeat text frames `{"type":"heartbeat","ts":<epoch_ms>}` are sent about
  every 15 s by the session thread. If NATS is down the WebSocket stays open
  with heartbeats and reconnects in the background.
- Socket I/O for WebSocket frames uses Winsock `send`/`recv` directly on
  Windows and `std.posix.send`/`recv` elsewhere. Socket closing is done once by
  the connection thread after the session ends.

## Cache and concurrency

- Thread-per-connection (1 MiB stack), one request per connection, then close.
- `/overview` is the only TTL-cached body; `/health` and `/meta` are cheap and
  built fresh. Cache entries, hits and misses are reported by `/health`.
- Earlier smoke tests with a fake fast upstream saw an overview miss of about
  2.8 ms and a cache hit of about 0.15 ms on loopback (not a formal benchmark).
  A measured run against real ClickHouse with the documented Node harness is in
  `docs/benchmarks.md` (p50 0.907 ms, p95 1.382 ms, p99 2.226 ms over 500
  sequential loopback requests after warmup; one new connection per request).
- ClickHouse connection failures take about 2 s on Windows through
  `std.http.Client` ("ConnectionRefused" only after its connect timeout). This
  affects cold misses when ClickHouse is unreachable; the health probe cache
  avoids repeating the probe within 2 s. Successful requests are fast.
- No locks are held across network I/O on the NATS path.

## Tests

`zig build test` runs 31 network-free tests covering: config validation,
traceparent parsing/generation, cache TTL/invalidation/epoch races, RFC 6455
accept key, frame length encoding and read bounds, ClickHouse disabled-client
behavior, overview assembly/unavailable/empty/stale/provenance, series/replay
allowlists, parameter parsing, SQL fragment validation and response parsing,
HTTP head parsing/header limits/percent-decoding/query parsing/log sanitization,
NATS URL/line parsing, and bounded outbound queue drain/overflow.

### Dev smoke helpers (Node, not part of the build)

- `tools/fake-clickhouse.mjs` — **synthetic smoke fixture only**. Serves
  chunked HTTP responses shaped like the contract so all read paths can be
  tested without ClickHouse. Start on `127.0.0.1:18123`.
- `tools/smoke-ws.mjs` — raw WebSocket + NATS client. Verifies the 101 accept
  key, hello, upstream connected, binary forwarding of a published payload,
  ping/pong, and close. Env: `GW_PORT` (18081), `NATS_PORT` (14222),
  `SKIP_PUBLISH=1` to test ping/pong without NATS publishing.

Example (Git Bash, from `backend/gateway`):

```bash
# fake ClickHouse read-path test
node tools/fake-clickhouse.mjs &
NEXUS_GATEWAY_PORT=18093 NEXUS_GATEWAY_CLICKHOUSE_URL=http://127.0.0.1:18123 \
  NEXUS_GATEWAY_CACHE_TTL_MS=5000 NEXUS_GATEWAY_STALE_AFTER_MS=999999999999 \
  ./zig-out/bin/nexus-gateway.exe &
curl -sS http://127.0.0.1:18093/api/v1/overview

# WebSocket + NATS forwarding test
"$NEXUS_ROOT/.tools/nats/nats-server.exe" -a 127.0.0.1 -p 14222 &
NEXUS_GATEWAY_PORT=18081 NEXUS_GATEWAY_NATS_URL=nats://127.0.0.1:14222 \
  ./zig-out/bin/nexus-gateway.exe &
GW_PORT=18081 NATS_PORT=14222 node tools/smoke-ws.mjs
```

The smoke fixtures are explicitly labelled synthetic and must never be used as
telemetry or deployed as a data source.

## Known limitations

- **OTLP export is not implemented.** The gateway parses/propagates W3C trace
  context, emits `traceparent` / `X-Nexus-Trace-Id` headers and writes one
  structured JSON request log line per routed request to stderr
  (`ts, trace_id, span_id, method, path, status, duration_ms, cache`), but it
  does not ship spans to an OTLP collector. `NEXUS_GATEWAY_OTLP_ENDPOINT` is
  only logged as configured/disabled. Rust services own OTLP export.
- Plain TCP only (`http://` and `nats://`). Terminate TLS and WebTransport at a
  reverse proxy / edge in production; this gateway intentionally has no
  authentication and is a read-only local/edge service.
- No HTTP keep-alive (every non-WebSocket response closes its connection), no
  chunked request bodies, and no pipelining. Request heads are capped at 16 KiB.
- WebSocket client data frames are read and discarded; no fragmented data
  message reassembly, extensions or subprotocol negotiation. Session reads use
  a readiness check followed by a blocking frame read, so a client that sends a
  partial frame very slowly can stall its own outbound queue (bounded, and
  heartbeats are skipped for that client while blocked).
- Client frame payload bound is 1 MiB (`ws.max_client_payload`) and control
  frames 125 bytes; server-to-client telemetry is capped at 4 MiB.
- `Hub.init` is used with the process-lifetime state; there is no graceful
  shutdown/drain on Ctrl+C (the OS closes sockets).
- Verification status: read paths (`/health`, `/overview`, `/series`, `/replay`,
  `/export/series.arrow`), the WebSocket fallback and the NATS binary bridge
  were verified against a real ClickHouse 27.1.1 server and NATS 2.15.4 using
  a separately named, clearly labelled synthetic fixture database (`nexus_it`).
  The default free public-feed live path (DShield, RIPEstat, IODA,
  api.country.is) was subsequently exercised end to end against the real
  `nexus` database: `/overview` returned `data_state: "live"`, live series,
  4 origin countries and 38 IODA alerts. Live Cloudflare Radar ingestion was
  not exercised because no API token was available. See `docs/benchmarks.md`
  for measured cached-overview latency.
