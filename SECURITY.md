# Security policy

NEXUS is an experimental, single-operator, local-first system. Please
read the deployment notes before exposing any component beyond loopback.

## Reporting

Report vulnerabilities privately via GitHub Security Advisories on this
repository (Security → Report a vulnerability) rather than opening a
public issue. Include the affected component, reproduction steps, and
the exposure context (for example, whether a non-loopback bind was
involved).

## Deployment posture (by design — know before you host it)

- The Zig gateway (`backend/gateway`) is a local/edge **read-only**
  service with **no authentication and no TLS**, CORS `*`, plain HTTP.
  Binding `NEXUS_GATEWAY_ADDR=0.0.0.0` exposes all telemetry and Arrow
  export to anyone who can reach it. Terminate TLS and put access
  control in front of it for any shared deployment, or keep the
  loopback bind.
- NATS JetStream in `ops/nats/nats.conf` / `compose.yaml` has **no
  authentication**. Anyone reaching port 4222 can publish forged
  `nexus.telemetry.v1.>` envelopes. Keep it loopback-only (as Compose
  does) or add auth/TLS.
- ClickHouse credentials in `compose.yaml` (`nexus`/`nexus_local_dev`)
  and in CI are **local-development values only**, never reuse them
  outside a disposable loopback/CI environment.
- The Cloudflare Radar token is read only by the Rust ingest binary
  from the process environment. It must never be committed, never be
  set as a `VITE_*` variable, and never be baked into the static
  GitHub Pages build.
- The GitHub Pages deployment has no backend and holds no secrets: the
  visitor's browser fetches live public APIs directly (IODA, RIPE RIS
  Live, IMF PortWatch ArcGIS, Frankfurter, CoinGecko and USGS, all
  keyless/CORS-enabled as documented in `docs/data-provenance.md`), and
  reads a public static snapshot `data/market-snapshot.json` written by
  the `market-snapshot` workflow (Fed/ECB/EIA RSS, GDELT, EIA, Treasury,
  Cboe; no keys). News links render only after an http(s) check, with
  `rel="noopener noreferrer"`. It never contains a Cloudflare token;
  Radar data requires the self-hosted gateway path above.

## Scope notes

- The browser SQL console (DuckDB-Wasm) runs entirely locally against
  rows already returned by the gateway; the read-only guard in
  `web/src/lib/sqlGuard.ts` is a UX guard for a local engine, not a
  server-side security boundary.
- The labelled synthetic fixture path (`nexus-fixture`, `nexus_it`
  database) exists only for pipeline testing. Never point a production
  deployment at it.
