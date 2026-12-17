# NEXUS data provenance and truthfulness

This document records exactly where NEXUS data comes from, how it is
normalized, what it means, and what it must never be used to claim.

## 1. Source and authorization

- **Source**: the documented Cloudflare Radar API v4,
  base `https://api.cloudflare.com/client/v4/radar`
  ([Radar API docs](https://developers.cloudflare.com/api/resources/radar/),
  [Radar overview](https://developers.cloudflare.com/radar/)).
- **Authorization**: `CLOUDFLARE_API_TOKEN` is required for every fetch. Create
  a Cloudflare API custom token with **Account > Radar > Read**. The token is
  read only from the process environment and is never committed, logged or
  sent to the browser.
- **No token**: `nexus-ingest` validates the token first and exits with code 2
  and a message stating that no synthetic telemetry will be published. The
  gateway returns an empty overview and the UI displays
  **NO FEED — CLOUDFLARE RADAR TOKEN REQUIRED**.
- **No unofficial sources**: NEXUS does not scrape Cloudflare pages, use
  undocumented endpoints, or substitute synthetic data when a fetch fails.

In the build environment for this release the token was **not available**.
Live API access was therefore not observed. Adapter tests use inline synthetic
payloads shaped from the official API documentation; those fixtures are labeled
as tests and never enter the live pipeline. See
[`benchmarks.md`](benchmarks.md) §6 and the root README verification table.

## 2. Documented feeds

| Cloudflare Radar endpoint | Envelope kind | ClickHouse snapshot kind / scope | Normalized model and semantics |
| --- | --- | --- | --- |
| `/radar/attacks/layer3/timeseries?dateRange=1d&aggInterval=1h&metric=BYTES&name=attack_l3&format=json` | `AttackL3` | `series` / `attacks.layer3.bytes.global` | `SeriesSnapshot` with hourly aggregate points in bytes. Label: L3 attack traffic. |
| `/radar/attacks/layer7/timeseries?...&name=attack_l7...` (requests) | `AttackL7` | `series` / `attacks.layer7.requests.global` | `SeriesSnapshot`, hourly aggregate mitigated L7 requests. |
| `/radar/bgp/timeseries?...` | `BgpUpdates` | `series` / `bgp.updates.global` | `SeriesSnapshot`, hourly BGP update counts. |
| `/radar/attacks/layer3/top/locations/origin`, `/target` and `/radar/attacks/layer7/top/locations/origin`, `/target` | `Geo` | `geo` / `global` | Array of `GeoDensity` rows: country code/name, layer (`L3`/`L7`), direction (`origin`/`target`), `value` as a percentage share, unit `%`, Natural Earth label point `lat`/`lon`, and H3 cells `h3_r2`, `h3_r3`, `h3_r4` derived from that point. |
| `/radar/attacks/layer7/top/attacks?limit=12&dateRange=1d` | `Flows` | `flows` / `global` | Array of `Flow` rows: documented top origin→target country pairs, layer `L7`, `value` as a percentage of total layer 7 attacks, billing-country normalization. Endpoints use Natural Earth label coordinates. |
| `/radar/annotations/outages?limit=50&offset=0&dateRange=7d` | `Outages` | `outages` / `global` | Array of normalized `Outage` annotations from `result.annotations`: id, event type, scope, description, locations, ASNs, start/end dates, cause/type, data source, optional linked URL. Missing fields stay absent/`null`; not invented. |
| `/radar/bgp/hijacks/events` and `/radar/bgp/leaks/events` | `BgpEvents` | `bgp_events` / `global` | Array of source-reported event objects preserved **verbatim** with an added `event_category` field (`hijack` or `leak`). Fields are not renamed or synthesized. |

Status envelopes (`kind = status`) are diagnostic only and are not stored in
ClickHouse snapshots. A failed feed does not clear or fabricate another feed.

### Exact parser rules

- Timeseries points come from the first result series object with timestamp and
  value arrays (Cloudflare may name it by metric or `serie_0`). Invalid or
  non-finite points are skipped, never interpolated.
- `SeriesSnapshot` carries `series_key`, `kind`, `label`, `layer`, `unit`,
  `agg_interval`, `normalization`, `points`, `observed_at`, `fetched_at`,
  `last_updated`, `source`, `source_url`, `confidence`, optional date range and
  the aggregate notice. Field shapes are frozen in
  [`architecture.md`](architecture.md) §4.
- Whole-number/string numeric values accepted by the documented Cloudflare
  JSON format are converted to finite `f64`; malformed rows are skipped with a
  warning.
- `GeoDensity` rows whose country has no Natural Earth label point (for
  example Singapore in the test fixture) or whose point cannot be indexed by
  H3 are skipped. Coordinates are never interpolated or synthesized.

## 3. What the values mean — and what they do not mean

- **Aggregate telemetry, not an attack map.** Cloudflare Radar values are
  network-wide aggregates. NEXUS never claims that an individual attack was
  observed at a location or time.
- **Country coordinates are representative label points**, not attack
  locations. `data/country_centroids.json` is generated from Natural Earth
  1:110m Admin 0 `LABEL_X`/`LABEL_Y` values (public domain) by
  `scripts/generate-country-centroids.mjs`. It contains 174 countries.
  Antarctica is omitted; territories without a usable ISO code/label are
  omitted rather than guessed.
- **H3 cells are an aggregate display index.** `h3_r2`, `h3_r3` and `h3_r4`
  are the H3 cells containing the country's representative label point,
  computed with `h3o` (Rust) / `h3-js` (browser overlay). They are hierarchical
  bins for a country-level value, not evidence of activity inside the cell.
- **L7 flows are country-pair shares.** They are the documented top attack
  pairs expressed as percentages, not packet traces, connections or
  attribution.
- **Outage annotations and BGP events are source-reported.** NEXUS preserves
  Cloudflare's event data; adding `event_category` to BGP events does not
  change the report.
- **Anomalies are NEXUS-derived judgements.** When at least 8 trailing baseline
  points exist and baseline MAD is strictly positive, `nexus-processor`
  computes `modified_z = 0.6745 × (latest − median) / MAD` and labels severity
  `watch` (|z| ≥ threshold), `elevated` (≥ 4.5) or `critical` (≥ 6.0). These
  are statistical signals on aggregate series, not Cloudflare attack reports.
  Anomaly envelopes use `source = nexus_processor` (not `cloudflare_radar`)
  while retaining the originating series URL for traceability. When MAD is
  zero, no anomaly is emitted.

## 4. Provenance chain in storage and API

Every telemetry envelope carries: `schema_version`, deterministic `event_id`,
`kind`, `observed_at_ms`, `fetched_at_ms`, `source`, `source_url`,
`last_updated_ms`, `confidence`, `series_key`, `label`, `unit`, `payload_json`
and optional numeric `points`.

- **`event_id`** = SHA-256 over `kind`, scope/series key, `fetched_at_ms` and
  payload JSON. A new poll refreshes freshness (new id); a JetStream redelivery
  or duplicate of the same poll has the same id and is suppressed by the
  processor's bounded LRU and by `ReplacingMergeTree(ingested_at)` at merge
  time.
- **`source`**: `cloudflare_radar` for data fetched from Radar;
  `nexus_processor` for derived anomaly envelopes; `synthetic_test_fixture`
  only for the test utility in a separate test database.
- **`fetched_at` vs `observed_at`**: fetched time is when NEXUS polled
  Cloudflare; observed/start-end values describe the Radar data window. The
  gateway computes `age_ms = now − fetched_at` and marks data `stale` after
  `NEXUS_GATEWAY_STALE_AFTER_MS` (default 1 hour). A feed with no rows is
  `empty`; ClickHouse/parse failures produce `data_state: "unavailable"` with
  HTTP 200 so the UI can show a truthful error state.
- **Gateway provenance array**: each non-anomaly snapshot kind contributes one
  provenance entry with source, source URL, fetched/observed timestamps,
  confidence, age and stale flag. Anomaly provenance reports the derived
  envelope's `nexus_processor` source. The `/api/v1/overview` response also
  includes `notice`:
  **“Aggregate Cloudflare Radar telemetry. Not individually observed attacks.”**
- **Raw history**: `/api/v1/replay` returns stored snapshots; `/api/v1/export/series.arrow`
  exports ClickHouse `ArrowStream` rows for allowlisted series keys.
- **Browser display**: `web/src/lib/format.ts` drops rows missing required
  identity/coordinates instead of inventing them; charts and panels render
  explicit NO FEED/empty states when arrays are empty. WebSocket frames are
  decoded as `NXS1` FlatBuffers; unsupported schema versions are logged and
  dropped, not guessed.

## 5. Failure behavior and anti-fabrication guarantees

- Missing token → `nexus-ingest` exits 2; nothing is published.
- Feed fetch/parse failure → no attack data is synthesized; a diagnostic
  status is logged/published for diagnostics only and is not stored as a
  snapshot.
- Invalid envelope / unsupported schema → processor logs a warning and ignores
  the message; it does not guess fields.
- ClickHouse unavailable → gateway returns `data_state: "unavailable"` (or 503
  for endpoints whose contract requires it); UI states the store is
  unavailable.
- NATS unavailable → UI shows WebSocket/Gateway offline state; no fabricated
  stream is generated.
- Browser real data is always empty unless the real pipeline delivered rows.

## 6. Synthetic paths and test-fixture policy

There are exactly two synthetic paths, both isolated and labelled:

1. **`nexus-fixture` (Rust test utility, not deployed).** Publishes seven
   synthetic envelopes through the real FlatBuffers/JetStream path into a
   **separate database** (`nexus_it` in the documented run). Every fixture
   envelope has `source = synthetic_test_fixture`, `fixture://synthetic/...`
   URLs, labels prefixed `SYNTHETIC FIXTURE`, and snapshot payload notices;
   the L7 series is explicitly labelled as containing an injected outlier.
   The resulting derived anomaly has `source = nexus_processor` and a fixture
   source URL. This tool exists only to verify processor, ClickHouse and
   gateway behavior without a Cloudflare token. It must never be pointed at
   the production `nexus` database and its rows must never be presented as
   live intelligence.
2. **Browser synthetic benchmark mode.** Triggered by `B` or the command
   palette action “Run synthetic GPU benchmark (100,000 primitives, 5s)”.
   It draws procedural GPU primitives and displays unconditional red/amber
   `SYNTHETIC BENCHMARK — NOT TELEMETRY` banners and a “NOT TELEMETRY” result
   card. It makes no gateway write calls and is never the default. In
   benchmark mode the telemetry panels remain in their normal honest state
   (NO FEED in the captured screenshots). The results are stored in memory and
   exposed for verification only.

The screenshots in `docs/screenshots/` are of these safe states: the honest
empty-feed UI and the labelled synthetic benchmark. No screenshot presents
synthetic fixture rows as live Cloudflare data.

## 7. Verification record for this release

- Token availability: **not set** in the build environment. Live ingestion and
  live data rendering are **unverified**.
- Inline parser tests in `nexus-core` cover documented Radar response shapes,
  error handling, malformed rows, H3/centroid skipping, anomaly edge cases and
  ClickHouse row shapes (43 tests).
- End-to-end fixture run (2026-12-17, isolated `nexus_it`):
  7 published fixtures + 1 duplicate → 8 snapshots, 72 series points,
  1 critical derived anomaly; 7 rows `synthetic_test_fixture`, 1 row
  `nexus_processor`; duplicate suppressed; production `nexus` database stayed
  at 0 rows. Gateway contract checks 16/16 and WebSocket smoke passed.
- Details and raw JSON: [`benchmarks.md`](benchmarks.md) and
  `benchmarks/results/2026-12-17/integration-summary.json`.

To enable the real feed, set a valid `CLOUDFLARE_API_TOKEN` with Account > Radar
> Read and run `nexus-processor`, `nexus-ingest`, `nexus-gateway` and the web
client as described in the root README. Do not use `NEXUS_CLICKHOUSE_DATABASE=nexus_it`
or `NEXUS_GATEWAY_DATABASE=nexus_it` for production data.
