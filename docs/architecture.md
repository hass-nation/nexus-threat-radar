# NEXUS architecture and interface contract

Status: frozen for v0.1 implementation (2026-12-17). Any change to a wire shape
below requires updating the producer, the Zig gateway, the TypeScript client
and the tests in the same change.

## 1. Purpose and truthfulness rules

NEXUS is an experimental terminal for **aggregate** Internet threat and
resilience telemetry from free public APIs by default (SANS ISC DShield,
RIPEstat, IODA, api.country.is) and optionally from the documented Cloudflare
Radar API when a token is configured. It is not an attack map of individual
events. Every displayed value must carry its source, fetch time, observation
window, units, normalization, confidence (when available) and freshness.

Rules enforced across components:

- No attack events, flows, coordinates or baselines are fabricated.
- Free live mode uses DShield daily summaries and top-source IP country shares
  (`api.country.is`), RIPEstat BGP update activity for AS13335 and IODA outage
  alerts. Optional Cloudflare top-location values are percentages of aggregate
  attacks. Country coordinates come from Natural Earth label points and are
  used only to place country-level aggregates on the globe.
- Free live mode has no origin→target flow-pair or BGP hijack/leak event feed;
  those arrays stay empty. With Cloudflare Radar enabled, Layer 7 flows are the
  documented origin/target country pairs returned by
  `/radar/attacks/layer7/top/attacks`; they are percentages of aggregate L7
  attacks, not packet traces.
- If the pipeline is empty, the UI displays an explicit no-feed state.
  `nexus-ingest --source cloudflare` without a token exits 2; default
  `--source auto` uses the free no-token feeds. The only synthetic data path is
  the clearly marked browser benchmark mode (`SYNTHETIC BENCHMARK — NOT
  TELEMETRY`), which never writes to ClickHouse or NATS and is never the
  default.
- The H3 cell values are derived from country-level aggregates using H3
  resolution 2, 3 and 4 indexes of the country label point. They are a
  hierarchical display index, not finer geolocation of an attack.

## 2. Components

```
Free public APIs (DShield, RIPEstat, IODA, api.country.is)
  + optional Cloudflare Radar API (token)
        |
        v
nexus-ingest (Rust, tokio)  -- fetch adapters, normalize, FlatBuffers encode
        |  JetStream subject nexus.telemetry.v1.<suffix>
        v
NATS JetStream stream NEXUS_TELEMETRY (file storage, bounded retention)
        |  durable pull consumer "nexus-processor"
        v
nexus-processor (Rust, tokio)
  - bounded channel / in-flight backpressure
  - bounded LRU dedupe by event_id
  - H3 aggregation (h3o), modified z-score anomaly detection
  - ClickHouse HTTP inserts (JSONEachRow)
  - optional anomaly envelopes back to nexus.telemetry.v1.anomalies
        |
        v
ClickHouse (database nexus; ReplacingMergeTree tables; 26.11.23.9 CI image, 27.1.1.437 local)
        ^
        | HTTP interface (read-only SELECTs) + ArrowStream export
nexus-gateway (Zig 0.14.1)
  - TTL response cache, traceparent, JSON API
  - minimal NATS core subscriber for WebSocket live frames
  - WebSocket fallback at /api/v1/stream
        |
        v
web (SolidJS + Vite + TypeScript)
  - WebGPU Earth + custom WGSL (earth/atmosphere, heatmap hexes, flow arcs, particles)
  - DuckDB-Wasm in-browser SQL, h3-js overlays, flatbuffers stream decode
  - Rust->Wasm analytics module (analytics-wasm/pkg/nexus_analytics.wasm)
  - optional WebTransport attempt, then WebSocket fallback
```

OpenTelemetry: Rust services export OTLP/HTTP when
`OTEL_EXPORTER_OTLP_ENDPOINT` is set and propagate W3C `traceparent` through
NATS headers. The gateway accepts/generates `traceparent`, returns it on every
response and logs spans; OTLP span export from Zig is optional and must not
break requests when the collector is absent.

## 3. Binary protocol

Schema: `schemas/nexus_telemetry.fbs`; generated code lives in
`schemas/generated/{rust,ts}`. Root type `nexus.telemetry.TelemetryEnvelope`,
FlatBuffers file identifier `NXS1`, `schema_version = 1` (ushort, default 1).

Kind numbers: `AttackL3=0`, `AttackL7=1`, `BgpUpdates=2`, `Geo=3`, `Outages=4`,
`BgpEvents=5`, `Anomalies=6`, `Status=7`, `Flows=8`.

Readers MUST verify the FlatBuffers buffer and reject unknown
`schema_version` values greater than 1. Unsupported versions are logged and
skipped, never guessed.

NATS subjects (`nexus.telemetry.v1.<suffix>`):
`attack.l3`, `attack.l7`, `bgp.updates`, `geo`, `outages`, `bgp.events`,
`anomalies`, `flows`, `status`.

- Series envelopes (`AttackL3`, `AttackL7`, `BgpUpdates`) carry `points`:
  `[{ts_ms, value}]`, plus `payload_json` containing the matching
  `SeriesSnapshot` JSON.
- Array envelopes (`Geo`, `Flows`, `Outages`, `BgpEvents`) carry no points and
  `payload_json` is the JSON array of normalized objects.
- `Anomalies` envelopes carry one anomaly object in `payload_json` and use
  `series_key` = anomaly series, `event_id` = deterministic anomaly id.
- `Status` envelopes carry a JSON object describing feed health (e.g.
  `{"feed":"...","ok":false,"error":"..."}`); they are diagnostic and are not
  plotted as intelligence.

`event_id` is a deterministic SHA-256 hex digest of the envelope kind, scope,
`fetched_at_ms` and normalized payload. It is stable across JetStream
redeliveries of the same fetch (so the processor can dedupe them) and changes
on a new poll so that unchanged data still refreshes freshness in ClickHouse.

## 4. Snapshot JSON models

All times are Unix epoch milliseconds (UTC) unless a field ends in `_date`
(for example DShield dates) or is explicitly an ISO-8601 string copied from
an upstream. `source` identifies the upstream (`sans_isc_dshield`, `ripestat`,
`ioda`, optional `cloudflare_radar`, or `nexus_processor` for derived
anomalies). `notice` is the aggregate-telemetry disclaimer:
`"Live aggregate public threat telemetry. Not individually observed attacks."`

### 4.1 SeriesSnapshot (one per timeseries feed)

```json
{
  "series_key": "attacks.layer3.bytes.global",
  "kind": "attack_l3",
  "label": "Layer 3 attack traffic (bytes)",
  "layer": "L3",
  "unit": "bytes",
  "agg_interval": "1h",
  "normalization": "MIN0_MAX",
  "points": [{"ts": 1765940000000, "value": 123.4}],
  "observed_at": 1765940000000,
  "fetched_at": 1765943600000,
  "last_updated": 1765943000000,
  "source": "cloudflare_radar",
  "source_url": "https://api.cloudflare.com/client/v4/radar/attacks/layer3/timeseries?...",
  "confidence": 5,
  "date_start": "2026-12-16T13:00:00Z",
  "date_end": "2026-12-17T13:00:00Z",
  "notice": "Live aggregate public threat telemetry. Not individually observed attacks."
}
```

Example above shows optional Cloudflare mode; free-mode snapshots use the
same field shapes with free-feed `source`/`source_url` and daily or sampled
points. `kind` values: `attack_l3`, `attack_l7`, `bgp_updates`.

Free live-mode fixed keys (default):
- `attacks.dshield.records.global` — DShield daily attack records
  (`source = sans_isc_dshield`, unit `records`, daily points).
- `attacks.dshield.sources.global` — DShield unique attack sources
  (`source = sans_isc_dshield`, unit `sources`, daily points).
- `bgp.activity.as13335` — RIPEstat BGP update activity for AS13335
  (`source = ripestat`, unit `updates`, 6 h window, up to 24 samples).

Optional Cloudflare keys (legacy allowlist, token required):
- `attacks.layer3.bytes.global` — layer 3 attacks over time by bytes.
- `attacks.layer7.requests.global` — layer 7 mitigated attack requests.
- `bgp.updates.global` — BGP updates over time.
Units and normalization come from the API `result.meta`; do not hard-code when
the API provides them. `confidence` is `meta.confidenceInfo.level` (0 if absent).
`observed_at` is the latest point timestamp (or date range end if points are
empty). `last_updated` is `meta.lastUpdated` epoch ms (0 if absent).

Feed URLs (query parameters appended to `NEXUS_RADAR_BASE_URL`):
- `/attacks/layer3/timeseries?dateRange=1d&aggInterval=1h&metric=BYTES&name=attack_l3&format=json`
- `/attacks/layer7/timeseries?dateRange=1d&aggInterval=1h&name=attack_l7&format=json`
- `/bgp/timeseries?dateRange=1d&aggInterval=1h&name=bgp_updates&format=json`

The timeseries object may be named after `name` or be `serie_0`; the parser
MUST select the first object under `result` (other than `meta`) that has
`timestamps` and `values` arrays.

### 4.2 GeoDensity (array element in a `Geo` envelope, `scope = "global"`)

One object per country × layer × direction. In free live mode the default is
`L3` / `origin` only: the top 50 (configurable up to 100) SANS ISC DShield
attack-source IPs from `/api/sources/attacks/{limit}/{today}?json` are
resolved with `https://api.country.is/{ip}`, weighted by DShield attack count
and normalized to country percentage shares (`source = sans_isc_dshield`,
`source_url` = DShield request URL). L7 and target views stay empty in free
mode.

Optional Cloudflare mode: one object per country × layer × direction
(origin/target), for L3 and L7. Sources (with `limit=NEXUS_GEO_LIMIT`, default
12, `dateRange=1d`): `/attacks/layer3/top/locations/origin`, `/target`,
`/attacks/layer7/top/locations/origin`, `/target`.

```json
{
  "cc": "US", "name": "United States of America",
  "layer": "L7", "direction": "origin",
  "value": 12.34, "unit": "%",
  "lat": 39.5385, "lon": -97.4826,
  "h3_r2": "82a3...", "h3_r3": "83a3...", "h3_r4": "84a3..."
}
```

Source fields are `originCountryAlpha2`/`originCountryName` (origin) or
`targetCountryAlpha2`/`targetCountryName` (target) and `value`; direction
suffixes are as above. `lat`/`lon` come from `data/country_centroids.json`
(Natural Earth label points). H3 cells are `LatLng::new(lat, lon)` at
resolutions 2, 3 and 4 from `h3o`. If a country code has no label point, skip
that row and log a warning (do not invent coordinates).

### 4.3 Flow (array element in a `Flows` envelope, `scope = "global"`)

Free live mode has no free origin→target flow-pair feed; `flows` stays empty
and the UI states that no rows were received.

Optional Cloudflare source:
`/attacks/layer7/top/attacks?dateRange=1d&limit=NEXUS_GEO_LIMIT&format=json`
(documented top layer 7 origin→target country pairs; percentages of total L7
attacks with billing country).

```json
{
  "layer": "L7",
  "origin_cc": "US", "origin_name": "United States",
  "target_cc": "FR", "target_name": "France",
  "value": 4.323214, "unit": "%",
  "origin_lat": 39.5385, "origin_lon": -97.4826,
  "target_lat": 46.65, "target_lon": 1.72
}
```

Origin/target coordinates are enriched from the same label-point dataset so
the WebGPU renderer needs no external geocoder. Rows without coordinates are
skipped.

### 4.4 Outage (array element in an `Outages` envelope, `scope = "global"`)

Free live default source: IODA
`https://api.ioda.inetintel.cc.gatech.edu/v2/outages/alerts?from={sec}&until={sec}&limit={NEXUS_OUTAGE_LIMIT}`
(last 7 days). Alerts with `level = "normal"` are filtered out; remaining
`critical`/`warning` alerts are mapped to the `Outage` shape with
`id = ioda-{datasource}-{scope}-{alert_id}-{start}`, `event_type = "IODA
{datasource}"`, `scope` = alert entity type (`asn`, `region`, `geoasn`, …),
`outage_cause` = alert level, `outage_type` = datasource, `data_source =
"ioda"`, `linked_url` = request URL. `source = ioda`.

Optional Cloudflare source:
`/annotations/outages?limit=NEXUS_OUTAGE_LIMIT&offset=0&dateRange=7d&format=json`.

```json
{
  "id": "550", "event_type": "OUTAGE", "scope": "Colima, Michoacán, México",
  "description": null, "locations": ["US"], "asns": [189],
  "start_date": "2026-12-10T14:15:22Z", "end_date": null,
  "outage_cause": "CABLE_CUT", "outage_type": "NATIONWIDE",
  "data_source": "ALL", "linked_url": "https://example.com"
}
```

For optional Cloudflare mode, map from `result.annotations[]`, reading nullable
`outage.outageCause`, `outage.outageType`, `description`, `endDate`,
`linkedUrl`. Missing optional fields become `null` (never invented). Keep the
full annotation array in the envelope. Candidates are source-reported outages
and traffic annotations; the UI must label them as Cloudflare Radar
annotations when that source is active.

### 4.5 BgpEvent (array element in a `BgpEvents` envelope, `scope = "global"`)

Free live mode has no free BGP hijack/leak event feed; `bgp_events` stays
empty and the UI says so. RIPEstat BGP update activity is carried as the
`bgp.activity.as13335` series, not as hijack/leak events.

Optional Cloudflare sources (documented):
- `/bgp/hijacks/events?dateRange=7d&limit=NEXUS_BGP_EVENT_LIMIT&format=json`
- `/bgp/leaks/events?dateRange=7d&limit=NEXUS_BGP_EVENT_LIMIT&format=json`

Each element is the event object returned by Cloudflare with one added field
`"event_category": "hijack"` or `"leak"`; keep all original fields (IDs,
timestamps, ASNs, prefixes, confidence etc.) without renaming. If one of the
two endpoints fails, publish the other and a `Status` envelope for the failed
one. The UI generically renders known fields if present and falls back to a
compact summary; it never invents missing fields.

### 4.6 Anomaly (one envelope per anomaly, `scope` stored as anomaly key)

Derived by the processor from each series' points.

```json
{
  "id": "sha256-hex", "series_key": "attacks.dshield.records.global",
  "ts": 1765940000000, "observed": 1200.0,
  "baseline_median": 800.0, "baseline_mad": 50.0,
  "modified_z": 8.0, "delta_pct": 50.0,
  "severity": "critical", "direction": "above",
  "method": "modified_z_score_mad", "window_size": 24,
  "detected_at": 1765943600000
}
```

Method: modified z-score `0.6745 * (x - median) / MAD` using the trailing
`NEXUS_ANOMALY_WINDOW` points before the latest point as baseline. Require at
least `NEXUS_ANOMALY_MIN_BASELINE` baseline points and positive MAD. When
MAD is zero, do not emit an anomaly (avoid division-by-zero and false
certainty). Severity: `|z| >= 6` → `critical`, `>= 4.5` → `elevated`,
`>= NEXUS_ANOMALY_Z_THRESHOLD` → `watch`. `delta_pct` is percentage change
from baseline median. `detected_at` is processing time. IDs are stable for a
given `(series_key, ts, observed, baseline_median, baseline_mad)`.

## 5. ClickHouse schema

Database `nexus`, engine `ReplacingMergeTree(ingested_at)`, UTC times.
`ops/clickhouse/init.sql` is the authoritative DDL. Columns used by the
gateway:

`nexus.snapshots`:
`event_id String`, `kind LowCardinality(String)`, `scope String`,
`observed_at DateTime64(3,'UTC')`, `fetched_at DateTime64(3,'UTC')`,
`source LowCardinality(String)`, `source_url String`,
`schema_version UInt16`, `payload String`, `ingested_at DateTime64(3,'UTC')`.
`ORDER BY (kind, scope, fetched_at)`.

Snapshot `kind` mapping: series envelopes → `series` (scope = `series_key`);
Geo → `geo` (scope `global`); Flows → `flows` (scope `global`); Outages →
`outages` (scope `global`); BgpEvents → `bgp_events` (scope `global`);
Anomalies → `anomalies` (scope = `<series_key>:<ts>`); Status → not stored.

`nexus.series_points`:
`series_key LowCardinality(String)`, `kind LowCardinality(String)`,
`ts DateTime64(3,'UTC')`, `value Float64`, `unit LowCardinality(String)`,
`source LowCardinality(String)`, `source_url String`,
`fetched_at DateTime64(3,'UTC')`, `observed_at DateTime64(3,'UTC')`,
`schema_version UInt16`, `event_id String`, `ingested_at DateTime64(3,'UTC')`.
`ORDER BY (series_key, ts)`. `kind` is `attack_l3`, `attack_l7` or
`bgp_updates`.

`nexus.anomalies`:
`id String`, `series_key LowCardinality(String)`, `ts DateTime64(3,'UTC')`,
`observed Float64`, `baseline_median Float64`, `baseline_mad Float64`,
`modified_z Float64`, `delta_pct Float64`, `severity LowCardinality(String)`,
`direction LowCardinality(String)`, `method LowCardinality(String)`,
`window_size UInt16`, `detected_at DateTime64(3,'UTC')`,
`schema_version UInt16`, `ingested_at DateTime64(3,'UTC')`.
`ORDER BY (series_key, ts)`.

Inserts use the HTTP interface `POST {url}/?database={db}&query=INSERT INTO ... FORMAT JSONEachRow`
with `X-ClickHouse-User` / `X-ClickHouse-Key` headers when credentials are
configured. Dates can be sent as `YYYY-MM-DD HH:MM:SS.mmm` UTC or ISO strings.
Writers retry with exponential backoff and never ack a JetStream message until
the ClickHouse write succeeds.

## 6. Zig gateway HTTP contract

Listen on `NEXUS_GATEWAY_ADDR:NEXUS_GATEWAY_PORT` (default
`127.0.0.1:8080`). JSON content type `application/json; charset=utf-8`; CORS
`Access-Control-Allow-Origin: *` for GET/OPTIONS. Every response includes
`X-Content-Type-Options: nosniff`, `X-Nexus-Trace-Id`, and a W3C
`traceparent` header. No secrets in responses. All ClickHouse SQL must be
constant or built from allowlisted fixed fragments/validated integers; never
interpolate raw client strings into SQL.

### GET /api/v1/health
```json
{"status":"ok|degraded","service":"nexus-gateway","version":"0.1.0",
 "schema_version":1,"now_ms":1765943600000,
 "dependencies":{"clickhouse":"up|down|unconfigured","nats":"up|down|unconfigured"},
 "cache":{"entries":0,"hits":0,"misses":0}}
```
Health returns 200 even when dependencies are down, with `status:"degraded"`.
`nats` reflects the WS bridge connection state, `clickhouse` a recent probe.

### GET /api/v1/meta
```json
{"service":"nexus-gateway","version":"0.1.0","schema_version":1,"protocol_version":1,
 "now_ms":1765943600000,"data_source":{"name":"Public live feeds (SANS ISC DShield, RIPEstat, IODA, api.country.is); optional Cloudflare Radar",
 "documentation":"https://github.com/hass-nation/nexus-threat-radar/blob/main/docs/data-provenance.md",
 "notice":"Live aggregate public threat telemetry. Not individually observed attacks."},
 "endpoints":["/api/v1/health","/api/v1/meta","/api/v1/overview","/api/v1/replay","/api/v1/series/{key}","/api/v1/export/series.arrow","/api/v1/stream"],
 "transport":"websocket_fallback"}
```

### GET /api/v1/overview
Cached for `NEXUS_GATEWAY_CACHE_TTL_MS` (default 1000 ms). Always HTTP 200
while the gateway process is alive. Shape:

```json
{
  "generated_at": 1765943600000,
  "data_state": "live|stale|empty|unavailable",
  "notice": "Live aggregate public threat telemetry. Not individually observed attacks.",
  "feed": {
    "last_fetched_at": 1765943590000,
    "latest_observation_at": 1765943400000,
    "schema_version": 1,
    "source": "public_live_feeds",
    "stale_after_ms": 3600000
  },
  "series": [ /* SeriesSnapshot objects, up to 3 */ ],
  "geo": [ /* GeoDensity objects */ ],
  "flows": [ /* Flow objects */ ],
  "outages": [ /* Outage objects */ ],
  "bgp_events": [ /* BgpEvent objects */ ],
  "anomalies": [ /* latest up to 32 Anomaly objects */ ],
  "provenance": [
    {"kind":"series","series_key":"attacks.dshield.records.global","source":"sans_isc_dshield",
     "source_url":"https://isc.sans.edu/api/dailysummary/...","fetched_at":1765943590000,
     "observed_at":1765943400000,"confidence":0,"age_ms":1000,"stale":false}
  ]
}
```

Rules:
- `unavailable`: ClickHouse is unconfigured, unreachable, or schema/query
  failed. All arrays are empty; `feed` fields are null except `source`,
  `schema_version:1`, `stale_after_ms`.
- `empty`: ClickHouse answered but no snapshot rows exist. Arrays empty;
  `last_fetched_at` null.
- `live`/`stale`: rows exist. `stale` when `now - last_fetched_at >
  stale_after_ms`. `series`, `geo`, `flows`, `outages`, `bgp_events` come from
  the latest row per `(kind, scope)` in `nexus.snapshots FINAL` (ordered by
  `fetched_at DESC LIMIT 1 BY kind, scope`). For series output the parsed
  `payload`; for array kinds concatenate the latest arrays for `global` (and
  any additional scopes) into the matching top-level array. `anomalies` are
  the latest 32 rows of kind `anomalies` ordered by `fetched_at DESC`,
  `payload` parsed to objects; optionally dedupe by id. Build `provenance` from
  the latest series snapshot(s) and one entry per non-series kind present.
- If the last fetched batch failed validation and the processor published a
  `Status` envelope, the UI can still rely on freshness fields; Status rows
  are not exposed as validated telemetry.

### GET /api/v1/series/{key}?from={ms}&to={ms}&limit={n}
Reads `nexus.series_points FINAL` for an allowlisted key
(`attacks.dshield.records.global`, `attacks.dshield.sources.global`,
`bgp.activity.as13335`, plus legacy Cloudflare keys
`attacks.layer3.bytes.global`, `attacks.layer7.requests.global`,
`bgp.updates.global`). `from`/`to` optional epoch ms; `limit` 1..20000
default 5000. Response:
```json
{"series_key":"...","from":null,"to":null,"count":24,
 "points":[{"ts":1765940000000,"value":123.4}]}
```
Unknown key → 400 JSON error. ClickHouse down → 503 JSON `{"error":"..."}`.

### GET /api/v1/replay?from={ms}&to={ms}&limit={n}
Historical snapshots for replay. Defaults: last 24h from server time, limit
200 (max 1000). Reads `nexus.snapshots FINAL` where `fetched_at` in range
(oldest first). Response:
```json
{"from":1765900000000,"to":1765943600000,"count":12,
 "rows":[{"kind":"series","scope":"attacks.layer7.requests.global",
          "observed_at":1765943400000,"fetched_at":1765943590000,
          "payload": { /* parsed JSON */ }}]}
```
Array-kind payloads are arrays, anomaly payloads are objects. ClickHouse down
→ 503 JSON error.

### GET /api/v1/export/series.arrow?key={allowlisted key}
Proxies a ClickHouse query with `FORMAT ArrowStream` (Apache Arrow IPC stream)
for the allowlisted series key. Content-Type `application/vnd.apache.arrow.stream`.
Returns 503 when ClickHouse is down, 400 for unknown key. This is the Arrow
interchange path used by analytical clients; the DuckDB-Wasm console does not
depend on it.

### GET /api/v1/stream (WebSocket fallback)
Standard RFC 6455 upgrade on the same port. Subscribes to NATS
`nexus.telemetry.v1.>` via a minimal core NATS client, and forwards every
inbound message payload as a **binary** WebSocket frame (a complete
FlatBuffers `TelemetryEnvelope`, schema v1). Text frames sent by the gateway
are JSON control messages `{"type":"hello","schema_version":1}`,
`{"type":"heartbeat","ts":...}` (about every 15 s), and
`{"type":"upstream","state":"connected|disconnected"}`. The gateway DOES NOT
parse or rewrite FlatBuffers payloads. If NATS is down, keep the WebSocket
open, emit `upstream disconnected` + heartbeats, and retry NATS with backoff.
Reject non-GET upgrades or missing `Sec-WebSocket-Key` with 400. Support
fragmented text/binary frames at least for close/ping (`0x8` close, `0x9`
ping → pong); client frames may be masked per RFC 6455. Message payloads for
fan-out are capped (e.g. 4 MiB) and slow clients that exceed a bounded send
queue are dropped without blocking the NATS bridge.

### CORS / OPTIONS
`OPTIONS` on `/api/v1/*` returns 204 with
`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET, OPTIONS`,
`Access-Control-Allow-Headers: Content-Type, traceparent`. Handle request
bodies only on GET/OPTIONS; any other method returns 405 JSON.

## 7. Frontend session semantics

- Base path `/api/v1` unless `VITE_GATEWAY_BASE` overrides. Poll `/overview`
  every 15 s and refetch (debounced ~350 ms) after each binary stream frame.
- Stream diagnostics panel records transport mode, schema version, kind,
  byte length, event id, and frame cadence from decoded FlatBuffers envelopes.
  If a frame has an unsupported schema_version, log and drop it.
- WS reconnect uses capped exponential backoff (1s..20s) and resets on open.
- WebTransport: try only when `VITE_WEBTRANSPORT_URL` is non-empty and the
  browser exposes `WebTransport`; attempt must time out quickly (<=1.5 s) and
  fall back to WebSocket. The transport indicator must show which mode is
  actually active (`WEBSOCKET` vs `WEBTRANSPORT`).
- DuckDB-Wasm loads only rows already received from the gateway into local
  tables `series`, `geo`, `flows`, `outages`, `bgp_events`, `anomalies`,
  `provenance`. Queries run client-side and cannot mutate backend state.
- Synthetic benchmark mode must be impossible to confuse with live data: an
  unconditional red/amber banner, `data_state: synthetic` in the UI, and no
  writes to backend or NATS.

## 8. Environment and local services

`source .tools/nexus-env.sh` from Git Bash (after project-local toolchains
exist) gives Zig 0.14.1, Rust stable + wasm target, flatc and nats-server on
PATH and configures the MinGW linker. `.tools/` is ignored by git.

WSL Ubuntu services (not committed): `~/nexus-services/nats-server` (2.15.4)
and `~/nexus-services/clickhouse` (27.1.1). Docker Compose and the Nix flake
are the reproducible alternatives for other machines; hosted CI verified the
NATS 2.15.4-alpine and ClickHouse 26.11.23.9 images with `docker run`, while
Compose itself and Nix remain unrun here.

Default local endpoints: NATS `nats://127.0.0.1:4222`, ClickHouse
`http://127.0.0.1:8123`, gateway `http://127.0.0.1:8080`, web dev server
`http://127.0.0.1:5173`.

## 9. Milestone ownership (implementation)

1. Architecture and reproducible build infrastructure — root, docs, ops, Nix,
   schema, compatibility dossier.
2. Rust telemetry ingestion engine — `backend/` (ingest binary + core adapters).
3. Zig API gateway — `backend/gateway/`.
4. Distributed event streaming — NATS config, ingest publish, processor pull
   consumer, backpressure, dedupe, retry.
5. ClickHouse storage — `ops/clickhouse/init.sql`, processor writer, gateway
   queries.
6. WebGPU rendering engine — `web/` (SolidJS shell + WebGPU + WGSL).
7. WebAssembly analytics — `analytics-wasm/`; wired into web.
8. Geospatial intelligence — h3o in Rust, h3-js + heatmap/flow rendering in web.
9. Replay, anomaly detection, alert rules — processor + gateway replay + web UI.
10. Integration tests, benchmarks, deployment docs — `scripts/`, `benchmarks/`,
    CI, published results with hardware and methodology.
