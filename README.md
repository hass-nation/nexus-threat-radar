# NEXUS // Global Cyber Threat Intelligence Terminal

[![CI](https://github.com/hass-nation/nexus-threat-radar/actions/workflows/ci.yml/badge.svg)](https://github.com/hass-nation/nexus-threat-radar/actions/workflows/ci.yml)
[![Pages](https://github.com/hass-nation/nexus-threat-radar/actions/workflows/pages.yml/badge.svg)](https://github.com/hass-nation/nexus-threat-radar/actions/workflows/pages.yml)
**Static demo:** <https://hass-nation.github.io/nexus-threat-radar/>
(GitHub Pages — no backend, see below)

**NEXUS** is an experimental, single-operator threat-intelligence terminal built
around **live aggregate public threat telemetry** (free, no-token APIs by
default; optional Cloudflare Radar when a token is configured), with a Rust
ingestion and analytics pipeline, a Zig API gateway, and a SolidJS operations
console with a custom WebGPU globe and WGSL shaders.

It is delivered as ten milestones; see
[`docs/milestones.md`](docs/milestones.md) for what is complete and what
remains blocked. The interface is a dark slate operations console: a sky-blue
accent with emerald, amber and red status colours, a wireframe Earth with
atmosphere, particle fields, H3 country overlays and flow arcs, dense charts,
binary stream diagnostics, keyboard navigation, a command palette and a
fullscreen operations mode.

Repository: <https://github.com/hass-nation/nexus-threat-radar>

![NEXUS terminal in the honest no-feed state](docs/screenshots/terminal-empty.jpg)

*Earlier no-feed state with the real gateway and an empty database: the UI
refuses to invent telemetry. When live ingestion runs (free public feeds by
default), the same terminal shows LIVE FEED with populated charts, geography
and outages.*

![NEXUS labelled synthetic WebGPU benchmark](docs/screenshots/synthetic-webgpu-benchmark.jpg)

*Labelled browser-only synthetic benchmark: 100,000 procedural GPU primitives
at 157.4 FPS on the RTX 5070 Laptop in headless Edge. This is **not telemetry**;
no live telemetry is shown or written during the benchmark.*

## Current data status (read this first)

- **Default live mode uses free, no-token public APIs** with genuine upstream
  provenance: SANS ISC DShield daily attack summaries
  (`attacks.dshield.records.global`, `attacks.dshield.sources.global`), DShield
  top attack-source IPs geolocated with `api.country.is` (L3 origin country
  shares), RIPEstat BGP update activity for `AS13335`
  (`bgp.activity.as13335`) and IODA outage alerts. NEXUS never fabricates
  attack events, flows, coordinates or baselines.
- **Live free-feed mode was verified end to end on 2026-12-17**: one poll
  returned 4/4 feeds with 0 failures and 5 envelopes; the gateway returned
  `data_state: "live"`, 14 DShield points per series, 18 RIPEstat BGP points,
  4 L3 origin countries and 38 critical IODA alerts, and the browser console
  displayed the live charts, map and alerts. The continuous poller runs every
  ~60 s.
- **Cloudflare Radar remains optional.** Set `CLOUDFLARE_API_TOKEN` (Account >
  Radar > Read) to use `--source auto` (or `--source cloudflare`). No token was
  available in the build environment, so live Cloudflare ingestion is
  **implemented and unit-tested but not verified against the live API**.
  Free-feed mode needs no token.
- **Honest gaps in free mode**: no free source is configured for origin→target
  flow pairs or BGP hijack/leak events, so those panels stay empty with an
  explicit note. IODA alerts are filtered to non-`normal` levels.
- The pipeline can also be exercised with a separate test utility
  (`nexus-fixture`) that publishes **clearly labelled synthetic fixtures** into
  a separate `nexus_it` database. That proves the real processor, JetStream,
  ClickHouse and gateway paths work together; it is **not live telemetry** and
  is never loaded into the production `nexus` database.
- The only synthetic data path in the browser is an explicitly bannered
  `SYNTHETIC BENCHMARK — NOT TELEMETRY` GPU overlay/benchmark. It does not call
  the gateway or write anywhere.

See [`docs/data-provenance.md`](docs/data-provenance.md) for endpoint-by-endpoint
provenance and [`docs/benchmarks.md`](docs/benchmarks.md) for measured results
and limitations.

## What is in the box

| Layer | Implementation |
| --- | --- |
| Ingestion | Rust 1.100.1 `nexus-ingest` + `nexus-core`: free public-feed adapters (DShield, RIPEstat, IODA, api.country.is) by default, optional documented Cloudflare Radar adapters, normalization, FlatBuffers `NXS1` encoding, bounded concurrency. |
| Processing | Rust `nexus-processor`: durable JetStream pull consumer, bounded channel backpressure, bounded LRU dedupe, H3 via `h3o`, modified z-score/MAD anomaly detection, ClickHouse `JSONEachRow` inserts with retries. |
| Streaming | NATS JetStream 2.15.4, stream `NEXUS_TELEMETRY`, durable consumer `nexus-processor`; no synthetic fallback. |
| Storage | ClickHouse 27.1.1.437 (local) / `26.11.23.9` (CI image): `nexus.snapshots`, `nexus.series_points`, `nexus.anomalies` (`ReplacingMergeTree`, UTC `DateTime64(3)`). |
| Gateway | Zig 0.14.1 `nexus-gateway`: JSON API, TTL cache with epoch invalidation, allowlisted series/replay queries, raw Apache Arrow IPC stream proxy, W3C trace context, WebSocket fallback with NATS binary forwarding. |
| Web console | SolidJS 1.9 + Vite 8 + TypeScript 7: WebGPU globe (Canvas2D fallback), custom WGSL shaders, H3 overlays via `h3-js`, CYBER tab (CISA KEV, FIRST EPSS snapshot, GitHub advisories, Tor relays), multi-API TERMINAL screen (a dedicated `?screen=terminal` view with 24 key-free public providers, 10 panels, on-demand IP/CVE/ticker lookups with CISA KEV and FIRST EPSS context, and local search), DuckDB-Wasm SQL console, FlatBuffers stream decode, WebTransport attempt with WebSocket fallback. |
| Browser analytics | `analytics-wasm`: dependency-free Rust `cdylib` → `wasm32-unknown-unknown`, raw ABI v1 (modified z-score, baseline delta, anomaly count, Shannon entropy). |
| Protocol | FlatBuffers schema `NXS1`, `schema_version = 1`, generated and drift-tested Rust + TypeScript bindings (flatc 26.12.11). |
| Operations | `ops/clickhouse/init.sql`, `ops/nats/nats.conf`, `ops/otel/collector.yaml`, `compose.yaml`, `flake.nix`, GitHub Actions CI (unit/lint/build plus labelled fixture integration). |
| Docs/evidence | Architecture contract, provenance, compatibility matrix, benchmark report with raw JSON, screenshots. |

```text
Free public APIs (DShield, RIPEstat, IODA, api.country.is)
  + optional Cloudflare Radar API (token)
        |
        v
nexus-ingest (Rust) -- FlatBuffers NXS1 --> NATS JetStream NEXUS_TELEMETRY
        |
        v
nexus-processor (Rust) -- dedupe, H3, MAD anomaly, ClickHouse HTTP inserts
        |
        v
ClickHouse (nexus) <-- HTTP/ArrowStream -- nexus-gateway (Zig)
        |                                            |
        | WebSocket fallback (/api/v1/stream)        | JSON API /api/v1/*
        v                                            v
SolidJS console (WebGPU globe + WGSL, DuckDB-Wasm SQL, WASM analytics,
binary stream diagnostics, replay, alert rules, command palette, ops mode)
```

The frozen wire/API contract is in
[`docs/architecture.md`](docs/architecture.md). Component guides:
[`backend/gateway/README.md`](backend/gateway/README.md),
[`web/README.md`](web/README.md),
[`analytics-wasm/README.md`](analytics-wasm/README.md).

## GitHub Pages demo

<https://hass-nation.github.io/nexus-threat-radar/> is a static build of
the web terminal deployed by `.github/workflows/pages.yml`. GitHub Pages
cannot run the gateway/NATS/ClickHouse pipeline (and no Cloudflare token
may ever be baked into the build), so the Pages build runs in live
public-API mode (`VITE_LIVE_PUBLIC=1`): the browser fetches genuinely
live, keyless feeds directly — IODA outage events and BGP visibility
signals (Georgia Tech) plus RIPE RIS Live BGP announcements over
WebSocket — labelled **LIVE PUBLIC FEED** with per-source provenance
throughout. No synthetic snapshot is used on Pages. It also shows a
backend-free market layer: browser fetches of IMF PortWatch chokepoint
transits, live AIS vessel positions of all classes from Digitraffic
(Fintraffic; Finnish waterways / Baltic Sea only), Frankfurter (ECB) rates,
CoinGecko crypto and USGS M≥4.5 earthquakes, GDACS disaster alerts, NASA
EONET natural events, NOAA SWPC space weather, Open-Meteo country weather and
air quality, plus a static snapshot committed by the scheduled
`market-snapshot` workflow (Fed/ECB/EIA RSS, BBC News, The Guardian, Al Jazeera, UN News, CNBC, GDELT and Google News local headlines for 174
countries (up to 3 each), EIA oil, U.S. Treasury yields, Cboe VIX) plus a daily
history file, with per-source freshness
labels; see
[`docs/data-provenance.md`](docs/data-provenance.md) §2.3. The COUNTRY tab
merges loaded feeds into one time-ordered country situation list, and the
TIMELINE tab shows the global event timeline (newest first, source filter
chips, no risk score). Text rows in both lists have an opt-in **SIMILAR**
action that runs the Apache-2.0 all-MiniLM-L6-v2 embedding model in a Web
Worker (Transformers.js; model from Hugging Face, ONNX runtime about 27 MB
served from this site, both cached by the browser). Titles stay in the
browser, and matches are cosine text similarity, not a risk score. A separate
**FLIGHTS** view plots every aircraft in the OpenSky Network global
snapshot on a Mollweide map; `.github/workflows/flight-snapshot.yml` writes
that snapshot to the orphan `flight-data` branch every 20 minutes (OpenSky
blocks direct browser requests), and the browser reads it with its source
and observation age. (A static demo
snapshot mode remains available locally via `VITE_STATIC_DEMO=1`.) For
Cloudflare Radar data specifically, host `nexus-gateway` yourself
(behind TLS + access control — it is a loopback-only service by
default) with a Radar token in its environment and rebuild the web app
pointing `VITE_GATEWAY_BASE` / `VITE_GATEWAY_WS` at it; see
[`web/README.md`](web/README.md) and [`docs/followups.md`](docs/followups.md).

## Quick start

Verified tool versions are listed in [`docs/compatibility.md`](docs/compatibility.md).
The repository commits `backend/Cargo.lock`, `analytics-wasm/Cargo.lock` and
`web/package-lock.json`. `flake.nix` provides a pinned dev shell, but it has
not been evaluated here because Nix is not installed on the build machine.

```bash
# 0. Optional on this machine: local toolchains installed under .tools/ (gitignored)
source .tools/nexus-env.sh

# 1. Infrastructure — Docker Compose (written but not started on the build machine)
# Compose ClickHouse uses local dev credentials: user nexus, password nexus_local_dev.
# Set the same values in .env when using Compose:
#   NEXUS_CLICKHOUSE_USER=nexus NEXUS_CLICKHOUSE_PASSWORD=nexus_local_dev
#   NEXUS_GATEWAY_CLICKHOUSE_USER=nexus NEXUS_GATEWAY_CLICKHOUSE_PASSWORD=nexus_local_dev
docker compose up -d nats clickhouse
docker compose exec -T clickhouse clickhouse-client --user nexus --password nexus_local_dev --multiquery < ops/clickhouse/init.sql

# Alternative: use any local NATS JetStream on 127.0.0.1:4222 and ClickHouse on
# 127.0.0.1:8123, then apply ops/clickhouse/init.sql with clickhouse-client.
# The build machine used Windows NATS 2.15.4 and ClickHouse 27.1.1.437 in WSL2.
# Hosted CI verified NATS 2.15.4-alpine and ClickHouse 26.11.23.9 containers.

# 2. Build
bash analytics-wasm/build.sh
(cd backend && cargo build --release --workspace)
(cd backend/gateway && zig build -Doptimize=ReleaseSafe)
(cd web && npm ci && npm run build)

# 3. Configure (optional; services read process environment, .env is not auto-loaded)
cp .env.example .env
# Default --source auto uses free public feeds with no token.
# Optional: set CLOUDFLARE_API_TOKEN to use Cloudflare Radar instead:
# Cloudflare dashboard > My Profile > API Tokens > Create Custom Token:
#   permission "Account" > "Radar" > "Read" (Account scope required).
set -a; source .env; set +a

# 4. Run — four terminals with the same environment
backend/target/release/nexus-processor          # creates stream + durable consumer first
backend/target/release/nexus-ingest             # free live feeds by default; --once for one poll
backend/gateway/zig-out/bin/nexus-gateway       # http://127.0.0.1:8080
(cd web && npm run dev)                         # http://127.0.0.1:5173
```

Both `nexus-processor` and `nexus-ingest` ensure (get-or-create) the
`NEXUS_TELEMETRY` stream; starting the processor first is still recommended
so the durable consumer exists before the first publish. With `--source auto`
(the default), `nexus-ingest` uses Cloudflare Radar only when
`CLOUDFLARE_API_TOKEN` is set and otherwise polls the free public feeds;
`--source free` forces free feeds and `--source cloudflare` exits 2 without a
token. If no data has been stored, the gateway returns an empty overview and
the terminal shows the explicit **NO FEED** state.

Environment variables are documented in [`.env.example`](.env.example) (all
`NEXUS_*`, optional `CLOUDFLARE_API_TOKEN`, optional OTLP and Vite `VITE_*`).
The feed source is selected with the `--source` CLI flag. Defaults:
NATS `nats://127.0.0.1:4222`, ClickHouse `http://127.0.0.1:8123`, database
`nexus`, gateway `127.0.0.1:8080`, web dev server `127.0.0.1:5173`, cache TTL
1000 ms, stale-after 1 h.

### Testing the pipeline without a Cloudflare token

The integration fixture publisher exists so the real pipeline can be tested
without inventing "live" data. **Use a separate database and never point a
production deployment at it:**

```bash
# Create the isolated nexus_it schema (drops/recreates only nexus_it; never touches nexus)
node scripts/prepare-fixture-db.mjs

# Pass ClickHouse credentials here if your server requires them
# (for Compose local dev: NEXUS_CLICKHOUSE_USER=nexus NEXUS_CLICKHOUSE_PASSWORD=nexus_local_dev).
NEXUS_CLICKHOUSE_DATABASE=nexus_it backend/target/release/nexus-processor &
NEXUS_GATEWAY_DATABASE=nexus_it backend/gateway/zig-out/bin/nexus-gateway &
backend/target/release/nexus-fixture     # publishes 7 labelled SYNTHETIC fixtures + 1 duplicate
# Wait for 8 snapshots, then run the strict DB + gateway contract verifier:
node scripts/verify-integration.mjs
```

Every fixture envelope carries `source = synthetic_test_fixture`, a
`fixture://` URL and a `SYNTHETIC FIXTURE — NOT CLOUDFLARE RADAR TELEMETRY`
label; the derived anomaly envelope is attributed to `nexus_processor` with a
fixture source URL. Expected result in `nexus_it`: 8 snapshots (3 series, geo,
flows, outages, BGP events, 1 anomaly), 72 series points, 1 critical anomaly;
the duplicate adds no row. The real `nexus` database is untouched. See
[`benchmarks/results/2026-12-17/integration-summary.json`](benchmarks/results/2026-12-17/integration-summary.json).

> Note: the gateway's top-level notice is the generic live aggregate
disclaimer. A fixture-filled test database still carries per-row
> `provenance.source = synthetic_test_fixture` and `fixture://` URLs. Do not
> present fixture screens as live intelligence.

## API and operations

Gateway endpoints (full contract in
[`docs/architecture.md`](docs/architecture.md) §6 and
[`backend/gateway/README.md`](backend/gateway/README.md)):

| Method / path | Purpose |
| --- | --- |
| `GET /api/v1/health` | ClickHouse/NATS state, cache entries/hits/misses; 200 with `ok` or `degraded`. |
| `GET /api/v1/meta` | Gateway metadata, endpoints, `transport: "websocket_fallback"`. |
| `GET /api/v1/overview` | Cached overview: series, geo, flows, outages, BGP events, anomalies, provenance, `data_state` (`live`/`stale`/`empty`/`unavailable`). |
| `GET /api/v1/series/{key}` | Allowlisted keys (`attacks.dshield.records.global`, `attacks.dshield.sources.global`, `bgp.activity.as13335`, plus legacy Cloudflare keys), optional `from`/`to` ms, `limit` 1–20000. |
| `GET /api/v1/replay?from=&to=&limit=` | Stored snapshots oldest-first for the temporal replay engine. |
| `GET /api/v1/export/series.arrow?key=` | Raw ClickHouse `ArrowStream` proxy with `application/vnd.apache.arrow.stream`. |
| `GET /api/v1/stream` | RFC 6455 WebSocket fallback: hello/upstream text frames, binary NATS envelopes, ping/pong, heartbeats. |
| `OPTIONS /api/v1/*` | 204 + CORS headers. |

Operational notes:

- The gateway is a **local/edge read-only service with no authentication or
  TLS**; terminate TLS and add access control in front of it for any shared
  deployment. It uses plain TCP and closes every non-WebSocket connection (no
  keep-alive).
- NATS and ClickHouse in the Compose file bind loopback and are for local
  development only. The Compose OTel collector profile is optional:
  `docker compose --profile observability up -d otel-collector`, then set
  `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318`. Rust services own OTLP
  export; the Zig gateway emits structured JSON logs plus `traceparent` and
  response trace headers but does **not** export OTLP spans.
- **WebTransport**: the web client optionally attempts WebTransport only when
  `VITE_WEBTRANSPORT_URL` is set and times out quickly to the WebSocket
  fallback. No WebTransport server is implemented in this release. The active
  transport is always shown (`WEBSOCKET`, or `WEBTRANSPORT` if a relay exists).
- CPU-friendly fallback: if WebGPU is unavailable the globe uses a Canvas2D
  renderer; telemetry panels remain empty unless real data arrives.

## Verification status

Everything below was run on the build machine on 2026-12-17, unless marked as
the GitHub-hosted Actions run. Raw benchmark files are under
[`benchmarks/results/2026-12-17/`](benchmarks/results/2026-12-17/).

| Check | Result |
| --- | --- |
| `cargo test --manifest-path analytics-wasm/Cargo.toml --locked` | **14 passed** |
| `analytics-wasm/build.sh` + `node analytics-wasm/verify.mjs` | artifact built; ABI verification exit 0 |
| `cargo test --workspace` (Rust backend) | **49 passed** (47 `nexus-core` incl. 4 free-feed parser tests, 2 `nexus-bench`; 0 failed) |
| `cargo build --release --workspace` (Rust backend) | release binaries built: ingest, processor, bench, fixture |
| `zig build test` (gateway) | **31 passed** |
| `zig build -Doptimize=ReleaseSafe` | release gateway built |
| `npm test` (web) | **27 passed** in 4 files |
| `npm run build` (web) | production build passed (`tsc --noEmit` + Vite); DuckDB-Wasm chunks are large (~35–41 MB) and trigger Vite's chunk-size warning |
| `flatc 26.12.11` regeneration (Rust + TS) | byte-identical to committed bindings |
| Live free-feed ingestion (no token, `--source free --once`) | **passed** — 4/4 feeds, 5 envelopes, 0 failed; 14+14 DShield points, 18 RIPEstat BGP points, 4 L3 origin countries from 50 top source IPs, 38 critical IODA alerts |
| Live gateway + browser UI | **passed** — `/api/v1/overview` returned `data_state: "live"`, `feed.source: "public_live_feeds"`; local browser preview displayed LIVE FEED, live charts, geography list and 38 IODA alerts; only Chromium's Windows `powerPreference` warning appeared |
| NATS + ClickHouse integration using labelled fixture DB | **passed** (8 snapshots, 72 points, 1 anomaly; duplicate suppressed; isolated `nexus_it`; production `nexus` untouched) |
| Gateway against real ClickHouse/NATS | **16/16** local contract checks passed; **28/28** strict verifier checks passed in hosted CI |
| WebSocket fallback + NATS binary forwarding | passed (101, accept key, hello, upstream connected, 30-byte binary forwarded, pong) |
| Labelled fixture integration (hosted CI) | **passed** in [run 50088259047](https://github.com/hass-nation/nexus-threat-radar/actions/runs/50088259047) (8 snapshots, 72 points, 1 critical anomaly, 28/28 checks before and after WebSocket smoke) and again in [run 50091551097](https://github.com/hass-nation/nexus-threat-radar/actions/runs/50091551097) on rewritten commit `11fc359`; NATS 2.15.4 + ClickHouse 26.11.23.9 containers → isolated `nexus_it` → processor → gateway; production `nexus` untouched |
| Cached overview latency | 500 requests: p50 **0.907 ms**, p95 **1.382 ms**, p99 **2.226 ms**; 0/500 ≥ 100 ms (loopback, fixture DB, new TCP connection per request) |
| Synthetic WebGPU benchmark, 100,000 primitives | **114.2 FPS** (Intel gen-12lp, default headless Edge), **157.4 FPS** (NVIDIA Blackwell RTX 5070 Laptop, `--force_high_performance_gpu`); Edge 159 headless, 1600×1000 |
| UI review | Earlier empty-feed state and labelled synthetic benchmark screenshots inspected; live free-feed UI inspected in the local browser preview on 2026-12-17 with no console exception (only Chromium's Windows `powerPreference` warning) |
| GitHub Actions `ci` (hosted) | **passed** — [run 50083837777](https://github.com/hass-nation/nexus-threat-radar/actions/runs/50083837777) on commit `8cd4bea` (four original jobs); [run 50088259047](https://github.com/hass-nation/nexus-threat-radar/actions/runs/50088259047) on commit `f39e94c` passed all five jobs, including the new labelled synthetic fixture integration job; latest [run 50091551097](https://github.com/hass-nation/nexus-threat-radar/actions/runs/50091551097) passed all five jobs on rewritten commit `11fc359` |

| Web terminal feature pass (2026-12-22) | `npm test`: **204 passed** in 19 files; `npm run build` passed (`SqlConsole` and DuckDB JS split into a separate chunk); Python snapshot tests **33 passed** (1 skipped); the new UI was not viewed in a browser for this pass — see `web/README.md` |

### Not verified, blocked, or out of scope

- **Live Cloudflare Radar mode**: blocked by the missing `CLOUDFLARE_API_TOKEN`.
  Cloudflare parsers are tested against documented payload shapes in inline
  unit-test fixtures; `--source cloudflare` correctly refuses to run without a
  token. The default free-feed live path is verified instead; no claim is made
  that the live Cloudflare API, schema evolution or rate limits were observed.
- **Free-feed gaps**: no free source is configured for origin→target flow
  pairs or BGP hijack/leak events, so those panels stay empty by design;
  country share data covers only countries resolved from DShield top source
  IPs (currently US, NL, BG, RU).
- **Nix flake**: `flake.nix` was written, but Nix is not installed here; it was
  not evaluated, and `flake.lock` was not generated. Package attribute names
  may need adjustment on the target nixpkgs revision.
- **Docker Compose**: the Docker daemon was not running here; `compose.yaml`
  and the OTel collector config were not started. In hosted CI the NATS
  2.15.4-alpine and ClickHouse `26.11.23.9` images did run via `docker run`
  (not Compose); OTel collector contrib 0.140.0 was not pulled. Local
  native/WSL binaries were used for the local checks. The Compose ClickHouse
  user/password (`nexus` / `nexus_local_dev`) are local dev values only.
- **OTLP collector integration**: Rust services initialise OTLP when
  `OTEL_EXPORTER_OTLP_ENDPOINT` is set, but no collector was running during
  verification. Gateway span export is not implemented.
- **WebTransport**: client attempt/fallback code exists; no WebTransport server
  exists, so only the WebSocket fallback was verified.
- **Browser coverage**: WebGPU and the UI were checked in headless Edge 159 on
  Windows only. Headed browsers, Firefox, Safari, mobile, the Canvas2D fallback
  benchmark and voices/accessibility tooling were not tested. The 60 FPS target
  was met in the two headless Edge adapter runs at 100,000 synthetic primitives.
- **Live-data UI**: the free-feed live UI (charts, geography list, outages,
  stream diagnostics) was inspected in the local browser preview. Cloudflare-only
  live views (L7 geo, flows, BGP events) were not observed because free mode
  does not supply them and no Cloudflare token exists. Replay, SQL console and
  alert rules were covered by earlier browser checks or unit tests.
- **Production hardening**: no TLS, gateway auth, NATS auth, real secret
  management (CI/Compose ClickHouse credentials are plain dev values), graceful
  gateway shutdown/drain, or multi-node ClickHouse/NATS was tested.

## Measured results at a glance

Full hardware, commands, methodology and caveats:
[`docs/benchmarks.md`](docs/benchmarks.md).

| Benchmark | Result | Scope / caveat |
| --- | --- | --- |
| FlatBuffers vs JSON, 96-point synthetic envelope | 6,968 B vs 8,263 B → **15.67% smaller**; encode 7.03 µs, decode 6.39 µs | Rust release, 5,000 iterations, synthetic payload |
| Protocol throughput | **142,235 encodes/s**, **156,502 decodes/s** | single process, one run |
| Bounded pipeline, 20,000 messages / 512 queue | **6,055 msg/s**, 69.46 MB/s serialized rows, 11.35 MB peak working set | in-memory only; no NATS/ClickHouse writes |
| Bounded pipeline, 200,000 messages / 64 queue | **5,715 msg/s**, 65.56 MB/s, 2.41 GB serialized, 33.14 MB peak working set | LRU grows to 100k entries; not a hard RSS cap proof |
| Gateway cached `/api/v1/overview` | p50 **0.907 ms**, p95 **1.382 ms**, p99 **2.226 ms**, 1,004.6 req/s | loopback, real gateway + real ClickHouse, small fixture DB, new TCP connection per request, TTL cache |
| WebGPU globe, 100,000 synthetic primitives | **114.2 FPS** Intel gen-12lp; **157.4 FPS** NVIDIA Blackwell (RTX 5070 Laptop) | headless Edge 159, 1600×1000, 5 s measurement after 36 warmup frames; synthetic overlay, not telemetry |
| End-to-end fixture pipeline | 7 envelopes → 8 snapshots, 72 points, 1 critical anomaly; 16/16 local contract checks and 28/28 hosted strict verifier checks; WS smoke passed | synthetic test fixtures in isolated `nexus_it`; not Cloudflare data |

## Repository layout

```text
backend/                  Rust workspace: nexus-core, nexus-ingest, nexus-processor,
                          nexus-bench, nexus-fixture; Cargo.lock
backend/gateway/          Zig gateway (src/, build.zig, README, tools/)
analytics-wasm/           Rust cdylib -> WASM ABI v1 + verify.mjs + pkg/
web/                      SolidJS + Vite app, WebGPU/WGSL, DuckDB-Wasm, tests
schemas/                  nexus_telemetry.fbs + generated/rust + generated/ts
data/                     country_centroids.json (Natural Earth label points, 174 countries)
scripts/                  generate-country-centroids.mjs, prepare-fixture-db.mjs,
                          verify-integration.mjs
ops/                      clickhouse/init.sql, nats/nats.conf, otel/collector.yaml
benchmarks/               gateway_latency.mjs, README.md, results/2026-12-17/*.json
docs/                     architecture.md, data-provenance.md, compatibility.md,
                          benchmarks.md, milestones.md, followups.md, screenshots/
compose.yaml              NATS + ClickHouse (+ optional OTel collector profile)
flake.nix                 reproducible dev shell (unevaluated here; see blockers)
.github/workflows/ci.yml  Rust/WASM, Zig, web, schema drift and fixture integration jobs
.github/workflows/pages.yml  static GitHub Pages demo build + deploy
SECURITY.md / CONTRIBUTING.md / NOTICE  deployment posture, dev guide, credits
LICENSE                   Apache License 2.0
```

## Documentation

- [`docs/architecture.md`](docs/architecture.md) — frozen wire/API/storage contract and data-flow rules.
- [`docs/data-provenance.md`](docs/data-provenance.md) — official feeds, normalization, semantics, provenance fields, fixture policy.
- [`docs/compatibility.md`](docs/compatibility.md) — tested versions, platform matrix, official references.
- [`docs/benchmarks.md`](docs/benchmarks.md) — hardware, methodology, actual results, limitations.
- [`docs/milestones.md`](docs/milestones.md) — the ten milestones, status and evidence.
- [`docs/followups.md`](docs/followups.md) — post-milestone analysis: implemented follow-ups, investigated non-changes, and the prioritised remaining backlog.
- [`SECURITY.md`](SECURITY.md), [`CONTRIBUTING.md`](CONTRIBUTING.md), [`NOTICE`](NOTICE) — deployment posture, development guide, third-party credits.
- [`backend/gateway/README.md`](backend/gateway/README.md), [`web/README.md`](web/README.md), [`analytics-wasm/README.md`](analytics-wasm/README.md) — component guides.

## Data credit and license

Default live telemetry sources: SANS ISC DShield (<https://isc.sans.edu/>),
RIPEstat (<https://stat.ripe.net/>), IODA (<https://ioda.inetintel.cc.gatech.edu/>)
and api.country.is (<https://api.country.is/>), each subject to its own terms.
Optional aggregate telemetry source: Cloudflare Radar
(<https://developers.cloudflare.com/radar/>), subject to Cloudflare's API terms
and token permissions. Country representative
coordinates are Natural Earth 1:110m Admin 0 label points (public domain),
generated by `scripts/generate-country-centroids.mjs`. H3 indexing via Uber H3
(`h3o` / `h3-js`). Map geometry in the browser uses `world-atlas` / TopoJSON.

Source code in this repository is licensed under the Apache License 2.0 — see
[`LICENSE`](LICENSE).
