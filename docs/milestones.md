# NEXUS milestones — status and evidence

Ten milestones defined in [`architecture.md`](architecture.md) §9. Status is
reported honestly: code/tests/benchmarks that ran here are separated from
items blocked by the environment (missing Cloudflare token for optional Radar
mode, no Nix, no local Docker daemon, no WebTransport server). Free public
live feeds now run without a token and were verified end to end on 2026-12-17.
Hosted CI results are recorded below.

## 1. Architecture, wire contract, and reproducible build infrastructure

**Status:** complete in repository; hosted CI verified; Nix/Compose unverified.

- Frozen contract in `docs/architecture.md`; environment template in
  `.env.example`; FlatBuffers schema `schemas/nexus_telemetry.fbs` (`NXS1`,
  schema v1) with generated Rust + TypeScript bindings. Flatc 26.12.11
  regeneration was verified byte-identical locally.
- `flake.nix` dev shell (Nix 0.14 Zig/Rust stable + wasm target/Node/NATS/
  ClickHouse/flatc) and `compose.yaml` for NATS + ClickHouse + optional OTel
  collector are committed. **Nix was not installed** (flake unevaluated,
  `flake.lock` not generated); **local Docker daemon was unavailable** (Compose
  not started locally). Compose and CI pin NATS `2.15.4-alpine` and ClickHouse
  `26.11.23.9`; the latter exists on Docker Hub and ran in hosted CI.
- `.github/workflows/ci.yml` defines Rust/WASM, Zig, web, schema-drift and
  synthetic-fixture integration jobs. Hosted run
  [50083837777](https://github.com/hass-nation/nexus-threat-radar/actions/runs/50083837777)
  on commit `8cd4bea` passed all four original jobs. Hosted run
  [50088259047](https://github.com/hass-nation/nexus-threat-radar/actions/runs/50088259047)
  on commit `f39e94c` passed all five jobs, including the new integration job
  that runs NATS, ClickHouse, processor, fixture publisher, gateway, strict
  verifier (28/28 checks twice) and WebSocket smoke. Hosted run
  [50091551097](https://github.com/hass-nation/nexus-threat-radar/actions/runs/50091551097)
  passed all five jobs on rewritten commit `11fc359`. (Those runs used
  `actions/checkout@v4`/`setup-node@v4` with non-failing Node 20
  deprecation annotations; both actions were later bumped to v5 together
  with SHA-256 verification of the Zig/flatc downloads — see
  [`followups.md`](followups.md).)

**Evidence:** architecture doc, schema + generated bindings, `flake.nix`,
`compose.yaml`, `ops/`, CI workflow, `.gitignore`, `Cargo.lock`,
`package-lock.json`.

## 2. Rust telemetry ingestion engine

**Status:** implemented and unit-tested; **free live mode verified** (no
token); optional Cloudflare live access blocked.

- `nexus-core` adapters for free public feeds (DShield daily/top sources,
  RIPEstat BGP activity, IODA alerts, api.country.is lookup) and optional
  documented Radar L3/L7 timeseries, BGP timeseries, top locations, top
  attacks, outages and BGP hijack/leak events; JSON models; Natural Earth
  centroid lookup; H3 via `h3o`; FlatBuffers encode/decode with schema guard;
  ClickHouse row serialization; bounded dedupe; modified z-score anomaly
  detection. 4 free-feed parser tests added.
- `nexus-ingest` binary: `--source auto|cloudflare|free` (default `auto` uses
  Cloudflare only when `CLOUDFLARE_API_TOKEN` is set, otherwise free feeds),
  bounded concurrency, timeouts/response-size caps, JetStream publishing,
  `--once` and `--help`. `--source cloudflare` without a token exits 2 and
  publishes nothing (verified).
- **Verified live free mode:** `--source free --once` → 4/4 feeds, 5 envelopes,
  0 failed; continuous ~60 s loop worked; gateway and browser displayed live
  charts, geography and 38 IODA alerts.
- **Blocked:** no live Cloudflare token was available; Radar parsers were
  tested against documented payload shapes in inline unit-test fixtures only.
  Cloudflare live data, rate limits and API drift are unverified. No free
  origin→target flow-pair or BGP hijack/leak event feed exists.

**Evidence:** `backend/crates/nexus-core`, `backend/crates/nexus-ingest`;
`cargo test --workspace` → 49 passed (47 core incl. free-feed tests + 2 bench);
release build passed; `.tools/logs/ingest-loop.log` live run.

## 3. Zig API gateway

**Status:** implemented, unit-tested and integration-verified against real
ClickHouse + NATS (with fixture DB).

- Zig 0.14.1 gateway: `/api/v1/health`, `/meta`, `/overview` (TTL cache +
  epoch invalidation), allowlisted `/series/{key}`, `/replay`, raw Arrow stream
  export, `/stream` WebSocket fallback with NATS binary forwarding, CORS
  OPTIONS, trace context + structured JSON logs.
- 16/16 contract checks passed against real ClickHouse 27.1.1.437 and NATS
  2.15.4 with the isolated `nexus_it` fixture database: health `ok`, overview
  `live`, series 200, replay 200, Arrow 200 (`application/vnd.apache.arrow.stream`,
  2,592 bytes), bad keys 400, missing route 404, OPTIONS 204.
- WebSocket smoke: 101 handshake, hello, upstream connected, 30-byte binary
  NATS payload forwarded, pong. Cached overview latency measured: p50 0.907 ms,
  p95 1.382 ms, p99 2.226 ms, 0/500 ≥ 100 ms.
- Limitations: no OTLP span export (trace context + logs only), no TLS/
  auth/keep-alive, no graceful drain. Earlier fixture-upstream-only limitation
  is resolved for read paths and WS bridge; see `backend/gateway/README.md`.

**Evidence:** `backend/gateway/`; `zig build test` 31 passed; release build;
`docs/benchmarks.md` §3 and §5; raw JSON in `benchmarks/results/2026-12-17/`.

## 4. Distributed event streaming

**Status:** verified with labelled synthetic fixtures and live free-feed
ingestion.

- NATS JetStream configuration (`ops/nats/nats.conf`), `NEXUS_TELEMETRY`
  stream (24 h max age, 128 MiB max bytes, file storage, discard old), durable
  pull consumer `nexus-processor` created by the processor.
- Processor: bounded channel backpressure, batch fetch, bounded LRU dedupe,
  redelivery-safe insert ordering, anomaly envelope loop back through the same
  stream, reconnect supervisor, AckWait/max-deliver config.
- Verified: fixture run published 7 valid envelopes plus 1 duplicate; duplicate
  acknowledged without an extra ClickHouse row. Live free-feed ingestion
  published 5 valid envelopes per poll (AttackL3, AttackL7, Geo, BgpUpdates,
  Outages) with 0 failures; the gateway WebSocket showed upstream connected.
  The WebSocket smoke's non-`NXS1` payload was ignored and acknowledged without
  persistence. Crash/restart recovery and long-running NATS outage/reconnect
  behavior were not soak-tested.

**Evidence:** `backend/crates/nexus-processor`, `backend/crates/nexus-fixture`,
`ops/nats/nats.conf`, `benchmarks/results/2026-12-17/integration-summary.json`,
bounded pipeline benchmarks in `docs/benchmarks.md` §2.

## 5. ClickHouse storage

**Status:** verified against real ClickHouse with fixture DB and live
free-feed `nexus` data; live-data volume not benchmarked.

- Authoritative DDL in `ops/clickhouse/init.sql` matching `nexus-core`
  row serializers exactly: `nexus.snapshots`, `nexus.series_points`,
  `nexus.anomalies` (`ReplacingMergeTree(ingested_at)`, UTC `DateTime64(3)`).
- Applied to ClickHouse 27.1.1.437 locally and `26.11.23.9` in hosted CI.
  End-to-end fixture runs produced 8 snapshots, 72 series_points and 1 anomaly;
  gateway read them via HTTP (`FINAL`, JSONEachRow), replayed snapshots, and
  exported ArrowStream bytes. Production `nexus` stayed untouched by the
  fixture utility and later held live free-feed rows: 3 series keys (14, 14
  and 18 points), geo, outages; `/api/v1/overview` returned `data_state:
  "live"`.
- No schema migration framework; DDL uses `IF NOT EXISTS`. Versions 27.1.1.437
  and 26.11.23.9 were tested; other versions were not.

**Evidence:** `ops/clickhouse/init.sql`, `backend/crates/nexus-core/src/clickhouse.rs`,
`docs/benchmarks.md` §5, `integration-summary.json`.

## 6. WebGPU rendering engine

**Status:** implemented and benchmarked in headless Edge on two GPU adapters;
other browsers/fallback unverified.

- `web/src/gpu/` custom WebGPU globe renderer with Canvas2D fallback,
  procedural land/stars/atmosphere, camera/orbit, H3 hex overlay, flow arcs,
  outage markers, synthetic primitive overlay. Seven WGSL shaders:
  `earth`, `flows`, `hex`, `lines`, `markers`, `stars`, `synthetic`.
- Synthetic benchmark: 100,000 primitives, 36 warmup frames, 5,000 ms measured
  via the real command palette action. **Intel gen-12lp: 114.2 FPS avg**
  (571 frames, p95 12.60 ms, max 42.40 ms). **NVIDIA Blackwell (RTX 5070
  Laptop): 157.4 FPS avg** (788 frames, p95 6.60 ms, max 20.70 ms) with
  `--force_high_performance_gpu`. Both meet the 60 FPS target for this test.
- The synthetic overlay is always bannered `SYNTHETIC BENCHMARK — NOT
  TELEMETRY`; screenshots captured and reviewed. Headless Edge 159 / 1600×1000
  only; headed browser, Firefox/Safari, Canvas2D fallback performance and real
  telemetry overlay rendering were not tested.

**Evidence:** `web/src/gpu/`, `web/src/shaders/`, `docs/benchmarks.md` §4,
`docs/screenshots/synthetic-webgpu-benchmark.jpg`,
`benchmarks/results/2026-12-17/webgpu-*.json`.

## 7. WebAssembly analytics and SolidJS operations terminal

**Status:** implemented, tested, and visually reviewed; live free-feed UI
observed.

- `analytics-wasm`: dependency-free Rust cdylib → wasm32 raw ABI v1
  (`nexus_abi_version`, `nexus_alloc`, `nexus_free`, modified z-score, baseline
  delta %, anomaly count, Shannon entropy), artifact 26,802 bytes; 14 tests +
  Node ABI verifier passed.
- SolidJS terminal: CRT styling, dense SVG trend charts, tabbed intelligence
  (geo/flows, outages, BGP events, country profile, provenance), local alert
  rules, temporal replay, DuckDB-Wasm SQL console with query guard, command
  palette (`Ctrl/⌘+K`, `:`), keyboard shortcuts, fullscreen ops mode, binary
  stream diagnostics using FlatBuffers decode, headers/footer diagnostics.
- Web tests 27 passed (4 files); production build passed with a Vite
  large-chunk warning from DuckDB-Wasm (~35–41 MB). Empty-feed state and
  synthetic benchmark mode were visually inspected in headless Edge; no app
  exception occurred (only Chromium's `powerPreference` warning; the favicon
  404 was fixed with an inline icon before the final checks).
- **Live UI verified:** local browser preview against the real gateway
  showed LIVE FEED, DShield/RIPEstat charts with live point counts, L3 origin
  country list (US/NL/BG/RU), 38 IODA outages and connected WebSocket; only
  Chromium's Windows `powerPreference` warning appeared.
- **Not verified:** Cloudflare-sourced live views (L7 geo, flows, BGP events)
  and replay/SQL/alert interactions in this final session; those were covered
  earlier in offline/fixture states.

**Evidence:** `analytics-wasm/`, `web/`, `docs/benchmarks.md` §4,
`docs/screenshots/terminal-empty.jpg`; `web/README.md`.

## 8. Geospatial intelligence

**Status:** implemented and verified live with free-feed origin geodata.

- Natural Earth 1:110m label points for 174 countries in
  `data/country_centroids.json`, reproducibly generated from the public-domain
  source.
- Rust `build_geo_density` / `h3o` H3 resolutions 2/3/4 and flow builders attach
  representative coordinates only when a documented label point exists.
- Web uses `h3-js` + TopoJSON/world-atlas geometry for globe overlays; H3
  cells are a country-aggregate display index, not attack geolocation.
- Fixture integration verified geo and flow envelopes traverse the pipeline to
  the gateway (5 geo rows; SG skipped because no label point exists, not
  invented). Live free mode produced 4 L3 origin country rows (US 82.0%, NL
  9.0%, BG 4.7%, RU 4.2%) from 50 DShield top source IPs; real flow arcs were
  not seen because no free flow feed exists.

**Evidence:** `data/country_centroids.json`, `scripts/generate-country-centroids.mjs`,
`backend/crates/nexus-core/src/{geo,centroid}.rs`, `web/src/gpu/hex.ts`,
`docs/benchmarks.md` §5.

## 9. Replay, anomaly detection, and alert rules

**Status:** implemented and verified with fixture data.

- Processor anomaly detection: modified z-score/MAD with minimum 8 baseline
  points, positive-MAD guard, severity mapping `watch`/`elevated`/`critical`,
  anomaly envelopes (`source = nexus_processor`, deterministic anomaly id)
  persisted to `nexus.anomalies` and snapshots. Integration run detected the
  injected L7 outlier as critical (z = 268.45) with no false anomaly on the L3
  or BGP series; provenance fix was added and retested after the first run
  exposed that derived anomalies were stamped `cloudflare_radar` (now
  `nexus_processor`, test added).
- Gateway `/api/v1/replay` returns stored snapshots oldest-first for the
  temporal replay engine; verified 200 in integration.
- Web replay panel (load 24 h, step, play/pause with `R`, `[`, `]`, Space) and
  local alert rules (modified-z threshold, feed staleness, anomaly/outage/BGP/
  stale-feed toggles, persisted locally) are implemented and covered by the web
  unit suite / earlier browser checks. Alert rules are local defensive rules;
  no external actions.

**Evidence:** `backend/crates/nexus-core/src/analytics.rs`,
`backend/crates/nexus-processor/src/main.rs`,
`backend/gateway/src/{overview,responses}.zig`, `web/src/lib/{alerts,replay}.ts`,
`docs/benchmarks.md` §5–6.

## 10. Integration tests, benchmarks, and deployment documentation

**Status:** complete for local reproducible verification, including live
free-feed ingestion; publication/push and hosted CI tracked separately.

- Test-only fixture publisher (`backend/crates/nexus-fixture`) using the real
  FlatBuffers wire format, isolated `nexus_it` schema, provenance labels and
  synthetic anomalies. Integration summary records counts and checks.
- Benchmarks: `nexus-bench` protocol (96-point synthetic series: FlatBuffers
  15.67% smaller than JSON; 142,235 encode / 156,502 decode ops/s), bounded
  pipeline (20k and 200k messages; ~5.7k–6.1k msg/s; 33.14 MB peak working set
  while serializing 2.41 GB), gateway latency harness (p50 0.907 ms, p95
  1.382 ms, p99 2.226 ms cached overview), and WebGPU synthetic benchmark
  (114.2 FPS Intel / 157.4 FPS RTX 5070 Laptop at 100,000 primitives).
  Hardware, methodology, raw JSON and caveats are in
  [`benchmarks.md`](benchmarks.md) and `benchmarks/results/2026-12-17/`.
- Documentation: root README, architecture contract, data provenance,
  compatibility matrix, benchmark report, milestone report, component READMEs,
  screenshots, `.env.example`, Apache-2.0 LICENSE.
- **Verified live:** free public feeds (DShield, RIPEstat, IODA,
  api.country.is) through ingest → NATS → processor → ClickHouse → gateway →
  browser UI.
- **Blocked/not verified:** live Cloudflare feed (missing token), free
  flow-pair/BGP hijack-leak feeds (none configured), WebTransport server, OTLP
  collector integration, Nix evaluation, Docker Compose startup and production
  load characteristics.
- GitHub publication: pushed to
  <https://github.com/hass-nation/nexus-threat-radar> (`main`) in milestone
  commits; hosted CI run 50083837777 passed the four original jobs on
  `8cd4bea`, and run 50088259047 passed all five jobs (including the labelled
  fixture integration job) on `f39e94c`; run 50091551097 passed all five jobs
  on rewritten commit `11fc359`.
