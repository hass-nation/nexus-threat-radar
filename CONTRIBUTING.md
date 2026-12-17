# Contributing to NEXUS

NEXUS is an experimental single-operator project. Contributions that
preserve its truthfulness contract are welcome: the system must never
fabricate telemetry, coordinates, baselines or attack events. Rows
that cannot be placed truthfully are dropped, and empty states say so.

## Before you start

- Read `docs/architecture.md` (the frozen wire/API/storage contract)
  and `docs/data-provenance.md`. Changes to the FlatBuffers schema or
  gateway API surface must update those docs and regenerate bindings.
- Synthetic data paths (`nexus-fixture`, the browser synthetic GPU
  benchmark) must stay clearly labelled and isolated (`nexus_it`
  database; `SYNTHETIC … NOT TELEMETRY` banners). Never load fixtures
  into the production `nexus` database or present them as live data.

## Development

Toolchains are pinned in `docs/compatibility.md`. Without the full
stack you can still run the fastest gates:

```bash
# Web (Node 24+)
cd web && npm ci && npm test && npm run build

# Rust backend + analytics WASM
cargo test --manifest-path analytics-wasm/Cargo.toml --locked
bash analytics-wasm/build.sh && node analytics-wasm/verify.mjs
(cd backend && cargo test --workspace --locked)

# Zig gateway (0.14.1)
(cd backend/gateway && zig build test)
```

Hosted CI (`.github/workflows/ci.yml`) runs all of the above plus the
schema-drift and labelled-fixture integration jobs; treat a green CI
run as the source of truth for Rust/Zig changes. Copy `.env.example`
to `.env` for local runs — `.env` is gitignored and must never be
committed.

## Pull requests

- Keep changes focused; include tests for new pure logic (Vitest under
  `web/tests/` and `web/src/gpu/__tests__/`, `cargo test`, `zig build
  test`) and update the counts in `web/README.md` when they change.
- Update docs that describe changed behaviour (architecture,
  provenance, compatibility, milestones) in the same PR.
- Do not commit secrets, local toolchain caches, build output
  (`web/dist/` is gitignored; Pages deploys it from CI), or benchmark
  output for unlabelled synthetic runs.
