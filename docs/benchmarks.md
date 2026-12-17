# NEXUS benchmark report

Measured 2026-12-17 on the build machine. Raw JSON is in
[`benchmarks/results/2026-12-17/`](../benchmarks/results/2026-12-17/).

> All Rust and browser benchmarks use **synthetic benchmark payloads or
> procedural GPU primitives**. They are not live telemetry and do not represent
> real attack volumes. The gateway latency test uses a separate `nexus_it`
> database populated by the clearly labelled synthetic fixture publisher. The
> real `nexus` database was empty during those benchmark/latency runs; it later
> received live free-feed telemetry (see §5.1).

## Environment

| Item | Value |
| --- | --- |
| Host OS | Windows 11 Home 10.0.26300, x86_64 |
| CPU | Intel Core i7-14650HX — 16 cores, 24 logical processors |
| RAM | 15.71 GB reported by Win32_ComputerSystem |
| GPU (discrete) | NVIDIA GeForce RTX 5070 Laptop GPU, driver 32.0.15.9144 |
| GPU (integrated) | Intel UHD Graphics, driver 32.0.101.6078 |
| Rust | rustc 1.100.1 (2026-11-25), cargo 1.100.1, `wasm32-unknown-unknown` installed |
| Zig | 0.14.1 |
| Node / npm | 24.18.0 / 11.16.0 |
| FlatBuffers compiler | flatc 26.12.11 (TypeScript runtime 25.9.23) |
| NATS server | 2.15.4 (Windows; JetStream file storage at `.tools/nats-store`) |
| ClickHouse | 27.1.1.437 (WSL2 Ubuntu, embedded config, loopback port 8123) |
| Browser | Microsoft Edge 159.0.4402.55, headless with CDP, WebGPU enabled |

These are single-machine loopback measurements, not a controlled benchmark lab.
No CPU frequency pinning, thermal control, statistical repetition across runs,
or multi-client load was applied. Treat the numbers as reproducible local
evidence, not universal capacity claims.

## 1. FlatBuffers protocol vs JSON (`nexus-bench protocol`)

Command:

```bash
backend/target/release/nexus-bench.exe protocol   # defaults: 96 points, 5000 iterations
```

Methodology: a synthetic 96-point `SeriesSnapshot` is serialized to JSON and to
the real `NXS1` FlatBuffers envelope. Release build (`opt-level = 3`, thin LTO,
one codegen unit, stripped). Encode time includes building the JSON payload and
the FlatBuffers buffer; decode time includes FlatBuffers verification and
materializing the owned Rust envelope. `std::hint::black_box` is applied to
outputs to reduce dead-code elimination. Wall clock per iteration is summed over
5000 iterations in one process.

| Metric | Result |
| --- | ---: |
| JSON envelope bytes | 8,263 |
| FlatBuffers (`NXS1`) bytes | 6,968 |
| FlatBuffers / JSON ratio | 0.8433 |
| Size reduction vs JSON | **15.67%** |
| FlatBuffers encode | 7.031 µs/op → 142,235 ops/s |
| FlatBuffers decode | 6.390 µs/op → 156,502 ops/s |
| Round-trip check | passed |

Raw: [`protocol.json`](../benchmarks/results/2026-12-17/protocol.json).
The 15.67% saving applies to this envelope shape (repeated numeric points and
repeated JSON keys); it is not a general claim about every message.

## 2. Bounded pipeline (`nexus-bench pipeline`)

Commands:

```bash
backend/target/release/nexus-bench.exe pipeline                          # 20,000 msgs, cap 512
backend/target/release/nexus-bench.exe pipeline --messages 200000 --capacity 64
```

Methodology (from the binary and its report): a producer builds synthetic
24-point series envelopes; a bounded `tokio::sync::mpsc` channel applies
backpressure; a consumer deduplicates with the bounded LRU (`BoundedDedupe`),
serializes snapshot rows and series-point rows to ClickHouse JSONEachRow lines
in memory, and discards them. **No NATS publish and no ClickHouse write
happens.** The bench sets the LRU capacity to `max(messages / 2, 16)`.
`peak_working_set_mb` is the process peak working set reported by the OS and
includes the producer, channel buffers, dedupe entries and serialization.

| Messages | Channel cap | Elapsed | Messages/s | Serialized | Serialized MB/s | Dedupe inserted / evicted | Peak working set |
| ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| 20,000 | 512 | 3,302.93 ms | 6,055.2 | 240,580,000 B (240.58 MB) | 69.46 | 20,000 / 10,000 | 11.35 MB |
| 200,000 | 64 | 34,994.28 ms | 5,715.2 | 2,405,800,000 B (2.406 GB) | 65.56 | 200,000 / 100,000 | 33.14 MB |

What this supports: the in-memory consumer path can serialize **~65–69 MB/s of
ClickHouse rows (~5.7k–6.1k messages/s, 24 points each)** while the bounded
producer/consumer channel limits in-flight work, and the process working set
stayed around 11–33 MB even when 2.4 GB of rows was serialized. The rise from
11.35 MB to 33.14 MB corresponds with the LRU growing from 10k to 100k entries
(and a longer-lived process), not with the serialized volume.

What this does **not** prove: hard RSS bounds when NATS or ClickHouse stalls
(the real processor has a bounded channel, a bounded dedupe, batch limits,
AckWait and retry/backoff — see `backend/crates/nexus-processor/src/main.rs`);
or end-to-end NATS + ClickHouse ingestion throughput, which was not measured.

Raw: [`pipeline-20k.json`](../benchmarks/results/2026-12-17/pipeline-20k.json),
[`pipeline-200k-bounded.json`](../benchmarks/results/2026-12-17/pipeline-200k-bounded.json).

## 3. Gateway cached overview latency

Setup: `nexus-gateway` 0.1.0 built with `zig build -Doptimize=ReleaseSafe`,
listening on `127.0.0.1:8080`; real ClickHouse 27.1.1.437 on the loopback HTTP
interface; NATS 2.15.4 connected; cache TTL 1000 ms. The `nexus_it` database
contained the labelled synthetic fixture rows from the integration run below
(8 snapshots, 72 series points, 1 anomaly).

Command:

```bash
node benchmarks/gateway_latency.mjs http://127.0.0.1:8080/api/v1/overview 500 40 overview_live_clickhouse
```

Methodology: one Node 24 process, 40 warmup requests, then 500 sequential HTTP
GETs. `node:http` with `keepAlive: false`; because the gateway closes every
non-WebSocket response, each request includes a new loopback TCP connection.
Latency is measured from request start until the full response body is read.
The payload is one `/api/v1/overview` document assembled by the gateway from
ClickHouse and served from its TTL cache on hits.

| Metric | ms |
| --- | ---: |
| min | 0.663 |
| p50 | **0.907** |
| p90 | 1.206 |
| p95 | 1.382 |
| p99 | 2.226 |
| max | 3.844 |
| mean | 0.984 |

Throughput: 1,004.6 requests/s; wall time 497.7 ms for 500 requests.
Requests ≥ 100 ms: **0 of 500**. Gateway `/api/v1/health` immediately after the
run reported cache `entries=1, hits=539, misses=2` (40 warmup + cold misses),
confirming the cache-hit path was measured.

Caveat: this validates the sub-100 ms cached API target on loopback with the
real gateway + real ClickHouse, but only with a small fixture dataset, one
client, a 1 s TTL and no TLS. It does not measure cold ClickHouse aggregation
latency on a full 24 h/174-country dataset, concurrent clients, or wide-area
network RTT. Earlier fake-upstream smoke notes are superseded for this report
by the measured run above; the fake ClickHouse dev helper remains test-only.

Raw: [`gateway-overview-cached.json`](../benchmarks/results/2026-12-17/gateway-overview-cached.json).

## 4. Synthetic WebGPU globe benchmark (100,000 primitives)

Setup (at benchmark time): `npm run dev` (Vite 8.4.4) on
`http://127.0.0.1:5173`, gateway serving the then-empty real `nexus` database
(UI showed **NO FEED**), headless Microsoft Edge 159.0.4402.55 via CDP at a
1600×1000 viewport, device pixel ratio 1, WebGPU enabled. The live free-feed UI
was inspected separately later (§5.1); these FPS numbers remain for the
synthetic overlay only. The benchmark was triggered through the real command palette action
**“Run synthetic GPU benchmark (100,000 primitives, 5s)”**. The renderer runs
36 warmup frames, then measures for 5,000 ms of animation-frame timestamps while
drawing 100,000 procedural GPU primitives. The screen carries the red
**“SYNTHETIC BENCHMARK — NOT TELEMETRY”** banner; nothing is written to
ClickHouse or NATS. No telemetry was displayed in either run.

| Adapter selected in headless Edge | Extra flag | Primitives | Frames | Measured duration | Avg FPS | p95 frame | Max frame |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Intel `gen-12lp` (integrated, default adapter) | none | 100,000 | 571 | 5,000.1 ms | **114.2** | 12.60 ms | 42.40 ms |
| NVIDIA `blackwell` (RTX 5070 Laptop GPU) | `--force_high_performance_gpu` | 100,000 | 788 | 5,005.9 ms | **157.4** | 6.60 ms | 20.70 ms |

Both exceed the **60 FPS** target for 100,000 synthetic primitives. The
verification used the app's `window.__nexusBenchmarkResult` plus the visible
result panel text (`100,000 PRIMITIVES`, `114.2` / `157.4 AVG FPS`, adapter).

Caveats:
- Headless Edge on Windows ignores the app's `requestAdapter({ powerPreference:
  'high-performance' })` (Chromium console warning); the adapter was selected
  by the browser/flag. The default headless run picked Intel; adding
  `--force_high_performance_gpu` picked NVIDIA. A headed browser's adapter
  choice was not tested.
- Only Edge/Chromium on this machine was measured. Firefox, Safari, mobile and
  low-end GPUs are unverified. The app has a Canvas2D fallback when WebGPU is
  unavailable, but that fallback was not benchmarked.
- Headless frame pacing is not the same as a headed vsync'd window. The
  overlay is procedural benchmark geometry, not the live telemetry globe.
- Screenshot of this run: [`screenshots/synthetic-webgpu-benchmark.jpg`](screenshots/synthetic-webgpu-benchmark.jpg);
  empty no-feed state: [`screenshots/terminal-empty.jpg`](screenshots/terminal-empty.jpg).

Raw: [`webgpu-intel-igpu.json`](../benchmarks/results/2026-12-17/webgpu-intel-igpu.json),
[`webgpu-nvidia-rtx5070.json`](../benchmarks/results/2026-12-17/webgpu-nvidia-rtx5070.json).

## 5. End-to-end pipeline verification (correctness, not speed)

Performed with the real release binaries, NATS 2.15.4, ClickHouse 27.1.1.437
and the Zig gateway against a **separate `nexus_it` database**:

1. `backend/target/release/nexus-fixture.exe` published seven clearly labelled
   synthetic FlatBuffers envelopes (`SYNTHETIC TEST FIXTURE — NOT CLOUDFLARE
   RADAR TELEMETRY`, `source = synthetic_test_fixture`, `fixture://` URLs) to
   `nexus.telemetry.v1.>` and republished the first envelope to test dedupe.
2. `nexus-processor` consumed the durable `nexus-processor` JetStream consumer.
   Result in `nexus_it`: **8 snapshots** (3 series + geo + flows + outages +
   bgp_events + 1 derived anomaly), **72 series_points**, **1 anomaly**
   (`critical`, modified z = 268.45 from the injected L7 outlier). Rows by
   source: 7 `synthetic_test_fixture`, 1 `nexus_processor`. The duplicate did
   not add a row. The real `nexus` database remained at 0 rows.
3. Gateway checks passed **16/16**: health `ok` (ClickHouse up, NATS up),
   meta transport `websocket_fallback`, `/overview` with `data_state: live`,
   `/series` 200, `/replay` 200, ArrowStream export 200 with content type
   `application/vnd.apache.arrow.stream` (2,592 bytes; starts
   `ff ff ff ff 20 02 00 00`, an Arrow IPC stream record), unknown series key
   400, unknown arrow key 400, unknown route 404, OPTIONS 204 with CORS.
4. WebSocket smoke: `101 Switching Protocols`, valid accept key, `hello`,
   upstream `connected`, binary NATS payload forwarded (30 bytes), pong OK.
   The raw smoke payload is not a valid `NXS1` envelope; the processor
   correctly ignored it with a warning and persisted nothing.

The geo fixture has six requested rows but `SG` has no Natural Earth label
point in `data/country_centroids.json`; it was skipped by the same lookup
production uses (no coordinates invented), so the gateway reports 5 geo rows.

Raw summary: [`integration-summary.json`](../benchmarks/results/2026-12-17/integration-summary.json).

### Hosted CI repeat

GitHub Actions run
[50088259047](https://github.com/hass-nation/nexus-threat-radar/actions/runs/50088259047)
on commit `f39e94c` repeated the labelled fixture path on an Ubuntu runner with
containerised NATS 2.15.4 and ClickHouse `26.11.23.9` (not the local
27.1.1.437 install). The integration job prepared the isolated `nexus_it`
schema (4 statements, 3 tables), built the processor, fixture publisher and
gateway, published the seven labelled fixtures plus duplicate, and observed
8 snapshots, 72 series points and 1 critical anomaly with production `nexus`
untouched. The strict verifier reported **28 passed, 0 failed** both before and
after the WebSocket smoke, and the gateway export/WS checks passed. This is
still **synthetic fixture data**, not Cloudflare Radar telemetry. The workflow
run passed all five jobs; logs are attached to that Actions run. Hosted run
[50091551097](https://github.com/hass-nation/nexus-threat-radar/actions/runs/50091551097)
also passed all five jobs on rewritten commit `11fc359`.

### 5.1 Live free-feed verification (correctness check, no token)

On 2026-12-17 the default free-feed path was exercised against the real local
NATS 2.15.4, ClickHouse 27.1.1.437 and Zig gateway with an empty `nexus`
database:

1. `nexus-ingest --source free --once` returned `feeds_ok=4 feeds_failed=0
   envelopes=5 published=5 data_published=5 failed=0` (DShield daily 14 days,
   DShield geo from 50 top source IPs, RIPEstat BGP 18 points, IODA 38 critical
   alerts).
2. ClickHouse/`overview` showed 14 points for each DShield series, 18 points
   for `bgp.activity.as13335`, 4 L3 origin countries (US/NL/BG/RU), 38 IODA
   outages, `data_state: "live"`, `feed.source: "public_live_feeds"` and real
   DShield/RIPEstat/IODA `source_url` provenance.
3. A continuous `nexus-ingest --source free` loop repeated the 4-feed/5-envelope
   cycle every ~60 s with 0 failures. The local browser preview displayed LIVE
   FEED, populated charts, the geography list and outage alerts; only
   Chromium's Windows `powerPreference` warning appeared.

This verifies correctness and provenance, not ingest throughput. No free
source exists for origin→target flows or BGP hijack/leak events, so those
panels stayed empty.

## 6. Not measured / blocked

- **Live Cloudflare Radar ingestion**: `CLOUDFLARE_API_TOKEN` was not set, so
  no live Cloudflare API call, parse, or real-data throughput/latency was
  measured. `--source cloudflare` exits with code 2 without a token. The
default free-feed live path is verified in §5.1. See
  [`data-provenance.md`](data-provenance.md).
- **Full-system load**: concurrent `nexus-ingest` polling, JetStream backlog,
  processor-to-ClickHouse writes, gateway cold misses under load, and
  long-running memory under real traffic were not benchmarked.
- **WebTransport**, **OTLP collector end-to-end**, **Nix flake evaluation**,
  and **Docker Compose startup** were not exercised. Hosted CI runs
  [50083837777](https://github.com/hass-nation/nexus-threat-radar/actions/runs/50083837777),
  [50088259047](https://github.com/hass-nation/nexus-threat-radar/actions/runs/50088259047)
  and
  [50091551097](https://github.com/hass-nation/nexus-threat-radar/actions/runs/50091551097)
  passed; the newer workflow adds the fixture integration job using `docker run`
  for NATS and ClickHouse, but it does not run Compose itself, Nix, OTLP,
  WebTransport, live free-feed ingestion or Cloudflare Radar ingestion. Details
  are in the root README and [`compatibility.md`](compatibility.md).
