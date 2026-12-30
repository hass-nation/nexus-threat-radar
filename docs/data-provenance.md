# NEXUS data provenance and truthfulness

This document records exactly where NEXUS data comes from, how it is
normalized, what it means, and what it must never be used to claim.

## 1. Sources and authorization

NEXUS supports two live modes. The default mode needs no token:

- **Free public feeds (default).** `nexus-ingest --source free` (or `--source
  auto` with no `CLOUDFLARE_API_TOKEN`) polls SANS ISC DShield, RIPEstat, IODA
  and `api.country.is`. Every envelope carries the real upstream URL and a
  source-specific `source` value (`sans_isc_dshield`, `ripestat`, `ioda`).
- **Cloudflare Radar (optional).** With `CLOUDFLARE_API_TOKEN` set,
  `--source auto` or `--source cloudflare` uses the documented Cloudflare Radar
  API v4, base `https://api.cloudflare.com/client/v4/radar`. Create a Cloudflare
  API custom token with **Account > Radar > Read**. The token is read only from
  the process environment and is never committed, logged or sent to the
  browser. `--source cloudflare` without a token exits with code 2 and
  publishes nothing.

No unofficial scraping or synthetic substitution is used. Failed feeds publish
only a diagnostic `Status` envelope (not stored as telemetry) and do not clear
or invent another feed.

In the build environment for this release no `CLOUDFLARE_API_TOKEN` was
available, so live Cloudflare access was not observed. The free public-feed
mode was exercised live and is the verified default.

## 2. Live feeds

### 2.1 Free public feeds (default, no token)

| Upstream | Envelope kind | ClickHouse snapshot kind / scope | Source / unit / semantics |
| --- | --- | --- | --- |
| SANS ISC DShield daily summary `/api/dailysummary/{start}/{end}?json` (last 14 complete UTC days ending yesterday) | `AttackL3` and `AttackL7` | `series` / `attacks.dshield.records.global` and `attacks.dshield.sources.global` | Source `sans_isc_dshield`; units `records` and `sources`; one daily point per returned day (`ts` = UTC midnight of `date`). Two series are built from the same response: total daily attack records and unique source IPs reported to DShield honeypots. No points are interpolated. |
| SANS ISC top attack-source IPs `/api/sources/attacks/{limit}/{today}?json` (limit `max(50, NEXUS_GEO_LIMIT)`, capped at 100) + `https://api.country.is/{ip}` | `Geo` | `geo` / `global` | Source `sans_isc_dshield`; `layer: "L3"`, `direction: "origin"`, unit `%`; each resolved IP is mapped to its ISO country code and weighted by its DShield attack count, then normalized to a country share of the resolved top source IPs. `source_url` is the DShield sources URL; `api.country.is` supplies only the country lookup (cached in process memory). Countries without a Natural Earth label point and IPs whose lookup fails are skipped, never guessed. L3 target, L7 and all flow views stay empty in free mode. |
| RIPEstat `/data/bgp-update-activity/data.json?resource=AS13335&starttime=...&endtime=...&max_samples=24` (last 6 hours) | `BgpUpdates` | `series` / `bgp.activity.as13335` | Source `ripestat`; unit `updates`; label “BGP announcements (AS13335, RIPE RIS)”; points are RIPEstat update-activity samples for AS13335 (announcements plus withdrawals observed by RIPE RIS). Not a hijack/leak detector. |
| IODA `/v2/outages/alerts?from=...&until=...&limit={NEXUS_OUTAGE_LIMIT}` (last 7 days) | `Outages` | `outages` / `global` | Source `ioda`; alerts with level `normal` are filtered out; remaining `critical`/`warning` alerts are published as reported. `id` is `ioda-{datasource}-{scope}-{alert_id}-{start}`, `event_type` is `IODA {datasource}`, `scope` is the alert entity type (`asn`, `region`, `geoasn`, `country`, …), `outage_cause` is the alert level, `outage_type` is the datasource, `data_source` is `ioda`, and `linked_url` is the request URL. Missing locations/ASNs/end dates stay empty or `null`. |

Feed failures are logged and represented by diagnostic `Status` envelopes with
the failed feed name, upstream URL and error; they are never stored as
snapshots or plotted.

### 2.2 Cloudflare Radar (optional, token required)

| Cloudflare Radar endpoint | Envelope kind | ClickHouse snapshot kind / scope | Normalized model and semantics |
| --- | --- | --- | --- |
| `/radar/attacks/layer3/timeseries?dateRange=1d&aggInterval=1h&metric=BYTES&name=attack_l3&format=json` | `AttackL3` | `series` / `attacks.layer3.bytes.global` | `SeriesSnapshot` with hourly aggregate points in bytes. Label: L3 attack traffic. |
| `/radar/attacks/layer7/timeseries?...&name=attack_l7...` (requests) | `AttackL7` | `series` / `attacks.layer7.requests.global` | `SeriesSnapshot`, hourly aggregate mitigated L7 requests. |
| `/radar/bgp/timeseries?...` | `BgpUpdates` | `series` / `bgp.updates.global` | `SeriesSnapshot`, hourly BGP update counts. |
| `/radar/attacks/layer3/top/locations/origin`, `/target` and `/radar/attacks/layer7/top/locations/origin`, `/target` | `Geo` | `geo` / `global` | `GeoDensity` rows: country code/name, layer (`L3`/`L7`), direction (`origin`/`target`), `value` as a percentage share, unit `%`, Natural Earth label point `lat`/`lon`, and H3 cells `h3_r2`, `h3_r3`, `h3_r4`. |
| `/radar/attacks/layer7/top/attacks?limit=12&dateRange=1d` | `Flows` | `flows` / `global` | `Flow` rows: documented top origin→target country pairs, layer `L7`, `value` as a percentage of total layer 7 attacks, billing-country normalization. Endpoints use Natural Earth label coordinates. |
| `/radar/annotations/outages?limit=50&offset=0&dateRange=7d` | `Outages` | `outages` / `global` | Normalized `Outage` annotations from `result.annotations`: id, event type, scope, description, locations, ASNs, start/end dates, cause/type, data source, optional linked URL. |
| `/radar/bgp/hijacks/events` and `/radar/bgp/leaks/events` | `BgpEvents` | `bgp_events` / `global` | Source-reported event objects preserved **verbatim** with an added `event_category` field (`hijack` or `leak`). |

The gateway series allowlist keeps the legacy Cloudflare keys and adds the
three free-feed keys, so deployments can use either live mode without changing
the API contract.

### Exact parser rules

- Series points are skipped when invalid or non-finite, never interpolated.
- `SeriesSnapshot` carries `series_key`, `kind`, `label`, `layer`, `unit`,
  `agg_interval`, `normalization`, `points`, `observed_at`, `fetched_at`,
  `last_updated`, `source`, `source_url`, `confidence`, optional date range and
  the aggregate notice. Field shapes are frozen in
  [`architecture.md`](architecture.md) §4.
- Whole-number/string numeric values are converted to finite `f64`; malformed
  rows are skipped with a warning.
- `GeoDensity` rows whose country has no Natural Earth label point (for example
  Singapore) or whose point cannot be indexed by H3 are skipped. Coordinates
  are never interpolated or synthesized.
- Free-feed DShield daily rows require a valid `date`; rows without a usable
  `records`/`sources` value are skipped. IODA alerts missing a datasource,
  entity/scope or numeric id/start are skipped; level `normal` is dropped.

### 2.3 Market, maritime and environment sources (backend-free static site)

The Pages client runs without a backend. The market, maritime and environment
sources below allow direct browser fetches (CORS); market news, quotes and
daily history come from a static JSON snapshot refreshed every
30 minutes by `.github/workflows/market-snapshot.yml` and committed to
`web/data/market-snapshot.json` and `web/data/history.json` (copied to
`web/scripts/sync-assets.mjs`). The OpenSky flight snapshot is written every
20 minutes by `.github/workflows/flight-snapshot.yml` to the orphan
`flight-data` branch. No API keys are used or shipped.

| Source | Fetch path | Data and semantics | Stale after |
| --- | --- | --- | --- |
| IMF PortWatch `Daily_Chokepoints_Data` + `PortWatch_chokepoints_database` (ArcGIS) | Browser (`marketLive.ts`) | Newest daily `n_tanker` / `n_cargo` / `n_total` transits per `portid` (28 chokepoints, AIS-derived). Zero is a reported value. `resultRecordCount=1000` so quiet chokepoints do not drop out. Map markers (cyan) are sized by tanker transits; marker coordinates come from the PortWatch chokepoints point layer (`portid`, `lat`, `lon`). If that layer fails, transits show without markers. Marker positions are chokepoint reference points, not vessel positions. | 14 days (weekly publication) |
| Digitraffic AIS `/api/ais/v1/locations` + `/api/ais/v1/vessels` (Fintraffic, Finland) | Browser (`marketLive.ts`) | Live AIS positions for all vessel classes: ship types map to tanker (80–89), cargo (70–79), passenger (60–69, 40–49), tug (52), service (50–59 except tug), fishing (30), pleasure (37) and other / unknown (all other codes). Vessel metadata (`name`, `shipType`, `destination`, `imo`, `callSign`, `draught` in decimetres converted to metres) is joined by MMSI; a location without metadata is kept as `MMSI <number>` with class `other`. Each row keeps the feed `dataUpdatedTime` (the live `properties.timestamp` is an age counter, not a clock time), heading, navigational status and speed/course (missing values stay null). **Coverage is limited to Finnish waterways / the Baltic Sea — it is not a global AIS picture.** Class-coloured glyphs appear on the flat and tilted maps (VESSELS layer), and the VESSELS tab filters by class and lists up to 150 of up to 1,000 stored vessels sorted by speed; selecting a row highlights the vessel. Requests send the `Digitraffic-User: nexus-threat-radar` header; positions update about once a minute. | 15 minutes |
| NASA EONET v3 `events?status=open&limit=300` | Browser (`environment.ts`) | Open natural events (wildfires, severe storms, volcanoes, ice and more), one row per event using its newest valid Point geometry with coordinates, magnitude and source. Events with only Polygon geometry and events without a valid position are dropped, never converted to guessed points. Events appear as small yellow dots on the flat and tilted maps (HAZARDS layer) and in the HAZARDS tab. | 48 hours |
| GDACS `geteventlist/SEARCH?eventlist=EQ,TC,FL,VO,WF,DR` | Browser (`environment.ts`) | Active disaster alerts for earthquakes, tropical cyclones, floods, volcanoes, wildfires and droughts, with the GDACS alert level (`red`, `orange`, `green`, or `unknown` when absent), country, event type and report link. Dates without a timezone suffix are treated as UTC. Alerts are sorted red, orange, green, unknown, shown as diamonds on the flat and tilted maps (HAZARDS layer) and listed in the HAZARDS tab. | 24 hours |
| NOAA SWPC `products/noaa-planetary-k-index.json`, `products/kyoto-dst.json`, `products/summary/solar-wind-speed.json`, `products/summary/solar-wind-mag-field.json`, `products/summary/10cm-flux.json`, `products/alerts.json` | Browser (`environment.ts`) | Space weather products as published: 3-hour planetary K index (last 80 samples kept), latest hourly Kyoto Dst, latest solar wind speed and magnetic field (Bt / Bz GSM), latest F10.7 flux and the newest 15 SWPC alert messages with product id, issue time and parsed headline. A failed sub-feed is reported as a warning and only its fields stay null. The SPACE tab shows the values, a Kp bar chart, the NOAA geomagnetic scale (G1–G5) and the alerts. | 6 hours |
| Open-Meteo `forecast` + `air-quality-api` | Browser (`environment.ts`) | Current weather (temperature, apparent temperature, humidity, precipitation, cloud cover, wind speed/gusts/direction, WMO weather code) and air quality (PM2.5, PM10, European AQI) at the selected country's Natural Earth label point, not a national average. Weather and air quality fail independently; the failed half is reported and only its values stay null. Shown in the COUNTRY tab. | 2 hours |
| Frankfurter `/v1/latest?base=USD` (ECB reference rates) | Browser | 12 FX rates with their daily reference date. | 5 days |
| CoinGecko `/simple/price` (BTC, ETH in USD + 24 h change) | Browser | Spot crypto values; observation time is the browser fetch time. | 5 minutes |
| USGS `all_day.geojson` | Browser | Earthquakes with `mag >= 4.5`; freshness from `metadata.generated`; rows link to the USGS event page. | 30 minutes |
| OpenSky Network `/api/states/all` | GitHub Actions (`flight-snapshot.yml`) → `flight-data` branch → browser (`flights.ts`) | Global aircraft state vectors fetched server-side every 20 minutes (anonymous API; 72 calls × 4 credits = 288 of the 400 daily credits; OpenSky blocks browser CORS), validated and compacted to `schema_version: 1`: `observed_at`, `fetched_at`, `countries[]`, `notice`, and rows `[icao24, callsign, countryIdx, lon, lat, alt_m, speed_ms, track_deg, on_ground, vertical_rate_ms, squawk]`. Rows without a valid ICAO24 hex or position are dropped; `-1` marks unknown altitude/speed/track, null marks unknown vertical rate, invalid squawk becomes null. The file is force-pushed to the orphan `flight-data` branch and read from `raw.githubusercontent.com` with a cache buster. It is a **periodic snapshot, not real-time tracking**, and it covers only aircraft OpenSky reports. The browser marks it STALE after 45 minutes; a 404 shows NOT PUBLISHED until the first workflow run. | 45 minutes (browser freshness) |
| Federal Reserve, ECB, U.S. EIA, BBC News, The Guardian, Al Jazeera, UN News and CNBC RSS | Snapshot job | Headlines + links only (never summaries or images), max 10 per source, newest first. | source fetch within 3 h |
| GDELT DOC API | Snapshot job | Best-effort English headlines, `timespan=24h`, max 15. GDELT rate-limits aggressively (HTTP 429 was observed from both a home IP and a GitHub runner); failures keep the last good items and set `sources.gdelt.status = "error"`. | source fetch within 3 h |
| Google News country feeds | Snapshot job | One feed per country in `data/country_centroids.json` (174 countries), max 3 headlines per country (capped at 522 items in total; the committed snapshot was written under the earlier 2-per-country cap until the next scheduled run). Countries with a Google News edition use that local-language edition (`hl`/`gl`/`ceid`); the others use a Google News search for the country name in English. Each item carries `country` and `country_code`; `domain` is the publisher host from the feed `<source>` tag because Google News links are redirects. A failed country keeps its previous items; a warning reports the failed count. | source fetch within 3 h |
| U.S. EIA spot prices Brent/WTI (`RBRTEd.xls`, `RWTCd.xls`) | Snapshot job | Daily spot prints from the latest numeric row; date kept. | 5 days (quote date shown) |
| U.S. Treasury daily par yield curve (10Y, 2Y CSV) | Snapshot job | Latest dated row with a yield; falls back to the previous UTC year around 1 January. | 5 days (quote date shown) |
| Cboe VIX history CSV | Snapshot job | Latest daily close. | 5 days (quote date shown) |

Snapshot contract: `schema_version: 1`, `checked_at` (job write time),
`fetched_at` (newest successful source fetch; anchor for the snapshot badge),
`notice`, `sources { status, fetched_at, observed_at, error }` for `fed`, `ecb`,
`eia`, `bbc`, `guardian`, `aljazeera`, `un`, `cnbc`, `gdelt`, `local`, `oil`,
`macro`, `vol`, flat `news[]` (max 90, newest first), `local_news[]` (max 522,
3 per country, with `country_code`) and `quotes[]` ordered
`BRENT, WTI, US10Y, US2Y, VIX`. Errors are capped at 240 characters; only
`http(s)` URLs are kept.

Daily history (`web/data/history.json`): written by the same job next to the
snapshot whenever the snapshot file is written (content change or the 2-hour
liveness refresh; unchanged 30-minute runs do not touch it). `schema_version: 1`,
`updated_at`, `notice` and `days[]` — one record per UTC day with `date`,
`fetched_at`, raw snapshot counts (`news_count`, `local_news_count`,
`local_countries`, `sources_ok`, `sources_total`) and the dated quote values
(`BRENT`, `WTI`, `US10Y`, `US2Y`, `VIX`). The file keeps at most 30 days; a
day without a real value is omitted, never filled. The browser reads it from
`data/history.json`; freshness comes from `updated_at` (STALE after 48 h).

Flight snapshot cadence: every 20 minutes (72 runs/day = 288 anonymous credits,
leaving headroom under the 400-credit limit); a missed run leaves the previous
snapshot in place and it shows STALE after 45 minutes.

Flight snapshot failure behaviour: the workflow exits 1 on HTTP, parse,
validation or empty-snapshot errors and leaves the previous `flight-data`
commit in place; the browser then shows the older snapshot with its real
observation age (STALE after 45 minutes), or the explicit NOT PUBLISHED /
UNAVAILABLE state with a RETRY button when no valid file can be read.

Failure behaviour:

- A failed source keeps its previous rows and is marked `status: "error"` with
  its error text. The UI shows a red per-source badge and last-OK age; a
  recent snapshot-level `fetched_at` never hides a failed source.
- If every source fails, the script exits 1 and leaves the previous file in
  place. It never writes `fetched_at = now` without a successful fetch.
- The script validates the snapshot before writing (`validate_snapshot`:
  schema, timestamps, URLs, caps, finite numbers, quote order) and drops
  invalid rows from the previous file before reusing them. The browser loader
  enforces the schema version and array caps again.
- When the meaningful content (news, local news, quotes, per-source
  status/observation) is unchanged and the previous file is younger than two hours, the script
  leaves the file alone so no commit or Pages deploy is made. After two hours
  it rewrites the timestamps so the deployed file still proves job liveness.
- A push made with the built-in `GITHUB_TOKEN` does not trigger other
  workflows, so the job dispatches `pages.yml` explicitly.

Freshness labels: browser sources show `LIVE · T-…`, `STALE · T-…`, `EMPTY`,
`UNAVAILABLE` or `MISSING` (snapshot 404), recomputed on render. Dated daily
quotes show `AS OF 15 DEC 2026` (or `STALE · AS OF …` after five days) and
never `LIVE`. Snapshot sub-sources show `LIVE · T-…`, `STALE · T-…`, `ERROR`,
`ERROR · last OK T-…` or `MISSING`.

Market, maritime and news data are informational context only — **not
investment advice**. No risk score, price forecast, direction colour or
trading link is derived. News items render as an external link only when the
URL passed the `http(s)` check, with `target="_blank" rel="noopener noreferrer"`.
Chokepoint markers on the map are a transport indicator, not a forecast, and
there is no per-vessel tracking.

### 2.4 Cyber feeds (CYBER tab, backend-free)

Three keyless sources are fetched by the browser (`web/src/lib/cyber.ts`) every
15 minutes; one comes from a daily snapshot. A failed refresh keeps the last
good rows and says so; a failed first load shows the error with a retry button.

| Source | Fetch path | Data and semantics | Stale after |
| --- | --- | --- | --- |
| CISA Known Exploited Vulnerabilities, official mirror `raw.githubusercontent.com/cisagov/kev-data/main/known_exploited_vulnerabilities.json` | Browser (`cyber.ts`) | Every catalog entry with a valid `cveID` and `dateAdded`: vendor, product, name, short description, due date, CWEs and the first link in CISA's notes. **Ransomware** is true only when `knownRansomwareCampaignUse` is `Known`; `Unknown` is not treated as "no". `dateAdded` and `dueDate` are day-resolution dates and are shown as dates, not times. Freshness comes from the catalog's `dateReleased`. The mirror is synchronised with cisa.gov within minutes (CC0). | 5 days |
| FIRST EPSS `api.first.org/data/v1/epss?cve=…` (batches of 100) | GitHub Actions (`epss-snapshot.yml`, daily) → `web/data/epss-kev.json` → browser | EPSS probability and percentile (0–1) for each KEV CVE, copied as FIRST publishes them and rounded to 5 decimals. A CVE FIRST has not scored is absent, never zero; sorting by EPSS puts unscored CVEs last. The job writes nothing (keeps the previous file) when fewer than 90% of KEV CVEs could be scored, and stops after 3 consecutive failed batches. Before the first run the tab shows EPSS as **MISSING**. | 3 days |
| GitHub Advisory Database `api.github.com/advisories?type=reviewed&sort=published&direction=desc&per_page=50` | Browser (`cyber.ts`) | The 50 most recently published GitHub-reviewed advisories: GHSA ID, CVE when assigned, summary, severity (`critical`/`high`/`medium`/`low`, anything else `unknown`), ecosystems and package names, CVSS score and GitHub's EPSS value when present. Only `https://github.com/` links are rendered. Unauthenticated: 60 requests per hour per visitor IP; HTTP 403/429 is shown as rate limiting. | 2 days |
| Tor Project Onionoo `onionoo.torproject.org/details?type=relay&running=true&fields=country,observed_bandwidth,flags` | Browser (`cyber.ts`) | Running relays counted per country (Tor's GeoIP placement), with exit relays (`Exit` flag) and summed observed bandwidth (bytes/s). Relays without a country (`xz` or missing) are counted separately, never assigned to a country. Relay location is where capacity is hosted, **not** where Tor users are. Freshness comes from `relays_published` (hourly consensus). | 6 hours |

### 2.5 Multi-API terminal screen (dedicated screen, backend-free)

The terminal is its own screen (`?screen=terminal`; the legacy `?tab=terminal`
opens the same screen). The TopBar `TERMINAL` button, key `Y` and the command
palette open it, and it replaces the dashboard. Its BACK button, `Esc` and the
browser Back button return to the dashboard with its previous tab, scroll
position and selection kept. The screen renders one desk
(`web/src/lib/createTerminalDesk.ts`, `web/src/components/TerminalScreen.tsx`,
`web/src/lib/terminal.ts`). Opening it pushes one history entry, so browser
Back and Forward move between the dashboard and the terminal. Feeds load only
while the terminal screen is open. Dashboard feeds and timers stop while the
terminal screen is open, and gateway stream refetches are skipped; the
terminal requests only its own market subset (the NEXUS snapshot file and
CoinGecko, read by the tape and panels), never the dashboard's PortWatch, AIS
vessel, Frankfurter or USGS legs. A 5-second local check refreshes each source
on its own TTL (15 s for ISS, 60 s for spot quotes and fees, 2–15 minutes for
the rest). The first requests of a terminal visit are spread 120 ms apart.
While the browser tab is hidden, start requests and the 5-second check are
skipped; when the tab becomes visible again, due sources refresh at once.
Polling stops when the screen is left.

A failed refresh keeps the last good rows and shows `LAST GOOD · T-…` with
the failed refresh noted inline; a failed first load shows the error with
RETRY (`UNAVAILABLE`). A malformed non-empty provider payload is treated as a
failed refresh, so it cannot replace last-good rows with an empty `LIVE`
panel. When one leg of a combined source fails (Coinbase or Kraken; gold or
silver), the surviving rows stay and the panel shows `PARTIAL · T-…` with the
failed leg named inline. `LIVE · T-…` means a successful browser fetch inside
the stale window; `STALE · T-…` means older than that window. The header feed
count counts only fresh sources without an error, warning, cache or last-good
fallback; the total stays 19. Failure retries wait at least 60 seconds; HTTP
429 and 5xx failures start from 60 s and double with each full failure up to
15 minutes. Jitter (0.8–1.2×) is clamped so a retry never waits less than
60 seconds or more than 15 minutes, and a provider `Retry-After` header is
honored up to 30 minutes. A success resets the failure count.

Successful rows are also saved in this browser (`localStorage`
`nexus.terminal.cache.v1`, max age 24 h). After a reload they are restored as
`LAST GOOD · T-…` with their original fetch time, are excluded from the
loaded feed count, and are replaced when a fresh fetch succeeds. Each panel
has its own refresh button; the panel index lists all 10 panels with their
health, and an ISSUES strip retries and jumps to a failed source. The clock in
the window bar switches between UTC and local time (display only; UTC stays in
tooltips of compact times).

The desk uses 19 key-free background source rows and 5 on-demand lookup
providers (Shodan InternetDB, RIPEstat, MITRE CVE Services, CISA KEV and
FIRST EPSS): 24 public API providers in total (Coinbase and Kraken share one
source row; Binance and Gold API are counted with the background rows).
Values are shown as published, nothing is estimated, and NEXUS does not
verify provider data.

| Panel | Source | Fetch path | Data and semantics | Stale after |
| --- | --- | --- | --- | --- |
| CRYPTO TAPE | Binance spot `api.binance.com/api/v3/ticker/24hr?symbols=[…]` | Browser (`terminal.ts`) | Eight USDT pairs (BTC, ETH, SOL, BNB, XRP, DOGE, ADA, AVAX): last price, 24 h change, 24 h high and quote volume. **Quotes and volumes are in USDT, not USD**, and are labelled that way. Rows without a positive last price are dropped; configured order is kept. | 10 minutes (TTL 60 s) |
| CRYPTO TAPE | CoinPaprika `/v1/global` | Browser | Global market cap (USD), 24 h volume (USD), BTC dominance, asset count and 24 h market-cap change. | 15 minutes (TTL 2 min) |
| CRYPTO TAPE | Alternative.me `fng/?limit=2` | Browser | Crypto Fear & Greed Index value and classification for today, plus the previous reading (used only for the Δ value). Observation time from the payload timestamp. | 1 hour (TTL 5 min) |
| CRYPTO TAPE | Coinbase `/v2/prices/BTC-USD/spot` and Kraken `/0/public/Ticker?pair=XBTUSD` | Browser | BTC spot in USD from each venue; the desk shows the difference in basis points from Binance BTCUSDT. Because Binance is USDT-quoted and both venues are USD-quoted, that basis includes the USDT/USD difference. One venue failing keeps the other and shows PARTIAL with the failed venue named; both failing is an error. | 10 minutes (TTL 60 s) |
| PREDICTION MARKETS | Polymarket Gamma `/markets?limit=10&active=true&closed=false&order=volume24hr&ascending=false` | Browser | Active, non-closed binary markets with matching outcome/price counts, top 8 by 24 h volume. Rows with a missing, non-numeric or out-of-range (outside 0–1) outcome price are dropped, never replaced with 0%. The highest-priced outcome is labelled leading; the percentage is the market-implied probability from prices, **not a NEXUS forecast**. Each question links to its Polymarket event page. | 15 minutes (TTL 2 min) |
| RATES, DEBT & METALS | FiscalData `debt_to_penny` (`sort=-record_date`, 5 rows) | Browser | Latest US public debt outstanding (USD) with public and intra-governmental holdings; the 1-day change compares the latest record date with the previous available record date. | 24 hours (TTL 15 min) |
| RATES, DEBT & METALS | FiscalData `avg_interest_rates` (`sort=-record_date`, 10 rows) | Browser | Latest record month only, ordered by source line: average interest rates on Treasury Bills, Notes, Bonds, TIPS and FRN. | 24 hours (TTL 15 min) |
| RATES, DEBT & METALS | Gold API `/price/XAU` and `/price/XAG` | Browser | Gold and silver spot prices as published (USD, `currency` field shown as USD). One metal failing keeps the other and shows PARTIAL with the failed metal named; both failing is an error. | 10 minutes (TTL 60 s) |
| RATES, DEBT & METALS | Existing NEXUS snapshot (`data/market-snapshot.json`) | Static snapshot job | Brent, WTI, US 10Y, US 2Y and VIX with their quote dates, shown as scheduled snapshot values (see §2.3). Not fetched by the terminal desk. | Quote date shown (5 days in §2.3) |
| CYBER THREATS | NVD CVE API 2.0 `rest/json/cves/2.0` | Browser | Critical-severity CVEs published in the 48 hours before the fetch (`pubStartDate`/`pubEndDate` computed at fetch time, `cvssV3Severity=CRITICAL`). Results are sorted newest first and the panel shows up to 8 with CVSS base score (v4, v3.1, v3.0 or v2, first available), description and NVD link. If the first 50-row page is full, one follow-up request reads the tail of the window. | 30 minutes (TTL 5 min) |
| US EMERGENCY WATCH | NWS `api.weather.gov/alerts/active?status=actual&severity=Extreme` | Browser | Active US alerts with Extreme severity, deduplicated by event, area and sent text, newest first; up to 6 kept and 4 shown. Event, area, severity, sent and expiry are as published. **US coverage only.** | 15 minutes (TTL 2 min) |
| US EMERGENCY WATCH | OpenFEMA `DisasterDeclarationsSummaries` (`$top=40`, newest first) | Browser | Latest US disaster declarations, deduplicated by `disasterNumber`; up to 8 kept and 5 shown. Type, number, state, incident type, title, declaration date and FEMA link. **US coverage only.** | 6 hours (TTL 15 min) |
| ONCHAIN & DEFI | mempool.space `/api/v1/fees/recommended` | Browser | Recommended Bitcoin fees in sat/vB: fastest, half-hour, hour, economy and minimum. | 15 minutes (TTL 60 s) |
| ONCHAIN & DEFI | DefiLlama `/v2/chains` | Browser | Chains with a positive TVL, sorted highest first, top 6 in the panel; TVL as reported. | 1 hour (TTL 5 min) |
| SPACE & ORBIT | Where-The-ISS `api.wheretheiss.at/v1/satellites/25544` | Browser | ISS latitude, longitude, altitude (km), velocity (km/h), visibility and the payload timestamp. | 2 minutes (TTL 15 s) |
| SPACE & ORBIT | Launch Library 2 `ll.thespacedevs.com/2.3.0/launches/upcoming/?limit=5` | Browser | Upcoming launches with a valid start time, sorted by start. Rows whose start is more than 5 minutes in the past and rows whose status says success/failure are dropped; provider, status and pad location are kept when present. Panel shows 3 and does not link the raw API URL. The anonymous API can return HTTP 429; the panel then shows `Launch Library unavailable: HTTP 429` with RETRY while the other sources load. | 1 hour (TTL 5 min) |
| SPACE & ORBIT | Spaceflight News API v4 `/articles/?limit=5` | Browser | Latest headline, news site, publish time, link and short summary (up to 4 rows, panel shows 3). Link is kept only when it starts with `http(s)`. | 1 hour (TTL 5 min) |
| TECH & CULTURE | Hacker News Algolia `search?tags=front_page&hitsPerPage=8` | Browser | Front-page stories in Algolia's returned order, up to 6: title, external link (or HN item link), points, comments, author, time and domain. The panel's numbers are list positions, not HN's official ranking. | 30 minutes (TTL 3 min) |
| TECH & CULTURE | Wikimedia pageviews `metrics/pageviews/top/en.wikipedia/all-access/YYYY/MM/DD` | Browser | Most-read English Wikipedia articles for the latest published UTC day (tries 2 days back, then 3). Main page and namespace pages (titles containing `:`) are skipped; up to 6 shown with view count. | 6 hours (TTL 10 min) |
| UK GRID & CARBON | National Grid ESO Carbon Intensity `/intensity`, `/generation`, `/intensity/{from}/{to}` | Browser | Current half-hour UK carbon intensity (gCO2/kWh; actual if published, otherwise forecast labelled FORECAST), the published index, 24 hours of half-hour slots (solid actual, faded forecast) and the generation mix shares sorted highest first. Current intensity is required; generation mix or range failure leaves only those parts empty. **UK national grid only.** | 2 hours (TTL 5 min) |

On-demand lookups run only when entered in the QUERY DESK command bar (or
its TRY buttons). They go from the browser to the named provider; there is no
NEXUS backend and no API key.

| Lookup | Source | Data and semantics |
| --- | --- | --- |
| IP address (IPv4 or IPv6) | Shodan InternetDB `internetdb.shodan.io/<ip>` and RIPEstat `stat.ripe.net/data/prefix-overview/data.json?resource=<ip>` | Both requests run in parallel. Shodan fields: open ports, hostnames, tags and CVE IDs listed for the IP (HTTP 404 means no record). RIPEstat fields: announced prefix, ASN and holder, registry block and related prefixes. One provider failing shows its error next to the other provider's rows; both failing shows an error. Shodan InternetDB is an observation of public exposure, not a security audit. |
| CVE ID (`CVE-YYYY-NNNN…`, case-insensitive) | MITRE CVE Services `cveawg.mitre.org/api/cve/<CVE-ID>`, CISA KEV catalog and FIRST EPSS snapshot | Official CVE 5.x record: ID, title (`cna.title`, otherwise the first 120 characters of the description), English description (otherwise the first listed), assigner, published/updated times, and the highest base score across CVSS v4.0, v3.1, v3.0 and v2 metrics in the CNA and ADP containers. Records without a score show `UNKNOWN`; 404 shows `CVE record not found`. Links to cve.org and NVD. The lookup also fetches the existing NEXUS KEV catalog (`cisagov/kev-data`) and the FIRST EPSS KEV-CVE snapshot (`data/epss-kev.json`) in parallel, with a short 10-minute browser cache only when both succeed. It shows KEV status (`LISTED · ADDED <date> · DUE <date>` with vendor, product and name, or `NOT LISTED IN THE CISA KEV CATALOG`), the catalog release date, the EPSS 30-day probability and percentile (`NOT IN THE KEV-CVE EPSS SNAPSHOT` when absent, never 0%) and the score date. When a context feed fails, its row shows `UNAVAILABLE · <reason>` and no "not listed" claim is made. Every CYBER row has a LOOK UP button that runs the same lookup. |
| Ticker | Binance `ticker/24hr?symbol=<SYMBOL>USDT` and `klines?symbol=<PAIR>&interval=1h&limit=25`, or Gold API `/price/XAU|XAG` | Uppercase known ticker symbols, `*USDT` pairs and `$SYMBOL` entries become ticker lookups. `XAU`/`GOLD` and `XAG`/`SILVER` use Gold API (USD spot, no 24 h change, no price line). Other symbols request the Binance USDT pair and show last, 24 h change/high/low, quote volume in USDT, base volume and a market link. Binance lookups also plot the last 25 hourly closes (24 hourly intervals, including the current hour) as a sparkline labelled `24H AGO … NOW` with the point count; if the kline request fails or has fewer than 2 valid closes, the quote stays and the panel shows `24H PRICE LINE UNAVAILABLE · <reason>`. A missing pair is reported as `No Binance USDT pair for <SYMBOL>`. Not investment advice. |
| Any other text | Loaded terminal rows only | Text search over rows already in the browser: every token must occur in the panel name, title or detail of a loaded, successful source. Title matches rank first, then original row order; at most 30 hits, the panel shows 12. No network request is made. If feeds are still loading, the result says so. |

Command bar keywords: `HELP` or `?` lists commands; `CLEAR` or `CLS` clears
the lookup result and input; `REFRESH` or `RELOAD` forces every feed to
reload now. Lowercase words (for example `gold` or `link`) are searches, not
tickers; ticker lookups need uppercase, a `USDT` suffix or a `$` prefix.
CVE IDs are matched case-insensitively. The desk also carries its own
`LAST GOOD` / `UNAVAILABLE` / `STALE` labels and RETRY buttons (inline, in the
panel index ISSUES strip and on each panel header as a per-panel refresh).
Ticker, macro, prediction and grid values are informational context only —
**not investment advice** — and no value is a NEXUS forecast or risk score.

On the terminal screen only, the current lookup query is mirrored in the URL
as `lookup=<query>` (`?screen=terminal&lookup=CVE-2024-3094`), so a deep link
runs the lookup on open; `q` remains the dashboard news search. Saved lookups
(`nexus.terminal.lookups.v1`, at most 12, local only), command history
(`nexus.terminal.history.v1`, at most 20, local only, ArrowUp/ArrowDown) and
the UTC/local clock choice (`nexus.terminal.time.v1`) stay in this browser
and are never sent anywhere. The command bar offers suggestions from a local
datalist, lookup results are announced in a polite screen-reader status
region, and the CRYPTO TAPE table has a caption.

### 2.6 Local headline similarity (opt-in, browser only)

Local headline similarity (COUNTRY SITUATION and TIMELINE views) is opt-in
and runs only in the browser. On the first `SIMILAR` click a Web Worker loads
Transformers.js 4.3.2 (Apache-2.0) and the `Xenova/all-MiniLM-L6-v2` model
(ONNX conversion of `sentence-transformers/all-MiniLM-L6-v2`, Apache-2.0, q8,
about 22 MB) from `huggingface.co`; the browser caches the model. ONNX Runtime
Web WASM (MIT, about 27 MB) is bundled with the web build and served from
this site. The worker embeds up to 120 eligible titles (newest rows plus the
seed) and shows up to 20 other rows at cosine similarity >= 0.50, labelled
`MATCH 0.xx`. Titles stay in the browser and are not sent to `huggingface.co`
or any other host. The value is text similarity, not a risk score, and the
source rows are unchanged. The model is trained on English text, so other
languages are approximate. No backend and no API keys are involved.

## 3. What the values mean — and what they do not mean

- **Aggregate telemetry, not an attack map.** DShield, RIPEstat, IODA and
  Cloudflare values are network-wide aggregates or source reports. NEXUS never
  claims that an individual attack was observed at a location or time.
- **Country coordinates are representative label points**, not attack
  locations. `data/country_centroids.json` is generated from Natural Earth
  1:110m Admin 0 `LABEL_X`/`LABEL_Y` values (public domain) by
  `scripts/generate-country-centroids.mjs`. It contains 174 countries.
  Antarctica is omitted; territories without a usable ISO code/label are
  omitted rather than guessed.
- **Free-mode geography is narrow by construction.** L3 origin shows the
  country share of resolved top DShield attack-source IPs (currently 50 IPs a
  poll, resolved with `api.country.is`), not all Internet attacks. The sample
  used on 2026-12-17 resolved to US, NL, BG and RU.
- **H3 cells are an aggregate display index.** `h3_r2`, `h3_r3` and `h3_r4`
  are the H3 cells containing the country's representative label point,
  computed with `h3o` (Rust) / `h3-js` (browser overlay). They are hierarchical
  bins for a country-level value, not evidence of activity inside the cell.
- **Free-mode flows and BGP events are empty.** No free origin→target
  flow-pair feed or BGP hijack/leak event feed is configured; the UI says so
  and shows no rows rather than approximating them.
- **BGP activity is not a hijack verdict.** RIPEstat `bgp-update-activity` for
  AS13335 counts observed update activity; it does not classify intent.
- **IODA alerts are source-reported** outage/detection annotations at the
  alert level returned by the API (normal-level alerts filtered out); NEXUS
  does not independently verify them.
- **Cloudflare values, when used, are Cloudflare aggregates.** L7 flows (when
  a token is configured) are country-pair shares, not packet traces; outage
  annotations and BGP events are source-reported.
- **Anomalies are NEXUS-derived judgements.** When at least 8 trailing baseline
  points exist and baseline MAD is strictly positive, `nexus-processor`
  computes `modified_z = 0.6745 × (latest − median) / MAD` and labels severity
  `watch` (|z| ≥ threshold), `elevated` (≥ 4.5) or `critical` (≥ 6.0). These
  are statistical signals on aggregate series, not upstream attack reports.
  Anomaly envelopes use `source = nexus_processor` while retaining the
  originating series URL for traceability. When MAD is zero, no anomaly is
  emitted.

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
- **`source`**: `sans_isc_dshield`, `ripestat` or `ioda` for free live feeds;
  `cloudflare_radar` for optional Radar data; `nexus_processor` for derived
  anomaly envelopes; `synthetic_test_fixture` only for the test utility in a
  separate test database.
- **`fetched_at` vs `observed_at`**: fetched time is when NEXUS polled the
  upstream; observed/start-end values describe the upstream data window (for
  DShield daily points, the latest daily timestamp; for BGP, the latest sample
  timestamp). The gateway computes `age_ms = now − fetched_at` and marks data
  `stale` after `NEXUS_GATEWAY_STALE_AFTER_MS` (default 1 hour). A feed with no
  rows is `empty`; ClickHouse/parse failures produce `data_state:
  "unavailable"` with HTTP 200 so the UI can show a truthful error state.
- **Gateway provenance array**: each non-anomaly snapshot kind contributes one
  provenance entry with source, source URL, fetched/observed timestamps,
  confidence, age and stale flag. Anomaly provenance reports the derived
  envelope's `nexus_processor` source. The `/api/v1/overview` response includes
  `notice`:
  **“Live aggregate public threat telemetry. Not individually observed attacks.”**
  and `feed.source: "public_live_feeds"` for live overview responses.
- **Raw history**: `/api/v1/replay` returns stored snapshots;
  `/api/v1/export/series.arrow` exports ClickHouse `ArrowStream` rows for
  allowlisted series keys.
- **Browser display**: `web/src/lib/format.ts` drops rows missing required
  identity/coordinates instead of inventing them; charts and panels render
  explicit NO FEED/empty states when arrays are empty. WebSocket frames are
  decoded as `NXS1` FlatBuffers; unsupported schema versions are logged and
  dropped, not guessed.

## 5. Failure behavior and anti-fabrication guarantees

- `--source cloudflare` with no token → `nexus-ingest` exits 2; nothing is
  published. Default `--source auto`/`free` needs no token.
- One free feed fetch/parse failure → the other feeds still publish; the failed
  feed emits only a diagnostic `Status` envelope (not stored as a snapshot).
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
   gateway behavior in isolation. It must never be pointed at the production
   `nexus` database and its rows must never be presented as live intelligence.
2. **Browser synthetic benchmark mode.** Triggered by `B` or the command
   palette action “Run synthetic GPU benchmark (100,000 primitives, 5s)”.
   It draws procedural GPU primitives and displays unconditional red/amber
   `SYNTHETIC BENCHMARK — NOT TELEMETRY` banners and a “NOT TELEMETRY” result
   card. It makes no gateway write calls and is never the default. The results
   are stored in memory and exposed for verification only.

The screenshots in `docs/screenshots/` are of these safe states: the earlier
honest empty-feed UI and the labelled synthetic benchmark. No screenshot
presents synthetic fixture rows as live data.

## 7. Verification record for this release

- **Free live mode (2026-12-17, no token):** `nexus-ingest --source free --once`
  returned `feeds_ok=4 feeds_failed=0 envelopes=5 published=5`; a continuous
  loop repeated the cycle every ~60 s with the same counts. ClickHouse and
  gateway showed 14 points each for `attacks.dshield.records.global` and
  `attacks.dshield.sources.global`, 18 points for `bgp.activity.as13335`, 4
  L3 origin countries (US, NL, BG, RU) and 38 critical IODA alerts.
  `/api/v1/overview` returned `data_state: "live"` and
  `feed.source: "public_live_feeds"`; the local browser preview displayed LIVE
  FEED with populated charts, geography and outage alerts. Source URLs in
  provenance pointed to the real DShield, RIPEstat and IODA requests.
- **Cloudflare live mode:** token not set in the build environment; live
  ingestion and Cloudflare-only live views remain **unverified**. Inline
  parser tests cover documented Radar response shapes, error handling,
  malformed rows, H3/centroid skipping, anomaly edge cases and ClickHouse row
  shapes.
- **Unit tests:** `cargo test --workspace` → 49 passed (47 `nexus-core`
  including 4 free-feed parser tests, 2 `nexus-bench`); `zig build test` and
  web tests passed.
- **End-to-end fixture run (2026-12-17, isolated `nexus_it`):** 7 published
  fixtures + 1 duplicate → 8 snapshots, 72 series points, 1 critical derived
  anomaly; duplicate suppressed; production `nexus` stayed untouched by the
  fixture utility. Gateway contract checks 16/16 and WebSocket smoke passed.
- Details and raw JSON: [`benchmarks.md`](benchmarks.md) and
  `benchmarks/results/2026-12-17/integration-summary.json`.

To run live free mode, start `nexus-processor`, `nexus-ingest` (default
`--source auto`), `nexus-gateway` and the web client as described in the root
README. To use Cloudflare Radar instead, set a valid `CLOUDFLARE_API_TOKEN`
with Account > Radar > Read. Do not use `NEXUS_CLICKHOUSE_DATABASE=nexus_it` or
`NEXUS_GATEWAY_DATABASE=nexus_it` for production data.

### Country economic context (Markets tab)

When a country is selected, the terminal requests annual World Development Indicators directly from the World Bank V2 API using a bounded seven-calendar-year window, source 2, and a single multi-indicator query. See [World Bank API documentation](https://datahelpdesk.worldbank.org/knowledgebase/articles/898581-api-basic-call-structures) and the individual indicator links displayed in the pane.

| Indicator | Code | Unit |
|---|---|---|
| Real GDP growth | NY.GDP.MKTP.KD.ZG | Annual percent |
| Consumer price inflation | FP.CPI.TOTL.ZG | Annual percent |
| Unemployment (modelled ILO estimate) | SL.UEM.TOTL.ZS | Percent of labor force |
| Current account balance | BN.CAB.XOKA.GD.ZS | Percent of GDP |
| Exports of goods and services | NE.EXP.GNFS.ZS | Percent of GDP |

Observations are filtered to the selected country and expected indicator codes and years. Null values are omitted, conflicting duplicate observations are excluded, and a malformed or incomplete API response is reported as unavailable. Each observation shows its actual reporting year; individual indicators may have different latest years. A change in percentage points is displayed only between adjacent observed annual years. No estimated, interpolated, or live-price values are introduced by NEXUS. World Bank indicators themselves may incorporate source estimates. A successful result is cached per country for 15 minutes in memory (bounded to 64 entries); errors are retriable. Browser/network restrictions or unsupported countries may leave the pane empty or unavailable.

The selected-country FX reference rate is drawn only from the existing Frankfurter USD-base result and an explicit supported currency mapping; it is not an exchange-traded spot quote. Global daily oil, rate, volatility and crypto data remain separate from the country economy. Replay continues to rewind cybersecurity telemetry only.

### Cross-source signal windows (COUNTRY and TIMELINE)

The browser derives **country/time co-occurrences**, not incidents, risk scores, or causal claims, from the already-loaded merged timeline. The pure `correlateSituation` engine takes only dated observations within the preceding seven days. A user chooses a 6, 24, or 72-hour maximum span. The newest qualifying window in each country is consumed once, then the algorithm searches backward. At least two distinct feed types must be present. The same event ID within one country/feed counts once. Rows with no qualifying association, unknown dates, future timestamps, and routine weather, space weather, BGP updates, vessel positions and port throughput are not matched.

Country association is explicitly recorded per eligible observation: USGS/GDACS/EONET coordinates are mapped to a country (including the existing atlas boundary/coast snap behavior); IODA uses explicit country location codes; news is a whole-word name mention of an already associated country (or the selected country), never merely a country-edition tag. Headline matching is a limited lexical heuristic: ambiguous place names, non-English titles, clipped text and missing country names can cause false positives/negatives. Multi-country location codes and mentions may appear in separate country windows. A feed timestamp may denote an alert update, observation or publication, not the same physical incident time. Different feeds can share an underlying source or report the same phenomenon.

The pane lists observed timestamps, country-attribution basis, feed types and original source links where present. At most twelve newest windows are rendered, with an uncapped window count; each shows up to eight representative rows spanning every included feed. This is not independent corroboration or evidence of causality. Partial source errors and timeline caps are disclosed. Correlation is paused during replay because the non-cyber feeds remain at the latest fetch.

### Official sanctions notices

The scheduled market snapshot includes the UN Security Council's consolidated list update RSS feed, identified in its [official subscription instructions](https://main.un.org/securitycouncil/sites/default/files/unsc-rss_instructions.pdf). The source ID is `un_sanctions`; the feed is https://www.un.org/securitycouncil/feed/1.0/updates_unsc_consolidated_list. Up to ten notices retain their publisher title, link, and published date (or null if missing). Existing schema-v1 snapshots without the new source remain readable; the UI reports it as missing until the refresh runs. Failure preserves the last good rows, records source error, and never supplies invented notices. The official notices are reserved in the global cap even when older than general news. These updates are not a complete sanctions registry, country-wide sanctions assessment, risk classification, or market signal. No country is inferred at ingestion.

### Country intelligence archive (Timeline)

The scheduled market snapshot writes `web/data/country-history.json` only on a successful snapshot write. GitHub Pages copies the optional file to its own origin; no new API, credentials, or backend is required. The archive retains the last 30 **calendar** days in UTC and starts with the first successful run after deployment; existing aggregate history cannot be used to backfill country evidence.

- **Local sample:** last successful per-country capture on a UTC day, up to three unique headline links from Google News country editions or search feeds. A later same-day failure leaves that day's last successful capture and original capture time intact; a failure on a new day does not copy the previous day's local data. A country edition is not an event location.
- **World sample:** the latest successful capture of the fixed BBC, Guardian, Al Jazeera, UN News, CNBC and GDELT source set (only feeds that actually succeeded on that run). Store source IDs and capture time even when there are zero matching headlines. Up to 10 items per RSS source and 15 GDELT items are considered; literal complete English country-name matches with a small alias set, longest overlapping match first. Known ambiguous names are excluded. This is not geographic verification or comprehensive media coverage.
- **Comparison and playback:** counts are distinct normalized headline wordings, with identical wording grouped across feed IDs. Repeated headlines can be syndicated; multiple feeds are not independent corroboration. Playback only shows archived news samples; the live map and cyber replay are unchanged.
- **Anomaly:** modified z-score = 0.67448975 × (current mention count − median of prior comparable days) / median absolute deviation. Requires at least seven earlier archived days with the exact same successful world source set, within the retention window. Missing data and zero MAD produce no score. Absolute scores ≥3.5 flag unusual sampled mention volume, not geopolitical or investment risk. No prediction, incident ranking, or invented observations.

### Intelligence relationship graph

The GRAPH tab builds a deterministic country-centred evidence network from loaded rows. A line is typed, inspectable and not a causal claim. The country and tab are shareable by URL (e.g. `?country=CN&tab=graph`); selecting countries on the map retains the graph.

- **Headline co-mention:** complete normalized country names in the same dated world-news headline, within the last seven days, from a successfully fetched snapshot source. Longest matching names claim overlapping phrases first, a small set of ambiguous names are excluded, and duplicate article URLs cannot multiply an edge. Literal co-mentions are not diplomatic ties or geographic verification.
- **Reporting source:** a publisher/aggregator of a matching headline, or USGS/GDACS/NASA EONET/IODA when a situation observation has an explicit mapped or source-location-code association. These organisations are the observing/reporting source, not necessarily actors in an event.
- **Shared location record:** the same IODA record explicitly lists multiple valid country codes. No spatial proximity or correlation is converted into a cross-country connection.
- **Reported goods trade:** the independent weekly `trade-graph.yml` job uses the [UN Comtrade public preview API](https://comtrade.un.org/en/api-docs), [reporter reference](https://comtradeapi.un.org/files/v1/app/reference/Reporters.json) and [partner reference](https://comtradeapi.un.org/files/v1/app/reference/partnerAreas.json). Fixed 2024 annual HS TOTAL commodity aggregates, declared imports and exports separately, for AU, BR, CA, CN, DE, FR, GB, IN, JP, KR, PK, SA, TR, AE, US and ZA. Each query requests only the selected partner codes and world total, below the documented 500-record preview cap. Exact aggregate dimensions and reporter/period/flow are validated; incomplete/conflicting records are rejected. No missing values are replaced by zeros. Percent share is the reported bilateral USD value divided by the same reporter's world total, when meaningful; not the sum of selected partners. Opposite reporter declarations can disagree and are never summed. Partial failures retain the last successful observations with their original capture date and error status; 429 stops further requests. The sample is not a complete trade-partner ranking, currency forecast, dependency score or political assessment. The first successful scheduled/manual job creates the optional Pages data asset.
- Network diagram shows up to ten connected nodes, with all connections available in the paginated list and original evidence links. The news and observation window is separate from the fixed annual trade period; when cyber replay is active, the graph excludes replayed overview rows rather than mixing timelines.

### Browser-local intelligence alerts

The ALERTS tab adds monitoring rules independently of the existing defensive telemetry alert panel. Rules, first-observed timestamps, acknowledgements, evidence and deduplication keys are stored locally (`nexus.intelligenceMonitor.v1`); no account, backend, browser notification permission, or delivery service is required. The app scans approximately once per minute while open, on rule/watchlist changes, and on explicit scan. It pauses for replay, synthetic benchmark and static demo modes. No background execution is promised.

- **Scope:** a fixed country or the current local watchlist. A rule can select one or more source types and a 6/24/72-hour trailing window. Explicit map-point/official outage location-code associations are required; world headline country-name matching uses the existing graph matcher with conservative aliases, and never treats country edition as event location.
- **Feed eligibility:** live hazard/earthquake browser fetches must be successful within 15 minutes; IODA overview must be live/empty and within its fetch-staleness bound. World headline source fetch must have succeeded within three hours; cached failed feeds and undated/future/out-of-window records are excluded. Partial news availability remains partial even if one source succeeds. A positive condition can use available rows; clearing a co-occurrence episode requires all selected source types to be available. This is not incident resolution.
- **Single observation:** dedup by rule revision, country, type and source record identity (headline URL where present). **Co-occurrence:** number of distinct eligible source types in a trailing window, not causation or independent corroboration. One active episode updates with changed evidence; a later below-threshold fully available sample clears the episode, and re-alerting requires new evidence not previously observed for that rule revision and country. **Coverage anomaly:** uses the existing archived modified-z function only on a world capture no more than 48 hours old, with at least seven earlier comparable days and non-zero MAD; one alert per rule/country/UTC archive date. Captured headline volume is not assessed geopolitical risk.
- Priorities are selected by the user and do not denote assessed threat severity. Rule edits create revisions. The bounded ledger retains up to 250 entries and 3,000 deduplication keys for 30 days, with up to 8 representative source links per alert. Clearing history retains dedup keys; acknowledgement changes display only. Local-storage errors leave the session usable with an explicit persistence warning; cross-tab storage synchronization is best-effort, not transactional. Exports are local JSON or text brief files with source links and first-observed/capture timestamps. No synthetic or backfilled alerts are generated.
