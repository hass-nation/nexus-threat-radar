# NEXUS web terminal

SolidJS + Vite + TypeScript operations terminal for NEXUS. It renders an
experimental black CRT interface over a flat world map (Natural Earth 1:50m
country polygons with borders and country labels) and a custom WebGPU Earth
(1:50m coastlines + country borders, with a Canvas2D fallback), plus live
aggregate public threat telemetry (free feeds by default, optional Cloudflare
Radar) delivered by the Zig gateway. It does not fabricate telemetry.

## Run

Dependencies are pinned in `package-lock.json` (Node 24+ / npm 11+).

```bash
cd web
npm install            # already installed in this workspace
npm run dev            # http://127.0.0.1:5173, proxies /api -> 127.0.0.1:8080
npm run build          # sync assets -> tsc --noEmit -> vite build -> dist/
npm test               # Vitest unit tests (13 files, 138 tests)
npm run preview        # serve dist on 127.0.0.1:4173
```

The gateway should listen on `http://127.0.0.1:8080` (see the repository root
and `backend/gateway`). Without it, the terminal shows **GATEWAY OFFLINE —
RETRYING** and keeps every telemetry panel empty; the globe, alerts, replay
controls and SQL console still work.

Environment variables (Vite build-time; see root `.env.example`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `VITE_GATEWAY_BASE` | `/api/v1` | Gateway HTTP base path |
| `VITE_GATEWAY_WS` | `/api/v1/stream` | WebSocket fallback for telemetry frames |
| `VITE_WEBTRANSPORT_URL` | empty | Optional WebTransport relay URL; if empty, unsupported or not ready within 1.5 s, the client falls back to WebSocket |
| `VITE_BASE_PATH` | `/` | Vite `base` for the build output. The GitHub Pages workflow sets `/nexus-threat-radar/` (project subpath); local builds leave it unset |

`npm run dev` / `npm run build` first run `scripts/sync-assets.mjs`, which
copies optional runtime assets into `web/public` (gitignored):

- `../analytics-wasm/pkg/nexus_analytics.wasm` -> `public/wasm/nexus_analytics.wasm`

`../data/country_centroids.json` is also synced to
`public/data/country_centroids.json`. The flat world map uses these Natural
Earth label points to place outage markers for countries that are not in the
current geo rows; gateway geo rows still carry their own coordinates.

Missing assets do not break the build; the UI shows the corresponding engine as
offline.

## Layout and controls

- **Top bar**: brand, data state, freshness, UTC clock, ClickHouse/NATS
  dependency state, stream transport, command palette, fullscreen ops mode, help.
- **Left column**: configurable defensive alert rules (persisted to
  `localStorage`) and the temporal replay engine.
- **Center**: flat world map (default; Natural Earth 1:50m polygons with
  country borders and labels, countries shaded by live share, rings at
  reported outage locations, cyan PortWatch chokepoint markers sized by daily
  tanker transits with a CHOKEPOINTS layer toggle, hover details, click to
  select, wheel or button zoom, drag to pan) with a MAP/GLOBE switch to the
  WebGPU Earth / Canvas2D fallback (1:50m coastlines and borders; both globe
  backends pick any country on click with the same 1:50m polygons as the flat
  map), a five-cell market ticker (Brent, WTI,
  US 10Y, US 2Y, BTC), buffer metric strip, and three dense SVG trend charts
  (DShield daily attack records, DShield unique sources, RIPEstat BGP activity
  for AS13335; legacy Cloudflare keys still supported).
- **Right column**: tabbed intelligence — DDoS/geography, outages, BGP events,
  country profiles (with local headlines and COPY BRIEF / DOWNLOAD JSON export),
  provenance/freshness, news headlines (map-linked local news first, then
  world headlines with a text search and a source filter; clicking a country
  on the flat map or the 3D globe while on the NEWS tab keeps the tab open and
  shows that country's local headlines, and world headlines with a known
  country carry a MAP button), maritime chokepoints and USGS earthquakes,
  markets (snapshot
  quotes, crypto, FX, source status, "not investment advice"). Market
  tabs poll every 65 s and keep the last good data on failure. The selected
  country and open tab are mirrored in the URL (`?country=DE&tab=news`), so a
  link opens the same view; the command palette has “Copy link to this view”.
  Deep links are read once on load and validated (2-letter country code and
  known tab), and invalid values are ignored.
- **Bottom strip**: binary stream diagnostics, WASM/DuckDB/renderer engine
  status, keyboard hints.
- **Overlays**: command palette, shortcut/data-notes help, DuckDB-Wasm SQL
  console, toast notifications.
- **Motion & background**: GSAP staggers the frame into view on load and
  animates overlays and tab panes; Lenis smooths wheel scrolling in the
  dashboard columns and on the responsive page; Vanta.js draws a subtle NET
  layer behind the terminal. All three are skipped for reduced-motion users.

Keyboard shortcuts are ignored while typing in inputs, textareas, selects or
contenteditable fields:

| Key | Action |
| --- | --- |
| `Ctrl/⌘ + K`, `:` | Command palette |
| `G` | Focus globe viewport |
| `1` / `2` / `3` | Open DDoS-geo / outages / BGP intelligence tab |
| `4` | Open DuckDB-Wasm SQL console |
| `5` / `6` / `7` | Open news / maritime / markets intelligence tab |
| `R` | Load or exit 24 h historical replay |
| `[` / `]` | Step replay backward / forward |
| `Space` | Play / pause replay while active |
| `F` | Toggle fullscreen operations mode |
| `B` | Toggle synthetic GPU benchmark overlay (WebGPU only) |
| `?` | Help and data notes |
| `Esc` | Close top overlay, then clear country selection |

## Data flow and truthfulness

1. `lib/api.ts` fetches `/overview`, `/meta`, `/health`, `/replay` and normalizes
   payloads at the boundary (`lib/format.ts`). Rows missing required identity
   or coordinates are dropped, never invented.
2. `lib/stream.ts` connects the WebSocket fallback, optionally tries
   WebTransport, validates the FlatBuffers `NXS1` identifier and
   `schema_version === 1`, decodes envelopes (`src/protocol/nexus/**` copied
   from the generated bindings) and logs each frame to the diagnostics ring
   buffer. Envelopes trigger a debounced `/overview` refetch.
3. `lib/replay.ts` groups stored snapshots by fetch time into cumulative frames.
   Replay changes only the displayed buffer; live polling continues in the
   background.
4. `lib/alerts.ts` evaluates local defensive rules using the WASM analytics
   engine when ready (JS fallback otherwise). No external notifications or
   actions are performed.
5. `lib/duckdb.ts` loads the current displayed buffer into local DuckDB-Wasm
   tables (`series`, `geo`, `flows`, `outages`, `bgp_events`, `anomalies`,
   `provenance`). The console accepts read-only analytical statements
   (`lib/sqlGuard.ts`); queries execute in a browser worker and never reach the
   backend.
6. `lib/wasm.ts` instantiates the Rust analytics engine and calls its raw ABI.
7. `lib/marketLive.ts` fetches IMF PortWatch chokepoint transits, Frankfurter
   (ECB) FX rates, CoinGecko crypto and USGS M≥4.5 earthquakes directly in the
   browser, and loads the static snapshot `data/market-snapshot.json` (Fed, ECB,
   U.S. EIA, BBC News, The Guardian, Al Jazeera, UN News, CNBC, GDELT and
   Google News country feeds (local headlines for the 174 countries in the
   Natural Earth label-point list; other countries show NO LOCAL NEWS)
   headlines, EIA oil, U.S. Treasury yields, Cboe VIX) written by
   `.github/workflows/market-snapshot.yml`. Each result carries its real source
   URL and freshness labels (`LIVE`, `STALE`, `AS OF <date>`, `ERROR`, `EMPTY`,
   `UNAVAILABLE`, `MISSING`); `lib/marketView.ts` holds the pure view helpers.
   Chokepoint marker coordinates come from the PortWatch `PortWatch_chokepoints_database`
   point layer and are only a map reference point, not vessel telemetry.
8. `gpu/**` and `shaders/**` are owned by the WebGPU module; the shell only
   calls `createGlobeRenderer(canvas, { onStats, onError, onSelect })`,
   `update()`, `setSyntheticBenchmark()`, `runSyntheticBenchmark()`,
   `resetView()`, `focusCountry()` and `destroy()`.

No attack events, flows, coordinates or baselines are fabricated. Source-
reported outages and BGP events are shown as annotations/events, not local
verdicts. H3 cells index Natural Earth country label points; they are
country-scale indicators, not attack coordinates. In free live mode, L3 origin
shows country shares of resolved top DShield attack-source IPs; no free
origin→target flow-pair or BGP hijack/leak event feed is configured, so those
panels stay empty with an explicit note. With a Cloudflare token, L7 flows are
Cloudflare's documented aggregate origin→target country pairs, not packet
traces.

If the gateway is reachable but ClickHouse has no rows, the overview has
`data_state: "empty"` and the terminal shows **NO FEED — LIVE INGEST NOT
RUNNING** guidance. If ClickHouse is unavailable it shows **ANALYTICS STORE
UNAVAILABLE**. Nothing is estimated to fill gaps.

### Synthetic benchmark mode

Synthetic mode exists only for GPU performance measurement. It renders 100,000
procedural primitives in WebGPU, never writes to NATS/ClickHouse, and never
feeds charts, lists, alerts, replay or DuckDB. An unconditional
`SYNTHETIC BENCHMARK — NOT TELEMETRY` rail and in-globe banner are shown while
it is active; the command palette marks the action `NOT TELEMETRY`. On the
Canvas2D fallback the toggle is refused with an explicit error and
`runSyntheticBenchmark` rejects rather than reporting fake numbers. The last
completed result is exposed at `window.__nexusBenchmarkResult` for the
benchmark harness.

## Architecture notes

- `src/App.tsx` owns all cross-component state: API polling (15 s), stream
  client, replay loading/playback, alerts, country selection, synthetic
  benchmark, fullscreen ops mode, keyboard handling and command palette
  actions.
- `src/components/*` are presentational components except `SqlConsole`, which
  owns its DuckDB-Wasm session and reports status to the shell.
- `src/lib/*` contains pure logic (formatting, normalization, stats, alerts,
  replay, palette matching, SQL guard) and thin browser adapters (api, stream,
  wasm, duckdb, motion, smoothScroll, vantaBackground).
- CSS is one hand-written stylesheet (`src/styles.css`), no Tailwind or UI kit,
  no remote fonts or assets. Palette: phosphor green `#7dff9a`, amber `#ffb84a`,
  crimson `#ff3b5c` on near-black `#020504`.
- CSS `@media` breakpoints: ≤1320 px tightens the grid; ≤1180 px stacks the
  centre/right columns into a scrolling page; ≤860 px uses a single column with
  the globe first; ≤560 px compacts controls. `prefers-reduced-motion` disables
  animations.

## Build output notes

DuckDB-Wasm emits two large engine bundles (`eh` preferred, `mvp` fallback,
~36–41 MB WASM each) plus workers; these are lazy-fetched only when the SQL
console is first opened, so the initial terminal loads without them. The main
application bundle is ~1,544 kB (~482 kB gzip), including the Natural Earth
1:50m country polygons (flat map, globe borders and click picking), GSAP and
Lenis. Vanta.js (~13 kB) and three.js (~605 kB, ~152 kB gzip) are loaded with
dynamic imports in separate chunks after first paint, so they do not block the
initial load. The stylesheet is ~63 kB (~13 kB gzip). Vite reports a
chunk-size warning for the main bundle, the three.js chunk and the DuckDB
assets.

## Tests and verification performed

- `npm run build` passes (`tsc --noEmit` + Vite production build).
- `npm test` passes: 13 files, 138 tests — FlatBuffers `NXS1` decoding, schema
  version/short/identifier rejection, transport helpers, local alert rules,
  replay frames/provenance/cursors, formatting/BGP summaries, http(s)-only
  URL normalization, GPU math helpers (`src/gpu/__tests__/` — included in
  `vitest.config.ts` since the follow-up pass), gateway-client error
  summarisation, SQL read-only guard, fuzzy palette matching, market data
  fetchers/mappers, snapshot normalization and freshness, market view helpers,
  the committed market snapshot file, news filter helpers (`lib/newsFilter.ts`),
  URL state helpers (`lib/urlState.ts`), flat map projection/zoom helpers and
  Natural Earth 1:50m country picking (`lib/worldMap.ts`,
  `lib/countryGeometry.ts`) and country brief helpers (`lib/countryBrief.ts`).
- Snapshot script tests: `python -m unittest discover -s scripts/tests` → 29
  tests (parsers, GDELT retry rules, local news feed rules, validation,
  content-change detection, failure retention); the same command runs in CI
  and in the snapshot job.
- `npm run dev` was started and served HTTP 200 on `127.0.0.1:5173`.
- Headless Edge checks at 1440×900 (software 2D fallback; no GPU):
  - Offline gateway: gateway-offline callout, empty charts, alert/replay panels
    visible, zero horizontal/vertical page overflow, WASM analytics READY.
  - Command palette: opens with 16 actions; filtering `sql` leaves the DuckDB
    command; closes with Esc.
  - SQL console: initialises DuckDB-Wasm EH bundle in ~0.1 s, runs the default
    query; with populated fixture data it loads 72 series rows / 16 geo rows /
    4 flows / 2 outages / 2 BGP events / 1 anomaly and returns 3 grouped rows
    with headers.
  - Help overlay shows 13 shortcuts; synthetic overlay is refused on 2D fallback
    with `SYNTHETIC GPU BENCHMARK REQUIRES WEBGPU`.
  - No runtime exceptions or console errors were recorded.
- Not verified here: real WebGPU rendering/FPS and the 100k synthetic benchmark
  (headless run used `--disable-gpu`), real WebTransport relay (client fallback
  path only), and real live Cloudflare data (requires a Radar token and the
  Rust/Zig pipeline).

## Browser support

- Verified: headless Edge 159 on Windows only (see root README /
  `docs/compatibility.md`). Other Chromium-based browsers are expected to
  behave the same; Firefox/Safari are **not yet verified**.
- WebGPU is required for the primary globe and the synthetic benchmark; when
  it is unavailable the terminal uses a Canvas2D globe fallback (coastline
  geometry only — no geo/flow/outage overlays or globe country picking) and
  labels the backend `2D FALLBACK`. The terminal panels, lists and SQL
  console remain usable.
- WebTransport is attempted only when configured over HTTPS and supported by
  the browser; otherwise the WebSocket fallback is used and reported.

## GitHub Pages demo

`.github/workflows/pages.yml` builds this app with
`VITE_BASE_PATH=/nexus-threat-radar/` and deploys `web/dist` to
<https://hass-nation.github.io/nexus-threat-radar/>. Pages is static-only:
there is no gateway, NATS or ClickHouse there (and no Cloudflare token
may ever be baked into a `VITE_*` variable), so the Pages build sets
`VITE_LIVE_PUBLIC=1`: the browser fetches live public APIs directly —
IODA `/v2/outages/events` (24h country outage events → geo shares +
outage list), IODA `/v2/signals/raw` BGP visibility for US/DE/JP
(charts), and RIPE RIS Live `wss://ris-live.ripe.net/v1/ws/` UPDATE
announcements from RRC21 (BGP events, accumulated in-page) — labelled
LIVE PUBLIC FEED with per-source provenance; the gateway stream client
is disabled and replay reports no stored history. The market layer adds
browser fetches of IMF PortWatch, Frankfurter, CoinGecko and USGS plus the
committed static snapshot `data/market-snapshot.json`; see
`docs/data-provenance.md` §2.3 for the contract and freshness rules. DuckDB-Wasm falls
back to its single-threaded MVP bundle where `SharedArrayBuffer`
(COOP/COEP) is unavailable, as on Pages. Cloudflare Radar data still
requires hosting the Zig gateway separately (with a Radar token)
behind TLS + access control and rebuilding with absolute
`VITE_GATEWAY_BASE` / `VITE_GATEWAY_WS` values. Locally,
`VITE_STATIC_DEMO=1` instead serves the frozen fixture snapshot at
`data/demo-overview.json` (captured by the CI integration job,
artifact `demo-overview`), bannered SYNTHETIC DEMO.
