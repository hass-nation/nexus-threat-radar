# NEXUS web terminal

SolidJS + Vite + TypeScript operations terminal for NEXUS. It renders an
experimental dark operations console over a flat world map (Natural Earth 1:50m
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
npm test               # Vitest unit tests (34 files, 388 tests)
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
- **Left column**: configurable defensive alert rules with four built-in
  presets plus user-saved presets (persisted to `localStorage`), the watchlist
  (starred countries, NEW counts since the last visit, persisted locally) and
  the temporal replay engine.
- **Center**: flat world map (default; Natural Earth 1:50m polygons with
  country borders and labels, countries shaded by live share, rings at
  reported outage locations, cyan PortWatch chokepoint markers sized by daily
  tanker transits with a CHOKEPOINTS layer toggle, USGS M≥4.5 earthquake
  markers with a QUAKES layer toggle, class-coloured AIS vessel glyphs for all
  vessel types (Digitraffic, Finnish waterways / Baltic Sea only) with a
  VESSELS layer toggle, GDACS disaster alert diamonds (red / orange / green)
  and NASA EONET natural event dots with a HAZARDS layer toggle, hover
  details, click to select, wheel or button zoom, drag to pan, two-pointer
  pinch zoom, and arrow-key pan, + / − zoom and 0 reset when the map has
  focus) with a MAP / TILT / GLOBE / FLIGHTS switch:
  TILT draws the same Natural Earth polygons, graticule, labels, layers and
  hit-testing in a pitched perspective (north recedes, south comes forward)
  with the same pan, zoom and layer controls, GLOBE shows the WebGPU
  Earth / Canvas2D fallback (1:50m coastlines and borders; both globe backends
  pick any country on click with the same 1:50m polygons as the flat map, and
  the flat and tilted maps carry the chokepoint, earthquake, vessel and
  hazard layers and toggles; the globe has drag orbit, wheel zoom, arrow-key orbit, + / −
  zoom, 0 reset and restores/captures the shared camera on both renderers),
  and FLIGHTS is a separate canvas board on a Mollweide projection (elliptical
  world, dark flight-board palette) that draws every aircraft in the OpenSky
  Network global snapshot as a heading-aligned glyph coloured by altitude
  band, with hover and click details, search by callsign / hex / country /
  squawk, ALL / AIRBORNE / GROUND filters, pan, zoom and pinch, and a RETRY
  state when the snapshot is not published yet; the snapshot loads only while
  the board is shown. A Now
  strip of raw current counts (outages, BGP events, series, USGS M≥4.5
  quakes, chokepoints, AIS vessels, GDACS disasters, EONET natural events,
  SWPC Kp index, world news, local news, watched-country NEW — counts only, no
  score), a five-cell market
  ticker (Brent, WTI, US 10Y, US 2Y, BTC), buffer metric strip, and three
  dense SVG trend charts (DShield daily attack records, DShield unique
  sources, RIPEstat BGP activity for AS13335; legacy Cloudflare keys still
  supported).
- **Right column**: tabbed intelligence — DDoS/geography, outages, BGP events,
  country profiles (a SITUATION merged timeline for the selected country, local headlines, Open-Meteo current weather and air
  quality at the country label point, nearby USGS earthquakes and PortWatch
  chokepoints within a straight-line radius of the country label point, a
  PRINT / PDF dossier, COPY BRIEF / DOWNLOAD JSON export, and a compare
  selector that shows a second country side by side),
  timeline (GLOBAL EVENT TIMELINE merging every loaded feed, newest first,
  with source filter chips and SHOW MORE paging; both the SITUATION list and
  the timeline have an opt-in SIMILAR action on text rows that ranks related
  titles and events locally in a Web Worker — text similarity only, not a
  risk score),
  provenance/freshness, news headlines (map-linked local news first, then
  world headlines with a text search and a source filter; clicking a country
  on the flat map or the 3D globe while on the NEWS tab keeps the tab open and
  shows that country's local headlines, and world headlines with a known
  country carry a MAP button), maritime chokepoints and USGS earthquakes,
  vessels (live Digitraffic AIS vessels of every ship type in Finnish
  waterway coverage: vessel count, underway / slow split, position update
  time, class filter chips ALL / TANKER / CARGO / PASSENGER / TUG / SERVICE /
  FISHING / PLEASURE / OTHER and a speed-sorted list; selecting a row
  highlights the vessel on the flat or tilted map), hazards (GDACS red /
  orange / green disaster alerts and NASA EONET open natural events with
  links and source times), space (NOAA SWPC Kp index with 3-hour bar history
  and geomagnetic scale, Dst, solar wind speed and magnetic field, F10.7 flux
  and SWPC alert messages), markets (snapshot quotes, crypto, FX, source
  status, 7-day and 30-day sparklines from the daily history file, "not
  investment advice"), cyber (key `C`: CISA Known Exploited Vulnerabilities
  from CISA's GitHub mirror with a 7-day / 30-day / ransomware summary, text
  filter, ransomware-only toggle and FIRST EPSS scores from the daily
  `epss-kev.json` snapshot; the 50 newest GitHub-reviewed advisories with
  severity, CVSS and packages; Tor relays by country from Onionoo with exits
  and bandwidth). Market tabs poll every 65 s; hazards poll every 5 min,
  cyber feeds every 15 min and space weather every 2 min; country weather is cached for 10 min. All
  keep the last good data on failure.
- **Multi-API terminal**: a dedicated screen (`?screen=terminal`; the legacy
  `?tab=terminal` opens the same screen) reached from key `Y`, the TopBar
  `TERMINAL` button or the command palette. It replaces the dashboard; BACK,
  `Esc` or browser Back return to the dashboard at the same view and scroll
  position. Opening it adds one history entry, so browser Back/Forward move
  between the dashboard and the terminal. It runs one lazy desk that loads
  only while the screen is open and stops polling when the screen is left. It
  combines 24 key-free public API providers (19 background source rows plus 5
  on-demand lookup providers: Shodan InternetDB, RIPEstat, MITRE CVE Services,
  CISA KEV and FIRST EPSS)
  in 10 panels: crypto tape (Binance USDT quotes, CoinPaprika, Alternative.me
  Fear & Greed, Coinbase/Kraken BTC-USD venue basis), prediction markets
  (Polymarket implied probabilities, not forecasts), rates/debt/metals
  (FiscalData debt and average interest rates, Gold API XAU/XAG USD spot,
  snapshot quotes), cyber threats (NVD critical CVEs from the last 48 h), US
  emergency watch (NWS Extreme alerts, OpenFEMA declarations; US only),
  onchain & DeFi (mempool.space fees, DefiLlama chain TVL), space & orbit
  (Where-The-ISS, Launch Library 2, Spaceflight News), tech & culture (Hacker
  News front page, Wikimedia pageviews), UK grid & carbon (National Grid ESO
  carbon intensity, generation mix and 24 h range; UK only), and a QUERY DESK.
  The command bar accepts `HELP`/`?`, `CLEAR`/`CLS`, `REFRESH`/`RELOAD`, CVE IDs
  (MITRE CVE Services, plus CISA KEV status and FIRST EPSS score from the
  existing NEXUS context feeds), IPv4/IPv6 addresses (Shodan InternetDB +
  RIPEstat) and tickers (`$SYMBOL`, uppercase known symbols or `*USDT` via
  Binance USDT pairs or Gold API); other text searches the rows already loaded
  in the browser. Binance ticker lookups add a 24-hour hourly-close sparkline
  (25 closes covering 24 hourly intervals, including the current hour) from
  Binance klines; if that request fails the quote stays and a line unavailable
  note is shown. CVE lookups show `UNAVAILABLE` for a failed KEV
  or EPSS feed and never claim "not listed" without data. Every CYBER row has
  a LOOK UP button. On the terminal screen the current lookup query is
  mirrored in the URL as `lookup=<query>` (`q` stays the dashboard news
  search), so a deep link runs the lookup on open.
  Saved lookups (max 12) and command history (max 20) stay in this browser
  only; ArrowUp/ArrowDown recall history and the input offers local
  suggestions from a datalist. A panel index lists all 10 panels with health
  dots and an ISSUES strip retries and jumps to a failed source; each panel
  header has a refresh button, and the window clock switches between UTC and
  local time (display only).
  Binance quotes and volumes are labelled USDT, not USD; Coinbase, Kraken and
  Gold API quotes are USD; a venue basis therefore includes the USDT/USD
  difference. Each source shows LIVE / STALE / LAST GOOD / UNAVAILABLE with a
  freshness badge and RETRY button; a failed refresh keeps the last good rows
  (`LAST GOOD · T-…` with the reason inline), malformed non-empty payloads are
  treated as failures, and a single failed venue or metal shows `PARTIAL` and
  is excluded from the header feed count. Successful rows are cached in this
  browser (`nexus.terminal.cache.v1`, max 24 h) and restored after a reload as
  `LAST GOOD · T-…` until a fresh fetch succeeds. The first requests of a
  visit are spread 120 ms apart, the 5-second check pauses while the tab is
  hidden and refreshes due sources when the tab is visible again, and HTTP
  429/5xx failures back off (60 s doubling to 15 min with jitter; provider
  `Retry-After` honored up to 30 min). Dashboard feeds and timers stop while
  the terminal screen is open; the terminal requests only the snapshot and
  CoinGecko market rows it reads, not the dashboard's PortWatch, AIS,
  Frankfurter or USGS feeds. Values are shown as published and
  are informational only — not investment
  advice. See `docs/data-provenance.md` §2.5 for per-source semantics.
- **Shareable view state**: the URL mirrors the whole view — selected country,
  open tab, screen (dashboard or `?screen=terminal`), map, tilt, globe or
  flights mode, chokepoints/quakes/vessels/
  hazards layer state, flat map box, globe camera, compare country, alert
  rules, news text and source filter (`?country=DE&tab=news&view=globe&...`,
  `view=tilt` for the tilted map, `view=flights` for the flights board,
  `vessels=0` to hide the AIS vessel layer, `hazards=0` to hide the GDACS /
  EONET markers; legacy `tankers=0` and `tab=tankers` still parse and are
  rewritten to `vessels`). Defaults are omitted, so a plain
  view has a clean URL; the command palette has “Copy link to this view”.
  URLs are validated on load and invalid values are ignored. The command
  palette (Ctrl/⌘ + K) also searches all Natural Earth countries, snapshot
  headlines, chokepoints, earthquakes, loaded vessels, GDACS alerts and NASA
  EONET events when a query is typed.
- **Bottom strip**: binary stream diagnostics, WASM/DuckDB/renderer engine
  status, keyboard hints.
- **Overlays**: command palette, shortcut/data-notes help, DuckDB-Wasm SQL
  console, toast notifications. The multi-API terminal is a separate screen
  (`Y`), not an overlay.
- **Motion & background**: GSAP staggers the frame into view on load and
  animates overlays and tab panes; Lenis smooths wheel scrolling in the
  dashboard columns and on the responsive page; Vanta.js draws a subtle NET
  layer behind the terminal. All three are skipped for reduced-motion users.
- **Watchlist, presets & offline**: the watchlist, last-visit time and saved
  alert presets live in `localStorage`. In production builds a service worker
  caches the app shell and the last good `/data/` files (snapshot, history,
  centroids), so an offline reload shows the last view with cached snapshot
  data and honest source labels (`LIVE SOURCES UNREACHABLE` in live public
  mode); cross-origin live feeds are never cached.

Keyboard shortcuts are ignored while typing in inputs, textareas, selects or
contenteditable fields:

| Key | Action |
| --- | --- |
| `Ctrl/⌘ + K`, `:` | Command palette |
| `G` | Focus globe viewport (arrows orbit, + / − zoom, 0 reset) |
| Arrows / + / − / 0 | Pan, zoom or reset the focused flat or tilted map (same keys orbit the focused globe) |
| `1` / `2` / `3` | Open DDoS-geo / outages / BGP intelligence tab |
| `4` | Open DuckDB-Wasm SQL console |
| `5` / `6` / `7` | Open news / maritime / markets intelligence tab |
| `8` | Open live AIS vessels of all classes intelligence tab |
| `H` / `K` | Open hazards (GDACS, NASA EONET) / space weather (NOAA SWPC) intelligence tab |
| `T` | Open the global event timeline (all loaded feeds merged, newest first) |
| `Y` | Open the multi-API terminal screen (BACK, `Esc` or browser Back returns to the dashboard) |
| `9` | Open the flights board (OpenSky snapshot on a Mollweide map) |
| `R` | Load or exit 24 h historical replay |
| `[` / `]` | Step replay backward / forward |
| `Space` | Play / pause replay while active |
| `F` | Toggle fullscreen operations mode |
| `B` | Toggle synthetic GPU benchmark overlay (WebGPU only) |
| `?` | Help and data notes |
| `Esc` | Close overlay or leave the terminal screen, then clear country selection |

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
7. `lib/marketLive.ts` fetches IMF PortWatch chokepoint transits, Digitraffic
   AIS vessel positions of every ship type (locations joined with vessel
   metadata by MMSI; class, type label, heading, navigational status, call
   sign and draught; unmetadataed locations kept as `MMSI <n>`; Finnish
   waterways / Baltic Sea coverage), Frankfurter
   (ECB) FX rates, CoinGecko crypto and USGS M≥4.5 earthquakes directly in the
   browser, and loads the static snapshot `data/market-snapshot.json` (Fed, ECB,
   U.S. EIA, BBC News, The Guardian, Al Jazeera, UN News, CNBC, GDELT and
   Google News country feeds (local headlines for the 174 countries in the
   Natural Earth label-point list, up to 3 per country; other countries show
   NO LOCAL NEWS)
   headlines, EIA oil, U.S. Treasury yields, Cboe VIX) written by
   `.github/workflows/market-snapshot.yml`. Each result carries its real source
   URL and freshness labels (`LIVE`, `STALE`, `AS OF <date>`, `ERROR`, `EMPTY`,
   `UNAVAILABLE`, `MISSING`); `lib/marketView.ts` holds the pure view helpers.
   Chokepoint marker coordinates come from the PortWatch `PortWatch_chokepoints_database`
   point layer and are only a map reference point, not vessel telemetry.
   Vessel rows keep the feed `dataUpdatedTime` (the live `properties.timestamp`
   is an age counter, not a clock time) and mark missing speed, course, heading
   or status as null, never zero.
8. `lib/environment.ts` fetches NASA EONET v3 open natural events (newest
   valid Point geometry per event; polygon-only events dropped), GDACS
   disaster alerts with their published alert level, NOAA SWPC space weather
   (Kp, Dst, solar wind speed and magnetic field, F10.7 flux, parsed alert
   messages) and Open-Meteo current weather + air quality at the country label
   point. Each result carries its real source URL and freshness label; partial
   sub-feed failures are reported as warnings and leave only the failed fields
   null. `App.tsx` keeps the last good rows on a failed refresh and shows a
   toast.
9. `lib/flights.ts` and `lib/flightMap.ts` load and validate the OpenSky Network
   flight snapshot from the orphan `flight-data` branch
   (`raw.githubusercontent.com`, CORS `*`, written every 20 minutes by
   `.github/workflows/flight-snapshot.yml`) and project it with a Mollweide
   equal-area projection; rows without a valid ICAO24 hex or position are
   dropped, and `-1` sentinels for unknown altitude, speed or track decode to
   null. The JSON also carries its observation time, source and notice.
10. `lib/history.ts` fetches `data/history.json`, one record per UTC day written
   by the snapshot job (raw counts and dated quotes only, max 30 days). The
   markets tab draws 7-day and 30-day sparklines from it; missing days are
   skipped and never filled.
11. `lib/watchlist.ts`, `lib/search.ts` and `lib/alerts.ts` hold the pure
    watchlist/last-visit, global search and alert-preset logic.
12. `lib/situation.ts` merges already-loaded rows into one newest-first list:
    USGS quakes, GDACS alerts, NASA EONET events, IODA outages, BGP events,
    snapshot news, Open-Meteo weather, NOAA SWPC space weather, PortWatch
    chokepoints and Digitraffic vessels. The COUNTRY tab builds the country
    situation (nearby quakes within 1000 km, GDACS/EONET in, naming or within
    1000 km of the country, outages touching it, local news and world
    headlines naming it, weather at the label point, chokepoints within
    2500 km and vessels within 1500 km; space weather and recent BGP rows as
    GLOBAL context). The TIMELINE tab builds the world timeline (world
    headlines, all alerts/events, chokepoints as daily rows, one AIS snapshot
    row, selected-country weather only). Rows without a usable time sort last;
    feeds with status error or missing add no rows and go to `issues`; caps
    that hide rows (quakes, chokepoints, vessels, BGP events, SWPC alerts,
    world-news mentions) are recorded in `limits` and shown as `CAPPED ·
    N OF M ...` above the list. No risk score or verdict is made.
    `components/SituationPanes.tsx` renders both views with source filter
    chips, relative time, per-row source label and an optional country jump.
13. `gpu/**` and `shaders/**` are owned by the WebGPU module; the shell only
    calls `createGlobeRenderer(canvas, { onStats, onError, onSelect })`,
    `update()`, `setSyntheticBenchmark()`, `runSyntheticBenchmark()`,
    `resetView()`, `focusCountry()`, optional
    `getCamera()/setCamera()/orbitBy()/zoomBy()` and `destroy()`.
14. Local headline similarity (`lib/similarity.ts`, `lib/similarityProtocol.ts`,
    `workers/similarity.worker.ts`, `lib/similarityClient.ts`,
    `lib/useLocalSimilarity.ts`) is opt-in and frontend-only. `SIMILAR` appears
    on eligible rows (news, quakes, GDACS, EONET, outages, BGP, SWPC; title at
    least 8 characters) in the COUNTRY SITUATION list and the TIMELINE. On
    first click a Web Worker loads Transformers.js 4.3.2 with
    `Xenova/all-MiniLM-L6-v2` (q8 ONNX, Apache-2.0; about 22 MB from
    huggingface.co) and ONNX Runtime Web WASM (MIT; about 27 MB) that is
    bundled with this site as hashed assets; the browser caches the model.
    The worker embeds up to 120 eligible titles (newest rows plus the seed)
    and shows up to 20 other rows at cosine similarity >= 0.50. Match rows
    keep their real source and time, show `MATCH 0.xx` (cosine text
    similarity, not a risk score), and the source list is unchanged. The
    panel shows loading progress, error and retry, CLEAR (cancels an in-flight
    load and stops the worker) and BACK TO LIST. Work stops with an error
    after 180 s, and the next attempt starts a new worker. Opening the panel
    scrolls it into view and moves keyboard focus to it; returning to the
    list moves focus back to the seed SIMILAR button, or to the list section
    when the seed row is no longer shown. Headline titles stay in the tab and
    are not sent to huggingface.co or any other host. The model is
    English-trained, so other languages are approximate. There is no backend.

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
  no remote fonts or assets. Inter and JetBrains Mono are bundled from
  `@fontsource-variable` (sans for the interface, mono for figures and SQL).
  Palette: sky-blue accent `#38bdf8`, emerald `#34d399` for healthy status,
  amber `#fbbf24`, red `#f87171` on slate `#0b0e14`. Shared chrome (panels,
  buttons, chips) is refined by the "Modern layer" near the end of the file;
  the local similarity rules follow it and use the same colour variables.
- CSS `@media` breakpoints: above 1180 px the centre column scrolls below the
  globe (the globe keeps a 280–520 px height) and the left column scrolls below
  its panels; the centre column is focusable (Tab) so keyboard users can scroll
  to the charts. ≤1320 px tightens the grid; ≤1180 px stacks the centre/right
  columns into a scrolling page; ≤860 px uses a single column with the globe
  first, the feeds and country dossier before alert rules, and the map zoom
  buttons above the legend; ≤760 px uses two chart columns; ≤560 px compacts
  controls. `prefers-reduced-motion` disables animations.

## Build output notes

DuckDB-Wasm emits two large engine bundles (`eh` preferred, `mvp` fallback,
~36–41 MB WASM each) plus workers; these are lazy-fetched only when the SQL
console is first opened, so the initial terminal loads without them. The SQL
console component and its DuckDB JS wrapper are also code-split: `SqlConsole`
is a separate ~209 kB chunk (~50 kB gzip) loaded on first open. The main
application bundle is ~1,701 kB (~542 kB gzip), including the Natural Earth
1:50m country polygons (flat, tilted and flights maps, globe borders and click
picking), GSAP and Lenis. Vanta.js (~13 kB) and three.js (~605 kB,
~152 kB gzip) are loaded with dynamic imports in separate chunks after first
paint, so they do not block the initial load. The stylesheet is ~129 kB
(~27 kB gzip). The similarity Web Worker is a separate lazy chunk of about
589 kB, loaded only when `SIMILAR` is first clicked. Vite emits the ONNX
Runtime Web wasm asset (~26.9 MB, ~6.8 MB gzip) and its JavaScript glue
(~53 kB) as hashed assets, served from this site; the worker loads them on the
first `SIMILAR` click (disclosed in the panel). Vite reports a chunk-size
warning for the main bundle, the three.js chunk and the asset sizes.

## Tests and verification performed

- `npm run build` passes (`tsc --noEmit` + Vite production build).
- `npm test` passes: 34 files, 388 tests — FlatBuffers `NXS1` decoding, schema
  version/short/identifier rejection, transport helpers, local alert rules,
  replay frames/provenance/cursors, formatting/BGP summaries, http(s)-only
  URL normalization, GPU math helpers (`src/gpu/__tests__/` — included in
  `vitest.config.ts` since the follow-up pass), gateway-client error
  summarisation, SQL read-only guard, fuzzy palette matching, market data
  fetchers/mappers, snapshot normalization and freshness, market view helpers,
  the committed market snapshot file, news filter helpers (`lib/newsFilter.ts`),
  URL state helpers (`lib/urlState.ts`), flat and tilted map projection/zoom helpers and
  Natural Earth 1:50m country picking (`lib/worldMap.ts`,
  `lib/countryGeometry.ts`), country brief helpers including nearby
  quakes/chokepoints and the printable HTML dossier (`lib/countryBrief.ts`),
  watchlist and last-visit helpers (`lib/watchlist.ts`), global search matchers
  (`lib/search.ts`), daily history trends (`lib/history.ts`), modal focus trap
  helpers (`lib/focusTrap.ts`), alert presets (`lib/alerts.ts`), Digitraffic
  AIS vessel mapping, environment feed mapping (`lib/environment.ts`), the
  merged country situation and global timeline (`lib/situation.ts`), local
  headline similarity helpers, ranking and formatting (`lib/similarity.ts`),
  similarity worker client request routing, errors, restart, timeout and
  dispose (`lib/similarityClient.ts`, `tests/similarityClient.test.ts`),
  OpenSky flight snapshot normalization/search/formatting
  (`lib/flights.ts`) and Mollweide map geometry (`lib/flightMap.ts`), cyber
  feeds (`lib/cyber.ts`), country correlation (`lib/correlation.ts`), country
  archive and macro helpers (`lib/countryArchive.ts`, `lib/countryMacro.ts`),
  intelligence graph and monitor (`lib/intelligenceGraph.ts`,
  `lib/intelligenceMonitor.ts`, `lib/monitorInputs.ts`), the multi-API terminal
  registry, URL builders, mappers, freshness, command parsing, lookups and
  search (`lib/terminal.ts`, `tests/terminal.test.ts`), the shared terminal
  controller, loader failure handling and on-demand lookup fetches
  (`lib/createTerminalDesk.ts`, `tests/terminalDesk.test.ts`), browser-local
  terminal storage for the row cache, saved lookups, command history and time
  mode (`lib/terminalStore.ts`, `tests/terminalStore.test.ts`) and map
  interaction (`lib/mapInteraction.ts`).
- Latest feature pass (2026-12-30, terminal polish, frontend only):
  `npx tsc --noEmit` passes; `npm test` passes with 35 files, 408 tests
  (`tests/terminal.test.ts`, `tests/terminalDesk.test.ts`,
  `tests/terminalStore.test.ts` and `tests/urlState.test.ts` pass with 87
  tests); the base-path `VITE_LIVE_PUBLIC=1` build passes. This pass adds:
  CISA KEV status and FIRST EPSS score on CVE lookups via the existing
  `lib/cyber.ts` feeds (10-minute browser cache only when both succeed; a
  failed feed shows `UNAVAILABLE`, never "not listed" or a zero score) and
  LOOK UP buttons on CYBER rows; a 25-point 1 h close sparkline (24 hourly
  intervals, including the current hour) from Binance klines on Binance
  ticker lookups (the quote stays if the kline request fails, with a
  line-unavailable note); dashboard feeds and timers stop while the terminal
  screen is open (the terminal market read requests only the snapshot and
  CoinGecko, not the dashboard's PortWatch, AIS, Frankfurter or USGS legs);
  last good rows restored from
  `nexus.terminal.cache.v1` (24 h max age) as `LAST GOOD · T-…`, excluded
  from the loaded feed count; 120 ms request stagger, hidden-tab pause and
  refresh on visibility; 429/5xx backoff (60 s doubling to 15 min, jitter,
  `Retry-After` up to 30 min); the lookup query mirrored in
  `?screen=terminal&lookup=…` (`q` remains the news search); browser-only
  saved lookups (max 12) and command history (max 20) with ArrowUp/ArrowDown
  and a suggestion datalist; a panel index with health dots and an ISSUES
  retry strip; per-panel refresh buttons; a UTC/local clock toggle
  (`nexus.terminal.time.v1`); screen-reader lookup announcements and a table
  caption. Provider count 22 → 24 (CISA KEV and FIRST EPSS added; 19
  background rows + 5 lookup providers). Headless Chromium checks of the
  rebuilt base-path preview: `?screen=terminal&lookup=CVE-2024-3094` ran the
  lookup and kept the URL; CVE-2024-3094 is not in the live 2026-12-29 KEV
  catalog, so the panel showed `NOT LISTED IN THE CISA KEV CATALOG` and `NOT
  IN THE KEV-CVE EPSS SNAPSHOT`; `CVE-2026-152654` showed `LISTED · ADDED 28
  DEC 2026 · DUE 31 DEC 2026`, vendor/product/name and `2.67% · 86.6TH
  PERCENTILE`; a `BTC` lookup drew a 25-point sparkline (`24H AGO · 1H CLOSE ·
  BINANCE KLINES · 25 POINTS`); CYBER LOOK UP opened `?…&lookup=CVE-<id>`;
  the panel index jumped to the QUERY panel; the CYBER refresh button made a
  new NVD request; the ISSUES NVD button retried and its badge changed from
  LAST GOOD to LIVE (issue removed); the clock toggled to `LOCAL`
  (Europe/London), persisted across reload and toggled back to UTC; saved
  lookup `BTC` and history persisted across reload; ArrowUp/ArrowDown
  recalled `BTC` and `CVE-2024-3094`; 0 dashboard-only requests
  (GDACS/EONET/GDELT/Tor) were made on the terminal screen, and after BACK to
  the dashboard EONET, GDACS and Onionoo were requested; when all 21 source
  badges were LIVE, an offline reload restored them as `LAST GOOD · T-…` (0
  LIVE, 0/19 feeds loaded, per-panel RETRY lines, 19 ISSUES buttons) and
  saved chip removal cleared storage; 390×844 had no horizontal overflow
  (390 px document width). Desktop, cache-restore, QUERY-desk and mobile
  screenshots were inspected; clean loads logged no console errors or failed
  requests. Hidden-tab pause, stagger and backoff were checked with fake-timer
  unit tests, not in the browser. A follow-up pass fixed the defects found in
  audit: the terminal-only load no longer fetches the dashboard market legs
  (`fetchTerminalMarketOverview` in `lib/marketLive.ts` requests only the
  snapshot file and CoinGecko, and `TerminalScreen` uses that subset until the
  dashboard market is loaded); gateway stream refetches and queued dashboard
  refreshes are skipped unless the dashboard is the active screen; 429/5xx
  jitter is clamped to the 60 s floor and 15 min ceiling; Binance klines now
  request 25 hourly closes so the `24H AGO … NOW` labels cover 24 hourly
  intervals; duplicated constants (`MAX_RETRY_AFTER_MS`,
  `COMMAND_HISTORY_MAX_CHARS`) were shared. Re-check on the rebuilt preview:
  0 ArcGIS/Digitraffic/Frankfurter/USGS requests on a terminal deep link
  (CoinGecko requested; the same-origin snapshot is read from
  `data/market-snapshot.json`), 21/21 badges LIVE, the klines URL had
  `limit=25` and the sparkline 25 points with aria-label "25 hourly points",
  and after BACK all four dashboard market legs were requested; 0 console
  errors. Firefox and Safari were not verified.
- Earlier pass (2026-12-29, terminal as a dedicated screen, frontend only): `npx tsc --noEmit` passes; `npm test` passes with 34 files, 388 tests
  (5 new URL-state tests); `npx vitest run tests/urlState.test.ts
  tests/terminal.test.ts tests/terminalDesk.test.ts` passes (67 tests); the
  `VITE_BASE_PATH=/nexus-threat-radar/ VITE_LIVE_PUBLIC=1 npm run build`
  passes. The multi-API terminal is no longer an overlay or a right-column tab:
  `?screen=terminal` renders a dedicated full-viewport screen that replaces the
  dashboard (the docked TERMINAL tab, overlay and focus trap are removed). The
  TopBar `TERMINAL` button, key `Y`, the command palette and the legacy
  `?tab=terminal` alias open it; the header BACK button, `Esc` and browser Back
  return to the dashboard with its tab, scroll offsets and selection kept, and
  focus returns to the TopBar button. Opening the terminal pushes one history
  entry (marked in `history.state`) so browser Back/Forward move between the
  two screens; deep links fall back to an ordinary screen switch. Feeds poll
  only while the screen is open, and the document title names the screen.
  Headless Chromium checks of the local base-path preview at 1440×900 and
  390×844: 34 of 35 checks passed on the first run. The one failure (the panel
  wall scroll height, measured before the feeds loaded) passed on a re-check
  after loading: the wall scrolls inside the screen on desktop and mobile, the
  footer stays in view, and the page itself does not scroll. Verified: `Y`
  opened the screen with `?country=DE&tab=news&screen=terminal`; the dashboard
  chrome was absent (0 `.topbar`, 0 `.workspace`, one `<main>`) and all 10
  panels rendered (4 columns desktop, 1 column mobile, no horizontal overflow
  at 390 px); the command input was focused; `1` and `Ctrl+K` were ignored on
  the terminal screen; a `BTC` lookup returned a Binance USDT quote; `Esc`
  returned to `?country=DE&tab=news` with the NEWS tab, `.col-center` (220 px)
  and `.tab-content` (90 px) scroll offsets and focus on the TopBar button;
  browser Back/Forward moved between the screens; the TopBar button, the
  palette entry (the "Dock terminal" entry is gone) and the on-screen BACK
  button worked; the deep link `?screen=terminal&tab=news` loaded without the
  dashboard, loaded 18/19 feeds and its BACK button left `?tab=news`; legacy
  `?tab=terminal` redirected to `?screen=terminal` and BACK returned to the
  default view; mobile loaded 14/19 feeds and BACK returned to `?tab=markets`.
  The desktop and mobile screenshots were inspected. No console errors, failed
  requests or HTTP ≥ 400 responses were logged in those runs (feed counts
  varied 14–18/19 with provider latency and rate limits). Firefox and Safari
  were not verified. A follow-up pass fixed the defects found in review: BACK
  and Esc ignore re-entry while a history pop is pending (a double click or
  key repeat can no longer call `history.back()` twice and leave the site; a
  600 ms fallback returns to the dashboard if no popstate arrives);
  `.term-screen` is in Lenis's native-scroll selector so wheel scrolling over
  the panel wall works at widths ≤ 1180 px where Lenis smooths the page;
  smooth scrolling is set up and torn down with the dashboard screen, so it is
  restored after a terminal visit; the TopBar terminal button has an
  `aria-label` for narrow screens where its text is hidden; panel headings are
  `<h2>` under the screen `<h1>`; the component file is renamed
  `TerminalScreen.tsx`; the screen name and the history-entry marker live in
  `lib/urlState.ts` (`screenFromSearch`, `isTerminalHistoryEntry`) with unit
  tests; and the redundant `.term-desk-screen` class was removed. Re-checks on
  the rebuilt preview after those fixes: at 1440×900, `.col-left` and
  `.tab-content` had the `.lenis` class before the visit and again after `Esc`;
  a double BACK click in one task and double `Esc` keydowns (one with
  `repeat`) stayed on the dashboard URL with `.topbar` present; `Y`, browser
  Back and Forward still worked; the terminal screen had one `h1`, ten `h2`
  panel headings and no `h3`; the TopBar button's accessible name was `Open
  the NEXUS multi-API terminal screen` (also on mobile, where its text span is
  hidden by CSS); at 1000×800, four wheel ticks over the terminal panel wall
  scrolled it (scrollTop 1279) and, after BACK, window Lenis was active again,
  wheel ticks over the dashboard scrolled the window (tested over the top bar,
  left column and now-strip; the globe viewport keeps its own wheel control),
  and a window scroll of 900 px was restored after a terminal visit; deep link
  and legacy alias checks passed; on mobile the screen filled 390×844 in one
  column and BACK returned to `?tab=markets`. The only console and network
  errors in these runs were Launch Library 2 HTTP 429 responses (the 1000 px
  run loaded 18/19 feeds). Firefox and Safari were not verified.
- Earlier pass (2026-12-29, multi-API terminal, frontend only; later
  superseded: the terminal is now a dedicated screen, see the entry above):
  `npx tsc --noEmit` passes; `npx vitest run tests/terminal.test.ts
  tests/terminalDesk.test.ts tests/urlState.test.ts` passes (62 tests);
  `npm test` passes with 34 files, 383 tests; the base-path `VITE_LIVE_PUBLIC=1`
  production build passes. This pass adds the shared lazy terminal desk, the
  docked TERMINAL tab and the full-screen overlay (`Y`, TopBar button, palette),
  10 panels covering 19 background source rows and 22 key-free public CORS API
  providers, the QUERY DESK command bar with CVE, IP and ticker lookups plus
  local text search, per-source freshness, last-good retention and retry, the
  dedicated `terminal.css` stylesheet, URL tab parsing (`tab=terminal`), help
  overlay and palette entries, and unit tests for the source registry, provider
  count, URL builders, formatters, mappers, freshness, CVE/IP/ticker parsing,
  lookups, search, the terminal controller, loader failure handling and lookup
  fetches. A follow-up pass hardened data truthfulness after an audit: malformed
  non-empty Binance, NVD, Polymarket, DefiLlama, FiscalData rates, FEMA, NWS,
  Hacker News and Spaceflight News payloads are rejected as failed refreshes
  so they cannot replace last-good rows; rows with missing or invalid
  Polymarket prices are dropped instead of becoming 0%; a failed Coinbase/Kraken
  or gold/silver leg shows `PARTIAL` with the leg named and is excluded from the
  header feed count; last-good badges now show `LAST GOOD · T-…` with the
  refresh error inline; failed sources wait at least 60 s before retrying even
  if their TTL is shorter; Binance ticker results label the browser fetch time
  as `FETCHED`; and the help text now matches the LAST GOOD/PARTIAL labels.
  Headless Chromium checks of the rebuilt local base-path preview
  (`/nexus-threat-radar/`): an earlier run loaded all 19 feeds (19/19) at
  1440×900 and 390×844, rendered all 10 panels (four columns on desktop, one on
  mobile), showed the venue-basis row, auto-focused the command input, opened
  the overlay with `Y`, closed it with Escape, kept the docked TERMINAL tab
  command bar on one row, and logged zero console errors, failed requests or
  HTTP status ≥ 400. Screenshots of the desktop overlay, docked right column,
  mobile overlay and mobile query result were inspected. After the
  truthfulness fixes, the same live check loaded 18/19 feeds because Launch
  Library 2 returned HTTP 429 (anonymous rate limit); SPACE & ORBIT showed
  `Launch Library unavailable: HTTP 429` with RETRY while ISS and Spaceflight
  News loaded, and the header showed `18/19 FEEDS`. On that build, a routed
  Coinbase 500 showed the PARTIAL badge and
  `PARTIAL: Coinbase unavailable: HTTP 500`, kept the Kraken and Binance rows,
  and reduced the header count to 17/19 (Launch Library still 429); a routed
  `{}` HTTP 200 for Binance after REFRESH kept all eight crypto rows and showed
  `LAST GOOD · T-11s`, `LAST GOOD: refresh failed: invalid Binance response`
  and RETRY. The mobile `BTC` lookup was re-checked on the post-fix build and
  still showed the Binance USDT quote. QUERY DESK lookups (`BTC`, `XAU`,
  `CVE-2024-3094`, `8.8.8.8`, local search for `bitcoin`, CLEAR) were exercised
  in an earlier headless check before the final USDT label, scroll and
  truthfulness fixes and were not all re-run afterwards. Firefox and Safari
  were not verified.
- Latest feature pass (2026-12-27, local headline similarity, frontend only):
  `npm test` passes with 32 files, 347 tests; `npx tsc --noEmit` passes;
  `VITE_LIVE_PUBLIC=1 npm run build` passes. A
  `VITE_BASE_PATH=/nexus-threat-radar/` build passes and points the worker,
  the ONNX runtime JavaScript glue and the wasm file at
  `/nexus-threat-radar/assets/...`. The branch was rebased onto the current
  main (CYBER tab, correlation pane, bundled fonts, restyled palette) before
  this check, and the similarity styles use the current colour variables.
  This pass adds the opt-in SIMILAR action
  to the COUNTRY SITUATION list and the TIMELINE, the Transformers.js Web
  Worker, ONNX Runtime Web WASM files served from this site, the lazy worker
  client with a 180 s timeout and worker restart, the `useLocalSimilarity`
  controller, loading progress, error/retry, CLEAR, BACK TO LIST, provenance
  labels, and unit tests for row eligibility, the pool cap, cosine safety,
  threshold/limit/ties, score formatting and worker client request routing,
  errors, restart, timeout and dispose. Headless Chromium checks of the local
  preview at 127.0.0.1:4173 (CDP, DOM text only): on a fresh profile at
  800×600, the first click loaded the model from huggingface.co and the
  runtime and worker from this site (net log showed no jsDelivr requests),
  returned 11 matches after about 25 s, scrolled the panel into view and
  moved keyboard focus to it; CLEAR returned focus to the seed SIMILAR
  button. With the model cached at 1440×900, a TIMELINE seed (`PCE Report
  Shows Core Inflation At 3 - Year High`) returned 4 matches (top scores
  0.92, 0.71, 0.55, 0.52) in about 11 s, match rows had no SIMILAR button,
  and BACK TO LIST restored focus to the seed button when the seed row was
  still visible (the fallback focus to the list section was not exercised
  live). Through a local proxy that blocked the first Hugging Face request on
  a fresh profile, the panel showed `LOCAL MODEL ERROR: Failed to fetch` with
  CLEAR, RETRY and BACK TO LIST; RETRY loaded the model and returned 10
  matches in about 31 s. On another fresh profile, CLEAR during the model
  download at 5% closed the panel, restored 60 rows and returned focus to a
  SIMILAR button; a second click then loaded the model and returned 10
  matches in about 31 s. After the rebase onto the current main, a
  fresh-profile check of the rebuilt preview at 1440×900 returned 17 matches
  for a BGP seed in about 39 s, with the seed outside the newest 120 titles
  (`SEARCHED 120 OF 163 TITLES (NEWEST ROWS + SEED)`), focus in the panel,
  the restyled `MATCH` chip (computed colour `rgb(125, 211, 252)`), and BACK
  TO LIST restored 60 rows and focus to the seed SIMILAR button; page
  resource entries showed only the local `assets/similarity.worker-*.js`.
  No feature console error was recorded in the pre-rebase or post-rebase
  checks (the pre-rebase runs also showed the existing headless WebGL
  warning). The UI was checked as DOM text and computed styles only; layout,
  mobile view and visual styling were not viewed in this pass.
- Visual review pass (2026-12-27, local headline similarity): the deployed
  GitHub Pages site was opened in Chromium and the SIMILAR panel was viewed at
  1440×900 and 390×844 in its loading, match, error and post-CLEAR focus
  states (the error state used a browser route that blocks huggingface.co).
  That review found clipped meta, disclosure and footer text (`white-space:
  nowrap` came from `.pane-source`), a panel title and CLEAR button that
  wrapped onto two lines, and a phone header that moved above the viewport
  when the short loading panel grew into the match list. It also found 32 px
  SIMILAR buttons and 9 px MATCH chips on touch screens. Fixes: the header is
  one row (`LOCAL SIMILARITY` + CLEAR), the seed is boxed and the model name
  moved to a wrapping meta block; prose uses sentences and wraps; the panel
  aligns to the top of its scroll area on open and after each phase change,
  with a post-layout check; the loading bar and meta layout were restyled;
  MATCH chips are 10–10.5 px; and SIMILAR buttons are 40 px on coarse
  pointers. The rebuilt base-path preview was re-checked at 1440×900,
  390×844 and 360×740 with fresh browser profiles: loading progress was
  visible on the first load; a news seed returned 3 matches (0.95, 0.68,
  0.66) with no horizontal overflow; the panel header stayed visible on open;
  keyboard and mouse CLEAR returned focus to the seed SIMILAR button when the
  row was still in the refreshed list (focus ring visible after keyboard use;
  otherwise the pane itself takes focus); the blocked-download state showed
  `LOCAL MODEL ERROR: Failed to fetch` with RETRY and BACK TO LIST; and the
  feature logged no console errors. `npx tsc --noEmit`, `npx vitest run`
  (32 files, 347 tests) and the `VITE_BASE_PATH` build passed.
- Feature pass (2026-12-23, country situation view and global timeline):
  `npm test` passes with 22 files, 267 tests; `VITE_LIVE_PUBLIC=1 npm run
  build` passes. This pass adds `lib/situation.ts`, `components/SituationPanes.tsx`,
  the SITUATION merged timeline in the COUNTRY tab, the TIMELINE tab (global
  event timeline, 12th tab, hotkey `T`, palette action, URL `tab=timeline`),
  source filter chips with counts, SHOW MORE paging, per-row source labels,
  GLOBAL context tags and country jump buttons, disclosed source caps
  (`CAPPED · N OF M ...`), missing/error feed reporting, and unit tests for
  the merge, country matching, ordering, caps, missing feeds and filters.
  A headless Chromium check of the local preview at 127.0.0.1:4173 rendered
  all 12 right tabs; `?tab=timeline` showed a 538-event global timeline
  (12 USGS quakes, 76 GDACS alerts, 300 EONET events, 15 IODA outages, 90 news
  headlines, 16 SWPC space rows, 28 chokepoints, 1 AIS snapshot of 881
  vessels; BGP was 0 at dump time; 60 rows shown first with SHOW MORE).
  `?tab=country&country=DE` showed the SITUATION block with 31 merged events
  (2 nearby GDACS alerts, 6 BGP global-context rows, 3 local headlines,
  1 Open-Meteo weather row, 6 SWPC rows, 5 PortWatch chokepoints, 8 Digitraffic
  vessels) and no feed-error line. The DOM was checked only; docked panel
  layout, phone layout and click interactions were not viewed in this pass.
- Previous feature pass (2026-12-23, all-vessel AIS and environment feeds):
  `npm test` passes with 21 files, 250 tests; `VITE_LIVE_PUBLIC=1 npm run
  build` passes; Python tests pass (43 tests, 1 skipped). This pass adds all
  AIS vessel classes with class-colour map glyphs and class filter chips
  (the TANKERS tab and `tankers=0` parameter are renamed VESSELS / `vessels=0`,
  with the old names kept as parse aliases), the GDACS / NASA EONET HAZARDS tab
  and map layer (`hazards=0` to hide), the NOAA SWPC SPACE tab, Open-Meteo
  country weather and air quality in the COUNTRY tab, three new Now strip
  cells, hotkeys `H` and `K`, palette and search entries, keep-last-good
  refresh with toasts, and unit tests for the new parsers and fetchers.
  A headless Chromium check of the local preview at 127.0.0.1:4173 rendered
  all 11 right tabs, the 12 Now strip cells and live Digitraffic vessel rows
  (example MMSI 273429690); SPACE showed live values (Kp 3.33, Dst -4 nT,
  solar wind 403 km/s, Bt / Bz 13 / -2 nT, F10.7 87 sfu), HAZARDS showed 76
  GDACS alerts (14 red, 62 orange) and the COUNTRY tab showed live Open-Meteo
  weather for DE. Docked panel layout, phone layout and marker clicks were
  not re-viewed in this pass.
- Previous feature pass (2026-12-23): live AIS tanker layer + TANKERS tab and the
  FLIGHTS board (Mollweide map, OpenSky snapshot via GitHub Actions). `npm test`
  passed with 20 files, 234 tests; `npm run build` passed; Python tests passed
  (43 tests, 1 skipped); `python -m unittest discover -s scripts/tests` runs the
  flight snapshot script tests in CI and in the flight-snapshot workflow.
  Headless Chromium checks of the local production preview at 1440×900 and
  390×844: the live Digitraffic feed returned 106 tanker markers with a working
  TANKERS toggle (`tankers=0`), TANKERS tab and row selection; the FLIGHTS board
  was exercised with a routed test snapshot (search, filters, zoom, details
  card, URL restore, phone layout), then verified on the live GitHub Pages site
  with the real OpenSky snapshot (7,334 aircraft, LIVE chip, search and details
  card) and live Digitraffic data (106 tanker markers and rows, selection
  highlight).
- Latest feature pass (2026-12-22): `npm test` passed with 19 files, 204
  tests; `npm run build` passed with `SqlConsole` as a separate chunk; Python
  snapshot tests passed (33 tests, 1 skipped). The new UI (watchlist, Now
  strip, quake markers, palette search, compare, printable dossier, PWA) was
  not viewed in a browser in this pass; see “Not verified here”.
- Snapshot script tests: `python -m unittest discover -s scripts/tests` → 33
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
  - Help overlay shows 15 shortcuts; synthetic overlay is refused on 2D fallback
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
  and border geometry and country picking, but no geo/flow/outage/earthquake
  overlays; the flat map has every layer) and labels the backend `2D
  FALLBACK`. The terminal panels, lists and SQL console remain usable.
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
browser fetches of IMF PortWatch, Digitraffic AIS vessel positions (all
classes), Frankfurter, CoinGecko, USGS, GDACS, NASA EONET, NOAA SWPC and
Open-Meteo plus the committed static snapshot
`data/market-snapshot.json` and the daily `data/history.json`; the FLIGHTS
board reads the OpenSky Network snapshot from the orphan `flight-data`
branch. See `docs/data-provenance.md` §2.3 for the contract and freshness
rules. Production builds register `sw.js` (same-origin scope:
app shell and `/data/` only) for the last view offline. DuckDB-Wasm falls
back to its single-threaded MVP bundle where `SharedArrayBuffer`
(COOP/COEP) is unavailable, as on Pages. Cloudflare Radar data still
requires hosting the Zig gateway separately (with a Radar token)
behind TLS + access control and rebuilding with absolute
`VITE_GATEWAY_BASE` / `VITE_GATEWAY_WS` values. Locally,
`VITE_STATIC_DEMO=1` instead serves the frozen fixture snapshot at
`data/demo-overview.json` (captured by the CI integration job,
artifact `demo-overview`), bannered SYNTHETIC DEMO.
