# NEXUS follow-ups — analysis plan and status

Post-milestone analysis of the whole repository (backend/Rust+Zig,
web SolidJS/WebGPU, docs/security/infra), prioritised into follow-up
work. Items marked **done** were implemented and verified in the
follow-up pass; everything else is the remaining backlog in priority
order, with the reason it was not done in this pass. Historical
verification numbers in `README.md`/`milestones.md` (dated runs) are
left as recorded evidence; this file records the new state.

## Feature pass — implemented (2026-12-22)

Ranked feature/fix list from the 2026-12-21 planning review, all landed in the
web terminal and the snapshot job:

- Watchlist (starred countries, NEW counts since the last visit;
  `lib/watchlist.ts`, `WatchlistPanel.tsx`) and a "Now" strip of raw current
  counts (`NowStrip.tsx`).
- Global command-palette search over all Natural Earth countries, snapshot
  headlines, chokepoints and earthquakes (`lib/search.ts`).
- Country dossier: nearby USGS earthquakes (1000 km, max 5) and PortWatch
  chokepoints (2500 km, max 3), escaped printable HTML dossier for PRINT / PDF
  (`lib/countryBrief.ts`).
- Earthquake markers on the flat map with a QUAKES layer toggle, keyboard
  pan/zoom (map) and orbit/zoom (globe), pinch zoom on the flat map, and a
  shared camera on both the WebGPU and Canvas2D globe renderers (`WorldMap.tsx`,
  `GlobeViewport.tsx`, `gpu/`).
- Full shareable URL view state (country, tab, view, layers, map box, camera,
  compare, rules, news text/source) validated on load (`lib/urlState.ts`).
- Side-by-side country compare, shared alert-rule presets (`lib/alerts.ts`),
  touch-target and skip-link CSS, focus traps in palette/SQL/help
  (`lib/focusTrap.ts`).
- Daily history layer `web/data/history.json` written by the snapshot job (one
  record per UTC day, max 30 days), 7/30-day sparklines in Markets
  (`lib/history.ts`), local news cap raised to 3 per country / 522 total.
- `SqlConsole` (and DuckDB JS) code-split with `lazy()`; PWA manifest, icon and
  production-only service worker for the last view offline.
- Docs updated: root `README.md`, `web/README.md`, `docs/data-provenance.md`
  §2.3.

## P0 — implemented

| # | Follow-up | Change |
| --- | --- | --- |
| 1 | Processor supervisor silently exited 0 on JetStream producer errors (reconnect never fired) | `nexus-processor`: producer completion/error now ends the session with `Err` for the supervisor (`&mut producer` select branch + channel-close error); unacked messages redeliver to the durable consumer. Dedupe hoisted from per-session to supervisor scope so it survives reconnects instead of resetting (and re-detecting/republishing anomalies) each session — `backend/crates/nexus-processor/src/main.rs` |
| 2 | GPU math tests never ran in CI | `web/vitest.config.ts` now also includes `src/gpu/__tests__/**/*.test.ts`. Suite went from a claimed 27 tests/4 files to **49 tests/6 files** (38 after this fix, +2 URL allowlist tests, +2 gateway-client error tests, +3 static-demo tests, +3 live-API mapper tests, +1 alert-source test) |
| 3 | GitHub Pages not set up; app 404s under a project subpath | See “GitHub Pages” below: env-driven Vite `base`, `BASE_URL`-relative WASM URL, new `pages.yml` workflow |
| 4 | DuckDB-Wasm EH bundle needs `SharedArrayBuffer` (COOP/COEP), which GitHub Pages cannot set — `instantiate` failure was uncaught | `web/src/lib/duckdb.ts`: instantiate is wrapped; on failure it retries once with the single-threaded MVP bundle on a fresh worker/DB and reports `bundle: mvp` |

## P1 — implemented

| # | Follow-up | Change |
| --- | --- | --- |
| 5 | Custom anomaly threshold did not gate higher bands (`z=5`, threshold `10` still emitted “elevated”) | `severity_for` now requires `abs_z >= threshold` first, then the fixed 4.5/6.0 bands; default 3.5 behaviour unchanged. Regression assertions in `analytics.rs` tests |
| 6 | Ingest response-size cap checked only after buffering the whole body (`bytes().await`) | `fetch_json` accumulates `response.chunk()`s and rejects as soon as the running total crosses `NEXUS_MAX_RESPONSE_BYTES`; Content-Length pre-check kept |
| 7 | Series endpoint returned the *oldest* N points forever once a series outgrew `limit` | `buildSeriesSql` selects the latest N (`ORDER BY ts DESC LIMIT n` subquery) then re-presents ascending; SQL test updated |
| 8 | Geo/Flows ingest ignored configured date range (hardcoded `"1d"`) | Both now use `cfg.feed_date_range`. BGP events keep a fixed `7d` window, now commented as such (no separate knob exists) |
| 9 | Centroid generator: `??` does not fall through on Natural Earth’s `"-99"` sentinel, silently dropping features that carry a valid fallback code | `scripts/generate-country-centroids.mjs` picks the first candidate matching `^[A-Z]{2}$`. Verified against current upstream: code set unchanged (174), so dataset/test counts need no churn |
| 10 | Stored URLs rendered without scheme validation at the data boundary | `format.ts` normalizes `source_url`/`linked_url` through an http(s)-only allowlist (render sites already re-checked with `isHttpUrl`); tests added |
| 11 | `NEXUS_FETCH_CONCURRENCY` (validated 1–32) missing from `.env.example`; hardcoded JetStream `ack_wait=30s`/`max_deliver=20` undocumented | Documented in `.env.example` |
| 12 | Doc drift: “ingest assumes the stream exists” (it get-or-creates it); architecture claimed `source` is universally `"cloudflare_radar"`; web README claimed Firefox/Safari support and 27 tests | Corrected in `README.md`, `docs/compatibility.md`, `docs/architecture.md`, `web/README.md`, `docs/milestones.md` |
| 13 | CI supply-chain hygiene: Node-20-deprecated action majors, unchecksummed Zig/flatc downloads, no job timeouts | `actions/checkout`/`setup-node` → v5, SHA-256 verification of Zig 0.14.1 tarball (hash from ziglang.org index) and flatc zip (hash from the GitHub release asset digest), `timeout-minutes: 20` on all jobs |
| 14 | Dead weight: unused direct `apache-arrow` dependency; `country_centroids.json` synced into `web/public` but never fetched | Direct dep removed (DuckDB’s own Arrow stays transitive), lockfile regenerated; centroids sync removed with an explanatory comment (Rust embeds the dataset; web gets coordinates in gateway rows) |
| 15 | Repo hygiene/legal | `LICENSE` appendix copyright filled in, `NOTICE` added (Cloudflare/Natural Earth/H3/world-atlas/DuckDB/FlatBuffers credits), `web/package.json` gains `"license": "Apache-2.0"`, `SECURITY.md` (deployment posture: gateway/NATS auth+TLS warnings), `CONTRIBUTING.md`, Dependabot config for npm/cargo/Actions |

| 16 | Gateway-offline banner dumped raw HTML 404 bodies (visible on the Pages demo) | `api.ts` summarises non-JSON error bodies (“gateway returned a non-JSON response — point `VITE_GATEWAY_BASE` at the Zig gateway…”) instead of truncating markup into the banner; covered by `web/tests/api.test.ts` |
| 17 | Pages demo showed GATEWAY OFFLINE — no gateway can run on static hosting | Static demo mode (`VITE_STATIC_DEMO=1`): the client serves a frozen snapshot captured from the real fixture pipeline (CI integration job captures `/api/v1/overview` as the `demo-overview` artifact; committed at `web/data/demo-overview.json`), labels everything SYNTHETIC DEMO with a banner rail, disables the stream client, and shifts snapshot timestamps to page load (`shiftDemoTimestamps`). Initially used by Pages; superseded there by item 18, still available for local demo builds |
| 18 | Pages must show **live** data via APIs, not a snapshot | Live public-API mode (`VITE_LIVE_PUBLIC=1`, Pages workflow): the browser fetches IODA `/v2/outages/events` + `/v2/signals/raw` (bgp, US/DE/JP reference series) and streams RIPE RIS Live UPDATE announcements over WebSocket (RRC21), mapped into the Overview shape with real per-source provenance and LIVE PUBLIC labelling throughout (top bar, charts, globe, intelligence panels, truth note, producer-copy conditionals). 60s client cache; no keys, no token in the bundle. Verified live in a browser: geo shares, charts and RIS announcements all populate from the network |

## Investigated — deliberately not changed

- **Singapore missing from geo/flows is not the `-99` sentinel bug.**
  At Natural Earth 1:110m there is *no* Singapore feature at all (the
  country is below that scale); the same feature exists at 50m/10m
  with `ISO_A2 = "SG"` and label point (103.816925, 1.366587). The
  fixture therefore correctly exercises the “no label point → drop,
  never invent” path, and the pinned counts (geo 5, flows 2) stand.
  Supplementing SG (or any sub-110m country) from the 50m dataset is a
  provenance/product decision — `data/country_centroids.json` claims
  110m provenance — deferred to the backlog below rather than folded
  in silently.
- **Compose OTel ports are already loopback-bound** (`127.0.0.1:*`),
  contrary to one analysis pass; no change needed.
- **Rendered hrefs were already scheme-guarded** at the two render
  sites (`isHttpUrl` in `IntelligencePanel.tsx`); item 10 adds the
  boundary-level defence in depth.
- Historical CI run IDs in README/milestones are labelled with the
  commit they ran on; they are kept as dated evidence and supplemented
  with badges instead of being rewritten every push.

## Remaining backlog (priority order)

### P0 — before any live/shared deployment

1. **Live Cloudflare verification.** Obtain a Radar Read token and run
   ingest → processor → ClickHouse → gateway → UI end-to-end. Until
   then every “live” claim is fixture-based. Add a CI integration test
   that drives `nexus-ingest --once` against a mock Radar HTTP server
   (today CI builds only processor+fixture, so the publish path itself
   is unexercised end-to-end).
2. **Auth + TLS boundaries.** Gateway has no auth/TLS and CORS `*`;
   NATS has no auth. Enforce loopback or add auth/TLS *before* any
   non-loopback bind (see `SECURITY.md`). Consider gateway read/write
   socket deadlines and a bounded connection/thread pool (today:
   blocking head reads, unbounded detached threads — slowloris/thread
   exhaustion exposure off-loopback).

### P1 — next engineering pass

3. **Gateway/WS hardening:** reject unknown WS opcodes with close
   1002, bound oversized-frame draining, stop `WouldBlock` busy-spins,
   preserve pipelined post-head bytes, unhold the health-probe mutex
   across `ping()`, surface dropped-frame counters in `/health`, and
   replace the placeholder `readClientFrame` test with a socketpair
   test (`backend/gateway/src/ws.zig`, `main.zig`).
4. **Processor poison handling:** Geo/Flows/Outages/BGP payloads are
   checked only as arrays; validate element shapes (or quarantine) so
   one malformed snapshot cannot degrade the whole overview. Decide
   on a DLQ (the reserved `nexus.derived.v1.>` namespace exists in
   `ops/nats/nats.conf` but is unused). Binary-crate unit tests are
   currently zero — add coverage for fetch caps, feed URLs, ack paths.
5. **Config reconciliation:** wire or remove ingest’s dead
   `channel_capacity`; env-ify or accept documenting
   `ack_wait_seconds`/`max_deliver` (documented for now); unify
   DB-identifier validation between Rust processor and Zig gateway;
   validate gateway ClickHouse/NATS URLs at startup (bad URLs currently
   loop forever in the WS bridge); align `.env.example` ClickHouse
   defaults with Compose or parameterise Compose credentials (fail
   closed outside local dev).
6. **SG/sub-110m centroids decision** (see above): supplement from
   50m with explicit per-country provenance, or accept the gap
   permanently and say so in `data-provenance.md`.
7. **Static demo snapshot mode — done, then superseded on Pages by
   live mode** (items 17–18): the snapshot mode remains for local/demo
   builds; the Pages build now fetches live IODA/RIS data instead.
8. **Lint gate:** no ESLint anywhere (generated files carry
   `eslint-disable` comments for a nonexistent config). Add
   eslint+typescript config, a `lint` script and a CI step; expect a
   first-pass cleanup in `App.tsx`/components.
9. **CI depth:** `cargo clippy -D warnings` + `cargo fmt --check` and
   an MSRV (1.85) job — not enabled blind in the follow-up pass
   because neither toolchain exists on the analysis machine; enable
   and fix what surfaces. Consider a `windows-latest` compile job
   (Winsock/psapi paths never compile in CI today) and validating
   `compose.yaml` itself (CI uses raw `docker run`, so the Compose
   entrypoint-init path is untested).
10. **Reproducibility artifacts:** evaluate `flake.nix` on a Nix host,
    generate `flake.lock`, pin nixpkgs/Rust/Node 24/Zig 0.14.1 exactly
    (drop the `or pkgs.zig` fallback and `stable.latest`); boot Compose
    end-to-end. Mount `ops/nats/nats.conf` in Compose or delete it
    (Compose currently passes CLI flags instead).

### P2 — polish

11. **Frontend a11y/interaction — partly done (2026-12-22):** done: focus
    trap + restore in the palette, SQL console and help overlays
    (`lib/focusTrap.ts`), arrow-key tab navigation with `aria-controls`
    (already present in `IntelligencePanel.tsx`), keyboard globe
    orbit/zoom/reset and map pan/zoom/reset, two-pointer pinch zoom on the
    flat map, larger touch targets under `@media (pointer: coarse)`, skip
    link and reduced-motion handling. Remaining: keyboard chart tooltip,
    audit sub-10px type, test ≤560px layout on a real mobile viewport.
12. **Canvas2D fallback parity:** draw geo/flow/outage overlays in 2D
    (today: coastline only, `update()`/`focusCountry()` are no-ops) or
    banner the limitation more prominently. Blocked on a real
    non-WebGPU browser matrix run regardless.
13. **Wire-or-remove surface:** gateway `/series` + Arrow export have
    no web caller; `apache-arrow` JS dep removed (above); analytics
    WASM exposes `baselineDeltaPct`/`anomalyCount`/`shannonEntropy`
    with no production caller; gateway OTLP env var is log-only —
    implement export or remove the knob; `anomalies` ClickHouse table
    is write-only (gateway reads snapshots) — read it or document as
    audit-only.
14. **Code-split the DuckDB JS — done (2026-12-22):** `SqlConsole` is loaded
    with `lazy(() => import('./components/SqlConsole'))`; the production build
    emits `SqlConsole-*.js` as a separate ~209 kB chunk (~50 kB gzip) and the
    entry bundle is ~1,391 kB (~450 kB gzip). Still open: decide whether both
    DuckDB engines belong in the Pages artifact.
15. **Housekeeping:** commit the WebGPU CDP benchmark harness
    (screenshots/benchmarks are not reproducible from the repo today);
    cross-platform `analytics-wasm/build.mjs` instead of bash-only
    `build.sh`; single-source the `0.1.0` version strings (duplicated
    across crates/gateway/web); ClickHouse schema migration path for
    existing volumes; soak/crash-recovery testing (NATS outage,
    processor restart); graceful gateway drain.

## GitHub Pages

- Workflow: `.github/workflows/pages.yml` (push to `main` or manual
  dispatch). It mirrors the CI web job — Node 24, Rust WASM build +
  `verify.mjs`, `npm ci`, `npm test`, then `npm run build` with
  `VITE_BASE_PATH=/nexus-threat-radar/` — copies `index.html` to
  `404.html` (SPA fallback) and touches `.nojekyll`, then deploys
  `web/dist` via `upload-pages-artifact`/`deploy-pages`.
- Base path: `web/vite.config.ts` reads `VITE_BASE_PATH` (default `/`);
  `ANALYTICS_WASM_URL` is built from `import.meta.env.BASE_URL` so the
  WASM fetch works under the subpath. DuckDB `?url` assets respect
  `base` automatically. Local dev/default builds are unaffected.
- Runtime: static hosting with live client-side data. The Pages build
  sets `VITE_LIVE_PUBLIC=1` (build command only, so its `npm test` step
  exercises the gateway client): the visitor's browser calls IODA and
  opens a RIPE RIS Live websocket directly — no gateway, NATS,
  ClickHouse or token is involved, and nothing is baked into the
  bundle. Without that flag the app keeps the designed GATEWAY
  OFFLINE / NO FEED behaviour against `/api/v1`. A public gateway must
  never be the unauthenticated Zig service exposed as-is
  (see `SECURITY.md`).
- Artifact caveat: `dist` is ~80MB, almost all of it the two
  DuckDB-Wasm engines (lazy-fetched on first SQL-console open).

## Verification performed for this pass

- Web (local, Node 24): `npm ci`, `npm test` (**49 passed, 6 files** —
  includes the previously-excluded GPU math tests, the URL allowlist,
  HTML-error summarisation, static-demo and live-API mapper tests),
  `npm run build` at root base and with
  `VITE_BASE_PATH=/nexus-threat-radar/` (asset URLs and the embedded
  WASM URL verified in the output), plus a headless-browser run of the
  `VITE_LIVE_PUBLIC=1` build against the real IODA/RIS endpoints
  (live geo shares, visibility charts and RIS announcements rendered;
  local default build unchanged).
- Rust/Zig: no `cargo`/`zig` on the analysis machine, so the backend
  changes above (processor supervisor/dedupe, ingest streaming cap and
  date ranges, severity gate, centroid script, series SQL) are
  verified by hosted CI on push (all five jobs, including the fixture
  integration job whose pinned counts are unchanged by this pass).
  Treat the CI run for the follow-up commit as the backend gate.
