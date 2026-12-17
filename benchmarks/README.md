# NEXUS benchmarks

Everything in this directory measures NEXUS itself or its synthetic benchmark
paths. It is **not** Cloudflare Radar telemetry and must not be presented as
attack activity.

- `gateway_latency.mjs` — Node harness for one gateway endpoint. It measures
  sequential loopback HTTP GETs, each on a new TCP connection (the gateway
  closes every non-WebSocket response), after a warmup. Output is JSON.
- `results/2026-12-17/` — raw JSON captured on the build machine. The full
  interpretation, hardware, commands, methodology and caveats are in
  [`../docs/benchmarks.md`](../docs/benchmarks.md).

Reproduce the Rust measurements from the repository root:

```bash
source .tools/nexus-env.sh   # local toolchains, if present
(cd backend && cargo build --release --workspace)
backend/target/release/nexus-bench.exe protocol
backend/target/release/nexus-bench.exe pipeline
backend/target/release/nexus-bench.exe pipeline --messages 200000 --capacity 64

# with a gateway already serving a ClickHouse database:
node benchmarks/gateway_latency.mjs http://127.0.0.1:8080/api/v1/overview 500 40 local
```

The WebGPU measurement is the browser action
**“Run synthetic GPU benchmark (100,000 primitives, 5s)”** in the command
palette (`Ctrl/⌘+K`, or `B` for the unmeasured synthetic overlay). Results are
never posted to the gateway. The captured run is documented in
`docs/benchmarks.md`; the harness used for the screenshots was a local CDP
script and is not required to run the app.

Synthetic benchmark payloads are marked `synthetic: true` or
`SYNTHETIC BENCHMARK — NOT TELEMETRY`. Do not add real Cloudflare API tokens or
real telemetry exports to this directory.
